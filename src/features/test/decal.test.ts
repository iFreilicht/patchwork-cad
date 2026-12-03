/**
 * Decals (research/21, "Decal"): an image's type and size from its header, the decal's rectangle on
 * a face's plane, and decals kept by later features.
 */
import { beforeAll, expect, test } from "vitest";
import { combine, copy, decal, extrude, fillet, move, plane, rect, sketch, type Body } from "../src/index.ts";
import { beginBuild, currentTrace, decalsOf, FeatureCache } from "../src/runtime.ts";
import { imageInfo } from "../src/image.ts";
import { edge } from "../src/refs.ts";
import { loadOC } from "./oc.ts";

beforeAll(loadOC);

const bytes = (...parts: (number[] | string)[]) => Uint8Array.from(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));
const be32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, n >>> 8];
const le24 = (n: number) => [n & 255, (n >>> 8) & 255, n >>> 16];

/** A PNG's signature and header: all the library reads of it. */
const png = (w: number, h: number) => bytes([0x89], "PNG\r\n\x1a\n", be32(13), "IHDR", be32(w), be32(h), [8, 6, 0, 0, 0]);

test("an image's type and size come from its header", () => {
  expect(imageInfo(png(200, 100))).toEqual({ type: "png", mimeType: "image/png", width: 200, height: 100 });
  // An APP0 segment before the frame's.
  const jpeg = bytes([0xff, 0xd8, 0xff, 0xe0, 0, 16], "JFIF\0", [1, 1, 0, 0, 1, 0, 1, 0, 0], [0xff, 0xc0, 0, 17, 8, 0, 30, 0, 40]);
  expect(imageInfo(jpeg)).toMatchObject({ type: "jpeg", width: 40, height: 30 });
  expect(imageInfo(bytes("GIF89a", le16(7), le16(9)))).toMatchObject({ type: "gif", width: 7, height: 9 });
  expect(imageInfo(bytes("RIFF", be32(0), "WEBPVP8X", be32(10), [0, 0, 0, 0], le24(639), le24(479)))).toMatchObject({ type: "webp", width: 640, height: 480 });
  expect(imageInfo('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 10"/>')).toMatchObject({ type: "svg", mimeType: "image/svg+xml", width: 30, height: 10 });
  expect(imageInfo(new TextEncoder().encode('<svg width="4mm" height="2mm"></svg>'))).toMatchObject({ type: "svg", width: 4, height: 2 });
  expect(() => imageInfo(bytes([0, 1, 2, 3]))).toThrow("it isn't a PNG, JPEG, GIF, WebP or SVG image");
  expect(() => imageInfo("hello")).toThrow("it isn't a PNG, JPEG, GIF, WebP or SVG image");
  expect(() => imageInfo("<svg></svg>")).toThrow("the SVG image has no size");
});

/** A 60 × 40 × 10 plate. */
const plate = () => extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [60, 40] }) }, { name: "sketch1" }), distance: 10 }, { name: "plate" });

test("a decal lies on the face's plane, its height from the image's aspect, turned about the face's normal", () => {
  beginBuild({ lenient: false });
  const p = plate();
  const label = png(200, 100);
  const labelled = decal({ body: p, face: p.end, image: label, width: 30, center: [20, 10], angle: 90 }, { name: "decal1" });
  expect(labelled).not.toBe(p);
  expect(decalsOf(p)).toEqual([]);
  const [d] = decalsOf(labelled);
  expect(d).toMatchObject({ name: "decal1", image: label, mimeType: "image/png", width: 30, height: 15 });
  // The top face's frame is the world's XY at z = 10.
  expect(d!.center.map((x) => +x.toFixed(9))).toEqual([20, 10, 10]);
  expect(d!.normal).toEqual([0, 0, 1]);
  expect(d!.u.map((x) => +x.toFixed(9) + 0)).toEqual([0, 1, 0]);
  expect(d!.v.map((x) => +x.toFixed(9) + 0)).toEqual([-1, 0, 0]);
  expect(currentTrace().at(-1)).toMatchObject({ type: "decal", status: "ok", inputs: [p], results: [labelled] });
});

