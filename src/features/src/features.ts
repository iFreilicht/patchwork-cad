/**
 * The built-in feature subset of PoC 2 (research/07): sketch, extrude (new, join, cut), fillet,
 * chamfer and combine (research/15). The modelling operations are ported from research/03's prototype (model.ts), because
 * replicad doesn't expose OCCT's history. And `body`, which adopts shapes made with replicad (research/11).
 */
import { Shape as ReplicadShape, type AnyShape } from "replicad";
import { add, cross, describeEdge, describeFace, dist, dot, scale, sub, unit, type Vec } from "./geom.ts";
import { imageInfo } from "./image.ts";
import { key, type Name } from "./names.ts";
import { boolean, copyShape, listToArray, oc, progress, shapeList, ShapeIndex, subShapes, type Shape } from "./oc.ts";
import type { Ref } from "./refs.ts";
import { copyOf, propagate, withTopology, type Hist, type History, type Topo } from "./topo.ts";
import { Body, buildApart, decalsOf, defineFeature, emptyBody, expectBody, FeatureError, isDatum, pathsOf, markReusable, setDecals, Sketch, type Decal, type FeatureContext, type FeatureMeta, type Frame, type Profile } from "./feature.ts";
import { curveEdge, endOf, type RegionRef } from "./profile.ts";
import { checkOperation, distance, modification, moveFace, operate, profileFace, simplify, sweepTopo, vertexAt, ZERO_LENGTH, type Operation } from "./ops.ts";
import { frameOnFace, isFrame, onPlane, resolvePlane, XY } from "./datums.ts";
import { schemas } from "./schema.ts";
import { circleCurve, DrawingError, solveDrawing, type CurveOptions, type DrawingCurve } from "./drawing.ts";
import { projectDrawing, withoutProjections } from "./project.ts";

// ---------- profiles ----------

/** An axis-aligned rectangle with segments front (from y0), right, back and left. */
export function rect({ from, to }: { from: [number, number]; to: [number, number] }): Profile {
  const [x0, y0] = from;
  const [x1, y1] = to;
  return { kind: "polygon", points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], ids: ["front", "right", "back", "left"] };
}

/**
 * A circle profile, `circle({ center, radius, id = "c" })`, or a drawing's circle about one of its
 * points, `circle("m", 4)`, its radius a starting guess (research/28).
 */
export function circle(params: { center: [number, number]; radius: number; id?: string }): Profile;
export function circle(center: string, radius: number, options?: CurveOptions): DrawingCurve;
export function circle(params: { center: [number, number]; radius: number; id?: string } | string, radius?: number, options?: CurveOptions): Profile | DrawingCurve {
  if (typeof params === "string") return circleCurve(params, radius as number, options);
  const { center, radius: r, id = "c" } = params;
  return { kind: "circle", center, radius: r, id };
}

/**
 * An open path of lines, e.g. to sweep along (`sketch2.path("polyline")`): each key but the last is
 * a segment id, its value the segment's start point; the last key's point is where it ends.
 */
export function polyline(points: Record<string, [number, number]>): Profile {
  const ids = Object.keys(points);
  const at = Object.values(points);
  if (at.length < 2) throw new Error("polyline(): expected at least two points");
  return {
    kind: "paths",
    paths: [{ id: "polyline", start: at[0]!, closed: false, segments: at.slice(1).map((to, i) => ({ id: ids[i]!, curve: { kind: "line" as const, to } })) }],
    fills: [],
    warnings: [],
  };
}

/** Points by id, e.g. where an instance pattern places its instances: `points({ origin: [0, 0], a: [20, 5] })`. */
export function points(at: Record<string, [number, number]>): Profile {
  for (const [id, p] of Object.entries(at)) if (!Array.isArray(p) || p.length !== 2 || !p.every((x) => typeof x === "number" && Number.isFinite(x))) throw new Error(`points(): ${id} is ${JSON.stringify(p)}, not [x, y]`);
  return { kind: "paths", paths: [], fills: [], warnings: [], points: { ...at } };
}

/** A closed polygon: each key is a segment id, its value the segment's start point; the last segment closes the loop. */
export function polygon(segments: Record<string, [number, number]>): Profile {
  return { kind: "polygon", points: Object.values(segments), ids: Object.keys(segments) };
}

/**
 * A drawing's profile with its projections made (research/28, "Projected geometry") and solved
 * (research/28, "Solving in the library"); one that fails throws with the sketch as written, which
 * an editor shows with its conflicting constraints, and without its broken projections.
 */
function solved(profile: Extract<Profile, { kind: "drawing" }>, name: string, frame: Frame, ctx: FeatureContext): Profile {
  const { drawing: projected, error: broken } = projectDrawing(profile, frame, ctx);
  const drawn: Profile = { kind: "drawing", ...projected };
  if (broken) throw new FeatureError(broken.message, broken.refs, new Sketch(name, frame, drawn, broken.message));
  let solution;
  try {
    solution = solveDrawing(drawn);
  } catch (error) {
    if (!(error instanceof DrawingError)) throw error;
    throw new FeatureError(error.message, [], new Sketch(name, frame, drawn, error.message));
  }
  const made: Profile = { ...drawn, solution };
  if (solution.failed) throw new FeatureError(solution.failed, [], new Sketch(name, frame, made, solution.failed));
  return made;
}

