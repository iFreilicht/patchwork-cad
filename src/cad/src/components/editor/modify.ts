/**
 * The sketch mode's modify tools (research/28, "Modifying"): Trim, Extend, Fillet, Offset and
 * Mirror, and the removal of a projection. Plain geometry on the plane: each gives the change of the
 * drawing's code that it makes, with what it would draw and take away, or why it can't. Curves keep
 * their ids, which name the faces they sweep.
 */
import { curveAt, offsetPairs, projectedPoints, type CurveGeometry, type Drawing, type DrawingCurve, type Positions } from "@patchwork-cad/features/drawing";
import { deletion, freshId, printNumber, printPoint, type Change, type DrawingCode } from "../../model/drawing.ts";
import { curvePoints, isPlace, standoffOf, type P2 } from "./sketchGeometry.ts";

export interface Plan {
  change: Change;
  /** What it draws, and what it takes away, as polylines on the plane. */
  made: P2[][];
  gone: P2[][];
}

/** A plan, or why there is none, for the status bar. */
export type Planned = Plan | string;

const add = (a: P2, b: P2): P2 => [a[0] + b[0], a[1] + b[1]];
const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const mul = (a: P2, k: number): P2 => [a[0] * k, a[1] * k];
const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const cross = (a: P2, b: P2) => a[0] * b[1] - a[1] * b[0];
const len = (a: P2) => Math.hypot(a[0], a[1]);
const unit = (a: P2): P2 => mul(a, 1 / (len(a) || 1));
const left = (a: P2): P2 => [-a[1], a[0]];
const angleOf = (a: P2) => Math.atan2(a[1], a[0]);
const turned = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
const polar = (c: P2, r: number, t: number): P2 => [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];
const q = (id: string) => JSON.stringify(id);

/** Lengths under this are nothing. */
const TOL = 1e-6;
/** Where two curves touch, a solve places the point to about the root of its precision: this near a curve's end is at it. */
const END = 2e-4;

/** A curve as code: `line("p1", "p2")`. */
export const printCurve = (c: DrawingCurve): string => {
  const options = c.construction ? ", { construction: true }" : "";
  return c.kind === "circle" ? `circle(${q(c.points[0])}, ${printNumber(c.radius)}${options})` : `${c.kind}(${c.points.map(q).join(", ")}${options})`;
};

type Round = Extract<CurveGeometry, { kind: "arc" | "circle" }>;
type Straight = Extract<CurveGeometry, { kind: "line" }>;
type Geometry = Straight | Round;

/** A curve's geometry, if it is a line, an arc or a circle that can be drawn. */
function geometry(d: Drawing, id: string, at: Positions): Geometry | undefined {
  const c = d.curves[id];
  if (!c || !c.points.every((p) => isPlace(at.points[p]))) return undefined;
  const g = curveAt(d, id, at);
  return g.kind === "curve" ? undefined : g;
}

/** The points a line or arc runs from and to, an arc counterclockwise; none for a circle. */
const endsOf = (c: DrawingCurve): [string, string] | undefined => (c.kind === "line" ? [c.points[0], c.points[1]] : c.kind === "arc" ? [c.points[1], c.points[2]] : undefined);

/** Where on a curve a point of it is: a line's fraction, an arc's angle from its start, a circle's angle. */
function paramOf(g: Geometry, p: P2): number {
  if (g.kind === "line") {
    const v = sub(g.to, g.from);
    return dot(sub(p, g.from), v) / (dot(v, v) || 1);
  }
  const t = angleOf(sub(p, g.center));
  return g.kind === "circle" ? turned(t) : turned(t - g.start);
}

/** The parameter a line or arc ends at; it starts at 0. */
const lengthOf = (g: Geometry): number => (g.kind === "line" ? 1 : g.kind === "arc" ? g.end - g.start : 2 * Math.PI);
/** A length on a curve as a difference of its parameter. */
const asParam = (g: Geometry, length: number) => length / (g.kind === "line" ? len(sub(g.to, g.from)) || 1 : g.radius || 1);
const placeAt = (g: Geometry, t: number): P2 => (g.kind === "line" ? add(g.from, mul(sub(g.to, g.from), t)) : polar(g.center, g.radius, (g.kind === "arc" ? g.start : 0) + t));
/** Points along a curve between two parameters, to draw. */
const stretch = (g: Geometry, from: number, to: number): P2[] => (g.kind === "line" ? [placeAt(g, from), placeAt(g, to)] : Array.from({ length: 33 }, (_, i) => placeAt(g, from + ((to - from) * i) / 32)));

/** How far `p` is from a curve's line or circle. */
const offCarrier = (g: Geometry, p: P2): number => (g.kind === "line" ? Math.abs(cross(unit(sub(g.to, g.from)), sub(p, g.from))) : Math.abs(len(sub(p, g.center)) - g.radius));

/** Whether a point of a curve's line or circle is on the curve itself. */
function within(g: Geometry, p: P2): boolean {
  const t = paramOf(g, p);
  const tol = asParam(g, TOL);
  if (g.kind === "circle") return true;
  if (g.kind === "line") return t >= -tol && t <= 1 + tol;
  return t <= lengthOf(g) + tol || t >= 2 * Math.PI - tol;
}

