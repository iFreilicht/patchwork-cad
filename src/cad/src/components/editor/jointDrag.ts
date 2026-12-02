/**
 * Dragging a placed body in the editor (research/27, "What a drag does"): the view moves the bodies
 * a joint placed at once, and the value is written where it is, a literal in the code or a
 * parameter, when the drag ends; the model builds then.
 */
import { createEffect, createSignal, on, type Accessor } from "solid-js";
import type { Expression } from "acorn";
import type { ShownJoint } from "../../kernel/protocol.ts";
import type { Parameters } from "../../model/params.ts";
import type { FeatureEntry, Timeline } from "../../model/timeline.ts";
import type { Model } from "../createModel.ts";
import { movingValues, valuesLabel, verb, type Pose } from "../joints.ts";
import type { JointDrag } from "../Viewer.tsx";
import type { ParamsController } from "./parameters.ts";
import type { Editor } from "./state.ts";

/** Where a drag writes one of a joint's values: its argument, a number or left out, or the parameter it is. */
export type ValueTarget = { kind: "argument" } | { kind: "parameter"; key: string };
/** Where a drag writes each value a joint moves its part by, or why it can't. */
export type DragTarget = { values: Record<string, ValueTarget> } | { why: string };

/** A number literal, `-` one too. */
const isNumber = (node: Expression): boolean =>
  (node.type === "Literal" && typeof node.value === "number") || (node.type === "UnaryExpression" && (node.operator === "-" || node.operator === "+") && isNumber(node.argument));

/** Where a drag of joint `joint` writes its values, from the timeline of the code and its parameters: all of them, or why not. */
export function dragTarget(timeline: Timeline, params: Parameters | undefined, joint: Pick<ShownJoint, "name" | "kind">, source: string): DragTarget {
  const entry = timeline.entries.find((e): e is FeatureEntry => e.kind === "feature" && e.name === joint.name);
  if (!entry) return { why: `${joint.name} has no variable in the code, so a drag can't change it` };
  const values: Record<string, ValueTarget> = {};
  for (const param of movingValues(joint)) {
    const node = entry.call.props?.find((p) => p.key === param)?.node;
    const parameter = node?.type === "Identifier" ? params?.params.find((p) => p.local === node.name) : undefined;
    if (!node || isNumber(node)) values[param] = { kind: "argument" };
    else if (parameter && !params?.readOnly) values[param] = { kind: "parameter", key: parameter.key };
    else return { why: `${joint.name}'s ${param} is ${source.slice(node.start, node.end)}, which a drag can't change` };
  }
  return { values };
}

/** The view's drags, the pose they show until the model has built with the written values, and what the status bar says. */
export function createJointDrag(editor: Editor, params: ParamsController, model: Pick<Model, "trace">): { drag: JointDrag; pose: Accessor<Pose>; status: Accessor<string | undefined> } {
  const [pose, setPose] = createSignal<Pose>({});
  const [hover, setHover] = createSignal<{ joint: ShownJoint; why: string | undefined }>();
  const [dragging, setDragging] = createSignal<{ joint: ShownJoint; values: Record<string, number> }>();
  // A build that is done shows the bodies where its values put them.
  createEffect(on(model.trace, () => !dragging() && setPose({}), { defer: true }));
  const target = (joint: ShownJoint) => dragTarget(editor.timeline(), params.info(), joint, editor.source());
  /** Writes the values that changed: the arguments in one change, the parameters each where it is. */
  const write = (joint: ShownJoint, values: Record<string, number>): string | undefined => {
    const t = target(joint);
    if ("why" in t) return `${t.why}.`;
    const changed = Object.entries(values).filter(([k, v]) => joint.values[k] !== v);
    const args = Object.fromEntries(changed.filter(([k]) => t.values[k]?.kind === "argument").map(([k, v]) => [k, String(v)]));
    if (Object.keys(args).length && !editor.setArguments(joint.name, args)) return `${joint.name}'s ${Object.keys(args).join(" and ")} can't be set.`;
    for (const [k, v] of changed) {
      const to = t.values[k];
      if (to?.kind !== "parameter") continue;
      if (params.selected()) params.setValue(to.key, v);
      else if (!params.setDefault(to.key, String(v))) return `The default of ${to.key} can't be set.`;
    }
    return undefined;
  };
  const drag: JointDrag = {
    can(joint) {
      if (editor.syntaxError()) return "the code doesn't parse";
      const t = target(joint);
      return "why" in t ? t.why : true;
    },
    onHover: setHover,
    onDrag(joint, values, done) {
      setPose((p) => ({ ...p, [joint.name]: values }));
      setDragging(done ? undefined : { joint, values });
      if (!done) return;
      const same = Object.entries(values).every(([k, v]) => joint.values[k] === v);
      const why = same ? undefined : write(joint, values);
      editor.setNotice(why);
      // Unwritten, it goes back to where the model has it.
      if (why || same)
        setPose((p) => {
          const { [joint.name]: _, ...rest } = p;
          return rest;
        });
    },
  };
  const status = () => {
    const d = dragging();
    if (d) return `${d.joint.name}: ${valuesLabel(d.joint, d.values)}`;
    const h = hover();
    if (!h) return undefined;
    return h.why ? `Can't drag: ${h.why}` : `Drag to ${verb(h.joint)} ${h.joint.name}`;
  };
  return { drag, pose, status };
}
