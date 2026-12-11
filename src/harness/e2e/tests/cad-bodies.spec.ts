/**
 * Bodies as lineages (research/15): lanes beneath the timeline, the browser with per-user
 * visibility and outputs, the return entry, picking bodies, joining or branching, and combine, on
 * M4 (a joined boss, a corner cut by a copy, a private fork and a lid).
 */
import type { Page } from "@playwright/test";
import { CAD_MODULES, createModel, dialog, docPathWith, editorView, entities, exampleSource, hideSidebars, modelSource, openCode, pickNear, reloadStored, setModelSource, timelineEntry, toolbarButton, versionChips, type Entity } from "../cad.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame } from "../ui.ts";

test.use({ siteModules: CAD_MODULES });

const shots = process.env["CAD_SHOTS"];

const browser = (page: Page) => page.getByRole("complementary", { name: "Browser" });
/** Rows of bodies and sketches, not of views or configurations. */
const BODY_ROW = ".cad-editor__browser-row:not(.cad-editor__named-row)";
const row = (page: Page, name: string) => browser(page).locator(`${BODY_ROW}[data-name="${name}"]`);
const rows = (page: Page) => browser(page).locator(BODY_ROW).evaluateAll((els) => els.map((e) => `${e.getAttribute("data-name")}:${e.getAttribute("data-version")}${e.getAttribute("data-visible") === "true" ? " shown" : ""}`));
const eye = (page: Page, name: string) => row(page, name).getByRole("button", { name: /^(Hide|Show) / });
const marker = (page: Page) => page.getByRole("slider", { name: "Timeline marker" });
/** Moves the timeline marker `steps` back from the end, past the return. */
async function markerBack(page: Page, steps: number) {
  await marker(page).focus();
  await page.keyboard.press("End");
  for (let i = 0; i < steps; i++) await page.keyboard.press("ArrowLeft");
}
/** The bodies the 3D view shows. */
const shownBodies = async (page: Page) => [...new Set((await entities(page, "face")).map((e) => e.body))].sort();
const returned = async (page: Page) => /return (.*);/.exec(await modelSource(page))?.[1];
const lanes = (page: Page) => page.locator(".cad-editor__lanes");
const hovered = (page: Page) => page.locator(".cad-model__viewer").first().evaluate((el) => (el as unknown as { cadViewer: { highlighted(s: "hover"): Entity[] } }).cadViewer.highlighted("hover"));
const returnEntry = (page: Page) => page.locator(".cad-editor__return");

async function openM4(page: Page) {
  await page.setViewportSize({ width: 1600, height: 900 });
  await bootToFrame(page);
  await createModel(page);
  // Once the model has opened: during its navigation, the sidebar's button may not take the click.
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await hideSidebars(page);
  await setModelSource(page, exampleSource("m4"));
  await expect(timelineEntry(page, "lid")).toHaveAttribute("data-status", "ok", { timeout: 120_000 });
  await expect(editorView(page)).toHaveAttribute("data-state", "ready");
}

