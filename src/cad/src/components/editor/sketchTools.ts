/**
 * The sketch mode's tools (research/28, "Drawing and constraining" and "Modifying"): drawing curves
 * and points, projecting model edges, constraining what is picked, dimensioning it, and trimming,
 * extending, filleting, offsetting and mirroring. Each click that completes something is one
 * change and one undo step; what is snapped while drawing is written as a shared point or a
 * constraint; a new constraint seats its objects first. Until the build of what a tool wrote comes,
 * the tool keeps it as pending, to draw it and to snap to it.
 */
import { batch, createEffect, createSignal, on, type Accessor } from "solid-js";
import { constraintCode, measure, projectedPoints, type Drawing, type DrawingConstraint, type DrawingCurve, type Positions } from "@patchwork-cad/features/drawing";
import { addEdits, changeEdits, constructionEdits, deleteEdits, drawingCode, freshId, idsOf, mergeEdits, positionEdits, printNumber, printPoint, projectionOf, type Additions, type Change, type DrawingCode, type DrawingItem } from "../../model/drawing.ts";
import type { Analysis } from "../../model/analyze.ts";
import { callingBy, libraryNames, usedFunctions, type Edit } from "../../model/splice.ts";
import { alignAt, circleThrough, itemNear, runningOut, snapAt, snapGlyphs, SNAP_GLYPHS, tangentArc, type Alignment, type Snap } from "./inference.ts";
import { chainThrough, cornerAt, cornerOf, detach, extend, fillet, filletRadius, mirrorItem, offsetChain, printCurve, removeCurves, trim, type Planned } from "./modify.ts";
import { seat } from "./seat.ts";
import { curvePoints, dimensionOf, standoffOf, type DimensionShape, type P2 } from "./sketchGeometry.ts";
import type { SketchMode } from "./sketchMode.ts";
import type { Editor } from "./state.ts";

export type DrawTool = "line" | "rectangle" | "centerRectangle" | "circle" | "arc" | "centerArc" | "tangentArc" | "point";
export type ConstrainTool = "coincident" | "horizontalVertical" | "parallel" | "perpendicular" | "tangent" | "equal" | "midpoint" | "concentric" | "collinear" | "symmetric" | "fix";
export type ModifyTool = "fillet" | "trim" | "extend" | "offset";
export type Tool = DrawTool | ConstrainTool | ModifyTool | "mirror" | "project" | "dimension";

/** The tools' names, as Fusion's Sketch tab has them. */
export const TOOL_LABELS: Record<Tool, string> = {
  line: "Line",
  rectangle: "2-Point Rectangle",
  centerRectangle: "Center Rectangle",
  circle: "Center Diameter Circle",
  arc: "3-Point Arc",
  centerArc: "Center Point Arc",
  tangentArc: "Tangent Arc",
  point: "Point",
  mirror: "Mirror",
  project: "Project",
  dimension: "Sketch Dimension",
  fillet: "Fillet",
  trim: "Trim",
  extend: "Extend",
  offset: "Offset",
  coincident: "Coincident",
  horizontalVertical: "Horizontal/Vertical",
  parallel: "Parallel",
  perpendicular: "Perpendicular",
  tangent: "Tangent",
  equal: "Equal",
  midpoint: "Midpoint",
  concentric: "Concentric",
  collinear: "Collinear",
  symmetric: "Symmetric",
  fix: "Fix/Unfix",
};

/** The tools' icons, by their names in the editor's icons (`src/cad/icons/README.md`), after SolidCraft's for Fusion's Sketch tab; a constraint's `c_midpoint` is the triangle its glyph in the view is. */
export const TOOL_ICONS: Record<Tool, string> = {
  line: "line",
  rectangle: "rect",
  centerRectangle: "rect_center",
  circle: "circle",
  arc: "arc3",
  centerArc: "arc_center",
  tangentArc: "arc_tangent",
  point: "point",
  mirror: "sketch_mirror",
  project: "project",
  dimension: "dimension",
  fillet: "sketch_fillet",
  trim: "trim",
  extend: "extend",
  offset: "offset",
  coincident: "c_coincident",
  horizontalVertical: "c_hv",
  parallel: "c_parallel",
  perpendicular: "c_perpendicular",
  tangent: "c_tangent",
  equal: "c_equal",
  midpoint: "c_midpoint",
  concentric: "c_concentric",
  collinear: "c_collinear",
  symmetric: "c_symmetry",
  fix: "c_fix",
};

export const DRAW_TOOLS: readonly DrawTool[] = ["line", "rectangle", "centerRectangle", "circle", "arc", "centerArc", "tangentArc", "point"];
export const CONSTRAIN_TOOLS: readonly ConstrainTool[] = ["coincident", "horizontalVertical", "parallel", "perpendicular", "tangent", "equal", "midpoint", "concentric", "collinear", "symmetric", "fix"];
export const MODIFY_TOOLS: readonly ModifyTool[] = ["fillet", "trim", "extend", "offset"];

/** A pointer on the plane: where, how near counts there, and whether inference is suppressed. */
export interface ToolPointer {
  at: P2;
  tol: number;
  suppress: boolean;
  /** The dimension whose label was pressed, which a click that picks nothing selects. */
  dimension?: number | undefined;
}

/** What a tool draws over the drawing: what it would make or take away, the snap at the pointer and what it infers, the items picked, a dimension to place. */
export interface Preview {
  curves: { points: P2[]; construction?: boolean; gone?: boolean }[];
  points: P2[];
  cursor: { at: P2; glyphs: string[] } | undefined;
  picked: DrawingItem[];
  dimension: DimensionShape | undefined;
}

export interface SketchTools {
  tool: Accessor<Tool | undefined>;
  setTool(tool: Tool | undefined): void;
  preview: Accessor<Preview | undefined>;
  /** The item a constraining or dimensioning tool would pick under the pointer. */
  hovered: Accessor<DrawingItem | undefined>;
  /** What the status bar says the tool wants next. */
  status: Accessor<string | undefined>;
  move(p: ToolPointer): void;
  down(p: ToolPointer): void;
  up(p: ToolPointer, dragged: boolean): void;
  /** Puts the tool down with what it is doing, and clears the sketch's selection; says whether there was anything. */
  escape(): boolean;
  /** Projects a model edge, or the edges of a face, into the sketch: their references, as a pick in the view gives them, on body `body`. */
  project(body: string, refs: readonly string[]): void;
  /** What the tool can't do with the last pick, which the status says. */
  refuse(why: string): void;
  /** Deletes the selected item, with what goes with it. */
  deleteSelected(): boolean;
  /** Whether the selected curve is a construction curve, or, without a selection, whether the curves drawn next are; nothing with a point or constraint selected. */
  construction: Accessor<boolean | undefined>;
  /** Makes the selected curve a construction curve, or one no more; without a selection, the curves drawn next; says whether it did. */
  toggleConstruction(): boolean;
}

/** `curve` is a projected ellipse, elliptical arc or B-spline: points are put on it, and a line or a curve is tangent to an ellipse where the solver can hold it. */
type Kind = "point" | "line" | "arc" | "circle" | "curve";
const round = (k: Kind | undefined) => k === "arc" || k === "circle";
const q = (id: string) => JSON.stringify(id);

