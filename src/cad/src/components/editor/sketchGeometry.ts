/**
 * What the sketch mode draws of a drawing (research/28, "The sketch mode"), on its plane: its curves
 * as polylines, the glyphs of its constraints beside what they constrain, and its dimensions' lines
 * and labels. Plain geometry in the plane's coordinates; the overlay projects it.
 */
import { curveAt, isDimension, type Drawing, type DrawingConstraint, type Positions } from "@patchwork-cad/features/drawing";

export type P2 = [number, number];
export type P3 = [number, number, number];

export interface Frame {
  origin: P3;
  normal: P3;
  xDir: P3;
}

const cross3 = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A point of the plane in world coordinates. */
export const onPlane = (f: Frame, [u, v]: P2): P3 => {
  const y = cross3(f.normal, f.xDir);
  return [0, 1, 2].map((i) => f.origin[i]! + f.xDir[i]! * u + y[i]! * v) as P3;
};

/** A world point's coordinates on the plane. */
export const inPlane = (f: Frame, p: P3): P2 => {
  const d: P3 = [p[0] - f.origin[0], p[1] - f.origin[1], p[2] - f.origin[2]];
  return [dot3(d, f.xDir), dot3(d, cross3(f.normal, f.xDir))];
};

const add = (a: P2, b: P2): P2 => [a[0] + b[0], a[1] + b[1]];
const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const mul = (a: P2, k: number): P2 => [a[0] * k, a[1] * k];
const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const len = (a: P2) => Math.hypot(a[0], a[1]);
const unit = (a: P2): P2 => mul(a, 1 / (len(a) || 1));
const perp = (a: P2): P2 => [-a[1], a[0]];
const mid = (a: P2, b: P2): P2 => mul(add(a, b), 0.5);
/** The segments of a polyline. */
const chain = (pts: P2[]): [P2, P2][] => pts.slice(1).map((p, i) => [pts[i]!, p]);
/** Points along the circle about `center` from angle `from` to `to`, either way round. */
const arcPoints = (center: P2, r: number, from: number, to: number): P2[] => {
  const n = Math.max(4, Math.ceil(Math.abs(to - from) / (Math.PI / 24)));
  return Array.from({ length: n + 1 }, (_, i) => add(center, mul([Math.cos(from + ((to - from) * i) / n), Math.sin(from + ((to - from) * i) / n)], r)));
};

/** Whether `p` is a place on the plane: two finite numbers. A drawing being written can have points that aren't, or curves on points it hasn't. */
export const isPlace = (p: unknown): p is P2 => Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === "number" && Number.isFinite(x));

/** Whether a curve can be drawn at `at`: its points are places, and a circle's radius a size. */
const drawable = (d: Drawing, id: string, at: Positions) => {
  const c = d.curves[id];
  return !!c && Array.isArray(c.points) && c.points.every((p) => isPlace(at.points[p])) && (c.kind !== "circle" || Number.isFinite(at.radii[id] ?? c.radius));
};

/** A curve as points along it, on the plane; undefined if it can't be drawn. */
export function curvePoints(d: Drawing, id: string, at: Positions): P2[] | undefined {
  if (!drawable(d, id, at)) return undefined;
  const g = curveAt(d, id, at);
  if (g.kind === "line") return [g.from, g.to];
  if (g.kind === "curve") return g.points.length ? g.points : undefined;
  const [from, to] = g.kind === "circle" ? [0, 2 * Math.PI] : [g.start, g.end];
  const n = Math.max(8, Math.ceil((to - from) / (Math.PI / 48)));
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = from + ((to - from) * i) / n;
    return [g.center[0] + g.radius * Math.cos(t), g.center[1] + g.radius * Math.sin(t)] as P2;
  });
}

