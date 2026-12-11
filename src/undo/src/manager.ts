import * as A from "@automerge/automerge";
import { invertChanges, type ConflictPolicy, type FullValue, type InvertReport, type KnownDeletion } from "./invert.ts";

/** A value with sorted keys: a document's keys come in the order of the patches that made them. */
const sorted = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sorted)
    : v && typeof v === "object" && !(v instanceof Date) && !(v instanceof Uint8Array)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)]))
      : v;

/** The part of automerge-repo's `DocHandle` the manager uses. */
export interface UndoableHandle<T> {
  doc(): A.Doc<T>;
  change(fn: A.ChangeFn<T>): void;
  on(event: "change", fn: (payload: { scopeReplaced?: boolean }) => void): unknown;
  off(event: "change", fn: (payload: { scopeReplaced?: boolean }) => void): unknown;
}

export interface UndoOptions {
  /** Local changes less than this apart form one step, unless `checkpoint()` was called in between. */
  groupDelayMs?: number;
  /** Text edits join a step only next to its last edit, as in CodeMirror's history (default true). */
  adjacentOnly?: boolean;
  conflict?: ConflictPolicy;
  /** Paths that are not undoable; changes only to them neither form steps nor end an undo run. */
  ignore?: (path: A.Prop[]) => boolean;
  /** How long after a change the copy of the document that this tab's deletions are looked up in is renewed at the latest (default 250); 0 renews it after every change. */
  snapshotDelayMs?: number;
  now?: () => number;
}

type Backend = ReturnType<typeof A.getBackend>;
type DecodedChange = NonNullable<ReturnType<Backend["getDecodedChangeByHash"]>>;
/** An operation as `getDecodedChangeByHash` returns it (the published `Op` type lacks `elemId`). */
type DecodedOp = { action: string; obj: string; key?: string; elemId?: string };

/** One undo step: local changes, oldest first. */
interface Step {
  changes: string[];
  at: number;
  /** The text ranges the last change touched, after it, by sequence path. */
  touched?: Map<string, [number, number][]>;
}

/** The ranges of sequences a change's patches touch, before it (`before`) or after it. */
function ranges(patches: A.Patch[], before: boolean): Map<string, [number, number][]> {
  const out = new Map<string, [number, number][]>();
  for (const p of patches) {
    const at = p.path.at(-1);
    if (typeof at !== "number") continue;
    const size = p.action === "splice" ? p.value.length : p.action === "insert" ? p.values.length : p.action === "del" ? (p.length ?? 1) : 0;
    const inserted = p.action === "splice" || p.action === "insert";
    const key = JSON.stringify(p.path.slice(0, -1));
    out.set(key, [...(out.get(key) ?? []), [at, at + (inserted === !before ? size : 0)]]);
  }
  return out;
}

/** Ranges of sequences moved through a change's patches, as text around them is inserted and deleted. */
function mapped(touched: Map<string, [number, number][]>, patches: A.Patch[]): Map<string, [number, number][]> {
  const out = new Map([...touched].map(([key, rs]) => [key, rs.map(([f, t]) => [f, t] as [number, number])]));
  for (const p of patches) {
    const at = p.path.at(-1);
    if (typeof at !== "number") continue;
    const rs = out.get(JSON.stringify(p.path.slice(0, -1)));
    if (!rs) continue;
    const inserted = p.action === "splice" ? p.value.length : p.action === "insert" ? p.values.length : 0;
    const deleted = p.action === "del" ? (p.length ?? 1) : 0;
    const move = (x: number) => (x >= at ? x + inserted : x) - (x > at ? Math.min(deleted, x - at) : 0);
    for (const r of rs) [r[0], r[1]] = [move(r[0]), move(r[1])];
  }
  return out;
}

const touching = (a: Map<string, [number, number][]>, b: Map<string, [number, number][]>) =>
  [...b].some(([key, rs]) => a.get(key)?.some(([f, t]) => rs.some(([f2, t2]) => f <= t2 && f2 <= t)));

/** Consecutive undo/redo presses; they become one step when the user changes the document again. */
interface Run {
  /** Steps from `pointer` to `start` are undone. */
  start: number;
  pointer: number;
  changes: string[];
  /** The changes that undid each step, innermost last, for redo. */
  inverses: string[][];
}

/**
 * Per-tab, per-document undo over an Automerge handle: undoes only this tab's changes
 * (those of the document's actor), as new changes. Undo runs are steps themselves, so
 * nothing is ever lost from the history (research/16-undo-redo.md).
 */
