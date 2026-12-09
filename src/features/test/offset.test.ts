/**
 * Offsets (research/28, "Offset") and fixed projected geometry (research/28, "Projected geometry")
 * in the solver: each solution compared with the exact one.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { arc, circleCurve as circle, collinear, distance, drag, fix, freedom, horizontal, horizontalDistance, line, offset, on, radius, solveDrawing, symmetric, tangent, vertical, verticalDistance, type Drawing, type Point, type Solution } from "../src/drawing.ts";
import { loadGCS } from "./oc.ts";

beforeAll(loadGCS);

const error = (s: Solution, exact: Record<string, Point>) => Math.max(...Object.entries(exact).map(([k, p]) => Math.hypot(s.points[k]![0] - p[0], s.points[k]![1] - p[1])));
const solved = (d: Drawing) => {
  const s = solveDrawing(d);
  expect(s.failed).toBeUndefined();
  expect(s.warnings).toEqual([]);
  return s;
};

/** A fully constrained rectangle w by h from the origin, and its offset by `by`, drawn roughly outside it or, for `inside`, inside. */
const framed = (w: number, h: number, by: number, inside = false): Drawing => {
  const k = inside ? -1 : 1;
  return {
    points: { o: [0, 0], a: [w, 0], b: [w, h], c: [0, h], p: [-1.7 * k, -2.2 * k], q: [w + 2.1 * k, -1.8 * k], r: [w + 1.9 * k, h + 2.3 * k], s: [-2.1 * k, h + 1.7 * k] },
    curves: { front: line("o", "a"), right: line("a", "b"), back: line("b", "c"), left: line("c", "o"), f: line("p", "q"), g: line("q", "r"), k: line("r", "s"), l: line("s", "p") },
    constraints: [fix("o"), horizontal("front"), horizontal("back"), vertical("left"), vertical("right"), distance("o", "a", w), distance("a", "b", h), offset({ f: "front", g: "right", k: "back", l: "left" }, by)],
  };
};
const corners = (w: number, h: number, by: number) => ({ p: [-by, -by] as Point, q: [w + by, -by] as Point, r: [w + by, h + by] as Point, s: [-by, h + by] as Point });

/** A rounded rectangle 40 by 20 with corners of radius 5, tangent where they meet, and its offset by `by`: outwards for a positive one. */
const rounded = (by: number): Drawing => {
  const points: Record<string, Point> = {};
  const curves: Drawing["curves"] = {};
  const centers: [number, number][] = [[35, 5], [35, 15], [5, 15], [5, 5]];
  const ring = (prefix: string, r: number, shift: number) => {
    // From the bottom: a straight side, then the corner after it, counterclockwise.
    const ends: [Point, Point][] = [[[5, 5 - r], [35, 5 - r]], [[35 + r, 5], [35 + r, 15]], [[35, 15 + r], [5, 15 + r]], [[5 - r, 15], [5 - r, 5]]];
    ends.forEach(([a, b], i) => {
      points[`${prefix}${i}a`] = [a[0] + shift, a[1] - shift];
      points[`${prefix}${i}b`] = [b[0] + shift, b[1] + shift];
    });
    ends.forEach((_, i) => {
      curves[`${prefix}line${i}`] = line(`${prefix}${i}a`, `${prefix}${i}b`);
      curves[`${prefix}arc${i}`] = arc(`c${i}`, `${prefix}${i}b`, `${prefix}${(i + 1) % 4}a`);
    });
  };
  centers.forEach((c, i) => (points[`c${i}`] = c));
  ring("", 5, 0);
  ring("o", 5 + by, 0.13);
  const copies = Object.fromEntries([0, 1, 2, 3].flatMap((i) => [[`oline${i}`, `line${i}`], [`oarc${i}`, `arc${i}`]]));
  return {
    points,
    curves,
    constraints: [fix("c0"), horizontalDistance("c3", "c0", 30), verticalDistance("c0", "c1", 10), horizontal("line0"), horizontal("line2"), vertical("line1"), vertical("line3"), radius("arc0", 5), ...[0, 1, 2, 3].flatMap((i) => [tangent(`line${i}`, `arc${i}`), tangent(`arc${i}`, `line${(i + 1) % 4}`)]), radius("arc1", 5), radius("arc2", 5), radius("arc3", 5), offset(copies, Math.abs(by))],
  };
};

