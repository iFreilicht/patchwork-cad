/**
 * Reference expressions (research/03, "References in code") and their resolution with S5:
 * history names, with split indices cross-checked by geometry.
 */
import { describe, dist, type Vec } from "./geom.ts";
import { chain, isDescendant, key, piece, pieceKey, plain, print, printAll, RESERVED, rootKey, type Name } from "./names.ts";
import type { Kind, Shape } from "./oc.ts";
import { entities, histOf, indexOf, type Topo } from "./topo.ts";

/** Anything with a feature name: a feature result, or the name itself. */
export type FeatureLike = { readonly name: string } | string;

const featureName = (f: FeatureLike) => (typeof f === "string" ? f : f.name);

/** A reference to faces or edges, as written in code. It is resolved against a body by the feature that uses it. */
export class Ref {
  constructor(
    readonly kind: Kind,
    readonly names: readonly Name[],
    /** Centroid of the picked piece, for the geometric cross-check of the last split. */
    readonly near?: Vec,
  ) {}

  /** Piece `k` of this reference after feature `op` split it, e.g. `extrude1.side.front.piece(notch, 2, { near: [54, 0, 10] })`. */
  piece(op: FeatureLike, k: number, hint?: { near?: Vec }): Ref {
    return new Ref(
      this.kind,
      this.names.map((n) => piece(n, featureName(op), k)),
      hint?.near,
    );
  }

  /**
   * The pieces split from this face that touched all of `faces` when they were split, e.g.
   * `extrude1.side.front.beside(extrude1.side.right)`; of an edge, the one that ends at them, also
   * of several edges between the same faces (research/24-piece-names.md).
   */
  beside(...faces: Ref[]): Ref {
    if (!faces.length) throw new TypeError("beside(): expected at least one face");
    const of = faces.map((f) => faceNames(f, "beside"));
    return new Ref(
      this.kind,
      this.names.map((n) => ({ t: "beside", of: n.t === "edge" && n.n === 1 ? { ...n, n: 0 } : n, faces: of })),
      this.near,
    );
  }

  /** The `n`-th of several edges between the same faces. */
  nth(n: number): Ref {
    return new Ref(
      this.kind,
      this.names.map(function nth(x: Name): Name {
        return x.t === "edge" ? { ...x, n } : x.t === "beside" || x.t === "piece" ? { ...x, of: nth(x.of) } : x;
      }),
      this.near,
    );
  }

  /** The canonical expression, which is also printed in errors. */
  toString(): string {
    return printAll(this.names, this.near);
  }

  get key(): string {
    return this.names.map(key).sort().join(" | ");
  }
}

const isRef = (x: unknown): x is Ref => x instanceof Ref;

/** Any other property of a feature's names is a feature in its copy: `lid.plate` is `lid.of("plate")`. */
const copies: ProxyHandler<Named> = {
  get: (target, prop, receiver) => (typeof prop === "string" && !RESERVED.has(prop) && !(prop in target) ? target.of(prop) : Reflect.get(target, prop, receiver)),
};

/** A feature and the copies its faces are in, as names hold them; a function, as every property of a `Named` is reserved. */
const rootOf = (n: Named): { feature: string; via?: string[] } => (n.via.length ? { feature: n.name, via: [...n.via] } : { feature: n.name });

/**
 * The faces a feature named, by feature name; feature results (bodies) are such names too. In a
 * copy (`move`), the faces it copied are named by the copy and their own names: `lid.plate.end`.
 */
export class Named {
  /** The copies the faces are in, outermost first: `lid.plate` is `plate` via `lid`. */
  declare readonly via: readonly string[];

  constructor(
    readonly name: string,
    via: readonly string[] = [],
  ) {
    // Not enumerable: replicad-evaluator spreads a returned body into its shape config.
    Object.defineProperty(this, "via", { value: via, enumerable: false });
    return new Proxy(this, copies);
  }

  /** The faces of feature `feature` in this copy: `lid.of("plate")`, or `lid.plate` if that isn't a property of its own. */
  of(feature: string): Named {
    return new Named(feature, [...this.via, this.name]);
  }

  /** Side faces by sketch segment id: `extrude1.side.front`. */
  get side(): Readonly<Record<string, Ref>> {
    return new Proxy({}, { get: (_, seg) => (typeof seg === "string" ? new Ref("face", [{ t: "side", ...rootOf(this), seg }]) : undefined) });
  }

  get start(): Ref {
    return new Ref("face", [{ t: "cap", ...rootOf(this), cap: "start" }]);
  }

