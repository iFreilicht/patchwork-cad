/**
 * Split body (research/26, "Changing a body"): a body cut in two by a plane, as Fusion's Split Body
 * makes two bodies of one. The pieces of its faces keep their names, which tell them apart within
 * each body as they are one there (research/24-piece-names.md); the faces the plane made are `split1.cut`.
 */
import { describeFace, dot, sub, type Vec } from "./geom.ts";
import { key, type Name } from "./names.ts";
import { boolean, oc, progress, shapeList, ShapeIndex, subShapes, type Shape } from "./oc.ts";
import { copyOf, propagate, withTopology, type History, type Topo } from "./topo.ts";
import { Body, defineFeature, emptyBody, expectBody, FeatureError, markReusable, type FeatureContext, type FeatureMeta, type Frame } from "./feature.ts";
import { Ref, resolve } from "./refs.ts";
import { resolvePlane } from "./datums.ts";
import { schemas } from "./schema.ts";

/** What a split makes: the body's part on the side of the plane its normal points to, and the part on the other. */
export const SPLIT_OUTPUTS = schemas.split.outputs;
type Halves = Record<(typeof SPLIT_OUTPUTS)[number], Body>;

/** The names of the bodies a split makes: the variables they are declared as, or the split's name and their key. */
function namesOf(name: string, meta: FeatureMeta): Record<string, string> {
  const declared = meta.destructured ?? {};
  const unknown = Object.keys(declared).filter((k) => !(SPLIT_OUTPUTS as readonly string[]).includes(k));
  if (unknown.length) throw new FeatureError(`${unknown.join(", ")} ${unknown.length === 1 ? "isn't one" : "aren't"} of its outputs, which are ${SPLIT_OUTPUTS.join(", ")}`);
  return Object.fromEntries(SPLIT_OUTPUTS.map((k) => [k, declared[k] ?? `${name}.${k}`]));
}

const centroidOf = (solid: Shape): Vec => {
  const o = oc();
  const g = new o.GProp_GProps();
  o.BRepGProp.VolumeProperties(solid, g, false, false, false);
  const c = g.CentreOfMass();
  return [c.X(), c.Y(), c.Z()];
};

/** The part of a topology that `solids` make, as a body's: their faces and edges with the names they have in it. */
export function partOf(topo: Topo, solids: Shape[]): Topo {
  const o = oc();
  const compound = new o.TopoDS_Compound();
  const builder = new o.TopoDS_Builder();
  builder.MakeCompound(compound);
  for (const s of solids) builder.Add(compound, s);
  builder.delete();
  const faces = new ShapeIndex(topo.faces);
  const edges = new ShapeIndex(topo.edges);
  const ownFaces = subShapes(compound, "face");
  const ownEdges = subShapes(compound, "edge");
  return withTopology(
    compound,
    ownFaces,
    ownFaces.map((f) => new Map(topo.faceHist[faces.indexOf(f)] ?? [])),
    ownEdges,
    ownEdges.map((e) => new Map(topo.edgeHist[edges.indexOf(e)] ?? [])),
  );
}

/**
 * Splits a body by `plane`, an origin or construction plane or a planar face of `planeBody`, into
 * the part above it, on the side its normal points to, and the part below: `const { above, below } =
 * split({ body: plate, plane: plane("XY", 5) })`. Each may be several solids. The body's faces keep
 * their names, a face the plane cut in two named as one in each part; the faces along the plane are
 * `split1.cut`. A plane that misses the body fails it.
 */
