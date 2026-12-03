/** revolve: a sketch's profile turned about an axis, its faces named as an extrusion's. */
import { beforeAll, expect, test } from "vitest";
import { axis, circle, edge, extrude, fillet, plane, polygon, rect, revolve, sketch, type Body } from "../src/index.ts";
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
const names = (b: Body) => b.topo.faces.map((_, i) => String(pick(b, "face", i))).sort();
/** A rectangle on XZ, x from `x0` to `x1`, z from 0 to 10: XZ's sketch y is world z. */
const ring = (x0: number, x1: number) => sketch({ plane: plane("XZ"), profile: rect({ from: [x0, 0], to: [x1, 10] }) }, { name: "sketch1" });

test("a profile that touches the axis turns into a cylinder, all of whose faces are named, also the discs OCCT doesn't report", () => {
  beginBuild({ lenient: false });
  const cylinder = revolve({ sketch: ring(0, 20), axis: axis("Z") }, { name: "cylinder" });
  expect(volume(cylinder)).toBeCloseTo(Math.PI * 400 * 10, 4);
  // The rectangle's front lies on z = 0, its back on z = 10, its right on x = 20; its left on the axis makes no face.
  expect(names(cylinder)).toEqual(["ref.cylinder.side.back", "ref.cylinder.side.front", "ref.cylinder.side.right"]);
  const front = cylinder.topo.faces.findIndex((_, i) => String(pick(cylinder, "face", i)) === "ref.cylinder.side.front");
  expect(describe(cylinder.topo.faces[front]!, "face").centroid.map((x) => Math.round(x * 1e6) / 1e6 + 0)).toEqual([0, 0, 0]);
});

test("a profile away from the axis turns into a ring; part of the way round, it has caps", () => {
  beginBuild({ lenient: false });
  const tube = revolve({ sketch: ring(5, 20), axis: axis("Z") }, { name: "tube" });
  expect(volume(tube)).toBeCloseTo(Math.PI * (400 - 25) * 10, 4);
  expect(names(tube)).toEqual(["ref.tube.side.back", "ref.tube.side.front", "ref.tube.side.left", "ref.tube.side.right"]);
  const quarter = revolve({ sketch: ring(5, 20), axis: axis("Z"), angle: 90 }, { name: "quarter" });
  expect(volume(quarter)).toBeCloseTo((Math.PI * (400 - 25) * 10) / 4, 4);
  expect(names(quarter)).toEqual(["ref.quarter.end", "ref.quarter.side.back", "ref.quarter.side.front", "ref.quarter.side.left", "ref.quarter.side.right", "ref.quarter.start"]);
  // Counterclockwise about +Z: from the profile on +X towards +Y.
  const end = quarter.topo.faces.findIndex((_, i) => String(pick(quarter, "face", i)) === "ref.quarter.end");
  expect(describe(quarter.topo.faces[end]!, "face").centroid[1]).toBeGreaterThan(5);
});

test("two directions and symmetric turn as an extrusion's sides go", () => {
  beginBuild({ lenient: false });
  const both = revolve({ sketch: ring(5, 20), axis: axis("Z"), angle: 90, direction: "two", angle2: 45 }, { name: "both" });
  expect(volume(both)).toBeCloseTo((Math.PI * (400 - 25) * 10 * 135) / 360, 4);
  const start = both.topo.faces.findIndex((_, i) => String(pick(both, "face", i)) === "ref.both.start");
  expect(describe(both.topo.faces[start]!, "face").centroid[1]).toBeLessThan(-5);
  const symmetric = revolve({ sketch: ring(5, 20), axis: axis("Z"), angle: 30, direction: "symmetric" }, { name: "symmetric" });
  expect(volume(symmetric)).toBeCloseTo((Math.PI * (400 - 25) * 10) / 6, 4);
  // All the way round in two parts has no caps.
  expect(names(revolve({ sketch: ring(5, 20), axis: axis("Z"), angle: 180, direction: "symmetric" }, { name: "round" }))).not.toContain("ref.round.start");
});

