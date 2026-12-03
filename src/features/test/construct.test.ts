/** Construction geometry (research/26): planes and axes as features, which sketches, mirrors and patterns take as origin planes and axes. */
import { beforeAll, expect, test } from "vitest";
import { anglePlane, axis, circularPattern, edge, extrude, mirror, offsetPlane, plane, planesAxis, pointsAxis, pointsPlane, rect, revolve, sketch, type Body } from "../src/index.ts";
import { describe } from "../src/geom.ts";
import { beginBuild, currentTrace, datumOutline, pick } from "../src/runtime.ts";
import { oc } from "../src/oc.ts";
import { loadOC } from "./oc.ts";

beforeAll(loadOC);

const volume = (b: Body) => {
  const o = oc();
  const g = new o.GProp_GProps();
  o.BRepGProp.VolumeProperties(b.topo.shape, g, false, false, false);
  return g.Mass();
};
const round = (v: readonly number[]) => v.map((x) => Math.round(x * 1e6) / 1e6 + 0);
const plate = () => extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 20] }) }, { name: "sketch1" }), distance: 10 }, { name: "plate" });

test("an offset plane follows the face it is offset from, and a sketch on it lies there", () => {
  const build = (height: number) => {
    beginBuild({ lenient: false });
    const p = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 20] }) }), distance: height }, { name: "plate" });
    const above = offsetPlane({ plane: p.end, planeBody: p, distance: 5 }, { name: "above" });
    const lid = extrude({ sketch: sketch({ plane: above, profile: rect({ from: [0, 0], to: [10, 10] }) }), distance: 2 }, { name: "lid" });
    expect(currentTrace().find((t) => t.name === "above")).toMatchObject({ status: "ok", datum: { kind: "plane", normal: [0, 0, 1] }, results: [] });
    return Math.min(...lid.topo.faces.map((f) => describe(f, "face").bboxMin[2]));
  };
  expect(build(10)).toBeCloseTo(15, 6);
  expect(build(20)).toBeCloseTo(25, 6);
});

test("a plane at an angle turns about an edge from a face; three points make a plane; it is drawn as a square", () => {
  beginBuild({ lenient: false });
  const p = plate();
  // About the top front edge, along x, from the top: 90° turns it to face the front, -y.
  const front = anglePlane({ axis: edge(p.end, p.side["front"]!), axisBody: p, plane: p.end, planeBody: p, angle: 90 }, { name: "front" })
  expect(round(front.normal)).toEqual([0, -1, 0]);
  expect(round(front.xDir.map(Math.abs))).toEqual([1, 0, 0]);
  const tilted = pointsPlane({ a: [0, 0, 0], b: [10, 0, 0], c: [0, 10, 10] }, { name: "tilted" })
  expect(round(tilted.normal)).toEqual(round([0, -Math.SQRT1_2, Math.SQRT1_2]));
  // Drawn as a square 10 wide in its plane, round its origin.
  const [square] = datumOutline(currentTrace().at(-1)!.datum!, 10);
  expect(square!.closed).toBe(true);
  expect(square!.points.map((q) => +(q[1] * -Math.SQRT1_2 + q[2] * Math.SQRT1_2).toFixed(9) + 0)).toEqual([0, 0, 0, 0]);
  expect(square!.points.map((q) => +Math.hypot(...q).toFixed(6))).toEqual(Array(4).fill(+Math.hypot(5, 5).toFixed(6)));
});

test("an axis through two points or where two planes meet turns a revolution and a pattern", () => {
  beginBuild({ lenient: false });
  const up = pointsAxis({ a: [50, 0, 0], b: [50, 0, 10] }, { name: "up" });
  const p = plate();
  // The plate's right face, x = 40, and the XZ plane meet in a vertical line at x = 40, y = 0.
  const corner = planesAxis({ plane: p.side["right"]!, planeBody: p, plane2: plane("XZ") }, { name: "corner" })
  expect(round(corner.origin)).toEqual([40, 0, 0]);
  expect(round(corner.dir.map(Math.abs))).toEqual([0, 0, 1]);
  const ring = circularPattern({ body: p, axis: up, count: 2 }, { name: "ring" });
  expect(volume(ring)).toBeCloseTo(2 * 8000, 4);
  const s = sketch({ plane: plane("XZ"), profile: rect({ from: [60, 0], to: [70, 10] }) }, { name: "s" });
  expect(volume(revolve({ sketch: s, axis: up }, { name: "tube" }))).toBeCloseTo(Math.PI * (400 - 100) * 10, 4);
  expect(volume(mirror({ body: extrude({ sketch: s, distance: 5 }, { name: "block" }), plane: offsetPlane({ plane: plane("YZ"), distance: 80 }, { name: "far" }) }, { name: "mirrored" }))).toBeCloseTo(2 * 500, 4);
  expect(currentTrace().every((t) => t.status === "ok")).toBe(true);
});

test("a construction feature that fails is broken, and so is what uses it", () => {
  beginBuild({ lenient: true });
  const line = pointsPlane({ a: [0, 0, 0], b: [1, 1, 1], c: [2, 2, 2] }, { name: "line" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "a, b, c: the points lie on one line, so no one plane goes through them" });
  sketch({ plane: line, profile: rect({ from: [0, 0], to: [1, 1] }) }, { name: "onLine" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "plane: line is broken: a, b, c: the points lie on one line, so no one plane goes through them" });
  planesAxis({ plane: plane("XY"), plane2: plane("XY", 5) }, { name: "parallel" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "plane2: the planes are parallel, so they don't meet" });
  const p = plate();
  anglePlane({ axis: axis("Z"), plane: p.end, planeBody: p, angle: 30 }, { name: "across" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "axis: the axis crosses the plane; it has to run along it" });
  // The face it was made from is named in a pick.
  expect(String(pick(p, "face", 0))).toMatch(/^ref\.plate\./);
});
