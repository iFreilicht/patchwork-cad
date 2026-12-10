/** A drawing's code (research/28): where its items are written, and the splices that drags, label moves and fields write. */
import { expect, test } from "vitest";
import { analyze } from "../src/model/analyze.ts";
import { addEdits, constructionEdits, coordinateEdit, deleteEdits, drawingCode, freshId, idsOf, itemAt, itemSpan, labelEdit, mergeEdits, positionEdits, sampleDrawing, valueEdit } from "../src/model/drawing.ts";
import { applyToText } from "../src/model/splice.ts";
import { dimensionOf, extensionArc, type P2 } from "../src/components/editor/sketchGeometry.ts";
import { angle, arc, circleCurve, diameter, distance, horizontalDistance, line, radius, type Drawing } from "@patchwork-cad/features/drawing";

const SOURCE = `import { sketch, plane, drawing, line, circle, fix, horizontal, distance, diameter } from "@patchwork-cad/features";
export default function main({ w }) {
  const sketch1 = sketch({
    plane: plane("XY"),
    profile: drawing({
      points: { o: [0, 0], a: [40.31, -0.2], m: [w / 2, 5] },
      curves: { front: line("o", "a"), hole: circle("m", 4) },
      constraints: [fix("o"), horizontal("front"), distance("o", "a", w), diameter("hole", { at: [3, 4] })],
    }),
  });
  return sketch1;
}
`;

const codeOf = (source: string) => {
  const a = analyze(source);
  return drawingCode(a.calls.find((c) => c.type === "sketch")!, a)!;
};

test("a drawing's points, curves and constraints are found where they are written", () => {
  const code = codeOf(SOURCE);
  expect([...code.points.keys()]).toEqual(["o", "a", "m"]);
  expect([...code.curves.keys()]).toEqual(["front", "hole"]);
  expect(code.constraints?.map((c) => SOURCE.slice(c.span.start, c.span.end))).toEqual(['fix("o")', 'horizontal("front")', 'distance("o", "a", w)', 'diameter("hole", { at: [3, 4] })']);
  const at = (text: string) => SOURCE.indexOf(text) + 1;
  expect(itemAt(code, at('"front"),'))).toEqual({ kind: "constraint", index: 1 });
  expect(itemAt(code, at('line("o"'))).toEqual({ kind: "curve", id: "front" });
  expect(itemAt(code, at("40.31"))).toEqual({ kind: "point", id: "a" });
  expect(itemAt(code, at("points:"))).toBeUndefined();
  expect(SOURCE.slice(itemSpan(code, { kind: "point", id: "m" })!.start, itemSpan(code, { kind: "point", id: "m" })!.end)).toBe("m: [w / 2, 5]");
});

test("a drag writes the points it moved, to 1e-4, and circles' radii, but no expressions", () => {
  const code = codeOf(SOURCE);
  const edits = positionEdits(code, SOURCE, { a: [40.123456, 3.00004], o: [0, 0], m: [9, 9] }, { hole: 6.5 });
  const after = applyToText(SOURCE, edits);
  // o didn't change as printed; m is written with an expression, which a drag doesn't overwrite.
  expect(after).toContain("points: { o: [0, 0], a: [40.1235, 3], m: [w / 2, 5] }");
  expect(after).toContain('hole: circle("m", 6.5)');
});

test("a dimension's label is moved by its at option, which is added where it has none", () => {
  const code = codeOf(SOURCE);
  expect(applyToText(SOURCE, labelEdit(code, 2, [20, -8]))).toContain('distance("o", "a", w, { at: [20, -8] })');
  expect(applyToText(SOURCE, labelEdit(code, 3, [7.25, 1]))).toContain('diameter("hole", { at: [7.25, 1] })');
});