test("M4's bodies: the browser lists what exists at the marker, the lanes show how they fork, copy and merge", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await openM4(page);
  await page.mouse.move(0, 0);
  // Past the return, at the end, what main returns: plate, the body from sketch1 to notched, and lid, a copy.
  await expect(editorView(page)).toHaveAttribute("data-marker", "13");
  await expect(browser(page).getByText("Returned")).toBeVisible();
  await expect.poll(() => rows(page)).toEqual(["plate:notched shown", "lid:lid shown"]);
  await expect.poll(() => shownBodies(page)).toEqual(["lid", "notched"]);
  await expect(lanes(page)).toHaveAttribute("data-rows", "5");
  // One lane per lineage: plate's, the boss's (from sketch2), and rounded's, the cutter's, which is moved to the corner, and lid's.
  const laneNames = await lanes(page).locator("path.cad-editor__lane[data-name]").evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute("data-name")))]);
  expect(laneNames.sort()).toEqual(["boss", "cutter", "lid", "plate", "rounded"]);
  // Links: the boss and the corner merge into the plate, rounded forks, the cutter and the lid are copies.
  const links = await lanes(page).locator("path.cad-editor__lane[data-link]").evaluateAll((els) => els.map((e) => e.getAttribute("data-link")).sort());
  expect(links).toEqual(Array(2).fill(["copy", "copy", "fork", "merge", "merge"]).flat().sort());
  // Ports, each drawn before and past the marker: plate and lid are returned, rounded is private.
  expect(await lanes(page).locator('path.cad-editor__lane-port[data-returned="true"]').count()).toBe(4);
  expect(await lanes(page).locator('path.cad-editor__lane-port[data-returned="false"]').count()).toBe(2);
  if (shots) await page.screenshot({ path: `${shots}/bodies-m4.png` });
  if (shots) await page.locator(".cad-editor__timeline-wrap").screenshot({ path: `${shots}/bodies-m4-timeline.png` });

  // Hovering a body highlights it in the view and its lane, drawn over the others.
  await row(page, "plate").hover();
  await expect(lanes(page).locator('path.cad-editor__lane[data-name="plate"]').first()).toHaveAttribute("data-hovered", "true");

  // Before the return, everything that no feature used: also rounded, which main doesn't return.
  await markerBack(page, 1);
  await expect(editorView(page)).toHaveAttribute("data-marker", "12");
  await expect(returnEntry(page)).toHaveAttribute("data-past-marker", "true");
  await expect(browser(page).getByText("Before the return")).toBeVisible();
  await expect.poll(() => rows(page)).toEqual(["plate:notched shown", "rounded:rounded shown", "lid:lid shown"]);
  await expect.poll(() => shownBodies(page)).toEqual(["lid", "notched", "rounded"]);
  if (shots) await page.screenshot({ path: `${shots}/bodies-before-return.png` });

  // Rolled back to before joined, plate is the extrusion and the boss a body of its own.
  await markerBack(page, 8);
  await expect(editorView(page)).toHaveAttribute("data-marker", "5");
  await expect.poll(() => rows(page)).toEqual(["plate:plate shown", "boss:fillet1 shown"]);
  await expect(browser(page).getByText("At the timeline marker")).toBeVisible();
  await expect.poll(() => shownBodies(page)).toEqual(["fillet1", "plate"]);
  await page.keyboard.press("Home");
  await expect.poll(() => rows(page)).toEqual([]);
  // The ⏭ button goes past the return.
  await page.getByRole("button", { name: "Move the timeline marker to the end" }).click();
  await expect(editorView(page)).toHaveAttribute("data-marker", "13");
});

