/**
 * Planes and axes that features place, turn and mirror by: origin planes and axes, planar faces, a
 * sketch's straight lines, and the axes of straight or circular edges and cylindrical faces. And the
 * frames of faces and edges that joints connect by (research/27).
 */
import { add, cross, describe, dot, norm, scale, sub, unit, type Vec } from "./geom.ts";
import { oc, type Kind, type Shape } from "./oc.ts";
import { Body, expectBody, FeatureError, isDatum, pathsOf, Sketch, type FeatureContext, type Frame } from "./feature.ts";
import { endOf, type Point } from "./profile.ts";
import { Ref } from "./refs.ts";
import { drawingLines } from "./drawing.ts";

// ---------- planes ----------

const PLANES: Record<string, Frame> = {
  XY: { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] },
  XZ: { origin: [0, 0, 0], normal: [0, -1, 0], xDir: [1, 0, 0] },
  YZ: { origin: [0, 0, 0], normal: [1, 0, 0], xDir: [0, 1, 0] },
};

/** An origin plane, moved by `offset` along its normal. XZ faces -Y, so its sketch y axis is +Z. */
export function plane(name: "XY" | "XZ" | "YZ", offset = 0): Frame {
  const p = PLANES[name];
  if (!p) throw new Error(`plane(): unknown plane ${JSON.stringify(name)}`);
  return { ...p, origin: scale(p.normal, offset) };
}

/** The XY plane, as a sketch whose plane is broken lies in. */
export const XY: Frame = PLANES["XY"]!;

/**
 * Sketch frame on a planar face: the origin is the world origin projected onto the plane, x is
 * world X projected (world Y if X is normal to the face). Independent of the face's extent.
 */
export function frameOnFace(face: Shape): Frame {
  const o = oc();
  const ad = new o.BRepAdaptor_Surface(o.TopoDS.Face(face), true);
  if (ad.GetType() !== o.GeomAbs_SurfaceType.GeomAbs_Plane) throw new FeatureError("the sketch plane is not a planar face");
  const ax = ad.Plane().Axis();
  let n: Vec = [ax.Direction().X(), ax.Direction().Y(), ax.Direction().Z()];
  if (face.Orientation() === o.TopAbs_Orientation.TopAbs_REVERSED) n = scale(n, -1);
  const loc: Vec = [ax.Location().X(), ax.Location().Y(), ax.Location().Z()];
  ad.delete();
  const origin = scale(n, dot(n, loc));
  return { origin, normal: n, xDir: xAcross(n) };
}

export const isFrame = (x: unknown): x is Frame => typeof x === "object" && x !== null && "normal" in x && "xDir" in x;

/** World X across `z`, else world Y, as a sketch on a face has it. */
export const xAcross = (z: Vec): Vec => {
  const wx: Vec = Math.abs(z[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
  return unit(sub(wx, scale(z, dot(wx, z))));
};

/** Throws for a construction plane or axis that is broken, naming it. */
function brokenDatum(value: unknown, param: string): void {
  if (isDatum(value) && "broken" in value) throw new FeatureError(`${param}: ${value.name} is broken: ${value.broken}`);
}

const sameFrame = (a: Frame, b: Frame) => norm(sub(a.origin, b.origin)) < 1e-6 && norm(sub(a.normal, b.normal)) < 1e-9;

/**
 * The plane in parameter `param`: an origin plane, `plane("XY", 5)`, or a planar face of the body
 * in parameter `bodyParam`, whose pieces in one plane are one plane (research/24-piece-names.md).
 */
export function resolvePlane(value: unknown, body: unknown, param: string, bodyParam: string, ctx: FeatureContext): Frame {
  brokenDatum(value, param);
  if (isFrame(value)) return value;
  if (value instanceof Ref) {
    if (value.kind !== "face") throw new FeatureError(`${param}: a plane is an origin plane or a planar face, not an edge`);
    if (body === undefined) throw new FeatureError(`${bodyParam}: a plane on a face needs the face's body`);
    expectBody(body, bodyParam);
    const frames = (faces: Shape[]) => faces.map(frameOnFace);
    const [face] = ctx.resolve(body, param, value, (faces) => {
      try {
        const [first, ...rest] = frames(faces);
        return rest.every((f) => sameFrame(first!, f));
      } catch {
        return false;
      }
    });
    try {
      return frameOnFace(face!);
    } catch {
      throw new FeatureError(`${param}: the face isn't planar`);
    }
  }
  throw new FeatureError(`${param}: expected an origin plane, e.g. plane("XY"), or a planar face, got ${value === undefined ? "nothing" : typeof value}`);
}

// ---------- axes ----------

/** An axis: a point on it and its direction, e.g. an origin axis, `axis("Z")`. */
export interface Axis {
  origin: Vec;
  dir: Vec;
}

const AXES: Record<string, Vec> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

/** An origin axis, through the origin along X, Y or Z. */
export function axis(name: "X" | "Y" | "Z"): Axis {
  const dir = AXES[name];
  if (!dir) throw new Error(`axis(): unknown axis ${JSON.stringify(name)}`);
  return { origin: [0, 0, 0], dir };
}

const isVec = (v: unknown): v is Vec => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));

