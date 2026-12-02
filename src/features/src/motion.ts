/**
 * How joints move their parts (research/27), without kernel code, so that the library places parts
 * and an editor moves them by the same rules: each joint's values give a rigid transformation in its
 * base's connector frame, `local`, and a change of them moves what it placed by `jointMotion`.
 */

export type Vec = readonly [number, number, number];

/**
 * A rigid transformation as a row-major 3 × 4 matrix: the rotation's rows, each followed by the
 * translation's coordinate.
 */
export type Matrix = readonly number[];

/** The joint features, and the values each one moves its part by, in the order a dialog lists them (Fusion's joint types). */
export const JOINT_MOTIONS = {
  rigid: [],
  revolute: ["angle"],
  slider: ["offset"],
  cylindrical: ["angle", "offset"],
  pinSlot: ["angle", "slide"],
  planar: ["x", "y", "angle"],
  ball: ["pitch", "yaw", "roll"],
} as const satisfies Record<string, readonly string[]>;

export type JointKind = keyof typeof JOINT_MOTIONS;
export const JOINT_KINDS = Object.keys(JOINT_MOTIONS) as JointKind[];
export const isJointKind = (type: string): type is JointKind => Object.hasOwn(JOINT_MOTIONS, type);

/** Every value a joint of a kind places its part by: those it moves it by, and an angle and offset it fixes. */
export const JOINT_VALUES: Record<JointKind, readonly string[]> = {
  rigid: ["angle", "offset"],
  revolute: ["angle", "offset"],
  slider: ["angle", "offset"],
  cylindrical: ["angle", "offset"],
  pinSlot: ["angle", "slide", "offset"],
  planar: ["x", "y", "angle", "offset"],
  ball: ["pitch", "yaw", "roll", "offset"],
};

/** Whether a joint's value is an angle in degrees; the others are lengths in millimetres. */
export const isAngle = (value: string): boolean => value === "angle" || value === "pitch" || value === "yaw" || value === "roll";

/**
 * A joint (research/27): how it placed its part on its base, in world coordinates, so that an editor
 * can move the part by its values without building, and which values those are.
 */
export interface Joint {
  /** The joint feature's name. */
  name: string;
  kind: JointKind;
  /** The base's connector: its origin, z and x, the frame the joint's values are in. */
  origin: Vec;
  axis: Vec;
  x: Vec;
  /** The values it placed its part by, by name (`JOINT_VALUES`), angles in degrees. */
  values: Readonly<Record<string, number>>;
  /** The ranges of the values it moves its part by, those it has. */
  ranges?: Readonly<Record<string, readonly [number, number]>>;
}

// ---------- vectors and rigid transformations ----------

export const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec, s: number): Vec => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (a: Vec): Vec => scale(a, 1 / Math.hypot(a[0], a[1], a[2]));

export const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** Point `p` transformed by `m`. */
export const transformPoint = (m: Matrix, p: Vec): Vec => [0, 1, 2].map((r) => m[4 * r]! * p[0] + m[4 * r + 1]! * p[1] + m[4 * r + 2]! * p[2] + m[4 * r + 3]!) as unknown as Vec;
/** Direction `v` turned by `m`'s rotation. */
export const transformDir = (m: Matrix, v: Vec): Vec => [0, 1, 2].map((r) => m[4 * r]! * v[0] + m[4 * r + 1]! * v[1] + m[4 * r + 2]! * v[2]) as unknown as Vec;
/** `a` after `b`. */
export function compose(...ms: Matrix[]): Matrix {
  return ms.reduce((a, b) => {
    const out: number[] = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) out.push(a[4 * r]! * b[c]! + a[4 * r + 1]! * b[4 + c]! + a[4 * r + 2]! * b[8 + c]! + (c === 3 ? a[4 * r + 3]! : 0));
    return out;
  }, IDENTITY);
}
/** The inverse of a rigid transformation: the rotation transposed. */
export function invert(m: Matrix): Matrix {
  const t: Vec = [m[3]!, m[7]!, m[11]!];
  const rows = [0, 1, 2].map((c) => [m[c]!, m[4 + c]!, m[8 + c]!] as const);
  return rows.flatMap((row) => [...row, -(row[0] * t[0] + row[1] * t[1] + row[2] * t[2])]);
}
/** A rotation by `degrees` about the line through `origin` along `axis`, by the right hand. */
export function rotation(origin: Vec, axis: Vec, degrees: number): Matrix {
  const [x, y, z] = unit(axis);
  const a = (degrees * Math.PI) / 180;
  const [c, s, t] = [Math.cos(a), Math.sin(a), 1 - Math.cos(a)];
  const m: Matrix = [t * x * x + c, t * x * y - s * z, t * x * z + s * y, 0, t * x * y + s * z, t * y * y + c, t * y * z - s * x, 0, t * x * z - s * y, t * y * z + s * x, t * z * z + c, 0];
  const moved = transformDir(m, origin);
  return [m[0]!, m[1]!, m[2]!, origin[0] - moved[0], m[4]!, m[5]!, m[6]!, origin[1] - moved[1], m[8]!, m[9]!, m[10]!, origin[2] - moved[2]];
}
/** A translation by `v`. */
export const translation = (v: Vec): Matrix => [1, 0, 0, v[0], 0, 1, 0, v[1], 0, 0, 1, v[2]];

