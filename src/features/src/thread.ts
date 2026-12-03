/**
 * Modelled threads (research/26, "A modelled thread is a helical sweep cut"): a V groove of 60°, as
 * ISO metric threads have, swept along a helix on a cylindrical face and cut from the body, into a
 * shaft or out of a hole, as Fusion's modelled thread. Its flanks are `thread1.side.flank` and
 * `thread1.side.flank2`, where the groove ends inside the body `thread1.start` and `thread1.end`.
 */
import { add, dot, scale, sub, type Vec } from "./geom.ts";
import { listToArray, oc, progress, subShapes, type Shape } from "./oc.ts";
import { Body, defineFeature, expectBody, FeatureError, markReusable, setThreads, threadsOf } from "./feature.ts";
import type { Ref } from "./refs.ts";
import { oneConnector, pieceOf, xAcross } from "./datums.ts";
import { operate, sweepTopo } from "./ops.ts";
import { schemas } from "./schema.ts";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** How far the groove's open side reaches out of the material, so that the cut doesn't meet the face exactly. */
const CLEAR = 0.05;

/** A helix of `turns` turns `pitch` apart, on a cylinder of `radius` round `origin` along `z`, starting at `x` from its axis. */
function helix(origin: Vec, z: Vec, x: Vec, radius: number, pitch: number, length: number, lefthand: boolean): Shape {
  const o = oc();
  const line = new o.Geom2d_Line(new o.gp_Pnt2d(0, 0), new o.gp_Dir2d(lefthand ? -2 * Math.PI : 2 * Math.PI, pitch));
  const along = (length / pitch) * Math.hypot(2 * Math.PI, pitch);
  const segment = new o.GC_MakeSegment2d(line.Value(0), line.Value(along));
  const surface = new o.Geom_CylindricalSurface(new o.gp_Ax3(new o.gp_Pnt(...origin), new o.gp_Dir(...z), new o.gp_Dir(...x)), radius);
  const edge = new o.BRepBuilderAPI_MakeEdge(segment.Value(), surface).Edge();
  const wire = new o.BRepBuilderAPI_MakeWire(edge).Wire();
  o.BRepLib.BuildCurves3d(wire);
  return wire;
}

/** Whether a cylindrical face faces its axis, as a hole's does: its outward normal against the way from the axis. */
function facesAxis(face: Shape, origin: Vec, z: Vec): boolean {
  const o = oc();
  const props = new o.BRepGProp_Face(o.TopoDS.Face(face), false);
  const { U1, U2, V1, V2 } = props.Bounds(0, 0, 0, 0);
  const p = new o.gp_Pnt(0, 0, 0);
  const n = new o.gp_Vec(0, 0, 0);
  props.Normal((U1 + U2) / 2, (V1 + V2) / 2, p, n);
  const at: Vec = [p.X(), p.Y(), p.Z()];
  const away = sub(sub(at, origin), scale(z, dot(sub(at, origin), z)));
  return dot([n.X(), n.Y(), n.Z()], away) < 0;
}

/**
 * Cuts a thread into cylindrical face `face` of `body`, `pitch` from one turn to the next, over the
 * face's length: a groove into a shaft, an external thread, or out of a hole, an internal one, as the
 * face faces away from its axis or towards it. The groove is a 60° V, `depth` deep: 0.6134 · pitch
 * outside and 0.5413 · pitch inside by default, ISO metric's. `lefthand` turns it the other way.
 * `cosmetic: true` leaves the face as it is and has views draw the thread on it, as Fusion's
 * thread does without "Modeled": it carries over to the body's later versions, as a decal does.
 */
