/**
 * Transforms and copies of bodies (research/26, "Copies"): a body moved, turned or scaled in place,
 * its faces keeping their names; a copy of it; a body joined with its mirror image; and a body joined
 * with copies of it in a row or round an axis. A copy's faces are named through the feature that
 * made it (research/07, "The reference syntax"): `copy1.plate.end`. A pattern's copies are told apart by
 * their number, the body itself being the first: `pattern1.copy2.plate.end`.
 */
import type { gp_Trsf } from "replicad-opencascadejs";
import { add, cross, type Vec } from "./geom.ts";
import { boolean, oc, progress, shapeList } from "./oc.ts";
import { copyOf, propagate, type History, type Topo } from "./topo.ts";
import { Body, decalsOf, defineFeature, emptyBody, expectBody, FeatureError, markReusable, movedThreads, placementOf, setDecals, setPlacement, setThreads, Sketch, sketchPoints, threadsOf, type Decal, type Frame } from "./feature.ts";
import { patternFeatures } from "./instances.ts";
import { compose, transformDir, transformPoint, type Matrix } from "./motion.ts";
import type { Ref } from "./refs.ts";
import { resolveAxis, resolvePlane, type Axis, type SketchLine } from "./datums.ts";
import { simplify } from "./ops.ts";
import { schemas } from "./schema.ts";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** A transformation as the 3 × 4 matrix of motion.ts, row by row. */
function matrixOf(t: gp_Trsf): Matrix {
  const out: number[] = [];
  for (let r = 1; r <= 3; r++) for (let c = 1; c <= 4; c++) out.push(t.Value(r, c));
  return out;
}

const rotation = (axis: Axis, degrees: number): gp_Trsf => {
  const o = oc();
  const t = new o.gp_Trsf();
  t.SetRotation(new o.gp_Ax1(new o.gp_Pnt(...axis.origin), new o.gp_Dir(...axis.dir)), (degrees * Math.PI) / 180);
  return t;
};

const translation = (v: Vec): gp_Trsf => {
  const o = oc();
  const t = new o.gp_Trsf();
  t.SetTranslation(new o.gp_Vec(...v));
  return t;
};

const reflection = (frame: Frame): gp_Trsf => {
  const o = oc();
  const t = new o.gp_Trsf();
  t.SetMirror(new o.gp_Ax2(new o.gp_Pnt(...frame.origin), new o.gp_Dir(...frame.normal)));
  return t;
};

/** The decals of a body, transformed with it (research/21, "Decal"). */
const movedDecals = (decals: readonly Decal[], m: Matrix): Decal[] => decals.map((d) => ({ ...d, center: transformPoint(m, d.center), u: transformDir(m, d.u), v: transformDir(m, d.v), normal: transformDir(m, d.normal) }));

/**
 * The topology of a copy of `topo` transformed by `t`, its faces and edges named through `via`,
 * outermost first: `[rotate1]` names them `rotate1.plate.end`, `[pattern1, copy2]` `pattern1.copy2.plate.end`.
 */
function transformedCopy(topo: Topo, t: gp_Trsf, via: readonly string[], op: string): Topo {
  const mk = new (oc().BRepBuilderAPI_Transform)(topo.shape, t, true, false);
  if (!mk.IsDone()) throw new FeatureError("the transformation failed");
  let made = propagate(mk as unknown as History, [topo], [], mk.Shape(), op);
  for (const by of [...via].reverse()) made = copyOf(made, by);
  return made;
}

/**
 * A body and copies of it as one body, fused where they overlap, so that overlapping copies are one
 * solid, as Fusion's pattern and mirror join them; faces named by the body and the copies.
 */
function joined(body: Body, copies: Topo[], name: string): Topo {
  const o = oc();
  if (!copies.length) return body.topo;
  if (copies.length === 1) {
    const bop = boolean("fuse", body.topo.shape, copies[0]!.shape);
    if (!bop.IsDone()) throw new FeatureError("joining the copies failed");
    return propagate(simplify(bop), [body.topo, copies[0]!], [], bop.Shape(), name);
  }
  const bop = new o.BRepAlgoAPI_Fuse();
  bop.SetArguments(shapeList([body.topo.shape]));
  bop.SetTools(shapeList(copies.map((c) => c.shape)));
  // The arguments are the body's and its copies', which are left as they were (see `boolean` in oc.ts).
  bop.SetNonDestructive(true);
  bop.Build(progress());
  if (!bop.IsDone()) throw new FeatureError("joining the copies failed");
  return propagate(simplify(bop), [body.topo, ...copies], [], bop.Shape(), name);
}