test("a dimension's value is set, added to a driven one, and removed to drive it no more", () => {
  const code = codeOf(SOURCE);
  expect(applyToText(SOURCE, valueEdit(code, 2, 2, "w + 2"))).toContain('distance("o", "a", w + 2)');
  expect(applyToText(SOURCE, valueEdit(code, 2, 2, ""))).toContain('distance("o", "a"),');
  expect(applyToText(SOURCE, valueEdit(code, 3, 1, "8"))).toContain('diameter("hole", 8, { at: [3, 4] })');
  expect(applyToText(SOURCE, coordinateEdit(code, "m", 1, "6"))).toContain("m: [w / 2, 6]");
});

test("a new drawing is a dimensioned rectangle, each item on a line of its own, that parses", () => {
  const text = sampleDrawing("    ");
  expect(text.split("\n")).toHaveLength(23);
  const source = SOURCE.replace(/drawing\(\{[\s\S]*?\n {4}\}\)/, text);
  const code = codeOf(source);
  expect([...code.points.keys()]).toEqual(["o", "a", "b", "c"]);
  expect(code.constraints).toHaveLength(7);
});

test("a dimension's line runs on to its label where the label lies beyond its arrows", () => {
  const at = { points: { o: [0, 0], a: [40, 0], b: [40, 24] } as Record<string, P2>, radii: {} };
  const d = (c: Drawing["constraints"][number]): Drawing => ({ points: at.points, curves: { front: line("o", "a"), right: line("a", "b") }, constraints: [c] });
  // Each segment's ends; the label is the end of one of them.
  const reaches = (c: Drawing["constraints"][number]) => {
    const shape = dimensionOf(d(c), 0, at, 40, false, 6)!;
    return shape.lines.some(([p, q]) => [p, q].some((x) => Math.hypot(x[0] - shape.label[0], x[1] - shape.label[1]) < 1e-9) || Math.abs((q[0] - p[0]) * (shape.label[1] - p[1]) - (q[1] - p[1]) * (shape.label[0] - p[0])) < 1e-9 && (shape.label[0] - p[0]) * (shape.label[0] - q[0]) + (shape.label[1] - p[1]) * (shape.label[1] - q[1]) <= 0);
  };
  for (const label of [[20, -6], [-30, -20], [90, 10]] as P2[]) {
    expect(reaches(distance("o", "a", 40, { at: label }))).toBe(true);
    expect(reaches(horizontalDistance("o", "a", 40, { at: label }))).toBe(true);
    expect(reaches(distance("b", "front", 24, { at: label }))).toBe(true);
  }
  expect(reaches(angle("front", "right", 90, { at: [-10, -10] }))).toBe(true);
  expect(reaches(angle("front", "right", 90, { at: [5, 5] }))).toBe(true);
});

test("an angle's arc is joined to a line it lies beyond by a line on from the line's nearer end to a little past the arc", () => {
  const points: Record<string, P2> = { o: [0, 0], a: [40, 0], c: [0, 24], f: [60, 10], g: [60, 30] };
  const at = { points, radii: {} };
  const curves = { front: line("o", "a"), left: line("o", "c"), right: line("a", "c"), far: line("f", "g") };
  // The lines that aren't the arc's, which have an end off its circle about `center` through `label`; rounded.
  const extensions = (refs: [string, string], label: P2, center: P2) => {
    const shape = dimensionOf({ points, curves, constraints: [angle(...refs, 90, { at: label })] }, 0, at, 90, false, 6)!;
    const r = Math.hypot(label[0] - center[0], label[1] - center[1]);
    const off = (p: P2) => Math.abs(Math.hypot(p[0] - center[0], p[1] - center[1]) - r) > 1e-9;
    return shape.lines.filter(([p, q]) => off(p) || off(q)).map((l) => l.map((p) => p.map((x) => Number(x.toFixed(6)) + 0)));
  };
  const ext = 6 * 0.15;
  const round = (x: number) => Number(x.toFixed(6));
  // On both lines: nothing more.
  expect(extensions(["front", "left"], [5, 5], [0, 0])).toEqual([]);
  // Beyond both: from each line's end, on along it.
  const r = Math.hypot(50, 50);
  expect(extensions(["front", "left"], [50, 50], [0, 0])).toEqual([[[40, 0], [round(r + ext), 0]], [[0, 24], [0, round(r + ext)]]]);
  // Beyond one's end, on the other side of the meeting point from it: from the end at the meeting point.
  expect(extensions(["front", "right"], [43, 4], [40, 0])).toEqual([[[40, 0], [round(45 + ext), 0]]]);
  // Short of a line that starts farther out than the arc: from its nearer end inwards, a little past the arc.
  expect(extensions(["front", "far"], [63, 4], [60, 0])).toEqual([[[40, 0], [round(65 + ext), 0]], [[60, 10], [60, round(5 - ext)]]]);
});

