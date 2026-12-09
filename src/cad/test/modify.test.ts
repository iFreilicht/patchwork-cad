/**
 * The modify tools (research/28, "Modifying"): each change applied to a model's code, which then
 * evaluates to a drawing that solves exactly, without conflicts or redundant constraints.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { init_planegcs_module } from "@salusoft89/planegcs";
import * as library from "@patchwork-cad/features/drawing";
import { beforeAll, describe, expect, test } from "vitest";
import { analyze } from "../src/model/analyze.ts";
import { changeEdits, deleteEdits, drawingCode, type Change } from "../src/model/drawing.ts";
import { applyToText } from "../src/model/splice.ts";
import { chainThrough, cornerAt, detach, extend, fillet, mirrorItem, offsetChain, removeCurves, trim, type Planned } from "../src/components/editor/modify.ts";
import type { P2 } from "../src/components/editor/sketchGeometry.ts";

beforeAll(async () => {
  const wasm = createRequire(import.meta.url).resolve("@salusoft89/planegcs").replace(/dist\/.*$/, "dist/planegcs_dist/planegcs.wasm");
  const options = library.planeGCSOptions(readFileSync(wasm));
  library.setPlaneGCS(await init_planegcs_module(options as never), options.memory());
});

/** A model of one sketch with this drawing, each item on a line of its own. */
const model = (points: string[], curves: string[], constraints: string[] = []) => `import { sketch, plane, drawing, line, arc, circle, project, fix, horizontal, vertical, collinear, on, midpoint, equal, tangent, radius, distance, symmetric, offset } from "@patchwork-cad/features";
export default function main() {
  const sketch1 = sketch({
    plane: plane("XY"),
    profile: drawing({
      points: {
${points.map((p) => `        ${p},`).join("\n")}
      },
      curves: {
${curves.map((c) => `        ${c},`).join("\n")}
      },
      constraints: [
${constraints.map((c) => `        ${c},`).join("\n")}
      ],
    }),
  });
  return sketch1;
}
`;

const codeOf = (source: string) => {
  const a = analyze(source);
  return drawingCode(a.calls.find((c) => c.type === "sketch")!, a)!;
};

/** The drawing the model's code makes, with the library's functions. */
function evaluated(source: string): library.Drawing {
  const code = codeOf(source);
  const names = { ...library, circle: library.circleCurve };
  const made = new Function(...Object.keys(names), `return ${source.slice(code.call.start, code.call.end)};`)(...Object.values(names)) as library.Drawing;
  return made;
}

const written = (d: library.Drawing): library.Positions => ({ points: d.points, radii: Object.fromEntries(Object.entries(d.curves).flatMap(([id, c]) => (c.kind === "circle" ? [[id, c.radius]] : []))) });

/** The drawing solved, which must work without redundant or conflicting constraints. */
function solved(source: string) {
  const d = evaluated(source);
  const s = library.solveDrawing(d);
  expect(s.failed).toBeUndefined();
  expect(s.warnings).toEqual([]);
  return { d, s };
}

const applied = (source: string, change: Change): string => {
  const edits = changeEdits(codeOf(source), source, change);
  expect(edits).toBeDefined();
  return applyToText(source, edits!);
};

/** The code after a plan made from the model as written. */
function planned(source: string, plan: (d: library.Drawing, at: library.Positions) => Planned | { whole: string }): string {
  const d = evaluated(source);
  const made = plan(d, written(d));
  if (typeof made === "string") throw new Error(made);
  if ("whole" in made) return applyToText(source, deleteEdits(codeOf(source), { kind: "curve", id: made.whole }));
  return applied(source, made.change);
}

const refused = (source: string, plan: (d: library.Drawing, at: library.Positions) => Planned | { whole: string }): string => {
  const d = evaluated(source);
  const made = plan(d, written(d));
  expect(typeof made).toBe("string");
  return made as string;
};

const near = (a: readonly number[] | undefined, b: P2) => expect(a!.map((x) => +x.toFixed(4) + 0)).toEqual(b);

