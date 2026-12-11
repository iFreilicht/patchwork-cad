/**
 * Drawings (research/28): points by id, curves on them by id, and constraints and dimensions on
 * those, solved by FreeCAD's PlaneGCS. Curves that meet share a point. The positions as written are
 * the solver's starting guesses, which pick the solution's branch. Projected curves, model edges that
 * their sketch projects onto its plane, stay where they are projected. No kernel code: the editor
 * solves drags with it on the page.
 */
import type { SketchParam, SketchPrimitive } from "@salusoft89/planegcs";
import { GcsWrapper } from "@salusoft89/planegcs/dist/sketch/gcs_wrapper.js";
import { Algorithm, DebugMode, SolveStatus } from "@salusoft89/planegcs/dist/planegcs_dist/enums.js";
import type { GcsSystem } from "@salusoft89/planegcs/dist/planegcs_dist/gcs_system.js";
import { distanceToEllipse, ellipseOf, nearestOnSpline, runOnEllipse, sampleCurve, splineDomain, type Curve as PathCurve, type Ellipse, type Path, type Point as SketchPoint } from "./curves.ts";
import type { Profile } from "./feature.ts";

export type Point = [number, number];

export interface CurveOptions {
  /** A construction curve encloses no region; a line of one can still be an axis (`sketch1.line("diagonal")`). */
  construction?: boolean;
}

/** `projected`: it is a model edge's projection (`project()`), whose points and radius are fixed. */
export type DrawingCurve =
  /** From its first point to its second. */
  | { kind: "line"; points: [string, string]; construction?: boolean; projected?: true }
  /** About its first point, counterclockwise from its second to its third. */
  | { kind: "arc"; points: [string, string, string]; construction?: boolean; projected?: true }
  /** About its point; the radius is a starting guess, as positions are. */
  | { kind: "circle"; points: [string]; radius: number; construction?: boolean; projected?: true }
  /** An edge of a body (`project()`), which its sketch projects onto its plane when it builds, into one of the others. */
  | { kind: "project"; points: string[]; body: unknown; edge: unknown; construction?: boolean; projected?: never }
  /**
   * A projected edge that is none of them: an ellipse or an elliptical arc (an `arc` segment), a B-spline (a `spline`
   * one) from `start`, or an edge seen end on, which has no `segment` and is a point (research/28, "Projected geometry").
   */
  | { kind: "curve"; points: string[]; start?: Point; segment?: PathCurve; construction?: boolean; projected: true };

export type RelationKind = "fix" | "horizontal" | "vertical" | "parallel" | "perpendicular" | "collinear" | "equal" | "tangent" | "on" | "midpoint" | "symmetric";
export type DimensionKind = "distance" | "horizontalDistance" | "verticalDistance" | "radius" | "diameter" | "angle" | "offset";

export interface DimensionOptions {
  /** Where its label is drawn, on the sketch's plane; the library ignores it. */
  at?: Point;
}

/** A constraint on points and curves by id; a dimension's value, if it has one, drives it, else it is driven: shown, not solved for. */
export interface DrawingConstraint {
  kind: RelationKind | DimensionKind;
  refs: string[];
  value?: number;
  at?: Point;
}

export interface Drawing {
  points: Record<string, Point>;
  curves: Record<string, DrawingCurve>;
  constraints: DrawingConstraint[];
}

export const DIMENSIONS: readonly DimensionKind[] = ["distance", "horizontalDistance", "verticalDistance", "radius", "diameter", "angle", "offset"];
export const isDimension = (c: DrawingConstraint): boolean => (DIMENSIONS as readonly string[]).includes(c.kind);

// ---------- writing a drawing ----------

const curveOptions = (o: CurveOptions | undefined) => (o?.construction ? { construction: true } : {});

/** A line from point `from` to point `to`, by their ids. */
export const line = (from: string, to: string, options?: CurveOptions): DrawingCurve => ({ kind: "line", points: [from, to], ...curveOptions(options) });

/** An arc about point `center`, counterclockwise from point `from` to point `to`. */
export const arc = (center: string, from: string, to: string, options?: CurveOptions): DrawingCurve => ({ kind: "arc", points: [center, from, to], ...curveOptions(options) });

/** A circle about point `center` (`circle("m", 4)`), its radius a starting guess, which a `radius` or `diameter` dimension drives. */
export const circleCurve = (center: string, radius: number, options?: CurveOptions): DrawingCurve => ({ kind: "circle", points: [center], radius, ...curveOptions(options) });

/**
 * An edge of body `body` projected onto the sketch's plane, in every build (research/28, "Projected
 * geometry"): `edge1: project(extrude1, edge(extrude1.end, extrude1.side.front))`. Its points are
 * fixed, named by the curve's id: `edge1.start`, `edge1.end` and, of a circle or an ellipse,
 * `edge1.center`.
 */
export const project = (body: unknown, edge: unknown, options?: CurveOptions): DrawingCurve => ({ kind: "project", points: [], body, edge, ...curveOptions(options) });

/** The points of projected curves, which are where they are projected: no constraint or drag moves them. */
export const projectedPoints = (d: Pick<Drawing, "curves">): Set<string> => new Set(Object.values(d.curves ?? {}).flatMap((c) => (c?.projected ? c.points : [])));

const relation =
  (kind: RelationKind) =>
  (...refs: string[]): DrawingConstraint => ({ kind, refs });

/** Fixes a point, or a curve's points and a circle's radius, where they are written. */
export const fix = (id: string): DrawingConstraint => ({ kind: "fix", refs: [id] });
/** A horizontal line, or two points at the same height. */
export const horizontal = relation("horizontal");
/** A vertical line, or two points above one another. */
export const vertical = relation("vertical");
export const parallel = relation("parallel");
export const perpendicular = relation("perpendicular");
/** Two lines on one line. */
export const collinear = relation("collinear");
/** Two lines as long, or two circles or arcs of the same radius. */
export const equal = relation("equal");
/** Two curves tangent where they meet, running the way they run as written, or anywhere, if they don't share a point. */
export const tangent = relation("tangent");
/** A point on a curve. */
export const on = relation("on");
/** A point in the middle of a line. */
export const midpoint = relation("midpoint");
/** Two points mirrored about a line. */
export const symmetric = relation("symmetric");

/**
 * A dimension's call: its value, then options, or options alone. A value passed as `undefined`, e.g.
 * a misspelt parameter, is kept, and fails the sketch, rather than making the dimension driven.
 */
function dimension(kind: DimensionKind, refs: string[], rest: unknown[]): DrawingConstraint {
  const isOptions = (x: unknown): x is DimensionOptions => typeof x === "object" && x !== null && !Array.isArray(x);
  const [first, second] = rest;
  const options = isOptions(first) ? first : isOptions(second) ? second : undefined;
  return { kind, refs, ...(rest.length && !isOptions(first) ? { value: first as number } : {}), ...(options?.at ? { at: options.at } : {}) };
}

type Dimension<N extends number> = N extends 1 ? (curve: string, ...value: [] | [number | DimensionOptions] | [number, DimensionOptions]) => DrawingConstraint : (a: string, b: string, ...value: [] | [number | DimensionOptions] | [number, DimensionOptions]) => DrawingConstraint;

/** The distance of two points, a point and a line, or two parallel lines; without a value it is driven. */
export const distance: Dimension<2> = (a, b, ...rest) => dimension("distance", [a, b], rest);
/** How far point `b` lies beside point `a`, on the side it is written on. */
export const horizontalDistance: Dimension<2> = (a, b, ...rest) => dimension("horizontalDistance", [a, b], rest);
/** How far point `b` lies above or below point `a`, on the side it is written on. */
export const verticalDistance: Dimension<2> = (a, b, ...rest) => dimension("verticalDistance", [a, b], rest);
export const radius: Dimension<1> = (curve, ...rest) => dimension("radius", [curve], rest);
export const diameter: Dimension<1> = (curve, ...rest) => dimension("diameter", [curve], rest);
/** The angle in degrees between line `a`'s direction and line `b`'s, turning the way it turns as written. */
export const angle: Dimension<2> = (a, b, ...rest) => dimension("angle", [a, b], rest);
/**
 * Curves offset from others by one distance, each copy's id with its original's (research/28,
 * "Offset"): `offset({ inner1: "front", inner2: "right" }, 2)`. A copy of a line is parallel to it, a
 * copy of an arc or a circle about its centre, on the side it is written on.
 */
export const offset = (copies: Readonly<Record<string, string>>, ...rest: [] | [number | DimensionOptions] | [number, DimensionOptions]): DrawingConstraint =>
  dimension("offset", typeof copies === "object" && copies !== null ? Object.entries(copies).flat() : [], rest);

/** Whether a constraint drives the solution: every relation, and a dimension with a value. */
export const drives = (c: DrawingConstraint): boolean => !isDimension(c) || "value" in c;

/**
 * A profile of points by id, curves on them by id, and constraints and dimensions on those, solved
 * when its sketch is built (research/28): `drawing({ points: { o: [0, 0], a: [40, 0] }, curves:
 * { front: line("o", "a") }, constraints: [horizontal("front"), distance("o", "a", w)] })`. Its
 * curves' ids name the faces they sweep, as segment ids do (`extrude1.side.front`).
 */
export function drawing({ points = {}, curves = {}, constraints = [] }: Partial<Drawing> = {}): Profile {
  return { kind: "drawing", points, curves, constraints };
}

// ---------- the solver ----------

/** A drawing that can't be solved, or isn't a drawing; the sketch fails with it. */
export class DrawingError extends Error {}

interface Module {
  GcsSystem: new () => GcsSystem;
}

let solverModule: Module | undefined;
let wrapper: GcsWrapper | undefined;
let brokenBy: string | undefined;
/** The solver's memory as it was when it was set, which each solve starts from. */
let initial: { memory: WebAssembly.Memory; bytes: Uint8Array } | undefined;

/**
 * Sets the PlaneGCS module the library solves drawings with, as `setOC` sets OCCT: what
 * `init_planegcs_module()` of `@salusoft89/planegcs` resolves to. A host sets it before a build;
 * drawings without constraints need none. With its `memory` (`planeGCSOptions`), each solve starts
 * from the memory the module started with: PlaneGCS orders by memory addresses, and from a drawing
 * between two solutions, which one it finds would depend on what it solved before (research/28,
 * "Determinism").
 */
export function setPlaneGCS(module: unknown, memory?: WebAssembly.Memory): void {
  solverModule = module as Module;
  wrapper = undefined;
  brokenBy = undefined;
  initial = memory ? { memory, bytes: new Uint8Array(memory.buffer).slice() } : undefined;
}

/**
 * Options for `init_planegcs_module` that instantiate it from `wasm`, its URL or bytes, and keep its
 * memory, for `setPlaneGCS`: `const o = planeGCSOptions(url); setPlaneGCS(await init_planegcs_module(o), o.memory())`.
 */
export function planeGCSOptions(wasm: string | URL | BufferSource): { instantiateWasm: (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void) => object; memory: () => WebAssembly.Memory | undefined } {
  let memory: WebAssembly.Memory | undefined;
  const instantiate = async (imports: WebAssembly.Imports) => {
    if (typeof wasm !== "string" && !(wasm instanceof URL)) return (await WebAssembly.instantiate(wasm, imports)).instance;
    const bytes = await (await fetch(wasm)).arrayBuffer();
    return (await WebAssembly.instantiate(bytes, imports)).instance;
  };
  return {
    instantiateWasm(imports, done) {
      void instantiate(imports).then((instance) => {
        memory = Object.values(instance.exports).find((x): x is WebAssembly.Memory => x instanceof WebAssembly.Memory);
        done(instance);
      });
      return {};
    },
    memory: () => memory,
  };
}

/** Solve from here as from the start: the solver's memory as it was set, if the host gave it, and a new system in it. */
function fromStart(): void {
  if (!initial || brokenBy) return;
  // What the last solve made is released while the memory still holds it.
  try {
    wrapper?.clear_data();
    (wrapper?.gcs as { delete?: () => void } | undefined)?.delete?.();
  } catch {
    // Already gone with its module.
  }
  wrapper = undefined;
  const heap = new Uint8Array(initial.memory.buffer);
  heap.set(initial.bytes);
  heap.fill(0, initial.bytes.length);
}

/** Why the solver can't be used any more, e.g. it ran out of its fixed memory: a host then sets a new module. */
export const solverBroken = (): string | undefined => brokenBy;

function gcs(): GcsWrapper {
  if (brokenBy) throw new DrawingError(`the constraint solver stopped (${brokenBy}); it is loaded again for the next build`);
  if (!solverModule) throw new DrawingError("no constraint solver: the host sets PlaneGCS with setPlaneGCS()");
  if (!wrapper) {
    wrapper = new GcsWrapper(new solverModule.GcsSystem(), solverModule as never);
    wrapper.debug_mode = DebugMode.NoDebug;
  }
  return wrapper;
}

