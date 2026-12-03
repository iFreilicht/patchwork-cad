/**
 * The built-in feature subset of PoC 2 (research/07): sketch, extrude (new, join, cut), fillet,
 * chamfer, combine (research/15) and move. The modelling operations are ported from research/03's prototype (model.ts), because
 * replicad doesn't expose OCCT's history. And `body`, which adopts shapes made with replicad (research/11).
 */
import { Shape as ReplicadShape, type AnyShape } from "replicad";
import type { BRepAlgoAPI_BuilderAlgo } from "replicad-opencascadejs";
import { add, cross, describe, describeFace, dist, dot, scale, sub, unit, type Vec } from "./geom.ts";
import { imageInfo } from "./image.ts";
import { key, piece, type Name } from "./names.ts";
import { boolean, copyShape, listToArray, oc, progress, ShapeIndex, subShapes, type Shape } from "./oc.ts";
import type { Ref } from "./refs.ts";
import { copyOf, propagate, withTopology, type Hist, type History } from "./topo.ts";
import { Body, buildApart, decalsOf, defineFeature, FeatureError, markReusable, placementOf, setDecals, setPlacement, Sketch, type Decal, type FeatureContext, type FeatureMeta, type Frame, type Profile } from "./feature.ts";
import { joinRegions, type RegionRef } from "./profile.ts";
import { schemas } from "./schema.ts";

// ---------- planes and profiles ----------

const PLANES: Record<string, Frame> = {
  XY: { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] },
  XZ: { origin: [0, 0, 0], normal: [0, -1, 0], xDir: [1, 0, 0] },
  YZ: { origin: [0, 0, 0], normal: [1, 0, 0], xDir: [0, 1, 0] },
};

/** An origin plane, moved by `offset` along its normal. XZ faces -Y, so its sketch y axis is +Z. */
export function plane(name: "XY" | "XZ" | "YZ", offset = 0): Frame {
  const p = PLANES[name];
  if (!p) throw new Error(`plane(): unknown plane ${JSON.stringify(name)}`);
  return { ...p, origin: scale(p.normal, offset) };
}

/** An axis-aligned rectangle with segments front (from y0), right, back and left. */
export function rect({ from, to }: { from: [number, number]; to: [number, number] }): Profile {
  const [x0, y0] = from;
  const [x1, y1] = to;
  return { kind: "polygon", points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], ids: ["front", "right", "back", "left"] };
}

export function circle({ center, radius, id = "c" }: { center: [number, number]; radius: number; id?: string }): Profile {
  return { kind: "circle", center, radius, id };
}

/** A closed polygon: each key is a segment id, its value the segment's start point; the last segment closes the loop. */
export function polygon(segments: Record<string, [number, number]>): Profile {
  return { kind: "polygon", points: Object.values(segments), ids: Object.keys(segments) };
}

/**
 * Sketch frame on a planar face: the origin is the world origin projected onto the plane, x is
 * world X projected (world Y if X is normal to the face). Independent of the face's extent.
 */