/** A 40 by 20 rectangle from the fixed origin. */
const RECT_POINTS = ["o: [0, 0]", "a: [40, 0]", "b: [40, 20]", "c: [0, 20]"];
const RECT_CURVES = ['front: line("o", "a")', 'right: line("a", "b")', 'back: line("b", "c")', 'left: line("c", "o")'];
const RECT = ['fix("o")', 'horizontal("front")', 'horizontal("back")', 'vertical("left")', 'vertical("right")', 'distance("o", "a", 40)', 'distance("a", "b", 20)'];

describe("trim", () => {
  /** The rectangle with a horizontal line right through it, from x = -10 to 50 at y = 10. */
  const crossed = model([...RECT_POINTS, "p: [-10, 10]", "q: [50, 10]"], [...RECT_CURVES, 'cut: line("p", "q")'], [...RECT, 'horizontal("cut")', 'midpoint("m", "cut")'].slice(0, -1));

  test("takes out an overhanging end, which then lies on what cut it", () => {
    const source = planned(crossed, (d, at) => trim(d, at, "cut", [45, 10]));
    expect(source).toContain('cut: line("p", "p1")');
    expect(source).toContain('on("p1", "right")');
    // The end that is gone had nothing else: it goes too.
    expect(source).not.toContain("q:");
    const { s } = solved(source);
    near(s.points["p1"], [40, 10]);
  });

  test("leaves two pieces from the middle, the first keeping the id, the second in line with it", () => {
    const source = planned(crossed, (d, at) => trim(d, at, "cut", [20, 10]));
    expect(source).toContain('cut: line("p", "p1")');
    expect(source).toContain('line1: line("p2", "q")');
    expect(source).toContain('collinear("cut", "line1")');
    expect(source).toContain('on("p1", "left")');
    expect(source).toContain('on("p2", "right")');
    const { s } = solved(source);
    near(s.points["p1"], [0, 10]);
    near(s.points["p2"], [40, 10]);
  });

  test("shares a point where one is, and takes the constraints on a line's length with it", () => {
    const start = model([...RECT_POINTS, "m: [20, 0]", "t: [20, 30]"], [...RECT_CURVES, 'post: line("m", "t")'], [...RECT, 'vertical("post")', 'midpoint("m", "front")']);
    const source = planned(start, (d, at) => trim(d, at, "front", [30, 0]));
    expect(source).toContain('front: line("o", "m")');
    expect(source).not.toContain("midpoint(");
    // The corner stays, which the right side and its dimension are on.
    expect(source).toContain('right: line("a", "b")');
    expect(source).toContain('distance("o", "a", 40)');
  });

  test("makes a circle crossed twice into an arc", () => {
    const start = model(["m: [0, 0]", "p: [-20, 3]", "q: [20, 3]"], ["hole: circle(\"m\", 5)", 'cut: line("p", "q")'], ['fix("m")', "radius(\"hole\", 5)", 'fix("cut")']);
    const source = planned(start, (d, at) => trim(d, at, "hole", [0, 5]));
    expect(source).toContain('hole: arc("m", "p1", "p2")');
    const { s } = solved(source);
    near(s.points["p1"], [-4, 3]);
    near(s.points["p2"], [4, 3]);
  });

  test("removes a curve nothing crosses, and refuses a projected one", () => {
    const source = planned(model(["p: [0, 0]", "q: [10, 0]"], ['cut: line("p", "q")']), (d, at) => trim(d, at, "cut", [5, 0]));
    expect(Object.keys(evaluated(source).curves)).toEqual([]);
    expect(Object.keys(evaluated(source).points)).toEqual([]);
  });

  test("keeps an offset's pairs: the piece of a copy is offset too, a split original's pair goes", () => {
    const start = model(
      ["a: [0, 0]", "b: [20, 0]", "p: [0, 2]", "q: [20, 2]", "t: [10, -5]", "u: [10, 5]"],
      ['front: line("a", "b")', 'copy: line("p", "q")', 'post: line("t", "u")'],
      ['fix("front")', 'fix("post")', 'offset({ copy: "front" }, 2)'],
    );
    const source = planned(start, (d, at) => trim(d, at, "copy", [15, 2]));
    expect(source).toContain('copy: line("p", "p1")');
    const both = planned(start.replace('post: line("t", "u")', 'post: line("t", "u"),\n        other: line("v", "w")').replace("u: [10, 5],", "u: [10, 5],\n        v: [15, -5],\n        w: [15, 5],"), (d, at) => trim(d, at, "copy", [12, 2]));
    expect(both).toContain('offset({ copy: "front", line1: "front" }, 2)');
    expect(both).not.toContain("collinear(");
    solved(both);
    // Split, an original takes its pair with it, and the offset goes with its last one.
    const split = planned(start, (d, at) => trim(d, at, "front", [15, 0]));
    expect(split).toContain('offset({ copy: "front" }, 2)');
    const middle = planned(start.replace('post: line("t", "u")', 'post: line("t", "u"),\n        other: line("v", "w")').replace("u: [10, 5],", "u: [10, 5],\n        v: [15, -5],\n        w: [15, 5],"), (d, at) => trim(d, at, "front", [12, 0]));
    expect(middle).not.toContain("offset(");
    solved(middle);
  });
});