/** Runs `f` with the solver; an abort of its module, e.g. out of its fixed memory, breaks it until a host sets a new one. */
function withSolver<T>(f: (w: GcsWrapper) => T): T {
  const w = gcs();
  try {
    return f(w);
  } catch (error) {
    if (error instanceof DrawingError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    // An abort ends the module; an error of the wrapper's own, e.g. an id it already has, ends only this solve.
    if (!(error instanceof WebAssembly.RuntimeError) && !/abort|OOM|memory/i.test(message)) throw new DrawingError(`the constraint solver failed: ${message}`);
    brokenBy = message;
    wrapper = undefined;
    throw new DrawingError(/OOM|memory/i.test(message) ? "the drawing is too large for the constraint solver" : `the constraint solver failed: ${message}`);
  }
}

type Kind = "point" | "line" | "arc" | "circle" | "curve";

// Projected curves that are none of line, arc and circle.

/** What a curve is called in a message: a projected `curve` is an ellipse, an elliptical arc, a B-spline or a point. */
function shapeName(c: DrawingCurve): string {
  if (c.kind !== "curve") return c.kind === "project" ? "edge" : c.kind;
  if (!c.segment) return "point";
  if (c.segment.kind === "arc") return Math.abs(c.segment.to - c.segment.from) >= 2 * Math.PI - 1e-9 ? "ellipse" : "elliptical arc";
  return c.segment.kind === "spline" ? "B-spline" : c.segment.kind;
}

/** The ellipse of a projected ellipse or elliptical arc: the solver takes the arc as its whole ellipse, as it takes a projected arc as its circle. */
const ellipseOfCurve = (c: DrawingCurve): Ellipse | undefined => (c.kind === "curve" && c.segment?.kind === "arc" ? ellipseOf(c.segment) : undefined);

const splineOfCurve = (c: DrawingCurve) => (c.kind === "curve" && c.segment?.kind === "spline" ? c.segment : undefined);

/**
 * A B-spline's parameter as the solver has it: from 0, and as long as four times its control polygon, so that a step along
 * it costs as little as a step of a point, and a point put on the spline from beside it moves to its nearest point, rather
 * than the parameter running on (an unscaled one ran far and failed to).
 */
function solverParameter(c: Extract<PathCurve, { kind: "spline" }>): (t: number) => number {
  const [t0, t1] = splineDomain(c);
  const length = c.poles.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - c.poles[i]![0], p[1] - c.poles[i]![1]), 0);
  const scale = length > 0 && t1 > t0 ? (4 * length) / (t1 - t0) : 1;
  return (t) => (t - t0) * scale;
}

/** An offset's refs as pairs: each copy with its original. */
export const offsetPairs = (c: DrawingConstraint): [string, string][] => Array.from({ length: Math.floor(c.refs.length / 2) }, (_, i) => [c.refs[2 * i]!, c.refs[2 * i + 1]!]);

const fmt = (c: DrawingConstraint) =>
  c.kind === "offset" ? `offset({ ${offsetPairs(c).map(([copy, original]) => `${JSON.stringify(copy)}: ${JSON.stringify(original)}`).join(", ")} })` : `${c.kind}(${c.refs.map((r) => JSON.stringify(r)).join(", ")})`;

/** A constraint as code without its value, e.g. `distance("o", "a")`: what diagnoses and the editor name it by. */
export const constraintCode = fmt;

/** A constraint's code with an offset's first copy only, e.g. `offset("inner1", …)`: what labels a dimension's field, where an offset's code is as long as it has curves. */
export const constraintLabel = (c: DrawingConstraint) => (c.kind === "offset" ? `offset(${c.refs.length ? JSON.stringify(c.refs[0]) : ""}${c.refs.length > 2 ? ", …" : ""})` : fmt(c));

/** A solved coordinate on a grid of 1e-9, far finer than OCCT's 1e-7 and coarser than PlaneGCS's noise; never -0. */
const rounded = (x: number) => Math.round(x * 1e9) / 1e9 + 0;

/** `o[k]` if `o` has it itself, so that ids like `constructor` name nothing they inherit. */
const own = <T>(o: Readonly<Record<string, T>>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined);

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isPoint = (p: unknown): p is Point => Array.isArray(p) && p.length === 2 && p.every(finite);

/** The kind of each id, after checking that the drawing is one: points, curves on them, constraints on those. */
function kindsOf(d: Drawing): Map<string, Kind> {
  const kinds = new Map<string, Kind>();
  if (typeof d.points !== "object" || d.points === null) throw new DrawingError("points: expected points by id, { a: [x, y], … }");
  if (typeof d.curves !== "object" || d.curves === null) throw new DrawingError("curves: expected curves by id, { front: line(\"a\", \"b\"), … }");
  if (!Array.isArray(d.constraints)) throw new DrawingError("constraints: expected a list, [horizontal(\"front\"), …]");
  for (const [id, p] of Object.entries(d.points)) {
    if (id.startsWith("#")) throw new DrawingError(`points: ${id} starts with #, which the solver's own ids do`);
    if (!isPoint(p)) throw new DrawingError(`points: ${id} is ${JSON.stringify(p)}, not [x, y]`);
    kinds.set(id, "point");
  }
  for (const [id, c] of Object.entries(d.curves)) {
    if (kinds.has(id)) throw new DrawingError(`curves: ${id} is also a point; ids name one thing each`);
    if (id.startsWith("#")) throw new DrawingError(`curves: ${id} starts with #, which the solver's own ids do`);
    if (c?.kind === "project") throw new DrawingError(`curves: ${id} is a model edge, which its sketch projects when it builds`);
    if (typeof c !== "object" || c === null || !["line", "arc", "circle", "curve"].includes(c.kind) || !Array.isArray(c.points)) throw new DrawingError(`curves: ${id} is ${JSON.stringify(c)}, not a line(), arc(), circle() or project()`);
    for (const p of c.points) if (kinds.get(p) !== "point") throw new DrawingError(`curves: ${id} is on ${JSON.stringify(p)}, which isn't a point of the drawing`);
    const count = { line: 2, arc: 3, circle: 1, curve: undefined }[c.kind];
    if (count !== undefined && c.points.length !== count) throw new DrawingError(`curves: ${id} is a ${c.kind} on ${c.points.length} points; expected ${count}`);
    if (new Set(c.points).size !== c.points.length) throw new DrawingError(`curves: ${id} has the same point twice`);
    if (c.kind === "circle" && !(finite(c.radius) && c.radius > 0)) throw new DrawingError(`curves: ${id} has radius ${String(c.radius)}; expected a length greater than 0`);
    // A projected arc is fixed, and the solver takes it as its circle: its ends are fixed points on it.
    kinds.set(id, c.kind === "arc" && c.projected ? "circle" : c.kind);
  }
  // By index, so that a hole, e.g. `[fix("o"), , horizontal("front")]`, is one of them.
  for (let i = 0; i < d.constraints.length; i++) {
    const c = d.constraints[i]!;
    if (typeof c !== "object" || c === null || !Array.isArray(c.refs)) throw new DrawingError(`constraints[${i}]: ${c === undefined ? "nothing" : JSON.stringify(c)} isn't a constraint`);
    for (const r of c.refs) if (!kinds.has(r)) throw new DrawingError(`${fmt(c)}: the drawing has no point or curve ${JSON.stringify(r)}`);
    if ("value" in c && !finite(c.value)) throw new DrawingError(`${fmt(c)}: expected a number, got ${String(c.value)}`);
    if ((c.kind === "radius" || c.kind === "diameter") && c.value !== undefined && c.value <= 0) throw new DrawingError(`${fmt(c)}: expected a length greater than 0, got ${c.value}`);
    if (c.kind === "offset") {
      const copies = offsetPairs(c).map(([copy]) => copy);
      if (!c.refs.length || c.refs.length % 2 || new Set(copies).size !== copies.length || offsetPairs(c).some(([copy, original]) => copy === original)) throw new DrawingError(`${fmt(c)}: expected each copy's id with its original's, offset({ inner: "front" }, 2)`);
      if (c.value !== undefined && c.value <= 0) throw new DrawingError(`${fmt(c)}: expected a length greater than 0, got ${c.value}; which side it is on is where it is drawn`);
    } else if (new Set(c.refs).size !== c.refs.length) throw new DrawingError(`${fmt(c)}: names the same id twice`);
    if ((c.kind === "distance" || c.kind === "horizontalDistance" || c.kind === "verticalDistance") && c.value !== undefined && c.value < 0) throw new DrawingError(`${fmt(c)}: expected a length of at least 0, got ${c.value}; which way it goes is where it is drawn`);
    if (c.kind === "angle" && c.value !== undefined && !(c.value >= 0 && c.value <= 180)) throw new DrawingError(`${fmt(c)}: expected an angle from 0 to 180 degrees, got ${c.value}; which way it turns is where it is drawn`);
  }
  return kinds;
}

// Geometry of positions.

const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
const len = (a: Point) => Math.hypot(a[0], a[1]);
const angleOf = (v: Point) => Math.atan2(v[1], v[0]);

/** Positions and radii a drawing is solved from, or was solved to. */
export interface Positions {
  points: Record<string, Point>;
  radii: Record<string, number>;
}

const writtenOf = (d: Drawing): Positions => ({
  points: d.points,
  radii: Object.fromEntries(Object.entries(d.curves).flatMap(([id, c]) => (c.kind === "circle" ? [[id, c.radius]] : []))),
});

/** A curve's radius at positions `at`. */
function radiusAt(d: Drawing, id: string, at: Positions): number {
  const c = d.curves[id]!;
  if (c.kind === "circle") return own(at.radii, id) ?? c.radius;
  return len(sub(at.points[c.points[1]!]!, at.points[c.points[0]!]!));
}

/** Where a line runs, from its first point to its second. */
const direction = (d: Drawing, id: string, at: Positions): Point => {
  const [a, b] = d.curves[id]!.points;
  return sub(at.points[b!]!, at.points[a!]!);
};

/** The distance of point `p` from the line through line `l`, signed: positive to its left. */
function sideOf(d: Drawing, p: string, l: string, at: Positions): number {
  const [a] = d.curves[l]!.points;
  const dir = direction(d, l, at);
  return cross(dir, sub(at.points[p]!, at.points[a!]!)) / (len(dir) || 1);
}

/** The value a dimension has at positions `at`, as it is written: a length or an angle in degrees, never negative. */
export function measure(d: Drawing, c: DrawingConstraint, at: Positions): number {
  const kinds = (r: string) => (Object.hasOwn(d.points, r) ? "point" : d.curves[r]!.kind);
  const [a, b] = c.refs as [string, string];
  switch (c.kind) {
    case "distance": {
      const [ka, kb] = [kinds(a), kinds(b)];
      if (ka === "point" && kb === "point") return len(sub(at.points[b]!, at.points[a]!));
      if (ka === "point" && kb === "line") return Math.abs(sideOf(d, a, b, at));
      if (ka === "line" && kb === "point") return Math.abs(sideOf(d, b, a, at));
      return Math.abs(sideOf(d, d.curves[a]!.points[0]!, b, at));
    }
    case "horizontalDistance":
      return Math.abs(at.points[b]![0] - at.points[a]![0]);
    case "verticalDistance":
      return Math.abs(at.points[b]![1] - at.points[a]![1]);
    case "radius":
      return radiusAt(d, a, at);
    case "diameter":
      return 2 * radiusAt(d, a, at);
    case "angle":
      return Math.abs((Math.atan2(cross(direction(d, a, at), direction(d, b, at)), dot(direction(d, a, at), direction(d, b, at))) * 180) / Math.PI);
    case "offset":
      return Math.abs(offsetSide(d, a, b, at));
    default:
      return NaN;
  }
}

/** How far curve `copy` is offset from `original` at `at`, signed: a line's side of the other, or how much larger a radius is. */
const offsetSide = (d: Drawing, copy: string, original: string, at: Positions): number =>
  d.curves[copy]!.kind === "line" ? sideOf(d, d.curves[copy]!.points[0]!, original, at) : radiusAt(d, copy, at) - radiusAt(d, original, at);

/** Which way a signed dimension goes as written: +1 or -1. */
function senseOf(d: Drawing, c: DrawingConstraint): number {
  const w = writtenOf(d);
  const [a, b] = c.refs as [string, string];
  const s = c.kind === "horizontalDistance" ? w.points[b]![0] - w.points[a]![0] : c.kind === "verticalDistance" ? w.points[b]![1] - w.points[a]![1] : c.kind === "angle" ? cross(direction(d, a, w), direction(d, b, w)) : 1;
  return s < 0 ? -1 : 1;
}

/** The ends of a line or an arc: where a tangency can join it to another curve. */
const endsOf = (c: DrawingCurve): string[] => (c.kind === "line" ? c.points : c.kind === "arc" ? [c.points[1], c.points[2]] : []);