  get end(): Ref {
    return new Ref("face", [{ t: "cap", ...rootOf(this), cap: "end" }]);
  }

  /** The faces a fillet or chamfer created at vertices. */
  get corner(): Ref {
    return new Ref("face", [{ t: "corner", ...rootOf(this) }]);
  }

  /** The faces a split created where it cut a body. */
  get cut(): Ref {
    return new Ref("face", [{ t: "cut", ...rootOf(this) }]);
  }

  /** The face a fillet or chamfer created from `edge`. */
  face(edge: Ref): Ref {
    return new Ref("face", [{ t: "blend", ...rootOf(this), edge: [...edge.names] }]);
  }

  /** The face a shell or thickening created as the offset of `face`. */
  offset(face: Ref): Ref {
    return new Ref("face", [{ t: "offset", ...rootOf(this), face: [...face.names] }]);
  }

  /** The face of a shape adopted with `body()` whose centroid was nearest to `near` (research/11). */
  faceAt(near: readonly number[]): Ref {
    const [x = 0, y = 0, z = 0] = near;
    return new Ref("face", [{ t: "at", ...rootOf(this), near: [x, y, z] }]);
  }
}

/**
 * Features by name, for references to features without a variable, e.g. ones named explicitly in
 * a loop (`ref.rib0.side.foot`), or to a deleted feature, which then reports itself as broken.
 */
export const ref: Readonly<Record<string, Named>> = new Proxy({}, { get: (_, name) => (typeof name === "string" ? new Named(name) : undefined) });

function faceNames(r: Ref, caller = "edge"): Name[] {
  if (!isRef(r) || r.kind !== "face") throw new TypeError(`${caller}(): expected face references, got ${String(r)}`);
  return [...r.names];
}

/** The edge between two faces, or the seam of one face. */
export function edge(a: Ref, b?: Ref): Ref {
  const sides = b ? [faceNames(a), faceNames(b)] : [faceNames(a)];
  return new Ref("edge", [{ t: "edge", sides, n: 1 }]);
}

/** Any of several references, e.g. a face that a merge created from two faces. */
export function any(...refs: Ref[]): Ref {
  const first = refs[0];
  if (!first || !refs.every((r) => isRef(r) && r.kind === first.kind)) throw new TypeError("any(): expected references of one kind");
  return new Ref(
    first.kind,
    refs.flatMap((r) => r.names),
  );
}

/**
 * `suggestion`: a likely replacement offered to the user, never applied silently. `pieces`: the
 * reference names one of several pieces or edges, by a number or by `beside`, so that the point it
 * resolved to checks it (a number) or suggests a replacement (both) in later builds (`Ref.near`).
 */
export type Resolution = ({ ok: Shape[] } | { missing: string; suggestion?: Shape[] } | { ambiguous: Shape[]; why: string; suggestion?: Shape[] }) & { pieces?: boolean };

const named = (t: Topo, kind: Kind, i: number, of: Name) => [...histOf(t, kind, i).values()].some((n) => isDescendant(n, of));

type At = Extract<Name, { t: "at" }>;

/** The names of adopted faces in a topology, by the body that adopted them. */
function adoptedNames(t: Topo): Map<string, At[]> {
  const out = new Map<string, At[]>();
  for (const hist of t.faceHist)
    for (const n of hist.values()) {
      const base = chain(n).base;
      if (base.t !== "at") continue;
      const list = out.get(rootKey(base)) ?? [];
      if (!list.some((x) => key(x) === key(base))) list.push(base);
      out.set(rootKey(base), list);
    }
  return out;
}

/**
 * Replaces the adopted-face names in `n` by the nearest one the topology has: an adopted body's
 * faces move when the code that made it changes. A face is taken only if it is clearly the
 * nearest, unless `forceNearest`; otherwise `why` says which faces compete.
 */
