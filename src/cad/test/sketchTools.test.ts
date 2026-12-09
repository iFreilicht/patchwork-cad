/** The sketch tools' geometry (research/28, "Drawing and constraining"): inference while drawing, and seating a new constraint. */
import { expect, test } from "vitest";
import { arc, circleCurve, line, type Drawing, type DrawingConstraint, type Positions } from "@patchwork-cad/features/drawing";
import { alignAt, circleThrough, itemNear, runningOut, snapAt, tangentArc } from "../src/components/editor/inference.ts";
import { seat } from "../src/components/editor/seat.ts";
import type { P2 } from "../src/components/editor/sketchGeometry.ts";

/** A square from the origin, a circle beside it, and an arc going on from its top right corner. */
const D: Drawing = {
  points: { o: [0, 0], a: [10, 0], b: [10, 10], c: [0, 10], m: [30, 5], k: [10, 15], e: [15, 15] },
  curves: { front: line("o", "a"), right: line("a", "b"), back: line("b", "c"), left: line("c", "o"), hole: circleCurve("m", 3), bend: arc("k", "b", "e") },
  constraints: [],
};
const AT: Positions = { points: D.points, radii: { hole: 3 } };

test("a point snaps to a point, then a line's middle, then the origin, then a curve, else stays", () => {
  expect(snapAt(D, AT, [10.3, 9.8], 0.5)).toEqual({ at: [10, 10], point: "b" });
  expect(snapAt(D, AT, [5.2, 0.1], 0.5)).toEqual({ at: [5, 0], midpoint: "front" });
  expect(snapAt({ ...D, points: { ...D.points, o: [1, 1] } }, { ...AT, points: { ...D.points, o: [1, 1] } }, [0.2, -0.2], 0.5)).toMatchObject({ at: [0, 0], origin: true });
  const onCircle = snapAt(D, AT, [33.2, 5.1], 0.5);
  expect(onCircle.on).toBe("hole");
  expect(Math.hypot(onCircle.at[0] - 30, onCircle.at[1] - 5)).toBeCloseTo(3, 12);
  expect(snapAt(D, AT, [20, 20], 0.5)).toEqual({ at: [20, 20] });
  // What is being drawn isn't snapped to.
  expect(snapAt(D, AT, [10.3, 9.8], 0.5, new Set(["b"])).point).toBeUndefined();
});

test("an item under the pointer: a point before a curve; an arc only along its sweep", () => {
  expect(itemNear(D, AT, [9.9, 0.2], 0.5)).toEqual({ kind: "point", id: "a" });
  expect(itemNear(D, AT, [7, 0.2], 0.5)).toEqual({ kind: "curve", id: "front" });
  // The bend runs counterclockwise from b, below its centre, to e, right of it: its upper half isn't it.
  expect(itemNear(D, AT, [10, 20], 0.5)).toBeUndefined();
  expect(itemNear(D, AT, [10 + 5 * Math.cos(-Math.PI / 4), 15 + 5 * Math.sin(-Math.PI / 4)], 0.5)).toEqual({ kind: "curve", id: "bend" });
});

test("a line aligns horizontally or vertically, else square or tangent to what it goes on from", () => {
  expect(alignAt([0, 0], [10, 0.3], 0.5)).toEqual({ at: [10, 0], alignment: "horizontal" });
  expect(alignAt([0, 0], [-0.2, -7], 0.5)).toEqual({ at: [0, -7], alignment: "vertical" });
  expect(alignAt([0, 0], [6, 6], 0.5)).toEqual({ at: [6, 6] });
  // From a line running up and right, square to it.
  const square = alignAt([0, 0], [-4.2, 4], 0.5, { kind: "line", towards: [1, 1] });
  expect(square.alignment).toBe("perpendicular");
  expect(square.at[0] + square.at[1]).toBeCloseTo(0, 12);
  // Out of the bend's end e, which runs up, tangent: straight on, not back.
  const out = runningOut(D, "bend", AT, "e")!;
  expect(out.kind).toBe("arc");
  expect(out.towards[1]).toBeGreaterThan(0);
  expect(alignAt([15, 15], [15.3, 22], 0.5, out).alignment).toBe("vertical");
  expect(alignAt([15, 15], [16, 15 - 7], 0.5, out).alignment).toBeUndefined();
  // Out of the right side's top b, it runs up.
  expect(runningOut(D, "right", AT, "b")).toEqual({ kind: "line", towards: [0, 10] });
  expect(runningOut(D, "right", AT, "o")).toBeUndefined();
});

