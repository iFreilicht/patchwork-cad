/**
 * Prototype B (research/27): the volume a part sweeps through a joint's range of motion, to cut a
 * clearance for it from another part. Exact: the part at both ends of the range, and each of its
 * faces revolved about the joint's axis (or extruded along a slider's direction) through the range,
 * fused; a face whose sweep has no volume, e.g. one perpendicular to a revolute axis, is left out.
 * Approximate: copies of the part at n steps of the range, fused. Both checked against each other:
 * every copy, also between the steps, lies inside the exact volume, and the copies converge to it.
 *
 * `node --experimental-transform-types src/sweep.ts` writes results-sweep.json.
 */
import { writeFileSync } from "node:fs";
import { cast, drawCircle, drawRectangle, drawRoundedRectangle, getOC, measureVolume, setOC, type AnyShape, type Shape3D } from "replicad";
import init from "replicad-opencascadejs";
import { progress, shapeList, subShapes, type Shape } from "../../../../src/features/src/oc.ts";

setOC(await init());
const oc = getOC();

type Vec = [number, number, number];
export type Motion = { kind: "revolve"; origin: Vec; axis: Vec; from: number; to: number } | { kind: "slide"; direction: Vec; from: number; to: number };

const DEG = Math.PI / 180;
const unit = (v: Vec): Vec => {
  const n = Math.hypot(...v);
  return [v[0] / n, v[1] / n, v[2] / n];
};
const ax1 = (origin: Vec, axis: Vec) => new oc.gp_Ax1(new oc.gp_Pnt(...origin), new oc.gp_Dir(...unit(axis)));

/** The transformation of the moving part at position `t` of the motion: degrees, or a length. */
function trsf(m: Motion, t: number) {
  const tr = new oc.gp_Trsf();
  if (m.kind === "revolve") tr.SetRotation(ax1(m.origin, m.axis), t * DEG);
  else {
    const d = unit(m.direction);
    tr.SetTranslation(new oc.gp_Vec(d[0] * t, d[1] * t, d[2] * t));
  }
  return tr;
}

export const moved = (s: Shape, m: Motion, t: number): Shape => new oc.BRepBuilderAPI_Transform(s, trsf(m, t), true, false).Shape();

export const volume = (s: Shape) => measureVolume(cast(s) as Shape3D);

export const valid = (s: Shape) => new oc.BRepCheck_Analyzer(s, true, false, false).IsValid();

/** Fuses that needed a fuzzy value, by the value: a sweep touches the faces next to it tangentially, which OCCT's booleans handle badly. */
export const fuzzyFuses = new Map<number, number>();

/** Fuses shapes with one general fuse, as one argument and the rest as tools, and unifies faces and edges, as the library's booleans do; on failure again with growing fuzzy values. */
export function fuseAll(shapes: Shape[]): Shape {
  for (const fuzz of [0, 1e-6, 1e-5, 1e-4]) {
    try {
      const shape = fuseOnce(shapes, fuzz);
      if (fuzz) fuzzyFuses.set(fuzz, (fuzzyFuses.get(fuzz) ?? 0) + 1);
      return shape;
    } catch (error) {
      if (fuzz === 1e-4) throw error;
    }
  }
  throw new Error("unreachable");
}

function fuseOnce(shapes: Shape[], fuzz: number): Shape {
  if (shapes.length === 1) return shapes[0]!;
  const fuse = new oc.BRepAlgoAPI_Fuse();
  if (fuzz) fuse.SetFuzzyValue(fuzz);
  fuse.SetArguments(shapeList([shapes[0]!]));
  fuse.SetTools(shapeList(shapes.slice(1)));
  fuse.SetNonDestructive(true);
  fuse.Build(progress());
  if (!fuse.IsDone()) {
    throw new Error(`the fuse failed${fuse.HasErrors() ? " with errors" : ""}${fuse.HasWarnings() ? " and warnings" : ""}`);
  }
  fuse.SimplifyResult(true, true, 1e-3);
  return fuse.Shape();
}