/** An entry's node in the lanes, by its version: drawn before and past the marker, the first one. */
const node = (page: Page, version: string) => lanes(page).locator(`g.cad-editor__node:has(circle[data-version="${version}"])`).first();
const centre = async (page: Page, version: string) => {
  const box = (await node(page, version).locator("circle.cad-editor__lane-dot").boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const lineage = (page: Page) => page.locator('.cad-editor__entry[data-lineage="true"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-name")));
const hoveredEntries = (page: Page) => page.locator('.cad-editor__entry[data-hovered="true"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-name")));
const selfCode = (page: Page) => page.locator(".cad-model__code .cad-model__related--self").allTextContents();

test("hovering is one thing wherever it starts: an entry, its node or code, a lineage in the browser or the lanes, the return", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await openM4(page);
  await openCode(page);
  await page.mouse.move(0, 0);

  // A lineage in the browser: the feature a click opens shows as hovered, its code underlined; its others are marked.
  await row(page, "plate").hover();
  await expect.poll(() => hoveredEntries(page)).toEqual(["notched"]);
  await expect.poll(() => lineage(page)).toEqual(["sketch1", "plate", "joined", "notched"]);
  await expect.poll(() => selfCode(page)).toEqual([expect.stringContaining("const notched")]);
  if (shots) await page.screenshot({ path: `${shots}/bodies-hover-lineage.png` });

  // The return entry hovers as a feature does, without its dependencies; it highlights the returned lanes.
  await returnEntry(page).hover();
  await expect(returnEntry(page)).toHaveAttribute("data-hovered", "true");
  await expect.poll(() => selfCode(page)).toEqual(["return { plate: notched, lid };"]);
  await expect(page.locator(".cad-editor__entry[data-relation]")).toHaveCount(0);
  await expect(lanes(page).locator('path.cad-editor__lane[data-name="lid"]').first()).toHaveAttribute("data-hovered", "true");
  // Its ports mirror it.
  await expect(lanes(page).locator('g.cad-editor__node:has(path.cad-editor__lane-port[data-returned="true"])').first()).toHaveAttribute("data-hovered", "true");

  // A feature's code: its lane and its body's row in the browser.
  await page.locator(".cad-model__code .cm-line", { hasText: "const lid" }).hover({ position: { x: 30, y: 5 } });
  await expect(row(page, "lid")).toHaveAttribute("data-hovered", "true");
  await expect(row(page, "plate")).not.toHaveAttribute("data-hovered", "true");
  await expect(lanes(page).locator('path.cad-editor__lane[data-name="lid"]').first()).toHaveAttribute("data-hovered", "true");
  // The return's code: the return entry.
  await page.locator(".cad-model__code .cm-line", { hasText: "return { plate" }).hover({ position: { x: 30, y: 5 } });
  await expect(returnEntry(page)).toHaveAttribute("data-cross-hover", "true");

  // Near a node: its entry, which the node mirrors; a click opens it.
  const fillet1 = await centre(page, "fillet1");
  await page.mouse.move(fillet1.x + 5, fillet1.y + 2);
  await expect.poll(() => hoveredEntries(page)).toEqual(["fillet1"]);
  await expect(node(page, "fillet1")).toHaveAttribute("data-hovered", "true");
  await expect(node(page, "boss")).toHaveAttribute("data-relation", "dependency");
  await page.mouse.click(fillet1.x + 5, fillet1.y + 2);
  await expect(dialog(page)).toHaveAttribute("data-feature", "fillet1");
  await expect(node(page, "fillet1")).toHaveAttribute("data-open", "true");
  if (shots) await page.locator(".cad-editor__timeline-wrap").screenshot({ path: `${shots}/bodies-hover-node.png` });

  // On a lane between nodes: its lineage, by the version of that segment, which a click opens.
  const joined = await centre(page, "joined");
  const notched = await centre(page, "notched");
  await page.mouse.move((joined.x + notched.x) / 2, joined.y + 2);
  await expect(row(page, "plate")).toHaveAttribute("data-hovered", "true");
  await expect.poll(() => hoveredEntries(page)).toEqual(["joined"]);
  await expect.poll(() => lineage(page)).toEqual(["sketch1", "plate", "joined", "notched"]);
  await page.mouse.click((joined.x + notched.x) / 2, joined.y + 2);
  await expect(dialog(page)).toHaveAttribute("data-feature", "joined");
  await page.mouse.move(0, 0);
  await expect.poll(() => lineage(page)).toEqual([]);
});

const JOINED = `import { sketch, plane, rect, extrude, chamfer, edge } from "@patchwork-cad/features";

export default function main() {
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [60, 40] }) });
  const plate = extrude({ sketch: sketch1, distance: 8 });
  const sketch2 = sketch({ plane: plane("XY", 8), profile: rect({ from: [10, 10], to: [30, 30] }) });
  const extrude1 = extrude({ sketch: sketch2, distance: 10, operation: "join", target: plate });
  const chamfer1 = chamfer({ body: extrude1, edges: [], distance: 1 });
  return { plate, chamfered: chamfer1 };
}
`;

test("a returned version that a later feature continues is a body of its own: named, hovered, shown and picked as one", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await page.setViewportSize({ width: 1600, height: 900 });
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await hideSidebars(page);
  await setModelSource(page, JOINED);
  // Without edges yet, it fails alone.
  await expect(timelineEntry(page, "chamfer1")).toHaveAttribute("data-status", "failed", { timeout: 120_000 });
  // plate, and the lineage that joined onto it, named by their keys.
  await expect.poll(() => rows(page)).toEqual(["plate:plate shown", "chamfered:chamfer1 shown"]);
  await row(page, "plate").hover();
  await expect(row(page, "chamfered")).not.toHaveAttribute("data-hovered", "true");
  await expect(lanes(page).locator('path.cad-editor__lane[data-link="output"]').first()).toHaveAttribute("data-hovered", "true");
  await page.mouse.move(0, 0);

  // Before the chamfer, plate exists, too: the view shows it, though the join consumed it, and its edges can be picked.
  await timelineEntry(page, "chamfer1").click();
  await dialog(page).getByRole("button", { name: "Select edges" }).click();
  await expect.poll(() => rows(page)).toEqual(["chamfered:extrude1 shown", "plate:plate shown"]);
  await expect.poll(() => shownBodies(page)).toEqual(["extrude1", "plate"]);
  // The join covers plate, which is inside it: hiding it lets plate's edges through.
  await eye(page, "chamfered").click();
  await expect.poll(() => shownBodies(page)).toEqual(["plate"]);
  await pickNear(page, "edge", [60, 20, 8], "plate");
  await expect.poll(() => modelSource(page)).toMatch(/chamfer\(\{ body: plate, edges: \[edge\(plate\.\S+, plate\.\S+\)\]/);
  await expect(timelineEntry(page, "chamfer1")).toHaveAttribute("data-status", "ok");
  // The chamfer stands in the return for plate now, and the join for what it was the chamfer of.
  expect(await returned(page)).toBe("{ plate: chamfer1, chamfered: extrude1 }");
  await dialog(page).getByRole("button", { name: "Done selecting" }).click();
  // The join kept its key, and so its name: it stays hidden until it is shown again.
  await expect.poll(() => rows(page)).toEqual(["plate:chamfer1 shown", "chamfered:extrude1"]);
  await eye(page, "chamfered").click();
  // A branch from history, plate being consumed by the join, too: picking shows what it works on.
  await dialog(page).getByRole("button", { name: "Select edges" }).click();
  await expect.poll(() => shownBodies(page)).toEqual(["extrude1", "plate"]);
  await expect(page.locator(".cad-model__viewer").first()).toHaveAttribute("data-faded", "extrude1");
  if (shots) await page.screenshot({ path: `${shots}/bodies-branch-from-history.png` });
});

test("hiding and showing are this user's; the return entry picks what main returns", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await openM4(page);
  const source = await modelSource(page);

  await eye(page, "plate").click();
  await expect(row(page, "plate")).toHaveAttribute("data-visible", "false");
  await expect.poll(() => shownBodies(page)).toEqual(["lid"]);
  // Before the return, rounded shows too; this user hides it there.
  await markerBack(page, 1);
  await expect.poll(() => shownBodies(page)).toEqual(["lid", "rounded"]);
  await eye(page, "rounded").click();
  await expect.poll(() => shownBodies(page)).toEqual(["lid"]);
  if (shots) await page.screenshot({ path: `${shots}/bodies-visibility.png` });
  // The model doesn't change; the view state survives a reload.
  expect(await modelSource(page)).toBe(source);
  await reloadStored(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await expect(editorView(page)).toHaveAttribute("data-marker", "12");
  await expect.poll(() => shownBodies(page), { timeout: 30_000 }).toEqual(["lid"]);
  await eye(page, "plate").click();
  await eye(page, "rounded").click();
  await expect.poll(() => shownBodies(page)).toEqual(["lid", "notched", "rounded"]);
  await markerBack(page, 0);

  // The return entry: a chip per returned name, removed with ×, added by picking any body or sketch.
  await returnEntry(page).click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "return");
  await expect(versionChips(page, "return")).toHaveText(["plate", "lid"]);
  await dialog(page).getByRole("button", { name: "remove lid" }).click();
  await expect.poll(() => returned(page)).toBe("{ plate: notched }");
  await expect(timelineEntry(page, "lid")).toHaveAttribute("data-status", "unused");
  await expect.poll(() => rows(page)).toEqual(["plate:notched shown"]);
  await dialog(page).getByRole("button", { name: "Select" }).click();
  await timelineEntry(page, "rounded").click();
  await expect.poll(() => returned(page)).toBe("{ plate: notched, rounded }");
  // A version that a later feature consumes, too: it goes to the return on a lane of its own.
  await timelineEntry(page, "joined").click();
  await expect.poll(() => returned(page)).toBe("{ plate: notched, rounded, joined }");
  await expect(lanes(page).locator('path.cad-editor__lane[data-link="output"]').first()).toBeAttached();
  await expect.poll(() => rows(page)).toEqual(["plate:notched shown", "rounded:rounded shown", "joined:joined shown"]);
  if (shots) await page.screenshot({ path: `${shots}/bodies-result.png` });
  // Picking a returned one takes it out.
  await timelineEntry(page, "joined").click();
  await expect.poll(() => returned(page)).toBe("{ plate: notched, rounded }");
  await dialog(page).getByRole("button", { name: "Done selecting" }).click();

  // A return that isn't names shows as code, and can't be picked into.
  await setModelSource(page, (await modelSource(page)).replace("return { plate: notched, rounded };", "return [...[notched, rounded]];"));
  await expect(versionChips(page, "return")).toHaveText(["[...[notched, rounded]]"]);
  await expect(dialog(page).getByRole("button", { name: "Select" })).toBeDisabled();
});

test("named outputs: a returned body is named by its key, which the browser and the return entry rename, not its features", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await openM4(page);
  // M4 returns { plate: notched, lid }: the lineage that ends in notched is plate, by its key.
  await expect.poll(() => rows(page)).toEqual(["plate:notched shown", "lid:lid shown"]);
  await returnEntry(page).click();
  await expect(versionChips(page, "return")).toHaveText(["plate", "lid"]);
  await expect(dialog(page).locator('.cad-editor__version[data-key="plate"]')).toContainText("notched");

  // Renaming a row, from its context menu, renames its key; the variable and what this user hid stay with the body.
  await eye(page, "plate").click();
  await row(page, "plate").click({ button: "right" });
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["Rename", "Show", "Export as STEP", "Export as STL"]);
  await page.getByRole("menu").getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "New name for plate" }).fill("bracket");
  await page.keyboard.press("Enter");
  await expect.poll(() => returned(page)).toBe("{ bracket: notched, lid }");
  await expect.poll(() => rows(page)).toEqual(["bracket:notched", "lid:lid shown"]);
  await expect(lanes(page).locator('path.cad-editor__lane[data-name="bracket"]').first()).toBeAttached();
  await expect.poll(() => shownBodies(page)).toEqual(["lid"]);

  // On a chip of the return entry: F2, and a key that is taken is refused in the status bar.
  await dialog(page).getByRole("button", { name: "close" }).click();
  await returnEntry(page).click();
  await dialog(page).getByLabel("rename lid").press("F2");
  await page.getByRole("textbox", { name: "New name for lid" }).fill("bracket");
  await page.keyboard.press("Enter");
  await expect(page.locator(".cad-model__status")).toContainText("bracket is returned already");
  await page.getByRole("textbox", { name: "New name for lid" }).fill("top");
  await page.keyboard.press("Enter");
  await expect.poll(() => returned(page)).toBe("{ bracket: notched, top: lid }");
  await expect(versionChips(page, "return")).toHaveText(["bracket", "top"]);
  if (shots) await page.screenshot({ path: `${shots}/bodies-named-outputs.png` });

  // Renaming a variable in the timeline keeps the key: the body keeps its name.
  await dialog(page).getByRole("button", { name: "close" }).click();
  await timelineEntry(page, "notched").focus();
  await page.keyboard.press("F2");
  await page.getByRole("textbox", { name: "New name for notched" }).fill("cut");
  await page.keyboard.press("Enter");
  // The field closes once it renamed, for the next one to be the only one.
  await expect(page.locator(".cad-editor__rename")).toHaveCount(0);
  await expect.poll(() => returned(page)).toBe("{ bracket: cut, top: lid }");
  await expect.poll(() => rows(page)).toEqual(["bracket:cut", "top:lid shown"]);
  // A key renamed to its variable's name is shorthand again.
  await row(page, "top").locator(".cad-editor__browser-name").press("F2");
  await page.getByRole("textbox", { name: "New name for top" }).fill("lid");
  await page.keyboard.press("Enter");
  await expect.poll(() => returned(page)).toBe("{ bracket: cut, lid }");
  // Shown again, as a body of an object.
  await eye(page, "bracket").click();
  await expect.poll(() => shownBodies(page)).toEqual(["cut", "lid"]);
  // Double click renames, too; the context menu also opens with Shift+F10.
  await row(page, "lid").locator(".cad-editor__browser-name").dblclick();
  await page.getByRole("textbox", { name: "New name for lid" }).press("Escape");
  await row(page, "lid").locator(".cad-editor__browser-name").press("Shift+F10");
  await page.getByRole("menu").getByRole("menuitem", { name: "Hide" }).press("Enter");
  await expect.poll(() => shownBodies(page)).toEqual(["cut"]);
  await expect(row(page, "lid").locator(".cad-editor__browser-name")).toBeFocused();
});

