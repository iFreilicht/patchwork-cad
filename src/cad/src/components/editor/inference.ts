/**
 * Inference while drawing (research/28, "Drawing and constraining"): what is under the pointer, and
 * where a new point snaps: to a point, a line's middle, the plane's origin, a curve, or in line with
 * where a line starts, horizontally or vertically, or square or tangent to the curve it goes on from.
 * What is snapped is what a tool writes, as a shared point or a constraint. Plain geometry in the
 * plane's coordinates; `tol` is how near counts, the pointer's reach on the plane.
 */
import { curveAt, type Drawing, type Positions } from "@patchwork-cad/features/drawing";
import type { DrawingItem } from "../../model/drawing.ts";
import { isPlace, type P2 } from "./sketchGeometry.ts";

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: P2, b: P2): P2 => [a[0] + b[0], a[1] + b[1]];
const mul = (a: P2, k: number): P2 => [a[0] * k, a[1] * k];
const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const cross = (a: P2, b: P2) => a[0] * b[1] - a[1] * b[0];
const len = (a: P2) => Math.hypot(a[0], a[1]);
const unit = (a: P2): P2 => mul(a, 1 / (len(a) || 1));

/** Whether angle `t` lies on the counterclockwise sweep from `start` to `end`. */
const onSweep = (t: number, start: number, end: number) => {
  const turn = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return turn(t - start) <= turn(end - start) + 1e-12;
};

/** The point of curve `id` nearest `p`, and how far it is; undefined for one that can't be drawn. */
export function nearestOn(d: Drawing, id: string, at: Positions, p: P2): { at: P2; distance: number } | undefined {
  const c = d.curves[id];
  if (!c || !c.points.every((q) => isPlace(at.points[q]))) return undefined;
  const g = curveAt(d, id, at);
  /** The point of segment a-b nearest p. */
  const onSegment = (a: P2, b: P2) => {
    const ab = sub(b, a);
    const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
    const q = add(a, mul(ab, t));
    return { at: q, distance: len(sub(p, q)) };
  };
  if (g.kind === "line") return onSegment(g.from as P2, g.to as P2);
  if (g.kind === "curve") return g.points.slice(1).map((b, i) => onSegment(g.points[i]!, b)).sort((a, b) => a.distance - b.distance)[0];
  if (!Number.isFinite(g.radius)) return undefined;
  const center = g.center as P2;
  const t = Math.atan2(p[1] - center[1], p[0] - center[0]);
  if (g.kind === "arc" && !onSweep(t, g.start, g.end)) {
    const ends = [g.start, g.end].map((s): P2 => add(center, [g.radius * Math.cos(s), g.radius * Math.sin(s)]));
    const near = ends.map((e) => len(sub(p, e)));
    const i = near[0]! <= near[1]! ? 0 : 1;
    return { at: ends[i]!, distance: near[i]! };
  }
  const q = add(center, [g.radius * Math.cos(t), g.radius * Math.sin(t)]);
  return { at: q, distance: len(sub(p, q)) };
}

/** The item under `p`: a point within `tol`, else the nearest curve within it. */
export function itemNear(d: Drawing, at: Positions, p: P2, tol: number, accept: (item: DrawingItem) => boolean = () => true): DrawingItem | undefined {
  let best: { item: DrawingItem; distance: number } | undefined;
  for (const id of Object.keys(d.points)) {
    const q = at.points[id];
    if (!isPlace(q)) continue;
    const distance = len(sub(p, q));
    const item: DrawingItem = { kind: "point", id };
    if (distance <= tol && (!best || distance < best.distance) && accept(item)) best = { item, distance };
  }
  if (best) return best.item;
  for (const id of Object.keys(d.curves)) {
    const n = nearestOn(d, id, at, p);
    const item: DrawingItem = { kind: "curve", id };
    if (n && n.distance <= tol && (!best || n.distance < best.distance) && accept(item)) best = { item, distance: n.distance };
  }
  return best?.item;
}

/** Where a new point goes, and what it is snapped to, which the tool writes. */
export interface Snap {
  at: P2;
  /** An existing point it is. */
  point?: string;
  /** A line whose middle it is. */
  midpoint?: string;
  /** A curve it is on. */
  on?: string;
  /** The plane's origin, where it is fixed. */
  origin?: true;
}

/** The glyph shown at the pointer for what a snap or an alignment writes. */
export const SNAP_GLYPHS = { point: "●", midpoint: "△", on: "⊙", origin: "⚲", horizontal: "H", vertical: "V", perpendicular: "⊥", tangent: "T" } as const;

export const snapGlyphs = (s: Snap): string[] => [...(s.point ? [SNAP_GLYPHS.point] : []), ...(s.midpoint ? [SNAP_GLYPHS.midpoint] : []), ...(s.on ? [SNAP_GLYPHS.on] : []), ...(s.origin ? [SNAP_GLYPHS.origin] : [])];

/**
 * Where a point at `p` snaps: to a point within `tol`, a line's middle, the origin, then a curve;
 * else it stays at `p`. Points and curves in `exclude`, e.g. what is being drawn, aren't snapped to.
 */
