/**
 * What the creating features share: a sketch's chosen regions as a face, the names of the faces a
 * sweep of it makes, and the boolean that joins, cuts or intersects the result with a target.
 */
import type { BRepAlgoAPI_BuilderAlgo } from "replicad-opencascadejs";
import { describe, type Vec } from "./geom.ts";
import { key, piece, type Name } from "./names.ts";
import { boolean, listToArray, oc, progress, ShapeIndex, subShapes, type Shape } from "./oc.ts";
import { propagate, withTopology, type Hist, type History, type Topo } from "./topo.ts";
import { Body, expectBody, FeatureError, Sketch, type FeatureContext } from "./feature.ts";
import { joinRegions, type RegionRef } from "./profile.ts";

/** OCCT's Precision::Confusion(): shorter lengths are zero. */
export const ZERO_LENGTH = 1e-7;

/** A copy of a face, moved by `v`: its edges and geometry are new, so the face is left as it was. */
export function moveFace(face: Shape, v: Vec): Shape {
  const o = oc();
  const t = new o.gp_Trsf();
  t.SetTranslation(new o.gp_Vec(v[0], v[1], v[2]));
  return new o.BRepBuilderAPI_Transform(face, t, true, false).Shape();
}

/** Shapes as the list type of OCCT's history. */
export const listOf = (shapes: Shape[]) => ({ Size: () => shapes.length, First: () => shapes[0]!, RemoveFirst: () => void shapes.shift() });

/** Faces or edges ordered by centroid, then by area or length; differences under 1e-6 count as none. */
export function byPosition(shapes: Shape[]): Shape[] {
  if (shapes.length < 2) return shapes;
  const kind = shapes[0]!.ShapeType() === oc().TopAbs_ShapeEnum.TopAbs_FACE ? "face" : "edge";
  const keys = shapes.map((s) => {
    const info = describe(s, kind);
    return [...info.centroid, info.kind === "face" ? info.area : info.length];
  });
  const compare = (a: number, b: number) => keys[a]!.map((x, j) => x - keys[b]![j]!).find((d) => Math.abs(d) > 1e-6) ?? 0;
  return shapes.map((_, i) => i).sort(compare).map((i) => shapes[i]!);
}

/**
 * Unifies same-domain faces and edges after a boolean, as replicad does after every one
 * (fuseShapes/cutShape), and gives the boolean's history in an order that is the same in every
 * build. OCCT merges the unifier's history into the boolean's by appending the pieces the unifier
 * rebuilt in the order of a map hashed by address, so piece indices changed from build to build
 * (research/03, kernel findings). Pieces it kept stay in the boolean's order; rebuilt ones follow, by position.
 */
export function simplify(bop: BRepAlgoAPI_BuilderAlgo): History {
  const before = new ShapeIndex([...subShapes(bop.Shape(), "face"), ...subShapes(bop.Shape(), "edge")]);
  bop.SimplifyResult(true, true, 1e-3);
  return {
    Generated: (s) => bop.Generated(s),
    IsDeleted: (s) => bop.IsDeleted(s),
    Modified(s) {
      const mods = listToArray(bop.Modified(s));
      return listOf([...mods.filter((m) => before.indexOf(m) >= 0), ...byPosition(mods.filter((m) => before.indexOf(m) < 0))]);
    },
  };
}

/**
 * The history of a shape modification, e.g. a draft: OCCT's `BRepOffsetAPI_DraftAngle` gives no
 * `Modified` faces for the faces it tilts, only `ModifiedShape` (a kernel finding of research/26).
 */
export function modification(mk: { Generated(s: Shape): ReturnType<History["Generated"]>; Modified(s: Shape): ReturnType<History["Modified"]>; IsDeleted(s: Shape): boolean; ModifiedShape(s: Shape): Shape }): History {
  return {
    Generated: (s) => mk.Generated(s),
    IsDeleted: (s) => mk.IsDeleted(s),
    Modified(s) {
      const mods = listToArray(mk.Modified(s));
      if (mods.length) return listOf(mods);
      try {
        const m = mk.ModifiedShape(s);
        return listOf(m.IsNull() ? [] : [m]);
      } catch {
        return listOf([]);
      }
    },
  };
}

/** What a creating feature does with what it makes: a new body, or joined to, cut from or intersected with a target, as Fusion's operations. */
export type Operation = "new" | "join" | "cut" | "intersect";

export const OPERATIONS: readonly Operation[] = ["new", "join", "cut", "intersect"];

/** Checks a creating feature's operation and, for one that isn't new, its target. */
export function checkOperation(operation: unknown, target: unknown): asserts operation is Operation {
  if (!(OPERATIONS as readonly unknown[]).includes(operation)) throw new FeatureError(`operation: expected ${OPERATIONS.join(", ")}, got ${String(operation)}`);
  if (operation === "new") return;
  if (target === undefined) throw new FeatureError(`a ${operation} needs a target body`);
  expectBody(target, "target");
}

