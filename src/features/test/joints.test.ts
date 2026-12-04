/**
 * Joints (research/27, "Prototype A"): a part placed on a base by a connector of each, its faces
 * named through the joint, placements carried with placed bodies, ranges, and what a drag moves.
 */
import { drawCircle, drawRectangle, drawRoundedRectangle, makeSphere, measureVolume, type Shape3D } from "replicad";
import { beforeAll, expect, test } from "vitest";
import { any, ball, body, Body, circle, cylindrical, decal, edge, extrude, fillet, move, pinSlot, planar, plane, rect, revolute, sketch, rigid, slider } from "../src/index.ts";
import { beginBuild, compose, currentTrace, keyed, draggedJoint, FeatureCache, jointMotion, pick, placementOf, decalsOf, transformPoint, type Joint, type Matrix } from "../src/runtime.ts";
import { JOINT_MOTIONS } from "../src/motion.ts";

/** A one-value joint's motion by `delta` of its value. */
const motion = (j: Joint, delta: number) => {
  const name = JOINT_MOTIONS[j.kind][0]!;
  return jointMotion(j, { [name]: j.values[name]! + delta });
};
import { Ref } from "../src/refs.ts";
import { describeEdge, describeFace, sub, type Vec } from "../src/geom.ts";
import { oc } from "../src/oc.ts";
import { loadOC } from "./oc.ts";

beforeAll(loadOC);

/** A base: a plate 60 × 40 × 6 with a knuckle along its back edge, bored along x at height 10 for a hinge pin of radius 2. */
const baseShape = () => {
  const plate = drawRectangle(60, 40).sketchOnPlane().extrude(6) as Shape3D;
  const knuckle = drawCircle(5).sketchOnPlane("YZ").extrude(20).translate(-10, 20, 10) as Shape3D;
  const bore = drawCircle(2).sketchOnPlane("YZ").extrude(80).translate(-40, 20, 10) as Shape3D;
  return plate.fuse(knuckle).cut(bore);
};
/** A lid 56 × 36 × 4 with two knuckles at one edge, around a bore of radius 2 along x at (y 0, z 0). */
const lidShape = () => {
  const plate = drawRoundedRectangle(56, 36, 3).translate(0, -22).sketchOnPlane().extrude(4).translate(0, 0, -2) as Shape3D;
  const k1 = drawCircle(5).sketchOnPlane("YZ").extrude(18).translate(-29, 0, 0) as Shape3D;
  const k2 = drawCircle(5).sketchOnPlane("YZ").extrude(18).translate(11, 0, 0) as Shape3D;
  const bore = drawCircle(2).sketchOnPlane("YZ").extrude(80).translate(-40, 0, 0) as Shape3D;
  return plate.fuse(k1).fuse(k2).cut(bore);
};
/** An arm 50 long and 5 thick, with holes of radius 2 at x 0 and x 40. */
const armShape = () => drawRoundedRectangle(50, 10, 5).translate(20, 0).cut(drawCircle(2)).cut(drawCircle(2).translate(40, 0)).sketchOnPlane().extrude(5) as Shape3D;