describe("extend", () => {
  test("moves a free end to the curve it meets next, and keeps it there", () => {
    const start = model([...RECT_POINTS, "p: [10, 10]", "q: [25, 10]"], [...RECT_CURVES, 'spoke: line("p", "q")'], [...RECT, 'horizontal("spoke")']);
    const source = planned(start, (d, at) => extend(d, at, "spoke", [24, 10]));
    expect(source).toContain("q: [40, 10]");
    expect(source).toContain('on("q", "right")');
    solved(source);
    const back = planned(source, (d, at) => extend(d, at, "spoke", [11, 10]));
    expect(back).toContain('on("p", "left")');
    near(solved(back).s.points["p"], [0, 10]);
  });

  test("leaves a corner's point on the longer curve", () => {
    const start = model(["o: [0, 0]", "a: [10, 0]", "b: [10, 10]", "c: [30, -5]", "d: [30, 5]"], ['front: line("o", "a")', 'up: line("a", "b")', 'wall: line("c", "d")'], ['fix("o")', 'horizontal("front")', 'vertical("up")', 'fix("wall")']);
    const source = planned(start, (d, at) => extend(d, at, "front", [9, 0]));
    expect(source).toContain('front: line("o", "p1")');
    expect(source).toContain('on("p1", "wall")');
    expect(source).toContain('on("a", "front")');
    const { s } = solved(source);
    near(s.points["p1"], [30, 0]);
  });

  test("extends an offset's copy past where it runs on into an arc, and an arc that touches another to no crossing there", () => {
    const slot = model(
      ["c1: [0, 0]", "c2: [20, 0]", "s1: [0, -5]", "s2: [20, -5]", "e2: [20, 5]", "e1: [0, 5]", "w: [30, -10]", "z: [30, 10]"],
      ['bottom: line("s1", "s2")', 'right: arc("c2", "s2", "e2")', 'top: line("e2", "e1")', 'left: arc("c1", "e1", "s1")', 'wall: line("w", "z")'],
      ['fix("c1")', 'fix("c2")', 'horizontal("bottom")', 'tangent("bottom", "right")', 'tangent("right", "top")', 'tangent("top", "left")', 'tangent("left", "bottom")', 'radius("left", 5)', 'fix("wall")'],
    );
    const offsetSource = planned(slot, (d, at) => offsetChain(d, at, "top", [10, 7]));
    const copy = Object.entries(evaluated(offsetSource).curves).find(([id, c]) => id.startsWith("line") && c.kind === "line" && evaluated(offsetSource).points[c.points[0]]![1] < 0)![0];
    solved(planned(offsetSource, (d, at) => extend(d, at, copy, [20, -7])));
    // Two arcs that touch where one ends meet nowhere beyond it.
    const touching = model(["m: [0, 0]", "s: [5, 0]", "e: [0, 5]", "k: [0, 8]", "u: [0, 11]"], ['one: arc("m", "s", "e")', 'two: arc("k", "e", "u")']);
    expect(refused(touching, (d, at) => extend(d, at, "one", [0, 5]))).toContain("nothing to extend");
  });

  test("goes on along an arc, and says when there is nothing to extend to", () => {
    const start = model(["m: [0, 0]", "s: [10, 0]", "e: [0, 10]", "p: [-20, 0]", "q: [-5, 0]"], ['bend: arc("m", "s", "e")', 'floor: line("p", "q")']);
    const source = planned(start, (d, at) => extend(d, at, "bend", [0, 10]));
    near(evaluated(source).points["e"], [-10, 0]);
    expect(refused(start, (d, at) => extend(d, at, "floor", [-20, 0]))).toContain("nothing to extend");
  });
});

