/**
 * Moving joints in the view (research/27, "What a drag does"): which joint a drag of a placed body
 * moves, where a pose puts the bodies a joint placed, and the value under the pointer.
 */
import * as THREE from "three";
import { createSignal, type Accessor } from "solid-js";
import type { ShownJoint } from "../kernel/protocol.ts";
import type { JointDrag } from "./Viewer.tsx";

/** Values of joints by name, over those they were built with: what a drag shows before the model builds. */
export type Pose = Readonly<Record<string, number>>;

/**
 * The joint a drag of a body placed by `joints` moves: the nearest to it that can move, as a body
 * placed rigidly moves the joint above it, as FreeCAD's does; none if no joint above it moves.
 */
export const draggedJoint = (joints: readonly ShownJoint[] | undefined): ShownJoint | undefined => [...(joints ?? [])].reverse().find((j) => j.kind !== "rigid");

const vector = (v: readonly number[]) => new THREE.Vector3(v[0], v[1], v[2]);

/** How joint `joint` moves what it placed when its value changes by `delta`: a turn about its axis or a move along it, in world coordinates. */
export function motion(joint: ShownJoint, delta: number): THREE.Matrix4 {
  const axis = vector(joint.axis).normalize();
  if (joint.kind === "slider") return new THREE.Matrix4().makeTranslation(axis.multiplyScalar(delta));
  if (joint.kind !== "revolute" || delta === 0) return new THREE.Matrix4();
  const origin = vector(joint.origin);
  return new THREE.Matrix4().makeTranslation(origin).multiply(new THREE.Matrix4().makeRotationAxis(axis, THREE.MathUtils.degToRad(delta))).multiply(new THREE.Matrix4().makeTranslation(origin.clone().negate()));
}

/**
 * Where pose `pose` puts a body that joints `joints` placed, from where the build put it: each
 * joint's motion by the change of its value, the one nearest the ground last, as it moves those
 * placed on it, axes and all. Undefined if the pose changes none of them.
 */
export function posed(joints: readonly ShownJoint[] | undefined, pose: Pose): THREE.Matrix4 | undefined {
  const moved = (joints ?? []).filter((j) => pose[j.name] !== undefined && pose[j.name] !== j.value);
  if (!moved.length) return undefined;
  return moved.reduce((m, j) => m.multiply(motion(j, pose[j.name]! - j.value)), new THREE.Matrix4());
}

/** Joint `joint` where pose `pose` puts it: its axis moved by the joints it sits on. */
export function posedJoint(joints: readonly ShownJoint[], joint: ShownJoint, pose: Pose): { origin: THREE.Vector3; axis: THREE.Vector3 } {
  const above = joints.slice(0, joints.findIndex((j) => j.name === joint.name));
  const m = posed(above, pose) ?? new THREE.Matrix4();
  return { origin: vector(joint.origin).applyMatrix4(m), axis: vector(joint.axis).transformDirection(m) };
}

/** Rays more nearly along a revolute's axis than this, or across a slider's, are seen edge-on: their point gives no value. */
const EDGE_ON = 0.15;

/** The angle in degrees from `from` to `to` about `axis`, by the right hand, both taken across it. */
export function angleAbout(axis: THREE.Vector3, from: THREE.Vector3, to: THREE.Vector3): number {
  const a = from.clone().projectOnPlane(axis);
  const b = to.clone().projectOnPlane(axis);
  return THREE.MathUtils.radToDeg(Math.atan2(axis.clone().normalize().dot(a.clone().cross(b)), a.dot(b)));
}

/**
 * Where a ray meets a joint's motion: for a revolute, the point of the plane across its axis through
 * its origin, as a direction from the origin; for a slider, how far along its axis the point nearest
 * the ray is. Undefined where it is seen edge-on, where the pointer's movement on the screen counts instead.
 */
export function onMotion(joint: { kind: ShownJoint["kind"]; origin: THREE.Vector3; axis: THREE.Vector3 }, ray: THREE.Ray): THREE.Vector3 | number | undefined {
  const axis = joint.axis.clone().normalize();
  const along = Math.abs(ray.direction.dot(axis));
  if (joint.kind === "revolute") {
    if (along < EDGE_ON) return undefined;
    const point = ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(axis, joint.origin), new THREE.Vector3());
    return point ? point.sub(joint.origin) : undefined;
  }
  if (joint.kind !== "slider" || along > 1 - EDGE_ON) return undefined;
  // The point of the axis nearest to the ray: the axis's parameter of their common perpendicular.
  const w = ray.origin.clone().sub(joint.origin);
  const b = ray.direction.dot(axis);
  const d = ray.direction.dot(w);
  const e = axis.dot(w);
  return (e - b * d) / (1 - b * b);
}

/**
 * A joint's value from a drag: kept in its range, or for an angle without one, within a turn, from
 * -180° to 180°; snapped to whole degrees or millimetres with `snap`, else to hundredths.
 */
export function settle(value: number, range: readonly [number, number] | undefined, snap: boolean, angle = false): number {
  const kept = range ? Math.min(range[1], Math.max(range[0], value)) : angle ? 180 - ((((180 - value) % 360) + 360) % 360) : value;
  const rounded = snap ? Math.round(kept) : Math.round(kept * 100) / 100;
  // Rounding may leave the range by a hundredth.
  return (range ? Math.min(range[1], Math.max(range[0], rounded)) : rounded) + 0;
}

/** A joint's value as the status bar says it. */
export const valueLabel = (joint: Pick<ShownJoint, "kind">, value: number) => (joint.kind === "slider" ? `${value} mm` : `${value}°`);

/**
 * A view's drags that write nothing (research/27, "What a drag does"): a reader moves a joint in the
 * viewer or an embed without changing the model; the pose stays with the view, over each build's values.
 */
export function createPoseDrag(): { drag: JointDrag; pose: Accessor<Pose>; status: Accessor<string | undefined> } {
  const [pose, setPose] = createSignal<Pose>({});
  const [hover, setHover] = createSignal<ShownJoint>();
  const [dragging, setDragging] = createSignal<{ joint: ShownJoint; value: number }>();
  return {
    drag: {
      can: () => true,
      onHover: (h) => setHover(h?.joint),
      onDrag(joint, value, done) {
        setPose((p) => ({ ...p, [joint.name]: value }));
        setDragging(done ? undefined : { joint, value });
      },
    },
    pose,
    status: () => {
      const d = dragging();
      if (d) return `${d.joint.name}: ${valueLabel(d.joint, d.value)}`;
      const h = hover();
      return h ? `Drag to ${h.kind === "slider" ? "slide" : "turn"} ${h.name}` : undefined;
    },
  };
}