export class UndoManager<T> {
  readonly #handle: UndoableHandle<T>;
  readonly #opts: Required<Omit<UndoOptions, "ignore">> & Pick<UndoOptions, "ignore">;
  #stack: Step[] = [];
  #run: Run | undefined;
  #heads: A.Heads;
  #actor: string;
  #closed = true;
  #amend = false;
  #applying: string[] | undefined;
  readonly #redirect = new Map<string, string>();
  readonly #listeners = new Set<() => void>();
  readonly #applied = new Set<(patches: A.Patch[], kind: "undo" | "redo") => void>();
  /**
   * Inverting a deletion needs the deleted characters' values and order, which only the history has:
   * Automerge answers at historic heads by scanning the object's operations, which in a long history
   * takes milliseconds per character. So they are looked up when a local change is recorded, in a
   * copy of the document from shortly before (`#snapshot`), where they are still there. A copy is
   * cheap, unlike a fork at historic heads, but still costs the document's size, so it is renewed at
   * most every `snapshotDelayMs`; characters inserted since its last renewal are not found there and
   * left to the inversion's own queries.
   */
  #snapshot: Backend | undefined;
  #renewal: ReturnType<typeof setTimeout> | undefined;
  /** Text characters local changes deleted, by deleting op id. */
  readonly #deletions = new Map<string, { obj: string; elem: string; value: FullValue }>();
  /** Per text, the characters of `#deletions` in document order. */
  readonly #order = new Map<string, string[]>();
  lastReport: InvertReport | undefined;

