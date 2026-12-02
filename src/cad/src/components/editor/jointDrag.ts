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
import { valueLabel, type Pose } from "../joints.ts";
import type { JointDrag } from "../Viewer.tsx";
import type { ParamsController } from "./parameters.ts";
import type { Editor } from "./state.ts";

/** Where a drag writes a joint's value: its argument, a number or left out, or the parameter it is; or why it can't. */
export type DragTarget = { kind: "argument"; param: "angle" | "offset" } | { kind: "parameter"; param: "angle" | "offset"; key: string } | { why: string };

/** A number literal, `-` one too. */
const isNumber = (node: Expression): boolean =>
  (node.type === "Literal" && typeof node.value === "number") || (node.type === "UnaryExpression" && (node.operator === "-" || node.operator === "+") && isNumber(node.argument));

/** Where a drag of joint `joint` writes its value, from the timeline of the code and its parameters. */
export function dragTarget(timeline: Timeline, params: Parameters | undefined, joint: Pick<ShownJoint, "name" | "kind">, source: string): DragTarget {
  const entry = timeline.entries.find((e): e is FeatureEntry => e.kind === "feature" && e.name === joint.name);
  if (!entry) return { why: `${joint.name} has no variable in the code, so a drag can't change it` };
  const param = joint.kind === "slider" ? "offset" : "angle";
  const node = entry.call.props?.find((p) => p.key === param)?.node;
  if (!node || isNumber(node)) return { kind: "argument", param };
  const parameter = node.type === "Identifier" ? params?.params.find((p) => p.local === node.name) : undefined;
  if (parameter && !params?.readOnly) return { kind: "parameter", param, key: parameter.key };
  return { why: `${joint.name}'s ${param} is ${source.slice(node.start, node.end)}, which a drag can't change` };
}

const verb = (joint: Pick<ShownJoint, "kind">) => (joint.kind === "slider" ? "slide" : "turn");

/** The view's drags, the pose they show until the model has built with the written value, and what the status bar says. */
export function createJointDrag(editor: Editor, params: ParamsController, model: Pick<Model, "trace">): { drag: JointDrag; pose: Accessor<Pose>; status: Accessor<string | undefined> } {
  const [pose, setPose] = createSignal<Pose>({});
  const [hover, setHover] = createSignal<{ joint: ShownJoint; why: string | undefined }>();
  const [dragging, setDragging] = createSignal<{ joint: ShownJoint; value: number }>();
  // A build that is done shows the bodies where its values put them.
  createEffect(on(model.trace, () => !dragging() && setPose({}), { defer: true }));
  const target = (joint: ShownJoint) => dragTarget(editor.timeline(), params.info(), joint, editor.source());
  const write = (joint: ShownJoint, value: number): string | undefined => {
    const t = target(joint);
    if ("why" in t) return `${t.why}.`;
    const text = String(value);
    if (t.kind === "argument") return editor.setArgument(joint.name, t.param, text) ? undefined : `${joint.name}'s ${t.param} can't be set.`;
    if (params.selected()) params.setValue(t.key, value);
    else if (!params.setDefault(t.key, text)) return `The default of ${t.key} can't be set.`;
    return undefined;
  };
  const drag: JointDrag = {
    can(joint) {
      if (editor.syntaxError()) return "the code doesn't parse";
      const t = target(joint);
      return "why" in t ? t.why : true;
    },
    onHover: setHover,
    onDrag(joint, value, done) {
      setPose((p) => ({ ...p, [joint.name]: value }));
      setDragging(done ? undefined : { joint, value });
      if (!done) return;
      const why = value === joint.value ? undefined : write(joint, value);
      editor.setNotice(why);
      // Unwritten, it goes back to where the model has it.
      if (why || value === joint.value)
        setPose((p) => {
          const { [joint.name]: _, ...rest } = p;
          return rest;
        });
    },
  };
  const status = () => {
    const d = dragging();
    if (d) return `${d.joint.name}: ${valueLabel(d.joint, d.value)}`;
    const h = hover();
    if (!h) return undefined;
    return h.why ? `Can't drag: ${h.why}` : `Drag to ${verb(h.joint)} ${h.joint.name}`;
  };
  return { drag, pose, status };
}
