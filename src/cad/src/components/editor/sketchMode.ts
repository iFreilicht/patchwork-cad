/**
 * The sketch mode (research/28, "The sketch mode"): editing a sketch's drawing in the view. It looks
 * at the sketch's plane, shows the model as it is at the sketch, and draws the drawing over it, with
 * a selection of its own that the code pane follows. Drags are solved on the page with the library
 * and its own PlaneGCS (research/28, "Dragging"); when one ends, the moved points' positions are
 * written, rounded to 1e-4, as one change, and the model builds. Finish Sketch returns to the camera
 * from before.
 */
import { batch, createEffect, createMemo, createSignal, on, untrack, type Accessor } from "solid-js";
import { drag, type Drawing, type Positions, type Pull } from "@patchwork-cad/features/drawing";
import type { ShownDrawing } from "../../kernel/protocol.ts";
import { drawingCode, idArguments, itemAt, itemKey, itemSpan, labelEdit, labelOf, positionEdits, type DrawingCode, type DrawingItem } from "../../model/drawing.ts";
import type { Span } from "../../model/analyze.ts";
import type { CameraState } from "../../types.ts";
import type { Model } from "../createModel.ts";
import type { ViewerApi } from "../Viewer.tsx";
import { chainThrough } from "./modify.ts";
import { isPlace, onPlane, shownExtent, type P2 } from "./sketchGeometry.ts";
import { loadSolver, solverReady } from "./solver.ts";
import type { Editor } from "./state.ts";

export interface SketchMode {
  /** The edited sketch's name. */
  name: Accessor<string | undefined>;
  /** Its drawing as the last build gave it, if it is a drawing. */
  shown: Accessor<ShownDrawing | undefined>;
  code: Accessor<DrawingCode | undefined>;
  /** Where its points are drawn: as a drag puts them, or as solved, or as written. */
  positions: Accessor<Positions | undefined>;
  /** The selected item; of a selected chain, the curve that was double-clicked. */
  selected: Accessor<DrawingItem | undefined>;
  /** The curves of the selected chain, the selected curve among them; none unless a chain of several is selected. */
  chain: Accessor<readonly string[]>;
  /** The curves that are selected: the chain, else the selected curve. */
  curves: Accessor<readonly string[]>;
  hovered: Accessor<DrawingItem | undefined>;
  select(item: DrawingItem | undefined): void;
  /** Selects curve `id` with the chain of lines and arcs it is in (research/28, "The sketch mode"). */
  selectChain(id: string): void;
  hover(item: DrawingItem | undefined): void;
  onDrag(item: DrawingItem, from: P2, to: P2, done: boolean): void;
  /** Ends a drag without writing it: what it moved goes back. */
  cancelDrag(): void;
  /** Whether a dimension's value is written as an expression. */
  expression(index: number): boolean;
  /** The code of the selected item and of the hovered one, which the code pane marks; of a chain, each curve's. */
  selectedSpan: Accessor<Span | undefined>;
  selectedSpans: Accessor<Span[]>;
  hoveredSpan: Accessor<Span | undefined>;
  /** Selects the item the code pane's cursor is in; says whether it is in the drawing. */
  cursorAt(offset: number): boolean;
  /** Hovers the item the pointer is over in the code pane. */
  hoverCode(offset: number | undefined): void;
  /** How long the last drags' solves took on the page, in milliseconds, the last one last (research/28, "Dragging"). */
  solveMs: Accessor<number[]>;
  /** What the status bar says: the freedom left, or why the sketch fails. */
  status: Accessor<string | undefined>;
  /** Asks the palette to focus the selected dimension's value once it can be typed, e.g. for a new one (research/28, "Dimensions are expression fields"). */
  focusValue(): void;
  /** The dimension whose value the palette is to focus, until it did. */
  focusing: Accessor<number | undefined>;
  focused(): void;
  enter(name: string): void;
  finish(): void;
}

/** How much more than a drawing the camera shows around it. */
const MARGIN = 1.4;