function frameOnFace(face: Shape): Frame {
  const o = oc();
  const ad = new o.BRepAdaptor_Surface(o.TopoDS.Face(face), true);
  if (ad.GetType() !== o.GeomAbs_SurfaceType.GeomAbs_Plane) throw new FeatureError("the sketch plane is not a planar face");
  const ax = ad.Plane().Axis();
  let n: Vec = [ax.Direction().X(), ax.Direction().Y(), ax.Direction().Z()];
  if (face.Orientation() === o.TopAbs_Orientation.TopAbs_REVERSED) n = scale(n, -1);
  const loc: Vec = [ax.Location().X(), ax.Location().Y(), ax.Location().Z()];
  ad.delete();
  const origin = scale(n, dot(n, loc));
  const wx: Vec = Math.abs(n[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
  const xDir = unit(sub(wx, scale(n, dot(wx, n))));
  return { origin, normal: n, xDir };
}

const isFrame = (x: unknown): x is Frame => typeof x === "object" && x !== null && "normal" in x && "xDir" in x;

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

export const sketch = markReusable(defineFeature<{ plane: Frame | Ref; profile: Profile; body?: Body }, Sketch>({
  type: "sketch",
  ...schemas.sketch,
  fallback: (p, name, message) => new Sketch(name, PLANES["XY"]!, p.profile, message),
  build({ plane, profile, body }, ctx) {
    if (profile?.kind === "paths" && profile.error) throw new FeatureError(profile.error);
    const placed = (frame: Frame) => {
      const made = new Sketch(ctx.name, frame, profile);
      // Its regions are found here, so that curves that can't be intersected fail the sketch.
      void made.regions;
      return made;
    };
    if (isFrame(plane)) return placed(plane);
    if (body === undefined) throw new FeatureError("a sketch on a face needs the face's body");
    expectBody(body, "body");
    // Pieces of a face in one plane give one sketch plane (research/24-piece-names.md).
    const frames = (faces: Shape[]) => faces.map(frameOnFace);
    const same = (a: Frame, b: Frame) => dist(a.origin, b.origin) < 1e-6 && dist(a.normal, b.normal) < 1e-9;
    const [face] = ctx.resolve(body, "plane", plane, (faces) => {
      try {
        const [first, ...rest] = frames(faces);
        return rest.every((f) => same(first!, f));
      } catch {
        return false;
      }
    });
    return placed(frameOnFace(face!));
  },
}));

/** A copy of a face, moved by `v`: its edges and geometry are new, so the face is left as it was. */
function moveFace(face: Shape, v: Vec): Shape {
  const o = oc();
  const t = new o.gp_Trsf();
  t.SetTranslation(new o.gp_Vec(v[0], v[1], v[2]));
  return new o.BRepBuilderAPI_Transform(face, t, true, false).Shape();
}

type Operation = "new" | "join" | "cut";

/** Shapes as the list type of OCCT's history. */
const listOf = (shapes: Shape[]) => ({ Size: () => shapes.length, First: () => shapes[0]!, RemoveFirst: () => void shapes.shift() });

/** Faces or edges ordered by centroid, then by area or length; differences under 1e-6 count as none. */
function byPosition(shapes: Shape[]): Shape[] {
  if (shapes.length < 2) return shapes;
  const kind = shapes[0]!.ShapeType() === oc().TopAbs_ShapeEnum.TopAbs_FACE ? "face" : "edge";
  const keys = shapes.map((s) => {
    const info = describe(s, kind);
    return [...info.centroid, info.kind === "face" ? info.area : info.length];
  });
  const compare = (a: number, b: number) => keys[a]!.map((x, j) => x - keys[b]![j]!).find((d) => Math.abs(d) > 1e-6) ?? 0;
  return shapes.map((_, i) => i).sort(compare).map((i) => shapes[i]!);
}

/**
 * Unifies same-domain faces and edges after a boolean, as replicad does after every one
 * (fuseShapes/cutShape), and gives the boolean's history in an order that is the same in every
 * build. OCCT merges the unifier's history into the boolean's by appending the pieces the unifier
 * rebuilt in the order of a map hashed by address, so piece indices changed from build to build
 * (research/03, kernel findings). Pieces it kept stay in the boolean's order; rebuilt ones follow, by position.
 */
function simplify(bop: BRepAlgoAPI_BuilderAlgo): History {
  const before = new ShapeIndex([...subShapes(bop.Shape(), "face"), ...subShapes(bop.Shape(), "edge")]);
  bop.SimplifyResult(true, true, 1e-3);
  return {
    Generated: (s) => bop.Generated(s),
    IsDeleted: (s) => bop.IsDeleted(s),
    Modified(s) {
      const mods = listToArray(bop.Modified(s));
      return listOf([...mods.filter((m) => before.indexOf(m) >= 0), ...byPosition(mods.filter((m) => before.indexOf(m) < 0))]);
    },
  };
}

/** OCCT's Precision::Confusion(): shorter lengths are zero. */
const ZERO_LENGTH = 1e-7;

/**
 * Extrudes regions of a sketch (`regions`, all of a sketch with one), joined where they touch. A
 * side face is named by the segment it was swept from; a segment, or a cap, that gives several
 * faces names each a piece, `extrude1.side["leaf.3"].piece(extrude1, 2)`.
 */
export const extrude = markReusable(defineFeature<
  { sketch: Sketch; regions?: RegionRef | RegionRef[]; distance?: number; operation?: Operation; target?: Body; extent?: "distance" | "through" },
  Body
>({
  type: "extrude",
  ...schemas.extrude,
  inputs: ({ target, operation }) => (operation && operation !== "new" ? [target] : []),
  // A join or cut without a valid target has nothing to pass through: it gives an empty body, so that only it and its users fail.
  fallback: (_, name) => emptyBody(name),
  build({ sketch: sk, regions, distance = 10, operation = "new", target, extent = "distance" }, ctx) {
    if (!(sk instanceof Sketch)) throw new FeatureError("sketch: expected a sketch");
    if (sk.broken) throw new FeatureError(`sketch ${sk.name} is broken: ${sk.broken}`);
    if (operation !== "new") {
      if (target === undefined) throw new FeatureError(`a ${operation} needs a target body`);
      expectBody(target, "target");
    }
    const o = oc();
    const chosen = ctx.resolveRegions(sk, "regions", regions).map((i) => sk.regions[i]!);
    const { face, edges } = joinRegions(chosen, sk.arrangement.pieces);
    const through = extent === "through";
    // A zero-length prism is degenerate, and a boolean on it never returns (replicad-opencascadejs 1.1.0).
    if (!through && !(Number.isFinite(distance) && Math.abs(distance) >= ZERO_LENGTH)) throw new FeatureError(`distance: expected a finite length other than 0, got ${distance}`);
    // The distance runs along the sketch's normal, whatever the operation, as Fusion's does: into a body
    // a sketch lies on is negative. "Through" is symmetric and long, its caps named as they always were.
    const dir = operation === "cut" ? scale(sk.frame.normal, -1) : sk.frame.normal;
    // A copy, also where it doesn't move: a prism changes the edges of the face it sweeps, which belong
    // to the sketch, so that the next prism of the same face came out differently (research/25).
    const base = moveFace(face, through ? scale(dir, -500) : [0, 0, 0]);
    const vec = through ? scale(dir, 1000) : scale(sk.frame.normal, distance);
    const mk = new o.BRepPrimAPI_MakePrism(base, new o.gp_Vec(vec[0], vec[1], vec[2]), false, true);
    mk.Build(progress());
    if (!mk.IsDone()) throw new FeatureError("the extrusion failed");
    const tool = mk.Shape();
    // Prism history refers to the (possibly moved) base face's edges, in the same order.
    const baseEdges = subShapes(base, "edge");
    const toolFaces = subShapes(tool, "face");
    const toolHist: Hist[] = toolFaces.map(() => new Map());
    const toolIndex = new ShapeIndex(toolFaces);
    const nameFace = (target: Shape, n: Name) => {
      const i = toolIndex.indexOf(target);
      if (i >= 0) toolHist[i]!.set(key(n), n);
    };
    // Names that several faces get are numbered, in the order of the base's edges or faces.
    const named = (faces: Shape[][], names: Name[][]) => {
      const counts = new Map<string, number>();
      for (const [k, list] of names.entries()) for (const n of list) counts.set(key(n), (counts.get(key(n)) ?? 0) + faces[k]!.length);
      const seen = new Map<string, number>();
      faces.forEach((list, k) =>
        list.forEach((f) =>
          names[k]!.forEach((n) => {
            if (counts.get(key(n))! < 2) return nameFace(f, n);
            const j = (seen.get(key(n)) ?? 0) + 1;
            seen.set(key(n), j);
            nameFace(f, piece(n, ctx.name, j));
          }),
        ),
      );
    };
    named(
      edges.map((_, k) => listToArray(mk.Generated(baseEdges[k]!))),
      edges.map(({ ids }) => ids.map((seg): Name => ({ t: "side", feature: ctx.name, seg }))),
    );
    named([subShapes(mk.FirstShape(), "face")], [[{ t: "cap", feature: ctx.name, cap: "start" }]]);
    named([subShapes(mk.LastShape(), "face")], [[{ t: "cap", feature: ctx.name, cap: "end" }]]);
    const toolTopo = withTopology(tool, toolFaces, toolHist);
    if (operation === "new") return new Body(ctx.name, toolTopo);

    const t = target!.topo;
    const bop = boolean(operation === "join" ? "fuse" : "cut", t.shape, tool);
    if (!bop.IsDone()) throw new FeatureError(`the ${operation} failed`);
    return new Body(ctx.name, propagate(simplify(bop), [t, toolTopo], [], bop.Shape(), ctx.name));
  },
}));

function blend(type: "fillet" | "chamfer", body: Body, refs: Ref[], size: number, ctx: FeatureContext): Body {
  expectBody(body, "body");
  const t = body.topo;
  const picked = ctx.resolve(body, "edges", refs, true);
  if (picked.length === 0) throw new FeatureError("no edges selected");
  const o = oc();
  const mk = type === "fillet" ? new o.BRepFilletAPI_MakeFillet(t.shape, o.ChFi3d_FilletShape.ChFi3d_Rational) : new o.BRepFilletAPI_MakeChamfer(t.shape);
  for (const e of picked) mk.Add(size, o.TopoDS.Edge(e));
  mk.Build(progress());
  if (!mk.IsDone()) throw new FeatureError(`the ${type} failed (OCCT)`);
  // Blends propagate along tangent edge chains, and OCCT reports the faces they create as generated
  // from whichever edge or vertex of the chain made them, not only from the picked edges. So every
  // input edge and vertex is asked.
  const gens: { from: Shape; name: Name }[] = t.edges.map((e, i) => ({ from: e, name: { t: "blend", feature: ctx.name, edge: [...t.edgeHist[i]!.values()] } }));
  for (const v of subShapes(t.shape, "vertex")) gens.push({ from: v, name: { t: "corner", feature: ctx.name } });
  return new Body(ctx.name, propagate(mk as unknown as History, [t], gens, mk.Shape(), ctx.name));
}

export const fillet = markReusable(defineFeature<{ body: Body; edges: Ref[]; radius: number }, Body>({
  type: "fillet",
  ...schemas.fillet,
  inputs: ({ body }) => [body],
  build: ({ body, edges, radius }, ctx) => blend("fillet", body, edges, radius, ctx),
}));

export const chamfer = markReusable(defineFeature<{ body: Body; edges: Ref[]; distance: number }, Body>({
  type: "chamfer",
  ...schemas.chamfer,
  inputs: ({ body }) => [body],
  build: ({ body, edges, distance }, ctx) => blend("chamfer", body, edges, distance, ctx),
}));

/**
 * Joins its tool bodies to its target, cuts them from it or intersects them with it, one after
 * another. It consumes the tools as well as the target, as Fusion's Combine does without "Keep
 * Tools" (research/15): a later feature can still use a tool, which forks it.
 */
export const combine = markReusable(defineFeature<{ target: Body; tools: Body[]; operation?: "join" | "cut" | "intersect" }, Body>({
  type: "combine",
  ...schemas.combine,
  inputs: ({ target, tools }) => [target, ...(Array.isArray(tools) ? tools : [])],
  build({ target, tools, operation = "join" }, ctx) {
    expectBody(target, "target");
    if (!Array.isArray(tools) || tools.length === 0) throw new FeatureError("tools: select at least one body");
    tools.forEach((tool, i) => expectBody(tool, `tools[${i}]`));
    if (tools.includes(target)) throw new FeatureError(`tools: ${target.name} is the target`);
    if (!["join", "cut", "intersect"].includes(operation)) throw new FeatureError(`operation: expected join, cut or intersect, got ${String(operation)}`);
    let topo = target.topo;
    for (const tool of tools) {
      const bop = boolean(operation === "join" ? "fuse" : operation === "cut" ? "cut" : "common", topo.shape, tool.topo.shape);
      if (!bop.IsDone()) throw new FeatureError(`the ${operation} with ${tool.name} failed`);
      topo = propagate(simplify(bop), [topo, tool.topo], [], bop.Shape(), ctx.name);
    }
    if (topo.faces.length === 0) throw new FeatureError(`the ${operation} leaves nothing`);
    const made = new Body(ctx.name, topo);
    // A cut keeps the target's decals; the tools' faces it keeps are the target's now, inside it (research/21, "Decal").
    if (operation === "cut") setDecals(made, decalsOf(target));
    return made;
  },
}));

/**
 * A copy of a body, translated by `x`, `y` and `z`. The input stays a body of its own, so it is not an
 * input that the copy consumes. Its faces and edges are named by the copy and their names in the
 * original, `lid.plate.end`, so that references tell the copy from the original and from other copies.
 */
export const move = markReusable(defineFeature<{ body: Body; x?: number; y?: number; z?: number }, Body>({
  type: "move",
  ...schemas.move,
  fallback: (_, name) => emptyBody(name),
  build({ body, x = 0, y = 0, z = 0 }, ctx) {
    expectBody(body, "body");
    for (const [axis, v] of [["x", x], ["y", y], ["z", z]] as const) if (!Number.isFinite(v)) throw new FeatureError(`${axis}: expected a finite length, got ${v}`);
    const o = oc();
    const t = new o.gp_Trsf();
    t.SetTranslation(new o.gp_Vec(x, y, z));
    const mk = new o.BRepBuilderAPI_Transform(body.topo.shape, t, true, false);
    if (!mk.IsDone()) throw new FeatureError("the move failed");
    const made = new Body(ctx.name, copyOf(propagate(mk as unknown as History, [body.topo], [], mk.Shape(), ctx.name), ctx.name));
    // The copy's decals move with it, and a placed body's copy lies where it was moved (research/27).
    setDecals(made, decalsOf(body).map((d) => ({ ...d, center: add(d.center, [x, y, z]) })));
    const placement = placementOf(body);
    if (placement) setPlacement(made, { ...placement, matrix: placement.matrix.map((v, i) => (i === 3 ? v + x : i === 7 ? v + y : i === 11 ? v + z : v)) });
    return made;
  },
}));

// ---------- decals ----------

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * An image on a planar face of a body (research/21, "Decal"): `width` wide, its height from the
 * image's aspect, its middle at `center` in the face's sketch frame, turned by `angle` degrees about
 * the face's normal. It returns a new version of the body that carries the decal, and later features
 * keep it: the view draws it on the body's faces that lie in the face's plane, within its rectangle.
 * The image is an import's bytes (PNG, JPEG, GIF, WebP or SVG) or an SVG's text; it is never decoded here.
 */
export const decal = markReusable(defineFeature<{ body: Body; face: Ref; image: Uint8Array | string; width: number; center?: [number, number]; angle?: number }, Body>({
  type: "decal",
  ...schemas.decal,
  inputs: ({ body }) => [body],
  build({ body, face, image, width, center = [0, 0], angle = 0 }, ctx) {
    expectBody(body, "body");
    if (!finite(width) || width <= 0) throw new FeatureError(`width: expected a length greater than 0, got ${String(width)}`);
    if (!Array.isArray(center) || center.length !== 2 || !center.every(finite)) throw new FeatureError(`center: expected [x, y], got ${JSON.stringify(center)}`);
    if (!finite(angle)) throw new FeatureError(`angle: expected a number of degrees, got ${String(angle)}`);
    let info;
    try {
      info = imageInfo(image);
    } catch (error) {
      throw new FeatureError(`image: ${(error as Error).message}`);
    }
    const [shape] = ctx.resolve(body, "face", face, false);
    let frame: Frame;
    try {
      frame = frameOnFace(shape!);
    } catch {
      throw new FeatureError("face: a decal lies on a planar face, and this one isn't");
    }
    const yDir = cross(frame.normal, frame.xDir);
    const a = (angle * Math.PI) / 180;
    const u = add(scale(frame.xDir, Math.cos(a)), scale(yDir, Math.sin(a)));
    const d: Decal = {
      name: ctx.name,
      image,
      mimeType: info.mimeType,
      center: add(frame.origin, add(scale(frame.xDir, center[0]), scale(yDir, center[1]))),
      u,
      v: cross(frame.normal, u),
      normal: frame.normal,
      width,
      height: (width * info.height) / info.width,
    };
    const made = new Body(ctx.name, body.topo);
    setDecals(made, [...decalsOf(body), d]);
    return made;
  },
}));

// ---------- STEP files ----------

let stepFiles = 0;

/**
 * The shapes of a STEP file's bytes, or its text, read with OCCT's `STEPControl_Reader` as replicad's
 * `importSTEP` reads them, but synchronously, as the bytes are at hand (research/21, "Files as modules").
 */
function readStep(file: Uint8Array | string): Shape {
  const bytes = typeof file === "string" ? new TextEncoder().encode(file) : file;
  if (!(bytes instanceof Uint8Array)) throw new FeatureError(`file: expected a STEP file's bytes or text, got ${file === undefined ? "nothing" : typeof file}`);
  // ISO 10303-21's files start with their magic, after white space or a byte order mark at most.
  const head = new TextDecoder().decode(bytes.subarray(0, 64)).replace(/^\uFEFF?\s*/, "");
  if (!head.startsWith("ISO-10303-21")) throw new FeatureError("file: it isn't a STEP file");
  const o = oc();
  const fs = (o as unknown as { FS: { writeFile(path: string, data: Uint8Array): void; unlink(path: string): void } }).FS;
  const path = `/patchwork-cad-${++stepFiles}.step`;
  fs.writeFile(path, bytes);
  const reader = new o.STEPControl_Reader();
  try {
    if (reader.ReadFile(path) !== o.IFSelect_ReturnStatus.IFSelect_RetDone) throw new FeatureError("file: the STEP file can't be read");
    reader.TransferRoots(progress());
    const shape = reader.OneShape();
    if (shape.IsNull() || subShapes(shape, "face").length === 0) throw new FeatureError("file: the STEP file has no shapes with faces");
    return shape;
  } finally {
    reader.delete();
    fs.unlink(path);
  }
}

/**
 * A body of a STEP file (research/21, "Files as modules"): `step({ file: bracket })`, where `bracket`
 * is an import's bytes. All its shapes are one body, its faces named by their centroids, as
 * `body()` names an adopted shape's (research/11), `step1.faceAt([…])`; it can be joined, cut and
 * filleted as any other. Model units are millimetres: OCCT converts the file's own units to them.
 */
export const step = markReusable(defineFeature<{ file: Uint8Array | string }, Body>({
  type: "step",
  ...schemas.step,
  fallback: (_, name) => emptyBody(name),
  build: ({ file }, ctx) => adoptShape(readStep(file), ctx.name),
}));

// ---------- adopting shapes ----------

type Adoptable = AnyShape | Body;

/** What `body()` adopts: a shape, a body, an object of them by name, or a function that returns those, like a model's `main`. */
export type BodySource = Adoptable | Readonly<Record<string, Adoptable>> | (() => Adoptable | Readonly<Record<string, Adoptable>>);

/** Whether `value` is an object of shapes by name, like a model's `return { base, lid }`, rather than a shape. */
const isNamed = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

/**
 * A body from a shape without history. Each face is named by its centroid (`cut_plate.faceAt([…])`),
 * each edge by its adjacent faces. A body of this library is treated the same: its history is not
 * kept (research/11, "Open"). A replicad shape is copied: replicad deletes its OCCT shape once the
 * shape is garbage-collected, or when the model deletes it, and a body may be reused in later builds
 * (research/25).
 */
function adoptOne(value: unknown, name: string): Body {
  const shape = value instanceof Body ? value.topo.shape : value instanceof ReplicadShape ? copyShape(value.wrapped as Shape) : undefined;
  if (!shape) throw new FeatureError(`expected a shape, got ${value === undefined ? "nothing" : typeof value}`);
  return adoptShape(shape, name);
}

/** A body of an OCCT shape without history, its faces named by their centroids (`adoptOne`). */
function adoptShape(shape: Shape, name: string): Body {
  const faces = subShapes(shape, "face");
  const hist: Hist[] = faces.map((f) => {
    const n: Name = { t: "at", feature: name, near: describeFace(f).centroid };
    return new Map([[key(n), n]]);
  });
  return new Body(name, withTopology(shape, faces, hist));
}

const adopt = markReusable(defineFeature<{ source: BodySource }, Body | Record<string, Body>>({
  type: "body",
  ...schemas.body,
  // A failing function makes empty bodies, as many as are declared, so that only it and its users fail.
  fallback: (_, name, _message, meta) => (meta.destructured ? Object.fromEntries(Object.entries(meta.destructured).map(([k, n]) => [k, emptyBody(n)])) : emptyBody(name)),
  build: ({ source }, ctx, meta: FeatureMeta) => adoptMade(typeof source === "function" ? source() : source, ctx.name, meta),
}));

/**
 * Bodies of what a function made, as `body()` and `model()` adopt it: a body of a shape, or bodies by
 * name of an object, those declared if it is destructured. `adopt` makes each one's body.
 */
function adoptMade(value: unknown, name: string, meta: FeatureMeta, adopt: (value: unknown, name: string) => Body = adoptOne): Body | Record<string, Body> {
  if (!isNamed(value)) {
    const declared = Object.keys(meta.destructured ?? {});
    if (declared.length > 0) throw new FeatureError(`${declared.join(", ")} ${declared.length === 1 ? "is" : "are"} declared, but it made one shape`);
    return adopt(value, name);
  }
  // Destructured, it adopts the declared keys only, as destructuring reads only those.
  const keys = meta.destructured ? Object.keys(meta.destructured) : Object.keys(value);
  const missing = keys.filter((k) => !Object.hasOwn(value, k));
  if (missing.length > 0) {
    const made = Object.keys(value);
    throw new FeatureError(`${missing.join(", ")} ${missing.length === 1 ? "isn't one" : "aren't"} of its outputs${made.length > 0 ? `, which are ${made.join(", ")}` : "; it has none"}`);
  }
  return Object.fromEntries(keys.map((k) => [k, adopt(value[k], meta.destructured?.[k] ?? `${name}.${k}`)]));
}

/**
 * Another model's body as a body of this one, its faces and edges named through it as a joint's
 * copy's are, by the other model's own features: `lid.lid.side.front` is the face `lid.side.front`
 * of the other model, in this one's `lid`. So a reference to it holds when the other model's
 * parameters change, as references in that model do. It keeps its decals. A replicad shape it
 * returned has no names to keep and is adopted (`adoptOne`).
 */
function through(value: unknown, name: string): Body {
  if (!(value instanceof Body)) return adoptOne(value, name);
  const made = new Body(name, copyOf(value.topo, name));
  setDecals(made, decalsOf(value));
  return made;
}

/** What `model()` calls: another model's module, its `main` as the default export and the values it is made with by default. */
export interface ModelModule {
  default: (params: Record<string, unknown>) => unknown;
  defaultParams?: Readonly<Record<string, unknown>>;
}

const whatIs = (value: unknown) => (value === undefined ? "nothing" : value === null ? "null" : Array.isArray(value) ? "an array" : typeof value);

const callModel = markReusable(defineFeature<{ of: ModelModule; params?: Readonly<Record<string, unknown>> }, Body | Record<string, Body>>({
  type: "model",
  ...schemas.model,
  // A model that fails makes empty bodies, as many as are declared, as a failing body() does.
  fallback: (_, name, _message, meta) => (meta.destructured ? Object.fromEntries(Object.entries(meta.destructured).map(([k, n]) => [k, emptyBody(n)])) : emptyBody(name)),
  build({ of, params }, ctx, meta: FeatureMeta) {
    if (typeof of !== "object" || of === null || typeof of.default !== "function") throw new FeatureError(`of: expected a model, imported as \`import * as lid_model from "…"\`, got ${typeof of === "function" ? "a function" : whatIs(of)}`);
    const defaults = of.defaultParams;
    if (params !== undefined && !isNamed(params)) throw new FeatureError(`params: expected values by name, e.g. { width: 80 }, got ${whatIs(params)}`);
    // A model's parameters are its defaults' keys; one that has none takes any.
    if (params && isNamed(defaults)) {
      const unknown = Object.keys(params).filter((k) => !Object.hasOwn(defaults, k));
      const known = Object.keys(defaults);
      if (unknown.length > 0) throw new FeatureError(`params: ${unknown.join(", ")} ${unknown.length === 1 ? "isn't a parameter" : "aren't parameters"} of the model, ${known.length > 0 ? `whose parameters are ${known.join(", ")}` : "which has none"}`);
    }
    const main = of.default;
    return adoptMade(buildApart(() => main({ ...defaults, ...params })), ctx.name, meta, through);
  },
}));

/**
 * The bodies of another model, made with values for its parameters, which features use as any
 * other's: `const { lid, base } = model({ of: lid_model, params: { width: 80 } })`, where
 * `lid_model` is the model imported as a module, `import * as lid_model from "automerge:…"`. It
 * calls the model's `main` with its `defaultParams` and `params` over them, and gives what it
 * returns as `body()` does: a body for a shape, and an object of bodies, destructured or not, for an
 * object. Their faces are named through it by the other model's features, `lid.lid.side.front`.
 */
export function model<R extends Body | Record<string, Body> = Record<string, Body>>(params: { of: ModelModule; params?: Readonly<Record<string, unknown>> }, meta?: FeatureMeta): R {
  return callModel(params, meta) as R;
}

/**
 * Adopts shapes made with replicad as bodies that features can use, e.g.
 * `const cut_plate = body(() => plate.cut(bore))` or `const { base, lid } = body(() => box.default(box.defaultParams))`
 * (research/11). It returns a body for a shape and an object of bodies for an object, as `main` does.
 */
export function body(source: Adoptable | (() => Adoptable), meta?: FeatureMeta): Body;
export function body<K extends string>(source: Readonly<Record<K, Adoptable>> | (() => Readonly<Record<K, Adoptable>>), meta?: FeatureMeta): Record<K, Body>;
export function body(source: BodySource, meta?: FeatureMeta): Body | Record<string, Body>;
export function body(source: BodySource, meta?: FeatureMeta): Body | Record<string, Body> {
  return adopt({ source }, meta);
}

// ---------- trying out build progress ----------

const wait = markReusable(defineFeature<{ seconds: number; body?: Body }, Body | Record<string, never>>({
  type: "delay",
  ...schemas.delay,
  inputs: ({ body }) => [body],
  fallback: () => ({}),
  build({ seconds, body }, ctx) {
    if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) throw new FeatureError(`seconds: expected a duration of at least 0, got ${String(seconds)}`);
    if (body !== undefined) expectBody(body, "body");
    const end = performance.now() + seconds * 1000;
    while (performance.now() < end);
    return body ? new Body(ctx.name, body.topo) : {};
  },
}));

/**
 * Waits `seconds` and makes nothing, as a slow feature would, to try out build progress
 * (research/23): `delay(2)`. As every feature, it is reused while its arguments are the same, so it
 * waits again only when they change. `delay({ seconds: 2, body: fillet1 })` also waits whenever
 * `fillet1` changes, and passes it on as a new version of the body.
 */
export function delay(seconds: number, meta?: FeatureMeta): Record<string, never>;
export function delay(params: { seconds: number; body: Body }, meta?: FeatureMeta): Body;
export function delay(params: number | { seconds: number; body?: Body }, meta?: FeatureMeta): Body | Record<string, never> {
  return wait(typeof params === "number" ? { seconds: params } : params, meta);
}
