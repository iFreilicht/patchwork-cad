/**
 * Projected geometry (research/28, "Projected geometry"): model edges as a drawing's curves, their
 * points fixed and constrained to, projected again in every build; broken references leave their
 * curve out and fail the sketch.
 */
import { beforeAll, expect, test } from "vitest";
import { arc, circle, cylinder, distance, drawing, edge, extrude, horizontal, line, offset, plane, project, rect, sketch, vertical, anglePlane, axis, type Body, type Profile } from "../src/index.ts";
import { beginBuild, currentTrace, describe, FeatureCache, pick, pickRegion } from "../src/runtime.ts";
import type { Frame } from "../src/feature.ts";
import { oc, subShapes } from "../src/oc.ts";
import { projectEdge } from "../src/project.ts";
import { loadGCS, loadOC } from "./oc.ts";

beforeAll(() => Promise.all([loadOC(), loadGCS()]));

const volume = (b: Body) => {
  const o = oc();
  const g = new o.GProp_GProps();
  o.BRepGProp.VolumeProperties(b.topo.shape, g, false, false, false);
  return g.Mass();
};
const last = () => currentTrace().at(-1)!;
const solvedPoints = (s: { profile: Profile }) => (s.profile.kind === "drawing" ? s.profile.solution!.points : {});
const kinds = (s: { profile: Profile }) => (s.profile.kind === "drawing" ? Object.fromEntries(Object.entries(s.profile.curves).map(([id, c]) => [id, c.kind])) : {});

/** A box w by 24 by 10 on XY. */
const box = (w: number) => extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [w, 24] }) }, { name: "base", variable: true }), distance: 10 }, { name: "b", variable: true });

const outline = (b: Body) =>
  drawing({
    points: {},
    curves: { edge1: project(b, edge(b.end, b.side["front"]!)), edge2: project(b, edge(b.end, b.side["right"]!)), edge3: project(b, edge(b.end, b.side["back"]!)), edge4: project(b, edge(b.end, b.side["left"]!)) },
  });

test("a face's edges project into curves that close a region, named by their ids", () => {
  beginBuild({ lenient: true });
  const b = box(40);
  const s = sketch({ plane: plane("XY", 30), profile: outline(b) }, { name: "s", variable: true });
  expect(last().status).toBe("ok");
  expect(kinds(s)).toEqual({ edge1: "line", edge2: "line", edge3: "line", edge4: "line" });
  expect(s.regions.map((_, i) => String(pickRegion(s, i)))).toEqual(['s.bounded("edge1", "edge2", "edge3", "edge4")']);
  const e = extrude({ sketch: s, distance: 2 }, { name: "e", variable: true });
  expect(volume(e)).toBeCloseTo(40 * 24 * 2, 6);
  expect(e.topo.faceHist.flatMap((h) => [...h.keys()]).filter((k) => k.includes("side")).sort()).toEqual(["ref.e.side.edge1", "ref.e.side.edge2", "ref.e.side.edge3", "ref.e.side.edge4"]);
  const front = solvedPoints(s);
  expect([front["edge1.start"], front["edge1.end"]].map((p) => p![1])).toEqual([0, 0]);
  expect([front["edge1.start"], front["edge1.end"]].map((p) => p![0]).sort((a, c) => a - c)).toEqual([0, 40]);
  // Nothing is free: projected geometry is where it is.
  expect(s.profile.kind === "drawing" && s.profile.solution!.dof).toBe(0);
});