export const sketch = markReusable(defineFeature<{ plane: Frame | Ref; profile: Profile; body?: Body }, Sketch>({
  type: "sketch",
  ...schemas.sketch,
  // A drawing's projections hold bodies, which a sketch doesn't keep.
  fallback: (p, name, message) => new Sketch(name, XY, p.profile?.kind === "drawing" ? { kind: "drawing", ...withoutProjections(p.profile) } : p.profile, message),
  build({ plane, profile, body }, ctx) {
    if (profile?.kind === "paths" && profile.error) throw new FeatureError(profile.error);
    const placed = (frame: Frame) => {
      const made = new Sketch(ctx.name, frame, profile?.kind === "drawing" ? solved(profile, ctx.name, frame, ctx) : profile);
      // Its regions are found here, so that curves that can't be intersected fail the sketch.
      void made.regions;
      return made;
    };
    if (isFrame(plane)) return placed(plane);
    if (body === undefined && !isDatum(plane)) throw new FeatureError("a sketch on a face needs the face's body");
    // Pieces of a face in one plane give one sketch plane (research/24-piece-names.md).
    return placed(resolvePlane(plane, body, "plane", "body", ctx));
  },
}));

/** An infinite plane as a half-space: the side of it that `inside` lies on, which a common with it keeps. */
function halfSpace(frame: Frame, inside: Vec): Shape {
  const o = oc();
  const pln = new o.gp_Pln(new o.gp_Pnt(...frame.origin), new o.gp_Dir(...frame.normal));
  const face = new o.BRepBuilderAPI_MakeFace(pln).Face();
  return new o.BRepPrimAPI_MakeHalfSpace(face, new o.gp_Pnt(...inside)).Solid();
}

type Direction = "one" | "two" | "symmetric";
const DIRECTIONS: readonly Direction[] = ["one", "two", "symmetric"];
type Extent = "distance" | "through" | "to";
const EXTENTS: readonly Extent[] = ["distance", "through", "to"];

const finiteLength = (v: unknown, param: string, zero = false): number => {
  if (typeof v !== "number" || !Number.isFinite(v) || (!zero && Math.abs(v) < ZERO_LENGTH)) throw new FeatureError(`${param}: expected a finite length${zero ? "" : " other than 0"}, got ${String(v)}`);
  return v;
};

/** The points of a face's edges, sampled, e.g. to find how far a profile is from a plane. */
const facePoints = (face: Shape): Vec[] =>
  subShapes(face, "edge").flatMap((e) => {
    const info = describeEdge(e);
    return [...info.ends, info.centroid];
  });

/**
 * Extrudes regions of a sketch (`regions`, all of a sketch with one), joined where they touch. A
 * side face is named by the segment it was swept from; a segment, or a cap, that gives several
 * faces names each a piece, `extrude1.side["leaf.3"].piece(extrude1, 2)`. It goes `distance` along
 * the sketch's normal, to one side; with `direction: "two"` also `distance2` against it, with
 * `"symmetric"` `distance` to each; `extent: "through"` far to both, `"to"` up to the plane of face
 * `to` of `toBody`. `taper` tilts its sides by degrees, outwards for a positive angle.
 */
