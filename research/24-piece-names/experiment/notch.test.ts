/**
 * A block whose front face a notch splits in two, rebuilt after edits: which identifier of the
 * piece right of the notch stays the same (research/24-piece-names.md, "When piece numbers change").
 */
import { setOC } from "replicad";
import init from "replicad-opencascadejs";
import { beforeAll, expect, test } from "vitest";
import { circle, extrude, plane, polygon, sketch, type Profile } from "@patchwork-cad/features";
import { beginBuild } from "@patchwork-cad/features/runtime";
import { identifiers, piecesOf } from "./schemes.ts";

beforeAll(async () => setOC(await init()));

interface P {
  /** The block's left and right x. */
  x0: number;
  x1: number;
  h: number;
  /** The notch's centre x; its circle lies 2 below the front, so that its seam is outside the block. */
  a: number;
  /** A second, smaller notch cut first, at this x. */
  second?: number;
  /** The outline drawn clockwise, with the same segment names. */
  clockwise?: boolean;
}

function outline({ x0, x1, clockwise }: P): Profile {
  if (!clockwise) return polygon({ front: [x0, 0], right: [x1, 0], back: [x1, 40], left: [x0, 40] });
  return { kind: "polygon", points: [[x1, 0], [x0, 0], [x0, 40], [x1, 40]], ids: ["front", "left", "back", "right"] };
}

function build(p: P) {
  beginBuild({ lenient: false });
  const v = (name: string) => ({ name, variable: true });
  const block = extrude({ sketch: sketch({ plane: plane("XY"), profile: outline(p) }, v("sketch1")), distance: p.h }, v("block"));
  const cut = (name: string, x: number, r: number, target: typeof block) => extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [x, -2], radius: r }) }, v(`${name}Sketch`)), operation: "cut", target, extent: "through" }, v(name));
  return cut("notch", p.a, 8, p.second === undefined ? block : cut("notch2", p.second, 3, block));
}

const base: P = { x0: 0, x1: 60, h: 20, a: 30 };
const right = ["ref.block.side.right"];

// Each edit, and the identifiers of the piece right of the notch that touches its wall; undefined if there is none.
const edits: [string, Partial<P>, ReturnType<typeof identifiers> | undefined][] = [
  ["base", {}, { occt: "notch#2", corner: 2, origin: 2, touches: right }],
  ["notch moved (x 30 → 20)", { a: 20 }, { occt: "notch#2", corner: 2, origin: 2, touches: right }],
  ["taller block (h 20 → 30)", { h: 30 }, { occt: "notch#2", corner: 2, origin: 2, touches: right }],
  ["block extruded downwards (h → -20)", { h: -20 }, { occt: "notch#2", corner: 2, origin: 2, touches: right }],
  ["block wider to the left (x0 → -30)", { x0: -30 }, { occt: "notch#2", corner: 2, origin: 2, touches: right }],
  // The library draws every loop counterclockwise before extruding it, so OCCT's order doesn't follow the drawing direction.
  ["outline drawn clockwise", { clockwise: true }, { occt: "notch#2", corner: 2, origin: 2, touches: right }],
  ["2nd notch first, left of it (x 10)", { second: 10 }, { occt: "notch2#2/notch#2", corner: 3, origin: 3, touches: right }],
  ["2nd notch first, right of it (x 50)", { second: 50 }, { occt: "notch2#1/notch#2", corner: 2, origin: 2, touches: [] }],
  ["block ends inside the notch (x1 → 36)", { x1: 36 }, undefined],
];

test.each(edits)("%s", (_, edit, expected) => {
  const p = { ...base, ...edit };
  const pieces = piecesOf(build(p), "ref.block.side.front");
  const piece = pieces.find((q) => q.centroid[0] > p.a && q.neighbours.has("ref.notch.side.c"));
  expect(piece && identifiers(piece, pieces)).toEqual(expected);
});

// Between two notches, no single face tells the piece apart; the two notches' walls together do.
test("the piece between two notches touches both walls, which no other piece does", () => {
  const pieces = piecesOf(build({ ...base, second: 50 }), "ref.block.side.front");
  const between = pieces.find((q) => q.centroid[0] > 30 && q.centroid[0] < 50)!;
  const others = pieces.filter((q) => q !== between);
  expect([...between.neighbours].filter((n) => n.startsWith("ref.notch")).sort()).toEqual(["ref.notch.side.c", "ref.notch2.side.c"]);
  expect(others.every((q) => !(q.neighbours.has("ref.notch.side.c") && q.neighbours.has("ref.notch2.side.c")))).toBe(true);
});
