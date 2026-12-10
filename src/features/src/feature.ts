/**
 * Feature types (research/02, "Feature types"): a build function wrapped with a parameter schema
 * and metadata. Calling a feature runs it, records it in the current build's trace and names it.
 */
import { cast, Shape as ReplicadShape, type AnyShape } from "replicad";
import { refForm, setFeaturePrinter, type Vec } from "./names.ts";
import { transformDir, transformPoint, type Joint, type Matrix } from "./motion.ts";
import { oc, type Kind, type Shape } from "./oc.ts";
import { argsKey, type FeatureCache, type Outcome } from "./cache.ts";
import { capture, Named, Ref, resolveAll, weighted } from "./refs.ts";
import { entities, indexOf, namingTime, withTopology, type Topo } from "./topo.ts";
import { arrange, extentOf, RegionRef, regionCode, regionRef, resolveRegion, samplePath, type Arrangement, type Fill, type Frame, type Path, type Region } from "./profile.ts";

import type { ParamSpec } from "./schema.ts";
import { drawingPaths, loosePoints, type Drawing, type Solution } from "./drawing.ts";

/** Second argument of every feature call. The tool injects it in memory from the variable name (research/03). */
export interface FeatureMeta {
  name?: string;
  /** 1-based source line of the call. */
  line?: number;
  /** Whether `name` is a variable in scope, so references can be printed with it. */
  variable?: boolean;
  /** The variables a destructured result is declared as, by key (`const { base, lid: top } = body(…)`), which name its bodies. */
  destructured?: Record<string, string>;
  /**
   * Whether the call is in another model's code, which an editor named as it names the model's own:
   * the rest holds only where that model builds apart, as `model()` builds it (`buildApart`), and the
   * call is unnamed elsewhere, e.g. where its `main` is called in a `body()` closure, whose features
   * are the running build's.
   */
  imported?: boolean;
}

// ---------- bodies ----------

/**
 * Bodies and sketches whose shapes may have been changed since they were made: a body's replicad
 * shape was read, e.g. by model code, whose replicad booleans change their arguments, and with it
 * the bodies and sketches it was made from, whose shapes it shares (research/25).
 */
const exposed = new WeakSet<Body | Sketch>();
/** The bodies and sketches each body was made from. */
const lineage = new WeakMap<Body, readonly (Body | Sketch)[]>();
const wrappers = new WeakMap<Body, AnyShape>();

function expose(x: Body | Sketch): void {
  if (exposed.has(x)) return;
  exposed.add(x);
  if (x instanceof Body) for (const from of lineage.get(x) ?? []) expose(from);
}

/** Whether a body's or sketch's shapes may have changed since it was made, so that it can't be reused (`FeatureCache`). */
export const isExposed = (x: Body | Sketch): boolean => exposed.has(x);

/**
 * A solid with history names. `shape` is the replicad shape, so a model can return a body to
 * replicad-evaluator directly (it treats any object with a `shape` as a `{ shape, name }` entry).
 * As a `Named`, a body also gives references to its feature's faces (`extrude1.side.front`).
 * Bodies don't change once made (research/25): the object is frozen, and no feature changes the
 * shapes it works on.
 */
export class Body extends Named {
  declare readonly shape: AnyShape;
  declare readonly topo: Topo;

  constructor(name: string, topo: Topo) {
    super(name);
    const shape = cast(topo.shape);
    wrappers.set(this, shape);
    // Not enumerable: replicad-evaluator spreads a returned body into its shape config.
    Object.defineProperty(this, "topo", { value: topo, enumerable: false });
    Object.defineProperty(this, "shape", { get: () => (expose(this), shape), enumerable: true });
    Object.freeze(this);
  }
}

/**
 * Checks that parameter `param` is a body of this library. A replicad shape is the likely mistake:
 * it has no history to name its faces by, and `body()` adopts it (research/11).
 */
export function expectBody(value: unknown, param: string): asserts value is Body {
  if (value instanceof Body) return;
  if (value instanceof ReplicadShape) throw new FeatureError(`${param}: a replicad shape, not a feature body; wrap it with body(…)`);
  throw new FeatureError(`${param}: expected a body, got ${value === undefined ? "nothing" : typeof value}`);
}

/** A body without faces: what a feature that made no body gives in a lenient build, so that the build goes on. */
export function emptyBody(name: string): Body {
  const o = oc();
  const compound = new o.TopoDS_Compound();
  const builder = new o.TopoDS_Builder();
  builder.MakeCompound(compound);
  builder.delete();
  return new Body(name, withTopology(compound, [], []));
}

/**
 * An image on a body's faces (research/21, "Decal"): a rectangle in a plane, which the view fills
 * with the image on the faces of the body that lie in it. The kernel never decodes the image.
 */
export interface Decal {
  /** The feature that placed it. */
  name: string;
  /** The image's bytes, or an SVG's text, as the model gave them. */
  image: Uint8Array | string;
  mimeType: string;
  /** The middle of the rectangle in world coordinates; `u` points along the image's width, `v` up its height, `normal` out of the faces. */
  center: Vec;
  u: Vec;
  v: Vec;
  normal: Vec;
  width: number;
  height: number;
}

