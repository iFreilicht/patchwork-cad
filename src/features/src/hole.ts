/**
 * Holes (research/26, "Conveniences over cuts"): a revolved cut at a point of a planar face, as
 * Fusion's Hole: simple, counterbored or countersunk, by a depth with a drill point or through. Its
 * faces are named by the parts of a hole: `hole1.side.wall`, `.tip`, `.floor`, `.bore`, `.sink`.
 */
import { add, cross, scale, type Vec } from "./geom.ts";
import { listToArray, oc, progress, subShapes, type Shape } from "./oc.ts";
import { Body, defineFeature, expectBody, FeatureError, markReusable } from "./feature.ts";
import type { Ref } from "./refs.ts";
import { resolvePlane } from "./datums.ts";
import { operate, sweepTopo } from "./ops.ts";
import { nameUnreported } from "./sweeps.ts";
import { schemas } from "./schema.ts";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

type Kind = "simple" | "counterbore" | "countersink";
const KINDS: readonly Kind[] = ["simple", "counterbore", "countersink"];

/** How far a hole through goes: through any part this library is meant for. */
const THROUGH = 1000;

/** A hole's profile, as `[radius, depth]` points from the face's middle outwards and down, and the part of the hole each segment from one to the next turns into. */
function profile(kind: Kind, r: number, depth: number | undefined, tip: number, bore: { r: number; depth: number }, sink: { r: number; angle: number }): { points: [number, number][]; ids: string[] } {
  // A lip above the face, so that the cut doesn't meet the face exactly; it cuts nothing.
  const top = kind === "counterbore" ? bore.r : kind === "countersink" ? sink.r : r;
  const points: [number, number][] = [[0, -1], [top, -1]];
  const ids: string[] = ["lip"];
  if (kind === "counterbore") {
    points.push([bore.r, bore.depth], [r, bore.depth]);
    ids.push("bore", "floor");
  } else if (kind === "countersink") {
    points.push([sink.r, 0], [r, (sink.r - r) / Math.tan((sink.angle * Math.PI) / 360)]);
    ids.push("rim", "sink");
  }
  const bottom = depth ?? THROUGH;
  points.push([r, bottom]);
  ids.push("wall");
  const pointed = depth !== undefined && tip < 180;
  points.push([0, pointed ? bottom + r / Math.tan((tip * Math.PI) / 360) : bottom]);
  ids.push(pointed ? "tip" : depth === undefined ? "end" : "bottom", "axis");
  return { points, ids };
}

/**
 * A hole in `body` at `center` on its planar face `face`, in the face's sketch frame, `diameter` wide:
 * `depth` deep with a drill point of `tip` degrees (118 by default, 180 flat), or `extent: "through"`.
 * A counterbore widens its top to `boreDiameter`, `boreDepth` deep; a countersink to `sinkDiameter`
 * at `sinkAngle` degrees (90 by default). It cuts the body, and names its faces `hole1.side.wall`,
 * `.tip` or `.bottom`, a counterbore's `.bore` and `.floor`, a countersink's `.sink`.
 */
