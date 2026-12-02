/**
 * Moving joints in the view (research/27, "What a drag does"): which joint a drag of a placed body
 * moves, where a pose puts the bodies a joint placed, and the values that keep the grabbed point under
 * the pointer. How values place a part is the feature library's (`motion.ts`), so that the view
 * moves a part where a build puts it.
 */
import * as THREE from "three";
import { createSignal, type Accessor } from "solid-js";
import { add, compose, cross, dot, gimbal, IDENTITY, invert, isAngle, JOINT_MOTIONS, jointFrame, jointMotion, local, rotation, scale, sub, transformDir, transformPoint, unit, type Matrix, type Vec } from "@patchwork-cad/features/motion";
import type { ShownJoint } from "../kernel/protocol.ts";
import type { JointDrag } from "./Viewer.tsx";

/** Values of joints by joint and value name, over those they were built with: what a drag shows before the model builds. */
export type Pose = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** The values a joint moves its part by (`JOINT_MOTIONS`). */
export const movingValues = (joint: Pick<ShownJoint, "kind">): readonly string[] => JOINT_MOTIONS[joint.kind];

/**
 * The joint a drag of a body placed by `joints` moves: the nearest to it that can move, as a body
 * placed rigidly moves the joint above it, as FreeCAD's does; none if no joint above it moves.
 */
export const draggedJoint = (joints: readonly ShownJoint[] | undefined): ShownJoint | undefined => [...(joints ?? [])].reverse().find((j) => movingValues(j).length > 0);

/** A rigid transformation of the library as three's. */
export const toThree = (m: Matrix): THREE.Matrix4 => new THREE.Matrix4().set(m[0]!, m[1]!, m[2]!, m[3]!, m[4]!, m[5]!, m[6]!, m[7]!, m[8]!, m[9]!, m[10]!, m[11]!, 0, 0, 0, 1);

/** Whether pose `pose` changes any value of joint `joint`. */
const changes = (joint: ShownJoint, pose: Pose) => Object.entries(pose[joint.name] ?? {}).some(([k, v]) => joint.values[k] !== v);

/**
 * Where pose `pose` puts a body that joints `joints` placed, from where the build put it: each
 * joint's motion by its posed values, the one nearest the ground last, as it moves those placed on
 * it, axes and all. Undefined if the pose changes none of them.
 */
export function posed(joints: readonly ShownJoint[] | undefined, pose: Pose): Matrix | undefined {
  const moved = (joints ?? []).filter((j) => changes(j, pose));
  return moved.length ? compose(...moved.map((j) => jointMotion(j, pose[j.name]!))) : undefined;
}

/** Joint `joint`'s frame where pose `pose` puts it: moved by the joints it sits on. */
export function posedFrame(joints: readonly ShownJoint[], joint: ShownJoint, pose: Pose): Matrix {
  const above = joints.slice(0, joints.findIndex((j) => j.name === joint.name));
  return compose(posed(above, pose) ?? IDENTITY, jointFrame(joint));
}

/**
 * A value from a drag: kept in its range, or for an angle without one within a turn, from -180° to
 * 180°; snapped to whole degrees or millimetres with `snap`, else to hundredths.
 */
export function settle(value: number, range: readonly [number, number] | undefined, snap: boolean, angle = false): number {
  const kept = range ? Math.min(range[1], Math.max(range[0], value)) : angle ? 180 - ((((180 - value) % 360) + 360) % 360) : value;
  const rounded = snap ? Math.round(kept) : Math.round(kept * 100) / 100;
  // Rounding may leave the range by a hundredth.
  return (range ? Math.min(range[1], Math.max(range[0], rounded)) : rounded) + 0;
}

/** A joint's moving values as the status bar says them: "45°", or "x 5 mm, y 3 mm, angle 20°". */
export function valuesLabel(joint: Pick<ShownJoint, "kind">, values: Readonly<Record<string, number>>): string {
  const unitOf = (name: string) => (isAngle(name) ? "°" : " mm");
  const names = movingValues(joint);
  if (names.length === 1) return `${values[names[0]!] ?? 0}${unitOf(names[0]!)}`;
  return names.map((n) => `${n} ${values[n] ?? 0}${unitOf(n)}`).join(", ");
}

/** What a drag does to a joint, for the status bar. */
export const verb = (joint: Pick<ShownJoint, "kind">) => (joint.kind === "revolute" ? "turn" : joint.kind === "slider" ? "slide" : "move");

// ---------- from the pointer to values ----------

/** A ray in a joint's frame. */
export interface Ray {
  origin: Vec;
  dir: Vec;
}

/**
 * Where a drag of a joint starts, or starts again when the turning modifier changes: its values there
 * and the grabbed point in the joint's frame at them.
 */
export interface DragAnchor {
  kind: ShownJoint["kind"];
  values: Readonly<Record<string, number>>;
  point: Vec;
}

