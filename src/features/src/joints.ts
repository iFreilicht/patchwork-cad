/**
 * Joints (research/27): a part placed on a base by a connector of each, as build123d's `connect_to`
 * places one, once and without a solver. A joint's value is an argument, so a model's joints form a
 * tree, each placed on one placed before.
 */
import { add, cross, describe, dot, scale, sub, unit, type Vec } from "./geom.ts";
import { oc, type Kind, type Shape } from "./oc.ts";
import type { Ref } from "./refs.ts";
import { copyOf, propagate, type History } from "./topo.ts";
import { Body, decalsOf, defineFeature, FeatureError, madeFrom, markReusable, placementOf, setDecals, setPlacement, type Joint, type Matrix, type Placement } from "./feature.ts";
import { emptyBody, expectBody } from "./features.ts";
import { schemas, type ParamSpec } from "./schema.ts";

// ---------- rigid transformations ----------

export const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** Point `p` transformed by `m`. */
export const transformPoint = (m: Matrix, p: Vec): Vec => [0, 1, 2].map((r) => m[4 * r]! * p[0] + m[4 * r + 1]! * p[1] + m[4 * r + 2]! * p[2] + m[4 * r + 3]!) as unknown as Vec;
/** Direction `v` turned by `m`'s rotation. */
export const transformDir = (m: Matrix, v: Vec): Vec => [0, 1, 2].map((r) => m[4 * r]! * v[0] + m[4 * r + 1]! * v[1] + m[4 * r + 2]! * v[2]) as unknown as Vec;
/** `a` after `b`. */
export function compose(a: Matrix, b: Matrix): Matrix {
  const out: number[] = [];
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 4; c++) out.push(a[4 * r]! * b[c]! + a[4 * r + 1]! * b[4 + c]! + a[4 * r + 2]! * b[8 + c]! + (c === 3 ? a[4 * r + 3]! : 0));
  return out;
}
/** The inverse of a rigid transformation: the rotation transposed. */
export function invert(m: Matrix): Matrix {
  const t: Vec = [m[3]!, m[7]!, m[11]!];
  const rows = [0, 1, 2].map((c) => [m[c]!, m[4 + c]!, m[8 + c]!] as const);
  return rows.flatMap((row) => [...row, -(row[0] * t[0] + row[1] * t[1] + row[2] * t[2])]);
}
/** A rotation by `degrees` about the line through `origin` along `axis`, by the right hand. */
export function rotation(origin: Vec, axis: Vec, degrees: number): Matrix {
  const [x, y, z] = unit(axis);
  const a = (degrees * Math.PI) / 180;
  const [c, s, t] = [Math.cos(a), Math.sin(a), 1 - Math.cos(a)];
  const r = [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c];
  const m = [r[0]!, r[1]!, r[2]!, 0, r[3]!, r[4]!, r[5]!, 0, r[6]!, r[7]!, r[8]!, 0];
  const moved = transformDir(m, origin);
  return [m[0]!, m[1]!, m[2]!, origin[0] - moved[0], m[4]!, m[5]!, m[6]!, origin[1] - moved[1], m[8]!, m[9]!, m[10]!, origin[2] - moved[2]];
}
/** A translation by `v`. */
export const translation = (v: Vec): Matrix => [1, 0, 0, v[0], 0, 1, 0, v[1], 0, 0, 1, v[2]];

/**
 * How joint `joint` moves what it placed when its value changes by `delta`: a revolute turns it about
 * its axis, a slider moves it along it, both in world coordinates; a rigid joint doesn't move.
 */
export const motion = (joint: Pick<Joint, "kind" | "origin" | "axis">, delta: number): Matrix =>
  joint.kind === "revolute" ? rotation(joint.origin, joint.axis, delta) : joint.kind === "slider" ? translation(scale(unit(joint.axis), delta)) : IDENTITY;

function toTrsf(m: Matrix) {
  const t = new (oc().gp_Trsf)();
  t.SetValues(m[0]!, m[1]!, m[2]!, m[3]!, m[4]!, m[5]!, m[6]!, m[7]!, m[8]!, m[9]!, m[10]!, m[11]!);
  return t;
}

// ---------- connectors ----------

/** A connector (research/27): a frame, as Onshape's mate connectors and Fusion's joint origins are. */
interface Frame {
  origin: Vec;
  z: Vec;
  x: Vec;
}

/** The matrix that takes the world's axes to frame `f`'s. */
const frameMatrix = (f: Frame): Matrix => {
  const y = cross(f.z, f.x);
  return [f.x[0], y[0], f.z[0], f.origin[0], f.x[1], y[1], f.z[1], f.origin[1], f.x[2], y[2], f.z[2], f.origin[2]];
};