/** Where the line or circle of `a` meets curve `b`. */
export function meets(a: Geometry, b: Geometry): P2[] {
  const on = (points: P2[]) => points.filter((p) => within(b, p));
  if (a.kind === "line" && b.kind === "line") {
    const [u, v] = [sub(a.to, a.from), sub(b.to, b.from)];
    const det = cross(u, v);
    if (Math.abs(det) <= 1e-9 * len(u) * len(v)) return offCarrier(a, b.from) <= TOL ? [b.from, b.to] : [];
    return on([add(a.from, mul(u, cross(sub(b.from, a.from), v) / det))]);
  }
  if (a.kind === "line" || b.kind === "line") {
    const [line, round] = a.kind === "line" ? [a, b as Round] : [b as Straight, a as Round];
    const u = unit(sub(line.to, line.from));
    const foot = add(line.from, mul(u, dot(sub(round.center, line.from), u)));
    const h = len(sub(round.center, foot));
    if (h > round.radius + TOL) return [];
    const half = Math.sqrt(Math.max(0, round.radius ** 2 - h ** 2));
    return on(h >= round.radius - TOL ? [foot] : [add(foot, mul(u, -half)), add(foot, mul(u, half))]);
  }
  const v = sub(b.center, a.center);
  const apart = len(v);
  if (apart <= TOL) return Math.abs(a.radius - b.radius) <= TOL && b.kind === "arc" ? [placeAt(b, 0), placeAt(b, lengthOf(b))] : [];
  if (apart > a.radius + b.radius + TOL || apart < Math.abs(a.radius - b.radius) - TOL) return [];
  const x = (a.radius ** 2 - b.radius ** 2 + apart ** 2) / (2 * apart);
  const h = Math.sqrt(Math.max(0, a.radius ** 2 - x ** 2));
  const u = unit(v);
  const base = add(a.center, mul(u, x));
  // Touching, they meet once: told by how far apart they are, as a half chord there is the root of that.
  const touch = apart >= a.radius + b.radius - TOL || apart <= Math.abs(a.radius - b.radius) + TOL;
  return on(touch ? [base] : [add(base, mul(left(u), h)), add(base, mul(left(u), -h))]);
}

// ---------- what a change takes along ----------

/** The ids a drawing has, for new ones. */
const idsOf = (d: Drawing) => new Set([...Object.keys(d.points), ...Object.keys(d.curves)]);

/** The indices of the constraints that `test` holds of. */
const constraintsWhere = (d: Drawing, test: (c: Drawing["constraints"][number]) => boolean) => d.constraints.flatMap((c, i) => (test(c) ? [i] : []));

/** The constraints that say how long line `id` is, which a change of its length leaves saying something else. */
const lengthConstraints = (d: Drawing, id: string) => (d.curves[id]?.kind === "line" ? constraintsWhere(d, (c) => (c.kind === "equal" && c.refs.includes(id)) || (c.kind === "midpoint" && c.refs[1] === id)) : []);

/** The constraints that put `point` on curve `id`, which it ends at then. */
const onCurve = (d: Drawing, point: string, id: string) => constraintsWhere(d, (c) => c.kind === "on" && c.refs[0] === point && c.refs[1] === id);

/** Whether a point is on curve `id`: one of its points, or put there. */
const isOn = (d: Drawing, point: string, id: string) => (d.curves[id]?.points as string[] | undefined)?.includes(point) || onCurve(d, point, id).length > 0;

/**
 * A point that curve `id` runs from no more: gone with what is on it and that curve alone, unless
 * another curve is on it or a constraint ties it to something else, which keeps it where it is.
 */
function released(d: Drawing, point: string, id: string, drop: { points: string[]; constraints: number[] }): void {
  if (!Object.hasOwn(d.points, point) || projectedPoints(d).has(point)) return;
  if (Object.entries(d.curves).some(([other, c]) => other !== id && (c.points as string[]).includes(point))) return;
  const own = new Set([id, point, ...(d.curves[id]!.points as string[])]);
  const on = constraintsWhere(d, (c) => c.refs.includes(point));
  if (on.some((i) => d.constraints[i]!.refs.some((r) => !own.has(r)))) return;
  drop.points.push(point);
  drop.constraints.push(...on);
}

/** A place where a change ends a curve: a point there, or a new one put on the curve that crosses there. */
interface Cut {
  t: number;
  at: P2;
  point?: string;
  cutter?: string;
}

/**
 * The point a curve ends at for `cut`, and what it adds: a new point, or one put on the cutting curve.
 * `fixed`: the curve is, which holds its ends where they are written.
 */
function endAt(d: Drawing, cut: Cut, ids: Set<string>, points: Record<string, P2>, constraints: string[], fixed: boolean): string {
  const put = (point: string) => {
    if (!fixed && cut.cutter !== undefined && !isOn(d, point, cut.cutter)) constraints.push(`on(${q(point)}, ${q(cut.cutter)})`);
  };
  if (cut.point !== undefined) {
    put(cut.point);
    return cut.point;
  }
  const id = freshId(ids, "p");
  points[id] = cut.at;
  put(id);
  return id;
}

/** Whether offset copy `id` runs on smoothly at `point` into another copy, which the offset holds it on already. */
const smoothCopyCorner = (d: Drawing, id: string, point: string): boolean =>
  d.constraints.some((c) => {
    if (c.kind !== "offset") return false;
    const original = offsetPairs(c).find(([copy]) => copy === id)?.[1];
    return original !== undefined && offsetPairs(c).some(([other, o]) => other !== id && (d.curves[other]?.points as string[] | undefined)?.includes(point) && d.constraints.some((t) => (t.kind === "tangent" || t.kind === "collinear") && t.refs.includes(original) && t.refs.includes(o)));
  });

const isFixed = (d: Drawing, id: string) => d.constraints.some((c) => c.kind === "fix" && c.refs[0] === id);
/** Whether a point is where it is: projected, fixed, or on a fixed curve. */
const holds = (d: Drawing, point: string) => projectedPoints(d).has(point) || isFixed(d, point) || Object.entries(d.curves).some(([id, c]) => (c.points as string[]).includes(point) && isFixed(d, id));

