/**
 * Construction geometry (research/26, "Construction geometry"): planes and axes that sketches, sweeps,
 * mirrors and patterns are placed by, beyond the origin's and the faces' and edges' own. Each is a
 * feature, so that one made from a face follows the face: an offset of a plane, a plane through an
 * axis at an angle to a plane, a plane through three points, an axis through two points, and the
 * axis where two planes meet. What they make is plain data, as `plane()` and `axis()` give.
 */
import { add, cross, dot, norm, scale, sub, unit, type Vec } from "./geom.ts";
import { defineFeature, FeatureError, markDatum, markReusable, type Datum, type Feature, type Frame } from "./feature.ts";
import type { Ref } from "./refs.ts";
import { resolveAxis, resolvePlane, type Axis, type SketchLine } from "./datums.ts";
import { schemas } from "./schema.ts";

type PlaneDatum = Extract<Datum, { normal: Vec }>;
type AxisDatum = Extract<Datum, { dir: Vec }>;

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const point = (v: unknown, param: string): Vec => {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(finite)) throw new FeatureError(`${param}: expected a point [x, y, z], got ${JSON.stringify(v) ?? String(v)}`);
  return [v[0]!, v[1]!, v[2]!];
};

/** A construction plane's feature as model code sees it: what it makes is a plane, as an origin plane is; one that failed is broken, which features that take it report. */
const makesPlane = <P extends Record<string, unknown>>(f: Feature<P, Datum>) => f as unknown as Feature<P, PlaneDatum>;
const makesAxis = <P extends Record<string, unknown>>(f: Feature<P, Datum>) => f as unknown as Feature<P, AxisDatum>;

const plane = (frame: Frame): PlaneDatum => markDatum({ kind: "plane", origin: frame.origin, normal: frame.normal, xDir: frame.xDir });
const broken = (kind: "plane" | "axis") => (_: unknown, name: string, message: string) => markDatum({ kind, name, broken: message });

/** `v` turned by `angle` radians about unit direction `d` (Rodrigues). */
const turn = (v: Vec, d: Vec, angle: number): Vec => add(add(scale(v, Math.cos(angle)), scale(cross(d, v), Math.sin(angle))), scale(d, dot(d, v) * (1 - Math.cos(angle))));

/** A plane `distance` from `plane` along its normal: an origin plane or a planar face of `planeBody`. Its sketch axes are the plane's. */
export const offsetPlane = makesPlane(markReusable(
  defineFeature<{ plane: Frame | Ref; planeBody?: unknown; distance: number }, Datum>({
    type: "offsetPlane",
    ...schemas.offsetPlane,
    fallback: broken("plane"),
    build({ plane: base, planeBody, distance }, ctx) {
      if (!finite(distance)) throw new FeatureError(`distance: expected a finite length, got ${String(distance)}`);
      const f = resolvePlane(base, planeBody, "plane", "planeBody", ctx);
      return plane({ origin: add(f.origin, scale(f.normal, distance)), normal: f.normal, xDir: f.xDir });
    },
  }),
));

/**
 * A plane through `axis`, turned by `angle` degrees from `plane` about it, counterclockwise looking
 * against the axis's direction, as Fusion's Plane at Angle. The axis lies along the plane, e.g. an
 * edge of the face it is; its x runs along the axis.
 */
export const anglePlane = makesPlane(markReusable(
  defineFeature<{ axis: Axis | SketchLine | Ref; axisBody?: unknown; plane: Frame | Ref; planeBody?: unknown; angle: number }, Datum>({
    type: "anglePlane",
    ...schemas.anglePlane,
    fallback: broken("plane"),
    build({ axis, axisBody, plane: base, planeBody, angle }, ctx) {
      if (!finite(angle)) throw new FeatureError(`angle: expected a number of degrees, got ${String(angle)}`);
      const a = resolveAxis(axis, axisBody, "axis", "axisBody", ctx);
      const f = resolvePlane(base, planeBody, "plane", "planeBody", ctx);
      if (Math.abs(dot(a.dir, f.normal)) > 1e-6) throw new FeatureError("axis: the axis crosses the plane; it has to run along it");
      return plane({ origin: a.origin, normal: unit(turn(f.normal, a.dir, (angle * Math.PI) / 180)), xDir: a.dir });
    },
  }),
));