test("a tangent arc's centre is square to the way it leaves, and it turns towards its end", () => {
  const left = tangentArc([0, 0], [1, 0], [5, 5])!;
  expect(left.ccw).toBe(true);
  expect(left.center[0]).toBeCloseTo(0, 12);
  expect(left.center[1]).toBeCloseTo(5, 12);
  const right = tangentArc([0, 0], [1, 0], [5, -5])!;
  expect(right.ccw).toBe(false);
  expect(right.center[1]).toBeCloseTo(-5, 12);
  expect(tangentArc([0, 0], [1, 0], [5, 0])).toBeUndefined();
  const c = circleThrough([1, 0], [0, 1], [-1, 0])!;
  expect(Math.hypot(...c)).toBeCloseTo(0, 12);
  expect(circleThrough([0, 0], [1, 1], [2, 2])).toBeUndefined();
});

/** Positions after seating `c`, everything movable but `fixed`. */
const seated = (d: Drawing, at: Positions, c: DrawingConstraint, fixed: string[] = []): Positions => {
  const s = seat(d, at, c, (id) => !fixed.includes(id));
  return { points: { ...at.points, ...s.points }, radii: { ...at.radii, ...s.radii } };
};
const dir = (at: Positions, a: string, b: string): P2 => [at.points[b]![0] - at.points[a]![0], at.points[b]![1] - at.points[a]![1]];
const cross = (u: P2, v: P2) => u[0] * v[1] - u[1] * v[0];
const dot = (u: P2, v: P2) => u[0] * v[0] + u[1] * v[1];
const len = (u: P2) => Math.hypot(...u);

test("seating moves the second object to where its constraint holds, turned about its middle, its length kept", () => {
  const d: Drawing = { points: { a: [0, 0], b: [10, 1], c: [0, 5], e: [8, 9] }, curves: { l1: line("a", "b"), l2: line("c", "e") }, constraints: [] };
  const at: Positions = { points: d.points, radii: {} };
  const parallel = seated(d, at, { kind: "parallel", refs: ["l1", "l2"] });
  expect(cross(dir(parallel, "a", "b"), dir(parallel, "c", "e"))).toBeCloseTo(0, 9);
  // Running the way it ran, as long as it was, about the same middle.
  expect(dot(dir(parallel, "a", "b"), dir(parallel, "c", "e"))).toBeGreaterThan(0);
  expect(len(dir(parallel, "c", "e"))).toBeCloseTo(len(dir(at, "c", "e")), 9);
  expect(parallel.points["a"]).toEqual([0, 0]);
  const square = seated(d, at, { kind: "perpendicular", refs: ["l1", "l2"] });
  expect(dot(dir(square, "a", "b"), dir(square, "c", "e"))).toBeCloseTo(0, 9);
  // Where the second can't move, the first does.
  const first = seated(d, at, { kind: "parallel", refs: ["l1", "l2"] }, ["c", "e"]);
  expect(first.points["c"]).toEqual([0, 5]);
  expect(cross(dir(first, "a", "b"), dir(first, "c", "e"))).toBeCloseTo(0, 9);
  const flat = seated(d, at, { kind: "horizontal", refs: ["l1"] });
  expect(flat.points["b"]![1]).toBe(0);
  const equal = seated(d, at, { kind: "equal", refs: ["l1", "l2"] });
  expect(len(dir(equal, "c", "e"))).toBeCloseTo(len(dir(at, "a", "b")), 9);
  const collinear = seated(d, at, { kind: "collinear", refs: ["l1", "l2"] });
  for (const p of ["c", "e"]) expect(cross(dir(at, "a", "b"), dir(collinear, "a", p))).toBeCloseTo(0, 9);
});

