/**
 * The sketch mode (research/28, "The sketch mode"): a drawing's sketch is edited in the view, which
 * looks at its plane, at its drawing or at the face an empty one is on; its curves are drawn by their
 * state, constraints as glyphs, dimensions with their labels; a selection in the view selects the code
 * and the other way round; dragging a point solves on the page and writes its position when it is
 * released; dragging a label writes its `at`; Finish Sketch returns to the camera from before. The
 * mode has its palette in place of the sketch's dialog, which has the sketch's values, e.g. its plane;
 * a new sketch's dialog asks for the plane.
 */
import type { Page } from "@playwright/test";
import { CAD_MODULES, cameraDirection, chooseField, createModel, dialog, editorView, finishSketch, hideSidebars, modelSource, onScreen, openCode, palette, pickNear, setModelSource, timelineEntry, toolbarButton } from "../cad.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame, pressMod } from "../ui.ts";

test.use({ siteModules: CAD_MODULES });

/** A plate whose height isn't dimensioned, with a hole in its middle and a driven diagonal. */
const PLATE = `import { sketch, plane, drawing, line, circle, fix, horizontal, vertical, distance, diameter, midpoint, extrude } from "@patchwork-cad/features";
export const defaultParams = { w: 40 };
export default function main({ w }) {
  const sketch1 = sketch({
    plane: plane("XY"),
    profile: drawing({
      points: {
        o: [0, 0],
        a: [40, 0],
        b: [40, 24],
        c: [0, 24],
        m: [20, 12],
      },
      curves: {
        front: line("o", "a"),
        right: line("a", "b"),
        back: line("b", "c"),
        left: line("c", "o"),
        diagonal: line("o", "b", { construction: true }),
        hole: circle("m", 4),
      },
      constraints: [
        fix("o"),
        horizontal("front"),
        horizontal("back"),
        vertical("left"),
        vertical("right"),
        distance("o", "a", w, { at: [20, -6] }),
        midpoint("m", "diagonal"),
        diameter("hole", 8),
        distance("o", "b"),
      ],
    }),
  });
  const plate = extrude({ sketch: sketch1, regions: sketch1.bounded("front", "right", "back", "left"), distance: 5 });
  return { plate };
}
`;

const overlay = (page: Page) => page.locator(".cad-sketch");
const item = (page: Page, key: string) => overlay(page).locator(`[data-item="${key}"]`);
const status = (page: Page) => page.locator(".cad-model__status").first();

