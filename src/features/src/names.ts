/**
 * History names of faces and edges (research/03, S4/S5), rooted in feature-semantic origin names.
 * A name's canonical print is the JS reference expression that selects it, and also its key.
 */

/**
 * The copies, outermost first, that a face named by a feature went through: a copy (`move`) names
 * the faces it copies by itself and their names, `lid.plate.end`, so that they differ from the
 * original's and from other copies'.
 */
type Via = { via?: string[] };

export type Name =
  /** A side face swept from sketch segment `seg`: `extrude1.side.front`. */
  | ({ t: "side"; feature: string; seg: string } & Via)
  /** An extrude's start or end cap: `extrude1.start`, `extrude1.end`. */
  | ({ t: "cap"; feature: string; cap: "start" | "end" } & Via)
  /** The face a fillet or chamfer creates from an edge, given as the edge's names: `fillet1.face(edge(…))`. */
  | ({ t: "blend"; feature: string; edge: Name[] } & Via)
  /** A face a fillet or chamfer creates at a vertex: `fillet1.corner`. */
  | ({ t: "corner"; feature: string } & Via)
  /** A face a split creates where it cuts a body: `split1.cut`. */
  | ({ t: "cut"; feature: string } & Via)
  /** The face a shell or thickening creates as the offset of a face, given as the face's names: `shell1.offset(extrude1.side.front)`. */
  | ({ t: "offset"; feature: string; face: Name[] } & Via)
  /**
   * An edge without history, named by the names of its adjacent faces (one side for seams); `n`
   * tells apart several edges between the same faces, in OCCT's order, and is 0 in a reference
   * that takes any of them. `ends`: the faces at its ends when it was made, if other edges run
   * between the same faces, which `beside` tells them apart by.
   */
  | { t: "edge"; sides: Name[][]; n: number; ends?: Name[][] }
  /**
   * Piece `k` (1-based, in OCCT's order) of a name that feature `op` split into several pieces.
   * `touches`: the faces next to the piece (an edge piece: the faces at its ends) in the body that
   * the split made, which `beside` finds it by (research/24-piece-names.md).
   */
  | { t: "piece"; of: Name; op: string; k: number; touches?: Name[][] }
  /** In a reference: the pieces of `of` that touched all of `faces` when they were split from it, `extrude1.side.front.beside(extrude1.side.right)`. */
  | { t: "beside"; of: Name; faces: Name[][] }
  /**
   * A face of a shape adopted with `body()`, which has no history: named by its centroid when it
   * was adopted, `cut_plate.faceAt([50, 20, 12])`. It resolves to the nearest such face (research/11).
   */
  | ({ t: "at"; feature: string; near: Vec } & Via);

const IDENT = /^[A-Za-z_$][\w$]*$/;

/** A feature name through the `ref` namespace: `ref.rib0`, `ref["extrude@L12#1"]`. */
export const refForm = (feature: string) => (IDENT.test(feature) ? `ref.${feature}` : `ref[${JSON.stringify(feature)}]`);

/**
 * How feature names are printed. By default through `ref`; the editor's runtime prints features
 * that have a variable as that variable, so references stay plain, portable JS (`extrude1.side.front`).
 */
let printFeature: (feature: string) => string = refForm;

export function setFeaturePrinter(printer: (feature: string) => string): void {
  printFeature = printer;
}

/** Runs `f` with feature names printed by `printer`, and then as before. */
export function withFeaturePrinter<T>(printer: (feature: string) => string, f: () => T): T {
  const saved = printFeature;
  printFeature = printer;
  try {
    return f();
  } finally {
    printFeature = saved;
  }
}

/** A feature's name as the current printer prints it: its variable, or through `ref`. */
export const printFeatureName = (feature: string) => printFeature(feature);

const printSegment = (seg: string) => (IDENT.test(seg) ? `.${seg}` : `[${JSON.stringify(seg)}]`);

/**
 * Properties of a body and of a feature's names (`Named`), and of every object: a copied feature
 * of such a name, or of one that isn't an identifier, is reached through `of`, `lid.of("end").side.front`.
 */