/** What a face sweeps through the motion: a solid, or undefined where that has no volume. */
export function faceSweep(face: Shape, m: Motion): Shape | undefined {
  const start = moved(face, m, m.from);
  let made: Shape;
  try {
    if (m.kind === "revolve") {
      const revol = new oc.BRepPrimAPI_MakeRevol(start, ax1(m.origin, m.axis), (m.to - m.from) * DEG, true);
      if (!revol.IsDone()) return undefined;
      made = revol.Shape();
    } else {
      const d = unit(m.direction);
      const length = m.to - m.from;
      const prism = new oc.BRepPrimAPI_MakePrism(start, new oc.gp_Vec(d[0] * length, d[1] * length, d[2] * length), true, true);
      if (!prism.IsDone()) return undefined;
      made = prism.Shape();
    }
  } catch {
    return undefined;
  }
  // A face perpendicular to a revolute axis, or a surface of revolution about it, or a face parallel to a slider's direction, stays in itself.
  if (!subShapes(made, "solid").length) return undefined;
  const v = volume(made);
  if (Math.abs(v) <= 1e-9) return undefined;
  // A reversed face, as half of a body's faces are, sweeps a solid inside out: its volume is negative, and a fuse takes it for a hole.
  return v < 0 ? made.Reversed() : made;
}

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const xyz = (p: { X(): number; Y(): number; Z(): number }): Vec => [p.X(), p.Y(), p.Z()];

/** How fast point `p` moves, in direction and relative size, at the start of the motion. */
const velocity = (m: Motion, p: Vec): Vec => (m.kind === "revolve" ? cross(unit(m.axis), sub(p, m.origin)) : unit(m.direction));

/**
 * The signs of v·n over a face, sampled at the nodes of a mesh of a copy of it, which lie inside it:
 * where the motion moves the face out of itself (+), into the body (−), or along it (0). A face whose
 * samples have both signs folds over itself as it sweeps, and its sweep is no solid. A face's
 * parameter rectangle won't do: a trimmed or split face covers only part of it.
 */
function signs(face: Shape, m: Motion): { plus: boolean; minus: boolean } {
  const copy = oc.TopoDS.Face(new oc.BRepBuilderAPI_Transform(face, new oc.gp_Trsf(), true, false).Shape());
  new oc.BRepMesh_IncrementalMesh(copy, 0.05, true, 0.2, false);
  const mesh = oc.BRep_Tool.Triangulation(copy, new oc.TopLoc_Location(), 0);
  const props = new oc.BRepGProp_Face(copy, false);
  const scale = m.kind === "revolve" ? Math.max(1, ...subShapes(face, "vertex").map((v) => Math.hypot(...sub(xyz(oc.BRep_Tool.Pnt(oc.TopoDS.Vertex(v))), m.origin)))) : 1;
  let plus = false;
  let minus = false;
  const count = mesh.NbNodes();
  for (let i = 1; i <= count; i++) {
    const uv = mesh.UVNode(i);
    const p = new oc.gp_Pnt();
    const normal = new oc.gp_Vec();
    props.Normal(uv.X(), uv.Y(), p, normal);
    const len = normal.Magnitude();
    if (len < 1e-12) continue;
    const vn = dot(velocity(m, xyz(p)), xyz(normal)) / len / scale;
    // Along the split, v·n is 0 up to the mesh's precision.
    if (vn > 1e-6) plus = true;
    if (vn < -1e-6) minus = true;
  }
  return { plus, minus };
}

/**
 * The plane that splits a face where the motion runs along it, v·n = 0, if that is a plane: for a
 * rotation about an axis, a plane through the axis for a plane (normal n × ω), a sphere and a cylinder
 * parallel to the axis (through their centre or axis); for a slide along d, a plane through a
 * cylinder's axis or a sphere's centre, normal to d's part across it.
 */
function splitPlane(face: Shape, m: Motion): { origin: Vec; normal: Vec } | undefined {
  const ad = new oc.BRepAdaptor_Surface(oc.TopoDS.Face(face), true);
  const type = String(ad.GetType());
  const valid = (normal: Vec, origin: Vec) => (Math.hypot(...normal) > 1e-9 ? { origin, normal: unit(normal) } : undefined);
  if (m.kind === "revolve") {
    const w = unit(m.axis);
    if (type === "GeomAbs_Plane") return valid(cross(xyz(ad.Plane().Axis().Direction()), w), m.origin);
    if (type === "GeomAbs_Sphere") return valid(cross(sub(xyz(ad.Sphere().Location()), m.origin), w), m.origin);
    if (type === "GeomAbs_Cylinder") {
      const axis = ad.Cylinder().Axis();
      if (Math.abs(Math.abs(dot(xyz(axis.Direction()), w)) - 1) > 1e-9) return undefined;
      return valid(cross(sub(xyz(axis.Location()), m.origin), w), m.origin);
    }
    return undefined;
  }
  const d = unit(m.direction);
  if (type === "GeomAbs_Sphere") return valid(d, xyz(ad.Sphere().Location()));
  if (type === "GeomAbs_Cylinder") {
    const axis = ad.Cylinder().Axis();
    const a = xyz(axis.Direction());
    return valid(sub(d, [a[0] * dot(d, a), a[1] * dot(d, a), a[2] * dot(d, a)]), xyz(axis.Location()));
  }
  return undefined;
}