/**
 * What a creating feature makes of the tool body it swept: the tool itself, or the target joined
 * with it, cut by it or intersected with it, its faces named by both.
 */
export function operate(operation: Operation, target: Body | undefined, tool: Topo, name: string): Topo {
  if (operation === "new") return tool;
  const t = target!.topo;
  const bop = boolean(operation === "join" ? "fuse" : operation === "cut" ? "cut" : "common", t.shape, tool.shape);
  if (!bop.IsDone()) throw new FeatureError(`the ${operation} failed`);
  const made = propagate(simplify(bop), [t, tool], [], bop.Shape(), name);
  if (made.faces.length === 0) throw new FeatureError(`the ${operation} leaves nothing`);
  return made;
}

/** The face of a sketch's regions that parameter `regions` names, joined where they touch, and the segment ids of its edges, in its order. */
export function profileFace(sk: unknown, regions: RegionRef | RegionRef[] | undefined, ctx: FeatureContext, param = "sketch"): { sketch: Sketch; face: Shape; edges: { edge: Shape; ids: string[] }[] } {
  if (!(sk instanceof Sketch)) throw new FeatureError(`${param}: expected a sketch`);
  if (sk.broken) throw new FeatureError(`sketch ${sk.name} is broken: ${sk.broken}`);
  const chosen = ctx.resolveRegions(sk, "regions", regions).map((i) => sk.regions[i]!);
  return { sketch: sk, ...joinRegions(chosen, sk.arrangement.pieces) };
}

/**
 * Names the faces of a sweep of a profile (`profileFace`), as an extrusion names them: a side face by
 * the segment it was swept from, `extrude1.side.front`, the caps `start` and `end`. A name that
 * several faces get names each a piece, numbered in the order of the profile's edges or faces,
 * `extrude1.side["leaf.3"].piece(extrude1, 2)`. `generated` gives the faces swept from an edge of
 * the profile; `edges` the profile's edges as the sweep has them, with their segment ids, or the
 * names of the faces they sweep, e.g. a thin extrusion's inner wall's.
 */
export function sweepTopo(tool: Shape, generated: (edge: Shape) => Shape[], edges: readonly { edge: Shape; ids: readonly string[]; names?: readonly Name[] }[], caps: { start?: Shape[]; end?: Shape[] }, name: string): { topo: Topo; unnamed: number[] } {
  const faces = subShapes(tool, "face");
  const hist: Hist[] = faces.map(() => new Map());
  const index = new ShapeIndex(faces);
  const nameFace = (target: Shape, n: Name) => {
    const i = index.indexOf(target);
    if (i >= 0) hist[i]!.set(key(n), n);
  };
  // Names that several faces get are numbered, in the order of the base's edges or faces.
  const named = (made: Shape[][], names: Name[][]) => {
    const counts = new Map<string, number>();
    for (const [k, list] of names.entries()) for (const n of list) counts.set(key(n), (counts.get(key(n)) ?? 0) + made[k]!.length);
    const seen = new Map<string, number>();
    made.forEach((list, k) =>
      list.forEach((f) =>
        names[k]!.forEach((n) => {
          if (counts.get(key(n))! < 2) return nameFace(f, n);
          const j = (seen.get(key(n)) ?? 0) + 1;
          seen.set(key(n), j);
          nameFace(f, piece(n, name, j));
        }),
      ),
    );
  };
  named(
    edges.map(({ edge }) => generated(edge)),
    edges.map(({ ids, names }) => (names ? [...names] : ids.map((seg): Name => ({ t: "side", feature: name, seg })))),
  );
  if (caps.start) named([caps.start], [[{ t: "cap", feature: name, cap: "start" }]]);
  if (caps.end) named([caps.end], [[{ t: "cap", feature: name, cap: "end" }]]);
  return { topo: withTopology(tool, faces, hist), unnamed: hist.flatMap((h, i) => (h.size ? [] : [i])) };
}

/** The distance between two shapes, e.g. whether a point of a profile's edge lies on a face. */
export function distance(a: Shape, b: Shape): number {
  const o = oc();
  const d = new o.BRepExtrema_DistShapeShape();
  d.LoadS1(a);
  d.LoadS2(b);
  const value = d.Perform(progress()) && d.IsDone() ? d.Value() : Infinity;
  d.delete();
  return value;
}

/** A vertex at a point. */
export const vertexAt = (p: Vec): Shape => new (oc().BRepBuilderAPI_MakeVertex)(new (oc().gp_Pnt)(p[0], p[1], p[2])).Vertex();

/** Whether a shape is a valid solid or set of solids, as OCCT's checker finds it. */
export function isValid(shape: Shape): boolean {
  const check = new (oc().BRepCheck_Analyzer)(shape, true, false);
  const valid = check.IsValid();
  check.delete();
  return valid;
}
