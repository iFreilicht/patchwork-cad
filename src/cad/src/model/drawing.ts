/**
 * A drawing's code (research/28, "A drawing in code"): where each point, curve and constraint of a
 * sketch's `drawing({ points, curves, constraints })` is written, so that the view and the code pane
 * point at the same thing, and the edits a drag or a label move writes, as minimal splices.
 */
import type { ArrayExpression, CallExpression, Expression, ObjectExpression, Property, SpreadElement } from "acorn";
import { propertyKey, type Analysis, type FeatureCall, type Span } from "./analyze.ts";
import { indentOf, type Edit } from "./splice.ts";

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
  /** The `drawing(…)` call's node. */
  node: CallExpression;
  /** The drawing's argument, `{ points, curves, constraints }`, if it is an object literal, and its sections as written. */
  argument: ObjectExpression | undefined;
  sections: Partial<Record<Section, ObjectExpression | ArrayExpression>>;
}

/** A drawing's sections, in the order the editor writes them. */
type Section = "points" | "curves" | "constraints";
const SECTIONS: readonly Section[] = ["points", "curves", "constraints"];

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
    node: profile,
    argument: object,
    sections: {
      ...(pointsNode?.type === "ObjectExpression" ? { points: pointsNode } : {}),
      ...(curvesNode?.type === "ObjectExpression" ? { curves: curvesNode } : {}),
      ...(list ? { constraints: list } : {}),
    },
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

// ---------- what the sketch mode's tools write (research/28, "Drawing and constraining") ----------

/** The ids a drawing's points and curves are written with. */
export const idsOf = (code: DrawingCode): Set<string> => new Set([...code.points.keys(), ...code.curves.keys()]);

/** A fresh id, `base1`, `base2`, …, not among `taken`, which it joins. */
export function freshId(taken: Set<string>, base: string): string {
  for (let i = 1; ; i++) {
    const id = `${base}${i}`;
    if (!taken.has(id)) {
      taken.add(id);
      return id;
    }
  }
}

/** A place as the editor writes it, `[x, y]`, to 1e-4. */
export const printPoint = (p: readonly number[]): string => `[${printNumber(p[0]!)}, ${printNumber(p[1]!)}]`;

const printKey = (id: string) => (/^[A-Za-z_$][\w$]*$/.test(id) ? id : JSON.stringify(id));

/** What a tool adds to a drawing: points at places, curves and constraints as code, e.g. `line("p1", "p2")`. */
export interface Additions {
  points?: Readonly<Record<string, readonly number[]>>;
  curves?: Readonly<Record<string, string>>;
  constraints?: readonly string[];
}

const itemsOf = (node: ObjectExpression | ArrayExpression): { start: number; end: number }[] => (node.type === "ObjectExpression" ? node.properties : node.elements.filter((e): e is NonNullable<typeof e> => !!e));

/**
 * The edits that add points, curves and constraints to a drawing, each on its own line after the
 * last of its section, so that concurrent additions merge (research/28, "A drawing in code"). A
 * section the drawing lacks is added, and so is the argument of a bare `drawing()`. A drawing whose
 * argument isn't an object literal, e.g. a variable, gets none.
 */