/** The decals each body carries: its feature's, and those of the bodies it was made from (`finish`). */
const decalMap = new WeakMap<Body, readonly Decal[]>();

/** The decals a body carries (research/21, "Decal"). */
export const decalsOf = (b: Body): readonly Decal[] => decalMap.get(b) ?? [];

/** Gives a body that was just made its decals, in place of those it would carry from its inputs. */
export function setDecals(b: Body, decals: readonly Decal[]): void {
  decalMap.set(b, Object.freeze([...new Set(decals)]));
}

/**
 * A cosmetic thread (research/26, "Threads"): a helix that a view draws on a cylindrical face, as
 * Fusion's thread without "Modeled", while the face stays as it is. It starts at `origin` on the
 * axis, at `x` from it, and goes `length` along `axis`, turning `pitch` apart.
 */
export interface CosmeticThread {
  name: string;
  origin: Vec;
  axis: Vec;
  x: Vec;
  radius: number;
  pitch: number;
  length: number;
  lefthand: boolean;
  internal: boolean;
}

/** The cosmetic threads each body carries: its feature's, and those of the bodies it was made from (`finish`). */
const threadMap = new WeakMap<Body, readonly CosmeticThread[]>();

export const threadsOf = (b: Body): readonly CosmeticThread[] => threadMap.get(b) ?? [];

export function setThreads(b: Body, threads: readonly CosmeticThread[]): void {
  threadMap.set(b, Object.freeze([...new Set(threads)]));
}

/** Threads moved by a transformation, which may scale or mirror them, as their body is. */
export function movedThreads(threads: readonly CosmeticThread[], m: Matrix): CosmeticThread[] {
  const det = m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[1]! * (m[4]! * m[10]! - m[6]! * m[8]!) + m[2]! * (m[4]! * m[9]! - m[5]! * m[8]!);
  const factor = Math.cbrt(Math.abs(det));
  const unit = (v: Vec): Vec => {
    const n = Math.hypot(v[0], v[1], v[2]);
    return [v[0] / n, v[1] / n, v[2] / n];
  };
  return threads.map((t) => ({ ...t, origin: transformPoint(m, t.origin), axis: unit(transformDir(m, t.axis)), x: unit(transformDir(m, t.x)), radius: t.radius * factor, pitch: t.pitch * factor, length: t.length * factor, lefthand: det < 0 ? !t.lefthand : t.lefthand }));
}

export type { Joint, Matrix } from "./motion.ts";
/**
 * Where a body lies (research/27): the transformation from its part's own coordinates, the joints'
 * placements composed, and the joints that placed it, from the one nearest the ground to its own.
 * A body that no joint placed has none.
 */
export interface Placement {
  matrix: Matrix;
  joints: readonly Joint[];
}

const placementMap = new WeakMap<Body, Placement>();

/** Where body `b` lies; a body that no joint placed lies where it was made. */
export const placementOf = (b: Body): Placement | undefined => placementMap.get(b);

/** Gives a body that was just made its placement, in place of its first input's (`finish`). */
export function setPlacement(b: Body, placement: Placement | undefined): void {
  if (placement) placementMap.set(b, Object.freeze({ matrix: Object.freeze([...placement.matrix]), joints: Object.freeze([...placement.joints]) }));
  else placementMap.delete(b);
}

/** Whether body `b` is body `x` or was made from it, by any chain of features (`lineage`). */
export function madeFrom(b: Body, x: Body): boolean {
  const seen = new Set<Body | Sketch>();
  const visit = (y: Body | Sketch): boolean => {
    if (y === x) return true;
    if (seen.has(y) || !(y instanceof Body)) return false;
    seen.add(y);
    return (lineage.get(y) ?? []).some(visit);
  };
  return visit(b);
}

/** A body's replicad shape, for the tool, without counting it as read (`Body.shape`). */
export const shapeOf = (b: Body): AnyShape => wrappers.get(b)!;

/** A deep copy of plain data (arrays and plain objects), frozen; other values as they are. */
function frozen<T>(value: T): T {
  if (Array.isArray(value)) return Object.freeze(value.map(frozen)) as T;
  if (value !== null && typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([k, v]) => [k, frozen(v)]))) as T;
  }
  return value;
}

/**
 * A construction plane or axis that a feature made (research/26, "Construction geometry"), as the
 * plain data an origin plane or axis is: a plane's frame, an axis's origin and direction. One that
 * failed is broken, and features that use it fail.
 */
export type Datum =
  | { readonly kind: "plane"; readonly origin: Vec; readonly normal: Vec; readonly xDir: Vec }
  | { readonly kind: "axis"; readonly origin: Vec; readonly dir: Vec }
  | { readonly kind: "plane" | "axis"; readonly name: string; readonly broken: string };

const datums = new WeakSet<object>();