/** Where curve `id`'s line or circle meets the other curves and the drawing's points, with the parameter on it. */
function cutsOf(d: Drawing, id: string, at: Positions, g: Geometry): Cut[] {
  const own = new Set(d.curves[id]!.points as string[]);
  const cuts: Cut[] = [];
  const pointAt = (p: P2, among: readonly string[]) => among.find((x) => !own.has(x) && isPlace(at.points[x]) && len(sub(at.points[x]! as P2, p)) <= TOL);
  for (const [other, c] of Object.entries(d.curves)) {
    const h = other === id ? undefined : geometry(d, other, at);
    if (!h) continue;
    for (const p of meets(g, h)) {
      const point = pointAt(p, c.points as string[]);
      cuts.push({ t: paramOf(g, p), at: p, cutter: other, ...(point !== undefined ? { point } : {}) });
    }
  }
  for (const [point, p] of Object.entries(d.points)) {
    const place = at.points[point] ?? p;
    if (!own.has(point) && isPlace(place) && offCarrier(g, place) <= TOL) cuts.push({ t: paramOf(g, place), at: [place[0], place[1]], point });
  }
  return cuts;
}

/** Cuts at one place as one, with a point there if any of them has one. */
function merged(g: Geometry, cuts: Cut[]): Cut[] {
  const out: Cut[] = [];
  for (const cut of [...cuts].sort((a, b) => a.t - b.t)) {
    const last = out.at(-1);
    if (last && len(sub(last.at, cut.at)) <= TOL) {
      if (last.point === undefined && cut.point !== undefined) out[out.length - 1] = cut;
    } else out.push(cut);
  }
  // A circle's first and last may be one place.
  if (g.kind === "circle" && out.length > 1 && len(sub(out[0]!.at, out.at(-1)!.at)) <= TOL) {
    const extra = out.pop()!;
    if (out[0]!.point === undefined) out[0] = { ...extra, t: out[0]!.t };
  }
  return out;
}

/** Where curve `g` touches curve `h`, which is tangent to it, on `g`'s line or circle. */
function contact(g: Geometry, h: Geometry): P2 {
  if (g.kind === "line") return h.kind === "line" ? g.from : placeAt(g, paramOf(g, h.center));
  if (h.kind === "line") return add(h.from, mul(unit(sub(h.to, h.from)), dot(sub(g.center, h.from), unit(sub(h.to, h.from)))));
  // Outside one another, towards the other's centre; one inside the other, maybe away from it.
  const towards = unit(sub(h.center, g.center));
  const [near, far] = [add(g.center, mul(towards, g.radius)), add(g.center, mul(towards, -g.radius))];
  return offCarrier(h, near) <= offCarrier(h, far) ? near : far;
}

const refusal = (d: Drawing, id: string, what: string): string | undefined => (d.curves[id]?.projected ? `projected geometry follows its edge; it can't be ${what}` : undefined);

// ---------- trim ----------

/**
 * Trims curve `id` at `near`: the stretch there, between where other curves and points cross it, is
 * taken out. A line or arc that is left in two keeps its id for the piece at its start; a circle
 * becomes an arc. With nothing crossing it, it goes whole (`whole`).
 */
export function trim(d: Drawing, at: Positions, id: string, near: P2): Planned | { whole: string; gone: P2[][] } {
  const refused = refusal(d, id, "trimmed");
  if (refused) return refused;
  const g = geometry(d, id, at);
  if (!g) return "it can't be trimmed";
  const curve = d.curves[id]!;
  const ids = idsOf(d);
  const points: Record<string, P2> = {};
  const constraints: string[] = [];
  const drop = { points: [] as string[], constraints: lengthConstraints(d, id) };
  const all = merged(g, cutsOf(d, id, at, g).filter((c) => within(g, c.at)));
  const click = paramOf(g, near);
  const fixed = isFixed(d, id);
  const whole = () => ({ whole: id, gone: [curvePoints(d, id, at) ?? []] });
  if (g.kind === "circle") {
    if (all.length < 2) return whole();
    const next = Math.max(0, all.findIndex((c) => c.t > click));
    const [to, from] = [all[next]!, all[(next + all.length - 1) % all.length]!];
    // What is left runs counterclockwise from the cut after the click to the one before it.
    const [start, end] = [endAt(d, to, ids, points, constraints, fixed), endAt(d, from, ids, points, constraints, fixed)];
    drop.constraints.push(...onCurve(d, start, id), ...onCurve(d, end, id));
    const arc = printCurve({ kind: "arc", points: [curve.points[0]!, start, end], ...(curve.construction ? { construction: true } : {}) });
    const sweep = turned(to.t - from.t);
    return { change: { add: { points, constraints }, replace: { [id]: arc }, remove: drop }, made: [], gone: [stretch(g, from.t, from.t + sweep)] };
  }
  const end = lengthOf(g);
  const inside = (c: Cut) => len(sub(c.at, placeAt(g, 0))) > END && len(sub(c.at, placeAt(g, end))) > END;
  const cuts = all.filter(inside);
  const t = Math.max(0, Math.min(end, click > end && g.kind === "arc" ? (click - end < 2 * Math.PI - click ? end : 0) : click));
  const before = cuts.filter((c) => c.t < t).at(-1);
  const after = cuts.find((c) => c.t >= t);
  if (!before && !after) return whole();
  const [first, last] = endsOf(curve)!;
  const rewire: { curve: string; from: string; to: string }[] = [];
  const add: Record<string, string> = {};
  const rename: { index: number; from: string; to: string }[] = [];
  const pair: { index: number; copy: string; original: string }[] = [];
  const unpair: { index: number; copy: string }[] = [];
  const gone = [stretch(g, before?.t ?? 0, after?.t ?? end)];
  if (!before) {
    const point = endAt(d, after!, ids, points, constraints, fixed);
    rewire.push({ curve: id, from: first, to: point });
    drop.constraints.push(...onCurve(d, point, id));
    released(d, first, id, drop);
  } else {
    const point = endAt(d, before, ids, points, constraints, fixed);
    rewire.push({ curve: id, from: last, to: point });
    drop.constraints.push(...onCurve(d, point, id));
    if (!after) released(d, last, id, drop);
    else {
      // Left in two: the piece after the click is a curve of its own, on the same line or circle.
      const piece = freshId(ids, curve.kind);
      const start = endAt(d, after, ids, points, constraints, fixed);
      add[piece] = printCurve({ ...curve, points: (curve.kind === "line" ? [start, last] : [curve.points[0]!, start, last]) as never });
      drop.constraints.push(...onCurve(d, start, id));
      // A fixed curve's piece is fixed as well, and an offset's copy is held by the offset, which the piece joins.
      if (!fixed && !d.constraints.some((c) => c.kind === "offset" && offsetPairs(c).some(([copy]) => copy === id))) constraints.push(`${curve.kind === "line" ? "collinear" : "equal"}(${q(id)}, ${q(piece)})`);
      d.constraints.forEach((c, index) => {
        if (c.kind === "fix" && c.refs[0] === id) constraints.push(`fix(${q(piece)})`);
        // A tangency where the new piece is is the new piece's.
        if (c.kind === "tangent" && c.refs.includes(id)) {
          const other = c.refs.find((r) => r !== id)!;
          const h = geometry(d, other, at);
          const shared = (d.curves[other]?.points as string[] | undefined)?.find((p) => p === first || p === last);
          if (shared === last || (shared === undefined && h && paramOf(g, contact(g, h)) > after.t)) rename.push({ index, from: id, to: piece });
        }
        if (c.kind !== "offset") return;
        for (const [copy, original] of offsetPairs(c)) {
          if (original === id) unpair.push({ index, copy });
          if (copy === id) pair.push({ index, copy: piece, original });
        }
      });
    }
  }
  return { change: { add: { points, curves: add, constraints }, rewire, rename, pair, unpair, remove: drop }, made: [], gone };
}

