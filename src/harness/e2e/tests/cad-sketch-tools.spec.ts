/**
 * Drawing and constraining in the sketch mode (research/28, "Drawing and constraining"): a new
 * sketch is an empty drawing, edited in the mode; lines chain, snapping to the origin and to their
 * start and aligning horizontally and vertically, written as shared points and constraints; the
 * Dimension tool writes what it measures, whose value is then typed, and calls `angle` by another
 * name where a parameter has its name; a constraint seats what it constrains; Delete takes a curve
 * with its points and constraints; each is one undo step; the palette's Construction toggles the
 * selected curve, without a selection the curves drawn next, and is not there for a dimension.
 * Shift, Ctrl or ⌘ drags pan the view whatever tool is in use; Enter or a click on the view leaves
 * a dimension's value; Escape steps back until it finishes the sketch.
 */
import type { Page } from "@playwright/test";
import { CAD_MODULES, createModel, dialog, editorView, modelSource, palette, setModelSource, timelineEntry, toolbarButton } from "../cad.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame, pressMod } from "../ui.ts";

test.use({ siteModules: CAD_MODULES });

const EMPTY = `import { sketch, plane } from "@patchwork-cad/features";
export default function main() {
  return {};
}
`;

const overlay = (page: Page) => page.locator(".cad-sketch");
const item = (page: Page, key: string) => overlay(page).locator(`[data-item="${key}"]`);
const status = (page: Page) => page.locator(".cad-model__status").first();

/** One Escape puts the tool down, with what it was doing, and clears the selection. */
async function escape(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(editorView(page)).toHaveAttribute("data-sketch-tool", "");
  await expect(overlay(page).locator('[class*="--selected"]')).toHaveCount(0);
}

/** Where a point of the sketch's plane is on the page. */
async function at(page: Page, p: [number, number]): Promise<{ x: number; y: number }> {
  // After the view has drawn what the last click changed, e.g. its size.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const s = await overlay(page).evaluate((el, q) => (el as unknown as { cadSketch: { screenPoint(p: [number, number]): { x: number; y: number } | undefined } }).cadSketch.screenPoint(q), p);
  if (!s) throw new Error(`[${p.join(", ")}] isn't on the screen`);
  return s;
}

async function clickAt(page: Page, p: [number, number]): Promise<void> {
  const s = await at(page, p);
  if (await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".cad-editor__palette"), s)) throw new Error(`[${p.join(", ")}] is under the palette`);
  // Moved there first, as a pointer is, so that the tool's preview and snaps follow it.
  await page.mouse.move(s.x - 5, s.y - 5);
  await page.mouse.move(s.x, s.y);
  await page.mouse.click(s.x, s.y);
}

async function useTool(page: Page, group: "Create" | "Constraints", label: string): Promise<void> {
  const toolbar = page.locator(".cad-editor__toolbar");
  await toolbar.getByRole("button", { name: group, exact: true }).click();
  // Its label, and its key if it has one.
  await toolbar.getByRole("menu", { name: group }).getByRole("menuitem", { name: new RegExp(`^${label.replace(/[/.]/g, "\\$&")}( [A-Z])?$`) }).click();
  await expect(editorView(page)).not.toHaveAttribute("data-sketch-tool", "");
}

/** Where point `id` is written in `source`. */
function pointIn(source: string, id: string): [number, number] {
  const m = new RegExp(`\\b${id}: \\[(-?[\\d.]+), (-?[\\d.]+)\\]`).exec(source);
  if (!m) throw new Error(`${id} isn't written as a place`);
  return [Number(m[1]), Number(m[2])];
}

/** Firefox and WebKit click whole pixels: where a click lands is off by up to half of one. */
function expectNear(p: [number, number], q: [number, number]): void {
  expect(Math.hypot(p[0] - q[0], p[1] - q[1]), `[${p.join(", ")}] near [${q.join(", ")}]`).toBeLessThan(0.1);
}

/** Adds a sketch on XY, which its dialog's Edit Sketch edits in the sketch mode. */
async function newSketch(page: Page): Promise<void> {
  await toolbarButton(page, "Sketch").click();
  await dialog(page).getByRole("button", { name: "Edit Sketch" }).click();
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch1");
}

