/**
 * Prototype A (research/27): joints as features of the library, as build123d's `connect_to` places
 * a part, without a solver. A joint places a copy of a part so that a connector of it, a frame taken
 * from one of its faces or edges, lies on a connector of a base body, turned by the joint's angle or
 * moved by its offset. The copy's faces are named through the joint, as `move` names its copy's. A
 * joint knows its motion, so that `clearance` can cut what the part sweeps through the joint's range
 * from another body (prototype B's sweep).
 *
 * `node --experimental-transform-types src/joints.ts` writes results-joints.json.
 */
import { writeFileSync } from "node:fs";
import { drawCircle, drawRectangle, drawRoundedRectangle, getOC, measureVolume, type Shape3D } from "replicad";
// It sets up OCCT, once: shapes of two instances can't meet.
import { grown, sweepCopies, sweepExact, volume, type Motion } from "./sweep.ts";
import { body, type Body } from "@patchwork-cad/features";
import { beginBuild, currentTrace, FeatureCache, FeatureError } from "@patchwork-cad/features/runtime";
import { Body as BodyClass, defineFeature, markReusable } from "../../../../src/features/src/feature.ts";
import { emptyBody } from "../../../../src/features/src/features.ts";
import { describe } from "../../../../src/features/src/geom.ts";
import { progress, shapeList, subShapes, type Shape } from "../../../../src/features/src/oc.ts";
import { Ref } from "../../../../src/features/src/refs.ts";
import { copyOf, propagate, type History } from "../../../../src/features/src/topo.ts";

const oc = getOC();

type Vec = [number, number, number];
const sub = (a: readonly number[], b: readonly number[]): Vec => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const scale = (a: readonly number[], s: number): Vec => [a[0]! * s, a[1]! * s, a[2]! * s];
const add = (a: readonly number[], b: readonly number[]): Vec => [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!];
const unit = (a: readonly number[]): Vec => scale(a, 1 / Math.hypot(a[0]!, a[1]!, a[2]!));
const cross = (a: readonly number[], b: readonly number[]): Vec => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];

/** A connector: a frame, as Onshape's mate connectors and Fusion's joint origins are. */
export interface Frame {
  origin: Vec;
  z: Vec;
  x: Vec;
}

/**
 * The connector of a face or an edge, as Fusion's joint origins snap: a planar face's centroid and
 * outward normal; a cylinder's axis, at the centroid's height; a circular edge's centre and axis; a
 * straight edge's middle and direction. x is world X across z, else world Y, as a sketch on a face has it.
 */
