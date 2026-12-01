/**
 * Topology with history names, ported from research/03's prototype (model.ts). Every operation
 * names the faces and edges of its result from OCCT's Generated/Modified/IsDeleted history.
 */
import { copied, key, piece, plain, type Name } from "./names.ts";
import { listToArray, oc, ShapeIndex, subShapes, type Kind, type Shape } from "./oc.ts";

/** Names of one entity by key. A face carries several after a merge. */
export type Hist = Map<string, Name>;

export interface Topo {
  shape: Shape;
  faces: Shape[];
  edges: Shape[];
  faceHist: Hist[];
  edgeHist: Hist[];
  /** For each edge, the indices of its adjacent faces (1 for seams, 2 normally). */
  edgeFaces: number[][];
}

export interface History {
  Generated(s: Shape): { Size(): number; First(): Shape; RemoveFirst(): void };
  Modified(s: Shape): { Size(): number; First(): Shape; RemoveFirst(): void };
  IsDeleted(s: Shape): boolean;
}

/** Milliseconds spent naming since the counter was last reset, for measuring the naming overhead. */
export const namingTime = { ms: 0 };

export const entities = (t: Topo, kind: Kind) => (kind === "face" ? t.faces : t.edges);
export const histOf = (t: Topo, kind: Kind, i: number) => (kind === "face" ? t.faceHist[i]! : t.edgeHist[i]!);
export const indexOf = (t: Topo, kind: Kind, e: Shape) => entities(t, kind).findIndex((x) => x.IsSame(e));

const add = (h: Hist, names: Iterable<Name>) => {
  for (const n of names) h.set(key(n), n);
};

/**
 * Names the entities of `result`: entities of the inputs keep their names (through Modified, or
 * unchanged), and faces generated from `generators` get the generator's name. An entity reachable
 * from several sources (merge) gets all their names. An input entity modified into several pieces
 * names each piece `<name>.piece(op, k)`.
 */
export function propagate(h: History, inputs: Topo[], generators: { from: Shape; name: Name }[], result: Shape, op: string): Topo {
  const t0 = performance.now();
  const faces = subShapes(result, "face");
  const edges = subShapes(result, "edge");
  const faceHist: Hist[] = faces.map(() => new Map());
  const edgeHist: Hist[] = edges.map(() => new Map());
  const pool = new ShapeIndex([...faces, ...edges]);
  const faceIndex = new ShapeIndex(faces);
  const edgeIndex = new ShapeIndex(edges);
  const assignTo = (targets: ShapeIndex, hists: Hist[]) => (s: Shape, names: Iterable<Name>) => {
    const i = targets.indexOf(s);
    if (i >= 0) add(hists[i]!, names);
  };
  // Pieces of a split, named once all entities of the result are, by the faces they touch (`touches`).
  const splits: { kind: Kind; at: number; names: Name[] }[] = [];
  const follow = (kind: Kind, sources: Shape[], hists: Hist[], targets: ShapeIndex) =>
    sources.forEach((s, i) => {
      // Fillet and chamfer report some untouched edges as deleted although they are still in the
      // result (research/03, kernel findings). Presence in the result wins.
      if (h.IsDeleted(s) && pool.indexOf(s) < 0) return;
      const names = [...hists[i]!.values()];
      const modified = listToArray(h.Modified(s));
      // Pieces of an edge one after another along it (research/24-piece-names.md, "Edges").
      const mods = kind === "edge" && modified.length > 1 ? alongEdge(s, modified) : modified;
      const assign = assignTo(targets, kind === "face" ? faceHist : edgeHist);
      if (mods.length === 0) assign(s, names);
      else if (mods.length === 1) assign(mods[0]!, names);
      else
        mods.forEach((m, k) => {
          const pieces = names.map((n) => piece(n, op, k + 1));
          assign(m, pieces);
          const at = targets.indexOf(m);
          if (at >= 0) splits.push({ kind, at, names: pieces });
        });
    });

  for (const input of inputs) {
    follow("face", input.faces, input.faceHist, faceIndex);
    follow("edge", input.edges, input.edgeHist, edgeIndex);
  }
  for (const g of generators) for (const s of listToArray(h.Generated(g.from))) assignTo(faceIndex, faceHist)(s, [g.name]);
  if (splits.length) {
    const near = neighbours(faces, edges);
    for (const { kind, at, names } of splits) {
      const touches = (kind === "face" ? near.ofFace(at) : near.atEnds(at)).map((f) => [...faceHist[f]!.values()].map(plain));
      const hist = (kind === "face" ? faceHist : edgeHist)[at]!;
      for (const n of names) if (n.t === "piece") hist.set(key(n), { ...n, touches });
    }
  }
  namingTime.ms += performance.now() - t0;
  return withTopology(result, faces, faceHist, edges, edgeHist);
}

/** Completes a topology: adjacency, and names for edges without history (by their adjacent faces). */
/** The topology of a copy that copy `by` makes of `t`: its entities named by `by` and their names (`copied`). */
export function copyOf(t: Topo, by: string): Topo {
  const memo = new Map<Name, Name>();
  const rename = (h: Hist): Hist => new Map([...h.values()].map((n) => copied(n, by, memo)).map((n) => [key(n), n]));
  return { ...t, faceHist: t.faceHist.map(rename), edgeHist: t.edgeHist.map(rename) };
}

