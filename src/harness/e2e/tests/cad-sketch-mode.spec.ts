/**
 * The sketch mode (research/28, "The sketch mode"): a drawing's sketch is edited in the view, which
 * looks at its plane; its curves are drawn by their state, constraints as glyphs, dimensions with
 * their labels; a selection in the view selects the code and the other way round; dragging a point
 * solves on the page and writes its position when it is released; dragging a label writes its `at`;
 * Finish Sketch returns to the camera from before.
 */
import type { Page } from "@playwright/test";
import { CAD_MODULES, cameraDirection, createModel, dialog, editorView, modelSource, openCode, setModelSource, timelineEntry } from "../cad.ts";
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
  await dialog(page).getByRole("button", { name: "Edit Sketch" }).click();
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch1");
  await expect(page.locator(".cad-editor__toolbar").getByRole("button", { name: "Finish Sketch" })).toBeVisible();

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
  await expect(dialog(page)).toContainText("line back");
  await expect(page.locator(".cad-model__code .cm-content")).toContainText('back: line("b", "c")');
  // The code's cursor in a constraint selects it in the view.
  const code = page.locator(".cad-model__code .cm-content");
  await code.getByText('diameter("hole", 8)').click();
  await expect(item(page, "constraint:7")).toHaveClass(/cad-sketch__dimension--selected/);
  await expect(dialog(page).getByRole("textbox", { name: 'diameter("hole")' })).toHaveValue("8");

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
  // The width, written as the parameter w, set to 60: a and b move out, and m with them, as the midpoint of the diagonal.
  const width = dialog(page).getByRole("textbox", { name: 'distance("o", "a")' });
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
  await expect(dialog(page).getByRole("textbox", { name: 'distance("o", "a")' })).toHaveValue("w");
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
  await expect(dialog(page)).toContainText(/Failed: conflicting constraints: .*distance\("a", "b"\), distance\("c", "o"\)/);
  await expect(item(page, "constraint:9")).toHaveClass(/cad-sketch__dimension--conflicting/);
  await expect(item(page, "curve:right")).toHaveClass(/cad-sketch__curve--conflicting/);
});