test("body fields are filled by picking: in the view, the browser or the timeline", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await openM4(page);
  await timelineEntry(page, "joined").click();
  await expect(versionChips(page, "target")).toHaveText(["plate"]);
  await expect(versionChips(page, "tools")).toHaveText(["fillet1"]);

  // Picking tools: what comes after joined can't be picked; boss can, which forks it.
  await dialog(page).getByRole("button", { name: "Select bodies" }).click();
  await expect(editorView(page)).toHaveAttribute("data-rolled-back", "true");
  await expect(timelineEntry(page, "lid")).toHaveAttribute("data-pickable", "false");
  await expect(timelineEntry(page, "boss")).toHaveAttribute("data-pickable", "true");
  // What the field holds stands out from what it could take.
  await expect(timelineEntry(page, "fillet1")).toHaveAttribute("data-picked", "true");
  await expect(timelineEntry(page, "boss")).not.toHaveAttribute("data-picked", "true");
  // Hovering an entry shows the body it would pick, as a ghost where it doesn't show; not what the feature changed, nor its dependencies.
  const relations = () => page.locator(".cad-editor__entry[data-relation]").evaluateAll((els) => els.map((e) => e.getAttribute("data-name")));
  const ofJoined = await relations();
  await timelineEntry(page, "boss").hover();
  await expect.poll(async () => [...new Set((await hovered(page)).map((e) => e.body))]).toEqual(["boss"]);
  expect(await relations()).toEqual(ofJoined);
  // In the view, too, hovering shows the whole body, not the face or edge under the pointer.
  const face = (await entities(page, "face")).find((e) => e.body === "fillet1")!;
  const point = await page.locator(".cad-model__viewer").first().evaluate((el, e) => (el as unknown as { cadViewer: { screenPoint(e: Entity): { x: number; y: number } | undefined } }).cadViewer.screenPoint(e), face);
  if (point) {
    await page.mouse.move(point.x, point.y);
    await expect.poll(async () => [...new Set((await hovered(page)).map((e) => `${e.body}:${e.kind}`))]).toEqual(["fillet1:face"]);
    const all = (await entities(page, "face")).filter((e) => e.body === "fillet1").length;
    expect((await hovered(page)).length).toBe(all);
  }
  if (shots) await page.screenshot({ path: `${shots}/bodies-pick-tools.png` });
  await timelineEntry(page, "boss").click();
  await expect(versionChips(page, "tools")).toHaveText(["fillet1", "boss"]);
  await expect(timelineEntry(page, "joined")).toHaveAttribute("data-status", "ok");
  // Picking it again takes it out; the target isn't a tool.
  await timelineEntry(page, "boss").click();
  await expect(versionChips(page, "tools")).toHaveText(["fillet1"]);
  await timelineEntry(page, "plate").click();
  await expect(page.locator(".cad-model__status")).toContainText("plate is the target of joined");
  // In the view: the rolled-back view shows plate and fillet1; clicking fillet1 takes it out. Once built without boss as a tool: before, boss shows where fillet1 is.
  await expect(page.locator(".cad-model__status")).not.toContainText("building", { timeout: 60_000 });
  await pickNear(page, "face", [30, 20, 20], "fillet1");
  await expect(versionChips(page, "tools")).toHaveText([]);
  await expect(timelineEntry(page, "joined")).toHaveAttribute("data-status", "failed");
  // In the browser, which shows what exists where the view is rolled back to.
  await expect.poll(() => rows(page)).toEqual(["plate:plate shown", "boss:fillet1 shown"]);
  await row(page, "plate").locator(".cad-editor__browser-name").click();
  await expect(page.locator(".cad-model__status")).toContainText("plate is the target of joined");
  await dialog(page).getByRole("button", { name: "Done selecting" }).click();
  await dialog(page).getByRole("button", { name: "Select bodies" }).click();
  await pickNear(page, "face", [30, 20, 20], "fillet1");
  await expect(versionChips(page, "tools")).toHaveText(["fillet1"]);
  await expect(timelineEntry(page, "joined")).toHaveAttribute("data-status", "ok");
});

