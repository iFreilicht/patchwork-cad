/**
 * Pieces named by the faces they touch (research/24-piece-names.md): a block whose front face a
 * round notch splits in two, rebuilt after edits.
 */
import { beforeAll, expect, test } from "vitest";
import { any, circle, edge, extrude, plane, polygon, ref, sketch, type Body, type Profile } from "../src/index.ts";
import { describe } from "../src/geom.ts";
import { Ref, resolve } from "../src/refs.ts";
import { beginBuild, currentTrace, pick, pickCode, type BuildOptions } from "../src/runtime.ts";
import { oc, type Shape } from "../src/oc.ts";
import { alongEdge } from "../src/topo.ts";
import { loadOC } from "./oc.ts";

beforeAll(loadOC);

interface P {
  x1: number;
  /** The notch's centre x; its circle lies 2 below the front, so that its seam is outside the block. */
  a: number;
  /** A second, smaller notch cut first, at this x. */
  first?: number;
  /** A notch cut after the first, at this x. */
  after?: number;
  clockwise?: boolean;
}

function outline({ x1, clockwise }: P): Profile {
  if (!clockwise) return polygon({ front: [0, 0], right: [x1, 0], back: [x1, 40], left: [0, 40] });
  return { kind: "polygon", points: [[x1, 0], [0, 0], [0, 40], [x1, 40]], ids: ["front", "left", "back", "right"] };
}

function build(p: P, options: BuildOptions = { lenient: false }): Body {
  beginBuild(options);
  const block = extrude({ sketch: sketch({ plane: plane("XY"), profile: outline(p) }), distance: 20 }, { name: "block" });
  const cut = (name: string, x: number, r: number, target: Body) => extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [x, -2], radius: r }) }), operation: "cut", target, extent: "through" }, { name });
  const notched = cut("notch", p.a, 8, p.first === undefined ? block : cut("notch2", p.first, 3, block));
  return p.after === undefined ? notched : cut("notch3", p.after, 3, notched);
}

const base: P = { x1: 60, a: 30 };
const front = ref["block"]!.side["front"]!;
const right = ref["block"]!.side["right"]!;

/** The faces a reference names in `b`, by the x of their centroids. */
function xs(b: Body, r: Ref, multi = true): number[] | string {
  const res = resolve(b.topo, r, multi);
  if ("ok" in res) return res.ok.map((f) => Math.round(describe(f, "face").centroid[0])).sort((x, y) => x - y);
  return "missing" in res ? `missing: ${res.missing}` : `ambiguous: ${res.why}`;
}

/** The piece of the front face right of the notch. */
const rightPiece = (b: Body) => b.topo.faces.findIndex((f) => {
  const d = describe(f, "face");
  return d.type === "plane" && Math.abs(d.centroid[1]) < 1e-6 && d.centroid[0] > 38;
});

test("a pick of a piece writes the face only it touches, without coordinates", () => {
  const b = build(base);
  expect(String(pick(b, "face", rightPiece(b)))).toBe("ref.block.side.front.beside(ref.block.side.right)");
  expect(pickCode(b, "face", rightPiece(b), [])).not.toContain("near");
});

test("the name follows the piece when the outline is drawn the other way round", () => {
  const named = front.beside(right);
  expect(xs(build(base), named)).toEqual([49]);
  expect(xs(build({ ...base, clockwise: true }), named)).toEqual([49]);
});

// The piece right of notch2 touched the right side when notch2 split the front, and notch split it
// later: the name can't tell this from a split after the one it was made at. The point the
// reference resolved to before tells that the piece by the right side is meant.
test("a notch cut before the one a name was made at adds its pieces, which the point it was at reports", () => {
  const b = build({ ...base, first: 10 });
  expect(xs(b, front.beside(right))).toEqual([17, 49]);
  const res = resolve(b.topo, new Ref("face", front.beside(right).names, [49, 0, 10]), true);
  expect(res).toMatchObject({ why: "ref.block.side.front.beside(ref.block.side.right) names 2 pieces, and the one at 49, 0, 10 more likely" });
  expect("suggestion" in res && res.suggestion?.map((f) => Math.round(describe(f, "face").centroid[0]))).toEqual([49]);
});

test("a drawing direction doesn't change the pieces' numbers", () => {
  const number = (b: Body) => [...b.topo.faceHist[rightPiece(b)]!.keys()];
  expect(number(build({ ...base, clockwise: true }))).toEqual(number(build(base)));
});

test("a split after the one a name was made at keeps all pieces; one face can't take both", () => {
  const b = build({ ...base, after: 50 });
  expect(xs(b, front.beside(right))).toEqual([43, 56]);
  // Together they are where the piece was.
  expect(resolve(b.topo, new Ref("face", front.beside(right).names, [49, 0, 10]), true)).toMatchObject({ ok: [expect.anything(), expect.anything()] });
  expect(xs(b, front.beside(right), false)).toBe("ambiguous: 2 entities match ref.block.side.front.beside(ref.block.side.right)");
});