// ---------- extend ----------

/** Extends line or arc `id` at its end nearer `near` to the next curve or point it meets. */
export function extend(d: Drawing, at: Positions, id: string, near: P2): Planned {
  const refused = refusal(d, id, "extended");
  if (refused) return refused;
  const g = geometry(d, id, at);
  const curve = d.curves[id];
  if (!g || !curve || g.kind === "circle") return "only a line or an arc is extended";
  const [first, last] = endsOf(curve)!;
  const end = lengthOf(g);
  const atEnd = len(sub(near, placeAt(g, end))) <= len(sub(near, placeAt(g, 0)));
  const tol = asParam(g, TOL);
  /** How far beyond the chosen end a cut is, along the line or circle; undefined where it isn't. */
  const beyond = (c: Cut): number | undefined => {
    if (len(sub(c.at, placeAt(g, 0))) <= END || len(sub(c.at, placeAt(g, end))) <= END) return undefined;
    if (g.kind === "line") return atEnd ? (c.t > 1 + tol ? c.t - 1 : undefined) : c.t < -tol ? -c.t : undefined;
    if (c.t <= end + tol || c.t >= 2 * Math.PI - tol) return undefined;
    return atEnd ? c.t - end : 2 * Math.PI - c.t;
  };
  const cuts = cutsOf(d, id, at, g).flatMap((c) => (beyond(c) === undefined ? [] : [{ cut: c, by: beyond(c)! }]));
  if (!cuts.length) return "there is nothing to extend it to";
  const nearest = Math.min(...cuts.map((c) => c.by));
  const there = cuts.filter((c) => c.by <= nearest + tol).map((c) => c.cut);
  const cut = there.find((c) => c.point !== undefined) ?? there[0]!;
  const old = atEnd ? last : first;
  const ids = idsOf(d);
  const points: Record<string, P2> = {};
  const constraints: string[] = [];
  const drop = { points: [] as string[], constraints: lengthConstraints(d, id) };
  const rewire: { curve: string; from: string; to: string }[] = [];
  const move: Record<string, P2> = {};
  // An end that only this curve is on, and nothing holds, goes along; else it stays, on the longer curve.
  const held = projectedPoints(d).has(old) || Object.entries(d.curves).some(([other, c]) => other !== id && (c.points as string[]).includes(old)) || d.constraints.some((c) => c.refs.includes(old) && !(c.kind === "on" && c.refs[1] === id));
  const fixed = isFixed(d, id);
  if (!held && cut.point === undefined) {
    move[old] = cut.at;
    drop.constraints.push(...onCurve(d, old, id));
    if (!fixed && cut.cutter !== undefined) constraints.push(`on(${q(old)}, ${q(cut.cutter)})`);
  } else {
    const point = endAt(d, cut, ids, points, constraints, fixed);
    rewire.push({ curve: id, from: old, to: point });
    drop.constraints.push(...onCurve(d, point, id));
    if (!held) {
      drop.points.push(old);
      drop.constraints.push(...constraintsWhere(d, (c) => c.refs.includes(old)));
    } else if (!onCurve(d, old, id).length && !(holds(d, old) && cut.point !== undefined && holds(d, cut.point)) && !smoothCopyCorner(d, id, old)) {
      // Between two fixed points the curve is held already, and an offset's copy where it runs on smoothly into another.
      constraints.push(`on(${q(old)}, ${q(id)})`);
    }
  }
  const made = atEnd ? stretch(g, end, g.kind === "line" ? cut.t : end + (cut.t - end)) : g.kind === "line" ? stretch(g, cut.t, 0) : stretch(g, cut.t - 2 * Math.PI, 0);
  return { change: { add: { points, constraints }, rewire, move, remove: drop }, made: [made], gone: [] };
}