describe("fillet", () => {
  test("rounds a corner with a tangent arc and its radius; a corner with a dimension on it stays on both sides", () => {
    const source = planned(model(RECT_POINTS, RECT_CURVES, RECT), (d, at) => fillet(d, at, "right", "back", 5));
    expect(source).toContain('right: line("a", "p1")');
    expect(source).toContain('back: line("p2", "c")');
    expect(source).toContain('on("b", "right")');
    expect(source).toContain('radius("arc1", 5');
    const { s, d } = solved(source);
    near(s.points["p1"], [40, 15]);
    near(s.points["p2"], [35, 20]);
    near(s.points["p3"], [35, 15]);
    near(s.points["b"], [40, 20]);
    expect(s.dof).toBe(0);
    expect(library.drawingPaths({ ...d, solution: s }).map((p) => p.id)).toContain("arc1");
  });

  test("drops a corner nothing else needs, and works between a line and an arc", () => {
    const source = planned(model(RECT_POINTS, RECT_CURVES, ['fix("o")', 'horizontal("front")', 'horizontal("back")', 'vertical("left")', 'vertical("right")']), (d, at) => fillet(d, at, "right", "back", 4));
    expect(source).not.toContain("b: [40, 20]");
    solved(source);
    const mixed = model(["o: [0, 0]", "a: [20, 0]", "m: [20, 10]", "b: [30, 10]"], ['front: line("o", "a")', 'bend: arc("m", "a", "b")', 'up: line("b", "o")'], ['fix("o")', 'fix("bend")']);
    const rounded = planned(mixed, (d, at) => fillet(d, at, "bend", "up", 2));
    const { s } = solved(rounded);
    const c = s.points["p3"]!;
    // Inside the arc's circle, 2 from it and from the line.
    expect(Math.hypot(c[0] - 20, c[1] - 10)).toBeCloseTo(8, 6);
    expect(cornerAt(evaluated(mixed), "b")).toEqual(["bend", "up"]);
  });

  test("says when a radius doesn't fit, or there is no corner", () => {
    expect(refused(model(RECT_POINTS, RECT_CURVES, RECT), (d, at) => fillet(d, at, "right", "back", 30))).toContain("doesn't fit");
    expect(refused(model(RECT_POINTS, RECT_CURVES, RECT), (d, at) => fillet(d, at, "front", "back", 1))).toContain("corner");
  });
});