/**
 * A body transformed by `t` in place: it consumes the body, as Fusion's Move does without "Create
 * Copy", and its faces and edges keep their names, so that references to them hold. Its decals go
 * with it, and so does a placed body's placement where `t` is rigid (research/27).
 */
function transformed(body: Body, t: gp_Trsf, name: string, rigid: boolean): Body {
  const mk = new (oc().BRepBuilderAPI_Transform)(body.topo.shape, t, true, false);
  if (!mk.IsDone()) throw new FeatureError("the transformation failed");
  const made = new Body(name, propagate(mk as unknown as History, [body.topo], [], mk.Shape(), name));
  const m = matrixOf(t);
  const factor = Math.cbrt(Math.abs(m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[1]! * (m[4]! * m[10]! - m[6]! * m[8]!) + m[2]! * (m[4]! * m[9]! - m[5]! * m[8]!)));
  setDecals(made, movedDecals(decalsOf(body), m).map((d) => (rigid ? d : { ...d, u: unitOf(d.u), v: unitOf(d.v), normal: unitOf(d.normal), width: d.width * factor, height: d.height * factor })));
  setThreads(made, movedThreads(threadsOf(body), m));
  const placement = placementOf(body);
  if (placement && rigid) setPlacement(made, { ...placement, matrix: compose(m, placement.matrix) });
  return made;
}

/** A body moved by `x`, `y` and `z`, in place: its faces keep their names. `copy()` makes a copy to move. */
export const move = markReusable(
  defineFeature<{ body: Body; x?: number; y?: number; z?: number }, Body>({
    type: "move",
    ...schemas.move,
    inputs: ({ body }) => [body],
    build({ body, x = 0, y = 0, z = 0 }, ctx) {
      expectBody(body, "body");
      for (const [axis, v] of [["x", x], ["y", y], ["z", z]] as const) if (!finite(v)) throw new FeatureError(`${axis}: expected a finite length, got ${String(v)}`);
      return transformed(body, translation([x, y, z]), ctx.name, true);
    },
  }),
);

/**
 * A body turned by `angle` degrees about `axis`, counterclockwise looking against its direction, in
 * place: an origin axis, `axis("Z")`, or a straight or circular edge or a cylindrical face of `axisBody`.
 */
export const rotate = markReusable(
  defineFeature<{ body: Body; axis: Axis | SketchLine | Ref; axisBody?: Body; angle: number }, Body>({
    type: "rotate",
    ...schemas.rotate,
    inputs: ({ body }) => [body],
    build({ body, axis, axisBody, angle }, ctx) {
      expectBody(body, "body");
      if (!finite(angle)) throw new FeatureError(`angle: expected a number of degrees, got ${String(angle)}`);
      return transformed(body, rotation(resolveAxis(axis, axisBody, "axis", "axisBody", ctx), angle), ctx.name, true);
    },
  }),
);

/**
 * A copy of a body, a body of its own beside it, which features can move, turn or change without the
 * body: its faces and edges are named by the copy and their names in the body, `lid.plate.end`, so
 * that references tell the copy from the body and from other copies (research/07, "The reference syntax").
 */
export const copy = markReusable(
  defineFeature<{ body: Body }, Body>({
    type: "copy",
    ...schemas.copy,
    fallback: (_, name) => emptyBody(name),
    build({ body }, ctx) {
      expectBody(body, "body");
      const made = new Body(ctx.name, transformedCopy(body.topo, new (oc().gp_Trsf)(), [ctx.name], ctx.name));
      setDecals(made, decalsOf(body));
      setThreads(made, threadsOf(body));
      setPlacement(made, placementOf(body));
      return made;
    },
  }),
);

