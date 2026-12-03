/**
 * Emboss (research/26, "Emboss and wrap project a profile onto a face, then extrude it"): regions of
 * a sketch projected along its normal onto a face of a body and raised from it or sunk into it by a
 * depth that follows the face, as Fusion's Emboss without wrapping: on a cylinder, the letters'
 * tops are round as the cylinder is. Their walls are named by the segments they come from,
 * `emboss1.side.a`, their tops or floors as the offset of the face, `emboss1.offset(shaft.side.c)`.
 */
import { add, cross, describeEdge, describeFace, dot, scale, sub, type Vec } from "./geom.ts";
import { key, type Name } from "./names.ts";
import { boolean, listToArray, oc, progress, shapeList, subShapes, type Shape } from "./oc.ts";
import { propagate, withTopology, type History, type Topo } from "./topo.ts";
import { Body, defineFeature, expectBody, FeatureError, markReusable, type Sketch } from "./feature.ts";
import type { RegionRef } from "./profile.ts";
import type { Ref } from "./refs.ts";
import { distance, isValid, listOf, moveFace, profileFace, simplify, sweepTopo, vertexAt } from "./ops.ts";
import { pieceOf } from "./datums.ts";
import { partOf } from "./split.ts";
import { schemas } from "./schema.ts";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The body offset by `by`, out or in, its faces named as the offsets of the body's (`shell1.offset(…)`'s kind). */
function offsetBody(t: Topo, by: number, name: string): Topo {
  const o = oc();
  const mk = new o.BRepOffsetAPI_MakeOffsetShape();
  mk.PerformByJoin(t.shape, by, 1e-3, o.BRepOffset_Mode.BRepOffset_Skin, false, false, o.GeomAbs_JoinType.GeomAbs_Intersection, false, progress());
  if (!mk.IsDone()) throw new FeatureError("the emboss failed (OCCT): the body can't be offset by its depth");
  const gens = t.faces.map((f, i): { from: Shape; name: Name } => ({ from: f, name: { t: "offset", feature: name, face: [...t.faceHist[i]!.values()] } }));
  return propagate({ Generated: (s) => mk.Generated(s), Modified: () => listOf([]), IsDeleted: () => true }, [], gens, mk.Shape(), name);
}

/**
 * Raises regions of a sketch (`regions`, all of a sketch with one) from face `face` of `body` by
 * `depth`, or sinks them into it with `operation: "deboss"`, projected along the sketch's normal
 * onto the face. Only what lies on that face is raised or sunk, not where the projection meets the
 * body elsewhere.
 */