/** Marks what a construction feature returns as its result, frozen, which the trace then has (`TraceEntry.datum`). */
export function markDatum<D extends Datum>(d: D): D {
  datums.add(d);
  return Object.freeze(d);
}

export const isDatum = (x: unknown): x is Datum => typeof x === "object" && x !== null && datums.has(x);

/** Each sketch's regions, computed when they are first asked for. */
const arrangements = new WeakMap<Sketch, Arrangement>();

/**
 * A planar sketch: a frame and a profile of paths with named segments. The regions its curves
 * enclose are what an extrusion extrudes (research/21, "Sketch from a drawing"): `region(…)` names
 * one by the closed paths it lies inside, `filled` every region a fill covers.
 */
export class Sketch {
  readonly frame: Frame;
  readonly profile: Profile;

  /** Its frame and profile are copies, frozen as the sketch is: a sketch doesn't change once made (research/25). */
  constructor(
    readonly name: string,
    frame: Frame,
    profile: Profile,
    /** Why the sketch could not be placed, e.g. a broken plane reference. Features using it fail. */
    readonly broken?: string,
  ) {
    this.frame = frozen(frame);
    this.profile = frozen(profile);
    Object.freeze(this);
  }

  /** The regions of the plane that its curves split, bounded on every side, and the pieces of the curves. */
  get arrangement(): Arrangement {
    let a = arrangements.get(this);
    if (!a) {
      const { paths, fills } = pathsOf(this.profile);
      a = arrange(paths, fills, this.frame);
      arrangements.set(this, a);
    }
    return a;
  }

  get regions(): readonly Region[] {
    return this.arrangement.regions;
  }

  /** The region inside the loops with these ids and no other, e.g. `region("a", "b")`; `{ near: [x, y] }` last tells several such apart. */
  region(...args: (string | { near: [number, number] })[]): RegionRef {
    return regionRef(this.name, args);
  }

  /** The region whose outer boundary lies on the curves with these ids, in any order, e.g. `bounded("front", "right", "back", "left")`; `{ near: [x, y] }` last tells several such apart (research/28). */
  bounded(...args: (string | { near: [number, number] })[]): RegionRef {
    return regionRef(this.name, args, true);
  }

  /** Every region that a fill of the profile covers, e.g. the letters of a text without their holes. */
  get filled(): RegionRef {
    return new RegionRef(this.name, "filled");
  }

  /** Its path `id` as a path to sweep along, from its start to its end, e.g. `sketch2.path("route")`. */
  path(id: string): { readonly sketch: Sketch; readonly path: string } {
    return Object.freeze({ sketch: this, path: id });
  }

  /** Its straight segment `id` as an axis, from its start to its end, e.g. `sketch1.line("left")` to revolve about. */
  line(id: string): { readonly sketch: Sketch; readonly line: string } {
    return Object.freeze({ sketch: this, line: id });
  }
}

export type { Frame };

/** A profile's paths, and what is filled: a rectangle, circle or polygon is one filled loop. */
export function pathsOf(p: Profile): { paths: Path[]; fills: Fill[] } {
  if (p.kind === "paths") return { paths: p.paths, fills: p.fills };
  if (p.kind === "drawing") return { paths: drawingPaths(p), fills: [] };
  if (p.kind === "circle") {
    const [cx, cy] = p.center;
    const path: Path = { id: "circle", start: [cx + p.radius, cy], closed: true, segments: [{ id: p.id, curve: { kind: "arc", center: p.center, u: [p.radius, 0], v: [0, p.radius], from: 0, to: 2 * Math.PI } }] };
    return { paths: [path], fills: [{ loops: ["circle"], rule: "nonzero" }] };
  }
  const n = p.points.length;
  const path: Path = { id: "polygon", start: p.points[0] ?? [0, 0], closed: true, segments: p.points.map((_, i) => ({ id: p.ids[i]!, curve: { kind: "line", to: p.points[(i + 1) % n]! } })) };
  return { paths: [path], fills: [{ loops: ["polygon"], rule: "nonzero" }] };
}

/** A sketch's paths as polylines in world coordinates, e.g. for a preview; curves are sampled. */
export function outline(sketch: Sketch): { points: [number, number, number][]; closed: boolean }[] {
  const { origin, normal, xDir } = sketch.frame;
  const yDir: Vec = [normal[1] * xDir[2] - normal[2] * xDir[1], normal[2] * xDir[0] - normal[0] * xDir[2], normal[0] * xDir[1] - normal[1] * xDir[0]];
  const to3 = ([x, y]: [number, number]): [number, number, number] => [0, 1, 2].map((i) => origin[i]! + xDir[i]! * x + yDir[i]! * y) as [number, number, number];
  const { paths } = pathsOf(sketch.profile);
  const marks = Object.values(sketchPoints(sketch.profile));
  const extent = extentOf([...paths, ...marks.map((m): Path => ({ id: "", start: m, segments: [], closed: false }))]);
  const size = extent ? Math.max(extent.max[0] - extent.min[0], extent.max[1] - extent.min[1], 1e-9) : 1;
  // A point is drawn as a small cross.
  const arm = Math.max(size / 40, 0.5);
  const crosses = marks.flatMap(([x, y]) => [
    { points: [to3([x - arm, y]), to3([x + arm, y])], closed: false },
    { points: [to3([x, y - arm]), to3([x, y + arm])], closed: false },
  ]);
  return [
    ...paths.map((p) => {
      const points = samplePath(p, size / 1000).map(to3);
      // A closed path's last point is its first.
      return { points: p.closed ? points.slice(0, -1) : points, closed: p.closed };
    }),
    ...crosses,
  ];
}

