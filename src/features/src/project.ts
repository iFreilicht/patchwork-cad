/**
 * Projected geometry (research/28, "Projected geometry"): a drawing's `project(body, edge)` curves,
 * model edges projected onto the sketch's plane in every build, as curves of their own whose points
 * are fixed.
 */
import type { Curve, Point } from "./curves.ts";
import type { Drawing, DrawingCurve } from "./drawing.ts";
import { Body, expectBody, FeatureError, type FeatureContext, type Frame, type RefDiagnostic } from "./feature.ts";
import { cross, dot, sub, type Vec } from "./geom.ts";
import { oc, type Shape } from "./oc.ts";
import { Ref } from "./refs.ts";

/** An edge on a plane: one of a drawing's curves, or, where it is none, a curve of its own, or a point for an edge seen end on. */
export type Projected =
  | { kind: "line"; from: Point; to: Point }
  | { kind: "circle"; center: Point; radius: number }
  /** Counterclockwise from `from` to `to`. */
  | { kind: "arc"; center: Point; from: Point; to: Point }
  | { kind: "curve"; center?: Point; start: Point; segment: Curve; closed: boolean }
  | { kind: "point"; at: Point };

/** Shorter than OCCT's Precision::Confusion(), lengths are nothing. */
const CONFUSION = 1e-7;

/** On a grid of 1e-9, as solved positions are, so that a rebuild of the same edge projects to the same (research/25). */
const rounded = (x: number) => Math.round(x * 1e9) / 1e9 + 0;

/** Edge `edge` projected onto the plane of `frame`, along its normal. */
export function projectEdge(edge: Shape, frame: Frame): Projected {
  const o = oc();
  const yDir = cross(frame.normal, frame.xDir);
  type P = { X(): number; Y(): number; Z(): number };
  const vec = (p: P): Vec => [p.X(), p.Y(), p.Z()];
  /** A direction's, or a point's, coordinates on the plane. */
  const along = (v: Vec): Point => [dot(v, frame.xDir), dot(v, yDir)];
  const on = (p: P): Point => along(sub(vec(p), frame.origin)).map(rounded) as Point;
  const near = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= CONFUSION;
  const ad = new o.BRepAdaptor_Curve(o.TopoDS.Edge(edge));
  try {
    const type = ad.GetType();
    const [first, last] = [ad.FirstParameter(), ad.LastParameter()];
    if (type === o.GeomAbs_CurveType.GeomAbs_Line) {
      const [from, to] = [on(ad.Value(first)), on(ad.Value(last))];
      return near(from, to) ? { kind: "point", at: from } : { kind: "line", from, to };
    }
    if (type === o.GeomAbs_CurveType.GeomAbs_Circle || type === o.GeomAbs_CurveType.GeomAbs_Ellipse) {
      const circular = type === o.GeomAbs_CurveType.GeomAbs_Circle;
      const conic = circular ? ad.Circle() : ad.Ellipse();
      const position = conic.Position();
      const [a, b] = circular ? [(conic as { Radius(): number }).Radius(), (conic as { Radius(): number }).Radius()] : [(conic as { MajorRadius(): number }).MajorRadius(), (conic as { MinorRadius(): number }).MinorRadius()];
      const scaled = (d: P, r: number): Point => along(vec(d)).map((x) => x * r) as Point;
      // Where it goes round: center + u cos t + v sin t, the conic's axes projected.
      const [u, v] = [scaled(position.XDirection(), a), scaled(position.YDirection(), b)];
      const center = on(conic.Location());
      const at = (t: number): Point => [rounded(center[0] + u[0] * Math.cos(t) + v[0] * Math.sin(t)), rounded(center[1] + u[1] * Math.cos(t) + v[1] * Math.sin(t))];
      const turn = u[0] * v[1] - u[1] * v[0];
      const full = last - first >= 2 * Math.PI - 1e-9;
      if (Math.abs(turn) <= 1e-9 * a * b) {
        // Seen edge on: a line, as far as its arc reaches along it.
        const e = Math.hypot(...u) >= Math.hypot(...v) ? u : v;
        const unit: Point = [e[0] / Math.hypot(...e), e[1] / Math.hypot(...e)];
        const [x, y] = [u[0] * unit[0] + u[1] * unit[1], v[0] * unit[0] + v[1] * unit[1]];
        const peak = Math.atan2(y, x);
        const extremes = [first, last];
        for (let t = peak + Math.PI * Math.ceil((first - peak) / Math.PI); t <= last + 1e-12; t += Math.PI) extremes.push(t);
        const reach = extremes.map((t) => x * Math.cos(t) + y * Math.sin(t));
        const point = (s: number): Point => [rounded(center[0] + unit[0] * s), rounded(center[1] + unit[1] * s)];
        const [from, to] = [point(Math.min(...reach)), point(Math.max(...reach))];
        return near(from, to) ? { kind: "point", at: from } : { kind: "line", from, to };
      }
      // Counterclockwise on the plane, as a drawing's arcs go.
      const [t0, t1] = turn > 0 ? [first, last] : [last, first];
      const [lu, lv] = [Math.hypot(...u), Math.hypot(...v)];
      if (Math.abs(lu - lv) <= 1e-9 * lu && Math.abs(u[0] * v[0] + u[1] * v[1]) <= 1e-9 * lu * lv) {
        return full ? { kind: "circle", center, radius: rounded(lu) } : { kind: "arc", center, from: at(t0), to: at(t1) };
      }
      return { kind: "curve", center, start: at(t0), segment: { kind: "arc", center, u: u.map(rounded) as Point, v: v.map(rounded) as Point, from: t0, to: t1 }, closed: full };
    }
    // Any other curve, a Bézier, a spline, a parabola, …, as a B-spline, whose poles project with it.
    const raw = o.BRep_Tool.Curve(o.TopoDS.Edge(edge), 0, 0);
    const spline = o.GeomConvert.CurveToBSplineCurve(new o.Geom_TrimmedCurve(raw.returnValue, raw.First, raw.Last));
    if (spline.IsPeriodic()) spline.SetNotPeriodic();
    const count = spline.NbPoles();
    const poles = Array.from({ length: count }, (_, i) => on(spline.Pole(i + 1)));
    const knots = Array.from({ length: spline.NbKnots() }, (_, i) => spline.Knot(i + 1));
    const multiplicities = knots.map((_, i) => spline.Multiplicity(i + 1));
    const weights = spline.IsRational() ? Array.from({ length: count }, (_, i) => spline.Weight(i + 1)) : undefined;
    const [start, to] = [poles[0]!, poles[count - 1]!];
    if (poles.every((p) => near(p, start))) return { kind: "point", at: start };
    return { kind: "curve", start, segment: { kind: "spline", poles, knots, multiplicities, degree: spline.Degree(), ...(weights ? { weights } : {}), to }, closed: near(start, to) };
  } finally {
    ad.delete();
  }
}