export function addEdits(code: DrawingCode, source: string, add: Additions): Edit[] {
  const lines: Record<Section, string[]> = {
    points: Object.entries(add.points ?? {}).map(([id, p]) => `${printKey(id)}: ${printPoint(p)}`),
    curves: Object.entries(add.curves ?? {}).map(([id, c]) => `${printKey(id)}: ${c}`),
    constraints: [...(add.constraints ?? [])],
  };
  const wanted = SECTIONS.filter((s) => lines[s].length);
  if (!wanted.length) return [];
  const brackets = (s: Section) => (s === "constraints" ? ["[", "]"] : ["{", "}"]);
  /** Sections written whole, on lines of their own, indented by `indent`. */
  const whole = (sections: readonly Section[], indent: string) => sections.map((s) => `${indent}${s}: ${brackets(s)[0]}\n${lines[s].map((l) => `${indent}  ${l},`).join("\n")}\n${indent}${brackets(s)[1]},`).join("\n");
  const base = indentOf(source, code.call.start);
  const arg = code.argument;
  if (!arg) {
    if (code.node.arguments.length) return [];
    return [{ start: code.call.end - 1, end: code.call.end - 1, text: `{\n${whole(wanted, `${base}  `)}\n${base}}` }];
  }
  if (!arg.properties.length) return [{ start: arg.start, end: arg.end, text: `{\n${whole(wanted, `${base}  `)}\n${base}}` }];
  const edits: Edit[] = [];
  const multiline = (node: { start: number }, first: { start: number }) => source.slice(node.start, first.start).includes("\n");
  const propIndent = multiline(arg, arg.properties[0]!) ? indentOf(source, arg.properties[0]!.start) : undefined;
  /** Missing sections, inserted after the last property of the argument, together. */
  const missing: Section[] = [];
  for (const s of wanted) {
    const node = code.sections[s];
    if (!node) {
      missing.push(s);
      continue;
    }
    const items = itemsOf(node);
    const last = items.at(-1);
    if (!last) {
      const indent = indentOf(source, node.start);
      edits.push({ start: node.start + 1, end: node.end - 1, text: `\n${lines[s].map((l) => `${indent}  ${l},`).join("\n")}\n${indent}` });
      continue;
    }
    const indent = multiline(node, items[0]!) ? indentOf(source, items[0]!.start) : undefined;
    edits.push({ start: last.end, end: last.end, text: lines[s].map((l) => (indent === undefined ? `, ${l}` : `,\n${indent}${l}`)).join("") });
  }
  if (missing.length) {
    const end = arg.properties.at(-1)!.end;
    const text = propIndent === undefined ? missing.map((s) => `, ${s}: ${brackets(s)[0]} ${lines[s].join(", ")} ${brackets(s)[1]}`).join("") : `,\n${whole(missing, propIndent).replace(/,$/, "")}`;
    edits.push({ start: end, end, text });
  }
  return edits;
}

/** The leading string arguments of a call: a curve's points, a constraint's ids. */
const stringArgs = (call: CallExpression | undefined): { value: string; node: Expression }[] => {
  const out: { value: string; node: Expression }[] = [];
  for (const a of call?.arguments ?? []) {
    if (a.type !== "Literal" || typeof a.value !== "string") break;
    out.push({ value: a.value, node: a });
  }
  return out;
};

/** Edits that remove items of a list, its elements or properties, with their separators; runs of removed items go as one. */
function removeItems(items: readonly { start: number; end: number }[], remove: (i: number) => boolean, container: Span): Edit[] {
  const edits: Edit[] = [];
  for (let i = 0; i < items.length; i++) {
    if (!remove(i)) continue;
    let j = i;
    while (j + 1 < items.length && remove(j + 1)) j++;
    if (j + 1 < items.length) edits.push({ start: items[i]!.start, end: items[j + 1]!.start, text: "" });
    else if (i > 0) edits.push({ start: items[i - 1]!.end, end: items[j]!.end, text: "" });
    else edits.push({ start: container.start + 1, end: container.end - 1, text: "" });
    i = j;
  }
  return edits;
}

/** What deleting an item takes with it: a point its curves, a curve the points nothing else uses, and either the constraints on what goes. */
export function deletion(code: DrawingCode, item: DrawingItem): { points: Set<string>; curves: Set<string>; constraints: Set<number> } {
  const curvePoints = new Map([...code.curves].map(([id, c]) => [id, stringArgs(c.call).map((a) => a.value)]));
  const points = new Set<string>(item.kind === "point" ? [item.id] : []);
  const curves = new Set<string>(item.kind === "curve" ? [item.id] : []);
  const constraints = new Set<number>(item.kind === "constraint" ? [item.index] : []);
  for (const [id, ps] of curvePoints) if (ps.some((p) => points.has(p))) curves.add(id);
  for (const id of curves) for (const p of curvePoints.get(id) ?? []) if (code.points.has(p) && ![...curvePoints].some(([other, ps]) => !curves.has(other) && ps.includes(p))) points.add(p);
  (code.constraints ?? []).forEach((c, i) => {
    if (stringArgs(c.call).some((a) => points.has(a.value) || curves.has(a.value))) constraints.add(i);
  });
  return { points, curves, constraints };
}

