/**
 * Sketch profiles' curves as data: paths of lines, Bézier curves, B-splines and elliptical arcs, and
 * the geometry of them that needs no kernel, so that an editor can draw them without loading it.
 */

export type Point = [number, number];

export type Curve =
  /** A straight line to `to`. */
  | { kind: "line"; to: Point }
  /** A quadratic (one control point) or cubic (two) Bézier curve to `to`, or of a higher degree, e.g. a projected edge. */
  | { kind: "bezier"; controls: Point[]; to: Point }
  /**
   * A B-spline from its first pole to its last, `to`, its distinct knots with how often each counts,
   * and its poles' weights if it is rational, e.g. a projected edge (research/28).
   */
  | { kind: "spline"; poles: Point[]; knots: number[]; multiplicities: number[]; degree: number; weights?: number[]; to: Point }
  /**
   * An elliptical arc, `center + u cos t + v sin t` for t from `from` to `to` (radians, `to` less than
   * `from` for the other direction): a circle where `u` and `v` are perpendicular and as long.
   */
  | { kind: "arc"; center: Point; u: Point; v: Point; from: number; to: number };

/** A curve with the id that the side face it sweeps is named by (`extrude1.side["leaf.3"]`). */
export interface Segment {
  id: string;
  curve: Curve;
}

/** Segments one after another from `start`. A closed path is a loop: it ends where it starts, and regions inside it are named by its id. */
export interface Path {
  id: string;
  start: Point;
  segments: Segment[];
  closed: boolean;
}

/** Closed paths that are filled together by a rule, as an SVG element's subpaths are; what a sketch's `filled` selects. */
export interface Fill {
  loops: string[];
  rule: "nonzero" | "evenodd";
}

export const arcAt = (c: Extract<Curve, { kind: "arc" }>, t: number): Point => [c.center[0] + c.u[0] * Math.cos(t) + c.v[0] * Math.sin(t), c.center[1] + c.u[1] * Math.cos(t) + c.v[1] * Math.sin(t)];

export const endOf = (c: Curve): Point => (c.kind === "arc" ? arcAt(c, c.to) : c.to);

const len2 = (p: Point) => Math.hypot(p[0], p[1]);
const sub2 = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];

function bezierAt(poles: Point[], t: number): Point {
  let pts = poles;
  while (pts.length > 1) pts = pts.slice(1).map((p, i) => [pts[i]![0] + (p[0] - pts[i]![0]) * t, pts[i]![1] + (p[1] - pts[i]![1]) * t]);
  return pts[0]!;
}

/** A B-spline's point at parameter `t`, by de Boor's algorithm, on homogeneous coordinates if it is rational. */
function splineAt(c: Extract<Curve, { kind: "spline" }>, flat: readonly number[], t: number): Point {
  const p = c.degree;
  let k = p;
  while (k < c.poles.length - 1 && t >= flat[k + 1]!) k++;
  const d = Array.from({ length: p + 1 }, (_, j): [number, number, number] => {
    const i = k - p + j;
    const w = c.weights?.[i] ?? 1;
    return [c.poles[i]![0] * w, c.poles[i]![1] * w, w];
  });
  for (let r = 1; r <= p; r++)
    for (let j = p; j >= r; j--) {
      const i = k - p + j;
      const span = flat[i + p - r + 1]! - flat[i]!;
      const a = span ? (t - flat[i]!) / span : 0;
      d[j] = [(1 - a) * d[j - 1]![0] + a * d[j]![0], (1 - a) * d[j - 1]![1] + a * d[j]![1], (1 - a) * d[j - 1]![2] + a * d[j]![2]];
    }
  const [x, y, w] = d[p]!;
  return [x / w, y / w];
}

/** An ellipse by its axes: semi-axes `a` ≥ `b`, the major one running in direction `angle` (radians) from `center`. */
export interface Ellipse {
  center: Point;
  a: number;
  b: number;
  angle: number;
}

/**
 * The axes of the ellipse of elliptical arc `c`, `center + u cos t + v sin t`, whose `u` and `v` are conjugate semi-diameters:
 * the sum of their squares is a² + b², and the area of their parallelogram is ab.
 */