/** What each constraining tool takes, in order, and when it has all. */
const RULES: Record<ConstrainTool, { accepts(picked: Kind[], next: Kind): boolean; complete(picked: Kind[]): boolean; wants: string }> = {
  coincident: { accepts: (p, n) => (p.length === 0 ? true : p.length === 1 && (p[0] === "point" || n === "point")), complete: (p) => p.length === 2, wants: "a point and a point or curve" },
  horizontalVertical: { accepts: (p, n) => (p.length === 0 ? n === "point" || n === "line" : p[0] === "point" && p.length === 1 && n === "point"), complete: (p) => (p[0] === "line" ? p.length === 1 : p.length === 2), wants: "a line or two points" },
  parallel: { accepts: (p, n) => p.length < 2 && n === "line", complete: (p) => p.length === 2, wants: "two lines" },
  perpendicular: { accepts: (p, n) => p.length < 2 && n === "line", complete: (p) => p.length === 2, wants: "two lines" },
  collinear: { accepts: (p, n) => p.length < 2 && n === "line", complete: (p) => p.length === 2, wants: "two lines" },
  tangent: { accepts: (p, n) => n !== "point" && (p.length === 0 || (p.length === 1 && (round(p[0]) || round(n) || p[0] === "curve" || n === "curve"))), complete: (p) => p.length === 2, wants: "two curves, one of them round" },
  equal: { accepts: (p, n) => n !== "point" && n !== "curve" && (p.length === 0 || (p.length === 1 && (p[0] === "line") === (n === "line"))), complete: (p) => p.length === 2, wants: "two lines, or two circles or arcs" },
  midpoint: { accepts: (p, n) => (p.length === 0 ? n === "point" || n === "line" : p.length === 1 && (p[0] === "point" ? n === "line" : n === "point")), complete: (p) => p.length === 2, wants: "a point and a line" },
  concentric: { accepts: (p, n) => p.length < 2 && round(n), complete: (p) => p.length === 2, wants: "two circles or arcs" },
  symmetric: { accepts: (p, n) => (p.length < 2 ? n === "point" : p.length === 2 && n === "line"), complete: (p) => p.length === 3, wants: "two points, then a line" },
  fix: { accepts: (p, n) => p.length === 0 && n !== "curve", complete: (p) => p.length === 1, wants: "a point or curve" },
};