/**
 * A body joined with its mirror image in `plane`: an origin plane, `plane("YZ")`, or a planar face of
 * `planeBody`, e.g. the body's own. Where they touch, as a half mirrored in its middle, they are one
 * solid. The body's faces keep their names; the image's are named through the mirror, `mirror1.plate.end`.
 */
export const mirror = markReusable(
  defineFeature<{ body: Body; plane: Frame | Ref; planeBody?: Body }, Body>({
    type: "mirror",
    ...schemas.mirror,
    inputs: ({ body }) => [body],
    build({ body, plane, planeBody }, ctx) {
      expectBody(body, "body");
      const t = reflection(resolvePlane(plane, planeBody, "plane", "planeBody", ctx));
      const image = transformedCopy(body.topo, t, [ctx.name], ctx.name);
      const made = new Body(ctx.name, joined(body, [image], ctx.name));
      setDecals(made, [...decalsOf(body), ...movedDecals(decalsOf(body), matrixOf(t))]);
      setThreads(made, [...threadsOf(body), ...movedThreads(threadsOf(body), matrixOf(t))]);
      return made;
    },
  }),
);

/** The copies of a pattern: the transformation of each, the body itself being the first, and the name each is told apart by. */
function patterned(body: Body, transforms: gp_Trsf[], name: string, labels = transforms.map((_, k) => `copy${k + 2}`)): Body {
  const copies = transforms.map((t, k) => transformedCopy(body.topo, t, [name, labels[k]!], name));
  const made = new Body(name, joined(body, copies, name));
  setDecals(made, [...decalsOf(body), ...transforms.flatMap((t) => movedDecals(decalsOf(body), matrixOf(t)))]);
  setThreads(made, [...threadsOf(body), ...transforms.flatMap((t) => movedThreads(threadsOf(body), matrixOf(t)))]);
  return made;
}

/** A pattern of `body`'s copies, or with `features`, of those features, which made it, repeated on it (`patternFeatures`). */
const repeated = (body: Body, features: unknown, places: gp_Trsf[], name: string, labels?: string[]): Body => (features === undefined ? patterned(body, places, name, labels) : patternFeatures(body, features as unknown[], places.map(matrixOf), name, labels));

/**
 * A body and copies of it, or with `features` those features, repeated at the points `at` of a
 * sketch's points, `sketch`, each moved by where its point is from point `origin`: an instance
 * pattern, which places them where a sketch says, however irregular. Without `at`, at every point
 * but the origin. The copies are named by their point, `pattern1.a.plate.end`.
 */
export const instancePattern = markReusable(
  defineFeature<{ body: Body; features?: Body[]; sketch: Sketch; origin: string; at?: string[] }, Body>({
    type: "instancePattern",
    ...schemas.instancePattern,
    inputs: ({ body }) => [body],
    build({ body, features, sketch, origin, at }, ctx) {
      expectBody(body, "body");
      if (!(sketch instanceof Sketch)) throw new FeatureError("sketch: expected a sketch with points, e.g. sketch({ plane, profile: points({ … }) })");
      if (sketch.broken) throw new FeatureError(`sketch ${sketch.name} is broken: ${sketch.broken}`);
      const all = sketchPoints(sketch.profile);
      const ids = Object.keys(all);
      if (!ids.length) throw new FeatureError(`sketch: ${sketch.name} has no points; draw them with points({ … })`);
      const missing = (id: unknown) => (typeof id === "string" && Object.hasOwn(all, id) ? undefined : `${sketch.name} has no point ${JSON.stringify(id)}; its points are ${ids.join(", ")}`);
      if (missing(origin)) throw new FeatureError(`origin: ${missing(origin)}`);
      if (at !== undefined && !Array.isArray(at)) throw new FeatureError(`at: expected the ids of points, e.g. ["a", "b"], got ${typeof at}`);
      const targets = at ?? ids.filter((id) => id !== origin);
      targets.forEach((id, i) => {
        if (missing(id)) throw new FeatureError(`at[${i}]: ${missing(id)}`);
      });
      const [ox, oy] = all[origin]!;
      const y = cross(sketch.frame.normal, sketch.frame.xDir);
      const places = targets.map((id) => {
        const [px, py] = all[id]!;
        return translation(add(scaleVec(sketch.frame.xDir, px - ox), scaleVec(y, py - oy)));
      });
      return repeated(body, features, places, ctx.name, targets);
    },
  }),
);

