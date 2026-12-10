/**
 * "Edit in sketch" (research/28, "Existing profiles"): a sketch's `rect`, `circle`, `polygon` or
 * `points` profile becomes a `drawing()` that solves to the same geometry, with its segments' ids,
 * its values as the expressions they were, and no redundant or conflicting constraint.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { init_planegcs_module } from "@salusoft89/planegcs";
import * as library from "@patchwork-cad/features/drawing";
import { beforeAll, describe, expect, test } from "vitest";
import { analyze } from "../src/model/analyze.ts";
import { convertedProfile, drawingCode, drawingEdits } from "../src/model/drawing.ts";
import { applyToText } from "../src/model/splice.ts";

beforeAll(async () => {
  const wasm = createRequire(import.meta.url).resolve("@salusoft89/planegcs").replace(/dist\/.*$/, "dist/planegcs_dist/planegcs.wasm");
  const options = library.planeGCSOptions(readFileSync(wasm));
  library.setPlaneGCS(await init_planegcs_module(options as never), options.memory());
});

/** A model of one sketch with this profile, in a function of parameters, importing the profile's own function only. */
const model = (profile: string, imports = "sketch, plane, rect", params = "x, w, d, r, corner") => `import { ${imports} } from "@patchwork-cad/features";
export default function main({ ${params} }) {
  const sketch1 = sketch({
    plane: plane("XY"),
    profile: ${profile},
  });
  return sketch1;
}
`;

/** What the dialog writes where the profile is: the model's code afterwards. */
function converted(profile: string, imports?: string, params?: string): string {
  const source = model(profile, imports, params);
  const a = analyze(source);
  return applyToText(source, drawingEdits(a.calls.find((c) => c.type === "sketch")!, a, source));
}

/** The drawing the converted model's code makes, for these parameters. */
function evaluated(source: string, params: Record<string, unknown> = {}): library.Drawing {
  const a = analyze(source);
  const code = drawingCode(a.calls.find((c) => c.type === "sketch")!, a);
  expect(code).toBeDefined();
  // As the module binds them: the library's functions by the names they are imported as, which `main`'s parameters hide.
  const imports = [...a.imports].map(([local, imported]) => [local, imported === "circle" ? library.circleCurve : (library as Record<string, unknown>)[imported]] as const);
  const values = { x: 0, w: 0, d: 0, r: 0, corner: [0, 0], ...params };
  const inside = new Function(...imports.map(([local]) => local), `return function (${Object.keys(values).join(", ")}) { return ${source.slice(code!.call.start, code!.call.end)}; };`)(...imports.map(([, f]) => f)) as (...args: unknown[]) => library.Drawing;
  return inside(...Object.values(values));
}

/** The drawing solved, which must work without redundant or conflicting constraints. */
function solved(source: string, params?: Record<string, unknown>) {
  const d = evaluated(source, params);
  const s = library.solveDrawing(d);
  expect(s.failed).toBeUndefined();
  expect(s.warnings).toEqual([]);
  return { d, s };
}

const lines = (source: string, params?: Record<string, unknown>) => {
  const { d, s } = solved(source, params);
  return Object.fromEntries([...library.drawingLines({ ...d, solution: s })].map(([id, [from, to]]) => [id, [from.map(round), to.map(round)]]));
};
const round = (x: number) => Math.round(x * 1e9) / 1e9 + 0;