/** Degrees per CSS pixel where a drag turns by the pointer's movement on the screen. */
const DEGREES_PER_PIXEL = 0.5;
/** Lengths under this are none. */
const TINY = 1e-9;
/** Rays more nearly along a plane than this, by the sine of their angle, are seen edge-on: they meet it nowhere useful. */
const EDGE_ON = 0.15;

const xy = (v: Vec): Vec => [v[0], v[1], 0];
const length = (v: Vec) => Math.hypot(v[0], v[1], v[2]);
/** The angle in degrees from `a` to `b` about z, both taken across it. */
const turnAboutZ = (a: Vec, b: Vec) => (Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]) * 180) / Math.PI;
/** `a` plus whole turns, nearest to `to`, so that a drag doesn't jump by a turn. */
const nearest = (a: number, to: number) => a + 360 * Math.round((to - a) / 360);

/** Where a ray meets the plane z = `z`, unless it runs nearly along it. */
function onPlane(ray: Ray, z: number): Vec | undefined {
  if (Math.abs(unit(ray.dir)[2]) < EDGE_ON) return undefined;
  const t = (z - ray.origin[2]) / ray.dir[2];
  return add(ray.origin, scale(ray.dir, t));
}

/** How far along the line through `p` along `axis` the point nearest to a ray is, unless the ray runs along it. */
function alongLine(ray: Ray, p: Vec, axis: Vec): number | undefined {
  const d = unit(ray.dir);
  const b = dot(d, axis);
  if (Math.abs(b) > 1 - EDGE_ON) return undefined;
  const w = sub(ray.origin, p);
  return (dot(axis, w) - b * dot(d, w)) / (1 - b * b);
}

/** Where a ray meets the cylinder of radius `r` about z, the nearer side; one that misses it, at its outline nearest the ray. */
function onCylinder(ray: Ray, r: number): Vec | undefined {
  const [ox, oy] = ray.origin;
  const [dx, dy] = ray.dir;
  const a = dx * dx + dy * dy;
  if (a < TINY) return undefined;
  const b = 2 * (ox * dx + oy * dy);
  const c = ox * ox + oy * oy - r * r;
  const disc = b * b - 4 * a * c;
  const t = disc >= 0 ? (-b - Math.sqrt(disc)) / (2 * a) : -b / (2 * a);
  const p = add(ray.origin, scale(ray.dir, t));
  const radial = Math.hypot(p[0], p[1]);
  return disc >= 0 || radial < TINY ? p : [(p[0] * r) / radial, (p[1] * r) / radial, p[2]];
}

/** Where a ray meets the sphere about `c` of radius `r`, the nearer side; one that misses it, at its outline nearest the ray. */
function onSphere(ray: Ray, c: Vec, r: number): Vec {
  const d = unit(ray.dir);
  const w = sub(ray.origin, c);
  const b = dot(w, d);
  const disc = b * b - (dot(w, w) - r * r);
  const p = add(ray.origin, scale(d, disc >= 0 ? -b - Math.sqrt(disc) : -b));
  return disc >= 0 ? p : add(c, scale(unit(sub(p, c)), r));
}

/** The rotation that turns direction `a` into direction `b` about their common perpendicular. */
function between(a: Vec, b: Vec): Matrix {
  const axis = cross(a, b);
  return length(axis) < TINY ? IDENTITY : rotation([0, 0, 0], axis, (Math.atan2(length(axis), dot(a, b)) * 180) / Math.PI);
}

/** A rigid transformation's rotation, without its translation. */
const turnOf = (m: Matrix): Matrix => [m[0]!, m[1]!, m[2]!, 0, m[4]!, m[5]!, m[6]!, 0, m[8]!, m[9]!, m[10]!, 0];

/**
 * The values of a joint whose grabbed point keeps under the pointer's ray (`ray`, in the joint's
 * frame), from `anchor`: the point can only move on a surface, which the ray meets where it is to go.
 * A revolute's point moves on a circle in the plane across its axis, a slider's on a line along it, a
 * cylindrical's on a cylinder about it, a pin-slot's in the plane across the pin, a planar's in its
 * plane; with `turn`, a planar turns about its normal instead. A ball's point moves on a sphere; with
 * `turn`, it rolls about the direction to the point instead, by the pointer's movement across the
 * screen (`moved`, in CSS pixels). Seen edge-on, a revolute turns and a slider slides by that
 * movement too (`pixel`, a pixel's length at the joint). `previous` are the values the drag showed
 * last, which angles stay nearest to. Undefined where the ray gives nothing, which keeps them.
 */
