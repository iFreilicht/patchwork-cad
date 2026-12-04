/** rib: a wall from an open path of a sketch until it meets the body, half its thickness to each side of the sketch. */
import { beforeAll, expect, test } from "vitest";
import { extrude, plane, polygon, polyline, rect, rib, sketch, type Body } from "../src/index.ts";
import { beginBuild, currentTrace, pick } from "../src/runtime.ts";
import { isValid } from "../src/ops.ts";
import { oc } from "../src/oc.ts";
import { loadOC } from "./oc.ts";

beforeAll(loadOC);

const volume = (b: Body) => {
  const o = oc();
  const g = new o.GProp_GProps();
  o.BRepGProp.VolumeProperties(b.topo.shape, g, false, false, false);
  return g.Mass();
};
const names = (b: Body) => b.topo.faces.map((_, i) => String(pick(b, "face", i)));

test("a rib reaches from its path down to the body, and its faces are named", () => {
  beginBuild({ lenient: false });
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 20] }) }), distance: 10 }, { name: "plate" });
  // Across the plate's middle, y = 10: XZ faces -y, so -10 along its normal; its sketch y is z.
  const s = sketch({ plane: plane("XZ", -10), profile: polyline({ top: [5, 20], end: [35, 20] }) }, { name: "s" });
  const wall = rib({ body: plate, path: s.path("polyline"), thickness: 2 }, { name: "wall" });
  expect(isValid(wall.topo.shape)).toBe(true);
  expect(volume(wall)).toBeCloseTo(8000 + 30 * 10 * 2, 4);
  expect(names(wall)).toEqual(expect.arrayContaining(["ref.wall.side.top", "ref.wall.start", "ref.wall.end"]));
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok", inputs: [plate] });
});

test("a rib in the corner of an L fills the triangle up to both walls", () => {
  beginBuild({ lenient: false });
  // An L in XZ, extruded along y: a base 40 long and 5 high, a wall 5 thick and 30 high.
  const l = extrude({ sketch: sketch({ plane: plane("XZ"), profile: polygon({ a: [0, 0], b: [40, 0], c: [40, 5], d: [5, 5], e: [5, 30], f: [0, 30] }) }), distance: -20 }, { name: "l" });
  // A diagonal from the base's top to the wall's face, in the middle, y = 10.
  const s = sketch({ plane: plane("XZ", -10), profile: polyline({ brace: [25, 5], end: [5, 25] }) }, { name: "s" });
  const braced = rib({ body: l, path: s.path("polyline"), thickness: 3 }, { name: "brace" });
  expect(volume(braced)).toBeCloseTo(volume(l) + (20 * 20 * 3) / 2, 3);
});

test("a rib that meets nothing, or along a closed path, fails with why", () => {
  beginBuild({ lenient: true });
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 20] }) }), distance: 10 }, { name: "plate" });
  const away = sketch({ plane: plane("XY", 50), profile: polyline({ a: [0, 0], b: [10, 0] }) }, { name: "away" });
  rib({ body: plate, path: away.path("polyline"), thickness: 2 }, { name: "nothing" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "path: the rib meets plate neither way across the sketch" });
  const loop = sketch({ plane: plane("XZ", -10), profile: rect({ from: [5, 12], to: [10, 15] }) }, { name: "loop" });
  rib({ body: plate, path: loop.path("polygon"), thickness: 2 }, { name: "closed" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "path: a rib goes along an open path" });
});
