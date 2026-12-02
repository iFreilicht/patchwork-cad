/**
 * Which `body()` closures a build may reuse, and what they depend on (research/25, "Closures"): the
 * names a closure reads from outside, found in its code, and the closures that can't be keyed by them.
 */
import { expect, test } from "vitest";
import { analyze } from "../src/model/analyze.ts";
import { closureKeys } from "../src/model/closures.ts";

/** The closures of `main`'s body() calls: their dependencies, or why they can't be reused. */
function closures(body: string, before = "") {
  const source = `import { drawRoundedRectangle, drawCircle } from "replicad";\nimport * as replicad from "replicad";\nimport { body, sketch, plane, rect, extrude, registerFont } from "@patchwork-cad/features";\nimport other from "automerge:abc";\n${before}\nexport const defaultParams = { w: 60, d: 40 };\nexport default function main({ w, d }) {\n${body}\n}\n`;
  const { keys, skipped } = closureKeys(analyze(source), source);
  return [...keys.map((k) => ({ at: k.span.start, deps: k.deps })), ...skipped.map((s) => ({ at: s.span.start, why: s.why }))].sort((a, b) => a.at - b.at).map(({ at: _, ...rest }) => rest);
}

test("a closure depends on the variables it reads; the provided modules and pure globals are the same in every build", () => {
  expect(closures(`  const h = 12;\n  const p = body(() => {\n    const plate = drawRoundedRectangle(w, d, 6).sketchOnPlane().extrude(h);\n    return plate.cut(replicad.drawCircle(Math.min(w, d) / 4).sketchOnPlane().extrude(h));\n  });\n  return p;`)).toEqual([{ deps: ["d", "h", "w"] }]);
  // Its own variables, parameters of its functions and loop variables are its own.
  expect(closures(`  const p = body(() => {\n    let s = drawCircle(1).sketchOnPlane().extrude(1);\n    for (const x of [1, 2]) s = s.fuse(drawCircle(x).sketchOnPlane().extrude(w));\n    return [1, 2].map((r) => r * d).reduce((a, r) => a, s);\n  });`)).toEqual([{ deps: ["d", "w"] }]);
  // A value of an imported document is a dependency, compared by value when the build runs.
  expect(closures(`  body(() => drawCircle(other.r).sketchOnPlane().extrude(1));`)).toEqual([{ deps: ["other"] }]);
});

test("a helper function of the model counts with its code and the variables it reads", () => {
  const helper = `const k = 2;\nfunction ring(r) { return drawCircle(r * k).sketchOnPlane().extrude(1); }\nconst twice = (r) => ring(r).fuse(ring(r / 2));`;
  expect(closures(`  body(() => twice(w));`, helper)).toEqual([{ deps: ["k", "w"] }]);
  // A helper's variable that the call's scope shadows is another variable where body() is called.
  expect(closures(`  const k = 3;\n  body(() => ring(w));`, helper)).toEqual([{ why: "ring: k is another variable where body() is called" }]);
  // One that reads the clock or randomness can't be reused.
  expect(closures(`  body(() => slow(w));`, `const slow = (r) => { const end = performance.now() + 10; while (performance.now() < end); return drawCircle(r).sketchOnPlane().extrude(1); };`)).toEqual([{ why: "slow: it uses the global performance" }]);
});

test("a closure that changes anything outside itself, or depends on more than its code and values, runs every time", () => {
  const why = (body: string) => (closures(body)[0] as { why?: string }).why;
  expect(why(`  let n = 0;\n  body(() => { n++; return drawCircle(w).sketchOnPlane().extrude(1); });`)).toBe("it changes a variable or object from outside");
  expect(why(`  const list = [];\n  body(() => { list.push(w); return drawCircle(w).sketchOnPlane().extrude(1); });`)).toBe("it calls list.push(), which may change it");
  expect(why(`  const o = {};\n  body(() => { o.x = w; return drawCircle(w).sketchOnPlane().extrude(1); });`)).toBe("it changes a variable or object from outside");
  expect(why(`  const o = {};\n  body(() => { Object.assign(o, { w }); return drawCircle(w).sketchOnPlane().extrude(1); });`)).toBe("it calls Object.assign");
  expect(why(`  body(() => drawCircle(Math.random() * w).sketchOnPlane().extrude(1));`)).toBe("it calls Math.random");
  expect(why(`  body(() => drawCircle(Date.now() % w).sketchOnPlane().extrude(1));`)).toBe("it uses the global Date");
  expect(why(`  body(() => { console.log(w); return drawCircle(w).sketchOnPlane().extrude(1); });`)).toBe("it uses the global console");
  expect(why(`  body(function () { return drawCircle(arguments.length).sketchOnPlane().extrude(1); });`)).toBe("it uses arguments");
  expect(why(`  body(async () => drawCircle(w).sketchOnPlane().extrude(1));`)).toBe("it is async or a generator");
  expect(why(`  body(() => { registerFont(new Uint8Array()); return drawCircle(w).sketchOnPlane().extrude(1); });`)).toBe("it calls registerFont, which changes the library's state");
});