/** A face split by a plane, with the library's splitter. */
function splitBy(face: Shape, plane: { origin: Vec; normal: Vec }): Shape[] {
  const big = new oc.BRepBuilderAPI_MakeFace(new oc.gp_Pln(new oc.gp_Pnt(...plane.origin), new oc.gp_Dir(...plane.normal)), -1e4, 1e4, -1e4, 1e4).Face();
  const splitter = new oc.BRepAlgoAPI_Splitter();
  splitter.SetArguments(shapeList([face]));
  splitter.SetTools(shapeList([big]));
  splitter.Build(progress());
  if (!splitter.IsDone()) throw new Error("the face could not be split");
  return subShapes(splitter.Shape(), "face");
}

/**
 * The pieces of a face whose sweeps are solids: the face, or its pieces split where the motion runs
 * along it; undefined for a folding face that can't be split, which the exact method can't sweep.
 */
function sweepable(face: Shape, m: Motion): { face: Shape; front: boolean }[] | undefined {
  const { plus, minus } = signs(face, m);
  if (!(plus && minus)) return [{ face, front: plus }];
  for (const plane of [splitPlane(face, m), ...candidatePlanes(face, m)]) {
    if (!plane) continue;
    const pieces = splitBy(face, plane).map((p) => ({ face: p, ...signs(p, m) }));
    if (pieces.length > 1 && pieces.every((p) => !(p.plus && p.minus))) return pieces.map((p) => ({ face: p.face, front: p.plus }));
  }
  return undefined;
}

/**
 * Further planes that may split a face where the motion runs along it, for surfaces whose axes the
 * bindings don't give (a torus's) or that the rules above don't cover (a cylinder across the axis):
 * for a rotation, planes through its axis and the face's centroid, a circular edge's centre or a
 * vertex; for a slide, planes through a circular edge's centre across the slide, as for a cylinder.
 */
function candidatePlanes(face: Shape, m: Motion): { origin: Vec; normal: Vec }[] {
  const out: { origin: Vec; normal: Vec }[] = [];
  const props = new oc.GProp_GProps();
  oc.BRepGProp.SurfaceProperties(face, props, false, false);
  const centroid = xyz(props.CentreOfMass());
  const circles = subShapes(face, "edge").flatMap((e) => {
    const ad = new oc.BRepAdaptor_Curve(oc.TopoDS.Edge(e));
    if (String(ad.GetType()) !== "GeomAbs_Circle") return [];
    const c = ad.Circle();
    return [{ center: xyz(c.Location()), axis: xyz(c.Axis().Direction()) }];
  });
  const add = (normal: Vec, origin: Vec) => Math.hypot(...normal) > 1e-9 && out.push({ origin, normal: unit(normal) });
  if (m.kind === "revolve") {
    const w = unit(m.axis);
    const points = [centroid, ...circles.map((c) => c.center), ...subShapes(face, "vertex").map((v) => xyz(oc.BRep_Tool.Pnt(oc.TopoDS.Vertex(v))))];
    for (const p of points) add(cross(sub(p, m.origin), w), m.origin);
  } else {
    const d = unit(m.direction);
    for (const c of circles) add(sub(d, [c.axis[0] * dot(d, c.axis), c.axis[1] * dot(d, c.axis), c.axis[2] * dot(d, c.axis)]), c.center);
  }
  return out;
}

/**
 * Whether only the faces that move out of the body are swept: a point the part sweeps is reached first
 * by such a face, unless the part covers it at the start, so the part at the start and those sweeps
 * are all of it, and the faces moving into the body add nothing.
 */
