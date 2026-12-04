// Joints in the editor and the view (research/27): what a pose moves and where a drag takes a
// joint's value, where a drag writes it, a dropped model's bodies, and the code a placed part adds.
import { expect, test } from "vitest";
import { draggedJoint, dragValues, movedPoint, posed, posedFrame, settle } from "../src/components/joints.ts";
import { IDENTITY, jointMotion, transformPoint, type Matrix, type Vec } from "@patchwork-cad/features/motion";
import { dragTarget } from "../src/components/editor/jointDrag.ts";
import { modelOutputs, preselects, ROLES } from "../src/components/editor/inserts.ts";
import { analyze } from "../src/model/analyze.ts";
import { parameters } from "../src/model/params.ts";
import { applyToText, insertStatementAt, usedFunctions } from "../src/model/splice.ts";
import { timeline } from "../src/model/timeline.ts";
import type { ShownJoint } from "../src/kernel/protocol.ts";

const joint = (over: Partial<ShownJoint> = {}): ShownJoint => ({ name: "hinge", kind: "revolute", origin: [0, 20, 10], axis: [1, 0, 0], x: [0, 1, 0], values: { angle: 30, offset: 0 }, ...over });
const round = (v: readonly number[]) => v.map((x) => +x.toFixed(9) + 0);
const at = (m: Matrix | undefined, p: Vec) => round(transformPoint(m ?? IDENTITY, p));

test("a revolute's motion turns about its axis through its origin; a slider's moves along it", () => {
  expect(at(jointMotion(joint(), { angle: 120 }), [0, 30, 10])).toEqual([0, 20, 20]);
  expect(at(jointMotion(joint(), { angle: 75 }), [0, 20, 10])).toEqual([0, 20, 10]);
  expect(at(jointMotion(joint({ kind: "slider", axis: [0, 0, 1] }), { offset: 5 }), [1, 2, 3])).toEqual([1, 2, 8]);
});

test("a pose moves a body by each changed joint above it, the one nearest the ground last", () => {
  const j1 = joint({ name: "j1", origin: [0, 0, 0], axis: [0, 0, 1], x: [1, 0, 0], values: { angle: 0 } });
  const j2 = joint({ name: "j2", origin: [40, 0, 0], axis: [0, 0, 1], x: [1, 0, 0], values: { angle: 0 } });
  expect(posed([j1, j2], {})).toBeUndefined();
  expect(posed([j1, j2], { j1: { angle: 0 }, j2: { angle: 0 } })).toBeUndefined();
  // The second arm's tip, at 80 along x: j2 turns it about (40, 0), then j1 turns all about the origin.
  const tip: Vec = [80, 0, 0];
  expect(at(posed([j1, j2], { j1: { angle: 90 } }), tip)).toEqual([0, 80, 0]);
  expect(at(posed([j1, j2], { j2: { angle: 90 } }), tip)).toEqual([40, 40, 0]);
  expect(at(posed([j1, j2], { j1: { angle: 90 }, j2: { angle: 90 } }), tip)).toEqual([-40, 40, 0]);
  // j2's frame, where j1's pose has moved it.
  expect(at(posedFrame([j1, j2], j2, { j1: { angle: 90 } }), [0, 0, 0])).toEqual([0, 40, 0]);
});

test("a drag moves the nearest joint that can move: a body placed rigidly moves the one above it", () => {
  const r = joint({ name: "j1" });
  expect(draggedJoint([r, joint({ name: "tab", kind: "rigid" })])?.name).toBe("j1");
  expect(draggedJoint([joint({ name: "fixed", kind: "rigid" })])).toBeUndefined();
  expect(draggedJoint(undefined)).toBeUndefined();
  expect(draggedJoint([joint({ name: "b", kind: "ball", values: { pitch: 0, yaw: 0, roll: 0 } })])?.name).toBe("b");
});

/** A ray from far along `from` through `p`. */
const rayThrough = (p: Vec, from: Vec): { origin: Vec; dir: Vec } => ({ origin: [p[0] + 200 * from[0], p[1] + 200 * from[1], p[2] + 200 * from[2]], dir: [-from[0], -from[1], -from[2]] });
const near = (a: readonly number[], b: readonly number[]) => Math.max(...a.map((x, i) => Math.abs(x - b[i]!)));

