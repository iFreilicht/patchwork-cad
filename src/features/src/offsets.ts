/**
 * Offsets (research/26, "Offsets"): a shell hollows a body out to walls of a thickness, opened at
 * faces; a draft tilts faces about a plane, as a mould needs them. Both are fragile in OCCT (research/03,
 * kernel findings): a failure says so.
 */
import { key, type Name } from "./names.ts";
import { copyShape, listToArray, oc, progress, shapeList, subShapes, type Shape } from "./oc.ts";
import { propagate, withTopology, type History, type Topo } from "./topo.ts";
import { Body, defineFeature, expectBody, FeatureError, markReusable, type Frame } from "./feature.ts";
import type { Ref } from "./refs.ts";
import { frameOnFace, resolvePlane } from "./datums.ts";
import { isValid, modification, simplify } from "./ops.ts";
import { schemas } from "./schema.ts";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Names the faces of an offset that its history doesn't: OCCT reports the offset of a face as
 * `Generated` from it (research/03, kernel findings), which `propagate` takes; a face it reports for
 * none, e.g. one it rebuilt between two offsets, is named after the faces of the body it touches.
 */
function nameRest(topo: Topo, name: string): Topo {
  const unnamed = topo.faceHist.flatMap((h, i) => (h.size ? [] : [i]));
  if (!unnamed.length) return topo;
  const faceHist = topo.faceHist.map((h) => new Map(h));
  for (const i of unnamed) {
    const edges = new Set(subShapes(topo.faces[i]!, "edge").map((e) => topo.edges.findIndex((x) => x.IsSame(e))));
    const neighbours = [...edges].flatMap((e) => (e >= 0 ? topo.edgeFaces[e]! : [])).filter((f) => f !== i && topo.faceHist[f]!.size);
    const names = neighbours.flatMap((f) => [...topo.faceHist[f]!.values()]);
    if (!names.length) throw new FeatureError(`face ${i} of the ${name} has no name: OCCT reported nothing it was made from`);
    const n: Name = { t: "offset", feature: name, face: names };
    faceHist[i]!.set(key(n), n);
  }
  return withTopology(topo.shape, topo.faces, faceHist);
}

/**
 * Hollows a body out to walls `thickness` thick, opened at `faces`, as Fusion's shell: inside the
 * body by default, `direction: "outside"` around it. Without faces it is closed, a void inside.
 * Each wall's other side is named as the offset of the face it lies under, `shell1.offset(plate.end)`;
 * an opened face's rim keeps the face's name.
 */