/** Where on a curve its glyphs go, and which way out of it: a line's middle, an arc's, a circle's top. */
function anchorOf(d: Drawing, id: string, at: Positions): { point: P2; out: P2; along: [P2, P2] } {
  const g = curveAt(d, id, at);
  if (g.kind === "line") return { point: mid(g.from, g.to), out: unit(perp(sub(g.to, g.from))), along: [g.from, g.to] };
  if (g.kind === "curve") {
    const [a, b]: [P2, P2] = [g.points[0] ?? [0, 0], g.points.at(-1) ?? [0, 0]];
    return { point: g.points[Math.floor(g.points.length / 2)] ?? a, out: [0, 1], along: [a, b] };
  }
  const t = g.kind === "circle" ? Math.PI / 2 : (g.start + g.end) / 2;
  const out: P2 = [Math.cos(t), Math.sin(t)];
  const across: P2 = [g.radius, 0];
  return { point: add(g.center, mul(out, g.radius)), out, along: [sub(g.center, across), add(g.center, across)] };
}

/** The extent of a drawing's points and circles at positions `at`, and of places `also`, e.g. its labels; of what can be drawn only. */
export function extentOf(d: Drawing, at: Positions, also: P2[] = []): { min: P2; max: P2 } | undefined {
  const pts: P2[] = [...Object.values(at.points).filter(isPlace).map((p): P2 => [p[0], p[1]]), ...also.filter(isPlace)];
  for (const [id, c] of Object.entries(d.curves)) {
    if ((c.kind !== "circle" && c.kind !== "curve") || !drawable(d, id, at)) continue;
    const g = curveAt(d, id, at);
    if (g.kind === "circle") pts.push(add(g.center, [g.radius, g.radius]), sub(g.center, [g.radius, g.radius]));
    else if (g.kind === "curve") pts.push(...g.points);
  }
  if (!pts.length) return undefined;
  return { min: [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))], max: [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))] };
}

/**
 * What a sketch shows on its plane, which the sketch mode looks at: its drawing with its labels, which may be placed
 * away from what they measure; an empty one shows the face it is on, else the plane around its origin.
 */
export function shownExtent(d: Drawing, at: Positions, face?: { min: P2; max: P2 }): { min: P2; max: P2 } {
  const labels = d.constraints.flatMap((c) => (isPlace(c?.at) ? [c.at] : []));
  return extentOf(d, at, labels) ?? face ?? { min: [-10, -10], max: [10, 10] };
}

/** A glyph of a relation (`fix`, `horizontal`, …): what it shows and where, beside a curve or a point, the `out` way from it. */
export interface Glyph {
  index: number;
  symbol: string;
  at: P2;
  out: P2;
  /** Its place in the stack of glyphs at the same spot, from 0. */
  stack: number;
  /** The ends of the curve it is beside, or its chord, by whose length on the screen it shows. */
  along?: [P2, P2];
}

const SYMBOLS: Record<string, string> = {
  fix: "⚲",
  horizontal: "H",
  vertical: "V",
  parallel: "∥",
  perpendicular: "⊥",
  collinear: "⋯",
  equal: "=",
  tangent: "T",
  on: "⊙",
  midpoint: "△",
  symmetric: "⇔",
};

/** The glyphs of a drawing's relations: one beside each curve a relation of curves takes, else beside its first point. */
export function glyphsOf(d: Drawing, at: Positions): Glyph[] {
  const out: Glyph[] = [];
  const stacks = new Map<string, number>();
  const place = (index: number, symbol: string, key: string, where: { point: P2; out: P2; along?: [P2, P2] }) => {
    const stack = stacks.get(key) ?? 0;
    stacks.set(key, stack + 1);
    out.push({ index, symbol, at: where.point, out: where.out, stack, ...(where.along ? { along: where.along } : {}) });
  };
  d.constraints.forEach((c, index) => {
    if (typeof c !== "object" || c === null || isDimension(c) || !Array.isArray(c.refs)) return;
    const symbol = SYMBOLS[c.kind] ?? "?";
    const points = c.refs.filter((r) => Object.hasOwn(d.points, r));
    const curves = c.refs.filter((r) => Object.hasOwn(d.curves, r));
    // A relation of a point with a curve shows at the point; one of curves at each of them.
    if (points.length && (c.kind === "on" || c.kind === "midpoint" || c.kind === "fix" || !curves.length)) {
      const p = at.points[points[0]!];
      if (isPlace(p)) place(index, symbol, `point:${points[0]}`, { point: [p[0], p[1]], out: [0.7071, 0.7071] });
      return;
    }
    for (const id of curves.slice(0, c.kind === "symmetric" ? 1 : 2)) if (drawable(d, id, at)) place(index, symbol, `curve:${id}`, anchorOf(d, id, at));
  });
  return out;
}