/** The middle of an element on the screen. */
async function centerOf(page: Page, selector: string): Promise<{ x: number; y: number }> {
  const box = await overlay(page).locator(selector).first().boundingBox();
  if (!box) throw new Error(`${selector} isn't drawn`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function dragBy(page: Page, from: { x: number; y: number }, dx: number, dy: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(from.x + (dx * i) / 10, from.y + (dy * i) / 10);
  await page.mouse.up();
}

test("a drawing is edited in the sketch mode: drawn by state, selected with its code, dragged, finished", async ({ page }) => {
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, PLATE, "replace");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await openCode(page);
  const before = await cameraDirection(page);

  // Its dialog edits its points and dimensions, and enters the sketch mode.
  await timelineEntry(page, "sketch1").click();
  await expect(dialog(page).getByRole("textbox", { name: 'distance("o", "a")' })).toHaveValue("w");
  // Edit Sketch is next to Edit code in its footer, as an imported model's Edit button is.
  await expect(dialog(page).locator(".cad-editor__dialog-footer").getByRole("button")).toHaveText(["Edit code", "Edit Sketch", "Delete"]);
  await dialog(page).getByRole("button", { name: "Edit Sketch" }).click();
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch1");
  await expect(page.locator(".cad-editor__toolbar").getByRole("button", { name: "Finish Sketch" })).toBeVisible();
  // The palette is in the dialog's place.
  await expect(palette(page)).toHaveAttribute("data-sketch", "sketch1");
  await expect(dialog(page)).toHaveCount(0);

  // It looks at the plane, from above.
  await expect.poll(() => cameraDirection(page).then((d) => d[2]), { timeout: 10_000 }).toBeGreaterThan(0.999);
  await expect(page.locator(".cad-model__viewer").first()).toHaveAttribute("data-turning", "false");
  // The height is free: the right and back sides and their corners are drawn as free; the front and the fixed corner aren't.
  await expect(item(page, "curve:right")).toHaveClass(/cad-sketch__curve--free/);
  await expect(item(page, "curve:back")).toHaveClass(/cad-sketch__curve--free/);
  await expect(item(page, "curve:front")).toHaveClass(/cad-sketch__curve--fixed/);
  await expect(item(page, "curve:diagonal")).toHaveClass(/cad-sketch__curve--construction/);
  await expect(item(page, "point:b")).toHaveClass(/cad-sketch__point--free/);
  await expect(item(page, "point:o")).toHaveClass(/cad-sketch__point--fixed/);
  await expect(status(page)).toContainText("1 degree of freedom");
  // Glyphs, and the dimensions' labels: the width an expression, the diagonal driven.
  // fix, two horizontal, two vertical, midpoint.
  await expect(overlay(page).locator(".cad-sketch__glyph")).toHaveCount(6);
  await expect(item(page, "constraint:5").locator("text")).toHaveText("ƒ 40");
  await expect(item(page, "constraint:7").locator("text")).toHaveText("⌀ 8");
  await expect(item(page, "constraint:8").locator("text")).toHaveText(/^\(46\.\d+\)$/);

  // A curve selected in the view is selected in the palette and marked in the code.
  await page.mouse.click(...Object.values(await centerOf(page, '[data-item="curve:back"] .cad-sketch__hit')) as [number, number]);
  await expect(item(page, "curve:back")).toHaveClass(/cad-sketch__curve--selected/);
  await expect(palette(page)).toContainText("line back");
  await expect(page.locator(".cad-model__code .cm-content")).toContainText('back: line("b", "c")');
  // The code's cursor in a constraint selects it in the view.
  const code = page.locator(".cad-model__code .cm-content");
  await code.getByText('diameter("hole", 8)').click();
  await expect(item(page, "constraint:7")).toHaveClass(/cad-sketch__dimension--selected/);
  await expect(palette(page).getByRole("textbox", { name: 'diameter("hole")' })).toHaveValue("8");

  // Dragging the free corner b up changes the height, written back as b's and c's positions; the fixed corner stays.
  const b = await centerOf(page, '[data-item="point:b"] .cad-sketch__point-dot');
  await dragBy(page, b, 0, -60);
  await expect.poll(async () => /b: \[40, (\d+(\.\d+)?)\]/.exec(await modelSource(page))?.[1], { timeout: 10_000 }).not.toBe("24");
  const source = await modelSource(page);
  const height = Number(/b: \[40, ([\d.]+)\]/.exec(source)![1]);
  expect(height).toBeGreaterThan(24);
  expect(source).toContain(`c: [0, ${height}]`);
  expect(source).toContain("o: [0, 0]");
  expect(source).toContain("a: [40, 0]");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok");

  // Dragging the width's label writes where it is, and stays there; the sketch solves the same, so the extrusion isn't built again.
  const label = await centerOf(page, '[data-item="constraint:5"] .cad-sketch__label');
  const builds = Number(await editorView(page).getAttribute("data-builds-executed"));
  await dragBy(page, label, 0, 30);
  await expect.poll(async () => /distance\("o", "a", w, \{ at: \[([-\d.]+), ([-\d.]+)\] \}\)/.exec(await modelSource(page))?.[2], { timeout: 10_000 }).not.toBe("-6");
  await expect.poll(async () => Number(await editorView(page).getAttribute("data-builds-executed")), { timeout: 10_000 }).toBeGreaterThan(builds);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready");
  expect((JSON.parse((await editorView(page).getAttribute("data-features"))!) as { ran: string[] }).ran).toEqual(["sketch1"]);
  const moved = await centerOf(page, '[data-item="constraint:5"] .cad-sketch__label');
  expect(Math.abs(moved.y - label.y - 30)).toBeLessThan(3);

  // Escape clears the sketch's selection and leaves it open; Finish Sketch returns to the camera from before, and a double click on its entry edits it again.
  await page.keyboard.press("Escape");
  await expect(overlay(page).locator('[class*="--selected"]')).toHaveCount(0);
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch1");
  await page.locator(".cad-editor__toolbar").getByRole("button", { name: "Finish Sketch" }).click();
  await expect(editorView(page)).toHaveAttribute("data-sketching", "");
  await expect(overlay(page)).toHaveCount(0);
  await expect.poll(async () => (await cameraDirection(page)).map((x, i) => Math.abs(x - before[i]!)).every((x) => x < 1e-3), { timeout: 10_000 }).toBe(true);
  await timelineEntry(page, "sketch1").dblclick();
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch1");
});

test("a dimension set in the palette solves, and the positions solved are written back with it, in one undo step", async ({ page }) => {
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, PLATE, "replace");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await timelineEntry(page, "sketch1").click();
  await dialog(page).getByRole("button", { name: "Edit Sketch" }).click();
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch1");
  await item(page, "constraint:5").locator(".cad-sketch__label").click();
  // Changes less than 500 ms apart are one undo step (research/16): the value set below isn't to be one with the loading of the source.
  await page.waitForTimeout(500);
  // The width, written as the parameter w, set to 60: a and b move out, and m with them, as the midpoint of the diagonal.
  const width = palette(page).getByRole("textbox", { name: 'distance("o", "a")' });
  await width.fill("60");
  await width.press("Enter");
  await expect.poll(() => modelSource(page), { timeout: 15_000 }).toContain("a: [60, 0]");
  const source = await modelSource(page);
  expect(source).toContain('distance("o", "a", 60, { at: [20, -6] })');
  expect(source).toContain("b: [60, 24]");
  expect(source).toContain("m: [30, 12]");
  expect(source).toContain("o: [0, 0]");
  await expect(editorView(page)).toHaveAttribute("data-state", "ready");
  await expect(status(page)).toContainText("1 degree of freedom");
  // One undo takes back the value and what was written back for it.
  await page.locator(".cad-editor__stage").focus();
  await pressMod(page, "z");
  await expect.poll(() => modelSource(page), { timeout: 10_000 }).toContain("a: [40, 0]");
  const undone = await modelSource(page);
  expect(undone).toContain('distance("o", "a", w, { at: [20, -6] })');
  expect(undone).toContain("m: [20, 12]");
});

