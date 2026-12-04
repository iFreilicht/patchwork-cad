/** thread: a modelled thread, a 60° V groove swept along a helix and cut, into a shaft or out of a hole. */
import { beforeAll, expect, test } from "vitest";
import { chamfer, circle, edge, extrude, hole, move, plane, rect, sketch, thread, type Body } from "../src/index.ts";
import { beginBuild, currentTrace, pick, threadsOf } from "../src/runtime.ts";
import { isValid } from "../src/ops.ts";
import { oc } from "../src/oc.ts";
import { loadOC } from "./oc.ts";

beforeAll(loadOC);

const volume = (b: Body) => {
  const o = oc();
  const g = new o.GProp_GProps();
  o.BRepGProp.VolumeProperties(b.topo.shape, g, false, false, false);
  return g.Mass();
};
const names = (b: Body) => b.topo.faces.map((_, i) => String(pick(b, "face", i)));
/** The groove's volume over `turns` turns: its V's area, below the face, round the circle at `radius`. */
const groove = (pitch: number, depth: number, radius: number, length: number) => depth * depth * Math.tan(Math.PI / 6) * 2 * Math.PI * radius * (length / pitch);

test("an external thread cuts a groove into a shaft, its flanks named", () => {
  beginBuild({ lenient: false });
  const shaft = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 5 }) }), distance: 12 }, { name: "shaft" });
  const t0 = performance.now();
  const m10 = thread({ body: shaft, face: shaft.side["c"]!, pitch: 1.5 }, { name: "m10" });
  expect(performance.now() - t0).toBeLessThan(20_000);
  expect(isValid(m10.topo.shape)).toBe(true);
  const d = 0.6134 * 1.5;
  // The groove's V is about d² tan 30° in area, round a circle a bit inside the face; its ends run out.
  const cut = volume(shaft) - volume(m10);
  expect(cut).toBeGreaterThan(0.8 * groove(1.5, d, 5 - d / 3, 12 - 1.5));
  expect(cut).toBeLessThan(1.1 * groove(1.5, d, 5 - d / 3, 12));
  expect(names(m10).some((n) => n.startsWith("ref.m10.side.flank"))).toBe(true);
});

test("an internal thread cuts out of a hole; a left-hand one turns the other way", () => {
  beginBuild({ lenient: false });
  const block = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [-10, -10], to: [10, 10] }) }), distance: 10 }, { name: "block" });
  const bore = hole({ body: block, face: block.end, diameter: 8.4, extent: "through" }, { name: "bore" });
  const tapped = thread({ body: bore, face: bore.side["wall"]!, pitch: 1.25, lefthand: true }, { name: "tapped" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
  expect(isValid(tapped.topo.shape)).toBe(true);
  // Out of the hole: the groove is about as large as an external one of that depth.
  const d = 0.5413 * 1.25;
  expect(volume(bore) - volume(tapped)).toBeGreaterThan(0.8 * groove(1.25, d, 4.2 + d / 3, 10 - 1.25));
  expect(volume(bore) - volume(tapped)).toBeLessThan(1.1 * groove(1.25, d, 4.2 + d / 3, 10));
});

test("a thread on a flat face, or with a pitch too fine for its depth, fails with why", () => {
  beginBuild({ lenient: true });
  const shaft = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 5 }) }), distance: 12 }, { name: "shaft" });
  thread({ body: shaft, face: shaft.end, pitch: 1 }, { name: "flat" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "face: a thread goes on a cylindrical face" });
  thread({ body: shaft, face: shaft.side["c"]!, pitch: 1, depth: 2 }, { name: "deep" });
  expect(currentTrace().at(-1)!.message).toMatch(/^depth: a groove 2 deep is wider than the pitch, 1/);
});

test("a cosmetic thread leaves the face as it is, and the body and its later versions carry it", () => {
  beginBuild({ lenient: false });
  const shaft = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 5 }) }), distance: 12 }, { name: "shaft" });
  const m10 = thread({ body: shaft, face: shaft.side["c"]!, pitch: 1.5, cosmetic: true }, { name: "m10" });
  expect(volume(m10)).toBeCloseTo(volume(shaft), 9);
  expect(threadsOf(m10)).toEqual([expect.objectContaining({ name: "m10", radius: 5, pitch: 1.5, length: 12, internal: false, lefthand: false })]);
  const moved = move({ body: m10, z: 10 }, { name: "moved" });
  expect(threadsOf(moved)[0]!.origin[2] - threadsOf(m10)[0]!.origin[2]).toBeCloseTo(10, 9);
  const chamfered = chamfer({ body: moved, edges: [edge(shaft.end, shaft.side["c"]!)], distance: 0.5 }, { name: "chamfered" });
  expect(threadsOf(chamfered).map((t) => t.name)).toEqual(["m10"]);
});