export const extrude = markReusable(defineFeature<
  { sketch: Sketch; regions?: RegionRef | RegionRef[]; paths?: string[]; distance?: number; operation?: Operation; target?: Body; extent?: Extent; to?: Ref; toBody?: Body; direction?: Direction; distance2?: number; taper?: number; thin?: boolean; thickness?: number; wall?: Wall },
  Body
>({
  type: "extrude",
  ...schemas.extrude,
  inputs: ({ target, operation }) => (operation && operation !== "new" ? [target] : []),
  // A join or cut without a valid target has nothing to pass through: it gives an empty body, so that only it and its users fail.
  fallback: (_, name) => emptyBody(name),
  build({ sketch: given, regions, paths, distance = 10, operation = "new", target, extent = "distance", to, toBody, direction = "one", distance2, taper = 0, thin = false, thickness = 1, wall = "inside" }, ctx) {
    if (typeof thin !== "boolean") throw new FeatureError(`thin: expected true or false, got ${String(thin)}`);
    if (thin && (typeof thickness !== "number" || !Number.isFinite(thickness) || thickness <= 0)) throw new FeatureError(`thickness: expected a length greater than 0, got ${String(thickness)}`);
    if (thin && !WALLS.includes(wall)) throw new FeatureError(`wall: expected ${WALLS.join(", ")}, got ${String(wall)}`);
    if (paths !== undefined && !thin) throw new FeatureError("paths: an extrusion along a sketch's paths is thin; set thin: true");
    // A thin extrusion extrudes a wall along the profile's outline, or along paths of the sketch, open or closed (research/26, "Thin extrude").
    const { sketch: sk, face, edges } = paths !== undefined ? pathWalls(given, paths, thickness, wall, ctx.name) : (() => {
      const { sketch: s, ...region } = profileFace(given, regions, ctx);
      return { sketch: s, ...(thin ? thinProfile(region.face, region.edges, thickness, wall, ctx.name) : region) };
    })();
    checkOperation(operation, target);
    if (!EXTENTS.includes(extent)) throw new FeatureError(`extent: expected ${EXTENTS.join(", ")}, got ${String(extent)}`);
    if (!DIRECTIONS.includes(direction)) throw new FeatureError(`direction: expected ${DIRECTIONS.join(", ")}, got ${String(direction)}`);
    if (typeof taper !== "number" || !Number.isFinite(taper) || Math.abs(taper) >= 89) throw new FeatureError(`taper: expected an angle between -89 and 89 degrees, got ${String(taper)}`);
    const n = sk.frame.normal;
    // Where the extrusion starts and ends along the sketch's normal, and the plane of a face it goes up to.
    let from: number;
    let until: number;
    let upTo: Frame | undefined;
    if (extent === "through") {
      // "Through" is symmetric and long, its caps named as they always were: it starts on the side a cut goes into.
      [from, until] = operation === "cut" ? [500, -500] : [-500, 500];
    } else if (extent === "to") {
      if (direction !== "one") throw new FeatureError(`direction: an extrusion up to a face goes to one side`);
      if (to === undefined) throw new FeatureError("to: select the face to extrude up to");
      upTo = resolvePlane(to, toBody, "to", "toBody", ctx);
      const along = dot(upTo.normal, n);
      if (Math.abs(along) < 1e-9) throw new FeatureError("to: the face is parallel to the extrusion");
      // How far each point of the profile goes along the normal to reach the face's plane.
      const reach = facePoints(face).map((p) => dot(upTo!.normal, sub(upTo!.origin, p)) / along);
      const [low, high] = [Math.min(...reach), Math.max(...reach)];
      if (low < -ZERO_LENGTH && high > ZERO_LENGTH) throw new FeatureError("to: the face's plane crosses the profile");
      if (Math.max(Math.abs(low), Math.abs(high)) < ZERO_LENGTH) throw new FeatureError("to: the face lies in the sketch's plane");
      // A parallel face is reached at one distance; another is cut off by its plane past the farthest point.
      const parallel = Math.abs(Math.abs(along) - 1) < 1e-9;
      [from, until] = [0, parallel ? reach[0]! : high > 0 ? high + 1 : low - 1];
      if (parallel) upTo = undefined;
    } else if (direction === "one") {
      [from, until] = [0, finiteLength(distance, "distance")];
    } else if (direction === "symmetric") {
      const d = Math.abs(finiteLength(distance, "distance"));
      [from, until] = [-d, d];
    } else {
      [from, until] = [-finiteLength(distance2 ?? 0, "distance2", true), finiteLength(distance, "distance", true)];
      if (until - from < ZERO_LENGTH) throw new FeatureError(`distance2: the two sides together have to be longer than 0, ${distance} and ${String(distance2)} aren't`);
    }
    if (taper !== 0 && (extent === "through" || direction !== "one")) throw new FeatureError("taper: only an extrusion to one side by a distance or up to a face tapers");
    const o = oc();
    // A copy, also where it doesn't move: a prism changes the edges of the face it sweeps, which belong
    // to the sketch, so that the next prism of the same face came out differently (research/25).
    const base = moveFace(face, scale(n, from));
    const vec = scale(n, until - from);
    const mk = new o.BRepPrimAPI_MakePrism(base, new o.gp_Vec(vec[0], vec[1], vec[2]), false, true);
    mk.Build(progress());
    if (!mk.IsDone()) throw new FeatureError("the extrusion failed");
    // Prism history refers to the (possibly moved) base face's edges, in the same order.
    const baseEdges = subShapes(base, "edge");
    const swept = sweepTopo(mk.Shape(), (e) => listToArray(mk.Generated(e)), edges.map((x, k) => ({ ...x, edge: baseEdges[k]! })), { start: subShapes(mk.FirstShape(), "face"), end: subShapes(mk.LastShape(), "face") }, ctx.name);
    let tool = swept.topo;
    // The side faces are those that aren't caps.
    const isCap = (i: number) => [...tool.faceHist[i]!.values()].some((x) => x.t === "cap");
    if (taper !== 0) tool = tapered(tool, tool.faces.filter((_, i) => !isCap(i)), sk.frame, scale(n, Math.sign(until - from)), taper, ctx.name);
    if (upTo) {
      // Cut off by the face's plane, whose face in the result is the end cap.
      const end: Name = { t: "cap", feature: ctx.name, cap: "end" };
      const space = halfSpace(upTo, add(sk.frame.origin, scale(n, (until - from) / 1e3)));
      const spaceFaces = subShapes(space, "face");
      const spaceTopo = withTopology(space, spaceFaces, spaceFaces.map(() => new Map([[key(end), end]])));
      const common = boolean("common", tool.shape, space);
      if (!common.IsDone()) throw new FeatureError("the extrusion up to the face failed");
      tool = propagate(common as unknown as History, [tool, spaceTopo], [], common.Shape(), ctx.name);
      if (tool.faces.length === 0) throw new FeatureError("to: nothing of the extrusion lies before the face");
    }
    return new Body(ctx.name, operate(operation, target, tool, ctx.name));
  },
}));

type Wall = "inside" | "outside" | "center";
const WALLS: readonly Wall[] = ["inside", "outside", "center"];

/** A wire offset in its plane by `by`, out for a positive length, its corners kept sharp, and the edge of `wire` each of its edges comes from. */
function offsetWire(face: Shape, by: number): { wire: Shape; from: (e: Shape) => Shape | undefined } {
  const o = oc();
  const mk = new o.BRepOffsetAPI_MakeOffset();
  mk.Init(o.TopoDS.Face(face), o.GeomAbs_JoinType.GeomAbs_Intersection, false);
  mk.Perform(by, 0);
  if (!mk.IsDone()) throw new FeatureError("thickness: the profile can't be offset by the wall's thickness");
  const wires = subShapes(mk.Shape(), "wire");
  if (wires.length !== 1) throw new FeatureError(`thickness: offset by the wall's thickness, the profile falls apart into ${wires.length} outlines`);
  const sources = subShapes(face, "edge").map((e) => ({ e, made: listToArray(mk.Generated(e)) }));
  return { wire: wires[0]!, from: (e) => sources.find((s) => s.made.some((m) => m.IsSame(e)))?.e };
}

/**
 * A thin extrusion's profile (research/26, "Thin extrude"): a wall `thickness` thick along the
 * profile's outline, inside it, outside it or centred on it, as Fusion's Wall Location. Its outer
 * edges sweep the side faces, named by their segments, `extrude1.side.front`; its inner ones the
 * other sides of the wall, named as their offsets, `extrude1.offset(extrude1.side.front)`.
 */
