/** Extrude's options against Fusion's (research/26, "Extrude's options"): intersect, two sides and symmetric, up to a face, and taper. */
import { beforeAll, expect, test } from "vitest";
import { circle, extrude, plane, polyline, rect, sketch, svg, type Body } from "../src/index.ts";
import { describe } from "../src/geom.ts";
import { beginBuild, currentTrace, pick } from "../src/runtime.ts";
import { oc } from "../src/oc.ts";
import { loadOC } from "./oc.ts";

beforeAll(loadOC);

const volume = (b: Body) => {
  const o = oc();
  const g = new o.GProp_GProps();
  o.BRepGProp.VolumeProperties(b.topo.shape, g, false, false, false);
  return g.Mass();
};
/** The extent of a body along z. */
const zRange = (b: Body) => {
  const zs = b.topo.faces.flatMap((f) => {
    const info = describe(f, "face");
    return [info.bboxMin[2], info.bboxMax[2]];
  });
  return [Math.min(...zs), Math.max(...zs)].map((z) => Math.round(z * 1e6) / 1e6);
};
/** Every face's code as a pick writes it. */
const names = (b: Body) => b.topo.faces.map((_, i) => String(pick(b, "face", i))).sort();
const square = () => sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [10, 10] }) }, { name: "sketch1" });

test("two sides go distance along the normal and distance2 against it; symmetric goes distance to each", () => {
  beginBuild({ lenient: false });
  const two = extrude({ sketch: square(), distance: 5, direction: "two", distance2: 3 }, { name: "two" });
  expect(zRange(two)).toEqual([-3, 5]);
  expect(volume(two)).toBeCloseTo(800, 6);
  // Named as one side's are: the start cap is on the second side.
  expect(names(two)).toEqual(["ref.two.end", "ref.two.side.back", "ref.two.side.front", "ref.two.side.left", "ref.two.side.right", "ref.two.start"]);
  expect(zRange(extrude({ sketch: square(), distance: 4, direction: "symmetric" }))).toEqual([-4, 4]);
  // A negative distance is as long to each side.
  expect(zRange(extrude({ sketch: square(), distance: -4, direction: "symmetric" }))).toEqual([-4, 4]);
  // Both sides may go the same way, as long as they leave a length between them.
  expect(zRange(extrude({ sketch: square(), distance: 6, direction: "two", distance2: -2 }))).toEqual([2, 6]);
});

test("two sides that leave no length fail, with why", () => {
  beginBuild({ lenient: true });
  extrude({ sketch: square(), distance: 2, direction: "two", distance2: -2 }, { name: "none" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "distance2: the two sides together have to be longer than 0, 2 and -2 aren't" });
  extrude({ sketch: square(), distance: 2, direction: "both" as never }, { name: "unknown" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "direction: expected one, two, symmetric, got both" });
});

test("an intersect keeps what the target and the extrusion share, named by both", () => {
  beginBuild({ lenient: false });
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [20, 20] }) }), distance: 10 }, { name: "plate" });
  const round = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [20, 20], radius: 10 }) }), distance: 30, operation: "intersect", target: plate }, { name: "round" });
  expect(volume(round)).toBeCloseTo((Math.PI * 100 * 10) / 4, 4);
  expect(currentTrace().at(-1)!.inputs).toEqual([plate]);
  // Both start in the XY plane: the bottom is both of theirs.
  expect(names(round)).toEqual(["any(ref.plate.start, ref.round.start)", "ref.plate.end", "ref.plate.side.back", "ref.plate.side.right", "ref.round.side.c"]);
});

test("an intersect that leaves nothing fails, and passes its target through", () => {
  beginBuild({ lenient: true });
  const plate = extrude({ sketch: square(), distance: 10 }, { name: "plate" });
  const away = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [50, 50], radius: 2 }) }), distance: 10, operation: "intersect", target: plate }, { name: "away" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "the intersect leaves nothing" });
  expect(away).toBe(plate);
});