describe("offset", () => {
  test("copies a closed chain outwards, its corners where the copies cross, at one distance", () => {
    const source = planned(model(RECT_POINTS, RECT_CURVES, RECT), (d, at) => offsetChain(d, at, "front", [20, -3]));
    expect(source).toContain('offset({ line1: "front", line2: "right", line3: "back", line4: "left" }, 3');
    const { s, d } = solved(source);
    expect(s.dof).toBe(0);
    const corners = Object.entries(d.points).filter(([id]) => id.startsWith("p")).map(([id]) => s.points[id]!.map((x) => +x.toFixed(4) + 0).join(","));
    expect(corners.sort()).toEqual(["-3,-3", "-3,23", "43,-3", "43,23"]);
    // Changed in one place, all of it follows.
    const wider = solved(source.replace('"left" }, 3', '"left" }, 6'));
    expect(Math.min(...Object.values(wider.s.points).map((p) => p[0]))).toBeCloseTo(-6, 6);
  });

  test("goes inwards where the pointer is inside, and along an open chain", () => {
    const source = planned(model(RECT_POINTS, RECT_CURVES, RECT), (d, at) => offsetChain(d, at, "back", [20, 18]));
    const { s, d } = solved(source);
    expect(Object.entries(d.points).filter(([id]) => id.startsWith("p")).map(([id]) => s.points[id]!.map((x) => +x.toFixed(4)).join(",")).sort()).toEqual(["2,18", "2,2", "38,18", "38,2"]);
    const open = model(["a: [0, 0]", "b: [20, 0]", "c: [20, 10]"], ['front: line("a", "b")', 'right: line("b", "c")'], ['fix("front")', 'fix("c")']);
    expect(chainThrough(evaluated(open), written(evaluated(open)), "right")).toEqual({ links: [{ id: "front", reversed: false }, { id: "right", reversed: false }], closed: false });
    const made = solved(planned(open, (d, at) => offsetChain(d, at, "right", [17, 5])));
    // Written square to the originals' ends, which are free.
    expect(made.s.dof).toBe(2);
    near(made.s.points["p1"], [0, 3]);
    near(made.s.points["p2"], [17, 3]);
    near(made.s.points["p3"], [17, 10]);
  });

  test("keeps arcs about their centres, tangent chains exact, and copies a circle", () => {
    const slot = model(
      ["c1: [0, 0]", "c2: [20, 0]", "s1: [0, -5]", "s2: [20, -5]", "e2: [20, 5]", "e1: [0, 5]"],
      ['bottom: line("s1", "s2")', 'right: arc("c2", "s2", "e2")', 'top: line("e2", "e1")', 'left: arc("c1", "e1", "s1")'],
      ['fix("c1")', 'fix("c2")', 'horizontal("bottom")', 'tangent("bottom", "right")', 'tangent("right", "top")', 'tangent("top", "left")', 'tangent("left", "bottom")', 'radius("left", 5)'],
    );
    const source = planned(slot, (d, at) => offsetChain(d, at, "top", [10, 7]));
    expect(source).toContain('arc("c2", ');
    const { s, d } = solved(source);
    expect(s.dof).toBe(0);
    const ys = Object.entries(d.points).filter(([id]) => /^p\d/.test(id)).map(([id]) => s.points[id]![1]);
    for (const y of ys) expect(Math.abs(Math.abs(y) - 7)).toBeLessThan(1e-8);
    const hole = model(["m: [0, 0]"], ['hole: circle("m", 5)'], ['fix("hole")']);
    const ring = solved(planned(hole, (d, at) => offsetChain(d, at, "hole", [8, 0])));
    expect(ring.s.radii["circle1"]).toBeCloseTo(8, 8);
  });
});

