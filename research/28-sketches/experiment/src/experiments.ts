/**
 * Prototype for research/28: PlaneGCS on sketches as the library would write them. Measures loading
 * and solving, diagnosis of redundant and conflicting constraints, whether solutions keep their branch
 * when dimensions change (solved from the points as written, or step by step from the last solution),
 * drags, and determinism. Writes results.json.
 */
import { writeFileSync } from "node:fs";
import type { SketchPrimitive } from "@salusoft89/planegcs";
import { loadMs, solve, withPoints, withValues, type P, type Sketch, type Solved } from "./sketch.ts";
import { belt, hinge, rect, rects, slot, slotAt, triangle } from "./sketches.ts";

const results: Record<string, unknown> = {};
const deg = Math.PI / 180;


// ---------- measures of a solution ----------


const round = (x: number, d = 4) => +x.toFixed(d);

// ---------- experiments ----------

async function basics() {
  const first = await solve(rect(40, 24));
  const again = await solve(rect(40, 24));
  const signed = await solve(rect(40, 24, true));
  results["basics"] = {
    loadMs: round(loadMs, 1),
    firstSolveMs: round(first.ms, 2),
    solveMs: round(again.ms, 3),
    rect: { status: again.status, dof: again.dof, points: Object.fromEntries(Object.entries(again.points).map(([k, v]) => [k, v.map((x) => round(x, 9))])) },
    signed: { status: signed.status, dof: signed.dof },
  };
}

async function diagnosis() {
  const base = rect(40, 24);
  const cases: Record<string, Sketch> = {
    underconstrained: { ...base, constraints: base.constraints.slice(0, 5) },
    redundant: { ...base, constraints: [...base.constraints, { kind: "parallel", a: "front", b: "back" }] },
    conflicting: { ...base, constraints: [...base.constraints, { kind: "distance", a: "o", b: "a", value: 30 }] },
    // Four horizontal/vertical constraints on a rectangle are one too many with a parallel pair: which does it blame?
    redundantChain: { ...base, constraints: [...base.constraints, { kind: "perpendicular", a: "front", b: "left" }, { kind: "parallel", a: "left", b: "right" }] },
    redundantPerpendicular: { ...base, constraints: [...base.constraints, { kind: "perpendicular", a: "front", b: "left" }] },
    redundantParallel: { ...base, constraints: [...base.constraints, { kind: "parallel", a: "left", b: "right" }] },
    // A merge of two users' edits: both dimensioned the width, to the same value.
    sameTwice: { ...base, constraints: [...base.constraints, { kind: "distance", a: "o", b: "a", value: 40 }] },
  };
  const out: Record<string, unknown> = {};
  for (const [name, sk] of Object.entries(cases)) {
    const runs = await Promise.all(Array.from({ length: 5 }, () => solve(sk)));
    const r = runs[0]!;
    const stable = runs.every((x) => JSON.stringify([x.conflicting, x.redundant, x.partiallyRedundant, x.dof]) === JSON.stringify([r.conflicting, r.redundant, r.partiallyRedundant, r.dof]));
    const describe = (ids: string[]) => ids.map((id) => `${id} ${JSON.stringify(sk.constraints[+id.slice(1)])}`);
    out[name] = { status: r.status, dof: r.dof, conflicting: describe(r.conflicting), redundant: describe(r.redundant), partiallyRedundant: describe(r.partiallyRedundant), stableOver5Runs: stable, ms: round(r.ms, 3) };
  }
  results["diagnosis"] = out;
}

/**
 * Dimension sweeps. `direct` solves every step from the sketch as first written, as a build does when
 * only a parameter changed; `continued` solves from the previous step's solution, as when the editor
 * writes solved points back after each edit. Each step is compared with the exact solution on the
 * branch the sketch was drawn on: `error` is the largest distance of a point from it, a flip one
 * that is far off while the solver reports success.
 */
type Exact = Record<string, P>;

async function sweepOf(name: string, written: Sketch, steps: { label: string; values: Record<number, number>; exact: Exact }[]) {
  const rows = [];
  let last = written;
  const err = (s: Solved, exact: Exact) => Math.max(...Object.entries(exact).map(([k, p]) => Math.hypot(s.points[k]![0] - p[0], s.points[k]![1] - p[1])));
  const cell = (s: Solved, exact: Exact) => ({ status: s.status, error: +err(s, exact).toExponential(1) });
  let flips = 0;
  for (const { label, values, exact } of steps) {
    const d = await solve(withValues(written, values));
    const c = await solve(withValues(last, values));
    last = withPoints(withValues(last, values), c.points);
    const row = { step: label, direct: cell(d, exact), continued: cell(c, exact) };
    if (row.direct.error > 1e-3 || row.continued.error > 1e-3 || d.status !== "ok" || c.status !== "ok") flips++;
    rows.push(row);
  }
  return { name, flips, worstError: Math.max(...rows.flatMap((r) => [r.direct.error, r.continued.error])), rows };
}

