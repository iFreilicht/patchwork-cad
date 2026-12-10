/**
 * Solved positions written back (research/28, "Writing back"): after a build of an edit this tab
 * made, each drawing's points and circles' radii as solved replace what its code says where that
 * differs as printed, in the same undo step as the edit. The next solve starts where this one
 * ended, so the shape stays on its branch, and the code says what the view shows. Not written: a
 * drawing whose points the code pane's typing changed, which would undo what is being typed; one
 * whose solution collapses a curve, from which no branch can be told; one whose build was another
 * tab's edit, or another configuration's; and after an undo or redo, which would end its run.
 */
import * as A from "@automerge/automerge";
import type { DocHandle } from "@automerge/automerge-repo";
import type { UndoManager } from "@patchwork-cad/undo";
import { createEffect, on, onCleanup } from "solid-js";
import type { Drawing, Solution } from "@patchwork-cad/features/drawing";
import type { CadModelDoc } from "../../types.ts";
import { drawingCode, positionEdits, printNumber, type DrawingCode } from "../../model/drawing.ts";
import { analyze, type Analysis, type Span } from "../../model/analyze.ts";
import { apply, applyToText, type Edit } from "../../model/splice.ts";
import { timeline } from "../../model/timeline.ts";
import type { Model } from "../createModel.ts";

/** Where `after` differs from `before`: the changed span in `after`, and how much longer it got. */
function changed(before: string, after: string): { start: number; end: number; delta: number } {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let tail = 0;
  while (tail < before.length - start && tail < after.length - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return { start, end: after.length - tail, delta: after.length - before.length };
}

/**
 * Whether a solved drawing has lost which way something goes, e.g. by a dimension typed as 0 on the way to 0.5: a
 * curve shrunk to nothing, or a dimension at 0 or a half turn, whose sense the next solve would take from where it is
 * written, which then says neither.
 */
function collapsed(d: Drawing, s: Solution): boolean {
  const tiny = 1e-6;
  if (d.constraints.some((c) => typeof c.value === "number" && (Math.abs(c.value) < tiny || (c.kind === "angle" && Math.abs(c.value - 180) < tiny)))) return true;
  return Object.entries(d.curves).some(([id, c]) => {
    // Projected geometry is where it is projected, whatever it solves.
    if (c.projected) return false;
    const [a, b] = c.points.map((p) => s.points[p]);
    if (c.kind === "circle") return !((s.radii[id] ?? c.radius) > tiny);
    return !a || !b || Math.hypot(b[0] - a[0], b[1] - a[1]) < tiny || (c.kind === "arc" && Math.hypot(s.points[c.points[2]]![0] - a[0], s.points[c.points[2]]![1] - a[1]) < tiny);
  });
}

/** Whether the code's numbers are the drawing's: the build ran this code, not e.g. a function called with other arguments. */
function isFrom(code: DrawingCode, d: Drawing): boolean {
  for (const [id, p] of code.points) {
    if (p.node.type !== "ArrayExpression") continue;
    const at = d.points[id];
    if (!at) return false;
    const values = p.node.elements.map((e) => (e?.type === "Literal" && typeof e.value === "number" ? e.value : e?.type === "UnaryExpression" && e.operator === "-" && e.argument.type === "Literal" && typeof e.argument.value === "number" ? -e.argument.value : undefined));
    if (values.some((v, k) => v !== undefined && printNumber(v) !== printNumber(at[k]!))) return false;
  }
  return true;
}

export function createWriteBack(o: { handle: DocHandle<CadModelDoc>; model: Model; undo: UndoManager<CadModelDoc>; typing: () => boolean }): void {
  const { handle, model, undo } = o;
  const content = () => handle.doc()?.content ?? "";
  let source = content();
  let heads = A.getHeads(handle.doc());
  /** The code after this tab's last edit, which its build writes back for, and what typing in the code pane changed of it. */
  let pending: { source: string; typed: Span | undefined } | undefined;
  /** Code that needs no writing back: an undo's or redo's, and what it wrote itself. */
  let quiet: string | undefined;

  const onChange = () => {
    const doc = handle.doc();
    const next = doc.content ?? "";
    const actor = A.getActorId(doc);
    const local = A.getChangesMetaSince(doc, heads).map((c) => c.actor === actor);
    heads = A.getHeads(doc);
    const before = source;
    source = next;
    if (next === before) return;
    // Another tab's edit writes back there; this tab's then would edit the same numbers at once.
    if (local.some((l) => !l) || next === quiet) {
      pending = undefined;
      return;
    }
    const c = changed(before, next);
    let typed = pending?.typed;
    // What was typed before moves with this change.
    if (typed && typed.start >= c.end - c.delta) typed = { start: typed.start + c.delta, end: typed.end + c.delta };
    else if (typed && typed.end > c.start) typed = { start: Math.min(typed.start, c.start), end: Math.max(typed.end + c.delta, c.end) };
    if (o.typing()) typed = typed ? { start: Math.min(typed.start, c.start), end: Math.max(typed.end, c.end) } : { start: c.start, end: c.end };
    pending = { source: next, typed };
  };
  handle.on("change", onChange);
  onCleanup(() => handle.off("change", onChange));
  onCleanup(
    undo.onApplied(() => {
      pending = undefined;
      quiet = content();
    }),
  );

  createEffect(
    on(model.last, (result) => {
      const p = pending;
      if (!result || !p || result.source !== p.source || content() !== p.source) return;
      // Another configuration's solution isn't the model's own.
      if (Object.keys(result.params ?? {}).length) return;
      pending = undefined;
      let analysis: Analysis;
      try {
        analysis = analyze(p.source);
      } catch {
        return;
      }
      const entries = timeline(p.source, analysis, []).entries;
      const edits: Edit[] = [];
      for (const t of result.trace) {
        const shown = t.drawing;
        const solution = shown?.solution;
        if (!shown || !solution || shown.failed || solution.failed) continue;
        // A sketch built more than once, e.g. in a loop, has no one solution to write.
        if (result.trace.filter((x) => x.name === t.name).length > 1) continue;
        const entry = entries.find((e) => e.kind === "feature" && e.name === t.name);
        const code = entry?.kind === "feature" ? drawingCode(entry.call, analysis) : undefined;
        if (!code || !isFrom(code, shown.drawing) || collapsed(shown.drawing, solution)) continue;
        if (p.typed && code.pointsObject && p.typed.start <= code.pointsObject.end && code.pointsObject.start <= p.typed.end) continue;
        edits.push(...positionEdits(code, p.source, solution.points, solution.radii));
      }
      if (!edits.length) return;
      quiet = applyToText(p.source, edits);
      undo.amend();
      apply(handle, edits);
    }),
  );
}