export function snapAt(d: Drawing, at: Positions, p: P2, tol: number, exclude: ReadonlySet<string> = new Set()): Snap {
  const point = itemNear(d, at, p, tol, (item) => item.kind === "point" && !exclude.has(item.id));
  if (point?.kind === "point") return { at: [...at.points[point.id]!] as P2, point: point.id };
  for (const [id, c] of Object.entries(d.curves)) {
    if (c.kind !== "line" || exclude.has(id) || !c.points.every((q) => isPlace(at.points[q]))) continue;
    const [a, b] = c.points.map((q) => at.points[q]! as P2) as [P2, P2];
    const m = mul(add(a, b), 0.5);
    if (len(sub(p, m)) <= tol) return { at: m, midpoint: id };
  }
  if (len(p) <= tol) return { at: [0, 0], origin: true };
  const curve = itemNear(d, at, p, tol, (item) => item.kind === "curve" && !exclude.has(item.id));
  if (curve?.kind === "curve") return { at: nearestOn(d, curve.id, at, p)!.at, on: curve.id };
  return { at: p };
}

/** How a line from a point goes on: in line with it, or square or tangent to the curve before it. */
export type Alignment = "horizontal" | "vertical" | "perpendicular" | "tangent";

/**
 * A line's end at `p`, from `from`, aligned where it is within `tol` of being horizontal or vertical,
 * or, going on from a curve that runs `towards` at `from`, square or tangent to it.
 */
export function alignAt(from: P2, p: P2, tol: number, previous?: { kind: "line" | "arc"; towards: P2 }): { at: P2; alignment?: Alignment } {
  const v = sub(p, from);
  if (len(v) <= tol) return { at: p };
  if (Math.abs(v[1]) <= tol) return { at: [p[0], from[1]], alignment: "horizontal" };
  if (Math.abs(v[0]) <= tol) return { at: [from[0], p[1]], alignment: "vertical" };
  if (!previous) return { at: p };
  const t = unit(previous.towards);
  if (previous.kind === "line") {
    // Square: its offset along the line before, which a right angle makes nothing.
    if (Math.abs(dot(v, t)) <= tol) return { at: sub(p, mul(t, dot(v, t))), alignment: "perpendicular" };
    return { at: p };
  }
  // Tangent: on the way the arc goes on, its offset across it nothing.
  if (dot(v, t) > 0 && Math.abs(cross(t, v)) <= tol) return { at: add(from, mul(t, dot(v, t))), alignment: "tangent" };
  return { at: p };
}

/**
 * Which way curve `id` runs out of its end point `end`, as a line or arc going on from there would
 * continue it; undefined if `end` isn't one of its ends.
 */
export function runningOut(d: Drawing, id: string, at: Positions, end: string): { kind: "line" | "arc"; towards: P2 } | undefined {
  const c = d.curves[id];
  if (!c || (c.kind !== "line" && c.kind !== "arc") || !c.points.every((q) => isPlace(at.points[q]))) return undefined;
  if (c.kind === "line") {
    const [a, b] = c.points;
    if (end !== a && end !== b) return undefined;
    const [from, to] = (end === b ? [a, b] : [b, a]).map((q) => at.points[q]! as P2) as [P2, P2];
    return { kind: "line", towards: sub(to, from) };
  }
  const [center, start, finish] = c.points;
  if (end !== start && end !== finish) return undefined;
  const r = sub(at.points[end]! as P2, at.points[center]! as P2);
  // Counterclockwise at its end, clockwise back out of its start.
  const ccw: P2 = [-r[1], r[0]];
  return { kind: "arc", towards: end === finish ? ccw : mul(ccw, -1) };
}

/**
 * The centre of an arc from `p` to `q` that leaves `p` going `towards`, and whether it turns
 * counterclockwise; undefined where `q` lies straight on, which no arc reaches.
 */
export function tangentArc(p: P2, towards: P2, q: P2): { center: P2; ccw: boolean } | undefined {
  const t = unit(towards);
  const n: P2 = [-t[1], t[0]];
  const v = sub(q, p);
  const across = dot(v, n);
  if (Math.abs(across) < 1e-9 * (len(v) || 1)) return undefined;
  const s = dot(v, v) / (2 * across);
  return { center: add(p, mul(n, s)), ccw: s > 0 };
}

/** The centre of the circle through three points; undefined for points in a line. */
export function circleThrough(a: P2, b: P2, c: P2): P2 | undefined {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12 * Math.max(1, dot(sub(b, a), sub(b, a)), dot(sub(c, a), sub(c, a)))) return undefined;
  const sq = (p: P2) => dot(p, p);
  return [(sq(a) * (b[1] - c[1]) + sq(b) * (c[1] - a[1]) + sq(c) * (a[1] - b[1])) / d, (sq(a) * (c[0] - b[0]) + sq(b) * (a[0] - c[0]) + sq(c) * (b[0] - a[0])) / d];
}