test("what is constrained to projected points follows the model; what isn't stays", () => {
  const made = (w: number) => {
    const b = box(w);
    // The corner of the box at x = w, from whichever end of the front edge that is.
    return sketch(
      {
        plane: plane("XY"),
        profile: drawing({
          points: { p: [30, -8], q: [5, -8], m: [w / 2, 12] },
          curves: { edge1: project(b, edge(b.end, b.side["front"]!)), edge2: project(b, edge(b.end, b.side["right"]!)), brace: line("p", "q"), hole: circle("m", 3) },
          constraints: [horizontal("brace"), distance("p", "edge1", 6), distance("p", "edge2", 4), distance("q", "m", 20)],
        }),
      },
      { name: "s", variable: true },
    );
  };
  for (const w of [40, 60]) {
    beginBuild({ lenient: true });
    const s = made(w);
    expect(last().message).toBeUndefined();
    const at = solvedPoints(s);
    expect(at["p"]![1]).toBeCloseTo(-6, 8);
    expect(Math.abs(at["p"]![0] - w)).toBeCloseTo(4, 8);
  }
});

test("a rebuild reuses the sketch while the projected edges are where they were", () => {
  const cache = new FeatureCache();
  const build = (w: number, h: number) => {
    beginBuild({ lenient: true, cache });
    const base = sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [w, 24] }) }, { name: "base", variable: true });
    const b = extrude({ sketch: base, distance: h }, { name: "b", variable: true });
    return sketch({ plane: plane("XY"), profile: outline(b) }, { name: "s", variable: true });
  };
  const first = build(40, 10);
  expect(build(40, 10)).toBe(first);
  // A taller box: the sketch runs again, and gives the same, which is the earlier one.
  expect(build(40, 12)).toBe(first);
  expect(build(50, 12)).not.toBe(first);
});

test("circles project to circles, edge on to lines, tilted to ellipses", () => {
  beginBuild({ lenient: true });
  const c = cylinder({ radius: 5, height: 20 }, { name: "c", variable: true });
  const top = edge(c.end, c.side["wall"]!);
  const square = sketch({ plane: plane("XY"), profile: drawing({ curves: { edge1: project(c, top) } }) }, { name: "s1", variable: true });
  expect(kinds(square)).toEqual({ edge1: "circle" });
  expect(square.regions).toHaveLength(1);
  const side = sketch({ plane: plane("XZ"), profile: drawing({ curves: { edge1: project(c, top) } }) }, { name: "s2", variable: true });
  expect(kinds(side)).toEqual({ edge1: "line" });
  expect([solvedPoints(side)["edge1.start"], solvedPoints(side)["edge1.end"]].map((p) => p!.map((x) => +x.toFixed(6))).sort((a, d) => a[0]! - d[0]!)).toEqual([[-5, 20], [5, 20]]);
  const tilted = sketch({ plane: anglePlane({ axis: axis("X"), angle: 60, plane: plane("XY") }), profile: drawing({ curves: { edge1: project(c, top) } }) }, { name: "s3", variable: true });
  expect(kinds(tilted)).toEqual({ edge1: "curve" });
  expect(last().status).toBe("ok");
  expect(tilted.regions).toHaveLength(1);
  // An ellipse as wide as the circle and half as high.
  expect(tilted.regions[0]!.area).toBeCloseTo(Math.PI * 25 * Math.cos(Math.PI / 3), 6);
});

test("a projected arc is fixed, and offset curves keep their distance from it", () => {
  beginBuild({ lenient: true });
  const base = sketch(
    { plane: plane("XY"), profile: drawing({ points: { a: [0, 0], b: [20, 0], c: [20, 10], d: [0, 10], k: [20, 5] }, curves: { front: line("a", "b"), bend: arc("k", "b", "c"), back: line("c", "d"), left: line("d", "a") } }) },
    { name: "base", variable: true },
  );
  const b = extrude({ sketch: base, distance: 4 }, { name: "b", variable: true });
  const s = sketch(
    {
      plane: plane("XY", 4),
      profile: drawing({
        points: { p: [20, -2], q: [20, 12] },
        curves: { edge1: project(b, edge(b.end, b.side["bend"]!)), ring: arc("edge1.center", "p", "q") },
        constraints: [offset({ ring: "edge1" }, 3)],
      }),
    },
    { name: "s", variable: true },
  );
  expect(last().message).toBeUndefined();
  expect(kinds(s)).toEqual({ edge1: "arc", ring: "arc" });
  const at = solvedPoints(s);
  expect(at["edge1.center"]).toEqual([20, 5]);
  expect(Math.hypot(at["p"]![0] - 20, at["p"]![1] - 5)).toBeCloseTo(8, 8);
  expect(Math.hypot(at["q"]![0] - 20, at["q"]![1] - 5)).toBeCloseTo(8, 8);
});