/** Waits until the source has `text` and the build of it is done. */
async function built(page: Page, text: string | RegExp): Promise<string> {
  await expect.poll(() => modelSource(page), { timeout: 15_000 }).toMatch(typeof text === "string" ? new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) : text);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  return modelSource(page);
}

test("a new sketch is drawn with tools: chained lines snapped and aligned, a dimension typed, a constraint seated, a curve deleted, each one undo step", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  // A parameter named as a dimension.
  await setModelSource(page, EMPTY.replace("export default function main() {", "export const defaultParams = { angle: 30 };\nexport default function main({ angle }) {"), "replace");
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 60_000 });

  // A new sketch is an empty drawing; on the plane it has, Edit Sketch edits it in the sketch mode, whose palette has no plane.
  await newSketch(page);
  expect(await modelSource(page)).toContain('const sketch1 = sketch({ plane: plane("XY"), profile: drawing() });');
  await expect(palette(page).getByRole("checkbox", { name: "Construction" })).toBeVisible();
  await expect(palette(page).locator('[data-param="plane"]')).toHaveCount(0);
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  await expect(page.locator(".cad-model__viewer").first()).toHaveAttribute("data-turning", "false");

  // Lines chain: from the origin, where the point is fixed, along x, aligned horizontally, up, aligned vertically, and back to the start, which closes the chain.
  await useTool(page, "Create", "Line");
  await clickAt(page, [0.05, -0.05]);
  await clickAt(page, [6, 0.1]);
  let source = await built(page, 'line1: line("p1", "p2")');
  expect(source).toContain("p1: [0, 0]");
  expect(pointIn(source, "p2")[1]).toBe(0);
  expectNear(pointIn(source, "p2"), [6, 0]);
  expect(source).toContain('fix("p1")');
  expect(source).toContain('horizontal("line1")');
  await clickAt(page, [5.9, 5]);
  await built(page, 'vertical("line2")');
  await clickAt(page, [0.1, 0.1]);
  source = await built(page, 'line3: line("p3", "p1")');
  expect(pointIn(source, "p3")[0]).toBe(pointIn(source, "p2")[0]);
  expectNear(pointIn(source, "p3"), [6, 5]);
  expect(source).toContain('import { sketch, plane, drawing, line, fix, horizontal, vertical } from "@patchwork-cad/features";');
  // The triangle's free corner moves along x, its top along y.
  await expect(status(page)).toContainText("2 degrees of freedom");
  await expect(item(page, "curve:line3").locator(".cad-sketch__stroke")).toHaveAttribute("d", /^M/);

  // The chain ended: the next click starts another line, which Escape drops before it is drawn, and puts the tool down with it.
  await clickAt(page, [-6, -2]);
  await escape(page);
  await expect(overlay(page).locator(".cad-sketch__preview")).toHaveCount(0);

  // The Dimension tool on the bottom line, its label placed below it, writes the length it has; its value is typed in the palette at once.
  await useTool(page, "Create", "Sketch Dimension");
  await clickAt(page, [3, 0]);
  await clickAt(page, [3, -2]);
  source = await built(page, /horizontalDistance\("p1", "p2", [\d.]+, \{ at: \[[-\d.]+, [-\d.]+\] \}\)/);
  expect(Number(/horizontalDistance\("p1", "p2", ([\d.]+)/.exec(source)![1])).toBe(pointIn(source, "p2")[0]);
  const value = palette(page).getByRole("textbox", { name: 'horizontalDistance("p1", "p2")' });
  await expect(value).toBeFocused();
  await expect(value).toHaveValue(/^[\d.]+$/);
  await page.keyboard.type("7");
  await page.keyboard.press("Enter");
  // Solved, and written back: the corner moves out, and the top corner above it.
  source = await built(page, "p2: [7, 0]");
  expect(source).toMatch(/horizontalDistance\("p1", "p2", 7, \{ at: \[[-\d.]+, [-\d.]+\] \}\)/);
  expect(pointIn(source, "p3")[0]).toBe(7);
  await expect(status(page)).toContainText("1 degree of freedom");
  // Enter left the field and the new dimension, and the tool is still in use; one Escape ends it.
  await expect(value).toHaveCount(0);
  await expect(item(page, "constraint:3")).not.toHaveClass(/--selected/);
  await expect(editorView(page)).toHaveAttribute("data-sketch-tool", "dimension");
  await escape(page);
  // A double click on its label edits its value again; a dimension has no Construction.
  await item(page, "constraint:3").locator(".cad-sketch__label").dblclick();
  await expect(value).toBeFocused();
  await expect(value).toHaveValue("7");
  await expect(palette(page).locator('[data-option="construction"]')).toHaveCount(0);
  await page.locator(".cad-editor__stage").focus();
  await page.keyboard.press("Escape");

  // Between the bottom line and the diagonal, the Dimension tool writes their angle, under another name than the parameter angle's.
  await useTool(page, "Create", "Sketch Dimension");
  await clickAt(page, [3, 0]);
  await clickAt(page, [1.4, 1]);
  await clickAt(page, [2, 0.6]);
  source = await built(page, /angle_\("line1", "line3", [\d.]+, \{ at: \[[-\d.]+, [-\d.]+\] \}\)/);
  expect(source).toContain('import { sketch, plane, drawing, line, fix, horizontal, vertical, horizontalDistance, angle as angle_ } from "@patchwork-cad/features";');
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "ok");
  // In its value's field, untouched, one Escape ends the tool too, and keeps the dimension.
  await expect(palette(page).getByRole("textbox", { name: /angle_?\("line1", "line3"\)/ })).toBeFocused();
  await escape(page);
  expect(await modelSource(page)).toMatch(/angle_\("line1", "line3", [\d.]+/);

  // A free line made parallel to the bottom one turns about its middle, its length kept.
  await useTool(page, "Create", "Line");
  await clickAt(page, [-6, -3]);
  await clickAt(page, [-2, 0]);
  await built(page, 'line4: line("p4", "p5")');
  // Mid-chain, one Escape ends the chain and the tool.
  await escape(page);
  await useTool(page, "Constraints", "Parallel");
  await clickAt(page, [2, 0]);
  await clickAt(page, [-4, -1.5]);
  source = await built(page, 'parallel("line1", "line4")');
  const y = (p: string) => Number(new RegExp(`${p}: \\[(-?[\\d.]+), (-?[\\d.]+)\\]`).exec(source)![2]);
  expect(y("p4")).toBe(y("p5"));
  expect(y("p4")).toBeCloseTo(-1.5, 1);
  await escape(page);

  // Selected, a line has Construction; deleted, it goes with its points and its constraint; one undo brings them back.
  await clickAt(page, [-4, -1.5]);
  await expect(item(page, "curve:line4")).toHaveClass(/cad-sketch__curve--selected/);
  await expect(palette(page).getByRole("checkbox", { name: "Construction" })).not.toBeChecked();
  await page.keyboard.press("Delete");
  source = await built(page, /^(?![\s\S]*line4)/);
  expect(source).not.toContain("p4:");
  expect(source).not.toContain("parallel(");
  await page.locator(".cad-editor__stage").focus();
  await pressMod(page, "z");
  await built(page, 'parallel("line1", "line4")');
  expect(errors).toEqual([]);
});

