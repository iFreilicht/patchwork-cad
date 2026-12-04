/**
 * Ribs (research/26, "Rib and web are thin extrusions up to the next faces"): a wall `thickness`
 * thick, half to each side of a sketch, from an open path of the sketch until it meets the body, as
 * Fusion's Rib with "To Next". Its top, along the path, is named by the path's segments,
 * `rib1.side.a`, its two flat sides `rib1.start` and `rib1.end`, as an extrusion's caps.
 */
import { add, cross, dist, scale, sub, unit, type Vec } from "./geom.ts";
import { boolean, listToArray, oc, progress, subShapes, type Shape } from "./oc.ts";
import { propagate, type History } from "./topo.ts";
import { Body, defineFeature, expectBody, FeatureError, markReusable, Sketch } from "./feature.ts";
import { distance, isValid, moveFace, simplify, sweepTopo } from "./ops.ts";
import { resolvePath, type SketchPath } from "./sweeps.ts";
import { partOf } from "./split.ts";
import { schemas } from "./schema.ts";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const point = (v: { X(): number; Y(): number; Z(): number }): Vec => [v.X(), v.Y(), v.Z()];

/** The volume of a shape, e.g. to tell whether a boolean left anything. */
function volumeOf(shape: Shape): number {
  const o = oc();
  const g = new o.GProp_GProps();
  o.BRepGProp.VolumeProperties(shape, g, false, false, false);
  return g.Mass();
}

/**
 * A rib on `body` from open path `path` of a sketch, `sketch1.path("polyline")`, `thickness` thick,
 * half to each side of the sketch's plane, reaching from the path across it, square to the line from
 * the path's start to its end, until it meets the body; `flip` reaches the other way where both
 * meet it. It joins the body.
 */
