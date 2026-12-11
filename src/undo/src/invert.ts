import * as A from "@automerge/automerge";

/**
 * Selective inversion of Automerge changes at the level of their operations, in the
 * manner of Yjs's UndoManager: the inverse deletes the elements the changes inserted,
 * inserts copies of the elements they deleted and restores the map values they set.
 * Concurrent and later changes of other actors stay (research/16-undo-redo.md).
 */

export type Backend = ReturnType<typeof A.getBackend>;
type Heads = A.Heads;
type ObjId = string;
type OpId = string;
export type FullValue = NonNullable<ReturnType<Backend["getWithType"]>>;

/** What to do with a value that someone else set after the change being inverted. */
export type ConflictPolicy = "skip" | "force";

/** An operation as `getDecodedChangeByHash` returns it (the published `Op` type lacks `elemId` and `insert`). */
interface DecodedOp {
  action: string;
  obj: ObjId;
  key?: string;
  elemId?: OpId;
  insert?: boolean;
  value?: unknown;
  datatype?: string;
  pred: OpId[];
}

interface StepOp {
  id: OpId;
  op: DecodedOp;
  deps: Heads;
  /** Position of the op in the step, for ordering. */
  seq: number;
}

export interface InvertOptions {
  /** The heads before the running change. Never call `getHeads()` inside a change: it commits the pending ops as a change of their own, which the resulting document doesn't show. */
  heads: Heads;
  /**
   * Original op/object/element id → id of its copy. Inverses that restore a deleted element
   * or value create new ids; later inversions follow this map to find them. Updated in place.
   */
  redirect: Map<OpId, OpId>;
  conflict: ConflictPolicy;
  /** Paths whose operations are never inverted, e.g. comments. */
  ignore?: (path: A.Prop[]) => boolean;
  /** What the caller knows of the text characters the changes deleted, by deleting op id; it spares the historic queries that find it out. */
  known?: (op: OpId) => KnownDeletion | undefined;
}

/** A deleted text character: its value, and where it is in its text (`at`, comparable among one text's characters). */
export interface KnownDeletion {
  at: number;
  value: FullValue;
}

export interface InvertReport {
  applied: number;
  /** Values someone else changed since, by path; skipped under the "skip" policy, overwritten under "force". */
  conflicts: A.Prop[][];
  /** Operations whose target no longer exists, e.g. inside a deleted object. */
  unreachable: number;
  /** Operations not supported (rich-text marks). */
  unsupported: number;
}

/** Deleted characters of a text from which a fork answers where they were, rather than historic queries (bench.ts). */
const FORK_MIN = 16;

const OBJ_TYPES = new Set(["map", "list", "text", "table"]);
const MAKE_ACTIONS = new Set(["makeMap", "makeList", "makeText", "makeTable"]);

const isObject = (v: FullValue): boolean => OBJ_TYPES.has(v[0]);
/** The id of the op that wrote a value as returned by `getAll`: objects carry it as their id. */
const opIdOf = (v: readonly unknown[]): OpId => String(isObject(v as FullValue) ? v[1] : v[2]);

export const follow = (redirect: Map<OpId, OpId>, id: OpId): OpId => {
  let next = redirect.get(id);
  while (next !== undefined) {
    id = next;
    next = redirect.get(id);
  }
  return id;
};