/** The direction a curve runs in at its point `p`, as written or at `w`: a line from its first point, an arc or an ellipse counterclockwise. */
function runAt(d: Drawing, id: string, p: string, w: Positions = writtenOf(d)): Point {
  const c = d.curves[id]!;
  if (c.kind === "line") return direction(d, id, w);
  const ellipse = ellipseOfCurve(c);
  if (ellipse) return runOnEllipse(ellipse, w.points[p]!);
  const r = sub(w.points[p]!, w.points[c.points[0]!]!);
  return [-r[1], r[0]];
}

/** Where two curves meet, for a tangency there: a point both run through, an end of each or an end of one on the other (`on`). */
function meeting(d: Drawing, a: string, b: string): string | undefined {
  const onIt = (x: string) => d.constraints.flatMap((o) => (o.kind === "on" && o.refs[1] === x && o.refs[0] !== undefined ? [o.refs[0]] : []));
  const through = (x: string) => [...endsOf(d.curves[x]!), ...onIt(x)];
  return endsOf(d.curves[a]!).find((p) => through(b).includes(p)) ?? endsOf(d.curves[b]!).find((p) => through(a).includes(p));
}

/** Where an ellipse and another curve meet, for a tangency there: as `meeting`, or a point that is on both (`on`). */
function meetingAt(d: Drawing, a: string, b: string): string | undefined {
  const onIt = (x: string) => d.constraints.flatMap((o) => (o.kind === "on" && o.refs[1] === x && o.refs[0] !== undefined ? [o.refs[0]] : []));
  return meeting(d, a, b) ?? onIt(a).find((p) => onIt(b).includes(p));
}

/**
 * Which coordinate of an arc's end `fix` holds: the end is on the arc's circle already, so of its two the one that moves
 * it along the circle more, 0 for x and 1 for y.
 */
function fixedAlong(d: Drawing, arc: string, w: Positions): 0 | 1 {
  const [center, , end] = d.curves[arc]!.points;
  const [dx, dy] = sub(w.points[end!]!, w.points[center!]!);
  return Math.abs(dy) > Math.abs(dx) ? 0 : 1;
}

/**
 * The solver's primitives for offset `i` (research/28, "Offset"): each copy of a line at the distance
 * from its original, each of an arc or a circle about its centre with a radius that much larger or
 * smaller. Copies that meet are where they cross, but for originals that run on smoothly there, whose
 * copies meet on their common normal: crossing them there is only touching, which a solver stops short
 * of. Where a copy's end meets no other copy, it is free along its line or circle.
 */
function encodeOffset(d: Drawing, kinds: Map<string, Kind>, i: number, value: number, fail: (why: string) => never): SketchPrimitive[] {
  const c = d.constraints[i]!;
  const w = writtenOf(d);
  const out: SketchPrimitive[] = [];
  const push = (x: Record<string, unknown>) => out.push({ id: `#${i}.${out.length}`, ...x } as unknown as SketchPrimitive);
  const round = (x: string) => kinds.get(x) === "arc" || kinds.get(x) === "circle";
  const apart = (p: string, q: string) => len(sub(w.points[p]!, w.points[q]!));
  const pairs = offsetPairs(c).map(([copy, original]) => {
    const lines = kinds.get(copy) === "line" && kinds.get(original) === "line";
    if (!lines && !(round(copy) && round(original))) fail("expected lines parallel to lines, or arcs and circles about those of arcs and circles");
    const [a, b] = [d.curves[copy]!, d.curves[original]!];
    // Each end of the copy with the end of the original it stands for.
    let ends: [string, string][] = [];
    if (a.kind === "line") {
      const [p, q] = a.points;
      const [r, s] = b.points as [string, string];
      ends = apart(p, r) + apart(q, s) <= apart(p, s) + apart(q, r) ? [[p, r], [q, s]] : [[p, s], [q, r]];
    } else if (a.kind === "arc" && b.kind === "arc") ends = [[a.points[1], b.points[1]], [a.points[2], b.points[2]]];
    return { copy, original, lines, ends };
  });
  const corners = new Map<string, { pair: (typeof pairs)[number]; end: string }[]>();
  for (const pair of pairs) for (const [q, end] of pair.ends) corners.set(q, [...(corners.get(q) ?? []), { pair, end }]);
  // And where a copy's end is put on another copy, e.g. one extended past where they touch.
  for (const o of d.constraints) {
    const [q, curve] = o.kind === "on" ? (o.refs as [string, string]) : [];
    const pair = pairs.find((x) => x.copy === curve);
    const at = q === undefined ? undefined : corners.get(q);
    if (!pair || at?.length !== 1 || at[0]!.pair === pair) continue;
    const end = [...endsOf(d.curves[pair.original]!)].sort((a, b) => apart(a, at[0]!.end) - apart(b, at[0]!.end))[0];
    if (end !== undefined) at.push({ pair, end });
  }
  /** On the line through `a` and `b`. */
  const along = (q: string, a: string, b: string) => push({ type: "point_on_line_ppp", p_id: q, lp1_id: a, lp2_id: b });
  /** On the normal of line `line` through `through`. */
  const square = (q: string, line: string, through: string) => {
    const [a, b] = d.curves[line]!.points as [string, string];
    push({ type: "perpendicular_pppp", l1p1_id: through, l1p2_id: q, l2p1_id: a, l2p2_id: b });
  };
  const noDistance = new Set<string>();
  const noRadius = new Set<string>();
  for (const [q, at] of corners) {
    if (at.length !== 2) continue;
    const [x, y] = at as [(typeof at)[number], (typeof at)[number]];
    const [ox, oy] = [x.pair.original, y.pair.original];
    // Originals that run on smoothly: by a constraint that says so, or as they are written where they meet.
    const meet = apart(x.end, y.end) <= 1e-6;
    const smooth =
      d.constraints.some((o) => (o.kind === "tangent" || o.kind === "collinear") && o.refs.includes(ox) && o.refs.includes(oy)) ||
      (meet && Math.abs(cross(runAt(d, ox, x.end, w), runAt(d, oy, y.end, w))) <= 1e-6 * len(runAt(d, ox, x.end, w)) * len(runAt(d, oy, y.end, w)));
    if (!smooth) continue;
    if (x.pair.lines && y.pair.lines) {
      // Pieces of one line: their copies meet square to where the pieces do, if they do.
      noDistance.add(`${y.pair.copy} ${q}`);
      if (meet) square(q, ox, x.end);
    } else if (x.pair.lines || y.pair.lines) {
      const [line, arc] = x.pair.lines ? [x, y] : [y, x];
      noDistance.add(`${line.pair.copy} ${q}`);
      square(q, line.pair.original, d.curves[arc.pair.original]!.points[0]!);
    } else {
      // Two arcs, which touch on the line of their centres: the second's radius is where its end then is.
      noRadius.add(y.pair.copy);
      along(q, d.curves[ox]!.points[0]!, d.curves[oy]!.points[0]!);
    }
  }
  for (const { copy, original, lines, ends } of pairs) {
    if (lines) {
      for (const [q] of ends) {
        if (d.curves[original]!.points.includes(q)) fail(`${copy} ends on ${original}, which it is offset from`);
        if (!noDistance.has(`${copy} ${q}`)) push({ type: "p2l_distance", p_id: q, l_id: original, distance: value });
      }
      continue;
    }
    const [center, of] = [d.curves[copy]!.points[0]!, d.curves[original]!.points[0]!];
    if (center !== of) push({ type: "p2p_coincident", p1_id: center, p2_id: of });
    const sense = radiusAt(d, copy, w) < radiusAt(d, original, w) ? -1 : 1;
    if (!noRadius.has(copy)) push({ type: "difference", param1: { o_id: original, prop: "radius" }, param2: { o_id: copy, prop: "radius" }, difference: sense * value });
  }
  return out;
}

/**
 * Tangency of a line, a circle or an arc to a projected curve that is none of them (`k` are the kinds of the constraint's
 * refs): a line to an ellipse anywhere, `tangent_le`, or any of them where they meet, as a tangency of other curves is.
 * PlaneGCS has no other: a B-spline only has a line tangent at a knot, and holds no tangency by `angle_via_point`.
 */
function tangentToProjected(d: Drawing, i: number, k: Kind[], fail: (why: string) => never): SketchPrimitive[] {
  const c = d.constraints[i]!;
  const [a, b] = c.refs as [string, string];
  const [x, y] = k[0] === "curve" ? [a, b] : [b, a];
  if (k[0] === "curve" && k[1] === "curve") return fail("PlaneGCS has no tangency between two ellipses or splines");
  if (!ellipseOfCurve(d.curves[x]!)) return fail(splineOfCurve(d.curves[x]!) ? "PlaneGCS has no tangency to a B-spline, only a line at one of its knots" : shapeName(d.curves[x]!) === "point" ? "an edge seen end on is a point, which nothing is tangent to" : "nothing is tangent to it");
  const shared = meetingAt(d, a, b);
  if (shared) {
    // Tangent where they meet, the same way or opposite ways as they run there as written, as of other curves.
    const same = dot(runAt(d, a, shared), runAt(d, b, shared)) >= 0;
    return [{ id: `#${i}`, type: "angle_via_point", crv1_id: a, crv2_id: b, p_id: shared, angle: same ? 0 : Math.PI }];
  }
  if (d.curves[y]!.kind === "line") return [{ id: `#${i}`, type: "tangent_le", l_id: y, e_id: x }];
  return fail("PlaneGCS has no tangency between an ellipse and a circle or an arc, except at a point that is on both: put a point on the ellipse and on the circle or arc");
}

