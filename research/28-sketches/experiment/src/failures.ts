/**
 * The failures of results.json's slotAt sweep, reproduced: what the failed solutions look like, and
 * whether another algorithm, interpolated steps or a first solve with tangency anywhere avoid them.
 * Writes results-failures.json.
 */
import { writeFileSync } from "node:fs";
import { Algorithm } from "@salusoft89/planegcs";
import { solve, withPoints, withValues, type P, type Sketch, type Solved } from "./sketch.ts";
import { slot, slotAt } from "./sketches.ts";

const exact = (l: number, r: number): Record<string, P> => ({ c2: [l, 0], s1: [0, -r], s2: [l, -r], e2: [l, r], e1: [0, r] });
const error = (s: Solved, l: number, r: number) => +Math.max(...Object.entries(exact(l, r)).map(([k, p]) => Math.hypot(s.points[k]![0] - p[0], s.points[k]![1] - p[1]))).toExponential(1);
const pts = (s: Solved) => Object.fromEntries(Object.entries(s.points).map(([k, [x, y]]) => [k, [+x.toFixed(3), +y.toFixed(3)]]));
const set = (s: Sketch, l: number, r = 5) => withValues(s, { 5: r, 6: r, 7: l });

/** Solves `from` for length `l` in `n` steps of the length, each from the last solution. */
async function stepped(from: Sketch, l0: number, l: number, n: number): Promise<Solved> {
  let s = from;
  let r: Solved | undefined;
  for (let i = 1; i <= n; i++) {
    r = await solve(set(s, l0 + ((l - l0) * i) / n));
    s = withPoints(s, r.points);
  }
  return r!;
}

/** Solves with tangency anywhere first, then with tangency where the curves meet from there. */
async function twoPhase(from: Sketch, l: number): Promise<Solved> {
  const loose = await solve(set({ ...slot(40, 5), points: from.points }, l));
  return solve(set(withPoints(from, loose.points), l));
}

const cases: { name: string; from: Sketch; l0: number; l: number }[] = [
  { name: "direct 40 → 0.2", from: slotAt(40, 5), l0: 40, l: 0.2 },
  // The sweep's state before its last step: solved for length 200, written back.
  { name: "continued 200 → 40", from: withPoints(slotAt(200, 5), (await solve(slotAt(200, 5))).points), l0: 200, l: 40 },
];

const out = [];
for (const { name, from, l0, l } of cases) {
  const dogleg = await solve(set(from, l));
  const lm = await solve(set(from, l), [], Algorithm.LevenbergMarquardt);
  const bfgs = await solve(set(from, l), [], Algorithm.BFGS);
  const rows: Record<string, unknown> = {
    DogLeg: { status: dogleg.status, error: error(dogleg, l, 5), points: pts(dogleg) },
    LevenbergMarquardt: { status: lm.status, error: error(lm, l, 5) },
    BFGS: { status: bfgs.status, error: error(bfgs, l, 5) },
    twoPhase: await twoPhase(from, l).then((s) => ({ status: s.status, error: error(s, l, 5) })),
  };
  for (const n of [2, 5, 10]) rows[`${n} steps`] = await stepped(from, l0, l, n).then((s) => ({ status: s.status, error: error(s, l, 5) }));
  out.push({ name, ...rows });
}
writeFileSync(new URL("../results-failures.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out, null, 2));
