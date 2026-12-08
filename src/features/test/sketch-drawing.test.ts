/**
 * Sketches of drawings (research/28): solved in the build, their regions named by the curves that
 * bound them (`bounded`), their faces by their curves' ids, failures with the drawing as written.
 */
import { beforeAll, expect, test } from "vitest";
import { arc, circle, diameter, distance, drawing, extrude, fix, horizontal, line, midpoint, plane, revolve, sketch, tangent, vertical, type Profile } from "../src/index.ts";
import { beginBuild, currentTrace, FeatureCache, pickRegion, sketchPoints } from "../src/runtime.ts";
import { oc } from "../src/oc.ts";
import type { Body } from "../src/feature.ts";
import { loadGCS, loadOC } from "./oc.ts";

beforeAll(() => Promise.all([loadOC(), loadGCS()]));

const volume = (b: Body) => {
  const o = oc();
  const g = new o.GProp_GProps();
  o.BRepGProp.VolumeProperties(b.topo.shape, g, false, false, false);
  return g.Mass();
};
const names = (b: Body) => b.topo.faceHist.map((h) => [...h.keys()].join(" | ")).sort();
const last = () => currentTrace().at(-1)!;

/** The research document's example: a plate w by d with a hole in its middle, drawn roughly. */
const plate = (w: number, d: number, hole = 8, guess = 0): Profile =>
  drawing({
    points: { o: [0, 0], a: [38 + guess, 1], b: [41, 26 - guess], c: [1, 23], m: [17, 13 + guess] },
    curves: {
      front: line("o", "a"),
      right: line("a", "b"),
      back: line("b", "c"),
      left: line("c", "o"),
      diagonal: line("o", "b", { construction: true }),
      hole: circle("m", 4),
    },
    constraints: [fix("o"), horizontal("front"), horizontal("back"), vertical("left"), vertical("right"), distance("o", "a", w, { at: [20, -8] }), distance("a", "b", d), midpoint("m", "diagonal"), diameter("hole", hole)],
  });

test("a drawing solves in the build; its regions are named by the curves that bound them, its faces by its curves", () => {
  beginBuild({ lenient: true });
  const s = sketch({ plane: plane("XY"), profile: plate(40, 24) }, { name: "s", variable: true });
  // The construction line encloses nothing: the plate with its hole, and the hole.
  expect(s.regions.map((_, i) => String(pickRegion(s, i))).sort()).toEqual(['s.bounded("front", "right", "back", "left")', 's.bounded("hole")']);
  const e = extrude({ sketch: s, regions: s.bounded("left", "front", "right", "back"), distance: 5 }, { name: "e", variable: true });
  expect(volume(e)).toBeCloseTo(40 * 24 * 5 - Math.PI * 16 * 5, 6);
  expect(names(e)).toEqual(["ref.e.end", "ref.e.side.back", "ref.e.side.front", "ref.e.side.hole", "ref.e.side.left", "ref.e.side.right", "ref.e.start"]);
  // A closed curve is a loop for region() as well.
  expect(volume(extrude({ sketch: s, regions: s.region("hole"), distance: 5 }))).toBeCloseTo(Math.PI * 16 * 5, 6);
  expect(currentTrace().every((t) => t.status === "ok" && !t.warnings)).toBe(true);
});

test("a changed dimension changes the geometry, and the region keeps its name", () => {
  beginBuild({ lenient: true });
  const s = sketch({ plane: plane("XY"), profile: plate(60, 30, 10) }, { name: "s", variable: true });
  expect(volume(extrude({ sketch: s, regions: s.bounded("front", "right", "back", "left"), distance: 2 }))).toBeCloseTo(60 * 30 * 2 - Math.PI * 25 * 2, 6);
});

test("a bounded() name no region answers to is broken, with the region sharing most of its boundary", () => {
  beginBuild({ lenient: true });
  const s = sketch({ plane: plane("XY"), profile: plate(40, 24) }, { name: "s", variable: true });
  extrude({ sketch: s, regions: s.bounded("front", "right", "back"), distance: 1 });
  expect(last()).toMatchObject({ status: "broken", refs: [{ status: "missing", message: 's.bounded("front", "right", "back"): no profile is bounded by "front", "right", "back" alone', suggestion: 's.bounded("front", "right", "back", "left")' }] });
});

test("regions with the same boundary are told apart by a point", () => {
  beginBuild({ lenient: true });
  // A circle cut by a line through it: both halves are bounded by the circle and the line.
  const halves = sketch({ plane: plane("XY"), profile: drawing({ points: { m: [0, 0], p: [-20, 0], q: [20, 0] }, curves: { c: circle("m", 10), cut: line("p", "q") } }) }, { name: "halves", variable: true });
  expect(halves.regions.map((_, i) => String(pickRegion(halves, i)))).toEqual([expect.stringMatching(/^halves\.bounded\("c", "cut", \{ near: \[.*\] \}\)$/), expect.stringMatching(/^halves\.bounded\("c", "cut", \{ near: \[.*\] \}\)$/)]);
  extrude({ sketch: halves, regions: halves.bounded("c", "cut"), distance: 1 });
  expect(last()).toMatchObject({ status: "broken", refs: [{ status: "ambiguous" }] });
  expect(volume(extrude({ sketch: halves, regions: halves.bounded("c", "cut", { near: [0, 5] }), distance: 1 }))).toBeCloseTo((Math.PI * 100) / 2, 6);
});

