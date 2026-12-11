/**
 * The sketch mode's drawing over the 3D view (research/28, "The sketch mode"): a drawing's curves,
 * points, constraint glyphs and dimensions on its plane, projected for the camera as it moves.
 * Fully constrained geometry is drawn in the foreground colour, underconstrained in the accent,
 * projected in its own, construction dashed, conflicting red; free points hollow. Hovering, clicking
 * and dragging what is drawn is reported in the plane's coordinates.
 */
import { createEffect, createMemo, createSignal, Index, on, onCleanup, Show } from "solid-js";
import { projectedPoints, type Positions } from "@patchwork-cad/features/drawing";
import type { ShownDrawing } from "../../kernel/protocol.ts";
import { itemKey, type DrawingItem } from "../../model/drawing.ts";
import type { ViewerApi } from "../Viewer.tsx";
import { curvePoints, dimensionOf, glyphsOf, inPlane, isPlace, onPlane, standoffOf, type DimensionShape, type P2 } from "./sketchGeometry.ts";
import type { Preview, ToolPointer } from "./sketchTools.ts";

export interface SketchOverlayProps {
  api: ViewerApi;
  hostPort?: HTMLElement | undefined;
  shown: ShownDrawing;
  /** Where the points are now: as solved, or as a drag puts them. */
  positions: Positions;
  /** Whether a dimension's value is an expression rather than a number, which its label marks. */
  expression(index: number): boolean;
  selected: DrawingItem | undefined;
  /** The curves of the selected chain, drawn selected with it. */
  chain?: readonly string[];
  hovered: DrawingItem | undefined;
  onHover(item: DrawingItem | undefined): void;
  onSelect(item: DrawingItem): void;
  /** A double click on a curve with no tool in use, which selects the chain it is in. */
  onSelectChain?(id: string): void;
  /** A double click on a dimension's label, which edits its value. */
  onEdit?(item: DrawingItem): void;
  /** A drag of a point, a curve or a dimension's label, where it started and where it is, on the plane; `done` when released. */
  onDrag(item: DrawingItem, from: P2, to: P2, done: boolean): void;
  /** A drag that ends without its release: Escape, a cancelled pointer, or the drawing gone from the view. */
  onCancel(): void;
  /** How long drags' solves took, for tests and measurements. */
  solveMs?: number[];
  /**
   * A tool in use (research/28, "Drawing and constraining"): presses on the view are its, not the
   * view's or the drawing's, and what it would make is drawn over the drawing.
   */
  tool?: { preview: Preview | undefined; onMove(p: ToolPointer): void; onDown(p: ToolPointer): void; onUp(p: ToolPointer, dragged: boolean): void } | undefined;
  /** Presses and hovers go through to the view, e.g. while the model's edges are picked to project. */
  passThrough?: boolean;
}

