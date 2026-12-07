/**
 * A drawing's code (research/28, "A drawing in code"): where each point, curve and constraint of a
 * sketch's `drawing({ points, curves, constraints })` is written, so that the view and the code pane
 * point at the same thing, and the edits a drag or a label move writes, as minimal splices.
 */
import type { ArrayExpression, CallExpression, Expression, ObjectExpression, Property, SpreadElement } from "acorn";
import { propertyKey, type Analysis, type FeatureCall, type Span } from "./analyze.ts";
import type { Edit } from "./splice.ts";

/** An item of a drawing: a point or curve by id, or a constraint by its index in the list. */
export type DrawingItem = { kind: "point" | "curve"; id: string } | { kind: "constraint"; index: number };

export const itemKey = (item: DrawingItem): string => (item.kind === "constraint" ? `constraint:${item.index}` : `${item.kind}:${item.id}`);

export interface DrawingCode {
  /** The `drawing(…)` call. */
  call: Span;
  /** Each point's `id: [x, y]` property, and its value. */
  points: Map<string, { span: Span; value: Span; node: Expression }>;
  /** Each curve's `id: line(…)` property, and its call, e.g. a circle's radius is its second argument. */
  curves: Map<string, { span: Span; call: CallExpression | undefined }>;
  /**
   * Each constraint's element of the list, in order, its call, and its key: the call as the library prints the
   * constraint, `distance("o", "a")`, which says which constraint it is when others are added before it. Undefined
   * where the list isn't a plain list.
   */
  constraints: { span: Span; call: CallExpression | undefined; key: string | undefined; ids: number }[] | undefined;
  /** The braces of the points' object and the constraints' list, to insert into. */
  pointsObject: Span | undefined;
  constraintsArray: Span | undefined;
}

const span = (n: { start: number; end: number }): Span => ({ start: n.start, end: n.end });

/** The `drawing(…)` call a sketch's profile is, if it is one: a call of the library's `drawing` with an object literal. */
export function drawingCode(call: FeatureCall, analysis: Analysis): DrawingCode | undefined {
  const profile = call.props?.find((p) => p.key === "profile")?.node;
  if (profile?.type !== "CallExpression" || profile.callee.type !== "Identifier" || analysis.imports.get(profile.callee.name) !== "drawing") return undefined;
  const arg = profile.arguments[0];
  const object = arg?.type === "ObjectExpression" ? arg : undefined;
  const member = (key: string) => object?.properties.find((p): p is Property => propertyKey(p) === key && p.type === "Property")?.value;
  const pointsNode = member("points");
  const curvesNode = member("curves");
  const constraintsNode = member("constraints");
  const entries = (node: unknown) => (node && (node as ObjectExpression).type === "ObjectExpression" ? (node as ObjectExpression).properties : []).flatMap((p: Property | SpreadElement) => {
    const key = propertyKey(p);
    return key !== undefined && p.type === "Property" ? [[key, p] as const] : [];
  });
  const points = new Map(entries(pointsNode).map(([key, p]) => [key, { span: span(p), value: span(p.value), node: p.value as Expression }]));
  const curves = new Map(entries(curvesNode).map(([key, p]) => [key, { span: span(p), call: p.value.type === "CallExpression" ? p.value : undefined }]));
  const list = constraintsNode?.type === "ArrayExpression" && !(constraintsNode as ArrayExpression).elements.some((e) => !e || e.type === "SpreadElement") ? (constraintsNode as ArrayExpression) : undefined;
  return {
    call: span(profile),
    points,
    curves,
    constraints: list?.elements.map((e) => {
      const call = e?.type === "CallExpression" ? e : undefined;
      const key = call ? keyOf(call, analysis) : undefined;
      return { span: span(e!), call, key: key?.text, ids: key?.ids ?? 0 };
    }),
    pointsObject: pointsNode?.type === "ObjectExpression" ? span(pointsNode) : undefined,
    constraintsArray: list ? span(list) : undefined,
  };
}