describe("a rectangle", () => {
  test("becomes a dimensioned drawing with its segments' ids and imports what it uses", () => {
    const after = converted("rect({ from: [2, 3], to: [22, 13] })");
    expect(after).toContain("    profile: drawing({\n      points: {\n        o: [2, 3],\n");
    expect(after).toContain("      ],\n    }),\n  });");
    expect(after).toContain('import { sketch, plane, rect, line, fix, horizontal, vertical, distance, drawing } from "@patchwork-cad/features";');
    const code = drawingCode(analyze(after).calls.find((c) => c.type === "sketch")!, analyze(after))!;
    expect([...code.points.keys()]).toEqual(["o", "a", "b", "c"]);
    expect([...code.curves.keys()]).toEqual(["front", "right", "back", "left"]);
    expect(code.constraints?.map((c) => c.key)).toEqual(['fix("o")', 'horizontal("front")', 'horizontal("back")', 'vertical("left")', 'vertical("right")', 'distance("o", "a")', 'distance("a", "b")']);
    expect(after).toContain('distance("o", "a", 20)');
    expect(after).toContain('distance("a", "b", 10)');
  });

  test("solves to the rectangle's sides, front from its low y, also with its corners the other way round", () => {
    expect(lines(converted("rect({ from: [2, 3], to: [22, 13] })"))).toEqual({
      front: [[2, 3], [22, 3]],
      right: [[22, 3], [22, 13]],
      back: [[22, 13], [2, 13]],
      left: [[2, 13], [2, 3]],
    });
    expect(lines(converted("rect({ from: [22, 13], to: [2, 3] })"))["front"]).toEqual([[22, 13], [2, 13]]);
  });

  test("keeps its values as expressions: parameters, a variable's elements, a corner written as one", () => {
    const after = converted("rect({ from: [x, 0], to: [x + w, d * 2] })");
    expect(after).toContain('distance("o", "a", (x + w) - x)');
    expect(after).toContain('distance("a", "b", d * 2)');
    expect(lines(after, { x: 5, w: 10, d: 3 })).toEqual({ front: [[5, 0], [15, 0]], right: [[15, 0], [15, 6]], back: [[15, 6], [5, 6]], left: [[5, 6], [5, 0]] });
    // The same parameters later scale it, which the drawing's own values follow.
    expect(lines(after, { x: 0, w: 4, d: 1 })["right"]).toEqual([[4, 0], [4, 2]]);

    const corners = converted("rect({ from: corner, to: [10, 8] })");
    expect(corners).toContain("o: [corner[0], corner[1]]");
    expect(lines(corners, { corner: [1, 2] })["front"]).toEqual([[1, 2], [10, 2]]);
  });
});

describe("a circle", () => {
  test("is fixed at its centre and keeps its radius, under the id it has", () => {
    const after = converted("circle({ center: [4, -2], radius: 5 })", "sketch, plane, circle");
    expect(after).toContain('o: [4, -2]');
    expect(after).toContain('c: circle("o", 5)');
    expect(after).toContain('radius("c", 5)');
    const { d, s } = solved(after);
    expect(s.points["o"]).toEqual([4, -2]);
    expect(s.radii["c"]).toBeCloseTo(5, 9);
    expect(Object.keys(d.curves)).toEqual(["c"]);

    const named = converted('circle({ center: [w, d], radius: r / 2, id: "hole" })', "sketch, plane, circle");
    expect(Object.keys(evaluated(named).curves)).toEqual(["hole"]);
    expect(solved(named, { w: 3, d: 4, r: 10 }).s.radii["hole"]).toBeCloseTo(5, 9);
    expect(solved(named, { w: 3, d: 4, r: 10 }).s.points["o"]).toEqual([3, 4]);
  });

  test("leaves its centre's id to a curve called o", () => {
    const after = converted('circle({ center: [0, 0], radius: 2, id: "o" })', "sketch, plane, circle");
    expect(Object.keys(evaluated(after).points)).toEqual(["p1"]);
    expect(Object.keys(evaluated(after).curves)).toEqual(["o"]);
    solved(after);
  });
});

describe("a polygon", () => {
  test("keeps its segments' ids, each running to the next one's point, and its points free", () => {
    const after = converted("polygon({ a: [0, 0], b: [20, 0], c: [0, 10] })", "sketch, plane, polygon");
    const code = drawingCode(analyze(after).calls.find((c) => c.type === "sketch")!, analyze(after))!;
    expect([...code.points.keys()]).toEqual(["p1", "p2", "p3"]);
    expect([...code.curves.keys()]).toEqual(["a", "b", "c"]);
    expect(code.constraints).toBeUndefined();
    expect(lines(after)).toEqual({ a: [[0, 0], [20, 0]], b: [[20, 0], [0, 10]], c: [[0, 10], [0, 0]] });
  });

  test("keeps its values as expressions, and a segment called p1 doesn't share its point's id", () => {
    const after = converted("polygon({ p1: [x, 0], p2: [x + w, 0], q: [x, d] })", "sketch, plane, polygon");
    expect(after).toContain("p4: [x + w, 0]");
    expect(lines(after, { x: 1, w: 5, d: 2 })).toEqual({ p1: [[1, 0], [6, 0]], p2: [[6, 0], [1, 2]], q: [[1, 2], [1, 0]] });
  });
});

