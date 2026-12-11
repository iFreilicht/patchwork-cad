/**
 * PlaneGCS's npm build has a fixed memory and aborts where it would grow (research/28, "Prototype"):
 * a drawing too large for it fails, named so, the module is broken until a host sets a new one, and
 * with a new one drawings solve again. In a file of its own, as it breaks its module.
 */
import { init_planegcs_module } from "@salusoft89/planegcs";
import { expect, test } from "vitest";
import { fix, horizontal, horizontalDistance, line, setPlaneGCS, solveDrawing, solverBroken, vertical, verticalDistance, type Drawing } from "../src/drawing.ts";

/** n dimensioned rectangles in a row, each placed from the last: one part, 4n curves. */
function rects(n: number): Drawing {
  const d: Drawing = { points: {}, curves: {}, constraints: [fix("p0")] };
  for (let i = 0; i < n; i++) {
    const x = i * 50;
    Object.assign(d.points, { [`p${i}`]: [x + 0.5, 0.3], [`a${i}`]: [x + 40.4, -0.2], [`b${i}`]: [x + 39.7, 24.6], [`c${i}`]: [x - 0.3, 23.5] });
    Object.assign(d.curves, { [`front${i}`]: line(`p${i}`, `a${i}`), [`right${i}`]: line(`a${i}`, `b${i}`), [`back${i}`]: line(`b${i}`, `c${i}`), [`left${i}`]: line(`c${i}`, `p${i}`) });
    d.constraints.push(horizontal(`front${i}`), horizontal(`back${i}`), vertical(`left${i}`), vertical(`right${i}`), horizontalDistance(`p${i}`, `a${i}`, 40), verticalDistance(`a${i}`, `b${i}`, 24));
    if (i) d.constraints.push(horizontalDistance(`a${i - 1}`, `p${i}`, 10), verticalDistance("p0", `p${i}`, 0));
  }
  return d;
}

test("a drawing too large for the solver's memory fails, named, and a new module solves again", async () => {
  setPlaneGCS(await init_planegcs_module());
  expect(solveDrawing(rects(20)).failed).toBeUndefined();
  expect(() => solveDrawing(rects(125))).toThrow("the drawing is too large for the constraint solver");
  expect(solverBroken()).toMatch(/OOM/);
  expect(() => solveDrawing(rects(2))).toThrow(/the constraint solver stopped/);
  setPlaneGCS(await init_planegcs_module());
  expect(solverBroken()).toBeUndefined();
  expect(solveDrawing(rects(20)).failed).toBeUndefined();
});