function thinProfile(face: Shape, edges: { edge: Shape; ids: string[] }[], thickness: number, wall: Wall, name: string): { face: Shape; edges: { edge: Shape; ids: string[]; names?: Name[] }[] } {
  const o = oc();
  if (subShapes(face, "face").length !== 1 || subShapes(face, "wire").length !== 1) throw new FeatureError("thickness: a thin extrusion's profile is one region without holes");
  const outerBy = wall === "inside" ? 0 : wall === "outside" ? thickness : thickness / 2;
  const innerBy = wall === "inside" ? -thickness : wall === "outside" ? 0 : -thickness / 2;
  const own = o.BRepTools.OuterWire(o.TopoDS.Face(face));
  const outer = outerBy === 0 ? { wire: own, from: (e: Shape) => e } : offsetWire(face, outerBy);
  const inner = innerBy === 0 ? { wire: own, from: (e: Shape) => e } : offsetWire(face, innerBy);
  const mk = new o.BRepBuilderAPI_MakeFace(o.TopoDS.Wire(outer.wire), true);
  mk.Add(o.TopoDS.Wire(inner.wire.Reversed()));
  if (!mk.IsDone()) throw new FeatureError("thickness: the wall's outline failed");
  const made = mk.Face();
  const idsOf = (e: Shape | undefined) => edges.find((x) => e && x.edge.IsSame(e))?.ids ?? [];
  const outerEdges = new ShapeIndex(subShapes(outer.wire, "edge"));
  return {
    face: made,
    edges: subShapes(made, "edge").map((edge) => {
      if (outerEdges.indexOf(edge) >= 0) return { edge, ids: idsOf(outer.from(edge)) };
      const ids = idsOf(inner.from(edge));
      return { edge, ids, names: [{ t: "offset", feature: name, face: ids.map((seg): Name => ({ t: "side", feature: name, seg })) }] };
    }),
  };
}

/**
 * Walls along paths of a sketch, `paths` by id, as Fusion's thin extrusion of sketch curves: a closed
 * path's as a region's outline (`thinProfile`); an open path's a strip `thickness` wide, to its left
 * ("inside", seen against the sketch's normal), its right ("outside") or both ("center"). A strip's
 * sides along the path are named by its segments, `extrude1.side.a`, the other sides as their offsets,
 * `extrude1.offset(extrude1.side.a)`, its ends `extrude1.side.start` and `extrude1.side.end`.
 */