export const shell = markReusable(
  defineFeature<{ body: Body; faces?: Ref[]; thickness: number; direction?: "inside" | "outside" }, Body>({
    type: "shell",
    ...schemas.shell,
    inputs: ({ body }) => [body],
    build({ body, faces = [], thickness, direction = "inside" }, ctx) {
      expectBody(body, "body");
      if (!finite(thickness) || thickness <= 0) throw new FeatureError(`thickness: expected a length greater than 0, got ${String(thickness)}`);
      if (direction !== "inside" && direction !== "outside") throw new FeatureError(`direction: expected inside or outside, got ${String(direction)}`);
      if (!Array.isArray(faces)) throw new FeatureError("faces: expected a list of faces");
      const opened = faces.length ? ctx.resolve(body, "faces", faces, true) : [];
      const o = oc();
      const t = body.topo;
      const offset = direction === "inside" ? -thickness : thickness;
      if (!opened.length) {
        // Closed: the body with a void, the body's offset cut out of it.
        const mk = new o.BRepOffsetAPI_MakeOffsetShape();
        mk.PerformByJoin(t.shape, offset, 1e-3, o.BRepOffset_Mode.BRepOffset_Skin, false, false, o.GeomAbs_JoinType.GeomAbs_Intersection, false, progress());
        if (!mk.IsDone()) throw new FeatureError("the shell failed (OCCT): the walls may be thicker than the body allows");
        const gens = t.faces.map((f, i): { from: Shape; name: Name } => ({ from: f, name: { t: "offset", feature: ctx.name, face: [...t.faceHist[i]!.values()] } }));
        const inner = propagate({ Generated: (s) => mk.Generated(s), Modified: () => listOf([]), IsDeleted: () => true }, [], gens, mk.Shape(), ctx.name);
        const [outer, hollow] = direction === "inside" ? [t, inner] : [inner, t];
        const cut = new o.BRepAlgoAPI_Cut();
        cut.SetArguments(shapeList([outer.shape]));
        cut.SetTools(shapeList([hollow.shape]));
        cut.SetNonDestructive(true);
        cut.Build(progress());
        if (!cut.IsDone() || !isValid(cut.Shape())) throw new FeatureError("the shell failed (OCCT): the walls may be thicker than the body allows");
        return new Body(ctx.name, nameRest(propagate(cut as unknown as History, [outer, hollow], [], cut.Shape(), ctx.name), ctx.name));
      }
      const mk = new o.BRepOffsetAPI_MakeThickSolid();
      mk.MakeThickSolidByJoin(t.shape, shapeList(opened), offset, 1e-3, o.BRepOffset_Mode.BRepOffset_Skin, false, false, o.GeomAbs_JoinType.GeomAbs_Intersection, false, progress());
      if (!mk.IsDone()) throw new FeatureError("the shell failed (OCCT): the walls may be thicker than the body allows, or a face can't be offset");
      // Walls thicker than the body allows can come out as a shape that isn't a solid.
      if (!isValid(mk.Shape())) throw new FeatureError("the shell failed (OCCT): the walls may be thicker than the body allows");
      // OCCT reports each wall's other side as generated from the face it lies under, and an opened face as modified into its rim.
      const gens = t.faces.map((f, i): { from: Shape; name: Name } => ({ from: f, name: { t: "offset", feature: ctx.name, face: [...t.faceHist[i]!.values()] } }));
      const made = propagate(mk as unknown as History, [t], gens, mk.Shape(), ctx.name);
      // Walls thicker than the body allows can also come out as the body as it was, without any.
      if (!made.faceHist.some((h) => [...h.values()].some((n) => n.t === "offset" && n.feature === ctx.name))) throw new FeatureError("the shell failed (OCCT): the walls may be thicker than the body allows");
      return new Body(ctx.name, nameRest(made, ctx.name));
    },
  }),
);

const listOf = (shapes: Shape[]) => ({ Size: () => shapes.length, First: () => shapes[0]!, RemoveFirst: () => void shapes.shift() });

/**
 * Tilts faces of a body by `angle` degrees about where they meet `plane`, as a mould's pull needs
 * them: away from the plane's normal, the way the part is pulled, for a positive angle, so that it
 * gets narrower that way. The plane is an origin plane or a planar face of `planeBody`, e.g. the
 * body's own base. The faces keep their names.
 */
export const draft = markReusable(
  defineFeature<{ body: Body; faces: Ref[]; angle: number; plane: Frame | Ref; planeBody?: Body }, Body>({
    type: "draft",
    ...schemas.draft,
    inputs: ({ body }) => [body],
    build({ body, faces, angle, plane, planeBody }, ctx) {
      expectBody(body, "body");
      if (!finite(angle) || Math.abs(angle) >= 89 || angle === 0) throw new FeatureError(`angle: expected an angle other than 0, between -89 and 89 degrees, got ${String(angle)}`);
      const picked = ctx.resolve(body, "faces", faces, true);
      if (!picked.length) throw new FeatureError("faces: select the faces to tilt");
      const neutral = resolvePlane(plane, planeBody, "plane", "planeBody", ctx);
      const o = oc();
      const mk = new o.BRepOffsetAPI_DraftAngle(body.topo.shape);
      const pln = new o.gp_Pln(new o.gp_Pnt(...neutral.origin), new o.gp_Dir(...neutral.normal));
      for (const f of picked) {
        mk.Add(o.TopoDS.Face(f), new o.gp_Dir(...neutral.normal), (angle * Math.PI) / 180, pln, true);
        if (!mk.AddDone()) throw new FeatureError("faces: a face can't be tilted: only planar, cylindrical and conical faces that the plane crosses or meets can be");
      }
      mk.Build(progress());
      if (!mk.IsDone()) throw new FeatureError("the draft failed (OCCT)");
      return new Body(ctx.name, propagate(modification(mk), [body.topo], [], mk.Shape(), ctx.name));
    },
  }),
);

