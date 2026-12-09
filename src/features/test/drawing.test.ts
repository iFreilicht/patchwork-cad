/**
 * Solving drawings (research/28): the prototype's sketches written with `drawing()`, solved by the
 * library from their positions as written, compared with their exact solutions on the branch drawn.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { angle, arc, branchChanges, collinear, constraintCode, constraintLabel, diameter, distance, drag, equal, fix, freedom, horizontal, horizontalDistance, line, midpoint, offset, on, parallel, perpendicular, radius, solveDrawing, solverBroken, symmetric, tangent, vertical, verticalDistance, circleCurve as circle, type Drawing, type DrawingConstraint, type Point, type Solution } from "../src/drawing.ts";
import { loadGCS } from "./oc.ts";

beforeAll(loadGCS);

const deg = Math.PI / 180;

/** A rectangle from the fixed origin, w by h, its corners written roughly. */
const rect = (w: number, h: number, signed = false): Drawing => ({
  points: { o: [0, 0], a: [w + 1.3, 0.7], b: [w - 0.4, h + 1.1], c: [0.6, h - 0.8] },
  curves: { front: line("o", "a"), right: line("a", "b"), back: line("b", "c"), left: line("c", "o") },
  constraints: [fix("o"), horizontal("front"), horizontal("back"), vertical("left"), vertical("right"), signed ? horizontalDistance("o", "a", w) : distance("o", "a", w), signed ? verticalDistance("a", "b", h) : distance("a", "b", h)],
});

/** A triangle by its sides: base from the fixed origin along x, apex above it. */
const triangle = (s1: number, s2: number): Drawing => ({
  points: { o: [0, 0], a: [40, 0], t: [20, 22] },
  curves: { base: line("o", "a"), right: line("a", "t"), left: line("t", "o") },
  constraints: [fix("o"), horizontal("base"), distance("o", "a", 40), distance("a", "t", s1), distance("t", "o", s2)],
});

/** A slot of length l between its centres and radius r, tangent where its lines and arcs meet, drawn roughly. */
const slot = (l: number, r: number, drawnAt = l): Drawing => ({
  points: { c1: [0, 0], c2: [drawnAt, 0.5], s1: [0.3, -r], s2: [drawnAt - 0.2, -r + 0.4], e2: [drawnAt + 0.4, r], e1: [-0.3, r - 0.2] },
  curves: { bottom: line("s1", "s2"), right: arc("c2", "s2", "e2"), top: line("e2", "e1"), left: arc("c1", "e1", "s1") },
  constraints: [fix("c1"), tangent("bottom", "right"), tangent("right", "top"), tangent("top", "left"), tangent("left", "bottom"), horizontal("bottom"), radius("left", r), radius("right", r), horizontalDistance("c1", "c2", l)],
});

/** The upper outer tangent of two circles, a belt: a of radius r1 fixed at the origin, b of radius r2 60 along x. */
const belt = (r1: number, r2: number): Drawing => ({
  points: { ca: [0, 0], cb: [60.4, 0.3], t1: [0.5, 10.4], t2: [59.7, 9.8] },
  curves: { a: circle("ca", 10.3), b: circle("cb", 9.8), top: line("t1", "t2") },
  constraints: [fix("ca"), on("t1", "a"), on("t2", "b"), tangent("top", "a"), tangent("top", "b"), diameter("a", 2 * r1), diameter("b", 2 * r2), horizontalDistance("ca", "cb", 60), verticalDistance("ca", "cb", 0)],
});

/** Two lines from the fixed origin, the arm `a` degrees from the base, drawn `drawn` degrees from it. */
const hinge = (a: number, drawn = a): Drawing => ({
  points: { o: [0, 0], a: [40, 0], b: [30 * Math.cos(drawn * deg) + 1, 30 * Math.sin(drawn * deg) - 1] },
  curves: { base: line("o", "a"), arm: line("o", "b") },
  constraints: [fix("o"), horizontal("base"), distance("o", "a", 40), distance("o", "b", 30), angle("base", "arm", a)],
});

const withValue = (d: Drawing, i: number, value: number): Drawing => ({ ...d, constraints: d.constraints.map((c, k) => (k === i ? { ...c, value } : c)) });
const withPoints = (d: Drawing, s: Solution): Drawing => ({ ...d, points: s.points, curves: Object.fromEntries(Object.entries(d.curves).map(([id, c]) => [id, c.kind === "circle" ? { ...c, radius: s.radii[id]! } : c])) });
const error = (s: Solution, exact: Record<string, Point>) => Math.max(...Object.entries(exact).map(([k, p]) => Math.hypot(s.points[k]![0] - p[0], s.points[k]![1] - p[1])));

/**
 * Solves each step twice: from the drawing as written (a build after a parameter changed), and from
 * the last step's solution written back (as after an edit in the editor); both must be on the branch drawn.
 */