/** The code that names region `index` of a sketch, e.g. for a pick in the view. */
export const pickRegion = (sketch: Sketch, index: number): RegionRef => regionCode(sketch.name, sketch.regions, index, sketch.profile.kind === "drawing");

export type Profile =
  /** Segment `ids[i]` runs from `points[i]` to the next point. */
  | { kind: "polygon"; points: [number, number][]; ids: string[] }
  | { kind: "circle"; center: [number, number]; radius: number; id: string }
  /**
   * Paths of lines, Bézier curves and arcs, e.g. of an SVG (`svg()`), what is filled, and what of the
   * source couldn't be drawn; and points by id, e.g. where an instance pattern places its instances (`points()`).
   */
  | { kind: "paths"; paths: Path[]; fills: Fill[]; warnings: string[]; error?: string; points?: Readonly<Record<string, [number, number]>> }
  /** Points, curves on them and constraints on those (`drawing()`, research/28), and once its sketch is built, how they solved. */
  | ({ kind: "drawing"; solution?: Solution } & Drawing);

/** A sketch's points by id, on its plane (`points()`). */
export const sketchPoints = (p: Profile): Readonly<Record<string, [number, number]>> => (p.kind === "paths" ? (p.points ?? {}) : p.kind === "drawing" ? loosePoints(p) : {});

/** What of a sketch's input it couldn't use, or how its drawing solved: redundant constraints, another branch. */
export const profileWarnings = (p: Profile): readonly string[] => (p.kind === "paths" ? p.warnings : p.kind === "drawing" ? (p.solution?.warnings ?? []) : []);

// ---------- build context and trace ----------

export interface RefDiagnostic {
  param: string;
  /** The body the reference was resolved against, or the sketch for a region. */
  body: string;
  kind: Kind | "region";
  /** Indices of the entities it resolved to, in the body's face or edge order, or the sketch's regions. */
  matches: number[];
  /** Position in an array parameter. */
  index?: number;
  code: string;
  status: "ok" | "missing" | "ambiguous";
  message?: string;
  /** Replacement code, offered to the user. */
  suggestion?: string;
  /**
   * Where a reference to one of several pieces or edges resolved to (`at`, if it did), which an
   * editor keeps beside the code by `key` and gives the next build (`BuildOptions.points`) to check
   * it by (research/24-piece-names.md); without `at`, the point it was checked by stays.
   */
  point?: { key: string; at?: Vec };
  /** It resolved only together with its parameter's other references, e.g. two piece numbers that swapped (`combine` in refs.ts). */
  combined?: true;
}

export interface TraceEntry {
  name: string;
  type: string;
  line?: number;
  variable: boolean;
  status: "ok" | "broken" | "failed";
  message?: string;
  refs: RefDiagnostic[];
  /** Bodies visible before this feature ran (the rollback state for picking). */
  before: Body[];
  /** The bodies it consumed, e.g. an extrusion's target (`inputs` of its definition). */
  inputs: Body[];
  /** The sketches among its parameters, e.g. an extrusion's profile. */
  sketches: Sketch[];
  /** The feature's result, if it is a body; the first of several bodies. */
  result?: Body;
  /** All bodies the feature made, e.g. several adopted with `body()`. */
  results: Body[];
  /** Bodies visible after this feature ran. */
  after: Body[];
  /** The variables its bodies are declared as, if several. */
  names?: string[];
  /** The feature's result, if it is a sketch. */
  sketch?: Sketch;
  /** The feature's result, if it is a construction plane or axis. */
  datum?: Datum;
  /** What of its input it couldn't use, e.g. an SVG's elements that aren't drawn. */
  warnings?: string[];
  /** Milliseconds the feature took, and how many of them went into naming its result's faces and edges. */
  ms: number;
  namingMs: number;
  /** Whether its result is an earlier build's (research/25): it didn't run. */
  cached: boolean;
  /** Milliseconds it took when it last ran: `ms`, or for a cached one the build's that made the result. */
  cost: number;
  /** The names of the bodies and sketches among its arguments, consumed or only read. */
  uses: string[];
}

