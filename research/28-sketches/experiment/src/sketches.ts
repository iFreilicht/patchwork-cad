/** The sketches of the experiments. */
import type { C, P, Sketch } from "./sketch.ts";

/** A rectangle from the fixed origin, w by h, its corners written roughly; `signed` dimensions as dx/dy. */
export function rect(w: number, h: number, signed = false): Sketch {
  return {
    points: { o: [0, 0], a: [w + 1.3, 0.7], b: [w - 0.4, h + 1.1], c: [0.6, h - 0.8] },
    fixed: ["o"],
    lines: { front: ["o", "a"], right: ["a", "b"], back: ["b", "c"], left: ["c", "o"] },
    constraints: [
      { kind: "horizontal", line: "front" },
      { kind: "horizontal", line: "back" },
      { kind: "vertical", line: "left" },
      { kind: "vertical", line: "right" },
      signed ? { kind: "dx", a: "o", b: "a", value: w } : { kind: "distance", a: "o", b: "a", value: w },
      signed ? { kind: "dy", a: "a", b: "b", value: h } : { kind: "distance", a: "a", b: "b", value: h },
    ],
  };
}

/** A triangle by its sides: base from the fixed origin along x, apex above it. */
export function triangle(base: number, s1: number, s2: number, apex: P): Sketch {
  return {
    points: { o: [0, 0], a: [base, 0], t: apex },
    fixed: ["o"],
    lines: { base: ["o", "a"], right: ["a", "t"], left: ["t", "o"] },
    constraints: [
      { kind: "horizontal", line: "base" },
      { kind: "distance", a: "o", b: "a", value: base },
      { kind: "distance", a: "a", b: "t", value: s1 },
      { kind: "distance", a: "t", b: "o", value: s2 },
    ],
  };
}

/** A slot of length l (between its centres) and radius r, tangent where its lines and arcs meet, as FreeCAD's endpoint tangency. */
export function slotAt(l: number, r: number): Sketch {
  const s = slot(l, r);
  return {
    ...s,
    constraints: [
      { kind: "tangentAt", a: "bottom", b: "right", point: "s2" },
      { kind: "tangentAt", a: "right", b: "top", point: "e2" },
      { kind: "tangentAt", a: "top", b: "left", point: "e1" },
      { kind: "tangentAt", a: "left", b: "bottom", point: "s1" },
      ...s.constraints.slice(4),
    ],
  };
}

/** The upper outer tangent of two circles, a belt: circle a of radius r1 fixed at the origin, b of radius r2 at d along x. */
export function belt(d: number, r1: number, r2: number): Sketch {
  return {
    points: { ca: [0, 0], cb: [d + 0.4, 0.3], t1: [0.5, r1 + 0.4], t2: [d - 0.3, r2 - 0.2] },
    fixed: ["ca"],
    lines: { top: ["t1", "t2"] },
    circles: { a: { center: "ca", radius: r1 + 0.3 }, b: { center: "cb", radius: r2 - 0.2 } },
    constraints: [
      { kind: "onCircle", point: "t1", circle: "a" },
      { kind: "onCircle", point: "t2", circle: "b" },
      { kind: "tangentAt", a: "top", b: "a", point: "t1", opposite: true },
      { kind: "tangentAt", a: "top", b: "b", point: "t2", opposite: true },
      { kind: "diameter", circle: "a", value: 2 * r1 },
      { kind: "diameter", circle: "b", value: 2 * r2 },
      { kind: "dx", a: "ca", b: "cb", value: d },
      { kind: "dy", a: "ca", b: "cb", value: 0 },
    ],
  };
}

/** A slot of length l (between its centres) and radius r, the left centre fixed at the origin, drawn counterclockwise. */
export function slot(l: number, r: number): Sketch {
  return {
    points: { c1: [0, 0], c2: [l, 0.5], s1: [0.3, -r], s2: [l - 0.2, -r + 0.4], e2: [l + 0.4, r], e1: [-0.3, r - 0.2] },
    fixed: ["c1"],
    lines: { bottom: ["s1", "s2"], top: ["e2", "e1"] },
    arcs: { right: { center: "c2", from: "s2", to: "e2" }, left: { center: "c1", from: "e1", to: "s1" } },
    constraints: [
      { kind: "tangent", line: "bottom", arc: "right" },
      { kind: "tangent", line: "top", arc: "right" },
      { kind: "tangent", line: "top", arc: "left" },
      { kind: "tangent", line: "bottom", arc: "left" },
      { kind: "horizontal", line: "bottom" },
      { kind: "radius", arc: "left", value: r },
      { kind: "radius", arc: "right", value: r },
      { kind: "dx", a: "c1", b: "c2", value: l },
    ],
  };
}

/** Two lines from the fixed origin, the arm at `angle` from the base. */
export function hinge(angle: number): Sketch {
  return {
    points: { o: [0, 0], a: [40, 0], b: [30 * Math.cos(angle) + 1, 30 * Math.sin(angle) - 1] },
    fixed: ["o"],
    lines: { base: ["o", "a"], arm: ["o", "b"] },
    constraints: [
      { kind: "horizontal", line: "base" },
      { kind: "distance", a: "o", b: "a", value: 40 },
      { kind: "distance", a: "o", b: "b", value: 30 },
      { kind: "angle", a: "base", b: "arm", value: angle },
    ],
  };
}

/** `n` rectangles in a row, each dimensioned and placed from the last: 4n lines, all one system. */
export function rects(n: number, dims = true): Sketch {
  const s: Sketch & { lines: Record<string, [string, string]> } = { points: { o: [0, 0] }, fixed: ["o"], lines: {}, constraints: [] };
  for (let i = 0; i < n; i++) {
    const x = i * 50;
    const k = (n: string) => `${n}${i}`;
    Object.assign(s.points, { [k("p")]: [x + 0.5, 0.3], [k("a")]: [x + 40.4, -0.2], [k("b")]: [x + 39.7, 24.6], [k("c")]: [x - 0.3, 23.5] });
    Object.assign(s.lines, { [k("front")]: [k("p"), k("a")], [k("right")]: [k("a"), k("b")], [k("back")]: [k("b"), k("c")], [k("left")]: [k("c"), k("p")] });
    const cs: C[] = [
      { kind: "horizontal", line: k("front") },
      { kind: "horizontal", line: k("back") },
      { kind: "vertical", line: k("left") },
      { kind: "vertical", line: k("right") },
    ];
    if (dims) cs.push({ kind: "dx", a: k("p"), b: k("a"), value: 40 }, { kind: "dy", a: k("a"), b: k("b"), value: 24 }, { kind: "dx", a: i ? `a${i - 1}` : "o", b: k("p"), value: 10 }, { kind: "dy", a: "o", b: k("p"), value: 0 });
    s.constraints.push(...cs);
  }
  return s;
}