const isAxis = (x: unknown): x is Axis => typeof x === "object" && x !== null && "origin" in x && "dir" in x;

/** A straight segment of a sketch, as an axis, `sketch1.line("left")` (`Sketch.line`). */
export interface SketchLine {
  sketch: Sketch;
  line: string;
}

const isSketchLine = (x: unknown): x is SketchLine => typeof x === "object" && x !== null && "sketch" in x && "line" in x;

/** The straight segments of a sketch, by id, from where they start to where they end on its plane. */
export function sketchLines(sketch: Sketch): Map<string, [Point, Point]> {
  if (sketch.profile.kind === "drawing") return drawingLines(sketch.profile);
  const out = new Map<string, [Point, Point]>();
  for (const path of pathsOf(sketch.profile).paths) {
    let at = path.start;
    for (const s of path.segments) {
      const to = endOf(s.curve);
      if (s.curve.kind === "line" && !out.has(s.id) && Math.hypot(to[0] - at[0], to[1] - at[1]) > 1e-9) out.set(s.id, [at, to]);
      at = to;
    }
  }
  return out;
}

/** A point of a sketch's plane in world coordinates. */
export const onPlane = (frame: Frame, [x, y]: Point): Vec => add(frame.origin, add(scale(frame.xDir, x), scale(cross(frame.normal, frame.xDir), y)));

/**
 * The axis in parameter `param`: an origin axis, `axis("Z")`; a straight line of a sketch,
 * `sketch1.line("left")`, from its start to its end; or the axis of a straight or circular edge or
 * a cylindrical face of the body in parameter `bodyParam`, whose pieces on one line, circle or
 * cylinder are one axis.
 */
export function resolveAxis(value: unknown, body: unknown, param: string, bodyParam: string, ctx: FeatureContext): Axis {
  brokenDatum(value, param);
  if (value instanceof Ref) {
    if (body === undefined) throw new FeatureError(`${bodyParam}: an axis on an edge or a face needs its body`);
    expectBody(body, bodyParam);
    const shapes = ctx.resolve(body, param, value, oneConnector(value.kind));
    const piece = pieceOf(shapes[0]!, value.kind, "an axis");
    if (piece.type === "plane") throw new FeatureError(`${param}: a planar face has no axis; select a straight or circular edge or a cylindrical face`);
    return { origin: piece.origin, dir: piece.z };
  }
  if (isSketchLine(value)) {
    const { sketch, line } = value;
    if (!(sketch instanceof Sketch)) throw new FeatureError(`${param}: expected a sketch's line, e.g. sketch1.line("left")`);
    if (sketch.broken) throw new FeatureError(`${param}: sketch ${sketch.name} is broken: ${sketch.broken}`);
    const ends = sketchLines(sketch).get(line);
    if (!ends) {
      const lines = [...sketchLines(sketch).keys()];
      throw new FeatureError(`${param}: ${sketch.name} has no straight segment ${JSON.stringify(line)}${lines.length ? `; its straight segments are ${lines.join(", ")}` : ""}`);
    }
    const [a, b] = ends.map((p) => onPlane(sketch.frame, p)) as [Vec, Vec];
    return { origin: a, dir: unit(sub(b, a)) };
  }
  if (isAxis(value)) {
    if (!isVec(value.origin) || !isVec(value.dir) || norm(value.dir) < 1e-9) throw new FeatureError(`${param}: expected an axis with an origin and a direction, got ${JSON.stringify(value)}`);
    return { origin: value.origin, dir: unit(value.dir) };
  }
  if (value === undefined) throw new FeatureError(`${param}: select an axis`);
  throw new FeatureError(`${param}: expected an axis, e.g. axis("Z"), a sketch's line or an edge, got ${typeof value}`);
}