test("up to a parallel face, the extrusion ends in its plane; up to a slanted one, the end cap is the face's plane", () => {
  beginBuild({ lenient: false });
  const block = extrude({ sketch: sketch({ plane: plane("XY", 20), profile: rect({ from: [-20, -20], to: [30, 30] }) }), distance: 5 }, { name: "block" });
  const post = extrude({ sketch: square(), extent: "to", to: block.start, toBody: block }, { name: "post" });
  expect(zRange(post)).toEqual([0, 20]);
  expect(names(post)).toContain("ref.post.end");
  // A plane tilted about y: z = 20 + x.
  const ramp = extrude({ sketch: sketch({ plane: { origin: [0, 0, 20], normal: [-Math.SQRT1_2, 0, Math.SQRT1_2], xDir: [Math.SQRT1_2, 0, Math.SQRT1_2] }, profile: rect({ from: [-40, -40], to: [40, 40] }) }), distance: 5 }, { name: "ramp" });
  const wedge = extrude({ sketch: square(), extent: "to", to: ramp.start, toBody: ramp }, { name: "wedge" });
  // From z = 20 at x = 0 to z = 30 at x = 10, over 10 × 10.
  expect(volume(wedge)).toBeCloseTo(10 * 10 * 25, 4);
  const end = wedge.topo.faces.findIndex((_, i) => String(pick(wedge, "face", i)) === "ref.wedge.end");
  expect(describe(wedge.topo.faces[end]!, "face").dir!.map((x) => +x.toFixed(6))).toEqual([-0.707107, 0, 0.707107]);
  expect(names(wedge)).toEqual(["ref.wedge.end", "ref.wedge.side.back", "ref.wedge.side.front", "ref.wedge.side.left", "ref.wedge.side.right", "ref.wedge.start"]);
});

test("up to a face that the profile's plane crosses, or one along the extrusion, fails with why", () => {
  beginBuild({ lenient: true });
  const wall = extrude({ sketch: sketch({ plane: plane("YZ", 5), profile: rect({ from: [-20, -20], to: [20, 20] }) }), distance: 2 }, { name: "wall" });
  extrude({ sketch: square(), extent: "to", to: wall.start, toBody: wall }, { name: "crossed" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "to: the face is parallel to the extrusion" });
  extrude({ sketch: square(), extent: "to" }, { name: "nothing" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "to: select the face to extrude up to" });
  const tilted = extrude({ sketch: sketch({ plane: { origin: [5, 0, 0], normal: [-Math.SQRT1_2, 0, Math.SQRT1_2], xDir: [Math.SQRT1_2, 0, Math.SQRT1_2] }, profile: rect({ from: [-40, -40], to: [40, 40] }) }), distance: 2 }, { name: "tilted" });
  extrude({ sketch: square(), extent: "to", to: tilted.start, toBody: tilted }, { name: "across" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "to: the face's plane crosses the profile" });
});

test("a taper tilts the sides outwards for a positive angle and inwards for a negative one, and keeps their names", () => {
  beginBuild({ lenient: false });
  const straight = volume(extrude({ sketch: square(), distance: 10 }));
  const out = extrude({ sketch: square(), distance: 10, taper: 10 }, { name: "out" });
  const inwards = extrude({ sketch: square(), distance: 10, taper: -10 }, { name: "inwards" });
  // A frustum: the end is 10 + 2·10·tan(10°) wide.
  const frustum = (a: number) => {
    const e = 10 + 2 * 10 * Math.tan((a * Math.PI) / 180);
    return (10 / 3) * (100 + e * e + 10 * e);
  };
  expect(volume(out)).toBeCloseTo(frustum(10), 3);
  expect(volume(inwards)).toBeCloseTo(frustum(-10), 3);
  expect(volume(out)).toBeGreaterThan(straight);
  expect(names(out)).toEqual(["ref.out.end", "ref.out.side.back", "ref.out.side.front", "ref.out.side.left", "ref.out.side.right", "ref.out.start"]);
  // Down the other way, it still widens away from the sketch.
  expect(volume(extrude({ sketch: square(), distance: -10, taper: 10 }))).toBeCloseTo(frustum(10), 3);
  // A circle's side becomes a cone.
  const cone = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 5 }) }), distance: 10, taper: -20 }, { name: "cone" });
  expect(cone.topo.faces.map((f) => describe(f, "face").type).sort()).toEqual(["cone", "plane", "plane"]);
});

test("a taper only goes with one side", () => {
  beginBuild({ lenient: true });
  extrude({ sketch: square(), distance: 10, taper: 5, direction: "symmetric" }, { name: "both" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "taper: only an extrusion to one side by a distance or up to a face tapers" });
});