test("seating puts a point on its curve or a line's middle, mirrors it, and moves a circle to touch", () => {
  const d: Drawing = { points: { a: [0, 0], b: [10, 0], p: [3, 2], q: [7, -5], m: [5, 6] }, curves: { l: line("a", "b"), hole: circleCurve("m", 2) }, constraints: [] };
  const at: Positions = { points: d.points, radii: { hole: 2 } };
  expect(seated(d, at, { kind: "on", refs: ["p", "l"] }).points["p"]).toEqual([3, 0]);
  const onCircle = seated(d, at, { kind: "on", refs: ["p", "hole"] }).points["p"]!;
  expect(Math.hypot(onCircle[0] - 5, onCircle[1] - 6)).toBeCloseTo(2, 12);
  expect(seated(d, at, { kind: "midpoint", refs: ["p", "l"] }).points["p"]).toEqual([5, 0]);
  expect(seated(d, at, { kind: "symmetric", refs: ["p", "q", "l"] }).points["q"]).toEqual([3, -2]);
  const touching = seated(d, at, { kind: "tangent", refs: ["l", "hole"] });
  expect(touching.points["m"]).toEqual([5, 2]);
  // A fixed point doesn't move: nothing does.
  expect(seat(d, at, { kind: "on", refs: ["p", "l"] }, () => false).points).toEqual({});
});

test("seating an endpoint tangency turns the line about the point it shares with the arc", () => {
  const d: Drawing = { points: { k: [0, 0], s: [5, 0], e: [0, 5], f: [9, 3] }, curves: { bend: arc("k", "s", "e"), out: line("s", "f") }, constraints: [] };
  const at: Positions = { points: d.points, radii: {} };
  const t = seated(d, at, { kind: "tangent", refs: ["bend", "out"] });
  // Square to the radius at s, which runs along x: the line runs along y, as long as it was, on the side it went.
  expect(t.points["s"]).toEqual([5, 0]);
  expect(t.points["f"]![0]).toBeCloseTo(5, 12);
  expect(t.points["f"]![1]).toBeCloseTo(Math.hypot(4, 3), 12);
});

/** A projected ellipse about (10, 5), semi-axes 6 and 3, and a spline from (0, 0) to (10, 0), as a sketch makes them. */
const PROJECTED: Drawing = {
  points: { "e.center": [10, 5], "s.start": [0, 0], "s.end": [10, 0], p: [30, 30] },
  curves: {
    e: { kind: "curve", points: ["e.center"], start: [16, 5], segment: { kind: "arc", center: [10, 5], u: [6, 0], v: [0, 3], from: 0, to: 2 * Math.PI }, projected: true },
    s: { kind: "curve", points: ["s.start", "s.end"], start: [0, 0], segment: { kind: "spline", poles: [[0, 0], [3, 6], [7, 6], [10, 0]], knots: [0, 1], multiplicities: [4, 4], degree: 3, to: [10, 0] }, projected: true },
  },
  constraints: [],
};
const PROJECTED_AT: Positions = { points: PROJECTED.points, radii: {} };

test("a point snaps to a projected ellipse or spline, which writes `on`, and a new `on` seats it by them", () => {
  const near = snapAt(PROJECTED, PROJECTED_AT, [10.2, 8.1], 0.5);
  expect(near.on).toBe("e");
  expect(Math.abs(Math.hypot((near.at[0] - 10) / 6, (near.at[1] - 5) / 3) - 1)).toBeLessThan(5e-3);
  expect(snapAt(PROJECTED, PROJECTED_AT, [5.1, 4.9], 0.5).on).toBe("s");
  const seatedOn = (p: P2, curve: string) => seat({ ...PROJECTED, points: { ...PROJECTED.points, p } }, { points: { ...PROJECTED.points, p }, radii: {} }, { kind: "on", refs: ["p", curve] }, () => true).points["p"]!;
  const onEllipse = seatedOn([17, 8], "e");
  expect(Math.abs(Math.hypot((onEllipse[0] - 10) / 6, (onEllipse[1] - 5) / 3) - 1)).toBeLessThan(5e-3);
  expect(seatedOn([5, 9], "s")[1]).toBeCloseTo(4.5, 1);
});