const scaleVec = (v: Vec, s: number): Vec => [v[0] * s, v[1] * s, v[2] * s];

const checkCount = (count: unknown): number => {
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1) throw new FeatureError(`count: expected a whole number of at least 1, got ${String(count)}`);
  if (count > 1000) throw new FeatureError(`count: at most 1000 copies, not ${count}`);
  return count;
};

/**
 * A body and copies of it in a row, `count` in all, each moved by `x`, `y` and `z` from the one
 * before, joined where they overlap. The body's faces keep their names; the copies' are named
 * through the pattern by their number, the body being the first: `pattern1.copy2.plate.end`.
 */
export const linearPattern = markReusable(
  defineFeature<{ body: Body; features?: Body[]; count: number; x?: number; y?: number; z?: number }, Body>({
    type: "linearPattern",
    ...schemas.linearPattern,
    inputs: ({ body }) => [body],
    build({ body, features, count, x = 0, y = 0, z = 0 }, ctx) {
      expectBody(body, "body");
      const n = checkCount(count);
      for (const [k, v] of [["x", x], ["y", y], ["z", z]] as const) if (!finite(v)) throw new FeatureError(`${k}: expected a finite length, got ${String(v)}`);
      if (n > 1 && Math.hypot(x, y, z) < 1e-7) throw new FeatureError("x, y, z: the copies would all lie on the body; move them by a length other than 0");
      return repeated(body, features, Array.from({ length: n - 1 }, (_, k) => translation([x * (k + 1), y * (k + 1), z * (k + 1)])), ctx.name);
    },
  }),
);

/**
 * A body and copies of it round `axis`, `count` in all, joined where they overlap: spread evenly all
 * the way round, or with `angle` from the first to the last, counterclockwise looking against the
 * axis's direction. The axis is an origin axis or a straight or circular edge or a cylindrical face
 * of `axisBody`. The copies are named as a linear pattern's.
 */
export const circularPattern = markReusable(
  defineFeature<{ body: Body; features?: Body[]; axis: Axis | SketchLine | Ref; axisBody?: Body; count: number; angle?: number }, Body>({
    type: "circularPattern",
    ...schemas.circularPattern,
    inputs: ({ body }) => [body],
    build({ body, features, axis, axisBody, count, angle = 360 }, ctx) {
      expectBody(body, "body");
      const n = checkCount(count);
      if (!finite(angle) || Math.abs(angle) > 360 || angle === 0) throw new FeatureError(`angle: expected an angle other than 0, up to 360 degrees, got ${String(angle)}`);
      const a = resolveAxis(axis, axisBody, "axis", "axisBody", ctx);
      // All the way round, the last copy is a step before the body again; otherwise it is at the angle.
      const step = Math.abs(Math.abs(angle) - 360) < 1e-9 ? angle / n : n > 1 ? angle / (n - 1) : 0;
      return repeated(body, features, Array.from({ length: n - 1 }, (_, k) => rotation(a, step * (k + 1))), ctx.name);
    },
  }),
);

/** A body scaled by `factor` about `center`, a point in space, the origin by default, in place: its faces keep their names. */
export const scale = markReusable(
  defineFeature<{ body: Body; factor: number; center?: Vec }, Body>({
    type: "scale",
    ...schemas.scale,
    inputs: ({ body }) => [body],
    build({ body, factor, center = [0, 0, 0] }, ctx) {
      expectBody(body, "body");
      if (!finite(factor) || factor <= 0) throw new FeatureError(`factor: expected a number greater than 0, got ${String(factor)}`);
      if (!Array.isArray(center) || center.length !== 3 || !center.every(finite)) throw new FeatureError(`center: expected [x, y, z], got ${JSON.stringify(center)}`);
      const t = new (oc().gp_Trsf)();
      t.SetScale(new (oc().gp_Pnt)(center[0], center[1], center[2]), factor);
      return transformed(body, t, ctx.name, false);
    },
  }),
);

const unitOf = (v: Vec): Vec => {
  const n = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / n, v[1] / n, v[2] / n];
};