export const RESERVED: ReadonlySet<string> = new Set(["side", "start", "end", "corner", "cut", "face", "offset", "faceAt", "of", "name", "via", "shape", "topo", "then", ...Object.getOwnPropertyNames(Object.prototype)]);

/** A copied feature in a copy's names: `.plate`, or `.of("end")`. */
export const printCopied = (feature: string) => (IDENT.test(feature) && !RESERVED.has(feature) ? `.${feature}` : `.of(${JSON.stringify(feature)})`);

/** The feature that names a face, through the copies it went through: `extrude1`, `lid.extrude1`. */
const printRoot = (n: { feature: string } & Via) => (n.via?.length ? `${printFeature(n.via[0]!)}${[...n.via.slice(1), n.feature].map(printCopied).join("")}` : printFeature(n.feature));

/**
 * The copy of name `n` that copy `by` makes: its faces' features, also those an edge lies between
 * and a piece touched, are reached through `by`. `memo` shares the copies of names that several
 * names hold, e.g. the faces a piece touched.
 */
export function copied(n: Name, by: string, memo: Map<Name, Name> = new Map()): Name {
  const done = memo.get(n);
  if (done) return done;
  const all = (names: Name[][]) => names.map((side) => side.map((x) => copied(x, by, memo)));
  let out: Name;
  switch (n.t) {
    case "piece":
      out = { ...n, of: copied(n.of, by, memo), ...(n.touches ? { touches: all(n.touches) } : {}) };
      break;
    case "beside":
      out = { ...n, of: copied(n.of, by, memo), faces: all(n.faces) };
      break;
    case "edge":
      out = { ...n, sides: all(n.sides), ...(n.ends ? { ends: all(n.ends) } : {}) };
      break;
    default:
      out = { ...n, via: [by, ...(n.via ?? [])] };
  }
  memo.set(n, out);
  return out;
}

/**
 * Name `n` with the features that name its faces mapped by `root`, and those that split it by `op`,
 * also inside it: the faces an edge lies between, a piece touched, a blend's edge or an offset's face.
 * `root` gives undefined, and `op` its argument, to leave one as it is.
 */
export function mapName(n: Name, root: (r: { feature: string; via?: string[] }) => { feature: string; via?: string[] } | undefined, op: (op: string) => string, memo: Map<Name, Name> = new Map()): Name {
  const done = memo.get(n);
  if (done) return done;
  const all = (names: Name[][]) => names.map((side) => side.map((x) => mapName(x, root, op, memo)));
  let out: Name;
  switch (n.t) {
    case "piece":
      out = { ...n, of: mapName(n.of, root, op, memo), op: op(n.op), ...(n.touches ? { touches: all(n.touches) } : {}) };
      break;
    case "beside":
      out = { ...n, of: mapName(n.of, root, op, memo), faces: all(n.faces) };
      break;
    case "edge":
      out = { ...n, sides: all(n.sides), ...(n.ends ? { ends: all(n.ends) } : {}) };
      break;
    default: {
      const mapped = root(n.via?.length ? { feature: n.feature, via: n.via } : { feature: n.feature });
      const base = mapped ? { ...n, feature: mapped.feature, ...(mapped.via?.length ? { via: mapped.via } : {}) } : n;
      if (mapped && !mapped.via?.length && "via" in base) delete (base as { via?: string[] }).via;
      out = base.t === "blend" ? { ...base, edge: base.edge.map((x) => mapName(x, root, op, memo)) } : base.t === "offset" ? { ...base, face: base.face.map((x) => mapName(x, root, op, memo)) } : base;
    }
  }
  memo.set(n, out);
  return out;
}

/** The feature that names a face, with the copies it went through, as one key: `extrude1`, `lid/extrude1`. */
export const rootKey = (n: { feature: string } & Via) => [...(n.via ?? []), n.feature].join("/");

