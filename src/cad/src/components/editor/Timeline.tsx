import { createEffect, createMemo, createSignal, For, Index, Match, on, onCleanup, Show, Switch, untrack, type JSX } from "solid-js";
import { isFeatureType, schemas } from "@patchwork-cad/features/schema";
import type { FeatureTrace } from "../../kernel/protocol.ts";
import type { Span } from "../../model/analyze.ts";
import type { Entry, FeatureEntry, ScriptEntry } from "../../model/timeline.ts";
import { hasForm, type Editor } from "./state.ts";
import type { BuildStates } from "../createModel.ts";
import { duration } from "../progress.ts";
import { ContactToken } from "../presence.ts";
import type { CommentStore } from "../comments.ts";
import { CommentsPopover } from "../CommentsPopover.tsx";
import { entryOf } from "../../model/comments.ts";
import markerSvg from "../../assets/timeline-marker.svg?raw";
import { lanesHeight, type Columns, type LaneTarget } from "./laneGeometry.ts";
import { ReturnGlyph, TimelineLanes, type NodeData } from "./TimelineLanes.tsx";
import { NameField } from "./NameField.tsx";
import { CadIcon } from "../icons.tsx";
import { Menu, type MenuItem } from "./Menu.tsx";

/** Picks a version for the open feature, entry `index`'s only one if none is given; says why not, if not. */
const pickEntry = (editor: Editor, index: number, version = editor.versionAt(index)) => {
  editor.setNotice(version ? editor.pickVersion(version) : editor.pickingFeature() ? "That entry isn't a feature with one body." : "That entry isn't one body or sketch.");
};

/** A feature's trace, with its status and message from the running build once that is done with it (research/23). */
const live = (trace: FeatureTrace | undefined, states: BuildStates | undefined, name = trace?.name): FeatureTrace | undefined => {
  const now = name === undefined ? undefined : states?.done.get(name);
  if (!now) return trace;
  return trace ? { ...trace, status: now.status, message: now.message } : now;
};
/** A feature's status in the timeline; an unused result greys out a feature that built fine. */
const status = (trace: FeatureTrace | undefined) => (!trace ? "not-run" : trace.status === "ok" && trace.unused ? "unused" : trace.status);
/** An entry's status: a feature's, or a Custom Script's first problem. */
const entryStatus = (entry: Entry, states: BuildStates | undefined) => {
  if (entry.kind === "feature") return status(live(entry.trace, states, entry.trace?.name ?? entry.name));
  const broken = entry.features.find((f) => status(live(f, states)) !== "ok");
  return broken ? status(live(broken, states)) : "ok";
};
/**
 * What an entry does in the running build, once its progress shows: done, running or waiting; a
 * Custom Script runs while a feature on its lines does. Without progress, nothing.
 */
const buildState = (entry: Entry, states: BuildStates | undefined): "done" | "running" | "waiting" | undefined => {
  if (!states) return undefined;
  if (entry.kind === "feature") {
    const name = entry.trace?.name ?? entry.name;
    return states.running?.name === name ? "running" : states.done.has(name) ? "done" : "waiting";
  }
  const line = states.running?.line;
  if (line !== undefined && line >= entry.lines[0] && line <= entry.lines[1]) return "running";
  if (!entry.features.length) return undefined;
  return entry.features.every((f) => states.done.has(f.name)) ? "done" : "waiting";
};
/** A feature's time in the last build, for its tooltip. */
const took = (trace: FeatureTrace | undefined) => (trace ? `\n${duration(trace.ms)}` : "");

const UNUSED = "\nUnused: no later feature uses its result, and the model doesn't return it.";

/** Attributes and handlers every timeline entry gets from the timeline: position, selection, drag and highlight state. */
type ItemProps = JSX.ButtonHTMLAttributes<HTMLButtonElement> & Record<`data-${string}`, string | undefined>;

/** A feature statement. Selecting it opens its dialog; a body() (research/11) has no form. */
function FeatureItem(props: { entry: FeatureEntry; states: BuildStates | undefined; item: ItemProps; onSelect: () => void; onOpen: () => void }) {
  const label = () => schemas[props.entry.type].label;
  const names = () => props.entry.names.join(", ");
  const trace = () => live(props.entry.trace, props.states, props.entry.trace?.name ?? props.entry.name);
  return (
    <button
      {...props.item}
      class="cad-editor__entry"
      data-kind="feature"
      data-type={props.entry.type}
      data-name={props.entry.name}
      data-status={entryStatus(props.entry, props.states)}
      data-build={buildState(props.entry, props.states)}
      title={`${label()} ${names()}${trace()?.message ? `\n${trace()!.message}` : ""}${trace()?.unused ? UNUSED : ""}${took(props.entry.trace)}`}
      onClick={() => props.onSelect()}
      onDblClick={() => props.onOpen()}
    >
      <span class="cad-editor__glyph">
        <CadIcon name={schemas[props.entry.type].icon} />
      </span>
      <span class="cad-editor__names">{names()}</span>
    </button>
  );
}

