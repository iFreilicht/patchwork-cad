/** hole: a revolved cut at a point of a planar face, simple, counterbored or countersunk. */
import { beforeAll, expect, test } from "vitest";
import { chamfer, edge, extrude, hole, plane, rect, sketch, type Body } from "../src/index.ts";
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
const names = (b: Body) => b.topo.faces.map((_, i) => String(pick(b, "face", i)));
/** A 40 × 40 × 20 block, its top at z = 20; a sketch on the top has the world's x and y. */
const block = () => extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 40] }) }), distance: 20 }, { name: "block" });
const full = 40 * 40 * 20;

test("a simple hole goes its depth into the face, with a drill point, at a point of the face's frame", () => {
  beginBuild({ lenient: false });
  const b = block();
  const h = hole({ body: b, face: b.end, center: [10, 30], diameter: 6, depth: 8 }, { name: "hole1" });
  expect(isValid(h.topo.shape)).toBe(true);
  const cone = (Math.PI * 9 * (3 / Math.tan((118 * Math.PI) / 360))) / 3;
  expect(volume(h)).toBeCloseTo(full - Math.PI * 9 * 8 - cone, 4);
  expect(names(h)).toContain("ref.hole1.side.wall");
  expect(names(h)).toContain("ref.hole1.side.tip");
  const wall = h.topo.faces[names(h).indexOf("ref.hole1.side.wall")]!;
  const info = describe(wall, "face");
  expect(info.type).toBe("cylinder");
  expect(info.radius).toBeCloseTo(3, 9);
  expect([info.centroid[0], info.centroid[1], info.centroid[2]].map((x) => Math.round(x * 1e6) / 1e6)).toEqual([10, 30, 16]);
  // Its rim takes a chamfer, named by the hole and the face.
  chamfer({ body: h, edges: [edge(h.side["wall"]!, b.end)], distance: 0.5 }, { name: "chamfer1" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
});

test("a hole through goes all the way; a flat one has a bottom", () => {
  beginBuild({ lenient: false });
  const b = block();
  expect(volume(hole({ body: b, face: b.end, center: [20, 20], diameter: 4, extent: "through" }, { name: "through" }))).toBeCloseTo(full - Math.PI * 4 * 20, 4);
  const flat = hole({ body: block(), face: b.end, center: [20, 20], diameter: 4, depth: 5, tip: 180 }, { name: "flat" });
  expect(volume(flat)).toBeCloseTo(full - Math.PI * 4 * 5, 4);
  expect(names(flat)).toContain("ref.flat.side.bottom");
});

test("a counterbore and a countersink widen the hole's top", () => {
  beginBuild({ lenient: false });
  const b = block();
  const bored = hole({ body: b, face: b.end, center: [20, 20], diameter: 4, extent: "through", kind: "counterbore", boreDiameter: 8, boreDepth: 3 }, { name: "bored" });
  expect(volume(bored)).toBeCloseTo(full - Math.PI * 4 * 17 - Math.PI * 16 * 3, 4);
  expect(names(bored)).toEqual(expect.arrayContaining(["ref.bored.side.bore", "ref.bored.side.floor", "ref.bored.side.wall"]));
  const sunk = hole({ body: block(), face: b.end, center: [20, 20], diameter: 4, extent: "through", kind: "countersink", sinkDiameter: 8 }, { name: "sunk" });
  // A 90° countersink from r = 4 down to r = 2 is 2 deep: a frustum on top of the bore.
  const frustum = ((Math.PI * 2) / 3) * (16 + 4 + 8);
  expect(volume(sunk)).toBeCloseTo(full - Math.PI * 4 * 18 - frustum, 4);
  expect(names(sunk)).toContain("ref.sunk.side.sink");
});

test("holes that don't fit fail with why", () => {
  beginBuild({ lenient: true });
  const b = block();
  hole({ body: b, face: b.end, diameter: 4, kind: "counterbore", boreDiameter: 3 }, { name: "narrow" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "boreDiameter: expected more than the diameter, 4, got 3" });
  hole({ body: b, face: b.end, diameter: 0 }, { name: "none" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "diameter: expected a length greater than 0, got 0" });
  hole({ body: b, face: b.side["front"]!.piece("block", 9), diameter: 4 }, { name: "gone" });
  expect(currentTrace().at(-1)!.status).toBe("broken");
});