export function createSketchMode(o: { editor: Editor; model: Model; viewer: () => ViewerApi | undefined; goTo(camera: CameraState): void; checkpoint(): void }): SketchMode {
  const { editor, model } = o;
  const name = editor.sketching;
  const trace = createMemo(() => (name() === undefined ? undefined : model.trace().find((t) => t.name === name())));
  const shown = createMemo(() => trace()?.drawing);
  const code = createMemo(() => {
    const n = name();
    const a = editor.analysis();
    const entry = editor.timeline().entries.find((e) => e.kind === "feature" && e.name === n);
    return entry?.kind === "feature" && a ? drawingCode(entry.call, a) : undefined;
  });
  const [selected, setSelectedItem] = createSignal<DrawingItem>();
  const [chain, setChain] = createSignal<readonly string[]>([]);
  /** The selected constraint by its key and how many with that key come before it, which says which it is when the list changes. */
  let selectedKey: { key: string; nth: number } | undefined;
  const keyAt = (index: number) => {
    const all = code()?.constraints;
    const key = all?.[index]?.key;
    return key === undefined ? undefined : { key, nth: all!.slice(0, index).filter((c) => c.key === key).length };
  };
  const [focusing, setFocusing] = createSignal<number>();
  const setSelected = (item: DrawingItem | undefined) =>
    batch(() => {
      selectedKey = item?.kind === "constraint" ? keyAt(item.index) : undefined;
      if (item?.kind !== "constraint" || item.index !== focusing()) setFocusing(undefined);
      // Selecting anything, a curve of the chain too, is no chain.
      setChain([]);
      setSelectedItem(item);
    });
  const [hovered, setHovered] = createSignal<DrawingItem>();
  const [codeHovered, setCodeHovered] = createSignal<DrawingItem>();
  const [solveMs, setSolveMs] = createSignal<number[]>([]);
  /** Positions while dragged, and after a drag until the build it wrote comes; and so a dimension's label. */
  const [live, setLive] = createSignal<Positions>();
  const [label, setLabel] = createSignal<{ index: number; at: P2 }>();
  /** A drag going on: what is dragged, from where, in which drawing; cancelled, it moves nothing more until released. */
  let dragging: { item: DrawingItem; start: Positions; drawing: Drawing; cancelled?: boolean } | undefined;
  /** Whether two drawings have the same points and curves, so that positions of one are positions of the other. */
  const sameShape = (a: Drawing, b: Drawing) => {
    const ids = (d: Drawing) => JSON.stringify([Object.keys(d.points), Object.entries(d.curves).map(([id, c]) => [id, c.kind, c.points])]);
    return ids(a) === ids(b);
  };
  const written = (s: ShownDrawing): Positions => ({ points: s.drawing.points, radii: Object.fromEntries(Object.entries(s.drawing.curves).flatMap(([id, c]) => (c.kind === "circle" ? [[id, c.radius]] : []))) });
  const solvedOf = (s: ShownDrawing) => (s.solution && !s.failed ? s.solution : written(s));
  const positions = () => {
    const s = shown();
    const l = live();
    // A drag's positions are for the drawing it began in; another, e.g. with a curve added meanwhile, has points they lack.
    return s ? (l && Object.keys(s.drawing.points).every((p) => isPlace(l.points[p])) ? l : solvedOf(s)) : undefined;
  };
  const cancelDrag = () => {
    if (dragging) dragging.cancelled = true;
    setLive(undefined);
    setLabel(undefined);
  };
  // A new build's drawing replaces what a drag left; one with other points or curves ends a drag going on.
  createEffect(
    on(
      shown,
      (s) => {
        if (dragging && s && !dragging.cancelled && sameShape(dragging.drawing, s.drawing)) return;
        if (dragging) dragging.cancelled = true;
        setLive(undefined);
        setLabel(undefined);
      },
      { defer: true },
    ),
  );
  // The selection goes with its sketch, and with the item it names.
  createEffect(
    on(name, () => {
      setSelected(undefined);
      setHovered(undefined);
      setLive(undefined);
    }),
  );
  // A selected constraint stays selected as others are added or removed before it, by its key; a point or curve by its id.
  createEffect(
    on(code, (c) => {
      const s = untrack(selected);
      if (!s || !c) return;
      if (s.kind !== "constraint") {
        if (!itemSpan(c, s)) return setSelected(undefined);
        // A chain loses the curves that are gone; one that is one no more is the selected curve.
        const ids = untrack(chain);
        const kept = ids.filter((id) => c.curves.has(id));
        if (kept.length !== ids.length) setChain(kept.length > 1 ? kept : []);
        return;
      }
      const k = selectedKey;
      const all = c.constraints ?? [];
      const same = k ? all.flatMap((x, i) => (x.key === k.key ? [i] : [])) : [];
      // The one with as many of its kind before it, or the last there is, e.g. of two the same once the first is deleted.
      const index = k ? (same[k.nth] ?? same.at(-1) ?? -1) : -1;
      if (index < 0) setSelected(undefined);
      else if (index !== s.index) setSelectedItem({ kind: "constraint", index });
    }),
  );

  // ---------- the camera ----------

  let before: CameraState | undefined;
  let looked = false;
  /** Looks at the plane, square to it, at what the sketch shows (`shownExtent`). */
  const lookAt = (s: ShownDrawing) => {
    const e = shownExtent(s.drawing, solvedOf(s), s.face);
    const size = Math.max(20, (e.max[0] - e.min[0]) * MARGIN, (e.max[1] - e.min[1]) * MARGIN);
    const center = onPlane(s.frame, [(e.min[0] + e.max[0]) / 2, (e.min[1] + e.max[1]) / 2]);
    // The view keeps the world's z up: tilted a hair towards the plane's -y, a plane square to z shows its x to the right and its y up, as a vertical plane whose y is z does anyway.
    const yDir = [s.frame.normal[1] * s.frame.xDir[2] - s.frame.normal[2] * s.frame.xDir[1], s.frame.normal[2] * s.frame.xDir[0] - s.frame.normal[0] * s.frame.xDir[2], s.frame.normal[0] * s.frame.xDir[1] - s.frame.normal[1] * s.frame.xDir[0]];
    const tilted = s.frame.normal.map((n, i) => n - 1e-4 * yDir[i]!);
    const l = Math.hypot(...tilted);
    const direction = tilted.map((x) => x / l) as [number, number, number];
    // A plane that isn't one, e.g. from a broken reference, gives no camera to go to.
    if (![...direction, ...center, size].every(Number.isFinite)) return;
    o.goTo({ direction, target: center, extent: [size, size], projection: "orthographic" });
  };
  createEffect(() => {
    const s = shown();
    if (s && name() !== undefined && !looked) {
      looked = true;
      untrack(() => lookAt(s));
    }
  });
  // Another plane, e.g. a new sketch's picked as the mode starts or one written in the code, is looked at in turn.
  const frameKey = createMemo(() => JSON.stringify(shown()?.frame ?? null));
  createEffect(
    on(
      frameKey,
      () => {
        const s = untrack(shown);
        if (s && looked && untrack(name) !== undefined) untrack(() => lookAt(s));
      },
      { defer: true },
    ),
  );
  createEffect(
    on(name, (n, previous) => {
      if (n !== undefined && previous === undefined) {
        before = o.viewer()?.camera();
        void loadSolver().catch((error: unknown) => console.warn("patchwork-cad: loading the constraint solver failed", error));
      }
      if (n === undefined && previous !== undefined) {
        looked = false;
        if (before) o.goTo(before);
        before = undefined;
      }
      if (n !== undefined && previous !== undefined && n !== previous) looked = false;
    }),
  );

  // ---------- dragging ----------

  /** The pulls of a drag of `item` from `from` to `to`: a point or curve moved along, a circle's rim pulled to the pointer. */
  const pulls = (d: Drawing, start: Positions, item: DrawingItem, from: P2, to: P2): Pull[] => {
    const shift = (p: string): Pull => ({ point: p, to: [start.points[p]![0] + to[0] - from[0], start.points[p]![1] + to[1] - from[1]] });
    if (item.kind === "point") return [shift(item.id)];
    if (item.kind !== "curve") return [];
    const c = d.curves[item.id];
    if (!c) return [];
    if (c.kind === "circle") {
      const center = start.points[c.points[0]]!;
      return [{ circle: item.id, radius: Math.hypot(to[0] - center[0], to[1] - center[1]) }];
    }
    return c.points.map(shift);
  };
  const onDrag = (item: DrawingItem, from: P2, to: P2, done: boolean) => {
    const s = shown();
    const n = name();
    const at = positions();
    if (!s || !n || !at) return;
    if (dragging?.cancelled) {
      if (done) dragging = undefined;
      return;
    }
    if (!dragging) {
      dragging = { item, start: at, drawing: s.drawing };
      setSelected(item);
    }
    if (item.kind === "constraint") {
      // A dimension's label goes where it is dropped, written as its `at`.
      setLabel({ index: item.index, at: to });
      if (!done) return;
      dragging = undefined;
      o.checkpoint();
      const changed = editor.editFeature(n, (call, analysis) => {
        const c = drawingCode(call, analysis);
        return c ? labelEdit(c, item.index, to) : [];
      });
      if (!changed) setLabel(undefined);
      return;
    }
    const start = dragging.start;
    if (done) dragging = undefined;
    // Until the solver is loaded, or where it fails, the drag moves nothing; what it moved stays.
    if (!solverReady()) return done ? setLive(undefined) : undefined;
    let next: Positions;
    const t0 = performance.now();
    try {
      next = drag(s.drawing, at, pulls(s.drawing, start, item, from, to));
    } catch {
      next = at;
    }
    const ms = performance.now() - t0;
    setSolveMs((all) => [...all.slice(-49), ms]);
    setLive(next);
    if (!done) return;
    // Only what the drag moved is written: the points the solver leaves, e.g. fully constrained ones, keep their code.
    const moved = (a: readonly number[] | undefined, b: readonly number[] | undefined) => !a || !b || Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!) > 1e-6;
    const points = Object.fromEntries(Object.entries(next.points).filter(([id, p]) => moved(p, start.points[id])));
    const radii = Object.fromEntries(Object.entries(next.radii).filter(([id, r]) => Math.abs(r - (start.radii[id] ?? r)) > 1e-6));
    o.checkpoint();
    const changed = editor.editFeature(n, (call, analysis, source) => {
      const c = drawingCode(call, analysis);
      return c ? positionEdits(c, source, points, radii) : [];
    });
    if (!changed) setLive(undefined);
  };
  /**
   * The drawing with its labels where the code puts them, and a dragged one where it is: a build may
   * reuse a sketch that solves the same, which carries the labels where they were (research/25).
   */
  const shownWithLabel = createMemo(() => {
    const s = shown();
    const c = code();
    const moved = label();
    if (!s) return s;
    const at = (i: number) => (moved?.index === i ? moved.at : c ? labelOf(c, i) : undefined);
    return { ...s, drawing: { ...s.drawing, constraints: s.drawing.constraints.map((x, i) => (at(i) ? { ...x, at: at(i)! } : x)) } };
  });

  // ---------- the code ----------

  const spanOf = (item: DrawingItem | undefined) => {
    const c = code();
    return item && c ? itemSpan(c, item) : undefined;
  };
  const curves = () => {
    const s = selected();
    return chain().length ? chain() : s?.kind === "curve" ? [s.id] : [];
  };
  const selectChain = (id: string) => {
    const s = shown();
    const at = positions();
    if (!s || !at || !s.drawing.curves[id]) return;
    let ids: string[];
    try {
      ids = chainThrough(s.drawing, at, id).links.map((l) => l.id);
    } catch {
      ids = [];
    }
    batch(() => {
      setSelected({ kind: "curve", id });
      // A chain of one is the curve, as a click selects it.
      if (ids.length > 1) setChain(ids);
    });
  };
  const expression = (index: number) => {
    const call = code()?.constraints?.[index]?.call;
    const c = shown()?.drawing.constraints[index];
    if (!call || !c || !("value" in c)) return false;
    const arg = call.arguments[idArguments(c.kind, c.refs.length)];
    return !!arg && !(arg.type === "Literal" && typeof arg.value === "number") && !(arg.type === "UnaryExpression" && arg.argument.type === "Literal");
  };

  const status = () => {
    const s = shown();
    if (name() === undefined) return undefined;
    if (!s || s.failed) return undefined;
    const dof = s.solution?.dof ?? 0;
    const warnings = s.solution?.warnings ?? [];
    return [dof === 0 ? "Fully constrained" : `${dof} degree${dof === 1 ? "" : "s"} of freedom`, ...warnings].join("; ");
  };

  return {
    name,
    shown: shownWithLabel,
    code,
    positions,
    selected,
    chain,
    curves,
    hovered: () => hovered() ?? codeHovered(),
    select: setSelected,
    selectChain,
    hover: setHovered,
    onDrag,
    cancelDrag() {
      cancelDrag();
      dragging = undefined;
    },
    expression,
    selectedSpan: () => spanOf(selected()),
    selectedSpans: () => (chain().length ? chain().flatMap((id) => spanOf({ kind: "curve", id }) ?? []) : [spanOf(selected())].flatMap((x) => x ?? [])),
    hoveredSpan: () => spanOf(hovered()),
    cursorAt(offset) {
      const c = code();
      if (!c || offset < c.call.start || offset > c.call.end) return false;
      // Blanks before and after an item on its line count as the item, as they do for a statement (research/19).
      const source = editor.source();
      const start = source.lastIndexOf("\n", offset - 1) + 1;
      const end = source.indexOf("\n", offset) < 0 ? source.length : source.indexOf("\n", offset);
      const text = source.slice(start, end);
      const first = start + (text.length - text.trimStart().length);
      const last = start + text.trimEnd().length;
      const item = itemAt(c, Math.min(Math.max(offset, first), last));
      if (!item || !selected() || itemKey(item) !== itemKey(selected()!)) setSelected(item);
      return true;
    },
    hoverCode(offset) {
      const c = code();
      setCodeHovered(offset === undefined || !c || offset < c.call.start || offset > c.call.end ? undefined : itemAt(c, offset));
    },
    solveMs,
    status,
    focusValue() {
      const s = selected();
      setFocusing(s?.kind === "constraint" ? s.index : undefined);
    },
    focusing,
    focused: () => setFocusing(undefined),
    enter: (n) => editor.setSketching(n),
    finish: () => editor.setSketching(undefined),
  };
}