export interface Variant {
  frontOnly: boolean;
  /** Also the part at the end of the motion, which is redundant with the front faces' sweeps. */
  end: boolean;
  reversed: boolean;
}

/** The variants the exact sweep tries in turn, as OCCT's fuses of sweeps that touch tangentially succeed in some orders and not in others. */
export const VARIANTS: Variant[] = [
  { frontOnly: true, end: true, reversed: false },
  { frontOnly: true, end: false, reversed: false },
  { frontOnly: false, end: true, reversed: false },
  { frontOnly: true, end: true, reversed: true },
  { frontOnly: true, end: false, reversed: true },
  { frontOnly: false, end: true, reversed: true },
];

/**
 * The exact swept volume: the part at both ends, and the sweep of every face that has a volume, a
 * folding one split first, fused one after another; undefined if a face folds and can't be split.
 */
/** The pieces the last exact sweep fused, for probing. */
export let lastPieces: { sweeps: Shape[]; labels: string[]; ends: Shape[] } | undefined;

export type Exact = { shape: Shape; swept: number; split: number; skipped: number; retried: number; variant: number; failures: string[] } | { unsupported: string; failures?: string[] };

/** The exact sweep in the first variant whose fuses all succeed. */
export function sweepExact(part: Shape, m: Motion): Exact {
  const failures: string[] = [];
  for (const [i, v] of VARIANTS.entries()) {
    try {
      const r = sweepVariant(part, m, v);
      if ("unsupported" in r) return r;
      return { ...r, variant: i, failures };
    } catch (error) {
      failures.push(`variant ${i}: ${(error as Error).message}`);
    }
  }
  return { unsupported: "every variant's fuse failed", failures };
}

function sweepVariant(part: Shape, m: Motion, variant: Variant): { shape: Shape; swept: number; split: number; skipped: number; retried: number } | { unsupported: string } {
  let retried = 0;
  const faces = subShapes(part, "face");
  const sweeps: Shape[] = [];
  let split = 0;
  let skipped = 0;
  const typeOf = (f: Shape) => String(new oc.BRepAdaptor_Surface(oc.TopoDS.Face(f), true).GetType()).replace("GeomAbs_", "").toLowerCase();
  const labels: string[] = [];
  for (const [i, f] of faces.entries()) {
    const pieces = sweepable(f, m);
    if (!pieces) return { unsupported: `face ${i}, a ${typeOf(f)}, folds and can't be split by a plane` };
    if (pieces.length > 1) split++;
    for (const [k, { face: p, front }] of pieces.entries()) {
      if (variant.frontOnly && !front) {
        skipped++;
        continue;
      }
      const s = faceSweep(p, m);
      if (s) {
        sweeps.push(s);
        labels.push(`face ${i}${pieces.length > 1 ? ` piece ${k + 1}` : ""}, a ${typeOf(f)}`);
      } else skipped++;
    }
  }
  const ends = variant.end ? [moved(part, m, m.from), moved(part, m, m.to)] : [moved(part, m, m.from)];
  if (variant.reversed) {
    sweeps.reverse();
    labels.reverse();
  }
  lastPieces = { sweeps, labels, ends };
  let shape = fuseAll(ends);
  // A sweep that touches the result tangentially may fail to fuse in one order and not in another: it is tried again after the others, as long as any fuses.
  let waiting = sweeps.map((_, i) => i);
  while (waiting.length) {
    const failed: number[] = [];
    let lastError = "";
    for (const i of waiting) {
      try {
        const next = fuseAll([shape, sweeps[i]!]);
        // A fuse has at least the volume of each of its parts: OCCT's may lose some and still be valid, without saying so.
        const [before, piece, after] = [volume(shape), volume(sweeps[i]!), volume(next)];
        if (after < Math.max(before, piece) * (1 - 1e-6)) throw new Error(`the fuse lost volume (${before.toFixed(1)} and ${piece.toFixed(1)} fused to ${after.toFixed(1)})`);
        shape = next;
      } catch (error) {
        failed.push(i);
        lastError = `${(error as Error).message} at the sweep of ${labels[i]}, valid ${valid(sweeps[i]!)}`;
      }
    }
    if (failed.length === waiting.length) throw new Error(lastError);
    retried += failed.length;
    waiting = failed;
  }
  return { shape, swept: sweeps.length, split, skipped, retried };
}

