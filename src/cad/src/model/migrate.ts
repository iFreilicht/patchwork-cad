/**
 * Old references that name a piece by its number, `extrude1.side.front.piece(notch, 2, { near: […] })`,
 * replaced with what a pick of the same face or edge writes now, e.g.
 * `extrude1.side.front.beside(extrude1.side.right)` (research/24-piece-names.md, "Existing references").
 */
import type { Analysis } from "./analyze.ts";
import type { Rewrite } from "../kernel/protocol.ts";
import type { AnyNode } from "acorn";
import { ensureImports, usedFunctions, type Edit } from "./splice.ts";
import { timeline } from "./timeline.ts";

/** Whether `source` may hold references to numbered pieces. */
export const hasPieces = (source: string) => source.includes(".piece(");

/**
 * Whether `node` is a reference written out: names, `ref` lookups, and calls of `edge`, `any` and
 * the reference methods with such arguments, numbers and `{ near: [x, y, z] }`, so that what it
 * names doesn't depend on values computed when the model runs, e.g. a piece number from a parameter.
 */
function written(node: AnyNode): boolean {
  switch (node.type) {
    case "Identifier":
      return true;
    case "Literal":
      return typeof node.value === "number" || typeof node.value === "string";
    case "UnaryExpression":
      return node.operator === "-" && node.argument.type === "Literal" && typeof node.argument.value === "number";
    case "MemberExpression":
      return written(node.object) && (!node.computed || (node.property.type === "Literal" && typeof node.property.value === "string"));
    case "CallExpression":
      return written(node.callee) && node.arguments.every((a) => a.type !== "SpreadElement" && written(a));
    case "ObjectExpression":
      return node.properties.every((p) => p.type === "Property" && !p.computed && p.key.type === "Identifier" && p.key.name === "near" && p.value.type === "ArrayExpression" && p.value.elements.every((e) => !!e && e.type !== "SpreadElement" && written(e)));
    default:
      return false;
  }
}

/**
 * The edits that write `rewrites` into `source`: each where its feature's call has the reference
 * written out, as a property or an element of a list without spreads, whose positions are the
 * list's at run time; one the code builds at run time stays.
 */
export function rewriteEdits(source: string, analysis: Analysis, rewrites: readonly Rewrite[]): Edit[] {
  const entries = timeline(source, analysis, []).entries;
  const edits: Edit[] = [];
  for (const r of rewrites) {
    const entry = entries.find((e) => e.kind === "feature" && e.names.includes(r.feature));
    if (entry?.kind !== "feature") continue;
    const value = entry.call.props?.find((p) => p.key === r.param)?.node;
    if (!value) continue;
    let node: AnyNode | null | undefined = value;
    if (r.index !== undefined) {
      if (value.type !== "ArrayExpression" || value.elements.some((e) => !e || e.type === "SpreadElement")) continue;
      node = value.elements[r.index];
    }
    if (!node || !written(node) || !hasPieces(source.slice(node.start, node.end)) || edits.some((e) => e.start === node.start)) continue;
    edits.push({ start: node.start, end: node.end, text: r.text });
  }
  return edits.length ? [...edits, ...ensureImports(analysis, usedFunctions(edits.map((e) => e.text).join(" ")))] : [];
}