const volume = (b: Body) => measureVolume(b.shape as Shape3D);
const round = (v: readonly number[]) => v.map((x) => +x.toFixed(6) + 0);
const info = (b: Body, i: number) => describeFace(b.topo.faces[i]!);
/** The cylinders of radius 2 of a body, by face index. */
const bores = (b: Body) => b.topo.faces.map((_, i) => i).filter((i) => info(b, i).type === "cylinder" && Math.abs(info(b, i).radius! - 2) < 1e-6);
/** A face's reference, as a pick writes it. */
const refTo = (b: Body, i: number) => pick(b, "face", i);
/** Where a cylinder's axis is: its point nearest the face's centroid, and its direction. */
const axisOf = (b: Body, i: number) => {
  const o = oc();
  const ad = new o.BRepAdaptor_Surface(o.TopoDS.Face(b.topo.faces[i]!), true);
  const l = ad.Cylinder().Axis().Location();
  const at: Vec = [l.X(), l.Y(), l.Z()];
  const { centroid: c, dir: d } = info(b, i);
  const t = (c[0] - at[0]) * d![0] + (c[1] - at[1]) * d![1] + (c[2] - at[2]) * d![2];
  return { p: [at[0] + d![0] * t, at[1] + d![1] * t, at[2] + d![2] * t] as Vec, d: d! };
};
/** A point of a cylinder's axis, by face index. */
const axisPoint = (b: Body, i: number) => axisOf(b, i).p;
const centroid = (b: Body): Vec => {
  const s = b.topo.faces.reduce<[number, number, number, number]>(
    (acc, _, i) => {
      const { centroid: c, area } = info(b, i);
      return [acc[0] + c[0] * area, acc[1] + c[1] * area, acc[2] + c[2] * area, acc[3] + area];
    },
    [0, 0, 0, 0],
  );
  return [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
};

const hinge = (angle: number, options: { range?: [number, number]; lenient?: boolean } = {}) => {
  beginBuild({ lenient: options.lenient ?? false });
  const base = body(() => baseShape(), { name: "base", variable: true });
  const lid = body(() => lidShape(), { name: "lid", variable: true });
  const placed = revolute({ base, at: refTo(base, bores(base)[0]!), part: lid, to: refTo(lid, bores(lid)[0]!), angle, range: options.range ?? [0, 120] }, { name: "hinge", variable: true });
  return { base, lid, placed };
};

test("a revolute puts the part's bore on the base's, and turns it about the axis by its angle", () => {
  const angleOf = (b: Body) => {
    const c = centroid(b);
    return (Math.atan2(c[2] - 10, c[1] - 20) * 180) / Math.PI;
  };
  const zero = angleOf(hinge(0).placed);
  for (const angle of [0, 45, 110]) {
    const { base, lid, placed } = hinge(angle);
    expect(currentTrace().at(-1)).toMatchObject({ type: "revolute", name: "hinge", status: "ok", inputs: [lid], results: [placed] });
    const a = axisOf(base, bores(base)[0]!);
    const b = axisOf(placed, bores(placed)[0]!);
    // The axes coincide: parallel, and the placed bore's centroid on the base's axis.
    expect(1 - Math.abs(a.d[0] * b.d[0] + a.d[1] * b.d[1] + a.d[2] * b.d[2])).toBeLessThan(1e-9);
    expect(b.p[1]).toBeCloseTo(20, 9);
    expect(b.p[2]).toBeCloseTo(10, 9);
    // The lid's centroid turns about the axis by the angle, by the right hand about the connector's z, which is ±x.
    expect(volume(placed)).toBeCloseTo(volume(lid), 6);
    const sign = Math.sign(placementOf(placed)!.joints[0]!.axis[0]);
    expect(Math.abs((((angleOf(placed) - zero - sign * angle) % 360) + 540) % 360 - 180)).toBeCloseTo(0, 6);
  }
});

test("the placed copy's faces are named through the joint; it consumes its part", () => {
  const { base, placed } = hinge(30);
  const bore = bores(placed)[0]!;
  expect(String(refTo(placed, bore))).toMatch(/^hinge\.lid\.faceAt\(\[.*\]\)$/);
  expect(currentTrace().at(-1)!.after).toEqual([base, placed]);
  // A fillet of the placed lid, by names through the joint.
  const lidEdge = edge(...(placed.topo.edgeFaces.find((f) => f.includes(bore))!.map((i) => refTo(placed, i)) as [Ref, Ref]));
  const filleted = fillet({ body: placed, edges: [lidEdge], radius: 0.5 }, { name: "fillet1" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
  // It lies where the joint placed the lid, and moves with it.
  expect(placementOf(filleted)).toEqual(placementOf(placed));
});

test("a value outside the range fails the joint; a lenient build goes on with the part where it was", () => {
  expect(() => hinge(130)).toThrow("angle: 130 is outside its range, 0 to 120");
  const { lid, placed } = hinge(130, { lenient: true });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "angle: 130 is outside its range, 0 to 120" });
  expect(placed).toBe(lid);
  expect(() => hinge(10, { range: [50, 20] })).toThrow("range: expected [from, to] with from ≤ to, got [50,20]");
  // A joint without connectors yet, as the editor inserts one, says which to pick.
  beginBuild({ lenient: true });
  expect(revolute({ angle: 0 } as Parameters<typeof revolute>[0], { name: "revolute1" })).toMatchObject({ name: "revolute1" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "to: select a face or an edge of the part" });
});

test("a chain: the second arm turns with the first, its angle measured from it, without a solver", () => {
  const tips: number[][] = [];
  for (const [a1, a2] of [
    [0, 0],
    [90, 0],
    [90, 90],
  ] as const) {
    beginBuild({ lenient: false });
    const base = body(() => (drawRectangle(30, 30).sketchOnPlane().extrude(5) as Shape3D).cut(drawCircle(2).sketchOnPlane().extrude(5) as Shape3D), { name: "base", variable: true });
    const arm1 = body(() => armShape(), { name: "arm1", variable: true });
    const arm2 = body(() => armShape(), { name: "arm2", variable: true });
    const hole = (b: Body, x: number) => refTo(b, bores(b).find((i) => Math.abs(axisPoint(b, i)[0] - x) < 1e-6)!);
    const j1 = revolute({ base, at: refTo(base, bores(base)[0]!), part: arm1, to: hole(arm1, 0), angle: a1, flip: true }, { name: "j1", variable: true });
    // The second joint is on the first arm's far hole, named through j1.
    const far = bores(j1).find((i) => Math.hypot(axisPoint(j1, i)[0], axisPoint(j1, i)[1]) > 1)!;
    expect(String(refTo(j1, far))).toMatch(/^j1\.arm1\.faceAt\(\[40, /);
    const j2 = revolute({ base: j1, at: refTo(j1, far), part: arm2, to: hole(arm2, 0), angle: a2, flip: true }, { name: "j2", variable: true });
    expect(placementOf(j2)!.joints.map((j) => j.name)).toEqual(["j1", "j2"]);
    const tip = bores(j2).find((i) => Math.hypot(...axisPoint(j2, i).slice(0, 2).map((c, k) => c - axisPoint(j1, far)[k]!)) > 39)!;
    tips.push(round(axisPoint(j2, tip).slice(0, 2)));
  }
  expect(tips).toEqual([
    [80, 0],
    [0, -80],
    [-40, -40],
  ]);
});

test("a slider moves the part along the connector by its offset; a rigid joint fixes it, turned and moved", () => {
  beginBuild({ lenient: false });
  const base = body(() => drawRectangle(60, 40).sketchOnPlane().extrude(6) as Shape3D, { name: "base", variable: true });
  const block = body(() => drawRectangle(10, 10).sketchOnPlane().extrude(10) as Shape3D, { name: "block", variable: true });
  const top = (b: Body) => refTo(b, b.topo.faces.findIndex((_, i) => info(b, i).type === "plane" && info(b, i).dir![2] > 0.5));
  const bottom = (b: Body) => refTo(b, b.topo.faces.findIndex((_, i) => info(b, i).type === "plane" && info(b, i).dir![2] < -0.5));
  // The block's bottom on the plate's top, then 15 along its normal: up.
  const s = slider({ base, at: top(base), part: block, to: bottom(block), offset: 15, range: [0, 20] }, { name: "s", variable: true });
  expect(round(centroid(s))).toEqual([0, 0, 6 + 15 + 5]);
  expect(placementOf(s)!.joints[0]).toMatchObject({ kind: "slider", values: { angle: 0, offset: 15 }, ranges: { offset: [0, 20] }, axis: [0, 0, 1] });
  // Flipped, the block stands into the plate.
  const block2 = body(() => drawRectangle(10, 10).sketchOnPlane().extrude(10) as Shape3D, { name: "block2", variable: true });
  const r = rigid({ base, at: top(base), part: block2, to: bottom(block2), angle: 90, flip: true }, { name: "r", variable: true });
  expect(round(centroid(r))).toEqual([0, 0, 6 - 5]);
  expect(placementOf(r)!.joints[0]).toMatchObject({ kind: "rigid", values: { angle: 90, offset: 0 } });
});

test("edges are connectors too, and a face that is neither planar nor cylindrical isn't", () => {
  beginBuild({ lenient: true });
  const base = body(() => (drawRectangle(30, 30).sketchOnPlane().extrude(5) as Shape3D).cut(drawCircle(2).sketchOnPlane().extrude(5) as Shape3D), { name: "base", variable: true });
  const arm = body(() => armShape(), { name: "arm", variable: true });
  // The base's hole's top edge, a circle at z 5, and the arm's hole's bottom edge, at z 0.
  const circleAt = (b: Body, z: number) =>
    pick(
      b,
      "edge",
      b.topo.edges.findIndex((e) => {
        const d = describeEdge(e);
        return d.type === "circle" && Math.abs(d.center![2] - z) < 1e-6 && Math.abs(d.center![0]) < 1e-6 && Math.abs(d.radius! - 2) < 1e-6;
      }),
    );
  const j = revolute({ base, at: circleAt(base, 5), part: arm, to: circleAt(arm, 0), angle: 90 }, { name: "j", variable: true });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
  // The arm's hole on the base's, the arm turned across the base's x by 90°.
  const c = centroid(j);
  expect(round([c[0], Math.abs(c[1])])).toEqual([0, 20]);
  expect(bores(j).some((i) => Math.hypot(axisPoint(j, i)[0], axisPoint(j, i)[1]) < 1e-6)).toBe(true);
  const ball = body(() => makeSphere(5), { name: "ball", variable: true });
  rigid({ base, at: refTo(base, bores(base)[0]!), part: ball, to: refTo(ball, 0) }, { name: "r", variable: true });
  expect(currentTrace().at(-1)!.message).toBe("a connector is a planar or cylindrical face or a straight or circular edge, not a sphere face");
});

test("a joint whose base was made from its part is a loop", () => {
  const { base, placed } = hinge(0, { lenient: true });
  revolute({ base: placed, at: refTo(placed, bores(placed)[0]!), part: base, to: refTo(base, bores(base)[0]!) }, { name: "back", variable: true });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "part: hinge was made from base, so the joints would make a loop" });
  revolute({ base, at: refTo(base, bores(base)[0]!), part: base, to: refTo(base, bores(base)[0]!) }, { name: "self", variable: true });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "part: base is the base" });
});