/** The approximate swept volume: `n` + 1 copies of the part through the motion, fused. */
export function sweepCopies(part: Shape, m: Motion, n: number): Shape {
  // Pairs, then pairs of those: one general fuse of 129 copies runs OCCT out of its wasm memory.
  let level = Array.from({ length: n + 1 }, (_, i) => moved(part, m, m.from + ((m.to - m.from) * i) / n));
  while (level.length > 1) level = Array.from({ length: Math.ceil(level.length / 2) }, (_, i) => (level[2 * i + 1] ? fuseAll([level[2 * i]!, level[2 * i + 1]!]) : level[2 * i]!));
  return level[0]!;
}

const cut = (a: Shape, b: Shape) => {
  const c = new oc.BRepAlgoAPI_Cut();
  c.SetArguments(shapeList([a]));
  c.SetTools(shapeList([b]));
  c.SetNonDestructive(true);
  c.Build(progress());
  if (!c.IsDone()) throw new Error("the cut failed");
  return c.Shape();
};

/** A solid grown by `gap` on every side, for a clearance: OCCT's offset with arcs at its edges. */
export function grown(part: Shape, gap: number): Shape {
  // The solid, not the compound replicad wraps it in: the offset of a compound is a shell.
  const solids = subShapes(part, "solid");
  if (solids.length !== 1) throw new Error(`a part to grow is one solid, not ${solids.length}`);
  const offset = new oc.BRepOffsetAPI_MakeOffsetShape();
  offset.PerformByJoin(solids[0]!, gap, 1e-6, oc.BRepOffset_Mode.BRepOffset_Skin, false, false, oc.GeomAbs_JoinType.GeomAbs_Arc, false, progress());
  if (!offset.IsDone()) throw new Error("the offset failed");
  let shape = offset.Shape();
  // OCCT's offset of a solid may still be a shell: made a solid, the right way out.
  if (!subShapes(shape, "solid").length) {
    const shells: Shape[] = [];
    for (const ex = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_SHELL, oc.TopAbs_ShapeEnum.TopAbs_SHAPE); ex.More(); ex.Next()) shells.push(ex.Current());
    if (shells.length !== 1) throw new Error(`the offset made ${shells.length} shells`);
    shape = new oc.BRepBuilderAPI_MakeSolid(oc.TopoDS.Shell(shells[0]!)).Solid();
  }
  if (volume(shape) < 0) shape = shape.Reversed();
  if (!valid(shape)) throw new Error("the offset isn't a valid solid");
  return shape;
}

const wrapped = (s: AnyShape) => s.wrapped as unknown as Shape;
const time = <T>(f: () => T): [T, number] => {
  const t0 = performance.now();
  const r = f();
  return [r, +(performance.now() - t0).toFixed(1)];
};

// ---------- the parts ----------

/** A lever 48 × 12 × 6 with round ends, pivoting about a bore of radius 3 at the origin: the bore is coaxial with the joint. */
const lever = () => wrapped(drawRoundedRectangle(48, 12, 6).translate(20, 0).cut(drawCircle(3)).sketchOnPlane().extrude(6));
/** A flap 30 × 20 × 3, all edges filleted 1 mm, hinged on an axis along x 2 mm below and before it: no face is coaxial. */
const flap = () => wrapped((drawRectangle(30, 20).translate(0, 12).sketchOnPlane().extrude(3) as Shape3D).fillet(1));
/** An arm with a boss and a slanted end, swinging about a skewed axis: sweeps of cylinders and planes about an axis parallel to none of them. */
const arm = () => {
  const body = drawRectangle(40, 10).translate(20, 0).sketchOnPlane().extrude(8) as Shape3D;
  const boss = drawCircle(5).translate(36, 0).sketchOnPlane().extrude(16) as Shape3D;
  const slant = drawRectangle(20, 20).translate(45, 0).sketchOnPlane("XZ").extrude(20).translate(0, 10, 0).rotate(30, [40, 0, 0], [0, 1, 0]) as Shape3D;
  return wrapped(body.fuse(boss).cut(slant));
};