// ---------- fillet ----------

/** The two lines or arcs that end at point `point`, if just those do: a corner to fillet. */
export function cornerAt(d: Drawing, point: string): [string, string] | undefined {
  const ending = Object.entries(d.curves).flatMap(([id, c]) => (endsOf(c)?.includes(point) && !c.projected ? [id] : []));
  return ending.length === 2 ? [ending[0]!, ending[1]!] : undefined;
}

/** The point where two lines or arcs both end, if they do. */
export function cornerOf(d: Drawing, a: string, b: string): string | undefined {
  const ends = (id: string) => (d.curves[id] ? (endsOf(d.curves[id]!) ?? []) : []);
  return ends(a).find((p) => (ends(b) as string[]).includes(p));
}

/** The way curve `id` leaves its end `point`, and how long it is. */
function leaving(g: Geometry, atStart: boolean): { towards: P2; length: number } {
  if (g.kind === "line") return { towards: unit(atStart ? sub(g.to, g.from) : sub(g.from, g.to)), length: len(sub(g.to, g.from)) };
  const t = g.kind === "arc" ? (atStart ? g.start : g.end) : 0;
  return { towards: mul([-Math.sin(t), Math.cos(t)], atStart ? 1 : -1), length: g.radius * lengthOf(g) };
}

/** A radius a fillet of the corner starts with: a quarter of its shorter curve's length, to two digits. */
export function filletRadius(d: Drawing, at: Positions, a: string, b: string): number {
  const lengths = [a, b].map((id) => {
    const g = geometry(d, id, at);
    return g ? leaving(g, true).length : 4;
  });
  const quarter = Math.min(...lengths) / 4;
  return Number(quarter.toPrecision(2));
}

/**
 * Rounds the corner of curves `a` and `b` with an arc of radius `r` tangent to both, which end where
 * it touches them. A corner point that something else is on or ties stays, on both curves.
 */
export function fillet(d: Drawing, at: Positions, a: string, b: string, r: number): Planned {
  const refused = refusal(d, a, "filleted") ?? refusal(d, b, "filleted");
  if (refused) return refused;
  const corner = cornerOf(d, a, b);
  const [ga, gb] = [geometry(d, a, at), geometry(d, b, at)];
  if (corner === undefined || !ga || !gb || ga.kind === "circle" || gb.kind === "circle") return "pick a corner of two lines or arcs";
  const p = at.points[corner]! as P2;
  const [la, lb] = [leaving(ga, endsOf(d.curves[a]!)![0] === corner), leaving(gb, endsOf(d.curves[b]!)![0] === corner)];
  const bend = cross(la.towards, lb.towards);
  if (Math.abs(bend) < 1e-6 || d.constraints.some((c) => c.kind === "tangent" && c.refs.includes(a) && c.refs.includes(b))) return "the curves run on without a corner there";
  /** The line or circle `r` from curve `g` on the side of the corner's inside. */
  const beside = (g: Geometry, towards: P2, inside: P2): Geometry | undefined => {
    if (g.kind === "line") return { kind: "line", from: add(p, mul(inside, r)), to: add(add(p, mul(inside, r)), towards) };
    const radius = dot(inside, sub(g.center, p)) > 0 ? g.radius - r : g.radius + r;
    return radius > TOL ? { kind: "circle", center: g.center, radius } : undefined;
  };
  const side = Math.sign(bend);
  const [oa, ob] = [beside(ga, la.towards, mul(left(la.towards), side)), beside(gb, lb.towards, mul(left(lb.towards), -side))];
  const tooLarge = `a radius of ${printNumber(r)} doesn't fit the corner`;
  if (!oa || !ob) return tooLarge;
  // Where the two meet, taken as whole lines and circles, nearest the corner.
  const centers = meets(oa, ob.kind === "line" ? { kind: "line", from: add(ob.from, mul(sub(ob.to, ob.from), -1e6)), to: add(ob.from, mul(sub(ob.to, ob.from), 1e6)) } : ob).sort((x, y) => len(sub(x, p)) - len(sub(y, p)));
  const center = centers[0];
  if (!center) return tooLarge;
  const touch = (g: Geometry): P2 => (g.kind === "line" ? placeAt(g, paramOf(g, center)) : add(g.center, mul(unit(sub(center, g.center)), g.radius)));
  const [ta, tb] = [touch(ga), touch(gb)];
  const inside = (g: Geometry, t: P2) => {
    const u = paramOf(g, t);
    return u > asParam(g, TOL) && u < lengthOf(g) - asParam(g, TOL);
  };
  if (!inside(ga, ta) || !inside(gb, tb)) return tooLarge;
  const ids = idsOf(d);
  const [pa, pb, pc] = [freshId(ids, "p"), freshId(ids, "p"), freshId(ids, "p")];
  const arc = freshId(ids, "arc");
  const ccw = cross(sub(ta, center), sub(tb, center)) > 0;
  const middle = unit(sub(p, center));
  const constraints = [`tangent(${q(a)}, ${q(arc)})`, `tangent(${q(arc)}, ${q(b)})`, `radius(${q(arc)}, ${printNumber(r)}, { at: ${printPoint(add(center, mul(middle, r * 1.6)))} })`];
  const drop = { points: [] as string[], constraints: [...lengthConstraints(d, a), ...lengthConstraints(d, b)] };
  const held = Object.entries(d.curves).some(([other, c]) => other !== a && other !== b && (c.points as string[]).includes(corner)) || d.constraints.some((c) => c.refs.includes(corner));
  if (held) constraints.push(...[a, b].flatMap((id) => (onCurve(d, corner, id).length ? [] : [`on(${q(corner)}, ${q(id)})`])));
  else drop.points.push(corner);
  const construction = d.curves[a]!.construction && d.curves[b]!.construction;
  const change: Change = {
    add: { points: { [pa]: ta, [pb]: tb, [pc]: center }, curves: { [arc]: printCurve({ kind: "arc", points: ccw ? [pc, pa, pb] : [pc, pb, pa], ...(construction ? { construction: true } : {}) }) }, constraints },
    rewire: [
      { curve: a, from: corner, to: pa },
      { curve: b, from: corner, to: pb },
    ],
    remove: drop,
  };
  const start = angleOf(sub(ccw ? ta : tb, center));
  const sweep = turned(angleOf(sub(ccw ? tb : ta, center)) - start);
  return { change, made: [Array.from({ length: 33 }, (_, i) => polar(center, r, start + (sweep * i) / 32))], gone: [[ta, p, tb]] };
}