export function ellipseOf(c: Extract<Curve, { kind: "arc" }>): Ellipse {
  const [[ux, uy], [vx, vy]] = [c.u, c.v];
  const [sxx, syy, sxy] = [ux * ux + vx * vx, uy * uy + vy * vy, ux * uy + vx * vy];
  // The directions that u uᵀ + v vᵀ stretches most: the major axis.
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const [sum, area] = [sxx + syy, Math.abs(ux * vy - uy * vx)];
  const [plus, minus] = [Math.sqrt(sum + 2 * area), Math.sqrt(Math.max(0, sum - 2 * area))];
  return { center: c.center, a: (plus + minus) / 2, b: (plus - minus) / 2, angle };
}

/** Where `p` is relative to ellipse `e` on its own axes: along the major one, and across it. */
export function onEllipseAxes(e: Ellipse, p: Point): Point {
  const [x, y] = [p[0] - e.center[0], p[1] - e.center[1]];
  const [cos, sin] = [Math.cos(e.angle), Math.sin(e.angle)];
  return [x * cos + y * sin, -x * sin + y * cos];
}

/** How far `p` is from ellipse `e`, to first order: exact in the limit, as near as the solver gets it, and the minor semi-axis at the centre, where the ellipse's own equation has no slope. */
export function distanceToEllipse(e: Ellipse, p: Point): number {
  const [x, y] = onEllipseAxes(e, p);
  const g = (x * x) / (e.a * e.a) + (y * y) / (e.b * e.b) - 1;
  const slope = Math.hypot((2 * x) / (e.a * e.a), (2 * y) / (e.b * e.b));
  return slope > 0 ? Math.abs(g) / slope : e.b;
}

/** The direction ellipse `e` runs in counterclockwise at `p`, on or near it; not a unit vector. */
export function runOnEllipse(e: Ellipse, p: Point): Point {
  const [x, y] = onEllipseAxes(e, p);
  const [tx, ty] = [(-e.a * y) / e.b, (e.b * x) / e.a];
  const [cos, sin] = [Math.cos(e.angle), Math.sin(e.angle)];
  return [tx * cos - ty * sin, tx * sin + ty * cos];
}

type Spline = Extract<Curve, { kind: "spline" }>;

/** The parameters a B-spline is defined for, from its first knot to its last. */
export const splineDomain = (c: Spline): [number, number] => [c.knots[0]!, c.knots[c.knots.length - 1]!];

/** A B-spline's point at parameter `t` of its domain. */
export const splinePoint = (c: Spline, t: number): Point =>
  splineAt(
    c,
    c.knots.flatMap((k, i) => Array.from({ length: c.multiplicities[i]! }, () => k)),
    t,
  );

/**
 * The point of B-spline `c` nearest `p`, within its domain, with its parameter and how far it is: sampled in each span between
 * knots, where the curve may turn sharply, then each sample nearer than its neighbours narrowed down.
 */
export function nearestOnSpline(c: Spline, p: Point): { t: number; at: Point; distance: number } {
  const flat = c.knots.flatMap((k, i) => Array.from({ length: c.multiplicities[i]! }, () => k));
  const dist = (t: number) => len2(sub2(splineAt(c, flat, t), p));
  const ts = c.knots.slice(1).flatMap((k, i) => Array.from({ length: 32 }, (_, j) => c.knots[i]! + ((k - c.knots[i]!) * j) / 32));
  ts.push(c.knots[c.knots.length - 1]!);
  const ds = ts.map(dist);
  let best = { t: ts[0]!, distance: Infinity };
  for (let i = 0; i < ts.length; i++) {
    if ((i > 0 && ds[i]! > ds[i - 1]!) || (i < ts.length - 1 && ds[i]! > ds[i + 1]!)) continue;
    // Golden section between the neighbours.
    let [lo, hi] = [ts[Math.max(0, i - 1)]!, ts[Math.min(ts.length - 1, i + 1)]!];
    const phi = (Math.sqrt(5) - 1) / 2;
    for (let n = 0; n < 80 && hi - lo > 1e-14 * (1 + Math.abs(hi)); n++) {
      const [x1, x2] = [hi - phi * (hi - lo), lo + phi * (hi - lo)];
      if (dist(x1) <= dist(x2)) hi = x2;
      else lo = x1;
    }
    const middle = (lo + hi) / 2;
    const [t, distance] = dist(middle) < ds[i]! ? [middle, dist(middle)] : [ts[i]!, ds[i]!];
    if (distance < best.distance) best = { t, distance };
  }
  return { t: best.t, at: splineAt(c, flat, best.t), distance: best.distance };
}

