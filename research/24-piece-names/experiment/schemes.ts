/**
 * Identifiers of one piece of a split face under the schemes research/24 compares: the index in
 * OCCT's order (what the library names pieces by), ranks by position, and the faces only it touches.
 */
import type { Body } from "@patchwork-cad/features";
import { chain, key } from "@patchwork-cad/features/names";
import { describe } from "@patchwork-cad/features/runtime";

type Vec = readonly [number, number, number];

export interface Piece {
  /** Its split levels as the library names them, e.g. `notch#2`, or `notch2#1/notch#2` when split twice. */
  levels: string;
  centroid: Vec;
  /** The unsplit names of the faces it shares an edge with. */
  neighbours: Set<string>;
}

/** Every piece of the face named `parent` (a key such as `ref.block.side.front`), whatever split it. */
export function piecesOf(b: Body, parent: string): Piece[] {
  const t = b.topo;
  const out: Piece[] = [];
  t.faces.forEach((f, i) => {
    for (const n of t.faceHist[i]!.values()) {
      const c = chain(n);
      if (key(c.base) !== parent || c.levels.length === 0) continue;
      const neighbours = new Set<string>();
      for (const adjacent of t.edgeFaces) if (adjacent.includes(i)) for (const j of adjacent) if (j !== i) for (const m of t.faceHist[j]!.values()) neighbours.add(key(chain(m).base));
      out.push({ levels: c.levels.map((l) => (l.t === "piece" ? `${l.op}#${l.k}` : "")).join("/"), centroid: describe(f, "face").centroid, neighbours });
    }
  });
  return out;
}

const fromCorner = (a: Piece, b: Piece) => a.centroid.map((x, j) => x - b.centroid[j]!).find((d) => Math.abs(d) > 1e-6) ?? 0;
const fromOrigin = (p: Piece) => Math.hypot(...p.centroid);

/** The identifiers of `p` among the pieces `all` under each scheme. */
export function identifiers(p: Piece, all: Piece[]) {
  return {
    /** The index in OCCT's order, as the library names pieces now. */
    occt: p.levels,
    /** The rank by centroid, x first, then y, then z: counting from a fixed corner. */
    corner: [...all].sort(fromCorner).indexOf(p) + 1,
    /** The rank by the centroid's distance from the origin. */
    origin: [...all].sort((a, b) => fromOrigin(a) - fromOrigin(b)).indexOf(p) + 1,
    /** The faces it touches and no other piece does (SolidCraft's qualifier). */
    touches: [...p.neighbours].filter((n) => all.every((q) => q === p || !q.neighbours.has(n))).sort(),
  };
}
