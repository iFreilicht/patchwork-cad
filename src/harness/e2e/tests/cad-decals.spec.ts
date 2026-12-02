/**
 * Decals (research/21-embedding.md, "Decal"): an image dragged from Patchwork's sidebar onto a face
 * becomes a decal there once Decal is chosen, imported as bytes, in one undo step; the view draws it on the face, and a
 * hole cut through the face later is a hole in it. An image dropped elsewhere is a decal once Decal is
 * chosen, whose face is picked next.
 */
import type { Page } from "@playwright/test";
import { CAD_MODULES, clickEntity, createModel, dialog, editorView, entities, modelSource, setModelSource, timelineEntry, type Entity } from "../cad.ts";
import { drag, pngBytes, sidebarDocuments } from "../documents.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame, pressMod } from "../ui.ts";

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
  // The document sidebar stays, where documents are dragged from.
  await page.getByRole("button", { name: "Hide context sidebar", exact: true }).click();
  await setModelSource(page, PLATE, "replace");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await expect.poll(() => entities(page, "face").then((f) => f.length), { timeout: 60_000 }).toBeGreaterThan(0);
  // Changes within 500 ms of each other are one undo step (research/16).
  await page.waitForTimeout(600);
}

const viewer = (page: Page) => page.locator(".cad-model__viewer").first();
const status = (page: Page) => page.locator(".cad-model__status").first();
/** Each decal the view draws with how many triangles, e.g. `decal1:4`, or its image's state. */
const decals = (page: Page) => viewer(page).getAttribute("data-decals");

/** The plate's top face, where a click or a drop reaches it. */
async function topFace(page: Page): Promise<{ face: Entity; at: { x: number; y: number } }> {
  for (const face of await entities(page, "face")) {
    const centroid = await viewer(page).evaluate((el, e) => (el as unknown as { cadViewer: { centroid(e: Entity): number[] | undefined } }).cadViewer.centroid(e), face);
    if (!centroid || Math.abs(centroid[2]! - 8) > 1e-6) continue;
    const at = await viewer(page).evaluate((el, e) => (el as unknown as { cadViewer: { screenPoint(e: Entity): { x: number; y: number } | undefined } }).cadViewer.screenPoint(e), face);
    if (at) return { face, at };
  }
  throw new Error("the plate's top face isn't in the view");
}

async function undo(page: Page, redo = false) {
  await page.locator(".cad-editor__stage").focus();
  await pressMod(page, redo ? "Shift+z" : "z");
}

