import { createEffect, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import { hasTarget, makesDatum, schemas, sweepsProfile, whenDefault, type ParamSpec } from "@patchwork-cad/features/schema";
import { parseExpressionAt, type Expression } from "acorn";
import type { RefDiagnostic } from "@patchwork-cad/features/runtime";
import { propertyKey, type Analysis, type FeatureCall } from "../../model/analyze.ts";
import { paramRole } from "../../model/deps.ts";
import { at, calleeName, keys, span, stringValue, type Step } from "../../model/nodes.ts";
import { convertedProfile, drawingEdits } from "../../model/drawing.ts";
import { DrawingFields } from "./DrawingFields.tsx";
import { addToReturn, elements, ensureImports, importedCode, removeElement, removeProp, removeProps, replaceElement, resketch, retarget, retool, setOption, setProp, usedFunctions, type Edit } from "../../model/splice.ts";
import { sketchVariable } from "./regions.ts";
import { operationEdits } from "./operation.ts";
import type { FeatureEntry, ScriptEntry } from "../../model/timeline.ts";
import type { ValueTarget } from "./inserts.ts";
import { derivedBody, isJoint, JOINTS, schemaOf, type Editor } from "./state.ts";
import { JOINT_MOTIONS, JOINT_VALUES } from "@patchwork-cad/features/motion";

/** Whether `text` is one expression that can replace a parameter's value, e.g. not `1,` or `1 // x`, which would break the code around it. */
function isExpression(text: string): boolean {
  try {
    // As in the module it goes into, e.g. no legacy octal `01`.
    const node = parseExpressionAt(text, 0, { ecmaVersion: "latest", sourceType: "module" });
    return node.end === text.length && node.type !== "SequenceExpression";
  } catch {
    return false;
  }
}

/**
 * A text field holding a JS expression (research/02, "Parameters are JS expressions"). It commits
 * as it is typed, whenever the text is an expression, and follows remote changes only while it
 * isn't being edited. Other text is marked and never reaches the code; leaving the field drops it,
 * and so does closing its dialog. Escape restores the value from before the edit. An empty field,
 * only allowed with `allowEmpty`, commits on Enter or blur.
 */
/**
 * An expression field. With `onLeave`, Enter also leaves it, once what it holds is committed, and
 * calls `onLeave`; Escape restoring the value leaves it too.
 */
export function ExpressionInput(props: { value: string; placeholder?: string; label: string; onCommit: (text: string) => boolean; disabled?: boolean; allowEmpty?: boolean; focus?: boolean; onFocused?: () => void; onLeave?: (() => void) | undefined }) {
  let input!: HTMLInputElement;
  const [invalid, setInvalid] = createSignal(false);
  /** The value when the field got the focus. */
  let before = "";
  // A field taken away while it has the focus blurs: what it holds then was committed as it was typed, or isn't a value.
  let mounted = true;
  onCleanup(() => (mounted = false));
  createEffect(() => {
    const value = props.value;
    if (document.activeElement !== input) input.value = value;
  });
  // Focused when asked, after it has its value, once it can be typed in, with its text selected to type over.
  createEffect(() => {
    if (!props.focus || props.disabled) return;
    input.focus();
    input.select();
    props.onFocused?.();
  });
  const commit = (text: string, live: boolean) => {
    const empty = text === "";
    let valid = empty ? props.allowEmpty === true : isExpression(text);
    // The edit itself checks that the code still parses with it.
    if (valid && !(empty && live) && text !== props.value) valid = props.onCommit(text);
    setInvalid(!valid && !empty);
  };
  return (
    <input
      ref={input}
      class="cad-editor__input"
      classList={{ "cad-editor__input--invalid": invalid() }}
      aria-label={props.label}
      aria-invalid={invalid()}
      placeholder={props.placeholder ?? ""}
      disabled={props.disabled}
      onFocus={() => (before = props.value)}
      onInput={() => commit(input.value.trim(), true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          commit(input.value.trim(), false);
          // Text that isn't a value stays, marked, to be mended.
          if (props.onLeave && !invalid()) {
            input.blur();
            props.onLeave();
          }
        }
        // Restoring the value is what Escape does here; with nothing to restore, it closes the dialog.
        if (e.key === "Escape" && input.value !== before) {
          e.preventDefault();
          input.value = before;
          commit(before, false);
          if (props.onLeave) input.blur();
        }
      }}
      onBlur={() => {
        if (!mounted) return;
        commit(input.value.trim(), false);
        if (invalid() || (input.value.trim() === "" && !props.allowEmpty)) {
          input.value = props.value;
          setInvalid(false);
        }
      }}
    />
  );
}

const statusLabel = (d: RefDiagnostic | undefined) => (!d ? "" : d.status === "ok" ? "" : d.status === "missing" ? "missing" : "ambiguous");

/** A reference without its geometric hint, for a chip; the tooltip has the whole code. */
const shortRef = (code: string) => code.replace(/, \{ near: \[[^\]]*\] \}/g, "");

interface FieldProps {
  editor: Editor;
  entry: FeatureEntry;
  name: string;
  spec: ParamSpec;
  source: string;
  disabled: boolean;
  /** Makes a parameter of argument `key` (research/17-parameters.md); says why not, if not. */
  promote?: ((call: FeatureCall, key: string, element?: { path: readonly (string | number)[]; name: string }) => string | undefined) | undefined;
  /** The parameters of the model a module the code imports as `local` is, if it is one and its code is at hand. */
  modelParams?: ((local: string) => readonly ModelParam[] | undefined) | undefined;
}

/** A parameter of another model, as `model()`'s dialog shows it: its name, its default as code and its unit (research/27, "Other models as parts"). */
export interface ModelParam {
  key: string;
  value: string | undefined;
  unit: string | undefined;
}

function propNode(call: FeatureCall, key: string): Expression | undefined {
  return call.props?.find((p) => p.key === key)?.node;
}

const textOf = (source: string, node: { start: number; end: number } | undefined) => (node ? source.slice(node.start, node.end) : "");

/** Edits a value inside the open call's parameter, at `path` below it. */
function editAt(editor: Editor, param: string, path: readonly Step[], text: string): boolean {
  return editor.editOpen((call, analysis) => {
    const node = at(propNode(call, param), path);
    if (!node) return [];
    return [{ ...span(node), text }, ...ensureImports(analysis, usedFunctions(text))];
  });
}

/** Sets a parameter; an extrusion's distance also its operation, where the sketch lies on the body it joins or cuts (research/21, "Sketch from a drawing"). */
function setParam(editor: Editor, key: string, text: string, optional: boolean, fallback?: number): boolean {
  return editor.editOpen((call, analysis) => [
    ...(text === "" && optional ? removeProp(call, key) : [...setProp(call, key, text), ...ensureImports(analysis, usedFunctions(text))]),
    ...(call.type === "extrude" && key === "distance" ? operationEdits(call, analysis, text === "" ? String(fallback ?? "") : text) : []),
  ]);
}

/** A number as code, e.g. `20` or `-1.5`, which can become a parameter's default. */
const NUMBER = /^-?(\d+\.?\d*|\.\d+)$/;

/** A number argument; a document dropped on it gives it a value (research/21, "Dropping, pasting, inserting"). */
function ScalarField(props: FieldProps) {
  const value = () => textOf(props.source, propNode(props.entry.call, props.name));
  const def = props.spec.kind === "length" || props.spec.kind === "angle" || props.spec.kind === "number" ? props.spec.default : undefined;
  const target = (): ValueTarget => ({ kind: "argument", feature: props.entry.name, param: props.name, label: props.spec.label });
  return (
    <div class="cad-editor__scalar" data-drop="value" data-drop-value={JSON.stringify(target())}>
      <ExpressionInput label={props.spec.label} value={value()} placeholder={def !== undefined ? String(def) : ""} disabled={props.disabled} allowEmpty={props.spec.optional ?? false} onCommit={(t) => setParam(props.editor, props.name, t, props.spec.optional ?? false, def)} />
      <Show when={props.promote && NUMBER.test(value())}>
        <button class="cad-editor__link" title="Make a parameter of this value, with it as the default" aria-label="Make a parameter of this value" disabled={props.disabled} onClick={() => props.editor.setNotice(props.promote?.(props.entry.call, props.name))}>
          ƒ
        </button>
      </Show>
    </div>
  );
}

/** A point of a plane, `[x, y]`, each an expression; any other expression, e.g. a variable, as it is. Left out, the spec's default. */
function PointField(props: FieldProps) {
  const node = () => propNode(props.entry.call, props.name);
  const optional = () => props.spec.optional ?? false;
  const part = (i: 0 | 1) => {
    const n = node();
    return n?.type === "ArrayExpression" ? textOf(props.source, n.elements[i] as Expression | undefined) : "";
  };
  const set = (i: 0 | 1, t: string) => {
    const xy = [part(0) || "0", part(1) || "0"];
    xy[i] = t || "0";
    return setParam(props.editor, props.name, optional() && xy.every((v) => v === "0") ? "" : `[${xy.join(", ")}]`, optional());
  };
  return (
    <Show
      when={!node() || node()!.type === "ArrayExpression"}
      fallback={<ExpressionInput label={props.spec.label} value={textOf(props.source, node())} disabled={props.disabled} allowEmpty={optional()} onCommit={(t) => setParam(props.editor, props.name, t, optional())} />}
    >
      <div class="cad-editor__grid">
        <For each={["x", "y"] as const}>
          {(axis, i) => (
            <label class="cad-editor__subfield">
              <span>{axis}</span>
              <ExpressionInput label={`${props.spec.label} ${axis}`} value={part(i() as 0 | 1)} placeholder="0" allowEmpty disabled={props.disabled} onCommit={(t) => set(i() as 0 | 1, t)} />
            </label>
          )}
        </For>
      </div>
    </Show>
  );
}