/** `a` or `any(a, b)` for a set of names. */
const printSet = (names: readonly Name[]): string => (names.length === 1 ? print(names[0]!) : `any(${names.map((n) => print(n)).sort().join(", ")})`);

export type Vec = readonly [number, number, number];

export const printVec = (v: Vec) => `[${v.map((x) => +x.toFixed(3)).join(", ")}]`;

/** The canonical expression; `hint` is printed on the outermost piece only and is not part of the key. */
export function print(n: Name, hint?: Vec): string {
  switch (n.t) {
    case "side":
      return `${printRoot(n)}.side${printSegment(n.seg)}`;
    case "cap":
      return `${printRoot(n)}.${n.cap}`;
    case "blend":
      return `${printRoot(n)}.face(${printSet(n.edge)})`;
    case "corner":
      return `${printRoot(n)}.corner`;
    case "cut":
      return `${printRoot(n)}.cut`;
    case "offset":
      return `${printRoot(n)}.offset(${printSet(n.face)})`;
    case "edge": {
      const sides = n.sides.map(printSet).sort();
      return `edge(${sides.join(", ")})${n.n > 1 ? `.nth(${n.n})` : ""}`;
    }
    case "piece":
      return `${print(n.of)}.piece(${printFeature(n.op)}, ${n.k}${hint ? `, { near: ${printVec(hint)} }` : ""})`;
    case "beside":
      return `${print(n.of)}.beside(${n.faces.map(printSet).join(", ")})`;
    case "at":
      return `${printRoot(n)}.faceAt(${printVec(n.near)})`;
  }
}

const keys = new WeakMap<Name, string>();

/** Key of a name: its print without hint, with every feature through `ref`, so it doesn't depend on the printer. */
export function key(n: Name): string {
  const known = keys.get(n);
  if (known !== undefined) return known;
  const k = withFeaturePrinter(refForm, () => print(n));
  keys.set(n, k);
  return k;
}

/** Prints several names as one expression, factoring out a common last split: `any(a, b).piece(op, 1)`. */
export function printAll(names: readonly Name[], hint?: Vec): string {
  if (names.length === 1) return print(names[0]!, hint);
  const first = names[0]!;
  if (first.t === "piece" && names.every((n) => n.t === "piece" && n.op === first.op && n.k === first.k)) {
    const inner = printAll(names.map((n) => (n as Extract<Name, { t: "piece" }>).of));
    return `${inner}.piece(${printFeature(first.op)}, ${first.k}${hint ? `, { near: ${printVec(hint)} }` : ""})`;
  }
  return `any(${names.map((n) => print(n)).sort().join(", ")})`;
}

export const piece = (of: Name, op: string, k: number): Name => ({ t: "piece", of, op, k });

const plains = new WeakMap<Name, Name>();

/** A name without the faces its pieces touched or its edges end at, e.g. to write it in code. */
export function plain(n: Name): Name {
  const done = plains.get(n);
  if (done) return done;
  let out: Name;
  switch (n.t) {
    case "piece":
      out = { t: "piece", of: plain(n.of), op: n.op, k: n.k };
      break;
    case "beside":
      out = { t: "beside", of: plain(n.of), faces: n.faces.map((f) => f.map(plain)) };
      break;
    case "edge":
      out = { t: "edge", sides: n.sides.map((side) => side.map(plain)), n: n.n };
      break;
    case "blend":
      out = { ...n, edge: n.edge.map(plain) };
      break;
    case "offset":
      out = { ...n, face: n.face.map(plain) };
      break;
    default:
      out = n;
  }
  plains.set(n, out);
  return out;
}

/** A step from a name's base to the name: a split, or in a reference a `beside`. */
export type Level = { t: "piece"; op: string; k: number; touches?: Name[][] } | { t: "beside"; faces: Name[][] };

/** The base name and its steps, outermost last. */
export function chain(n: Name): { base: Name; levels: Level[] } {
  const levels: Level[] = [];
  while (n.t === "piece" || n.t === "beside") {
    levels.unshift(n.t === "piece" ? { t: "piece", op: n.op, k: n.k, ...(n.touches ? { touches: n.touches } : {}) } : { t: "beside", faces: n.faces });
    n = n.of;
  }
  return { base: n, levels };
}