/**
 * Code the timeline doesn't recognize as features (research/02, "Custom Script"). It lists the
 * feature calls the last build ran inside it, which is how references into it can be followed.
 */
function ScriptItem(props: { entry: ScriptEntry; states: BuildStates | undefined; onSelect: () => void; item: ItemProps }) {
  return (
    <button
      {...props.item}
      class="cad-editor__entry cad-editor__entry--script"
      data-kind="script"
      data-lines={props.entry.lines.join("-")}
      data-status={entryStatus(props.entry, props.states)}
      data-build={buildState(props.entry, props.states)}
      title={`Custom Script, lines ${props.entry.lines.join("–")}`}
      onClick={() => props.onSelect()}
    >
      <span class="cad-editor__glyph">
        <CadIcon name="code" />
      </span>
      <span>
        lines {props.entry.lines[0]}–{props.entry.lines[1]}
      </span>
      <For each={props.entry.features}>
        {(f) => (
          <span
            class="cad-editor__ran"
            data-name={f.name}
            data-status={status(live(f, props.states))}
            data-build={props.states ? (props.states.running?.name === f.name ? "running" : props.states.done.has(f.name) ? "done" : "waiting") : undefined}
            title={`${f.type} ${f.name}${live(f, props.states)?.message ? `\n${live(f, props.states)!.message}` : ""}${f.unused ? UNUSED : ""}${took(f)}`}
          >
            {isFeatureType(f.type) ? <CadIcon name={schemas[f.type].icon} size={12} /> : null} {f.name}
          </span>
        )}
      </For>
    </button>
  );
}

/** Pixels a pointer moves before a press on an entry becomes a drag. */
const DRAG_THRESHOLD = 5;

/** Pixels a wheel that reports lines scrolls by per line. */
const LINE_PIXELS = 16;

/** The marker's drawing (an SVG of the head and stem) in pixels per SVG unit; its stem is 2 units wide. */
const MARKER_SCALE = 1.5;
const MARKER_SIZE = { width: 8 * MARKER_SCALE, height: 23.333 * MARKER_SCALE };

/**
 * CSS order of the timeline's children: entry i at 10i + 5; in the gap before entry p, a drop
 * indicator before the marker at 10p + 1, the marker at 10p + 2, a drop indicator after it at 10p + 3.
 * With n entries, the return entry is at 10n + 4, so that the gap n + 1, the end, is past it.
 */
const ORDER = { entry: (i: number) => 10 * i + 5, marker: (p: number) => 10 * p + 2, drop: (p: number, afterMarker: boolean) => 10 * p + (afterMarker ? 3 : 1) };

/** A collaborator in the timeline: where their marker is, and the entries they hover or have open. */
export interface TimelinePeer {
  key: string;
  color: string;
  contactUrl: string;
  marker: number;
  entries: Set<number>;
}

/** Where a dragged entry would be dropped: before entry `position`, past the marker or not. */
interface Drop {
  position: number;
  pastMarker: boolean;
  blocked: string | undefined;
}

/**
 * The timeline: one entry per feature statement or Custom Script run, in text order, and the
 * timeline marker between them (research/07, "The timeline marker"). Entries are dragged to reorder
 * them within the range their dependencies allow ("Reordering"); hovering, dragging or opening one
 * marks what it depends on and what depends on it.
 */
/** The return entry: what main returns, the end the lanes of the returned versions go to (research/15). */
export interface ResultEntry {
  /** Whether it is selected. */
  open: boolean;
  /** Selects it, or closes it if it is. */
  onOpen(): void;
  /** The colour of the first collaborator who has it selected. */
  peer: string | undefined;
  /** How many values main returns, if it returns names. */
  count: number | undefined;
}

/** The parameters entry: main's input, as the return entry is its output (research/17-parameters.md). */
export interface ParametersEntry {
  /** Whether it, or a configuration, is selected. */
  open: boolean;
  /** Selects it, or closes it if it is. */
  onOpen(): void;
  /** The colour of the first collaborator who has it or a configuration selected. */
  peer: string | undefined;
  /** How many parameters and derived ones the model has. */
  count: number;
  /** A configuration is hovered, e.g. in the browser. */
  hovered: boolean;
}