/** Whether `body` is a body, for a feature whose axis or plane may lie on one. */
export const bodyOrNone = (body: unknown): Body | undefined => (body instanceof Body ? body : undefined);

// ---------- connectors and axes of faces and edges ----------

/** Where a face or an edge would put a connector or an axis on its own: the kind of its surface or curve, an origin and a z, and how much of it there is. */
export interface Piece {
  type: "plane" | "cylinder" | "circle" | "line";
  origin: Vec;
  z: Vec;
  radius: number;
  size: number;
}

export function pieceOf(shape: Shape, kind: Kind, what = "a connector"): Piece {
  const info = describe(shape, kind);
  if (info.kind === "face" && info.type === "plane") return { type: "plane", origin: info.centroid, z: unit(info.dir!), radius: 0, size: info.area };
  if (info.kind === "face" && info.type === "cylinder") {
    const o = oc();
    const ad = new o.BRepAdaptor_Surface(o.TopoDS.Face(shape), true);
    const location = ad.Cylinder().Axis().Location();
    const p: Vec = [location.X(), location.Y(), location.Z()];
    ad.delete();
    const z = unit(info.dir!);
    return { type: "cylinder", origin: add(p, scale(z, dot(sub(info.centroid, p), z))), z, radius: info.radius!, size: info.area };
  }
  if (info.kind === "edge" && info.type === "circle") return { type: "circle", origin: info.center!, z: unit(info.dir!), radius: info.radius!, size: info.length };
  if (info.kind === "edge" && info.type === "line") return { type: "line", origin: info.centroid, z: unit(info.dir!), radius: 0, size: info.length };
  throw new FeatureError(`${what} is a planar or cylindrical face or a straight or circular edge, not a ${info.type === "other" ? "free-form" : info.type} ${kind}`);
}

/** Lengths and angles under this are none, as OCCT's confusion and angular precision. */
export const SAME = 1e-6;

/**
 * Whether pieces of faces or edges lie on one surface or curve, so that they are one connector, as
 * pieces of a face in one plane are one sketch plane (research/24-piece-names.md): a split face's
 * pieces in one plane, facing one way, on one cylinder, or a split edge's on one circle or line.
 */
export function oneSurface(pieces: readonly Piece[]): boolean {
  const [first, ...rest] = pieces;
  if (!first) return false;
  return rest.every((p) => {
    if (p.type !== first.type || Math.abs(p.radius - first.radius) > SAME) return false;
    const along = dot(p.z, first.z);
    if (first.type === "plane" ? along < 1 - SAME : Math.abs(along) < 1 - SAME) return false;
    const apart = sub(p.origin, first.origin);
    if (first.type === "plane") return Math.abs(dot(apart, first.z)) < SAME;
    if (first.type === "circle") return Math.hypot(...apart) < SAME;
    // On one axis: their origins are apart along it alone.
    return Math.hypot(...sub(apart, scale(first.z, dot(apart, first.z)))) < SAME;
  });
}

/** Whether faces or edges, as a reference resolves to several, are one connector (`oneSurface`). */
export const oneConnector = (kind: Kind) => (shapes: Shape[]) => {
  try {
    return oneSurface(shapes.map((s) => pieceOf(s, kind)));
  } catch {
    return false;
  }
};