test("an extension arc runs along an arc's circle from its nearer end to where a dimension's line meets it, none on the arc", () => {
  const deg = (x: number) => (x * Math.PI) / 180;
  const run = (t: number) => extensionArc(deg(90), deg(180), deg(t))?.map((x) => Number((x / deg(1)).toFixed(6)) + 0);
  // An arc from 90 to 180 degrees: on it, at its ends, or a whole turn on.
  expect(run(135)).toBeUndefined();
  expect(run(180)).toBeUndefined();
  expect(run(90 + 360)).toBeUndefined();
  // Off it: from the end it is nearer to, on round to there.
  expect(run(40)).toEqual([90, 40]);
  expect(run(-80)).toEqual([180, 280]);
  expect(run(-80 + 720)).toEqual([180, 280]);
});

test("a radius or diameter dimension's arrow is joined to the arc's circle where its line meets the circle off the arc", () => {
  // A fillet of 5 about the origin, from 90 to 180 degrees, a three-quarter arc from 0 to 270 degrees, and a circle.
  const points: Record<string, P2> = { c: [0, 0], f: [0, 5], t: [-5, 0], e: [5, 0], s: [0, -5] };
  const at = { points, radii: { hole: 5 } };
  const curves = { fillet: arc("c", "f", "t"), wide: arc("c", "e", "s"), hole: circleCurve("c", 5) };
  const toward = (deg: number, r = 8): P2 => [r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180)];
  const shape = (c: Drawing["constraints"][number]) => dimensionOf({ points, curves, constraints: [c] }, 0, at, 5, false, 6)!;
  const round = (p: P2): P2 => [Number(p[0].toFixed(6)) + 0, Number(p[1].toFixed(6)) + 0];
  /** The lines after the dimension's own, its extension arcs, which all lie on the circle: the first's start and the last's end. */
  const extension = (c: Drawing["constraints"][number]) => {
    const lines = shape(c).lines.slice(1);
    for (const [p, q] of lines) for (const x of [p, q]) expect(Math.hypot(x[0], x[1])).toBeCloseTo(5, 9);
    return lines.length ? [round(lines[0]![0]), round(lines.at(-1)![1])] : [];
  };
  // On the arc's span, or on a circle, which has no ends: the line only, with no extension arc.
  expect(extension(radius("fillet", { at: toward(135) }))).toEqual([]);
  expect(extension(radius("wide", { at: toward(45) }))).toEqual([]);
  expect(extension(diameter("wide", { at: toward(45) }))).toEqual([]);
  expect(extension(radius("hole", { at: toward(-45) }))).toEqual([]);
  expect(extension(diameter("hole", { at: toward(-45) }))).toEqual([]);
  expect(shape(radius("fillet", { at: toward(135) })).lines).toHaveLength(1);
  // Off it: from the nearer end of the arc to where the arrow is.
  expect(extension(radius("fillet", { at: toward(40) }))).toEqual([[0, 5], round(toward(40, 5))]);
  expect(extension(radius("fillet", { at: toward(-80) }))).toEqual([[-5, 0], round(toward(-80, 5))]);
  expect(extension(radius("wide", { at: toward(-45) }))).toEqual([[0, -5], round(toward(-45, 5))]);
  // A diameter's arrows are on the circle at both ends of its line: each of them off the arc has an extension arc.
  expect(extension(diameter("fillet", { at: toward(-50) }))).toEqual([[-5, 0], round(toward(-50, 5))]);
  expect(extension(diameter("fillet", { at: toward(140) }))).toEqual([[0, 5], round(toward(-40, 5))]);
  const both = shape(diameter("fillet", { at: toward(20) })).lines.slice(1);
  expect(round(both[0]![0])).toEqual([0, 5]);
  expect(round(both.at(-1)![1])).toEqual(round(toward(200, 5)));
  expect(both.some(([, q]) => round(q).join() === round(toward(20, 5)).join())).toBe(true);
});

