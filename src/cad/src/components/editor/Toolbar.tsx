import { createSignal, For, Show } from "solid-js";
import { schemas } from "@patchwork-cad/features/schema";
import { CadIcon } from "../icons.tsx";
import { ROLES, type Role } from "./inserts.ts";
import { Menu, type MenuItem } from "./Menu.tsx";
import type { Editor, ToolbarType } from "./state.ts";
import { CONSTRAIN_TOOLS, DRAW_TOOLS, MODIFY_TOOLS, TOOL_ICONS, TOOL_LABELS, type SketchTools, type Tool } from "./sketchTools.ts";

/**
 * The toolbar's groups, as Fusion's Solid tab has them: what makes bodies, what changes them, planes and axes to place them by, what comes from documents, what places parts;
 * and as its Sketch tab has them (research/28, "The sketch mode"): what draws, here as "Sketch", what modifies, here as "SketchModify", and what constrains.
 */
type Group = "Create" | "Modify" | "Construct" | "Insert" | "Assemble" | "Sketch" | "SketchModify" | "Constraints";

/** The keys that pick sketch tools, as Fusion's. */
export const TOOL_KEYS: Partial<Record<Tool, string>> = { line: "L", rectangle: "R", circle: "C", dimension: "D", project: "P", trim: "T", offset: "O" };

/** The group of each feature the toolbar adds; every one has one. Copy is in Modify, where Fusion has Move/Copy. */
const GROUP_OF: Record<ToolbarType, Exclude<Group, "Insert">> = {
  sketch: "Create",
  extrude: "Create",
  revolve: "Create",
  sweep: "Create",
  loft: "Create",
  hole: "Create",
  thread: "Create",
  rib: "Create",
  emboss: "Create",
  box: "Create",
  cylinder: "Create",
  sphere: "Create",
  torus: "Create",
  fillet: "Modify",
  chamfer: "Modify",
  shell: "Modify",
  draft: "Modify",
  offsetFace: "Modify",
  split: "Modify",
  combine: "Modify",
  move: "Modify",
  rotate: "Modify",
  scale: "Modify",
  copy: "Modify",
  // Fusion has them in Create: they make new material.
  mirror: "Create",
  linearPattern: "Create",
  circularPattern: "Create",
  instancePattern: "Create",
  offsetPlane: "Construct",
  anglePlane: "Construct",
  pointsPlane: "Construct",
  pointsAxis: "Construct",
  planesAxis: "Construct",
  rigid: "Assemble",
  revolute: "Assemble",
  slider: "Assemble",
  cylindrical: "Assemble",
  pinSlot: "Assemble",
  planar: "Assemble",
  ball: "Assemble",
};

const GROUPS: readonly Group[] = ["Create", "Modify", "Construct", "Insert", "Assemble"];
const SKETCH_GROUPS: readonly Group[] = ["Sketch", "SketchModify", "Constraints"];
const groupLabel = (g: Group) => (g === "Sketch" ? "Create" : g === "SketchModify" ? "Modify" : g);

/**
 * Adds features at the timeline marker, from a menu per group, those with a form; body() adopts
 * code, so it is written, not added (research/11). Insert opens the document dialog, for any document
 * or for a role, which a document is then used as (research/21, "Dropping, pasting, inserting"):
 * decals, STEP bodies and parts are a document's roles.
 */
export function Toolbar(props: { editor: Editor; sketching: string | undefined; onFinishSketch: () => void; tools?: SketchTools; codeOpen: boolean; onToggleCode: () => void; browserOpen: boolean; onToggleBrowser: () => void; featureNames: boolean; onToggleFeatureNames: () => void; onInsert: (role: Role["id"] | undefined) => void }) {
  let bar!: HTMLDivElement;
  const [open, setOpen] = createSignal<{ group: Group; at: { x: number; y: number }; button: HTMLButtonElement }>();
  const toolItem = (t: Tool): MenuItem => ({ label: TOOL_LABELS[t], icon: TOOL_ICONS[t], ...(TOOL_KEYS[t] ? { detail: TOOL_KEYS[t] } : {}), run: () => props.tools?.setTool(t) });
  const items = (group: Group): MenuItem[] =>
    group === "Sketch"
      ? [...DRAW_TOOLS, "mirror" as const, "project" as const, "dimension" as const].map(toolItem)
      : group === "SketchModify"
      ? MODIFY_TOOLS.map(toolItem)
      : group === "Constraints"
        ? CONSTRAIN_TOOLS.map(toolItem)
        : group === "Insert"
      ? [{ label: "Any document…", icon: "open", run: () => props.onInsert(undefined) }, ...ROLES.map((r): MenuItem => ({ label: `${r.label}…`, detail: r.takes, icon: r.icon, run: () => props.onInsert(r.id) }))]
      : (Object.keys(GROUP_OF) as ToolbarType[]).filter((t) => GROUP_OF[t] === group).map((type) => ({ label: schemas[type].label, icon: schemas[type].icon, run: () => props.editor.insert(type) }));
  /** The group whose menu a press elsewhere just closed: a press on its own button closes it, and the click that follows doesn't open it again. */
  let closed: { group: Group; at: number } | undefined;
  const toggle = (group: Group, button: HTMLButtonElement) => {
    if (closed?.group === group && performance.now() - closed.at < 500) return (closed = undefined);
    if (open()?.group === group) return setOpen(undefined);
    const box = button.getBoundingClientRect();
    setOpen({ group, at: { x: box.left, y: box.bottom + 2 }, button });
  };
  return (
    <div class="cad-editor__toolbar" role="toolbar" ref={bar} data-tab={props.sketching !== undefined ? "sketch" : "solid"}>
      {/* The sketch mode's tab (research/28, "The sketch mode"): its tools come with drawing and constraining; Finish Sketch leaves it. */}
      <Show when={props.sketching !== undefined}>
        <span class="cad-editor__tab">{props.sketching}</span>
      </Show>
      <For each={props.sketching !== undefined ? SKETCH_GROUPS : GROUPS}>
        {(group) => (
          <button
            class="cad-editor__button"
            aria-haspopup="menu"
            aria-expanded={open()?.group === group}
            disabled={props.editor.syntaxError() !== undefined}
            onClick={(event) => toggle(group, event.currentTarget)}
          >
            {groupLabel(group)}
          </button>
        )}
      </For>
      <Show when={props.sketching !== undefined}>
        <button class="cad-editor__button cad-editor__button--primary" onClick={() => props.onFinishSketch()}>
          <CadIcon name="finish" />
          Finish Sketch
        </button>
      </Show>
      <span class="cad-editor__spacer" />
      <button class="cad-editor__button" aria-pressed={props.featureNames} onClick={() => props.onToggleFeatureNames()}>
        Names
      </button>
      <button class="cad-editor__button" aria-pressed={props.browserOpen} onClick={() => props.onToggleBrowser()}>
        Browser
      </button>
      <button class="cad-editor__button" aria-pressed={props.codeOpen} onClick={() => props.onToggleCode()}>
        Code
      </button>
      <Show when={open()} keyed>
        {(o) => (
          <Menu
            items={items(o.group)}
            label={groupLabel(o.group)}
            at={o.at}
            wrap={bar}
            down
            onClose={(refocus) => {
              if (!refocus) closed = { group: o.group, at: performance.now() };
              setOpen(undefined);
              if (refocus) o.button.focus();
            }}
          />
        )}
      </Show>
    </div>
  );
}
