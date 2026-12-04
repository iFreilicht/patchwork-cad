/** emboss: a profile projected onto a face, raised from it or sunk into it, following the face. */
import { beforeAll, expect, test } from "vitest";
import { circle, emboss, extrude, plane, rect, sketch, type Body } from "../src/index.ts";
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

test("on a flat face, an emboss is a raised profile and a deboss a sunk one, on that face only", () => {
  beginBuild({ lenient: false });
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 20] }) }), distance: 10 }, { name: "plate" });
  const mark = sketch({ plane: plane("XY", 30), profile: rect({ from: [5, 5], to: [15, 10] }) }, { name: "mark" });
  const raised = emboss({ sketch: mark, body: plate, face: plate.end, depth: 1 }, { name: "raised" });
  expect(isValid(raised.topo.shape)).toBe(true);
  // Only on the top, not also under the bottom, which the projection reaches too.
  expect(volume(raised)).toBeCloseTo(8000 + 50, 4);
  expect(names(raised)).toEqual(expect.arrayContaining(["ref.raised.side.front", "ref.raised.offset(ref.plate.end)"]));
  const sunk = emboss({ sketch: mark, body: plate, face: plate.start, depth: 2, operation: "deboss" }, { name: "sunk" });
  expect(volume(sunk)).toBeCloseTo(8000 - 100, 4);
});

test("on a cylinder, the raised profile follows its curve", () => {
  beginBuild({ lenient: false });
  const shaft = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 10 }) }), distance: 30 }, { name: "shaft" });
  // A label on XZ, out in front of the shaft.
  const label = sketch({ plane: plane("XZ", 20), profile: rect({ from: [-3, 10], to: [3, 20] }) }, { name: "label" });
  const raised = emboss({ sketch: label, body: shaft, face: shaft.side["c"]!, depth: 0.5 }, { name: "raised" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
  expect(isValid(raised.topo.shape)).toBe(true);
  // About 6 wide, 10 high and 0.5 thick, a little less round the curve.
  expect(volume(raised) - volume(shaft)).toBeGreaterThan(0.9 * 6 * 10 * 0.5);
  expect(volume(raised) - volume(shaft)).toBeLessThan(1.1 * 6 * 10 * 0.5);
  expect(names(raised).some((n) => n.startsWith("ref.raised.offset(ref.shaft.side.c)"))).toBe(true);
});

test("a profile that misses the face fails with why", () => {
  beginBuild({ lenient: true });
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 20] }) }), distance: 10 }, { name: "plate" });
  const off = sketch({ plane: plane("XY", 30), profile: rect({ from: [50, 5], to: [60, 10] }) }, { name: "off" });
  emboss({ sketch: off, body: plate, face: plate.end, depth: 1 }, { name: "missed" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "face: the profile doesn't reach the face along the sketch's normal" });
});

test("wrapped round a cylinder, a profile keeps its size: its width becomes the way round", () => {
  beginBuild({ lenient: false });
  const shaft = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 10 }) }), distance: 30 }, { name: "shaft" });
  // A label 20 wide on XZ in front of the shaft: wrapped, it goes 20 round, about 115° of the 10 radius.
  const label = sketch({ plane: plane("XZ", 20), profile: rect({ from: [-10, 10], to: [10, 20] }) }, { name: "label" });
  const raised = emboss({ sketch: label, body: shaft, face: shaft.side["c"]!, depth: 0.5, wrap: true }, { name: "raised" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
  expect(isValid(raised.topo.shape)).toBe(true);
  // An annular sector 20 long round the cylinder, 10 high, from r = 10 to 10.5.
  const sector = (20 / 10) * 0.5 * (10.5 * 10.5 - 100) * 10;
  expect(volume(raised) - volume(shaft)).toBeCloseTo(sector, 3);
  expect(names(raised)).toEqual(expect.arrayContaining(["ref.raised.side.front", "ref.raised.side.left", "ref.raised.offset(ref.shaft.side.c)"]));
  const sunk = emboss({ sketch: label, body: shaft, face: shaft.side["c"]!, depth: 0.5, wrap: true, operation: "deboss" }, { name: "sunk" });
  expect(volume(shaft) - volume(sunk)).toBeCloseTo((20 / 10) * 0.5 * (100 - 9.5 * 9.5) * 10, 3);
});

test("wrapping onto a flat face, or across the axis, fails with why", () => {
  beginBuild({ lenient: true });
  const shaft = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 10 }) }), distance: 30 }, { name: "shaft" });
  const label = sketch({ plane: plane("XZ", 20), profile: rect({ from: [-10, 10], to: [10, 20] }) }, { name: "label" });
  emboss({ sketch: label, body: shaft, face: shaft.end, depth: 0.5, wrap: true }, { name: "flat" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "wrap: a profile wraps round a cylindrical face" });
  const across = sketch({ plane: plane("XY", 40), profile: rect({ from: [-5, -5], to: [5, 5] }) }, { name: "across" });
  emboss({ sketch: across, body: shaft, face: shaft.side["c"]!, depth: 0.5, wrap: true }, { name: "across" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "wrap: the sketch has to lie along the cylinder's axis to wrap round it" });
});
