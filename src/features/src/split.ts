/**
 * Split body (research/26, "Changing a body"): a body cut in two by a plane, as Fusion's Split Body
 * makes two bodies of one. The pieces of its faces keep their names, which tell them apart within
 * each body as they are one there (research/24-piece-names.md); the faces the plane made are `split1.cut`.
 */
import { dot, sub, type Vec } from "./geom.ts";
import { key, type Name } from "./names.ts";
import { oc, progress, shapeList, ShapeIndex, subShapes, type Shape } from "./oc.ts";
import { propagate, withTopology, type History, type Topo } from "./topo.ts";
import { Body, defineFeature, emptyBody, expectBody, FeatureError, markReusable, type FeatureMeta, type Frame } from "./feature.ts";
import type { Ref } from "./refs.ts";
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
  defineFeature<{ body: Body; plane: Frame | Ref; planeBody?: Body }, Halves>({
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
    build({ body, plane, planeBody }, ctx, meta) {
      expectBody(body, "body");
      const names = namesOf(ctx.name, meta);
      const frame = resolvePlane(plane, planeBody, "plane", "planeBody", ctx);
      const o = oc();
      const tool = new o.BRepBuilderAPI_MakeFace(new o.gp_Pln(new o.gp_Pnt(...frame.origin), new o.gp_Dir(...frame.normal))).Face();
      const cut: Name = { t: "cut", feature: ctx.name };
      const toolTopo = withTopology(tool, [tool], [new Map([[key(cut), cut]])]);
      const mk = new o.BRepAlgoAPI_Splitter();
      mk.SetArguments(shapeList([body.topo.shape]));
      mk.SetTools(shapeList([tool]));
      // The body's shapes are left as they were (see `boolean` in oc.ts).
      mk.SetNonDestructive(true);
      mk.Build(progress());
      if (!mk.IsDone()) throw new FeatureError("the split failed (OCCT)");
      const made = propagate(mk as unknown as History, [body.topo, toolTopo], [], mk.Shape(), ctx.name);
      const solids = subShapes(made.shape, "solid");
      const side = (s: Shape) => dot(frame.normal, sub(centroidOf(s), frame.origin));
      const above = solids.filter((s) => side(s) > 0);
      const below = solids.filter((s) => side(s) <= 0);
      if (!above.length || !below.length) throw new FeatureError(`plane: the plane doesn't cut ${body.name}; it lies all ${above.length ? "above" : "below"} it`);
      return { above: new Body(names["above"]!, partOf(made, above)), below: new Body(names["below"]!, partOf(made, below)) };
    },
  }),
);