test("a sketch's straight line is an axis, from its start to its end", () => {
  beginBuild({ lenient: false });
  // A triangle whose side "axis" lies on x = 0, from z = 10 down to z = 0.
  const s = sketch({ plane: plane("XZ"), profile: polygon({ axis: [0, 10], bottom: [0, 0], slope: [10, 0] }) }, { name: "sketch1" });
  const cone = revolve({ sketch: s, axis: s.line("axis") }, { name: "cone" });
  expect(volume(cone)).toBeCloseTo((Math.PI * 100 * 10) / 3, 4);
  expect(names(cone)).toEqual(["ref.cone.side.bottom", "ref.cone.side.slope"]);
  // Part of the way round, a line running down turns the other way than +Z.
  const part = revolve({ sketch: s, axis: s.line("axis"), angle: 90 }, { name: "part" });
  const end = part.topo.faces.findIndex((_, i) => String(pick(part, "face", i)) === "ref.part.end");
  expect(describe(part.topo.faces[end]!, "face").centroid[1]).toBeLessThan(0);
});

test("an edge of a body is an axis, and a revolution joins or cuts a target", () => {
  beginBuild({ lenient: false });
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 20] }) }), distance: 10 }, { name: "plate" });
  // A strip under the plate's front top edge, in its plane, turned about that edge into the plate: a quarter cylinder cut away.
  const s = sketch({ plane: plane("XZ"), profile: rect({ from: [10, 6], to: [30, 10] }) }, { name: "sketch2" });
  const groove = revolve({ sketch: s, axis: edge(plate.end, plate.side["front"]!), axisBody: plate, angle: 90, operation: "cut", target: plate }, { name: "groove" });
  expect(currentTrace().at(-1)).toMatchObject({ name: "groove", status: "ok" });
  expect(volume(groove)).toBeCloseTo(volume(plate) - (Math.PI * 16 * 20) / 4, 4);
  expect(currentTrace().at(-1)!.inputs).toEqual([plate]);
  // A circular edge's axis: a peg turned about the axis of a bore's rim.
  const disc = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [20, 10], radius: 3 }) }), distance: 2 }, { name: "disc" });
  const rim = revolve({ sketch: sketch({ plane: plane("XZ", -10), profile: rect({ from: [24, 2], to: [26, 4] }) }), axis: edge(disc.end, disc.side["c"]!), axisBody: disc }, { name: "rim" });
  expect(volume(rim)).toBeCloseTo(2 * Math.PI * 5 * 4, 4);
});

test("a profile on both sides of the axis, an angle beyond a turn, and a missing axis fail with why", () => {
  beginBuild({ lenient: true });
  revolve({ sketch: ring(-5, 20), axis: axis("Z") }, { name: "across" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "axis: the profile lies on both sides of the axis" });
  revolve({ sketch: ring(5, 20), axis: axis("Y") }, { name: "perpendicular" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "axis: the axis is perpendicular to the sketch, which would turn in its own plane" });
  revolve({ sketch: ring(5, 20), axis: axis("Z"), angle: 400 }, { name: "beyond" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "angle: a revolution goes at most all the way round, 360°, not 400°" });
  revolve({ sketch: ring(5, 20) } as never, { name: "none" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "axis: select an axis" });
  const s = ring(5, 20);
  revolve({ sketch: s, axis: s.line("diagonal") }, { name: "unknown" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: 'axis: sketch1 has no straight segment "diagonal"; its straight segments are front, right, back, left' });
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 20] }) }), distance: 10 }, { name: "plate" });
  revolve({ sketch: s, axis: plate.end, axisBody: plate }, { name: "flat" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "axis: a planar face has no axis; select a straight or circular edge or a cylindrical face" });
});

test("the revolved body's edges are named, so that a fillet on it holds when the profile changes", () => {
  const build = (outer: number) => {
    beginBuild({ lenient: false });
    const tube = revolve({ sketch: ring(5, outer), axis: axis("Z") }, { name: "tube" });
    return fillet({ body: tube, edges: [edge(tube.side["back"]!, tube.side["right"]!)], radius: 1 }, { name: "fillet1" });
  };
  expect(volume(build(20))).toBeLessThan(Math.PI * (400 - 25) * 10);
  expect(volume(build(30))).toBeLessThan(Math.PI * (900 - 25) * 10);
  expect(currentTrace().every((t) => t.status === "ok")).toBe(true);
});