export const rib = markReusable(
  defineFeature<{ body: Body; path: SketchPath; thickness: number; flip?: boolean }, Body>({
    type: "rib",
    ...schemas.rib,
    inputs: ({ body }) => [body],
    build({ body, path, thickness, flip = false }, ctx) {
      expectBody(body, "body");
      if (!finite(thickness) || thickness <= 0) throw new FeatureError(`thickness: expected a length greater than 0, got ${String(thickness)}`);
      if (typeof flip !== "boolean") throw new FeatureError(`flip: expected true or false, got ${String(flip)}`);
      if (typeof path !== "object" || path === null || !(path.sketch instanceof Sketch)) throw new FeatureError('path: expected a sketch\'s open path, e.g. sketch1.path("polyline")');
      const sk = path.sketch;
      const wire = resolvePath(path, undefined, "path", "body", ctx);
      const o = oc();
      const edges = subShapes(wire, "edge");
      const ends = subShapes(wire, "vertex").map((v) => point(o.BRep_Tool.Pnt(o.TopoDS.Vertex(v))));
      const closed = o.BRep_Tool.IsClosed(wire);
      if (closed) throw new FeatureError("path: a rib goes along an open path");
      // The wire's ends: the vertices that only one of its edges has.
      const count = new Map<number, number>();
      const vertices = subShapes(wire, "vertex");
      edges.forEach((e) => subShapes(e, "vertex").forEach((v) => {
        const k = vertices.findIndex((x) => x.IsSame(v));
        count.set(k, (count.get(k) ?? 0) + 1);
      }));
      const [first, last] = [...count].filter(([, n]) => n === 1).map(([k]) => ends[k]!);
      if (!first || !last || dist(first, last) < 1e-9) throw new FeatureError("path: a rib goes along an open path whose ends are apart");
      const n = sk.frame.normal;
      /** The middle of an edge. */
      const middle = (e: Shape): Vec => {
        const ad = new o.BRepAdaptor_Curve(o.TopoDS.Edge(e));
        const p = point(ad.Value((ad.FirstParameter() + ad.LastParameter()) / 2));
        ad.delete();
        return p;
      };
      const middles = edges.map(middle);
      const segments = segmentIds(sk, path.path);
      // Across the path, in the sketch's plane.
      const across = unit(cross(n, unit(sub(last, first))));
      const box = new o.Bnd_Box();
      o.BRepBndLib.Add(body.topo.shape, box, true);
      o.BRepBndLib.Add(wire, box, true);
      const reach = 2 * Math.sqrt(box.SquareExtent()) + 1;
      box.delete();
      // The strip from the path, across the plane, and its slab, half the thickness to each side.
      const slab = (way: number) => {
        const d = scale(across, way * reach);
        const t = new o.gp_Trsf();
        t.SetTranslation(new o.gp_Vec(...d));
        const far = new o.BRepBuilderAPI_Transform(wire, t, true, false).Shape();
        const mk = new o.BRepBuilderAPI_MakeWire();
        for (const e of edges) mk.Add(o.TopoDS.Edge(e));
        mk.Add(new o.BRepBuilderAPI_MakeEdge(new o.gp_Pnt(...last), new o.gp_Pnt(...add(last, d))).Edge());
        for (const e of subShapes(far, "edge")) mk.Add(o.TopoDS.Edge(e));
        mk.Add(new o.BRepBuilderAPI_MakeEdge(new o.gp_Pnt(...add(first, d)), new o.gp_Pnt(...first)).Edge());
        if (!mk.IsDone()) throw new FeatureError("path: the rib's outline failed");
        const face = moveFace(new o.BRepBuilderAPI_MakeFace(mk.Wire(), true).Face(), scale(n, -thickness / 2));
        const prism = new o.BRepPrimAPI_MakePrism(face, new o.gp_Vec(...scale(n, thickness)), false, true);
        prism.Build(progress());
        if (!prism.IsDone()) throw new FeatureError("the rib failed (OCCT)");
        // Its edges along the path are named by the path's segments, the others by where they lie.
        const faceEdges = subShapes(face, "edge");
        const ids = (e: Shape): string[] => {
          const at = add(middle(e), scale(n, thickness / 2));
          const k = middles.findIndex((m) => dist(m, at) < 1e-6);
          return [k >= 0 ? (segments[k] ?? `${k + 1}`) : "far"];
        };
        return sweepTopo(prism.Shape(), (e) => listToArray(prism.Generated(e)), faceEdges.map((edge) => ({ edge, ids: ids(edge) })), { start: subShapes(prism.FirstShape(), "face"), end: subShapes(prism.LastShape(), "face") }, ctx.name).topo;
      };
      const meets = (way: number) => {
        const s = slab(way);
        const common = boolean("common", s.shape, body.topo.shape);
        return { s, meets: common.IsDone() && volumeOf(common.Shape()) > 1e-9 };
      };
      const ways = flip ? [-1, 1] : [1, -1];
      const tried = ways.map((w) => meets(w));
      const chosen = tried.find((x) => x.meets);
      if (!chosen) throw new FeatureError(`path: the rib meets ${body.name} neither way across the sketch`);
      // The slab up to the body: the part of it outside the body that the path bounds.
      const cut = boolean("cut", chosen.s.shape, body.topo.shape);
      if (!cut.IsDone()) throw new FeatureError("the rib failed (OCCT)");
      const outside = propagate(cut as unknown as History, [chosen.s, body.topo], [], cut.Shape(), ctx.name);
      const touching = subShapes(outside.shape, "solid").filter((s) => distance(s, wire) < 1e-6);
      if (!touching.length) throw new FeatureError("path: the path lies inside the body");
      const ribTopo = partOf(outside, touching);
      const fuse = boolean("fuse", body.topo.shape, ribTopo.shape);
      if (!fuse.IsDone()) throw new FeatureError("the rib failed (OCCT)");
      const made = propagate(simplify(fuse), [body.topo, ribTopo], [], fuse.Shape(), ctx.name);
      if (!isValid(made.shape)) throw new FeatureError("the rib isn't a valid solid");
      return new Body(ctx.name, made);
    },
  }),
);

/** The ids of the segments of path `id` of a sketch, in order, as their edges are. */
function segmentIds(sketch: Sketch, id: string): string[] {
  const p = sketch.profile;
  if (p.kind !== "paths") return [];
  return p.paths.find((x) => x.id === id)?.segments.map((s) => s.id) ?? [];
}
