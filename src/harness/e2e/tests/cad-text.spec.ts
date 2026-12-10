/**
 * Text in a sketch (research/21-embedding.md, "Text"): a sketch's profile chosen as text in its
 * dialog, drawn in the fonts the editor bundles; its text, font, style and size typed there; and an
 * extrusion of it that starts with its letters.
 */
import type { Page } from "@playwright/test";
import { CAD_MODULES, createModel, dialog, editorView, entities, modelSource, setModelSource, timelineEntry, toolbarButton } from "../cad.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame, hideContextSidebar } from "../ui.ts";

test.use({ siteModules: CAD_MODULES });

const shots = process.env["CAD_SHOTS"];

const PLATE = `import { sketch, plane, rect, extrude } from "@patchwork-cad/features";
export default function main() {
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [-60, -40], to: [60, 40] }) });
  const plate = extrude({ sketch: sketch1, distance: 8 });
  return { plate };
}
`;

async function open(page: Page) {
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await hideContextSidebar(page);
  await setModelSource(page, PLATE, "replace");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await expect.poll(() => entities(page, "face").then((f) => f.length), { timeout: 60_000 }).toBeGreaterThan(0);
}

/** The width and height the sketch's dialog says it has. */
const size = async (page: Page) => ((await dialog(page).locator("[data-size]").textContent()) ?? "").split(" × ").map(Number);

test("a sketch's profile can be text, in the editor's fonts; its dialog types it, and an extrusion starts with its letters", async ({ users }, info) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page);

  // A new sketch's profile made a text: imported, drawn in Liberation Sans without a warning, 10 to the em.
  await toolbarButton(page, "Sketch").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "sketch2");
  await dialog(page).getByLabel("Profile kind", { exact: true }).selectOption("text");
  await expect.poll(() => modelSource(page)).toContain('const sketch2 = sketch({ plane: plane("XY"), profile: text("Text", { size: 10 }) });');
  expect(await modelSource(page)).toMatch(/import \{ sketch, plane, rect, extrude, drawing, text \} from "@patchwork-cad\/features";/);
  await expect(timelineEntry(page, "sketch2")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await expect(dialog(page).locator(".cad-editor__problem")).toHaveCount(0);
  // About as tall as Liberation Sans's capitals, 0.688 em; the e dips a little below the baseline.
  await expect.poll(async () => (await size(page))[1]).toBeCloseTo(6.9, 0);

  // Typed, two lines; then another font, bold, and twice the size.
  const textField = dialog(page).getByLabel("Text", { exact: true });
  await textField.fill("AB\nC");
  await expect.poll(() => modelSource(page)).toContain('profile: text("AB\\nC", { size: 10 })');
  await dialog(page).getByLabel("Font", { exact: true }).selectOption("Liberation Mono");
  await expect.poll(() => modelSource(page)).toContain('profile: text("AB\\nC", { size: 10, font: "Liberation Mono" })');
  await dialog(page).getByLabel("Bold", { exact: true }).check();
  await expect.poll(() => modelSource(page)).toContain('font: "Liberation Mono", bold: true })');
  // Once built: Liberation Mono's lines are lower than Liberation Sans's.
  await expect.poll(async () => (await size(page))[1], { timeout: 60_000 }).toBeCloseTo(18.68, 1);
  const before = await size(page);
  await dialog(page).getByLabel("Text size", { exact: true }).fill("20");
  await expect.poll(() => modelSource(page)).toContain('profile: text("AB\\nC", { size: 20, font: "Liberation Mono", bold: true })');
  await expect.poll(async () => (await size(page))[1], { timeout: 60_000 }).toBeCloseTo(before[1]! * 2, 1);
  await expect(timelineEntry(page, "sketch2")).toHaveAttribute("data-status", "ok");
  await expect(dialog(page).locator(".cad-editor__problem")).toHaveCount(0);

  if (shots) await dialog(page).screenshot({ path: `${shots}/text-dialog-${info.project.name}.png` });

  // An extrusion of it extrudes its letters, which the text fills.
  await toolbarButton(page, "Extrude").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "extrude1");
  expect(await modelSource(page)).toContain("const extrude1 = extrude({ sketch: sketch2, regions: sketch2.filled, distance: 10 });");
  await expect(timelineEntry(page, "extrude1")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  if (shots) {
    await dialog(page).getByRole("button", { name: "close" }).click();
    await page.screenshot({ path: `${shots}/text-extruded-${info.project.name}.png` });
  }
});
