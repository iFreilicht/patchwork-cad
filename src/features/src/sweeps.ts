/**
 * Solids swept from a sketch's profile other than along a line (research/26, "One sweep family"):
 * revolve about an axis, sweep along a path, loft between profiles. Their faces are named as an
 * extrusion's are: side faces by the segment they were swept from, the caps `start` and `end`.
 */
import { cross, dot, sub, type Vec } from "./geom.ts";
import { key, type Name } from "./names.ts";
import { listToArray, oc, progress, shapeList, subShapes, type Shape } from "./oc.ts";
import { withTopology, type Topo } from "./topo.ts";
import { Body, defineFeature, emptyBody, expectBody, FeatureError, markReusable, pathsOf, Sketch, type FeatureContext } from "./feature.ts";
import { curveEdge, endOf, type RegionRef } from "./profile.ts";
import { Ref } from "./refs.ts";
import { resolveAxis, type Axis, type SketchLine } from "./datums.ts";
import { checkOperation, distance, isValid, operate, profileFace, sweepTopo, vertexAt, type Operation } from "./ops.ts";
import { schemas } from "./schema.ts";

type Direction = "one" | "two" | "symmetric";
const DIRECTIONS: readonly Direction[] = ["one", "two", "symmetric"];

const finiteAngle = (v: unknown, param: string): number => {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new FeatureError(`${param}: expected a number of degrees, got ${String(v)}`);
  return v;
};

/** A copy of a shape turned by `angle` radians about an axis: its edges and geometry are new, so the shape is left as it was. */
export function turned(shape: Shape, axis: Axis, angle: number): Shape {
  const o = oc();
  const t = new o.gp_Trsf();
  t.SetRotation(new o.gp_Ax1(new o.gp_Pnt(...axis.origin), new o.gp_Dir(...axis.dir)), angle);
  const mk = new o.BRepBuilderAPI_Transform(shape, t, true, false);
  const out = mk.Shape();
  mk.delete();
  return out;
}

/** How far a point is from an axis, and on which side of it within a plane with normal `normal`: positive or negative. */
const sideOf = (p: Vec, axis: Axis, normal: Vec) => dot(cross(axis.dir, sub(p, axis.origin)), normal);

/**
 * Whether a profile on plane `normal` lies on both sides of an axis in its plane, which would make a
 * revolution through itself; points on the axis are on neither side.
 */
function crosses(face: Shape, axis: Axis, frame: { origin: Vec; normal: Vec }): boolean {
  // Only an axis in the sketch's plane has sides there.
  if (Math.abs(dot(axis.dir, frame.normal)) > 1e-9 || Math.abs(dot(sub(axis.origin, frame.origin), frame.normal)) > 1e-6) return false;
  const o = oc();
  const sides = subShapes(face, "edge").flatMap((e) => {
    const ad = new o.BRepAdaptor_Curve(o.TopoDS.Edge(e));
    const [t0, t1] = [ad.FirstParameter(), ad.LastParameter()];
    const out: number[] = [];
    for (let i = 0; i <= 16; i++) {
      const p = ad.Value(t0 + ((t1 - t0) * i) / 16);
      out.push(sideOf([p.X(), p.Y(), p.Z()], axis, frame.normal));
    }
    ad.delete();
    return out;
  });
  return sides.some((s) => s > 1e-6) && sides.some((s) => s < -1e-6);
}

/**
 * Revolves regions of a sketch (`regions`, all of a sketch with one), joined where they touch,
 * about `axis` by `angle` degrees, counterclockwise looking against the axis's direction: all the
 * way round by default. The axis is an origin axis, `axis("Z")`, a straight line of a sketch,
 * `sketch1.line("left")`, or a straight or circular edge or a cylindrical face of `axisBody`. With
 * `direction: "two"` it also goes `angle2` the other way, with `"symmetric"` `angle` each way. Its
 * faces are named as an extrusion's: a side face by the segment it was swept from, also one that
 * OCCT doesn't report, e.g. the disc a segment that ends on the axis makes, and the caps of a
 * revolution that isn't all the way round `start` and `end`.
 */
