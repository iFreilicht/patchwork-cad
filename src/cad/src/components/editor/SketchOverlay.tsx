/**
 * The sketch mode's drawing over the 3D view (research/28, "The sketch mode"): a drawing's curves,
 * points, constraint glyphs and dimensions on its plane, projected for the camera as it moves.
 * Fully constrained geometry is drawn in the foreground colour, underconstrained in the accent,
 * construction dashed, conflicting red; free points hollow. Hovering, clicking and dragging what is
 * drawn is reported in the plane's coordinates.
 */
import { createMemo, createSignal, Index, onCleanup, Show } from "solid-js";
import type { Positions } from "@patchwork-cad/features/drawing";
import type { ShownDrawing } from "../../kernel/protocol.ts";
import { itemKey, type DrawingItem } from "../../model/drawing.ts";
import type { ViewerApi } from "../Viewer.tsx";
import { curvePoints, dimensionOf, glyphsOf, inPlane, isPlace, onPlane, standoffOf, type P2 } from "./sketchGeometry.ts";

export interface SketchOverlayProps {
  api: ViewerApi;
  shown: ShownDrawing;
  /** Where the points are now: as solved, or as a drag puts them. */
  positions: Positions;
  /** Whether a dimension's value is an expression rather than a number, which its label marks. */
  expression(index: number): boolean;
  selected: DrawingItem | undefined;
  hovered: DrawingItem | undefined;
  onHover(item: DrawingItem | undefined): void;
  onSelect(item: DrawingItem): void;
  /** A drag of a point, a curve or a dimension's label, where it started and where it is, on the plane; `done` when released. */
  onDrag(item: DrawingItem, from: P2, to: P2, done: boolean): void;
  /** A drag that ends without its release: Escape, a cancelled pointer, or the drawing gone from the view. */
  onCancel(): void;
  /** How long drags' solves took, for tests and measurements. */
  solveMs?: number[];
}

/** How far the pointer moves before a press is a drag, in CSS pixels. */
const SLOP = 3;