function snap(n: Name, adopted: Map<string, At[]>, why: string[], forceNearest: boolean): Name {
  switch (n.t) {
    case "at": {
      const ranked = (adopted.get(rootKey(n)) ?? []).map((c) => ({ c, d: dist(c.near, n.near) })).sort((a, b) => a.d - b.d);
      const [best, second] = ranked;
      if (!best) return n;
      if (!forceNearest && best.d > 1e-6 && second && second.d < 2 * best.d) {
        why.push(`${printAll([best.c])} and ${printAll([second.c])} are about as near to ${printAll([n])}`);
        return n;
      }
      return best.c;
    }
    case "piece":
      return { ...n, of: snap(n.of, adopted, why, forceNearest) };
    case "beside":
      return { ...n, of: snap(n.of, adopted, why, forceNearest), faces: n.faces.map((f) => f.map((x) => snap(x, adopted, why, forceNearest))) };
    case "edge":
      return { ...n, sides: n.sides.map((side) => side.map((x) => snap(x, adopted, why, forceNearest))) };
    case "blend":
      return { ...n, edge: n.edge.map((x) => snap(x, adopted, why, forceNearest)) };
    case "offset":
      return { ...n, face: n.face.map((x) => snap(x, adopted, why, forceNearest)) };
    default:
      return n;
  }
}

/**
 * Resolves a reference against a body's topology. `multi`: whether the parameter accepts several
 * entities (fillet edges: yes; a sketch plane: no). Names of adopted faces have no history: they
 * are first matched by geometry (`snap`).
 */
export function resolve(t: Topo, ref: Ref, multi: boolean): Resolution {
  const adopted = adoptedNames(t);
  if (adopted.size === 0) return resolveNames(t, ref, multi);
  const why: string[] = [];
  const snapped = new Ref(ref.kind, ref.names.map((n) => snap(n, adopted, why, false)), ref.near);
  if (why.length === 0) return resolveNames(t, snapped, multi);
  const nearest = resolveNames(t, new Ref(ref.kind, ref.names.map((n) => snap(n, adopted, [], true)), ref.near), multi);
  return "ok" in nearest ? { ambiguous: nearest.ok, why: why.join("; "), suggestion: nearest.ok } : { missing: why.join("; ") };
}

/** The `beside` names in a reference, with the kind of entity each names. */
function besides(n: Name, kind: Kind, out: { kind: Kind; name: Name }[] = []): { kind: Kind; name: Name }[] {
  switch (n.t) {
    case "beside":
      out.push({ kind, name: n });
      besides(n.of, kind, out);
      for (const f of n.faces) for (const x of f) besides(x, "face", out);
      break;
    case "piece":
      besides(n.of, kind, out);
      break;
    case "edge":
      for (const side of n.sides) for (const x of side) besides(x, "face", out);
      break;
    case "blend":
      for (const x of n.edge) besides(x, "edge", out);
      break;
    case "offset":
      for (const x of n.face) besides(x, "face", out);
      break;
  }
  return out;
}

/** Why a reference is ambiguous because one of its `beside` names more than one piece, if it is. */
function besideAmbiguity(t: Topo, names: readonly Name[]): string | undefined {
  for (const { kind, name } of names.flatMap((n) => besides(n, kind0(n)))) {
    const pieces = new Set<string>();
    entities(t, kind).forEach((_, i) => {
      for (const n of histOf(t, kind, i).values()) {
        const k = pieceKey(n, name);
        if (k !== undefined) pieces.add(k);
      }
    });
    if (pieces.size > 1) return `${print(name)} names ${pieces.size} pieces, which other faces than these tell apart`;
  }
  return undefined;
}

/** The kind of entity a name names. */
const kind0 = (n: Name): Kind => (chain(n).base.t === "edge" ? "edge" : "face");

/** A number in a name: a piece's `k` or an edge's `n`, and the name with another number there (0: any). */
interface Position {
  label: string;
  current: number;
  with(x: number): Name;
  /** The name without this split, for when it no longer happens. */
  without?: Name;
}

function positions(n: Name): Position[] {
  const wrap = (ps: Position[], up: (x: Name) => Name): Position[] => ps.map((p) => ({ label: p.label, current: p.current, with: (x) => up(p.with(x)), ...(p.without ? { without: up(p.without) } : {}) }));
  const lists = (lists: Name[][], up: (x: Name[][]) => Name) =>
    lists.flatMap((list, i) => list.flatMap((x, j) => wrap(positions(x), (y) => up(lists.map((l, a) => (a === i ? l.map((z, b) => (b === j ? y : z)) : l))))));
  switch (n.t) {
    case "piece":
      return [{ label: `piece ${n.k} of ${n.op}`, current: n.k, with: (x) => ({ ...n, k: x }), without: n.of }, ...wrap(positions(n.of), (of) => ({ ...n, of }))];
    case "beside":
      return [...wrap(positions(n.of), (of) => ({ ...n, of })), ...lists(n.faces, (faces) => ({ ...n, faces }))];
    case "edge":
      return [...(n.n >= 1 ? [{ label: `edge ${n.n} between these faces`, current: n.n, with: (x: number): Name => ({ ...n, n: x }) }] : []), ...lists(n.sides, (sides) => ({ ...n, sides }))];
    case "blend":
      return lists([n.edge], ([edge]) => ({ ...n, edge: edge! }));
    case "offset":
      return lists([n.face], ([face]) => ({ ...n, face: face! }));
    default:
      return [];
  }
}