test("a face that more than one piece touched tells none apart", () => {
  expect(xs(build(base), front.beside(ref["block"]!.end))).toBe("ambiguous: ref.block.side.front.beside(ref.block.end) names 2 pieces, which other faces than these tell apart");
});

test("a piece that no longer touches its face is missing, and the point it was at suggests what it was split from", () => {
  const b = build({ ...base, x1: 36 });
  const res = resolve(b.topo, new Ref("face", front.beside(right).names, [49, 0, 10]), false);
  expect(res).toMatchObject({ missing: "nothing matches ref.block.side.front.beside(ref.block.side.right)" });
  expect("suggestion" in res && res.suggestion?.map((f) => Math.round(describe(f, "face").centroid[0]))).toEqual([11]);
});

test("a number inside a name is checked by the point the reference resolved to", () => {
  const b = build(base);
  const wall = ref["notch"]!.side["c"]!;
  const at = (k: number) => edge(front.piece(ref["notch"]!, k), wall);
  const edgeOf = (r: Ref) => (resolve(b.topo, r, false) as { ok: Shape[] }).ok[0]!;
  const leftK = [1, 2].find((k) => describe(edgeOf(at(k)), "edge").centroid[0] < 30)!;
  const rightEdge = edgeOf(at(3 - leftK));
  const near = describe(rightEdge, "edge").centroid;
  expect(resolve(b.topo, new Ref("edge", at(3 - leftK).names, near), false)).toMatchObject({ ok: [expect.anything()], pieces: true });
  const wrong = resolve(b.topo, new Ref("edge", at(leftK).names, near), false);
  expect(wrong).toMatchObject({ why: `piece ${leftK} of notch is no longer the one nearest to ${near.map((x) => +x.toFixed(3)).join(", ")}` });
  expect("suggestion" in wrong && wrong.suggestion?.[0]?.IsSame(rightEdge)).toBe(true);
});

test("a sketch on a face that a later edit split takes any of its pieces, which lie in one plane", () => {
  const b = build({ ...base, after: 50 });
  beginBuild({ lenient: true });
  const s = sketch({ plane: front.beside(right), body: b, profile: circle({ center: [45, 10], radius: 1 }) }, { name: "s" });
  expect(s.frame.normal.map((x) => Math.round(x) + 0)).toEqual([0, -1, 0]);
  // With a face in another plane, it is ambiguous.
  sketch({ plane: any(front.beside(right), right), body: b, profile: circle({ center: [45, 10], radius: 1 }) }, { name: "t" });
  expect(currentTrace().at(-1)).toMatchObject({ name: "t", status: "broken", message: "3 entities match any(ref.block.side.front.beside(ref.block.side.right), ref.block.side.right)" });
});

test("a build reports where a reference to a piece resolved, and the next checks its number by that point", () => {
  const sketchOn = (k: number, options: BuildOptions) => {
    const b = build(base, options);
    sketch({ plane: front.piece(ref["notch"]!, k), body: b, profile: circle({ center: [45, 10], radius: 1 }) }, { name: "s" });
    return currentTrace().at(-1)!;
  };
  const right = [1, 2].find((k) => sketchOn(k, { lenient: true }).refs[0]!.point!.at![0] > 30)!;
  const { point } = sketchOn(right, { lenient: true }).refs[0]!;
  expect(point).toEqual({ key: `s ref.block.side.front.piece(ref.notch, ${right})`, at: [expect.closeTo(48.87, 2), expect.closeTo(0), expect.closeTo(10)] });
  // The same number with a point elsewhere, as if another piece had been numbered so.
  const moved = sketchOn(right, { lenient: true, points: { [point!.key]: [11, 0, 10] } });
  expect(moved).toMatchObject({ status: "broken", refs: [{ status: "ambiguous", message: `piece ${right} of notch is no longer the one nearest to 11, 0, 10`, suggestion: `ref.block.side.front.beside(ref.block.side.left)` }] });
  // Names without numbers report no point.
  const b = build(base, { lenient: true });
  sketch({ plane: ref["block"]!.end, body: b, profile: circle({ center: [45, 10], radius: 1 }) }, { name: "s" });
  expect(currentTrace().at(-1)!.refs[0]!.point).toBeUndefined();
});

test("pieces of an edge are numbered along it, from its start", () => {
  const o = oc();
  const line = (a: number, b: number) => new o.BRepBuilderAPI_MakeEdge(new o.gp_Pnt(a, 0, 0), new o.gp_Pnt(b, 0, 0)).Edge();
  const pieces = [line(6, 10), line(0, 2), line(2, 6)];
  const starts = (es: Shape[]) => es.map((e) => Math.round(describe(e, "edge").bboxMin[0]));
  expect(starts(alongEdge(line(0, 10), pieces))).toEqual([0, 2, 6]);
  expect(starts(alongEdge(line(0, 10).Reversed(), pieces))).toEqual([6, 2, 0]);
});
