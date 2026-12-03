/** sweep and loft (research/26, "One sweep family"): profiles along a path and through sections, named as an extrusion's. */
import { beforeAll, expect, test } from "vitest";
import { circle, edge, extrude, loft, offsetPlane, plane, polyline, rect, sketch, svg, sweep, type Body } from "../src/index.ts";
import { describe } from "../src/geom.ts";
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
const names = (b: Body) => b.topo.faces.map((_, i) => String(pick(b, "face", i))).sort();

test("a sweep along a sketch's straight path is an extrusion along it; its faces are named as one's", () => {
  beginBuild({ lenient: false });
  const profile = sketch({ plane: plane("XY"), profile: rect({ from: [-2, -1], to: [2, 1] }) }, { name: "profile" });
  // Up z, on XZ, whose sketch y is world z.
  const route = sketch({ plane: plane("XZ"), profile: polyline({ up: [0, 0], top: [0, 15] }) }, { name: "route" });
  const bar = sweep({ sketch: profile, path: route.path("polyline") }, { name: "bar" });
  expect(isValid(bar.topo.shape)).toBe(true);
  expect(volume(bar)).toBeCloseTo(8 * 15, 6);
  expect(names(bar)).toEqual(["ref.bar.end", "ref.bar.side.back", "ref.bar.side.front", "ref.bar.side.left", "ref.bar.side.right", "ref.bar.start"]);
  const end = bar.topo.faces.findIndex((_, i) => String(pick(bar, "face", i)) === "ref.bar.end");
  expect(describe(bar.topo.faces[end]!, "face").centroid[2]).toBeCloseTo(15, 6);
});

test("a sweep along a curved path of an SVG bends the profile with it", () => {
  beginBuild({ lenient: false });
  const profile = sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 1 }) }, { name: "profile" });
  // A quarter circle of radius 10 from the origin up and over, on XZ: an SVG's y is the sketch's.
  const route = sketch({ plane: plane("XZ"), profile: svg('<svg xmlns="http://www.w3.org/2000/svg"><path id="bend" d="M 0 0 A 10 10 0 0 0 -10 -10" fill="none"/></svg>', { scale: 1, center: [-5, 5] }) }, { name: "route" });
  const pipe = sweep({ sketch: profile, path: route.path("bend") }, { name: "pipe" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
  expect(volume(pipe)).toBeCloseTo(Math.PI * 1 * ((Math.PI * 10) / 2), 2);
  expect(names(pipe)).toEqual(["ref.pipe.end", "ref.pipe.side.c", "ref.pipe.start"]);
});

test("a sweep along a body's edges, and one that cuts", () => {
  beginBuild({ lenient: false });
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 20] }) }), distance: 10 }, { name: "plate" });
  // A round groove along the plate's top front edge, its profile a circle on the plate's left face, round the edge's start.
  const profile = sketch({ plane: plane("YZ"), profile: circle({ center: [0, 10], radius: 2 }) }, { name: "profile" });
  const groove = sweep({ sketch: profile, path: [edge(plate.end, plate.side["front"]!)], pathBody: plate, operation: "cut", target: plate }, { name: "groove" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok", inputs: [plate] });
  expect(volume(groove)).toBeCloseTo(40 * 20 * 10 - (Math.PI * 4 * 40) / 4, 3);
});

test("a loft goes through one profile of each sketch; ruled, straight from one to the next", () => {
  beginBuild({ lenient: false });
  const bottom = sketch({ plane: plane("XY"), profile: rect({ from: [-5, -5], to: [5, 5] }) }, { name: "bottom" });
  const top = sketch({ plane: plane("XY", 10), profile: rect({ from: [-2, -2], to: [2, 2] }) }, { name: "top" });
  const frustum = loft({ sections: [bottom, top], ruled: true }, { name: "frustum" });
  expect(isValid(frustum.topo.shape)).toBe(true);
  // A frustum of a square pyramid: h/3 (A + B + √(AB)).
  expect(volume(frustum)).toBeCloseTo((10 / 3) * (100 + 16 + 40), 4);
  expect(names(frustum)).toEqual(["ref.frustum.end", "ref.frustum.side.back", "ref.frustum.side.front", "ref.frustum.side.left", "ref.frustum.side.right", "ref.frustum.start"]);
  // Through a construction plane, a circle into a square, smooth.
  const above = offsetPlane({ plane: plane("XY"), distance: 20 }, { name: "above" });
  const round = sketch({ plane: above, profile: circle({ center: [0, 0], radius: 3 }) }, { name: "round" });
  const vase = loft({ sections: [bottom, top, round] }, { name: "vase" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
  expect(isValid(vase.topo.shape)).toBe(true);
  expect(names(vase)).toContain("ref.vase.start");
  expect(names(vase)).toContain("ref.vase.end");
});

test("a loft or sweep with too little to go on fails with why", () => {
  beginBuild({ lenient: true });
  const one = sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [1, 1] }) }, { name: "one" });
  loft({ sections: [one] }, { name: "single" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "sections: select at least two sketches to loft through" });
  const two = sketch({ plane: plane("XY", 5), profile: svg('<svg xmlns="http://www.w3.org/2000/svg"><rect id="a" width="2" height="2"/><rect id="b" x="5" width="2" height="2"/></svg>') }, { name: "two" });
  loft({ sections: [one, two] }, { name: "several" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "sections[1]: two has 2 profiles; a loft goes through one of each sketch" });
  sweep({ sketch: one, path: one.path("route") }, { name: "nowhere" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: 'path: one has no path "route"; its paths are polygon' });
  sweep({ sketch: one, path: [] }, { name: "empty" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "path: select a path" });
});