export function dragValues(anchor: DragAnchor, ray: Ray, turn: boolean, moved: { x: number; y: number }, pixel: number, previous: Readonly<Record<string, number>>): Record<string, number> | undefined {
  const v0 = anchor.values;
  const p0 = anchor.point;
  const value = (name: string) => v0[name] ?? 0;
  const angle = (name: string, delta: number) => nearest(value(name) + delta, previous[name] ?? value(name));
  switch (anchor.kind) {
    case "revolute": {
      const t = onPlane(ray, p0[2]);
      if (!t || length(xy(p0)) < TINY) return { angle: angle("angle", (moved.x - moved.y) * DEGREES_PER_PIXEL) };
      return { angle: angle("angle", turnAboutZ(xy(p0), xy(t))) };
    }
    case "slider": {
      const s = alongLine(ray, p0, [0, 0, 1]);
      return { offset: value("offset") + (s ?? -moved.y * pixel) };
    }
    case "cylindrical": {
      const r = length(xy(p0));
      if (r < TINY) {
        const s = alongLine(ray, p0, [0, 0, 1]);
        return s === undefined ? undefined : { angle: value("angle"), offset: value("offset") + s };
      }
      const t = onCylinder(ray, r);
      return t && { angle: angle("angle", turnAboutZ(xy(p0), xy(t))), offset: value("offset") + t[2] - p0[2] };
    }
    case "pinSlot": {
      const t = onPlane(ray, p0[2]);
      if (!t) return undefined;
      const s0 = value("slide");
      const arm = sub(xy(p0), [s0, 0, 0]);
      const r = length(arm);
      if (r < TINY) return { angle: value("angle"), slide: s0 + t[0] - p0[0] };
      // The pin's centre (s, 0) a radius away from the point: of the two, the one nearer to where it was.
      const across = Math.min(Math.abs(t[1]), r) * Math.sign(t[1]);
      const reach = Math.sqrt(r * r - across * across);
      const was = previous["slide"] ?? s0;
      const s = [t[0] - reach, t[0] + reach].reduce((a, b) => (Math.abs(b - was) < Math.abs(a - was) ? b : a));
      return { angle: angle("angle", turnAboutZ(arm, [t[0] - s, across, 0])), slide: s };
    }
    case "planar": {
      const t = onPlane(ray, p0[2]);
      if (!t) return undefined;
      const centre: Vec = [value("x"), value("y"), 0];
      if (turn) return { x: value("x"), y: value("y"), angle: angle("angle", turnAboutZ(sub(xy(p0), centre), sub(xy(t), centre))) };
      return { x: value("x") + t[0] - p0[0], y: value("y") + t[1] - p0[1], angle: value("angle") };
    }
    case "ball": {
      const c: Vec = [0, 0, value("offset")];
      const from = sub(p0, c);
      const r = length(from);
      const r0 = turnOf(local("ball", { ...v0, offset: 0 }));
      const turned = turn || r < TINY ? compose(rotation([0, 0, 0], r < TINY ? [0, 0, 1] : from, moved.x * DEGREES_PER_PIXEL), r0) : compose(between(from, sub(onSphere(ray, c, r), c)), r0);
      const g = gimbal(turned, previous);
      return { pitch: g.pitch, yaw: g.yaw, roll: g.roll };
    }
    default:
      return undefined;
  }
}

/** The grabbed point, in a joint's frame, at values `values` instead of the anchor's. */
export const movedPoint = (anchor: DragAnchor, values: Readonly<Record<string, number>>): Vec =>
  transformPoint(compose(local(anchor.kind, { ...anchor.values, ...values }), invert(local(anchor.kind, anchor.values))), anchor.point);

/** A world ray in a joint's frame (`frame`, its world matrix). */
export const inFrame = (frame: Matrix, ray: Ray): Ray => {
  const back = invert(frame);
  return { origin: transformPoint(back, ray.origin), dir: transformDir(back, ray.dir) };
};

/**
 * A view's drags that write nothing (research/27, "What a drag does"): a reader moves a joint in the
 * viewer or an embed without changing the model; the pose stays with the view, over each build's values.
 */
export function createPoseDrag(): { drag: JointDrag; pose: Accessor<Pose>; status: Accessor<string | undefined> } {
  const [pose, setPose] = createSignal<Pose>({});
  const [hover, setHover] = createSignal<ShownJoint>();
  const [dragging, setDragging] = createSignal<{ joint: ShownJoint; values: Record<string, number> }>();
  return {
    drag: {
      can: () => true,
      onHover: (h) => setHover(h?.joint),
      onDrag(joint, values, done) {
        setPose((p) => ({ ...p, [joint.name]: values }));
        setDragging(done ? undefined : { joint, values });
      },
    },
    pose,
    status: () => {
      const d = dragging();
      if (d) return `${d.joint.name}: ${valuesLabel(d.joint, d.values)}`;
      const h = hover();
      return h ? `Drag to ${verb(h)} ${h.name}` : undefined;
    },
  };
}