test("arcs and tangency: a slot extrudes to its exact area", () => {
  beginBuild({ lenient: true });
  const slot = drawing({
    points: { c1: [0, 0], c2: [30, 1], s1: [0, -5], s2: [30, -4], e2: [31, 5], e1: [0, 6] },
    curves: { bottom: line("s1", "s2"), right: arc("c2", "s2", "e2"), top: line("e2", "e1"), left: arc("c1", "e1", "s1") },
    constraints: [fix("c1"), tangent("bottom", "right"), tangent("right", "top"), tangent("top", "left"), tangent("left", "bottom"), horizontal("bottom"), diameter("left", 10), diameter("right", 10), distance("c1", "c2", 30)],
  });
  const s = sketch({ plane: plane("XY"), profile: slot }, { name: "slot", variable: true });
  expect(String(pickRegion(s, 0))).toBe('slot.bounded("bottom", "right", "top", "left")');
  const e = extrude({ sketch: s, distance: 1 }, { name: "e" });
  expect(volume(e)).toBeCloseTo(30 * 10 + Math.PI * 25, 6);
  // Tangent where they meet: the sides and the ends are smooth, one face each.
  expect(names(e)).toEqual(["ref.e.end", "ref.e.side.bottom", "ref.e.side.left", "ref.e.side.right", "ref.e.side.top", "ref.e.start"]);
});

test("a construction line is an axis, and loose points are the sketch's points", () => {
  beginBuild({ lenient: true });
  const s = sketch({ plane: plane("XY"), profile: drawing({ points: { o: [0, 0], a: [10, 0], b: [10, 5], c: [0, 5], p: [3, 3], z: [-5, 0], z2: [-5, 10] }, curves: { front: line("o", "a"), right: line("a", "b"), back: line("b", "c"), left: line("c", "o"), axis: line("z", "z2", { construction: true }) } }) }, { name: "s", variable: true });
  expect(sketchPoints(s.profile)).toEqual({ p: [3, 3] });
  const r = revolve({ sketch: s, axis: s.line("axis"), angle: 360 });
  expect(volume(r)).toBeCloseTo(Math.PI * (15 ** 2 - 5 ** 2) * 5, 4);
});

test("a drawing that fails fails its sketch, which keeps the drawing as written, its conflicts named", () => {
  beginBuild({ lenient: true });
  const bad = drawing({ ...(plate(40, 24) as { points: object; curves: object }), constraints: [...(plate(40, 24) as { constraints: unknown[] }).constraints, distance("o", "a", 30)] } as never);
  const s = sketch({ plane: plane("XZ"), profile: bad }, { name: "s", variable: true });
  expect(last()).toMatchObject({ status: "failed", message: 'conflicting constraints: distance("o", "a"), distance("o", "a")' });
  expect(last().sketch).toBe(s);
  expect(s.broken).toBe(last().message);
  expect(s.frame.normal).toEqual(plane("XZ").normal);
  expect(s.profile.kind === "drawing" && s.profile.solution?.constraints.filter((c) => c.status === "conflicting")).toHaveLength(2);
  extrude({ sketch: s, distance: 1 });
  expect(last()).toMatchObject({ status: "failed", message: expect.stringContaining("sketch s is broken") });
  // A drawing that isn't one fails as well, with what is wrong.
  sketch({ plane: plane("XY"), profile: drawing({ points: { o: [0, 0] }, curves: { l: line("o", "x") } }) });
  expect(last()).toMatchObject({ status: "failed", message: 'curves: l is on "x", which isn\'t a point of the drawing' });
});

test("redundant constraints are warnings of the sketch", () => {
  beginBuild({ lenient: true });
  const p = plate(40, 24) as { points: object; curves: object; constraints: unknown[] };
  sketch({ plane: plane("XY"), profile: drawing({ ...p, constraints: [...p.constraints, distance("o", "a", 40)] } as never) });
  expect(last()).toMatchObject({ status: "ok", warnings: ['redundant constraints: distance("o", "a")'] });
});

test("a sketch that solves the same is the earlier one (research/25)", () => {
  const cache = new FeatureCache();
  const build = (w: number, guess = 0) => {
    beginBuild({ lenient: true, cache });
    const s = sketch({ plane: plane("XY"), profile: plate(w, 24, 8, guess) }, { name: "s", variable: true });
    extrude({ sketch: s, regions: s.bounded("front", "right", "back", "left"), distance: 5 }, { name: "e", variable: true });
    return currentTrace();
  };
  build(40);
  expect(build(40).map((t) => t.cached)).toEqual([true, true]);
  // Other guesses, the same constraints: the sketch solves again, to the same, so the extrusion is reused.
  expect(build(40, 0.7).map((t) => t.cached)).toEqual([false, true]);
  expect(build(41, 0.7).map((t) => t.cached)).toEqual([false, false]);
});

test("an empty drawing, as a new sketch has, is a sketch with nothing in it", () => {
  beginBuild({ lenient: true });
  const s = sketch({ plane: plane("XY"), profile: drawing() }, { name: "s", variable: true });
  expect(s.regions).toEqual([]);
  expect(last().status).toBe("ok");
});