function pathWalls(given: unknown, ids: unknown, thickness: number, wall: Wall, name: string): { sketch: Sketch; face: Shape; edges: { edge: Shape; ids: string[]; names?: Name[] }[] } {
  if (!(given instanceof Sketch)) throw new FeatureError("sketch: expected a sketch");
  if (given.broken) throw new FeatureError(`sketch ${given.name} is broken: ${given.broken}`);
  const sk = given;
  if (!Array.isArray(ids) || !ids.length) throw new FeatureError("paths: select the paths to extrude walls along");
  const all = pathsOf(sk.profile).paths;
  const o = oc();
  const faces: Shape[] = [];
  const named: { edge: Shape; ids: string[]; names?: Name[] }[] = [];
  const side = (seg: string): Name => ({ t: "side", feature: name, seg });
  for (const id of ids) {
    const path = all.find((p) => p.id === id);
    if (!path) throw new FeatureError(`paths: ${sk.name} has no path ${JSON.stringify(id)}; its paths are ${all.map((p) => p.id).join(", ")}`);
    const segs: { edge: Shape; id: string }[] = [];
    let at = path.start;
    for (const s of path.segments) {
      const e = curveEdge(sk.frame, at, s.curve);
      if (e) segs.push({ edge: e, id: s.id });
      at = endOf(s.curve);
    }
    if (!segs.length) throw new FeatureError(`paths: ${JSON.stringify(id)} has no length`);
    const mk = new o.BRepBuilderAPI_MakeWire();
    for (const s of segs) mk.Add(o.TopoDS.Edge(s.edge));
    if (!mk.IsDone()) throw new FeatureError(`paths: ${JSON.stringify(id)} doesn't run end to end`);
    const wire = mk.Wire();
    const idOf = (e: Shape) => segs.find((s) => s.edge.IsSame(e))?.id;
    // The segment an offset edge runs beside where its history doesn't say: the nearest by their middles.
    const nearestId = (e: Shape) => segs.reduce((best, s) => (dist(describeEdge(s.edge).centroid, describeEdge(e).centroid) < dist(describeEdge(best.edge).centroid, describeEdge(e).centroid) ? s : best)).id;
    if (path.closed) {
      const face = new o.BRepBuilderAPI_MakeFace(wire, true).Face();
      const walls = thinProfile(face, subShapes(face, "edge").map((edge) => ({ edge, ids: [idOf(edge) ?? ""] })), thickness, wall, name);
      faces.push(walls.face);
      named.push(...walls.edges);
      continue;
    }
    // An open path's strip: offsets of it to its left and right, joined at its ends.
    const left = cross(sk.frame.normal, unit(sub(onPlane(sk.frame, endOf(path.segments[0]!.curve)), onPlane(sk.frame, path.start))));
    const offset = (by: number) => {
      if (by === 0) return { wire, from: (e: Shape) => e };
      const off = new o.BRepOffsetAPI_MakeOffset();
      off.Init(o.GeomAbs_JoinType.GeomAbs_Intersection, true);
      off.AddWire(o.TopoDS.Wire(wire));
      off.Perform(by, 0);
      if (!off.IsDone()) throw new FeatureError(`thickness: ${JSON.stringify(id)} can't be offset by the wall's thickness`);
      const [made] = subShapes(off.Shape(), "wire");
      if (!made) throw new FeatureError(`thickness: ${JSON.stringify(id)} can't be offset by the wall's thickness`);
      const sources = segs.map((s) => ({ e: s.edge, made: listToArray(off.Generated(s.edge)) }));
      return { wire: made, from: (e: Shape) => sources.find((s) => s.made.some((m) => m.IsSame(e)))?.e };
    };
    // Which sign of offset goes left: OCCT's depends on the path's direction.
    const probe = offset(thickness);
    const mid0 = describeEdge(segs[0]!.edge).centroid;
    const leftSign = distance(vertexAt(add(mid0, scale(left, thickness))), probe.wire) < distance(vertexAt(add(mid0, scale(left, -thickness))), probe.wire) ? 1 : -1;
    const [a, b] = wall === "inside" ? [0, thickness] : wall === "outside" ? [0, -thickness] : [thickness / 2, -thickness / 2];
    const near = offset(a * leftSign);
    const far = offset(b * leftSign);
    const ends = (w: Shape) => {
      const vs = subShapes(w, "vertex").map((v) => {
        const p = o.BRep_Tool.Pnt(o.TopoDS.Vertex(v));
        return [p.X(), p.Y(), p.Z()] as Vec;
      });
      const start = onPlane(sk.frame, path.start);
      const sorted = [...vs].sort((x, y) => dist(x, start) - dist(y, start));
      return [sorted[0]!, sorted.at(-1)!] as const;
    };
    const [n0, n1] = ends(near.wire);
    const [f0, f1] = ends(far.wire);
    const capStart = new o.BRepBuilderAPI_MakeEdge(new o.gp_Pnt(...n0), new o.gp_Pnt(...f0)).Edge();
    const capEnd = new o.BRepBuilderAPI_MakeEdge(new o.gp_Pnt(...n1), new o.gp_Pnt(...f1)).Edge();
    const strip = new o.BRepBuilderAPI_MakeWire();
    strip.Add(shapeList([...subShapes(near.wire, "edge"), capEnd, ...subShapes(far.wire, "edge"), capStart]));
    if (!strip.IsDone()) throw new FeatureError(`thickness: the wall along ${JSON.stringify(id)} doesn't close`);
    const face = new o.BRepBuilderAPI_MakeFace(strip.Wire(), true).Face();
    faces.push(face);
    // The strip's edges by where they lie: the wire builder may make new ones of those it was given.
    const middle = (e: Shape) => describeEdge(e).centroid;
    const lying = (e: Shape, among: Shape[]) => among.find((x) => distance(vertexAt(middle(e)), x) < 1e-6);
    for (const edge of subShapes(face, "edge")) {
      const onNear = lying(edge, subShapes(near.wire, "edge"));
      const onFar = onNear ? undefined : lying(edge, subShapes(far.wire, "edge"));
      if (onNear) named.push({ edge, ids: [idOf(near.from(onNear) ?? onNear) ?? nearestId(onNear)] });
      else if (onFar) {
        const seg = idOf(far.from(onFar) ?? onFar) ?? nearestId(onFar);
        named.push({ edge, ids: [seg], names: [{ t: "offset", feature: name, face: [side(seg)] }] });
      } else {
        const mid = middle(edge);
        named.push({ edge, ids: [dist(mid, onPlane(sk.frame, path.start)) < dist(mid, onPlane(sk.frame, at)) ? "start" : "end"] });
      }
    }
  }
  const face = faces.length === 1 ? faces[0]! : (() => {
    const c = new o.TopoDS_Compound();
    const builder = new o.TopoDS_Builder();
    builder.MakeCompound(c);
    for (const f of faces) builder.Add(c, f);
    builder.delete();
    return c;
  })();
  // The compound's edges in its order, each named as its face's.
  const byEdge = new ShapeIndex(named.map((x) => x.edge));
  return { sketch: sk, face, edges: subShapes(face, "edge").map((edge) => named[byEdge.indexOf(edge)] ?? { edge, ids: [] }) };
}

/**
 * The sides of a prism tilted by `angle` degrees about where they meet the sketch's plane, outwards
 * along `pull`, the way the extrusion goes, for a positive angle; their names stay.
 */
function tapered(tool: Topo, sides: Shape[], frame: Frame, pull: Vec, angle: number, name: string): Topo {
  const o = oc();
  const mk = new o.BRepOffsetAPI_DraftAngle(tool.shape);
  const pln = new o.gp_Pln(new o.gp_Pnt(...frame.origin), new o.gp_Dir(...frame.normal));
  for (const side of sides) {
    mk.Add(o.TopoDS.Face(side), new o.gp_Dir(...pull), (-angle * Math.PI) / 180, pln, true);
    if (!mk.AddDone()) throw new FeatureError("taper: a side face can't be tilted by this angle");
  }
  mk.Build(progress());
  if (!mk.IsDone()) throw new FeatureError("taper: the tapered extrusion failed");
  return propagate(modification(mk), [tool], [], mk.Shape(), name);
}