test("an image dropped on a face is a decal there once Decal is chosen, drawn on the face; a hole through it is a hole in the decal", async ({ users }, info) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page);
  const docs = await sidebarDocuments(page, { "label.png": { file: "label.png", mimeType: "image/png", bytes: await pngBytes(page, 160, 80) } });

  // Dropped on the top face, it waits with the face, where Decal is the first role: a decal there, centred where it was dropped and half as wide as the model, its image imported as bytes, in one change.
  await drag(page, "label.png", (await topFace(page)).at, false);
  await expect(status(page)).toContainText("Insert label.png to the face");
  await page.mouse.up();
  const roles = dialog(page).getByRole("radiogroup", { name: "Use as" }).getByRole("radio");
  await expect(roles).toHaveText(["Decal", "Canvas", "Import", "Annotation"]);
  await roles.getByText("Decal", { exact: true }).click();
  await expect(timelineEntry(page, "decal1")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  const source = await modelSource(page);
  expect(source).toContain(`import label from "${docs["label.png"]}" with { type: "bytes" };`);
  expect(source).toMatch(/import \{ sketch, plane, rect, extrude, decal \} from "@patchwork-cad\/features";/);
  expect(source).toMatch(/const decal1 = decal\(\{ body: plate, face: plate\.end, image: label, width: 50, center: \[-?[\d.]+, -?[\d.]+\] \}\);/);
  // It is the plate's new version, which the model returns.
  expect(source).toContain("return { plate: decal1 };");
  await expect(dialog(page)).toHaveAttribute("data-feature", "decal1");
  // Drawn on the top face: two triangles, clipped to its rectangle where it overhangs.
  await expect.poll(() => decals(page), { timeout: 30_000 }).toMatch(/^decal1:\d+$/);
  expect(Number((await decals(page))!.split(":")[1])).toBeGreaterThanOrEqual(2);
  if (shots) await page.screenshot({ path: `${shots}/decal-dropped-${info.project.name}.png` });

  // The import and the decal are one undo step.
  await page.waitForTimeout(600);
  await undo(page);
  await expect.poll(() => modelSource(page)).toBe(PLATE);
  await expect.poll(() => decals(page)).toBe("");
  await undo(page, true);
  await expect(timelineEntry(page, "decal1")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });

  // Its dialog sizes and places it: centred on the face, 40 wide.
  await timelineEntry(page, "decal1").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "decal1");
  await dialog(page).getByLabel("Width", { exact: true }).fill("40");
  await dialog(page).getByLabel("Center x", { exact: true }).fill("0");
  await dialog(page).getByLabel("Center y", { exact: true }).fill("0");
  await expect.poll(() => modelSource(page)).toContain("const decal1 = decal({ body: plate, face: plate.end, image: label, width: 40 });");
  // Inside the face: its triangles clipped to the rectangle, as many as OCCT's triangulation of the face gives.
  await expect.poll(() => decals(page), { timeout: 30_000 }).toMatch(/^decal1:\d+$/);
  const whole = Number((await decals(page))!.split(":")[1]);

  // A hole cut through the plate later, under the decal: the decal keeps to the face, around the hole.
  const withHole = (await modelSource(page)).replace(
    "  return { plate: decal1 };",
    `  const sketch2 = sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 4 }) });
  const bore = extrude({ sketch: sketch2, operation: "cut", target: decal1, extent: "through" });
  return { plate: bore };`,
  );
  await setModelSource(page, withHole.replace("{ sketch, plane, rect, extrude, decal }", "{ sketch, plane, rect, circle, extrude, decal }"), "replace");
  await expect(timelineEntry(page, "bore")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await expect.poll(() => decals(page), { timeout: 30_000 }).toMatch(/^decal1:\d+$/);
  // The face around the hole has more triangles, and the decal with it.
  await expect.poll(async () => Number((await decals(page))?.split(":")[1]), { timeout: 30_000 }).toBeGreaterThan(whole);
  if (shots) {
    await dialog(page).getByRole("button", { name: "close" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await page.screenshot({ path: `${shots}/decal-bore-${info.project.name}.png` });
  }
});

test("an image dropped in the view is a decal once Decal is chosen, on the face picked next", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page);
  await sidebarDocuments(page, { "label.png": { file: "label.png", mimeType: "image/png", bytes: await pngBytes(page, 160, 80) } });
  const { face } = await topFace(page);
  const box = (await page.locator(".cad-editor__stage").boundingBox())!;

  await drag(page, "label.png", { x: box.x + 40, y: box.y + 40 }, false);
  await expect(status(page)).toContainText("Insert label.png");
  await page.mouse.up();
  const roles = dialog(page).getByRole("radiogroup", { name: "Use as" }).getByRole("radio");
  await expect(roles).toHaveText(["Decal", "Canvas", "Import", "Annotation"]);
  await roles.getByText("Decal", { exact: true }).click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "decal1");
  // On the plate, which the model returns, and whose face is picked next.
  expect(await modelSource(page)).toContain("const decal1 = decal({ body: plate, image: label, width: 50 });");
  expect(await modelSource(page)).toContain("return { plate: decal1 };");
  // Without a face it fails, and its face is picked next.
  await expect(timelineEntry(page, "decal1")).toHaveAttribute("data-status", /failed|broken/, { timeout: 60_000 });
  await expect(dialog(page).getByRole("button", { name: "Done selecting" })).toBeVisible();
  await clickEntity(page, face);
  await expect.poll(() => modelSource(page)).toContain("const decal1 = decal({ body: plate, image: label, width: 50, face: plate.end });");
  await expect(timelineEntry(page, "decal1")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await expect.poll(() => decals(page), { timeout: 30_000 }).toMatch(/^decal1:\d+$/);
});
