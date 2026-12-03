/** Primitives: a box, a cylinder, a sphere and a torus, each a sketch and a sweep in one feature. */
import { beforeAll, expect, test } from "vitest";
import { box, cylinder, edge, fillet, plane, sphere, torus } from "../src/index.ts";
import { beginBuild, currentTrace, pick } from "../src/runtime.ts";
import { oc } from "../src/oc.ts";
import type { Body } from "../src/index.ts";
import { loadOC } from "./oc.ts";

beforeAll(loadOC);

const volume = (b: Body) => {
  const o = oc();
  const g = new o.GProp_GProps();
  o.BRepGProp.VolumeProperties(b.topo.shape, g, false, false, false);
  return g.Mass();
};
const names = (b: Body) => b.topo.faces.map((_, i) => String(pick(b, "face", i))).sort();

test("a box and a cylinder are named as extrusions of a rectangle and a circle; they join, cut and intersect", () => {
  beginBuild({ lenient: false });
  const b = box({ width: 20, depth: 10, height: 5 }, { name: "box1" });
  expect(volume(b)).toBeCloseTo(1000, 6);
  expect(names(b)).toEqual(["ref.box1.end", "ref.box1.side.back", "ref.box1.side.front", "ref.box1.side.left", "ref.box1.side.right", "ref.box1.start"]);
  fillet({ body: b, edges: [edge(b.end, b.side["front"]!)], radius: 1 }, { name: "fillet1" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
  const bore = cylinder({ plane: plane("XY", -1), radius: 2, height: 10, operation: "cut", target: b }, { name: "bore" });
  expect(volume(bore)).toBeCloseTo(1000 - Math.PI * 4 * 5, 6);
  expect(names(bore)).toContain("ref.bore.side.wall");
  // On a face of the box, off its middle.
  const peg = cylinder({ plane: b.end, planeBody: b, center: [5, 0], radius: 1, height: 3, operation: "join", target: b }, { name: "peg" });
  expect(volume(peg)).toBeCloseTo(1000 + Math.PI * 3, 6);
});

test("a sphere and a torus are one face each", () => {
  beginBuild({ lenient: false });
  const s = sphere({ center: [0, 0, 10], radius: 3 }, { name: "ball" });
  expect(volume(s)).toBeCloseTo((4 / 3) * Math.PI * 27, 4);
  expect(names(s)).toEqual(["ref.ball.side.surface"]);
  const t = torus({ radius: 10, tube: 2 }, { name: "ring" });
  expect(volume(t)).toBeCloseTo(2 * Math.PI * Math.PI * 10 * 4, 4);
  expect(names(t)).toEqual(["ref.ring.side.surface"]);
});

test("primitives of no size, or a torus thicker than its radius, fail with why", () => {
  beginBuild({ lenient: true });
  box({ width: 0, depth: 1, height: 1 }, { name: "flat" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "width: expected a length greater than 0, got 0" });
  torus({ radius: 2, tube: 3 }, { name: "fat" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "tube: expected less than the radius, 2, got 3" });
});