/** The solver's primitives for constraint `i`, with its value `value` in place of the written one, e.g. a step towards it. */
function encode(d: Drawing, kinds: Map<string, Kind>, i: number, value: number | undefined): SketchPrimitive[] {
  const c = d.constraints[i]!;
  const id = `#${i}`;
  const k = c.refs.map((r) => kinds.get(r)!);
  const fail = (why: string): never => {
    // Which of its curves are projected ones that are none of line, arc and circle.
    const odd = c.refs.filter((_, j) => k[j] === "curve").map((r) => `${JSON.stringify(r)} is a projected ${shapeName(d.curves[r]!)}`);
    throw new DrawingError(`${fmt(c)}: ${why}${odd.length ? `; ${odd.join(", ")}` : ""}`);
  };
  const arity = (n: number) => c.refs.length !== n && fail(`expected ${n === 1 ? "one id" : `${n} ids`}, got ${c.refs.length}`);
  const curve = (r: string) => d.curves[r]!;
  const w = writtenOf(d);
  switch (c.kind) {
    case "offset":
      return encodeOffset(d, kinds, i, value!, fail);
    case "fix": {
      arity(1);
      const [r] = c.refs as [string];
      const points = k[0] === "point" ? [r] : curve(r).points;
      // Projected points are fixed already: of a curve's, only the others, unless all of it is projected, which makes it redundant.
      const projected = projectedPoints(d);
      const some = points.some((p) => !projected.has(p));
      const out: SketchPrimitive[] = points.flatMap((p, j): SketchPrimitive[] => {
        if (some && projected.has(p)) return [];
        const x: SketchPrimitive = { id: `${id}.x${j}`, type: "coordinate_x", p_id: p, x: w.points[p]![0] };
        const y: SketchPrimitive = { id: `${id}.y${j}`, type: "coordinate_y", p_id: p, y: w.points[p]![1] };
        if (k[0] !== "arc" || j < 2) return [x, y];
        return [fixedAlong(d, r, w) === 0 ? x : y];
      });
      if (k[0] === "circle") out.push({ id: `${id}.r`, type: "circle_radius", c_id: r, radius: radiusAt(d, r, w) });
      return out;
    }
    case "horizontal":
    case "vertical": {
      const t = c.kind === "horizontal" ? "horizontal" : "vertical";
      if (c.refs.length === 1 && k[0] === "line") return [{ id, type: `${t}_l`, l_id: c.refs[0]! } as SketchPrimitive];
      if (c.refs.length === 2 && k[0] === "point" && k[1] === "point") return [{ id, type: `${t}_pp`, p1_id: c.refs[0]!, p2_id: c.refs[1]! } as SketchPrimitive];
      return fail("expected a line or two points");
    }
    case "parallel":
    case "perpendicular": {
      arity(2);
      if (k[0] !== "line" || k[1] !== "line") fail("expected two lines");
      return [c.kind === "parallel" ? { id, type: "parallel", l1_id: c.refs[0]!, l2_id: c.refs[1]! } : { id, type: "perpendicular_ll", l1_id: c.refs[0]!, l2_id: c.refs[1]! }];
    }
    case "collinear": {
      arity(2);
      if (k[0] !== "line" || k[1] !== "line") fail("expected two lines");
      const [a, b] = c.refs as [string, string];
      // The points of the second line that aren't the first's lie on it; a shared point does already.
      const own = curve(b).points.filter((p) => !curve(a).points.includes(p));
      if (!own.length) fail("the lines are the same");
      return own.map((p, j): SketchPrimitive => ({ id: `${id}.${j}`, type: "point_on_line_pl", p_id: p, l_id: a }));
    }
    case "equal": {
      arity(2);
      const [a, b] = c.refs as [string, string];
      if (k[0] === "line" && k[1] === "line") return [{ id, type: "equal_length", l1_id: a, l2_id: b }];
      const round = (x: Kind | undefined) => x === "circle" || x === "arc";
      if (!round(k[0]) || !round(k[1])) return fail("expected two lines, or two circles or arcs");
      if (k[0] === "circle" && k[1] === "circle") return [{ id, type: "equal_radius_cc", c1_id: a, c2_id: b }];
      if (k[0] === "arc" && k[1] === "arc") return [{ id, type: "equal_radius_aa", a1_id: a, a2_id: b }];
      return [k[0] === "circle" ? { id, type: "equal_radius_ca", c1_id: a, a2_id: b } : { id, type: "equal_radius_ca", c1_id: b, a2_id: a }];
    }
    case "tangent": {
      arity(2);
      const [a, b] = c.refs as [string, string];
      if (k[0] === "point" || k[1] === "point") fail("expected two curves");
      if (k[0] === "line" && k[1] === "line") fail("two lines are tangent only when they are collinear");
      if (k.includes("curve")) return tangentToProjected(d, i, k as Kind[], fail);
      const shared = meeting(d, a, b);
      if (shared) {
        // Tangent where they meet, the same way or opposite ways as they run there as written: exact (research/28, "Failures, explained").
        const same = dot(runAt(d, a, shared), runAt(d, b, shared)) >= 0;
        return [{ id, type: "angle_via_point", crv1_id: a, crv2_id: b, p_id: shared, angle: same ? 0 : Math.PI }];
      }
      const [x, y, kx, ky] = k[0] === "line" ? [a, b, k[0], k[1]] : k[1] === "line" ? [b, a, k[1], k[0]] : k[0] === "circle" ? [a, b, k[0], k[1]] : [b, a, k[1], k[0]];
      if (kx === "line") return [ky === "circle" ? { id, type: "tangent_lc", l_id: x, c_id: y } : { id, type: "tangent_la", l_id: x, a_id: y }];
      if (kx === "circle") return [ky === "circle" ? { id, type: "tangent_cc", c1_id: x, c2_id: y } : { id, type: "tangent_ca", c_id: x, a_id: y }];
      return [{ id, type: "tangent_aa", a1_id: x, a2_id: y }];
    }
    case "on": {
      arity(2);
      const [p, on] = c.refs as [string, string];
      if (k[0] !== "point" || k[1] === "point") fail("expected a point and a curve");
      if (k[1] === "line") return [{ id, type: "point_on_line_pl", p_id: p, l_id: on }];
      if (k[1] === "circle") return [{ id, type: "point_on_circle", p_id: p, c_id: on }];
      if (k[1] === "curve") {
        // On the whole ellipse, as on the whole circle of an arc; the parameter along a B-spline is the solver's own unknown, from where the point is.
        if (ellipseOfCurve(curve(on))) return [{ id, type: "point_on_ellipse", p_id: p, e_id: on }];
        if (splineOfCurve(curve(on))) return [{ id, type: "point_on_bspline", p_id: p, b_id: on, pointparam: `#u${i}` }];
        return fail(shapeName(curve(on)) === "point" ? "an edge seen end on is a point: merge the points" : "a point can't be put on it");
      }
      return [{ id, type: "point_on_arc", p_id: p, a_id: on }];
    }
    case "midpoint": {
      arity(2);
      if (k[0] !== "point" || k[1] !== "line") fail("expected a point and a line");
      const [a, b] = curve(c.refs[1]!).points;
      return [{ id, type: "p2p_symmetric_ppp", p1_id: a!, p2_id: b!, p_id: c.refs[0]! }];
    }
    case "symmetric": {
      arity(3);
      if (k[0] !== "point" || k[1] !== "point" || k[2] !== "line") fail("expected two points and a line");
      const [p1, p2, l] = c.refs as [string, string, string];
      const round = impliedSymmetry(d).get(i);
      if (round === undefined) return [{ id, type: "p2p_symmetric_ppl", p1_id: p1, p2_id: p2, l_id: l }];
      // One of its two equations follows from the arcs: of the two, the one that holds the point along its circle.
      const [a, b] = curve(l).points as [string, string];
      const [radial, u] = [sub(w.points[p2]!, w.points[round]!), sub(w.points[b]!, w.points[a]!)];
      const type = Math.abs(cross(u, radial)) >= Math.abs(dot(u, radial)) ? "perpendicular_pppp" : "midpoint_on_line_pppp";
      return [{ id, type, l1p1_id: p1, l1p2_id: p2, l2p1_id: a, l2p2_id: b }];
    }
    case "distance": {
      arity(2);
      const [a, b] = c.refs as [string, string];
      const v = value!;
      if (k[0] === "point" && k[1] === "point") return [{ id, type: "p2p_distance", p1_id: a, p2_id: b, distance: v }];
      if (k[0] === "point" && k[1] === "line") return [{ id, type: "p2l_distance", p_id: a, l_id: b, distance: v }];
      if (k[0] === "line" && k[1] === "point") return [{ id, type: "p2l_distance", p_id: b, l_id: a, distance: v }];
      // Both of the first line's points: the lines are parallel at that distance.
      if (k[0] === "line" && k[1] === "line") return curve(a).points.map((p, j): SketchPrimitive => ({ id: `${id}.${j}`, type: "p2l_distance", p_id: p, l_id: b, distance: v }));
      return fail("expected two points, a point and a line, or two parallel lines");
    }
    case "horizontalDistance":
    case "verticalDistance": {
      arity(2);
      if (k[0] !== "point" || k[1] !== "point") fail("expected two points");
      const prop = c.kind === "horizontalDistance" ? "x" : "y";
      return [{ id, type: "difference", param1: { o_id: c.refs[0]!, prop }, param2: { o_id: c.refs[1]!, prop }, difference: senseOf(d, c) * value! }];
    }
    case "radius":
    case "diameter": {
      arity(1);
      const r = c.refs[0]!;
      if (k[0] !== "circle" && k[0] !== "arc") fail("expected a circle or an arc");
      if (c.kind === "radius") return [k[0] === "circle" ? { id, type: "circle_radius", c_id: r, radius: value! } : { id, type: "arc_radius", a_id: r, radius: value! }];
      return [k[0] === "circle" ? { id, type: "circle_diameter", c_id: r, diameter: value! } : { id, type: "arc_diameter", a_id: r, diameter: value! }];
    }
    case "angle": {
      arity(2);
      if (k[0] !== "line" || k[1] !== "line") fail("expected two lines");
      return [{ id, type: "l2l_angle_ll", l1_id: c.refs[0]!, l2_id: c.refs[1]!, angle: (senseOf(d, c) * value! * Math.PI) / 180 }];
    }
    default:
      return fail(`${String((c as { kind: unknown }).kind)} isn't a constraint`);
  }
}

/**
 * The `symmetric` constraints one equation of which follows from an arc that mirrors a curve, each
 * with the arc's centre. Where an arc's centre and both its ends mirror the centre and two points of
 * an arc or circle, e.g. its ends, its ends are on its circle as those are on the other's, so that one
 * equation of one end is implied, which the solver would name redundant.
 */
function impliedSymmetry(d: Drawing): Map<number, string> {
  const out = new Map<number, string>();
  const round = Object.entries(d.curves).filter(([, c]) => c.kind === "arc" || c.kind === "circle");
  if (!round.some(([, c]) => c.kind === "arc") || round.length < 2) return out;
  for (const axis of new Set(d.constraints.flatMap((c) => (c.kind === "symmetric" ? [c.refs[2]!] : [])))) {
    const onAxis = new Set([...(d.curves[axis]?.points ?? []), ...d.constraints.flatMap((c) => (c.kind === "on" && c.refs[1] === axis ? [c.refs[0]!] : []))]);
    const constraintOf = (p: string, q: string) => {
      const i = d.constraints.findIndex((c) => c.kind === "symmetric" && c.refs[2] === axis && ((c.refs[0] === p && c.refs[1] === q) || (c.refs[0] === q && c.refs[1] === p)));
      return i < 0 ? undefined : i;
    };
    const mirrored = (p: string, q: string) => (p === q ? onAxis.has(p) : constraintOf(p, q) !== undefined);
    const done = new Set<string>();
    for (const [b, arc] of round) {
      if (arc.kind !== "arc") continue;
      const [cb, b1, b2] = arc.points;
      for (const [a, other] of round) {
        if (a === b || done.has(`${a} ${b}`) || !mirrored(other.points[0]!, cb)) continue;
        const points = [...endsOf(other), ...d.constraints.flatMap((c) => (c.kind === "on" && c.refs[1] === a ? [c.refs[0]!] : []))];
        const [p1, p2] = [b1, b2].map((q) => points.find((p) => mirrored(p, q)));
        if (p1 === undefined || p2 === undefined) continue;
        done.add(`${b} ${a}`);
        const candidates = [constraintOf(p1, b1), constraintOf(p2, b2)].filter((i): i is number => i !== undefined);
        // The later written of those not taken for another arc.
        const taken = candidates.filter((i) => !out.has(i)).sort((x, y) => y - x)[0];
        if (taken !== undefined) out.set(taken, d.constraints[taken]!.refs[1] === b1 || d.constraints[taken]!.refs[1] === b2 ? cb : other.points[0]!);
      }
    }
  }
  return out;
}

/** The ids a constraint ties together, its curves' points with them. */
function tied(d: Drawing, c: DrawingConstraint): string[] {
  return c.refs.flatMap((r) => [r, ...(d.curves[r]?.points ?? [])]);
}

/** A part of a drawing that constraints tie together, solved on its own. */
interface Part {
  points: string[];
  curves: string[];
  /** Indices of its driving constraints. */
  constraints: number[];
}

/**
 * The parts of a drawing that constraints reach, or that have arcs, whose rules the solver keeps:
 * points and curves tied by shared points and constraints. The rest stays as written.
 */
function partsOf(d: Drawing): Part[] {
  const parent = new Map<string, string>();
  const root = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const join = (ids: string[]) => {
    for (const x of ids) if (!parent.has(x)) parent.set(x, x);
    for (const x of ids.slice(1)) parent.set(root(x), root(ids[0]!));
  };
  for (const p of Object.keys(d.points)) join([p]);
  for (const [id, c] of Object.entries(d.curves)) join([id, ...c.points]);
  d.constraints.forEach((c) => (drives(c) ? join(tied(d, c)) : undefined));
  const parts = new Map<string, Part>();
  const partOf = (x: string) => {
    const r = root(x);
    let p = parts.get(r);
    if (!p) parts.set(r, (p = { points: [], curves: [], constraints: [] }));
    return p;
  };
  for (const p of Object.keys(d.points)) partOf(p).points.push(p);
  for (const c of Object.keys(d.curves)) partOf(c).curves.push(c);
  d.constraints.forEach((c, i) => (drives(c) ? partOf(c.refs[0]!).constraints.push(i) : undefined));
  return [...parts.values()].filter((p) => p.constraints.length || p.curves.some((c) => d.curves[c]!.kind === "arc" && !d.curves[c]!.projected));
}

/** Whether anything of a part can move: a point that isn't projected, or a circle that isn't. */
const movable = (d: Drawing, part: Part): boolean => {
  const fixed = projectedPoints(d);
  return part.points.some((p) => !fixed.has(p)) || part.curves.some((c) => d.curves[c]!.kind === "circle" && !d.curves[c]!.projected);
};

interface Solve {
  /** PlaneGCS's Success; Converged, a minimum that may not meet every constraint, e.g. with redundant ones among them; or Failed. */
  status: "ok" | "converged" | "failed";
  at: Positions;
  dof: number;
  /** The solver's ids of the constraints it names: `#3`, a piece of one, `#3.x0`, or an arc's rules, `#rules:a`. */
  conflicting: string[];
  redundant: string[];
}