test("combine from the toolbar: its target is the last body, its tools are picked", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await openM4(page);
  await setModelSource(page, (await modelSource(page)).replace("const lid = move({ body: blank, z: 30 });", "const lid = move({ body: blank, z: 10 });"));
  await expect(editorView(page)).toHaveAttribute("data-state", "ready");
  await toolbarButton(page, "Combine").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "combine1");
  await expect(versionChips(page, "target")).toHaveText(["lid"]);
  // rounded, which nothing uses, can be a tool: it doesn't fade as it does otherwise.
  await expect(timelineEntry(page, "rounded")).toHaveAttribute("data-pickable", "true");
  await expect(timelineEntry(page, "rounded")).toHaveCSS("opacity", "1");
  await expect(dialog(page).getByRole("button", { name: "Done selecting" })).toBeVisible();
  await expect(timelineEntry(page, "combine1")).toHaveAttribute("data-status", "failed");
  await pickNear(page, "face", [30, 20, 20], "notched");
  await expect(versionChips(page, "tools")).toHaveText(["notched"]);
  await expect(timelineEntry(page, "combine1")).toHaveAttribute("data-status", "ok");
  // It consumes both: the return has the combine instead.
  await expect.poll(() => returned(page)).toBe("{ lid: combine1 }");
  if (shots) await page.screenshot({ path: `${shots}/bodies-combine.png` });
  // The combine carries lid's body on, and plate's ends in it.
  await dialog(page).getByRole("button", { name: "Done selecting" }).click();
  await expect.poll(() => rows(page)).toEqual(["lid:combine1 shown"]);
  await timelineEntry(page, "combine1").hover();
  // Deleting it brings its tool back into the result.
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Delete combine1" }).click();
  // Under the name of its body.
  await expect.poll(() => returned(page)).toBe("{ lid, plate: notched }");
});