function sweep(written: Drawing, steps: { values: Record<number, number>; exact: Record<string, Point> }[]) {
  let last = written;
  for (const { values, exact } of steps) {
    const set = (d: Drawing) => Object.entries(values).reduce((x, [i, v]) => withValue(x, +i, v), d);
    const direct = solveDrawing(set(written));
    const continued = solveDrawing(set(last));
    for (const s of [direct, continued]) {
      expect(s.failed).toBeUndefined();
      expect(error(s, exact)).toBeLessThan(1e-6);
      expect(s.warnings).toEqual([]);
    }
    last = withPoints(set(last), continued);
  }
}

describe("solving", () => {
  test("a dimensioned rectangle solves exactly, fully constrained", () => {
    const s = solveDrawing(rect(40, 24));
    expect(s.failed).toBeUndefined();
    expect(error(s, { o: [0, 0], a: [40, 0], b: [40, 24], c: [0, 24] })).toBeLessThan(1e-9);
    expect(s.dof).toBe(0);
    expect(freedom(rect(40, 24), s)).toEqual({ points: [], curves: [] });
    expect(s.constraints.map((c) => c.status)).toEqual(Array(7).fill("ok"));
    expect(s.constraints.at(-1)!.value).toBeCloseTo(24, 9);
  });

  test("geometry no constraint reaches stays as written, and counts as free", () => {
    const d: Drawing = { ...rect(40, 24), points: { ...rect(40, 24).points, p: [7, 3], q: [9, 9], m: [50, 50] }, curves: { ...rect(40, 24).curves, loose: line("p", "q"), hole: circle("m", 3) } };
    const s = solveDrawing(d);
    expect([s.points["p"], s.points["q"], s.radii["hole"]]).toEqual([[7, 3], [9, 9], 3]);
    expect(s.dof).toBe(2 + 2 + 2 + 1);
    expect(freedom(d, s)).toEqual({ points: ["p", "q", "m"], curves: ["loose", "hole"] });
  });

  test("an underconstrained drawing solves, and its free points and curves are known", () => {
    const d = { ...rect(40, 24), constraints: rect(40, 24).constraints.slice(0, 6) };
    const s = solveDrawing(d);
    expect(s.failed).toBeUndefined();
    expect(s.dof).toBe(1);
    // The height is free: b and c move up and down; a is where the width and the bottom put it.
    expect(freedom(d, s)).toEqual({ points: ["b", "c"], curves: ["right", "back", "left"] });
  });

  test("free geometry stays where it is written while what is constrained moves", () => {
    // The height is free; the width changes from 40 as written to 60. A least-squares step alone moves the height too.
    const d: Drawing = { ...rect(60, 24), points: { o: [0, 0], a: [40, 0], b: [40, 24], c: [0, 24] }, constraints: rect(60, 24).constraints.slice(0, 6) };
    const s = solveDrawing(d);
    expect(s.dof).toBe(1);
    expect(error(s, { a: [60, 0], b: [60, 24], c: [0, 24] })).toBeLessThan(1e-9);
  });

  test("a driven dimension is measured, not solved for", () => {
    const d = { ...rect(40, 24), constraints: [...rect(40, 24).constraints, distance("o", "b")] };
    const s = solveDrawing(d);
    expect(s.dof).toBe(0);
    expect(s.constraints.at(-1)).toEqual({ status: "ok", value: expect.closeTo(Math.hypot(40, 24), 9) });
  });

  test("signed dimensions keep the side they are written on", () => {
    const d: Drawing = { points: { o: [0, 0], p: [-10, -3] }, curves: {}, constraints: [fix("o"), horizontalDistance("o", "p", 25), verticalDistance("o", "p", 4)] };
    expect(solveDrawing(d).points["p"]).toEqual([expect.closeTo(-25, 9), expect.closeTo(-4, 9)]);
  });

  test("relations: parallel, perpendicular, collinear, equal, midpoint, symmetric, on", () => {
    const d: Drawing = {
      points: { o: [0, 0], a: [10, 1], b: [3, 7], c: [12, 9], m: [4, 0.5], p: [20, 2], q: [27, 1.5], s: [2, 5], t: [3, -6], k: [30, 4], u: [-5, 8] },
      curves: { l1: line("o", "a"), l2: line("b", "c"), l3: line("p", "q"), l4: line("o", "u"), ring: circle("o", 7) },
      constraints: [fix("o"), horizontal("l1"), distance("o", "a", 10), parallel("l1", "l2"), equal("l1", "l2"), perpendicular("l1", "l4"), collinear("l1", "l3"), midpoint("m", "l1"), symmetric("s", "t", "l1"), on("k", "l3"), on("b", "ring")],
    };
    const s = solveDrawing(d);
    expect(s.failed).toBeUndefined();
    const P = s.points;
    expect(P["a"]).toEqual([expect.closeTo(10, 9), expect.closeTo(0, 9)]);
    expect(P["c"]![1] - P["b"]![1]).toBeCloseTo(0, 9);
    expect(Math.abs(P["c"]![0] - P["b"]![0])).toBeCloseTo(10, 9);
    expect(P["u"]![0]).toBeCloseTo(0, 9);
    expect([P["p"]![1], P["q"]![1], P["k"]![1]]).toEqual([expect.closeTo(0, 9), expect.closeTo(0, 9), expect.closeTo(0, 9)]);
    expect(P["m"]).toEqual([expect.closeTo(5, 9), expect.closeTo(0, 9)]);
    expect(P["s"]![0]).toBeCloseTo(P["t"]![0], 9);
    expect(P["s"]![1]).toBeCloseTo(-P["t"]![1], 9);
    expect(Math.hypot(...P["b"]!)).toBeCloseTo(s.radii["ring"]!, 9);
  });

  test("the same input solves to the same bits", () => {
    const a = solveDrawing(slot(37.3, 4.1));
    solveDrawing(rect(40, 24));
    expect(JSON.stringify(solveDrawing(slot(37.3, 4.1)))).toBe(JSON.stringify(a));
  });

  test("a drawing between two solutions solves to the same one whatever was solved before", () => {
    // a drawn straight above o: (40, 0) and (-40, 0) are as near; which one PlaneGCS finds depends on its memory, which each solve starts afresh.
    const d: Drawing = { ...rect(40, 24), points: { o: [0, 0], a: [0, 43], b: [40, 24], c: [0, 24] } };
    const seen = new Set<string>();
    for (let k = 0; k < 30; k++) {
      for (let j = 0; j < k % 5; j++) solveDrawing({ ...d, points: { o: [0, 0], a: [3 + j * 7, k], b: [40, 24 + j], c: [j, 24] } });
      seen.add(JSON.stringify(solveDrawing(d)));
    }
    expect(seen.size).toBe(1);
  });
});