/** The index of the constraint a solver id is of, or -1 for the solver's own, e.g. an arc's rules. */
const indexOfId = (id: string) => (/^#\d/.test(id) ? parseInt(id.slice(1), 10) : -1);
const indicesOf = (ids: Iterable<string>) => [...new Set([...ids].map(indexOfId).filter((i) => i >= 0))].sort((a, b) => a - b);

/**
 * Where points put on a projected ellipse or B-spline start, if not where they are written. A point on the segment between an
 * ellipse's foci is where PlaneGCS can't move it from: the sum of its distances to the foci, which a point on the ellipse is
 * constrained by, is the same all along it, so that it has no slope. It starts a little across the ellipse instead, and
 * finds it on either side. A point put on a B-spline starts at the spline's point nearest it, as a point put on a line is
 * seated on it: PlaneGCS doesn't bound the parameter along a spline, and from beside the spline's end it runs on past it,
 * off the curve it has.
 */
function startsOf(d: Drawing, part: Part, at: Positions, skip: ReadonlySet<string>): Map<string, Point> {
  const out = new Map<string, Point>();
  const fixed = projectedPoints(d);
  for (const i of part.constraints) {
    const c = d.constraints[i]!;
    const [p, on] = c.kind === "on" ? (c.refs as [string, string]) : [];
    if (p === undefined || on === undefined || skip.has(`#${i}`) || fixed.has(p) || !Object.hasOwn(at.points, p)) continue;
    const [ellipse, spline] = [ellipseOfCurve(d.curves[on]!), splineOfCurve(d.curves[on]!)];
    if (spline) {
      out.set(p, nearestOnSpline(spline, at.points[p]!).at);
      continue;
    }
    if (!ellipse) continue;
    const [x, y] = [at.points[p]![0] - ellipse.center[0], at.points[p]![1] - ellipse.center[1]];
    const [cos, sin] = [Math.cos(ellipse.angle), Math.sin(ellipse.angle)];
    const [along, across] = [x * cos + y * sin, -x * sin + y * cos];
    const nudge = 1e-6 * ellipse.a;
    if (Math.abs(across) >= nudge || Math.abs(along) > Math.sqrt((ellipse.a - ellipse.b) * (ellipse.a + ellipse.b))) continue;
    const to = across < 0 ? -nudge : nudge;
    out.set(p, [ellipse.center[0] + along * cos - to * sin, ellipse.center[1] + along * sin + to * cos]);
  }
  return out;
}

/** The solver's primitives for part `part` at positions `at`, with dimension values `values` by constraint index, without the pieces in `skip`. */
function primitivesOf(d: Drawing, kinds: Map<string, Kind>, part: Part, at: Positions, values: Map<number, number>, skip: ReadonlySet<string>, extra: SketchPrimitive[]): (SketchPrimitive | SketchParam)[] {
  const out: (SketchPrimitive | SketchParam)[] = [];
  const fixed = projectedPoints(d);
  const starts = startsOf(d, part, at, skip);
  // Projected ellipses and B-splines that a constraint of the part refers to.
  const used = new Set(part.constraints.flatMap((i) => d.constraints[i]!.refs));
  for (const p of part.points) {
    const [x, y] = starts.get(p) ?? at.points[p]!;
    out.push({ id: p, type: "point", x, y, fixed: fixed.has(p) });
  }
  for (const id of part.curves) {
    const c = d.curves[id]!;
    if (c.kind === "curve" && used.has(id)) out.push(...projectedGeometry(id, c));
    if (c.kind === "line") out.push({ id, type: "line", p1_id: c.points[0], p2_id: c.points[1] });
    else if (c.kind === "circle") out.push({ id, type: "circle", c_id: c.points[0], radius: own(at.radii, id) ?? c.radius });
    else if (c.kind === "arc" && c.projected) out.push({ id, type: "circle", c_id: c.points[0], radius: radiusAt(d, id, at) });
    else if (c.kind === "arc") {
      const [cp, fp, tp] = c.points.map((p) => at.points[p]!) as [Point, Point, Point];
      const start = angleOf(sub(fp, cp));
      let end = angleOf(sub(tp, cp));
      while (end <= start) end += 2 * Math.PI;
      out.push({ id, type: "arc", c_id: c.points[0], start_id: c.points[1], end_id: c.points[2], radius: len(sub(fp, cp)), start_angle: start, end_angle: end });
      if (!skip.has(`#rules:${id}`)) out.push({ id: `#rules:${id}`, type: "arc_rules", a_id: id });
    }
  }
  for (const i of part.constraints) {
    const made = encode(d, kinds, i, values.get(i) ?? d.constraints[i]!.value).filter((x) => !skip.has(x.id));
    // The parameter along a B-spline where a point is put on it is unknown, starting where the point is nearest.
    for (const x of made) {
      if (x.type !== "point_on_bspline") continue;
      const spline = splineOfCurve(d.curves[x.b_id]!)!;
      out.push({ type: "param", name: String(x.pointparam), value: solverParameter(spline)(nearestOnSpline(spline, starts.get(x.p_id) ?? at.points[x.p_id]!).t) });
    }
    out.push(...made);
  }
  return [...out, ...extra];
}

/**
 * The solver's primitives for projected curve `id` that is an ellipse or a B-spline, all fixed: points of its own, which carry
 * the ellipse's centre and focus or the spline's poles, and the curve on them. Ids start with `#`, which a drawing's own don't.
 */
function projectedGeometry(id: string, c: Extract<DrawingCurve, { kind: "curve" }>): SketchPrimitive[] {
  const ellipse = ellipseOfCurve(c);
  if (ellipse) {
    // The ellipse is its centre, one focus and the minor radius.
    const focus = Math.sqrt((ellipse.a - ellipse.b) * (ellipse.a + ellipse.b));
    return [
      { id: `#c:${id}`, type: "point", x: ellipse.center[0], y: ellipse.center[1], fixed: true },
      { id: `#f:${id}`, type: "point", x: ellipse.center[0] + focus * Math.cos(ellipse.angle), y: ellipse.center[1] + focus * Math.sin(ellipse.angle), fixed: true },
      { id, type: "ellipse", c_id: `#c:${id}`, focus1_id: `#f:${id}`, radmin: ellipse.b },
    ];
  }
  const spline = splineOfCurve(c);
  if (!spline) return [];
  return [
    ...spline.poles.map((p, j): SketchPrimitive => ({ id: `#p${j}:${id}`, type: "point", x: p[0], y: p[1], fixed: true })),
    { id, type: "bspline", pole_ids: spline.poles.map((_, j) => `#p${j}:${id}`), weights: spline.poles.map((_, j) => spline.weights?.[j] ?? 1), knots: spline.knots.map(solverParameter(spline)), mult: spline.multiplicities, degree: spline.degree, periodic: false },
  ];
}

/** Solves part `part` from positions `at`. */
function solvePart(d: Drawing, kinds: Map<string, Kind>, part: Part, at: Positions, options: { values?: Map<number, number>; skip?: ReadonlySet<string>; algorithm?: Algorithm; extra?: SketchPrimitive[] } = {}): Solve {
  // About its first point: PlaneGCS's diagnosis judges by the numbers, and a part far from the origin would have redundant constraints
  // it doesn't name, and steps it doesn't take.
  const [ox, oy] = at.points[part.points[0]!] ?? [0, 0];
  const prims = primitivesOf(d, kinds, part, at, options.values ?? new Map(), options.skip ?? new Set(), options.extra ?? []).map((x): SketchPrimitive | SketchParam => {
    if (x.type === "param") return x;
    if (x.type === "point") return { ...x, x: Number(x.x) - ox, y: Number(x.y) - oy };
    if (x.type === "coordinate_x") return { ...x, x: Number(x.x) - ox };
    if (x.type === "coordinate_y") return { ...x, y: Number(x.y) - oy };
    return x;
  });
  // Each solve from the memory the module started with: it comes out the same whatever was solved before, and doesn't run out of memory
  // that earlier solves left in pieces.
  fromStart();
  return withSolver((w) => {
    w.clear_data();
    for (const x of prims) {
      if (x.type === "param") {
        w.push_sketch_param(x.name, x.value, false);
        continue;
      }
      // The first constraint on a B-spline makes it for the solver, with four parameters of its own, where it starts and ends, which nothing uses: fixed, not counted among the freedom.
      const first = x.type === "point_on_bspline" && !w.bspline_gcs_cache.has(x.b_id);
      const before = w.gcs.params_size();
      w.push_primitive(x);
      if (first) for (let j = before; j < before + 4; j++) w.gcs.set_p_param(j, w.gcs.get_p_param(j), true);
    }
    // A projected circle's, arc's or ellipse's radius is fixed, as its points are: its param is set so after it is pushed.
    const index = (w as unknown as { p_param_index: Map<string, number> }).p_param_index;
    for (const id of part.curves) {
      const c = d.curves[id]!;
      if (c.projected && (c.kind === "circle" || c.kind === "arc")) w.gcs.set_p_param(index.get(id)!, radiusAt(d, id, at), true);
      const ellipse = index.has(id) ? ellipseOfCurve(c) : undefined;
      if (ellipse) w.gcs.set_p_param(index.get(id)!, ellipse.b, true);
    }
    const status = w.solve(options.algorithm ?? Algorithm.DogLeg);
    w.apply_solution();
    const points: Record<string, Point> = { ...at.points };
    const radii: Record<string, number> = { ...at.radii };
    for (const p of w.sketch_index.get_primitives()) {
      if (p.type === "point" && Object.hasOwn(at.points, p.id)) points[p.id] = [p.x + ox, p.y + oy];
      else if (p.type === "circle" && d.curves[p.id]!.kind === "circle") radii[p.id] = p.radius;
    }
    return {
      status: status === SolveStatus.Success ? "ok" : status === SolveStatus.Converged ? "converged" : "failed",
      at: { points, radii },
      dof: w.gcs.dof(),
      conflicting: w.get_gcs_conflicting_constraints(),
      redundant: w.get_gcs_redundant_constraints(),
    };
  });
}

// ---------- checking a solve ----------

/**
 * How far constraint `i` is from met at `at`, as a length: a direction's error, in radians, times `scale`, the part's size. The
 * library checks every solve with it rather than trusting PlaneGCS's status, which says Success also where it left out a
 * constraint it found redundant, or a piece of one.
 */
function residual(d: Drawing, kinds: Map<string, Kind>, i: number, at: Positions, scale: number): number {
  const c = d.constraints[i]!;
  const k = c.refs.map((r) => kinds.get(r)!);
  const v = c.value!;
  const P = (p: string) => at.points[p]!;
  const curve = (r: string) => d.curves[r]!;
  const dist = (a: Point, b: Point) => len(sub(a, b));
  const radius = (r: string) => radiusAt(d, r, at);
  const size = (r: string) => (kinds.get(r) === "line" ? len(direction(d, r, at)) : radius(r));
  const center = (r: string) => curve(r).points[0]!;
  /** An angle's error, wrapped to at most a half turn. */
  const turn = (a: number) => {
    const x = Math.abs(a) % (2 * Math.PI);
    return Math.min(x, 2 * Math.PI - x);
  };
  const w = writtenOf(d);
  switch (c.kind) {
    case "fix": {
      const [r] = c.refs as [string];
      const points = k[0] === "point" ? [r] : curve(r).points;
      return Math.max(
        ...points.map((p, j) => {
          // An arc's end is checked as it is fixed: written to 1e-4, it need not be on the circle of the rest.
          if (k[0] !== "arc" || j < 2) return dist(P(p), w.points[p]!);
          const along = fixedAlong(d, r, w);
          return Math.abs(P(p)[along] - w.points[p]![along]);
        }),
        k[0] === "circle" ? Math.abs(radius(r) - radiusAt(d, r, w)) : 0,
      );
    }
    case "offset":
      return Math.max(
        ...offsetPairs(c).map(([copy, original]) => {
          if (kinds.get(copy) !== "line") return Math.max(dist(P(center(copy)), P(center(original))), Math.abs(Math.abs(radius(copy) - radius(original)) - v));
          const [a, b] = curve(copy).points.map((p) => sideOf(d, p, original, at)) as [number, number];
          return Math.max(Math.abs(Math.abs(a) - v), Math.abs(Math.abs(b) - v), Math.abs(a - b));
        }),
      );
    case "horizontal":
    case "vertical": {
      const axis = c.kind === "horizontal" ? 1 : 0;
      const [a, b] = (c.refs.length === 1 ? curve(c.refs[0]!).points : c.refs) as [string, string];
      return Math.abs(P(a)[axis] - P(b)[axis]);
    }
    case "parallel":
    case "perpendicular": {
      const [u, x] = c.refs.map((r) => direction(d, r, at)) as [Point, Point];
      return (Math.abs(c.kind === "parallel" ? cross(u, x) : dot(u, x)) / (len(u) * len(x) || 1)) * scale;
    }
    case "collinear": {
      const [a, b] = c.refs as [string, string];
      return Math.max(0, ...curve(b).points.filter((p) => !curve(a).points.includes(p)).map((p) => Math.abs(sideOf(d, p, a, at))));
    }
    case "equal":
      return Math.abs(size(c.refs[0]!) - size(c.refs[1]!));
    case "tangent": {
      const [a, b] = c.refs as [string, string];
      const shared = k.includes("curve") ? meetingAt(d, a, b) : meeting(d, a, b);
      if (shared) {
        const same = dot(runAt(d, a, shared), runAt(d, b, shared)) >= 0;
        const [t1, t2] = [runAt(d, a, shared, at), runAt(d, b, shared, at)];
        return turn(Math.atan2(cross(t1, t2), dot(t1, t2)) - (same ? 0 : Math.PI)) * scale;
      }
      if (k.includes("curve")) {
        // A line tangent to an ellipse is as far from its centre as the ellipse reaches across it.
        const [l, o] = k[0] === "line" ? [a, b] : [b, a];
        const ellipse = ellipseOfCurve(curve(o));
        if (k.includes("line") && ellipse) {
          const run = direction(d, l, at);
          const turned = angleOf(run) - ellipse.angle;
          const reach = Math.hypot(ellipse.a * Math.sin(turned), ellipse.b * Math.cos(turned));
          return Math.abs(Math.abs(cross(run, sub(ellipse.center, P(curve(l).points[0]!)))) / (len(run) || 1) - reach);
        }
        return Infinity;
      }
      if (k[0] === "line" || k[1] === "line") {
        const [l, o] = k[0] === "line" ? [a, b] : [b, a];
        return Math.abs(Math.abs(sideOf(d, center(o), l, at)) - radius(o));
      }
      const between = dist(P(center(a)), P(center(b)));
      return Math.min(Math.abs(between - radius(a) - radius(b)), Math.abs(between - Math.abs(radius(a) - radius(b))));
    }
    case "on": {
      const [p, o] = c.refs as [string, string];
      if (k[1] === "curve") {
        const [ellipse, spline] = [ellipseOfCurve(curve(o)), splineOfCurve(curve(o))];
        // Of a spline, the part of it between its ends: a point that the solver put on its extension past an end is off it.
        return ellipse ? distanceToEllipse(ellipse, P(p)) : spline ? nearestOnSpline(spline, P(p)).distance : Infinity;
      }
      return k[1] === "line" ? Math.abs(sideOf(d, p, o, at)) : Math.abs(dist(P(p), P(center(o))) - radius(o));
    }
    case "midpoint": {
      const [p, l] = c.refs as [string, string];
      const [a, b] = curve(l).points.map(P) as [Point, Point];
      return dist(P(p), [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    }
    case "symmetric": {
      const [p, q, l] = c.refs as [string, string, string];
      const u = direction(d, l, at);
      const m: Point = [(P(p)[0] + P(q)[0]) / 2, (P(p)[1] + P(q)[1]) / 2];
      return Math.max(Math.abs(cross(u, sub(m, P(curve(l).points[0]!)))), Math.abs(dot(u, sub(P(q), P(p))))) / (len(u) || 1);
    }
    case "distance": {
      const [a, b] = c.refs as [string, string];
      if (k[0] === "point" && k[1] === "point") return Math.abs(dist(P(a), P(b)) - v);
      if (k[0] === "point" || k[1] === "point") {
        const [p, l] = k[0] === "point" ? [a, b] : [b, a];
        return Math.abs(Math.abs(sideOf(d, p, l, at)) - v);
      }
      return Math.max(...curve(a).points.map((p) => Math.abs(Math.abs(sideOf(d, p, b, at)) - v)));
    }
    case "horizontalDistance":
    case "verticalDistance": {
      const axis = c.kind === "horizontalDistance" ? 0 : 1;
      const [a, b] = c.refs as [string, string];
      return Math.abs(P(b)[axis] - P(a)[axis] - senseOf(d, c) * v);
    }
    case "radius":
      return Math.abs(radius(c.refs[0]!) - v);
    case "diameter":
      return Math.abs(2 * radius(c.refs[0]!) - v);
    case "angle": {
      const [u, x] = c.refs.map((r) => direction(d, r, at)) as [Point, Point];
      return turn(Math.atan2(cross(u, x), dot(u, x)) - (senseOf(d, c) * v * Math.PI) / 180) * scale;
    }
    default:
      return Infinity;
  }
}

/** What a solve of part `part` left wrong at `at`: driving constraints it didn't meet, and curves it shrank to nothing or tore. */
interface Problems {
  unmet: number[];
  broken: string[];
}

function problemsOf(d: Drawing, kinds: Map<string, Kind>, part: Part, at: Positions): Problems {
  // Relative to the part's size, wherever it is: a sketch far from the origin is as exact as one at it.
  const scale = sizeOf(part, at);
  const tolerance = 1e-7 * scale;
  // A line a millionth of the part's length has no direction a constraint on it could be checked by.
  const nothing = 1e-6 * scale;
  const unmet = part.constraints.filter((i) => !(residual(d, kinds, i, at, scale) <= tolerance));
  const broken: string[] = [];
  for (const id of part.curves) {
    const c = d.curves[id]!;
    const P = (p: string) => at.points[p]!;
    if (c.kind === "line" && !(len(sub(P(c.points[1]), P(c.points[0]))) > nothing)) broken.push(`line ${id} shrinks to a point`);
    if (c.kind === "circle" && !(radiusAt(d, id, at) > nothing)) broken.push(`circle ${id} shrinks to nothing`);
    if (c.kind === "arc") {
      const [cp, fp, tp] = c.points.map(P) as [Point, Point, Point];
      if (!(len(sub(fp, cp)) > nothing) || !(len(sub(tp, fp)) > nothing)) broken.push(`arc ${id} shrinks to nothing`);
      else if (!(Math.abs(len(sub(tp, cp)) - len(sub(fp, cp))) <= tolerance)) broken.push(`arc ${id}'s ends aren't on one circle`);
    }
  }
  return { unmet, broken };
}

const fine = (p: Problems) => !p.unmet.length && !p.broken.length;

/** A part's size at `at`: how far its points spread, or its circles reach; 1 for a part that is a single point. */
function sizeOf(part: Part, at: Positions): number {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of part.points) {
    const [x, y] = at.points[p]!;
    [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
  }
  const radii = part.curves.flatMap((c) => (Object.hasOwn(at.radii, c) ? [2 * Math.abs(at.radii[c]!)] : []));
  const size = Math.max(x1 - x0, y1 - y0, ...radii);
  return Number.isFinite(size) && size > 0 ? size : 1;
}

/** How a constraint came out of the solve. */
export type ConstraintStatus = "ok" | "redundant" | "conflicting";

/** What solving a drawing gives: where everything is, how each constraint fared, and what the solve changed. */
export interface Solution extends Positions {
  /** By constraint index: its status, and a dimension's value as solved, which a driven one shows. */
  constraints: { status: ConstraintStatus; value?: number }[];
  /** Degrees of freedom left, of all parts that constraints reach. */
  dof: number;
  /** Why it failed: conflicting constraints, or constraints the solver couldn't meet. Its points are then as written. */
  failed?: string;
  /** Redundant constraints, and solutions on another branch than the one drawn (research/28, "Solving in the library"). */
  warnings: string[];
}

/**
 * Solves a drawing (research/28, "Solving in the library"): each part that constraints tie together
 * on its own, from the positions as written, with DogLeg; if it fails, with the dimensions stepped
 * from their values as written to those asked for, then with Levenberg-Marquardt. Never BFGS, which
 * flips silently. Every solve is checked: a part whose constraints aren't all met, or whose curves
 * shrink to nothing, whatever PlaneGCS says, fails the drawing, and its points stay as written.
 * Throws a `DrawingError` if the drawing isn't one.
 */
export function solveDrawing(d: Drawing): Solution {
  const kinds = kindsOf(d);
  const written = writtenOf(d);
  // Every constraint is checked, driven dimensions too.
  d.constraints.forEach((c, i) => encode(d, kinds, i, c.value ?? 1));
  const parts = partsOf(d);
  const statuses: ConstraintStatus[] = d.constraints.map(() => "ok");
  const at: Positions = { points: { ...written.points }, radii: { ...written.radii } };
  const failures: string[] = [];
  const warnings: string[] = [];
  let dof = 0;
  for (const part of parts) {
    const { s, skip, problems, conflicting } = solvedPart(d, kinds, part, written);
    if (!fine(problems)) {
      const named = conflicting.length ? conflicting : problems.unmet;
      for (const i of named) statuses[i] = "conflicting";
      const list = (is: number[]) => is.map((i) => fmt(d.constraints[i]!)).join(", ");
      failures.push(conflicting.length ? `conflicting constraints: ${list(conflicting)}` : [problems.unmet.length ? `${list(problems.unmet)} can't be met from where they are drawn` : "", ...problems.broken].filter(Boolean).join("; "));
      continue;
    }
    const redundant = indicesOf(skip);
    for (const i of redundant) statuses[i] = "redundant";
    if (redundant.length) warnings.push(`redundant constraints: ${redundant.map((i) => fmt(d.constraints[i]!)).join(", ")}`);
    // Rounded: solutions from other guesses differ in their last bits, and a sketch that solves the same must be the same (research/25).
    for (const p of part.points) at.points[p] = s.at.points[p]!.map(rounded) as Point;
    for (const c of part.curves) if (Object.hasOwn(s.at.radii, c)) at.radii[c] = rounded(s.at.radii[c]!);
    // PlaneGCS can count below 0 with redundant constraints it didn't name.
    dof += Math.max(0, s.dof);
  }
  // Points and radii no constraint reaches are free, projected ones aren't.
  const unsolved = new Set(parts.flatMap((p) => [...p.points, ...p.curves]));
  const fixed = projectedPoints(d);
  for (const p of Object.keys(d.points)) if (!unsolved.has(p) && !fixed.has(p)) dof += 2;
  for (const [id, c] of Object.entries(d.curves)) if (c.kind === "circle" && !c.projected && !unsolved.has(id)) dof += 1;
  const shown = failures.length ? written : at;
  if (!failures.length) warnings.push(...branchChanges(d, written, at));
  return {
    points: shown.points,
    radii: shown.radii,
    constraints: d.constraints.map((c, i) => ({ status: statuses[i]!, ...(isDimension(c) ? { value: measure(d, c, shown) } : {}) })),
    dof,
    ...(failures.length ? { failed: failures.join("; ") } : {}),
    warnings,
  };
}

/**
 * Part `part` solved from where it is written: the first solve that meets every constraint, diagnosed again where it
 * ended, on the drawn branch where steps from the drawing reach it, its free geometry settled where written. With what
 * is still wrong, and the constraints PlaneGCS first named conflicting, for a failure.
 */
function solvedPart(d: Drawing, kinds: Map<string, Kind>, part: Part, written: Positions): { s: Solve; skip: Set<string>; problems: Problems; conflicting: number[] } {
  // Nothing to solve for, e.g. a dimension of projected geometry alone: what holds is redundant, what doesn't conflicts.
  if (!movable(d, part)) {
    const problems = problemsOf(d, kinds, part, written);
    const skip = fine(problems) ? new Set(part.constraints.flatMap((i) => encode(d, kinds, i, d.constraints[i]!.value).map((x) => x.id))) : new Set<string>();
    return { s: { status: "ok", at: written, dof: 0, conflicting: [], redundant: [] }, skip, problems, conflicting: problems.unmet };
  }
  const holds = (x: Solve | undefined): boolean => !!x && x.status !== "failed" && fine(problemsOf(d, kinds, part, x.at));
  const duplicates = duplicatesIn(d, kinds, part);
  let { s, skip } = diagnosed(d, kinds, part, written, duplicates);
  const conflicting = holds(s) ? [] : indicesOf(s.conflicting);
  // Converged with nothing redundant is a minimum that misses a constraint, e.g. a point held on the wrong side of a line by an unsigned
  // distance; Failed is often one where PlaneGCS names conflicting constraints. Both are tried again.
  if (!holds(s)) {
    const again = retried(d, kinds, part, written, skip, holds);
    if (again) s = again;
  }
  if (holds(s)) {
    // PlaneGCS diagnoses where a solve starts and leaves out what it finds redundant there. Drawn degenerate, e.g. a line along the direction
    // its distance pulls it, a constraint that isn't redundant looks so; and where it ended, redundancy may be that wasn't where it started.
    // Diagnosed again where it ended, until that stays.
    for (let n = 0; n < 4; n++) {
      const again = diagnosed(d, kinds, part, s.at, duplicates, skip, true);
      if (!holds(again.s)) break;
      const same = samePositions(part, again.s.at, s.at);
      ({ s, skip } = again);
      if (same) break;
    }
    // A solve that ends on another branch than drawn, e.g. a dimension changed far from its drawing, is tried again in steps from the
    // drawing, which keep to its branch where they can (research/28, "Known difficulties").
    if (branchChanges(d, written, withPart(part, written, s)).length) {
      for (const n of [4, 16]) {
        const t = stepped(d, kinds, part, written, skip, n);
        if (t && holds(t) && !branchChanges(d, written, withPart(part, written, t)).length) {
          s = t;
          break;
        }
      }
    }
    if (s.dof > 0) s = settled(d, kinds, part, written, s, skip, holds);
  }
  return { s, skip, problems: problemsOf(d, kinds, part, s.at), conflicting: holds(s) ? [] : conflicting };
}

/** The equations of constraints written again as they were written before, e.g. by a merge: redundant, and left out without a trial. */
function duplicatesIn(d: Drawing, kinds: Map<string, Kind>, part: Part): Set<string> {
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const i of part.constraints) {
    const c = d.constraints[i]!;
    const key = JSON.stringify([c.kind, c.refs, c.value]);
    if (seen.has(key)) for (const x of encode(d, kinds, i, c.value)) out.add(x.id);
    seen.add(key);
  }
  return out;
}

/**
 * Part `part` solved from `at`, with the pieces of constraints PlaneGCS finds redundant there left out, which `skip`
 * gives. Redundant constraints leave it at Converged; without them it solves exactly. It names one redundant at a time,
 * and several in a group conflicting although they solve: without each of those in turn, the group shrinks, and it is
 * redundant if it holds all the same. Again until it names nothing new.
 */
function diagnosed(d: Drawing, kinds: Map<string, Kind>, part: Part, at: Positions, from: ReadonlySet<string> = new Set(), likely: ReadonlySet<string> = new Set(), atSolution = false): { s: Solve; skip: Set<string> } {
  const skip = new Set(from);
  let s = solvePart(d, kinds, part, at, { skip });
  // Also from a start PlaneGCS calls Failed, e.g. a solution rounded, where redundant constraints disagree by its last bits.
  for (let round = 0; round < 16 && (s.redundant.length || s.conflicting.length); round++) {
    const before = skip.size;
    for (const id of s.redundant) skip.add(id);
    // From where it is drawn, a solve that holds needs no trials: the group PlaneGCS calls conflicting there can be all of the part, and
    // where it is solved, which is diagnosed next, it names what it means.
    if (!s.redundant.length && !atSolution && s.status !== "failed" && fine(problemsOf(d, kinds, part, s.at))) break;
    let left = s.conflicting.length;
    // Those left out before first, then the later ones written, which a redundant constraint usually is: fewer trials until the group is gone.
    const order = [...s.conflicting].sort((a, b) => Number(likely.has(b)) - Number(likely.has(a)) || indexOfId(b) - indexOfId(a));
    for (const id of order) {
      if (skip.has(id)) continue;
      const trial = solvePart(d, kinds, part, at, { skip: new Set([...skip, id]) });
      // Redundant, not conflicting: without it the group shrinks, and it holds all the same.
      const holds = () => {
        const p = problemsOf(d, kinds, part, trial.at);
        return indexOfId(id) >= 0 ? !p.unmet.includes(indexOfId(id)) : !p.broken.length;
      };
      if (trial.status !== "failed" && trial.conflicting.length < left && holds()) {
        skip.add(id);
        for (const j of trial.redundant) skip.add(j);
        left = trial.conflicting.length;
        if (!left) break;
      }
    }
    if (skip.size === before) break;
    s = solvePart(d, kinds, part, at, { skip });
  }
  return { s, skip };
}

/** Whether a part is at the same positions in `a` and `b`, to well within the grid solutions are rounded to. */
function samePositions(part: Part, a: Positions, b: Positions): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) < 1e-8;
  return part.points.every((p) => near(a.points[p]![0], b.points[p]![0]) && near(a.points[p]![1], b.points[p]![1])) && part.curves.every((c) => !Object.hasOwn(a.radii, c) || near(a.radii[c]!, b.radii[c]!));
}