/** The curve and points a projection adds as curve `id`: the points are named by the curve, `edge1.start`. */
function drawn(id: string, p: Projected, construction: boolean): { curve: DrawingCurve; points: Record<string, Point> } {
  const flags = { projected: true as const, ...(construction ? { construction: true } : {}) };
  const [start, end, center] = [`${id}.start`, `${id}.end`, `${id}.center`];
  if (p.kind === "line") return { curve: { kind: "line", points: [start, end], ...flags }, points: { [start]: p.from, [end]: p.to } };
  if (p.kind === "circle") return { curve: { kind: "circle", points: [center], radius: p.radius, ...flags }, points: { [center]: p.center } };
  if (p.kind === "arc") return { curve: { kind: "arc", points: [center, start, end], ...flags }, points: { [center]: p.center, [start]: p.from, [end]: p.to } };
  if (p.kind === "point") return { curve: { kind: "curve", points: [start], ...flags }, points: { [start]: p.at } };
  const to = p.segment.kind === "arc" ? ([0, 1].map((i) => rounded(p.segment.kind === "arc" ? p.segment.center[i]! + p.segment.u[i]! * Math.cos(p.segment.to) + p.segment.v[i]! * Math.sin(p.segment.to) : 0)) as Point) : p.segment.to;
  const points: Record<string, Point> = { ...(p.center ? { [center]: p.center } : {}), ...(p.closed ? {} : { [start]: p.start, [end]: to }) };
  return { curve: { kind: "curve", points: Object.keys(points), start: p.start, segment: p.segment, ...flags }, points };
}

/**
 * A drawing with its `project()` curves projected onto `frame`. One whose edge can't be found or
 * projected is left out and reported in `error`, as a broken reference (`curves.edge1`), so that the
 * sketch fails and an editor shows the rest of it.
 */
export function projectDrawing(d: Drawing, frame: Frame, ctx: FeatureContext): { drawing: Drawing; error?: FeatureError } {
  const entries = Object.entries(d.curves ?? {});
  if (!entries.some(([, c]) => c?.kind === "project")) return { drawing: d };
  const points: Record<string, Point> = { ...d.points };
  const curves: Record<string, DrawingCurve> = {};
  const messages: string[] = [];
  let refs: RefDiagnostic[] = [];
  for (const [id, c] of entries) {
    if (c?.kind !== "project") {
      curves[id] = c;
      continue;
    }
    try {
      const { body, edge } = c;
      if (!(edge instanceof Ref) || edge.kind !== "edge") throw new FeatureError(`curves.${id}: expected an edge of a body, project(extrude1, edge(…))`);
      expectBody(body, `curves.${id}`);
      const [shape] = ctx.resolve(body as Body, `curves.${id}`, edge, false);
      const made = drawn(id, projectEdge(shape!, frame), !!c.construction);
      for (const p of Object.keys(made.points)) if (Object.hasOwn(points, p) || Object.hasOwn(d.curves, p)) throw new FeatureError(`curves.${id}: ${p} is also written; a projection's points are named by its curve`);
      Object.assign(points, made.points);
      curves[id] = made.curve;
    } catch (error) {
      if (!(error instanceof FeatureError)) throw error;
      messages.push(error.message);
      if (error.refs.length) refs = error.refs;
    }
  }
  const drawing: Drawing = { points, curves, constraints: d.constraints };
  return messages.length ? { drawing, error: new FeatureError(messages.join("; "), refs) } : { drawing };
}

/** A drawing without the curves its sketch would project, e.g. for a sketch that can't be placed. */
export const withoutProjections = (d: Drawing): Drawing => ({ ...d, curves: Object.fromEntries(Object.entries(d.curves ?? {}).filter(([, c]) => c?.kind !== "project")) });