/** Points along a curve after `from`, its end last: enough that the polyline is within about `tolerance` of it. */
export function sampleCurve(from: Point, c: Curve, tolerance: number): Point[] {
  if (c.kind === "line") return [c.to];
  if (c.kind === "bezier" || c.kind === "spline") {
    const poles = c.kind === "spline" ? c.poles : [from, ...c.controls, c.to];
    const hull = poles.slice(1).reduce((s, p, i) => s + len2(sub2(p, poles[i]!)), 0);
    const n = Math.min(256, Math.max(4, Math.ceil(Math.sqrt(hull / Math.max(tolerance, 1e-9)))));
    if (c.kind === "bezier") return Array.from({ length: n }, (_, i) => bezierAt(poles, (i + 1) / n));
    const flat = c.knots.flatMap((k, i) => Array.from({ length: c.multiplicities[i]! }, () => k));
    // Within each span between knots, where the curve may turn sharply.
    const spans = c.knots.slice(1).map((k, i) => [c.knots[i]!, k] as const);
    const each = Math.max(2, Math.ceil(n / spans.length));
    const out = spans.flatMap(([a, b]) => Array.from({ length: each }, (_, i) => splineAt(c, flat, a + ((b - a) * (i + 1)) / each)));
    out[out.length - 1] = c.to;
    return out;
  }
  const r = Math.max(len2(c.u), len2(c.v));
  // A chord of angle a is within r (1 - cos(a/2)) of its arc.
  const step = r > tolerance ? 2 * Math.acos(Math.max(-1, 1 - tolerance / r)) : Math.PI / 2;
  const n = Math.min(512, Math.max(4, Math.ceil(Math.abs(c.to - c.from) / step)));
  return Array.from({ length: n }, (_, i) => arcAt(c, c.from + ((c.to - c.from) * (i + 1)) / n));
}

export function samplePath(p: Path, tolerance: number): Point[] {
  const out: Point[] = [p.start];
  let at = p.start;
  for (const s of p.segments) {
    out.push(...sampleCurve(at, s.curve, tolerance));
    at = endOf(s.curve);
  }
  return out;
}

/** The extent of paths' points, control points included, which contain their curves. */
export function extentOf(paths: readonly Path[]): { min: Point; max: Point } | undefined {
  const pts = paths.flatMap((p) => [
    p.start,
    ...p.segments.flatMap((s) => (s.curve.kind === "arc" ? sampleCurve(p.start, s.curve, Infinity) : s.curve.kind === "bezier" ? [...s.curve.controls, s.curve.to] : s.curve.kind === "spline" ? s.curve.poles : [s.curve.to])),
  ]);
  if (!pts.length) return undefined;
  const min: Point = [Infinity, Infinity];
  const max: Point = [-Infinity, -Infinity];
  for (const [x, y] of pts) {
    min[0] = Math.min(min[0], x);
    min[1] = Math.min(min[1], y);
    max[0] = Math.max(max[0], x);
    max[1] = Math.max(max[1], y);
  }
  return { min, max };
}

/** A path run the other way round: from its end, each curve reversed. */
export function reversed(p: Path): Path {
  const starts: Point[] = [];
  let at = p.start;
  for (const s of p.segments) {
    starts.push(at);
    at = endOf(s.curve);
  }
  const back = (c: Curve, to: Point): Curve => {
    if (c.kind === "line") return { kind: "line", to };
    if (c.kind === "bezier") return { kind: "bezier", controls: [...c.controls].reverse(), to };
    if (c.kind === "arc") return { ...c, from: c.to, to: c.from };
    const [first, last] = [c.knots[0]!, c.knots.at(-1)!];
    return { ...c, poles: [...c.poles].reverse(), knots: c.knots.map((k) => first + last - k).reverse(), multiplicities: [...c.multiplicities].reverse(), ...(c.weights ? { weights: [...c.weights].reverse() } : {}), to };
  };
  return { ...p, start: at, segments: p.segments.map((s, i) => ({ id: s.id, curve: back(s.curve, starts[i]!) })).reverse() };
}
