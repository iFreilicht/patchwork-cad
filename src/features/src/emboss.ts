/**
 * Emboss (research/26, "Emboss and wrap project a profile onto a face, then extrude it"): regions of
 * a sketch projected along its normal onto a face of a body and raised from it or sunk into it by a
 * depth that follows the face, as Fusion's Emboss without wrapping: on a cylinder, the letters'
 * tops are round as the cylinder is. Their walls are named by the segments they come from,
 * `emboss1.side.a`, their tops or floors as the offset of the face, `emboss1.offset(shaft.side.c)`.
 */
import { scale } from "./geom.ts";
import type { Name } from "./names.ts";
import { boolean, listToArray, oc, progress, shapeList, subShapes, type Shape } from "./oc.ts";
import { propagate, type History, type Topo } from "./topo.ts";
import { Body, defineFeature, expectBody, FeatureError, markReusable, type Sketch } from "./feature.ts";
import type { RegionRef } from "./profile.ts";
import type { Ref } from "./refs.ts";
import { distance, isValid, listOf, moveFace, profileFace, simplify, sweepTopo } from "./ops.ts";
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
  defineFeature<{ sketch: Sketch; regions?: RegionRef | RegionRef[]; body: Body; face: Ref; depth: number; operation?: "emboss" | "deboss" }, Body>({
    type: "emboss",
    ...schemas.emboss,
    inputs: ({ body }) => [body],
    build({ sketch, regions, body, face, depth, operation = "emboss" }, ctx) {
      const { sketch: sk, face: profile, edges } = profileFace(sketch, regions, ctx);
      expectBody(body, "body");
      if (!finite(depth) || depth <= 0) throw new FeatureError(`depth: expected a length greater than 0, got ${String(depth)}`);
      if (operation !== "emboss" && operation !== "deboss") throw new FeatureError(`operation: expected emboss or deboss, got ${String(operation)}`);
      const [onFace] = ctx.resolve(body, "face", face, true);
      const o = oc();
      const t = body.topo;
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