/**
 * Moves planar faces of a body `distance` along their outward normals, as Fusion's Offset Face and
 * Press Pull: out adds material, in removes it. A moved face keeps its name, and the faces around
 * it grow or shrink with it where they meet it square, keeping theirs; where they don't, the strip
 * that joins them is named as they are.
 */
export const offsetFace = markReusable(
  defineFeature<{ body: Body; faces: Ref[]; distance: number }, Body>({
    type: "offsetFace",
    ...schemas.offsetFace,
    inputs: ({ body }) => [body],
    build({ body, faces, distance }, ctx) {
      expectBody(body, "body");
      if (!finite(distance) || Math.abs(distance) < 1e-7) throw new FeatureError(`distance: expected a finite length other than 0, got ${String(distance)}`);
      const picked = ctx.resolve(body, "faces", faces, true);
      if (!picked.length) throw new FeatureError("faces: select the faces to move");
      const o = oc();
      const t = body.topo;
      const tools = picked.map((face) => {
        const i = t.faces.findIndex((f) => f.IsSame(face));
        let normal: readonly number[];
        try {
          normal = frameOnFace(face).normal;
        } catch {
          throw new FeatureError("faces: only planar faces can be moved");
        }
        const copy = copyShape(face);
        const vec = normal.map((x) => x * distance) as [number, number, number];
        const mk = new o.BRepPrimAPI_MakePrism(copy, new o.gp_Vec(...vec), false, true);
        mk.Build(progress());
        if (!mk.IsDone()) throw new FeatureError("the offset failed (OCCT)");
        // Each side of the strip is named as the face across the edge it was swept from; its far end as the face itself.
        const own = [...t.faceHist[i]!.values()];
        const prism = mk.Shape();
        const prismFaces = subShapes(prism, "face");
        const hist = prismFaces.map(() => new Map<string, Name>());
        const name = (shapes: Shape[], names: Name[]) => {
          for (const s of shapes) {
            const k = prismFaces.findIndex((f) => f.IsSame(s));
            if (k >= 0) for (const n of names) hist[k]!.set(key(n), n);
          }
        };
        const copyEdges = subShapes(copy, "edge");
        subShapes(face, "edge").forEach((edge, k) => {
          const e = t.edges.findIndex((x) => x.IsSame(edge));
          const across = (t.edgeFaces[e] ?? []).filter((f) => f !== i).flatMap((f) => [...t.faceHist[f]!.values()]);
          name(listToArray(mk.Generated(copyEdges[k]!)), across.length ? across : own);
        });
        name(subShapes(mk.LastShape(), "face"), own);
        // Its near end lies on the face, inside the result or cut away with it.
        name(subShapes(mk.FirstShape(), "face"), [{ t: "cap", feature: ctx.name, cap: "start" }]);
        return withTopology(prism, prismFaces, hist);
      });
      const bop = distance > 0 ? new o.BRepAlgoAPI_Fuse() : new o.BRepAlgoAPI_Cut();
      bop.SetArguments(shapeList([t.shape]));
      bop.SetTools(shapeList(tools.map((x) => x.shape)));
      bop.SetNonDestructive(true);
      bop.Build(progress());
      if (!bop.IsDone()) throw new FeatureError("the offset failed (OCCT)");
      const made = propagate(simplify(bop), [t, ...tools], [], bop.Shape(), ctx.name);
      if (!made.faces.length) throw new FeatureError("the offset leaves nothing");
      return new Body(ctx.name, made);
    },
  }),
);