/** The transformation from build `a`'s placed body to build `b`'s: `b` after `a` inverted, by three points. */
const samePoints = (m: Matrix, from: Body, to: Body) => {
  const points = (b: Body) => [...bores(b).map((i) => info(b, i).centroid), centroid(b)];
  return points(from).map((p, i) => round(transformPoint(m, p)).map((x, k) => +(x - points(to)[i]![k]!).toFixed(6) + 0));
};

test("a drag's motion moves a placed body, and the bodies on it, where a build with the new value puts them", () => {
  const build = (a1: number, a2: number) => {
    beginBuild({ lenient: false });
    const base = body(() => (drawRectangle(30, 30).sketchOnPlane().extrude(5) as Shape3D).cut(drawCircle(2).sketchOnPlane().extrude(5) as Shape3D), { name: "base", variable: true });
    const arm1 = body(() => armShape(), { name: "arm1", variable: true });
    const arm2 = body(() => armShape(), { name: "arm2", variable: true });
    const hole = (b: Body, x: number) => refTo(b, bores(b).find((i) => Math.abs(axisPoint(b, i)[0] - x) < 1e-6)!);
    const j1 = revolute({ base, at: refTo(base, bores(base)[0]!), part: arm1, to: hole(arm1, 0), angle: a1, flip: true }, { name: "j1", variable: true });
    const far = bores(j1).find((i) => Math.hypot(axisPoint(j1, i)[0], axisPoint(j1, i)[1]) > 1)!;
    const j2 = revolute({ base: j1, at: refTo(j1, far), part: arm2, to: hole(arm2, 0), angle: a2, flip: true }, { name: "j2", variable: true });
    const arm3 = body(() => armShape(), { name: "arm3", variable: true });
    const tab = rigid({ base: j2, at: refTo(j2, bores(j2)[0]!), part: arm3, to: hole(arm3, 40) }, { name: "tab", variable: true });
    return { j1, j2, tab };
  };
  const before = build(30, 20);
  // Turning j1 by 25° moves both arms and the tab on them as a build at 55° places them.
  const j1 = placementOf(before.j2)!.joints[0]!;
  const after = build(55, 20);
  for (const k of ["j1", "j2", "tab"] as const) expect(samePoints(motion(j1, 25), before[k], after[k]).flat().every((d) => d === 0)).toBe(true);
  // A drag on the tab, placed rigidly, moves the joint above it.
  expect(draggedJoint(placementOf(before.tab))?.name).toBe("j2");
  const j2 = placementOf(before.tab)!.joints[1]!;
  const turned = build(30, -40);
  expect(samePoints(motion(j2, -60), before.tab, turned.tab).flat().every((d) => d === 0)).toBe(true);
  // It leaves the first arm where it is.
  expect(samePoints(compose(motion(j2, 0), motion(j1, 0)), before.j1, turned.j1).flat().every((d) => d === 0)).toBe(true);
});