/** A dimension as drawn: its lines (its extension lines to what it measures among them), arrowheads at the ends of its line, and its label's place, on the plane. */
export interface DimensionShape {
  index: number;
  lines: [P2, P2][];
  /** Arrowheads: their tips, and a point they point away from. */
  arrows: [P2, P2][];
  label: P2;
  text: string;
  driven: boolean;
}

const format = (x: number) => String(Number(x.toFixed(2)) + 0);

/** The text of a dimension's label, from its value as solved: `40`, `R 4`, `⌀ 8`, `30°`; driven in brackets, an expression's with ƒ. */
export function labelText(c: DrawingConstraint, value: number | undefined, expression: boolean): string {
  const v = value === undefined || !Number.isFinite(value) ? "?" : format(value);
  const text = c.kind === "radius" ? `R ${v}` : c.kind === "diameter" ? `⌀ ${v}` : c.kind === "angle" ? `${v}°` : v;
  if (!("value" in c)) return `(${text})`;
  return expression ? `ƒ ${text}` : text;
}

/** How far a dimension's label stands off what it measures, where it has no `at`: a tenth of the drawing's size. */
export const standoffOf = (d: Drawing, at: Positions): number => {
  const e = extentOf(d, at);
  return e ? Math.max(1, 0.1 * Math.max(e.max[0] - e.min[0], e.max[1] - e.min[1])) : 5;
};

/**
 * A linear dimension between `a` and `b`, its line offset along `n` to pass through `label`: lines out from each
 * along `n` a little past it, the line between them with arrows, and on to the label where that lies beyond them.
 */
function linear(a: P2, b: P2, n: P2, label: P2, ext: number): Pick<DimensionShape, "lines" | "arrows" | "label"> {
  const [oa, ob] = [dot(sub(label, a), n), dot(sub(label, b), n)];
  const [A, B] = [add(a, mul(n, oa)), add(b, mul(n, ob))];
  const lines: [P2, P2][] = [[a, add(A, mul(n, (Math.sign(oa) || 1) * ext))], [b, add(B, mul(n, (Math.sign(ob) || 1) * ext))], [A, B]];
  const along = sub(B, A);
  const t = dot(sub(label, A), along) / (dot(along, along) || 1);
  if (t < 0) lines.push([A, label]);
  else if (t > 1 || !dot(along, along)) lines.push([B, label]);
  return { lines, arrows: [[A, B], [B, A]], label };
}

/**
 * Where a dimension's line meets the circle of an arc running anticlockwise from angle `start` to `end` at angle `t`:
 * the angles from the arc's nearer end to there, which the extension arc runs along; undefined where `t` is on the arc.
 */
export function extensionArc(start: number, end: number, t: number): [number, number] | undefined {
  const full = 2 * Math.PI;
  const tol = 1e-9;
  const a = (((t - start) % full) + full) % full;
  const [past, before] = [a - (end - start), full - a];
  if (past <= tol || before <= tol) return undefined;
  return past <= before ? [end, end + past] : [start, start - before];
}

/** The lines of dimension `index` at positions `at`, its label at its `at` or where it goes without one; undefined if it can't be drawn. */
export function dimensionOf(d: Drawing, index: number, at: Positions, value: number | undefined, expression: boolean, standoff: number): DimensionShape | undefined {
  const shape = shapeOf(d, index, at, value, expression, standoff);
  const places = shape ? [shape.label, ...shape.lines.flat(), ...shape.arrows.flat()] : [];
  return shape && places.every(isPlace) ? shape : undefined;
}