/**
 * Resolves a reference by its history names. A `beside` that names several pieces makes it
 * ambiguous. A number in it, a piece's or an edge's, is checked by the point it resolved to before
 * (`near`): the one with that number has to be the nearest of those with other numbers.
 */
function resolveNames(t: Topo, ref: Ref, multi: boolean): Resolution {
  const { kind } = ref;
  const pool = entities(t, kind);
  const matching = (names: readonly Name[]) => pool.filter((_, i) => names.some((w) => named(t, kind, i, w)));
  const found = matching(ref.names);
  const nearest = (es: Shape[], to: Vec) => es.reduce((a, b) => (dist(describe(a, kind).centroid, to) <= dist(describe(b, kind).centroid, to) ? a : b));
  const besideWhy = found.length ? besideAmbiguity(t, ref.names) : undefined;
  let r: Resolution;
  if (besideWhy) r = { ambiguous: found, why: besideWhy, ...(ref.near ? { suggestion: [nearest(found, ref.near)] } : {}) };
  else if (found.length === 1 || (found.length > 1 && multi)) r = { ok: found };
  else if (found.length > 1) r = { ambiguous: found, why: `${found.length} entities match ${ref}`, ...(ref.near ? { suggestion: [nearest(found, ref.near)] } : {}) };
  else r = { missing: `nothing matches ${ref}` };
  // Several names, e.g. of a merged face: the point suggests one of them once they name different faces.
  if (ref.names.length !== 1) return { ...r, pieces: true };

  const name = ref.names[0]!;
  const isFound = (e: Shape) => found.some((x) => x.IsSame(e));
  const numbered = positions(name).filter((p) => matching([p.with(0)]).some((e) => !isFound(e)));
  if (numbered.length || besides(name, kind).length) r.pieces = true;
  const near = ref.near;
  if (!near || besideWhy) return r;
  for (const p of numbered) {
    const groups = new Map<number, Shape[]>();
    for (let x = 1; x <= 16; x++) {
      const es = x === p.current ? found : matching([p.with(x)]);
      if (es.length) groups.set(x, es);
    }
    const options = groups.size ? [...groups.values()] : p.without ? [matching([p.without])].filter((es) => es.length) : [];
    const best = options.length ? options.reduce((a, b) => (dist(weighted(a, kind), near) <= dist(weighted(b, kind), near) ? a : b)) : undefined;
    const same = best !== undefined && groups.get(p.current) === best;
    if (same) continue;
    if ("ambiguous" in r) return r;
    if ("missing" in r) return best ? { ...r, suggestion: best } : r;
    const why = `${p.label} is no longer the one nearest to ${near.map((x) => +x.toFixed(3)).join(", ")}`;
    return best ? { ambiguous: r.ok, why, suggestion: best, pieces: true } : { ambiguous: r.ok, why, pieces: true };
  }
  // A piece that is gone suggests the nearest entity of what it was split from, e.g. the face again when the split no longer happens.
  if ("missing" in r && !r.suggestion)
    for (let up = outer(name); up; up = outer(up)) {
      const es = matching([up]);
      if (es.length) return { ...r, suggestion: [nearest(es, near)] };
    }
  return r;
}

/** The centroid of entities weighted by their area or length, where they were as one before a split. */
export function weighted(es: Shape[], kind: Kind): Vec {
  const ds = es.map((e) => describe(e, kind));
  const w = ds.map((d) => Math.max(d.kind === "face" ? d.area : d.length, 1e-12));
  const total = w.reduce((a, b) => a + b, 0);
  return [0, 1, 2].map((i) => ds.reduce((a, d, j) => a + d.centroid[i]! * w[j]!, 0) / total) as unknown as Vec;
}

/** The name without its outermost split or `beside`, if it has one. */
const outer = (n: Name): Name | undefined => (n.t === "piece" || n.t === "beside" ? n.of : undefined);

/**
 * A multi-entity reference as a whole: if every part either resolved or only disagrees with
 * geometry, and the name-based and geometric results cover the same entities, a changed piece
 * order doesn't matter.
 */
