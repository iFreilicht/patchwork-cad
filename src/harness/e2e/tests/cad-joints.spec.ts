/**
 * Joints (research/27): a revolute from the toolbar picking the part's connector, then the base's;
 * dragging a placed part, shown at once and written when the drag ends, in one undo step; a value
 * that is an expression, which a drag can't change; the viewer's drags, which write nothing; and
 * another model placed as a part by a drop on a face.
 */
import type { Page } from "@playwright/test";
import { CAD_MODULES, cameraDirection, createModel, dialog, docUrl, editorView, entities, modelSource, openWithTool, pickNear, setModelSource, timelineEntry, toolbarButton, type Entity } from "../cad.ts";
import { drag, sidebarDocuments } from "../documents.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame, pressMod } from "../ui.ts";

test.use({ siteModules: CAD_MODULES });

const shots = process.env["CAD_SHOTS"];

/** A 60 × 40 × 6 plate and a 10 × 10 × 10 block beside it, and with `hinge`, the block turning on the plate's top. */
const model = (hinge?: string, at = "plate.end") => `import { sketch, plane, rect, extrude${hinge ? ", revolute, any" : ""} } from "@patchwork-cad/features";
export default function main() {
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [60, 40] }) }), distance: 6 });
  const block = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [100, 0], to: [110, 10] }) }), distance: 10 });
${hinge ? `  const hinge = revolute({ part: block, to: block.start, base: plate, at: ${at}, angle: ${hinge}, range: [0, 90] });\n  return { plate, block: hinge };` : "  return { plate, block };"}
}
`;

const viewer = (page: Page) => page.locator(".cad-model__viewer").first();
const status = (page: Page) => page.locator(".cad-model__status").first();
const hook = <T,>(page: Page, fn: string, arg: unknown) => viewer(page).evaluate((el, [f, a]) => (el as unknown as { cadViewer: Record<string, (x: unknown) => unknown> }).cadViewer[f as string]!(a) as T, [fn, arg] as const);
const centroid = (page: Page, e: Entity) => hook<number[] | undefined>(page, "centroid", e);
const screenPoint = (page: Page, e: Entity) => hook<{ x: number; y: number } | undefined>(page, "screenPoint", e);
/** The faces of body `body` by their centroids' distance from `near`, nearest first. */
async function facesNear(page: Page, body: string, near: [number, number, number]): Promise<{ face: Entity; at: number[] }[]> {
  const out: { face: Entity; at: number[]; d: number }[] = [];
  for (const face of (await entities(page, "face")).filter((f) => f.body === body)) {
    const at = await centroid(page, face);
    if (at) out.push({ face, at, d: Math.hypot(at[0]! - near[0], at[1]! - near[1], at[2]! - near[2]) });
  }
  if (!out.length) throw new Error(`${body} has no faces in the view`);
  return out.sort((a, b) => a.d - b.d);
}
const faceNear = async (page: Page, body: string, near: [number, number, number]) => (await facesNear(page, body, near))[0]!;
/** Where on the screen the face of `body` nearest to `near` that is in the view can be pressed. */
async function pointNear(page: Page, body: string, near: [number, number, number]): Promise<{ x: number; y: number }> {
  for (const { face } of await facesNear(page, body, near)) {
    const at = await screenPoint(page, face);
    if (at) return at;
  }
  throw new Error(`no face of ${body} is in the view`);
}

/** Waits until the view has shown the same shapes for a while, e.g. the bodies before the open feature after a build. */
async function settled(page: Page) {
  let last = "";
  await expect
    .poll(async () => {
      const now = (await viewer(page).getAttribute("data-shapes")) ?? "";
      const same = now !== "" && now === last;
      last = now;
      return same;
    }, { intervals: [500], timeout: 30_000 })
    .toBe(true);
}

async function open(page: Page, source: string, last: string) {
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await page.getByRole("button", { name: "Hide context sidebar", exact: true }).click();
  await setModelSource(page, source, "replace");
  await expect(timelineEntry(page, last)).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await expect.poll(() => entities(page, "face").then((f) => f.length), { timeout: 60_000 }).toBeGreaterThan(0);
  // Changes within 500 ms of each other are one undo step (research/16).
  await page.waitForTimeout(600);
}

