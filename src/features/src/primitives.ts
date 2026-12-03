/**
 * Primitives (research/26, "Primitives are a sketch plus an extrude or revolve"): a box, a cylinder,
 * a sphere and a torus in one feature, each new or joined to, cut from or intersected with a target,
 * as Fusion's. A box's and a cylinder's faces are named as an extrusion of a rectangle's or circle's
 * are, `box1.side.front`, `box1.end`, `cylinder1.side.wall`; a sphere's and a torus's one face
 * `sphere1.side.surface`.
 */
import { add, cross, scale, type Vec } from "./geom.ts";
import { key, type Name } from "./names.ts";
import { listToArray, oc, progress, subShapes, type Shape } from "./oc.ts";
import { withTopology, type Topo } from "./topo.ts";
import { Body, defineFeature, emptyBody, FeatureError, markReusable, type Frame } from "./feature.ts";
import type { Ref } from "./refs.ts";
import { resolvePlane, XY } from "./datums.ts";
import { checkOperation, operate, sweepTopo, type Operation } from "./ops.ts";
import { schemas } from "./schema.ts";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const positive = (v: unknown, param: string): number => {
  if (!finite(v) || v <= 0) throw new FeatureError(`${param}: expected a length greater than 0, got ${String(v)}`);
  return v;
};

const point2 = (v: unknown, param: string): [number, number] => {
  if (!Array.isArray(v) || v.length !== 2 || !v.every(finite)) throw new FeatureError(`${param}: expected [x, y], got ${JSON.stringify(v)}`);
  return [v[0]!, v[1]!];
};

/** A point of a plane in world coordinates. */
const on = (f: Frame, [x, y]: [number, number], up = 0): Vec => add(f.origin, add(add(scale(f.xDir, x), scale(cross(f.normal, f.xDir), y)), scale(f.normal, up)));

/** A prism of a closed outline of lines or one circle on a plane, `height` along its normal, named as an extrusion's. */
function prism(frame: Frame, outline: { kind: "polygon"; points: [number, number][]; ids: string[] } | { kind: "circle"; center: [number, number]; radius: number; id: string }, height: number, name: string): Topo {
  const o = oc();
  const wire = new o.BRepBuilderAPI_MakeWire();
  const ids: string[] = [];
  if (outline.kind === "polygon") {
    outline.points.forEach((p, i) => {
      const q = outline.points[(i + 1) % outline.points.length]!;
      wire.Add(new o.BRepBuilderAPI_MakeEdge(new o.gp_Pnt(...on(frame, p)), new o.gp_Pnt(...on(frame, q))).Edge());
      ids.push(outline.ids[i]!);
    });
  } else {
    const circ = new o.gp_Circ(new o.gp_Ax2(new o.gp_Pnt(...on(frame, outline.center)), new o.gp_Dir(...frame.normal), new o.gp_Dir(...frame.xDir)), outline.radius);
    wire.Add(new o.BRepBuilderAPI_MakeEdge(circ).Edge());
    ids.push(outline.id);
  }
  const face = new o.BRepBuilderAPI_MakeFace(wire.Wire(), true).Face();
  const vec = scale(frame.normal, height);
  const mk = new o.BRepPrimAPI_MakePrism(face, new o.gp_Vec(...vec), false, true);
  mk.Build(progress());
  if (!mk.IsDone()) throw new FeatureError(`the ${name} failed (OCCT)`);
  const edges = subShapes(face, "edge").map((edge, k) => ({ edge, ids: [ids[k]!] }));
  return sweepTopo(mk.Shape(), (e) => listToArray(mk.Generated(e)), edges, { start: subShapes(mk.FirstShape(), "face"), end: subShapes(mk.LastShape(), "face") }, name).topo;
}

/** A solid of one face, e.g. a sphere, its face named `<name>.side.surface`. */
function oneFace(shape: Shape, name: string): Topo {
  const faces = subShapes(shape, "face");
  const n: Name = { t: "side", feature: name, seg: "surface" };
  return withTopology(shape, faces, faces.map(() => new Map([[key(n), n]])));
}

type Placed = { plane?: Frame | Ref; planeBody?: Body; operation?: Operation; target?: Body };

const frameOf = (plane: Frame | Ref | undefined, planeBody: unknown, ctx: Parameters<typeof resolvePlane>[4]) => (plane === undefined ? XY : resolvePlane(plane, planeBody, "plane", "planeBody", ctx));