export function Timeline(props: {
  editor: Editor;
  onOpenCode: (span: Span) => void;
  exportActions: (index: number) => MenuItem[];
  peers?: TimelinePeer[];
  comments?: CommentStore | undefined;
  result?: ResultEntry;
  parameters?: ParametersEntry;
  /** The documents entry `index` uses, with their titles, for "Edit ‹document›" (research/21, "The documents list"). */
  documentsOf?: (index: number) => { id: string; title: string }[];
  /** Whether the model builds only up to the marker (research/23, "Building up to the marker"). */
  buildToMarker?: { on: boolean; set(on: boolean): void };
  /** Whether entries show their names; the entries' widths, and with them the lanes', depend on it. */
  featureNames?: boolean;
}) {
  let nav!: HTMLElement;
  let wrap!: HTMLDivElement;
  let markerEl!: HTMLButtonElement;
  const editor = props.editor;
  const count = () => editor.timeline().entries.length;
  /** Where a dragged entry would go, if that changes anything. */
  const [drop, setDrop] = createSignal<Drop>();
  /** Where the marker is being dragged to. */
  const [markerDrag, setMarkerDrag] = createSignal<number>();
  const markerAt = () => markerDrag() ?? editor.marker();


  /** The open context menu: whose, and where it was asked for. */
  const [menu, setMenu] = createSignal<{ index: number; x: number; y: number }>();
  /** The entry that has the keyboard focus. */
  const [keyboard, setKeyboard] = createSignal<number>();
  /** The entry that shows the ⋯ button of its context menu: the one whose menu is open, that has the keyboard focus, or the selected one. */
  const active = () => menu()?.index ?? keyboard() ?? editor.selectedIndex();
  // Using the pointer ends a selection by keyboard focus.
  const unpick = (event: PointerEvent) => {
    const target = event.target as Element | null;
    if (!target?.closest(".cad-editor__more, .cad-editor__menu")) setKeyboard(undefined);
  };
  document.addEventListener("pointerdown", unpick, true);
  onCleanup(() => document.removeEventListener("pointerdown", unpick, true));
  /** The variable being renamed in place. */
  const [renaming, setRenaming] = createSignal<{ index: number; from: string }>();
  /** An entry whose deletion waits for a second Delete. */
  let pendingDelete: number | undefined;
  const entryAt = (index: number) => editor.timeline().entries[index];
  const entryLabel = (index: number) => {
    const e = entryAt(index);
    return !e ? "" : e.kind === "feature" ? e.names.join(", ") : `the Custom Script at lines ${e.lines.join("–")}`;
  };
  const entryElement = (index: number) => nav.querySelector<HTMLElement>(`.cad-editor__entry[data-index="${index}"]`);
  const openMenu = (index: number, x: number, y: number) => setMenu({ index, x, y });
  /** Closes the menu, and gives the focus back to its entry if it was operated with the keyboard. */
  const closeMenu = (refocus: boolean) => {
    const m = menu();
    setMenu(undefined);
    if (refocus && m) entryElement(m.index)?.focus();
  };
  const startRename = (index: number, from: string) => void setRenaming({ index, from });
  const endRename = (index: number) => {
    setRenaming(undefined);
    queueMicrotask(() => entryElement(index)?.focus());
  };
  /** Runs an action of the editor and shows why it didn't happen, if it didn't. */
  const report = (action: Promise<string | undefined>) => void action.then(editor.setNotice);
  /**
   * Selects entry `index`, by its button or its node, or `version` of it by its node or its lane:
   * picks it while a version is picked, else selects it, which the button or node closes again.
   */
  const selectEntry = (index: number, toggle: boolean, version?: string) => {
    if (!entryAt(index)) return;
    if (editor.pickingEntry()) return pickEntry(editor, index, version);
    const item = { kind: "entry", index } as const;
    editor.select(toggle && editor.isSelected(item) ? undefined : item, "timeline");
  };
  /** What a node or a lane in the lanes is under the pointer: hovering it hovers what it stands for, and clicking it selects that. */
  const [laneTarget, setLaneTarget] = createSignal<LaneTarget>();
  const hoverLanes = (target: LaneTarget | undefined) => {
    const prev = laneTarget();
    if (JSON.stringify(prev) === JSON.stringify(target)) return;
    if (prev?.kind === "entry") editor.setHovered(undefined);
    if (prev?.kind === "lane") editor.setHoveredLane(undefined);
    if (prev?.kind === "return") editor.setResultHovered(false);
    setLaneTarget(target);
    if (target?.kind === "entry") editor.setHovered(target.entry, target.version);
    if (target?.kind === "lane") editor.setHoveredLane({ lane: target.lane, version: target.version });
    if (target?.kind === "return") editor.setResultHovered(true);
  };
  const clickLanes = (target: LaneTarget | undefined) => {
    // Empty space closes the selection, as elsewhere in the timeline (research/19-selection.md, "Closing").
    if (!target) return editor.pickTarget() || editor.select(undefined, "timeline");
    if (target.kind === "entry") return selectEntry(target.entry, true, target.version);
    if (target.kind === "return") return props.result?.onOpen();
    const entry = editor.lanes()?.versions.get(target.version)?.entry;
    if (entry !== undefined) selectEntry(entry, false, target.version);
  };
  /** What an entry's node mirrors of its button: the same data attributes, and its versions' own pick state. */
  const nodeData = (index: number, version: string): NodeData => ({
    get "data-status"() {
      const e = entryAt(index);
      return e && entryStatus(e, editor.buildStates());
    },
    get "data-build"() {
      const e = entryAt(index);
      return e && buildState(e, editor.buildStates());
    },
    get "data-open"() {
      return editor.selectedIndex() === index ? "true" : undefined;
    },
    get "data-relation"() {
      return editor.related().get(index)?.relation;
    },
    get "data-hovered"() {
      return entryHovered(index) ? "true" : undefined;
    },
    get "data-cross-hover"() {
      return editor.crossHovered().has(index) ? "true" : undefined;
    },
    get "data-dragging"() {
      return editor.dragging() === index ? "true" : undefined;
    },
    get "data-picked"() {
      return editor.pickedVersions().includes(version) ? "true" : undefined;
    },
    get "data-pickable"() {
      return editor.pickingEntry() ? (editor.pickable(version) ? "true" : "false") : undefined;
    },
    get "data-peer"() {
      return peerColor(index) ? "true" : undefined;
    },
    get style() {
      const color = peerColor(index);
      return color ? { "--peer-color": color } : {};
    },
  });
  /** The return entry's state, which its ports mirror. */
  const returnData: NodeData = {
    get "data-open"() {
      return props.result?.open ? "true" : undefined;
    },
    get "data-hovered"() {
      return editor.resultHovered() ? "true" : undefined;
    },
    get "data-cross-hover"() {
      return editor.returnCrossHovered() ? "true" : undefined;
    },
  };
  /** Whether entry `index` shows as hovered: it is, or a click on the hovered lineage opens it. */
  const entryHovered = (index: number) => editor.hovered() === index || editor.lineage()?.primary === index;

  // Comments (research/13-collaboration.md, "Comments"): an entry's threads are those whose range starts in its code.
  const comments = () => (props.comments?.enabled() ? props.comments : undefined);
  const threadsByEntry = createMemo(() => {
    const byEntry = new Map<number, string[]>();
    const entries = editor.timeline().entries;
    for (const t of props.comments?.threads() ?? []) {
      const index = t.range && entryOf(entries, t.range);
      if (index !== undefined) byEntry.set(index, [...(byEntry.get(index) ?? []), t.id]);
    }
    return byEntry;
  });
  const commentFocused = (index: number) => (threadsByEntry().get(index) ?? []).some((id) => props.comments?.focused().has(id));
  /** The open comments popover: whose, where it was asked for, and whether it starts a thread. */
  const [commenting, setCommenting] = createSignal<{ index: number; x: number; y: number; createNow: boolean }>();
  const openComments = (index: number, x: number, y: number, createNow = false) => setCommenting({ index, x, y, createNow: createNow || !threadsByEntry().get(index)?.length });
  /** Starts a thread on an entry's statement, keeping its name and text for when the statement is deleted. */
  const createThread = (index: number) => {
    const e = entryAt(index);
    if (!e) return undefined;
    return comments()?.create(e.span, { ...(e.kind === "feature" ? { feature: e.name } : {}), statement: editor.source().slice(e.span.start, e.span.end) });
  };

  /** The context menu's actions for an entry: secondary ones; selecting the entry opens it. */
  const menuItems = (index: number): MenuItem[] => {
    const e = entryAt(index);
    if (!e) return [];
    const items: MenuItem[] = [];
    if (e.kind === "feature" && hasForm(e.type)) items.push({ label: "Edit", run: () => editor.select({ kind: "entry", index }, "timeline") });
    items.push({ label: "Edit code", run: () => props.onOpenCode(e.span) });
    for (const d of props.documentsOf?.(index) ?? []) items.push({ label: `Edit ${d.title}`, run: () => editor.select({ kind: "document", id: d.id }, "timeline") });
    items.push({ label: "Roll back to here", run: () => editor.setMarker(index + 1) });
    items.push(...props.exportActions(index));
    const m = menu();
    if (comments() && m) items.push({ label: "Comment", run: () => void openComments(index, m.x, m.y, true) });
    if (e.kind === "feature") for (const name of e.names) items.push({ label: e.names.length > 1 ? `Rename ${name}` : "Rename", run: () => startRename(index, name) });
    if (e.kind === "script") items.push({ label: "Wrap in body()", run: () => report(editor.wrap(index)) });
    if (e.kind === "feature" && e.type === "body") items.push({ label: "Unwrap", run: () => report(editor.unwrap(index)) });
    items.push({ label: "Delete", confirm: `Delete ${entryLabel(index)}`, danger: true, run: () => report(editor.remove(index)) });
    return items;
  };

  /** Keys on a focused entry: its context menu, F2 to rename, Delete twice to delete. */
  const entryKeys = (index: number, event: KeyboardEvent & { currentTarget: HTMLElement }) => {
    const e = entryAt(index);
    if (!e) return;
    if (event.key !== "Delete") pendingDelete = undefined;
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      event.preventDefault();
      const r = event.currentTarget.getBoundingClientRect();
      openMenu(index, r.left, r.top);
    } else if (event.key === "F2" && e.kind === "feature") {
      event.preventDefault();
      startRename(index, e.name);
    } else if (event.key === "Delete") {
      event.preventDefault();
      if (pendingDelete === index) {
        pendingDelete = undefined;
        report(editor.remove(index));
      } else {
        pendingDelete = index;
        editor.setNotice(`Press Delete again to delete ${entryLabel(index)}.`);
      }
    }
  };

  const entryElements = () => [...nav.querySelectorAll<HTMLElement>(".cad-editor__entry[data-index]")];
  const middle = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.left + r.width / 2;
  };
  /** The gap nearest to `x`: before the first entry whose middle is right of it. */
  const gapAt = (x: number) => [...entryElements(), ...(returnEl ? [returnEl] : [])].filter((el) => middle(el) < x).length;

  /**
   * The layout when a drag starts. Drops are found in it, not in the current layout, which the drop
   * indicator changes as it moves, so that it doesn't jump back and forth.
   */
  let layout: { scroll: number; middles: number[]; marker: number } | undefined;

  let press: { index: number; x: number } | undefined;
  /** A drag ends with a click on the entry, which must not open it. */
  let suppressClick = false;
  const endDrag = () => {
    press = undefined;
    layout = undefined;
    editor.setDragging(undefined);
    setDrop(undefined);
  };

  /** The drop for entry `index` at `x`, or undefined if dropping there changes nothing. */
  const dropAt = (index: number, x: number): Drop | undefined => {
    if (!layout) return undefined;
    const at = x + nav.scrollLeft - layout.scroll;
    const position = layout.middles.filter((m) => m < at).length;
    const m = editor.marker();
    const pastMarker = position === m ? at > layout.marker : position > m;
    if ((position === index || position === index + 1) && pastMarker === index >= m) return undefined;
    return { position, pastMarker, blocked: editor.blocked(index, position) };
  };

  /** The colour of the first collaborator who hovers or has open entry `index`. */
  const peerColor = (index: number) => props.peers?.find((p) => p.entries.has(index))?.color;
  const item = (index: number): ItemProps => ({
    get style() {
      const color = peerColor(index);
      return { order: ORDER.entry(index), ...(color ? { "--peer-color": color } : {}) };
    },
    get "data-peer"() {
      return peerColor(index) ? "true" : undefined;
    },
    "data-index": String(index),
    get "aria-pressed"() {
      return editor.selectedIndex() === index;
    },
    get "data-past-marker"() {
      return index >= markerAt() ? "true" : undefined;
    },
    get "data-relation"() {
      return editor.related().get(index)?.relation;
    },
    get "data-link"() {
      return editor.related().get(index)?.link;
    },
    get "data-focused"() {
      return editor.focused() === index ? "true" : undefined;
    },
    get "data-hovered"() {
      return entryHovered(index) ? "true" : undefined;
    },
    get "data-lineage"() {
      return editor.lineage()?.entries.has(index) ? "true" : undefined;
    },
    get "data-cross-hover"() {
      return editor.crossHovered().has(index) ? "true" : undefined;
    },
    get "data-dragging"() {
      return editor.dragging() === index ? "true" : undefined;
    },
    get "data-comments"() {
      const n = threadsByEntry().get(index)?.length;
      return n ? String(n) : undefined;
    },
    get "data-comment-focused"() {
      return commentFocused(index) ? "true" : undefined;
    },
    get "data-picked"() {
      const version = editor.versionAt(index);
      return version && editor.pickedVersions().includes(version) ? "true" : undefined;
    },
    get "data-pickable"() {
      if (!editor.pickingEntry()) return undefined;
      const version = editor.versionAt(index);
      return version && editor.pickable(version) ? "true" : "false";
    },
    onPointerEnter: () => editor.setHovered(index),
    onPointerLeave: () => editor.setHovered(undefined),
    onFocus: (event) => {
      editor.setHovered(index);
      // Only keyboard focus: a click focuses a button in some browsers, and selects in its own way.
      if (event.currentTarget.matches(":focus-visible")) setKeyboard(index);
    },
    onBlur: () => {
      editor.setHovered(undefined);
      setKeyboard(undefined);
      pendingDelete = undefined;
    },
    onKeyDown: (event) => entryKeys(index, event),
    onContextMenu: (event) => {
      event.preventDefault();
      openMenu(index, event.clientX, event.clientY);
    },
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      suppressClick = false;
      press = { index, x: event.clientX };
      // At once: WebKit sends the moves after a press to the element under the pointer, not to the pressed one.
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event) => {
      if (!press) return;
      if (editor.dragging() === undefined) {
        if (Math.abs(event.clientX - press.x) < DRAG_THRESHOLD) return;
        layout = { scroll: nav.scrollLeft, middles: entryElements().map(middle), marker: middle(markerEl) };
        editor.setDragging(press.index);
        editor.setNotice(undefined);
      }
      setDrop(dropAt(press.index, event.clientX));
    },
    onPointerUp: () => {
      const dragged = editor.dragging();
      const d = drop();
      endDrag();
      if (dragged === undefined) return;
      suppressClick = true;
      if (!d) return;
      if (d.blocked) editor.setNotice(d.blocked);
      else void editor.move(dragged, d.position, d.pastMarker).then(editor.setNotice);
    },
    onPointerCancel: endDrag,
  });
  // The click that ends a drag must not open the entry; this runs before Solid's delegated handlers.
  const swallowClick = (event: MouseEvent) => {
    if (!suppressClick) return;
    suppressClick = false;
    event.stopPropagation();
    event.preventDefault();
  };

  /** A wheel's vertical turn scrolls the timeline sideways; a sideways one, e.g. a touchpad's, already does. */
  const wheelSideways = (event: WheelEvent) => {
    if (!nav || event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX) || nav.scrollWidth <= nav.clientWidth) return;
    // Lines and pages, as a mouse wheel reports them in Firefox, are not pixels.
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_PIXELS : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? nav.clientWidth : 1;
    event.preventDefault();
    nav.scrollLeft += event.deltaY * unit;
  };

  const markerKeys: Record<string, (at: number) => number> = {
    ArrowLeft: (at) => Math.max(0, at - 1),
    ArrowRight: (at) => Math.min(count() + 1, at + 1),
    Home: () => 0,
    End: () => count() + 1,
  };

  const markerDragHandlers = {
    onPointerDown: (event: PointerEvent & { currentTarget: Element }) => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setMarkerDrag(editor.marker());
    },
    onPointerMove: (event: PointerEvent) => markerDrag() !== undefined && setMarkerDrag(gapAt(event.clientX)),
    onPointerUp: () => {
      const to = markerDrag();
      setMarkerDrag(undefined);
      if (to !== undefined && to !== editor.marker()) editor.setMarker(to);
    },
    onPointerCancel: () => setMarkerDrag(undefined),
  };

  // The marker in the timeline is an invisible slot as wide as the drawing's stem; the drawing is
  // anchored to it above the layout, where the scrolling timeline doesn't clip its head. The ⋯
  // button of the selected entry floats above it the same way, so that it shifts no entries.
  const [anchor, setAnchor] = createSignal<{ x: number; bottom: number }>();
  const [moreAt, setMoreAt] = createSignal<{ right: number; top: number }>();
  /** Where collaborators' markers are, for their names above the timeline, by key. */
  const [peerAt, setPeerAt] = createSignal<Record<string, { x: number; top: number }>>({});
  /** Where the entries are in the scrolling timeline, for the lanes beneath them. */
  const [columns, setColumns] = createSignal<Columns>();
  let returnEl: HTMLButtonElement | undefined;
  let paramsEl: HTMLButtonElement | undefined;
  const centre = (el: HTMLElement | null | undefined) => (el ? el.offsetLeft + el.offsetWidth / 2 : 0);
  const place = () => {
    if (!markerEl || !nav || !wrap) return;
    const xs = editor.timeline().entries.map((_, i) => centre(entryElement(i)));
    const markerX = centre(markerEl);
    // Not nav.scrollWidth: the lanes' own, absolutely positioned svg counts towards it, so it would never shrink.
    let width = 0;
    for (const el of nav.children) if (el instanceof HTMLElement) width = Math.max(width, el.offsetLeft + el.offsetWidth);
    const next = { xs, returnX: returnEl ? centre(returnEl) : markerX, markerX, pastX: markerAt() <= count() ? markerX : width, width };
    const prev = columns();
    if (!prev || JSON.stringify(prev) !== JSON.stringify(next)) setColumns(next);
    const slot = markerEl.getBoundingClientRect();
    const box = wrap.getBoundingClientRect();
    const scroller = nav.getBoundingClientRect();
    const x = slot.left + slot.width / 2;
    setAnchor(x >= scroller.left && x <= scroller.right ? { x: x - box.left, bottom: slot.bottom - box.top } : undefined);
    const index = active();
    const entry = index === undefined || renaming() ? null : entryElement(index);
    const r = entry?.getBoundingClientRect();
    setMoreAt(r && r.right > scroller.left && r.right <= scroller.right ? { right: r.right - box.left, top: r.top - box.top } : undefined);
    const peers: Record<string, { x: number; top: number }> = {};
    for (const el of nav.querySelectorAll<HTMLElement>(".cad-editor__peer-marker")) {
      const p = el.getBoundingClientRect();
      if (p.left >= scroller.left && p.left <= scroller.right) peers[el.dataset["key"]!] = { x: p.left - box.left, top: p.top - box.top };
    }
    setPeerAt(peers);
  };
  createEffect(() => {
    markerAt();
    drop();
    active();
    renaming();
    editor.timeline();
    editor.lanes();
    props.result?.count;
    props.featureNames;
    props.peers?.map((p) => p.marker);
    requestAnimationFrame(place);
  });
  const observer = new ResizeObserver(place);
  queueMicrotask(() => {
    if (!nav) return;
    observer.observe(nav);
    nav.addEventListener("scroll", place);
  });
  onCleanup(() => {
    observer.disconnect();
    nav?.removeEventListener("scroll", place);
  });

  // The selected entry is Patchwork's focus selection, so that the Comments panel brings up its threads.
  createEffect(
    on(active, (index) => {
      const e = index === undefined ? undefined : entryAt(index);
      if (e) comments()?.select(e.span);
    }),
  );
  // The selection made elsewhere scrolls into view (research/19-selection.md, "Following the selection").
  createEffect(
    on(editor.selection, (s) => {
      if (!s || s.from === "timeline") return;
      // Once the timeline has rendered what changed with it, e.g. a new entry.
      requestAnimationFrame(() => {
        const index = untrack(editor.selectedIndex);
        const el = index !== undefined ? entryElement(index) : s.kind === "return" ? returnEl : s.kind === "params" || s.kind === "configuration" ? paramsEl : undefined;
        if (el?.isConnected && untrack(editor.selection) === s) el.scrollIntoView({ block: "nearest", inline: "nearest" });
      });
    }),
  );
  // An entry whose thread is focused elsewhere, e.g. in the Comments panel, scrolls into view.
  createEffect(
    on(
      () => props.comments?.focused(),
      () => {
        const index = editor.timeline().entries.findIndex((_, i) => commentFocused(i));
        if (index >= 0) entryElement(index)?.scrollIntoView({ block: "nearest", inline: "nearest" });
      },
    ),
  );

  return (
    <div class="cad-editor__timeline-wrap" ref={wrap} tabindex="-1" data-drop="import">
      <nav
        class="cad-editor__timeline"
        aria-label="Timeline"
        style={{ "padding-bottom": `calc(var(--studio-space-2xs, 4px) + ${lanesHeight(editor.lanes()?.rows ?? 0)}px)` }}
        ref={(el) => {
          nav = el;
          el.addEventListener("click", swallowClick, true);
          el.addEventListener("wheel", wheelSideways, { passive: false });
        }}
      >
        {/* By position: entries are new objects after every change, and their buttons should stay. */}
        <Index each={editor.timeline().entries}>
          {(entry: () => Entry, index) => (
            <Switch>
              {/* Keyed: the field reads the name it renames once, so ending the rename can't read it after the Match has switched (Solid's "Stale read from <Match>"). */}
              <Match when={renaming()?.index === index && renaming()} keyed>
                {(r) => <RenameField editor={editor} index={index} from={r.from} onDone={() => endRename(index)} />}
              </Match>
              <Match when={entry().kind === "feature" && (entry() as FeatureEntry)}>{(e) => <FeatureItem entry={e()} states={editor.buildStates()} item={item(index)} onSelect={() => selectEntry(index, true)} onOpen={() => e().trace?.drawing && editor.setSketching(e().name)} />}</Match>
              <Match when={entry().kind === "script" && (entry() as ScriptEntry)}>{(e) => <ScriptItem entry={e()} states={editor.buildStates()} item={item(index)} onSelect={() => selectEntry(index, true)} />}</Match>
            </Switch>
          )}
        </Index>

        {/* One element, placed with CSS order, so that it keeps focus while it moves. */}
        <button
          ref={markerEl}
          class="cad-editor__marker"
          role="slider"
          aria-label="Timeline marker"
          aria-valuemin={0}
          aria-valuemax={count() + 1}
          aria-valuenow={markerAt()}
          title="Timeline marker: drag it back to roll the model back; new features go here"
          style={{ order: ORDER.marker(markerAt()), width: `${2 * MARKER_SCALE}px` }}
          onKeyDown={(event) => {
            const to = markerKeys[event.key];
            if (!to) return;
            event.preventDefault();
            editor.setMarker(to(editor.marker()));
          }}
          {...markerDragHandlers}
        />
        {/* By position, so that the name tokens don't remount on every update. */}
        <Index each={props.peers ?? []}>
          {(peer) => (
            <span class="cad-editor__peer-marker" data-key={peer().key} data-position={peer().marker} data-contact={peer().contactUrl} style={{ order: ORDER.marker(peer().marker), "--peer-color": peer().color }} />
          )}
        </Index>
        <Show when={drop()}>
          {(d) => (
            <span
              class="cad-editor__drop"
              data-position={d().position}
              data-past-marker={d().pastMarker ? "true" : "false"}
              data-blocked={d().blocked ? "true" : undefined}
              title={d().blocked}
              style={{ order: ORDER.drop(d().position, d().pastMarker && d().position === editor.marker()) }}
            />
          )}
        </Show>
        <Show when={props.parameters}>
          {(parameters) => (
            <button
              ref={paramsEl}
              class="cad-editor__params-entry"
              data-kind="parameters"
              aria-pressed={parameters().open}
              data-hovered={parameters().hovered ? "true" : undefined}
              data-peer={parameters().peer ? "true" : undefined}
              style={{ order: 0, ...(parameters().peer ? { "--peer-color": parameters().peer } : {}) }}
              title={`The model's parameters: ${parameters().count}`}
              onClick={() => parameters().onOpen()}
            >
              <span class="cad-editor__glyph">
                <CadIcon name="params" />
              </span>
              <span>params</span>
            </button>
          )}
        </Show>
        <Show when={props.result}>
          {(result) => (
            <button
              ref={returnEl}
              class="cad-editor__return"
              data-kind="return"
              aria-pressed={result().open}
              data-past-marker={markerAt() <= count() ? "true" : undefined}
              data-hovered={editor.resultHovered() ? "true" : undefined}
              data-cross-hover={editor.returnCrossHovered() ? "true" : undefined}
              data-peer={result().peer ? "true" : undefined}
              style={{ order: ORDER.entry(count()) - 1, ...(result().peer ? { "--peer-color": result().peer } : {}) }}
              title={`What the model returns${result().count === undefined ? "" : `: ${result().count} value${result().count === 1 ? "" : "s"}`}`}
              onClick={() => result().onOpen()}
              onPointerEnter={() => editor.setResultHovered(true)}
              onPointerLeave={() => editor.setResultHovered(false)}
              onFocus={() => editor.setResultHovered(true)}
              onBlur={() => editor.setResultHovered(false)}
            >
              <ReturnGlyph />
              <span>return</span>
            </button>
          )}
        </Show>
        <Show when={editor.lanes() && columns()}>
          <TimelineLanes
            lanes={editor.lanes()!}
            columns={columns()!}
            hovered={editor.highlightedLanes()}
            marker={markerAt()}
            node={nodeData}
            returnNode={returnData}
            target={laneTarget()}
            picking={editor.pickingVersion()}
            pickable={editor.pickable}
            onHover={hoverLanes}
            onClick={clickLanes}
          />
        </Show>
        <Show when={editor.marker() <= count()}>
          <button class="cad-editor__to-end" style={{ order: ORDER.marker(count() + 1) + 1 }} aria-label="Move the timeline marker to the end" title="Move the timeline marker to the end" onClick={() => editor.setMarker(count() + 1)}>
            ⏭{"\uFE0E"}
          </button>
        </Show>
        <Show when={props.buildToMarker}>
          {(setting) => (
            <button
              class="cad-editor__to-end cad-editor__build-to-marker"
              style={{ order: ORDER.marker(count() + 1) + 2 }}
              aria-pressed={setting().on}
              aria-label="Build only up to the marker"
              title="Build only up to the marker"
              onClick={() => setting().set(!setting().on)}
            >
              ⏸{"\uFE0E"}
            </button>
          )}
        </Show>
      </nav>
      <Show when={anchor()}>
        {(a) => (
          <span
            class="cad-editor__marker-drawing"
            aria-hidden="true"
            innerHTML={markerSvg}
            style={{ left: `${a().x - MARKER_SIZE.width / 2}px`, top: `${a().bottom - MARKER_SIZE.height}px`, width: `${MARKER_SIZE.width}px`, height: `${MARKER_SIZE.height}px` }}
            {...markerDragHandlers}
          />
        )}
      </Show>
      <Show when={moreAt() !== undefined && active() !== undefined && active()! < count()}>
        <span class="cad-editor__actions" style={{ left: `${moreAt()!.right}px`, top: `${moreAt()!.top}px` }}>
          <Show when={comments()}>
            <button
              class="cad-editor__comment"
              aria-label={`Comments on ${entryLabel(active()!)}`}
              title={`Comments on ${entryLabel(active()!)}`}
              onClick={(event) => {
                const r = event.currentTarget.getBoundingClientRect();
                openComments(active()!, r.left, r.top);
              }}
            >
              <CommentIcon />
              {threadsByEntry().get(active()!)?.length || ""}
            </button>
          </Show>
        <button
          class="cad-editor__more"
          aria-label={`Actions for ${entryLabel(active()!)}`}
          aria-haspopup="menu"
          aria-expanded={menu()?.index === active()}
          title={`Actions for ${entryLabel(active()!)}`}
          onClick={(event) => {
            const r = event.currentTarget.getBoundingClientRect();
            openMenu(active()!, r.left, r.top);
          }}
        >
          ⋯
        </button>
        </span>
      </Show>
      <Index each={props.peers ?? []}>
        {(peer) => (
          <Show when={peerAt()[peer().key]}>
            {(at) => (
              <span class="cad-editor__peer-name" style={{ left: `${at().x}px`, top: `${at().top}px`, "--peer-color": peer().color }}>
                <ContactToken contactUrl={peer().contactUrl} />
              </span>
            )}
          </Show>
        )}
      </Index>
      <Show when={menu()}>{(m) => <Menu items={menuItems(m().index)} label={`Actions for ${entryLabel(m().index)}`} at={m()} wrap={wrap} onClose={closeMenu} />}</Show>
      <Show when={comments() && commenting()}>
        {(c) => (
          <CommentsPopover
            comments={props.comments!}
            threads={threadsByEntry().get(c().index) ?? []}
            create={() => createThread(c().index)}
            createNow={c().createNow}
            label={`Comments on ${entryLabel(c().index)}`}
            at={c()}
            wrap={wrap}
            above
            onClose={() => setCommenting(undefined)}
          />
        )}
      </Show>
    </div>
  );
}

/** A speech bubble, as on Patchwork's Comment button (codemirror-base commentUI.ts). */
const CommentIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"
      fill="currentColor"
    />
  </svg>
);

/** Renames a variable of an entry in place; Enter renames, Escape or leaving the field doesn't. */
const RenameField = (props: { editor: Editor; index: number; from: string; onDone: () => void }) => (
  <NameField from={props.from} rename={(to) => props.editor.rename(props.index, props.from, to)} onNotice={props.editor.setNotice} onDone={props.onDone} style={{ order: ORDER.entry(props.index) }} />
);