function shapeOf(d: Drawing, index: number, at: Positions, value: number | undefined, expression: boolean, standoff: number): DimensionShape | undefined {
  const c = d.constraints[index];
  if (typeof c !== "object" || c === null || !isDimension(c)) return undefined;
  const kindOf = (r: string) => (Object.hasOwn(d.points, r) ? "point" : d.curves[r]?.kind);
  const point = (r: string): P2 | undefined => (isPlace(at.points[r]) ? [at.points[r]![0], at.points[r]![1]] : undefined);
  const base = { index, text: labelText(c, value, expression), driven: !("value" in c) };
  const given: P2 | undefined = isPlace(c.at) ? [c.at[0], c.at[1]] : undefined;
  const ext = standoff * 0.15;
  try {
    if (c.kind === "distance" || c.kind === "horizontalDistance" || c.kind === "verticalDistance") {
      const [ra, rb] = c.refs as [string, string];
      const [ka, kb] = [kindOf(ra), kindOf(rb)];
      if (ka === "point" && kb === "point") {
        const a = point(ra)!;
        const b = point(rb)!;
        if (c.kind === "distance") {
          const n = perp(len(sub(b, a)) > 1e-12 ? unit(sub(b, a)) : [1, 0]);
          return { ...base, ...linear(a, b, n, given ?? add(mid(a, b), mul(n, standoff)), ext) };
        }
        if (c.kind === "horizontalDistance") return { ...base, ...linear(a, b, [0, 1], given ?? [(a[0] + b[0]) / 2, Math.max(a[1], b[1]) + standoff], ext) };
        return { ...base, ...linear(a, b, [1, 0], given ?? [Math.max(a[0], b[0]) + standoff, (a[1] + b[1]) / 2], ext) };
      }
      // From a point to a line, or from one line's first point to another line: along the normal, offset along the line.
      const [p, l] = ka === "point" ? [point(ra)!, rb] : kb === "point" ? [point(rb)!, ra] : [point(d.curves[ra]!.points[0])!, rb];
      const g = curveAt(d, l, at);
      if (g.kind !== "line") return undefined;
      const u = unit(sub(g.to, g.from));
      const foot = add(g.from, mul(u, dot(sub(p, g.from), u)));
      return { ...base, ...linear(p, foot, u, given ?? add(mid(p, foot), mul(u, standoff * 0.5)), ext) };
    }
    if (c.kind === "radius" || c.kind === "diameter") {
      const g = curveAt(d, c.refs[0]!, at);
      if (g.kind === "line" || g.kind === "curve") return undefined;
      const dir = given ? unit(sub(given, g.center)) : unit([1, 1]);
      const rim = add(g.center, mul(dir, g.radius));
      const label = given ?? add(g.center, mul(dir, g.radius + standoff * 0.5));
      const far = add(g.center, mul(dir, Math.max(g.radius, len(sub(label, g.center)))));
      // Where the line meets the circle off the arc's span, the circle runs on to it from the arc's nearer end, as an angle's arc does.
      const reach: [P2, P2][] = [];
      if (g.kind === "arc" && g.radius > 0 && len(dir) > 1e-12) {
        const t = Math.atan2(dir[1], dir[0]);
        for (const touch of c.kind === "radius" ? [t] : [t, t + Math.PI]) {
          const run = extensionArc(g.start, g.end, touch);
          if (run) reach.push(...chain(arcPoints(g.center, g.radius, ...run)));
        }
      }
      if (c.kind === "radius") return { ...base, lines: [[g.center, far], ...reach], arrows: [[rim, g.center]], label };
      const other = sub(g.center, mul(dir, g.radius));
      return { ...base, lines: [[other, far], ...reach], arrows: [[rim, g.center], [other, g.center]], label };
    }
    // An offset's: from its first copy to its original, along their normal.
    if (c.kind === "offset") {
      const [a, b] = [curveAt(d, c.refs[0]!, at), curveAt(d, c.refs[1]!, at)];
      if (a.kind === "line" && b.kind === "line") {
        const m = mid(a.from, a.to);
        const u = unit(sub(b.to, b.from));
        const foot = add(b.from, mul(u, dot(sub(m, b.from), u)));
        return { ...base, ...linear(m, foot, u, given ?? add(mid(m, foot), mul(u, standoff * 0.5)), ext) };
      }
      if ((a.kind !== "arc" && a.kind !== "circle") || (b.kind !== "arc" && b.kind !== "circle")) return undefined;
      const middle = a.kind === "arc" ? (a.start + a.end) / 2 : Math.PI / 4;
      const dir: P2 = given ? unit(sub(given, a.center)) : [Math.cos(middle), Math.sin(middle)];
      const [from, to] = [add(b.center, mul(dir, b.radius)), add(a.center, mul(dir, a.radius))];
      const label = given ?? add(a.center, mul(dir, Math.max(a.radius, b.radius) + standoff * 0.5));
      return { ...base, lines: [[from, to], [to, label]], arrows: [[from, to], [to, from]], label };
    }
    if (c.kind === "angle") {
      const [l1, l2] = c.refs.map((r) => curveAt(d, r, at)) as [ReturnType<typeof curveAt>, ReturnType<typeof curveAt>];
      if (l1.kind !== "line" || l2.kind !== "line") return undefined;
      const d1 = sub(l1.to, l1.from);
      const d2 = sub(l2.to, l2.from);
      const denom = d1[0] * d2[1] - d1[1] * d2[0];
      // Where the lines meet, or between them if they are parallel.
      const center = Math.abs(denom) < 1e-12 ? mid(l1.from, l2.from) : add(l1.from, mul(d1, ((l2.from[0] - l1.from[0]) * d2[1] - (l2.from[1] - l1.from[1]) * d2[0]) / denom));
      const r = given ? len(sub(given, center)) : standoff * 1.5;
      const a1 = Math.atan2(d1[1], d1[0]);
      let sweep = Math.atan2(d2[1], d2[0]) - a1;
      while (sweep > Math.PI) sweep -= 2 * Math.PI;
      while (sweep < -Math.PI) sweep += 2 * Math.PI;
      const arcOf = (from: number, to: number) => arcPoints(center, r, from, to);
      const arc = arcOf(a1, a1 + sweep);
      const lines = chain(arc);
      // A leg whose arc's end lies off its line has a line on from the line's nearer end to a little past the arc, as a linear dimension's.
      for (const l of [l1, l2]) {
        if (len(sub(l.to, l.from)) < 1e-12) continue;
        const u = unit(sub(l.to, l.from));
        const [s1, s2] = [dot(sub(l.from, center), u), dot(sub(l.to, center), u)];
        const [near, far] = [Math.min(s1, s2), Math.max(s1, s2)];
        const tol = 1e-9 * Math.max(1, r);
        if (r > far + tol) lines.push([add(center, mul(u, far)), add(center, mul(u, r + ext))]);
        else if (r < near - tol) lines.push([add(center, mul(u, near)), add(center, mul(u, Math.max(0, r - ext)))]);
      }
      if (given) {
        // A label beyond the arc's ends is reached by the arc, on from the nearer end.
        const s = Math.sign(sweep) || 1;
        let t = (Math.atan2(given[1] - center[1], given[0] - center[0]) - a1) * s;
        while (t < -Math.PI + Math.abs(sweep) / 2) t += 2 * Math.PI;
        while (t > Math.PI + Math.abs(sweep) / 2) t -= 2 * Math.PI;
        const beyond = t < 0 ? arcOf(a1, a1 + t * s) : t > Math.abs(sweep) ? arcOf(a1 + sweep, a1 + t * s) : [];
        lines.push(...chain(beyond));
      }
      return { ...base, lines, arrows: [[arc[0]!, arc[1]!], [arc.at(-1)!, arc.at(-2)!]], label: given ?? add(center, mul([Math.cos(a1 + sweep / 2), Math.sin(a1 + sweep / 2)], r)) };
    }
  } catch {
    return undefined;
  }
  return undefined;
}