describe("chains", () => {
  const through = (source: string, id: string) => {
    const d = evaluated(source);
    const { links, closed } = chainThrough(d, written(d), id);
    return { ids: links.map((l) => l.id), reversed: links.filter((l) => l.reversed).map((l) => l.id), closed };
  };

  test("a closed chain runs round from the curve, whichever it is", () => {
    const rect = model(RECT_POINTS, RECT_CURVES, RECT);
    expect(through(rect, "front")).toEqual({ ids: ["front", "right", "back", "left"], reversed: [], closed: true });
    expect(through(rect, "back")).toEqual({ ids: ["back", "left", "front", "right"], reversed: [], closed: true });
  });

  test("a curve drawn the other way round is run backwards", () => {
    const source = model(["a: [0, 0]", "b: [10, 0]", "c: [10, 6]"], ['first: line("a", "b")', 'second: line("c", "b")'], []);
    expect(through(source, "first")).toEqual({ ids: ["first", "second"], reversed: ["second"], closed: false });
    // It runs on from the curve it starts at, the other way round from the other one.
    expect(through(source, "second")).toEqual({ ids: ["second", "first"], reversed: ["first"], closed: false });
  });

  test("an open chain goes up to where none or several go on", () => {
    const points = ["a: [0, 0]", "b: [10, 0]", "c: [10, 6]", "d: [20, 6]", "e: [10, -6]", "f: [-5, 0]"];
    const source = model(points, ['ab: line("a", "b")', 'bc: line("b", "c")', 'cd: line("c", "d")', 'be: line("b", "e")', 'fa: line("f", "a")']);
    // Three lines meet at b: the chain stops there, on both sides.
    expect(through(source, "ab").ids).toEqual(["fa", "ab"]);
    expect(through(source, "bc").ids).toEqual(["bc", "cd"]);
    expect(through(source, "be").ids).toEqual(["be"]);
    expect(through(source, "cd").closed).toBe(false);
  });

  test("arcs and lines chain, a circle or a lone line is a chain of its own", () => {
    const slot = model(
      ["c1: [0, 0]", "c2: [20, 0]", "s1: [0, -5]", "s2: [20, -5]", "e2: [20, 5]", "e1: [0, 5]", "m: [40, 0]", "x: [50, 0]", "y: [50, 9]"],
      ['bottom: line("s1", "s2")', 'right: arc("c2", "s2", "e2")', 'top: line("e2", "e1")', 'left: arc("c1", "e1", "s1")', 'hole: circle("m", 2)', 'lone: line("x", "y")'],
    );
    expect(through(slot, "top")).toEqual({ ids: ["top", "left", "bottom", "right"], reversed: [], closed: true });
    expect(through(slot, "hole")).toEqual({ ids: ["hole"], reversed: [], closed: true });
    expect(through(slot, "lone")).toEqual({ ids: ["lone"], reversed: [], closed: false });
  });

  test("construction curves chain with construction curves only", () => {
    const source = model(["a: [0, 0]", "b: [10, 0]", "c: [10, 6]", "d: [20, 6]"], ['ab: line("a", "b")', 'bc: line("b", "c", { construction: true })', 'cd: line("c", "d", { construction: true })']);
    expect(through(source, "ab").ids).toEqual(["ab"]);
    expect(through(source, "bc").ids).toEqual(["bc", "cd"]);
  });

  test("projected curves chain where their ends lie together, drawn ones by the points they share", () => {
    const point = (x: number, y: number): library.Point => [x, y];
    const d: library.Drawing = {
      points: { "edge1.start": point(0, 0), "edge1.end": point(10, 0), "edge2.start": point(10, 0), "edge2.end": point(10, 5), p: point(10, 5), q: point(14, 8), r: point(10.5, 5), s: point(20, 20) },
      curves: {
        edge1: { kind: "line", points: ["edge1.start", "edge1.end"], projected: true },
        edge2: { kind: "line", points: ["edge2.start", "edge2.end"], projected: true },
        up: library.line("p", "q"),
        near: library.line("r", "s"),
      },
      constraints: [],
    };
    const ids = (id: string) => chainThrough(d, written(d), id).links.map((l) => l.id);
    // Along the projected edges and on to the drawn line from the corner where one is, not to one that only lies near it.
    expect(ids("edge1")).toEqual(["edge1", "edge2", "up"]);
    expect(ids("near")).toEqual(["near"]);
    // A projected point that has no place, e.g. of a broken reference, joins nothing.
    const broken = { ...d, points: { ...d.points, "edge2.start": undefined as never } };
    expect(chainThrough(broken, written(broken), "edge1").links.map((l) => l.id)).toEqual(["edge1"]);
  });
});