test("a spline edge projects as a spline, along its axis as the circle it was cut with", () => {
  beginBuild({ lenient: true });
  const post = cylinder({ radius: 10, height: 30 }, { name: "post", variable: true });
  const bored = cylinder({ radius: 4, center: [0, 15], height: 40, plane: plane("YZ", -20), target: post, operation: "cut" }, { name: "bored", variable: true });
  const splines = subShapes(bored.topo.shape, "edge").filter((e) => describe(e, "edge").type === "other");
  expect(splines.length).toBeGreaterThan(0);
  const frame: Frame = { origin: [0, 0, 0], normal: [1, 0, 0], xDir: [0, 1, 0] };
  for (const e of splines) {
    const p = projectEdge(e, frame);
    expect(p.kind).toBe("curve");
    if (p.kind !== "curve" || p.segment.kind !== "spline") continue;
    for (const [x, y] of p.segment.poles) expect(Math.hypot(x, y - 15)).toBeLessThan(4.5);
    expect(Math.hypot(p.start[0], p.start[1] - 15)).toBeCloseTo(4, 5);
  }
  // The hole's outline on one side of the post, projected into a sketch: the circle it was cut with, to OCCT's precision.
  const all = subShapes(bored.topo.shape, "edge");
  const near = all.flatMap((e, i) => (splines.some((x) => x.IsSame(e)) && describe(e, "edge").centroid[0] > 0 ? [pick(bored, "edge", i)] : []));
  expect(near.length).toBeGreaterThan(0);
  const s = sketch({ plane: plane("YZ"), profile: drawing({ curves: Object.fromEntries(near.map((r, i) => [`edge${i + 1}`, project(bored, r)])) }) }, { name: "s", variable: true });
  expect(last().message).toBeUndefined();
  expect(s.regions).toHaveLength(1);
  // Integrated adaptively: OCCT's default quadrature is off by 2e-4 on a face bounded by splines of degree 6.
  const props = new (oc().GProp_GProps)();
  oc().BRepGProp.SurfaceProperties(s.regions[0]!.face, props, 1e-9, false);
  expect(props.Mass()).toBeCloseTo(Math.PI * 16, 6);
  expect(volume(extrude({ sketch: s, distance: 2 }))).toBeCloseTo(Math.PI * 32, 1);
});

test("a broken projection fails the sketch with its suggestion, which keeps the rest of the drawing", () => {
  beginBuild({ lenient: true });
  const b = box(40);
  const s = sketch(
    { plane: plane("XY"), profile: drawing({ points: { p: [1, 1] }, curves: { edge1: project(b, edge(b.end, b.side["nowhere"]!)), edge2: project(b, edge(b.end, b.side["right"]!)) } }) },
    { name: "s", variable: true },
  );
  const entry = last();
  expect(entry.status).toBe("broken");
  expect(entry.message).toContain("nothing matches");
  expect(entry.refs.map((r) => [r.param, r.status])).toEqual([["curves.edge1", "missing"], ["curves.edge2", "ok"]]);
  expect(s.broken).toBeDefined();
  expect(kinds(s)).toEqual({ edge2: "line" });
  // A sketch that can't be placed keeps no bodies.
  const lost = sketch({ plane: b.side["nowhere"]!, body: b, profile: outline(b) }, { name: "lost", variable: true });
  expect(lost.profile.kind === "drawing" && Object.keys(lost.profile.curves)).toEqual([]);
  expect(() => vertical("p")).not.toThrow();
});