/** A part solved again after DogLeg didn't meet its constraints from `written`: dimensions stepped towards their values, then Levenberg-Marquardt; the first that `holds`. */
function retried(d: Drawing, kinds: Map<string, Kind>, part: Part, written: Positions, skip: ReadonlySet<string>, holds: (s: Solve | undefined) => boolean): Solve | undefined {
  for (const n of [2, 8]) {
    const s = stepped(d, kinds, part, written, skip, n);
    if (s && holds(s)) return s;
  }
  for (const without of [skip, new Set<string>()]) {
    const lm = solvePart(d, kinds, part, written, { algorithm: Algorithm.LevenbergMarquardt, skip: without });
    if (holds(lm)) return lm;
  }
  return undefined;
}

/** Part `part` solved from `from` in `n` steps, its dimensions from their values at `from` to those asked for; undefined without dimensions. */
function stepped(d: Drawing, kinds: Map<string, Kind>, part: Part, from: Positions, skip: ReadonlySet<string>, n: number): Solve | undefined {
  const dims = part.constraints.filter((i) => isDimension(d.constraints[i]!) && !skip.has(`#${i}`));
  if (!dims.length) return undefined;
  const start = new Map(dims.map((i) => [i, measure(d, d.constraints[i]!, from)]));
  let at = from;
  let s: Solve | undefined;
  for (let k = 1; k <= n; k++) {
    const values = new Map(dims.map((i) => [i, start.get(i)! + ((d.constraints[i]!.value! - start.get(i)!) * k) / n]));
    s = solvePart(d, kinds, part, at, { values, skip });
    if (s.status === "failed") return s;
    at = s.at;
  }
  return s;
}