/** How a build runs; the tool passes them to `beginBuild`. */
export interface BuildOptions {
  /** Lenient: a failing feature passes its input through and is reported, as in a CAD timeline. Strict: it throws. */
  lenient: boolean;
  /** Called with a feature's trace entry when it starts and when it is done, e.g. for an editor's progress (research/23). */
  onFeature?: (entry: TraceEntry, done: boolean) => void;
  /** Where references resolved to in earlier builds, by `RefDiagnostic.point.key`; a reference with a point in the code keeps that. */
  points?: Readonly<Record<string, readonly number[]>>;
  /** Results of earlier builds to reuse, and to keep this build's in (research/25); lenient builds only. */
  cache?: FeatureCache;
  /** Reuses the cache's results without keeping this build's, e.g. for a trial build. */
  cacheReadOnly?: boolean;
  /**
   * A line of the model: the build stops before the first feature called on it or after it, e.g. the
   * first one past an editor's timeline marker (research/23, "Building up to the marker"); it throws
   * `BuildStopped`. Only calls that know their line count, as an editor's preparation gives them.
   */
  stopAt?: number;
}

/**
 * The points of feature `name`'s references (`BuildOptions.points`), which resolving them reads
 * besides its arguments (research/24-piece-names.md): a cached call is reused only with the same.
 */
function pointsOf(name: string): [string, readonly number[]][] | undefined {
  const all = context.points;
  if (!all) return undefined;
  const prefix = `${name} `;
  const own = Object.entries(all).filter(([k]) => k.startsWith(prefix));
  return own.length ? own.sort(([a], [b]) => (a < b ? -1 : 1)) : undefined;
}

/** What a build throws where it stops (`BuildOptions.stopAt`). */
export class BuildStopped extends Error {
  constructor(readonly line: number) {
    super(`the build stopped before line ${line}`);
  }
}

interface BuildContext extends BuildOptions {
  trace: TraceEntry[];
  /** Bodies not consumed by a later feature, in creation order. */
  live: Body[];
  counts: Map<string, number>;
  /** How many calls of each name ran so far, for the cache's places. */
  places: Map<string, number>;
  /** The feature names printed by each running call, innermost last, for the cache. */
  printing: [string, string][][];
  /** The line it stopped before (`stopAt`). */
  stoppedAt?: number;
  /** Whether it builds another model apart (`buildApart`), whose names its code gives (`FeatureMeta.imported`). */
  apart?: boolean;
}

const newContext = (options: BuildOptions): BuildContext => ({ ...options, trace: [], live: [], counts: new Map(), places: new Map(), printing: [] });

let context = newContext({ lenient: false });

/** How the running build prints a feature name: as its variable if a feature so far has one, else through `ref`. */
const printName = (feature: string) => (context.trace.some((t) => t.variable && (t.name === feature || t.names?.includes(feature))) ? feature : refForm(feature));

/**
 * Runs `run`, e.g. another model's `main` that `model()` calls, as a build of its own: strict,
 * without the running build's cache, points, progress or line to stop at, which are the running
 * model's, and with a trace and names of its own, so that its features neither show in the running
 * build's trace nor count for its names; they are those its code gives (`FeatureMeta.imported`). A
 * feature of it that fails fails it, named in the message.
 */
export function buildApart<T>(run: () => T): T {
  const outer = context;
  context = { ...newContext({ lenient: false }), apart: true };
  try {
    return run();
  } catch (error) {
    const failed = context.trace.find((t) => t.status !== "ok");
    const message = error instanceof Error ? error.message : String(error);
    throw new FeatureError(failed ? `${failed.name}: ${message}` : message);
  } finally {
    context = outer;
  }
}

/** Starts a build: resets names and the trace. The tool calls it before every evaluation. */
export function beginBuild(options: BuildOptions): void {
  context = newContext(options);
  options.cache?.begin(options.cacheReadOnly ?? false);
  setFeaturePrinter((feature) => {
    const printed = printName(feature);
    for (const calls of context.printing) calls.push([feature, printed]);
    return printed;
  });
}

/** The call that made each feature's result, to run again elsewhere, e.g. as an instance of a feature pattern. */
const calls = new WeakMap<object, { definition: FeatureDefinition<Record<string, unknown>, unknown>; params: Record<string, unknown>; name: string }>();

/** The call that made `result`, a feature's result, if it is one. */
export const callOf = (result: unknown) => (typeof result === "object" && result !== null ? calls.get(result) : undefined);

/**
 * Runs a feature's build again with other parameters, as feature `name`, outside the build's trace:
 * its references resolve against the bodies it gets, and a broken one throws as it would.
 */
export function rerun(definition: FeatureDefinition<Record<string, unknown>, unknown>, params: Record<string, unknown>, name: string): unknown {
  return definition.build(params, makeContext(name, []), {});
}

/** Feature definitions whose calls may be reused: those whose result depends on their arguments alone, the library's own. */
const reusable = new WeakSet<object>();

/** Marks a feature's calls as reusable (`FeatureCache`): its result must depend on its arguments, name and printed names alone, and it must change none of them. */
export function markReusable<F extends { readonly definition: object }>(feature: F): F {
  reusable.add(feature.definition);
  return feature;
}

/** The line the current build stopped before, if it stopped (`BuildOptions.stopAt`). */
export function stoppedAt(): number | undefined {
  return context.stoppedAt;
}