/** A constraint call's key, as `constraintCode` prints the constraint: the library function's name and its ids as far as they are written as strings, and how many those are. */
function keyOf(call: CallExpression, analysis: Analysis): { text: string; ids: number } | undefined {
  if (call.callee.type !== "Identifier") return undefined;
  const name = analysis.imports.get(call.callee.name) ?? call.callee.name;
  const ids: string[] = [];
  for (const a of call.arguments) {
    if (a.type !== "Literal" || typeof a.value !== "string") break;
    ids.push(JSON.stringify(a.value));
  }
  return { text: `${name}(${ids.join(", ")})`, ids: ids.length };
}

/** Where an item is written. */
export function itemSpan(code: DrawingCode, item: DrawingItem): Span | undefined {
  if (item.kind === "constraint") return code.constraints?.[item.index]?.span;
  return (item.kind === "point" ? code.points : code.curves).get(item.id)?.span;
}

/** The innermost item written at `offset`: a constraint, a curve or a point. */
export function itemAt(code: DrawingCode, offset: number): DrawingItem | undefined {
  const inside = (s: Span) => s.start <= offset && offset <= s.end;
  const constraint = code.constraints?.findIndex((c) => inside(c.span)) ?? -1;
  if (constraint >= 0) return { kind: "constraint", index: constraint };
  for (const [id, c] of code.curves) if (inside(c.span)) return { kind: "curve", id };
  for (const [id, p] of code.points) if (inside(p.span)) return { kind: "point", id };
  return undefined;
}

/** A coordinate as the editor writes it: to 1e-4, without trailing zeros (research/28, "Dragging"). */
export const printNumber = (x: number): string => String(Math.round(x * 1e4) / 1e4 + 0);

/**
 * The edits that write positions back after a drag: each point whose position changed, by more than
 * its printed precision, and each circle whose radius did. A point written as anything but a pair
 * of numbers, e.g. `[w, 0]`, is an expression, which a drag doesn't overwrite.
 */
export function positionEdits(code: DrawingCode, source: string, points: Readonly<Record<string, readonly number[]>>, radii: Readonly<Record<string, number>>): Edit[] {
  const edits: Edit[] = [];
  const literal = (e: Expression | SpreadElement | null | undefined) => e?.type === "Literal" && typeof e.value === "number" ? e.value : e?.type === "UnaryExpression" && e.operator === "-" && e.argument.type === "Literal" && typeof e.argument.value === "number" ? -e.argument.value : undefined;
  for (const [id, p] of Object.entries(points)) {
    const written = code.points.get(id);
    if (!written || written.node.type !== "ArrayExpression") continue;
    const [x, y] = written.node.elements.map(literal);
    if (x === undefined || y === undefined) continue;
    const text = `[${printNumber(p[0]!)}, ${printNumber(p[1]!)}]`;
    if (text !== `[${printNumber(x)}, ${printNumber(y)}]`) edits.push({ ...written.value, text });
  }
  for (const [id, r] of Object.entries(radii)) {
    const arg = code.curves.get(id)?.call?.arguments[1];
    if (!arg || literal(arg as Expression) === undefined) continue;
    const text = printNumber(r);
    if (source.slice(arg.start, arg.end) !== text && printNumber(literal(arg as Expression)!) !== text) edits.push({ start: arg.start, end: arg.end, text });
  }
  return edits;
}

