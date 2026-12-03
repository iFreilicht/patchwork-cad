/**
 * Another model's bodies with `model()` (research/27): its `main` called with its defaults and the
 * values given over them, its bodies adopted as `body()` adopts them.
 */
import { measureVolume } from "replicad";
import { beforeAll, expect, test } from "vitest";
import { Body, body, edge, extrude, fillet, model, plane, rect, sketch, type ModelModule } from "../src/index.ts";
import { beginBuild, currentTrace, describe, FeatureCache, pick } from "../src/runtime.ts";
import { loadOC } from "./oc.ts";

beforeAll(loadOC);

const volume = (b: Body) => measureVolume(b.shape as Parameters<typeof measureVolume>[0]);

/** A model of a box and a lid on it, as a module: `{ width, depth }` by default 20 × 10. */
const box = (): ModelModule & { calls: Record<string, unknown>[] } => {
  const calls: Record<string, unknown>[] = [];
  const box = Object.create(null) as ModelModule & { calls: Record<string, unknown>[] };
  Object.defineProperty(box, Symbol.toStringTag, { value: "Module" });
  box.defaultParams = { width: 20, depth: 10 };
  box.calls = calls;
  box.default = (params: Record<string, unknown>) => {
    calls.push(params);
    const { width, depth } = params as { width: number; depth: number };
    // As the editor names the calls of an imported model's main.
    const base = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [width, depth] }) }, { name: "sketch1", variable: true, imported: true }), distance: 5 }, { name: "base", variable: true, imported: true });
    const lid = extrude({ sketch: sketch({ plane: plane("XY", 5), profile: rect({ from: [0, 0], to: [width, depth] }) }, { name: "sketch2", variable: true, imported: true }), distance: 1 }, { name: "lid", variable: true, imported: true });
    return { base, lid };
  };
  return box;
};

test("a model's bodies with its defaults, destructured by their keys and named by the variables", () => {
  beginBuild({ lenient: false });
  const m = box();
  const { base, lid } = model({ of: m }, { name: "base", variable: true, destructured: { base: "base", lid: "top" } });
  expect(m.calls).toEqual([{ width: 20, depth: 10 }]);
  expect(base).toBeInstanceOf(Body);
  expect(lid!.name).toBe("top");
  expect(volume(base!)).toBeCloseTo(20 * 10 * 5, 3);
  expect(currentTrace().find((t) => t.type === "model")).toMatchObject({ name: "base", status: "ok" });
});

test("values over the defaults; the others stay the model's", () => {
  beginBuild({ lenient: false });
  const m = box();
  const made = model({ of: m, params: { width: 40 } }, { name: "wide", variable: true });
  expect(m.calls).toEqual([{ width: 40, depth: 10 }]);
  expect(Object.keys(made)).toEqual(["base", "lid"]);
  expect(volume(made["base"]!)).toBeCloseTo(40 * 10 * 5, 3);
});

test("a parameter the model hasn't, values that aren't by name, and something that isn't a model fail it", () => {
  const fails = (args: Parameters<typeof model>[0]) => {
    beginBuild({ lenient: true });
    model(args, { name: "part", variable: true });
    return currentTrace().find((t) => t.type === "model");
  };
  expect(fails({ of: box(), params: { width: 40, height: 3 } })).toMatchObject({ status: "failed", message: "params: height isn't a parameter of the model, whose parameters are width, depth" });
  expect(fails({ of: box(), params: [40] as unknown as Record<string, unknown> })).toMatchObject({ status: "failed", message: "params: expected values by name, e.g. { width: 80 }, got an array" });
  expect(fails({ of: (() => undefined) as unknown as ModelModule })).toMatchObject({ status: "failed", message: 'of: expected a model, imported as `import * as lid_model from "…"`, got a function' });
  // A model without defaults takes any values.
  const bare = { default: (p: Record<string, unknown>) => extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [p["w"] as number, 4] }) }, { name: "s" }), distance: 1 }, { name: "e" }) };
  beginBuild({ lenient: false });
  expect(volume(model<Body>({ of: bare, params: { w: 3 } }, { name: "bare", variable: true }))).toBeCloseTo(12, 3);
});

test("reused while the module and the values are the same; other values call it again", () => {
  const cache = new FeatureCache();
  const m = box();
  const run = (width: number) => {
    beginBuild({ lenient: true, cache });
    model({ of: m, params: { width } }, { name: "part", variable: true });
    return currentTrace().find((t) => t.type === "model")!;
  };
  expect(run(30).cached).toBeFalsy();
  expect(run(30).cached).toBe(true);
  expect(run(31).cached).toBeFalsy();
  expect(m.calls.map((c) => c["width"])).toEqual([30, 31]);
  // Another module, even with the same code, is called.
  beginBuild({ lenient: true, cache });
  model({ of: box(), params: { width: 30 } }, { name: "part", variable: true });
  expect(currentTrace().find((t) => t.type === "model")!.cached).toBeFalsy();
});

test("its features are its own: not in the build's trace, and one that fails fails it by name", () => {
  beginBuild({ lenient: true });
  model({ of: box() }, { name: "part", variable: true });
  expect(currentTrace().map((t) => t.name)).toEqual(["part"]);
  const broken = { default: () => extrude({ sketch: 5 as never, distance: 1 }, { name: "lid" }) };
  beginBuild({ lenient: true });
  model({ of: broken }, { name: "part", variable: true });
  expect(currentTrace().map((t) => [t.name, t.status])).toEqual([["part", "failed"]]);
  expect(currentTrace()[0]!.message).toMatch(/^lid: sketch: /);
});

/** The index of the face of `b` whose centroid is nearest to `to`. */
const faceNear = (b: Body, to: readonly number[]) => {
  const d = (i: number) => {
    const c = describe(b.topo.faces[i]!, "face").centroid;
    return Math.hypot(c[0] - to[0]!, c[1] - to[1]!, c[2] - to[2]!);
  };
  return b.topo.faces.map((_, i) => i).reduce((a, i) => (d(i) < d(a) ? i : a));
};

test("its bodies' faces are named through it by the other model's features, and references hold when its parameters change", () => {
  for (const width of [20, 40]) {
    beginBuild({ lenient: false });
    const { lid } = model({ of: box(), params: { width } }, { name: "lid", variable: true, destructured: { lid: "lid" } });
    // The lid's right side, where the width puts it, is the same name.
    expect(String(pick(lid!, "face", faceNear(lid!, [width, 5, 5.5])))).toBe("lid.lid.side.right");
    expect(String(pick(lid!, "face", faceNear(lid!, [width / 2, 5, 6])))).toBe("lid.lid.end");
    const rounded = fillet({ body: lid!, edges: [edge(lid!.of("lid").end, lid!.of("lid").side["right"]!)], radius: 0.5 }, { name: "fillet1", variable: true });
    expect(currentTrace().at(-1)).toMatchObject({ name: "fillet1", status: "ok" });
    expect(volume(rounded)).toBeLessThan(width * 10 - 1e-3);
  }
});

test("its code's names hold only where it builds apart; called in a body() closure, its features are named as the running build's", () => {
  beginBuild({ lenient: false });
  const m = box();
  body(() => m.default({ width: 20, depth: 10 }), { name: "both", variable: true });
  expect(currentTrace().map((t) => t.name)).toEqual(["both", "sketch#1", "extrude#1", "sketch#2", "extrude#2"]);
});