/** Whether some name of `entity` matches some name of `ref`. */
const someMatch = (entity: readonly Name[], ref: readonly Name[]) => ref.some((r) => entity.some((e) => matchAt(e, r) >= 0));

/** Whether an entity of the base name `a` is named by the base name `b` of a reference. */
function sameBase(a: Name, b: Name): boolean {
  if (a.t === "edge" && b.t === "edge") {
    // Edges match when their adjacent faces do, also pieces of them, and when a merge added names to a face.
    if ((b.n !== 0 && a.n !== b.n) || a.sides.length !== b.sides.length) return false;
    const [a0, a1] = a.sides;
    const [b0, b1] = b.sides;
    if (!a1 || !b1) return someMatch(a0!, b0!);
    return (someMatch(a0!, b0!) && someMatch(a1, b1)) || (someMatch(a0!, b1) && someMatch(a1, b0!));
  }
  if (a.t === "blend" && b.t === "blend") return rootKey(a) === rootKey(b) && someMatch(a.edge, b.edge);
  if (a.t === "offset" && b.t === "offset") return rootKey(a) === rootKey(b) && someMatch(a.face, b.face);
  return key(a) === key(b);
}

/** Whether faces `touched` include, for each of `faces`, one that it names. */
const touchesAll = (touched: Name[][] | undefined, faces: Name[][]) => !!touched && faces.every((f) => touched.some((t) => someMatch(t, f)));

/**
 * How many of the steps of an entity's name `n` reference `ref` names, or -1 if it doesn't name
 * it: its base names the entity's, each of its splits is the entity's next one, and each `beside`
 * is the first further split at which the entity's piece touched its faces. An edge's ends count
 * as a step before its splits. Further splits of the entity don't matter: a name names all pieces
 * split from it later.
 */
export function matchAt(n: Name, ref: Name): number {
  const { base, levels } = chain(n);
  const { base: rb, levels: steps } = chain(ref);
  if (!sameBase(base, rb)) return -1;
  const lv: { op?: string; k?: number; touches?: Name[][] }[] = [...(base.t === "edge" && base.ends ? [{ touches: base.ends }] : []), ...levels.map((l) => (l.t === "piece" ? l : {}))];
  let p = 0;
  for (const s of steps) {
    if (s.t === "piece") {
      while (p < lv.length && lv[p]!.op === undefined) p++;
      const l = lv[p];
      if (!l || l.op !== s.op || (s.k !== 0 && l.k !== s.k)) return -1;
      p++;
    } else {
      let j = p;
      while (j < lv.length && !touchesAll(lv[j]!.touches, s.faces)) j++;
      if (j === lv.length) return -1;
      p = j + 1;
    }
  }
  return p;
}

/**
 * The key of the piece of entity name `n` that `ref` names: its base and the splits `ref` went
 * through (`matchAt`), so that two pieces a `beside` names tell apart.
 */
export function pieceKey(n: Name, ref: Name): string | undefined {
  const p = matchAt(n, ref);
  if (p < 0) return undefined;
  const { base, levels } = chain(n);
  const splits = levels.slice(0, (base.t === "edge" && base.ends ? Math.max(0, p - 1) : p));
  return [key(plain(base)), ...splits.map((l) => (l.t === "piece" ? `${l.op}#${l.k}` : ""))].join("/");
}

/** `n` equals `of` or descends from it through further splits. */
export const isDescendant = (n: Name, of: Name): boolean => matchAt(n, of) >= 0;

/** The features that own an entity of this name (research/12): the one that created it, or the copy it is in, and those that split it. */
export function owningFeatures(n: Name): string[] {
  const { base, levels } = chain(n);
  return [...("feature" in base ? [base.via?.[0] ?? base.feature] : []), ...levels.flatMap((l) => (l.t === "piece" ? [l.op] : []))];
}