const sameSet = (a: OpId[], b: OpId[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

/** Inverts the changes `hashes` (chronological, all by one actor) inside a running `A.change` whose backend is `b`. */
export function invertChanges(b: Backend, hashes: string[], opts: InvertOptions): InvertReport {
  const report: InvertReport = { applied: 0, conflicts: [], unreachable: 0, unsupported: 0 };
  const { redirect } = opts;
  const fw = (id: OpId) => follow(redirect, id);

  const ops: StepOp[] = [];
  for (const hash of hashes) {
    const change = b.getDecodedChangeByHash(hash);
    if (!change) continue;
    (change.ops as unknown as DecodedOp[]).forEach((op, i) =>
      ops.push({ id: `${change.startOp + i}@${change.actor}`, op, deps: change.deps, seq: ops.length }),
    );
  }

  const pathOf = (obj: ObjId, heads?: Heads): A.Prop[] | undefined => (obj === "_root" ? [] : b.objInfo(obj, heads).path);
  const reachable = (obj: ObjId) => pathOf(obj) !== undefined;

  // Inner ops of objects the step created vanish with the object's own inverse.
  const created = new Set(ops.filter((s) => MAKE_ACTIONS.has(s.op.action)).map((s) => s.id));
  const insertedByStep = new Set(ops.filter((s) => s.op.insert).map((s) => s.id));

  /** A map key or a list element whose value the step set or deleted: first and last op on it. */
  interface Slot {
    obj: ObjId;
    key?: string;
    elem?: OpId;
    first: StepOp;
    last: StepOp;
  }
  const slots = new Map<string, Slot>();
  const inserted = new Map<OpId, StepOp>();
  let deleted: StepOp[] = [];
  const incs = new Map<string, { obj: ObjId; key?: string; elem?: OpId; by: number }>();

  for (const s of ops) {
    const { op } = s;
    if (created.has(op.obj)) continue;
    if (opts.ignore) {
      const base = pathOf(op.obj, s.deps) ?? pathOf(op.obj);
      if (base && opts.ignore(op.key !== undefined ? [...base, op.key] : base)) continue;
    }
    // Rich-text marks are elements of the sequence (`markBegin`, `markEnd`).
    if (op.action.startsWith("mark")) {
      report.unsupported++;
      continue;
    }
    if (op.key !== undefined) {
      const id = `${op.obj}/${op.key}`;
      if (op.action === "inc") {
        const inc = incs.get(id) ?? { obj: op.obj, key: op.key, by: 0 };
        inc.by += Number(op.value);
        incs.set(id, inc);
        continue;
      }
      const slot = slots.get(id);
      if (slot) slot.last = s;
      else slots.set(id, { obj: op.obj, key: op.key, first: s, last: s });
    } else if (op.insert) {
      inserted.set(s.id, s);
    } else if (op.action === "del") {
      if (insertedByStep.has(op.elemId!)) inserted.delete(op.elemId!);
      else deleted.push(s);
    } else if (op.action === "inc") {
      const id = `${op.obj}/${op.elemId}`;
      const inc = incs.get(id) ?? { obj: op.obj, elem: op.elemId!, by: 0 };
      inc.by += Number(op.value);
      incs.set(id, inc);
    } else {
      const id = `${op.obj}/${op.elemId}`;
      const slot = slots.get(id);
      if (slot) slot.last = s;
      else slots.set(id, { obj: op.obj, elem: op.elemId!, first: s, last: s });
    }
  }

  // An element the step deleted and then restored as a copy (an undo and its redo within one run) is unchanged.
  const unchanged = new Set<StepOp>();
  for (let i = deleted.length - 1; i >= 0; i--) {
    for (let id: OpId | undefined = deleted[i]!.op.elemId; id !== undefined; id = redirect.get(id)) {
      if (inserted.delete(id)) {
        unchanged.add(deleted[i]!);
        break;
      }
    }
  }
  if (unchanged.size) deleted = deleted.filter((s) => !unchanged.has(s));

  const texts = new Map<ObjId, boolean>();
  const isText = (obj: ObjId, heads?: Heads): boolean => {
    if (heads) return b.objInfo(obj, heads).type === "text";
    let text = texts.get(obj);
    if (text === undefined) texts.set(obj, (text = b.objInfo(obj).type === "text"));
    return text;
  };

  /**
   * Where a (possibly deleted) text character is or was. Automerge 3.4.1 throws "cursor … is invalid"
   * at historic heads for a tombstone without visible successor once the document has changed since;
   * such a tombstone resolves to the end.
   */
  const positionAt = (obj: ObjId, elem: OpId, heads: Heads): number => {
    try {
      return b.getCursorPosition(obj, elem, heads);
    } catch (e) {
      if (b.objInfo(obj, heads).path === undefined && obj !== "_root") throw e;
      return b.length(obj, heads);
    }
  };

  // A query at historic heads scans the object's operations, about a hundred times slower than one of the
  // current state, and a deleted text character takes several. What `opts.known` doesn't tell of them,
  // a fork at the heads before the step's first deletion of a text answers for all its characters at
  // once, where it is worth its cost (it copies the history up to there): where each was and what it was.
  // Characters it doesn't show, e.g. inserted by someone else later, take the historic queries. Forking
  // commits pending operations, so it happens before this transaction writes any.
  const known = new Map<StepOp, KnownDeletion>();
  const forked = new Map<StepOp, KnownDeletion>();
  for (const s of deleted) {
    const k = opts.known?.(s.id);
    if (k) known.set(s, k);
  }
  if (b.pendingOps() === 0) {
    const byText = new Map<ObjId, StepOp[]>();
    for (const s of deleted) if (isText(s.op.obj)) byText.set(s.op.obj, byText.get(s.op.obj) ?? []).get(s.op.obj)!.push(s);
    for (const [obj, ds] of byText) {
      if (ds.filter((s) => !known.has(s)).length < FORK_MIN) continue;
      const fork = b.fork(undefined, ds.reduce((x, y) => (y.seq < x.seq ? y : x)).deps);
      try {
        let length: number;
        try {
          length = fork.length(obj);
        } catch {
          continue;
        }
        for (const s of ds) {
          let at: number;
          try {
            at = fork.getCursorPosition(obj, s.op.elemId!);
          } catch {
            continue;
          }
          const value = at < length && fork.getCursor(obj, at) === s.op.elemId ? fork.getWithType(obj, at) : null;
          if (value) forked.set(s, { at, value });
        }
      } finally {
        fork.free();
      }
    }
  }

  /** `tombstone` of lists and at historic heads, computed once per deletion and heads. */
  const tombstones = new Map<string, number>();
  /** The values before the step of the elements it set, as `slots` has them before `reinsert` takes them out. */
  const overwrittenFrom = new Map([...slots].map(([id, slot]) => [id, slot.first.op.pred]));

  // Automerge 3.4.1 has cursors only for text. List elements are found by the ids of the ops that
  // wrote their values (an element's insert op, unless it was overwritten), and positions are
  // carried from one state to another through the patches between them.
  const scan = (obj: ObjId, ids: OpId[], heads?: Heads): number | undefined => {
    const n = b.length(obj, heads);
    for (let i = 0; i < n; i++) if (b.getAll(obj, i, heads).some((v) => ids.includes(opIdOf(v)))) return i;
    return undefined;
  };
  // A diff inside a change commits the pending operations as a change of their own, which would split the
  // inversion; a copy of the document, which is cheap, diffs instead.
  let differ: Backend | undefined;
  const carry = (obj: ObjId, index: number, from: Heads, to: Heads): number => {
    for (const p of (differ ??= b.clone()).diffPath(obj, from, to)) {
      const at = p.path.at(-1);
      if (typeof at !== "number") continue;
      if (p.action === "insert" && at <= index) index += p.values.length;
      else if (p.action === "del" && at < index) index -= Math.min(p.length ?? 1, index - at);
    }
    return index;
  };
  /** Where an element deleted by `s` was, at `heads` (default: now; ignores this transaction's inserts). */
  const tombstone = (obj: ObjId, s: StepOp, heads?: Heads): number => {
    if (isText(obj) && !heads) return b.getCursorPosition(obj, s.op.elemId!);
    const key = `${s.id} ${heads ? heads.join() : ""}`;
    let at = tombstones.get(key);
    if (at === undefined) {
      if (isText(obj)) at = positionAt(obj, s.op.elemId!, heads!);
      else {
        // The values it had: the deleted ones, or, if the same change wrote them, the ones before.
        const overwritten = overwrittenFrom.get(`${obj}/${s.op.elemId}`) ?? [];
        const i = scan(obj, [...s.op.pred, ...overwritten, s.op.elemId!], s.deps) ?? 0;
        at = carry(obj, i, s.deps, heads ?? opts.heads);
      }
      tombstones.set(key, at);
    }
    return at;
  };

  const elemAt = (obj: ObjId, i: number, heads?: Heads): OpId =>
    isText(obj, heads) ? b.getCursor(obj, i, heads) : opIdOf(b.getAll(obj, i, heads).at(-1)!);
  /** Where an element was visible at `heads`, if it was. */
  const visibleAt = (obj: ObjId, elem: OpId, heads: Heads): number | undefined => {
    if (!isText(obj, heads)) return scan(obj, [elem], heads);
    const pos = positionAt(obj, elem, heads);
    return pos < b.length(obj, heads) && b.getCursor(obj, pos, heads) === elem ? pos : undefined;
  };
  /** Copy → the ids it stands for (an element and the ops that overwrote it; each possibly a copy). */
  const copiedFrom = new Map<OpId, OpId[]>();
  for (const [from, to] of redirect) copiedFrom.set(to, [...(copiedFrom.get(to) ?? []), from]);
  /** Where any original of a copy was visible at `heads`. */
  const originalAt = (obj: ObjId, copy: OpId, heads: Heads): number | undefined => {
    const seen = new Set<OpId>();
    for (let queue = [...(copiedFrom.get(copy) ?? [])]; queue.length; ) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const at = visibleAt(obj, id, heads);
      if (at !== undefined) return at;
      queue.push(...(copiedFrom.get(id) ?? []));
    }
    return undefined;
  };

  /** Index of a visible element, or undefined if it is deleted. */
  const indexOf = (obj: ObjId, elem: OpId): number | undefined => {
    if (!isText(obj)) return scan(obj, [elem]);
    let pos: number;
    try {
      pos = b.getCursorPosition(obj, elem);
    } catch {
      return undefined;
    }
    if (pos >= b.length(obj)) return undefined;
    return b.getCursor(obj, pos) === elem ? pos : undefined;
  };

  // Copies a value of the historic state at `heads` into `dst`, recording id redirects.
  const copyChildren = (src: ObjId, dst: ObjId, heads: Heads) => {
    const type = b.objInfo(src, heads).type;
    if (type === "text") {
      const text = b.text(src, heads);
      b.splice(dst, 0, 0, text);
      for (let i = 0; i < text.length; i++) redirect.set(b.getCursor(src, i, heads), b.getCursor(dst, i));
    } else if (type === "list") {
      const n = b.length(src, heads);
      for (let i = 0; i < n; i++) {
        const v = b.getWithType(src, i, heads);
        if (v) redirect.set(opIdOf(b.getAll(src, i, heads).at(-1)!), writeValue(dst, i, v, heads, true));
      }
    } else {
      for (const key of b.keys(src, heads)) {
        const v = b.getWithType(src, key, heads);
        if (v) redirect.set(opIdOf(b.getAll(src, key, heads).at(-1)!), writeValue(dst, key, v, heads, false));
      }
    }
  };
  /** Writes a copy of `v`; returns the new op id (for inserts: the new element id). */
  const writeValue = (dst: ObjId, prop: A.Prop, v: FullValue, heads: Heads, insert: boolean): OpId => {
    if (isObject(v)) {
      const empty = v[0] === "text" ? "" : v[0] === "list" ? [] : {};
      const obj = insert ? b.insertObject(dst, prop as number, empty) : b.putObject(dst, prop, empty);
      redirect.set(String(v[1]), obj);
      copyChildren(String(v[1]), obj, heads);
      return obj;
    }
    const datatype = v[0] as Parameters<Backend["put"]>[3];
    if (insert) {
      b.insert(dst, prop as number, v[1] as A.ScalarValue, datatype);
      return opIdOf(b.getAll(dst, prop).at(-1)!);
    }
    b.put(dst, prop, v[1] as A.ScalarValue, datatype);
    return opIdOf(b.getAll(dst, prop).at(-1)!);
  };

  // 1. Insert copies of deleted elements, per object in document order, so that a run of them keeps its order.
  const reinsert = (obj: ObjId, dels: StepOp[]): boolean => {
    const cur = fw(obj);
    if (!reachable(cur)) return false;
    // At the later deletion's deps, the earlier-deleted element is a tombstone that resolves
    // to the index of the next visible element: it precedes the other iff that index is ≤ the other's.
    dels.sort((x, y) => {
      // Positions from `known` and from a fork are comparable only among themselves.
      for (const k of [known, forked]) {
        const [kx, ky] = [k.get(x), k.get(y)];
        if (kx && ky) return kx.at - ky.at;
      }
      const [early, late] = x.seq <= y.seq ? [x, y] : [y, x];
      if (early.deps === late.deps) return tombstone(obj, x, x.deps) - tombstone(obj, y, y.deps);
      const earlyFirst = tombstone(obj, early, late.deps) <= tombstone(obj, late, late.deps);
      return early === x ? (earlyFirst ? -1 : 1) : earlyFirst ? 1 : -1;
    });
    const text = isText(cur);
    // Where each deleted character is now (`tombstone`) costs a scan of the text's operations, so in document
    // order, where that position never decreases, it is asked only where it may change: between two
    // characters at the same position, all are there. Each copy inserted then moves the rest by its
    // length (in UTF-16 code units, as positions count: an emoji is one character of two).
    const gaps = new Map<StepOp, number>();
    if (text && cur === obj && dels.length) {
      const at = (i: number) => gaps.get(dels[i]!) ?? gaps.set(dels[i]!, tombstone(obj, dels[i]!)).get(dels[i]!)!;
      const fill = (i: number, j: number) => {
        if (j - i < 2) return;
        if (at(i) === at(j)) for (let k = i + 1; k < j; k++) gaps.set(dels[k]!, at(i));
        else {
          const mid = (i + j) >> 1;
          at(mid);
          fill(i, mid);
          fill(mid, j);
        }
      };
      at(0);
      at(dels.length - 1);
      fill(0, dels.length - 1);
    }
    // A character still visible (someone else wrote it since) is where its position says. Only the last
    // of characters at one position can be: one visible would put those after it further on.
    const visible = new Set<StepOp>();
    dels.forEach((s, k) => {
      const gap = gaps.get(s);
      if (gap === undefined || (k + 1 < dels.length && gaps.get(dels[k + 1]!) === gap)) return;
      if (gap < b.length(cur) && b.getCursor(cur, gap) === s.op.elemId) visible.add(s);
    });
    // Copies of adjacent characters are inserted with one splice, which makes the same operations as one
    // splice each: each character goes after the one before, and their ids count up.
    let batch: { pos: number; text: string; elems: OpId[]; lengths: number[] } | undefined;
    const flush = () => {
      if (!batch) return;
      const { pos, text: chars, elems, lengths } = batch;
      batch = undefined;
      b.splice(cur, pos, 0, chars);
      const first = b.getCursor(cur, pos);
      const at = first.indexOf("@");
      const ids = elems.map((_, i) => `${Number(first.slice(0, at)) + i}${first.slice(at)}`);
      if (b.getCursor(cur, pos + chars.length - lengths.at(-1)!) !== ids.at(-1)) {
        for (let i = 0, offset = 0; i < elems.length; offset += lengths[i++]!) ids[i] = b.getCursor(cur, pos + offset);
      }
      elems.forEach((elem, i) => redirect.set(elem, ids[i]!));
    };
    let inserts = 0;
    let shift = 0;
    for (const s of dels) {
      const elem = fw(s.op.elemId!);
      const gap = gaps.get(s);
      if (gap !== undefined && elem === s.op.elemId) {
        if (visible.has(s)) continue;
      } else {
        flush();
        if (indexOf(cur, elem) !== undefined) continue;
      }
      // An element the step overwrote before deleting it comes back with its value from before the step.
      const overwritten = slots.get(`${obj}/${s.op.elemId}`);
      slots.delete(`${obj}/${s.op.elemId}`);
      const old = overwritten
        ? b.getWithType(obj, scan(obj, overwritten.first.op.pred, overwritten.first.deps) ?? 0, overwritten.first.deps)
        : (known.get(s)?.value ?? forked.get(s)?.value ?? b.getWithType(obj, tombstone(obj, s, s.deps), s.deps));
      if (!old) continue;
      let pos: number;
      if (cur === obj) {
        if (text) {
          pos = gaps.get(s)! + shift;
          shift += String(old[1]).length;
        } else pos = Math.min(tombstone(obj, s) + inserts++, b.length(cur));
      } else {
        // The object was copied after the deletion: insert after the nearest earlier element that has a copy.
        pos = 0;
        for (let j = tombstone(obj, s, s.deps) - 1; j >= 0; j--) {
          const at = indexOf(cur, fw(elemAt(obj, j, s.deps)));
          if (at !== undefined) {
            pos = at + 1;
            break;
          }
        }
      }
      // Index-based inserts go right after the preceding visible element, so an earlier copy can
      // precede tombstones its original followed: step back over copies whose originals came after.
      // Not over the copy inserted just before, which has no original yet.
      const next = batch && pos === batch.pos + batch.text.length;
      if (cur === obj && !next) {
        flush();
        while (pos > 0) {
          const was = originalAt(obj, elemAt(cur, pos - 1), s.deps);
          if (was === undefined || was <= tombstone(obj, s, s.deps)) break;
          pos--;
        }
      }
      if (text) {
        const value = String(old[1]);
        if (batch && next) {
          batch.text += value;
          batch.elems.push(elem);
          batch.lengths.push(value.length);
        } else batch = { pos, text: value, elems: [elem], lengths: [value.length] };
      } else {
        const id = writeValue(cur, pos, old, s.deps, true);
        redirect.set(elem, id);
        // Overwrites of the element are found by their value ops.
        for (const v of s.op.pred) if (fw(v) !== id) redirect.set(fw(v), id);
      }
      report.applied++;
    }
    flush();
    return true;
  };

  // 2. Restore the values the step set or deleted, unless someone else changed them since.
  const restore = (slot: Slot): boolean => {
    // An element the step inserted goes anyway.
    if (slot.elem !== undefined && inserted.has(slot.elem)) return true;
    const cur = fw(slot.obj);
    if (!reachable(cur)) return false;
    let prop: A.Prop;
    let before: FullValue | null;
    let beforeId: OpId | undefined;
    if (slot.key !== undefined) {
      prop = slot.key;
      before = b.getWithType(slot.obj, slot.key, slot.first.deps);
      const all = b.getAll(slot.obj, slot.key, slot.first.deps);
      beforeId = all.length ? opIdOf(all.at(-1)!) : undefined;
    } else {
      const pos = indexOf(cur, fw(slot.last.id));
      if (pos === undefined) {
        report.conflicts.push([...(pathOf(cur) ?? []), slot.elem!]);
        return true;
      }
      prop = pos;
      const oldPos = scan(slot.obj, slot.first.op.pred, slot.first.deps);
      before = oldPos === undefined ? null : b.getWithType(slot.obj, oldPos, slot.first.deps);
      beforeId = slot.first.op.pred.at(-1);
    }
    const expected = slot.last.op.action === "del" ? [] : [fw(slot.last.id)];
    const current = b.getAll(cur, prop).map(opIdOf);
    if (!sameSet(current, expected)) {
      report.conflicts.push([...(pathOf(cur) ?? []), prop]);
      if (opts.conflict === "skip") return true;
    }
    if (before) {
      const from = beforeId === undefined ? undefined : fw(beforeId);
      const id = writeValue(cur, prop, before, slot.first.deps, false);
      if (from !== undefined && from !== id) redirect.set(from, id);
    } else if (current.length) {
      b.delete(cur, prop);
    }
    report.applied++;
    return true;
  };

  // A copy restored by one of them can make the target of another reachable again, so repeat while that happens.
  let dels = new Map<ObjId, StepOp[]>();
  for (const s of deleted) dels.set(s.op.obj, dels.get(s.op.obj) ?? []).get(s.op.obj)!.push(s);
  // Newest first, so that a restored object exists before the values inside it are restored.
  let pending = [...slots.values()].sort((x, y) => y.last.seq - x.last.seq);
  for (let progress = true; progress && (dels.size || pending.length); ) {
    const before = dels.size + pending.length;
    dels = new Map([...dels].filter(([obj, ds]) => !reinsert(obj, ds)));
    pending = pending.filter((slot) => slots.has(`${slot.obj}/${slot.key ?? slot.elem}`) && !restore(slot));
    progress = dels.size + pending.length < before;
  }
  for (const ds of dels.values()) report.unreachable += ds.length;
  report.unreachable += pending.length;


  for (const inc of incs.values()) {
    const cur = fw(inc.obj);
    const prop = inc.key ?? (reachable(cur) ? indexOf(cur, fw(inc.elem!)) : undefined);
    if (prop === undefined || !reachable(cur) || b.getWithType(cur, prop)?.[0] !== "counter") {
      report.unreachable++;
      continue;
    }
    b.increment(cur, prop, -inc.by);
    report.applied++;
  }

  // 3. Delete the elements the step inserted, if they are still there: adjacent ones as one splice, so
  // that they make one patch rather than one per element (a CodeMirror transaction each, for instance).
  const doomed = new Map<ObjId, Set<number>>();
  let previous: { cur: ObjId; pos: number } | undefined;
  // Nothing is deleted until all are found, so what is reachable stays so.
  const reachables = new Map<ObjId, boolean>();
  for (const s of inserted.values()) {
    const cur = fw(s.op.obj);
    if (!(reachables.get(cur) ?? reachables.set(cur, reachable(cur)).get(cur))) continue;
    // Typed or pasted characters follow each other: one is first looked for right after the one before.
    const guess = previous?.cur === cur && isText(cur) ? previous.pos + 1 : undefined;
    // A list element the step overwrote is found by its last value.
    const last = slots.get(`${s.op.obj}/${s.id}`)?.last.id;
    const pos =
      (guess !== undefined && guess < b.length(cur) && b.getCursor(cur, guess) === fw(s.id) ? guess : undefined) ??
      indexOf(cur, fw(s.id)) ??
      (last === undefined || isText(cur) ? undefined : scan(cur, [fw(last)]));
    previous = pos === undefined ? undefined : { cur, pos };
    if (pos === undefined) continue;
    doomed.set(cur, (doomed.get(cur) ?? new Set()).add(pos));
  }
  for (const [cur, positions] of doomed) {
    const sorted = [...positions].sort((x, y) => y - x);
    for (let i = 0; i < sorted.length; ) {
      let j = i + 1;
      while (j < sorted.length && sorted[j] === sorted[j - 1]! - 1) j++;
      b.splice(cur, sorted[j - 1]!, j - i);
      report.applied += j - i;
      i = j;
    }
  }

  differ?.free();
  return report;
}
