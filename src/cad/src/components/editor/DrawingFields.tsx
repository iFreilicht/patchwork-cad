/**
 * A drawing in forms (research/28): its dimensions' values as expression fields in the sketch's
 * dialog, and the sketch mode's palette, which edits what is selected in the view, a point's position
 * or a dimension's value, and finishes the sketch.
 */
import { For, Show } from "solid-js";
import { constraintCode, isDimension } from "@patchwork-cad/features/drawing";
import { coordinateEdit, drawingCode, valueEdit, type DrawingItem } from "../../model/drawing.ts";
import { ensureImports, usedFunctions } from "../../model/splice.ts";
import type { FeatureEntry } from "../../model/timeline.ts";
import { ExpressionInput } from "./FeatureDialog.tsx";
import type { Editor } from "./state.ts";

/** The text of a node of the drawing's code. */
const textOf = (source: string, node: { start: number; end: number } | undefined | null) => (node ? source.slice(node.start, node.end) : "");

/** Edits the sketch's drawing with `edit` of its code, and the imports what it writes needs. */
function editDrawing(editor: Editor, name: string, text: string, edit: (code: NonNullable<ReturnType<typeof drawingCode>>) => ReturnType<typeof valueEdit>): boolean {
  return editor.editFeature(name, (call, analysis) => {
    const code = drawingCode(call, analysis);
    return code ? [...edit(code), ...ensureImports(analysis, usedFunctions(text))] : [];
  });
}

function PointFields(props: { editor: Editor; entry: FeatureEntry; id: string; disabled: boolean }) {
  const code = () => {
    const a = props.editor.analysis();
    return a ? drawingCode(props.entry.call, a) : undefined;
  };
  const node = () => code()?.points.get(props.id)?.node;
  const part = (k: number) => {
    const n = node();
    return n?.type === "ArrayExpression" ? textOf(props.editor.source(), n.elements[k]) : "";
  };
  return (
    <Show when={node()?.type === "ArrayExpression"} fallback={<code>{textOf(props.editor.source(), node())}</code>}>
      <For each={["x", "y"] as const}>
        {(axis, k) => <ExpressionInput label={`${props.id} ${axis}`} value={part(k())} disabled={props.disabled} onCommit={(t) => editDrawing(props.editor, props.entry.name, t, (c) => coordinateEdit(c, props.id, k(), t))} />}
      </For>
    </Show>
  );
}

function DimensionValue(props: { editor: Editor; entry: FeatureEntry; index: number; disabled: boolean }) {
  const constraint = () => props.entry.trace?.drawing?.drawing.constraints[props.index];
  const written = () => {
    const a = props.editor.analysis();
    return a ? drawingCode(props.entry.call, a)?.constraints?.[props.index] : undefined;
  };
  const call = () => written()?.call;
  // Until the build of an edit comes, e.g. a constraint added before this one, the code at this index may be another constraint's.
  const same = () => {
    const c = constraint();
    const w = written();
    if (!c || !w?.key) return false;
    // Ids written as variables can't be read from the code: its function's name says what it can.
    return w.key === constraintCode(c) || (w.ids < c.refs.length && w.key.startsWith(`${c.kind}(`));
  };
  const driven = () => !!constraint() && !("value" in constraint()!);
  const refs = () => constraint()?.refs.length ?? 0;
  const value = () => {
    const arg = call()?.arguments[refs()];
    return arg && arg.type !== "ObjectExpression" && !driven() ? textOf(props.editor.source(), arg) : "";
  };
  const solved = () => props.entry.trace?.drawing?.solution?.constraints[props.index]?.value;
  // Empty, it is driven: shown with its value as solved.
  return <ExpressionInput label={constraintCode(constraint() ?? { kind: "distance", refs: [] })} value={value()} placeholder={solved() === undefined ? "" : `(${+solved()!.toFixed(3)})`} allowEmpty disabled={props.disabled || !same()} onCommit={(t) => same() && editDrawing(props.editor, props.entry.name, t, (c) => valueEdit(c, props.index, refs(), t, driven()))} />;
}

/** The drawing's dimensions in the sketch's form, and the way into the sketch mode, where its points are dragged. */
export function DrawingFields(props: { editor: Editor; entry: FeatureEntry; disabled: boolean }) {
  const drawing = () => props.entry.trace?.drawing?.drawing;
  // Indices, not the constraints: each build makes new constraint objects, and a row made anew loses the focus of its field while it is typed in.
  const dimensions = () => (drawing()?.constraints ?? []).flatMap((c, index) => (typeof c === "object" && c !== null && isDimension(c) ? [index] : []));
  return (
    <div class="cad-editor__drawing-fields">
      <button class="cad-editor__button" disabled={props.disabled || !props.entry.trace} onClick={() => props.editor.setSketching(props.entry.name)}>
        Edit Sketch
      </button>
      <Show when={dimensions().length}>
        <div class="cad-editor__dimensions">
          <For each={dimensions()}>
            {(index) => (
              <label class="cad-editor__subfield">
                <code>{constraintCode(drawing()?.constraints[index] ?? { kind: "distance", refs: [] })}</code>
                <DimensionValue editor={props.editor} entry={props.entry} index={index} disabled={props.disabled} />
              </label>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

/**
 * The sketch mode's palette (research/28, "The sketch mode"), in place of the sketch's dialog: why
 * the sketch fails, if it does; what is selected in the view, a point's position or a
 * dimension's value to edit; and Finish Sketch.
 */
export function SketchPalette(props: { editor: Editor; entry: FeatureEntry; selected: DrawingItem | undefined; onEditCode: () => void; onFinish: () => void }) {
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
    <section class="cad-editor__dialog cad-editor__dialog--sketch" aria-label={`Sketch ${props.entry.name}`} data-feature={props.entry.name}>
      <header class="cad-editor__dialog-header">
        <strong>Sketch</strong> <code>{props.entry.name}</code>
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
      <Show when={props.selected}>
        {(s) => (
          <div class="cad-editor__field" data-param="selected">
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
                  {shown()?.drawing.curves[c.kind === "curve" ? c.id : ""]?.kind ?? "curve"} <code>{c.kind === "curve" ? c.id : ""}</code>
                </span>
              )}
            </Show>
            <Show when={constraint()}>
              {(c) => (
                <>
                  <span>
                    <code>{constraintCode(c())}</code>
                    <Show when={statusOf() && statusOf() !== "ok"}> {statusOf()}</Show>
                  </span>
                  <Show when={isDimension(c()) && s().kind === "constraint" && s()} keyed>
                    {(item) => <DimensionValue editor={props.editor} entry={props.entry} index={item.kind === "constraint" ? item.index : -1} disabled={disabled()} />}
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