/** Presses on the side of the placed block and drags it `dx` pixels to the right in steps, without releasing. */
async function dragBlock(page: Page, body: string, dx: number) {
  const at = await pointNear(page, body, [30, 15, 11]);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 10, at.y, { steps: 3 });
  await page.mouse.move(at.x + dx, at.y, { steps: 10 });
}

test("a revolute from the toolbar picks the part's connector, then the base's, and places the part there", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page, model(), "block");
  await toolbarButton(page, "Revolute").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "revolute1");
  const field = (param: string) => dialog(page).locator(`.cad-editor__field[data-param="${param}"]`);
  // The part's connector first, as it is picked first: "this part, attached there, to that one, fixed there".
  expect(await dialog(page).locator(".cad-editor__field").evaluateAll((fields) => fields.map((f) => `${f.getAttribute("data-param")}:${f.querySelector(":scope > span")?.textContent}`))).toEqual(["type:Type", "to:Attached", "at:Fixed", "angle:Angle", "offset:Offset", "range:Range", "flip:Flip"]);
  await expect(field("to").getByRole("button", { name: "Done selecting" })).toBeVisible();
  await expect(viewer(page)).toHaveAttribute("data-pick", "any");
  await expect(dialog(page).locator(".cad-editor__problem")).toHaveText("Failed: to: select a face or an edge of the part", { timeout: 30_000 });
  // The block's top, then the plate's right side, which the dialog doesn't cover, once the view shows the bodies before the joint again.
  await pickNear(page, "face", [105, 5, 10], "block");
  await expect(field("at").getByRole("button", { name: "Done selecting" })).toBeVisible();
  await expect(dialog(page).locator(".cad-editor__problem")).toHaveText("Failed: at: select a face or an edge of the base", { timeout: 30_000 });
  await settled(page);
  await pickNear(page, "face", [60, 20, 3], "plate");
  await expect(field("at").getByRole("button", { name: "Select face or edge" })).toBeVisible();
  // The header names the part, then what it is mounted on.
  await expect(dialog(page).locator(".cad-editor__dialog-header .cad-editor__on")).toHaveText(["mounts block", "on plate"]);
  const source = await modelSource(page);
  const call = /const revolute1 = revolute\(\{ (.*) \}\);/.exec(source)?.[1]?.split(", ").sort();
  expect(call).toEqual(["angle: 0", "at: plate.side.right", "base: plate", "part: block", "to: block.end"]);
  expect(source).toContain('import { sketch, plane, rect, extrude, revolute } from "@patchwork-cad/features";');
  // It stands for the block in the result.
  expect(source).toContain("return { plate, block: revolute1 };");
  await expect(timelineEntry(page, "revolute1")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  // In the timeline, the block's lane goes on through the joint, and the plate's goes into it.
  await expect(page.locator('.cad-editor__lanes path[data-link="mount"]').first()).toBeAttached();
  // The block's top lies on the plate's side, facing it: the block sticks out of the plate, its bottom 10 further.
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await faceNear(page, "revolute1", [70, 20, 3])).at.map((x) => Math.round(x)), { timeout: 30_000 }).toEqual([70, 20, 3]);
  // The dialog's type renames the call; a rigid joint has no range.
  await timelineEntry(page, "revolute1").click();
  await expect(dialog(page).getByLabel("Type", { exact: true })).toHaveValue("revolute");
  await dialog(page).getByLabel("Range from", { exact: true }).fill("0");
  await dialog(page).getByLabel("Range from", { exact: true }).press("Enter");
  await expect.poll(() => modelSource(page)).toContain("range: [0, 0]");
  await dialog(page).getByLabel("Type", { exact: true }).selectOption("rigid");
  await expect.poll(() => modelSource(page)).toMatch(/const revolute1 = rigid\(\{ [^}]*base: plate[^}]*\}\);/);
  expect(await modelSource(page)).not.toContain("range");
  if (shots) await page.screenshot({ path: `${shots}/joints-toolbar.png` });
});