test("a dimension's field in the sketch's dialog keeps the focus through the builds of what is typed into it", async ({ page }) => {
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, PLATE, "replace");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await timelineEntry(page, "sketch1").click();
  const diameter = dialog(page).getByRole("textbox", { name: 'diameter("hole")' });
  await diameter.click();
  await diameter.press("Backspace");
  await diameter.pressSequentially("1");
  await expect.poll(() => modelSource(page), { timeout: 15_000 }).toContain('diameter("hole", 1)');
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await expect(diameter).toBeFocused();
  await page.keyboard.type("2");
  await expect.poll(() => modelSource(page), { timeout: 15_000 }).toContain('diameter("hole", 12)');
  await expect(diameter).toHaveValue("12");
});

test("the mode survives what edits do to its drawing: a curve on a missing point, a click in the code, Escape in a drag, a constraint added before the selected one", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, PLATE, "replace");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await openCode(page);
  await timelineEntry(page, "sketch1").click();
  await dialog(page).getByRole("button", { name: "Edit Sketch" }).click();
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch1");
  await expect(page.locator(".cad-model__viewer").first()).toHaveAttribute("data-turning", "false");

  // A curve on a point the drawing hasn't fails the sketch, which is drawn as far as it goes; written again, it is drawn whole.
  await setModelSource(page, PLATE.replace('front: line("o", "a")', 'front: line("o", "ab")'), "replace");
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "failed", { timeout: 30_000 });
  // A straight line's box has no width or height, which Playwright takes for hidden: its path is what is drawn.
  await expect(item(page, "curve:right").locator(".cad-sketch__stroke")).toHaveAttribute("d", /^M/);
  await setModelSource(page, PLATE, "replace");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  await expect(item(page, "curve:front").locator(".cad-sketch__stroke")).toHaveAttribute("d", /^M/);
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch1");

  // Entries of the list that aren't constraints, a stray comma's hole or a number, fail the sketch; it is drawn all the same, and whole once written again.
  for (const entry of [",", "5,"]) {
    await setModelSource(page, PLATE.replace('horizontal("front"),', entry), "replace");
    await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "failed", { timeout: 30_000 });
    await expect(item(page, "curve:back").locator(".cad-sketch__stroke")).toHaveAttribute("d", /^M/);
  }
  await setModelSource(page, PLATE, "replace");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  await expect(item(page, "constraint:5").locator("text")).toHaveText("ƒ 40");

  // A click on the parameters in the code keeps the sketch open.
  // Near its start: the narrow code pane scrolls the middle of a long line out of view.
  await page.locator(".cad-model__code .cm-content").getByText("export const defaultParams").click({ position: { x: 12, y: 6 } });
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch1");

  // Escape during a drag puts back what it moved, and writes nothing.
  const before = await modelSource(page);
  const b = await centerOf(page, '[data-item="point:b"] .cad-sketch__point-dot');
  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(b.x, b.y - 8 * i);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await centerOf(page, '[data-item="point:b"] .cad-sketch__point-dot')).y - b.y)).toBeLessThan(2);
  expect(await modelSource(page)).toBe(before);

  // A selected dimension stays selected as a constraint is added before it.
  await item(page, "constraint:5").locator(".cad-sketch__label").click();
  await expect(item(page, "constraint:5")).toHaveClass(/cad-sketch__dimension--selected/);
  // Spliced in, as a collaborator's edit is: the code pane's cursor stays where it was.
  await setModelSource(page, PLATE.replace('fix("o"),', 'fix("o"),\n        fix("m"),'), "splice");
  await expect(item(page, "constraint:6")).toHaveClass(/cad-sketch__dimension--selected/, { timeout: 30_000 });
  await expect(palette(page).getByRole("textbox", { name: 'distance("o", "a")' })).toHaveValue("w");
  expect(errors).toEqual([]);
});