function blend(type: "fillet" | "chamfer", body: Body, refs: Ref[], size: number, ctx: FeatureContext): Body {
  expectBody(body, "body");
  const t = body.topo;
  const picked = ctx.resolve(body, "edges", refs, true);
  if (picked.length === 0) throw new FeatureError("no edges selected");
  const o = oc();
  const mk = type === "fillet" ? new o.BRepFilletAPI_MakeFillet(t.shape, o.ChFi3d_FilletShape.ChFi3d_Rational) : new o.BRepFilletAPI_MakeChamfer(t.shape);
  for (const e of picked) mk.Add(size, o.TopoDS.Edge(e));
  mk.Build(progress());
  if (!mk.IsDone()) throw new FeatureError(`the ${type} failed (OCCT)`);
  // Blends propagate along tangent edge chains, and OCCT reports the faces they create as generated
  // from whichever edge or vertex of the chain made them, not only from the picked edges. So every
  // input edge and vertex is asked.
  const gens: { from: Shape; name: Name }[] = t.edges.map((e, i) => ({ from: e, name: { t: "blend", feature: ctx.name, edge: [...t.edgeHist[i]!.values()] } }));
  for (const v of subShapes(t.shape, "vertex")) gens.push({ from: v, name: { t: "corner", feature: ctx.name } });
  return new Body(ctx.name, propagate(mk as unknown as History, [t], gens, mk.Shape(), ctx.name));
}

export const fillet = markReusable(defineFeature<{ body: Body; edges: Ref[]; radius: number }, Body>({
  type: "fillet",
  ...schemas.fillet,
  inputs: ({ body }) => [body],
  build: ({ body, edges, radius }, ctx) => blend("fillet", body, edges, radius, ctx),
}));

export const chamfer = markReusable(defineFeature<{ body: Body; edges: Ref[]; distance: number }, Body>({
  type: "chamfer",
  ...schemas.chamfer,
  inputs: ({ body }) => [body],
  build: ({ body, edges, distance }, ctx) => blend("chamfer", body, edges, distance, ctx),
}));

/**
 * Joins its tool bodies to its target, cuts them from it or intersects them with it, one after
 * another. It consumes the tools as well as the target, as Fusion's Combine does without "Keep
 * Tools" (research/15): a later feature can still use a tool, which forks it.
 */
export const combine = markReusable(defineFeature<{ target: Body; tools: Body[]; operation?: "join" | "cut" | "intersect" }, Body>({
  type: "combine",
  ...schemas.combine,
  inputs: ({ target, tools }) => [target, ...(Array.isArray(tools) ? tools : [])],
  build({ target, tools, operation = "join" }, ctx) {
    expectBody(target, "target");
    if (!Array.isArray(tools) || tools.length === 0) throw new FeatureError("tools: select at least one body");
    tools.forEach((tool, i) => expectBody(tool, `tools[${i}]`));
    if (tools.includes(target)) throw new FeatureError(`tools: ${target.name} is the target`);
    if (!["join", "cut", "intersect"].includes(operation)) throw new FeatureError(`operation: expected join, cut or intersect, got ${String(operation)}`);
    let topo = target.topo;
    for (const tool of tools) {
      const bop = boolean(operation === "join" ? "fuse" : operation === "cut" ? "cut" : "common", topo.shape, tool.topo.shape);
      if (!bop.IsDone()) throw new FeatureError(`the ${operation} with ${tool.name} failed`);
      topo = propagate(simplify(bop), [topo, tool.topo], [], bop.Shape(), ctx.name);
    }
    if (topo.faces.length === 0) throw new FeatureError(`the ${operation} leaves nothing`);
    const made = new Body(ctx.name, topo);
    // A cut keeps the target's decals; the tools' faces it keeps are the target's now, inside it (research/21, "Decal").
    if (operation === "cut") setDecals(made, decalsOf(target));
    return made;
  },
}));

// ---------- decals ----------

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * An image on a planar face of a body (research/21, "Decal"): `width` wide, its height from the
 * image's aspect, its middle at `center` in the face's sketch frame, turned by `angle` degrees about
 * the face's normal. It returns a new version of the body that carries the decal, and later features
 * keep it: the view draws it on the body's faces that lie in the face's plane, within its rectangle.
 * The image is an import's bytes (PNG, JPEG, GIF, WebP or SVG) or an SVG's text; it is never decoded here.
 */
export const decal = markReusable(defineFeature<{ body: Body; face: Ref; image: Uint8Array | string; width: number; center?: [number, number]; angle?: number }, Body>({
  type: "decal",
  ...schemas.decal,
  inputs: ({ body }) => [body],
  build({ body, face, image, width, center = [0, 0], angle = 0 }, ctx) {
    expectBody(body, "body");
    if (!finite(width) || width <= 0) throw new FeatureError(`width: expected a length greater than 0, got ${String(width)}`);
    if (!Array.isArray(center) || center.length !== 2 || !center.every(finite)) throw new FeatureError(`center: expected [x, y], got ${JSON.stringify(center)}`);
    if (!finite(angle)) throw new FeatureError(`angle: expected a number of degrees, got ${String(angle)}`);
    let info;
    try {
      info = imageInfo(image);
    } catch (error) {
      throw new FeatureError(`image: ${(error as Error).message}`);
    }
    const [shape] = ctx.resolve(body, "face", face, false);
    let frame: Frame;
    try {
      frame = frameOnFace(shape!);
    } catch {
      throw new FeatureError("face: a decal lies on a planar face, and this one isn't");
    }
    const yDir = cross(frame.normal, frame.xDir);
    const a = (angle * Math.PI) / 180;
    const u = add(scale(frame.xDir, Math.cos(a)), scale(yDir, Math.sin(a)));
    const d: Decal = {
      name: ctx.name,
      image,
      mimeType: info.mimeType,
      center: add(frame.origin, add(scale(frame.xDir, center[0]), scale(yDir, center[1]))),
      u,
      v: cross(frame.normal, u),
      normal: frame.normal,
      width,
      height: (width * info.height) / info.width,
    };
    const made = new Body(ctx.name, body.topo);
    setDecals(made, [...decalsOf(body), d]);
    return made;
  },
}));

// ---------- STEP files ----------