// ---------- offset ----------

/** A curve of a chain, and whether the chain runs it backwards. */
export interface Link {
  id: string;
  reversed: boolean;
}

/**
 * The chain of lines and arcs through curve `id`: those that meet end to end, one after another, up
 * to where none or several go on, all construction curves or none. Projected curves meet where
 * their ends lie together. A circle, or a curve that is none of these, is a chain of its own.
 * Offset copies the chain; a double click selects it (research/28, "The sketch mode").
 */
export function chainThrough(d: Drawing, at: Positions, id: string): { links: Link[]; closed: boolean } {
  const construction = !!d.curves[id]!.construction;
  const chained = Object.entries(d.curves).filter(([, c]) => (c.kind === "line" || c.kind === "arc") && !!c.construction === construction);
  if (!chained.some(([other]) => other === id)) return { links: [{ id, reversed: false }], closed: true };
  const fixed = projectedPoints(d);
  const joined = (a: string, b: string) => a === b || ((fixed.has(a) || fixed.has(b)) && isPlace(at.points[a]) && isPlace(at.points[b]) && len(sub(at.points[a]! as P2, at.points[b]! as P2)) <= TOL);
  const next = (from: Link, point: string): Link | undefined => {
    const there = chained.flatMap(([other, c]): Link[] => {
      if (other === from.id) return [];
      const [a, b] = endsOf(c)!;
      return joined(a, point) ? [{ id: other, reversed: false }] : joined(b, point) ? [{ id: other, reversed: true }] : [];
    });
    return there.length === 1 ? there[0] : undefined;
  };
  const endOfLink = (l: Link) => endsOf(d.curves[l.id]!)![l.reversed ? 0 : 1];
  const links: Link[] = [{ id, reversed: false }];
  const seen = new Set([id]);
  for (let l = next(links[0]!, endOfLink(links[0]!)); l; l = next(l, endOfLink(l))) {
    if (l.id === id) return { links, closed: true };
    if (seen.has(l.id)) break;
    seen.add(l.id);
    links.push(l);
  }
  // Backwards from its start, each link found by its end and turned to run on into the next.
  const flip = (l: Link): Link => ({ id: l.id, reversed: !l.reversed });
  for (let l = next(flip(links[0]!), endOfLink(flip(links[0]!))); l && !seen.has(l.id); l = next(l, endOfLink(l))) {
    seen.add(l.id);
    links.unshift(flip(l));
  }
  return { links, closed: false };
}

/** A link's geometry run its way: where it starts and ends, and the way it runs there. */
function run(g: Geometry, reversed: boolean): { from: P2; to: P2; leaves: P2; arrives: P2 } {
  const tangent = (p: P2): P2 => {
    if (g.kind === "line") return unit(reversed ? sub(g.from, g.to) : sub(g.to, g.from));
    return mul(left(unit(sub(p, g.center))), reversed ? -1 : 1);
  };
  const [from, to] = reversed ? [placeAt(g, lengthOf(g)), placeAt(g, 0)] : [placeAt(g, 0), placeAt(g, lengthOf(g))];
  return { from, to, leaves: tangent(from), arrives: tangent(to) };
}

/**
 * The offset of curve `id`'s chain, or of a circle, that passes through `through`: copies of its
 * curves on that side, meeting where they cross, with an `offset` constraint at the distance.
 */