describe("offsets", () => {
  test("of a rectangle outwards and inwards, fully constrained, following its distance", () => {
    for (const by of [0.5, 2, 9]) {
      const s = solved(framed(40, 24, by));
      expect(error(s, corners(40, 24, by))).toBeLessThan(1e-8);
      expect(s.dof).toBe(0);
      expect(freedom(framed(40, 24, by), s)).toEqual({ points: [], curves: [] });
      const inner = solved(framed(40, 24, by, true));
      expect(error(inner, corners(40, 24, -by))).toBeLessThan(1e-8);
    }
  });

  test("of a rounded rectangle: its corners meet where the sides touch them, exactly", () => {
    for (const by of [2, -2]) {
      const s = solved(rounded(by));
      expect(error(s, { o0a: [5, -by], o0b: [35, -by], o1a: [40 + by, 5], o1b: [40 + by, 15], o2a: [35, 20 + by], o3b: [-by, 5] })).toBeLessThan(1e-8);
      expect(s.dof).toBe(0);
    }
  });

  test("of an open chain: parallel, meeting where they cross, their ends free along them", () => {
    const d: Drawing = {
      points: { a: [0, 0], b: [20, 0], c: [20, 10], p: [0.4, 3.3], q: [16.6, 2.8], r: [17.2, 9.6] },
      curves: { front: line("a", "b"), right: line("b", "c"), f: line("p", "q"), g: line("q", "r") },
      constraints: [fix("a"), fix("b"), fix("c"), offset({ f: "front", g: "right" }, 3)],
    };
    const s = solved(d);
    expect(error(s, { p: [0.4, 3], q: [17, 3], r: [17, 9.6] })).toBeLessThan(1e-8);
    expect(s.dof).toBe(2);
    expect(freedom(d, s).points).toEqual(["p", "r"]);
  });

  test("of a circle, and of two arcs that run on into each other", () => {
    const s = solved({ points: { m: [3, 4] }, curves: { hole: circle("m", 5), ring: circle("m", 8.4) }, constraints: [fix("hole"), offset({ ring: "hole" }, 3)] });
    expect(s.radii["ring"]).toBeCloseTo(8, 8);
    // An S: about (0, 5) from (0, 0) to (5, 5), then about (10, 5) on to (10, 0).
    const d: Drawing = {
      points: { c1: [0, 5], c2: [10, 5], a: [0, 0], m: [5, 5], b: [10, 0], p: [0.1, -1.1], q: [6.1, 5.2], r: [10.2, 1.1] },
      curves: { one: arc("c1", "a", "m"), two: arc("c2", "b", "m"), outer: arc("c1", "p", "q"), inner: arc("c2", "r", "q") },
      constraints: [fix("one"), fix("c2"), vertical("c2", "b"), offset({ outer: "one", inner: "two" }, 1)],
    };
    const t = solved(d);
    // They meet on the line of the centres, their other ends free on their circles.
    expect(error(t, { q: [6, 5] })).toBeLessThan(1e-8);
    expect([Math.hypot(t.points["p"]![0], t.points["p"]![1] - 5), Math.hypot(t.points["r"]![0] - 10, t.points["r"]![1] - 5)].map((x) => +x.toFixed(6))).toEqual([6, 4]);
  });

  test("of two pieces of one line", () => {
    const d: Drawing = {
      points: { a: [0, 0], b: [10, 0], c: [25, 0], p: [0.3, 2.2], q: [9.8, 1.9], r: [25.1, 2.1] },
      curves: { one: line("a", "b"), two: line("b", "c"), f: line("p", "q"), g: line("q", "r") },
      constraints: [fix("a"), fix("b"), fix("c"), offset({ f: "one", g: "two" }, 2)],
    };
    // Square to the corner, the other ends free.
    expect(error(solved(d), { p: [0.3, 2], q: [10, 2], r: [25.1, 2] })).toBeLessThan(1e-8);
  });

  test("follows a dragged original, and without a value is only measured", () => {
    const loose: Drawing = { ...framed(40, 24, 2), constraints: framed(40, 24, 2).constraints.filter((c) => c.kind !== "distance") };
    const s = solved(loose);
    const moved = drag(loose, s, [{ point: "b", to: [50, 30] }]);
    expect(moved.points["b"]!.map((x) => +x.toFixed(6))).toEqual([50, 30]);
    expect(moved.points["r"]!.map((x) => +x.toFixed(6))).toEqual([52, 32]);
    const driven = solved({ ...framed(40, 24, 2), constraints: [...framed(40, 24, 2).constraints.slice(0, -1), offset({ f: "front" })] });
    expect(driven.constraints.at(-1)!.value).toBeCloseTo(2.2, 8);
  });

  test("fails by name when it can't be one", () => {
    expect(() => solveDrawing({ points: { a: [0, 0], b: [10, 0], m: [3, 4] }, curves: { front: line("a", "b"), hole: circle("m", 1) }, constraints: [offset({ hole: "front" }, 1)] })).toThrow(/offset\(\{ "hole": "front" \}\): expected lines/);
    expect(() => solveDrawing({ points: { a: [0, 0], b: [10, 0] }, curves: { front: line("a", "b") }, constraints: [offset({ front: "front" }, 1)] })).toThrow(/expected each copy's id/);
    expect(() => solveDrawing({ ...framed(40, 24, 2), constraints: [offset({ f: "front" }, 0)] })).toThrow(/greater than 0/);
  });
});

/** A projected line from (0, 10) to (20, 10) and a projected arc about (20, 0), as a sketch makes them. */
const projected = { edge1: { kind: "line" as const, points: ["edge1.start", "edge1.end"] as [string, string], projected: true as const }, edge2: { kind: "arc" as const, points: ["edge2.center", "edge2.start", "edge2.end"] as [string, string, string], projected: true as const } };
const fixed: Record<string, Point> = { "edge1.start": [0, 10], "edge1.end": [20, 10], "edge2.center": [20, 0], "edge2.start": [25, 0], "edge2.end": [20, 5] };

test("a fixed arc solves as the editor writes it, its end to 1e-4 and off the circle of the rest by that", () => {
  const s = solved({ points: { m: [0, 0], s: [10, 0], e: [7.0711, 7.0711] }, curves: { bend: arc("m", "s", "e") }, constraints: [fix("bend")] });
  expect(Math.hypot(...s.points["e"]!)).toBeCloseTo(10, 8);
});

test("a mirrored arc is not redundant, free as it is, its ends or points on it mirrored", () => {
  const axis = { x: [0, -10] as Point, y: [0, 10] as Point };
  const d: Drawing = {
    points: { ...axis, c: [10, 0], a: [15, 0], b: [10, 5], cm: [-10, 0], am: [-15, 0], bm: [-10, 5] },
    curves: { axis: line("x", "y"), r: arc("c", "a", "b"), rm: arc("cm", "bm", "am") },
    constraints: [fix("axis"), symmetric("c", "cm", "axis"), symmetric("a", "am", "axis"), symmetric("b", "bm", "axis")],
  };
  const s = solved(d);
  // The original arc's centre, radius and the two angles; the copy follows.
  expect(s.dof).toBe(5);
  // A point put on the arc, mirrored to where the copy ends, instead of the arc's own end.
  const through: Drawing = { ...d, points: { ...d.points, p: [10 + 5 * Math.cos(0.5), 5 * Math.sin(0.5)], pm: [-10 - 5 * Math.cos(0.5), 5 * Math.sin(0.5)] }, curves: { ...d.curves, rm: arc("cm", "bm", "pm") }, constraints: [fix("axis"), on("p", "r"), symmetric("c", "cm", "axis"), symmetric("p", "pm", "axis"), symmetric("b", "bm", "axis")] };
  solved(through);
});

describe("projected geometry", () => {
  test("stays where it is; what is constrained to it moves", () => {
    const d: Drawing = {
      points: { ...fixed, p: [3, 4], m: [14, -3] },
      curves: { ...projected, drop: line("edge1.start", "p"), ring: circle("m", 2) },
      constraints: [vertical("drop"), distance("p", "edge1", 6), tangent("ring", "edge2"), distance("m", "edge2.center", 8), horizontal("m", "edge2.center")],
    };
    const s = solved(d);
    expect(error(s, { ...fixed, p: [0, 4], m: [12, 0] })).toBeLessThan(1e-8);
    expect(s.radii["ring"]).toBeCloseTo(3, 8);
    expect(s.dof).toBe(0);
    expect(freedom(d, s)).toEqual({ points: [], curves: [] });
    const moved = drag(d, s, [{ point: "edge1.end", to: [40, 40] }, { point: "p", to: [-5, -5] }]);
    expect(moved.points["edge1.end"]).toEqual([20, 10]);
  });

  test("unconstrained, it isn't free and no drag moves it", () => {
    const d: Drawing = { points: fixed, curves: projected, constraints: [] };
    const s = solved(d);
    expect(s.dof).toBe(0);
    expect(freedom(d, s)).toEqual({ points: [], curves: [] });
    expect(drag(d, s, [{ point: "edge2.center", to: [0, 0] }]).points).toEqual(fixed);
  });

  test("a constraint of projected geometry alone is redundant where it holds and conflicts where it doesn't", () => {
    const d: Drawing = { points: fixed, curves: projected, constraints: [horizontal("edge1")] };
    const s = solveDrawing(d);
    expect(s.failed).toBeUndefined();
    expect(s.constraints[0]!.status).toBe("redundant");
    const wrong = solveDrawing({ ...d, constraints: [vertical("edge1")] });
    expect(wrong.failed).toBe('conflicting constraints: vertical("edge1")');
    const length = solveDrawing({ ...d, constraints: [distance("edge1.start", "edge1.end", 25)] });
    expect(length.failed).toBe('conflicting constraints: distance("edge1.start", "edge1.end")');
    const driven = solveDrawing({ ...d, constraints: [radius("edge2")] });
    expect(driven.constraints[0]!.value).toBeCloseTo(5, 9);
  });

  test("a radius dimension on a projected arc among what moves doesn't resize it", () => {
    const d: Drawing = { points: { ...fixed, p: [22, 6] }, curves: projected, constraints: [on("p", "edge2"), radius("edge2", 7)] };
    const s = solveDrawing(d);
    expect(s.failed).toContain('radius("edge2")');
    expect(solveDrawing({ ...d, constraints: [on("p", "edge2"), radius("edge2", 5)] }).failed).toBeUndefined();
  });

  test("fixing a curve with a projected end fixes the rest of it, without a warning", () => {
    const s = solved({ points: { ...fixed, p: [24, 11] }, curves: { ...projected, spur: line("edge1.end", "p") }, constraints: [fix("spur")] });
    expect(s.dof).toBe(0);
  });

  test("lines collinear with a projected one follow it", () => {
    const d: Drawing = { points: { ...fixed, p: [24, 11], q: [30, 9] }, curves: { ...projected, on: line("p", "q") }, constraints: [collinear("edge1", "on")] };
    const s = solved(d);
    expect(s.points["p"]![1]).toBeCloseTo(10, 8);
    expect(s.points["q"]![1]).toBeCloseTo(10, 8);
  });
});