/** The plane through three points: its origin at the first, its x towards the second, its normal by the right hand from the second to the third. */
export const pointsPlane = makesPlane(markReusable(
  defineFeature<{ a: Vec; b: Vec; c: Vec }, Datum>({
    type: "pointsPlane",
    ...schemas.pointsPlane,
    fallback: broken("plane"),
    build({ a, b, c }) {
      const [p, q, r] = [point(a, "a"), point(b, "b"), point(c, "c")];
      const n = cross(sub(q, p), sub(r, p));
      if (norm(sub(q, p)) < 1e-9 || norm(n) < 1e-9 * Math.max(1, norm(sub(q, p)) * norm(sub(r, p)))) throw new FeatureError("a, b, c: the points lie on one line, so no one plane goes through them");
      return plane({ origin: p, normal: unit(n), xDir: unit(sub(q, p)) });
    },
  }),
));

/** The axis through two points, from the first to the second. */
export const pointsAxis = makesAxis(markReusable(
  defineFeature<{ a: Vec; b: Vec }, Datum>({
    type: "pointsAxis",
    ...schemas.pointsAxis,
    fallback: broken("axis"),
    build({ a, b }) {
      const [p, q] = [point(a, "a"), point(b, "b")];
      if (norm(sub(q, p)) < 1e-9) throw new FeatureError("a, b: the points are the same, so no one axis goes through them");
      return markDatum({ kind: "axis", origin: p, dir: unit(sub(q, p)) } satisfies AxisDatum);
    },
  }),
));

/** The axis where two planes meet, each an origin plane or a planar face of its body; it runs along the first's normal crossed with the second's. */
export const planesAxis = makesAxis(markReusable(
  defineFeature<{ plane: Frame | Ref; planeBody?: unknown; plane2: Frame | Ref; plane2Body?: unknown }, Datum>({
    type: "planesAxis",
    ...schemas.planesAxis,
    fallback: broken("axis"),
    build({ plane: p1, planeBody, plane2: p2, plane2Body }, ctx) {
      const f = resolvePlane(p1, planeBody, "plane", "planeBody", ctx);
      const g = resolvePlane(p2, plane2Body, "plane2", "plane2Body", ctx);
      const dir = cross(f.normal, g.normal);
      if (norm(dir) < 1e-9) throw new FeatureError("plane2: the planes are parallel, so they don't meet");
      // The point of the line nearest the origin: on both planes, and along neither's normal.
      const d = unit(dir);
      const [c1, c2] = [dot(f.normal, f.origin), dot(g.normal, g.origin)];
      const origin = scale(add(scale(cross(g.normal, d), c1), scale(cross(d, f.normal), c2)), 1 / dot(cross(f.normal, g.normal), d));
      return markDatum({ kind: "axis", origin, dir: d } satisfies AxisDatum);
    },
  }),
));

/**
 * A construction plane or axis as a polyline to draw, e.g. in a view: a plane as a square `size`
 * wide round its origin, with its x and y, an axis as a line `size` long either way.
 */
export function datumOutline(d: Datum, size: number): { points: [number, number, number][]; closed: boolean }[] {
  if ("broken" in d) return [];
  const p = (v: Vec): [number, number, number] => [v[0], v[1], v[2]];
  if (d.kind === "axis") return [{ points: [p(add(d.origin, scale(d.dir, -size))), p(add(d.origin, scale(d.dir, size)))], closed: false }];
  const x = scale(d.xDir, size / 2);
  const y = scale(cross(d.normal, d.xDir), size / 2);
  const corner = (i: number, j: number) => p(add(d.origin, add(scale(x, i), scale(y, j))));
  return [{ points: [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)], closed: true }];
}