export const hole = markReusable(
  defineFeature<
    {
      body: Body;
      face: Ref;
      center?: [number, number];
      diameter: number;
      depth?: number;
      extent?: "distance" | "through";
      tip?: number;
      kind?: Kind;
      boreDiameter?: number;
      boreDepth?: number;
      sinkDiameter?: number;
      sinkAngle?: number;
    },
    Body
  >({
    type: "hole",
    ...schemas.hole,
    inputs: ({ body }) => [body],
    build({ body, face, center = [0, 0], diameter, depth = 10, extent = "distance", tip = 118, kind = "simple", boreDiameter, boreDepth = 3, sinkDiameter, sinkAngle = 90 }, ctx) {
      expectBody(body, "body");
      if (!finite(diameter) || diameter <= 0) throw new FeatureError(`diameter: expected a length greater than 0, got ${String(diameter)}`);
      if (extent !== "distance" && extent !== "through") throw new FeatureError(`extent: expected distance or through, got ${String(extent)}`);
      if (extent === "distance" && (!finite(depth) || depth <= 0)) throw new FeatureError(`depth: expected a length greater than 0, got ${String(depth)}`);
      if (!finite(tip) || tip <= 0 || tip > 180) throw new FeatureError(`tip: expected an angle greater than 0, up to 180 degrees, got ${String(tip)}`);
      if (!KINDS.includes(kind)) throw new FeatureError(`kind: expected ${KINDS.join(", ")}, got ${String(kind)}`);
      if (!Array.isArray(center) || center.length !== 2 || !center.every(finite)) throw new FeatureError(`center: expected [x, y], got ${JSON.stringify(center)}`);
      const r = diameter / 2;
      const bore = { r: (boreDiameter ?? diameter * 1.6) / 2, depth: boreDepth };
      const sink = { r: (sinkDiameter ?? diameter * 2) / 2, angle: sinkAngle };
      if (kind === "counterbore") {
        if (!finite(bore.r) || bore.r <= r) throw new FeatureError(`boreDiameter: expected more than the diameter, ${diameter}, got ${String(boreDiameter)}`);
        if (!finite(bore.depth) || bore.depth <= 0 || (extent === "distance" && bore.depth >= depth)) throw new FeatureError(`boreDepth: expected a length greater than 0${extent === "distance" ? `, less than the depth, ${depth}` : ""}, got ${String(boreDepth)}`);
      }
      if (kind === "countersink") {
        if (!finite(sink.r) || sink.r <= r) throw new FeatureError(`sinkDiameter: expected more than the diameter, ${diameter}, got ${String(sinkDiameter)}`);
        if (!finite(sink.angle) || sink.angle <= 0 || sink.angle >= 180) throw new FeatureError(`sinkAngle: expected an angle between 0 and 180 degrees, got ${String(sinkAngle)}`);
        if (extent === "distance" && (sink.r - r) / Math.tan((sink.angle * Math.PI) / 360) >= depth) throw new FeatureError("sinkDiameter: the countersink is deeper than the hole");
      }
      const frame = resolvePlane(face, body, "face", "body", ctx);
      // The hole goes into the face, against its outward normal, from the point on it.
      const y = cross(frame.normal, frame.xDir);
      const origin = add(frame.origin, add(scale(frame.xDir, center[0]), scale(y, center[1])));
      const down = scale(frame.normal, -1);
      const { points, ids } = profile(kind, r, extent === "through" ? undefined : depth, tip, bore, sink);
      const at = ([radius, deep]: [number, number]): Vec => add(origin, add(scale(frame.xDir, radius), scale(down, deep)));
      const o = oc();
      const wire = new o.BRepBuilderAPI_MakeWire();
      const kept: { ids: string[] }[] = [];
      points.forEach((p, i) => {
        const q = points[(i + 1) % points.length]!;
        if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-9) return;
        wire.Add(new o.BRepBuilderAPI_MakeEdge(new o.gp_Pnt(...at(p)), new o.gp_Pnt(...at(q))).Edge());
        kept.push({ ids: [ids[i]!] });
      });
      if (!wire.IsDone()) throw new FeatureError("the hole's profile failed");
      const profileFace = new o.BRepBuilderAPI_MakeFace(wire.Wire(), true).Face();
      const edges = subShapes(profileFace, "edge").map((edge, k) => ({ edge, ids: kept[k]!.ids }));
      const mk = new o.BRepPrimAPI_MakeRevol(profileFace, new o.gp_Ax1(new o.gp_Pnt(...origin), new o.gp_Dir(...down)), false);
      mk.Build(progress());
      if (!mk.IsDone()) throw new FeatureError("the hole failed (OCCT)");
      const generated = (e: Shape) => listToArray(mk.Generated(e));
      const swept = sweepTopo(mk.Shape(), generated, edges, {}, ctx.name);
      const tool = nameUnreported(swept.topo, swept.unnamed, edges, generated, ctx.name);
      return new Body(ctx.name, operate("cut", body, tool, ctx.name));
    },
  }),
);