test("a feature joins its input's chain or branches off it", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await openM4(page);
  await timelineEntry(page, "fillet1").click();
  const chain = dialog(page).getByRole("radiogroup", { name: "Chain" });
  await expect(chain.getByRole("radio", { name: "Join" })).toHaveAttribute("aria-checked", "true");
  await chain.getByRole("radio", { name: "Branch" }).click();
  await expect.poll(() => modelSource(page)).toContain("const joined = combine({ target: plate, tools: [boss] });");
  // Under the name of its body, boss.
  await expect.poll(() => returned(page)).toBe("{ plate: notched, lid, boss: fillet1 }");
  await expect(chain.getByRole("radio", { name: "Branch" })).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => rows(page)).toEqual(["plate:notched shown", "lid:lid shown", "boss:fillet1 shown"]);
  if (shots) await page.screenshot({ path: `${shots}/bodies-branch.png` });
  await chain.getByRole("radio", { name: "Join" }).click();
  await expect.poll(() => modelSource(page)).toContain("const joined = combine({ target: plate, tools: [fillet1] });");
  await expect.poll(() => returned(page)).toBe("{ plate: notched, lid }");
  // A copy has no chain to join: no choice.
  await timelineEntry(page, "lid").click();
  await expect(dialog(page).getByRole("radiogroup", { name: "Chain" })).toHaveCount(0);
});