/** The matrix that takes the world's axes to the frame with origin `origin`, z `z` and x `x`. */
export function frameMatrix(origin: Vec, z: Vec, x: Vec): Matrix {
  const y = cross(z, x);
  return [x[0], y[0], z[0], origin[0], x[1], y[1], z[1], origin[1], x[2], y[2], z[2], origin[2]];
}

const O: Vec = [0, 0, 0];
const X: Vec = [1, 0, 0];
const Y: Vec = [0, 1, 0];
const Z: Vec = [0, 0, 1];

// ---------- joints ----------

/**
 * Where a joint of `kind` puts its part's connector in its base's connector frame, by its values:
 * moved by `offset` along z, and
 * - a revolute, a slider, a rigid joint and a cylindrical turned by `angle` about z;
 * - a pin-slot turned by `angle` about z and moved by `slide` along x;
 * - a planar moved by `x` and `y` in the plane and turned by `angle` about z;
 * - a ball turned by `yaw` about z, then `pitch` about the turned y, then `roll` about the turned x,
 *   as Fusion's gimbal nests its rotations.
 * Values left out are 0.
 */
export function local(kind: JointKind, values: Readonly<Record<string, number>>): Matrix {
  const v = (name: string) => values[name] ?? 0;
  if (kind === "ball") return compose(translation([0, 0, v("offset")]), rotation(O, Z, v("yaw")), rotation(O, Y, v("pitch")), rotation(O, X, v("roll")));
  return compose(translation([kind === "planar" ? v("x") : kind === "pinSlot" ? v("slide") : 0, kind === "planar" ? v("y") : 0, v("offset")]), rotation(O, Z, v("angle")));
}

/** A joint's base connector frame in world coordinates. */
export const jointFrame = (joint: Pick<Joint, "origin" | "axis" | "x">): Matrix => frameMatrix(joint.origin, unit(joint.axis), unit(joint.x));

/**
 * How joint `joint` moves what it placed, in world coordinates, when its values become `values`
 * (those left out stay as they were): in its frame, from where its values put the part to where these do.
 */
export function jointMotion(joint: Pick<Joint, "kind" | "origin" | "axis" | "x" | "values">, values: Readonly<Record<string, number>>): Matrix {
  const frame = jointFrame(joint);
  return compose(frame, local(joint.kind, { ...joint.values, ...values }), invert(local(joint.kind, joint.values)), invert(frame));
}

/**
 * The yaw, pitch and roll in degrees of a rotation `m`, as `local` nests them for a ball (z, then y,
 * then x), each the one nearest to `near`'s, so that a drag doesn't jump by a turn.
 */
export function gimbal(m: Matrix, near: Readonly<Record<string, number>> = {}): { yaw: number; pitch: number; roll: number } {
  const deg = (r: number) => (r * 180) / Math.PI;
  const pitch = deg(Math.asin(Math.max(-1, Math.min(1, -m[8]!))));
  // At ±90° of pitch, yaw and roll turn about the same axis: all of it is yaw.
  const locked = Math.abs(Math.cos((pitch * Math.PI) / 180)) < 1e-9;
  const yaw = locked ? deg(Math.atan2(-m[1]!, m[5]!)) : deg(Math.atan2(m[4]!, m[0]!));
  const roll = locked ? 0 : deg(Math.atan2(m[9]!, m[10]!));
  const closest = (a: number, to: number | undefined) => (to === undefined ? a : a + 360 * Math.round((to - a) / 360));
  return { yaw: closest(yaw, near["yaw"]), pitch, roll: closest(roll, near["roll"]) };
}
