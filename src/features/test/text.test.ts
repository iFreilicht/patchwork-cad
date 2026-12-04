/**
 * Text of its own (research/21, "Text"): `text()` as a profile of glyph outlines in the registered
 * fonts, its size, lines, alignment, styles and centre, its loops named by line, and an extrusion of
 * its letters.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { measureVolume } from "replicad";
import { beforeAll, expect, test } from "vitest";
import { extrude, plane, registerFont, sketch, text, type Profile } from "../src/index.ts";
import { beginBuild, currentTrace, extentOf } from "../src/runtime.ts";
import { loadOC } from "./oc.ts";

beforeAll(async () => {
  await loadOC();
  // The devshell's fonts, which the editor bundles (flake.nix, CAD_FONTS).
  const dir = process.env["CAD_FONTS"];
  if (!dir) throw new Error("CAD_FONTS isn't set: run the tests inside `nix develop`");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ttf"))) registerFont(readFileSync(join(dir, file)));
});

const paths = (p: Profile) => (p.kind === "paths" ? p : (undefined as never));
const extent = (p: Profile) => {
  const e = extentOf(paths(p).paths)!;
  return { min: e.min.map((x) => +x.toFixed(3)), max: e.max.map((x) => +x.toFixed(3)), width: e.max[0] - e.min[0], height: e.max[1] - e.min[1] };
};

test("a text's glyphs are loops named by its line, its letters filled without their holes", () => {
  const p = paths(text("Ho"));
  expect(p.error).toBeUndefined();
  expect(p.warnings).toEqual([]);
  // H is one outline, o two: its outside and its hole.
  expect(p.paths.map((x) => x.id)).toEqual(["text.1", "text.2", "text.3"]);
  expect(p.fills).toEqual([{ loops: ["text.1", "text.2", "text.3"], rule: "nonzero" }]);
  beginBuild({ lenient: false });
  const s = sketch({ plane: plane("XY"), profile: text("Ho") });
  expect(s.regions.filter((r) => r.filled).map((r) => r.loops.join("+"))).toEqual(["text.1", "text.2"]);
  const letters = extrude({ sketch: s, regions: s.filled, distance: 2 });
  expect(measureVolume(letters.shape as Parameters<typeof measureVolume>[0])).toBeGreaterThan(0);
  expect(currentTrace().map((t) => t.status)).toEqual(["ok", "ok"]);
});

test("its size is the font size in model units, its middle at the centre, Liberation Sans by default", () => {
  // Liberation Sans's H is 1409 of its 2048 units to the em tall (its OS/2 sCapHeight).
  const h = extent(text("H", { size: 10 }));
  expect(h.height).toBeCloseTo(6.88, 2);
  expect((h.min[0]! + h.max[0]!) / 2).toBeCloseTo(0, 6);
  expect((h.min[1]! + h.max[1]!) / 2).toBeCloseTo(0, 6);
  expect(extent(text("H", { size: 20 })).height).toBeCloseTo(13.76, 2);
  const moved = extent(text("H", { center: [30, -5] }));
  expect((moved.min[0]! + moved.max[0]!) / 2).toBeCloseTo(30, 6);
  expect((moved.min[1]! + moved.max[1]!) / 2).toBeCloseTo(-5, 6);
  // Mono, bold and wider spacing make other outlines.
  expect(extent(text("iii", { font: "Liberation Mono" })).width).toBeGreaterThan(extent(text("iii")).width);
  expect(extent(text("H", { bold: true })).width).toBeGreaterThan(h.width);
  expect(extent(text("HH", { spacing: 5 })).width).toBeCloseTo(extent(text("HH")).width + 5, 6);
});

test("lines go down from the first, aligned with one another, and keep their spaces", () => {
  const two = paths(text("H\nI"));
  expect(new Set(two.paths.map((x) => x.id.split(".")[0]))).toEqual(new Set(["line1", "line2"]));
  // Two lines are a line height and an H tall.
  expect(extent(text("H\nH", { size: 10, lineHeight: 1.5 })).height).toBeCloseTo(15 + 6.88, 2);
  // A line of one outline is named by the line alone.
  const lineOf = (p: Profile, id: string) => extentOf(paths(p).paths.filter((x) => x.id === id || x.id.startsWith(`${id}.`)))!;
  const starts = (align: "start" | "middle" | "end") => {
    const p = text("HHHH\nH", { align });
    return [lineOf(p, "line1"), lineOf(p, "line2")];
  };
  const [a1, a2] = starts("start");
  expect(a2!.min[0]).toBeCloseTo(a1!.min[0], 6);
  const [m1, m2] = starts("middle");
  expect((m2!.min[0] + m2!.max[0]) / 2).toBeCloseTo((m1!.min[0] + m1!.max[0]) / 2, 1);
  const [e1, e2] = starts("end");
  expect(e2!.max[0]).toBeCloseTo(e1!.max[0], 1);
  // Two spaces are wider than one.
  expect(extent(text("H  H")).width).toBeGreaterThan(extent(text("H H")).width);
});

test("a font that isn't there is said so; text that can't be read fails the sketch, and an empty one draws nothing", () => {
  expect(paths(text("H", { font: "Roboto" })).warnings).toEqual(['text: "Roboto" isn\'t available: drawn in Liberation Serif']);
  expect(paths(text("<&>")).paths.length).toBeGreaterThan(0);
  expect(paths(text(42)).paths.length).toBeGreaterThan(0);
  expect(paths(text("")).warnings).toEqual(["the text draws nothing"]);
  for (const [options, error] of [
    [{ size: 0 }, "text(): size must be a length greater than 0, got 0"],
    [{ align: "left" }, 'text(): align must be one of start, middle, end, got "left"'],
    [{ font: "" }, 'text(): font must be a font family, got ""'],
    [{ center: [1] }, "text(): center must be [x, y], got [1]"],
  ] as const) {
    expect(paths(text("H", options as never)).error).toBe(error);
  }
  expect(paths(text(undefined as never)).error).toBe("text(): its text must be a string, got undefined");
  beginBuild({ lenient: true });
  sketch({ plane: plane("XY"), profile: text("H", { size: -1 }) });
  expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message: "text(): size must be a length greater than 0, got -1" });
});