/** The edit that moves a dimension's label to `at`: its `{ at }` option set, or added after its value or ids. */
export function labelEdit(code: DrawingCode, index: number, at: readonly number[]): Edit[] {
  const call = code.constraints?.[index]?.call;
  if (!call) return [];
  const text = `[${printNumber(at[0]!)}, ${printNumber(at[1]!)}]`;
  const last = call.arguments.at(-1);
  if (last?.type === "ObjectExpression") {
    const existing = last.properties.find((p): p is Property => p.type === "Property" && propertyKey(p) === "at");
    if (existing) return [{ start: existing.value.start, end: existing.value.end, text }];
    const end = last.properties.at(-1);
    return end ? [{ start: end.end, end: end.end, text: `, at: ${text}` }] : [{ start: last.start, end: last.end, text: `{ at: ${text} }` }];
  }
  return last ? [{ start: last.end, end: last.end, text: `, { at: ${text} }` }] : [];
}

/**
 * The edit that sets dimension `index`'s value to the expression `text`, after its `refs` ids; an
 * empty text makes it driven, without a value. `driven` says it has none now, as the build found.
 */
export function valueEdit(code: DrawingCode, index: number, refs: number, text: string, driven = false): Edit[] {
  const call = code.constraints?.[index]?.call;
  const last = call?.arguments[refs - 1];
  if (!call || !last) return [];
  const value = call.arguments[refs];
  // A driven one's argument after its ids is its options, also when written as a variable.
  const isValue = !!value && value.type !== "ObjectExpression" && !driven;
  if (text === "") return isValue ? [{ start: last.end, end: value.end, text: "" }] : [];
  return isValue ? [{ start: value.start, end: value.end, text }] : [{ start: last.end, end: last.end, text: `, ${text}` }];
}

/** The edit that sets coordinate `k` (0 for x, 1 for y) of point `id` to the expression `text`, where it is written as `[x, y]`. */
export function coordinateEdit(code: DrawingCode, id: string, k: number, text: string): Edit[] {
  const node = code.points.get(id)?.node;
  const element = node?.type === "ArrayExpression" ? node.elements[k] : undefined;
  return element ? [{ start: element.start, end: element.end, text }] : [];
}

/** A new drawing's code, a dimensioned rectangle, each point, curve and constraint on its own line, so that concurrent edits of different ones merge (research/28). */
export function sampleDrawing(indent: string): string {
  const i1 = `${indent}  `;
  const i2 = `${indent}    `;
  return [
    "drawing({",
    `${i1}points: {`,
    `${i2}o: [0, 0],`,
    `${i2}a: [40, 0],`,
    `${i2}b: [40, 24],`,
    `${i2}c: [0, 24],`,
    `${i1}},`,
    `${i1}curves: {`,
    `${i2}front: line("o", "a"),`,
    `${i2}right: line("a", "b"),`,
    `${i2}back: line("b", "c"),`,
    `${i2}left: line("c", "o"),`,
    `${i1}},`,
    `${i1}constraints: [`,
    `${i2}fix("o"),`,
    `${i2}horizontal("front"),`,
    `${i2}horizontal("back"),`,
    `${i2}vertical("left"),`,
    `${i2}vertical("right"),`,
    `${i2}distance("o", "a", 40, { at: [20, -6] }),`,
    `${i2}distance("a", "b", 24, { at: [46, 12] }),`,
    `${i1}],`,
    `${indent}})`,
  ].join("\n");
}

/** Where dimension `index`'s label is written to be, if as numbers: its `{ at: [x, y] }`. */
export function labelOf(code: DrawingCode, index: number): [number, number] | undefined {
  const last = code.constraints?.[index]?.call?.arguments.at(-1);
  if (last?.type !== "ObjectExpression") return undefined;
  const at = last.properties.find((p): p is Property => p.type === "Property" && propertyKey(p) === "at")?.value;
  if (at?.type !== "ArrayExpression") return undefined;
  const xy = at.elements.map((e) => (e?.type === "Literal" && typeof e.value === "number" ? e.value : e?.type === "UnaryExpression" && e.operator === "-" && e.argument.type === "Literal" && typeof e.argument.value === "number" ? -e.argument.value : undefined));
  return xy.length === 2 && xy.every((v) => v !== undefined) ? (xy as [number, number]) : undefined;
}
