/** Copies (research/26, "Copies"): rotate, mirror and linear and circular patterns of bodies. */
import { beforeAll, expect, test } from "vitest";
import { axis, circle, circularPattern, edge, extrude, fillet, linearPattern, mirror, plane, rect, rotate, scale, sketch, type Body, type Named } from "../src/index.ts";
import { describe } from "../src/geom.ts";
import { beginBuild, currentTrace, owners, pick } from "../src/runtime.ts";
import { isValid } from "../src/ops.ts";
import { oc, subShapes } from "../src/oc.ts";
import { loadOC } from "./oc.ts";

beforeAll(loadOC);

const volume = (b: Body) => {
  const o = oc();
  const g = new o.GProp_GProps();
  o.BRepGProp.VolumeProperties(b.topo.shape, g, false, false, false);
  return g.Mass();
};
const solids = (b: Body) => subShapes(b.topo.shape, "solid").length;
const names = (b: Body) => b.topo.faces.map((_, i) => String(pick(b, "face", i)));
/** A copied feature through a body's own property, as model code writes it: `rotate1.block`. */
const prop = (b: Named, feature: string) => (b as unknown as Record<string, Named>)[feature]!;
/** A 10 × 4 × 2 block from the origin along x. */
const block = () => extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [10, 4] }) }, { name: "sketch1" }), distance: 2 }, { name: "block" });
const round = (v: readonly number[]) => v.map((x) => Math.round(x * 1e6) / 1e6 + 0);

test("a rotated copy is a body of its own, named through the rotation, and the body stays", () => {
  beginBuild({ lenient: false });
  const b = block();
  const rotate1 = rotate({ body: b, axis: axis("Z"), angle: 90 }, { name: "rotate1" });
  expect(volume(rotate1)).toBeCloseTo(80, 6);
  const end = rotate1.topo.faces.findIndex((_, i) => String(pick(rotate1, "face", i)) === "ref.rotate1.block.end");
  // Turned counterclockwise about +Z: the block now runs along +y.
  expect(round(describe(rotate1.topo.faces[end]!, "face").centroid)).toEqual([-2, 5, 2]);
  expect(currentTrace().at(-1)!.after).toEqual([b, rotate1]);
  expect(String(prop(rotate1, "block").end)).toBe("ref.rotate1.block.end");
  // A reference through the copy works on it.
  fillet({ body: rotate1, edges: [edge(prop(rotate1, "block").end, prop(rotate1, "block").side["front"]!)], radius: 0.5 }, { name: "fillet1" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
  expect(Object.keys(owners(rotate1))).toEqual(["rotate1"]);
});

test("a rotation about a body's edge turns the copy about it", () => {
  beginBuild({ lenient: false });
  const b = block();
  // About the block's top front edge, along x at y = 0, z = 2: half a turn puts it below and in front.
  const flipped = rotate({ body: b, axis: edge(b.end, b.side["front"]!), axisBody: b, angle: 180 }, { name: "flipped" });
  const at = (n: string) => round(describe(flipped.topo.faces[flipped.topo.faces.findIndex((_, i) => String(pick(flipped, "face", i)) === n)]!, "face").centroid);
  expect(at("ref.flipped.block.end")).toEqual([5, 0 - 2 + 0, 2]);
  expect(at("ref.flipped.block.start")).toEqual([5, -2, 4]);
});

test("a mirror joins the body and its image: across a face of its own, one solid twice as large", () => {
  beginBuild({ lenient: false });
  const b = block();
  const mirror1 = mirror({ body: b, plane: b.side["right"]!, planeBody: b }, { name: "mirror1" });
  expect(volume(mirror1)).toBeCloseTo(160, 6);
  expect(solids(mirror1)).toBe(1);
  expect(isValid(mirror1.topo.shape)).toBe(true);
  // The faces in the plane are inside now; the top is one face, both the body's and the image's.
  const all = names(mirror1);
  expect(all).toContain("any(ref.block.end, ref.mirror1.block.end)");
  expect(all).toContain("ref.mirror1.block.side.left");
  expect(all).toContain("ref.block.side.left");
  expect(currentTrace().at(-1)!.inputs).toEqual([b]);
  // Across an origin plane apart from it, two solids in one body.
  const apart = mirror({ body: block(), plane: plane("XZ", -5) }, { name: "apart" });
  expect(solids(apart)).toBe(2);
  expect(volume(apart)).toBeCloseTo(160, 6);
});

test("a linear pattern joins the body and its copies; each copy's faces are named by its number", () => {
  beginBuild({ lenient: false });
  const b = block();
  const pattern1 = linearPattern({ body: b, count: 3, y: 6 }, { name: "pattern1" });
  expect(solids(pattern1)).toBe(3);
  expect(volume(pattern1)).toBeCloseTo(240, 6);
  const all = names(pattern1);
  for (const n of ["ref.block.end", "ref.pattern1.copy2.block.end", "ref.pattern1.copy3.block.end"]) expect(all).toContain(n);
  const third = pattern1.topo.faces.findIndex((_, i) => all[i] === "ref.pattern1.copy3.block.end");
  expect(round(describe(pattern1.topo.faces[third]!, "face").centroid)).toEqual([5, 14, 2]);
  expect(String(prop(prop(pattern1, "copy3"), "block").end)).toBe("ref.pattern1.copy3.block.end");
  // Overlapping copies are one solid.
  const overlapping = linearPattern({ body: block(), count: 4, x: 5 }, { name: "overlapping" });
  expect(solids(overlapping)).toBe(1);
  expect(volume(overlapping)).toBeCloseTo(25 * 4 * 2, 6);
  // One is the body alone.
  expect(volume(linearPattern({ body: block(), count: 1, x: 5 }))).toBeCloseTo(80, 6);
});

test("a circular pattern spreads its copies all the way round, or over an angle from the first to the last", () => {
  beginBuild({ lenient: false });
  const peg = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [10, 0], radius: 1 }) }), distance: 3 }, { name: "peg" });
  const ring = circularPattern({ body: peg, axis: axis("Z"), count: 6 }, { name: "ring" });
  expect(solids(ring)).toBe(6);
  const centres = ring.topo.faces.flatMap((f, i) => (names(ring)[i]!.endsWith(".end") ? [round(describe(f, "face").centroid)] : []));
  expect(centres).toHaveLength(6);
  // The second is 60° on.
  expect(centres).toContainEqual(round([10 * Math.cos(Math.PI / 3), 10 * Math.sin(Math.PI / 3), 3]));
  const fan = circularPattern({ body: extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [10, 0], radius: 1 }) }), distance: 3 }, { name: "peg2" }), axis: axis("Z"), count: 3, angle: 90 }, { name: "fan" });
  const ends = fan.topo.faces.flatMap((f, i) => (names(fan)[i]!.endsWith(".end") ? [round(describe(f, "face").centroid)] : []));
  // 0°, 45° and 90°.
  expect(ends).toContainEqual([0, 10, 3]);
  expect(ends).toContainEqual(round([10 * Math.SQRT1_2, 10 * Math.SQRT1_2, 3]));
});