/** The edits that delete an item with what goes with it (`deletion`). */
export function deleteEdits(code: DrawingCode, item: DrawingItem): Edit[] {
  const gone = deletion(code, item);
  const edits: Edit[] = [];
  const { points, curves, constraints } = code.sections;
  if (points?.type === "ObjectExpression") edits.push(...removeItems(points.properties, (i) => gone.points.has(propertyKey(points.properties[i]!) ?? ""), points));
  if (curves?.type === "ObjectExpression") edits.push(...removeItems(curves.properties, (i) => gone.curves.has(propertyKey(curves.properties[i]!) ?? ""), curves));
  if (constraints && code.constraints) edits.push(...removeItems(code.constraints.map((c) => c.span), (i) => gone.constraints.has(i), constraints));
  return edits;
}

/** Relations of points alone, which a merge of their points leaves saying nothing, e.g. `horizontal("a", "a")`. */
const POINT_RELATIONS = new Set(["horizontal", "vertical", "distance", "horizontalDistance", "verticalDistance", "symmetric"]);

/**
 * The edits that merge point `drop` into point `keep` (research/28, "Coincident"): `drop` is no more,
 * its uses in curves and constraints are `keep`'s, and relations of the two points alone go.
 */
export function mergeEdits(code: DrawingCode, analysis: Analysis, keep: string, drop: string): Edit[] {
  const section = code.sections.points;
  if (keep === drop || section?.type !== "ObjectExpression" || !code.points.has(drop) || !code.points.has(keep)) return [];
  const edits = removeItems(section.properties, (i) => propertyKey(section.properties[i]!) === drop, section);
  const rename = (call: CallExpression | undefined) => stringArgs(call).flatMap((a) => (a.value === drop ? [{ start: a.node.start, end: a.node.end, text: JSON.stringify(keep) }] : []));
  for (const c of code.curves.values()) edits.push(...rename(c.call));
  const pointless = (code.constraints ?? []).map((c) => {
    const kind = c.call?.callee.type === "Identifier" ? (analysis.imports.get(c.call.callee.name) ?? c.call.callee.name) : "";
    const refs = stringArgs(c.call).map((a) => (a.value === drop ? keep : a.value));
    return POINT_RELATIONS.has(kind) && refs.length >= 2 && refs.slice(0, 2).every((r) => r === keep);
  });
  if (code.constraints && code.sections.constraints) edits.push(...removeItems(code.constraints.map((c) => c.span), (i) => pointless[i]!, code.sections.constraints));
  (code.constraints ?? []).forEach((c, i) => pointless[i] || edits.push(...rename(c.call)));
  return edits;
}

/** The edits that make curve `id` a construction curve, or one no more. */
export function constructionEdits(code: DrawingCode, id: string): Edit[] {
  const call = code.curves.get(id)?.call;
  const last = call?.arguments.at(-1);
  if (!call || !last) return [];
  if (last.type === "ObjectExpression") {
    const props = last.properties;
    const index = props.findIndex((p) => p.type === "Property" && propertyKey(p) === "construction");
    if (index < 0) return props.length ? [{ start: props.at(-1)!.end, end: props.at(-1)!.end, text: ", construction: true" }] : [{ start: last.start, end: last.end, text: "{ construction: true }" }];
    if (props.length > 1) return removeItems(props, (i) => i === index, last);
    const before = call.arguments.at(-2);
    return before ? [{ start: before.end, end: last.end, text: "" }] : [];
  }
  return [{ start: last.end, end: last.end, text: ", { construction: true }" }];
}