test("a drag keeps the grabbed point under the pointer: each joint's values bring it where the ray points", () => {
  // From an oblique direction, as a view from the front, right and above.
  const view: Vec = [0.55, -0.85, 0.65];
  const cases: [ShownJoint["kind"], Record<string, number>, Record<string, number>, Vec][] = [
    ["revolute", { angle: 10, offset: 2 }, { angle: 75 }, [8, 3, 5]],
    ["slider", { angle: 0, offset: 2 }, { offset: 14 }, [8, 3, 5]],
    ["cylindrical", { angle: 10, offset: 2 }, { angle: -40, offset: 9 }, [8, 3, 5]],
    ["pinSlot", { angle: 10, slide: 1, offset: 2 }, { angle: 60, slide: 7 }, [8, 3, 5]],
    ["planar", { x: 1, y: 2, angle: 10, offset: 0 }, { x: -6, y: 9 }, [8, 3, 5]],
  ];
  for (const [kind, v0, v1, point] of cases) {
    const anchor = { kind, values: v0, point };
    const target = movedPoint(anchor, v1);
    const found = dragValues(anchor, rayThrough(target, view), false, { x: 0, y: 0 }, 0.1, v0)!;
    expect(near(Object.values({ ...v0, ...v1 }).slice(0, 2), Object.values({ ...v0, ...found }).slice(0, 2)), kind).toBeLessThan(1e-6);
    expect(near(movedPoint(anchor, found), target), kind).toBeLessThan(1e-6);
  }
  // A ball turns the point onto the sphere where the ray meets it, on the side the view sees.
  const ball = { kind: "ball" as const, values: { pitch: 5, yaw: 10, roll: 0, offset: 2 }, point: [10, 0, 2] as Vec };
  const side = Math.hypot(0.2, -0.9, 0.4);
  const onSphere: Vec = [(10 * 0.2) / side, (10 * -0.9) / side, 2 + (10 * 0.4) / side];
  const rolled = dragValues(ball, rayThrough(onSphere, view), false, { x: 0, y: 0 }, 0.1, ball.values)!;
  expect(near(movedPoint(ball, rolled), onSphere)).toBeLessThan(1e-6);
  // With the modifier, a planar turns about its centre, and a ball rolls about the point, which stays.
  const planar = { kind: "planar" as const, values: { x: 0, y: 0, angle: 0, offset: 0 }, point: [10, 0, 0] as Vec };
  expect(round(Object.values(dragValues(planar, rayThrough([0, 10, 0], view), true, { x: 0, y: 0 }, 0.1, planar.values)!))).toEqual([0, 0, 90]);
  const roll = dragValues(ball, rayThrough(onSphere, view), true, { x: 40, y: 0 }, 0.1, ball.values)!;
  expect(near(movedPoint(ball, roll), ball.point)).toBeLessThan(1e-6);
  expect(roll).not.toEqual({ pitch: 5, yaw: 10, roll: 0 });
  // A pin-slot's point beyond the pin's reach across the slot: as far as it reaches.
  const pin = { kind: "pinSlot" as const, values: { angle: 0, slide: 0, offset: 0 }, point: [3, 0, 0] as Vec };
  expect(round(Object.values(dragValues(pin, rayThrough([4, 10, 0], view), false, { x: 0, y: 0 }, 0.1, pin.values)!))).toEqual([90, 4]);
  // Seen edge-on, a revolute turns by the pointer's movement, a slider by a pixel's length per pixel.
  expect(dragValues({ kind: "revolute", values: { angle: 0 }, point: [5, 0, 0] }, { origin: [0, -100, 0], dir: [0, 1, 0] }, false, { x: 20, y: 0 }, 0.1, {})).toEqual({ angle: 10 });
  expect(dragValues({ kind: "slider", values: { offset: 0 }, point: [5, 0, 0] }, { origin: [5, 0, -100], dir: [0, 0, 1] }, false, { x: 0, y: -30 }, 0.1, {})).toEqual({ offset: 3 });
});

test("a value stays in its range, an angle without one within a turn, rounded to hundredths, or whole with snapping", () => {
  expect(settle(130.4, [0, 120], false)).toBe(120);
  expect(settle(-5, [0, 120], true)).toBe(0);
  expect(settle(45.678, undefined, false)).toBe(45.68);
  expect(settle(45.678, undefined, true)).toBe(46);
  expect(Object.is(settle(-0.001, undefined, false), 0)).toBe(true);
  // An angle without a range stays within a turn.
  expect(settle(-1470.45, undefined, false, true)).toBe(-30.45);
  expect(settle(180, undefined, false, true)).toBe(180);
  expect(settle(-180, undefined, false, true)).toBe(180);
  expect(settle(190, undefined, true, true)).toBe(-170);
  expect(settle(400, [0, 500], false, true)).toBe(400);
});

