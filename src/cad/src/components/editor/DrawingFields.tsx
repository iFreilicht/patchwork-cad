/**
 * A drawing in forms (research/28): its dimensions' values as expression fields in the sketch's
 * dialog, and the fields of a point's position and a dimension's value, which the sketch mode's
 * palette has for what is selected in the view (SketchPalette.tsx).
 */
import { For, Show } from "solid-js";
import { constraintCode, constraintLabel, isDimension } from "@patchwork-cad/features/drawing";
import { coordinateEdit, deleteEdits, drawingCode, idArguments, valueEdit } from "../../model/drawing.ts";
import { ensureImports, usedFunctions } from "../../model/splice.ts";
import type { FeatureEntry } from "../../model/timeline.ts";
import { ExpressionInput, ReferenceChip } from "./FeatureDialog.tsx";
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

export function PointFields(props: { editor: Editor; entry: FeatureEntry; id: string; disabled: boolean }) {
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

export function DimensionValue(props: { editor: Editor; entry: FeatureEntry; index: number; disabled: boolean; focus?: boolean; onFocused?: (() => void) | undefined; onLeave?: (() => void) | undefined }) {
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
  const refs = () => idArguments(constraint()?.kind ?? "", constraint()?.refs.length ?? 0);
  const value = () => {
    const arg = call()?.arguments[refs()];
    return arg && arg.type !== "ObjectExpression" && !driven() ? textOf(props.editor.source(), arg) : "";
  };
  const solved = () => props.entry.trace?.drawing?.solution?.constraints[props.index]?.value;
  // Empty, it is driven: shown with its value as solved.
  return <ExpressionInput label={constraintLabel(constraint() ?? { kind: "distance", refs: [] })} value={value()} placeholder={solved() === undefined ? "" : `(${+solved()!.toFixed(3)})`} allowEmpty disabled={props.disabled || !same()} focus={!!props.focus} onFocused={() => props.onFocused?.()} onLeave={props.onLeave} onCommit={(t) => same() && editDrawing(props.editor, props.entry.name, t, (c) => valueEdit(c, props.index, refs(), t, driven()))} />;
}

/**
 * A drawing's broken projections (research/28, "Projected geometry"), which it is drawn without:
 * each with what its reference resolved to, to accept its suggestion or remove it.
 */
export function ProjectionRefs(props: { editor: Editor; entry: FeatureEntry; disabled: boolean }) {
  const broken = () => (props.entry.trace?.refs ?? []).filter((d) => d.param.startsWith("curves.") && d.status !== "ok");
  const id = (param: string) => param.slice("curves.".length);
  return (
    <Show when={broken().length}>
      <div class="cad-editor__refs">
        <For each={broken()}>
          {(d) => (
            <span>
              <code>{id(d.param)}</code>{" "}
              <ReferenceChip
                code={d.code}
                diagnostic={d}
                disabled={props.disabled}
                onSuggestion={(text) =>
                  props.editor.editFeature(props.entry.name, (call, analysis) => {
                    const ref = drawingCode(call, analysis)?.curves.get(id(d.param))?.call?.arguments[1];
                    return ref ? [{ start: ref.start, end: ref.end, text }, ...ensureImports(analysis, usedFunctions(text))] : [];
                  })
                }
                onRemove={() =>
                  props.editor.editFeature(props.entry.name, (call, analysis) => {
                    const code = drawingCode(call, analysis);
                    return code ? deleteEdits(code, { kind: "curve", id: id(d.param) }) : [];
                  })
                }
              />
            </span>
          )}
        </For>
      </div>
    </Show>
  );
}

/** The drawing's dimensions in the sketch's form; its dialog's footer has Edit Sketch, the way into the sketch mode. */
export function DrawingFields(props: { editor: Editor; entry: FeatureEntry; disabled: boolean }) {
  const drawing = () => props.entry.trace?.drawing?.drawing;
  // Indices, not the constraints: each build makes new constraint objects, and a row made anew loses the focus of its field while it is typed in.
  const dimensions = () => (drawing()?.constraints ?? []).flatMap((c, index) => (typeof c === "object" && c !== null && isDimension(c) ? [index] : []));
  return (
    <>
    <ProjectionRefs editor={props.editor} entry={props.entry} disabled={props.disabled} />
    <Show when={dimensions().length}>
      <div class="cad-editor__dimensions">
        <For each={dimensions()}>
          {(index) => (
            <label class="cad-editor__subfield">
              <code>{constraintLabel(drawing()?.constraints[index] ?? { kind: "distance", refs: [] })}</code>
              <DimensionValue editor={props.editor} entry={props.entry} index={index} disabled={props.disabled} />
            </label>
          )}
        </For>
      </div>
    </Show>
    </>
  );
}
