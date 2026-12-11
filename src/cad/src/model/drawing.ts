/**
 * A drawing's code (research/28, "A drawing in code"): where each point, curve and constraint of a
 * sketch's `drawing({ points, curves, constraints })` is written, so that the view and the code pane
 * point at the same thing, and the edits a drag or a label move writes, as minimal splices.
 */
import type { ArrayExpression, CallExpression, Expression, ObjectExpression, Property, SpreadElement } from "acorn";
import { propertyKey, type Analysis, type FeatureCall, type Span } from "./analyze.ts";
import { calleeName } from "./nodes.ts";
import { indentOf, libraryNames, setProp, type Edit } from "./splice.ts";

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
   * Each constraint's element of the list, in order, its call, its key: the call as the library prints the
   * constraint, `distance("o", "a")`, which says which constraint it is when others are added before it, and the ids
   * written as strings, an offset's as its copies and originals; its pairs, if written as an object. Undefined
   * where the list isn't a plain list.
   */
  constraints: { span: Span; call: CallExpression | undefined; key: string | undefined; ids: number; refs: string[]; pairs: ObjectExpression | undefined }[] | undefined;
  /** The curves written as projections, `edge1: project(…)`, whose points, `edge1.start`, aren't written. */
  projections: Set<string>;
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
  const projections = new Set([...curves].flatMap(([id, c]) => (c.call && nameOf(c.call, analysis) === "project" ? [id] : [])));
  const list = constraintsNode?.type === "ArrayExpression" && !(constraintsNode as ArrayExpression).elements.some((e) => !e || e.type === "SpreadElement") ? (constraintsNode as ArrayExpression) : undefined;
  return {
    call: span(profile),
    points,
    curves,
    constraints: list?.elements.map((e) => {
      const call = e?.type === "CallExpression" ? e : undefined;
      const key = call ? keyOf(call, analysis) : undefined;
      return { span: span(e!), call, key: key?.text, ids: key?.refs.length ?? 0, refs: key?.refs ?? [], pairs: key?.pairs };
    }),
    projections,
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

/** The library function a call calls, by the name it is imported as. */
const nameOf = (call: CallExpression, analysis: Analysis): string | undefined => (call.callee.type === "Identifier" ? (analysis.imports.get(call.callee.name) ?? call.callee.name) : undefined);

/** An offset's pairs written as strings: each copy's id with its original's, and where its property is. */
function pairsOf(object: ObjectExpression): { copy: string; original: string; node: Property }[] {
  return object.properties.flatMap((p) => {
    const copy = propertyKey(p);
    return copy !== undefined && p.type === "Property" && p.value.type === "Literal" && typeof p.value.value === "string" ? [{ copy, original: p.value.value, node: p }] : [];
  });
}

/** A constraint call's key, as `constraintCode` prints the constraint: the library function's name and its ids as far as they are written as strings. */
function keyOf(call: CallExpression, analysis: Analysis): { text: string; refs: string[]; pairs?: ObjectExpression } | undefined {
  const name = nameOf(call, analysis);
  if (name === undefined) return undefined;
  const first = call.arguments[0];
  if (name === "offset" && first?.type === "ObjectExpression") {
    const pairs = pairsOf(first);
    return { text: `offset({ ${pairs.map((x) => `${JSON.stringify(x.copy)}: ${JSON.stringify(x.original)}`).join(", ")} })`, refs: pairs.flatMap((x) => [x.copy, x.original]), pairs: first };
  }
  const refs = stringArgs(call).map((a) => a.value);
  return { text: `${name}(${refs.map((r) => JSON.stringify(r)).join(", ")})`, refs };
}

/** How many arguments of a constraint's call name what it is on, which its value follows: an offset's pairs are one. */
export const idArguments = (kind: string, refs: number): number => (kind === "offset" ? 1 : refs);

/** The projection whose point `id` is, e.g. `edge1` of `edge1.start`, if it isn't a point written. */
export function projectionOf(code: DrawingCode, id: string): string | undefined {
  if (code.points.has(id)) return undefined;
  const dot = id.lastIndexOf(".");
  const curve = dot > 0 ? id.slice(0, dot) : "";
  return code.projections.has(curve) ? curve : undefined;
}

/** Where an item is written; a projection's point where its curve is. */
export function itemSpan(code: DrawingCode, item: DrawingItem): Span | undefined {
  if (item.kind === "constraint") return code.constraints?.[item.index]?.span;
  if (item.kind === "curve") return code.curves.get(item.id)?.span;
  return code.points.get(item.id)?.span ?? code.curves.get(projectionOf(code, item.id) ?? "")?.span;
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

/** The number a number literal, possibly negated, is. */
const literal = (e: Expression | SpreadElement | null | undefined): number | undefined =>
  e?.type === "Literal" && typeof e.value === "number" ? e.value : e?.type === "UnaryExpression" && e.operator === "-" && e.argument.type === "Literal" && typeof e.argument.value === "number" ? -e.argument.value : undefined;

/** A coordinate as the editor writes it: to 1e-4, without trailing zeros (research/28, "Dragging"). */
export const printNumber = (x: number): string => String(Math.round(x * 1e4) / 1e4 + 0);

/**
 * The edits that write positions back after a drag: each point whose position changed, by more than
 * its printed precision, and each circle whose radius did. A point written as anything but a pair
 * of numbers, e.g. `[w, 0]`, is an expression, which a drag doesn't overwrite.
 */
export function positionEdits(code: DrawingCode, source: string, points: Readonly<Record<string, readonly number[]>>, radii: Readonly<Record<string, number>>): Edit[] {
  const edits: Edit[] = [];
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
  // A driven offset's only argument is its pairs, not options.
  if (last?.type === "ObjectExpression" && last !== code.constraints?.[index]?.pairs) {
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

/** The name a library function is called by in generated code: its own, unless the model binds that otherwise (`libraryNames`). */
type Library = (name: string) => string;
const own: Library = (name) => name;

/** A drawing's sections as code: each point, curve and constraint as `id: code` or `code`; an empty section isn't written. */
interface Written {
  points?: readonly (readonly [string, string])[];
  curves?: readonly (readonly [string, string])[];
  constraints?: readonly string[];
}

/** A drawing's code with each point, curve and constraint on a line of its own, so that concurrent edits of different ones merge (research/28). */
function writeDrawing(indent: string, { points = [], curves = [], constraints = [] }: Written, f: Library): string {
  const i1 = `${indent}  `;
  const i2 = `${indent}    `;
  const section = (name: Section, items: readonly string[]) => {
    const [open, close] = name === "constraints" ? ["[", "]"] : ["{", "}"];
    return items.length ? [`${i1}${name}: ${open}`, ...items.map((item) => `${i2}${item},`), `${i1}${close},`] : [];
  };
  const lines = [...section("points", points.map(([id, p]) => `${printKey(id)}: ${p}`)), ...section("curves", curves.map(([id, c]) => `${printKey(id)}: ${c}`)), ...section("constraints", constraints)];
  return lines.length ? [`${f("drawing")}({`, ...lines, `${indent}})`].join("\n") : `${f("drawing")}()`;
}

/** A new drawing's code, a dimensioned rectangle, each point, curve and constraint on its own line. */
export function sampleDrawing(indent: string, f: Library = own): string {
  const { curves, constraints } = rectangle(f);
  return writeDrawing(indent, { points: [["o", "[0, 0]"], ["a", "[40, 0]"], ["b", "[40, 24]"], ["c", "[0, 24]"]], curves, constraints: [...constraints, `${f("distance")}("o", "a", 40, { at: [20, -6] })`, `${f("distance")}("a", "b", 24, { at: [46, 12] })`] }, f);
}

/** The curves and constraints that make a rectangle on points `o`, `a`, `b`, `c`, but for its two dimensions. */
const rectangle = (f: Library) => ({
  curves: [["front", `${f("line")}("o", "a")`], ["right", `${f("line")}("a", "b")`], ["back", `${f("line")}("b", "c")`], ["left", `${f("line")}("c", "o")`]] as const,
  constraints: [`${f("fix")}("o")`, `${f("horizontal")}("front")`, `${f("horizontal")}("back")`, `${f("vertical")}("left")`, `${f("vertical")}("right")`],
});

/**
 * The `drawing(…)` that a `rect`, `circle`, `polygon` or `points` profile converts into, or
 * undefined where it isn't one of them or isn't written as an object literal. Its segments keep
 * their ids, so that faces keep their names, and every value its expression, so that it follows
 * the parameters it did. A rectangle and a circle are fixed at their places and keep their sizes
 * by dimensions, `distance("o", "a", x1 - x0)`; the points of a polygon and of `points` are free,
 * which is what they are.
 */
export function convertedProfile(profile: Expression | undefined, source: string, indent: string, f: Library = own): string | undefined {
  const name = calleeName(profile);
  const arg = profile?.type === "CallExpression" ? profile.arguments[0] : undefined;
  if (!name || arg?.type !== "ObjectExpression" || profile?.type !== "CallExpression" || profile.arguments.length !== 1) return undefined;
  const text = (e: { start: number; end: number }) => source.slice(e.start, e.end);
  // A place's coordinates: its elements if written as `[x, y]`, else the expression indexed.
  const place = (e: Expression | undefined): { code: string; value: number | undefined }[] | undefined => {
    if (!e) return undefined;
    if (e.type !== "ArrayExpression") return [0, 1].map((k) => ({ code: `${paren(text(e))}[${k}]`, value: undefined }));
    const [x, y] = e.elements;
    return e.elements.length === 2 && x && y && x.type !== "SpreadElement" && y.type !== "SpreadElement" ? [x, y].map((c) => ({ code: text(c), value: literal(c) })) : undefined;
  };
  type Coordinate = NonNullable<ReturnType<typeof place>>[number];
  /** The length from `b` to `a`: a number where both are, else the difference. */
  const sub = (a: Coordinate, b: Coordinate): string => (a.value !== undefined && b.value !== undefined ? printNumber(Math.abs(a.value - b.value)) : b.value === 0 ? a.code : `${paren(a.code)} - ${paren(b.code)}`);
  const property = (key: string) => arg.properties.find((p): p is Property => p.type === "Property" && !p.computed && propertyKey(p) === key)?.value as Expression | undefined;
  // Only plain properties: a spread or a computed key has no id to keep.
  const plain = arg.properties.every((p) => p.type === "Property" && !p.computed && propertyKey(p) !== undefined);
  if (name === "rect") {
    const [from, to] = [place(property("from")), place(property("to"))];
    if (!from || !to) return undefined;
    const { curves, constraints } = rectangle(f);
    return writeDrawing(indent, {
      points: [["o", `[${from[0]!.code}, ${from[1]!.code}]`], ["a", `[${to[0]!.code}, ${from[1]!.code}]`], ["b", `[${to[0]!.code}, ${to[1]!.code}]`], ["c", `[${from[0]!.code}, ${to[1]!.code}]`]],
      curves,
      constraints: [...constraints, `${f("distance")}("o", "a", ${sub(to[0]!, from[0]!)})`, `${f("distance")}("a", "b", ${sub(to[1]!, from[1]!)})`],
    }, f);
  }
  if (name === "circle") {
    const [center, radius, id] = [place(property("center")), property("radius"), property("id")];
    const given = id === undefined ? "c" : id.type === "Literal" && typeof id.value === "string" ? id.value : undefined;
    if (!center || !radius || given === undefined) return undefined;
    const middle = given === "o" ? "p1" : "o";
    const point = JSON.stringify(middle);
    return writeDrawing(indent, {
      points: [[middle, `[${center[0]!.code}, ${center[1]!.code}]`]],
      curves: [[given, `${f("circle")}(${point}, ${text(radius)})`]],
      constraints: [`${f("fix")}(${point})`, `${f("radius")}(${JSON.stringify(given)}, ${text(radius)})`],
    }, f);
  }
  if (!plain || (name !== "polygon" && name !== "points")) return undefined;
  const entries = arg.properties.map((p) => [propertyKey(p)!, text((p as Property).value)] as const);
  if (name === "points") return entries.length ? writeDrawing(indent, { points: entries }, f) : undefined;
  if (entries.length < 3) return undefined;
  // The segments keep their ids, which a point can't share: a segment runs from its point to the next one's.
  const taken = new Set(entries.map(([id]) => id));
  const at = entries.map(() => freshId(taken, "p"));
  return writeDrawing(indent, {
    points: entries.map(([, p], i) => [at[i]!, p] as const),
    curves: entries.map(([id], i) => [id, `${f("line")}(${JSON.stringify(at[i])}, ${JSON.stringify(at[(i + 1) % at.length])})`] as const),
  }, f);
}

/** The edits that make a sketch's profile a drawing: the rectangle, circle, polygon or points it is as they are, else a new one (research/28, "Existing profiles"). */
export function drawingEdits(call: FeatureCall, analysis: Analysis, source: string, param = "profile"): Edit[] {
  const profile = call.props?.find((p) => p.key === param)?.node;
  // Its lines go where the property that holds it is written, as the code around it is.
  const indent = indentOf(source, profile?.start ?? call.span.start);
  // Called by the names the model has for the library's functions: a parameter `radius` takes `radius`'s.
  const written = (f: Library) => convertedProfile(profile, source, indent, f) ?? sampleDrawing(indent, f);
  const used = new Set<string>();
  written((name) => (used.add(name), name));
  const names = libraryNames(analysis, [...used]);
  return [...setProp(call, param, written((name) => names.local.get(name) ?? name)), ...names.edits];
}

/** An expression's code as an operand: parenthesized unless it is a name, a number or a member of one. */
const paren = (code: string): string => (/^[\w$]+(\.[\w$]+)*$/.test(code) ? code : `(${code})`);

/** Where dimension `index`'s label is written to be, if as numbers: its `{ at: [x, y] }`. */
export function labelOf(code: DrawingCode, index: number): [number, number] | undefined {
  const last = code.constraints?.[index]?.call?.arguments.at(-1);
  if (last?.type !== "ObjectExpression" || last === code.constraints?.[index]?.pairs) return undefined;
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

/** Which items of each section go, by their positions in it. */
type Removed = Partial<Record<Section, ReadonlySet<number>>>;

/**
 * The edits that add points, curves and constraints to a drawing, each on its own line after the
 * last of its section, so that concurrent additions merge (research/28, "A drawing in code"), and
 * remove items of its sections. A section the drawing lacks is added, and so is the argument of a
 * bare `drawing()`. A drawing whose argument isn't an object literal, e.g. a variable, gets none.
 */
function sectionEdits(code: DrawingCode, source: string, add: Additions, removed: Removed): Edit[] {
  const lines: Record<Section, string[]> = {
    points: Object.entries(add.points ?? {}).map(([id, p]) => `${printKey(id)}: ${printPoint(p)}`),
    curves: Object.entries(add.curves ?? {}).map(([id, c]) => `${printKey(id)}: ${c}`),
    constraints: [...(add.constraints ?? [])],
  };
  const wanted = SECTIONS.filter((s) => lines[s].length || removed[s]?.size);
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
      if (lines[s].length) missing.push(s);
      continue;
    }
    const items = itemsOf(node);
    const gone = removed[s];
    const removals = gone?.size ? removeItems(items, (i) => gone.has(i), node) : [];
    edits.push(...removals);
    if (!lines[s].length) continue;
    const last = items.at(-1);
    if (!last || gone?.size === items.length) {
      const indent = indentOf(source, node.start);
      const text = `\n${lines[s].map((l) => `${indent}  ${l},`).join("\n")}\n${indent}`;
      if (removals.length) removals[0]!.text = text;
      else edits.push({ start: node.start + 1, end: node.end - 1, text });
      continue;
    }
    const indent = multiline(node, items[0]!) ? indentOf(source, items[0]!.start) : undefined;
    const text = lines[s].map((l) => (indent === undefined ? `, ${l}` : `,\n${indent}${l}`)).join("");
    // With the last items gone, what is added takes their place.
    const tail = gone?.has(items.length - 1) ? removals.at(-1) : undefined;
    if (tail) tail.text = text;
    else edits.push({ start: last.end, end: last.end, text });
  }
  if (missing.length) {
    const end = arg.properties.at(-1)!.end;
    const text = propIndent === undefined ? missing.map((s) => `, ${s}: ${brackets(s)[0]} ${lines[s].join(", ")} ${brackets(s)[1]}`).join("") : `,\n${whole(missing, propIndent).replace(/,$/, "")}`;
    edits.push({ start: end, end, text });
  }
  return edits;
}

/** The edits that add points, curves and constraints to a drawing (`sectionEdits`). */
export const addEdits = (code: DrawingCode, source: string, add: Additions): Edit[] => sectionEdits(code, source, add, {});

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

/** The ids a constraint's call names, as far as they are written as strings. */
const refsOf = (code: DrawingCode, index: number): string[] => code.constraints?.[index]?.refs ?? [];

/**
 * What deleting items takes with them: a point its curves, a curve the points nothing else uses, and either the
 * constraints on what goes; an offset only its pairs on what goes (`unpaired`), unless none is left. A projection's
 * point is its curve's.
 */
export function deletion(code: DrawingCode, items: DrawingItem | readonly DrawingItem[]): { points: Set<string>; curves: Set<string>; constraints: Set<number>; unpaired: { index: number; copy: string }[] } {
  const all = "kind" in items ? [items] : items;
  const named = all.map((item): DrawingItem => {
    const projection = item.kind === "point" ? projectionOf(code, item.id) : undefined;
    return projection !== undefined ? { kind: "curve", id: projection } : item;
  });
  const curvePoints = new Map([...code.curves].map(([id, c]) => [id, stringArgs(c.call).map((a) => a.value)]));
  // A projection's points are those named by it that something uses.
  const used = [...curvePoints.values(), ...(code.constraints ?? []).map((c) => c.refs)].flat();
  for (const id of code.projections) curvePoints.set(id, [...new Set(used.filter((p) => projectionOf(code, p) === id))]);
  const points = new Set<string>(named.flatMap((item) => (item.kind === "point" ? [item.id] : [])));
  const curves = new Set<string>(named.flatMap((item) => (item.kind === "curve" ? [item.id] : [])));
  const constraints = new Set<number>(named.flatMap((item) => (item.kind === "constraint" ? [item.index] : [])));
  for (const id of curves) if (code.projections.has(id)) for (const p of curvePoints.get(id) ?? []) points.add(p);
  for (const [id, ps] of curvePoints) if (!code.projections.has(id) && ps.some((p) => points.has(p))) curves.add(id);
  for (const id of curves) for (const p of curvePoints.get(id) ?? []) if (code.points.has(p) && ![...curvePoints].some(([other, ps]) => !curves.has(other) && ps.includes(p))) points.add(p);
  const unpaired: { index: number; copy: string }[] = [];
  (code.constraints ?? []).forEach((c, index) => {
    const gone = (id: string) => points.has(id) || curves.has(id);
    if (c.pairs) {
      const pairs = pairsOf(c.pairs);
      const lost = pairs.filter((x) => gone(x.copy) || gone(x.original));
      if (lost.length === pairs.length && lost.length) constraints.add(index);
      else if (!constraints.has(index)) unpaired.push(...lost.map((x) => ({ index, copy: x.copy })));
    } else if (refsOf(code, index).some(gone)) constraints.add(index);
  });
  return { points, curves, constraints, unpaired };
}

/** The edits that delete items with what goes with them (`deletion`). */
export function deleteEdits(code: DrawingCode, items: DrawingItem | readonly DrawingItem[]): Edit[] {
  const gone = deletion(code, items);
  return changeEdits(code, "", { remove: { points: [...gone.points], curves: [...gone.curves], constraints: [...gone.constraints] }, unpair: gone.unpaired }) ?? [];
}

/** What a tool changes of a drawing's code (research/28, "Modifying"), as one change. */
export interface Change {
  add?: Additions;
  /** Points moved. */
  move?: Readonly<Record<string, readonly number[]>>;
  /** Curves' points replaced: where curve `curve` is on point `from`, it is on `to`. */
  rewire?: readonly { curve: string; from: string; to: string }[];
  /** Curves written anew, e.g. a circle trimmed to an arc. */
  replace?: Readonly<Record<string, string>>;
  /** Constraints' ids replaced. */
  rename?: readonly { index: number; from: string; to: string }[];
  remove?: { points?: readonly string[]; curves?: readonly string[]; constraints?: readonly number[] };
  /** Offsets' pairs removed, by their copy, and added. */
  unpair?: readonly { index: number; copy: string }[];
  pair?: readonly { index: number; copy: string; original: string }[];
}

/**
 * The edits that make a change, minimal splices. Undefined where the code can't make it, e.g. a
 * point of a curve written as a variable. `source` is needed only where the change adds something.
 */
export function changeEdits(code: DrawingCode, source: string, change: Change): Edit[] | undefined {
  const edits: Edit[] = [];
  const gone = { points: new Set(change.remove?.points), curves: new Set(change.remove?.curves), constraints: new Set(change.remove?.constraints) };
  for (const { curve, from, to } of change.rewire ?? []) {
    if (gone.curves.has(curve) || change.replace?.[curve] !== undefined) continue;
    const arg = stringArgs(code.curves.get(curve)?.call).find((a) => a.value === from);
    if (!arg) return undefined;
    edits.push({ start: arg.node.start, end: arg.node.end, text: JSON.stringify(to) });
  }
  for (const [id, text] of Object.entries(change.replace ?? {})) {
    const call = code.curves.get(id)?.call;
    if (!call) return undefined;
    edits.push({ start: call.start, end: call.end, text });
  }
  for (const { index, from, to } of change.rename ?? []) {
    if (gone.constraints.has(index)) continue;
    const arg = stringArgs(code.constraints?.[index]?.call).find((a) => a.value === from);
    if (!arg) return undefined;
    edits.push({ start: arg.node.start, end: arg.node.end, text: JSON.stringify(to) });
  }
  const offsets = new Set([...(change.unpair ?? []), ...(change.pair ?? [])].map((x) => x.index));
  for (const index of offsets) {
    if (gone.constraints.has(index)) continue;
    const object = code.constraints?.[index]?.pairs;
    if (!object) return undefined;
    const out = new Set((change.unpair ?? []).filter((x) => x.index === index).map((x) => x.copy));
    const added = (change.pair ?? []).filter((x) => x.index === index).map((x) => `${printKey(x.copy)}: ${JSON.stringify(x.original)}`);
    // Without a pair left, the offset goes.
    if (!added.length && pairsOf(object).every((x) => out.has(x.copy))) {
      gone.constraints.add(index);
      continue;
    }
    const removals = removeItems(object.properties, (i) => out.has(propertyKey(object.properties[i]!) ?? ""), object);
    edits.push(...removals);
    if (!added.length) continue;
    const last = object.properties.at(-1);
    const tail = last && out.has(propertyKey(last) ?? "") ? removals.at(-1) : undefined;
    if (tail) tail.text = `, ${added.join(", ")}`;
    else edits.push(last ? { start: last.end, end: last.end, text: `, ${added.join(", ")}` } : { start: object.start, end: object.end, text: `{ ${added.join(", ")} }` });
  }
  if (change.move) edits.push(...positionEdits(code, source, change.move, {}));
  const { points, curves, constraints } = code.sections;
  const indices = (node: ObjectExpression | ArrayExpression | undefined, ids: ReadonlySet<string>) => new Set(node?.type === "ObjectExpression" ? node.properties.flatMap((p, i) => (ids.has(propertyKey(p) ?? "") ? [i] : [])) : []);
  if (gone.constraints.size && !constraints) return undefined;
  edits.push(...sectionEdits(code, source, change.add ?? {}, { points: indices(points, gone.points), curves: indices(curves, gone.curves), constraints: gone.constraints }));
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
  if (keep === drop || section?.type !== "ObjectExpression" || !code.points.has(drop) || !(code.points.has(keep) || projectionOf(code, keep) !== undefined)) return [];
  const edits = removeItems(section.properties, (i) => propertyKey(section.properties[i]!) === drop, section);
  const rename = (call: CallExpression | undefined) => stringArgs(call).flatMap((a) => (a.value === drop ? [{ start: a.node.start, end: a.node.end, text: JSON.stringify(keep) }] : []));
  for (const c of code.curves.values()) edits.push(...rename(c.call));
  const pointless = (code.constraints ?? []).map((c) => {
    const kind = c.call ? (nameOf(c.call, analysis) ?? "") : "";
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
