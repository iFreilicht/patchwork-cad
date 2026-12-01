/** What the editor needs beyond the model API: build control, the trace, picking and the feature schemas. */
export { beginBuild, currentTrace, liveBodies, pick, entityIndex, outline, pickRegion, pathsOf, FeatureError } from "./feature.ts";
export { extentOf, samplePath } from "./profile.ts";
export type { TraceEntry, RefDiagnostic, FeatureContext, BuildOptions } from "./feature.ts";
export { resolve, capture } from "./refs.ts";
export type { Resolution } from "./refs.ts";
export type { Topo } from "./topo.ts";
export { describe } from "./geom.ts";
import { body, chamfer, combine, extrude, fillet, move, sketch } from "./features.ts";
import { pick as pickRef, type Body, type TraceEntry } from "./feature.ts";
import { owningFeatures, refForm, setFeaturePrinter, type Name, type Vec } from "./names.ts";
import { Ref, resolve } from "./refs.ts";
import { cast, type AnyShape } from "replicad";
import { oc, progress, subShapes, type Kind } from "./oc.ts";
import { entities } from "./topo.ts";
import { describe as describeEntity } from "./geom.ts";

/** The built-in features by function name, for recognizing calls and rendering their forms. */
export const builtins = { sketch, extrude, fillet, chamfer, combine, move, body } as const;

/** replicad's id of each face or edge of a body, as in its meshes' `faceGroups`/`edgeGroups` (`ReplicadShapeHasher.HashCode`). */
export function meshIds(b: Body, kind: Kind): number[] {
  const hasher = oc().ReplicadShapeHasher;
  return entities(b.topo, kind).map((e) => hasher.HashCode(e, 2147483647));
}

/** Indices of a body's faces and edges, by the feature that owns them. */
export type Owned = Record<string, { faces: number[]; edges: number[] }>;

/** The faces each feature created or split in `b` (`owningFeatures`), and the edges along them, e.g. to highlight a feature (research/12). */
export function owners(b: Body): Owned {
  const { faceHist, edgeFaces } = b.topo;
  const out: Owned = {};
  faceHist.forEach((hist, face) => {
    for (const feature of new Set([...hist.values()].flatMap(owningFeatures))) (out[feature] ??= { faces: [], edges: [] }).faces.push(face);
  });
  for (const owned of Object.values(out)) {
    const faces = new Set(owned.faces);
    edgeFaces.forEach((adjacent, edge) => adjacent.some((f) => faces.has(f)) && owned.edges.push(edge));
  }
  return out;
}

/** The code for picking entity `index` of `b` at `point`, with feature names printed as variables where `trace` (that build's) has them. */
export function pickCode(b: Body, kind: Kind, index: number, trace: readonly TraceEntry[], point?: Vec): string {
  const variables = new Set(trace.filter((t) => t.variable).flatMap((t) => t.names ?? [t.name]));
  setFeaturePrinter((feature) => (variables.has(feature) ? feature : refForm(feature)));
  return String(pickRef(b, kind, index, point));
}

/**
 * A reference of a build that names a piece by its number (`.piece(op, k)`), in parameter `param`
 * (at `index` of a list) of feature `feature`, and `text`, what a pick of what it names writes now.
 */
export interface PieceRewrite {
  feature: string;
  param: string;
  index: number | undefined;
  text: string;
}

/**
 * The references of build `trace` that name a piece by its number, with what a pick writes for
 * them now (research/24-piece-names.md, "Existing references"): only those of features with a
 * variable, which an editor finds in the code, that resolved to one entity, as their `near` agreed.
 */
export function pieceRewrites(trace: readonly TraceEntry[]): PieceRewrite[] {
  const bodies = new Map<string, Body>();
  for (const t of trace) for (const b of [...t.before, ...t.results, ...t.after]) bodies.set(b.name, b);
  return trace.flatMap((t) =>
    !t.variable
      ? []
      : t.refs.flatMap((d) => {
          const body = bodies.get(d.body);
          if (!body || d.status !== "ok" || d.combined || d.kind === "region" || d.matches.length !== 1 || !d.code.includes(".piece(")) return [];
          try {
            const text = pickCode(body, d.kind, d.matches[0]!, trace);
            return text === d.code ? [] : [{ feature: t.name, param: d.param, index: d.index, text }];
          } catch {
            return [];
          }
        }),
  );
}

/** A reference as plain data, e.g. to send to a collaborator, who resolves it against their own build (`locate`). */
export interface RefData {
  kind: Kind;
  names: Name[];
  near?: Vec;
}

/**
 * The reference a pick of entity `index` of `b` writes, as data, with the entity's centroid: a
 * collaborator whose build lacks the piece is shown what it was split from, or the piece nearest to it.
 */
export function pickData(b: Body, kind: Kind, index: number, point?: Vec): RefData {
  const ref = pickRef(b, kind, index, point);
  // Rounded: Automerge 3.4.1 stores 0.9999999999999999 in a list as 0 (research/10-view-state.md).
  const near = describeEntity(entities(b.topo, kind)[index]!, kind).centroid.map((x) => Math.round(x * 1e9) / 1e9) as unknown as Vec;
  return { kind: ref.kind, names: [...ref.names], near };
}

/**
 * The volume a feature added to or removed from the body it works on, its first input: what its
 * results have and that body doesn't, and the other way round, i.e. a join's added and a cut's
 * removed material; a combine's tools are not what it works on. A feature without inputs made all
 * of its results. For features whose schema says `hover: "difference"`.
 */
export function changedVolume(entry: TraceEntry): AnyShape[] {
  if (!entry.inputs.length) return entry.results.map((b) => b.shape);
  const o = oc();
  const parts: AnyShape[] = [];
  const input = entry.inputs[0]!;
  for (const result of entry.results)
    for (const [from, minus] of [
      [result, input],
      [input, result],
    ] as const) {
      const cut = new o.BRepAlgoAPI_Cut(from.topo.shape, minus.topo.shape, progress());
      if (!cut.IsDone()) continue;
      const shape = cut.Shape();
      if (subShapes(shape, "face").length) parts.push(cast(shape));
    }
  return parts;
}

/**
 * The indices of the entities of `b` that a reference names, as a feature resolves it: all
 * descendants of its names, or else the entities its geometric hint suggests. Data that isn't a
 * reference, e.g. from a newer version of the library, names nothing.
 */
export function locate(b: Body, data: RefData): number[] {
  try {
    const r = resolve(b.topo, new Ref(data.kind, data.names, data.near), true);
    const found = "ok" in r ? r.ok : "ambiguous" in r ? r.ambiguous : (r.suggestion ?? []);
    const pool = entities(b.topo, data.kind);
    return found.map((e) => pool.findIndex((x) => x.IsSame(e))).filter((i) => i >= 0);
  } catch {
    return [];
  }
}