export function SketchOverlay(props: SketchOverlayProps) {
  // Redrawn as the camera moves.
  const [camera, setCamera] = createSignal(0);
  onCleanup(props.api.onCamera(() => setCamera((n) => n + 1)));
  const d = () => props.shown.drawing;
  const frame = () => props.shown.frame;
  /** Where a point of the plane is on the screen; nowhere for one that isn't a point, e.g. of a curve on a point the drawing hasn't. */
  const screen = (p: readonly number[] | undefined) => {
    camera();
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return undefined;
    return props.api.project(onPlane(frame(), [p[0]!, p[1]!]));
  };
  const path = (points: P2[], closed = false) => {
    const s = points.map(screen);
    if (s.some((p) => !p)) return "";
    return s.map((p, i) => `${i ? "L" : "M"}${p!.x.toFixed(1)} ${p!.y.toFixed(1)}`).join(" ") + (closed ? " Z" : "");
  };
  const statuses = () => props.shown.solution?.constraints;
  /** What conflicting constraints constrain: their points and curves, and the curves on those points. */
  const conflicting = createMemo(() => {
    const out = new Set<string>();
    statuses()?.forEach((s, i) => {
      if (s.status !== "conflicting") return;
      for (const r of d().constraints[i]?.refs ?? []) for (const x of [r, ...(d().curves[r]?.points ?? [])]) out.add(x);
    });
    for (const [id, c] of Object.entries(d().curves)) if (c.points.some((p) => out.has(p))) out.add(id);
    return out;
  });
  const free = createMemo(() => new Set([...props.shown.free.points, ...props.shown.free.curves]));
  const solved = () => !!props.shown.solution && !props.shown.failed;
  /** What a hovered or selected constraint constrains, highlighted with it. */
  const related = createMemo(() => {
    const out = new Set<string>();
    for (const item of [props.hovered, props.selected]) if (item?.kind === "constraint") for (const r of d().constraints[item.index]?.refs ?? []) out.add(r);
    return out;
  });
  const state = (id: string) => (conflicting().has(id) ? "conflicting" : !solved() || free().has(id) ? "free" : "fixed");
  const is = (item: DrawingItem, which: DrawingItem | undefined) => !!which && itemKey(which) === itemKey(item);

  // ---------- pointer ----------

  let press: { item: DrawingItem; x: number; y: number; from: P2; draggable: boolean; dragging: boolean; target: Element; pointer: number } | undefined;
  const planeAt = (e: PointerEvent): P2 | undefined => {
    const p = props.api.planePoint(e.clientX, e.clientY, frame().origin, frame().normal);
    return p ? inPlane(frame(), p) : undefined;
  };
  const down = (item: DrawingItem, draggable: boolean) => (e: PointerEvent) => {
    if (e.button !== 0) return;
    // The view doesn't orbit or select what is under the sketch.
    e.stopPropagation();
    e.preventDefault();
    const from = planeAt(e);
    if (!from) return;
    const target = e.currentTarget as Element;
    press = { item, x: e.clientX, y: e.clientY, from, draggable, dragging: false, target, pointer: e.pointerId };
    // Followed on the window: what is drawn moves with the drag, and the pointer may leave it.
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("keydown", escape, true);
  };
  const move = (e: PointerEvent) => {
    if (!press?.draggable || e.pointerId !== press.pointer) return;
    if (!press.dragging && Math.hypot(e.clientX - press.x, e.clientY - press.y) < SLOP) return;
    press.dragging = true;
    const to = planeAt(e);
    if (to) props.onDrag(press.item, press.from, to, false);
  };
  const stop = () => {
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", cancel, true);
    window.removeEventListener("keydown", escape, true);
  };
  /** Ends a press without its release: what a drag moved goes back, and nothing is written. */
  const cancel = () => {
    const p = press;
    press = undefined;
    stop();
    if (p?.dragging) props.onCancel();
  };
  const escape = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !press) return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  };
  onCleanup(cancel);
  const up = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointer) return;
    const p = press;
    press = undefined;
    stop();
    e.stopPropagation();
    if (!p.dragging) return props.onSelect(p.item);
    props.onDrag(p.item, p.from, planeAt(e) ?? p.from, true);
  };
  const handlers = (item: () => DrawingItem, draggable: boolean) => ({
    onPointerDown: (e: PointerEvent) => down(item(), draggable)(e),
    onPointerEnter: () => props.onHover(item()),
    onPointerLeave: () => props.onHover(undefined),
  });

  // ---------- what is drawn ----------

  const curves = createMemo(() =>
    Object.entries(d().curves).map(([id, c]) => {
      try {
        return { id, closed: c.kind === "circle", construction: !!c.construction, points: curvePoints(d(), id, props.positions) ?? [] };
      } catch {
        return { id, closed: false, construction: !!c.construction, points: [] as P2[] };
      }
    }),
  );
  const points = createMemo(() => Object.keys(d().points).flatMap((id) => (isPlace(props.positions.points[id]) ? [{ id, at: props.positions.points[id]! as readonly number[] }] : [])));
  const glyphs = createMemo(() => {
    try {
      return glyphsOf(d(), props.positions);
    } catch {
      return [];
    }
  });
  const standoff = createMemo(() => standoffOf(d(), props.positions));
  const dimensions = createMemo(() => d().constraints.flatMap((_, i) => {
    const value = statuses()?.[i]?.value;
    const shape = dimensionOf(d(), i, props.positions, value, props.expression(i), standoff());
    return shape ? [shape] : [];
  }));
  /** A glyph's place on the screen: beside its spot, out from it, stacked. */
  const glyphAt = (g: { at: P2; out: P2; stack: number; along?: [P2, P2] }) => {
    // A curve too short on the screen for its glyphs shows none, e.g. a drawing seen from far.
    if (g.along) {
      const [a, b] = g.along.map(screen);
      if (!a || !b || Math.hypot(a.x - b.x, a.y - b.y) < 40) return undefined;
    }
    const p = screen(g.at);
    const q = screen([g.at[0] + g.out[0], g.at[1] + g.out[1]]);
    if (!p || !q) return undefined;
    const l = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    const k = 16 + 18 * g.stack;
    return { x: p.x + ((q.x - p.x) / l) * k, y: p.y + ((q.y - p.y) / l) * k };
  };
  const arrow = (tip: P2, from: P2) => {
    const a = screen(tip);
    const b = screen(from);
    if (!a || !b) return "";
    const l = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const [ux, uy] = [(a.x - b.x) / l, (a.y - b.y) / l];
    // Pointing outwards from the line's middle, as a dimension's arrowheads do.
    const [bx, by] = [a.x - ux * 8, a.y - uy * 8];
    return `M${a.x.toFixed(1)} ${a.y.toFixed(1)} L${(bx - uy * 3).toFixed(1)} ${(by + ux * 3).toFixed(1)} L${(bx + uy * 3).toFixed(1)} ${(by - ux * 3).toFixed(1)} Z`;
  };

  return (
    <svg class="cad-sketch" data-sketch-dof={props.shown.solution?.dof ?? ""} data-solve-ms={(props.solveMs ?? []).map((ms) => ms.toFixed(2)).join(" ")}>
      <g class="cad-sketch__dimensions">
        <Index each={dimensions()}>
          {(dim) => {
            const item = (): DrawingItem => ({ kind: "constraint", index: dim().index });
            const label = () => screen(dim().label);
            return (
              <g class="cad-sketch__dimension" classList={{ "cad-sketch__dimension--driven": dim().driven, "cad-sketch__dimension--selected": is(item(), props.selected), "cad-sketch__dimension--hovered": is(item(), props.hovered), "cad-sketch__dimension--conflicting": statuses()?.[dim().index]?.status === "conflicting" }} data-item={itemKey(item())}>
                <Index each={dim().lines}>{(line) => <path class="cad-sketch__dimension-line" d={path(line())} />}</Index>
                <Index each={dim().arrows}>{(a) => <path class="cad-sketch__arrow" d={arrow(a()[0], a()[1])} />}</Index>
                <Show when={label()}>
                  {(at) => (
                    <g class="cad-sketch__label" transform={`translate(${at().x.toFixed(1)} ${at().y.toFixed(1)})`} {...handlers(item, true)}>
                      <rect x={-(dim().text.length * 3.6 + 5)} y={-9} width={dim().text.length * 7.2 + 10} height={18} rx={3} />
                      <text text-anchor="middle" dominant-baseline="central">
                        {dim().text}
                      </text>
                    </g>
                  )}
                </Show>
              </g>
            );
          }}
        </Index>
      </g>
      <g class="cad-sketch__curves">
        <Index each={curves()}>
          {(c) => {
            const item = (): DrawingItem => ({ kind: "curve", id: c().id });
            const d = () => path(c().points);
            return (
              <g class={`cad-sketch__curve cad-sketch__curve--${state(c().id)}`} classList={{ "cad-sketch__curve--construction": c().construction, "cad-sketch__curve--selected": is(item(), props.selected), "cad-sketch__curve--hovered": is(item(), props.hovered) || related().has(c().id) }} data-item={itemKey(item())}>
                <path class="cad-sketch__halo" d={d()} />
                <path class="cad-sketch__stroke" d={d()} />
                <path class="cad-sketch__hit" d={d()} {...handlers(item, true)} />
              </g>
            );
          }}
        </Index>
      </g>
      <g class="cad-sketch__glyphs">
        <Index each={glyphs()}>
          {(g) => {
            const item = (): DrawingItem => ({ kind: "constraint", index: g().index });
            return (
              <Show when={glyphAt(g())}>
                {(s) => (
                  <g class="cad-sketch__glyph" classList={{ "cad-sketch__glyph--selected": is(item(), props.selected), "cad-sketch__glyph--hovered": is(item(), props.hovered), "cad-sketch__glyph--conflicting": statuses()?.[g().index]?.status === "conflicting", "cad-sketch__glyph--redundant": statuses()?.[g().index]?.status === "redundant" }} data-item={itemKey(item())} transform={`translate(${s().x.toFixed(1)} ${s().y.toFixed(1)})`} {...handlers(item, false)}>
                    <rect x={-7.5} y={-7.5} width={15} height={15} rx={3} />
                    <text text-anchor="middle" dominant-baseline="central">
                      {g().symbol}
                    </text>
                  </g>
                )}
              </Show>
            );
          }}
        </Index>
      </g>
      <g class="cad-sketch__points">
        <Index each={points()}>
          {(p) => {
            const item = (): DrawingItem => ({ kind: "point", id: p().id });
            const at = () => screen(p().at);
            return (
              <Show when={at()}>
                {(s) => (
                  <g class={`cad-sketch__point cad-sketch__point--${state(p().id)}`} classList={{ "cad-sketch__point--selected": is(item(), props.selected), "cad-sketch__point--hovered": is(item(), props.hovered) || related().has(p().id) }} data-item={itemKey(item())} transform={`translate(${s().x.toFixed(1)} ${s().y.toFixed(1)})`} {...handlers(item, true)}>
                    <circle class="cad-sketch__point-hit" r={8} />
                    <circle class="cad-sketch__point-dot" r={3.5} />
                  </g>
                )}
              </Show>
            );
          }}
        </Index>
      </g>
    </svg>
  );
}