/** A sketch whose profile is `profile`, written at the usual depth. */
const withProfile = (profile: string) => `import { sketch, plane, drawing, line, circle, fix, horizontal, distance } from "@patchwork-cad/features";
export default function main() {
  const sketch1 = sketch({
    plane: plane("XY"),
    profile: ${profile},
  });
  return sketch1;
}
`;
const add = { points: { p1: [1.23456, -2], p2: [3, 4] }, curves: { line1: 'line("p1", "p2")' }, constraints: ['horizontal("line1")'] };

test("a tool's additions go on lines of their own after the last of their section, which is added where the drawing lacks it", () => {
  // A bare drawing() gets its argument, each section on lines of its own.
  const bare = withProfile("drawing()");
  const after = applyToText(bare, addEdits(codeOf(bare), bare, add));
  expect(after).toContain(`    profile: drawing({
      points: {
        p1: [1.2346, -2],
        p2: [3, 4],
      },
      curves: {
        line1: line("p1", "p2"),
      },
      constraints: [
        horizontal("line1"),
      ],
    }),`);
  // Written on lines, each goes on a line of its own; an empty section is filled; a missing one is added after the others.
  const lines = withProfile(`drawing({
      points: {
        o: [0, 0],
      },
      curves: {},
    })`);
  const added = applyToText(lines, addEdits(codeOf(lines), lines, add));
  expect(added).toContain(`      points: {
        o: [0, 0],
        p1: [1.2346, -2],
        p2: [3, 4],
      },
      curves: {
        line1: line("p1", "p2"),
      },
      constraints: [
        horizontal("line1"),
      ],
    })`);
  // Written on one line, it stays on one line.
  const added2 = applyToText(SOURCE, addEdits(codeOf(SOURCE), SOURCE, add));
  expect(added2).toContain('points: { o: [0, 0], a: [40.31, -0.2], m: [w / 2, 5], p1: [1.2346, -2], p2: [3, 4] }');
  expect(added2).toContain('constraints: [fix("o"), horizontal("front"), distance("o", "a", w), diameter("hole", { at: [3, 4] }), horizontal("line1")]');
  for (const source of [after, added, added2]) expect([...codeOf(source).curves.keys()]).toContain("line1");
  // A drawing of a variable isn't the editor's to add to.
  const variable = withProfile("drawing(d)");
  expect(addEdits(codeOf(variable), variable, add)).toEqual([]);
});

test("new ids are the first free of their kind, among points and curves", () => {
  const taken = idsOf(codeOf(SOURCE));
  taken.add("p1");
  taken.add("line1");
  expect([freshId(taken, "p"), freshId(taken, "p"), freshId(taken, "line")]).toEqual(["p2", "p3", "line2"]);
});

const PLATE = withProfile(`drawing({
      points: {
        o: [0, 0],
        a: [40, 0],
        b: [40, 24],
        c: [0, 24],
        m: [20, 12],
      },
      curves: {
        front: line("o", "a"),
        right: line("a", "b"),
        back: line("b", "c"),
        left: line("c", "o"),
        hole: circle("m", 4),
      },
      constraints: [
        fix("o"),
        horizontal("front"),
        horizontal("back"),
        distance("o", "a", 40),
        distance("m", "back", 12),
        diameter("hole", 8),
      ],
    })`);