test("dragging a placed part turns its joint, shown at once and written when the drag ends, in one undo step", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  const source = model("45");
  await open(page, source, "hinge");
  const at = await pointNear(page, "hinge", [30, 15, 11]);
  await page.mouse.move(at.x, at.y);
  await expect(status(page)).toContainText("Drag to turn hinge");
  await expect(viewer(page)).toHaveAttribute("data-movable", "hinge");

  await dragBlock(page, "hinge", 120);
  // Moved in the view before the model builds; the status bar says the value.
  await expect(viewer(page)).toHaveAttribute("data-dragging", "hinge");
  await expect(viewer(page)).toHaveAttribute("data-pose", "hinge");
  await expect(status(page)).toContainText(/hinge: \d+(\.\d+)?°/);
  expect(await modelSource(page)).toBe(source);
  const shown = /hinge: (\d+(?:\.\d+)?)°/.exec((await status(page).textContent()) ?? "")![1]!;
  await page.mouse.up();
  // Written where it is, in its range, then built: the pose is the model's again.
  await expect.poll(() => modelSource(page)).toContain(`angle: ${shown}, range: [0, 90]`);
  expect(+shown).not.toBe(45);
  expect(+shown).toBeGreaterThanOrEqual(0);
  expect(+shown).toBeLessThanOrEqual(90);
  await expect(viewer(page)).toHaveAttribute("data-pose", "", { timeout: 30_000 });
  await expect(timelineEntry(page, "hinge")).toHaveAttribute("data-status", "ok");
  await page.waitForTimeout(600);
  await page.locator(".cad-editor__stage").focus();
  await pressMod(page, "z");
  await expect.poll(() => modelSource(page)).toBe(source);
});

test("a joint whose value is an expression isn't dragged: the status bar says why, and the drag orbits", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  const source = model("40 + 5", "any(plate.end, plate.end, plate.end, plate.end, plate.end, plate.end)");
  await open(page, source, "hinge");
  const at = await pointNear(page, "hinge", [30, 15, 11]);
  await page.mouse.move(at.x, at.y);
  await expect(status(page)).toContainText("Can't drag: hinge's angle is 40 + 5, which a drag can't change");
  await expect(viewer(page)).not.toHaveAttribute("data-movable", /./);
  const before = await cameraDirection(page);
  await dragBlock(page, "hinge", 120);
  await page.mouse.up();
  expect(await cameraDirection(page)).not.toEqual(before);
  expect(await modelSource(page)).toBe(source);
  // A long reference is cut off in its field: the dialog doesn't scroll sideways.
  await timelineEntry(page, "hinge").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "hinge");
  expect(await dialog(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
});

test("a joint's angle as a parameter: dragged into its default, then into the shown configuration's value; in degrees, limited by the joint's range", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  const source = model("lid_angle").replace("export default function main() {", "export const defaultParams = { lid_angle: 45 };\nexport default function main({ lid_angle }) {");
  await open(page, source, "hinge");
  const defaultOf = async () => /lid_angle: (-?[\d.]+)/.exec(await modelSource(page))?.[1];
  await dragBlock(page, "hinge", 120);
  await page.mouse.up();
  // The default changes, the call doesn't.
  await expect.poll(defaultOf).not.toBe("45");
  expect(await modelSource(page)).toContain("angle: lid_angle, range: [0, 90]");
  await expect(viewer(page)).toHaveAttribute("data-pose", "", { timeout: 30_000 });

  // A position as a configuration, "Open": shown, a drag changes its value, and not the default.
  const doc = docUrl(page);
  await page.evaluate(async (url) => {
    const repo = (window as unknown as { repo: { find(u: string): Promise<{ change(fn: (d: { cad?: { configurations?: unknown[] } }) => void): void }> } }).repo;
    (await repo.find(url)).change((d) => {
      d.cad ??= {};
      d.cad.configurations = [{ id: "open", name: "Open", params: { lid_angle: 80 } }];
    });
  }, doc);
  const configurationRow = page.locator(".cad-editor__browser").getByRole("list", { name: "Configurations" }).locator('.cad-editor__named-row[data-name="Open"]');
  await configurationRow.getByRole("button", { name: "Open" }).click();
  await expect(status(page)).toContainText('Shown with configuration "Open"', { timeout: 30_000 });
  await expect(timelineEntry(page, "hinge")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  const before = await defaultOf();
  const openValue = () => page.evaluate(async (url) => ((await (window as unknown as { repo: { find(u: string): Promise<{ doc(): { cad: { configurations: { params: Record<string, unknown> }[] } } }> } }).repo.find(url)).doc().cad.configurations[0]!.params["lid_angle"]), doc);
  // Choosing it opens the parameters' dialog, which is closed to reach the block.
  await page.keyboard.press("Escape");
  await expect(page.locator('section[aria-label="Parameters"]')).toHaveCount(0);
  await page.waitForTimeout(600);
  await dragBlock(page, "hinge", -120);
  await page.mouse.up();
  await expect.poll(openValue).not.toBe(80);
  expect(await defaultOf()).toBe(before);

  // In the parameters' dialog: degrees, and a value past the end of the joint's range marked as that.
  await page.locator(".cad-editor__params-entry").click();
  const row = page.locator('section[aria-label="Parameters"] tr[data-param="lid_angle"]');
  await expect(row.locator(".cad-editor__param-unit")).toHaveText("°");
  const override = row.getByLabel("lid_angle in Open", { exact: true });
  await override.fill("120");
  await override.press("Enter");
  await expect(row.locator(".cad-editor__param-final")).toHaveAttribute("data-problem", "true", { timeout: 60_000 });
  await expect(row.locator(".cad-editor__param-final")).toHaveAttribute("title", "120 is more than 90, where the range of hinge ends");

  // The range's end as a parameter, with the defaults shown.
  await page.locator(".cad-editor__browser").getByRole("list", { name: "Configurations" }).locator('.cad-editor__named-row[data-name="Defaults"]').getByRole("button", { name: "Defaults" }).click();
  await timelineEntry(page, "hinge").click();
  await dialog(page).getByRole("button", { name: "Make a parameter of Range to" }).click();
  await expect.poll(() => modelSource(page)).toContain("angle: lid_angle, range: [0, angle_max]");
  expect(await modelSource(page)).toMatch(/export const defaultParams = \{ lid_angle: -?[\d.]+, angle_max: 90 \};/);
});