export const emboss = markReusable(
  defineFeature<{ sketch: Sketch; regions?: RegionRef | RegionRef[]; body: Body; face: Ref; depth: number; operation?: "emboss" | "deboss"; wrap?: boolean }, Body>({
    type: "emboss",
    ...schemas.emboss,
    inputs: ({ body }) => [body],
    build({ sketch, regions, body, face, depth, operation = "emboss", wrap = false }, ctx) {
      const { sketch: sk, face: profile, edges } = profileFace(sketch, regions, ctx);
      expectBody(body, "body");
      if (!finite(depth) || depth <= 0) throw new FeatureError(`depth: expected a length greater than 0, got ${String(depth)}`);
      if (operation !== "emboss" && operation !== "deboss") throw new FeatureError(`operation: expected emboss or deboss, got ${String(operation)}`);
      if (typeof wrap !== "boolean") throw new FeatureError(`wrap: expected true or false, got ${String(wrap)}`);
      const [onFace] = ctx.resolve(body, "face", face, true);
      const o = oc();
      const t = body.topo;
      if (wrap) return new Body(ctx.name, wrapped(sk, profile, edges, body, onFace!, depth, operation, ctx.name));
      // The profile swept far along the sketch's normal, both ways, through the body.
      const box = new o.Bnd_Box();
      o.BRepBndLib.Add(t.shape, box, true);
      o.BRepBndLib.Add(profile, box, true);
      const reach = 2 * Math.sqrt(box.SquareExtent()) + 1;
      box.delete();
      const base = moveFace(profile, scale(sk.frame.normal, -reach));
      const prism = new o.BRepPrimAPI_MakePrism(base, new o.gp_Vec(...scale(sk.frame.normal, 2 * reach)), false, true);
      prism.Build(progress());
      if (!prism.IsDone()) throw new FeatureError("the emboss failed (OCCT)");
      const baseEdges = subShapes(base, "edge");
      const tool = sweepTopo(prism.Shape(), (e) => listToArray(prism.Generated(e)), edges.map(({ ids }, k) => ({ edge: baseEdges[k]!, ids })), { start: subShapes(prism.FirstShape(), "face"), end: subShapes(prism.LastShape(), "face") }, ctx.name).topo;
      const shifted = offsetBody(t, operation === "emboss" ? depth : -depth, ctx.name);
      // The layer between the body and its offset, within the projection.
      const [outer, inner] = operation === "emboss" ? [shifted, t] : [t, shifted];
      const within = boolean("common", tool.shape, outer.shape);
      if (!within.IsDone()) throw new FeatureError("the emboss failed (OCCT)");
      const inTool = propagate(within as unknown as History, [tool, outer], [], within.Shape(), ctx.name);
      const layer = boolean("cut", inTool.shape, inner.shape);
      if (!layer.IsDone()) throw new FeatureError("the emboss failed (OCCT)");
      const layerTopo = propagate(layer as unknown as History, [inTool, inner], [], layer.Shape(), ctx.name);
      // Only the parts on the face, and of those the ones the sketch looks at, where there are: on its near
      // side where the body lies all to one side of it, as a closed face, e.g. a cylinder's, meets the projection twice.
      const n = sk.frame.normal;
      const along = (p: readonly number[]) => n[0] * (p[0]! - sk.frame.origin[0]) + n[1] * (p[1]! - sk.frame.origin[1]) + n[2] * (p[2]! - sk.frame.origin[2]);
      const bounds = new o.Bnd_Box();
      o.BRepBndLib.Add(t.shape, bounds, true);
      const [min, max] = [bounds.CornerMin(), bounds.CornerMax()];
      const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [k & 1 ? max.X() : min.X(), k & 2 ? max.Y() : min.Y(), k & 4 ? max.Z() : min.Z()]);
      bounds.delete();
      const sides = corners.map(along);
      const middle = along(corners[0]!.map((x, i) => (x + corners[7]![i]!) / 2));
      const facing = (solid: Shape) => {
        const g = new o.GProp_GProps();
        o.BRepGProp.VolumeProperties(solid, g, false, false, false);
        const c = g.CentreOfMass();
        const at = along([c.X(), c.Y(), c.Z()]);
        if (Math.min(...sides) >= -1e-6) return at < middle;
        if (Math.max(...sides) <= 1e-6) return at > middle;
        return at > 0;
      };
      const onIt = subShapes(layerTopo.shape, "solid").filter((s) => distance(s, onFace!) < 1e-6);
      const near = onIt.filter(facing);
      const on = near.length ? near : onIt;
      if (!on.length) throw new FeatureError(`face: the profile doesn't reach the face along the sketch's normal`);
      const part = partOf(layerTopo, on);
      const bop = operation === "emboss" ? new o.BRepAlgoAPI_Fuse() : new o.BRepAlgoAPI_Cut();
      bop.SetArguments(shapeList([t.shape]));
      bop.SetTools(shapeList([part.shape]));
      bop.SetNonDestructive(true);
      bop.Build(progress());
      if (!bop.IsDone()) throw new FeatureError("the emboss failed (OCCT)");
      const made = propagate(simplify(bop), [t, part], [], bop.Shape(), ctx.name);
      if (!isValid(made.shape)) throw new FeatureError("the emboss isn't a valid solid");
      const unnamed = made.faceHist.filter((h) => !h.size).length;
      if (unnamed) throw new FeatureError(`the emboss made ${unnamed} faces that OCCT's history doesn't name`);
      return new Body(ctx.name, made);
    },
  }),
);

/**
 * Regions of a sketch wrapped round a cylindrical face, as Fusion's emboss with "Wrap to face": the
 * sketch's lengths across the axis become lengths round the cylinder, those along it stay, so that a
 * label keeps its size. The sketch lies along the axis; its plane faces the cylinder. The wrapped
 * profile is thickened out of the face by `depth`, or into it, and joined to the body or cut from
 * it: its walls named by the segments they come from, its top or floor as the offset of the face.
 */
