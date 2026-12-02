/**
 * Joints (research/27): a part placed on a base by a connector of each, as build123d's `connect_to`
 * places one, once and without a solver. A joint's value is an argument, so a model's joints form a
 * tree, each placed on one placed before.
 */
import { add, describe, dot, scale, sub, unit, type Vec } from "./geom.ts";
import { compose, frameMatrix as frameOf, IDENTITY, invert, isAngle, JOINT_MOTIONS, JOINT_VALUES, local, transformDir, transformPoint, type JointKind } from "./motion.ts";
import { oc, type Kind, type Shape } from "./oc.ts";
import type { Ref } from "./refs.ts";
import { copyOf, propagate, type History } from "./topo.ts";
import { Body, decalsOf, defineFeature, FeatureError, madeFrom, markReusable, placementOf, setDecals, setPlacement, type Joint, type Matrix, type Placement } from "./feature.ts";
import { emptyBody, expectBody } from "./features.ts";
import { schemas, type ParamSpec } from "./schema.ts";

// The rigid transformations and how joints move are kernel-free, for editors too (`motion.ts`).
export { compose, IDENTITY, invert, transformDir, transformPoint } from "./motion.ts";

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
const frameMatrix = (f: Frame): Matrix => frameOf(f.origin, f.z, f.x);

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
  flip?: boolean;
  /** Each moving value's range; a joint with one moving value also takes it as `[from, to]`. */
  range?: readonly [number, number] | Readonly<Record<string, readonly [number, number]>>;
} & Partial<Record<"angle" | "offset" | "slide" | "x" | "y" | "pitch" | "yaw" | "roll", number>>;

/** A rotation by 180° about x: the part's connector faces the base's, z against z, unless flipped. */
const FACING: Matrix = [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0];

/** The ranges of a joint's moving values, as given: `[from, to]` for its one, or by name; throws for any other. */
function rangesOf(kind: JointKind, range: JointParams["range"]): Record<string, readonly [number, number]> {
  if (range === undefined) return {};
  const moving: readonly string[] = JOINT_MOTIONS[kind];
  const pair = (r: unknown, what: string): readonly [number, number] => {
    const [from, to] = Array.isArray(r) && r.length === 2 && r.every(finite) ? (r as [number, number]) : [NaN, NaN];
    if (!(from <= to)) throw new FeatureError(`${what}: expected [from, to] with from ≤ to, got ${JSON.stringify(r)}`);
    return [from, to];
  };
  if (Array.isArray(range)) {
    if (moving.length !== 1) throw new FeatureError(`range: a ${kind} joint's ranges are by value, e.g. { ${moving.map((m) => `${m}: [from, to]`).join(", ")} }`);
    return { [moving[0]!]: pair(range, "range") };
  }
  if (typeof range !== "object" || range === null) throw new FeatureError(`range: expected ${moving.length === 1 ? "[from, to]" : "ranges by value"}, got ${String(range)}`);
  return Object.fromEntries(
    Object.entries(range).map(([name, r]) => {
      if (!moving.includes(name)) throw new FeatureError(`range: a ${kind} joint ${moving.length ? `moves by ${moving.join(", ")}` : "doesn't move"}, not by ${name}`);
      return [name, pair(r, `range.${name}`)];
    }),
  );
}

/**
 * A joint of `kind` (research/27): a copy of `part`, placed so that its connector `to` lies on
 * `base`'s connector `at`, facing it, z against z, as two faces in contact (`flip` turns it round),
 * moved and turned by its values in the base connector's frame (`local` of `motion.ts`): `offset`
 * along z and `angle` about it, a pin-slot's `slide` along x, a planar's `x` and `y`, a ball's `yaw`,
 * `pitch` and `roll`. The values it moves its part by (`JOINT_MOTIONS`) may have ranges, and a value
 * outside its range fails the joint. The copy's faces are named through the joint, as a move names its
 * copy's (`hinge.lid.faceAt([…])`), and it consumes the part: a joint that fails leaves the part where it is.
 */