test("rectangles, circles, a tangent arc dragged from a line's end, points merged by Coincident, Fix toggled, a construction line", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, EMPTY, "replace");
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
  await newSketch(page);
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  await expect(page.locator(".cad-model__viewer").first()).toHaveAttribute("data-turning", "false");

  // A rectangle by two corners: four lines, horizontal and vertical.
  await useTool(page, "Create", "2-Point Rectangle");
  await clickAt(page, [-7, -7]);
  await clickAt(page, [-3, -4]);
  let source = await built(page, 'line4: line("p4", "p1")');
  for (const c of ['horizontal("line1")', 'vertical("line2")', 'horizontal("line3")', 'vertical("line4")']) expect(source).toContain(c);
  expectNear(pointIn(source, "p3"), [-3, -4]);
  expectNear(pointIn(source, "p1"), [-7, -7]);
  await expect(status(page)).toContainText("4 degrees of freedom");

  // A circle by its centre and a point on it.
  await useTool(page, "Create", "Center Diameter Circle");
  await clickAt(page, [4, -5]);
  await clickAt(page, [6, -5]);
  source = await built(page, /circle1: circle\("p5", [\d.]+\)/);
  expect(Number(/circle1: circle\("p5", ([\d.]+)\)/.exec(source)![1])).toBeCloseTo(2, 1);

  // A line, then dragged on from its end: a tangent arc, which the chain goes on from.
  await useTool(page, "Create", "Line");
  await clickAt(page, [-6, -1]);
  await clickAt(page, [-2, -1]);
  await built(page, 'line5: line("p6", "p7")');
  const end = await at(page, [-2, -1]);
  const to = await at(page, [0, 1]);
  await page.mouse.move(end.x, end.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(end.x + ((to.x - end.x) * i) / 10, end.y + ((to.y - end.y) * i) / 10);
  await page.mouse.up();
  source = await built(page, 'tangent("line5", "arc1")');
  // Turning left from the line, counterclockwise from the line's end, about a centre above it.
  expect(source).toMatch(/arc1: arc\("p9", "p7", "p8"\)/);
  // Its centre square to the line at its end, and as far from the end as from where it was dragged to.
  expect(pointIn(source, "p9")[0]).toBe(pointIn(source, "p7")[0]);
  expect(pointIn(source, "p9")[1]).toBeCloseTo(1, 0);
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "ok");
  await escape(page);

  // X makes the selected line a construction line.
  await clickAt(page, [-4, -1]);
  await expect(item(page, "curve:line5")).toHaveClass(/cad-sketch__curve--selected/);
  await page.keyboard.press("x");
  await built(page, 'line5: line("p6", "p7", { construction: true })');
  await expect(item(page, "curve:line5")).toHaveClass(/cad-sketch__curve--construction/);

  // Two points merged: the second is the first, wherever it was used.
  await useTool(page, "Create", "Point");
  await clickAt(page, [6, 6]);
  expectNear(pointIn(await built(page, "p10: ["), "p10"), [6, 6]);
  await clickAt(page, [7, 6.5]);
  expectNear(pointIn(await built(page, "p11: ["), "p11"), [7, 6.5]);
  await useTool(page, "Constraints", "Coincident");
  await clickAt(page, [6, 6]);
  await clickAt(page, [7, 6.5]);
  source = await built(page, /^(?![\s\S]*p11)/);
  expectNear(pointIn(source, "p10"), [6, 6]);

  // Fix/Unfix fixes the circle's centre, and the second time frees it.
  await useTool(page, "Constraints", "Fix/Unfix");
  await clickAt(page, [4, -5]);
  await built(page, 'fix("p5")');
  await expect(item(page, "point:p5")).toHaveClass(/cad-sketch__point--fixed/);
  await clickAt(page, [4, -5]);
  await built(page, /^(?![\s\S]*fix\("p5"\))/);
  await escape(page);

  // The palette's Construction is the selected curve's, and unchecked makes it a curve again.
  const construction = palette(page).getByRole("checkbox", { name: "Construction" });
  await clickAt(page, [-4, -1]);
  await expect(item(page, "curve:line5")).toHaveClass(/cad-sketch__curve--selected/);
  await expect(construction).toBeChecked();
  await construction.click();
  await built(page, /line5: line\("p6", "p7"\)(?!, \{)/);
  await expect(construction).not.toBeChecked();
  // Without a selection, it makes the curves drawn next construction curves.
  await page.keyboard.press("Escape");
  await expect(item(page, "curve:line5")).not.toHaveClass(/cad-sketch__curve--selected/);
  await construction.click();
  await expect(construction).toBeChecked();
  await useTool(page, "Create", "Line");
  await clickAt(page, [7, -1]);
  await clickAt(page, [9, -2]);
  await built(page, /line6: line\("\w+", "\w+", \{ construction: true \}\)/);
  await expect(item(page, "curve:line6")).toHaveClass(/cad-sketch__curve--construction/);
  await expect(construction).toBeChecked();
  expect(errors).toEqual([]);
});