test("a moved placed body keeps its joints, and a placed part takes its decals along", () => {
  const { placed } = hinge(90);
  const moved = move({ body: placed, z: 5 }, { name: "move1" });
  expect(placementOf(moved)!.joints).toEqual(placementOf(placed)!.joints);
  expect(placementOf(moved)!.matrix[11]).toBeCloseTo(placementOf(placed)!.matrix[11]! + 5, 9);

  beginBuild({ lenient: false });
  const base = body(() => drawRectangle(60, 40).sketchOnPlane().extrude(6) as Shape3D, { name: "base", variable: true });
  const block = body(() => drawRectangle(10, 10).sketchOnPlane().extrude(10) as Shape3D, { name: "block", variable: true });
  const face = (b: Body, z: number) => refTo(b, b.topo.faces.findIndex((_, i) => info(b, i).type === "plane" && Math.abs(info(b, i).dir![2] * z - 1) < 1e-9));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>';
  const labelled = decal({ body: block, face: face(block, 1), image: svg, width: 4 }, { name: "decal1" });
  const s = slider({ base, at: face(base, 1), part: labelled, to: face(labelled, -1), offset: 2 }, { name: "s", variable: true });
  expect(decalsOf(s)).toHaveLength(1);
  expect(round(decalsOf(s)[0]!.center)).toEqual([0, 0, 6 + 2 + 10]);
  expect(round(decalsOf(s)[0]!.normal)).toEqual([0, 0, 1]);
});

