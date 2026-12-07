/**
 * How close a tangency anywhere (`tangent_la`) gets to the exact tangent point. Its residual is
 * quadratic in the point's slide along the line, and DogLeg stops once every residual is below its
 * DL_tolf, 1e-10 in PlaneGCS (GCS.cpp), which the wrapper doesn't expose: a slide of about
 * sqrt(2 r 1e-10). The convergence threshold the wrapper sets doesn't change it. Writes results-precision.json.
 */
import { writeFileSync } from "node:fs";
import { gcs, solve } from "./sketch.ts";
import { slot } from "./sketches.ts";

const exact: Record<string, [number, number]> = { c2: [40, 0], s1: [0, -5], s2: [40, -5], e2: [40, 5], e1: [0, 5] };
const w = await gcs();
const out = [];
for (const threshold of [1e-10, 1e-14, 1e-18, 1e-22, 1e-26]) {
  w.set_convergence_threshold(threshold);
  const s = await solve(slot(40, 5));
  const error = Math.max(...Object.entries(exact).map(([k, p]) => Math.hypot(s.points[k]![0] - p[0], s.points[k]![1] - p[1])));
  out.push({ threshold, status: s.status, error: +error.toExponential(1), ms: +s.ms.toFixed(2) });
}
writeFileSync(new URL("../results-precision.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log(out);