let stepFiles = 0;

/**
 * The shapes of a STEP file's bytes, or its text, read with OCCT's `STEPControl_Reader` as replicad's
 * `importSTEP` reads them, but synchronously, as the bytes are at hand (research/21, "Files as modules").
 */
function readStep(file: Uint8Array | string): Shape {
  const bytes = typeof file === "string" ? new TextEncoder().encode(file) : file;
  if (!(bytes instanceof Uint8Array)) throw new FeatureError(`file: expected a STEP file's bytes or text, got ${file === undefined ? "nothing" : typeof file}`);
  // ISO 10303-21's files start with their magic, after white space or a byte order mark at most.
  const head = new TextDecoder().decode(bytes.subarray(0, 64)).replace(/^\uFEFF?\s*/, "");
  if (!head.startsWith("ISO-10303-21")) throw new FeatureError("file: it isn't a STEP file");
  const o = oc();
  const fs = (o as unknown as { FS: { writeFile(path: string, data: Uint8Array): void; unlink(path: string): void } }).FS;
  const path = `/patchwork-cad-${++stepFiles}.step`;
  fs.writeFile(path, bytes);
  const reader = new o.STEPControl_Reader();
  try {
    if (reader.ReadFile(path) !== o.IFSelect_ReturnStatus.IFSelect_RetDone) throw new FeatureError("file: the STEP file can't be read");
    reader.TransferRoots(progress());
    const shape = reader.OneShape();
    if (shape.IsNull() || subShapes(shape, "face").length === 0) throw new FeatureError("file: the STEP file has no shapes with faces");
    return shape;
  } finally {
    reader.delete();
    fs.unlink(path);
  }
}

/**
 * A body of a STEP file (research/21, "Files as modules"): `step({ file: bracket })`, where `bracket`
 * is an import's bytes. All its shapes are one body, its faces named by their centroids, as
 * `body()` names an adopted shape's (research/11), `step1.faceAt([…])`; it can be joined, cut and
 * filleted as any other. Model units are millimetres: OCCT converts the file's own units to them.
 */
export const step = markReusable(defineFeature<{ file: Uint8Array | string }, Body>({
  type: "step",
  ...schemas.step,
  fallback: (_, name) => emptyBody(name),
  build: ({ file }, ctx) => adoptShape(readStep(file), ctx.name),
}));

// ---------- adopting shapes ----------

type Adoptable = AnyShape | Body;

/** What `body()` adopts: a shape, a body, an object of them by name, or a function that returns those, like a model's `main`. */
export type BodySource = Adoptable | Readonly<Record<string, Adoptable>> | (() => Adoptable | Readonly<Record<string, Adoptable>>);

/** Whether `value` is an object of shapes by name, like a model's `return { base, lid }`, rather than a shape. */
const isNamed = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

/**
 * A body from a shape without history. Each face is named by its centroid (`cut_plate.faceAt([…])`),
 * each edge by its adjacent faces. A body of this library is treated the same: its history is not
 * kept (research/11, "Open"). A replicad shape is copied: replicad deletes its OCCT shape once the
 * shape is garbage-collected, or when the model deletes it, and a body may be reused in later builds
 * (research/25).
 */
function adoptOne(value: unknown, name: string): Body {
  const shape = value instanceof Body ? value.topo.shape : value instanceof ReplicadShape ? copyShape(value.wrapped as Shape) : undefined;
  if (!shape) throw new FeatureError(`expected a shape, got ${value === undefined ? "nothing" : typeof value}`);
  return adoptShape(shape, name);
}

/** A body of an OCCT shape without history, its faces named by their centroids (`adoptOne`). */
function adoptShape(shape: Shape, name: string): Body {
  const faces = subShapes(shape, "face");
  const hist: Hist[] = faces.map((f) => {
    const n: Name = { t: "at", feature: name, near: describeFace(f).centroid };
    return new Map([[key(n), n]]);
  });
  return new Body(name, withTopology(shape, faces, hist));
}

const adopt = markReusable(defineFeature<{ source: BodySource }, Body | Record<string, Body>>({
  type: "body",
  ...schemas.body,
  // A failing function makes empty bodies, as many as are declared, so that only it and its users fail.
  fallback: (_, name, _message, meta) => (meta.destructured ? Object.fromEntries(Object.entries(meta.destructured).map(([k, n]) => [k, emptyBody(n)])) : emptyBody(name)),
  build: ({ source }, ctx, meta: FeatureMeta) => adoptMade(typeof source === "function" ? source() : source, ctx.name, meta),
}));

/**
 * Bodies of what a function made, as `body()` and `model()` adopt it: a body of a shape, or bodies by
 * name of an object, those declared if it is destructured. `adopt` makes each one's body.
 */
function adoptMade(value: unknown, name: string, meta: FeatureMeta, adopt: (value: unknown, name: string) => Body = adoptOne): Body | Record<string, Body> {
  if (!isNamed(value)) {
    const declared = Object.keys(meta.destructured ?? {});
    if (declared.length > 0) throw new FeatureError(`${declared.join(", ")} ${declared.length === 1 ? "is" : "are"} declared, but it made one shape`);
    return adopt(value, name);
  }
  // Destructured, it adopts the declared keys only, as destructuring reads only those.
  const keys = meta.destructured ? Object.keys(meta.destructured) : Object.keys(value);
  const missing = keys.filter((k) => !Object.hasOwn(value, k));
  if (missing.length > 0) {
    const made = Object.keys(value);
    throw new FeatureError(`${missing.join(", ")} ${missing.length === 1 ? "isn't one" : "aren't"} of its outputs${made.length > 0 ? `, which are ${made.join(", ")}` : "; it has none"}`);
  }
  return Object.fromEntries(keys.map((k) => [k, adopt(value[k], meta.destructured?.[k] ?? `${name}.${k}`)]));
}