/**
 * The ranges of a joint's values (research/27): `[from, to]` of a joint's one moving value, or one per
 * value by name, `{ angle: [from, to], offset: [from, to] }`, each end an expression, a row per value.
 * Left out, there is none; any other expression as it is.
 */
function RangeField(props: FieldProps & { spec: Extract<ParamSpec, { kind: "range" }> }) {
  const node = () => propNode(props.entry.call, props.name);
  /** The values it ranges, and whether it is by name. */
  const values = (): readonly string[] => props.spec.values ?? (isJoint(props.entry.type) ? JOINT_MOTIONS[props.entry.type] : []);
  const byName = () => props.spec.values !== undefined;
  /** The range of value `v`, as code, if it is written out. */
  const rangeOf = (v: string): Expression | undefined => {
    const n = node();
    if (!byName()) return n;
    if (n?.type !== "ObjectExpression") return undefined;
    const p = n.properties.find((x) => x.type === "Property" && propertyKey(x) === v);
    return p?.type === "Property" ? (p.value as Expression) : undefined;
  };
  const part = (v: string, i: 0 | 1) => {
    const r = rangeOf(v);
    return r?.type === "ArrayExpression" ? textOf(props.source, r.elements[i] as Expression | undefined) : "";
  };
  /** Written out as the form writes it: an array, or an object of arrays. */
  const editable = () => {
    const n = node();
    if (!n) return true;
    if (!byName()) return n.type === "ArrayExpression";
    return n.type === "ObjectExpression" && n.properties.every((p) => p.type === "Property" && values().includes(propertyKey(p) ?? "") && p.value.type === "ArrayExpression");
  };
  const set = (v: string, i: 0 | 1, t: string) => {
    const ends = (w: string) => {
      const e = [part(w, 0), part(w, 1)];
      if (w === v) e[i] = t;
      // An end left out is the value itself, so that the range holds it.
      const value = textOf(props.source, propNode(props.entry.call, w)) || "0";
      return e.every((x) => x === "") ? undefined : `[${e.map((x) => x || value).join(", ")}]`;
    };
    if (!byName()) return setParam(props.editor, props.name, ends(v) ?? "", true);
    const written = values().flatMap((w) => (ends(w) ? [`${w}: ${ends(w)}`] : []));
    return setParam(props.editor, props.name, written.length ? `{ ${written.join(", ")} }` : "", true);
  };
  return (
    <Show when={editable()} fallback={<ExpressionInput label={props.spec.label} value={textOf(props.source, node())} disabled={props.disabled} allowEmpty onCommit={(t) => setParam(props.editor, props.name, t, true)} />}>
      <div class="cad-editor__ranges">
        <For each={values()}>
          {(v) => (
            <div class="cad-editor__grid" data-value={v}>
              <For each={["from", "to"] as const}>
                {(end, i) => {
                  const label = () => `${props.spec.label}${byName() ? ` of ${v}` : ""} ${end}`;
                  return (
                    <label class="cad-editor__subfield">
                      <span>{byName() ? `${v} ${end}` : end}</span>
                      <span class="cad-editor__scalar">
                        <ExpressionInput label={label()} value={part(v, i() as 0 | 1)} placeholder="none" allowEmpty disabled={props.disabled} onCommit={(t) => set(v, i() as 0 | 1, t)} />
                        {/* A limit as a parameter, as Fusion gives every limit one (research/27). */}
                        <Show when={props.promote && NUMBER.test(part(v, i() as 0 | 1))}>
                          <button
                            class="cad-editor__link"
                            title="Make a parameter of this value, with it as the default"
                            aria-label={`Make a parameter of ${label()}`}
                            disabled={props.disabled}
                            onClick={(e) => {
                              // Not the label's input, which a click on its button would focus.
                              e.preventDefault();
                              props.editor.setNotice(props.promote?.(props.entry.call, props.name, { path: byName() ? [v, i()] : [i()], name: `${v}_${i() === 0 ? "min" : "max"}` }));
                            }}
                          >
                            ƒ
                          </button>
                        </Show>
                      </span>
                    </label>
                  );
                }}
              </For>
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}

/**
 * Values for another model's parameters, `params: { width: 80 }` (research/27, "Other models as
 * parts"): a row per parameter of the model, empty for its default, which shows; each with ƒ, which
 * makes a parameter of this model of it. Values of names the model hasn't stay, to be cleared.
 * Anything but an object of values is edited as it is.
 */
function ModelParamsField(props: FieldProps & { spec: Extract<ParamSpec, { kind: "params" }> }) {
  const node = () => propNode(props.entry.call, props.name);
  const known = () => {
    const of = propNode(props.entry.call, props.spec.from);
    return of?.type === "Identifier" ? props.modelParams?.(of.name) : undefined;
  };
  /** The values written, by name, if it is an object of them. */
  const written = (): Map<string, string> | undefined => {
    const n = node();
    if (!n) return new Map();
    if (n.type !== "ObjectExpression") return undefined;
    const out = new Map<string, string>();
    for (const p of n.properties) {
      const key = p.type === "Property" && !p.computed ? propertyKey(p) : undefined;
      if (key === undefined || p.type !== "Property") return undefined;
      out.set(key, textOf(props.source, p.value));
    }
    return out;
  };
  const rows = (): ModelParam[] => {
    const params = known() ?? [];
    const extra = [...(written()?.keys() ?? [])].filter((k) => !params.some((p) => p.key === k));
    return [...params, ...extra.map((key) => ({ key, value: undefined, unit: undefined }))];
  };
  const set = (key: string, text: string) => {
    const values = new Map(written());
    if (text === "") values.delete(key);
    else values.set(key, text);
    const ordered = rows().flatMap((r) => (values.has(r.key) ? [`${/^[A-Za-z_$][\w$]*$/.test(r.key) ? r.key : JSON.stringify(r.key)}: ${values.get(r.key)}`] : []));
    return setParam(props.editor, props.name, ordered.length ? `{ ${ordered.join(", ")} }` : "", true);
  };
  return (
    <Show when={written() && known()} fallback={<ExpressionInput label={props.spec.label} value={textOf(props.source, node())} disabled={props.disabled} allowEmpty onCommit={(t) => setParam(props.editor, props.name, t, true)} />}>
      <div class="cad-editor__ranges">
        <For each={rows()}>
          {(row) => {
            const value = () => written()?.get(row.key) ?? "";
            const label = () => `${props.spec.label}: ${row.key}`;
            return (
              <label class="cad-editor__subfield cad-editor__subfield--row" data-value={row.key}>
                <span title={row.key}>{row.key}</span>
                <span class="cad-editor__scalar">
                  <ExpressionInput label={label()} value={value()} placeholder={row.value ?? ""} allowEmpty disabled={props.disabled} onCommit={(t) => set(row.key, t)} />
                  <Show when={row.unit}>{(unit) => <span class="cad-editor__muted">{unit()}</span>}</Show>
                  <Show when={props.promote && NUMBER.test(value())}>
                    <button
                      class="cad-editor__link"
                      title="Make a parameter of this value, with it as the default"
                      aria-label={`Make a parameter of ${label()}`}
                      disabled={props.disabled}
                      onClick={(e) => {
                        e.preventDefault();
                        props.editor.setNotice(props.promote?.(props.entry.call, props.name, { path: [row.key], name: row.key }));
                      }}
                    >
                      ƒ
                    </button>
                  </Show>
                </span>
              </label>
            );
          }}
        </For>
      </div>
    </Show>
  );
}

/** `true` or `false`, a checkbox; false is left out. Any other expression as it is. */
function BooleanField(props: FieldProps) {
  const node = () => propNode(props.entry.call, props.name);
  const checked = () => node()?.type === "Literal" && (node() as { value?: unknown }).value === true;
  return (
    <Show when={!node() || (node()!.type === "Literal" && typeof (node() as { value?: unknown }).value === "boolean")} fallback={<ExpressionInput label={props.spec.label} value={textOf(props.source, node())} disabled={props.disabled} allowEmpty onCommit={(t) => setParam(props.editor, props.name, t, true)} />}>
      <input
        type="checkbox"
        aria-label={props.spec.label}
        checked={checked()}
        disabled={props.disabled}
        onChange={(e) => {
          const on = e.currentTarget.checked;
          // Unchecked, the fields it showed go too.
          props.editor.editOpen((call, analysis) => (on ? [...setProp(call, props.name, "true"), ...hiddenEdits(call, analysis, props.entry.name, props.name, "true")] : hiddenEdits(call, analysis, props.entry.name, props.name, "false", [props.name])));
        }}
      />
    </Show>
  );
}

/** A joint's connector (research/27): a face or an edge, picked in the view. */
function ConnectorField(props: FieldProps) {
  const node = () => propNode(props.entry.call, props.name);
  const diagnostic = () => props.entry.trace?.refs.find((d) => d.param === props.name);
  return (
    <div class="cad-editor__refs">
      <Show when={node()} fallback={<span class="cad-editor__muted">nothing selected</span>}>
        <ReferenceChip
          code={textOf(props.source, node())}
          diagnostic={diagnostic()}
          disabled={props.disabled}
          onSuggestion={(s) => props.editor.editOpen((call, analysis) => [...setProp(call, props.name, s), ...ensureImports(analysis, usedFunctions(s))])}
        />
      </Show>
      <PickButton editor={props.editor} param={props.name} kind="connector" multi={false} disabled={props.disabled} label="Select face or edge" />
    </div>
  );
}

/**
 * A joint's type (research/27): a choice that renames the call, keeping the arguments the other type
 * has: values it doesn't place its part by go, and so do ranges of values it doesn't move by; a range
 * of the one value it moves by becomes `[from, to]`, or one by name, as the type takes it.
 */
function JointType(props: { editor: Editor; entry: FeatureEntry; disabled: boolean }) {
  const choose = (type: string) =>
    props.editor.editOpen((call, analysis, source) => {
      const open = source.indexOf("(", call.span.start);
      if (open < 0 || source.slice(call.span.start, open).trim() !== call.type || type === call.type || !isJoint(type) || !isJoint(call.type)) return [];
      const kept = JOINT_VALUES[type];
      const values: readonly string[] = JOINT_VALUES[call.type];
      // The ranges as the new type takes them, by value name; one of a single value as [from, to].
      const range = call.props?.find((p) => p.key === "range");
      const moving: readonly string[] = JOINT_MOTIONS[type];
      const was: readonly string[] = JOINT_MOTIONS[call.type];
      const node = range?.node;
      const ranges: [string, string][] =
        node?.type === "ArrayExpression" && was.length === 1
          ? [[was[0]!, textOf(source, node)]]
          : node?.type === "ObjectExpression"
            ? node.properties.flatMap((p) => (p.type === "Property" && propertyKey(p) !== undefined ? [[propertyKey(p)!, textOf(source, p.value)] as [string, string]] : []))
            : [];
      const keptRanges = ranges.filter(([k]) => moving.includes(k));
      const rangeText = !keptRanges.length ? undefined : moving.length === 1 ? keptRanges[0]![1] : `{ ${keptRanges.map(([k, t]) => `${k}: ${t}`).join(", ")} }`;
      // The arguments written anew, in their order: none of the edits can overlap another.
      const args = (call.props ?? []).flatMap((p) => {
        if (values.includes(p.key) && !kept.includes(p.key)) return [];
        if (p.key === "range") return rangeText ? [`range: ${rangeText}`] : [];
        return [source.slice(p.span.start, p.span.end)];
      });
      const object = call.object ? [{ start: call.object.start, end: call.object.end, text: args.length ? `{ ${args.join(", ")} }` : "{}" }] : [];
      return [{ start: call.span.start, end: open, text: type }, ...object, ...ensureImports(analysis, [type])];
    });
  return (
    <div class="cad-editor__field" data-param="type">
      <span>Type</span>
      <select class="cad-editor__input" aria-label="Type" disabled={props.disabled} value={props.entry.type} onChange={(e) => choose(e.currentTarget.value)}>
        <For each={JOINTS}>{(t) => <option value={t}>{schemas[t].label}</option>}</For>
      </select>
    </div>
  );
}

/** A file's content, an expression that is usually an import's name (research/21, "Files as modules"). */
function FileField(props: FieldProps) {
  return <ExpressionInput label={props.spec.label} value={textOf(props.source, propNode(props.entry.call, props.name))} disabled={props.disabled} onCommit={(t) => setParam(props.editor, props.name, t, false)} />;
}

/**
 * The model a `model()` calls, as code (research/27, "Other models as parts"): Select document picks
 * one in the browser's documents, where those it can call stand out, and a document dropped here is
 * used too; either imports it as a module if the code doesn't yet.
 */
function ModelField(props: FieldProps) {
  return (
    <div class="cad-editor__refs" data-drop="model">
      <ExpressionInput label={props.spec.label} value={textOf(props.source, propNode(props.entry.call, props.name))} disabled={props.disabled} onCommit={(t) => setParam(props.editor, props.name, t, false)} />
      <PickButton editor={props.editor} param={props.name} kind="document" multi={false} disabled={props.disabled} label="Select document" />
    </div>
  );
}

/**
 * An extrusion or revolution that starts to join, cut or intersect needs a target: the body its
 * sketch lies on, as in Fusion, or else the one the user picks next.
 */
function targetForOperation(editor: Editor, entry: FeatureEntry, operation: string): boolean {
  let pickNext = false;
  const done = editor.editOpen((call, analysis) => {
    const edits = [...setProp(call, "operation", JSON.stringify(operation)), ...hiddenEdits(call, analysis, entry.name, "operation", operation)];
    if (!sweepsProfile(entry.type) || operation === "new" || call.props?.some((p) => p.key === "target")) return edits;
    const sketch = call.props?.find((p) => p.key === "sketch")?.node;
    const onFace = sketch?.type === "Identifier" ? analysis.calls.find((c) => c.variable === sketch.name)?.props?.find((p) => p.key === "body")?.node : undefined;
    if (onFace?.type !== "Identifier") {
      pickNext = true;
      return edits;
    }
    return [...edits, ...setProp(call, "target", onFace.name), ...retarget(analysis, call, entry.name, undefined, onFace.name)];
  });
  if (pickNext) editor.setPickTarget({ param: "target", kind: "body", multi: false });
  return done;
}

function ChoiceField(props: FieldProps & { spec: Extract<ParamSpec, { kind: "choice" }> }) {
  const node = () => propNode(props.entry.call, props.name);
  const value = () => stringValue(node()) ?? (node() ? "" : (props.spec.default ?? ""));
  const choose = (option: string) =>
    props.name === "operation" && sweepsProfile(props.entry.type) && hasTarget(props.entry.type)
      ? targetForOperation(props.editor, props.entry, option)
      : props.editor.editOpen((call, analysis) => [...setProp(call, props.name, JSON.stringify(option)), ...hiddenEdits(call, analysis, props.entry.name, props.name, option)]);
  return (
    <select class="cad-editor__input" aria-label={props.spec.label} disabled={props.disabled} value={value()} onChange={(e) => choose(e.currentTarget.value)}>
      <For each={props.spec.options}>{(o) => <option value={o}>{o}</option>}</For>
      <Show when={!props.spec.options.includes(value())}>
        <option value="">{textOf(props.source, node()) || "—"}</option>
      </Show>
    </select>
  );
}

/**
 * A body or sketch parameter, filled by picking (research/15, "Availability"): in the 3D view, the
 * browser or the timeline. An optional one can be cleared.
 */
function VersionField(props: FieldProps & { of: "body" | "sketch" }) {
  const value = () => textOf(props.source, propNode(props.entry.call, props.name));
  const clear = () =>
    props.editor.editOpen((call, analysis) => [...removeProp(call, props.name), ...(props.of === "sketch" ? resketch(analysis, call, value() || undefined, undefined) : [])]);
  return (
    <div class="cad-editor__refs">
      <Show when={value()} fallback={<span class="cad-editor__muted">none</span>}>
        <span class="cad-editor__version" data-kind={props.of} title={value()}>
          <code>{value()}</code>
          <Show when={props.spec.optional}>
            <button class="cad-editor__link" aria-label={`clear ${props.spec.label}`} disabled={props.disabled} onClick={clear}>
              ×
            </button>
          </Show>
        </span>
      </Show>
      <PickButton editor={props.editor} param={props.name} kind={props.of} multi={false} disabled={props.disabled} label={`Select ${props.of}`} />
    </div>
  );
}

/** A list of bodies or sketches, e.g. a combine's tools or a loft's sections: a chip each, added and removed by picking. */
function VersionListField(props: FieldProps & { of: "body" | "sketch" | "feature" }) {
  const items = () => elements(props.entry.call, props.name).map((s) => props.source.slice(s.start, s.end));
  return (
    <div class="cad-editor__refs">
      <For each={items()} fallback={<span class="cad-editor__muted">nothing selected</span>}>
        {(code, i) => (
          <span class="cad-editor__version" data-kind={props.of} title={code}>
            <code>{code}</code>
            <button
              class="cad-editor__link"
              aria-label={`remove ${code}`}
              disabled={props.disabled}
              onClick={() => props.editor.editOpen((call, analysis) => [...removeElement(call, props.name, i()), ...(props.of === "feature" ? [] : retool(analysis, call, undefined, code))])}
            >
              ×
            </button>
          </span>
        )}
      </For>
      <PickButton editor={props.editor} param={props.name} kind={props.of} multi disabled={props.disabled} label={props.of === "body" ? "Select bodies" : props.of === "feature" ? "Select features" : "Select sketches"} />
    </div>
  );
}

/** A chip per reference, with its status from the last build and the suggestion to accept. */
export function ReferenceChip(props: { code: string; diagnostic: RefDiagnostic | undefined; onRemove?: () => void; onSuggestion?: (code: string) => void; disabled: boolean }) {
  return (
    <span class="cad-editor__chip" data-status={props.diagnostic?.status ?? "unknown"} title={props.diagnostic?.message ? `${props.code}\n${props.diagnostic.message}` : props.code}>
      <code>{shortRef(props.code)}</code>
      <Show when={statusLabel(props.diagnostic)}>
        <span class="cad-editor__chip-status">{statusLabel(props.diagnostic)}</span>
      </Show>
      <Show when={props.diagnostic?.suggestion}>
        {(s) => (
          <button class="cad-editor__link" disabled={props.disabled} onClick={() => props.onSuggestion?.(s())}>
            use suggestion
          </button>
        )}
      </Show>
      <Show when={props.onRemove}>
        <button class="cad-editor__link" aria-label="remove" disabled={props.disabled} onClick={() => props.onRemove?.()}>
          ×
        </button>
      </Show>
    </span>
  );
}

export function PickButton(props: { editor: Editor; param: string; kind: "face" | "edge" | "body" | "sketch" | "version" | "region" | "connector" | "feature" | "document"; multi: boolean; disabled: boolean; label?: string }) {
  const active = () => props.editor.pickTarget()?.param === props.param;
  return (
    <button
      class="cad-editor__button"
      aria-pressed={active()}
      disabled={props.disabled}
      onClick={() => props.editor.setPickTarget(active() ? undefined : { param: props.param, kind: props.kind, multi: props.multi })}
    >
      {active() ? "Done selecting" : (props.label ?? `Select ${props.kind}s`)}
    </button>
  );
}

function ReferenceListField(props: FieldProps & { spec: Extract<ParamSpec, { kind: "edges" | "faces" }> }) {
  return (
    <Show when={props.spec.multi} fallback={<ReferenceField {...props} />}>
      <ReferenceList {...props} />
    </Show>
  );
}

/** One face or edge, e.g. a decal's face. */
function ReferenceField(props: FieldProps & { spec: Extract<ParamSpec, { kind: "edges" | "faces" }> }) {
  const node = () => propNode(props.entry.call, props.name);
  const diagnostic = () => props.entry.trace?.refs.find((d) => d.param === props.name);
  return (
    <div class="cad-editor__refs">
      <Show when={node()} fallback={<span class="cad-editor__muted">nothing selected</span>}>
        <ReferenceChip
          code={textOf(props.source, node())}
          diagnostic={diagnostic()}
          disabled={props.disabled}
          onSuggestion={(s) => props.editor.editOpen((call, analysis) => [...setProp(call, props.name, s), ...ensureImports(analysis, usedFunctions(s))])}
        />
      </Show>
      <PickButton editor={props.editor} param={props.name} kind={props.spec.kind === "edges" ? "edge" : "face"} multi={false} disabled={props.disabled} label={`Select ${props.spec.kind === "edges" ? "edge" : "face"}`} />
    </div>
  );
}

function ReferenceList(props: FieldProps & { spec: Extract<ParamSpec, { kind: "edges" | "faces" }> }) {
  const items = () => elements(props.entry.call, props.name).map((s) => props.source.slice(s.start, s.end));
  const diagnostic = (index: number) => props.entry.trace?.refs.find((d) => d.param === props.name && d.index === index);
  const kind = props.spec.kind === "edges" ? "edge" : "face";
  return (
    <div class="cad-editor__refs">
      <For each={items()} fallback={<span class="cad-editor__muted">nothing selected</span>}>
        {(code, i) => (
          <ReferenceChip
            code={code}
            diagnostic={diagnostic(i())}
            disabled={props.disabled}
            onRemove={() => props.editor.editOpen((call) => removeElement(call, props.name, i()))}
            onSuggestion={(s) => props.editor.editOpen((call, analysis) => [...replaceElement(call, props.name, i(), s), ...ensureImports(analysis, usedFunctions(s))])}
          />
        )}
      </For>
      <PickButton editor={props.editor} param={props.name} kind={kind} multi disabled={props.disabled} />
    </div>
  );
}

const PLANES = ["XY", "XZ", "YZ"];

function PlaneField(props: FieldProps) {
  const node = () => propNode(props.entry.call, props.name);
  const origin = () => (calleeName(node()) === "plane" ? node() : undefined);
  const name = () => {
    const n = origin();
    return n?.type === "CallExpression" ? stringValue(n.arguments[0] as Expression | undefined) : undefined;
  };
  const offset = () => {
    const n = origin();
    return n?.type === "CallExpression" ? textOf(props.source, n.arguments[1]) : "";
  };
  /** The construction planes before the feature, and the one it lies on, if it is one of them. */
  const constructed = () => datumsBefore(props.editor, props.entry, "plane");
  const construction = () => {
    const n = node();
    return n?.type === "Identifier" && constructed().includes(n.name) ? n.name : undefined;
  };
  const diagnostic = () => props.entry.trace?.refs.find((d) => d.param === props.name);
  /** Sets the plane's code; an origin or a construction plane lies on no body, so the face's body goes. */
  const setCode = (code: string): boolean =>
    props.editor.editOpen((call, analysis) => {
      const body = derivedBody(call.type, props.name);
      return [...setProp(call, props.name, code), ...(body ? removeProp(call, body) : []), ...ensureImports(analysis, usedFunctions(code))];
    });
  const setPlane = (plane: string, off: string): boolean => setCode(`plane(${JSON.stringify(plane)}${off && off !== "0" ? `, ${off}` : ""})`);
  const choose = (value: string) => (PLANES.includes(value) ? setPlane(value, offset()) : setCode(value));
  return (
    <div class="cad-editor__refs">
      <Show
        when={origin() || construction()}
        fallback={
          <Show when={node()}>
            <ReferenceChip
              code={textOf(props.source, node())}
              diagnostic={diagnostic()}
              disabled={props.disabled}
              onSuggestion={(s) => props.editor.editOpen((call, analysis) => [...setProp(call, props.name, s), ...ensureImports(analysis, usedFunctions(s))])}
            />
          </Show>
        }
      >
        <select class="cad-editor__input" aria-label="Origin plane" disabled={props.disabled} value={construction() ?? name() ?? ""} onChange={(e) => choose(e.currentTarget.value)}>
          <For each={[...PLANES, ...constructed()]}>{(p) => <option value={p}>{p}</option>}</For>
        </select>
        <Show when={origin()}>
          <ExpressionInput label="Offset" value={offset()} placeholder="0" disabled={props.disabled} allowEmpty onCommit={(t) => setPlane(name() ?? "XY", t)} />
        </Show>
      </Show>
      <Show when={!origin() && !construction()}>
        <button class="cad-editor__button" disabled={props.disabled} onClick={() => setPlane("XY", "")}>
          Origin plane
        </button>
      </Show>
      <PickButton editor={props.editor} param={props.name} kind="face" multi={false} disabled={props.disabled} />
    </div>
  );
}

/**
 * A path to sweep along: a path of a sketch before the feature, chosen from a list, open paths
 * first, or edges picked in the view, whose body is set with them.
 */
function PathField(props: FieldProps) {
  const node = () => propNode(props.entry.call, props.name);
  const value = () => textOf(props.source, node());
  const options = () => {
    const entries = props.editor.timeline().entries;
    const index = entries.findIndex((e) => e.kind === "feature" && e.name === props.entry.name);
    return entries.slice(0, index < 0 ? entries.length : index).flatMap((e) => (e.kind === "feature" && e.type === "sketch" ? (e.trace?.paths ?? []).map((id) => `${e.name}.path(${JSON.stringify(id)})`) : []));
  };
  const listed = () => options().includes(value());
  const edges = () => (node()?.type === "ArrayExpression" ? elements(props.entry.call, props.name).map((s) => props.source.slice(s.start, s.end)) : []);
  const diagnostic = (index: number) => props.entry.trace?.refs.find((d) => d.param === props.name && d.index === index);
  const choose = (code: string) => {
    if (props.editor.pickTarget()?.param === props.name) props.editor.setPickTarget(undefined);
    return props.editor.editOpen((call) => {
      const body = derivedBody(call.type, props.name);
      return [...setProp(call, props.name, code), ...(body ? removeProp(call, body) : [])];
    });
  };
  return (
    <div class="cad-editor__refs">
      <select class="cad-editor__input" aria-label={props.spec.label} disabled={props.disabled} value={listed() ? value() : ""} onChange={(e) => e.currentTarget.value && choose(e.currentTarget.value)}>
        <option value="">{node() && !listed() ? "edges" : "—"}</option>
        <For each={options()}>{(o) => <option value={o}>{o}</option>}</For>
      </select>
      <For each={edges()}>
        {(code, i) => (
          <ReferenceChip
            code={code}
            diagnostic={diagnostic(i())}
            disabled={props.disabled}
            onRemove={() => props.editor.editOpen((call) => removeElement(call, props.name, i()))}
            onSuggestion={(s) => props.editor.editOpen((call, analysis) => [...replaceElement(call, props.name, i(), s), ...ensureImports(analysis, usedFunctions(s))])}
          />
        )}
      </For>
      {/* Edges, only where the path may be edges: then it has their body. */}
      <Show when={derivedBody(props.entry.type, props.name)}>
        <PickButton editor={props.editor} param={props.name} kind="edge" multi disabled={props.disabled} label="Select edges" />
      </Show>
    </div>
  );
}

/**
 * Points of the sketch in parameter `from`, by id (`points()`): one, chosen from a list, e.g. an
 * instance pattern's origin; or some, checked, all but the origin by default.
 */
function PointIdsField(props: FieldProps & { spec: Extract<ParamSpec, { kind: "pointId" | "pointIds" | "pathIds" }> }) {
  const node = () => propNode(props.entry.call, props.name);
  const ids = () => {
    const n = propNode(props.entry.call, props.spec.from);
    const name = n?.type === "Identifier" ? n.name : undefined;
    const entry = props.editor.timeline().entries.find((e) => e.kind === "feature" && e.name === name);
    return entry?.kind === "feature" ? ((props.spec.kind === "pathIds" ? entry.trace?.paths : entry.trace?.pointIds) ?? []) : [];
  };
  /** Left out, all of them but the origin, or for paths none. */
  const byDefault = (): string[] => (props.spec.kind === "pathIds" ? [] : listed());
  const origin = () => stringValue(propNode(props.entry.call, "origin"));
  const chosen = () => {
    const n = node();
    return n?.type === "ArrayExpression" ? n.elements.flatMap((e) => (e && e.type !== "SpreadElement" ? [stringValue(e)].filter((x): x is string => x !== undefined) : [])) : undefined;
  };
  const listed = () => (props.spec.kind === "pointIds" ? ids().filter((id) => id !== origin()) : ids());
  const toggle = (id: string, on: boolean) => {
    const now = new Set(chosen() ?? byDefault());
    if (on) now.add(id);
    else now.delete(id);
    const next = listed().filter((x) => now.has(x));
    const all = props.spec.kind === "pathIds" ? next.length === 0 : next.length === listed().length;
    return setParam(props.editor, props.name, all ? "" : `[${next.map((x) => JSON.stringify(x)).join(", ")}]`, true);
  };
  return (
    <Show
      when={props.spec.kind !== "pointId"}
      fallback={
        <select class="cad-editor__input" aria-label={props.spec.label} disabled={props.disabled} value={stringValue(node()) ?? ""} onChange={(e) => e.currentTarget.value && setParam(props.editor, props.name, JSON.stringify(e.currentTarget.value), false)}>
          <Show when={!ids().includes(stringValue(node()) ?? "")}>
            <option value="">{textOf(props.source, node()) || "—"}</option>
          </Show>
          <For each={ids()}>{(id) => <option value={id}>{id}</option>}</For>
        </select>
      }
    >
      <div class="cad-editor__checks">
        <For each={listed()} fallback={<span class="cad-editor__muted">no points</span>}>
          {(id) => (
            <label>
              <input type="checkbox" aria-label={`${props.spec.label} ${id}`} disabled={props.disabled} checked={(chosen() ?? byDefault()).includes(id)} onChange={(e) => toggle(id, e.currentTarget.checked)} />
              {id}
            </label>
          )}
        </For>
      </div>
    </Show>
  );
}

/** The variables of the construction planes or axes made before the open feature (research/26, "Construction geometry"). */
function datumsBefore(editor: Editor, entry: FeatureEntry, kind: "plane" | "axis"): string[] {
  const entries = editor.timeline().entries;
  const index = entries.findIndex((e) => e.kind === "feature" && e.name === entry.name);
  return entries.slice(0, index < 0 ? entries.length : index).flatMap((e) => (e.kind === "feature" && makesDatum(e.type) === kind ? [e.name] : []));
}

/** A point in space, `[x, y, z]`, each an expression; any other expression as it is. */
function VectorField(props: FieldProps) {
  const node = () => propNode(props.entry.call, props.name);
  const part = (i: number) => {
    const n = node();
    return n?.type === "ArrayExpression" ? textOf(props.source, n.elements[i] as Expression | undefined) : "";
  };
  const set = (i: number, t: string) => {
    const xyz = [part(0) || "0", part(1) || "0", part(2) || "0"];
    xyz[i] = t || "0";
    return setParam(props.editor, props.name, `[${xyz.join(", ")}]`, false);
  };
  return (
    <Show when={!node() || node()!.type === "ArrayExpression"} fallback={<ExpressionInput label={props.spec.label} value={textOf(props.source, node())} disabled={props.disabled} onCommit={(t) => setParam(props.editor, props.name, t, false)} />}>
      <div class="cad-editor__grid">
        <For each={["x", "y", "z"] as const}>
          {(axis, i) => (
            <label class="cad-editor__subfield">
              <span>{axis}</span>
              <ExpressionInput label={`${props.spec.label} ${axis}`} value={part(i())} placeholder="0" allowEmpty disabled={props.disabled} onCommit={(t) => set(i(), t)} />
            </label>
          )}
        </For>
      </div>
    </Show>
  );
}

const AXES = ["X", "Y", "Z"];

/**
 * An axis (research/26, "Implementation"): an origin axis, a construction axis or a straight line of
 * the feature's own sketch, chosen from a list, or an edge or cylindrical face, picked in the view,
 * whose body is set with it. Any other expression is shown as it is, with its status from the last build.
 */
function AxisField(props: FieldProps) {
  const node = () => propNode(props.entry.call, props.name);
  const value = () => textOf(props.source, node());
  const sketch = () => sketchVariable(props.entry.call);
  const lines = () => {
    const name = sketch();
    const entry = props.editor.timeline().entries.find((e) => e.kind === "feature" && e.name === name);
    return entry?.kind === "feature" ? (entry.trace?.lines ?? []) : [];
  };
  /** The options as code: the origin axes, the construction axes before the feature, then the sketch's lines. */
  const options = () => [
    ...AXES.map((a) => ({ code: `axis(${JSON.stringify(a)})`, label: `${a} axis` })),
    ...datumsBefore(props.editor, props.entry, "axis").map((name) => ({ code: name, label: name })),
    ...lines().map((id) => ({ code: `${sketch()}.line(${JSON.stringify(id)})`, label: `${sketch()} ${id}` })),
  ];
  const listed = () => options().some((o) => o.code === value());
  const diagnostic = () => props.entry.trace?.refs.find((d) => d.param === props.name);
  const choose = (code: string) => {
    // A chosen axis ends picking one.
    if (props.editor.pickTarget()?.param === props.name) props.editor.setPickTarget(undefined);
    return props.editor.editOpen((call, analysis) => {
      const body = derivedBody(call.type, props.name);
      return [...setProp(call, props.name, code), ...(body ? removeProp(call, body) : []), ...ensureImports(analysis, usedFunctions(code))];
    });
  };
  return (
    <div class="cad-editor__refs">
      <select class="cad-editor__input" aria-label={props.spec.label} disabled={props.disabled} value={listed() ? value() : ""} onChange={(e) => e.currentTarget.value && choose(e.currentTarget.value)}>
        <Show when={!listed()}>
          <option value="">{node() ? "edge or face" : "—"}</option>
        </Show>
        <For each={options()}>{(o) => <option value={o.code}>{o.label}</option>}</For>
      </select>
      <Show when={node() && !listed()}>
        <ReferenceChip code={value()} diagnostic={diagnostic()} disabled={props.disabled} onSuggestion={(s) => props.editor.editOpen((call, analysis) => [...setProp(call, props.name, s), ...ensureImports(analysis, usedFunctions(s))])} />
      </Show>
      <PickButton editor={props.editor} param={props.name} kind="connector" multi={false} disabled={props.disabled} label="Select edge or face" />
    </div>
  );
}

const PROFILES: Record<string, string> = {
  rect: "rect({ from: [0, 0], to: [20, 10] })",
  circle: "circle({ center: [0, 0], radius: 5 })",
  polygon: "polygon({ a: [0, 0], b: [20, 0], c: [0, 10] })",
  text: 'text("Text", { size: 10 })',
  points: "points({ o: [0, 0], a: [20, 0] })",
  // Written on lines of its own (`sampleDrawing`).
  drawing: "drawing()",
};

/** "Edit in sketch": the sketch's profile becomes a drawing, which the sketch mode then edits. */
function editInSketch(editor: Editor, sketch: string): void {
  if (editor.editOpen((call, analysis, source) => drawingEdits(call, analysis, source))) editor.setSketching(sketch);
}

/** The sketch's profile: rectangle, circle or polygon, each value an expression. */
function ProfileField(props: FieldProps) {
  const node = () => propNode(props.entry.call, props.name);
  const kind = () => calleeName(node()) ?? "";
  const value = (path: Step[]) => textOf(props.source, at(node(), path));
  const field = (label: string, path: Step[]) => (
    <label class="cad-editor__subfield">
      <span>{label}</span>
      <ExpressionInput label={label} value={value(path)} disabled={props.disabled} onCommit={(t) => editAt(props.editor, props.name, path, t)} />
    </label>
  );
  const replaceProfile = (code: string) =>
    props.editor.editOpen((call, analysis, source) => {
      if (code === PROFILES["drawing"]) return drawingEdits(call, analysis, source, props.name);
      const imported = importedCode(analysis, code);
      return [...setProp(call, props.name, imported.code), ...imported.edits];
    });
  const segments = () => keys(node());
  return (
    <div class="cad-editor__profile">
      <select class="cad-editor__input" aria-label="Profile kind" disabled={props.disabled} value={kind()} onChange={(e) => replaceProfile(PROFILES[e.currentTarget.value]!)}>
        <For each={Object.keys(PROFILES)}>{(k) => <option value={k}>{k}</option>}</For>
        <Show when={kind() === "svg"}>
          <option value="svg">svg</option>
        </Show>
        <Show when={!PROFILES[kind()] && kind() !== "svg"}>
          <option value="">{textOf(props.source, node()) || "—"}</option>
        </Show>
      </select>
      <Show when={kind() === "rect"}>
        <div class="cad-editor__grid">
          {field("from x", ["from", 0])}
          {field("from y", ["from", 1])}
          {field("to x", ["to", 0])}
          {field("to y", ["to", 1])}
        </div>
      </Show>
      <Show when={kind() === "circle"}>
        <div class="cad-editor__grid">
          {field("center x", ["center", 0])}
          {field("center y", ["center", 1])}
          {field("radius", ["radius"])}
        </div>
      </Show>
      <Show when={kind() === "text"}>
        <TextFields {...props} size={props.entry.trace?.size} />
      </Show>
      <Show when={kind() === "svg"}>
        <code class="cad-editor__drawing" title="The drawing">
          {textOf(props.source, (node() as { arguments?: Expression[] } | undefined)?.arguments?.[0])}
        </code>
        <SvgFields {...props} size={props.entry.trace?.size} />
      </Show>
      <Show when={kind() === "drawing"}>
        <DrawingFields editor={props.editor} entry={props.entry} disabled={props.disabled} />
      </Show>
      <Show when={kind() === "polygon" || kind() === "points"}>
        <div class="cad-editor__grid cad-editor__grid--segments">
          <For each={segments()}>
            {(id) => (
              <>
                <code title={kind() === "points" ? "point id: what an instance pattern places by" : "segment id: the name its side face gets"}>{id}</code>
                {field(`${id} x`, [id, 0])}
                {field(`${id} y`, [id, 1])}
              </>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

/**
 * An extrusion's profiles (research/21, "Sketch from a drawing"): a chip per region it names, picked
 * in the view, and Filled, which names all that the drawing fills. Without any, a sketch's only one.
 */
function RegionsField(props: FieldProps) {
  const node = () => propNode(props.entry.call, props.name);
  const items = () => {
    const n = node();
    if (!n) return [];
    if (n.type !== "ArrayExpression") return [{ code: textOf(props.source, n), index: undefined }];
    return elements(props.entry.call, props.name).map((s, index) => ({ code: props.source.slice(s.start, s.end), index }));
  };
  const diagnostic = (index: number | undefined) => props.entry.trace?.refs.find((d) => d.param === props.name && d.index === index);
  const sketch = () => sketchVariable(props.entry.call);
  const regions = () => {
    const name = sketch();
    const entry = props.editor.timeline().entries.find((e) => e.kind === "feature" && e.name === name);
    return entry?.kind === "feature" ? entry.trace?.regions : undefined;
  };
  const filled = () => (sketch() ? `${sketch()}.filled` : undefined);
  const remove = (index: number | undefined) => props.editor.editOpen((call) => (index === undefined ? setProp(call, props.name, "[]") : removeElement(call, props.name, index)));
  return (
    <div class="cad-editor__refs">
      <For each={items()} fallback={<span class="cad-editor__muted">{regions()?.length === 1 ? "its only profile" : "none"}</span>}>
        {(item) => (
          <ReferenceChip
            code={item.code}
            diagnostic={diagnostic(item.index)}
            disabled={props.disabled}
            onRemove={() => remove(item.index)}
            onSuggestion={(s) => props.editor.editOpen((call) => (item.index === undefined ? setProp(call, props.name, `[${s}]`) : replaceElement(call, props.name, item.index, s)))}
          />
        )}
      </For>
      <PickButton editor={props.editor} param={props.name} kind="region" multi disabled={props.disabled || !regions()?.length} label="Select profiles" />
      <Show when={filled() && regions()?.some((r) => r.filled) && textOf(props.source, node()) !== filled()}>
        <button class="cad-editor__button" title={`Every profile the drawing fills: ${filled()}`} disabled={props.disabled} onClick={() => props.editor.editOpen((call) => setProp(call, props.name, filled()!))}>
          Filled
        </button>
      </Show>
    </div>
  );
}

/** How an SVG profile is sized: as the drawing is, or to a width, a height or a scale. */
const SVG_SIZES = ["natural", "width", "height", "scale"] as const;

/** The options of a profile call, `svg(logo, { … })` or `text("…", { … })`: reading and setting them, and its centre, an option either has. */
function profileOptions(props: FieldProps) {
  const profileOf = (call: FeatureCall) => {
    const n = call.props?.find((p) => p.key === props.name)?.node;
    return n?.type === "CallExpression" ? n : undefined;
  };
  const property = (call: FeatureCall, key: string) => {
    const options = profileOf(call)?.arguments[1];
    const p = options?.type === "ObjectExpression" ? options.properties.find((x) => x.type === "Property" && !x.computed && x.key.type === "Identifier" && x.key.name === key) : undefined;
    return p?.type === "Property" ? p : undefined;
  };
  const option = (key: string) => property(props.entry.call, key)?.value as Expression | undefined;
  const setOptionOf = (key: string, text: string | undefined) =>
    props.editor.editOpen((call) => {
      const node = profileOf(call);
      return node ? setOption(node, key, text) : [];
    });
  const center = (i: 0 | 1) => {
    const n = option("center");
    return n?.type === "ArrayExpression" ? textOf(props.source, n.elements[i] as Expression | undefined) : "";
  };
  const setCenter = (i: 0 | 1, t: string) => {
    const xy = [center(0) || "0", center(1) || "0"];
    xy[i] = t || "0";
    return setOptionOf("center", xy.every((v) => v === "0") ? undefined : `[${xy.join(", ")}]`);
  };
  const centerFields = () => (
    <>
      <label class="cad-editor__subfield">
        <span>center x</span>
        <ExpressionInput label="center x" value={center(0)} placeholder="0" allowEmpty disabled={props.disabled} onCommit={(t) => setCenter(0, t)} />
      </label>
      <label class="cad-editor__subfield">
        <span>center y</span>
        <ExpressionInput label="center y" value={center(1)} placeholder="0" allowEmpty disabled={props.disabled} onCommit={(t) => setCenter(1, t)} />
      </label>
    </>
  );
  return { profileOf, property, option, setOptionOf, centerFields };
}

/** The fonts the editor has (`kernel/fonts.ts`), which a text offers; another family stays as it is. */
const TEXT_FONTS = ["Liberation Sans", "Liberation Serif", "Liberation Mono"];
const TEXT_ALIGNS = ["start", "middle", "end"];

/** A text profile, `text("Label", { size, font, bold, italic, align, center })`: its text, its font and where its middle lies (research/21, "Text"). */
function TextFields(props: FieldProps & { size: [number, number] | undefined }) {
  const { profileOf, option, setOptionOf, centerFields } = profileOptions(props);
  const content = () => profileOf(props.entry.call)?.arguments[0] as Expression | undefined;
  const setContent = (code: string) =>
    props.editor.editOpen((call) => {
      const first = profileOf(call)?.arguments[0];
      return first ? [{ start: first.start, end: first.end, text: code }] : [];
    });
  const font = () => stringValue(option("font")) ?? (option("font") ? "" : TEXT_FONTS[0]!);
  const align = () => stringValue(option("align")) ?? (option("align") ? "" : "start");
  const flag = (key: string) => textOf(props.source, option(key)) === "true";
  let area!: HTMLTextAreaElement;
  createEffect(() => {
    const value = stringValue(content());
    if (value !== undefined && document.activeElement !== area) area.value = value;
  });
  return (
    <div class="cad-editor__grid">
      {/* A string as it is typed; any other expression, e.g. a parameter, as code. */}
      <Show
        when={stringValue(content()) !== undefined}
        fallback={
          <label class="cad-editor__subfield">
            <span>text</span>
            <ExpressionInput label="Text" value={textOf(props.source, content())} disabled={props.disabled} onCommit={setContent} />
          </label>
        }
      >
        <label class="cad-editor__subfield cad-editor__subfield--wide">
          <span>text</span>
          <textarea ref={area} class="cad-editor__input" aria-label="Text" rows={2} disabled={props.disabled} onInput={(e) => setContent(JSON.stringify(e.currentTarget.value))} />
        </label>
      </Show>
      <label class="cad-editor__subfield">
        <span>font</span>
        <select class="cad-editor__input" aria-label="Font" disabled={props.disabled} value={font()} onChange={(e) => setOptionOf("font", e.currentTarget.value === TEXT_FONTS[0] ? undefined : JSON.stringify(e.currentTarget.value))}>
          <For each={TEXT_FONTS}>{(f) => <option value={f}>{f}</option>}</For>
          <Show when={!TEXT_FONTS.includes(font())}>
            <option value={font()}>{font() || textOf(props.source, option("font"))}</option>
          </Show>
        </select>
      </label>
      <label class="cad-editor__subfield">
        <span>size</span>
        <ExpressionInput label="Text size" value={textOf(props.source, option("size"))} placeholder="10" allowEmpty disabled={props.disabled} onCommit={(t) => setOptionOf("size", t || undefined)} />
      </label>
      <label class="cad-editor__subfield">
        <span>align</span>
        <select class="cad-editor__input" aria-label="Align" disabled={props.disabled} value={align()} onChange={(e) => setOptionOf("align", e.currentTarget.value === "start" ? undefined : JSON.stringify(e.currentTarget.value))}>
          <For each={TEXT_ALIGNS}>{(a) => <option value={a}>{a}</option>}</For>
        </select>
      </label>
      <div class="cad-editor__subfield">
        <span>style</span>
        <div class="cad-editor__checks">
          <For each={["bold", "italic"] as const}>
            {(key) => (
              <label>
                <input type="checkbox" aria-label={key === "bold" ? "Bold" : "Italic"} disabled={props.disabled} checked={flag(key)} onChange={(e) => setOptionOf(key, e.currentTarget.checked ? "true" : undefined)} />
                {key}
              </label>
            )}
          </For>
        </div>
      </div>
      {centerFields()}
      <Show when={props.size}>{(s) => <span class="cad-editor__muted" data-size>{`${+s()[0].toFixed(2)} × ${+s()[1].toFixed(2)}`}</span>}</Show>
    </div>
  );
}

/** An SVG profile, `svg(logo, { width, center })`: the drawing, its size and where its middle lies (research/21, "Sketch from a drawing"). */
function SvgFields(props: FieldProps & { size: [number, number] | undefined }) {
  const { profileOf, property, option, setOptionOf, centerFields } = profileOptions(props);
  const sizing = () => SVG_SIZES.find((k) => k !== "natural" && option(k)) ?? "natural";
  /** Sizes it another way: the other option in place of the one it has, at the size it has now, or as drawn. */
  const chooseSizing = (next: string) =>
    props.editor.editOpen((call) => {
      const node = profileOf(call);
      const current = sizing();
      if (!node || next === current) return [];
      if (next === "natural") return setOption(node, current, undefined);
      const value = next === "scale" ? "1" : String(+(props.size?.[next === "height" ? 1 : 0] ?? 10).toFixed(2));
      if (current === "natural") return setOption(node, next, value);
      const p = property(call, current)!;
      return [{ start: p.key.start, end: p.value.end, text: `${next}: ${value}` }];
    });
  return (
    <div class="cad-editor__grid">
      <label class="cad-editor__subfield">
        <span>Size</span>
        <select class="cad-editor__input" aria-label="Size" disabled={props.disabled} value={sizing()} onChange={(e) => chooseSizing(e.currentTarget.value)}>
          <For each={SVG_SIZES}>{(k) => <option value={k}>{k === "natural" ? "as drawn" : k}</option>}</For>
        </select>
      </label>
      {/* A field of its own per option: text typed for the width is never committed as the height. */}
      <Show when={sizing() !== "natural" && sizing()} keyed>
        {(key) => (
          <label class="cad-editor__subfield">
            <span>{key}</span>
            <ExpressionInput label={key} value={textOf(props.source, option(key))} disabled={props.disabled} onCommit={(t) => setOptionOf(key, t)} />
          </label>
        )}
      </Show>
      {centerFields()}
      <Show when={props.size}>{(s) => <span class="cad-editor__muted" data-size>{`${+s()[0].toFixed(2)} × ${+s()[1].toFixed(2)}`}</span>}</Show>
    </div>
  );
}

function Field(props: FieldProps): JSX.Element {
  const spec = props.spec;
  switch (spec.kind) {
    case "length":
    case "angle":
    case "number":
      return <ScalarField {...props} />;
    case "choice":
      return <ChoiceField {...props} spec={spec} />;
    case "body":
      return <VersionField {...props} of="body" />;
    case "sketch":
      return <VersionField {...props} of="sketch" />;
    case "bodies":
      return <VersionListField {...props} of="body" />;
    case "sketches":
      return <VersionListField {...props} of="sketch" />;
    case "features":
      return <VersionListField {...props} of="feature" />;
    case "path":
      return <PathField {...props} />;
    case "pointId":
    case "pointIds":
    case "pathIds":
      return <PointIdsField {...props} spec={spec} />;
    case "edges":
    case "faces":
      return <ReferenceListField {...props} spec={spec} />;
    case "plane":
      return <PlaneField {...props} />;
    case "axis":
      return <AxisField {...props} />;
    case "vector":
      return <VectorField {...props} />;
    case "point":
      return <PointField {...props} />;
    case "file":
      return <FileField {...props} />;
    case "module":
      return <ModelField {...props} />;
    case "params":
      return <ModelParamsField {...props} spec={spec} />;
    case "connector":
      return <ConnectorField {...props} />;
    case "range":
      return <RangeField {...props} spec={spec} />;
    case "boolean":
      return <BooleanField {...props} />;
    case "profile":
      return <ProfileField {...props} />;
    case "code":
      // Code is edited in the code pane (research/11): body() entries have no dialog.
      return null;
    case "regions":
      return <RegionsField {...props} />;
  }
}

/**
 * Each type's parameters as one stable array: `For` keys its items by reference, and new arrays on
 * every build or remote edit would recreate the inputs, throwing away what the user is typing. A
 * body that its faces or edges decide (`from`) isn't a field: picking them picks it.
 */
const PARAMS = Object.fromEntries(Object.entries(schemas).map(([type, schema]) => [type, (Object.entries(schema.params) as [string, ParamSpec][]).filter(([, spec]) => spec.kind !== "body" || !spec.from)]));

/**
 * Whether the open feature's form shows a parameter (`ParamSpec.when`): while the choices it depends
 * on have the values it needs, as the code has them or by default. A choice the code gives as any
 * other expression could be anything, so it shows.
 */
function shown(entry: FeatureEntry, spec: ParamSpec): boolean {
  return shownIn(entry.call, spec);
}

/** Whether a parameter of `call` shows (`shown`), with choice `chosen.param` set to `chosen.value` if given. */
function shownIn(call: FeatureCall, spec: ParamSpec, chosen?: { param: string; value: string }): boolean {
  const params = schemaOf(call.type).params as Record<string, ParamSpec>;
  return Object.entries(spec.when ?? {}).every(([param, values]) => {
    if (chosen?.param === param) return values.includes(chosen.value);
    const node = propNode(call, param);
    // A choice's string or a flag's `true` or `false`, as written.
    const written = node?.type === "Literal" && typeof (node as { value?: unknown }).value === "boolean" ? String((node as { value?: unknown }).value) : stringValue(node);
    if (node && written === undefined) return true;
    const value = written ?? whenDefault(params[param]);
    return value !== undefined && values.includes(value);
  });
}

/**
 * The edits that take the arguments a choice hides out of the call once it is `value`, e.g. a second
 * distance once an extrusion goes to one side, so that the code holds only what applies, and the
 * bodies their faces lie on; a target it consumed comes back into the result.
 */
function hiddenEdits(call: FeatureCall, analysis: Analysis, name: string, param: string, value: string, alsoRemove: readonly string[] = []): Edit[] {
  const params = schemaOf(call.type).params as Record<string, ParamSpec>;
  const has = (key: string) => call.props?.some((p) => p.key === key) ?? false;
  const hidden = Object.entries(params).flatMap(([key, spec]) => (spec.when && has(key) && shownIn(call, spec) && !shownIn(call, spec, { param, value }) ? [key] : []));
  const bodies = Object.entries(params).flatMap(([key, spec]) => (spec.kind === "body" && spec.from && hidden.includes(spec.from) && has(key) ? [key] : []));
  const keys = [...hidden, ...bodies];
  const back = keys.flatMap((key) => {
    const node = propNode(call, key);
    return paramRole(call.type, key) === "consume" && node?.type === "Identifier" ? retarget(analysis, call, name, node.name, undefined) : [];
  });
  return [...removeProps(call, [...keys, ...alsoRemove]), ...back];
}

/** A body the open feature names, shown, not edited; hovering it hovers its lineage, as its row in the browser does. */
function BodyName(props: { editor: Editor; entry: FeatureEntry; param: string; title: (name: string) => string; prefix?: string }) {
  const value = () => textOf(props.editor.source(), propNode(props.entry.call, props.param));
  const hover = (on: boolean) => {
    const l = props.editor.lanes()?.laneOf.get(value());
    props.editor.setHoveredLane(on && l !== undefined ? { lane: l, version: value() } : undefined);
  };
  return (
    <Show when={value()}>
      <span class="cad-editor__on" data-param={props.param} title={props.title(value())} onPointerEnter={() => hover(true)} onPointerLeave={() => hover(false)}>
        {props.prefix ? `${props.prefix} ` : ""}
        <code>{value()}</code>
      </span>
    </Show>
  );
}

/**
 * The body the open feature works on, where its faces or edges decide it (research/15,
 * "Availability"): "on plate". A joint names both of its bodies, the part it moves and what it
 * mounts it on, "mounts lid on base" (research/27).
 */
function OnBody(props: { editor: Editor; entry: FeatureEntry }) {
  // A body another parameter's faces or edges decide, the one it works on: not one an axis or a plane only lies on.
  const param = () => Object.entries(schemaOf(props.entry.type).params as Record<string, ParamSpec>).find(([name, spec]) => name === "body" && spec.kind === "body" && spec.from)?.[0];
  return (
    <Show when={isJoint(props.entry.type)} fallback={<Show when={param()}>{(p) => <BodyName editor={props.editor} entry={props.entry} param={p()} prefix="on" title={(n) => `Works on ${n}`} />}</Show>}>
      <BodyName editor={props.editor} entry={props.entry} param="part" prefix="mounts" title={(n) => `Moves ${n}`} />
      <BodyName editor={props.editor} entry={props.entry} param="base" prefix="on" title={(n) => `Mounted on ${n}`} />
    </Show>
  );
}

/** The form of the open feature, generated from its schema (research/02, "Feature types"). */
/** "Edit ‹document›" for each document an entry uses, which selects it (research/21, "The documents list"). */
function EditDocuments(props: { editor: Editor; documents: { id: string; title: string }[] | undefined }) {
  return (
    <For each={props.documents ?? []}>
      {(d) => (
        <button class="cad-editor__button" data-document={d.id} onClick={() => props.editor.select({ kind: "document", id: d.id }, "dialog")}>
          Edit {d.title}
        </button>
      )}
    </For>
  );
}

export function FeatureDialog(props: { editor: Editor; entry: FeatureEntry; onEditCode: () => void; promote?: FieldProps["promote"]; modelParams?: FieldProps["modelParams"]; documents?: { id: string; title: string }[] }) {
  const schema = () => schemaOf(props.entry.type);
  const disabled = () => props.editor.syntaxError() !== undefined;
  const [confirmDelete, setConfirmDelete] = createSignal(false);
  /**
   * When the feature failed because a parameter holds a replicad shape, the variable and the Custom
   * Script that makes it, which "Wrap in body()" can turn into a body (research/11).
   */
  const wrappable = () => {
    const param = /^(\w+): a replicad shape, not a feature body/.exec(props.entry.trace?.message ?? "")?.[1];
    const value = props.entry.call.props?.find((p) => p.key === param)?.node;
    if (value?.type !== "Identifier") return undefined;
    const index = props.editor.graph()?.declaredBy.get(value.name);
    return index !== undefined && props.editor.timeline().entries[index]?.kind === "script" ? { name: value.name, index } : undefined;
  };
  return (
    <section class="cad-editor__dialog" aria-label={`${schema().label} ${props.entry.name}`} data-feature={props.entry.name}>
      <header class="cad-editor__dialog-header">
        <strong>{schema().label}</strong> <code>{props.entry.name}</code> <OnBody editor={props.editor} entry={props.entry} />
        <button class="cad-editor__link" aria-label="close" onClick={() => props.editor.select(undefined, "dialog")}>
          ×
        </button>
      </header>
      <Show when={props.entry.trace && props.entry.trace.status !== "ok"}>
        <p class="cad-editor__problem" data-status={props.entry.trace!.status}>
          {props.entry.trace!.status === "broken" ? "Broken reference: " : "Failed: "}
          {props.entry.trace!.message}
          <Show when={wrappable()}>
            {(w) => (
              <>
                {" "}
                <button class="cad-editor__link" disabled={disabled()} onClick={() => void props.editor.wrap(w().index).then(props.editor.setNotice)}>
                  Wrap {w().name} in body()
                </button>
              </>
            )}
          </Show>
        </p>
      </Show>
      <For each={props.entry.trace?.warnings ?? []}>
        {(warning) => (
          <p class="cad-editor__problem" data-status="warning">
            {warning}
          </p>
        )}
      </For>
      <Show when={props.entry.trace?.unused}>
        <p class="cad-editor__problem" data-status="unused">
          Unused: no later feature uses this result, and the model doesn't return it.{" "}
          <button class="cad-editor__link" disabled={disabled()} onClick={() => props.editor.editOpen((_, analysis, source) => addToReturn(source, analysis, props.entry.name))}>
            Add to result
          </button>
        </p>
      </Show>
      <Show when={disabled()}>
        <p class="cad-editor__muted">The code doesn't parse; fix it to edit here.</p>
      </Show>
      <Show when={props.editor.chainMode()}>
        {(mode) => (
          <div class="cad-editor__field" data-param="chain">
            <span>Chain</span>
            <div class="cad-editor__segmented" role="radiogroup" aria-label="Chain">
              <button
                role="radio"
                class="cad-editor__segment"
                aria-checked={mode() === "join"}
                disabled={disabled()}
                title="Join: the features after it that worked on its input work on its result"
                onClick={() => props.editor.setChainMode("join")}
              >
                Join
              </button>
              <button
                role="radio"
                class="cad-editor__segment"
                aria-checked={mode() === "branch"}
                disabled={disabled()}
                title="Branch: the features after it work on its input; its result is a body of its own"
                onClick={() => props.editor.setChainMode("branch")}
              >
                Branch
              </button>
            </div>
          </div>
        )}
      </Show>
      <Show when={isJoint(props.entry.type)}>
        <JointType editor={props.editor} entry={props.entry} disabled={disabled()} />
      </Show>
      <For each={PARAMS[props.entry.type]}>
        {([name, spec]) => (
          <Show when={shown(props.entry, spec)}>
            <div class="cad-editor__field" data-param={name}>
              <span>{spec.label}</span>
              <Field editor={props.editor} entry={props.entry} name={name} spec={spec} source={props.editor.source()} disabled={disabled()} promote={props.promote} modelParams={props.modelParams} />
            </div>
          </Show>
        )}
      </For>
      <footer class="cad-editor__dialog-footer">
        <button class="cad-editor__button" onClick={() => props.onEditCode()}>
          Edit code
        </button>
        <Show when={props.entry.type === "sketch" && calleeName(propNode(props.entry.call, "profile")) === "drawing"}>
          <button class="cad-editor__button" disabled={disabled() || !props.entry.trace} onClick={() => props.editor.setSketching(props.entry.name)}>
            Edit Sketch
          </button>
        </Show>
        <Show when={props.entry.type === "sketch" && convertedProfile(propNode(props.entry.call, "profile"), props.editor.source(), "")}>
          <button class="cad-editor__button" disabled={disabled()} title="Convert the profile to a drawing that keeps its shape and its segments' names, and edit it in the sketch mode" onClick={() => editInSketch(props.editor, props.entry.name)}>
            Edit in sketch
          </button>
        </Show>
        <EditDocuments editor={props.editor} documents={props.documents} />
        <Show
          when={confirmDelete()}
          fallback={
            <button class="cad-editor__button" disabled={disabled()} onClick={() => setConfirmDelete(true)}>
              Delete
            </button>
          }
        >
          <button class="cad-editor__button cad-editor__button--danger" onClick={() => props.editor.deleteOpen()}>
            Delete {props.entry.name}
          </button>
        </Show>
      </footer>
    </section>
  );
}

/**
 * The dialog of an entry that has no form, a Custom Script or a body() (research/11): every selected
 * item has a dialog (research/19-selection.md, "The selection"); this one opens the code or deletes it.
 */
export function CodeDialog(props: { editor: Editor; entry: ScriptEntry | FeatureEntry; index: number; onEditCode: () => void; documents?: { id: string; title: string }[] }) {
  const [confirmDelete, setConfirmDelete] = createSignal(false);
  const label = () => (props.entry.kind === "feature" ? props.entry.names.join(", ") : `the Custom Script at lines ${props.entry.lines.join("–")}`);
  return (
    <section class="cad-editor__dialog" aria-label={props.entry.kind === "feature" ? `body() ${label()}` : "Custom Script"} data-feature={props.entry.kind === "feature" ? props.entry.name : "script"}>
      <header class="cad-editor__dialog-header">
        <Show when={props.entry.kind === "feature"} fallback={<strong>Custom Script</strong>}>
          <strong>body()</strong> <code>{label()}</code>
        </Show>
        <Show when={props.entry.kind === "script" && props.entry}>{(script) => <span class="cad-editor__muted">lines {script().lines.join("–")}</span>}</Show>
        <button class="cad-editor__link" aria-label="close" onClick={() => props.editor.select(undefined, "dialog")}>
          ×
        </button>
      </header>
      <footer class="cad-editor__dialog-footer">
        <button class="cad-editor__button" onClick={() => props.onEditCode()}>
          Edit code
        </button>
        <EditDocuments editor={props.editor} documents={props.documents} />
        <Show
          when={confirmDelete()}
          fallback={
            <button class="cad-editor__button" disabled={props.editor.syntaxError() !== undefined} onClick={() => setConfirmDelete(true)}>
              Delete
            </button>
          }
        >
          <button class="cad-editor__button cad-editor__button--danger" onClick={() => void props.editor.remove(props.index).then(props.editor.setNotice)}>
            Delete {label()}
          </button>
        </Show>
      </footer>
    </section>
  );
}