  constructor(handle: UndoableHandle<T>, opts: UndoOptions = {}) {
    this.#handle = handle;
    this.#opts = { groupDelayMs: 500, adjacentOnly: true, conflict: "skip", snapshotDelayMs: 250, now: Date.now, ...opts };
    const doc = handle.doc();
    this.#heads = A.getHeads(doc);
    this.#actor = A.getActorId(doc);
    this.#renew();
    handle.on("change", this.#onChange);
  }

  destroy() {
    this.#handle.off("change", this.#onChange);
    this.#listeners.clear();
    this.#applied.clear();
    clearTimeout(this.#renewal);
    this.#renewal = undefined;
    this.#snapshot?.free();
    this.#snapshot = undefined;
  }

  /** Called whenever canUndo/canRedo may have changed. */
  subscribe(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  /** Called after an undo or redo with its patches, e.g. to move the selection to what changed (as Loro's `onPop`). */
  onApplied(fn: (patches: A.Patch[], kind: "undo" | "redo") => void): () => void {
    this.#applied.add(fn);
    return () => this.#applied.delete(fn);
  }

  /** Ends the current step: the next local change starts a new one. */
  checkpoint() {
    this.#closed = true;
  }

  /** The next local change joins the last step, however late it comes and wherever it edits, e.g. what an edit causes once it is processed. */
  amend() {
    this.#amend = true;
  }

  canUndo(): boolean {
    return (this.#run?.pointer ?? this.#stack.length) > 0;
  }

  canRedo(): boolean {
    return this.#run !== undefined && this.#run.pointer < this.#run.start;
  }

  /** Steps as lists of change hashes, oldest first; for tests and inspection. */
  get steps(): readonly (readonly string[])[] {
    return this.#stack.map((s) => s.changes);
  }

  undo(): boolean {
    this.#run ??= { start: this.#stack.length, pointer: this.#stack.length, changes: [], inverses: [] };
    const run = this.#run;
    if (run.pointer === 0) return false;
    // A step without net effect (e.g. typing and deleting a character) is skipped, so that every press changes something.
    const start = A.getHeads(this.#handle.doc());
    let effect: boolean;
    do {
      run.pointer--;
      const heads = A.getHeads(this.#handle.doc());
      const inverse = this.#apply(this.#stack[run.pointer]!.changes);
      run.changes.push(...inverse);
      run.inverses.push(inverse);
      effect = this.#changed(heads);
    } while (!effect && run.pointer > 0);
    this.#emit();
    this.#emitApplied(start, "undo");
    return true;
  }

  redo(): boolean {
    const run = this.#run;
    if (!run || run.pointer === run.start) return false;
    const start = A.getHeads(this.#handle.doc());
    let effect: boolean;
    do {
      const heads = A.getHeads(this.#handle.doc());
      const inverse = run.inverses.pop()!;
      if (inverse.length) run.changes.push(...this.#apply(inverse));
      run.pointer++;
      effect = this.#changed(heads);
    } while (!effect && run.pointer < run.start);
    this.#emit();
    this.#emitApplied(start, "redo");
    return true;
  }

  /**
   * Whether the document looks different than at `heads`. Not just whether the diff is empty: writing
   * an equal value, or a copy of a deleted object, has patches, though nothing visible changes.
   */
  #changed(heads: A.Heads): boolean {
    const doc = this.#handle.doc();
    const before = A.view(doc, heads);
    const at = (d: unknown, path: A.Prop[]) => JSON.stringify(sorted(path.reduce<any>((v, p) => v?.[p], d)));
    return A.diff(doc, heads, A.getHeads(doc)).some((p) => {
      const path = typeof p.path.at(-1) === "number" ? p.path.slice(0, -1) : p.path;
      return at(before, path) !== at(doc, path);
    });
  }

  #apply(changes: string[]): string[] {
    this.#applying = [];
    try {
      const heads = A.getHeads(this.#handle.doc());
      // Each text's order as ranks, made once per text that the inversion asks about.
      const ranks = new Map<string, Map<string, number>>();
      const known = (op: string): KnownDeletion | undefined => {
        const d = this.#deletions.get(op);
        if (!d) return undefined;
        let rank = ranks.get(d.obj);
        if (!rank) ranks.set(d.obj, (rank = new Map(this.#order.get(d.obj)!.map((elem, i) => [elem, i]))));
        return { at: rank.get(d.elem)!, value: d.value };
      };
      this.#handle.change((d) => {
        this.lastReport = invertChanges(A.getBackend(d as A.Doc<unknown>), changes, {
          heads,
          redirect: this.#redirect,
          conflict: this.#opts.conflict,
          known,
          ...(this.#opts.ignore ? { ignore: this.#opts.ignore } : {}),
        });
      });
      this.#sync();
      return this.#applying;
    } finally {
      this.#applying = undefined;
    }
  }

  #endRun() {
    const run = this.#run;
    if (!run) return;
    this.#run = undefined;
    // A run that ends where it started has no net effect.
    if (run.pointer < run.start && run.changes.length) this.#stack.push({ changes: run.changes, at: this.#opts.now() });
    this.#closed = true;
  }

  #onChange = (payload: { scopeReplaced?: boolean }) => {
    if (payload?.scopeReplaced) {
      this.#stack = [];
      this.#run = undefined;
      this.#redirect.clear();
      this.#deletions.clear();
      this.#order.clear();
      const doc = this.#handle.doc();
      this.#heads = A.getHeads(doc);
      this.#actor = A.getActorId(doc);
      this.#renew();
      this.#emit();
      return;
    }
    this.#sync();
  };

  /** Records local changes since the last call. */
  #sync() {
    const doc = this.#handle.doc();
    const since = A.getChangesMetaSince(doc, this.#heads);
    this.#heads = A.getHeads(doc);
    if (!since.length) return;
    const b = A.getBackend(doc);
    const local = since.filter((c) => c.actor === this.#actor).map((c) => b.getDecodedChangeByHash(c.hash)!);
    for (const change of local) this.#track(change);
    this.#scheduleRenewal();
    if (!local.length) return;
    if (this.#applying) {
      this.#applying.push(...local.map((c) => c.hash));
      return;
    }
    const now = this.#opts.now();
    const amend = this.#amend;
    this.#amend = false;
    for (const change of local) {
      const { hash } = change;
      if (this.#ignoredOnly(change)) continue;
      // An amendment after an undo run joins nothing: the run becomes a step of its own.
      const amends = amend && !this.#run;
      this.#endRun();
      const last = this.#stack.at(-1);
      const patches = this.#opts.adjacentOnly ? A.diff(doc, change.deps, [hash]) : [];
      const before = ranges(patches, true);
      const joins = last && (amends || (!this.#closed && now - last.at < this.#opts.groupDelayMs && (!before.size || !last.touched?.size || touching(last.touched, before))));
      if (joins) {
        last.changes.push(hash);
        last.at = now;
        // An amendment isn't where the user edits: the next edit joins the step next to the step's own edits, which it moves.
        last.touched = amends && last.touched ? mapped(last.touched, patches) : ranges(patches, false);
      } else {
        this.#stack.push({ changes: [hash], at: now, touched: ranges(patches, false) });
      }
      this.#closed = false;
    }
    this.#emit();
  }

  #ignoredOnly(change: DecodedChange): boolean {
    const { ignore } = this.#opts;
    if (!ignore) return false;
    const b = A.getBackend(this.#handle.doc());
    return change.ops.every((op) => {
      const path = op.obj === "_root" ? [] : (b.objInfo(op.obj).path ?? b.objInfo(op.obj, change.deps).path);
      return path !== undefined && ignore("key" in op && op.key !== undefined ? [...path, op.key] : path);
    });
  }

  /** Looks up in `#snapshot` the text characters a local change deleted (see there). */
  #track(change: DecodedChange) {
    const snap = this.#snapshot;
    if (!snap) return;
    // Where a character is (`getCursorPosition`) costs a scan of the text's operations, the character at
    // a position (`getCursor`) doesn't: a splice deletes characters that follow each other, so each
    // one is first looked for right after the one before.
    const found = new Map<string, { op: string; elem: string; at: number; value: FullValue }[]>();
    let previous: { obj: string; next: number } | undefined;
    /** Each object's length in the snapshot if it is a text there. */
    const texts = new Map<string, number | undefined>();
    const lengthOf = (obj: string) => {
      if (!texts.has(obj)) {
        try {
          texts.set(obj, snap.objInfo(obj).type === "text" ? snap.length(obj) : undefined);
        } catch {
          // Not in the snapshot, e.g. created since.
          texts.set(obj, undefined);
        }
      }
      return texts.get(obj);
    };
    (change.ops as unknown as DecodedOp[]).forEach((op, i) => {
      const elem = op.elemId;
      if (op.action !== "del" || op.key !== undefined || elem === undefined) return;
      const length = lengthOf(op.obj);
      if (length === undefined) return;
      try {
        const guess = previous?.obj === op.obj ? previous.next : undefined;
        let at: number;
        if (guess !== undefined && guess < length && snap.getCursor(op.obj, guess) === elem) at = guess;
        else {
          at = snap.getCursorPosition(op.obj, elem);
          if (at >= length || snap.getCursor(op.obj, at) !== elem) return;
        }
        const value = snap.getWithType(op.obj, at);
        if (!value) return;
        let chars = found.get(op.obj);
        if (!chars) found.set(op.obj, (chars = []));
        chars.push({ op: `${change.startOp + i}@${change.actor}`, elem, at, value });
        // Positions count UTF-16 code units: an emoji is one character of two.
        previous = { obj: op.obj, next: at + String(value[1]).length };
      } catch {
        // Not in the snapshot, e.g. inserted since.
      }
    });
    for (const [obj, chars] of found) {
      // Characters deleted earlier are in the snapshot too, deleted or not; a deleted one is where the
      // next visible one is. In document order, where that never decreases, each new one goes before
      // the first earlier one after it, searched for from where the last new one went.
      const order = this.#order.get(obj) ?? [];
      const positions = new Map<number, number>();
      const at = (k: number) => positions.get(k) ?? positions.set(k, snap.getCursorPosition(obj, order[k]!)).get(k)!;
      const merged: string[] = [];
      let start = 0;
      try {
        for (const c of chars.sort((x, y) => x.at - y.at)) {
          const after = (k: number) => at(k) > c.at;
          let lo = start;
          let hi = start;
          for (let step = 1; hi < order.length && !after(hi); step *= 2) {
            lo = hi + 1;
            hi += step;
          }
          hi = Math.min(hi, order.length);
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (after(mid)) hi = mid;
            else lo = mid + 1;
          }
          for (let k = start; k < lo; k++) merged.push(order[k]!);
          merged.push(c.elem);
          start = lo;
        }
      } catch {
        // An earlier one not in the snapshot, which can't be: these stay to the inversion's own queries.
        continue;
      }
      for (let k = start; k < order.length; k++) merged.push(order[k]!);
      this.#order.set(obj, merged);
      for (const c of chars) this.#deletions.set(c.op, { obj, elem: c.elem, value: c.value });
    }
  }

  #renew = () => {
    clearTimeout(this.#renewal);
    this.#renewal = undefined;
    this.#snapshot?.free();
    this.#snapshot = A.getBackend(this.#handle.doc()).clone();
  };

  #scheduleRenewal() {
    if (this.#opts.snapshotDelayMs <= 0) this.#renew();
    else this.#renewal ??= setTimeout(this.#renew, this.#opts.snapshotDelayMs);
  }

  #emitApplied(start: A.Heads, kind: "undo" | "redo") {
    if (!this.#applied.size) return;
    const doc = this.#handle.doc();
    const patches = A.diff(doc, start, A.getHeads(doc));
    for (const fn of this.#applied) fn(patches, kind);
  }

  #emit() {
    for (const fn of this.#listeners) fn();
  }
}