test("a sketch whose list of constraints has a hole opens its dialog, and the model builds on once it is mended", async ({ page }) => {
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, PLATE.replace('horizontal("front"),', ","), "replace");
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "failed", { timeout: 60_000 });
  await timelineEntry(page, "sketch1").click();
  await expect(dialog(page)).toContainText("constraints[1]: nothing isn't a constraint");
  await setModelSource(page, PLATE, "replace");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
});

test("a drawing with conflicting constraints draws them red, as written, and its sketch fails", async ({ page }) => {
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, PLATE.replace('distance("o", "b"),', 'distance("o", "b"),\n        distance("a", "b", 20),\n        distance("c", "o", 30),'), "replace");
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "failed", { timeout: 60_000 });
  await timelineEntry(page, "sketch1").click();
  await dialog(page).getByRole("button", { name: "Edit Sketch" }).click();
  // PlaneGCS names the group that conflicts: the two dimensions and the sides that make them disagree.
  await expect(palette(page)).toContainText(/Failed: conflicting constraints: .*distance\("a", "b"\), distance\("c", "o"\)/);
  await expect(item(page, "constraint:9")).toHaveClass(/cad-sketch__dimension--conflicting/);
  await expect(item(page, "curve:right")).toHaveClass(/cad-sketch__curve--conflicting/);
});

