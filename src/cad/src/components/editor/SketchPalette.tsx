/**
 * The sketch mode's palette (research/28, "The sketch mode"), as Fusion's Sketch Palette: what the
 * mode draws with and shows, not the sketch feature's values, which its dialog has outside the mode.
 * Why the sketch fails, if it does, with its broken projections; Construction, where it applies; what is selected in the
 * view, a point's position or a dimension's value to edit; and Finish Sketch.
 */
import { For, Show } from "solid-js";
import { constraintLabel, isDimension } from "@patchwork-cad/features/drawing";
import type { DrawingItem } from "../../model/drawing.ts";
import type { FeatureEntry } from "../../model/timeline.ts";
import { CadIcon } from "../icons.tsx";
import { DimensionValue, PointFields, ProjectionRefs } from "./DrawingFields.tsx";
import type { Editor } from "./state.ts";

export function SketchPalette(props: { editor: Editor; entry: FeatureEntry; selected: DrawingItem | undefined; focusing?: number | undefined; onFocused?: (() => void) | undefined; onLeaveValue?: (() => void) | undefined; construction: boolean | undefined; onToggleConstruction: () => void; onEditCode: () => void; onFinish: () => void }) {
  const disabled = () => props.editor.syntaxError() !== undefined;
  const shown = () => props.entry.trace?.drawing;
  const constraint = () => {
    const s = props.selected;
    return s?.kind === "constraint" ? shown()?.drawing.constraints[s.index] : undefined;
  };
  const statusOf = () => {
    const s = props.selected;
    return s?.kind === "constraint" ? shown()?.solution?.constraints[s.index]?.status : undefined;
  };
  return (
    <section class="cad-editor__palette" aria-label="Sketch Palette" data-sketch={props.entry.name}>
      <header class="cad-editor__dialog-header">
        <strong>Sketch Palette</strong>
      </header>
      <Show when={props.entry.trace && props.entry.trace.status !== "ok"}>
        <p class="cad-editor__problem" data-status={props.entry.trace!.status}>
          Failed: {props.entry.trace!.message}
        </p>
      </Show>
      <For each={props.entry.trace?.warnings ?? []}>
        {(warning) => (
          <p class="cad-editor__problem" data-status="warning">
            {warning}
          </p>
        )}
      </For>
      <ProjectionRefs editor={props.editor} entry={props.entry} disabled={disabled()} />
      {/* Fusion's palette option: the selected curve's, without a selection the curves drawn next; none for a selected point or constraint. */}
      <Show when={props.construction !== undefined}>
        <div class="cad-editor__field" data-option="construction">
          <label class="cad-editor__check" title="X">
            <input type="checkbox" checked={props.construction} disabled={disabled()} onChange={() => props.onToggleConstruction()} />
            <CadIcon name="construction" />
            <span>Construction</span>
          </label>
        </div>
      </Show>
      <Show when={props.selected}>
        {(s) => (
          <div class="cad-editor__field" data-option="selected">
            <Show when={s().kind === "point" && s()} keyed>
              {(p) => (
                <>
                  <span>
                    Point <code>{p.kind === "point" ? p.id : ""}</code>
                  </span>
                  <div class="cad-editor__grid">
                    <PointFields editor={props.editor} entry={props.entry} id={p.kind === "point" ? p.id : ""} disabled={disabled()} />
                  </div>
                </>
              )}
            </Show>
            <Show when={s().kind === "curve" && s()} keyed>
              {(c) => (
                <span>
                  {shown()?.drawing.curves[c.kind === "curve" ? c.id : ""]?.projected ? "projected " : ""}
                  {shown()?.drawing.curves[c.kind === "curve" ? c.id : ""]?.kind ?? "curve"} <code>{c.kind === "curve" ? c.id : ""}</code>
                </span>
              )}
            </Show>
            <Show when={constraint()}>
              {(c) => (
                <>
                  <span>
                    <code>{constraintLabel(c())}</code>
                    <Show when={statusOf() && statusOf() !== "ok"}> {statusOf()}</Show>
                  </span>
                  <Show when={isDimension(c()) && s().kind === "constraint" && s()} keyed>
                    {(item) => <DimensionValue editor={props.editor} entry={props.entry} index={item.kind === "constraint" ? item.index : -1} disabled={disabled()} focus={item.kind === "constraint" && props.focusing === item.index} onFocused={props.onFocused} onLeave={props.onLeaveValue} />}
                  </Show>
                </>
              )}
            </Show>
          </div>
        )}
      </Show>
      <footer class="cad-editor__dialog-footer">
        <button class="cad-editor__button cad-editor__button--primary" onClick={() => props.onFinish()}>
          Finish Sketch
        </button>
        <button class="cad-editor__button" onClick={() => props.onEditCode()}>
          Edit code
        </button>
      </footer>
    </section>
  );
}
