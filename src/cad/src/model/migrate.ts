/**
 * Old references that name a piece by its number, `extrude1.side.front.piece(notch, 2, { near: […] })`,
 * replaced with what a pick of the same face or edge writes now, e.g.
 * `extrude1.side.front.beside(extrude1.side.right)` (research/24-piece-names.md, "Existing references").
 */
import type { Analysis } from "./analyze.ts";
import type { Rewrite } from "../kernel/protocol.ts";
import { elements, ensureImports, usedFunctions, type Edit } from "./splice.ts";
import { timeline } from "./timeline.ts";

/** Whether `source` may hold references to numbered pieces. */
export const hasPieces = (source: string) => source.includes(".piece(");

/**
 * The edits that write `rewrites` into `source`: each where its feature's call has the reference
 * literally, as a property or an element of one; one the code builds at run time stays.
 */
export function rewriteEdits(source: string, analysis: Analysis, rewrites: readonly Rewrite[]): Edit[] {
  const entries = timeline(source, analysis, []).entries;
  const edits: Edit[] = [];
  for (const r of rewrites) {
    const entry = entries.find((e) => e.kind === "feature" && e.names.includes(r.feature));
    if (entry?.kind !== "feature") continue;
    const value = entry.call.props?.find((p) => p.key === r.param)?.value;
    const span = r.index === undefined ? value : elements(entry.call, r.param)[r.index];
    if (!span || !hasPieces(source.slice(span.start, span.end)) || edits.some((e) => e.start === span.start)) continue;
    edits.push({ start: span.start, end: span.end, text: r.text });
  }
  return edits.length ? [...edits, ...ensureImports(analysis, usedFunctions(edits.map((e) => e.text).join(" ")))] : [];
}