describe("points", () => {
  test("keep their ids and their values as expressions, with no curves", () => {
    const after = converted("points({ o: [0, 0], a: [x + 20, 5] })", "sketch, plane, points");
    const { d, s } = solved(after, { x: 1 });
    expect(Object.keys(d.curves)).toEqual([]);
    expect(library.loosePoints({ ...d, solution: s })).toEqual({ o: [0, 0], a: [21, 5] });
    expect(after).not.toContain("curves");
    expect(after).not.toContain("constraints");
  });
});

describe("a name the model binds otherwise", () => {
  test("a parameter radius doesn't hide the function the converted circle calls: it is imported as radius_", () => {
    const after = converted("circle({ center: [0, 0], radius })", "sketch, plane, circle", "radius");
    expect(after).toContain('import { sketch, plane, circle, fix, radius as radius_, drawing } from "@patchwork-cad/features";');
    expect(after).toContain('radius_("c", radius),');
    expect(after).toContain('c: circle("o", radius),');
    expect(solved(after, { radius: 7 }).s.radii["c"]).toBeCloseTo(7, 9);
  });

  test("parameters distance and line hide neither a converted rectangle's dimensions nor its sides", () => {
    const after = converted("rect({ from: [0, 0], to: [distance, line] })", "sketch, plane, rect", "distance, line");
    expect(after).toContain('import { sketch, plane, rect, line as line_, fix, horizontal, vertical, distance as distance_, drawing } from "@patchwork-cad/features";');
    expect(after).toContain('distance_("o", "a", distance)');
    expect(after).toContain('front: line_("o", "a")');
    expect(lines(after, { distance: 6, line: 2 })["right"]).toEqual([[6, 0], [6, 2]]);
  });

  test("a new drawing, which a profile that isn't converted becomes, calls them by the same names", () => {
    const after = converted('text("Text", { size: 10 })', "sketch, plane, text", "distance, fix");
    expect(after).toContain('distance_("o", "a", 40, { at: [20, -6] })');
    expect(after).toContain('fix_("o")');
    solved(after, { distance: 1, fix: 1 });
  });

  test("a function imported under another name keeps it, and nothing is imported twice", () => {
    const after = converted("circle({ center: [0, 0], radius: 3 })", "sketch, plane, circle, radius as rad", "radius");
    expect(after).toContain('rad("c", 3),');
    expect(after).not.toContain("radius_");
    solved(after, { radius: 1 });
  });
});

describe("what isn't converted", () => {
  const code = (profile: string) => {
    const source = model(profile);
    const a = analyze(source);
    return convertedProfile(a.calls.find((c) => c.type === "sketch")!.props!.find((p) => p.key === "profile")!.node, source, "  ");
  };

  test("is every other profile, and one that isn't written as an object literal with plain ids", () => {
    expect(code('text("Text", { size: 10 })')).toBeUndefined();
    expect(code("drawing()")).toBeUndefined();
    expect(code('svg("<svg/>")')).toBeUndefined();
    expect(code("rect(box)")).toBeUndefined();
    expect(code("rect({ from: [0, 0, 0], to: [1, 1] })")).toBeUndefined();
    expect(code("polygon({ ...ring })")).toBeUndefined();
    expect(code("polygon({ [id]: [0, 0], b: [1, 0], c: [0, 1] })")).toBeUndefined();
    expect(code("polygon({ a: [0, 0], b: [1, 0] })")).toBeUndefined();
    expect(code("points({})")).toBeUndefined();
    expect(code('circle({ center: [0, 0], radius: 1, id: name })')).toBeUndefined();
  });

  test("is a new drawing instead, which the dialog's choice of drawing writes", () => {
    const after = converted('text("Text", { size: 10 })', "sketch, plane, text");
    expect(after).toContain('distance("o", "a", 40, { at: [20, -6] })');
  });
});