test("deleting takes what goes with it: a curve its points nothing else uses, a point its curves, and either the constraints on what goes", () => {
  const code = codeOf(PLATE);
  const remains = (source: string) => {
    const c = codeOf(source);
    return { points: [...c.points.keys()], curves: [...c.curves.keys()], constraints: c.constraints?.map((x) => x.key) };
  };
  // The hole takes its centre, and the dimensions on either.
  expect(remains(applyToText(PLATE, deleteEdits(code, { kind: "curve", id: "hole" })))).toEqual({ points: ["o", "a", "b", "c"], curves: ["front", "right", "back", "left"], constraints: ['fix("o")', 'horizontal("front")', 'horizontal("back")', 'distance("o", "a")'] });
  // A corner takes the sides on it; their other ends stay, as other sides use them.
  expect(remains(applyToText(PLATE, deleteEdits(code, { kind: "point", id: "b" })))).toEqual({ points: ["o", "a", "c", "m"], curves: ["front", "left", "hole"], constraints: ['fix("o")', 'horizontal("front")', 'distance("o", "a")', 'diameter("hole")'] });
  // A side alone takes nothing else but its constraints; the last constraint leaves the list well formed.
  const back = applyToText(PLATE, deleteEdits(code, { kind: "curve", id: "back" }));
  expect(remains(back)).toEqual({ points: ["o", "a", "b", "c", "m"], curves: ["front", "right", "left", "hole"], constraints: ['fix("o")', 'horizontal("front")', 'distance("o", "a")', 'diameter("hole")'] });
  expect(back).toContain(`        horizontal("front"),
        distance("o", "a", 40),
        diameter("hole", 8),
      ],`);
  expect(remains(applyToText(PLATE, deleteEdits(code, { kind: "constraint", index: 5 }))).constraints).toHaveLength(5);
});

test("deleting several items at once also takes the points their curves share, as deleting a chain does", () => {
  const code = codeOf(PLATE);
  const remains = (source: string) => {
    const c = codeOf(source);
    return { points: [...c.points.keys()], curves: [...c.curves.keys()], constraints: c.constraints?.map((x) => x.key) };
  };
  // One after the other, a side's ends stay for the next; together, those nothing else uses go with them.
  const chain = ["front", "right", "back", "left"].map((id): { kind: "curve"; id: string } => ({ kind: "curve", id }));
  expect(remains(applyToText(PLATE, deleteEdits(code, chain)))).toEqual({ points: ["m"], curves: ["hole"], constraints: ['diameter("hole")'] });
  // Two sides meeting at a corner leave the other ends, which the other sides use.
  expect(remains(applyToText(PLATE, deleteEdits(code, [{ kind: "curve", id: "right" }, { kind: "curve", id: "back" }]))).points).toEqual(["o", "a", "c", "m"]);
  // Of mixed items, each takes what it takes.
  expect(remains(applyToText(PLATE, deleteEdits(code, [{ kind: "curve", id: "hole" }, { kind: "constraint", index: 0 }]))).constraints).toEqual(['horizontal("front")', 'horizontal("back")', 'distance("o", "a")']);
});

test("merging points makes the uses of one the other's, and drops relations of the two alone", () => {
  const source = PLATE.replace('distance("m", "back", 12),', 'distance("m", "back", 12),\n        horizontal("c", "m"),');
  const a = analyze(source);
  const code = drawingCode(a.calls.find((c) => c.type === "sketch")!, a)!;
  const merged = applyToText(source, mergeEdits(code, a, "c", "m"));
  expect(merged).toContain('hole: circle("c", 4)');
  expect(merged).toContain('distance("c", "back", 12)');
  expect(merged).not.toContain("horizontal(\"c\", \"c\")");
  expect(merged).not.toContain("m: [20, 12]");
  expect([...codeOf(merged).points.keys()]).toEqual(["o", "a", "b", "c"]);
});

test("Construction toggles a curve's option, adding or removing its options", () => {
  const code = codeOf(PLATE);
  const on = applyToText(PLATE, constructionEdits(code, "front"));
  expect(on).toContain('front: line("o", "a", { construction: true })');
  expect(applyToText(on, constructionEdits(codeOf(on), "front"))).toBe(PLATE);
});