export const thread = markReusable(
  defineFeature<{ body: Body; face: Ref; pitch: number; depth?: number; lefthand?: boolean; cosmetic?: boolean }, Body>({
    type: "thread",
    ...schemas.thread,
    inputs: ({ body }) => [body],
    build({ body, face, pitch, depth, lefthand = false, cosmetic = false }, ctx) {
      expectBody(body, "body");
      if (!finite(pitch) || pitch <= 0) throw new FeatureError(`pitch: expected a length greater than 0, got ${String(pitch)}`);
      if (typeof lefthand !== "boolean") throw new FeatureError(`lefthand: expected true or false, got ${String(lefthand)}`);
      const faces = ctx.resolve(body, "face", face, oneConnector("face"));
      const piece = pieceOf(faces[0]!, "face", "a thread's face");
      if (piece.type !== "cylinder") throw new FeatureError("face: a thread goes on a cylindrical face");
      const o = oc();
      // A hole's face faces its axis, a shaft's away from it.
      const internal = facesAxis(faces[0]!, piece.origin, piece.z);
      const d = depth ?? (internal ? 0.5413 : 0.6134) * pitch;
      if (!finite(d) || d <= 0) throw new FeatureError(`depth: expected a length greater than 0, got ${String(depth)}`);
      const half = (d + CLEAR) * Math.tan(Math.PI / 6);
      if (2 * half >= pitch) throw new FeatureError(`depth: a groove ${d} deep is wider than the pitch, ${pitch}, so the turns would run into each other`);
      if (!internal && d >= piece.radius) throw new FeatureError(`depth: expected less than the shaft's radius, ${+piece.radius.toFixed(6)}, got ${d}`);
      // The face's extent along its axis.
      const z = piece.z;
      const ends = faces.flatMap((f) => subShapes(f, "vertex")).map((v) => {
        const p = o.BRep_Tool.Pnt(o.TopoDS.Vertex(v));
        return dot(sub([p.X(), p.Y(), p.Z()], piece.origin), z);
      });
      const [low, high] = [Math.min(...ends), Math.max(...ends)];
      if (!(high - low > pitch)) throw new FeatureError(`face: the face is ${+(high - low).toFixed(6)} long, too short for one turn of ${pitch}`);
      const origin = add(piece.origin, scale(z, low));
      const x = xAcross(z);
      const r = piece.radius;
      if (typeof cosmetic !== "boolean") throw new FeatureError(`cosmetic: expected true or false, got ${String(cosmetic)}`);
      // A cosmetic thread changes nothing but what the view draws on the face.
      if (cosmetic) {
        const made = new Body(ctx.name, body.topo);
        setThreads(made, [...threadsOf(body), { name: ctx.name, origin, axis: z, x, radius: r, pitch, length: high - low, lefthand, internal }]);
        return made;
      }
      const spine = helix(origin, z, x, r, pitch, high - low, lefthand);
      // The groove's V in the plane through the axis at the helix's start: open towards the face, its tip in the material.
      const out = internal ? 1 : -1;
      const at = (radial: number, axial: number): Vec => add(origin, add(scale(x, radial), scale(z, axial)));
      const tip = at(r + out * d, 0);
      const [a, b] = [at(r - out * CLEAR, -half), at(r - out * CLEAR, half)];
      const profile = new o.BRepBuilderAPI_MakeWire();
      const edges = [
        new o.BRepBuilderAPI_MakeEdge(new o.gp_Pnt(...a), new o.gp_Pnt(...tip)).Edge(),
        new o.BRepBuilderAPI_MakeEdge(new o.gp_Pnt(...tip), new o.gp_Pnt(...b)).Edge(),
        new o.BRepBuilderAPI_MakeEdge(new o.gp_Pnt(...b), new o.gp_Pnt(...a)).Edge(),
      ];
      for (const e of edges) profile.Add(e);
      const pipe = new o.BRepOffsetAPI_MakePipeShell(o.TopoDS.Wire(spine));
      // The V keeps its place in the plane through the axis as it goes round.
      pipe.SetMode(new o.gp_Dir(...z));
      pipe.Add(profile.Wire(), false, false);
      pipe.Build(progress());
      if (!pipe.IsDone() || !pipe.MakeSolid()) throw new FeatureError("the thread's sweep failed (OCCT)");
      const groove = pipe.Shape();
      const profileEdges = subShapes(profile.Wire(), "edge");
      const swept = sweepTopo(groove, (e) => listToArray(pipe.Generated(e)), profileEdges.map((edge, k) => ({ edge, ids: [["flank", "flank2", "crest"][k]!] })), { start: subShapes(pipe.FirstShape(), "face"), end: subShapes(pipe.LastShape(), "face") }, ctx.name);
      if (swept.unnamed.length) throw new FeatureError(`the thread's groove has ${swept.unnamed.length} faces that OCCT's history doesn't name`);
      return new Body(ctx.name, operate("cut", body, swept.topo, ctx.name));
    },
  }),
);