function wrapped(sk: Sketch, profile: Shape, edges: readonly { edge: Shape; ids: readonly string[] }[], body: Body, onFace: Shape, depth: number, operation: "emboss" | "deboss", name: string): Topo {
  const o = oc();
  const piece = pieceOf(onFace, "face", "a face to wrap onto");
  if (piece.type !== "cylinder") throw new FeatureError("wrap: a profile wraps round a cylindrical face");
  const z = piece.z;
  const n = sk.frame.normal;
  if (Math.abs(dot(n, z)) > 1e-6) throw new FeatureError("wrap: the sketch has to lie along the cylinder's axis to wrap round it");
  const r = piece.radius;
  // From the axis towards the sketch, and round the axis from there.
  const away = dot(n, sub(piece.origin, sk.frame.origin)) < 0 ? n : scale(n, -1);
  const round = cross(z, away);
  const surface = new o.Geom_CylindricalSurface(new o.gp_Ax3(new o.gp_Pnt(...piece.origin), new o.gp_Dir(...z), new o.gp_Dir(...away)), r);
  const uv = (p: Vec): [number, number] => [dot(sub(p, piece.origin), round) / r, dot(sub(p, piece.origin), z)];
  const point = (p: { X(): number; Y(): number; Z(): number }): Vec => [p.X(), p.Y(), p.Z()];
  /** An edge of the profile on the sketch's plane as an edge on the cylinder: a line as a line in its parameters, a curve through points of it. */
  const onCylinder = (e: Shape): Shape => {
    const ad = new o.BRepAdaptor_Curve(o.TopoDS.Edge(e));
    const [t0, t1] = [ad.FirstParameter(), ad.LastParameter()];
    const reversed = e.Orientation() === o.TopAbs_Orientation.TopAbs_REVERSED;
    const at = (t: number) => uv(point(ad.Value(t)));
    let curve;
    if (ad.GetType() === o.GeomAbs_CurveType.GeomAbs_Line) {
      const [a, b] = [at(t0), at(t1)];
      curve = new o.GC_MakeSegment2d(new o.gp_Pnt2d(...a), new o.gp_Pnt2d(...b)).Value();
    } else {
      const count = 64;
      const pts = new o.NCollection_Array1_gp_Pnt2d(1, count + 1);
      for (let i = 0; i <= count; i++) pts.SetValue(i + 1, new o.gp_Pnt2d(...at(t0 + ((t1 - t0) * i) / count)));
      const fit = new o.Geom2dAPI_PointsToBSpline(pts, 3, 8, o.GeomAbs_Shape.GeomAbs_C2, 1e-6);
      if (!fit.IsDone()) throw new FeatureError("wrap: a curve of the profile can't be wrapped");
      curve = fit.Curve();
    }
    ad.delete();
    const made = new o.BRepBuilderAPI_MakeEdge(curve, surface).Edge();
    return reversed ? made.Reversed() : made;
  };
  const wires = subShapes(profile, "wire").map((w) => {
    const mk = new o.BRepBuilderAPI_MakeWire();
    mk.Add(shapeList(subShapes(w, "edge").map(onCylinder)));
    if (!mk.IsDone()) throw new FeatureError("wrap: the wrapped profile doesn't close");
    const wire = mk.Wire();
    o.BRepLib.BuildCurves3d(wire);
    return wire;
  });
  if (subShapes(profile, "face").length !== 1) throw new FeatureError("wrap: wrap one region, or regions that touch, at a time");
  const areaOf = (f: Shape) => {
    const g = new o.GProp_GProps();
    o.BRepGProp.SurfaceProperties(f, g, false, false);
    return g.Mass();
  };
  // Wrapping keeps areas: of the wire's two sides on the cylinder, the face is the one as large as the profile.
  const want = areaOf(profile);
  if (2 * Math.PI * r * 0.999 < Math.max(...subShapes(profile, "edge").map((e) => Math.abs(uv(describeEdge(e).ends[1])[0] - uv(describeEdge(e).ends[0])[0]) * r))) throw new FeatureError("wrap: the profile is wider than the cylinder is round");
  const faceOf = (outer: Shape, holes: Shape[]) => {
    for (const flip of [false, true]) {
      const mk = new o.BRepBuilderAPI_MakeFace(surface, o.TopoDS.Wire(flip ? outer.Reversed() : outer), true);
      for (const h of holes) mk.Add(o.TopoDS.Wire(flip ? h.Reversed() : h));
      if (!mk.IsDone()) continue;
      const f = mk.Face();
      if (Math.abs(areaOf(f) - want) < want * 1e-3 + 1e-6) return f;
    }
    throw new FeatureError("wrap: the wrapped profile isn't a face of the cylinder");
  };
  const outerIndex = subShapes(profile, "wire").findIndex((w) => w.IsSame(o.BRepTools.OuterWire(o.TopoDS.Face(subShapes(profile, "face")[0]!))));
  const wrappedFace = faceOf(wires[outerIndex]!, wires.filter((_, i) => i !== outerIndex));
  // Thickened out of the cylinder for an emboss, into it for a deboss, whichever way the face's normal points.
  const thicken = (by: number) => {
    const thick = new o.BRepOffsetAPI_MakeThickSolid();
    thick.MakeThickSolidBySimple(wrappedFace, by);
    thick.Build(progress());
    if (!thick.IsDone()) throw new FeatureError("wrap: the wrapped profile can't be thickened by the depth");
    return thick.Shape();
  };
  const goal = operation === "emboss" ? r + depth : r - depth;
  const reaches = (shape: Shape) => subShapes(shape, "face").some((f) => {
    const info = describeFace(f);
    return info.type === "cylinder" && Math.abs((info.radius ?? 0) - goal) < 1e-6;
  });
  let solid = thicken(depth);
  if (!reaches(solid)) solid = thicken(-depth);
  if (!reaches(solid)) throw new FeatureError("wrap: the wrapped profile can't be thickened by the depth");
  // A solid whose faces face inwards has a negative volume: turned round, it is the space it bounds.
  const g = new o.GProp_GProps();
  o.BRepGProp.VolumeProperties(solid, g, false, false, false);
  if (g.Mass() < 0) solid = solid.Reversed();
  // Names by place: the face on the cylinder is the floor, its offset the top, each wall by the profile segment whose wrapped middle it holds.
  const faces = subShapes(solid, "face");
  const onFaceNames = [...(body.topo.faceHist[body.topo.faces.findIndex((f) => f.IsSame(onFace))] ?? new Map()).values()];
  const top: Name = { t: "offset", feature: name, face: onFaceNames };
  const floor: Name = { t: "cap", feature: name, cap: "start" };
  const middles = edges.map(({ edge, ids }) => {
    const ad = new o.BRepAdaptor_Curve(o.TopoDS.Edge(edge));
    const [u, v] = uv(point(ad.Value((ad.FirstParameter() + ad.LastParameter()) / 2)));
    ad.delete();
    return { ids, at: add(piece.origin, add(scale(z, v), add(scale(away, r * Math.cos(u)), scale(round, r * Math.sin(u))))) };
  });
  const hist = faces.map((f) => {
    const h = new Map<string, Name>();
    const info = describeFace(f);
    const onSurface = info.type === "cylinder" && Math.abs((info.radius ?? 0) - r) < 1e-6;
    const offset = info.type === "cylinder" && Math.abs((info.radius ?? 0) - (operation === "emboss" ? r + depth : r - depth)) < 1e-6;
    if (onSurface) h.set(key(floor), floor);
    else if (offset) h.set(key(top), top);
    else
      for (const m of middles)
        if (distance(vertexAt(m.at), f) < 1e-5)
          for (const seg of m.ids) {
            const side: Name = { t: "side", feature: name, seg };
            h.set(key(side), side);
          }
    return h;
  });
  if (hist.some((h) => !h.size)) throw new FeatureError("wrap: a face of the wrapped profile has no name");
  const tool = withTopology(solid, faces, hist);
  const bop = boolean(operation === "emboss" ? "fuse" : "cut", body.topo.shape, solid);
  if (!bop.IsDone()) throw new FeatureError("the emboss failed (OCCT)");
  const made = propagate(simplify(bop), [body.topo, tool], [], bop.Shape(), name);
  if (!isValid(made.shape)) throw new FeatureError("the emboss isn't a valid solid");
  return made;
}