async function branches() {
  const out: Record<string, unknown> = {};

  // Triangle: apex above the base.
  out["triangle"] = await sweepOf(
    "triangle",
    triangle(40, 30, 30, [20, 22]),
    ([[30, 30], [25, 25], [21, 21], [20.2, 20.2], [20.02, 20.02], [21, 21], [30, 30], [60, 25], [80, 41], [40, 79], [30, 30]] as const).map(([s1, s2]) => {
      // Apex at distance s2 from the origin and s1 from (40, 0).
      const x = (40 ** 2 + s2 ** 2 - s1 ** 2) / 80;
      return { label: `sides ${s1}, ${s2}`, values: { 2: s1, 3: s2 }, exact: { a: [40, 0], t: [x, Math.sqrt(s2 ** 2 - x ** 2)] } };
    }),
  );

  // Rectangle: unsigned distance vs signed dx/dy, widths down to almost nothing.
  for (const signed of [false, true])
    out[signed ? "rectSigned" : "rectUnsigned"] = await sweepOf(
      "rectangle",
      rect(40, 24, signed),
      [40, 10, 2, 0.5, 0.05, 2, 40, 400, 40].map((w) => ({ label: `width ${w}`, values: { 4: w }, exact: { a: [w, 0], b: [w, 24], c: [0, 24] } })),
    );

  // Slots, tangent anywhere and tangent where their curves meet: length and radius over a range.
  const slotSteps: [number, number][] = [[40, 5], [20, 5], [10, 5], [2, 5], [0.2, 5], [10, 5], [40, 5], [40, 15], [40, 30], [40, 5], [200, 5], [40, 5]];
  for (const [key, make] of [["slot", slot], ["slotAt", slotAt]] as const)
    out[key] = await sweepOf(
      key,
      make(40, 5),
      slotSteps.map(([l, r]) => ({ label: `length ${l}, radius ${r}`, values: { 5: r, 6: r, 7: l }, exact: { c2: [l, 0], s1: [0, -r], s2: [l, -r], e2: [l, r], e1: [0, r] } })),
    );

  // Belt: the upper outer tangent of two circles as their radii change, the second one growing past the first's centre.
  out["belt"] = await sweepOf(
    "belt",
    belt(60, 10, 10),
    ([[10, 10], [10, 30], [10, 50], [10, 65], [10, 10], [30, 5], [55, 5], [10, 10]] as const).map(([r1, r2]) => {
      const nx = (r1 - r2) / 60;
      const ny = Math.sqrt(1 - nx * nx);
      return { label: `radii ${r1}, ${r2}`, values: { 4: 2 * r1, 5: 2 * r2 }, exact: { cb: [60, 0], t1: [r1 * nx, r1 * ny], t2: [60 + r2 * nx, r2 * ny] } };
    }),
  );

  // Hinge: the arm's angle from the base, all the way round.
  out["hinge"] = await sweepOf(
    "hinge",
    hinge(30 * deg),
    [30, 60, 90, 120, 150, 179, 181, 210, 270, 330, 359, 30, -30, -90].map((a) => ({ label: `angle ${a}°`, values: { 3: a * deg }, exact: { a: [40, 0], b: [30 * Math.cos(a * deg), 30 * Math.sin(a * deg)] } })),
  );
  results["branches"] = out;
}

async function performance_() {
  const out: Record<string, unknown> = {};
  // Beyond about 95 dimensioned rectangles the module runs out of its fixed memory (probe-memory.ts).
  for (const n of [10, 25, 50, 80]) {
    const sk = rects(n);
    const runs = [];
    for (let i = 0; i < 3; i++) runs.push(await solve(sk));
    const r = runs.at(-1)!;
    out[`rects${n}`] = { curves: 4 * n, constraints: sk.constraints.length, status: r.status, dof: r.dof, ms: round(Math.min(...runs.map((x) => x.ms)), 2) };
  }
  // A drag of an underconstrained sketch: corner b0 of the first of n rectangles pulled along a line, temporary constraints at each step.
  for (const n of [25, 125]) {
    let sk = rects(n, false);
    const times: number[] = [];
    let moved = 0;
    const own = new Set(["p0", "a0", "b0", "c0"]);
    for (let i = 1; i <= 30; i++) {
      const target: P = [39.7 + i, 24.6 + i / 2];
      const drag: SketchPrimitive[] = [
        { id: "dragx", type: "coordinate_x", p_id: "b0", x: target[0], temporary: true },
        { id: "dragy", type: "coordinate_y", p_id: "b0", y: target[1], temporary: true },
      ];
      const r = await solve(sk, drag);
      times.push(r.ms);
      // Every other rectangle should stay where it is.
      moved = Object.entries(r.points).filter(([k, p]) => !own.has(k) && Math.hypot(p[0] - sk.points[k]![0], p[1] - sk.points[k]![1]) > 1e-9).length;
      sk = withPoints(sk, r.points);
    }
    const p = sk.points;
    out[`drag${n}`] = {
      curves: 4 * n,
      dof: (await solve(sk)).dof,
      medianMs: round([...times].sort((a, b) => a - b)[15]!, 2),
      maxMs: round(Math.max(...times), 2),
      reached: [round(p["b0"]![0]), round(p["b0"]![1])],
      otherPointsMovedLastStep: moved,
      stillRectangle: Math.abs(p["a0"]![0] - p["b0"]![0]) < 1e-6 && Math.abs(p["b0"]![1] - p["c0"]![1]) < 1e-6,
    };
  }
  results["performance"] = out;
}

async function determinism() {
  const sk = slot(37.3, 4.1);
  const a = await solve(sk);
  const b = await solve(rect(40, 24));
  const c = await solve(sk);
  results["determinism"] = { sameBits: JSON.stringify(a.points) === JSON.stringify(c.points), between: b.status };
}

await basics();
await diagnosis();
await branches();
await performance_();
await determinism();
writeFileSync(new URL("../results.json", import.meta.url), JSON.stringify(results, null, 2) + "\n");
console.log(JSON.stringify(results, null, 2));