export function currentTrace(): readonly TraceEntry[] {
  return context.trace;
}

export function liveBodies(): readonly Body[] {
  return context.live;
}

export class FeatureError extends Error {
  constructor(
    message: string,
    readonly refs: RefDiagnostic[] = [],
    /** What it gives in a lenient build in place of its input or fallback, e.g. a sketch that failed with its drawing as written. */
    readonly result?: unknown,
  ) {
    super(message);
  }
}

/** What a feature's build function gets besides its parameters. */
export interface FeatureContext {
  name: string;
  /**
   * Resolves a reference parameter against a body, recording its status; throws a FeatureError if
   * it is broken. `multi`: whether it takes several entities, or a test of whether several are as
   * good as one, e.g. pieces of a face in one plane for a sketch on it.
   */
  resolve(body: Body, param: string, refs: Ref | Ref[], multi: boolean | ((shapes: Shape[]) => boolean)): Shape[];
  /** The indices of the regions of `sketch` that parameter `param` names, all of one if it names none; throws a FeatureError if it is broken. */
  resolveRegions(sketch: Sketch, param: string, refs: unknown): number[];
}

const suggestionCode = (topo: Topo, kind: Kind, shapes: Shape[]) => shapes.map((s) => String(capture(topo, kind, s))).join(", ");

function makeContext(name: string, diagnostics: RefDiagnostic[]): FeatureContext {
  return {
    name,
    resolve(body, param, input, multi) {
      const topo = body.topo;
      const list = Array.isArray(input) ? input : [input];
      const invalid = list.findIndex((r) => !(r instanceof Ref));
      if (invalid >= 0) {
        const code = String(list[invalid]);
        const at = Array.isArray(input) ? { index: invalid } : {};
        diagnostics.push({ param, body: body.name, kind: "face", matches: [], ...at, code, status: "missing", message: `${param}: ${code} is not a reference` });
        throw new FeatureError(`${param}: ${code} is not a reference`, diagnostics);
      }
      const alike = typeof multi === "function" ? multi : undefined;
      const pointKey = (r: Ref) => `${name} ${r.key}`;
      const at = (r: Ref): Vec | undefined => {
        const p = context.points?.[pointKey(r)];
        return p?.length === 3 ? [p[0]!, p[1]!, p[2]!] : undefined;
      };
      const withPoints = (list as Ref[]).map((r) => {
        const p = r.near ? undefined : at(r);
        return p ? new Ref(r.kind, r.names, p) : r;
      });
      const resolved = resolveAll(topo, withPoints, multi !== false);
      let { whole } = resolved;
      const { parts } = resolved;
      if (alike && "ok" in whole && whole.ok.length > 1 && !alike(whole.ok)) {
        const why = `${whole.ok.length} entities match ${list.map(String).join(", ")}`;
        whole = { ambiguous: whole.ok, why };
        parts.forEach((r, i) => "ok" in r && (parts[i] = { ambiguous: r.ok, why }));
      }
      parts.forEach((r, index) => {
        const ok = "ok" in whole || "ok" in r;
        const kind = list[index]!.kind;
        const matches = ("ok" in r ? r.ok : "ambiguous" in r ? r.ambiguous : []).map((e) => indexOf(topo, kind, e));
        const status = ok ? "ok" : "missing" in r ? "missing" : "ambiguous";
        const d: RefDiagnostic = { param, body: body.name, kind, matches, ...(Array.isArray(input) ? { index } : {}), code: String(list[index]), status, ...(ok && !("ok" in r) ? { combined: true as const } : {}) };
        const written = list[index]!;
        if (!written.near && (r.pieces || at(written))) d.point = { key: pointKey(written), ...("ok" in r && r.pieces ? { at: weighted(r.ok, kind) } : {}) };
        if (!ok && !("ok" in r)) {
          d.message = "missing" in r ? r.missing : r.why;
          if (r.suggestion) d.suggestion = suggestionCode(topo, kind, r.suggestion);
        }
        diagnostics.push(d);
      });
      if ("ok" in whole) return whole.ok;
      throw new FeatureError(diagnostics.filter((d) => d.param === param && d.message).map((d) => d.message).join("; "), diagnostics);
    },
    resolveRegions(sketch, param, input) {
      const regions = sketch.regions;
      if (input === undefined) {
        if (regions.length === 1) return [0];
        throw new FeatureError(regions.length ? `${sketch.name} has ${regions.length} profiles: select which to use` : `${sketch.name} encloses no profile: none of its curves close`);
      }
      const list = Array.isArray(input) ? (input as unknown[]) : [input];
      if (!list.length) throw new FeatureError(`${param}: select at least one profile`);
      const out = new Set<number>();
      list.forEach((r, i) => {
        const at = Array.isArray(input) ? { index: i } : {};
        const d: RefDiagnostic = { param, body: sketch.name, kind: "region", matches: [], ...at, code: String(r), status: "missing" };
        diagnostics.push(d);
        if (!(r instanceof RegionRef)) return void (d.message = `${param}: ${String(r)} is not a profile of a sketch`);
        if (r.sketch !== sketch.name) return void (d.message = `${param}: ${String(r)} is a profile of ${r.sketch}, not of ${sketch.name}`);
        const res = resolveRegion(regions, r);
        const code = (indices: number[]) => indices.map((k) => String(regionCode(sketch.name, regions, k, sketch.profile.kind === "drawing"))).join(", ");
        if ("ok" in res) {
          d.status = "ok";
          d.matches = res.ok;
          for (const k of res.ok) out.add(k);
        } else if ("ambiguous" in res) {
          Object.assign(d, { status: "ambiguous", matches: res.ambiguous, message: res.why, suggestion: code(res.suggestion) });
        } else {
          d.message = res.missing;
          if (res.suggestion) d.suggestion = code(res.suggestion);
        }
      });
      const broken = diagnostics.filter((d) => d.param === param && d.status !== "ok");
      if (broken.length) throw new FeatureError(broken.map((d) => d.message).join("; "), diagnostics);
      return [...out].sort((a, b) => a - b);
    },
  };
}

