/**
 * STEP bodies (research/21, "Files as modules"): a STEP file's bytes or text as a body whose faces
 * are named by their centroids, used by features as any other, reused while its bytes are the same.
 */
import { drawCircle, drawRectangle, measureVolume, type Shape3D } from "replicad";
import { beforeAll, expect, test } from "vitest";
import { edge, extrude, fillet, plane, rect, sketch, step, type Body } from "../src/index.ts";
import { beginBuild, currentTrace, describe, FeatureCache, pick } from "../src/runtime.ts";
import type { Vec } from "../src/geom.ts";
import { loadOC } from "./oc.ts";

let block: Uint8Array;

beforeAll(async () => {
  await loadOC();
  // A 40 × 20 × 10 block with a bore of radius 5 through it, written by replicad, as a CAD program would.
  const solid = (drawRectangle(40, 20).sketchOnPlane().extrude(10) as Shape3D).cut(drawCircle(5).sketchOnPlane().extrude(10) as Shape3D);
  block = new Uint8Array(await solid.blobSTEP().arrayBuffer());
});

const volume = (b: Body) => measureVolume(b.shape as Parameters<typeof measureVolume>[0]);
const faceNear = (b: Body, to: Vec) => {
  const d = (i: number) => {
    const c = describe(b.topo.faces[i]!, "face").centroid;
    return Math.hypot(c[0] - to[0], c[1] - to[1], c[2] - to[2]);
  };
  return b.topo.faces.map((_, i) => i).reduce((a, i) => (d(i) < d(a) ? i : a));
};

test("a STEP file is a body, its faces named by their centroids", () => {
  beginBuild({ lenient: false });
  const part = step({ file: block }, { name: "part", variable: true });
  expect(volume(part)).toBeCloseTo(40 * 20 * 10 - Math.PI * 25 * 10, 3);
  // Four sides, top, bottom and the bore.
  expect(part.topo.faces).toHaveLength(7);
  expect(String(pick(part, "face", faceNear(part, [0, 0, 10])))).toBe("part.faceAt([0, 0, 10])");
  expect(currentTrace()).toMatchObject([{ type: "step", name: "part", status: "ok", results: [part] }]);
  // Its text reads the same.
  expect(volume(step({ file: new TextDecoder().decode(block) }))).toBeCloseTo(volume(part), 6);
});

test("features use a STEP body as any other: a join onto it, and a fillet of its edges by their names", () => {
  beginBuild({ lenient: false });
  const part = step({ file: block }, { name: "part", variable: true });
  const boss = extrude({ sketch: sketch({ plane: plane("XY", 10), profile: rect({ from: [10, -5], to: [18, 5] }) }), distance: 5, operation: "join", target: part }, { name: "boss" });
  expect(volume(boss)).toBeCloseTo(volume(part) + 8 * 10 * 5, 3);
  const front = pick(part, "face", faceNear(part, [0, -10, 5]));
  const topRef = pick(part, "face", faceNear(part, [0, 0, 10]));
  const rounded = fillet({ body: boss, edges: [edge(topRef, front)], radius: 1 }, { name: "fillet1" });
  expect(currentTrace().at(-1)).toMatchObject({ status: "ok" });
  expect(volume(rounded)).toBeLessThan(volume(boss));
});

test("what isn't a STEP file fails the feature, and a lenient build goes on with an empty body", () => {
  beginBuild({ lenient: true });
  for (const [file, message] of [
    [new TextEncoder().encode("solid cube\nendsolid"), "file: it isn't a STEP file"],
    [new TextEncoder().encode("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"), "file: the STEP file has no shapes with faces"],
    [undefined, "file: expected a STEP file's bytes or text, got nothing"],
  ] as const) {
    const made = step({ file: file as never });
    expect(currentTrace().at(-1)).toMatchObject({ status: "failed", message });
    expect(made.topo.faces).toHaveLength(0);
  }
});

test("the same bytes are read once, in the first build", () => {
  const cache = new FeatureCache();
  const run = (file: Uint8Array) => {
    beginBuild({ lenient: true, cache });
    return step({ file }, { name: "part" });
  };
  const first = run(block);
  expect(run(block)).toBe(first);
  expect(currentTrace().at(-1)!.cached).toBe(true);
  expect(run(block.slice())).not.toBe(first);
});