/** The plate and the block, the block mounted on the plate's top by a joint of `kind` with `args`, as `hinge`. */
const mounted = (kind: string, args: string) => model().replace("extrude }", `extrude, ${kind} }`).replace("  return { plate, block };", `  const hinge = ${kind}({ part: block, to: block.start, base: plate, at: plate.end, ${args} });\n  return { plate, block: hinge };`);
/** The numbers of the hinge's call, by argument. */
const argsOf = async (page: Page) => Object.fromEntries([...(/const hinge = \w+\(\{([^\n]*)\}\);/.exec(await modelSource(page))?.[1] ?? "").matchAll(/(\w+): (-?[\d.]+)/g)].map((m) => [m[1]!, +m[2]!]));

test("joints with more freedom: a planar moves in its plane and turns with Ctrl, a cylindrical turns and slides, a ball turns", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page, mounted("planar", "x: 0, y: 0, angle: 0"), "hinge");
  const drag = async (dx: number, dy: number, ctrl = false) => {
    const at = await pointNear(page, "hinge", [30, 15, 11]);
    await page.mouse.move(at.x, at.y);
    if (ctrl) await page.keyboard.down("Control");
    await page.mouse.down();
    await page.mouse.move(at.x + dx, at.y + dy, { steps: 12 });
    await page.mouse.up();
    if (ctrl) await page.keyboard.up("Control");
    await expect(viewer(page)).toHaveAttribute("data-pose", "", { timeout: 30_000 });
    await page.waitForTimeout(600);
  };
  // A planar's drag moves it in the plane, in x and y, keeping its turn.
  await drag(80, 40);
  const moved = await argsOf(page);
  expect(Math.hypot(moved["x"]!, moved["y"]!)).toBeGreaterThan(1);
  expect(moved["angle"]).toBe(0);
  // With Ctrl, it turns about its normal and stays where it is.
  await drag(60, -60, true);
  const turned = await argsOf(page);
  expect(turned["angle"]).not.toBe(0);
  expect([turned["x"], turned["y"]]).toEqual([moved["x"], moved["y"]]);

  // A cylindrical turns about the plate's normal and slides along it.
  await setModelSource(page, mounted("cylindrical", "angle: 0, offset: 0"), "replace");
  await expect(timelineEntry(page, "hinge")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await page.waitForTimeout(600);
  await drag(80, -60);
  const cylinder = await argsOf(page);
  expect(cylinder["angle"]).not.toBe(0);
  expect(cylinder["offset"]).not.toBe(0);

  // A ball turns about the point on the plate's top.
  await setModelSource(page, mounted("ball", "pitch: 0, yaw: 0, roll: 0"), "replace");
  await expect(timelineEntry(page, "hinge")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await page.waitForTimeout(600);
  await drag(60, 40);
  const ball = await argsOf(page);
  expect(Math.hypot(ball["pitch"]!, ball["yaw"]!, ball["roll"]!)).toBeGreaterThan(1);
});