/**
 * Another model's body as a body of this one, its faces and edges named through it as a joint's
 * copy's are, by the other model's own features: `lid.lid.side.front` is the face `lid.side.front`
 * of the other model, in this one's `lid`. So a reference to it holds when the other model's
 * parameters change, as references in that model do. It keeps its decals. A replicad shape it
 * returned has no names to keep and is adopted (`adoptOne`).
 */
function through(value: unknown, name: string): Body {
  if (!(value instanceof Body)) return adoptOne(value, name);
  const made = new Body(name, copyOf(value.topo, name));
  setDecals(made, decalsOf(value));
  return made;
}

/** What `model()` calls: another model's module, its `main` as the default export and the values it is made with by default. */
export interface ModelModule {
  default: (params: Record<string, unknown>) => unknown;
  defaultParams?: Readonly<Record<string, unknown>>;
}

const whatIs = (value: unknown) => (value === undefined ? "nothing" : value === null ? "null" : Array.isArray(value) ? "an array" : typeof value);

const callModel = markReusable(defineFeature<{ of: ModelModule; params?: Readonly<Record<string, unknown>> }, Body | Record<string, Body>>({
  type: "model",
  ...schemas.model,
  // A model that fails makes empty bodies, as many as are declared, as a failing body() does.
  fallback: (_, name, _message, meta) => (meta.destructured ? Object.fromEntries(Object.entries(meta.destructured).map(([k, n]) => [k, emptyBody(n)])) : emptyBody(name)),
  build({ of, params }, ctx, meta: FeatureMeta) {
    if (typeof of !== "object" || of === null || typeof of.default !== "function") throw new FeatureError(`of: expected a model, imported as \`import * as lid_model from "…"\`, got ${typeof of === "function" ? "a function" : whatIs(of)}`);
    const defaults = of.defaultParams;
    if (params !== undefined && !isNamed(params)) throw new FeatureError(`params: expected values by name, e.g. { width: 80 }, got ${whatIs(params)}`);
    // A model's parameters are its defaults' keys; one that has none takes any.
    if (params && isNamed(defaults)) {
      const unknown = Object.keys(params).filter((k) => !Object.hasOwn(defaults, k));
      const known = Object.keys(defaults);
      if (unknown.length > 0) throw new FeatureError(`params: ${unknown.join(", ")} ${unknown.length === 1 ? "isn't a parameter" : "aren't parameters"} of the model, ${known.length > 0 ? `whose parameters are ${known.join(", ")}` : "which has none"}`);
    }
    const main = of.default;
    return adoptMade(buildApart(() => main({ ...defaults, ...params })), ctx.name, meta, through);
  },
}));

/**
 * The bodies of another model, made with values for its parameters, which features use as any
 * other's: `const { lid, base } = model({ of: lid_model, params: { width: 80 } })`, where
 * `lid_model` is the model imported as a module, `import * as lid_model from "automerge:…"`. It
 * calls the model's `main` with its `defaultParams` and `params` over them, and gives what it
 * returns as `body()` does: a body for a shape, and an object of bodies, destructured or not, for an
 * object. Their faces are named through it by the other model's features, `lid.lid.side.front`.
 */
export function model<R extends Body | Record<string, Body> = Record<string, Body>>(params: { of: ModelModule; params?: Readonly<Record<string, unknown>> }, meta?: FeatureMeta): R {
  return callModel(params, meta) as R;
}

/**
 * Adopts shapes made with replicad as bodies that features can use, e.g.
 * `const cut_plate = body(() => plate.cut(bore))` or `const { base, lid } = body(() => box.default(box.defaultParams))`
 * (research/11). It returns a body for a shape and an object of bodies for an object, as `main` does.
 */
export function body(source: Adoptable | (() => Adoptable), meta?: FeatureMeta): Body;
export function body<K extends string>(source: Readonly<Record<K, Adoptable>> | (() => Readonly<Record<K, Adoptable>>), meta?: FeatureMeta): Record<K, Body>;
export function body(source: BodySource, meta?: FeatureMeta): Body | Record<string, Body>;
export function body(source: BodySource, meta?: FeatureMeta): Body | Record<string, Body> {
  return adopt({ source }, meta);
}

// ---------- trying out build progress ----------

const wait = markReusable(defineFeature<{ seconds: number; body?: Body }, Body | Record<string, never>>({
  type: "delay",
  ...schemas.delay,
  inputs: ({ body }) => [body],
  fallback: () => ({}),
  build({ seconds, body }, ctx) {
    if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) throw new FeatureError(`seconds: expected a duration of at least 0, got ${String(seconds)}`);
    if (body !== undefined) expectBody(body, "body");
    const end = performance.now() + seconds * 1000;
    while (performance.now() < end);
    return body ? new Body(ctx.name, body.topo) : {};
  },
}));

/**
 * Waits `seconds` and makes nothing, as a slow feature would, to try out build progress
 * (research/23): `delay(2)`. As every feature, it is reused while its arguments are the same, so it
 * waits again only when they change. `delay({ seconds: 2, body: fillet1 })` also waits whenever
 * `fillet1` changes, and passes it on as a new version of the body.
 */
export function delay(seconds: number, meta?: FeatureMeta): Record<string, never>;
export function delay(params: { seconds: number; body: Body }, meta?: FeatureMeta): Body;
export function delay(params: number | { seconds: number; body?: Body }, meta?: FeatureMeta): Body | Record<string, never> {
  return wait(typeof params === "number" ? { seconds: params } : params, meta);
}