/**
 * A solved part with freedom left, moved back towards where it is written as far as its constraints let it: a solve's
 * least-squares steps move free geometry too, e.g. a free height when the width changes, and it would drift edit by edit.
 * Each point and circle is pulled to where it is written by a temporary constraint, which PlaneGCS meets only within
 * what the others allow; kept if the part then still meets every constraint, on the same branch.
 */
function settled(d: Drawing, kinds: Map<string, Kind>, part: Part, written: Positions, s: Solve, skip: ReadonlySet<string>, holds: (s: Solve | undefined) => boolean): Solve {
  const fixed = projectedPoints(d);
  const extra = [
    ...part.points.flatMap((p, j): SketchPrimitive[] =>
      fixed.has(p)
        ? []
        : [
            { id: `#settle${j}.x`, type: "coordinate_x", p_id: p, x: written.points[p]![0], temporary: true },
            { id: `#settle${j}.y`, type: "coordinate_y", p_id: p, y: written.points[p]![1], temporary: true },
          ],
    ),
    ...part.curves.flatMap((c, j): SketchPrimitive[] => (d.curves[c]!.kind === "circle" && !d.curves[c]!.projected ? [{ id: `#settle${j}.r`, type: "circle_radius", c_id: c, radius: written.radii[c]!, temporary: true }] : [])),
  ];
  const moved = solvePart(d, kinds, part, s.at, { skip, extra });
  if (moved.status === "failed") return s;
  const check = solvePart(d, kinds, part, moved.at, { skip });
  if (!holds(check) || !samePositions(part, check.at, moved.at)) return s;
  if (branchChanges(d, withPart(part, written, s), withPart(part, written, check)).length) return s;
  return check;
}

/** Part `part`'s positions in `s` over the rest of `at`. */
const withPart = (part: Part, at: Positions, s: Solve): Positions => ({
  points: { ...at.points, ...Object.fromEntries(part.points.map((p) => [p, s.at.points[p]!])) },
  radii: { ...at.radii, ...Object.fromEntries(part.curves.flatMap((c) => (Object.hasOwn(s.at.radii, c) ? [[c, s.at.radii[c]!]] : []))) },
});

/**
 * How the solution differs in kind from the drawing as written, which a numeric solver can't tell
 * (research/28, "Known difficulties"): an arc that spans the other part of its circle, a cycle of
 * curves that runs the other way round, a point dimensioned from a line on its other side.
 */
/** How far from a half turn an arc's span has to be for it to lie on one side of its chord: 5°. */
const SIDE = Math.sin((5 * Math.PI) / 180);

export function branchChanges(d: Drawing, written: Positions, solved: Positions): string[] {
  const out: string[] = [];
  const tiny = (x: number) => Math.abs(x) < 1e-9;
  for (const [id, c] of Object.entries(d.curves)) {
    if (c.kind !== "arc" || c.projected) continue;
    const span = (at: Positions) => {
      const [cp, fp, tp] = c.points.map((p) => at.points[p]!) as [Point, Point, Point];
      let s = angleOf(sub(tp, cp)) - angleOf(sub(fp, cp));
      while (s <= 0) s += 2 * Math.PI;
      return s;
    };
    // Which side of its chord its centre lies on; an arc drawn about a half turn, e.g. a slot's end, has none.
    const side = (at: Positions) => Math.sin(span(at));
    const [a, b] = [side(written), side(solved)];
    if (Math.abs(a) > SIDE && Math.abs(b) > SIDE && Math.sign(a) !== Math.sign(b)) out.push(`arc ${id} spans the other part of its circle than drawn`);
  }
  for (const chain of cyclesOf(d)) {
    const polygon = (at: Positions) =>
      chain.flatMap(({ id, from }) => {
        const c = d.curves[id]!;
        if (c.kind !== "arc") return [at.points[from]!];
        // An arc's middle as well, so that its bulge counts.
        const [cp, fp, tp] = c.points.map((p) => at.points[p]!) as [Point, Point, Point];
        const a0 = angleOf(sub(fp, cp));
        let a1 = angleOf(sub(tp, cp));
        while (a1 <= a0) a1 += 2 * Math.PI;
        const r = len(sub(fp, cp));
        return [at.points[from]!, [cp[0] + r * Math.cos((a0 + a1) / 2), cp[1] + r * Math.sin((a0 + a1) / 2)] as Point];
      });
    const area = (poly: Point[]) => poly.reduce((s, p, i) => s + cross(p, poly[(i + 1) % poly.length]!), 0) / 2;
    // Drawn crossing or folding over itself, a chain runs neither way round.
    const drawn = polygon(written);
    if (!simple(drawn)) continue;
    // Flat, relative to its size, e.g. a loop its constraints make collinear, a chain runs neither way round either.
    const flat = (poly: Point[]) => {
      const perimeter = poly.reduce((s, p, i) => s + len(sub(poly[(i + 1) % poly.length]!, p)), 0);
      return Math.abs(area(poly)) <= 1e-7 * perimeter * perimeter;
    };
    const after = polygon(solved);
    if (flat(drawn) || flat(after)) continue;
    const [a, b] = [area(drawn), area(after)];
    const order = Object.keys(d.curves);
    if (!tiny(a) && !tiny(b) && Math.sign(a) !== Math.sign(b)) out.push(`${chain.map((x) => x.id).sort((x, y) => order.indexOf(x) - order.indexOf(y)).join(", ")} run the other way round than drawn`);
  }
  for (const c of d.constraints) {
    if (c.kind !== "distance" || c.value === undefined) continue;
    const kinds = c.refs.map((r) => (Object.hasOwn(d.points, r) ? "point" : d.curves[r]!.kind));
    const pl = kinds[0] === "point" && kinds[1] === "line" ? [c.refs[0]!, c.refs[1]!] : kinds[0] === "line" && kinds[1] === "point" ? [c.refs[1]!, c.refs[0]!] : undefined;
    if (!pl) continue;
    const [p, l] = pl as [string, string];
    const [a, b] = [sideOf(d, p, l, written), sideOf(d, p, l, solved)];
    // On the line, relative to its length, a point is on neither side.
    const on = (x: number, at: Positions) => Math.abs(x) <= 1e-7 * len(direction(d, l, at));
    if (!on(a, written) && !on(b, solved) && Math.sign(a) !== Math.sign(b)) out.push(`${p} lies on the other side of ${l} than drawn`);
  }
  for (const c of d.constraints) {
    if (c.kind !== "offset" || c.value === undefined) continue;
    for (const [copy, original] of offsetPairs(c)) {
      const [a, b] = [offsetSide(d, copy, original, written), offsetSide(d, copy, original, solved)];
      if (Math.abs(a) > 1e-7 && Math.abs(b) > 1e-7 && Math.sign(a) !== Math.sign(b)) out.push(`${copy} lies on the other side of ${original} than drawn`);
    }
  }
  return out;
}

/** Whether a closed polygon neither crosses nor touches itself, nor folds back along an edge. */
function simple(poly: Point[]): boolean {
  const n = poly.length;
  if (n < 3) return false;
  const edge = (i: number): [Point, Point] => [poly[i]!, poly[(i + 1) % n]!];
  const eps = 1e-12;
  for (let i = 0; i < n; i++) {
    const [p, q] = edge(i);
    if (len(sub(q, p)) < 1e-9) return false;
    for (let j = i + 1; j < n; j++) {
      const [r, s] = edge(j);
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      const scale = len(sub(q, p)) * len(sub(s, r));
      const d1 = cross(sub(q, p), sub(r, p)) / scale;
      const d2 = cross(sub(q, p), sub(s, p)) / scale;
      const d3 = cross(sub(s, r), sub(p, r)) / scale;
      const d4 = cross(sub(s, r), sub(q, r)) / scale;
      if (adjacent) {
        // Sharing an end, they fold back if they run along each other the opposite way.
        const [shared, x, y] = j === i + 1 ? [q, p, s] : [p, q, r];
        if (Math.abs(cross(sub(x, shared), sub(y, shared))) <= eps * len(sub(x, shared)) * len(sub(y, shared)) && dot(sub(x, shared), sub(y, shared)) > 0) return false;
        continue;
      }
      const straddles = (u: number, v: number) => (u > eps && v < -eps) || (u < -eps && v > eps);
      if (straddles(d1, d2) && straddles(d3, d4)) return false;
      // Touching or overlapping: an end of one on the other.
      const onSeg = (a: Point, b: Point, x: Point, dd: number) => Math.abs(dd) <= eps && dot(sub(x, a), sub(x, b)) <= 0;
      if (onSeg(p, q, r, d1) || onSeg(p, q, s, d2) || onSeg(r, s, p, d3) || onSeg(r, s, q, d4)) return false;
    }
  }
  return true;
}

/**
 * The cycles of a drawing's lines and arcs, end to end, each curve with the point it starts from in the cycle: one for
 * each curve that closes a loop, around the tree of the others, so that a loop with a diagonal or a tail at a corner is
 * checked as well as a plain one.
 */