describe("removing a chain", () => {
  const rect = model([...RECT_POINTS, "m: [50, 10]", "n: [60, 10]", "t: [20, 30]"], [...RECT_CURVES, 'hole: circle("m", 3)', 'tail: line("m", "n")', 'post: line("c", "t")'], [...RECT, 'horizontal("tail")', 'equal("front", "back")', 'tangent("hole", "tail")']);

  test("takes the curves, the points nothing else uses and the constraints on them, in one change", () => {
    const d = evaluated(rect);
    const code = codeOf(rect);
    const source = applyToText(rect, changeEdits(code, rect, removeCurves(d, written(d), code, ["front", "right", "back", "left"]))!);
    for (const gone of ["front:", "right:", "back:", "left:", "a:", "b:", "o:", "fix(", "equal(", 'horizontal("front")', "distance("]) expect(source).not.toContain(gone);
    // The corner where the post joins goes on being the post's, as does what is not in the chain.
    expect(source).toContain('post: line("c", "t")');
    expect(source).toContain("c: [0, 20]");
    expect(source).toContain('hole: circle("m", 3)');
    expect(source).toContain('horizontal("tail")');
    expect(source).toContain('tangent("hole", "tail")');
  });

  test("equals deleting its curves one after the other, and an offset loses the pairs of the curves that go", () => {
    const copies = model(
      ["a: [0, 0]", "b: [10, 0]", "c: [10, 5]", "p: [0, 2]", "q: [8, 2]", "r: [8, 5]"],
      ['front: line("a", "b")', 'right: line("b", "c")', 'f: line("p", "q")', 'g: line("q", "r")'],
      ['offset({ f: "front", g: "right" }, 2, { at: [1, 1] })'],
    );
    const d = evaluated(copies);
    const code = codeOf(copies);
    const both = applyToText(copies, changeEdits(code, copies, removeCurves(d, written(d), code, ["front", "right"]))!);
    expect(both).not.toContain("offset(");
    expect(both).toContain('f: line("p", "q")');
    const one = applyToText(copies, changeEdits(code, copies, removeCurves(d, written(d), code, ["front"]))!);
    expect(one).toContain('offset({ g: "right" }, 2');
  });

  test("projected curves of it go as a removed projection does, what is drawn on their points staying", () => {
    const point = (x: number, y: number): library.Point => [x, y];
    const source = model(["p: [10, 8]", "q: [16, 8]"], ['edge1: project(body1, ref.edge)', 'edge2: project(body1, ref.other)', 'up: line("edge2.end", "p")', 'side: line("p", "q")'], ['vertical("up")', 'horizontal("edge1")', 'distance("edge2.end", "p", 8)', 'horizontal("side")']);
    const d: library.Drawing = {
      points: { p: point(10, 8), q: point(16, 8), "edge1.start": point(0, 0), "edge1.end": point(10, 0), "edge2.start": point(10, 0), "edge2.end": point(10, 0) },
      curves: {
        edge1: { kind: "line", points: ["edge1.start", "edge1.end"], projected: true },
        edge2: { kind: "line", points: ["edge2.start", "edge2.end"], projected: true },
        up: library.line("edge2.end", "p"),
        side: library.line("p", "q"),
      },
      constraints: [library.vertical("up"), library.horizontal("edge1"), library.distance("edge2.end", "p", 8), library.horizontal("side")],
    };
    const code = codeOf(source);
    // The chain: both edges and the line up from the corner, which is one with the first one's end. The line up goes with them.
    const out = applyToText(source, changeEdits(code, source, removeCurves(d, written(d), code, ["edge1", "edge2", "up"]))!);
    expect(out).not.toContain("edge");
    expect(out).not.toContain("up:");
    expect(out).not.toContain("vertical(");
    // What is beside stays, and so does a dimension from the projection's end, on a point of its own.
    expect(out).toContain('side: line("p", "q")');
    expect(out).toContain('horizontal("side")');
    expect(out).toContain('distance("p1", "p", 8)');
    expect(out).toContain("p1: [10, 0]");
    // Without the line up, it stays too, on that point.
    const kept = applyToText(source, changeEdits(code, source, removeCurves(d, written(d), code, ["edge1", "edge2"]))!);
    expect(kept).not.toContain("edge");
    expect(kept).toContain('up: line("p1", "p")');
    expect(kept).toContain('distance("p1", "p", 8)');
  });
});