export const split = markReusable(
  defineFeature<{ body: Body; plane?: Frame | Ref; planeBody?: Body; tool?: Body }, Halves>({
    type: "split",
    ...schemas.split,
    inputs: ({ body }) => [body],
    // Failed, the body is above, and nothing below, so that what uses either goes on.
    failed: (inputs, name, meta) => {
      const names = (() => {
        try {
          return namesOf(name, meta);
        } catch {
          return Object.fromEntries(SPLIT_OUTPUTS.map((k) => [k, `${name}.${k}`]));
        }
      })();
      return { above: inputs[0] ?? emptyBody(names["above"]!), below: emptyBody(names["below"]!) };
    },
    build({ body, plane, planeBody, tool }, ctx, meta) {
      expectBody(body, "body");
      const names = namesOf(ctx.name, meta);
      if ((plane === undefined) === (tool === undefined)) throw new FeatureError("plane, tool: split by a plane or a face, or by a body, one of them");
      const o = oc();
      let cutter: Topo;
      let above: (solid: Shape) => boolean;
      const what = tool !== undefined ? "tool" : "plane";
      if (tool !== undefined) {
        // By a body: what is outside it is above, what is inside below; the faces it cuts along are its own, through the split.
        expectBody(tool, "tool");
        if (tool === body) throw new FeatureError(`tool: ${body.name} is the body that is split`);
        cutter = copyOf(tool.topo, ctx.name);
        above = (solid) => {
          const common = boolean("common", solid, tool.topo.shape);
          return !common.IsDone() || volumeOf(common.Shape()) < volumeOf(solid) / 2;
        };
      } else {
        const cut: Name = { t: "cut", feature: ctx.name };
        const curved = plane instanceof Ref ? curvedFace(plane, planeBody, ctx) : undefined;
        if (curved) {
          // By a face that isn't flat: its surface, beyond its edges; above is where the face faces.
          cutter = withTopology(curved.extended, [curved.extended], [new Map([[key(cut), cut]])]);
          // By the point of the solid farthest from the surface: a centroid may lie on its other side, e.g. a ring's on its axis.
          above = (solid) => {
            const sides = [centroidOf(solid), ...subShapes(solid, "vertex").map((v) => {
              const p = o.BRep_Tool.Pnt(o.TopoDS.Vertex(v));
              return [p.X(), p.Y(), p.Z()] as Vec;
            })].map(curved.facing);
            return sides.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0) > 0;
          };
        } else {
          const frame = resolvePlane(plane, planeBody, "plane", "planeBody", ctx);
          const face = new o.BRepBuilderAPI_MakeFace(new o.gp_Pln(new o.gp_Pnt(...frame.origin), new o.gp_Dir(...frame.normal))).Face();
          cutter = withTopology(face, [face], [new Map([[key(cut), cut]])]);
          above = (solid) => dot(frame.normal, sub(centroidOf(solid), frame.origin)) > 0;
        }
      }
      const mk = new o.BRepAlgoAPI_Splitter();
      mk.SetArguments(shapeList([body.topo.shape]));
      mk.SetTools(shapeList([cutter.shape]));
      // The body's shapes are left as they were (see `boolean` in oc.ts).
      mk.SetNonDestructive(true);
      mk.Build(progress());
      if (!mk.IsDone()) throw new FeatureError("the split failed (OCCT)");
      const made = propagate(mk as unknown as History, [body.topo, cutter], [], mk.Shape(), ctx.name);
      const solids = subShapes(made.shape, "solid");
      const up = solids.filter(above);
      const down = solids.filter((x) => !up.includes(x));
      if (!up.length || !down.length) throw new FeatureError(`${what}: the ${what === "tool" ? "body" : plane instanceof Ref ? "face" : "plane"} doesn't cut ${body.name}; it lies all ${up.length ? "above" : "below"} it`);
      return { above: new Body(names["above"]!, partOf(made, up)), below: new Body(names["below"]!, partOf(made, down)) };
    },
  }),
);

function volumeOf(shape: Shape): number {
  const o = oc();
  const g = new o.GProp_GProps();
  o.BRepGProp.VolumeProperties(shape, g, false, false, false);
  return g.Mass();
}

/**
 * A face that isn't planar as a tool to split by, if `ref` names one: its surface beyond its edges,
 * as far as a body could reach along a plane's or a cylinder's, all of a sphere's or a torus's, and a
 * free-form face as it is; and how far a point is to the side the face faces, positive there.
 */
function curvedFace(ref: Ref, body: unknown, ctx: FeatureContext): { extended: Shape; facing: (p: Vec) => number } | undefined {
  if (ref.kind !== "face") return undefined;
  if (body === undefined) throw new FeatureError("planeBody: a face to split by needs its body");
  expectBody(body, "planeBody");
  // A look first, without a diagnostic: a planar face is a plane, which `resolvePlane` resolves.
  const peek = resolve(body.topo, ref, true);
  if ("ok" in peek && peek.ok.length && describeFace(peek.ok[0]!).type === "plane") return undefined;
  const [face] = ctx.resolve(body, "plane", ref, false);
  const info = describeFace(face!);
  const o = oc();
  const surface = o.BRep_Tool.Surface(o.TopoDS.Face(face!));
  const b = o.BRepTools.UVBounds(o.TopoDS.Face(face!), 0, 0, 0, 0);
  const reach = 1e3;
  const round = Math.PI * 2;
  const [u0, u1, v0, v1] =
    info.type === "cylinder" || info.type === "cone"
      ? [0, round, b.VMin - reach, b.VMax + reach]
      : info.type === "sphere"
        ? [0, round, -Math.PI / 2, Math.PI / 2]
        : info.type === "torus"
          ? [0, round, 0, round]
          : [b.UMin, b.UMax, b.VMin, b.VMax];
  const made = new o.BRepBuilderAPI_MakeFace(surface, u0, u1, v0, v1, 1e-7);
  if (!made.IsDone()) throw new FeatureError("plane: the face's surface can't be extended to split by");
  const extended = made.Face();
  const reversed = face!.Orientation() === o.TopAbs_Orientation.TopAbs_REVERSED;
  return {
    extended,
    facing(p) {
      const project = new o.GeomAPI_ProjectPointOnSurf(new o.gp_Pnt(...p), surface);
      if (!project.IsDone() || project.NbPoints() === 0) return 0;
      const { U, V } = project.LowerDistanceParameters(0, 0);
      const props = new o.BRepGProp_Face(o.TopoDS.Face(extended), false);
      const at = new o.gp_Pnt(0, 0, 0);
      const n = new o.gp_Vec(0, 0, 0);
      props.Normal(U, V, at, n);
      const side = (n.X() * (p[0] - at.X()) + n.Y() * (p[1] - at.Y()) + n.Z() * (p[2] - at.Z())) * (reversed ? -1 : 1);
      return side;
    },
  };
}