export function withTopology(shape: Shape, faces: Shape[], faceHist: Hist[], edges = subShapes(shape, "edge"), edgeHist: Hist[] = edges.map(() => new Map())): Topo {
  const t0 = performance.now();
  const edgeFaces = edges.map(() => [] as number[]);
  const edgeIndex = new ShapeIndex(edges);
  faces.forEach((f, fi) => {
    for (const e of subShapes(f, "edge")) {
      const ei = edgeIndex.indexOf(e);
      if (ei >= 0 && !edgeFaces[ei]!.includes(fi)) edgeFaces[ei]!.push(fi);
    }
  });
  const unnamed = edges.flatMap((_, i) => (edgeHist[i]!.size > 0 ? [] : [i]));
  const sideKeys = unnamed.map((i) => edgeFaces[i]!.map((fi) => [...faceHist[fi]!.keys()].sort().join("+")).sort().join(" | "));
  const count = new Map<string, number>();
  for (const k of sideKeys) count.set(k, (count.get(k) ?? 0) + 1);
  const seen = new Map<string, number>();
  let near: ReturnType<typeof neighbours> | undefined;
  unnamed.forEach((i, j) => {
    const sideKey = sideKeys[j]!;
    const sides = edgeFaces[i]!.map((fi) => [...faceHist[fi]!.values()]);
    const n = (seen.get(sideKey) ?? 0) + 1;
    seen.set(sideKey, n);
    // Edges between the same faces are told apart by the faces at their ends.
    const ends = count.get(sideKey)! > 1 ? (near ??= neighbours(faces, edges, edgeFaces)).atEnds(i).map((f) => [...faceHist[f]!.values()].map(plain)) : undefined;
    add(edgeHist[i]!, [{ t: "edge", sides, n, ...(ends?.length ? { ends } : {}) }]);
  });
  namingTime.ms += performance.now() - t0;
  return { shape, faces, faceHist, edges, edgeHist, edgeFaces };
}

/**
 * The faces next to a face (sharing an edge with it), and the faces at an edge's ends (sharing a
 * vertex with it but not the edge), by index.
 */
function neighbours(faces: Shape[], edges: Shape[], known?: number[][]) {
  const edgeIndex = new ShapeIndex(edges);
  const edgeFaces = known ?? edges.map(() => [] as number[]);
  const faceEdges = faces.map((f) => subShapes(f, "edge").map((e) => edgeIndex.indexOf(e)).filter((e) => e >= 0));
  if (!known) faceEdges.forEach((es, fi) => es.forEach((e) => edgeFaces[e]!.includes(fi) || edgeFaces[e]!.push(fi)));
  let vertexFaces: { index: ShapeIndex; faces: Set<number>[] } | undefined;
  const vertices = () => {
    if (vertexFaces) return vertexFaces;
    const index = new ShapeIndex();
    const of: Set<number>[] = [];
    faces.forEach((f, fi) => {
      for (const v of subShapes(f, "vertex")) {
        let k = index.indexOf(v);
        if (k < 0) k = index.push(v);
        (of[k] ??= new Set()).add(fi);
      }
    });
    return (vertexFaces = { index, faces: of });
  };
  return {
    ofFace: (fi: number) => [...new Set(faceEdges[fi]!.flatMap((e) => edgeFaces[e]!))].filter((x) => x !== fi),
    atEnds(ei: number) {
      const { index, faces: of } = vertices();
      const own = new Set(edgeFaces[ei]);
      const at = new Set(subShapes(edges[ei]!, "vertex").flatMap((v) => [...(of[index.indexOf(v)] ?? [])]));
      return [...at].filter((f) => !own.has(f));
    },
  };
}

/**
 * Pieces of edge `source` in the order they lie along it, from its start as its orientation runs:
 * they can't pass each other, so the order changes only when a piece comes or goes.
 */
export function alongEdge(source: Shape, pieces: Shape[]): Shape[] {
  const o = oc();
  const curve = new o.BRepAdaptor_Curve(o.TopoDS.Edge(source));
  const [t0, t1] = [curve.FirstParameter(), curve.LastParameter()];
  const at = (t: number) => {
    const p = curve.Value(t);
    return [p.X(), p.Y(), p.Z()] as const;
  };
  const d2 = (a: readonly number[], b: readonly number[]) => (a[0]! - b[0]!) ** 2 + (a[1]! - b[1]!) ** 2 + (a[2]! - b[2]!) ** 2;
  const N = 256;
  const samples = Array.from({ length: N + 1 }, (_, i) => at(t0 + ((t1 - t0) * i) / N));
  /** The parameter on `source` of the point nearest to `p`: the nearest sample, refined between its neighbours. */
  const parameter = (p: readonly number[]) => {
    let best = 0;
    samples.forEach((x, i) => d2(x, p) < d2(samples[best]!, p) && (best = i));
    let lo = t0 + ((t1 - t0) * Math.max(0, best - 1)) / N;
    let hi = t0 + ((t1 - t0) * Math.min(N, best + 1)) / N;
    for (let k = 0; k < 40; k++) {
      const a = lo + (hi - lo) / 3;
      const b = hi - (hi - lo) / 3;
      if (d2(at(a), p) <= d2(at(b), p)) hi = b;
      else lo = a;
    }
    return (lo + hi) / 2;
  };
  const middle = (e: Shape) => {
    const c = new o.BRepAdaptor_Curve(o.TopoDS.Edge(e));
    const p = c.Value((c.FirstParameter() + c.LastParameter()) / 2);
    const out = [p.X(), p.Y(), p.Z()];
    c.delete();
    return out;
  };
  const sign = source.Orientation() === o.TopAbs_Orientation.TopAbs_REVERSED ? -1 : 1;
  const keys = pieces.map((e) => sign * parameter(middle(e)));
  curve.delete();
  return pieces.map((_, i) => i).sort((a, b) => keys[a]! - keys[b]!).map((i) => pieces[i]!);
}
