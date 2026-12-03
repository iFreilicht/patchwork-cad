/** Patterns of features and instance patterns: features repeated where a pattern or a sketch's points put them. */
import { beforeAll, expect, test } from "vitest";
import { axis, circle, circularPattern, edge, extrude, fillet, hole, instancePattern, linearPattern, plane, points, rect, sketch, type Body } from "../src/index.ts";
import { describe } from "../src/geom.ts";
import { beginBuild, currentTrace, outline, pick } from "../src/runtime.ts";
import { isValid } from "../src/ops.ts";
import { oc, subShapes } from "../src/oc.ts";
import { loadOC } from "./oc.ts";

beforeAll(loadOC);

const volume = (b: Body) => {
  const o = oc();
  const g = new o.GProp_GProps();
  o.BRepGProp.VolumeProperties(b.topo.shape, g, false, false, false);
  return g.Mass();
};
const names = (b: Body) => b.topo.faces.map((_, i) => String(pick(b, "face", i)));
const round = (v: readonly number[]) => v.map((x) => Math.round(x * 1e6) / 1e6 + 0);
/** A 60 × 20 × 5 plate with a pin of radius 2 and height 4 on it at (5, 10), its top edge rounded. */
function pinned() {
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [60, 20] }) }, { name: "s1" }), distance: 5 }, { name: "plate" });
  const pin = extrude({ sketch: sketch({ plane: plate.end, body: plate, profile: circle({ center: [5, 10], radius: 2 }) }, { name: "s2" }), distance: 4, operation: "join", target: plate }, { name: "pin" });
  const rounded = fillet({ body: pin, edges: [edge(pin.end, pin.side["c"]!)], radius: 0.5 }, { name: "rounded" });
  return { plate, pin, rounded };
}

test("a linear pattern of an extrusion and its fillet repeats both, each instance named through the pattern", () => {
  beginBuild({ lenient: false });
  const { plate, pin, rounded } = pinned();
  const pins = linearPattern({ body: rounded, features: [pin, rounded], count: 3, x: 20 }, { name: "pins" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok", inputs: [rounded] });
  expect(isValid(pins.topo.shape)).toBe(true);
  expect(volume(pins) - volume(plate)).toBeCloseTo(3 * (volume(rounded) - volume(plate)), 4);
  const all = names(pins);
  for (const n of ["ref.pin.end", "ref.pins.copy2.pin.end", "ref.pins.copy3.pin.end", "ref.pins.copy3.rounded.face(edge(ref.pins.copy3.pin.end, ref.pins.copy3.pin.side.c))"]) expect(all).toContain(n);
  const third = pins.topo.faces[all.indexOf("ref.pins.copy3.pin.end")]!;
  expect(round(describe(third, "face").centroid)).toEqual([45, 10, 9]);
  // The instances' faces are a body's like any other: a later fillet takes them.
  // The foot of the second pin, where it was joined: named as its extrusion's start, as the pin's own is.
  const second = pins.of("copy2").of("pin");
  fillet({ body: pins, edges: [edge(second.side["c"]!, second.start)], radius: 0.5 }, { name: "foot" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
});

test("a circular pattern of a hole moves its centre round the plate's face", () => {
  beginBuild({ lenient: false });
  const disc = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 20 }) }), distance: 4 }, { name: "disc" });
  const bore = hole({ body: disc, face: disc.end, center: [12, 0], diameter: 3, extent: "through" }, { name: "bore" });
  const bores = circularPattern({ body: bore, features: [bore], axis: axis("Z"), count: 4 }, { name: "bores" });
  expect(volume(disc) - volume(bores)).toBeCloseTo(4 * Math.PI * 2.25 * 4, 4);
  const walls = names(bores).flatMap((n, i) => (n.endsWith("side.wall") ? [round(describe(bores.topo.faces[i]!, "face").centroid).map((x) => Math.round(x))] : []));
  expect(walls.map(([x, y]) => [x, y]).sort()).toEqual([[-12, 0], [0, -12], [0, 12], [12, 0]].sort());
});

test("an instance pattern repeats a body or features at a sketch's points, relative to its origin, named by the points", () => {
  beginBuild({ lenient: false });
  const { plate, pin, rounded } = pinned();
  // Irregular places, relative to the pin's: o is where it is.
  const spots = sketch({ plane: plane("XY"), profile: points({ o: [5, 10], a: [22, 4], b: [31, 15], c: [52, 9] }) }, { name: "spots" });
  // Points are drawn as crosses.
  expect(outline(spots)).toHaveLength(8);
  const pins = instancePattern({ body: rounded, features: [pin, rounded], sketch: spots, origin: "o" }, { name: "pins" });
  expect(volume(pins) - volume(plate)).toBeCloseTo(4 * (volume(rounded) - volume(plate)), 4);
  const all = names(pins);
  expect(all).toContain("ref.pins.b.pin.end");
  expect(round(describe(pins.topo.faces[all.indexOf("ref.pins.b.pin.end")]!, "face").centroid)).toEqual([31, 15, 9]);
  // Only some points, and of a body.
  const block = extrude({ sketch: sketch({ plane: plane("XY", 30), profile: rect({ from: [0, 0], to: [4, 4] }) }), distance: 2 }, { name: "block" });
  const blocks = instancePattern({ body: block, sketch: spots, origin: "o", at: ["a", "c"] }, { name: "blocks" });
  expect(subShapes(blocks.topo.shape, "solid")).toHaveLength(3);
  expect(names(blocks)).toContain("ref.blocks.c.block.end");
});

test("a pattern repeats features of its body's history on the body as it is, also before later features", () => {
  beginBuild({ lenient: false });
  const { plate, pin, rounded } = pinned();
  // The pin alone, repeated on the body with its fillet: the copies have none.
  const pins = linearPattern({ body: rounded, features: [pin], count: 3, x: 20 }, { name: "pins" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
  const pinVolume = Math.PI * 4 * 4;
  expect(volume(pins)).toBeCloseTo(volume(rounded) + 2 * pinVolume, 4);
  expect(names(pins)).toContain("ref.pins.copy2.pin.end");
  expect(names(pins)).toContain(`ref.rounded.face(edge(ref.pin.end, ref.pin.side.c))`);
  void plate;
});

test("patterns of features that can't be repeated fail with why", () => {
  beginBuild({ lenient: true });
  const { plate, pin, rounded } = pinned();
  const other = extrude({ sketch: sketch({ plane: plane("XY", 50), profile: rect({ from: [0, 0], to: [5, 5] }) }), distance: 2 }, { name: "other" });
  linearPattern({ body: other, features: [pin], count: 2, x: 20 }, { name: "elsewhere" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "body: other isn't made from pin: a pattern repeats features in its body's history" });
  const edgy = fillet({ body: rounded, edges: [edge(plate.side["front"]!, plate.side["right"]!)], radius: 1 }, { name: "edgy" });
  linearPattern({ body: edgy, features: [pin, rounded, edgy], count: 2, x: 20 }, { name: "again" });
  expect(currentTrace().at(-1)!.message).toMatch(/^features: edgy's edge edge\(ref\.plate\.side\.front, ref\.plate\.side\.right\) touches none of the repeated features/);
  const spots = sketch({ plane: plane("XY"), profile: points({ o: [0, 0] }) }, { name: "spots" });
  instancePattern({ body: edgy, sketch: spots, origin: "x" }, { name: "nowhere" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: 'origin: spots has no point "x"; its points are o' });
  // A pin pattern that runs off the plate still joins: its instance stands apart.
  linearPattern({ body: rounded, features: [pin, rounded], count: 2, x: 100 }, { name: "far" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
});