export function combine(parts: Resolution[]): Resolution | undefined {
  if (!parts.every((p) => "ok" in p || ("ambiguous" in p && p.suggestion))) return undefined;
  const byName = parts.flatMap((p) => ("ok" in p ? p.ok : (p as { ambiguous: Shape[] }).ambiguous));
  const byGeometry = parts.flatMap((p) => ("ok" in p ? p.ok : (p as { suggestion: Shape[] }).suggestion));
  const same = byName.every((x) => byGeometry.some((y) => y.IsSame(x))) && byGeometry.every((x) => byName.some((y) => y.IsSame(x)));
  return same ? { ok: byName.filter((x, i) => byName.findIndex((y) => y.IsSame(x)) === i) } : undefined;
}

/** A way to write a name: how many names it uses, whether a number tells it apart, and the faces a `beside` in it names. */
interface Form {
  name: Name;
  cost: number;
  numbered: boolean;
  beside: Name[][];
}

const MAX_FORMS = 64;

const cheapest = (forms: Form[]) => forms.sort((a, b) => Number(a.numbered) - Number(b.numbered) || a.cost - b.cost).slice(0, MAX_FORMS);

/** Faces as `beside` takes them: a face's names, if none of them is a piece; a piece is told apart by a face that isn't one. */
const unsplit = (faces: Name[][] | undefined) => (faces ?? []).filter((f) => f.every((n) => chain(n).levels.length === 0 && n.t !== "blend" && n.t !== "offset"));

/**
 * The ways to write entity name `n` in code, in no order: its base, alone or with a `beside` of one
 * or two faces it touched at a split, and with all its splits' numbers last.
 */
function forms(n: Name): Form[] {
  const { base, levels } = chain(n);
  const bases = baseForms(base);
  const out: Form[] = [...bases];
  const touched = unsplit(levels.flatMap((l) => (l.t === "piece" ? (l.touches ?? []) : [])));
  const pieceCount = levels.length;
  for (const b of levels.length ? bases : []) {
    touched.forEach((f, i) => {
      out.push({ name: { t: "beside", of: b.name, faces: [f.map(plain)] }, cost: b.cost + 1, numbered: b.numbered, beside: [...b.beside, f] });
      for (const g of touched.slice(i + 1)) out.push({ name: { t: "beside", of: b.name, faces: [f.map(plain), g.map(plain)] }, cost: b.cost + 2, numbered: b.numbered, beside: [...b.beside, f, g] });
    });
  }
  if (levels.length) out.push({ name: plain(n), cost: 1 + pieceCount, numbered: true, beside: [] });
  return cheapest(out);
}

/** The ways to write a name without splits. */
function baseForms(base: Name): Form[] {
  if (base.t === "edge") {
    const sides = base.sides.map((side) => cheapest(side.flatMap(forms)));
    const pairs: Form[] = [];
    const [a = [], b] = sides;
    for (const x of a)
      for (const y of b ?? [undefined])
        pairs.push({ name: { t: "edge", sides: y ? [[x.name], [y.name]] : [[x.name]], n: base.n }, cost: x.cost + (y?.cost ?? 0), numbered: x.numbered || !!y?.numbered || base.n > 1, beside: [...x.beside, ...(y?.beside ?? [])] });
    const ends = unsplit(base.ends);
    const besides = cheapest(pairs.filter((p) => !p.numbered)).flatMap((p) => ends.map((f): Form => ({ name: { t: "beside", of: { ...(p.name as Extract<Name, { t: "edge" }>), n: 0 }, faces: [f.map(plain)] }, cost: p.cost + 1, numbered: false, beside: [...p.beside, f] })));
    return cheapest([...pairs, ...besides]);
  }
  if (base.t === "blend") return cheapest(base.edge.flatMap(forms).map((f) => ({ ...f, name: { ...base, edge: [f.name] } })));
  if (base.t === "offset") return cheapest(base.face.flatMap(forms).map((f) => ({ ...f, name: { ...base, face: [f.name] } })));
  return [{ name: base, cost: 1, numbered: false, beside: [] }];
}

/** The name with each edge that `edge()` writes as the first between its faces taking any of them, to check that it is the only one. */
function anyEdge(n: Name): Name {
  switch (n.t) {
    case "edge":
      return n.n === 1 ? { ...n, n: 0 } : n;
    case "piece":
    case "beside":
      return { ...n, of: anyEdge(n.of) };
    default:
      return n;
  }
}

/**
 * The reference the GUI writes when the user picks entity `e` (research/24-piece-names.md): the
 * fewest names that name it and nothing else, without numbers if it can be told apart otherwise,
 * then by the faces nearest to `point` (the picked point, else its centroid) and the shortest. If
 * no single name does, all its history names.
 */