export function createSketchTools(o: { editor: Editor; mode: SketchMode; checkpoint(): void }): SketchTools {
  const { editor, mode } = o;
  const [tool, setToolSignal] = createSignal<Tool>();
  const [pointer, setPointer] = createSignal<ToolPointer>();
  /** Points of a curve being drawn: the clicks so far, as snapped. */
  const [clicks, setClicks] = createSignal<Snap[]>([]);
  /** The line tool's chain: the point it goes on from, the curve before, the point it started at. */
  const [chain, setChain] = createSignal<{ point: string; at: P2; previous: string | undefined; first: string }>();
  /** Picks of a constraining or dimensioning tool. */
  const [picked, setPicked] = createSignal<DrawingItem[]>([]);
  /** A press, and whether it is a drag from the chain's end, which draws a tangent arc. */
  const [press, setPress] = createSignal<{ at: P2; fromEnd: boolean }>();
  /** A center arc's sweep so far, signed, from its start, in radians. */
  let sweep = 0;
  let lastAngle: number | undefined;
  /** What tools wrote that no build has yet: drawn and snapped to meanwhile. */
  const [pending, setPending] = createSignal<{ points: Record<string, P2>; curves: Record<string, DrawingCurve> }>({ points: {}, curves: {} });
  /** Whether the curves drawn next are construction curves, as Fusion's palette's Construction makes them. */
  const [drawConstruction, setDrawConstruction] = createSignal(false);
  /** Why a modify tool did nothing with the last click. */
  const [why, setWhy] = createSignal<string>();

  const reset = () =>
    batch(() => {
      setClicks([]);
      setChain(undefined);
      setPicked([]);
      setPress(undefined);
      setWhy(undefined);
      sweep = 0;
      lastAngle = undefined;
    });
  const setTool = (t: Tool | undefined) =>
    batch(() => {
      reset();
      setToolSignal(t);
      // A selected item is the first pick of a constraining tool that takes it, a selected line Mirror's line, a selected curve Offset's, which takes its chain; other tools start without a selection.
      const s = mode.selected();
      // Fix and Horizontal/Vertical, which take one pick, take each curve of a selected chain that they can.
      const each = (t === "fix" || t === "horizontalVertical") && mode.chain().length ? mode.chain().map((id): DrawingItem => ({ kind: "curve", id })).filter((i) => kindOf(i) && RULES[t].accepts([], kindOf(i)!)) : [];
      if (t === "mirror") {
        if (s && kindOf(s) === "line") setPicked([s]);
        mode.select(undefined);
      } else if (t && !CONSTRAIN_TOOLS.includes(t as ConstrainTool)) {
        if (t === "offset" && s?.kind === "curve" && takes("offset", [], s)) setPicked([s]);
        mode.select(undefined);
      } else if ((t === "fix" || t === "horizontalVertical") && each.length) {
        mode.select(undefined);
        constrainEach(t, each);
      } else if (t && s && s.kind !== "constraint" && kindOf(s) && RULES[t as ConstrainTool].accepts([], kindOf(s)!)) {
        setPicked([s]);
        mode.select(undefined);
        if (RULES[t as ConstrainTool].complete([kindOf(s)!])) constrain(t as ConstrainTool, [s]);
      }
    });
  // The tools end with the sketch mode, and drawing construction curves.
  createEffect(
    on(
      mode.name,
      () => {
        setTool(undefined);
        setDrawConstruction(false);
      },
      { defer: true },
    ),
  );
  // A build that has what was pending ends its pending; one whose code lacks it, e.g. after an undo, too.
  createEffect(
    on(mode.shown, (s) => {
      const p = pending();
      const code = mode.code();
      const keep = (id: string, built: Record<string, unknown> | undefined, written: Map<string, unknown> | undefined) => !Object.hasOwn(built ?? {}, id) && !!written?.has(id);
      const points = Object.fromEntries(Object.entries(p.points).filter(([id]) => keep(id, s?.drawing.points, code?.points)));
      const curves = Object.fromEntries(Object.entries(p.curves).filter(([id]) => keep(id, s?.drawing.curves, code?.curves)));
      setPending({ points, curves });
    }),
  );

  /** The drawing as shown, with what is pending. */
  const view = (): { d: Drawing; at: Positions } | undefined => {
    const s = mode.shown();
    const at = mode.positions();
    if (!s || !at) return undefined;
    const p = pending();
    return { d: { ...s.drawing, points: { ...s.drawing.points, ...p.points }, curves: { ...s.drawing.curves, ...p.curves } }, at: { points: { ...at.points, ...p.points }, radii: at.radii } };
  };
  /** What a constraint takes an item as; nothing for a projected edge that is a point, which is only its point. */
  const kindOf = (item: DrawingItem): Kind | undefined => {
    if (item.kind !== "curve") return item.kind === "point" ? "point" : undefined;
    const curve = view()?.d.curves[item.id];
    if (curve?.kind === "curve") return curve.segment ? "curve" : undefined;
    return curve?.kind === "project" ? undefined : curve?.kind;
  };
  /** Whether a point or circle may move to seat a constraint: free, pending, or in a drawing not solved; projected ones never. */
  const movable = (id: string) => {
    const s = mode.shown();
    if (s && (projectedPoints(s.drawing).has(id) || s.drawing.curves[id]?.projected)) return false;
    if (!s?.solution || s.failed || Object.hasOwn(pending().points, id)) return true;
    return s.free.points.includes(id) || s.free.curves.includes(id);
  };

  // ---------- writing ----------

  /** Writes what `make` adds or edits in the drawing's code as one change; says whether it did. */
  const write = (make: (code: DrawingCode, ids: Set<string>, analysis: Analysis, source: string) => { add?: Additions; edits?: Edit[] } | undefined): boolean => {
    const name = mode.name();
    if (name === undefined) return false;
    // Each tool action is one undo step (research/28), also right after another.
    o.checkpoint();
    return editor.editFeature(name, (call, analysis, source) => {
      const code = drawingCode(call, analysis);
      const made = code && make(code, idsOf(code), analysis, source);
      if (!code || !made) return [];
      const add = made.add;
      if (!add) return made.edits ?? [];
      // Called by the names the model has for them: a parameter `angle` takes `angle`'s.
      const names = libraryNames(analysis, usedFunctions([...Object.values(add.curves ?? {}), ...(add.constraints ?? [])].join(" ")));
      const by = (text: string) => callingBy(text, names.local);
      const curves = add.curves && Object.fromEntries(Object.entries(add.curves).map(([id, c]) => [id, by(c)]));
      return [...addEdits(code, source, { ...add, ...(curves ? { curves } : {}), ...(add.constraints ? { constraints: add.constraints.map(by) } : {}) }), ...(made.edits ?? []), ...names.edits];
    });
  };
  /** Writes a change of the drawing's code, calling the library by the names the model has for it. */
  const modify = (made: (code: DrawingCode) => Change | undefined): boolean =>
    write((code, _, analysis, source) => {
      const change = made(code);
      if (!change) return undefined;
      const names = libraryNames(analysis, usedFunctions([...Object.values(change.add?.curves ?? {}), ...(change.add?.constraints ?? []), ...Object.values(change.replace ?? {})].join(" ")));
      const by = (text: string) => callingBy(text, names.local);
      const all = (curves: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(curves).map(([id, c]) => [id, by(c)]));
      const edits = changeEdits(code, source, { ...change, ...(change.add ? { add: { ...change.add, curves: all(change.add.curves ?? {}), constraints: (change.add.constraints ?? []).map(by) } } : {}), ...(change.replace ? { replace: all(change.replace) } : {}) });
      return edits && { edits: [...edits, ...names.edits] };
    });
  /**
   * Whether the drawing shown is the code's: a change made from it then writes where it means. Not
   * until the build of the last change, e.g. of the click before.
   */
  const current = (): boolean => {
    const s = mode.shown();
    const code = mode.code();
    if (!s || !code) return false;
    const fixed = projectedPoints(s.drawing);
    const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
    const constraints = code.constraints ?? [];
    return (
      same(Object.keys(s.drawing.curves), [...code.curves.keys()]) &&
      same(Object.keys(s.drawing.points).filter((p) => !fixed.has(p)), [...code.points.keys()]) &&
      constraints.length === s.drawing.constraints.length &&
      constraints.every((w, i) => {
        const c = s.drawing.constraints[i]!;
        return w.key === constraintCode(c) || (w.ids < c.refs.length && !!w.key?.startsWith(`${c.kind}(`));
      })
    );
  };
  /** Keeps what a write added as pending, to draw and snap to until its build comes. */
  const keepPending = (add: Additions, curves: Record<string, DrawingCurve>) =>
    setPending((p) => ({ points: { ...p.points, ...(Object.fromEntries(Object.entries(add.points ?? {}).map(([id, at]) => [id, [at[0]!, at[1]!]])) as Record<string, P2>) }, curves: { ...p.curves, ...curves } }));

  /** A point for a snap: the point it snapped to, or a new one with what the snap writes. */
  const place = (snap: Snap, ids: Set<string>, add: { points: Record<string, P2>; constraints: string[] }): string => {
    if (snap.point) return snap.point;
    const id = freshId(ids, "p");
    add.points[id] = snap.at;
    if (snap.on) add.constraints.push(`on(${q(id)}, ${q(snap.on)})`);
    if (snap.midpoint) add.constraints.push(`midpoint(${q(id)}, ${q(snap.midpoint)})`);
    if (snap.origin) add.constraints.push(`fix(${q(id)})`);
    return id;
  };
  /**
   * Writes curves made by `make` from the drawing's ids: new points and curves, and their constraints.
   * Returns the ids `make` chose, as it says, if written.
   */
  const draw = <T>(make: (ids: Set<string>, add: { points: Record<string, P2>; curves: Record<string, DrawingCurve>; constraints: string[] }) => T | undefined): T | undefined => {
    let made: T | undefined;
    let added: { points: Record<string, P2>; curves: Record<string, DrawingCurve>; constraints: string[] } | undefined;
    const ok = write((_, ids) => {
      const add = { points: {} as Record<string, P2>, curves: {} as Record<string, DrawingCurve>, constraints: [] as string[] };
      made = make(ids, add);
      if (made === undefined) return undefined;
      if (drawConstruction()) for (const [id, c] of Object.entries(add.curves)) add.curves[id] = { ...c, construction: true } as DrawingCurve;
      added = add;
      return { add: { points: add.points, curves: Object.fromEntries(Object.entries(add.curves).map(([id, c]) => [id, printCurve(c)])), constraints: add.constraints } };
    });
    if (!ok || !added) return undefined;
    keepPending({ points: added.points }, added.curves);
    return made;
  };

  // ---------- drawing ----------

  /** Where a click puts a point: snapped, or, from `from`, aligned; neither with inference suppressed. */
  const resolve = (p: ToolPointer, from?: { at: P2; previous?: { kind: "line" | "arc"; towards: P2 } }, exclude: ReadonlySet<string> = new Set()): { snap: Snap; alignment?: Alignment } => {
    const v = view();
    if (!v || p.suppress) return { snap: { at: p.at } };
    const snap = snapAt(v.d, v.at, p.at, p.tol, exclude);
    if (snap.point || snap.midpoint || snap.origin || snap.on || !from) return { snap };
    const aligned = alignAt(from.at, p.at, p.tol, from.previous);
    return { snap: { at: aligned.at }, ...(aligned.alignment ? { alignment: aligned.alignment } : {}) };
  };
  const previousOf = (c: { point: string; previous: string | undefined } | undefined) => {
    const v = view();
    return c?.previous && v ? runningOut(v.d, c.previous, v.at, c.point) : undefined;
  };
  /** The line tool's next end, from the chain's point or the first click. */
  const lineEnd = (p: ToolPointer) => {
    const c = chain();
    const first = clicks()[0];
    const from = c ? { at: c.at, ...(previousOf(c) ? { previous: previousOf(c)! } : {}) } : first ? { at: first.at } : undefined;
    return resolve(p, from, new Set(c?.previous ? [c.previous] : []));
  };
  const alignmentConstraint = (a: Alignment | undefined, line: string, previous: string | undefined) => (a === "horizontal" || a === "vertical" ? `${a}(${q(line)})` : a && previous ? `${a}(${q(previous)}, ${q(line)})` : undefined);

  /** A segment of the line tool, from the chain's point or the first click to `end`. */
  const writeLine = (end: { snap: Snap; alignment?: Alignment }) => {
    const c = chain();
    const start = clicks()[0];
    const made = draw((ids, add) => {
      const from = c ? c.point : place(start!, ids, add);
      const to = place(end.snap, ids, add);
      if (from === to) return undefined;
      const id = freshId(ids, "line");
      add.curves[id] = { kind: "line", points: [from, to] };
      const aligned = alignmentConstraint(end.alignment, id, c?.previous);
      if (aligned) add.constraints.push(aligned);
      return { from, to, id };
    });
    if (!made) return;
    // Back at its first point, the chain is closed and ends.
    if (made.to === (c?.first ?? made.from)) return reset();
    batch(() => {
      setClicks([]);
      setChain({ point: made.to, at: end.snap.at, previous: made.id, first: c?.first ?? made.from });
    });
  };
  /** A tangent arc from point `from`, going on from curve `previous`, to `end`. */
  const writeTangentArc = (from: { point: string; at: P2 }, previous: string, end: Snap): { to: string; id: string } | undefined => {
    const v = view();
    const out = v && runningOut(v.d, previous, v.at, from.point);
    const arc = out && tangentArc(from.at, out.towards, end.at);
    if (!arc) return undefined;
    return draw((ids, add) => {
      const to = place(end, ids, add);
      if (to === from.point) return undefined;
      const center = freshId(ids, "p");
      add.points[center] = arc.center;
      const id = freshId(ids, "arc");
      add.curves[id] = { kind: "arc", points: arc.ccw ? [center, from.point, to] : [center, to, from.point] };
      add.constraints.push(`tangent(${q(previous)}, ${q(id)})`);
      return { to, id };
    });
  };
  const rectangleCorners = (a: P2, b: P2, centered: boolean): [P2, P2, P2, P2] => {
    const [x1, y1, x2, y2] = centered ? [2 * a[0] - b[0], 2 * a[1] - b[1], b[0], b[1]] : [a[0], a[1], b[0], b[1]];
    return [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
  };
  const writeRectangle = (first: Snap, corner: Snap, centered: boolean) => {
    const corners = rectangleCorners(first.at, corner.at, centered);
    if (Math.abs(corners[0][0] - corners[2][0]) < 1e-9 || Math.abs(corners[0][1] - corners[2][1]) < 1e-9) return;
    draw((ids, add) => {
      const center = centered ? place(first, ids, add) : undefined;
      const p = corners.map((at, i) => (!centered && i === 0 ? place(first, ids, add) : i === 2 ? place(corner, ids, add) : place({ at }, ids, add)));
      const lines = [0, 1, 2, 3].map((i) => {
        const id = freshId(ids, "line");
        add.curves[id] = { kind: "line", points: [p[i]!, p[(i + 1) % 4]!] };
        add.constraints.push(`${i % 2 ? "vertical" : "horizontal"}(${q(id)})`);
        return id;
      });
      if (center) {
        const diagonals = [0, 1].map((i) => {
          const id = freshId(ids, "line");
          add.curves[id] = { kind: "line", points: [p[i]!, p[i + 2]!], construction: true };
          return id;
        });
        add.constraints.push(`midpoint(${q(center)}, ${q(diagonals[0]!)})`);
      }
      return lines;
    });
  };
  const writeCircle = (center: Snap, rim: Snap) => {
    const r = Math.hypot(rim.at[0] - center.at[0], rim.at[1] - center.at[1]);
    if (r < 1e-9) return;
    draw((ids, add) => {
      const c = place(center, ids, add);
      const id = freshId(ids, "circle");
      add.curves[id] = { kind: "circle", points: [c], radius: r };
      if (rim.point && rim.point !== c) add.constraints.push(`on(${q(rim.point)}, ${q(id)})`);
      return id;
    });
  };
  /** A three-point arc's centre and ends, counterclockwise: from `a` to `b` through `c`. */
  const threePoint = (a: P2, b: P2, c: P2) => {
    const center = circleThrough(a, b, c);
    if (!center) return undefined;
    const angle = (p: P2) => Math.atan2(p[1] - center[1], p[0] - center[0]);
    const turn = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const ccw = turn(angle(c) - angle(a)) < turn(angle(b) - angle(a));
    return { center, ccw };
  };
  const writeArc = (a: Snap, b: Snap, through: P2) => {
    const arc = threePoint(a.at, b.at, through);
    if (!arc) return;
    draw((ids, add) => {
      const [from, to] = [place(a, ids, add), place(b, ids, add)];
      if (from === to) return undefined;
      const center = freshId(ids, "p");
      add.points[center] = arc.center;
      const id = freshId(ids, "arc");
      add.curves[id] = { kind: "arc", points: arc.ccw ? [center, from, to] : [center, to, from] };
      return id;
    });
  };
  /** A centre arc's end at the pointer: on its circle, where the pointer's angle is. */
  const centerArcEnd = (center: P2, start: P2, p: P2): P2 => {
    const r = Math.hypot(start[0] - center[0], start[1] - center[1]);
    const t = Math.atan2(p[1] - center[1], p[0] - center[0]);
    return [center[0] + r * Math.cos(t), center[1] + r * Math.sin(t)];
  };
  const writeCenterArc = (center: Snap, start: Snap, end: Snap) => {
    if (Math.abs(sweep) < 1e-6) return;
    draw((ids, add) => {
      const [c, from, to] = [place(center, ids, add), place(start, ids, add), place(end, ids, add)];
      if (from === to || c === from) return undefined;
      const id = freshId(ids, "arc");
      add.curves[id] = { kind: "arc", points: sweep > 0 ? [c, from, to] : [c, to, from] };
      return id;
    });
  };
  /** The curve a tangent arc goes on from at point `point`: a line or arc ending there. */
  const curveEndingAt = (point: string): string | undefined => {
    const v = view();
    return v ? Object.keys(v.d.curves).find((id) => !!runningOut(v.d, id, v.at, point)) : undefined;
  };

  // ---------- constraining ----------

  /** Writes the constraint the picks make, seated; a coincidence of points merges them, a concentricity their centres. */
  const constrain = (t: ConstrainTool, items: DrawingItem[]) => {
    const v = view();
    if (!v) return;
    const ids = items.map((i) => (i.kind === "constraint" ? "" : i.id));
    const kinds = items.map(kindOf);
    const merge = (keep: string, drop: string) => {
      // The fixed one stays where it is, else the first picked.
      const [k, d] = !movable(keep) || movable(drop) ? [keep, drop] : [drop, keep];
      write((code, _, analysis) => ({ edits: mergeEdits(code, analysis, k, d) }));
    };
    if (t === "coincident" && kinds[0] === "point" && kinds[1] === "point") return merge(ids[0]!, ids[1]!);
    if (t === "concentric") return merge(v.d.curves[ids[0]!]!.points[0], v.d.curves[ids[1]!]!.points[0]);
    if (t === "fix") {
      const existing = mode.code()?.constraints?.findIndex((c) => c.key === `fix(${q(ids[0]!)})`) ?? -1;
      if (existing >= 0) return write((code) => ({ edits: deleteEdits(code, { kind: "constraint", index: existing }) }));
    }
    let c: DrawingConstraint;
    if (t === "coincident") c = { kind: "on", refs: kinds[0] === "point" ? ids : [ids[1]!, ids[0]!] };
    else if (t === "midpoint") c = { kind: "midpoint", refs: kinds[0] === "point" ? ids : [ids[1]!, ids[0]!] };
    else if (t === "horizontalVertical") {
      const [a, b] = (kinds[0] === "line" ? v.d.curves[ids[0]!]!.points : ids).map((p) => v.at.points[p]!);
      c = { kind: Math.abs(b![0] - a![0]) >= Math.abs(b![1] - a![1]) ? "horizontal" : "vertical", refs: ids };
    } else c = { kind: t, refs: ids };
    const seated = seat(v.d, v.at, c, movable);
    write((code, _, __, source) => ({ add: { constraints: [`${c.kind}(${c.refs.map(q).join(", ")})`] }, edits: positionEdits(code, source, seated.points, seated.radii) }));
  };

  /** Writes what Fix or Horizontal/Vertical, which take one pick, make of each of `items`, a chain's curves, as one change. Fix goes where all are fixed. */
  const constrainEach = (t: "fix" | "horizontalVertical", items: DrawingItem[]) => {
    const v = view();
    if (!v) return;
    const existing = mode.code()?.constraints ?? [];
    const where = (key: string) => existing.findIndex((c) => c.key === key);
    // A projected curve is fixed already.
    const ids = items.map(idOf).filter((id) => !v.d.curves[id]?.projected);
    if (t === "fix") {
      const keys = ids.map((id) => `fix(${q(id)})`);
      const present = keys.map(where);
      if (present.every((i) => i >= 0)) return void write((code) => ({ edits: changeEdits(code, "", { remove: { constraints: present } }) ?? [] }));
      return void write(() => ({ add: { constraints: keys.filter((_, i) => present[i]! < 0) } }));
    }
    // Each line that has neither, made horizontal or vertical by how it runs, seated from where the lines before it were put.
    let at = v.at;
    const points: Record<string, P2> = {};
    const constraints: string[] = [];
    for (const id of ids) {
      const curve = v.d.curves[id];
      if (curve?.kind !== "line" || where(`horizontal(${q(id)})`) >= 0 || where(`vertical(${q(id)})`) >= 0) continue;
      const [a, b] = curve.points.map((p) => at.points[p]!);
      const kind = Math.abs(b![0] - a![0]) >= Math.abs(b![1] - a![1]) ? "horizontal" : "vertical";
      const seated = seat(v.d, at, { kind, refs: [id] }, movable);
      Object.assign(points, seated.points);
      at = { points: { ...at.points, ...seated.points }, radii: at.radii };
      constraints.push(`${kind}(${q(id)})`);
    }
    if (constraints.length) write((code, _, __, source) => ({ add: { constraints }, edits: positionEdits(code, source, points, {}) }));
  };

  // ---------- dimensioning ----------

  /** The dimension of the picks with its label at `label`, without its value; undefined until they make one. */
  const dimensionFor = (items: DrawingItem[], label: P2): DrawingConstraint | undefined => {
    const v = view();
    if (!v) return undefined;
    const kinds = items.map(kindOf);
    const ids = items.map((i) => (i.kind === "constraint" ? "" : i.id));
    /** Between two points: across, along or up, by where the label goes, as Fusion's. */
    const between = (a: string, b: string): DrawingConstraint => {
      const [p, r] = [v.at.points[a]!, v.at.points[b]!];
      const inX = label[0] >= Math.min(p[0], r[0]) && label[0] <= Math.max(p[0], r[0]);
      const inY = label[1] >= Math.min(p[1], r[1]) && label[1] <= Math.max(p[1], r[1]);
      const kind = inX && !inY ? "horizontalDistance" : inY && !inX ? "verticalDistance" : "distance";
      return { kind, refs: [a, b], at: label };
    };
    if (items.length === 1) {
      if (kinds[0] === "line") return between(...(v.d.curves[ids[0]!]!.points as [string, string]));
      if (kinds[0] === "circle") return { kind: "diameter", refs: ids, at: label };
      if (kinds[0] === "arc") return { kind: "radius", refs: ids, at: label };
      return undefined;
    }
    if (items.length !== 2) return undefined;
    if (kinds[0] === "point" && kinds[1] === "point") return between(ids[0]!, ids[1]!);
    if (kinds.includes("point") && kinds.includes("line")) return { kind: "distance", refs: ids, at: label };
    if (kinds[0] === "line" && kinds[1] === "line") {
      const dir = (id: string) => {
        const [a, b] = v.d.curves[id]!.points.map((p) => v.at.points[p]!);
        return [b![0] - a![0], b![1] - a![1]] as P2;
      };
      const [u, w] = [dir(ids[0]!), dir(ids[1]!)];
      const parallel = Math.abs(u[0] * w[1] - u[1] * w[0]) <= 1e-9 * Math.hypot(...u) * Math.hypot(...w);
      return { kind: parallel ? "distance" : "angle", refs: ids, at: label };
    }
    return undefined;
  };
  const canPick = (items: DrawingItem[], next: DrawingItem) => {
    const kinds = [...items, next].map(kindOf);
    if (items.some((i) => i.kind !== "constraint" && next.kind !== "constraint" && i.id === next.id)) return false;
    if (kinds.length === 1) return true;
    if (kinds.length !== 2 || round(kinds[0])) return false;
    return (kinds[0] === "point" && (kinds[1] === "point" || kinds[1] === "line")) || (kinds[0] === "line" && (kinds[1] === "point" || kinds[1] === "line"));
  };
  /** Selects dimension `index`, whose value is then in the palette to type. */
  const typeValue = (index: number) => {
    mode.select({ kind: "constraint", index });
    mode.focusValue();
  };
  const writeDimension = (c: DrawingConstraint) => {
    const v = view();
    if (!v) return;
    const value = measure(v.d, c, v.at);
    if (!Number.isFinite(value)) return;
    // Of projected geometry alone, there is nothing to drive: driven, which only measures it.
    const fixed = projectedPoints(v.d);
    const driven = c.refs.every((r) => fixed.has(r) || v.d.curves[r]?.projected);
    let index = -1;
    const ok = write((code) => {
      index = code.constraints?.length ?? 0;
      return { add: { constraints: [`${c.kind}(${c.refs.map(q).join(", ")}${driven ? "" : `, ${printNumber(value)}`}, { at: ${printPoint(c.at!)} })`] } };
    });
    if (ok && !driven) typeValue(index);
    else if (ok) mode.select({ kind: "constraint", index });
  };

  // ---------- modifying ----------

  const isModify = (t: Tool | undefined): t is ModifyTool | "mirror" => t === "mirror" || MODIFY_TOOLS.includes(t as ModifyTool);
  const idOf = (item: DrawingItem) => (item.kind === "constraint" ? "" : item.id);
  /** Whether a modify tool takes `item` next, with `items` picked. */
  const takes = (t: ModifyTool | "mirror", items: DrawingItem[], item: DrawingItem): boolean => {
    const v = view();
    const kind = kindOf(item);
    // The modify tools take lines, arcs and circles, and Offset what a chain is made of.
    if (!v || !kind || kind === "curve") return false;
    const first = items[0] && idOf(items[0]);
    const projected = item.kind === "curve" && !!v.d.curves[item.id]?.projected;
    if (t === "trim") return item.kind === "curve" && !projected;
    if (t === "extend") return (kind === "line" || kind === "arc") && !projected;
    if (t === "offset") return item.kind === "curve" && !first;
    if (t === "mirror") return first ? item.kind !== "constraint" && item.id !== first : kind === "line";
    if (item.kind === "point") return !first && !!cornerAt(v.d, item.id);
    return (kind === "line" || kind === "arc") && !projected && (!first || (item.kind === "curve" && cornerOf(v.d, first, item.id) !== undefined));
  };
  /** What a modify tool would do with `item` under the pointer, or with what is picked. */
  const planFor = (t: ModifyTool | "mirror", items: DrawingItem[], item: DrawingItem | undefined, at: P2): Planned | { whole: string; gone: P2[][] } | undefined => {
    const v = view();
    if (!v) return undefined;
    const first = items[0] && idOf(items[0]);
    if (t === "offset") return first ? offsetChain(v.d, v.at, first, at) : undefined;
    if (!item || item.kind === "constraint") return undefined;
    if (t === "trim") return trim(v.d, v.at, item.id, at);
    if (t === "extend") return extend(v.d, v.at, item.id, at);
    if (t === "mirror") return first ? mirrorItem(v.d, v.at, first, item) : undefined;
    const corner = item.kind === "point" ? cornerAt(v.d, item.id) : first ? [first, item.id] : undefined;
    return corner ? fillet(v.d, v.at, corner[0]!, corner[1]!, filletRadius(v.d, v.at, corner[0]!, corner[1]!)) : undefined;
  };
  /** Does what a click of a modify tool means. */
  const act = (t: ModifyTool | "mirror", p: ToolPointer) => {
    const items = picked();
    const item = hovered();
    setWhy(undefined);
    // The first picks: Offset's curve, Mirror's line, a Fillet's first curve.
    if (item && !items.length && (t === "offset" || t === "mirror" || (t === "fillet" && item.kind === "curve"))) return void setPicked([item]);
    if (t !== "offset" && !item) return;
    // Until the build of the last change, what is shown isn't what is written; a drawing that doesn't build says why nothing happens.
    if (!current()) return void (mode.shown()?.failed ? setWhy("the sketch doesn't build; mend it first") : undefined);
    const plan = planFor(t, items, item, p.at);
    if (!plan) return;
    if (typeof plan === "string") return void setWhy(plan);
    if ("whole" in plan) return void write((code) => ({ edits: deleteEdits(code, { kind: "curve", id: plan.whole }) }));
    /** Where the dimension it adds is written, whose value is typed next. */
    let index = -1;
    const ok = modify((code) => {
      const added = plan.change.add?.constraints ?? [];
      const dimension = added.findIndex((c) => c.startsWith(t === "fillet" ? "radius(" : "offset("));
      if (dimension >= 0) index = (code.constraints?.length ?? 0) - new Set(plan.change.remove?.constraints).size + dimension;
      return plan.change;
    });
    if (!ok) return;
    if (t !== "mirror") setPicked([]);
    if ((t === "fillet" || t === "offset") && index >= 0) typeValue(index);
  };

  // ---------- the pointer ----------

  const constrainTool = () => (tool() && CONSTRAIN_TOOLS.includes(tool() as ConstrainTool) ? (tool() as ConstrainTool) : undefined);
  /** The item a constraining, dimensioning or modifying tool would take under the pointer. */
  const hovered = (): DrawingItem | undefined => {
    const p = pointer();
    const v = view();
    const t = tool();
    if (!p || !v || !t || t === "project" || DRAW_TOOLS.includes(t as DrawTool)) return undefined;
    const items = picked();
    const accept = (item: DrawingItem) => {
      if (isModify(t)) return takes(t, items, item);
      if (!kindOf(item)) return false;
      if (t === "dimension") return kindOf(item) !== "curve" && canPick(items, item);
      return !items.some((i) => i.kind !== "constraint" && item.kind !== "constraint" && i.id === item.id) && RULES[t as ConstrainTool].accepts(items.map(kindOf) as Kind[], kindOf(item)!);
    };
    return itemNear(v.d, v.at, p.at, p.tol, accept);
  };

  const click = (p: ToolPointer) => {
    const t = tool();
    const v = view();
    if (!t || !v || t === "project") return;
    if (isModify(t)) return act(t, p);
    const cs = clicks();
    if (t === "line") {
      if (!chain() && !cs.length) return setClicks([resolve(p).snap]);
      return writeLine(lineEnd(p));
    }
    if (t === "point") {
      const { snap } = resolve(p);
      if (!snap.point) draw((ids, add) => place(snap, ids, add));
      return;
    }
    if (t === "rectangle" || t === "centerRectangle") {
      if (!cs.length) return setClicks([resolve(p).snap]);
      writeRectangle(cs[0]!, resolve(p).snap, t === "centerRectangle");
      return setClicks([]);
    }
    if (t === "circle") {
      if (!cs.length) return setClicks([resolve(p).snap]);
      writeCircle(cs[0]!, resolve(p, undefined, new Set()).snap);
      return setClicks([]);
    }
    if (t === "arc") {
      if (cs.length < 2) return setClicks([...cs, resolve(p, cs[0] ? { at: cs[0].at } : undefined).snap]);
      writeArc(cs[0]!, cs[1]!, p.at);
      return setClicks([]);
    }
    if (t === "centerArc") {
      if (cs.length < 1) return setClicks([resolve(p).snap]);
      if (cs.length < 2) {
        sweep = 0;
        lastAngle = undefined;
        return setClicks([...cs, resolve(p).snap]);
      }
      const end = resolve(p).snap;
      writeCenterArc(cs[0]!, cs[1]!, end.point ? end : { at: centerArcEnd(cs[0]!.at, cs[1]!.at, p.at) });
      return setClicks([]);
    }
    if (t === "tangentArc") {
      if (!cs.length) {
        const { snap } = resolve(p);
        if (snap.point && curveEndingAt(snap.point)) setClicks([snap]);
        return;
      }
      const from = cs[0]!;
      writeTangentArc({ point: from.point!, at: from.at }, curveEndingAt(from.point!)!, resolve(p).snap);
      return setClicks([]);
    }
    /** A click that picks nothing selects the dimension it is on, else clears the selection, as a click on the view does without a tool. */
    const elsewhere = () => mode.select(p.dimension === undefined ? undefined : { kind: "constraint", index: p.dimension });
    if (t === "dimension") {
      const item = hovered();
      const items = picked();
      if (!items.length && !item) return elsewhere();
      if (item && canPick(items, item)) {
        const next = [...items, item];
        return setPicked(next);
      }
      const c = dimensionFor(items, p.at);
      if (!c) return;
      writeDimension(c);
      return setPicked([]);
    }
    const ct = constrainTool()!;
    const item = hovered();
    if (!item) return picked().length ? undefined : elsewhere();
    const next = [...picked(), item];
    if (!RULES[ct].complete(next.map(kindOf) as Kind[])) return setPicked(next);
    setPicked([]);
    constrain(ct, next);
  };

  /** What the picks mark: Offset's first, with the chain it copies. */
  const marked = (): DrawingItem[] => {
    const items = picked();
    const v = view();
    const first = items[0];
    if (tool() !== "offset" || first?.kind !== "curve" || !v?.d.curves[first.id]) return items;
    try {
      return chainThrough(v.d, v.at, first.id).links.map((l): DrawingItem => ({ kind: "curve", id: l.id }));
    } catch {
      return items;
    }
  };

  /** What the tool would make, dashed while it draws construction curves. */
  const preview = (): Preview | undefined => {
    const out = toolPreview();
    if (!out || !drawConstruction()) return out;
    return { ...out, curves: out.curves.map((c, i) => (i < out.written ? c : { ...c, construction: true })) };
  };
  /** The preview, and how many of its curves, the first, are written already. */
  const toolPreview = (): (Preview & { written: number }) | undefined => {
    const t = tool();
    const p = pointer();
    const v = view();
    if (!t || !v) return undefined;
    const p0 = pending();
    const out: Preview & { written: number } = {
      curves: Object.keys(p0.curves).flatMap((id) => {
        try {
          const pts = curvePoints(v.d, id, v.at);
          return pts ? [{ points: pts, ...(v.d.curves[id]!.construction ? { construction: true } : {}) }] : [];
        } catch {
          return [];
        }
      }),
      points: Object.values(p0.points),
      cursor: undefined,
      picked: marked(),
      dimension: undefined,
      written: 0,
    };
    out.written = out.curves.length;
    if (!p) return out;
    if (isModify(t)) {
      const plan = planFor(t, picked(), hovered(), p.at);
      if (plan && typeof plan !== "string") {
        out.curves.push(...plan.gone.map((points) => ({ points, gone: true })), ...("made" in plan ? plan.made.map((points) => ({ points })) : []));
        // What a modify tool previews is the geometry as it would be written, not a curve drawn.
        out.written = out.curves.length;
      }
      return out;
    }
    const cs = clicks();
    const cursor = (r: { snap: Snap; alignment?: Alignment }) => ({ at: r.snap.at, glyphs: [...snapGlyphs(r.snap), ...(r.alignment ? [SNAP_GLYPHS[r.alignment]] : [])] });
    const arcPoints = (center: P2, from: P2, to: P2): P2[] => curvePoints({ points: { c: center, a: from, b: to }, curves: { x: { kind: "arc", points: ["c", "a", "b"] } }, constraints: [] }, "x", { points: { c: center, a: from, b: to }, radii: {} }) ?? [];
    if (t === "line") {
      const c = chain();
      const pr = press();
      const start = c?.at ?? cs[0]?.at;
      if (pr?.fromEnd && c?.previous) {
        const r = resolve(p);
        const out2 = runningOut(v.d, c.previous, v.at, c.point);
        const arc = out2 && tangentArc(c.at, out2.towards, r.snap.at);
        if (arc) out.curves.push({ points: arc.ccw ? arcPoints(arc.center, c.at, r.snap.at) : arcPoints(arc.center, r.snap.at, c.at) });
        out.cursor = { at: r.snap.at, glyphs: [...snapGlyphs(r.snap), SNAP_GLYPHS.tangent] };
        return out;
      }
      const r = start ? lineEnd(p) : resolve(p);
      if (start) out.curves.push({ points: [start, r.snap.at] });
      out.cursor = cursor(r);
      return out;
    }
    if (t === "rectangle" || t === "centerRectangle") {
      const r = resolve(p);
      if (cs[0]) {
        const k = rectangleCorners(cs[0].at, r.snap.at, t === "centerRectangle");
        out.curves.push({ points: [...k, k[0]] });
        if (t === "centerRectangle") out.curves.push({ points: [k[0], k[2]], construction: true }, { points: [k[1], k[3]], construction: true });
      }
      out.cursor = cursor(r);
      return out;
    }
    if (t === "circle") {
      const r = resolve(p);
      if (cs[0]) {
        const radius = Math.hypot(r.snap.at[0] - cs[0].at[0], r.snap.at[1] - cs[0].at[1]);
        out.curves.push({ points: Array.from({ length: 97 }, (_, i): P2 => [cs[0]!.at[0] + radius * Math.cos((i * Math.PI) / 48), cs[0]!.at[1] + radius * Math.sin((i * Math.PI) / 48)]) });
      }
      out.cursor = cursor(r);
      return out;
    }
    if (t === "arc") {
      if (cs.length === 2) {
        const arc = threePoint(cs[0]!.at, cs[1]!.at, p.at);
        out.curves.push({ points: arc ? (arc.ccw ? arcPoints(arc.center, cs[0]!.at, cs[1]!.at) : arcPoints(arc.center, cs[1]!.at, cs[0]!.at)) : [cs[0]!.at, cs[1]!.at] });
        out.cursor = { at: p.at, glyphs: [] };
        return out;
      }
      const r = resolve(p, cs[0] ? { at: cs[0].at } : undefined);
      if (cs[0]) out.curves.push({ points: [cs[0].at, r.snap.at], construction: true });
      out.cursor = cursor(r);
      return out;
    }
    if (t === "centerArc") {
      const r = resolve(p);
      if (cs.length === 1) out.curves.push({ points: [cs[0]!.at, r.snap.at], construction: true });
      if (cs.length === 2) {
        const end = r.snap.point ? r.snap.at : centerArcEnd(cs[0]!.at, cs[1]!.at, p.at);
        out.curves.push({ points: sweep >= 0 ? arcPoints(cs[0]!.at, cs[1]!.at, end) : arcPoints(cs[0]!.at, end, cs[1]!.at) });
      }
      out.cursor = cursor(r);
      return out;
    }
    if (t === "tangentArc") {
      const r = resolve(p);
      const from = cs[0];
      const previous = from?.point && curveEndingAt(from.point);
      const o2 = previous ? runningOut(v.d, previous, v.at, from.point!) : undefined;
      const arc = from && o2 && tangentArc(from.at, o2.towards, r.snap.at);
      if (arc) out.curves.push({ points: arc.ccw ? arcPoints(arc.center, from.at, r.snap.at) : arcPoints(arc.center, r.snap.at, from.at) });
      out.cursor = cursor(r);
      return out;
    }
    if (t === "point") {
      out.cursor = cursor(resolve(p));
      return out;
    }
    if (t === "dimension" && !hovered()) {
      const c = dimensionFor(picked(), p.at);
      if (c) {
        const d: Drawing = { ...v.d, constraints: [...v.d.constraints, c] };
        let value: number | undefined;
        try {
          value = measure(v.d, c, v.at);
        } catch {
          value = undefined;
        }
        out.dimension = dimensionOf(d, d.constraints.length - 1, v.at, value, false, standoffOf(v.d, v.at));
      }
    }
    return out;
  };

  const status = (): string | undefined => {
    const t = tool();
    if (!t) return undefined;
    const label = TOOL_LABELS[t];
    const cs = clicks();
    if (t === "line") return `${label}: ${chain() || cs.length ? "next point, or drag from the end for an arc" : "click the start"}`;
    if (t === "rectangle") return `${label}: ${cs.length ? "click the opposite corner" : "click a corner"}`;
    if (t === "centerRectangle") return `${label}: ${cs.length ? "click a corner" : "click the centre"}`;
    if (t === "circle") return `${label}: ${cs.length ? "click a point on the circle" : "click the centre"}`;
    if (t === "arc") return `${label}: ${["click the start", "click the end", "click a point on the arc"][cs.length]}`;
    if (t === "centerArc") return `${label}: ${["click the centre", "click the start", "click the end"][cs.length]}`;
    if (t === "tangentArc") return `${label}: ${cs.length ? "click the end" : "click the end of a line or arc"}`;
    if (t === "point") return `${label}: click to place`;
    if (t === "dimension") return `${label}: ${picked().length && dimensionFor(picked(), pointer()?.at ?? [0, 0]) ? "click to place the label" : "pick a point, line, circle or arc"}`;
    if (why()) return `${label}: ${why()}`;
    if (t === "project") return `${label}: click an edge or a face of the model`;
    if (t === "trim") return `${label}: click the stretch to take out`;
    if (t === "extend") return `${label}: click near the end to extend`;
    if (t === "fillet") return `${label}: ${picked().length ? "pick the other curve of the corner" : "click a corner"}`;
    if (t === "offset") return `${label}: ${picked().length ? "click where the offset passes" : "pick a curve"}`;
    if (t === "mirror") return `${label}: ${picked().length ? "click curves or points to mirror" : "pick the mirror line"}`;
    return `${label}: pick ${RULES[t].wants}`;
  };

  return {
    tool,
    setTool,
    preview,
    hovered,
    status,
    move(p) {
      const before = hovered();
      setPointer(p);
      // What couldn't be done there is said no more once the pointer is elsewhere.
      const after = hovered();
      if (why() && before && (after?.kind !== before.kind || (after.kind !== "constraint" && before.kind !== "constraint" && after.id !== before.id))) setWhy(undefined);
      // A centre arc's sweep follows the pointer round, so that it goes the way the pointer went.
      const cs = clicks();
      if (tool() === "centerArc" && cs.length === 2) {
        const c = cs[0]!.at;
        const t = Math.atan2(p.at[1] - c[1], p.at[0] - c[0]);
        const start = Math.atan2(cs[1]!.at[1] - c[1], cs[1]!.at[0] - c[0]);
        let delta = t - (lastAngle ?? start);
        while (delta > Math.PI) delta -= 2 * Math.PI;
        while (delta < -Math.PI) delta += 2 * Math.PI;
        sweep += delta;
        lastAngle = t;
      }
    },
    down(p) {
      setPointer(p);
      const c = chain();
      setPress({ at: p.at, fromEnd: tool() === "line" && !!c && Math.hypot(p.at[0] - c.at[0], p.at[1] - c.at[1]) <= p.tol });
    },
    up(p, dragged) {
      setPointer(p);
      const pr = press();
      setPress(undefined);
      if (!dragged) return click(p);
      // A drag from the line's end draws a tangent arc, and the chain goes on from it.
      const c = chain();
      if (tool() !== "line" || !pr?.fromEnd || !c?.previous) return;
      const made = writeTangentArc({ point: c.point, at: c.at }, c.previous, resolve(p).snap);
      if (made) setChain({ ...c, point: made.to, at: resolve(p).snap.at, previous: made.id });
    },
    escape() {
      if (!tool() && !mode.selected()) return false;
      batch(() => {
        setTool(undefined);
        mode.select(undefined);
      });
      return true;
    },
    project(body, refs) {
      setWhy(undefined);
      write((code, ids, _, source) => {
        // An edge projected already isn't again.
        const written = [...code.curves.values()].map((c) => (c.call ? source.slice(c.call.start, c.call.end).replace(/\s+/g, "") : ""));
        const curves = Object.fromEntries(
          refs.flatMap((ref) => {
            const projected = `project(${body}, ${ref})`;
            const same = projected.replace(/\s+/g, "").slice(0, -1);
            return written.some((w) => w.startsWith(same)) ? [] : [[freshId(ids, "edge"), `${projected.slice(0, -1)}${drawConstruction() ? ", { construction: true }" : ""})`]];
          }),
        );
        return Object.keys(curves).length ? { add: { curves } } : undefined;
      });
    },
    refuse: (message) => void setWhy(message),
    deleteSelected() {
      const s = mode.selected();
      if (!s) return false;
      const v = view();
      const code = mode.code();
      // A chain goes in one change; its projected curves, as built, without what is drawn on them.
      const chain = mode.chain();
      if (chain.length && code) {
        const built = chain.some((id) => code.projections.has(id)) && v && current() && chain.every((id) => v.d.curves[id]);
        const ok = built ? modify((c) => removeCurves(v.d, v.at, c, chain)) : write((c) => ({ edits: deleteEdits(c, chain.map((id): DrawingItem => ({ kind: "curve", id }))) }));
        if (ok) mode.select(undefined);
        return ok;
      }
      // A projection that the build made goes without what is drawn on it; one that is broken with it.
      const projection = s.kind === "curve" ? (code?.projections.has(s.id) ? s.id : undefined) : s.kind === "point" && code ? projectionOf(code, s.id) : undefined;
      const ok = projection !== undefined && v?.d.curves[projection] && current() ? modify(() => detach(v.d, v.at, projection)) : write((c) => ({ edits: deleteEdits(c, s) }));
      if (ok) mode.select(undefined);
      return ok;
    },
    construction() {
      const s = mode.selected();
      if (!s) return drawConstruction();
      return s.kind === "curve" ? !!view()?.d.curves[s.id]?.construction : undefined;
    },
    toggleConstruction() {
      const s = mode.selected();
      if (s?.kind === "curve") {
        // A chain's curves all become what the one selected isn't.
        const now = !!view()?.d.curves[s.id]?.construction;
        return write((code) => ({ edits: mode.curves().flatMap((id) => (!!view()?.d.curves[id]?.construction === now ? constructionEdits(code, id) : [])) }));
      }
      if (s) return false;
      setDrawConstruction(!drawConstruction());
      return true;
    },
  };
}