test("a centre rectangle, arcs by three points, by their centre and tangent to an arc, and constraints between points", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, EMPTY, "replace");
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
  await newSketch(page);
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  await expect(page.locator(".cad-model__viewer").first()).toHaveAttribute("data-turning", "false");

  // A rectangle about its centre: the centre is the middle of a construction diagonal.
  await useTool(page, "Create", "Center Rectangle");
  await clickAt(page, [5, 5]);
  await clickAt(page, [7, 6]);
  let source = await built(page, 'midpoint("p1", "line5")');
  expect(source).toContain('line5: line("p2", "p4", { construction: true })');
  // The corner opposite the clicked one, p4, mirrored through the centre.
  const [centre, clicked, opposite] = ["p1", "p4", "p2"].map((id) => pointIn(source, id));
  for (const k of [0, 1]) expect(opposite![k]).toBeCloseTo(2 * centre![k]! - clicked![k]!, 3);
  expectNear(clicked!, [7, 6]);
  await expect(status(page)).toContainText("4 degrees of freedom");

  // An arc through three points: from the second click counterclockwise round to the first, through the third.
  await useTool(page, "Create", "3-Point Arc");
  await clickAt(page, [-6, -6]);
  await clickAt(page, [-2, -6]);
  await clickAt(page, [-4, -4]);
  source = await built(page, 'arc1: arc("p8", "p7", "p6")');
  // Its centre as far from either end, below the middle click.
  const [c, e1, e2] = ["p8", "p6", "p7"].map((id) => pointIn(source, id));
  expect(Math.hypot(e1![0] - c![0], e1![1] - c![1])).toBeCloseTo(Math.hypot(e2![0] - c![0], e2![1] - c![1]), 3);
  expect(c![0]).toBeCloseTo(-4, 0);

  // An arc about its centre, from its start the way the pointer went round.
  await useTool(page, "Create", "Center Point Arc");
  await clickAt(page, [-4, -1]);
  await clickAt(page, [-2, -1]);
  for (let i = 1; i <= 9; i++) {
    const s = await at(page, [-4 + 2 * Math.cos((i * Math.PI) / 18), -1 + 2 * Math.sin((i * Math.PI) / 18)]);
    await page.mouse.move(s.x, s.y);
  }
  await clickAt(page, [-4, 1]);
  source = await built(page, 'arc2: arc("p9", "p10", "p11")');
  expectNear(pointIn(source, "p11"), [-4, 1]);

  // An arc on from its end, tangent to it.
  await useTool(page, "Create", "Tangent Arc");
  await clickAt(page, [-4, 1]);
  await clickAt(page, [-7, -1]);
  source = await built(page, 'tangent("arc2", "arc3")');
  expect(source).toMatch(/arc3: arc\("p13", "p11", "p12"\)/);
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "ok");

  // Two points level with each other: Horizontal/Vertical picks by how they lie; Equal radii; a point in a line's middle.
  await useTool(page, "Constraints", "Horizontal/Vertical");
  await clickAt(page, [-6, -6]);
  await clickAt(page, [-7, -1]);
  source = await built(page, 'vertical("p6", "p12")');
  // Seated: the second moved above the first.
  expect(pointIn(source, "p12")[0]).toBeCloseTo(pointIn(source, "p6")[0], 3);
  await useTool(page, "Constraints", "Equal");
  await clickAt(page, [-4, -4]);
  await clickAt(page, [-4 + 2 * Math.cos(Math.PI / 4), -1 + 2 * Math.sin(Math.PI / 4)]);
  await built(page, 'equal("arc1", "arc2")');
  await useTool(page, "Create", "Point");
  await clickAt(page, [7.5, 1]);
  await built(page, "p14: [");
  await useTool(page, "Constraints", "Midpoint");
  await clickAt(page, [7.5, 1]);
  await clickAt(page, [5, 4]);
  source = await built(page, 'midpoint("p14", "line1")');
  // Seated: in the middle of the rectangle's bottom.
  expectNear(pointIn(source, "p14"), [5, pointIn(source, "p2")[1]]);
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "ok");
  expect(errors).toEqual([]);
});