/** A box on `plane` (XY by default), its middle at `center` on it, `width` along the plane's x, `depth` along its y and `height` along its normal; its sides `front`, `right`, `back` and `left` as a rectangle's. */
export const box = markReusable(
  defineFeature<Placed & { center?: [number, number]; width: number; depth: number; height: number }, Body>({
    type: "box",
    ...schemas.box,
    inputs: ({ target, operation }) => (operation && operation !== "new" ? [target] : []),
    fallback: (_, name) => emptyBody(name),
    build({ plane, planeBody, center = [0, 0], width, depth, height, operation = "new", target }, ctx) {
      checkOperation(operation, target);
      const [cx, cy] = point2(center, "center");
      const [w, d] = [positive(width, "width") / 2, positive(depth, "depth") / 2];
      const h = positive(height, "height");
      const tool = prism(frameOf(plane, planeBody, ctx), { kind: "polygon", points: [[cx - w, cy - d], [cx + w, cy - d], [cx + w, cy + d], [cx - w, cy + d]], ids: ["front", "right", "back", "left"] }, h, ctx.name);
      return new Body(ctx.name, operate(operation, target, tool, ctx.name));
    },
  }),
);

/** A cylinder standing on `plane` (XY by default), its axis at `center` on it, `height` along the plane's normal; its round face `wall`. */
export const cylinder = markReusable(
  defineFeature<Placed & { center?: [number, number]; radius: number; height: number }, Body>({
    type: "cylinder",
    ...schemas.cylinder,
    inputs: ({ target, operation }) => (operation && operation !== "new" ? [target] : []),
    fallback: (_, name) => emptyBody(name),
    build({ plane, planeBody, center = [0, 0], radius, height, operation = "new", target }, ctx) {
      checkOperation(operation, target);
      const tool = prism(frameOf(plane, planeBody, ctx), { kind: "circle", center: point2(center, "center"), radius: positive(radius, "radius"), id: "wall" }, positive(height, "height"), ctx.name);
      return new Body(ctx.name, operate(operation, target, tool, ctx.name));
    },
  }),
);

/** A sphere round `center`, a point in space. */
export const sphere = markReusable(
  defineFeature<{ center?: Vec; radius: number; operation?: Operation; target?: Body }, Body>({
    type: "sphere",
    ...schemas.sphere,
    inputs: ({ target, operation }) => (operation && operation !== "new" ? [target] : []),
    fallback: (_, name) => emptyBody(name),
    build({ center = [0, 0, 0], radius, operation = "new", target }, ctx) {
      checkOperation(operation, target);
      if (!Array.isArray(center) || center.length !== 3 || !center.every(finite)) throw new FeatureError(`center: expected [x, y, z], got ${JSON.stringify(center)}`);
      const o = oc();
      const mk = new o.BRepPrimAPI_MakeSphere(new o.gp_Pnt(center[0], center[1], center[2]), positive(radius, "radius"));
      return new Body(ctx.name, operate(operation, target, oneFace(mk.Shape(), ctx.name), ctx.name));
    },
  }),
);

/** A torus lying on `plane` (XY by default), its middle at `center` on it: `radius` from its middle to its tube's, its tube `tube` thick round. */
export const torus = markReusable(
  defineFeature<Placed & { center?: [number, number]; radius: number; tube: number }, Body>({
    type: "torus",
    ...schemas.torus,
    inputs: ({ target, operation }) => (operation && operation !== "new" ? [target] : []),
    fallback: (_, name) => emptyBody(name),
    build({ plane, planeBody, center = [0, 0], radius, tube, operation = "new", target }, ctx) {
      checkOperation(operation, target);
      const f = frameOf(plane, planeBody, ctx);
      const [r, t] = [positive(radius, "radius"), positive(tube, "tube")];
      if (t >= r) throw new FeatureError(`tube: expected less than the radius, ${r}, got ${t}`);
      const o = oc();
      const mk = new o.BRepPrimAPI_MakeTorus(new o.gp_Ax2(new o.gp_Pnt(...on(f, point2(center, "center"))), new o.gp_Dir(...f.normal), new o.gp_Dir(...f.xDir)), r, t);
      return new Body(ctx.name, operate(operation, target, oneFace(mk.Shape(), ctx.name), ctx.name));
    },
  }),
);
