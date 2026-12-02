// Decals in the view (research/21-embedding.md, "Decal"): the faces of a body in the decal's plane,
// clipped to its rectangle, with the image's coordinates; other faces get nothing.
import { expect, test } from "vitest";
import { decalGeometry } from "../src/components/decals.ts";
import type { MeshedShape, ShownDecal } from "../src/kernel/protocol.ts";

/** A mesh of faces, each a list of triangles given by their corners, with the normal of each face. */
function mesh(faces: { triangles: [number, number, number][][]; normal: [number, number, number] }[]): Pick<MeshedShape, "faces"> {
  const vertices: number[] = [];
  const normals: number[] = [];
  const triangles: number[] = [];
  const faceGroups: { start: number; count: number; faceId: number }[] = [];
  faces.forEach((f, faceId) => {
    const start = triangles.length;
    for (const t of f.triangles)
      for (const p of t) {
        triangles.push(vertices.length / 3);
        vertices.push(...p);
        normals.push(...f.normal);
      }
    faceGroups.push({ start, count: triangles.length - start, faceId });
  });
  return { faces: { vertices, normals, triangles, faceGroups } };
}

/** A 10 × 10 square at height z, as two triangles, facing `normal`. */
const square = (z: number, normal: [number, number, number] = [0, 0, 1]) => ({
  triangles: [
    [[0, 0, z], [10, 0, z], [10, 10, z]],
    [[0, 0, z], [10, 10, z], [0, 10, z]],
  ] as [number, number, number][][],
  normal,
});

const decal = (over: Partial<ShownDecal> = {}): ShownDecal => ({ name: "decal1", key: "k", image: new Uint8Array(), mimeType: "image/png", center: [5, 5, 2], u: [1, 0, 0], v: [0, 1, 0], normal: [0, 0, 1], width: 4, height: 2, ...over });

/** Twice the area of the triangles, and the extent of their image coordinates. */
function measure({ positions, uvs }: { positions: number[]; uvs: number[] }) {
  let area = 0;
  for (let k = 0; k < positions.length; k += 9) {
    const [ax, ay, , bx, by, , cx, cy] = positions.slice(k, k + 9) as number[];
    area += Math.abs((bx! - ax!) * (cy! - ay!) - (cx! - ax!) * (by! - ay!)) / 2;
  }
  const us = uvs.filter((_, i) => i % 2 === 0);
  const vs = uvs.filter((_, i) => i % 2 === 1);
  return { area: +area.toFixed(9), u: [Math.min(...us), Math.max(...us)], v: [Math.min(...vs), Math.max(...vs)] };
}

test("a decal covers its rectangle of a face in its plane, and the image all of it", () => {
  const g = decalGeometry(mesh([square(2)]), decal());
  expect(measure(g)).toEqual({ area: 8, u: [0, 1], v: [0, 1] });
  // Every corner lies in the plane, within the rectangle.
  for (let k = 0; k < g.positions.length; k += 3) {
    expect(g.positions[k + 2]).toBe(2);
    expect(Math.abs(g.positions[k]! - 5)).toBeLessThanOrEqual(2 + 1e-9);
    expect(Math.abs(g.positions[k + 1]! - 5)).toBeLessThanOrEqual(1 + 1e-9);
  }
});

test("a decal over a face's edge is cut off there, and a turned one has its image turned", () => {
  // Half of it lies off the face, to the right.
  expect(measure(decalGeometry(mesh([square(2)]), decal({ center: [10, 5, 2] })))).toEqual({ area: 4, u: [0, 0.5], v: [0, 1] });
  // Turned by 90°: its width runs along y.
  const turned = decalGeometry(mesh([square(2)]), decal({ u: [0, 1, 0], v: [-1, 0, 0] }));
  const xs = turned.positions.filter((_, i) => i % 3 === 0);
  expect([Math.min(...xs), Math.max(...xs)]).toEqual([4, 6]);
});

test("faces in another plane or facing away get nothing, nor does a body without faces there", () => {
  const shape = mesh([square(0), square(2, [0, 0, -1]), square(3)]);
  expect(decalGeometry(shape, decal()).positions).toEqual([]);
  // The face at z = 3 does, once the decal lies there.
  expect(measure(decalGeometry(shape, decal({ center: [5, 5, 3] }))).area).toBe(8);
});

test("a hole in the face is a hole in the decal", () => {
  // A 10 × 10 face around a 2 × 2 hole in its middle, as four quads.
  const quad = (x0: number, y0: number, x1: number, y1: number): [number, number, number][][] => [
    [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0]],
    [[x0, y0, 0], [x1, y1, 0], [x0, y1, 0]],
  ];
  const holed = mesh([{ triangles: [...quad(0, 0, 10, 4), ...quad(0, 6, 10, 10), ...quad(0, 4, 4, 6), ...quad(6, 4, 10, 6)], normal: [0, 0, 1] }]);
  expect(measure(decalGeometry(holed, decal({ center: [5, 5, 0], width: 6, height: 6 }))).area).toBe(36 - 4);
});