export const revolve = markReusable(
  defineFeature<
    { sketch: Sketch; regions?: RegionRef | RegionRef[]; axis: Axis | SketchLine | Ref; axisBody?: Body; angle?: number; direction?: Direction; angle2?: number; operation?: Operation; target?: Body },
    Body
  >({
    type: "revolve",
    ...schemas.revolve,
    inputs: ({ target, operation }) => (operation && operation !== "new" ? [target] : []),
    // A join or cut without a valid target has nothing to pass through: it gives an empty body, so that only it and its users fail.
    fallback: (_, name) => emptyBody(name),
    build({ sketch: given, regions, axis: axisParam, axisBody, angle = 360, direction = "one", angle2 = 0, operation = "new", target }, ctx) {
      const { sketch: sk, face, edges } = profileFace(given, regions, ctx);
      checkOperation(operation, target);
      if (!DIRECTIONS.includes(direction)) throw new FeatureError(`direction: expected ${DIRECTIONS.join(", ")}, got ${String(direction)}`);
      const axis = resolveAxis(axisParam, axisBody, "axis", "axisBody", ctx);
      const a = finiteAngle(angle, "angle");
      const [from, until] = direction === "one" ? [0, a] : direction === "symmetric" ? [-Math.abs(a), Math.abs(a)] : [-finiteAngle(angle2, "angle2"), a];
      const total = until - from;
      if (Math.abs(total) < 1e-9) throw new FeatureError(`angle: expected an angle other than 0, got ${direction === "two" ? `${a} and ${String(angle2)}` : a}`);
      if (Math.abs(total) > 360 + 1e-9) throw new FeatureError(`angle: a revolution goes at most all the way round, 360°, not ${+Math.abs(total).toFixed(6)}°`);
      if (Math.abs(Math.abs(dot(axis.dir, sk.frame.normal)) - 1) < 1e-9) throw new FeatureError("axis: the axis is perpendicular to the sketch, which would turn in its own plane");
      if (crosses(face, axis, sk.frame)) throw new FeatureError("axis: the profile lies on both sides of the axis");
      const full = Math.abs(Math.abs(total) - 360) < 1e-9;
      const o = oc();
      const rad = (d: number) => (d * Math.PI) / 180;
      // A copy, also where it doesn't turn: a sweep changes the edges of the face it sweeps, which belong to the sketch (research/25).
      const base = turned(face, axis, full ? 0 : rad(from));
      const ax = new o.gp_Ax1(new o.gp_Pnt(...axis.origin), new o.gp_Dir(...axis.dir));
      const mk = full ? new o.BRepPrimAPI_MakeRevol(base, ax, false) : new o.BRepPrimAPI_MakeRevol(base, ax, rad(total), false);
      mk.Build(progress());
      if (!mk.IsDone()) throw new FeatureError("the revolution failed");
      const tool = mk.Shape();
      if (!isValid(tool)) throw new FeatureError("the revolution isn't a valid solid: does the profile cross the axis?");
      const baseEdges = subShapes(base, "edge");
      const profile = edges.map(({ ids }, k) => ({ edge: baseEdges[k]!, ids }));
      const generated = (e: Shape) => listToArray(mk.Generated(e));
      const swept = sweepTopo(tool, generated, profile, full ? {} : { start: subShapes(mk.FirstShape(), "face"), end: subShapes(mk.LastShape(), "face") }, ctx.name);
      return new Body(ctx.name, operate(operation, target, nameUnreported(swept.topo, swept.unnamed, profile, generated, ctx.name), ctx.name));
    },
  }),
);

/**
 * Names the faces of a sweep that its history doesn't report: OCCT's `BRepPrimAPI_MakeRevol` gives
 * none for a segment that ends on the axis of a revolution all the way round (research/03, kernel
 * findings). Such a face is named by each unreported segment of the profile whose middle lies on it,
 * as the face starts where the profile is.
 */
export function nameUnreported(topo: Topo, unnamed: number[], profile: { edge: Shape; ids: readonly string[] }[], generated: (e: Shape) => Shape[], name: string): Topo {
  if (!unnamed.length) return topo;
  const unreported = profile.filter(({ edge }) => generated(edge).length === 0);
  const faceHist = topo.faceHist.map((h) => new Map(h));
  const o = oc();
  for (const i of unnamed) {
    for (const { edge, ids } of unreported) {
      const ad = new o.BRepAdaptor_Curve(o.TopoDS.Edge(edge));
      const p = ad.Value((ad.FirstParameter() + ad.LastParameter()) / 2);
      ad.delete();
      if (distance(vertexAt([p.X(), p.Y(), p.Z()]), topo.faces[i]!) > 1e-6) continue;
      for (const seg of ids) {
        const n: Name = { t: "side", feature: name, seg };
        faceHist[i]!.set(key(n), n);
      }
    }
    if (!faceHist[i]!.size) throw new FeatureError(`face ${i} of the ${name} has no name: none of the profile's segments made it`);
  }
  return withTopology(topo.shape, topo.faces, faceHist);
}

/** A path of a sketch to sweep along, `sketch2.path("route")` (`Sketch.path`). */
export interface SketchPath {
  sketch: Sketch;
  path: string;
}

const isSketchPath = (x: unknown): x is SketchPath => typeof x === "object" && x !== null && "sketch" in x && "path" in x;

