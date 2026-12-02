// Joints in the editor and the view (research/27): what a pose moves and where a drag takes a
// joint's value, where a drag writes it, a dropped model's bodies, and the code a placed part adds.
import * as THREE from "three";
import { expect, test } from "vitest";
import { angleAbout, draggedJoint, motion, onMotion, posed, posedJoint, settle } from "../src/components/joints.ts";
import { dragTarget } from "../src/components/editor/jointDrag.ts";
import { modelOutputs, preselects, ROLES } from "../src/components/editor/inserts.ts";
import { analyze } from "../src/model/analyze.ts";
import { parameters } from "../src/model/params.ts";
import { applyToText, insertStatementAt, usedFunctions } from "../src/model/splice.ts";
import { timeline } from "../src/model/timeline.ts";
import type { ShownJoint } from "../src/kernel/protocol.ts";

const joint = (over: Partial<ShownJoint> = {}): ShownJoint => ({ name: "hinge", kind: "revolute", origin: [0, 20, 10], axis: [1, 0, 0], x: [0, 1, 0], value: 30, ...over });
const round = (v: THREE.Vector3) => v.toArray().map((x) => +x.toFixed(9) + 0);

test("a revolute's motion turns about its axis through its origin; a slider's moves along it", () => {
  expect(round(new THREE.Vector3(0, 30, 10).applyMatrix4(motion(joint(), 90)))).toEqual([0, 20, 20]);
  expect(round(new THREE.Vector3(0, 20, 10).applyMatrix4(motion(joint(), 45)))).toEqual([0, 20, 10]);
  expect(round(new THREE.Vector3(1, 2, 3).applyMatrix4(motion(joint({ kind: "slider", axis: [0, 0, 2] }), 5)))).toEqual([1, 2, 8]);
  expect(motion(joint({ kind: "rigid" }), 5).equals(new THREE.Matrix4())).toBe(true);
});

test("a pose moves a body by each changed joint above it, the one nearest the ground last", () => {
  const j1 = joint({ name: "j1", origin: [0, 0, 0], axis: [0, 0, 1], value: 0 });
  const j2 = joint({ name: "j2", origin: [40, 0, 0], axis: [0, 0, 1], value: 0 });
  expect(posed([j1, j2], {})).toBeUndefined();
  expect(posed([j1, j2], { j1: 0, j2: 0 })).toBeUndefined();
  // The second arm's tip, at 80 along x: j2 turns it about (40, 0), then j1 turns all about the origin.
  const tip = new THREE.Vector3(80, 0, 0);
  expect(round(tip.clone().applyMatrix4(posed([j1, j2], { j1: 90 })!))).toEqual([0, 80, 0]);
  expect(round(tip.clone().applyMatrix4(posed([j1, j2], { j2: 90 })!))).toEqual([40, 40, 0]);
  expect(round(tip.clone().applyMatrix4(posed([j1, j2], { j1: 90, j2: 90 })!))).toEqual([-40, 40, 0]);
  // j2's axis, where j1's pose has moved it.
  expect(round(posedJoint([j1, j2], j2, { j1: 90 }).origin)).toEqual([0, 40, 0]);
});

test("a drag moves the nearest joint that can move: a body placed rigidly moves the one above it", () => {
  const r = joint({ name: "j1" });
  expect(draggedJoint([r, joint({ name: "tab", kind: "rigid" })])?.name).toBe("j1");
  expect(draggedJoint([joint({ name: "fixed", kind: "rigid" })])).toBeUndefined();
  expect(draggedJoint(undefined)).toBeUndefined();
});

test("the pointer's ray gives a revolute's angle on the plane across its axis, a slider's offset at its nearest point", () => {
  const frame = { kind: "revolute" as const, origin: new THREE.Vector3(0, 0, 0), axis: new THREE.Vector3(0, 0, 1) };
  const down = (x: number, y: number) => new THREE.Ray(new THREE.Vector3(x, y, 100), new THREE.Vector3(0, 0, -1));
  const a = onMotion(frame, down(10, 0)) as THREE.Vector3;
  const b = onMotion(frame, down(0, 10)) as THREE.Vector3;
  expect(angleAbout(frame.axis, a, b)).toBeCloseTo(90, 9);
  expect(angleAbout(frame.axis, b, a)).toBeCloseTo(-90, 9);
  // Edge-on, the plane gives no angle.
  expect(onMotion(frame, new THREE.Ray(new THREE.Vector3(0, -100, 1), new THREE.Vector3(0, 1, 0)))).toBeUndefined();
  const slider = { kind: "slider" as const, origin: new THREE.Vector3(0, 0, 5), axis: new THREE.Vector3(1, 0, 0) };
  expect(onMotion(slider, new THREE.Ray(new THREE.Vector3(12, -100, 5), new THREE.Vector3(0, 1, 0)))).toBeCloseTo(12, 9);
  expect(onMotion(slider, new THREE.Ray(new THREE.Vector3(-3, 7, 100), new THREE.Vector3(0, 0, -1)))).toBeCloseTo(-3, 9);
  expect(onMotion(slider, new THREE.Ray(new THREE.Vector3(-100, 0, 5), new THREE.Vector3(1, 0, 0)))).toBeUndefined();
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

const model = (angle: string) => `import { body, revolute, slider } from "@patchwork-cad/features";
export const defaultParams = { lid_angle: 30 };
export default function main({ lid_angle } = defaultParams) {
  const base = body(() => null);
  const lid = body(() => null);
  const hinge = revolute({ base, at: base.faceAt([0, 0, 0]), part: lid, to: lid.faceAt([0, 0, 0])${angle} });
  const s = slider({ base, at: base.faceAt([0, 0, 0]), part: hinge, to: hinge.lid.faceAt([0, 0, 0]), offset: 2 * lid_angle });
  return { base, lid: s };
}
`;
const target = (angle: string, name = "hinge", kind: ShownJoint["kind"] = "revolute") => {
  const source = model(angle);
  const a = analyze(source);
  return dragTarget(timeline(source, a, []), parameters(source, a), { name, kind }, source);
};

test("a drag writes a joint's value where it is: a number or a left out argument, or the parameter it is", () => {
  expect(target(", angle: 30")).toEqual({ kind: "argument", param: "angle" });
  expect(target(", angle: -12.5")).toEqual({ kind: "argument", param: "angle" });
  expect(target("")).toEqual({ kind: "argument", param: "angle" });
  expect(target(", angle: lid_angle")).toEqual({ kind: "parameter", param: "angle", key: "lid_angle" });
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
