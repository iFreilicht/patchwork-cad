/** A drawing's code (research/28): where its items are written, and the splices that drags, label moves and fields write. */
import { expect, test } from "vitest";
import { analyze } from "../src/model/analyze.ts";
import { coordinateEdit, drawingCode, itemAt, itemSpan, labelEdit, positionEdits, sampleDrawing, valueEdit } from "../src/model/drawing.ts";
import { applyToText } from "../src/model/splice.ts";
import { dimensionOf, type P2 } from "../src/components/editor/sketchGeometry.ts";
import { angle, distance, horizontalDistance, line, type Drawing } from "@patchwork-cad/features/drawing";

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
