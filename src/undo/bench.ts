/** Time per recorded change and per undo press in large documents with long histories (research/16-undo-redo.md). */
import * as A from "@automerge/automerge";
import { UndoManager } from "./src/index.ts";
import { Peer } from "./test/peers.ts";

const time = (fn: () => unknown) => {
  const t0 = performance.now();
  fn();
  return performance.now() - t0;
};

for (const [chars, changes] of [[10_000, 1_000], [100_000, 10_000]] as const) {
  const p = new Peer(A.from<{ t: string; store: Record<string, { x: number; y: number }> }>({ t: "x".repeat(chars), store: {} }));
  let now = 0;
  const u = new UndoManager(p, { now: () => now, groupDelayMs: 0 });
  const record = time(() => {
    for (let i = 0; i < changes; i++) {
      now += 1000;
      if (i % 2) p.change((d) => A.splice(d, ["t"], (i * 7919) % chars, 0, "ab"));
      else p.change((d) => (d.store[`s${i % 200}`] = { x: i, y: i }));
    }
  });
  const times = Array.from({ length: 50 }, () => time(() => u.undo())).sort((a, b) => a - b);
  console.log(`${chars} chars, ${changes} changes: recording ${(record / changes).toFixed(2)} ms/change, undo median ${times[25]!.toFixed(1)} ms, max ${times.at(-1)!.toFixed(1)} ms`);
}

// Code edited for a long time: a text of about 5000 characters, typed and then edited anywhere, a character per change.
// The copy deletions are looked up in is renewed after every change, which bounds recording's cost from above.
for (const changes of [5_000, 20_000, 50_000]) {
  const p = new Peer(A.from({ t: "" }));
  let now = 0;
  const u = new UndoManager(p, { now: () => now, snapshotDelayMs: 0 });
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed / 2 ** 31);
  const record = time(() => {
    for (let i = 0; i < changes; i++) {
      now += 1000;
      const at = Math.floor(rand() * 4900);
      if (i < 5000) p.change((d) => A.splice(d, ["t"], d.t.length, 0, "y"));
      else if (rand() < 0.5) p.change((d) => A.splice(d, ["t"], at, 0, "x"));
      else p.change((d) => A.splice(d, ["t"], at, 1));
    }
  });
  now += 1000;
  // Deleting 400 characters at once, as a timeline's Delete or a cut does, and 40 by Backspace, one step.
  p.change((d) => A.splice(d, ["t"], 2000, 400));
  now += 1000;
  const [undo, redo] = [time(() => u.undo()), time(() => u.redo())];
  now += 1000;
  for (let i = 0; i < 40; i++) p.change((d) => A.splice(d, ["t"], 3000 - i, 1));
  now += 1000;
  const backspaces = time(() => u.undo());
  console.log(
    `${changes} changes, edited: recording ${(record / changes).toFixed(2)} ms/change; 400 characters deleted: undo ${undo.toFixed(0)} ms, redo ${redo.toFixed(0)} ms; 40 Backspaces: undo ${backspaces.toFixed(0)} ms`,
  );
}

// Typing without a pause of half a second is one step, however long: undone, the typed characters go; redone, they come back.
for (const typed of [3_000, 15_000]) {
  const p = new Peer(A.from({ t: "<>" }));
  let now = 0;
  const u = new UndoManager(p, { now: () => now, snapshotDelayMs: 0 });
  for (let i = 0; i < typed; i++) {
    now += 10;
    p.change((d) => A.splice(d, ["t"], d.t.length - 1, 0, "abcdefghij klmnop\n"[i % 18]!));
  }
  now += 1000;
  console.log(`${typed} characters typed as one step: undo ${time(() => u.undo()).toFixed(0)} ms, redo ${time(() => u.redo()).toFixed(0)} ms`);
}
process.exit(0);