export function offsetChain(d: Drawing, at: Positions, id: string, through: P2): Planned {
  const g = geometry(d, id, at);
  const curve = d.curves[id];
  if (!g || !curve) return "only lines, arcs and circles are offset";
  const ids = idsOf(d);
  const construction = curve.construction ? { construction: true } : {};
  if (g.kind === "circle") {
    const radius = len(sub(through, g.center));
    const distance = Math.abs(radius - g.radius);
    if (distance <= TOL || radius <= TOL) return "move away from the circle";
    const copy = freshId(ids, "circle");
    // The label beyond both circles, clear of them.
    const label = add(g.center, mul(unit(sub(through, g.center)), Math.max(radius, g.radius) + standoffOf(d, at) * 0.5));
    return {
      change: { add: { curves: { [copy]: printCurve({ kind: "circle", points: [curve.points[0]!], radius, ...construction }) }, constraints: [`offset({ ${copy}: ${q(id)} }, ${printNumber(distance)}, { at: ${printPoint(label)} })`] } },
      made: [Array.from({ length: 97 }, (_, i) => polar(g.center, radius, (i * Math.PI) / 48))],
      gone: [],
    };
  }
  const { links, closed } = chainThrough(d, at, id);
  const own = links.find((l) => l.id === id)!;
  const geometries = links.map((l) => geometry(d, l.id, at)!);
  const runs = links.map((l, i) => run(geometries[i]!, l.reversed));
  // How far to the left of the chain `through` is, measured at the curve picked.
  const along = run(g, own.reversed);
  const by = g.kind === "line" ? cross(along.leaves, sub(through, along.from)) : (own.reversed ? -1 : 1) * (g.radius - len(sub(through, g.center)));
  if (Math.abs(by) <= TOL) return "move away from the curve";
  const beside: Geometry[] = [];
  for (let i = 0; i < links.length; i++) {
    const h = geometries[i]!;
    if (h.kind === "line") {
      const n = mul(left(runs[i]!.leaves), by);
      beside.push({ kind: "line", from: add(h.from, n), to: add(h.to, n) });
    } else if (h.kind === "arc") {
      const radius = h.radius - (links[i]!.reversed ? -by : by);
      if (radius <= TOL) return "an arc has no room for the offset";
      beside.push({ ...h, radius });
    }
  }
  /** The corner of the copies of links i and j, which meet where i arrives. */
  const meet = (i: number, j: number): P2 | undefined => {
    const [a, b] = [runs[i]!, runs[j]!];
    const shifted = add(a.to, mul(left(a.arrives), by));
    if (Math.abs(cross(a.arrives, b.leaves)) <= 1e-6) return shifted;
    const whole = (h: Geometry): Geometry => (h.kind === "line" ? { kind: "line", from: add(h.from, mul(sub(h.to, h.from), -1e6)), to: add(h.from, mul(sub(h.to, h.from), 1e6)) } : h.kind === "arc" ? { kind: "circle", center: h.center, radius: h.radius } : h);
    return meets(whole(beside[i]!), whole(beside[j]!)).sort((x, y) => len(sub(x, shifted)) - len(sub(y, shifted)))[0];
  };
  const n = links.length;
  const vertices: (P2 | undefined)[] = [];
  for (let i = 0; i <= (closed ? n - 1 : n); i++) {
    if (closed) vertices.push(meet((i + n - 1) % n, i));
    else if (i === 0) vertices.push(add(runs[0]!.from, mul(left(runs[0]!.leaves), by)));
    else if (i === n) vertices.push(add(runs[n - 1]!.to, mul(left(runs[n - 1]!.arrives), by)));
    else vertices.push(meet(i - 1, i));
  }
  if (vertices.some((v) => !v)) return "the offset curves don't meet at that distance";
  const names = vertices.map(() => freshId(ids, "p"));
  const points = Object.fromEntries(vertices.map((v, i) => [names[i]!, v!]));
  const curves: Record<string, string> = {};
  const pairs: string[] = [];
  const made: P2[][] = [];
  for (let i = 0; i < n; i++) {
    const link = links[i]!;
    const original = d.curves[link.id]!;
    const [from, to] = [i, closed ? (i + 1) % n : i + 1];
    // In the original's own direction.
    const [a, b] = link.reversed ? [to, from] : [from, to];
    const copy = freshId(ids, original.kind);
    curves[copy] = printCurve({ ...(original.kind === "line" ? { kind: "line" as const, points: [names[a]!, names[b]!] as [string, string] } : { kind: "arc" as const, points: [original.points[0]!, names[a]!, names[b]!] as [string, string, string] }), ...construction });
    pairs.push(`${copy}: ${q(link.id)}`);
    const h = beside[i]!;
    const [pa, pb] = [vertices[a]!, vertices[b]!];
    if (h.kind === "line") made.push([pa, pb]);
    else if (h.kind === "arc") {
      const start = angleOf(sub(pa, h.center));
      const sweep = turned(angleOf(sub(pb, h.center)) - start);
      made.push(Array.from({ length: 33 }, (_, k) => polar(h.center, h.radius, start + (sweep * k) / 32)));
    }
  }
  const at0 = links.indexOf(own);
  const middle = placeAt(g, lengthOf(g) / 2);
  const normal = g.kind === "line" ? left(runs[at0]!.leaves) : mul(unit(sub(middle, g.center)), own.reversed ? 1 : -1);
  // The label beyond the copy, clear of what lies between.
  const label = add(middle, mul(normal, by + Math.sign(by) * standoffOf(d, at) * 0.5));
  return { change: { add: { points, curves, constraints: [`offset({ ${pairs.join(", ")} }, ${printNumber(Math.abs(by))}, { at: ${printPoint(label)} })`] } }, made, gone: [] };
}

// ---------- mirror ----------

/**
 * Mirrors a curve or a point about line `axis`: new points `symmetric` to the old ones, those on the
 * axis shared and kept on it, and new curves on them; a circle's copy is `equal` to it.
 */