test("a body one user hid still shows what a collaborator points at, as a ghost", async ({ users }) => {
  const [a, b] = await users(2);
  if (!a || !b) throw new Error("users(2) returned fewer than two users");
  await openM4(a.page);
  await b.page.setViewportSize({ width: 1600, height: 900 });
  await bootToFrame(b.page, docPathWith(a.page));
  await expect(editorView(b.page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await eye(b.page, "plate").click();
  await expect.poll(() => shownBodies(b.page)).toEqual(["lid"]);
  // Hiding is B's alone: A still sees the plate.
  await expect.poll(() => shownBodies(a.page)).toEqual(["lid", "notched"]);
  // A hovers the fillet, whose faces are in the plate that B hid.
  await timelineEntry(a.page, "fillet1").hover();
  const peer = () => b.page.locator(".cad-model__viewer").first().evaluate((el) => (el as unknown as { cadViewer: { highlighted(s: "peer"): Entity[] } }).cadViewer.highlighted("peer"));
  await expect.poll(async () => (await peer()).some((e) => e.body === "notched"), { timeout: 15_000 }).toBe(true);
  if (shots) await b.page.screenshot({ path: `${shots}/bodies-peer-ghost.png` });
});

test("Names toggles the feature names on the timeline, and the lanes and their hit area follow the entries' width, both ways", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await openM4(page);
  const names = page.locator(".cad-editor__toolbar").getByRole("button", { name: "Names", exact: true });
  const hit = lanes(page).locator(".cad-editor__lanes-hit");
  const width = async (locator: ReturnType<typeof lanes>) => Number(await locator.evaluate((el) => (el instanceof SVGRectElement ? el.width.baseVal.value : (el as unknown as SVGSVGElement).width.baseVal.value)));
  /** The right edge of the last entry, in the timeline's scrolled content. */
  const entriesEnd = () =>
    page.locator(".cad-editor__lanes").evaluate((svg) => {
      let end = 0;
      for (const el of svg.parentElement!.children) if (el instanceof HTMLElement) end = Math.max(end, el.offsetLeft + el.offsetWidth);
      return end;
    });

  await expect(names).toHaveAttribute("aria-pressed", "true");
  const shown = await entriesEnd();
  await expect.poll(() => width(lanes(page))).toBe(shown);
  await expect.poll(() => width(hit)).toBe(shown);

  await names.click();
  await expect(names).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".cad-editor__names").first()).toBeHidden();
  const hidden = await entriesEnd();
  expect(hidden).toBeLessThan(shown);
  // The svg itself no longer holds the width up.
  await expect.poll(() => width(lanes(page))).toBe(hidden);
  await expect.poll(() => width(hit)).toBe(hidden);

  // The choice is stored per model.
  await reloadStored(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await expect(names).toHaveAttribute("aria-pressed", "false");

  await names.click();
  await expect(page.locator(".cad-editor__names").first()).toBeVisible();
  await expect.poll(async () => (await entriesEnd()) - (await width(lanes(page)))).toBe(0);
  expect(await entriesEnd()).toBeGreaterThan(hidden);
});