/** A wire of edges, chained in whatever order they are given, as long as they connect. */
function chain(edges: Shape[], param: string): Shape {
  const o = oc();
  const mk = new o.BRepBuilderAPI_MakeWire();
  mk.Add(shapeList(edges));
  if (!mk.IsDone()) throw new FeatureError(`${param}: the edges don't make one path, end to end`);
  const wire = mk.Wire();
  mk.delete();
  if (subShapes(wire, "edge").length !== edges.length) throw new FeatureError(`${param}: the edges don't make one path, end to end`);
  return wire;
}

/**
 * The path in parameter `param`: a path of a sketch, `sketch2.path("route")`, open or closed, or
 * edges of the body in parameter `bodyParam` that make one path, end to end.
 */
export function resolvePath(value: unknown, body: unknown, param: string, bodyParam: string, ctx: FeatureContext): Shape {
  if (isSketchPath(value)) {
    const { sketch, path } = value;
    if (!(sketch instanceof Sketch)) throw new FeatureError(`${param}: expected a sketch's path, e.g. sketch2.path("route")`);
    if (sketch.broken) throw new FeatureError(`${param}: sketch ${sketch.name} is broken: ${sketch.broken}`);
    const paths = pathsOf(sketch.profile).paths;
    const found = paths.find((p) => p.id === path);
    if (!found) throw new FeatureError(`${param}: ${sketch.name} has no path ${JSON.stringify(path)}${paths.length ? `; its paths are ${paths.map((p) => p.id).join(", ")}` : ""}`);
    const edges: Shape[] = [];
    let at = found.start;
    for (const s of found.segments) {
      const e = curveEdge(sketch.frame, at, s.curve);
      if (e) edges.push(e);
      at = endOf(s.curve);
    }
    if (!edges.length) throw new FeatureError(`${param}: the path ${JSON.stringify(path)} of ${sketch.name} has no length`);
    return chain(edges, param);
  }
  const refs = Array.isArray(value) ? value : [value];
  if (value !== undefined && refs.length && refs.every((r) => r instanceof Ref && r.kind === "edge")) {
    if (body === undefined) throw new FeatureError(`${bodyParam}: a path of edges needs their body`);
    expectBody(body, bodyParam);
    return chain(ctx.resolve(body, param, refs as Ref[], true), param);
  }
  if (value === undefined || (Array.isArray(value) && !value.length)) throw new FeatureError(`${param}: select a path`);
  throw new FeatureError(`${param}: expected a sketch's path, e.g. sketch2.path("route"), or edges, got ${typeof value}`);
}

/**
 * Sweeps regions of a sketch (`regions`, all of a sketch with one) along `path`: a path of a sketch,
 * `sketch2.path("route")`, or edges of `pathBody` that make one path. The profile keeps its place
 * and turn relative to the path as it goes, so it usually lies across the path's start. Its faces
 * are named as an extrusion's: a side face by the segment it was swept from, numbered along the
 * path where the path has several segments, the caps `start` and `end`.
 */
export const sweep = markReusable(
  defineFeature<{ sketch: Sketch; regions?: RegionRef | RegionRef[]; path: SketchPath | Ref | Ref[]; pathBody?: Body; operation?: Operation; target?: Body }, Body>({
    type: "sweep",
    ...schemas.sweep,
    inputs: ({ target, operation }) => (operation && operation !== "new" ? [target] : []),
    fallback: (_, name) => emptyBody(name),
    build({ sketch: given, regions, path, pathBody, operation = "new", target }, ctx) {
      const { face, edges } = profileFace(given, regions, ctx);
      checkOperation(operation, target);
      const spine = resolvePath(path, pathBody, "path", "pathBody", ctx);
      const o = oc();
      // A copy: a sweep changes the edges of the face it sweeps, which belong to the sketch (research/25).
      const base = turned(face, { origin: [0, 0, 0], dir: [0, 0, 1] }, 0);
      const mk = new o.BRepOffsetAPI_MakePipe(o.TopoDS.Wire(spine), base);
      mk.Build(progress());
      if (!mk.IsDone()) throw new FeatureError("the sweep failed (OCCT)");
      const tool = mk.Shape();
      if (!isValid(tool)) throw new FeatureError("the sweep isn't a valid solid: the path may turn too tightly for the profile, or run through it");
      const baseEdges = subShapes(base, "edge");
      const swept = sweepTopo(tool, (e) => listToArray(mk.Generated(e)), edges.map(({ ids }, k) => ({ edge: baseEdges[k]!, ids })), { start: subShapes(mk.FirstShape(), "face"), end: subShapes(mk.LastShape(), "face") }, ctx.name);
      if (swept.unnamed.length) throw new FeatureError(`the sweep made ${swept.unnamed.length} faces that OCCT's history doesn't name`);
      return new Body(ctx.name, operate(operation, target, swept.topo, ctx.name));
    },
  }),
);