export function mirrorItem(d: Drawing, at: Positions, axis: string, item: { kind: "point" | "curve"; id: string }): Planned {
  const line = d.curves[axis];
  const g = geometry(d, axis, at);
  if (!line || g?.kind !== "line") return "the mirror line is a line";
  if (item.kind === "curve" && item.id === axis) return "that is the mirror line: pick what to mirror";
  const curve = item.kind === "curve" ? d.curves[item.id] : undefined;
  if (item.kind === "curve" && (!curve || curve.kind === "curve" || curve.kind === "project")) return "only lines, arcs, circles and points are mirrored";
  const u = unit(sub(g.to, g.from));
  const mirrored = (p: P2): P2 => sub(mul(add(g.from, mul(u, dot(sub(p, g.from), u))), 2), p);
  const partners = new Map<string, string>();
  for (const c of d.constraints) {
    if (c.kind !== "symmetric" || c.refs[2] !== axis) continue;
    partners.set(c.refs[0]!, c.refs[1]!);
    partners.set(c.refs[1]!, c.refs[0]!);
  }
  const fixed = projectedPoints(d);
  const ids = idsOf(d);
  const points: Record<string, P2> = {};
  const constraints: string[] = [];
  const onAxis = (p: string) => offCarrier(g, at.points[p]! as P2) <= TOL;
  const partner = (p: string): string => {
    if (onAxis(p)) {
      if (!fixed.has(p) && !isOn(d, p, axis)) constraints.push(`on(${q(p)}, ${q(axis)})`);
      return p;
    }
    const existing = partners.get(p);
    if (existing !== undefined) return existing;
    const id = freshId(ids, "p");
    points[id] = mirrored(at.points[p]! as P2);
    partners.set(p, id);
    constraints.push(`symmetric(${q(p)}, ${q(id)}, ${q(axis)})`);
    return id;
  };
  if (!curve) {
    if (onAxis(item.id)) return "it is on the mirror line";
    if (partners.has(item.id)) return "it is mirrored already";
    const id = partner(item.id);
    return { change: { add: { points, constraints } }, made: [[points[id]!, points[id]!]], gone: [] };
  }
  const own = curve.points as string[];
  const to = own.map(partner);
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
  // A line and a circle are the same either way round; an arc runs the other way round mirrored.
  const wanted = curve.kind === "arc" ? [to[0]!, to[2]!, to[1]!] : to;
  const twin = Object.values(d.curves).some((c) => c.kind === curve.kind && (c.kind === "arc" ? c.points.every((p, i) => p === wanted[i]) : same(c.points as string[], wanted) && (c.kind !== "circle" || curve.kind !== "circle" || Math.abs(c.radius - curve.radius) <= TOL)));
  if (twin) return same(own, to) ? "it mirrors onto itself" : "it is mirrored already";
  const copy = freshId(ids, curve.kind);
  const radius = curve.kind === "circle" ? (at.radii[item.id] ?? curve.radius) : 0;
  const construction = curve.construction ? { construction: true } : {};
  const made = (curve.kind === "circle" ? { kind: "circle", points: [wanted[0]!], radius, ...construction } : { kind: curve.kind, points: wanted, ...construction }) as DrawingCurve;
  if (curve.kind === "circle") constraints.push(`equal(${q(item.id)}, ${q(copy)})`);
  return { change: { add: { points, curves: { [copy]: printCurve(made) }, constraints } }, made: [(curvePoints(d, item.id, at) ?? []).map(mirrored)], gone: [] };
}

// ---------- removing a projection ----------

/**
 * Removes projected curves `ids`: curves and constraints on their points stay, on points of their
 * own where the projections' were; constraints on the curves themselves go. `also` is what goes in
 * the same change, curves and constraints, which isn't left on a point.
 */
export function detach(d: Drawing, at: Positions, ids: string | readonly string[], also: { curves?: ReadonlySet<string>; constraints?: ReadonlySet<number> } = {}): Change {
  const removed = new Set(typeof ids === "string" ? [ids] : ids);
  const goneCurves = new Set([...removed, ...(also.curves ?? [])]);
  const taken = idsOf(d);
  const points: Record<string, P2> = {};
  const rewire: { curve: string; from: string; to: string }[] = [];
  const rename: { index: number; from: string; to: string }[] = [];
  const unpair: { index: number; copy: string }[] = [];
  const constraints: number[] = [];
  d.constraints.forEach((c, index) => {
    if (c.kind === "offset") {
      const lost = offsetPairs(c).filter(([copy, original]) => goneCurves.has(copy) || goneCurves.has(original));
      if (lost.length && lost.length === c.refs.length / 2) constraints.push(index);
      else unpair.push(...lost.map(([copy]) => ({ index, copy })));
    } else if (c.refs.some((r) => goneCurves.has(r)) || also.constraints?.has(index)) constraints.push(index);
  });
  for (const id of removed) {
    for (const point of d.curves[id]!.points as string[]) {
      const curves = Object.entries(d.curves).filter(([other, c]) => !goneCurves.has(other) && (c.points as string[]).includes(point));
      const on = d.constraints.flatMap((c, i) => (!constraints.includes(i) && c.refs.includes(point) ? [i] : []));
      if (!curves.length && !on.length) continue;
      const own = freshId(taken, "p");
      points[own] = at.points[point]! as P2;
      for (const [other] of curves) rewire.push({ curve: other, from: point, to: own });
      for (const index of on) rename.push({ index, from: point, to: own });
    }
  }
  return { add: { points }, rewire, rename, unpair, remove: { curves: [...removed], constraints } };
}

/**
 * Removes curves `ids`, a chain's, in one change: what deleting them takes, and for the projected
 * ones what removing a projection takes, which leaves what is drawn on their points.
 */
export function removeCurves(d: Drawing, at: Positions, code: DrawingCode, ids: readonly string[]): Change {
  const projected = ids.filter((id) => code.projections.has(id));
  const gone = deletion(code, ids.filter((id) => !code.projections.has(id)).map((id) => ({ kind: "curve", id })));
  if (!projected.length) return { remove: { points: [...gone.points], curves: [...gone.curves], constraints: [...gone.constraints] }, unpair: gone.unpaired };
  const detached = detach(d, at, projected, gone);
  const constraints = new Set([...gone.constraints, ...(detached.remove?.constraints ?? [])]);
  const unpair = new Map([...gone.unpaired, ...(detached.unpair ?? [])].map((x) => [`${x.index}:${x.copy}`, x]));
  return { ...detached, unpair: [...unpair.values()], remove: { points: [...gone.points], curves: [...gone.curves, ...projected], constraints: [...constraints] } };
}