test("a joint's ranges by value in its dialog; a new type keeps what it takes of the arguments", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page, mounted("planar", "x: 5, y: 0, angle: 30, range: { x: [-20, 20], angle: [0, 90] }"), "hinge");
  await timelineEntry(page, "hinge").click();
  await expect(dialog(page).getByLabel("Range of x from", { exact: true })).toHaveValue("-20");
  await expect(dialog(page).getByLabel("Range of y to", { exact: true })).toHaveValue("");
  // A range of y, the other end the value itself.
  await dialog(page).getByLabel("Range of y to", { exact: true }).fill("15");
  await dialog(page).getByLabel("Range of y to", { exact: true }).press("Enter");
  await expect.poll(() => modelSource(page)).toContain("range: { x: [-20, 20], y: [0, 15], angle: [0, 90] }");
  // A revolute turns by the angle alone: x and y go, and the angle's range is its range.
  await dialog(page).getByLabel("Type", { exact: true }).selectOption("revolute");
  await expect.poll(() => modelSource(page)).toContain("const hinge = revolute({ part: block, to: block.start, base: plate, at: plate.end, angle: 30, range: [0, 90] });");
  await expect(timelineEntry(page, "hinge")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  // A cylindrical by name again.
  await dialog(page).getByLabel("Type", { exact: true }).selectOption("cylindrical");
  await expect.poll(() => modelSource(page)).toContain("const hinge = cylindrical({ part: block, to: block.start, base: plate, at: plate.end, angle: 30, range: { angle: [0, 90] } });");
});

test("the viewer's drags move the part and write nothing", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  const source = model("45");
  await open(page, source, "hinge");
  await openWithTool(page, "cad-model-viewer");
  await expect(page.locator(".cad-model--viewer")).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
  await expect.poll(() => entities(page, "face").then((f) => f.filter((x) => x.body === "hinge").length), { timeout: 60_000 }).toBeGreaterThan(0);
  await dragBlock(page, "hinge", 120);
  await expect(status(page)).toContainText(/hinge: \d+(\.\d+)?°/);
  await page.mouse.up();
  await expect(viewer(page)).toHaveAttribute("data-pose", "hinge");
  await page.waitForTimeout(1000);
  expect(await modelSource(page)).toBe(source);
});

test("another model as a part: imported, all its bodies adopted and returned, nothing opened; a joint mounts its second body", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  const plate = `import { sketch, plane, rect, extrude } from "@patchwork-cad/features";
export default function main() {
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [60, 40] }) }), distance: 6 });
  return { plate };
}
`;
  const parts = `import { sketch, plane, rect, extrude } from "@patchwork-cad/features";
export default function main() {
  const lid = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [65, 0], to: [80, 10] }) }), distance: 3 });
  const pin = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [88, 0], to: [98, 10] }) }), distance: 8 });
  return { lid, pin };
}
`;
  await open(page, plate, "plate");
  const docs = await sidebarDocuments(page, { Parts: { data: { "@patchwork": { type: "cad-model" }, title: "Parts", content: parts, mimeType: "application/javascript", cad: {} } } });
  const top = await faceNear(page, "plate", [30, 20, 6]);
  await drag(page, "Parts", await pointNear(page, "plate", top.at as [number, number, number]));
  const insert = page.locator('.cad-editor__dialog[data-feature="insert"]');
  await expect(insert.getByRole("radio")).toHaveText(["Part", "Import", "Annotation"]);
  await insert.getByRole("radio", { name: "Part" }).click();

  // Its bodies where the model has them, all returned; nothing is opened.
  await expect.poll(() => modelSource(page)).toContain("  const { lid, pin } = model({ of: partsModel });\n  return { plate, lid, pin };");
  expect(await modelSource(page)).toMatch(new RegExp(`import \\* as partsModel from "${docs["Parts"]}#[^"]+";`));
  await expect(editorView(page)).toHaveAttribute("data-selection", "");
  await expect(viewer(page)).toHaveAttribute("data-shapes", /\blid:\d+.*\bpin:\d+/, { timeout: 60_000 });

  // A slider of the second body, the pin, onto the plate's right side.
  await page.waitForTimeout(600);
  await toolbarButton(page, "Slider").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "slider1");
  await expect.poll(() => entities(page, "face").then((f) => f.some((x) => x.body === "pin")), { timeout: 60_000 }).toBe(true);
  await settled(page);
  await pickNear(page, "face", [93, 5, 8], "pin");
  await expect.poll(() => modelSource(page)).toContain("part: pin, to: pin.pin.end");
  await settled(page);
  await pickNear(page, "face", [60, 20, 3], "plate");
  await expect(timelineEntry(page, "slider1")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  expect(await modelSource(page)).toContain("return { plate, lid, pin: slider1 };");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await faceNear(page, "slider1", [68, 20, 3])).at.map((x) => Math.round(x)), { timeout: 30_000 }).toEqual([68, 20, 3]);
});

