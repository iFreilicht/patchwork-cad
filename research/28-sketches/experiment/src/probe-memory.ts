/**
 * The largest sketch PlaneGCS solves: its wasm declares a fixed memory of 337 pages (21 MiB) and
 * aborts with OOM where it would grow. Solves `n` rectangles in a row in a fresh module.
 */
import { solve } from "./sketch.ts";
import { rects } from "./sketches.ts";

const n = Number(process.argv[2]);
const dims = process.argv[3] !== "free";
const r = await solve(rects(n, dims));
console.log(`${n} rectangles${dims ? "" : " without dimensions"}: ${r.status}, dof ${r.dof}, ${r.ms.toFixed(1)} ms`);