function cyclesOf(d: Drawing): { id: string; from: string }[][] {
  const next = new Map<string, { id: string; to: string }[]>();
  const edges: { id: string; ends: [string, string] }[] = [];
  for (const [id, c] of Object.entries(d.curves)) {
    if (c.kind === "circle") continue;
    const ends = endsOf(c) as [string, string];
    edges.push({ id, ends });
    next.set(ends[0], [...(next.get(ends[0]) ?? []), { id, to: ends[1] }]);
    next.set(ends[1], [...(next.get(ends[1]) ?? []), { id, to: ends[0] }]);
  }
  // A breadth-first tree: each point's way back to its root, and how deep it is.
  const parent = new Map<string, { id: string; from: string } | undefined>();
  const depth = new Map<string, number>();
  const tree = new Set<string>();
  for (const root of next.keys()) {
    if (parent.has(root)) continue;
    parent.set(root, undefined);
    depth.set(root, 0);
    const queue = [root];
    for (let q = 0; q < queue.length; q++) {
      const v = queue[q]!;
      for (const { id, to } of next.get(v)!) {
        if (parent.has(to)) continue;
        parent.set(to, { id, from: v });
        depth.set(to, depth.get(v)! + 1);
        tree.add(id);
        queue.push(to);
      }
    }
  }
  const out: { id: string; from: string }[][] = [];
  for (const { id, ends } of edges) {
    if (tree.has(id)) continue;
    // From its first end up to where the tree joins it to its second, down to that, and back along it.
    let [a, b] = ends;
    const up: { id: string; from: string }[] = [];
    const down: { id: string; from: string }[] = [];
    const climb = (x: string, into: { id: string; from: string }[], forwards: boolean) => {
      const p = parent.get(x)!;
      into.push(forwards ? { id: p.id, from: x } : { id: p.id, from: p.from });
      return p.from;
    };
    while (depth.get(a)! > depth.get(b)!) a = climb(a, up, true);
    while (depth.get(b)! > depth.get(a)!) b = climb(b, down, false);
    while (a !== b) {
      a = climb(a, up, true);
      b = climb(b, down, false);
    }
    out.push([...up, ...down.reverse(), { id, from: ends[1] }]);
  }
  return out;
}

/**
 * The points and curves of a solved drawing that aren't fully constrained, as Fusion draws them blue: a
 * curve is free if one of its points is, or a circle's radius. Each part with freedom left is solved
 * with every point and radius pulled a little, each its own way, by temporary constraints, which
 * PlaneGCS meets as far as the drawing's constraints allow, as in a drag: what follows is free. Twice,
 * with other pulls, so that no free point stays by chance. Asked for by an editor only.
 */
export function freedom(d: Drawing, s: Solution): { points: string[]; curves: string[] } {
  if (s.failed) return { points: [], curves: [] };
  const kinds = kindsOf(d);
  const parts = partsOf(d);
  const free = new Set<string>();
  const fixed = projectedPoints(d);
  const reached = new Set(parts.flatMap((part) => [...part.points, ...part.curves]));
  for (const p of Object.keys(d.points)) if (!reached.has(p) && !fixed.has(p)) free.add(p);
  for (const [id, c] of Object.entries(d.curves)) if (c.kind === "circle" && !c.projected && !reached.has(id)) free.add(id);
  for (const part of parts) {
    if (!movable(d, part)) continue;
    // Diagnosed where it is solved: without its redundant pieces, PlaneGCS counts the freedom left right.
    const { s: base, skip } = diagnosed(d, kinds, part, s, duplicatesIn(d, kinds, part), new Set(), true);
    if (base.dof <= 0) continue;
    const circles = part.curves.filter((c) => d.curves[c]!.kind === "circle" && !d.curves[c]!.projected);
    const points = part.points.filter((p) => !fixed.has(p));
    // Pulls a thousandth of the part's size, wherever it is; smaller where they pull it off its constraints, e.g. points across one another.
    const size = sizeOf(part, s);
    // A fixed sequence, so that the same drawing finds the same.
    let seed = 1;
    const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
    for (let round = 0; round < 2; round++) {
      for (const step of [1e-3 * size, 1e-5 * size, 1e-7 * size]) {
        const extra: SketchPrimitive[] = [
          ...points.flatMap((p, j): SketchPrimitive[] => [
            { id: `#probe${j}.x`, type: "coordinate_x", p_id: p, x: s.points[p]![0] + step * random(), temporary: true },
            { id: `#probe${j}.y`, type: "coordinate_y", p_id: p, y: s.points[p]![1] + step * random(), temporary: true },
          ]),
          ...circles.map((c, j): SketchPrimitive => ({ id: `#probe${j}.r`, type: "circle_radius", c_id: c, radius: s.radii[c]! + step * random(), temporary: true })),
        ];
        // The pulls can't all be met, so PlaneGCS says Failed; what counts is that the drawing's own constraints still hold.
        const pulled = solvePart(d, kinds, part, s, { skip, extra });
        if (!fine(problemsOf(d, kinds, part, pulled.at))) continue;
        const moved = (a: number, b: number) => Math.abs(a - b) > 1e-3 * step;
        for (const p of points) if (moved(pulled.at.points[p]![0], s.points[p]![0]) || moved(pulled.at.points[p]![1], s.points[p]![1])) free.add(p);
        for (const c of circles) if (moved(pulled.at.radii[c]!, s.radii[c]!)) free.add(c);
        break;
      }
    }
  }
  const curves = Object.entries(d.curves).filter(([id, c]) => free.has(id) || c.points.some((p) => free.has(p))).map(([id]) => id);
  return { points: Object.keys(d.points).filter((p) => free.has(p)), curves };
}

/** A pull on a drawing while it is dragged: point `point` towards `to`, or circle `circle`'s radius to `radius`. */
export type Pull = { point: string; to: Point } | { circle: string; radius: number };

/**
 * Where a drag puts a solved drawing (research/28, "Dragging"): the parts the pulled points and
 * circles are in, solved from `from` with the pulls as temporary constraints, which the solver
 * meets as well as the drawing's own constraints allow; fully constrained geometry stays. The
 * rest stays where it is. Positions of a part the solver can't solve, or only by breaking one of
 * its constraints, stay as they were.
 */
export function drag(d: Drawing, from: Positions, all: readonly Pull[]): Positions {
  const kinds = kindsOf(d);
  // Projected geometry stays where it is.
  const fixed = projectedPoints(d);
  const pulls = all.filter((pull) => ("point" in pull ? !fixed.has(pull.point) : !d.curves[pull.circle]?.projected));
  const out: Positions = { points: { ...from.points }, radii: { ...from.radii } };
  const solvable = partsOf(d);
  const partOf = (id: string) => solvable.find((p) => p.points.includes(id) || p.curves.includes(id));
  const touched = new Set<Part>();
  for (const pull of pulls) {
    const id = "point" in pull ? pull.point : pull.circle;
    const part = partOf(id);
    if (part) touched.add(part);
    // Unconstrained geometry goes where it is pulled.
    else if ("point" in pull) out.points[pull.point] = [...pull.to];
    else out.radii[pull.circle] = pull.radius;
  }
  for (const part of touched) {
    if (!movable(d, part)) continue;
    const extra = pulls.flatMap((pull, j): SketchPrimitive[] => {
      if ("point" in pull)
        return part.points.includes(pull.point)
          ? [
              { id: `#pull${j}.x`, type: "coordinate_x", p_id: pull.point, x: pull.to[0], temporary: true },
              { id: `#pull${j}.y`, type: "coordinate_y", p_id: pull.point, y: pull.to[1], temporary: true },
            ]
          : [];
      return part.curves.includes(pull.circle) ? [{ id: `#pull${j}.r`, type: "circle_radius", c_id: pull.circle, radius: pull.radius, temporary: true }] : [];
    });
    // A pull the drawing's constraints don't let it follow is met as well as they allow, which PlaneGCS may call Converged. Where it fails,
    // e.g. with several redundant constraints, again without them; a step that breaks a constraint isn't taken.
    let s = solvePart(d, kinds, part, from, { extra });
    if (s.status === "failed") s = solvePart(d, kinds, part, from, { extra, skip: diagnosed(d, kinds, part, from).skip });
    if (s.status === "failed" || !fine(problemsOf(d, kinds, part, s.at))) continue;
    for (const p of part.points) out.points[p] = s.at.points[p]!;
    for (const c of part.curves) if (Object.hasOwn(s.at.radii, c)) out.radii[c] = s.at.radii[c]!;
  }
  return out;
}

// ---------- as paths ----------

/** Positions of a drawing as solved, or as written. */
export const positionsOf = (d: Drawing & { solution?: Solution }): Positions => d.solution ?? writtenOf(d);

/** A curve's geometry on its plane. */
export type CurveGeometry =
  | { kind: "line"; from: Point; to: Point }
  | { kind: "arc"; center: Point; radius: number; start: number; end: number }
  | { kind: "circle"; center: Point; radius: number }
  /** A projected curve that is none of them, as points along it, none for one seen end on. */
  | { kind: "curve"; points: Point[] };

/** A curve's geometry at positions `at`: a line's ends, an arc's centre, radius and angles counterclockwise, a circle's centre and radius. */
export function curveAt(d: Drawing, id: string, at: Positions): CurveGeometry {
  const c = d.curves[id]!;
  if (c.kind === "project") return { kind: "curve", points: [] };
  if (c.kind === "curve") {
    if (!c.segment || !c.start) return { kind: "curve", points: [] };
    const size = Math.max(...sampleCurve(c.start, c.segment, Infinity).map((p) => len(sub(p, c.start!))), 1e-3);
    return { kind: "curve", points: [c.start, ...sampleCurve(c.start, c.segment, size / 500)] };
  }
  if (c.kind === "line") return { kind: "line", from: at.points[c.points[0]]!, to: at.points[c.points[1]]! };
  if (c.kind === "circle") return { kind: "circle", center: at.points[c.points[0]]!, radius: own(at.radii, id) ?? c.radius };
  const [cp, fp, tp] = c.points.map((p) => at.points[p]!) as [Point, Point, Point];
  const start = angleOf(sub(fp, cp));
  let end = angleOf(sub(tp, cp));
  while (end <= start) end += 2 * Math.PI;
  return { kind: "arc", center: cp, radius: len(sub(fp, cp)), start, end };
}

/**
 * A drawing's curves as paths, solved or as written: each curve but construction ones a path of its
 * own, named by its id, a circle a closed one. Curves on points that aren't there are left out, as
 * a drawing that isn't one is drawn as far as it goes.
 */
export function drawingPaths(d: Drawing & { solution?: Solution }): Path[] {
  const at = positionsOf(d);
  return Object.entries(d.curves ?? {}).flatMap(([id, c]): Path[] => {
    if (c.construction || c.kind === "project" || !Array.isArray(c.points) || !c.points.every((p) => isPoint(at.points[p]))) return [];
    if (c.kind === "curve") {
      if (!c.segment || !c.start) return [];
      const end = c.segment.kind === "arc" ? sampleCurve(c.start, c.segment, Infinity).at(-1)! : c.segment.to;
      return [{ id, start: c.start, closed: len(sub(end, c.start)) < 1e-7, segments: [{ id, curve: c.segment }] }];
    }
    const g = curveAt(d, id, at);
    if (g.kind === "curve") return [];
    if (g.kind === "line") return [{ id, start: g.from, closed: false, segments: [{ id, curve: { kind: "line", to: g.to } }] }];
    const [cx, cy] = g.center;
    const r = g.radius;
    if (!(r > 0)) return [];
    const start: SketchPoint = g.kind === "circle" ? [cx + r, cy] : [cx + r * Math.cos(g.start), cy + r * Math.sin(g.start)];
    const [from, to] = g.kind === "circle" ? [0, 2 * Math.PI] : [g.start, g.end];
    return [{ id, start, closed: g.kind === "circle", segments: [{ id, curve: { kind: "arc", center: g.center, u: [r, 0], v: [0, r], from, to } }] }];
  });
}

/** A drawing's points on no curve, which e.g. an instance pattern places its instances at. */
export function loosePoints(d: Drawing & { solution?: Solution }): Record<string, Point> {
  const on = new Set(Object.values(d.curves ?? {}).flatMap((c) => c.points ?? []));
  const at = positionsOf(d);
  return Object.fromEntries(Object.keys(d.points ?? {}).flatMap((p) => (on.has(p) || !isPoint(at.points[p]) ? [] : [[p, at.points[p]!]])));
}

/** A drawing's lines, construction lines too, from their first point to their second, e.g. axes to revolve about. */
export function drawingLines(d: Drawing & { solution?: Solution }): Map<string, [Point, Point]> {
  const at = positionsOf(d);
  const out = new Map<string, [Point, Point]>();
  for (const [id, c] of Object.entries(d.curves ?? {})) if (c.kind === "line" && c.points.every((p) => isPoint(at.points[p]))) out.set(id, [at.points[c.points[0]]!, at.points[c.points[1]]!]);
  return out;
}