/**
 * A solid through the profiles of sketches, `sections`, one region each, in order, as Fusion's loft:
 * smooth through them, or `ruled`, straight from one to the next. Its side faces are named by the
 * segments of the first section they start from, numbered where a segment starts several, its caps
 * `start` and `end`.
 */
export const loft = markReusable(
  defineFeature<{ sections: Sketch[]; ruled?: boolean; operation?: Operation; target?: Body }, Body>({
    type: "loft",
    ...schemas.loft,
    inputs: ({ target, operation }) => (operation && operation !== "new" ? [target] : []),
    fallback: (_, name) => emptyBody(name),
    build({ sections, ruled = false, operation = "new", target }, ctx) {
      if (!Array.isArray(sections) || sections.length < 2) throw new FeatureError("sections: select at least two sketches to loft through");
      if (typeof ruled !== "boolean") throw new FeatureError(`ruled: expected true or false, got ${String(ruled)}`);
      checkOperation(operation, target);
      const o = oc();
      const profiles = sections.map((s, i) => {
        if (!(s instanceof Sketch)) throw new FeatureError(`sections[${i}]: expected a sketch`);
        if (s.regions.length !== 1) throw new FeatureError(`sections[${i}]: ${s.name} has ${s.regions.length} profiles; a loft goes through one of each sketch`);
        const made = profileFace(s, undefined, ctx, `sections[${i}]`);
        if (subShapes(made.face, "face").length !== 1 || subShapes(made.face, "wire").length !== 1) throw new FeatureError(`sections[${i}]: ${s.name}'s profile has a hole; a loft goes through profiles without`);
        return made;
      });
      const mk = new o.BRepOffsetAPI_ThruSections(true, ruled, 1e-6);
      // Copies: building the loft changes the wires it goes through, which belong to the sketches (research/25).
      const wires = profiles.map(({ face }) => o.BRepTools.OuterWire(o.TopoDS.Face(turned(face, { origin: [0, 0, 0], dir: [0, 0, 1] }, 0))));
      for (const w of wires) mk.AddWire(w);
      mk.CheckCompatibility(true);
      mk.Build(progress());
      if (!mk.IsDone()) throw new FeatureError("the loft failed (OCCT)");
      const tool = mk.Shape();
      if (!isValid(tool)) throw new FeatureError("the loft isn't a valid solid: the sections may cross each other");
      // The first section's edges, as its wire has them, with the segment ids of the region's edges in the face's order.
      const first = profiles[0]!;
      const faceEdges = subShapes(first.face, "edge");
      const wireEdges = subShapes(wires[0]!, "edge");
      const ids = wireEdges.map((e, k) => first.edges[faceEdges.findIndex((f) => f.IsPartner(e))]?.ids ?? first.edges[k]?.ids ?? []);
      const swept = sweepTopo(tool, (e) => listToArray(mk.Generated(e)), wireEdges.map((edge, k) => ({ edge, ids: ids[k]! })), { start: subShapes(mk.FirstShape(), "face"), end: subShapes(mk.LastShape(), "face") }, ctx.name);
      // Faces that only a later section's edges start, e.g. where sections have more segments than the first, are named after those.
      const named = swept.unnamed.length ? nameLaterSections(swept.topo, swept.unnamed, profiles.slice(1), wires.slice(1), mk, ctx.name) : swept.topo;
      return new Body(ctx.name, operate(operation, target, named, ctx.name));
    },
  }),
);

/** Names a loft's faces that the first section's edges didn't start by the segments of a later section's edge that did. */
function nameLaterSections(topo: Topo, unnamed: number[], profiles: { face: Shape; edges: { edge: Shape; ids: string[] }[] }[], wires: Shape[], mk: { Generated(s: Shape): { Size(): number; First(): Shape; RemoveFirst(): void } }, name: string): Topo {
  const faceHist = topo.faceHist.map((h) => new Map(h));
  profiles.forEach((p, s) => {
    const faceEdges = subShapes(p.face, "edge");
    subShapes(wires[s]!, "edge").forEach((e) => {
      const ids = p.edges[faceEdges.findIndex((f) => f.IsPartner(e))]?.ids ?? [];
      for (const made of listToArray(mk.Generated(e))) {
        const i = topo.faces.findIndex((f) => f.IsSame(made));
        if (i < 0 || !unnamed.includes(i) || faceHist[i]!.size) continue;
        for (const seg of ids) {
          const n: Name = { t: "side", feature: name, seg };
          faceHist[i]!.set(key(n), n);
        }
      }
    });
  });
  const still = faceHist.filter((h) => !h.size).length;
  if (still) throw new FeatureError(`the loft made ${still} faces that OCCT's history doesn't name`);
  return withTopology(topo.shape, topo.faces, faceHist);
}