describe("labels", () => {
  test("a dimension's label is its code, an offset's its first copy, however many curves it has", () => {
    expect(constraintLabel(distance("o", "a"))).toBe(constraintCode(distance("o", "a")));
    expect(constraintLabel(offset({ inner: "front" }, 2))).toBe('offset("inner")');
    expect(constraintLabel(offset({ inner1: "front", inner2: "right", inner3: "back" }, 2))).toBe('offset("inner1", …)');
    expect(constraintCode(offset({ inner1: "front", inner2: "right" }, 2))).toBe('offset({ "inner1": "front", "inner2": "right" })');
  });
});

describe("diagnosis", () => {
  const base = rect(40, 24);
  const plus = (...extra: DrawingConstraint[]): Drawing => ({ ...base, constraints: [...base.constraints, ...extra] });

  test("a redundant constraint solves, named redundant", () => {
    const s = solveDrawing(plus(parallel("front", "back")));
    expect(s.failed).toBeUndefined();
    expect(s.dof).toBe(0);
    expect(s.constraints.at(-1)!.status).toBe("redundant");
    expect(s.warnings).toEqual(['redundant constraints: parallel("front", "back")']);
  });

  test("a width dimensioned twice to the same value, as a merge may leave it, is redundant", () => {
    const s = solveDrawing(plus(distance("o", "a", 40)));
    expect(s.failed).toBeUndefined();
    expect(s.constraints.filter((c) => c.status === "redundant")).toHaveLength(1);
  });

  test("two redundant constraints in one group, which PlaneGCS calls conflicting, are found redundant", () => {
    const s = solveDrawing(plus(perpendicular("front", "left"), parallel("left", "right")));
    expect(s.failed).toBeUndefined();
    expect(s.dof).toBe(0);
    expect(s.constraints.filter((c) => c.status === "redundant")).toHaveLength(2);
    expect(s.constraints.some((c) => c.status === "conflicting")).toBe(false);
  });

  test("a constraint that only looks redundant where it is drawn, degenerate, is met", () => {
    // a drawn straight above o: there, horizontal("front") and the distance o–a pull a the same way, and PlaneGCS leaves the first out.
    const s = solveDrawing({ ...base, points: { o: [0, 0], a: [0, 43], b: [40, 24], c: [0, 24] } });
    expect(s.failed).toBeUndefined();
    expect(s.warnings).toEqual([]);
    expect(s.constraints.every((c) => c.status === "ok")).toBe(true);
    expect(s.dof).toBe(0);
    expect(error(s, { a: [40, 0], b: [40, -24], c: [0, -24] })).toBeLessThan(1e-9);
  });

  test("conflicting constraints fail the drawing, named, and leave it as written", () => {
    const d = plus(distance("o", "a", 30));
    const s = solveDrawing(d);
    expect(s.failed).toBe('conflicting constraints: distance("o", "a"), distance("o", "a")');
    expect(s.constraints.map((c) => c.status)).toEqual(["ok", "ok", "ok", "ok", "ok", "conflicting", "ok", "conflicting"]);
    expect(s.points).toEqual(d.points);
  });

  test("a drawing that isn't one is an error that names what is wrong", () => {
    const bad = (d: Partial<Drawing>) => () => solveDrawing({ ...base, ...d });
    expect(bad({ curves: { ...base.curves, x: line("o", "nowhere") } })).toThrow('curves: x is on "nowhere", which isn\'t a point of the drawing');
    expect(bad({ constraints: [horizontal("nothing")] })).toThrow('horizontal("nothing"): the drawing has no point or curve "nothing"');
    expect(bad({ constraints: [horizontal("o")] })).toThrow('horizontal("o"): expected a line or two points');
    expect(bad({ constraints: [tangent("front", "back")] })).toThrow("two lines are tangent only when they are collinear");
    expect(bad({ constraints: [radius("front", 3)] })).toThrow('radius("front"): expected a circle or an arc');
    expect(bad({ points: { ...base.points, front: [1, 1] } })).toThrow("curves: front is also a point; ids name one thing each");
    // A value passed as undefined, e.g. a misspelt parameter, isn't taken for a driven dimension.
    expect(bad({ constraints: [distance("o", "a", undefined as unknown as number)] })).toThrow('distance("o", "a"): expected a number, got undefined');
  });
});