test("a thin extrusion is a wall along the profile's outline, inside, outside or centred on it; its inner sides are the outer's offsets", () => {
  beginBuild({ lenient: false });
  const inside = extrude({ sketch: square(), distance: 5, thin: true, thickness: 1 }, { name: "inside" });
  expect(volume(inside)).toBeCloseTo((100 - 64) * 5, 6);
  expect(names(inside)).toEqual([
    "ref.inside.end",
    "ref.inside.offset(ref.inside.side.back)",
    "ref.inside.offset(ref.inside.side.front)",
    "ref.inside.offset(ref.inside.side.left)",
    "ref.inside.offset(ref.inside.side.right)",
    "ref.inside.side.back",
    "ref.inside.side.front",
    "ref.inside.side.left",
    "ref.inside.side.right",
    "ref.inside.start",
  ]);
  expect(volume(extrude({ sketch: square(), distance: 5, thin: true, thickness: 1, wall: "outside" }))).toBeCloseTo((144 - 100) * 5, 6);
  expect(volume(extrude({ sketch: square(), distance: 5, thin: true, thickness: 2, wall: "center" }))).toBeCloseTo((144 - 64) * 5, 6);
  // A circle's wall is a tube.
  const tube = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 5 }) }), distance: 10, thin: true, thickness: 1 }, { name: "tube" });
  expect(volume(tube)).toBeCloseTo(Math.PI * (25 - 16) * 10, 4);
});

test("a thin extrusion too thick for its profile fails with why", () => {
  beginBuild({ lenient: true });
  extrude({ sketch: square(), distance: 5, thin: true, thickness: 6 }, { name: "solid" });
  expect(currentTrace().at(-1)!.status).toBe("failed");
  expect(currentTrace().at(-1)!.message).toMatch(/^thickness: /);
});

test("a thin extrusion along a sketch's paths: an open one is a strip to its left, its right or both, a closed one a wall round it", () => {
  beginBuild({ lenient: false });
  // An L of two segments, 20 and 10 long.
  const l = sketch({ plane: plane("XY"), profile: polyline({ a: [0, 0], b: [20, 0], c: [20, 10] }) }, { name: "l" });
  const centred = extrude({ sketch: l, paths: ["polyline"], thin: true, thickness: 2, wall: "center", distance: 5 }, { name: "centred" });
  // Mitred at the corner: the centre line is 30 long, the strip 2 wide.
  expect(volume(centred)).toBeCloseTo(30 * 2 * 5, 3);
  expect(names(centred)).toEqual(expect.arrayContaining(["ref.centred.side.a", "ref.centred.side.b", "ref.centred.offset(ref.centred.side.a)", "ref.centred.side.start", "ref.centred.side.end", "ref.centred.start", "ref.centred.end"]));
  // Left of the path, seen from above: inside the L's corner.
  const left = extrude({ sketch: l, paths: ["polyline"], thin: true, thickness: 1, wall: "inside", distance: 5 }, { name: "left" });
  expect(volume(left)).toBeCloseTo((20 - 1 + 10) * 1 * 5, 3);
  const ys = left.topo.faces.map((f) => describe(f, "face").centroid[1]);
  expect(Math.min(...ys)).toBeGreaterThanOrEqual(-1e-9);
  // Two closed paths, a square and a circle in it: a wall round each.
  const washer = sketch({ plane: plane("XY"), profile: svg('<svg xmlns="http://www.w3.org/2000/svg"><rect id="outer" x="-10" y="-10" width="20" height="20"/><circle id="hole" r="4"/></svg>', { scale: 1 }) }, { name: "washer" });
  const walls = extrude({ sketch: washer, paths: ["outer", "hole"], thin: true, thickness: 1, wall: "center", distance: 3 }, { name: "walls" });
  expect(volume(walls)).toBeCloseTo((21 * 21 - 19 * 19 + Math.PI * (4.5 * 4.5 - 3.5 * 3.5)) * 3, 3);
});

test("paths without thin, or that the sketch doesn't have, fail with why", () => {
  beginBuild({ lenient: true });
  const l = sketch({ plane: plane("XY"), profile: polyline({ a: [0, 0], b: [20, 0] }) }, { name: "l" });
  extrude({ sketch: l, paths: ["polyline"], distance: 5 }, { name: "solid" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "paths: an extrusion along a sketch's paths is thin; set thin: true" });
  extrude({ sketch: l, paths: ["route"], thin: true, distance: 5 }, { name: "nowhere" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: 'paths: l has no path "route"; its paths are polyline' });
});