const model = (angle: string) => `import { body, revolute, slider, planar } from "@patchwork-cad/features";
export const defaultParams = { lid_angle: 30 };
export default function main({ lid_angle } = defaultParams) {
  const base = body(() => null);
  const lid = body(() => null);
  const hinge = revolute({ base, at: base.faceAt([0, 0, 0]), part: lid, to: lid.faceAt([0, 0, 0])${angle} });
  const s = slider({ base, at: base.faceAt([0, 0, 0]), part: hinge, to: hinge.lid.faceAt([0, 0, 0]), offset: 2 * lid_angle });
  const p = planar({ base, at: base.faceAt([0, 0, 0]), part: s, to: s.hinge.lid.faceAt([0, 0, 0]), x: 3, y: lid_angle });
  return { base, lid: p };
}
`;
const target = (angle: string, name = "hinge", kind: ShownJoint["kind"] = "revolute") => {
  const source = model(angle);
  const a = analyze(source);
  return dragTarget(timeline(source, a, []), parameters(source, a), { name, kind }, source);
};

test("a drag writes a joint's value where it is: a number or a left out argument, or the parameter it is", () => {
  expect(target(", angle: 30")).toEqual({ values: { angle: { kind: "argument" } } });
  expect(target(", angle: -12.5")).toEqual({ values: { angle: { kind: "argument" } } });
  expect(target("")).toEqual({ values: { angle: { kind: "argument" } } });
  expect(target(", angle: lid_angle")).toEqual({ values: { angle: { kind: "parameter", key: "lid_angle" } } });
  // Each value a joint moves by where it is: a planar's x a number, y a parameter, angle left out.
  expect(target("", "p", "planar")).toEqual({ values: { x: { kind: "argument" }, y: { kind: "parameter", key: "lid_angle" }, angle: { kind: "argument" } } });
  expect(target("", "s", "slider")).toEqual({ why: "s's offset is 2 * lid_angle, which a drag can't change" });
  expect(target("", "revolute@L9#2")).toEqual({ why: "revolute@L9#2 has no variable in the code, so a drag can't change it" });
});

test("a dropped model is a part, which waits on a face; its bodies are adopted by its outputs", () => {
  const cad = { "@patchwork": { type: "cad-model" }, title: "Lid", content: "export default function main() { return { lid, pin: p }; }", mimeType: "application/javascript", extension: "js" };
  expect(ROLES.filter((r) => r.allows(cad, false)).map((r) => r.id)).toEqual(["part", "import", "annotation"]);
  expect(preselects({ kind: "face" }, cad)).toBeUndefined();
  expect(modelOutputs(cad.content)).toEqual(["lid", "pin"]);
  expect(modelOutputs("export default function main() { return plate; }")).toBeUndefined();
  expect(modelOutputs("not code (")).toBeUndefined();
});

test("a part's body() goes at the marker, and main returns its bodies; body is imported", () => {
  const source = `import { sketch, plane, rect, extrude } from "@patchwork-cad/features";
import * as lidModel from "automerge:x";
export default function main() {
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [10, 10] }) }), distance: 2 });
  return { plate };
}
`;
  const a = analyze(source);
  const statement = "const { lid, pin } = body(() => lidModel.default(lidModel.defaultParams));";
  const out = applyToText(source, insertStatementAt(source, a, timeline(source, a, []), 1, statement, ["lid", "pin"]));
  expect(out).toContain(`  ${statement}\n  return { plate, lid, pin };`);
  expect(out).toContain('import { sketch, plane, rect, extrude, body } from "@patchwork-cad/features";');
  // Before the marker, at the first entry.
  expect(applyToText(source, insertStatementAt(source, a, timeline(source, a, []), 0, statement, ["lid", "pin"]))).toContain(`main() {\n  ${statement}\n  const plate = `);
  // Without a return, one is added after it.
  const bare = source.replace("  return { plate };\n", "");
  const b = analyze(bare);
  expect(applyToText(bare, insertStatementAt(bare, b, timeline(bare, b, []), 1, statement, ["lid", "pin"]))).toContain(`  ${statement}\n  return { lid, pin };\n}`);
  expect(usedFunctions("revolute({ angle: 0 }); slider({}); const body = 1")).toEqual(["revolute", "slider"]);
});