describe("branches", () => {
  test("a triangle by its sides keeps its apex above the base, down to almost flat", () => {
    sweep(
      triangle(30, 30),
      [[30, 30], [25, 25], [21, 21], [20.2, 20.2], [20.02, 20.02], [21, 21], [30, 30], [60, 25], [80, 41], [40, 79], [30, 30]].map(([s1, s2]) => {
        const x = (40 ** 2 + s2! ** 2 - s1! ** 2) / 80;
        return { values: { 3: s1!, 4: s2! }, exact: { a: [40, 0], t: [x, Math.sqrt(s2! ** 2 - x ** 2)] } };
      }),
    );
  });

  test("a rectangle keeps its corners' order down to almost no width, unsigned and signed", () => {
    for (const signed of [false, true]) sweep(rect(40, 24, signed), [40, 10, 2, 0.5, 0.05, 2, 40, 400, 40].map((w) => ({ values: { 5: w }, exact: { a: [w, 0], b: [w, 24], c: [0, 24] } })));
  });

  test("a slot tangent where its curves meet is exact, also where DogLeg fails alone", () => {
    sweep(
      slot(40, 5),
      [[40, 5], [20, 5], [10, 5], [2, 5], [0.2, 5], [10, 5], [40, 5], [40, 15], [40, 30], [40, 5], [200, 5], [40, 5]].map(([l, r]) => ({ values: { 6: r!, 7: r!, 8: l! }, exact: { c2: [l!, 0], s1: [0, -r!], s2: [l!, -r!], e2: [l!, r!], e1: [0, r!] } })),
    );
    // The jumps DogLeg fails on from the positions as written (research/28, "Failures, explained").
    for (const [l, drawn] of [[0.2, 40], [40, 200]] as const) expect(error(solveDrawing(slot(l, 5, drawn)), { c2: [l, 0], s1: [0, -5], s2: [l, -5], e2: [l, 5], e1: [0, 5] })).toBeLessThan(1e-9);
  });

  test("a belt's outer tangent stays the upper one as the circles change", () => {
    sweep(
      belt(10, 10),
      [[10, 10], [10, 30], [10, 50], [10, 65], [10, 10], [30, 5], [55, 5], [10, 10]].map(([r1, r2]) => {
        const nx = (r1! - r2!) / 60;
        const ny = Math.sqrt(1 - nx * nx);
        return { values: { 5: 2 * r1!, 6: 2 * r2! }, exact: { cb: [60, 0], t1: [r1! * nx, r1! * ny], t2: [60 + r2! * nx, r2! * ny] } };
      }),
    );
  });

  test("an angle keeps the side it turns to as written", () => {
    for (const side of [1, -1])
      sweep(
        hinge(30, side * 30),
        [30, 60, 90, 120, 150, 179, 1, 30].map((a) => ({ values: { 4: a }, exact: { a: [40, 0], b: [30 * Math.cos(side * a * deg), 30 * Math.sin(side * a * deg)] } })),
      );
  });

  test("a point drawn on the other side of a line than any solution can't be pulled across by an unsigned distance", () => {
    // p is drawn above the base, on a circle wholly below it: the distance pulls it up, the circle down, and it stops between them.
    const d: Drawing = {
      points: { o: [0, 0], a: [40, 0], m: [10, -8], p: [11, 1] },
      curves: { base: line("o", "a"), ring: circle("m", 4) },
      constraints: [fix("base"), fix("ring"), on("p", "ring"), distance("p", "base", 5)],
    };
    expect(solveDrawing(d).failed).toMatch(/can't be met from where they are drawn$/);
    expect(solveDrawing({ ...d, points: { ...d.points, p: [11, -1] } }).points["p"]![1]).toBeCloseTo(-5, 9);
  });

  test("a solve that lands on another branch than drawn is stepped from the drawing, which keeps it", () => {
    // DogLeg alone turns this quadrilateral, drawn counterclockwise, into a rectangle clockwise.
    const d: Drawing = { ...rect(100.12, 16.32), points: { o: [0, 0], a: [-7.73, -6.94], b: [32.27, 2.18], c: [41.75, 14.48] } };
    const s = solveDrawing(d);
    expect(s.warnings).toEqual([]);
    expect(error(s, { a: [100.12, 0], b: [100.12, 16.32], c: [0, 16.32] })).toBeLessThan(1e-9);
  });

  test("a closed chain drawn crossing itself runs neither way round", () => {
    const d = rect(40, 24);
    // o, a, b, c drawn as a bow tie.
    const drawn = { points: { o: [0, 0], a: [40, 0], b: [0, 24], c: [40, 24] } as Record<string, Point>, radii: {} };
    expect(branchChanges(d, drawn, { points: { o: [0, 0], a: [40, 0], b: [40, -24], c: [0, -24] }, radii: {} })).toEqual([]);
  });

  test("a solution on another branch than drawn is a warning", () => {
    const d = triangle(30, 30);
    const s = solveDrawing(d);
    const mirrored = { ...s, points: { ...s.points, t: [s.points["t"]![0], -s.points["t"]![1]] as Point } };
    expect(branchChanges(d, { points: d.points, radii: {} }, mirrored)).toEqual(["base, right, left run the other way round than drawn"]);
    const arcs: Drawing = { points: { c: [0, 0], f: [10, 0], t: [0, 10], q: [0, -10] }, curves: { quarter: arc("c", "f", "t") }, constraints: [] };
    expect(branchChanges(arcs, { points: arcs.points, radii: {} }, { points: { ...arcs.points, t: [0, -10] }, radii: {} })).toEqual(["arc quarter spans the other part of its circle than drawn"]);
    const side: Drawing = { points: { o: [0, 0], a: [40, 0], p: [10, 5] }, curves: { base: line("o", "a") }, constraints: [distance("p", "base", 5)] };
    expect(branchChanges(side, { points: side.points, radii: {} }, { points: { ...side.points, p: [10, -5] }, radii: {} })).toEqual(["p lies on the other side of base than drawn"]);
  });
});

describe("dragging", () => {
  test("a corner of an undimensioned rectangle follows the pointer; the rectangle stays one, its fixed corner stays", () => {
    const d = { ...rect(40, 24), constraints: rect(40, 24).constraints.slice(0, 5) };
    const s = solveDrawing(d);
    const moved = drag(d, s, [{ point: "b", to: [55, 31] }]);
    expect(moved.points["b"]).toEqual([expect.closeTo(55, 6), expect.closeTo(31, 6)]);
    expect(moved.points["o"]).toEqual([0, 0]);
    expect(moved.points["a"]![1]).toBeCloseTo(0, 9);
    expect(moved.points["c"]![0]).toBeCloseTo(0, 9);
    expect(moved.points["a"]![0]).toBeCloseTo(55, 6);
  });

  test("fully constrained geometry doesn't move; unconstrained geometry goes where it is pulled", () => {
    const d: Drawing = { ...rect(40, 24), points: { ...rect(40, 24).points, p: [7, 3], m: [50, 50] }, curves: { ...rect(40, 24).curves, hole: circle("m", 3) } };
    const s = solveDrawing(d);
    const moved = drag(d, s, [{ point: "b", to: [55, 31] }, { point: "p", to: [1, 2] }, { circle: "hole", radius: 5 }]);
    expect(moved.points["b"]).toEqual([expect.closeTo(40, 9), expect.closeTo(24, 9)]);
    expect(moved.points["p"]).toEqual([1, 2]);
    expect(moved.radii["hole"]).toBe(5);
  });
});

/**
 * An adversarial review's findings (research/28, "Solving in the library"): each drawing solved either meets every
 * constraint, or fails, named; none solves while one isn't met, which PlaneGCS's own status doesn't tell.
 */
describe("no silent failures", () => {
  const near = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  test("a constraint of several equations of which PlaneGCS finds one redundant is still met", () => {
    const col = solveDrawing({ points: { a: [0, 0], b: [10, 0.5], c: [12, 0.4], e: [20, 3] }, curves: { l1: line("a", "b"), l2: line("c", "e") }, constraints: [fix("a"), horizontal("l1"), on("c", "l1"), collinear("l1", "l2")] });
    expect(col.failed).toBeUndefined();
    expect([col.points["b"]![1], col.points["c"]![1], col.points["e"]![1]]).toEqual([expect.closeTo(0, 9), expect.closeTo(0, 9), expect.closeTo(0, 9)]);
    const fixed = solveDrawing({ points: { p0: [-38, -13], p1: [-2, -1], p4: [17, -13], p6: [31, -11] }, curves: { l2: line("p0", "p1"), l5: line("p1", "p4"), l7: line("p4", "p6") }, constraints: [horizontal("l2"), fix("p0"), horizontal("l5"), equal("l5", "l7"), fix("p4")] });
    expect(fixed.failed).toBeUndefined();
    expect(fixed.points["p4"]).toEqual([17, -13]);
  });

  test("a fixed arc stays, with no freedom and nothing redundant", () => {
    const d: Drawing = { points: { c: [0, 0], f: [10, 0], t: [0, 10], q: [30, 0] }, curves: { a: arc("c", "f", "t"), l: line("f", "q") }, constraints: [fix("a"), distance("f", "q", 5)] };
    const s = solveDrawing(d);
    expect(s.failed).toBeUndefined();
    expect([s.points["c"], s.points["f"], s.points["t"]]).toEqual([[0, 0], [10, 0], [0, 10]]);
    expect(near(s.points["q"]!, s.points["f"]!)).toBeCloseTo(5, 9);
    const arcAlone: Drawing = { points: { c: [0, 0], f: [10, 0], t: [0, 10] }, curves: { a: d.curves["a"]! }, constraints: [fix("a")] };
    const alone = solveDrawing(arcAlone);
    expect(alone.dof).toBe(0);
    expect(alone.warnings).toEqual([]);
    expect(freedom(arcAlone, alone)).toEqual({ points: [], curves: [] });
  });

  test("a solve that shrinks a curve to nothing, or turns a circle inside out, doesn't count", () => {
    const lines = solveDrawing({ points: { a: [14, 43], b: [-2, 22], c: [-2, 26], e: [-4, 44], f: [15, 26] }, curves: { l1: line("a", "b"), l2: line("b", "c"), l3: line("e", "f") }, constraints: [collinear("l1", "l2"), perpendicular("l2", "l3")] });
    if (lines.failed) expect(lines.failed).toMatch(/shrinks to a point|can't be met/);
    else expect(near(lines.points["b"]!, lines.points["c"]!)).toBeGreaterThan(1e-6);
    const mirror = solveDrawing({ points: { p0: [-20, -29], p5: [-17, -35], p17: [12, -30], p18: [-65, -13] }, curves: { l6: line("p0", "p5") }, constraints: [vertical("l6"), symmetric("p17", "p18", "l6")] });
    if (!mirror.failed) {
      const [p0, p5, p, q] = ["p0", "p5", "p17", "p18"].map((k) => mirror.points[k]!) as [Point, Point, Point, Point];
      expect(near(p0, p5)).toBeGreaterThan(1e-6);
      expect(Math.abs(p[1] - q[1])).toBeLessThan(1e-7);
      expect(Math.abs((p[0] + q[0]) / 2 - p0[0])).toBeLessThan(1e-7);
    }
    const circles: Drawing = {
      points: { p0: [-0.2, 17.1], p3: [10.6, 26.4], p4: [0.2, 50.3], p6: [-36.1, -13.3], p7: [27.7, -15.4], p9: [-33, 24.9] },
      curves: { k1: circle("p0", 1.8541493024677038), k2: circle("p3", 14.946522290818393), l5: line("p0", "p4"), l10: line("p3", "p9") },
      constraints: [tangent("k1", "k2"), vertical("p0", "p4"), symmetric("p6", "p7", "l5"), horizontalDistance("p6", "p7", 63.36737615056336), horizontalDistance("p4", "p7", 31.68368807528168)],
    };
    const c = solveDrawing(circles);
    if (!c.failed) expect(c.radii["k1"]).toBeGreaterThan(0);
  });

  test("a loop with a diagonal, or a tail at a corner, keeps the way round it is drawn", () => {
    const base: Drawing = { ...rect(100.12, 16.32), points: { o: [0, 0], a: [-7.73, -6.94], b: [32.27, 2.18], c: [41.75, 14.48], t: [50, 20] } };
    for (const extra of [{ diag: line("o", "b") }, { tail: line("c", "t") }]) {
      const s = solveDrawing({ ...base, curves: { ...base.curves, ...extra } });
      expect(s.warnings).toEqual([]);
      expect(error(s, { a: [100.12, 0], b: [100.12, 16.32], c: [0, 16.32] })).toBeLessThan(1e-9);
    }
  });

  test("a constraint written three times is redundant twice, not a failure", () => {
    const s = solveDrawing({ points: { a: [0, 0], b: [10, 3] }, curves: { l: line("a", "b") }, constraints: [fix("a"), horizontal("l"), horizontal("l"), horizontal("l"), distance("a", "b", 5)] });
    expect(s.failed).toBeUndefined();
    expect(s.points["b"]).toEqual([5, 0]);
    expect(s.constraints.filter((c) => c.status === "redundant")).toHaveLength(2);
    const r = rect(40, 24);
    const thrice = solveDrawing({ ...r, constraints: [...r.constraints, ...r.constraints, ...r.constraints] });
    expect(thrice.failed).toBeUndefined();
    expect(error(thrice, { a: [40, 0], b: [40, 24], c: [0, 24] })).toBeLessThan(1e-9);
  });

  test("redundancy that is only where it is solved counts, and the freedom it leaves is what freedom() finds", () => {
    const d: Drawing = { points: { a: [0, 0], b: [10, 1], p: [5, 3] }, curves: { l: line("a", "b") }, constraints: [fix("a"), fix("p"), horizontal("l"), distance("p", "l", 3)] };
    const s = solveDrawing(d);
    expect(s.failed).toBeUndefined();
    expect(s.dof).toBe(1);
    expect(s.warnings).toEqual([expect.stringMatching(/^redundant constraints: /)]);
    expect(freedom(d, s).points).toEqual(["b"]);
  });

  test("a solution solves to itself: written back, nothing moves", () => {
    const d: Drawing = {
      points: { p0: [3, 28], p1: [-24, 24], p7: [-37, 17], p8: [-70, 6], p10: [-50, 11] },
      curves: { l2: line("p0", "p1"), l9: line("p7", "p8") },
      constraints: [collinear("l2", "l9"), midpoint("p10", "l9"), horizontalDistance("p8", "p10", 15.645153856275968), horizontalDistance("p8", "p7", 31.290307712551943)],
    };
    const s = solveDrawing(d);
    expect(s.failed).toBeUndefined();
    const again = solveDrawing({ ...d, points: s.points });
    expect(Math.max(...Object.keys(d.points).map((k) => near(again.points[k]!, s.points[k]!)))).toBeLessThan(1e-7);
  });

  test("a part solves the same whatever else the drawing has", () => {
    const d: Drawing = { ...rect(40, 24), points: { o: [0, 0], a: [0, 43], b: [40, 24], c: [0, 24] } };
    const seen = new Set<string>();
    for (let n = 0; n <= 12; n++) {
      const extra: Drawing = { points: {}, curves: {}, constraints: [] };
      for (let j = 0; j < n; j++) {
        extra.points[`s${j}`] = [100 + j, 50];
        extra.points[`e${j}`] = [110 + j, 60];
        extra.curves[`seg${j}`] = line(`s${j}`, `e${j}`);
        extra.constraints.push(fix(`seg${j}`));
      }
      const s = solveDrawing({ points: { ...extra.points, ...d.points }, curves: { ...extra.curves, ...d.curves }, constraints: [...extra.constraints, ...d.constraints] });
      seen.add(JSON.stringify(["o", "a", "b", "c"].map((k) => s.points[k])));
    }
    expect(seen.size).toBe(1);
  });

  test("ids the solver uses itself, or that objects have, are no ids of a drawing; the solver keeps working", () => {
    const r = rect(40, 24);
    expect(() => solveDrawing({ ...r, curves: { ...r.curves, "#0": line("o", "b") } })).toThrow("curves: #0 starts with #");
    expect(solverBroken()).toBeUndefined();
    expect(solveDrawing(r).failed).toBeUndefined();
    const named = solveDrawing({ points: { o: [0, 0], a: [10, 0] }, curves: { constructor: line("o", "a") }, constraints: [fix("o"), distance("o", "a", 12)] });
    expect(named.failed).toBeUndefined();
    expect(named.constraints[1]!.value).toBeCloseTo(12, 9);
  });

  test("what isn't a drawing is said so: curves on too few or many points, the same id twice, lengths below 0, angles beyond a half turn", () => {
    const r = rect(40, 24);
    const bad = (d: Partial<Drawing>) => () => solveDrawing({ ...r, ...d });
    expect(bad({ curves: { ...r.curves, x: { kind: "arc", points: ["o", "a"] } as unknown as Drawing["curves"][string] } })).toThrow("curves: x is a arc on 2 points; expected 3");
    expect(bad({ constraints: [horizontal("o", "o")] })).toThrow('horizontal("o", "o"): names the same id twice');
    expect(bad({ constraints: [horizontalDistance("o", "a", -5)] })).toThrow("expected a length of at least 0, got -5");
    expect(bad({ constraints: [angle("front", "right", 270)] })).toThrow("expected an angle from 0 to 180 degrees, got 270");
  });

  test("a distance between two lines holds both of the first's points from the second: they are parallel", () => {
    const d: Drawing = { points: { a: [0, 0], b: [40, 0], c: [0, 10], e: [40, 14] }, curves: { l1: line("a", "b"), l2: line("c", "e") }, constraints: [fix("l1"), distance("l2", "l1", 10)] };
    const s = solveDrawing(d);
    expect(s.failed).toBeUndefined();
    expect([s.points["c"]![1], s.points["e"]![1]]).toEqual([expect.closeTo(10, 9), expect.closeTo(10, 9)]);
  });
});

/** A second review's findings: what is checked is relative to a part's size, wherever it lies. */
describe("no silent failures, far from the origin and at any size", () => {
  const near = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const lengths = (d: Drawing, s: Solution) => Object.values(d.curves).flatMap((c) => (c.kind === "line" ? [near(s.points[c.points[0]]!, s.points[c.points[1]]!)] : []));

  test("a hole in the list of constraints is no constraint", () => {
    expect(() => solveDrawing({ points: { o: [0, 0], a: [40, 1] }, curves: { front: line("o", "a") }, constraints: [fix("o"), , horizontal("front")] as Drawing["constraints"] })).toThrow("constraints[1]: nothing isn't a constraint");
  });

  test("a line too short to have a direction meets no constraint on its direction", () => {
    const conflicting: Drawing = { points: { p0: [85, 2], p2: [8, -6], p5: [7, 8], p13: [12, -25] }, curves: { l0: line("p0", "p5"), l1: line("p5", "p2"), l2: line("p2", "p0") }, constraints: [parallel("l2", "l0"), midpoint("p13", "l1"), angle("l2", "l0", 168)] };
    expect(solveDrawing(conflicting).failed).toBeDefined();
    const tangentLine: Drawing = { points: { p1: [57, 18], p4: [-10, -6], p6: [6, 51], p7: [23, 42], p8: [-52, 8] }, curves: { l1: line("p1", "p6"), l2: line("p6", "p4"), l3: line("p4", "p7"), k4: circle("p8", 21) }, constraints: [vertical("l2"), tangent("k4", "l3"), parallel("l3", "l1")] };
    const s = solveDrawing(tangentLine);
    if (!s.failed) expect(Math.min(...lengths(tangentLine, s))).toBeGreaterThan(1e-3);
  });

  test("free points are found 10,000 units from the origin as at it", () => {
    const at = (dx: number): Drawing => ({
      points: { p1: [dx - 0.379278628621, 5001.310221634555], p3: [dx - 0.379278628621, 5000.512121410575], p0: [dx + 0.355707424736, 5000.511364249574], p2: [dx + 0.023214436602, 4999.517953622155] },
      curves: { l0: line("p1", "p3"), l1: line("p3", "p0") },
      constraints: [fix("l0"), angle("l1", "l0", 90), horizontalDistance("p3", "p2", 0.4024930652230978)],
    });
    for (const dx of [0, 10000]) {
      const d = at(dx);
      const s = solveDrawing(d);
      expect(s.dof).toBe(2);
      expect(freedom(d, s).points).toEqual(["p0", "p2"]);
    }
  });

  test("a solution far from the origin solves to itself, its redundancy named", () => {
    const d: Drawing = { points: { p1: [999.1157, 499.2597], p7: [1000.4864, 500.9571], p0: [1001.8182, 502.6062] }, curves: { l0: line("p1", "p7"), l1: line("p7", "p0") }, constraints: [collinear("l0", "l1"), angle("l0", "l1", 0)] };
    const s = solveDrawing(d);
    expect(s.failed).toBeUndefined();
    expect(s.warnings).toEqual([expect.stringMatching(/^redundant constraints: /)]);
    let at = s;
    for (let k = 0; k < 3; k++) {
      const again = solveDrawing({ ...d, points: at.points });
      expect(Math.max(...Object.keys(d.points).map((p) => near(again.points[p]!, at.points[p]!)))).toBeLessThan(1e-7);
      expect(again.warnings).toEqual(s.warnings);
      at = again;
    }
  });

  test("a circle dimensioned thrice keeps its freedom at 0 when solved again from its solution", () => {
    const d: Drawing = { points: { k3: [-17.981958645395935, 1.7161655938252807] }, curves: { c: circle("k3", 23.708224655129015) }, constraints: [diameter("c", 47.41644931025803), radius("c", 23.708224655129015), fix("k3"), diameter("c", 47.41644931025803)] };
    const s = solveDrawing(d);
    const again = solveDrawing({ ...d, points: s.points, curves: { c: circle("k3", s.radii["c"]!) } });
    for (const x of [s, again]) {
      expect(x.dof).toBe(0);
      expect(x.constraints.filter((c) => c.status === "redundant").length).toBeGreaterThan(0);
    }
  });

  test("a loop its constraints flatten runs neither way round", () => {
    const d: Drawing = { points: { o: [0, 0], a: [40, 0.5], b: [80, 3] }, curves: { l0: line("o", "a"), l1: line("a", "b"), l2: line("b", "o") }, constraints: [fix("o"), fix("a"), collinear("l0", "l1")] };
    expect(solveDrawing(d).warnings).toEqual([]);
  });

  test("many redundant constraints are diagnosed in time", () => {
    const d: Drawing = { points: {}, curves: {}, constraints: [fix("p0")] };
    for (let i = 0; i < 30; i++) {
      const x = i * 50;
      Object.assign(d.points, { [`p${i}`]: [x + 0.5, 0.3], [`a${i}`]: [x + 40.4, -0.2], [`b${i}`]: [x + 39.7, 24.6], [`c${i}`]: [x - 0.3, 23.5] });
      Object.assign(d.curves, { [`f${i}`]: line(`p${i}`, `a${i}`), [`r${i}`]: line(`a${i}`, `b${i}`), [`k${i}`]: line(`b${i}`, `c${i}`), [`l${i}`]: line(`c${i}`, `p${i}`) });
      d.constraints.push(horizontal(`f${i}`), horizontal(`k${i}`), vertical(`l${i}`), vertical(`r${i}`), horizontalDistance(`p${i}`, `a${i}`, 40), verticalDistance(`a${i}`, `b${i}`, 24), parallel(`f${i}`, `k${i}`), parallel(`l${i}`, `r${i}`));
      if (i) d.constraints.push(horizontalDistance(`a${i - 1}`, `p${i}`, 10), verticalDistance("p0", `p${i}`, 0));
    }
    const t = performance.now();
    const s = solveDrawing(d);
    const ms = performance.now() - t;
    expect(s.failed).toBeUndefined();
    expect(s.constraints.filter((c) => c.status === "redundant")).toHaveLength(60);
    console.log(`30 rectangles with 2 redundant parallels each: ${Math.round(ms)} ms`);
    expect(ms).toBeLessThan(5000);
  });
});