test("a joint is reused from the cache while its arguments are the same, and placed again when its angle changes", () => {
  const cache = new FeatureCache();
  const build = (angle: number) => {
    beginBuild({ lenient: true, cache });
    const base = body(keyed(() => baseShape(), "base", () => []), { name: "base", variable: true });
    const lid = body(keyed(() => lidShape(), "lid", () => []), { name: "lid", variable: true });
    const at = new Ref("face", [...base.topo.faceHist[bores(base)[0]!]!.values()]);
    const to = new Ref("face", [...lid.topo.faceHist[bores(lid)[0]!]!.values()]);
    return revolute({ base, at, part: lid, to, angle, range: [0, 120] }, { name: "hinge", variable: true });
  };
  const first = build(30);
  expect(build(30)).toBe(first);
  expect(currentTrace().at(-1)!.cached).toBe(true);
  expect(placementOf(build(30))).toEqual(placementOf(first));
  expect(build(60)).not.toBe(first);
  expect(currentTrace().at(-1)).toMatchObject({ cached: false });
  expect(placementOf(build(60))!.joints[0]!.values["angle"]).toBe(60);
});

/** A 40 × 40 × 10 plate with a bore of radius 4 at (20, 20), and a pin of radius 4 and 10 tall at (100, 0). */
const boredPlate = (slot: "through" | "groove" | "none") => {
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 40] }) }, { name: "s1" }), distance: 10 }, { name: "plate" });
  const bore = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [20, 20], radius: 4 }) }, { name: "s2" }), operation: "cut", target: plate, extent: "through" }, { name: "bore" });
  // A slot across the bore splits its cylinder into two halves; a groove in it, as for an O-ring, from 6 to 8 high, into a lower and an upper piece.
  const cut =
    slot === "none"
      ? bore
      : slot === "through"
        ? extrude({ sketch: sketch({ plane: plane("XY", 10), profile: rect({ from: [0, 19], to: [40, 21] }) }, { name: "s3" }), operation: "cut", target: bore, distance: -10 }, { name: "slot" })
        : extrude({ sketch: sketch({ plane: plane("XY", 6), profile: circle({ center: [20, 20], radius: 6 }) }, { name: "s3" }), operation: "cut", target: bore, distance: 2 }, { name: "groove" });
  const pin = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [100, 0], radius: 4 }) }, { name: "s4" }), distance: 10 }, { name: "pin" });
  return { plate, bore, cut, pin };
};