test("Shift, Ctrl or ⌘ drags pan the view with or without a tool, over what is drawn too; Enter or a click on the view leaves a dimension's value; Escape steps out to Finish Sketch", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, EMPTY, "replace");
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
  await newSketch(page);
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  await expect(page.locator(".cad-model__viewer").first()).toHaveAttribute("data-turning", "false");
  await useTool(page, "Create", "Line");
  await clickAt(page, [-4, 0]);
  await clickAt(page, [4, 0]);
  let source = await built(page, 'horizontal("line1")');
  await escape(page);

  // Not a host's Control: on macOS, a click with it can be a right click.
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  const pans: { tool?: [group: "Create" | "Constraints", label: string]; key: string; from: [number, number] }[] = [
    // From a point, which a drag without the key would move.
    { key: "Shift", from: [-4, 0] },
    { tool: ["Create", "Line"], key: "Shift", from: [0, 3] },
    { key: mod, from: [-2, 0] },
    { tool: ["Constraints", "Coincident"], key: "Shift", from: [4, 0] },
    { key: mod, from: [2, -3] },
  ];
  for (const [i, pan] of pans.entries()) {
    if (pan.tool) await useTool(page, ...pan.tool);
    const origin = await at(page, [0, 0]);
    const from = await at(page, pan.from);
    const [dx, dy] = i % 2 ? [-40, 30] : [40, -30];
    await page.keyboard.down(pan.key);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let k = 1; k <= 10; k++) await page.mouse.move(from.x + (dx * k) / 10, from.y + (dy * k) / 10);
    await page.mouse.up();
    await page.keyboard.up(pan.key);
    const moved = await at(page, [0, 0]);
    expect(Math.hypot(moved.x - origin.x - dx, moved.y - origin.y - dy), `${pan.key} from [${pan.from.join(", ")}] pans`).toBeLessThan(2);
  }
  // Nothing drawn, moved, picked or selected.
  expect(await modelSource(page)).toBe(source);
  await expect(editorView(page)).toHaveAttribute("data-sketch-tool", "coincident");
  await expect(overlay(page).locator('[class*="--selected"]')).toHaveCount(0);
  await escape(page);

  // A click with Ctrl or ⌘ held is the tool's, without inference: a point on the line's end is a new one.
  await useTool(page, "Create", "Point");
  const end = await at(page, [4, 0]);
  await page.mouse.move(end.x, end.y);
  await page.keyboard.down(mod);
  await page.mouse.click(end.x, end.y);
  await page.keyboard.up(mod);
  source = await built(page, "p3: [");
  expectNear(pointIn(source, "p3"), [4, 0]);
  await escape(page);

  // A new dimension's value typed and Enter: the field and the dimension are left, the tool stays.
  await useTool(page, "Create", "Sketch Dimension");
  await clickAt(page, [-2, 0]);
  await clickAt(page, [-2, -2]);
  await built(page, /horizontalDistance\("p1", "p2", [\d.]+, \{ at: /);
  const value = palette(page).getByRole("textbox", { name: 'horizontalDistance("p1", "p2")' });
  const dimension = overlay(page).locator('.cad-sketch__dimension[data-item^="constraint:"]');
  await expect(value).toBeFocused();
  await page.keyboard.type("10");
  await page.keyboard.press("Enter");
  await built(page, 'horizontalDistance("p1", "p2", 10, ');
  await expect(value).toHaveCount(0);
  await expect(dimension).not.toHaveClass(/--selected/);
  await expect(editorView(page)).toHaveAttribute("data-sketch-tool", "dimension");

  // With the tool in use, a click on its label selects it; a click on empty space in the view leaves its field, with what was typed, and the dimension.
  await dimension.locator(".cad-sketch__label").click();
  await expect(dimension).toHaveClass(/--selected/);
  await value.fill("12");
  await clickAt(page, [0, 4]);
  await expect(value).toHaveCount(0);
  await expect(dimension).not.toHaveClass(/--selected/);
  await expect(editorView(page)).toHaveAttribute("data-sketch-tool", "dimension");
  source = await built(page, 'horizontalDistance("p1", "p2", 12, ');

  // Escape in the field puts back the value it had and leaves the field, the dimension still selected and the tool in use;
  await dimension.locator(".cad-sketch__label").click();
  await value.fill("11");
  await built(page, 'horizontalDistance("p1", "p2", 11, ');
  await page.keyboard.press("Escape");
  await built(page, 'horizontalDistance("p1", "p2", 12, ');
  await expect(value).not.toBeFocused();
  await expect(value).toHaveValue("12");
  await expect(dimension).toHaveClass(/--selected/);
  await expect(editorView(page)).toHaveAttribute("data-sketch-tool", "dimension");
  // the next ends the tool and clears the selection; the next finishes the sketch, keeping what was drawn, as Finish Sketch does; the next closes its dialog.
  await escape(page);
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch1");
  await page.keyboard.press("Escape");
  await expect(editorView(page)).toHaveAttribute("data-sketching", "");
  await expect(dialog(page)).toHaveAttribute("data-feature", "sketch1");
  expect(await modelSource(page)).toMatch(/horizontalDistance\("p1", "p2", 12, /);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});