test("another model's parameters in model()'s dialog: a value over its default, a parameter of it, an unknown one failing it, and its default again", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  const parts = `import { sketch, plane, rect, extrude } from "@patchwork-cad/features";
export const defaultParams = { width: 15, height: 3 };
export default function main({ width, height }) {
  const lid = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [65, 0], to: [65 + width, 10] }) }), distance: height });
  return { lid };
}
`;
  await open(page, model(), "block");
  const docs = await sidebarDocuments(page, { Parts: { data: { "@patchwork": { type: "cad-model" }, title: "Parts", content: parts, mimeType: "application/javascript", cad: {} } } });
  await drag(page, "Parts", await pointNear(page, "plate", [30, 20, 6]));
  await page.locator('.cad-editor__dialog[data-feature="insert"]').getByRole("radio", { name: "Part" }).click();
  await expect.poll(() => modelSource(page)).toContain("  const { lid } = model({ of: partsModel });");
  expect(await modelSource(page)).toMatch(new RegExp(`import \\* as partsModel from "${docs["Parts"]}#[^"]+";`));
  await expect(timelineEntry(page, "lid")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });

  // A row per parameter of the model, its default showing.
  await timelineEntry(page, "lid").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "lid");
  const width = dialog(page).getByLabel("Parameters: width", { exact: true });
  await expect(width).toHaveAttribute("placeholder", "15");
  await expect(dialog(page).getByLabel("Parameters: height", { exact: true })).toHaveAttribute("placeholder", "3");
  await expect(dialog(page).locator('[data-param="params"] [data-value="width"]')).toContainText("mm");

  // A value over the default, built with it.
  await width.fill("30");
  await width.press("Enter");
  await expect.poll(() => modelSource(page)).toContain("model({ of: partsModel, params: { width: 30 } })");
  await expect(timelineEntry(page, "lid")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await expect.poll(async () => (await faceNear(page, "lid", [95, 5, 3])).at.map((x) => Math.round(x)), { timeout: 30_000 }).toEqual([95, 5, 1.5].map(Math.round));

  // ƒ: a parameter of this model, with the value as its default.
  await dialog(page).getByRole("button", { name: "Make a parameter of Parameters: width" }).click();
  await expect.poll(() => modelSource(page)).toContain("model({ of: partsModel, params: { width: width } })");
  expect(await modelSource(page)).toMatch(/export const defaultParams = \{ width: 30 \};/);

  // A name the model hasn't fails it, and says which it has.
  await page.keyboard.press("Escape");
  await setModelSource(page, (await modelSource(page)).replace("params: { width: width }", "params: { width: width, depth: 4 }"), "replace");
  await expect(timelineEntry(page, "lid")).toHaveAttribute("data-status", "failed", { timeout: 60_000 });
  await timelineEntry(page, "lid").click();
  await expect(dialog(page).locator(".cad-editor__problem")).toContainText("params: depth isn't a parameter of the model, whose parameters are width, height");
  await expect(dialog(page).getByLabel("Parameters: depth", { exact: true })).toHaveValue("4");

  // Cleared, both are the model's defaults again.
  for (const key of ["depth", "width"]) {
    await dialog(page).getByLabel(`Parameters: ${key}`, { exact: true }).fill("");
    await dialog(page).getByLabel(`Parameters: ${key}`, { exact: true }).press("Enter");
  }
  await expect.poll(() => modelSource(page)).toContain("const { lid } = model({ of: partsModel });");
  await expect(timelineEntry(page, "lid")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
});