export function capture(t: Topo, kind: Kind, e: Shape, point?: Vec): Ref {
  const i = indexOf(t, kind, e);
  if (i < 0) throw new Error(`capture: the ${kind} is not part of this body`);
  const names = [...histOf(t, kind, i).values()];
  if (names.length === 0) throw new Error(`${kind} ${i} has no history name (${describe(e, kind).type} at ${describe(e, kind).centroid.map((x) => +x.toFixed(2)).join(", ")})`);
  const at = point ?? describe(e, kind).centroid;
  const all: (Form & { source?: Name })[] = names.flatMap((n) => forms(n).map((f) => ({ ...f, source: n })));
  if (kind === "edge" && names.length === 1 && t.edgeFaces[i]!.length) {
    const sides = t.edgeFaces[i]!.map((f) => [...t.faceHist[f]!.values()]);
    all.push(...baseForms({ t: "edge", sides, n: 1 }));
  }
  const distances = new Map<string, number>();
  const distance = (f: Name[]) => {
    const k = f.map(key).join(" | ");
    let d = distances.get(k);
    if (d === undefined) {
      const faces = t.faces.filter((_, fi) => f.some((n) => named(t, "face", fi, n)));
      d = faces.length ? Math.min(...faces.map((x) => dist(describe(x, "face").centroid, at))) : Infinity;
      distances.set(k, d);
    }
    return d;
  };
  const ranked = all
    .map((f) => ({ ...f, printed: print(f.name), d: f.beside.length ? Math.max(...f.beside.map(distance)) : 0 }))
    .sort((a, b) => Number(a.numbered) - Number(b.numbered) || a.cost - b.cost || a.d - b.d || a.printed.length - b.printed.length);
  const resolves = (n: Name) => resolveNames(t, new Ref(kind, [anyEdge(n)]), true);
  if (names.length > 1) {
    // A merged face or edge keeps all its names, so that a reference to it reports itself once they name different ones again.
    const namesIt = (n: Name) => {
      const r = resolves(n);
      return "ok" in r && r.ok.some((x) => x.IsSame(e));
    };
    const each = names.map((n) => ranked.find((f) => f.source === n && namesIt(f.name))?.name);
    if (each.every((x) => x)) {
      const r = resolveNames(t, new Ref(kind, (each as Name[]).map(anyEdge)), true);
      if ("ok" in r && r.ok.length === 1 && r.ok[0]!.IsSame(e)) return new Ref(kind, each as Name[]);
    }
  } else {
    const tried = new Set<string>();
    for (const f of ranked) {
      if (tried.has(f.printed)) continue;
      tried.add(f.printed);
      const r = resolves(f.name);
      // As written, and with `edge(a, b)` taking any edge between them: it is that edge, and the only one.
      const exact = resolveNames(t, new Ref(kind, [f.name]), true);
      if ("ok" in r && r.ok.length === 1 && r.ok[0]!.IsSame(e) && "ok" in exact && exact.ok.length === 1 && exact.ok[0]!.IsSame(e)) return new Ref(kind, [f.name]);
    }
  }
  return new Ref(kind, names.map(plain));
}

/**
 * Resolves the references of one parameter (several for an edge list). It is ok only if every
 * reference resolves, or if they resolve as a whole (`combine`). A suggestion for the whole exists
 * only if every part either resolved or suggested something.
 */
export function resolveAll(t: Topo, refs: Ref[], multi: boolean): { whole: Resolution; parts: Resolution[] } {
  const parts = refs.map((r) => resolve(t, r, multi));
  const combined = parts.length > 1 ? combine(parts) : undefined;
  if (combined) return { whole: combined, parts };
  const failed = parts.find((p) => "ambiguous" in p) ?? parts.find((p) => "missing" in p);
  const unique = (xs: Shape[][]) => xs.flat().filter((e, i, all) => all.findIndex((x) => x.IsSame(e)) === i);
  if (!failed) return { whole: { ok: unique(parts.map((p) => (p as { ok: Shape[] }).ok)) }, parts };
  const pieces = parts.map((p) => ("ok" in p ? p.ok : p.suggestion));
  const { suggestion: _, ...rest } = failed;
  if (pieces.some((x) => !x)) return { whole: rest as Resolution, parts };
  return { whole: { ...rest, suggestion: unique(pieces as Shape[][]) } as Resolution, parts };
}