test("later features keep a body's decals; a move moves them, and a cut keeps only the target's", () => {
  beginBuild({ lenient: false });
  const p = plate();
  const labelled = decal({ body: p, face: p.end, image: png(10, 10), width: 5 }, { name: "decal1" });
  const filleted = fillet({ body: labelled, edges: [edge(p.end, p.side["front"]!)], radius: 1 }, { name: "fillet1" });
  expect(decalsOf(filleted)).toEqual(decalsOf(labelled));
  const copied = copy({ body: filleted }, { name: "copy1" });
  expect(decalsOf(copied)).toEqual(decalsOf(filleted));
  const moved = move({ body: copied, z: 5 }, { name: "move1" });
  expect(decalsOf(moved)[0]!.center[2]).toBeCloseTo(15);
  const tool = decal({ body: moved, face: copied.of("plate").end, image: png(10, 10), width: 5 }, { name: "decal2" });
  expect(decalsOf(tool).map((d) => d.name)).toEqual(["decal1", "decal2"]);
  const joined = combine({ target: filleted, tools: [tool] }, { name: "combine1" });
  expect(decalsOf(joined).map((d) => d.name)).toEqual(["decal1", "decal1", "decal2"]);
  const boss = extrude({ sketch: sketch({ plane: plane("XY", 5), profile: rect({ from: [0, 0], to: [10, 10] }) }, { name: "sketch2" }), distance: 10 }, { name: "boss" });
  const marked = decal({ body: boss, face: boss.end, image: png(1, 1), width: 1 }, { name: "decal3" });
  const cut = combine({ target: labelled, tools: [marked], operation: "cut" }, { name: "combine2" });
  expect(decalsOf(cut).map((d) => d.name)).toEqual(["decal1"]);
});

test("a decal fails on a face that isn't planar, without an image, or without a width", () => {
  beginBuild({ lenient: true });
  const p = plate();
  const filleted = fillet({ body: p, edges: [edge(p.end, p.side["front"]!)], radius: 2 }, { name: "fillet1" });
  const fail = (params: Record<string, unknown>) => {
    const made = decal({ body: filleted, face: filleted.face(edge(p.end, p.side["front"]!)), image: png(10, 10), width: 5, ...params } as Parameters<typeof decal>[0]);
    return { made, entry: currentTrace().at(-1)! };
  };
  const curved = fail({});
  expect(curved.entry).toMatchObject({ status: "failed", message: "face: a decal lies on a planar face, and this one isn't" });
  // It passes its body through, as a failing feature does in a lenient build.
  expect(curved.made).toBe(filleted);
  expect(fail({ face: p.end, image: new Uint8Array([1, 2, 3]) }).entry.message).toBe("image: it isn't a PNG, JPEG, GIF, WebP or SVG image");
  expect(fail({ face: p.end, image: undefined }).entry.message).toBe("image: expected an image's bytes or an SVG's text, got nothing");
  expect(fail({ face: p.end, width: 0 }).entry.message).toBe("width: expected a length greater than 0, got 0");
});

test("a decal of the same bytes is reused by the next build", () => {
  const cache = new FeatureCache();
  const label = png(10, 10);
  const run = (image: Uint8Array) => {
    beginBuild({ lenient: true, cache });
    const p = plate();
    return decal({ body: p, face: p.end, image, width: 5 }, { name: "decal1" }) as Body;
  };
  const first = run(label);
  expect(run(label)).toBe(first);
  expect(currentTrace().at(-1)!.cached).toBe(true);
  // Other bytes, e.g. a new version of the file, are another decal.
  expect(run(png(10, 10))).not.toBe(first);
});
