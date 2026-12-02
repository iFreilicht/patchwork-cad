/**
 * Decals in the view (research/21, "Decal"): the image on the faces of a body that lie in the
 * decal's plane, clipped to its rectangle, which is exact on planar faces; a hole through the face
 * is a hole in the decal. The image is decoded here, once per image, never in the kernel.
 */
import type { MeshedShape, ShownDecal } from "../kernel/protocol.ts";
import { drawImage } from "./canvases.ts";

type V3 = [number, number, number];
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

const triangleNormal = (a: V3, b: V3, c: V3): V3 => {
  const [u, v] = [[b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]] as const;
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
};

/** A point of a triangle: where it is, and where in the decal's rectangle, from its middle. */
interface Corner {
  p: V3;
  s: number;
  t: number;
}

/** Clips a polygon to one side of a line of the rectangle: `value(c) <= limit` (Sutherland–Hodgman). */
function clip(poly: Corner[], value: (c: Corner) => number, limit: number): Corner[] {
  const out: Corner[] = [];
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length]!;
    const [va, vb] = [value(a) - limit, value(b) - limit];
    if (va <= 0) out.push(a);
    if ((va < 0 && vb > 0) || (va > 0 && vb < 0)) {
      const k = va / (va - vb);
      const lerp = (x: number, y: number) => x + (y - x) * k;
      out.push({ p: [lerp(a.p[0], b.p[0]), lerp(a.p[1], b.p[1]), lerp(a.p[2], b.p[2])], s: lerp(a.s, b.s), t: lerp(a.t, b.t) });
    }
  });
  return out;
}

/**
 * The triangles of decal `d` on `shape`: those of its faces that lie in the decal's plane and face
 * the way it does, clipped to its rectangle, with the image's coordinates (0 to 1, from its bottom
 * left). Empty if no face lies there, e.g. once a later feature cut it away.
 */
export function decalGeometry(shape: Pick<MeshedShape, "faces">, d: ShownDecal): { positions: number[]; uvs: number[] } {
  const { vertices, normals, triangles, faceGroups } = shape.faces;
  const positions: number[] = [];
  const uvs: number[] = [];
  const tolerance = 1e-4 * Math.max(1, d.width, d.height, ...d.center.map(Math.abs));
  const at = (i: number): V3 => [vertices[3 * i]!, vertices[3 * i + 1]!, vertices[3 * i + 2]!];
  const offset = (p: V3): V3 => [p[0] - d.center[0], p[1] - d.center[1], p[2] - d.center[2]];
  const groups = faceGroups?.length ? faceGroups : [{ start: 0, count: triangles.length, faceId: -1 }];
  for (const g of groups) {
    const indices = triangles.slice(g.start, g.start + g.count);
    // Its normals, or else its triangles' winding, say which way it faces.
    const facing = normals?.length
      ? indices.every((i) => dot([normals[3 * i]!, normals[3 * i + 1]!, normals[3 * i + 2]!], d.normal) > 0.999)
      : indices.length > 0 && dot(triangleNormal(at(indices[0]!), at(indices[1]!), at(indices[2]!)), d.normal) > 0;
    const inPlane = facing && indices.every((i) => Math.abs(dot(offset(at(i)), d.normal)) <= tolerance);
    if (!inPlane) continue;
    for (let k = 0; k + 2 < indices.length; k += 3) {
      let poly: Corner[] = [indices[k]!, indices[k + 1]!, indices[k + 2]!].map((i) => {
        const p = at(i);
        return { p, s: dot(offset(p), d.u), t: dot(offset(p), d.v) };
      });
      poly = clip(poly, (c) => c.s, d.width / 2);
      poly = clip(poly, (c) => -c.s, d.width / 2);
      poly = clip(poly, (c) => c.t, d.height / 2);
      poly = clip(poly, (c) => -c.t, d.height / 2);
      // A fan of the clipped polygon, which is convex.
      for (let j = 1; j + 1 < poly.length; j++)
        for (const c of [poly[0]!, poly[j]!, poly[j + 1]!]) {
          positions.push(...c.p);
          uvs.push(c.s / d.width + 0.5, c.t / d.height + 0.5);
        }
    }
  }
  return { positions, uvs };
}

export type DecalImage = { status: "loading" } | { status: "ready"; image: HTMLCanvasElement } | { status: "unavailable"; problem: string };

/**
 * Decals' images, decoded once per key (`ShownDecal.key`) as a canvas's are, an SVG drawn large;
 * `changed` is called when one is ready. Keys no decal has any more are dropped by `keep`.
 */
export function createDecalImages(changed: () => void): { get(d: ShownDecal): DecalImage; keep(keys: Set<string>): void } {
  const images = new Map<string, DecalImage>();
  return {
    get(d) {
      let state = images.get(d.key);
      if (state) return state;
      images.set(d.key, (state = { status: "loading" }));
      const svg = d.mimeType === "image/svg+xml" ? new TextDecoder().decode(d.image) : undefined;
      drawImage(d.image, d.mimeType, svg).then(
        ({ image }) => images.has(d.key) && (images.set(d.key, { status: "ready", image }), changed()),
        (error: unknown) => images.has(d.key) && (images.set(d.key, { status: "unavailable", problem: String((error as Error)?.message ?? error) }), changed()),
      );
      return state;
    },
    keep(keys) {
      for (const key of images.keys()) if (!keys.has(key)) images.delete(key);
    },
  };
}