test("a new sketch's dialog asks for its plane; chosen, the sketch mode starts on it, whose palette has no plane, and the dialog has it again after Finish Sketch", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, 'import { sketch, plane } from "@patchwork-cad/features";\nexport default function main() {\n  return {};\n}\n', "replace");
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 60_000 });

  // Its dialog, with its plane being picked, and no sketch mode yet.
  await toolbarButton(page, "Sketch").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "sketch1");
  const plane = dialog(page).locator('.cad-editor__field[data-param="plane"]');
  await expect(plane.getByRole("button", { name: "Done selecting" })).toBeVisible();
  await expect(editorView(page)).toHaveAttribute("data-sketching", "");
  await expect(palette(page)).toHaveCount(0);

  // An origin plane chosen: the mode starts, looking at it, with the palette instead of the dialog.
  await chooseField(page, "Origin plane", "XZ");
  await expect.poll(() => modelSource(page)).toContain('const sketch1 = sketch({ plane: plane("XZ"), profile: drawing() });');
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch1");
  await expect(dialog(page)).toHaveCount(0);
  await expect(palette(page).getByRole("checkbox", { name: "Construction" })).toBeVisible();
  await expect(palette(page).locator('[data-param="plane"]')).toHaveCount(0);
  await expect(palette(page).getByLabel("Origin plane")).toHaveCount(0);
  await expect.poll(() => cameraDirection(page).then((d) => Math.abs(d[1])), { timeout: 10_000 }).toBeGreaterThan(0.999);

  // Finished, its dialog has the plane, and a plane chosen there no longer starts the mode.
  await finishSketch(page);
  await expect(dialog(page).getByLabel("Origin plane", { exact: true })).toHaveValue("XZ");
  await chooseField(page, "Origin plane", "YZ");
  await expect.poll(() => modelSource(page)).toContain('plane: plane("YZ")');
  await expect(editorView(page)).toHaveAttribute("data-sketching", "");
  await expect(dialog(page)).toHaveAttribute("data-feature", "sketch1");
  expect(errors).toEqual([]);
});

/** A 200 × 200 block, 10 high, beside the origin, with a sketch of a 40 × 40 square on the other side of the origin, which nothing uses. */
const BLOCK_AND_SQUARE = `import { sketch, plane, rect, extrude, drawing, line } from "@patchwork-cad/features";
export default function main() {
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [100, 50], to: [300, 250] }) });
  const block = extrude({ sketch: sketch1, distance: 10 });
  const sketch2 = sketch({
    plane: plane("XY"),
    profile: drawing({
      points: { a: [-60, -40], b: [-20, -40], c: [-20, 0], d: [-60, 0] },
      curves: { s1: line("a", "b"), s2: line("b", "c"), s3: line("c", "d"), s4: line("d", "a") },
    }),
  });
  return { block, sketch2 };
}
`;

/** The corners of a box from `min` to `max`. */
const corners = (min: [number, number, number], max: [number, number, number]): [number, number, number][] => [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [k & 1 ? max[0] : min[0], k & 2 ? max[1] : min[1], k & 4 ? max[2] : min[2]]);

/** Whether points are framed as the sketch mode frames what it looks at: in the middle of the view, a square around them 1.4 times as large as they are. */
const framed = async (page: Page, points: [number, number, number][]) => {
  const s = await onScreen(page, points);
  return s.inView && Math.hypot(...s.center) < 0.02 && Math.abs(s.fill - 1 / 1.4) < 0.02;
};