/** How far from the pointer counts as at it, for snapping and picking, in CSS pixels. */
const REACH = 8;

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
  const projected = createMemo(() => new Set([...projectedPoints(d()), ...Object.entries(d().curves).flatMap(([id, c]) => (c.projected ? [id] : []))]));
  const state = (id: string) => (conflicting().has(id) ? "conflicting" : projected().has(id) ? "projected" : !solved() || free().has(id) ? "free" : "fixed");
  const is = (item: DrawingItem, which: DrawingItem | undefined) => !!which && itemKey(which) === itemKey(item);
  /** Selected, in the selected chain, or picked by a tool. */
  const chosen = (item: DrawingItem) => is(item, props.selected) || (item.kind === "curve" && !!props.chain?.includes(item.id)) || !!props.tool?.preview?.picked.some((p) => is(item, p));

  // ---------- pointer ----------

  let press: { item: DrawingItem; x: number; y: number; from: P2; draggable: boolean; dragging: boolean; target: Element; pointer: number } | undefined;
  const planeAtXY = (x: number, y: number): P2 | undefined => {
    const p = props.api.planePoint(x, y, frame().origin, frame().normal);
    return p ? inPlane(frame(), p) : undefined;
  };
  const planeAt = (e: PointerEvent): P2 | undefined => planeAtXY(e.clientX, e.clientY);

  // ---------- a tool's pointer ----------

  let svg!: SVGSVGElement;
  /** The pointer on the plane, for a tool: where, how far REACH pixels go there, and whether Ctrl or ⌘ suppresses inference. */
  const toolPointer = (e: PointerEvent | MouseEvent): ToolPointer | undefined => {
    const at = planeAtXY(e.clientX, e.clientY);
    const beside = planeAtXY(e.clientX + REACH, e.clientY);
    return at && beside ? { at, tol: Math.hypot(beside[0] - at[0], beside[1] - at[1]), suppress: e.ctrlKey || e.metaKey } : undefined;
  };
  /** The dimension whose label `target` is in. */
  const dimensionAt = (target: EventTarget | null): number | undefined => {
    const key = target instanceof Element ? target.closest(".cad-sketch__label")?.closest("[data-item]")?.getAttribute("data-item") : undefined;
    const m = key ? /^constraint:(\d+)$/.exec(key) : undefined;
    return m ? Number(m[1]) : undefined;
  };
  // While Shift, Ctrl or ⌘ is held, what is drawn lets presses through to the view, whose controls pan with them, as outside the mode.
  const [panKey, setPanKey] = createSignal(false);
  const onKey = (e: KeyboardEvent | PointerEvent) => setPanKey(e.shiftKey || e.ctrlKey || e.metaKey);
  const offKeys = () => setPanKey(false);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKey, true);
  window.addEventListener("pointermove", onKey, true);
  window.addEventListener("blur", offKeys);
  onCleanup(() => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onKey, true);
    window.removeEventListener("pointermove", onKey, true);
    window.removeEventListener("blur", offKeys);
  });
  // For tests: where a point of the plane is on the page.
  const hook = () => ((svg as SVGSVGElement & { cadSketch?: unknown }).cadSketch = {
    screenPoint(p: P2) {
      const s = screen(p);
      const box = svg.getBoundingClientRect();
      return s && { x: box.left + s.x, y: box.top + s.y };
    },
  });
  createEffect(hook);
  // Listening while a tool is in use, not anew as its preview changes, which would forget a press: the prop's object is new with each preview.
  const toolActive = createMemo(() => !!props.tool);
  createEffect(on(toolActive, (active) => {
    if (!active) return;
    const host = svg.parentElement;
    if (!host) return;
    // Over the drawing or the view, not over a dialog or the ViewCube.
    const over = (e: PointerEvent) => {
      const t = e.target as Element;
      if (t === svg || svg.contains(t) || host.contains(t) && t.matches?.(".cad-model__viewer > canvas")) return true;
      if (!props.hostPort || !(t === props.hostPort || t instanceof HTMLCanvasElement && props.hostPort.contains(t))) return false;
      const rect = svg.getBoundingClientRect();
      return e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
    };
    /** A press of the tool's, or, with `camera`, of the view's, which is the tool's click if it doesn't move. */
    let pressed: { x: number; y: number; pointer: number; dragged: boolean; camera: boolean; dimension: number | undefined } | undefined;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || !over(e)) return;
      // A press on the view leaves a field being typed in, e.g. a dimension's value, which commits it, as it does without a tool.
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== host) active.blur();
      // With Shift, Ctrl or ⌘ held, a drag pans the view, as outside the mode; Shift's click is the view's too.
      if (e.shiftKey) return;
      const p = toolPointer(e);
      if (!p) return;
      const camera = e.ctrlKey || e.metaKey;
      pressed = { x: e.clientX, y: e.clientY, pointer: e.pointerId, dragged: false, camera, dimension: dimensionAt(e.target) };
      if (camera) return;
      e.stopPropagation();
      e.preventDefault();
      props.tool?.onDown(p);
    };
    const onMove = (e: PointerEvent) => {
      if (!pressed && !over(e)) return;
      if (pressed && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) >= SLOP) pressed.dragged = true;
      const p = toolPointer(e);
      if (p) props.tool?.onMove(p);
    };
    const onUp = (e: PointerEvent) => {
      if (!pressed || e.pointerId !== pressed.pointer) return;
      const was = pressed;
      pressed = undefined;
      const p = toolPointer(e);
      const at = p && { ...p, dimension: was.dimension };
      // The view's: its controls end their pan with this release. A click with Ctrl or ⌘ is the tool's, with inference suppressed.
      if (was.camera) {
        if (at && !was.dragged) {
          props.tool?.onDown(at);
          props.tool?.onUp(at, false);
        }
        return;
      }
      e.stopPropagation();
      if (at) props.tool?.onUp(at, was.dragged);
    };
    const input = props.hostPort ? window : host;
    input.addEventListener("pointerdown", onDown as EventListener, true);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    onCleanup(() => {
      input.removeEventListener("pointerdown", onDown as EventListener, true);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
    });
  }));
  const down = (item: DrawingItem, draggable: boolean) => (e: PointerEvent) => {
    // A tool's presses are its own; with Shift, Ctrl or ⌘, the view's.
    if (e.button !== 0 || props.tool || e.shiftKey || e.ctrlKey || e.metaKey) return;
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

  /** A double click on a curve selects its chain; with a tool in use it is two clicks of the tool's, and with Shift, Ctrl or ⌘ held, the view's. */
  const chainAt = (e: MouseEvent, id: string) => {
    if (props.tool || e.shiftKey || e.ctrlKey || e.metaKey) return;
    props.onSelectChain?.(id);
  };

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
    <svg ref={svg} class="cad-sketch" classList={{ "cad-sketch--tool": !!props.tool, "cad-sketch--pan": panKey(), "cad-sketch--through": !!props.passThrough }} data-sketch-dof={props.shown.solution?.dof ?? ""} data-solve-ms={(props.solveMs ?? []).map((ms) => ms.toFixed(2)).join(" ")}>
      <g class="cad-sketch__dimensions">
        <Index each={dimensions()}>
          {(dim) => {
            const item = (): DrawingItem => ({ kind: "constraint", index: dim().index });
            const label = () => screen(dim().label);
            return (
              <g class="cad-sketch__dimension" classList={{ "cad-sketch__dimension--driven": dim().driven, "cad-sketch__dimension--selected": chosen(item()), "cad-sketch__dimension--hovered": is(item(), props.hovered), "cad-sketch__dimension--conflicting": statuses()?.[dim().index]?.status === "conflicting" }} data-item={itemKey(item())}>
                <Index each={dim().lines}>{(line) => <path class="cad-sketch__dimension-line" d={path(line())} />}</Index>
                <Index each={dim().arrows}>{(a) => <path class="cad-sketch__arrow" d={arrow(a()[0], a()[1])} />}</Index>
                <Show when={label()}>
                  {(at) => (
                    <g class="cad-sketch__label" transform={`translate(${at().x.toFixed(1)} ${at().y.toFixed(1)})`} {...handlers(item, true)} onDblClick={() => props.onEdit?.(item())}>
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
              <g class={`cad-sketch__curve cad-sketch__curve--${state(c().id)}`} classList={{ "cad-sketch__curve--construction": c().construction, "cad-sketch__curve--selected": chosen(item()), "cad-sketch__curve--hovered": is(item(), props.hovered) || related().has(c().id) }} data-item={itemKey(item())}>
                <path class="cad-sketch__halo" d={d()} />
                <path class="cad-sketch__stroke" d={d()} />
                <path class="cad-sketch__hit" d={d()} {...handlers(item, true)} onDblClick={(e) => chainAt(e, c().id)} />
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
                  <g class={`cad-sketch__point cad-sketch__point--${state(p().id)}`} classList={{ "cad-sketch__point--selected": chosen(item()), "cad-sketch__point--hovered": is(item(), props.hovered) || related().has(p().id) }} data-item={itemKey(item())} transform={`translate(${s().x.toFixed(1)} ${s().y.toFixed(1)})`} {...handlers(item, true)}>
                    <circle class="cad-sketch__point-hit" r={8} />
                    <circle class="cad-sketch__point-dot" r={3.5} />
                  </g>
                )}
              </Show>
            );
          }}
        </Index>
      </g>
      <Show when={props.tool?.preview}>
        {(preview) => (
          <g class="cad-sketch__preview">
            <Index each={preview().curves}>{(c) => <path class="cad-sketch__preview-curve" classList={{ "cad-sketch__preview-curve--construction": !!c().construction, "cad-sketch__preview-curve--gone": !!c().gone }} d={path(c().points)} />}</Index>
            <Index each={preview().points}>
              {(p) => (
                <Show when={screen(p())}>
                  {(s) => <circle class="cad-sketch__preview-point" cx={s().x} cy={s().y} r={3.5} />}
                </Show>
              )}
            </Index>
            <Show when={preview().dimension}>{(dim) => <DimensionPreview shape={dim()} path={path} arrow={arrow} screen={screen} />}</Show>
            <Show when={preview().cursor && screen(preview().cursor!.at)}>
              {(s) => (
                <g class="cad-sketch__cursor" transform={`translate(${s().x.toFixed(1)} ${s().y.toFixed(1)})`} data-glyphs={preview().cursor!.glyphs.join(" ")}>
                  <circle r={3} />
                  <Index each={preview().cursor!.glyphs}>
                    {(g, i) => (
                      <g transform={`translate(${14 + 18 * i} 14)`}>
                        <rect x={-7.5} y={-7.5} width={15} height={15} rx={3} />
                        <text text-anchor="middle" dominant-baseline="central">
                          {g()}
                        </text>
                      </g>
                    )}
                  </Index>
                </g>
              )}
            </Show>
          </g>
        )}
      </Show>
    </svg>
  );
}

/** A dimension a tool would place, at the pointer. */
function DimensionPreview(props: { shape: DimensionShape; path(points: P2[]): string; arrow(tip: P2, from: P2): string; screen(p: P2): { x: number; y: number } | undefined }) {
  const label = () => props.screen(props.shape.label);
  return (
    <g class="cad-sketch__dimension cad-sketch__dimension--preview">
      <Index each={props.shape.lines}>{(line) => <path class="cad-sketch__dimension-line" d={props.path(line())} />}</Index>
      <Index each={props.shape.arrows}>{(a) => <path class="cad-sketch__arrow" d={props.arrow(a()[0], a()[1])} />}</Index>
      <Show when={label()}>
        {(at) => (
          <g class="cad-sketch__label" transform={`translate(${at().x.toFixed(1)} ${at().y.toFixed(1)})`}>
            <rect x={-(props.shape.text.length * 3.6 + 5)} y={-9} width={props.shape.text.length * 7.2 + 10} height={18} rx={3} />
            <text text-anchor="middle" dominant-baseline="central">
              {props.shape.text}
            </text>
          </g>
        )}
      </Show>
    </g>
  );
}