test("models and code have a section of their own; Select document picks the model a model() calls among them, and a drop on Model does too", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  const parts = (x: number) => `import { sketch, plane, rect, extrude } from "@patchwork-cad/features";
export const defaultParams = { width: 15 };
export default function main({ width }) {
  const lid = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [${x}, 0], to: [${x} + width, 10] }) }), distance: 3 });
  return { lid };
}
`;
  await open(page, model(), "block");
  const docs = await sidebarDocuments(page, {
    Parts: { data: { "@patchwork": { type: "cad-model" }, title: "Parts", content: parts(65), mimeType: "application/javascript", cad: {} } },
    Bracket: { data: { "@patchwork": { type: "cad-model" }, title: "Bracket", content: parts(-40), mimeType: "application/javascript", cad: {} } },
    Helpers: { file: "helpers.js", mimeType: "application/javascript", text: "export const gap = 2;\n" },
    Notes: { data: { title: "Notes", gap: 2 } },
  });
  await drag(page, "Parts", await pointNear(page, "plate", [30, 20, 6]));
  await page.locator('.cad-editor__dialog[data-feature="insert"]').getByRole("radio", { name: "Part" }).click();
  await expect.poll(() => modelSource(page)).toContain("  const { lid } = model({ of: partsModel });");
  await page.keyboard.press("Escape");

  // Models and JS files under Models & Code, data under Documents.
  const section = (heading: string) => page.locator(".cad-editor__documents").filter({ has: page.getByRole("heading", { name: heading, exact: true }) });
  for (const title of ["Bracket", "Helpers", "Notes"]) {
    await drag(page, title, page.locator(".cad-editor__documents").first());
    await expect(page.locator(".cad-editor__document-row", { hasText: title })).toHaveCount(1);
  }
  await expect(section("Models & Code").locator(".cad-editor__document-row")).toHaveCount(3);
  for (const title of ["Parts", "Bracket", "Helpers"]) await expect(section("Models & Code").locator(".cad-editor__document-row", { hasText: title })).toHaveCount(1);
  await expect(section("Documents").locator(".cad-editor__document-row")).toHaveText([/Notes/]);

  // Select document: the models stand out, the rest fade; a click on one uses it, through its import.
  await timelineEntry(page, "lid").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "lid");
  await dialog(page).getByRole("button", { name: "Select document" }).click();
  await expect(status(page)).toContainText("Select a model in Models & Code");
  const row = (title: string) => page.locator(".cad-editor__document-row", { hasText: title });
  for (const [title, pickable] of [["Parts", "true"], ["Bracket", "true"], ["Helpers", "false"], ["Notes", "false"]] as const) await expect(row(title)).toHaveAttribute("data-pickable", pickable);
  await row("Notes").locator(".cad-editor__browser-name").click({ force: true });
  expect(await modelSource(page)).toContain("model({ of: partsModel })");
  await row("Bracket").locator(".cad-editor__browser-name").click();
  const bracket = /import \* as (\w+) from "[^"]+";/g;
  await expect.poll(() => modelSource(page)).toMatch(/model\(\{ of: bracket \}\)/);
  expect([...(await modelSource(page)).matchAll(bracket)].map((m) => m[1])).toEqual(["partsModel", "bracket", "helpers"]);
  await expect(row("Parts")).not.toHaveAttribute("data-pickable", /./);
  await expect(timelineEntry(page, "lid")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await expect.poll(async () => (await faceNear(page, "lid", [-32.5, 5, 3])).at[0]!, { timeout: 30_000 }).toBeLessThan(-20);

  // Dropped on Model, a model is used too: through its import, which there is.
  await drag(page, "Parts", dialog(page).locator('[data-param="of"] [data-drop="model"]'));
  await expect.poll(() => modelSource(page)).toContain("model({ of: partsModel })");
  expect((await modelSource(page)).match(new RegExp(docs["Parts"]!, "g"))).toHaveLength(1);
});