export interface FeatureDefinition<P extends Record<string, unknown>, R> {
  /** Function name in code, e.g. "extrude". */
  type: string;
  label: string;
  icon: string;
  params: { [K in keyof P]-?: ParamSpec };
  /** What hovering it shows in an editor (`FeatureSchema.hover`); every feature has to choose. */
  hover: "faces" | "difference";
  /** Bodies this call consumes; one of them is passed through when the feature fails in a lenient build. */
  inputs?(params: P): (Body | undefined)[];
  /** The result in a lenient build when the feature fails and has no input body to pass through. */
  fallback?(params: P, name: string, message: string, meta: FeatureMeta): R;
  /** The result in a lenient build when the feature fails, in place of its first input, e.g. that input among several bodies it makes. */
  failed?(inputs: Body[], name: string, meta: FeatureMeta): R | undefined;
  build(params: P, ctx: FeatureContext, meta: FeatureMeta): R;
}

export type Feature<P extends Record<string, unknown>, R> = ((params: P, meta?: FeatureMeta) => R) & { readonly definition: FeatureDefinition<P, R> };

export function defineFeature<P extends Record<string, unknown>, R extends Body | Sketch | Record<string, Body> | Datum>(def: FeatureDefinition<P, R>): Feature<P, R> {
  const call = (params: P, given: FeatureMeta = {}): R => {
    const meta = given.imported && !context.apart ? {} : given;
    if (context.stopAt !== undefined && meta.line !== undefined && meta.line >= context.stopAt) {
      // The features it doesn't reach keep their results for a later build that does.
      if (!context.cacheReadOnly) context.cache?.stopped();
      context.stoppedAt = meta.line;
      throw new BuildStopped(meta.line);
    }
    const count = (context.counts.get(def.type) ?? 0) + 1;
    context.counts.set(def.type, count);
    const name = meta.name ?? `${def.type}${meta.line !== undefined ? `@L${meta.line}` : ""}#${count}`;
    const uses = new Set<Body | Sketch>();
    // The arguments as they are now, also when the model changes them later, and the points its references resolve by; and what the result may depend on besides them.
    const key = argsKey([params, meta.destructured, pointsOf(name)], uses);
    const entry: TraceEntry = { name, type: def.type, variable: meta.variable ?? false, status: "ok", refs: [], before: [...context.live], inputs: [], sketches: Object.values(params ?? {}).filter((v): v is Sketch => v instanceof Sketch), results: [], after: [], ms: 0, namingMs: 0, cached: false, cost: 0, uses: [...uses].map((u) => u.name) };
    if (meta.line !== undefined) entry.line = meta.line;
    if (meta.destructured) entry.names = Object.values(meta.destructured);
    context.trace.push(entry);
    const { onFeature } = context;
    onFeature?.(entry, false);
    const inputs = (def.inputs?.(params) ?? []).filter((b): b is Body => b instanceof Body);
    entry.inputs = inputs;
    const place = `${name}#${(context.places.get(name) ?? 0) + 1}`;
    context.places.set(name, (context.places.get(name) ?? 0) + 1);
    const cache = context.cache && context.lenient && reusable.has(def) && key !== undefined ? context.cache : undefined;
    const t0 = performance.now();
    const naming0 = namingTime.ms;
    const timed = () => {
      entry.ms = performance.now() - t0;
      entry.namingMs = namingTime.ms - naming0;
    };
    let outcome: Outcome;
    const record = cache?.find(place, def, key!, printName);
    if (record) {
      timed();
      outcome = record.outcome;
      Object.assign(entry, { cached: true, cost: record.cost, refs: [...outcome.refs] });
      cache!.stats.reused++;
    } else {
      const printed: [string, string][] = [];
      // Only the library's own errors are known to come again with the same arguments; others, e.g. running out of memory, may not.
      let keep = true;
      context.printing.push(printed);
      const traced = context.trace.length;
      const liveAtStart = context.live;
      try {
        outcome = { status: "ok", refs: entry.refs, value: def.build(params, makeContext(name, entry.refs), meta), failed: false };
        if (typeof outcome.value === "object" && outcome.value !== null) calls.set(outcome.value, { definition: def as unknown as FeatureDefinition<Record<string, unknown>, unknown>, params, name });
        timed();
      } catch (error) {
        timed();
        const status = error instanceof FeatureError && error.refs.some((r) => r.status !== "ok") ? "broken" : "failed";
        const message = error instanceof Error ? error.message : String(error);
        const given = error instanceof FeatureError ? (error.result as R | undefined) : undefined;
        const passThrough = given ?? def.failed?.(inputs, name, meta) ?? inputs[0] ?? def.fallback?.(params, name, message, meta);
        if (!context.lenient || !passThrough) {
          Object.assign(entry, { status, message, cost: entry.ms, after: [...context.live] });
          onFeature?.(entry, true);
          throw error;
        }
        outcome = { status, message, refs: entry.refs, value: passThrough, failed: true };
        keep = error instanceof FeatureError;
      } finally {
        context.printing.pop();
      }
      // Features it called, e.g. in a body() closure, are in the trace and count for later features' names, so reusing it would leave them out.
      if (context.trace.length !== traced) {
        keep = false;
        // The bodies they made are its own, e.g. those of a model it adopts (research/27): its results stand for them, and only they are visible after it.
        context.live = context.live.filter((b) => liveAtStart.includes(b));
      }
      // It changed its arguments, e.g. a closure changed a value from outside: reusing it would leave that out.
      if (keep && cache && argsKey([params, meta.destructured, pointsOf(name)], new Set()) !== key) keep = false;
      entry.cost = entry.ms;
      if (cache) {
        cache.stats.ran++;
        // A sketch the same as one an earlier build made is that one, so that its users can be reused ("early cutoff").
        if (outcome.value instanceof Sketch) outcome.value = cache.same(place, outcome.value) ?? outcome.value;
        if (keep) cache.add(place, { definition: def, key: key!, printed, outcome, cost: entry.cost });
      }
    }
    return finish(entry, outcome, uses) as R;
  };
  return Object.assign(call, { definition: def });
}