test("the sketch mode looks at an edited sketch's drawing, and at the face a new sketch is on", async ({ page }) => {
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  // With Patchwork's sidebars, the viewport resized below would leave the view too narrow to frame anything.
  await hideSidebars(page);
  await setModelSource(page, BLOCK_AND_SQUARE, "replace");
  await expect(timelineEntry(page, "block")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  const viewer = page.locator(".cad-model__viewer").first();
  const square = corners([-60, -40, 0], [-20, 0, 0]);
  const top = corners([100, 50, 10], [300, 250, 10]);

  // The edited sketch's square, not the block beside it nor the origin.
  await timelineEntry(page, "sketch2").click();
  await dialog(page).getByRole("button", { name: "Edit Sketch" }).click();
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch2");
  await expect.poll(() => framed(page, square), { timeout: 10_000 }).toBe(true);
  await expect(viewer).toHaveAttribute("data-turning", "false");
  expect((await onScreen(page, top)).inView).toBe(false);
  // It stays there as the viewport changes.
  const height = () => viewer.evaluate((el) => el.clientHeight);
  const heightBefore = await height();
  await page.setViewportSize({ width: 1000, height: 1100 });
  await expect.poll(height).toBeGreaterThan(heightBefore + 300);
  await expect.poll(() => framed(page, square), { timeout: 10_000 }).toBe(true);
  // Finished, the camera goes back to where it was, from where the block can be picked.
  await finishSketch(page);
  await expect(viewer).toHaveAttribute("data-turning", "false");
  expect((await onScreen(page, top)).inView).toBe(true);

  // A new sketch on the block's top face looks at the face: its drawing is empty, and the plane's origin, where the world's projects onto it, lies beside it.
  await toolbarButton(page, "Sketch").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "sketch3");
  await pickNear(page, "face", [200, 150, 10]);
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch3");
  await expect.poll(() => modelSource(page)).toMatch(/sketch3 = sketch\(\{ plane: block\.\w+/);
  await expect.poll(() => framed(page, top), { timeout: 10_000 }).toBe(true);
  await expect(viewer).toHaveAttribute("data-turning", "false");
  expect(await framed(page, top)).toBe(true);
});

/** A rectangle and a circle whose radius is a parameter named like the library's function that dimensions it, each extruded. */
const RECT_AND_CIRCLE = `import { sketch, plane, rect, circle, extrude } from "@patchwork-cad/features";
export const defaultParams = { radius: 6 };
export default function main({ radius }) {
  const sketch1 = sketch({
    plane: plane("XY"),
    profile: rect({ from: [10, 5], to: [50, 35] }),
  });
  const block = extrude({ sketch: sketch1, distance: 8 });
  const sketch2 = sketch({
    plane: plane("XY"),
    profile: circle({ center: [80, 20], radius }),
  });
  const pin = extrude({ sketch: sketch2, distance: 12 });
  return { block, pin };
}
`;

test("a rectangle or a circle becomes a drawing that keeps its shape, from the dialog's profile kind or its Edit in sketch, and is edited in the sketch mode", async ({ page }) => {
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, RECT_AND_CIRCLE, "replace");
  await expect(timelineEntry(page, "pin")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  const footer = dialog(page).locator(".cad-editor__dialog-footer").getByRole("button");

  // A drawing chosen as the rectangle's profile is that rectangle, not a new one: its corners, its sides' names and its dimensions.
  await timelineEntry(page, "sketch1").click();
  await expect(footer).toHaveText(["Edit code", "Edit in sketch", "Delete"]);
  await chooseField(page, "Profile kind", "drawing");
  await expect.poll(() => modelSource(page)).toContain('distance("a", "b", 30)');
  const source = await modelSource(page);
  expect(source).toContain("o: [10, 5],");
  expect(source).toContain("b: [50, 35],");
  expect(source).toContain('front: line("o", "a"),');
  expect(source).toContain('distance("o", "a", 40),');
  expect(source).toMatch(/import \{[^}]*\bdrawing\b[^}]*\} from "@patchwork-cad\/features"/);
  await expect(footer).toHaveText(["Edit code", "Edit Sketch", "Delete"]);
  await expect(timelineEntry(page, "block")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await dialog(page).getByRole("button", { name: "Edit Sketch" }).click();
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch1");
  await expect(item(page, "curve:front")).toHaveClass(/cad-sketch__curve--fixed/, { timeout: 30_000 });
  await expect(item(page, "constraint:5").locator("text")).toHaveText("40");
  await expect(item(page, "constraint:6").locator("text")).toHaveText("30");
  await expect(status(page)).toContainText("Fully constrained");
  await finishSketch(page);

  // Edit in sketch converts the circle and enters the mode on it, where it is fixed at its centre, its radius dimensioned: by `radius as radius_`, as the parameter `radius` hides the function.
  await timelineEntry(page, "sketch2").click();
  await expect(footer).toHaveText(["Edit code", "Edit in sketch", "Delete"]);
  await dialog(page).getByRole("button", { name: "Edit in sketch" }).click();
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch2");
  await expect(item(page, "curve:c")).toHaveClass(/cad-sketch__curve--fixed/, { timeout: 30_000 });
  await expect(status(page)).toContainText("Fully constrained");
  const converted = await modelSource(page);
  expect(converted).toContain("o: [80, 20],");
  expect(converted).toContain('c: circle("o", radius),');
  expect(converted).toContain('radius_("c", radius),');
  expect(converted).toContain("radius as radius_");
  await finishSketch(page);
  await expect(timelineEntry(page, "pin")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await expect(page.locator(".cad-model__warning")).toHaveCount(0);
});
