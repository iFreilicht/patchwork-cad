/** split: a body cut in two by a plane, its faces' pieces keeping their names in each part (research/24-piece-names.md). */
import { beforeAll, expect, test } from "vitest";
import { circle, edge, extrude, fillet, offsetPlane, plane, polygon, rect, sketch, split, type Body } from "../src/index.ts";
import { beginBuild, currentTrace, pick } from "../src/runtime.ts";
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
const names = (b: Body) => b.topo.faces.map((_, i) => String(pick(b, "face", i))).sort();
const plate = () => extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 20] }) }), distance: 10 }, { name: "plate" });

test("a split cuts a body in two along a plane: above it, where its normal points, and below; the faces keep their names", () => {
  beginBuild({ lenient: false });
  const p = plate();
  const { above, below } = split({ body: p, plane: plane("XY", 4) }, { name: "split1", destructured: { above: "above", below: "below" } });
  expect(volume(above)).toBeCloseTo(40 * 20 * 6, 6);
  expect(volume(below)).toBeCloseTo(40 * 20 * 4, 6);
  expect([above.name, below.name]).toEqual(["above", "below"]);
  expect(isValid(above.topo.shape) && isValid(below.topo.shape)).toBe(true);
  // A face cut in two is one in each part, by its own name.
  expect(names(above)).toEqual(["ref.plate.end", "ref.plate.side.back", "ref.plate.side.front", "ref.plate.side.left", "ref.plate.side.right", "ref.split1.cut"]);
  expect(names(below)).toEqual(["ref.plate.side.back", "ref.plate.side.front", "ref.plate.side.left", "ref.plate.side.right", "ref.plate.start", "ref.split1.cut"]);
  const entry = currentTrace().at(-1)!;
  expect(entry).toMatchObject({ type: "split", status: "ok", names: ["above", "below"] });
  expect(entry.after).toEqual([above, below]);
  // Each part takes features on its own.
  fillet({ body: above, edges: [edge(p.end, p.side["front"]!)], radius: 1 }, { name: "fillet1" });
  fillet({ body: below, edges: [edge(p.side["front"]!, p.side["right"]!)], radius: 1 }, { name: "fillet2" });
  expect(currentTrace().slice(-2).map((t) => t.status)).toEqual(["ok", "ok"]);
});

test("a part may be several solids; a face of the body and a construction plane split too", () => {
  beginBuild({ lenient: true });
  // A U: a cut across its arms leaves the two arm tops above.
  const u = extrude({ sketch: sketch({ plane: plane("XY"), profile: polygon({ a: [0, 0], b: [30, 0], c: [30, 20], d: [20, 20], e: [20, 10], f: [10, 10], g: [10, 20], h: [0, 20] }) }), distance: 5 }, { name: "u" });
  const { above } = split({ body: u, plane: offsetPlane({ plane: plane("XZ"), distance: -15 }, { name: "across" }) }, { name: "split1", destructured: { above: "above" } });
  // XZ faces -y, so -15 along its normal is y = 15, and above it is towards -y: the base and the arms' roots.
  expect(subShapes(above.topo.shape, "solid")).toHaveLength(1);
  const { below } = split({ body: u, plane: plane("XZ", -15) }, { name: "split2", destructured: { below: "arms" } });
  expect(below.name).toBe("arms");
  expect(subShapes(below.topo.shape, "solid")).toHaveLength(2);
  expect(volume(below)).toBeCloseTo(2 * 10 * 5 * 5, 6);
  const p = plate();
  // Its right face's plane only touches it.
  const halves = split({ body: p, plane: p.side["right"]!, planeBody: p }, { name: "split3" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "plane: the face doesn't cut plate; it lies all below it" });
  // Failed, the body is above, so that what uses it goes on.
  expect(halves.above).toBe(p);
  expect(halves.below.topo.faces).toHaveLength(0);
});

test("parts declared with keys a split doesn't make fail it", () => {
  beginBuild({ lenient: true });
  split({ body: plate(), plane: plane("XY", 4) }, { name: "split1", destructured: { top: "top" } });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "top isn't one of its outputs, which are above, below" });
});

test("a split by a curved face cuts along its surface beyond its edges; above is where the face faces", () => {
  beginBuild({ lenient: false });
  const p = plate();
  // A shaft whose round face, extended, cuts the plate: inside it is below, outside above.
  const shaft = extrude({ sketch: sketch({ plane: plane("XY", 20), profile: circle({ center: [20, 10], radius: 5 }) }), distance: 5 }, { name: "shaft" });
  const { above, below } = split({ body: p, plane: shaft.side["c"]!, planeBody: shaft }, { name: "split1", destructured: { above: "above", below: "below" } });
  expect(volume(below)).toBeCloseTo(Math.PI * 25 * 10, 4);
  expect(volume(above)).toBeCloseTo(8000 - Math.PI * 25 * 10, 4);
  expect(names(below)).toEqual(["ref.plate.end", "ref.plate.start", "ref.split1.cut"]);
});

test("a split by a body: outside it above, inside below; the faces it cuts along are the tool's, through the split", () => {
  beginBuild({ lenient: false });
  const p = plate();
  const cutter = extrude({ sketch: sketch({ plane: plane("XY", -5), profile: rect({ from: [10, 5], to: [20, 15] }) }), distance: 30 }, { name: "cutter" });
  const { above: outside, below: inside } = split({ body: p, tool: cutter }, { name: "split1", destructured: { above: "outside", below: "inside" } });
  expect(volume(inside)).toBeCloseTo(10 * 10 * 10, 4);
  expect(volume(outside)).toBeCloseTo(8000 - 1000, 4);
  expect(names(inside)).toEqual(expect.arrayContaining(["ref.split1.cutter.side.front", "ref.plate.end"]));
  // The cutter stays a body of its own.
  expect(currentTrace().at(-1)!.after).toContain(cutter);
});

test("a split by both a plane and a body fails with why", () => {
  beginBuild({ lenient: true });
  const p = plate();
  split({ body: p, plane: plane("XY", 4), tool: p }, { name: "both" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "plane, tool: split by a plane or a face, or by a body, one of them" });
});