/** Completes a call's trace entry and the build's live bodies from its outcome, and gives what the call returns. */
function finish(entry: TraceEntry, outcome: Outcome, uses: Set<Body | Sketch> | undefined): unknown {
  const { onFeature } = context;
  if (outcome.failed) {
    entry.status = outcome.status;
    // A failed sketch is still shown where it can be, e.g. a drawing as written with its conflicts.
    if (outcome.value instanceof Sketch) entry.sketch = outcome.value;
    if (outcome.message !== undefined) entry.message = outcome.message;
    entry.after = [...context.live];
    onFeature?.(entry, true);
    return outcome.value;
  }
  if (isDatum(outcome.value)) {
    entry.datum = outcome.value;
    entry.after = [...context.live];
    onFeature?.(entry, true);
    return outcome.value;
  }
  // A plain object of bodies is new in every call, as the model may change it.
  const result = outcome.value instanceof Body || outcome.value instanceof Sketch ? outcome.value : { ...(outcome.value as Record<string, Body>) };
  if (result instanceof Sketch) {
    entry.sketch = result;
    const warnings = profileWarnings(result.profile);
    if (warnings.length) entry.warnings = [...warnings];
  }
  const bodies = result instanceof Body ? [result] : result instanceof Sketch ? [] : Object.values(result);
  if (uses) for (const b of bodies) if (!lineage.has(b)) lineage.set(b, [...uses]);
  // A body keeps the decals of the bodies it was made from, unless its feature gave it its own (research/21, "Decal").
  for (const b of bodies) if (!decalMap.has(b)) setDecals(b, entry.inputs.flatMap(decalsOf));
  for (const b of bodies) if (!threadMap.has(b)) setThreads(b, entry.inputs.flatMap(threadsOf));
  // And where its first input lies, e.g. a fillet of a placed part moves with its joints (research/27).
  for (const b of bodies) if (!placementMap.has(b) && entry.inputs[0]) setPlacement(b, placementOf(entry.inputs[0]));
  if (bodies.length > 0) {
    entry.result = bodies[0]!;
    entry.results = bodies;
    context.live = [...context.live.filter((b) => !entry.inputs.includes(b)), ...bodies];
  }
  entry.after = [...context.live];
  onFeature?.(entry, true);
  return result;
}


/** The index of `e` in a body, for picking. */
export function entityIndex(b: Body, kind: Kind, e: Shape): number {
  return indexOf(b.topo, kind, e);
}

/** The reference the GUI writes for entity `index` of body `b`, picked at `point` (research/24-piece-names.md). */
export function pick(b: Body, kind: Kind, index: number, point?: Vec): Ref {
  const e = entities(b.topo, kind)[index];
  if (!e) throw new Error(`pick: ${b.name} has no ${kind} ${index}`);
  return capture(b.topo, kind, e, point);
}