test("pieces of a face on one surface are one connector, taken from all of them; pieces that aren't stay ambiguous", () => {
  beginBuild({ lenient: true });
  const whole = boredPlate("none");
  const unsplit = revolute({ base: whole.cut, at: whole.bore.side["c"]!, part: whole.pin, to: whole.pin.side["c"]!, angle: 0 }, { name: "j0", variable: true });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
  const axis0 = axisPoint(unsplit, bores(unsplit).length ? bores(unsplit)[0]! : unsplit.topo.faces.findIndex((_, i) => info(unsplit, i).type === "cylinder"));

  // Two halves of the bore, full height: the same axis, at the same height as the whole bore's.
  beginBuild({ lenient: true });
  const halves = boredPlate("through");
  const placed = revolute({ base: halves.cut, at: halves.bore.side["c"]!, part: halves.pin, to: halves.pin.side["c"]!, angle: 0 }, { name: "j1", variable: true });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
  expect(currentTrace().at(-1)!.refs.find((d) => d.param === "at")).toMatchObject({ status: "ok", matches: [expect.any(Number), expect.any(Number)] });
  const cylinder = (b: Body) => b.topo.faces.findIndex((_, i) => info(b, i).type === "cylinder");
  expect(round(axisPoint(placed, cylinder(placed)))).toEqual(round(axis0));
  expect(round(centroid(placed))).toEqual(round(centroid(unsplit)));

  // A lower and an upper piece: on the bore's axis, at the middle of both by their areas, 4.5 high.
  beginBuild({ lenient: true });
  const grooved = boredPlate("groove");
  const pieces = grooved.cut.topo.faces.map((_, i) => i).filter((i) => info(grooved.cut, i).type === "cylinder" && Math.abs(info(grooved.cut, i).radius! - 4) < 1e-9);
  expect(pieces).toHaveLength(2);
  const area = pieces.reduce((a, i) => a + info(grooved.cut, i).area, 0);
  const middle = pieces.reduce((z, i) => z + info(grooved.cut, i).centroid[2] * info(grooved.cut, i).area, 0) / area;
  const onGroove = revolute({ base: grooved.cut, at: grooved.bore.side["c"]!, part: grooved.pin, to: grooved.pin.side["c"]!, angle: 0 }, { name: "j2", variable: true });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
  const c = centroid(onGroove);
  expect(round([c[0], c[1]])).toEqual([20, 20]);
  // The pin's middle on the connector's origin.
  expect(middle).toBeCloseTo(4.5, 6);
  expect(c[2]).toBeCloseTo(middle, 6);

  // The plate's top and bottom are parallel planes, not one: still ambiguous.
  revolute({ base: halves.cut, at: any(halves.plate.end, halves.plate.start), part: halves.pin, to: halves.pin.side["c"]!, angle: 0 }, { name: "j3", variable: true });
  expect(currentTrace().at(-1)).toMatchObject({ status: "broken" });
  expect(currentTrace().at(-1)!.refs.find((d) => d.param === "at")).toMatchObject({ status: "ambiguous" });
});

/** Where a body's vertices are, in the order its shape lists them. */
const vertices = (b: Body): Vec[] => {
  const o = oc();
  const out: Vec[] = [];
  const explorer = new o.TopExp_Explorer(b.topo.shape, o.TopAbs_ShapeEnum.TopAbs_VERTEX, o.TopAbs_ShapeEnum.TopAbs_SHAPE);
  for (; explorer.More(); explorer.Next()) {
    const p = o.BRep_Tool.Pnt(o.TopoDS.Vertex(explorer.Current()));
    out.push([p.X(), p.Y(), p.Z()]);
  }
  return out;
};