function joint(kind: JointKind) {
  return markReusable(
    defineFeature<JointParams, Body>({
      type: kind,
      ...schemas[kind],
      params: schemas[kind].params as unknown as { [K in keyof JointParams]-?: ParamSpec },
      inputs: ({ part }) => [part],
      fallback: (_, name) => emptyBody(name),
      build(params, ctx) {
        const { base, at, part, to, flip = false } = params;
        // A joint is made by picking its connectors, the part's first.
        if (to === undefined) throw new FeatureError("to: select a face or an edge of the part");
        if (at === undefined) throw new FeatureError("at: select a face or an edge of the base");
        expectBody(base, "base");
        expectBody(part, "part");
        if (madeFrom(base, part)) throw new FeatureError(base === part ? `part: ${part.name} is the base` : `part: ${base.name} was made from ${part.name}, so the joints would make a loop`);
        const values: Record<string, number> = {};
        for (const name of JOINT_VALUES[kind]) {
          const v = (params as Record<string, unknown>)[name] ?? 0;
          if (!finite(v)) throw new FeatureError(`${name}: expected ${isAngle(name) ? "a number of degrees" : "a finite length"}, got ${String(v)}`);
          values[name] = v;
        }
        if (typeof flip !== "boolean") throw new FeatureError(`flip: expected true or false, got ${String(flip)}`);
        const ranges = rangesOf(kind, params.range);
        for (const [name, [from, until]] of Object.entries(ranges)) if (values[name]! < from || values[name]! > until) throw new FeatureError(`${name}: ${values[name]} is outside its range, ${from} to ${until}`);
        // Pieces of a face or an edge that a later feature split are one connector, if they lie on one surface or curve.
        const onBase = ctx.resolve(base, "at", at, oneConnector(at.kind));
        const onPart = ctx.resolve(part, "to", to, oneConnector(to.kind));
        const basePlacement = placementOf(base);
        const partPlacement = placementOf(part);
        const fb = connector(onBase, at.kind, basePlacement?.matrix ?? IDENTITY);
        const fp = connector(onPart, to.kind, partPlacement?.matrix ?? IDENTITY);
        const m = compose(frameMatrix(fb), local(kind, values), ...(flip ? [] : [FACING]), invert(frameMatrix(fp)));
        const o = oc();
        const trsf = toTrsf(m);
        const mk = new o.BRepBuilderAPI_Transform(part.topo.shape, trsf, true, false);
        trsf.delete();
        if (!mk.IsDone()) throw new FeatureError("the placement failed");
        const made = new Body(ctx.name, copyOf(propagate(mk as unknown as History, [part.topo], [], mk.Shape(), ctx.name), ctx.name));
        const j: Joint = { name: ctx.name, kind, origin: fb.origin, axis: fb.z, x: fb.x, values, ...(Object.keys(ranges).length ? { ranges } : {}) };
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
/** A part that turns about a base's connector, by `angle` (`joint`). */
export const revolute = joint("revolute");
/** A part that slides along a base's connector, by `offset` (`joint`). */
export const slider = joint("slider");
/** A part that turns about a base's connector by `angle` and slides along it by `offset` (`joint`). */
export const cylindrical = joint("cylindrical");
/** A part that turns about a base's connector by `angle` and slides across it, along its x, by `slide` (`joint`). */
export const pinSlot = joint("pinSlot");
/** A part that moves in the plane of a base's connector by `x` and `y` and turns about its normal by `angle` (`joint`). */
export const planar = joint("planar");
/** A part that turns about a base's connector's origin by `yaw`, `pitch` and `roll` (`joint`). */
export const ball = joint("ball");

/**
 * The joint a drag of a body that lies as `placement` places it moves (research/27, "What a drag
 * does"): the one nearest to it in its chain that can move, as a body placed rigidly moves the joint
 * above it; none if no joint above it moves.
 */
export function draggedJoint(placement: Placement | undefined): Joint | undefined {
  return [...(placement?.joints ?? [])].reverse().find((j) => j.kind !== "rigid");
}