test("patterns with a bad count or no step fail with why, and pass their body through", () => {
  beginBuild({ lenient: true });
  const b = block();
  expect(linearPattern({ body: b, count: 2.5, x: 3 }, { name: "half" })).toBe(b);
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "count: expected a whole number of at least 1, got 2.5" });
  linearPattern({ body: b, count: 3 }, { name: "still" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "x, y, z: the copies would all lie on the body; move them by a length other than 0" });
  circularPattern({ body: b, axis: axis("Z"), count: 3, angle: 0 }, { name: "none" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "angle: expected an angle other than 0, up to 360 degrees, got 0" });
  rotate({ body: b, axis: b.end, axisBody: b, angle: 10 }, { name: "flat" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "axis: a planar face has no axis; select a straight or circular edge or a cylindrical face" });
});

test("a scaled copy is a body of its own, scaled about a point", () => {
  beginBuild({ lenient: false });
  const b = block();
  const twice = scale({ body: b, factor: 2, center: [0, 0, 0] }, { name: "twice" });
  expect(volume(twice)).toBeCloseTo(80 * 8, 6);
  expect(currentTrace().at(-1)!.after).toEqual([b, twice]);
  const end = twice.topo.faces.findIndex((_, i) => String(pick(twice, "face", i)) === "ref.twice.block.end");
  expect(round(describe(twice.topo.faces[end]!, "face").centroid)).toEqual([10, 4, 4]);
});

test("a scale by nothing fails with why", () => {
  beginBuild({ lenient: true });
  scale({ body: block(), factor: 0 }, { name: "none" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "factor: expected a number greater than 0, got 0" });
});
