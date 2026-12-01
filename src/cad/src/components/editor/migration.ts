import { createEffect, on, onCleanup } from "solid-js";
import type { DocHandle } from "@automerge/automerge-repo";
import { analyze } from "../../model/analyze.ts";
import { hasPieces, rewriteEdits } from "../../model/migrate.ts";
import { apply } from "../../model/splice.ts";
import type { CadModelDoc } from "../../types.ts";
import type { Model } from "../createModel.ts";

/**
 * Replaces the model's references to pieces by number with what a pick writes now, once, after
 * the first build of the model as it loaded (research/24-piece-names.md, "Existing references").
 * Two tabs that did it at once would both insert their text, so it waits until presence tells
 * whether another tab shows the model, and leaves it to a later load if one does.
 */
export function migratePieces(handle: DocHandle<CadModelDoc>, model: Model, alone: () => boolean | undefined): void {
  // The code the model loaded with: changed before its first build, it isn't rewritten.
  const loaded = handle.doc()?.content;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Without presence, e.g. without an account, no answer comes: it gives up after a while.
  let tries = 30;
  const attempt = async () => {
    clearTimeout(timer);
    const last = model.last();
    const source = handle.doc()?.content ?? "";
    if (settled || !last?.ok || last.source !== source || handle.isReadOnly()) return;
    if (!hasPieces(source) || source !== loaded) return void (settled = true);
    const answer = alone();
    if (answer === undefined) {
      if (--tries > 0) timer = setTimeout(() => void attempt(), 1_000);
      return;
    }
    settled = true;
    if (!answer) return;
    const rewrites = await model.engine.rewrites().catch(() => []);
    // The code or the build changed meanwhile: the next build tries again.
    if (handle.doc()?.content !== source || model.last() !== last) return void (settled = false);
    let edits;
    try {
      edits = rewriteEdits(source, analyze(source), rewrites);
    } catch {
      return;
    }
    apply(handle, edits);
  };
  createEffect(on(model.last, () => void attempt()));
  onCleanup(() => clearTimeout(timer));
}