test("cylindrical, pin-slot, planar and ball joints place their part by their values; their motion moves it where a build with other values puts it", () => {
  const cases: [string, typeof cylindrical, Record<string, number>, Record<string, number>][] = [
    ["cylindrical", cylindrical, { angle: 30, offset: 5 }, { angle: -50, offset: 12 }],
    ["pinSlot", pinSlot, { angle: 30, slide: 5, offset: 2 }, { angle: 100, slide: -8 }],
    ["planar", planar, { x: 5, y: -3, angle: 20 }, { x: -12, y: 7, angle: 135 }],
    ["ball", ball, { pitch: 20, yaw: 30, roll: 10 }, { pitch: -35, yaw: 75, roll: 50 }],
  ];
  for (const [kind, feature, first, second] of cases) {
    const build = (values: Record<string, number>) => {
      beginBuild({ lenient: false });
      const base = body(() => drawRectangle(60, 40).sketchOnPlane().extrude(6) as Shape3D, { name: "base", variable: true });
      // An L, so that every turn shows.
      const part = body(() => (drawRectangle(20, 6).sketchOnPlane().extrude(4) as Shape3D).fuse(drawRectangle(6, 14).translate(7, 10).sketchOnPlane().extrude(4) as Shape3D), { name: "part", variable: true });
      const top = (b: Body, sign: number) => refTo(b, b.topo.faces.findIndex((_, i) => info(b, i).type === "plane" && info(b, i).dir![2] * sign > 0.5 && info(b, i).area > 100));
      return feature({ base, at: top(base, 1), part, to: top(part, -1), ...values }, { name: "j", variable: true });
    };
    const a = build(first);
    const j = placementOf(a)!.joints[0]!;
    expect(j).toMatchObject({ kind, values: first });
    const b = build({ ...first, ...second });
    const moved = jointMotion(j, second);
    const apart = vertices(a).map((p, i) => Math.hypot(...sub(transformPoint(moved, p), vertices(b)[i]!)));
    expect(Math.max(...apart), kind).toBeLessThan(1e-9);
  }
});

test("a joint's ranges are by value; one value's also as [from, to]; a value outside its range or a range of a value it doesn't move by fails it", () => {
  beginBuild({ lenient: true });
  const base = body(() => drawRectangle(60, 40).sketchOnPlane().extrude(6) as Shape3D, { name: "base", variable: true });
  const block = body(() => drawRectangle(10, 10).sketchOnPlane().extrude(10) as Shape3D, { name: "block", variable: true });
  const top = (b: Body, sign: number) => refTo(b, b.topo.faces.findIndex((_, i) => info(b, i).type === "plane" && info(b, i).dir![2] * sign > 0.5));
  const joint = (made: () => unknown) => (made(), currentTrace().at(-1)!);
  const args = { base, at: top(base, 1), part: block, to: top(block, -1) };
  expect(joint(() => cylindrical({ ...args, angle: 10, offset: 3, range: { angle: [0, 90], offset: [0, 5] } }, { name: "c1" }))).toMatchObject({ status: "ok" });
  expect(placementOf(currentTrace().at(-1)!.result!)!.joints[0]!.ranges).toEqual({ angle: [0, 90], offset: [0, 5] });
  expect(joint(() => cylindrical({ ...args, offset: 8, range: { offset: [0, 5] } }, { name: "c2" }))).toMatchObject({ status: "failed", message: "offset: 8 is outside its range, 0 to 5" });
  expect(joint(() => cylindrical({ ...args, range: [0, 5] }, { name: "c3" }))).toMatchObject({ status: "failed", message: "range: a cylindrical joint's ranges are by value, e.g. { angle: [from, to], offset: [from, to] }" });
  expect(joint(() => planar({ ...args, range: { pitch: [0, 5] } }, { name: "p1" }))).toMatchObject({ status: "failed", message: "range: a planar joint moves by x, y, angle, not by pitch" });
  expect(joint(() => revolute({ ...args, angle: 30, range: { angle: [0, 20] } }, { name: "r1" }))).toMatchObject({ status: "failed", message: "angle: 30 is outside its range, 0 to 20" });
  expect(joint(() => ball({ ...args, yaw: Number.NaN }, { name: "b1" }))).toMatchObject({ status: "failed", message: "yaw: expected a number of degrees, got NaN" });
});