/** World X across `z`, else world Y, as a sketch on a face has it. */
const xAcross = (z: Vec): Vec => {
  const wx: Vec = Math.abs(z[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
  return unit(sub(wx, scale(z, dot(wx, z))));
};

/** Where a face or an edge would put a connector on its own: the kind of its surface or curve, an origin and a z, and how much of it there is. */
interface Piece {
  type: "plane" | "cylinder" | "circle" | "line";
  origin: Vec;
  z: Vec;
  radius: number;
  size: number;
}

function pieceOf(shape: Shape, kind: Kind): Piece {
  const info = describe(shape, kind);
  if (info.kind === "face" && info.type === "plane") return { type: "plane", origin: info.centroid, z: unit(info.dir!), radius: 0, size: info.area };
  if (info.kind === "face" && info.type === "cylinder") {
    const o = oc();
    const ad = new o.BRepAdaptor_Surface(o.TopoDS.Face(shape), true);
    const location = ad.Cylinder().Axis().Location();
    const p: Vec = [location.X(), location.Y(), location.Z()];
    ad.delete();
    const z = unit(info.dir!);
    return { type: "cylinder", origin: add(p, scale(z, dot(sub(info.centroid, p), z))), z, radius: info.radius!, size: info.area };
  }
  if (info.kind === "edge" && info.type === "circle") return { type: "circle", origin: info.center!, z: unit(info.dir!), radius: info.radius!, size: info.length };
  if (info.kind === "edge" && info.type === "line") return { type: "line", origin: info.centroid, z: unit(info.dir!), radius: 0, size: info.length };
  throw new FeatureError(`a connector is a planar or cylindrical face or a straight or circular edge, not a ${info.type === "other" ? "free-form" : info.type} ${kind}`);
}

/** Lengths and angles under this are none, as OCCT's confusion and angular precision. */
const SAME = 1e-6;

/**
 * Whether pieces of faces or edges lie on one surface or curve, so that they are one connector, as
 * pieces of a face in one plane are one sketch plane (research/24-piece-names.md): a split face's
 * pieces in one plane, facing one way, on one cylinder, or a split edge's on one circle or line.
 */
function oneSurface(pieces: readonly Piece[]): boolean {
  const [first, ...rest] = pieces;
  if (!first) return false;
  return rest.every((p) => {
    if (p.type !== first.type || Math.abs(p.radius - first.radius) > SAME) return false;
    const along = dot(p.z, first.z);
    if (first.type === "plane" ? along < 1 - SAME : Math.abs(along) < 1 - SAME) return false;
    const apart = sub(p.origin, first.origin);
    if (first.type === "plane") return Math.abs(dot(apart, first.z)) < SAME;
    if (first.type === "circle") return Math.hypot(...apart) < SAME;
    // On one axis: their origins are apart along it alone.
    return Math.hypot(...sub(apart, scale(first.z, dot(apart, first.z)))) < SAME;
  });
}

/** Whether faces or edges, as a reference resolves to several, are one connector (`oneSurface`). */
const oneConnector = (kind: Kind) => (shapes: Shape[]) => {
  try {
    return oneSurface(shapes.map((s) => pieceOf(s, kind)));
  } catch {
    return false;
  }
};

/**
 * The connector of faces or edges of a body that lies as `placement` places it, as Fusion's joint
 * origins snap: a planar face's centroid and outward normal; a cylinder's axis, where the face's
 * centroid is along it; a circular edge's centre and axis; a straight edge's middle and direction.
 * Pieces of one surface or curve (`oneSurface`) are one connector, at the middle of all of them by
 * their areas or lengths, e.g. a bore that a later cut split. Its x is the rule of `xAcross` in the
 * body's own coordinates, so that it turns with a placed body: a chain's second joint measures its
 * angle from the first arm, not from the world.
 */
function connector(shapes: readonly Shape[], kind: Kind, placement: Matrix): Frame {
  const pieces = shapes.map((s) => pieceOf(s, kind));
  const first = pieces[0]!;
  const total = pieces.reduce((sum, p) => sum + p.size, 0);
  const middle = total > 0 ? scale(pieces.reduce<Vec>((sum, p) => add(sum, scale(p.origin, p.size)), [0, 0, 0]), 1 / total) : first.origin;
  // On a plane, the middle stays in it; on an axis or a circle, it is projected back onto it.
  const origin = first.type === "plane" ? middle : add(first.origin, scale(first.z, dot(sub(middle, first.origin), first.z)));
  const z = first.z;
  const x = transformDir(placement, xAcross(unit(transformDir(invert(placement), z))));
  return { origin: first.type === "circle" ? first.origin : origin, z, x };
}

// ---------- joints ----------

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

type JointParams = {
  base: Body;
  at: Ref;
  part: Body;
  to: Ref;
  angle?: number;
  offset?: number;
  flip?: boolean;
  range?: readonly [number, number];
};

/** Turns `v` by `degrees` about `z`, by the right hand. */
const turned = (v: Vec, z: Vec, degrees: number): Vec => transformDir(rotation([0, 0, 0], z, degrees), v);

/**
 * A joint of `kind` (research/27): a copy of `part`, placed so that its connector `to` lies on
 * `base`'s connector `at`, facing it, z against z, as two faces in contact (`flip` turns it round),
 * turned by `angle` degrees about the connector's z and moved by `offset` along it. A revolute's
 * value is its angle, a slider's its offset; a value outside `range` fails the joint. The copy's
 * faces are named through the joint, as a move names its copy's (`hinge.lid.faceAt([…])`), and it
 * consumes the part: a joint that fails leaves the part where it is.
 */
function joint(kind: Joint["kind"]) {
  return markReusable(
    defineFeature<JointParams, Body>({
      type: kind,
      ...schemas[kind],
      // A rigid joint has no range.
      params: schemas[kind].params as { [K in keyof JointParams]-?: ParamSpec },
      inputs: ({ part }) => [part],
      fallback: (_, name) => emptyBody(name),
      build({ base, at, part, to, angle = 0, offset = 0, flip = false, range: given }, ctx) {
        const range = kind === "rigid" ? undefined : given;
        // A joint is made by picking its connectors, the part's first.
        if (to === undefined) throw new FeatureError("to: select a face or an edge of the part");
        if (at === undefined) throw new FeatureError("at: select a face or an edge of the base");
        expectBody(base, "base");
        expectBody(part, "part");
        if (madeFrom(base, part)) throw new FeatureError(base === part ? `part: ${part.name} is the base` : `part: ${base.name} was made from ${part.name}, so the joints would make a loop`);
        if (!finite(angle)) throw new FeatureError(`angle: expected a number of degrees, got ${String(angle)}`);
        if (!finite(offset)) throw new FeatureError(`offset: expected a finite length, got ${String(offset)}`);
        if (typeof flip !== "boolean") throw new FeatureError(`flip: expected true or false, got ${String(flip)}`);
        const param = kind === "slider" ? "offset" : "angle";
        const value = kind === "slider" ? offset : angle;
        if (range !== undefined) {
          if (!Array.isArray(range) || range.length !== 2 || !range.every(finite) || range[0] > range[1]) throw new FeatureError(`range: expected [from, to] with from ≤ to, got ${JSON.stringify(range)}`);
          if (value < range[0] || value > range[1]) throw new FeatureError(`${param}: ${value} is outside its range, ${range[0]} to ${range[1]}`);
        }
        // Pieces of a face or an edge that a later feature split are one connector, if they lie on one surface or curve.
        const onBase = ctx.resolve(base, "at", at, oneConnector(at.kind));
        const onPart = ctx.resolve(part, "to", to, oneConnector(to.kind));
        const basePlacement = placementOf(base);
        const partPlacement = placementOf(part);
        const fb = connector(onBase, at.kind, basePlacement?.matrix ?? IDENTITY);
        const fp = connector(onPart, to.kind, partPlacement?.matrix ?? IDENTITY);
        const placed: Frame = { origin: add(fb.origin, scale(fb.z, offset)), z: flip ? fb.z : scale(fb.z, -1), x: turned(fb.x, fb.z, angle) };
        const m = compose(frameMatrix(placed), invert(frameMatrix(fp)));
        const o = oc();
        const trsf = toTrsf(m);
        const mk = new o.BRepBuilderAPI_Transform(part.topo.shape, trsf, true, false);
        trsf.delete();
        if (!mk.IsDone()) throw new FeatureError("the placement failed");
        const made = new Body(ctx.name, copyOf(propagate(mk as unknown as History, [part.topo], [], mk.Shape(), ctx.name), ctx.name));
        const j: Joint = { name: ctx.name, kind, origin: fb.origin, axis: fb.z, x: fb.x, value, ...(range ? { range: [range[0], range[1]] as const } : {}) };
        const placement: Placement = { matrix: compose(m, partPlacement?.matrix ?? IDENTITY), joints: [...(basePlacement?.joints ?? []), j] };
        setPlacement(made, placement);
        // The part's decals go with it.
        setDecals(made, decalsOf(part).map((d) => ({ ...d, center: transformPoint(m, d.center), u: transformDir(m, d.u), v: transformDir(m, d.v), normal: transformDir(m, d.normal) })));
        return made;
      },
    }),
  );
}

/** A part fixed on a base, turned by `angle` and moved by `offset` (`joint`). */
export const rigid = joint("rigid");
/** A part that turns about a base's connector, by `angle` within `range` (`joint`). */
export const revolute = joint("revolute");
/** A part that slides along a base's connector, by `offset` within `range` (`joint`). */
export const slider = joint("slider");

/**
 * The joint a drag of a body that lies as `placement` places it moves (research/27, "What a drag
 * does"): the one nearest to it in its chain that can move, as a body placed rigidly moves the joint
 * above it; none if no joint above it moves.
 */
export function draggedJoint(placement: Placement | undefined): Joint | undefined {
  return [...(placement?.joints ?? [])].reverse().find((j) => j.kind !== "rigid");
}