function frameOf(shape: Shape, kind: "face" | "edge"): Frame {
  const info = describe(shape, kind);
  let origin: Vec;
  let z: Vec;
  if (info.kind === "face" && info.type === "plane") [origin, z] = [[...info.centroid], [...info.dir!]];
  else if (info.kind === "face" && info.type === "cylinder") {
    const ad = new oc.BRepAdaptor_Surface(oc.TopoDS.Face(shape), true);
    const axis = ad.Cylinder().Axis();
    const p: Vec = [axis.Location().X(), axis.Location().Y(), axis.Location().Z()];
    z = [...info.dir!];
    origin = add(p, scale(z, dot(sub(info.centroid, p), z)));
  } else if (info.kind === "edge" && info.type === "circle") [origin, z] = [[...info.center!], [...info.dir!]];
  else if (info.kind === "edge" && info.type === "line") [origin, z] = [[...info.centroid], [...info.dir!]];
  else throw new FeatureError(`a connector is on a plane, a cylinder, a circle or a line, not on a ${info.type} ${kind}`);
  const wx: Vec = Math.abs(z[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
  return { origin, z: unit(z), x: unit(sub(wx, scale(z, dot(wx, z)))) };
}

/** Where each placed body lies: the transformation from its part's own coordinates, the joints' placements composed. */
const placements = new WeakMap<Body, InstanceType<typeof oc.gp_Trsf>>();
const placementOf = (b: Body) => placements.get(b) ?? new oc.gp_Trsf();

/**
 * A connector of a body in world coordinates, taken from the face or edge in the body's own
 * coordinates and carried along with it: its x, and so a joint's angle 0, turns with the body, as
 * it would not if it were taken from the world (a chain's second joint would measure its angle from
 * world X, not from the first arm).
 */
function connector(b: Body, shape: Shape, kind: "face" | "edge"): Frame {
  const t = placementOf(b);
  const local = new oc.BRepBuilderAPI_Transform(shape, t.Inverted(), true, false).Shape();
  const f = frameOf(local, kind);
  const p = new oc.gp_Pnt(...f.origin).Transformed(t);
  const d = (v: Vec) => {
    const r = new oc.gp_Dir(...v).Transformed(t);
    return [r.X(), r.Y(), r.Z()] as Vec;
  };
  return { origin: [p.X(), p.Y(), p.Z()], z: d(f.z), x: d(f.x) };
}

const ax3 = (f: Frame) => new oc.gp_Ax3(new oc.gp_Pnt(...f.origin), new oc.gp_Dir(...f.z), new oc.gp_Dir(...f.x));
const turned = (v: Vec, z: Vec, deg: number): Vec => {
  const a = (deg * Math.PI) / 180;
  return add(add(scale(v, Math.cos(a)), scale(cross(z, v), Math.sin(a))), scale(z, dot(z, v) * (1 - Math.cos(a))));
};

/** The motion a joint allows its part, in world coordinates, and where in its range the part is. */
interface JointMotion {
  kind: "revolute" | "slider" | "rigid";
  frame: Frame;
  value: number;
  range: [number, number] | undefined;
}
const motions = new WeakMap<Body, JointMotion>();

type JointParams = { base: Body; at: Ref; part: Body; to: Ref; angle?: number; offset?: number; range?: [number, number]; flip?: boolean };

/**
 * A joint of `kind`: a copy of `part`, placed so that its connector `to` lies on `base`'s connector
 * `at`, facing it (z against z, as two faces in contact; `flip` turns it round), turned by `angle`
 * about the connector's z or moved by `offset` along it. A value outside `range` fails the joint.
 */
function joint(kind: JointMotion["kind"]) {
  return markReusable(
    defineFeature<JointParams, Body>({
      type: kind,
      label: kind,
      icon: "Link",
      hover: "faces",
      params: {
        base: { kind: "body", label: "Base", from: "at" },
        at: { kind: "faces", label: "On", multi: false },
        part: { kind: "body", label: "Part", from: "to" },
        to: { kind: "faces", label: "Its connector", multi: false },
        angle: { kind: "number", label: "Angle", optional: true, default: 0 },
        offset: { kind: "length", label: "Offset", optional: true, default: 0 },
        range: { kind: "code", label: "Range", optional: true },
        flip: { kind: "choice", label: "Flip", options: ["false", "true"], optional: true },
      },
      // A joint that fails makes an empty body, as a move does: its part stays where it is, a body of its own.
      fallback: (_, name) => emptyBody(name),
      build({ base, at, part, to, angle = 0, offset = 0, range, flip = false }, ctx) {
        const value = kind === "slider" ? offset : angle;
        if (range && (value < range[0] || value > range[1])) throw new FeatureError(`${kind === "slider" ? "offset" : "angle"}: ${value} is outside its range, ${range[0]} to ${range[1]}`);
        const [onBase] = ctx.resolve(base, "at", at, false);
        const [onPart] = ctx.resolve(part, "to", to, false);
        const fb = connector(base, onBase!, at.kind);
        const fp = connector(part, onPart!, to.kind);
        const z = flip ? fb.z : scale(fb.z, -1);
        const placedFrame: Frame = { origin: kind === "slider" ? add(fb.origin, scale(fb.z, offset)) : fb.origin, z, x: kind === "revolute" ? turned(fb.x, fb.z, angle) : fb.x };
        const t = new oc.gp_Trsf();
        t.SetDisplacement(ax3(fp), ax3(placedFrame));
        const mk = new oc.BRepBuilderAPI_Transform(part.topo.shape, t, true, false);
        const placed = new BodyClass(ctx.name, copyOf(propagate(mk as unknown as History, [part.topo], [], mk.Shape(), ctx.name), ctx.name));
        motions.set(placed, { kind, frame: fb, value, range });
        placements.set(placed, t.Multiplied(placementOf(part)));
        return placed;
      },
    }),
  );
}
export const rigid = joint("rigid");
export const revolute = joint("revolute");
export const slider = joint("slider");

/** `body` with what the joint's part sweeps through the joint's range cut from it, grown by `gap`: a clearance (prototype B). */
export const clearance = markReusable(
  defineFeature<{ body: Body; joint: Body; gap?: number; method?: "exact" | "copies" }, Body>({
    type: "clearance",
    label: "Clearance",
    icon: "Scissors",
    hover: "difference",
    params: { body: { kind: "body", label: "Body" }, joint: { kind: "body", label: "Joint" }, gap: { kind: "length", label: "Gap", optional: true, default: 0 }, method: { kind: "choice", label: "Method", options: ["exact", "copies"], optional: true } },
    inputs: ({ body }) => [body],
    build({ body: target, joint: placed, gap = 0, method = "exact" }, ctx) {
      const m = motions.get(placed);
      if (!m || m.kind === "rigid" || !m.range) throw new FeatureError("joint: a revolute or slider joint with a range");
      const motion: Motion = m.kind === "revolute" ? { kind: "revolve", origin: m.frame.origin, axis: m.frame.z, from: m.range[0] - m.value, to: m.range[1] - m.value } : { kind: "slide", direction: m.frame.z, from: m.range[0] - m.value, to: m.range[1] - m.value };
      const part = gap ? grown(placed.topo.shape, gap) : placed.topo.shape;
      let swept: Shape;
      if (method === "exact") {
        const exact = sweepExact(part, motion);
        if ("unsupported" in exact) throw new FeatureError(`the exact sweep: ${exact.unsupported}`);
        swept = exact.shape;
      } else swept = sweepCopies(part, motion, 32);
      const c = new oc.BRepAlgoAPI_Cut();
      c.SetArguments(shapeList([target.topo.shape]));
      c.SetTools(shapeList([swept]));
      c.SetNonDestructive(true);
      c.Build(progress());
      if (!c.IsDone()) throw new FeatureError("the cut failed");
      c.SimplifyResult(true, true, 1e-3);
      return new BodyClass(ctx.name, propagate(c as unknown as History, [target.topo], [], c.Shape(), ctx.name));
    },
  }),
);

// ---------- scenarios ----------

const vol = (b: Body) => measureVolume(b.shape as Shape3D);
/** Where a cylinder face of a body has its axis: a point of it and its direction. */
const axisOf = (b: Body, index: number) => {
  const ad = new oc.BRepAdaptor_Surface(oc.TopoDS.Face(b.topo.faces[index]!), true);
  const a = ad.Cylinder().Axis();
  return { p: [a.Location().X(), a.Location().Y(), a.Location().Z()] as Vec, d: [a.Direction().X(), a.Direction().Y(), a.Direction().Z()] as Vec };
};
const lineDistance = (a: { p: Vec; d: Vec }, b: { p: Vec; d: Vec }) => Math.hypot(...cross(sub(b.p, a.p), a.d)) + (1 - Math.abs(dot(a.d, b.d)));
const cylinders = (b: Body) => b.topo.faces.map((f, i) => [i, describe(f, "face")] as const).filter(([, d]) => d.type === "cylinder").map(([i]) => i);

/** A base: a plate 60 × 40 × 6 with a knuckle along its back edge, bored along x at height 10 for a hinge pin of radius 2. */
const baseShape = () => {
  const plate = drawRectangle(60, 40).sketchOnPlane().extrude(6) as Shape3D;
  const knuckle = drawCircle(5).sketchOnPlane("YZ").extrude(20).translate(-10, 20, 10) as Shape3D;
  const bore = drawCircle(2).sketchOnPlane("YZ").extrude(80).translate(-40, 20, 10) as Shape3D;
  return plate.fuse(knuckle).cut(bore);
};
/** A lid 60 × 40 × 4 with two knuckles at one edge, around a bore of radius 2 along x at (y 0, z 0). */
const lidShape = () => {
  const plate = drawRoundedRectangle(56, 36, 3).translate(0, -22).sketchOnPlane().extrude(4).translate(0, 0, -2) as Shape3D;
  const k1 = drawCircle(5).sketchOnPlane("YZ").extrude(18).translate(-29, 0, 0) as Shape3D;
  const k2 = drawCircle(5).sketchOnPlane("YZ").extrude(18).translate(11, 0, 0) as Shape3D;
  const bore = drawCircle(2).sketchOnPlane("YZ").extrude(80).translate(-40, 0, 0) as Shape3D;
  return plate.fuse(k1).fuse(k2).cut(bore);
};

const results: Record<string, unknown> = {};

// 1. A hinge: the lid's bore on the base's bore, at 0°, 45° and 110°; the axes coincide, and the lid turns about them.
{
  const out: Record<string, unknown>[] = [];
  for (const angle of [0, 45, 110]) {
    beginBuild({ lenient: false });
    const base = body(() => baseShape(), { name: "base", variable: true });
    const lid = body(() => lidShape(), { name: "lid", variable: true });
    const baseBore = cylinders(base).find((i) => Math.abs(describe(base.topo.faces[i]!, "face").radius! - 2) < 1e-6)!;
    const lidBore = cylinders(lid).find((i) => Math.abs(describe(lid.topo.faces[i]!, "face").radius! - 2) < 1e-6)!;
    const at = new Ref("face", [...base.topo.faceHist[baseBore]!.values()]);
    const to = new Ref("face", [...lid.topo.faceHist[lidBore]!.values()]);
    const hinge = revolute({ base, at, part: lid, to, angle, range: [0, 120] }, { name: "hinge", variable: true });
    const placedBore = cylinders(hinge).find((i) => Math.abs(describe(hinge.topo.faces[i]!, "face").radius! - 2) < 1e-6)!;
    // The lid's centroid turns about the pin's axis by the angle: its angle from the axis, in the plane across it.
    const props = new oc.GProp_GProps();
    oc.BRepGProp.VolumeProperties(hinge.topo.shape, props, false, false, false);
    const g = props.CentreOfMass();
    const axis = axisOf(base, baseBore);
    const rel = sub([g.X(), g.Y(), g.Z()], axis.p);
    out.push({
      angle,
      axesApart: +lineDistance(axis, axisOf(hinge, placedBore)).toExponential(2),
      lidAngle: +((Math.atan2(rel[2], rel[1]) * 180) / Math.PI).toFixed(3),
      lidVolumeKept: +(vol(hinge) / vol(lid)).toFixed(9),
      reference: String(new Ref("face", [...hinge.topo.faceHist[placedBore]!.values()])),
      status: currentTrace().map((t) => t.status),
    });
  }
  results["hinge"] = out;
  console.log(JSON.stringify(out));
}

// 2. Out of range: a joint at 130° of a 0–120° range fails, visibly; a lenient build goes on with its part as it was.
{
  beginBuild({ lenient: true });
  const base = body(() => baseShape(), { name: "base", variable: true });
  const lid = body(() => lidShape(), { name: "lid", variable: true });
  const bore = (b: Body) => new Ref("face", [...b.topo.faceHist[cylinders(b).find((i) => Math.abs(describe(b.topo.faces[i]!, "face").radius! - 2) < 1e-6)!]!.values()]);
  revolute({ base, at: bore(base), part: lid, to: bore(lid), angle: 130, range: [0, 120] }, { name: "hinge", variable: true });
  results["outOfRange"] = currentTrace().at(-1)!.message;
}

// 3. A chain: an arm on the base, a second arm on the first; the second follows the first, without a solver.
{
  const arm = () => drawRoundedRectangle(50, 10, 5).translate(20, 0).cut(drawCircle(2)).cut(drawCircle(2).translate(40, 0)).sketchOnPlane().extrude(5);
  const out: Record<string, unknown>[] = [];
  for (const [a1, a2] of [[0, 0], [90, 0], [90, 90]] as const) {
    beginBuild({ lenient: false });
    const base = body(() => (drawRectangle(30, 30).sketchOnPlane().extrude(5) as Shape3D).cut(drawCircle(2).sketchOnPlane().extrude(5) as Shape3D), { name: "base", variable: true }) as Body;
    const arm1 = body(() => arm() as Shape3D, { name: "arm1", variable: true }) as Body;
    const arm2 = body(() => arm() as Shape3D, { name: "arm2", variable: true }) as Body;
    const holes = (b: Body) => cylinders(b).filter((i) => Math.abs(describe(b.topo.faces[i]!, "face").radius! - 2) < 1e-6);
    // A hole by where its axis is in the body's own frame.
    const hole = (b: Body, x: number) => new Ref("face", [...b.topo.faceHist[holes(b).find((i) => Math.abs(axisOf(b, i).p[0] - x) < 1e-6)!]!.values()]);
    const j1 = revolute({ base, at: hole(base, 0), part: arm1, to: hole(arm1, 0), angle: a1, flip: true }, { name: "j1", variable: true });
    // The second joint is on the placed first arm: its hole's name goes through j1, `j1.arm1.faceAt([40, 0, 2.5])`.
    const j1Holes = holes(j1);
    const far = j1Holes.find((i) => Math.hypot(...axisOf(j1, i).p.slice(0, 2)) > 1)!;
    const atFar = new Ref("face", [...j1.topo.faceHist[far]!.values()]);
    const j2 = revolute({ base: j1, at: atFar, part: arm2, to: hole(arm2, 0), angle: a2, flip: true }, { name: "j2", variable: true });
    const tipHole = holes(j2).find((i) => Math.hypot(...axisOf(j2, i).p.slice(0, 2)) > 1 && Math.abs(Math.hypot(...sub(axisOf(j2, i).p, axisOf(j1, far).p).slice(0, 2)) - 40) < 1e-6)!;
    out.push({ angles: [a1, a2], j2Reference: String(atFar), tip: axisOf(j2, tipHole).p.map((x) => +x.toFixed(6) + 0) });
  }
  results["chain"] = out;
  console.log(JSON.stringify(out));
}

// 4. A clearance: the base cut where the lid sweeps through 0–120°, grown by 0.5 mm, exactly and with 32 copies; then a rebuild for another angle with the feature cache.
{
  const build = (angle: number, method: "exact" | "copies", cache?: FeatureCache, gap = 0.5) => {
    beginBuild({ lenient: false, ...(cache ? { cache } : {}) });
    const base = body(() => baseShape(), { name: "base", variable: true });
    const lid = body(() => lidShape(), { name: "lid", variable: true });
    const bore = (b: Body) => new Ref("face", [...b.topo.faceHist[cylinders(b).find((i) => Math.abs(describe(b.topo.faces[i]!, "face").radius! - 2) < 1e-6)!]!.values()]);
    const hinge = revolute({ base, at: bore(base), part: lid, to: bore(lid), angle, range: [0, 120] }, { name: "hinge", variable: true });
    const cleared = clearance({ body: base, joint: hinge, gap, method }, { name: "cleared", variable: true });
    return { base, hinge, cleared };
  };
  const out: Record<string, unknown> = {};
  for (const [method, gap] of [["exact", 0.5], ["copies", 0.5], ["exact", 0], ["copies", 0]] as const) {
    const t0 = performance.now();
    try {
      const { base, cleared } = build(0, method, undefined, gap);
      const ms = performance.now() - t0;
      out[`${method}, gap ${gap}`] = { ms: +ms.toFixed(0), removed: +(vol(base) - vol(cleared)).toFixed(3), faces: cleared.topo.faces.length, valid: new oc.BRepCheck_Analyzer(cleared.topo.shape, true, false, false).IsValid(), clearanceMs: +currentTrace().find((t) => t.name === "cleared")!.ms.toFixed(0) };
    } catch (error) {
      out[`${method}, gap ${gap}`] = { error: (error as Error).message };
    }
    console.log(method, gap, JSON.stringify(out[`${method}, gap ${gap}`]));
  }
  // Moving the lid to 60°: the clearance is of the range, not the angle, but its joint argument changed, so it is cut again.
  const cache = new FeatureCache();
  try {
    build(0, "exact", cache, 0);
    const t1 = performance.now();
    build(60, "exact", cache, 0);
    out["rebuildAt60"] = { ms: +(performance.now() - t1).toFixed(0), ran: currentTrace().filter((t) => !t.cached).map((t) => t.name) };
  } catch (error) {
    out["rebuildAt60"] = { error: (error as Error).message };
  }
  results["clearance"] = out;
}

console.log(JSON.stringify(results, null, 2));
writeFileSync(new URL("../results-joints.json", import.meta.url), JSON.stringify(results, null, 2) + "\n");
void subShapes;
void volume;