export const cases: { name: string; part: () => Shape; motion: Motion; target: () => Shape }[] = [
  { name: "lever, revolute about its bore, 0–90°", part: lever, motion: { kind: "revolve", origin: [0, 0, 0], axis: [0, 0, 1], from: 0, to: 90 }, target: () => wrapped(drawRectangle(30, 30).translate(30, 30).sketchOnPlane().extrude(6)) },
  { name: "flap, revolute about an edge's axis, 0–120°", part: flap, motion: { kind: "revolve", origin: [0, 0, -2], axis: [1, 0, 0], from: 0, to: 120 }, target: () => wrapped(drawRectangle(36, 10).translate(0, -5).sketchOnPlane().extrude(30).translate(0, 0, 10)) },
  { name: "arm, revolute about a skewed axis, -30–60°", part: arm, motion: { kind: "revolve", origin: [0, 0, 0], axis: [0.3, 0.2, 1], from: -30, to: 60 }, target: () => wrapped(drawRectangle(30, 30).translate(30, 35).sketchOnPlane().extrude(12)) },
  { name: "lever, slider along x and y, 0–30", part: lever, motion: { kind: "slide", direction: [1, 1, 0], from: 0, to: 30 }, target: () => wrapped(drawRectangle(20, 20).translate(55, 30).sketchOnPlane().extrude(6)) },
];

// ---------- the measurements ----------

if (import.meta.main) main();

function main() {
  const only = process.argv[2] === undefined ? undefined : Number(process.argv[2]);
  const results = cases.filter((_, i) => only === undefined || i === only).map((c) => {
    const part = c.part();
    const partVolume = volume(part);
    const target = c.target();
    const copies = [8, 32, 128].map((n) => {
      const [shape, ms] = time(() => sweepCopies(part, c.motion, n));
      return { n, ms, shape, volume: volume(shape), faces: subShapes(shape, "face").length, valid: valid(shape) };
    });
    const [cutCopies, cutCopiesMs] = time(() => cut(target, copies[1]!.shape));
    const copiesOut = copies.map(({ shape: _, volume: v, ...rest }) => ({ ...rest, volume: +v.toFixed(3) }));
    const base = { case: c.name, part: { volume: +partVolume.toFixed(3), faces: subShapes(part, "face").length }, copies: copiesOut, clearanceWithCopies32: { ms: cutCopiesMs, faces: subShapes(cutCopies, "face").length, valid: valid(cutCopies) } };
    const [exact, exactMs] = time(() => sweepExact(part, c.motion));
    if ("unsupported" in exact) return { ...base, exact: { ms: exactMs, unsupported: exact.unsupported, failures: exact.failures } };
    const exactVolume = volume(exact.shape);
    // Every copy lies inside the exact volume, also those between the steps of the copies.
    const outside = [0.13, 0.37, 0.5, 0.71, 0.94].map((f) => volume(cut(moved(part, c.motion, c.motion.from + (c.motion.to - c.motion.from) * f), exact.shape)) / partVolume);
    // What the exact volume has beyond 128 copies: the slivers between them, which shrink with more copies.
    const beyond = volume(cut(exact.shape, copies[2]!.shape)) / exactVolume;
    const [clearance, cutMs] = time(() => cut(target, exact.shape));
    const [withGap, gapMs] = time(() => {
      try {
        const g = sweepExact(grown(part, 0.5), c.motion);
        if ("unsupported" in g) return { ok: false, error: g.unsupported };
        return { ok: valid(g.shape), volume: +volume(g.shape).toFixed(3), clearanceValid: valid(cut(target, g.shape)) };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    });
    return {
      ...base,
      copies: copiesOut.map((x) => ({ ...x, deficit: +((exactVolume - x.volume) / exactVolume).toExponential(2) })),
      exact: { ms: exactMs, volume: +exactVolume.toFixed(3), faces: subShapes(exact.shape, "face").length, solids: subShapes(exact.shape, "solid").length, valid: valid(exact.shape), sweptFaces: exact.swept, splitFaces: exact.split, skippedFaces: exact.skipped, retriedFuses: exact.retried, variant: exact.variant, failedVariants: exact.failures },
      copiesOutsideExact: outside.map((x) => +x.toExponential(2)),
      exactBeyond128Copies: +beyond.toExponential(2),
      clearance: { ms: cutMs, faces: subShapes(clearance, "face").length, valid: valid(clearance) },
      gap: { ms: gapMs, ...withGap },
    };
  });
  console.log(JSON.stringify(results, null, 2));
  if (only === undefined) writeFileSync(new URL("../results-sweep.json", import.meta.url), JSON.stringify(results, null, 2) + "\n");
}
