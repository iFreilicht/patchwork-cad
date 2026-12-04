/** Offsets (research/26, "Offsets"): shell and draft. */
import { beforeAll, expect, test } from "vitest";
import { circle, draft, edge, extrude, fillet, offsetFace, plane, rect, shell, sketch, type Body } from "../src/index.ts";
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
/** A 20 × 10 × 10 box. */
const box = () => extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [20, 10] }) }, { name: "sketch1" }), distance: 10 }, { name: "box" });
const faceNamed = (b: Body, n: string) => b.topo.faces[b.topo.faces.findIndex((_, i) => String(pick(b, "face", i)) === n)]!;

test("a shell opened at the top leaves walls of its thickness; each inner wall is named as the offset of the face it lies under", () => {
  beginBuild({ lenient: false });
  const b = box();
  const cup = shell({ body: b, faces: [b.end], thickness: 1 }, { name: "cup" });
  expect(isValid(cup.topo.shape)).toBe(true);
  expect(volume(cup)).toBeCloseTo(2000 - 18 * 8 * 9, 4);
  expect(names(cup)).toEqual([
    "ref.box.end",
    "ref.box.side.back",
    "ref.box.side.front",
    "ref.box.side.left",
    "ref.box.side.right",
    "ref.box.start",
    "ref.cup.offset(ref.box.side.back)",
    "ref.cup.offset(ref.box.side.front)",
    "ref.cup.offset(ref.box.side.left)",
    "ref.cup.offset(ref.box.side.right)",
    "ref.cup.offset(ref.box.start)",
  ]);
  // The inner floor lies a wall's thickness above the bottom.
  expect(describe(faceNamed(cup, "ref.cup.offset(ref.box.start)"), "face").centroid[2]).toBeCloseTo(1, 6);
  // An inner edge, between two offsets, takes a fillet.
  const rounded = fillet({ body: cup, edges: [edge(cup.offset(b.start), cup.offset(b.side["front"]!))], radius: 0.5 }, { name: "rounded" });
  expect(currentTrace().at(-1)).toMatchObject({ name: "rounded", status: "ok" });
  expect(volume(rounded)).toBeGreaterThan(volume(cup));
});

test("outside, the walls grow around the body; without open faces, the body is a closed hollow", () => {
  beginBuild({ lenient: false });
  const b = box();
  const around = shell({ body: b, faces: [b.end], thickness: 1, direction: "outside" }, { name: "around" });
  expect(volume(around)).toBeCloseTo(22 * 12 * 11 - 2000, 4);
  const closed = shell({ body: box(), thickness: 1 }, { name: "closed" });
  expect(volume(closed)).toBeCloseTo(2000 - 18 * 8 * 8, 4);
  expect(names(closed)).toContain("ref.closed.offset(ref.box.end)");
});

test("a shell thicker than the body allows, or of no thickness, fails with why", () => {
  beginBuild({ lenient: true });
  const b = box();
  shell({ body: b, faces: [b.end], thickness: 0 }, { name: "none" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "thickness: expected a length greater than 0, got 0" });
  shell({ body: b, faces: [b.end], thickness: 6 }, { name: "thick" });
  expect(currentTrace().at(-1)!.status).toBe("failed");
  expect(currentTrace().at(-1)!.message).toMatch(/OCCT/);
});

test("a draft tilts faces about the plane they meet, narrowing the way the plane faces for a positive angle; the faces keep their names", () => {
  beginBuild({ lenient: false });
  const b = box();
  const drafted = draft({ body: b, faces: [b.side["front"]!, b.side["back"]!], angle: 5, plane: plane("XY") }, { name: "drafted" });
  expect(isValid(drafted.topo.shape)).toBe(true);
  // A trapezoid in YZ, 10 wide at the bottom and 10 - 2·10·tan 5° at the top, 20 long.
  const top = 10 - 2 * 10 * Math.tan((5 * Math.PI) / 180);
  expect(volume(drafted)).toBeCloseTo(((10 + top) / 2) * 10 * 20, 3);
  expect(names(drafted)).toEqual(["ref.box.end", "ref.box.side.back", "ref.box.side.front", "ref.box.side.left", "ref.box.side.right", "ref.box.start"]);
  // A negative angle widens.
  expect(volume(draft({ body: box(), faces: [b.side["left"]!], angle: -10, plane: plane("XY") }, { name: "wider" }))).toBeGreaterThan(2000);
  // The box's own bottom face is a plane too, which faces down: the box narrows downwards, so it widens upwards.
  const b2 = box();
  expect(volume(draft({ body: b2, faces: [b2.side["left"]!], angle: 10, plane: b2.start, planeBody: b2 }, { name: "pulled" }))).toBeGreaterThan(2000);
  // A cylinder's side becomes a cone.
  const peg = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 5 }) }), distance: 10 }, { name: "peg" });
  const cone = draft({ body: peg, faces: [peg.side["c"]!], angle: 10, plane: plane("XY") }, { name: "cone" });
  expect(cone.topo.faces.map((f) => describe(f, "face").type).sort()).toEqual(["cone", "plane", "plane"]);
});

test("a draft without faces or with an angle of 0 fails with why", () => {
  beginBuild({ lenient: true });
  const b = box();
  draft({ body: b, faces: [], angle: 3, plane: plane("XY") }, { name: "nothing" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "faces: select the faces to tilt" });
  draft({ body: b, faces: [b.side["left"]!], angle: 0, plane: plane("XY") }, { name: "flat" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "angle: expected an angle other than 0, between -89 and 89 degrees, got 0" });
});

test("an offset face moves a planar face out or in, and it and the faces around it keep their names", () => {
  beginBuild({ lenient: false });
  const b = box();
  const taller = offsetFace({ body: b, faces: [b.end], distance: 3 }, { name: "taller" });
  expect(volume(taller)).toBeCloseTo(20 * 10 * 13, 6);
  expect(names(taller)).toEqual(["ref.box.end", "ref.box.side.back", "ref.box.side.front", "ref.box.side.left", "ref.box.side.right", "ref.box.start"]);
  expect(describe(faceNamed(taller, "ref.box.end"), "face").centroid[2]).toBeCloseTo(13, 6);
  const shorter = offsetFace({ body: box(), faces: [b.end, b.side["right"]!], distance: -2 }, { name: "shorter" });
  expect(volume(shorter)).toBeCloseTo(18 * 10 * 8, 6);
  expect(names(shorter)).toEqual(["ref.box.end", "ref.box.side.back", "ref.box.side.front", "ref.box.side.left", "ref.box.side.right", "ref.box.start"]);
  // A face moved keeps references to it: a fillet on its edge.
  fillet({ body: taller, edges: [edge(b.end, b.side["front"]!)], radius: 1 }, { name: "rounded" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
});

test("an offset of a curved face, or by nothing, fails with why", () => {
  beginBuild({ lenient: true });
  const peg = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 5 }) }), distance: 10 }, { name: "peg" });
  offsetFace({ body: peg, faces: [peg.side["c"]!], distance: 1 }, { name: "round" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "faces: only planar faces can be moved" });
  offsetFace({ body: peg, faces: [peg.end], distance: 0 }, { name: "still" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "distance: expected a finite length other than 0, got 0" });
});