describe("mirror", () => {
  const start = model(["x: [0, -10]", "y: [0, 10]", "a: [0, 0]", "b: [8, 0]", "c: [8, 6]"], ['axis: line("x", "y", { construction: true })', 'front: line("a", "b")', 'up: line("b", "c")', 'hole: circle("c", 2)'], ['fix("axis")', 'fix("b")', 'fix("hole")', 'horizontal("front")']);

  test("mirrors curves about a line, sharing points on it, symmetric to the originals", () => {
    let source = planned(start, (d, at) => mirrorItem(d, at, "axis", { kind: "curve", id: "front" }));
    expect(source).toContain('line1: line("a", "p1")');
    expect(source).toContain('on("a", "axis")');
    expect(source).toContain('symmetric("b", "p1", "axis")');
    // The point the second curve shares is mirrored once.
    source = planned(source, (d, at) => mirrorItem(d, at, "axis", { kind: "curve", id: "up" }));
    expect(source).toContain('line2: line("p1", "p2")');
    source = planned(source, (d, at) => mirrorItem(d, at, "axis", { kind: "curve", id: "hole" }));
    expect(source).toContain('circle1: circle("p2", 2)');
    expect(source).toContain('equal("hole", "circle1")');
    const { s } = solved(source);
    near(s.points["p1"], [-8, 0]);
    near(s.points["p2"], [-8, 6]);
    expect(s.radii["circle1"]).toBeCloseTo(2, 8);
    expect(s.dof).toBe(0);
    expect(refused(source, (d, at) => mirrorItem(d, at, "axis", { kind: "curve", id: "up" }))).toContain("mirrored already");
    expect(refused(source, (d, at) => mirrorItem(d, at, "axis", { kind: "curve", id: "axis" }))).toContain("mirror line");
  });

  test("mirrors a free arc without a redundant constraint", () => {
    const free = model(["x: [0, -10]", "y: [0, 10]", "m: [10, 0]", "s: [15, 0]", "e: [10, 5]"], ['axis: line("x", "y")', 'bend: arc("m", "s", "e")'], ['fix("axis")']);
    expect(solved(planned(free, (d, at) => mirrorItem(d, at, "axis", { kind: "curve", id: "bend" }))).s.dof).toBe(5);
  });

  test("turns an arc the other way round", () => {
    const arc = model(["x: [0, -10]", "y: [0, 10]", "m: [10, 0]", "s: [15, 0]", "e: [10, 5]"], ['axis: line("x", "y")', 'bend: arc("m", "s", "e")'], ['fix("axis")', 'fix("bend")']);
    const source = planned(arc, (d, at) => mirrorItem(d, at, "axis", { kind: "curve", id: "bend" }));
    expect(source).toContain('arc1: arc("p1", "p3", "p2")');
    const { s } = solved(source);
    near(s.points["p2"], [-15, 0]);
    near(s.points["p3"], [-10, 5]);
    expect(s.dof).toBe(0);
  });
});

describe("projections", () => {
  /** As the sketch builds it: `edge1` projected from (0, 0) to (10, 0). */
  const projected = (d: library.Drawing): library.Drawing => ({ ...d, points: { ...d.points, "edge1.start": [0, 0], "edge1.end": [10, 0] }, curves: { ...d.curves, edge1: { kind: "line", points: ["edge1.start", "edge1.end"], projected: true } } });
  const source = model(["p: [10, 8]"], ['edge1: project(body1, ref.edge)', 'up: line("edge1.end", "p")', 'copy: line("p", "q")'].slice(0, 2), ['vertical("up")', 'horizontal("edge1")', 'distance("edge1.end", "p", 8)']);

  test("removing one leaves what is on its points on points of their own", () => {
    const d = projected({ points: { p: [10, 8] }, curves: { up: library.line("edge1.end", "p") }, constraints: [library.vertical("up"), library.horizontal("edge1"), library.distance("edge1.end", "p", 8)] });
    const out = applied(source, detach(d, written(d), "edge1"));
    expect(out).not.toContain("edge1");
    expect(out).toContain('up: line("p1", "p")');
    expect(out).toContain('distance("p1", "p", 8)');
    expect(out).toContain("p1: [10, 0]");
    expect(out).not.toContain("horizontal(");
  });

  test("deleting one that didn't build takes what is on its points", () => {
    const out = applyToText(source, deleteEdits(codeOf(source), { kind: "point", id: "edge1.end" }));
    expect(out).not.toContain("edge1");
    expect(out).not.toContain("up:");
    expect(out).not.toContain("vertical(");
  });

  test("deleting an offset's curve takes its pair, and the offset with its last", () => {
    const start = model(["a: [0, 0]", "b: [10, 0]", "c: [10, 5]", "p: [0, 2]", "q: [8, 2]", "r: [8, 5]"], ['front: line("a", "b")', 'right: line("b", "c")', 'f: line("p", "q")', 'g: line("q", "r")'], ['offset({ f: "front", g: "right" }, 2, { at: [1, 1] })']);
    const one = applyToText(start, deleteEdits(codeOf(start), { kind: "curve", id: "f" }));
    expect(one).toContain('offset({ g: "right" }, 2');
    const none = applyToText(one, deleteEdits(codeOf(one), { kind: "curve", id: "right" }));
    expect(none).not.toContain("offset(");
  });
});
