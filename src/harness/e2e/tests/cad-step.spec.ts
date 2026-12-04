/**
 * STEP bodies (research/21-embedding.md, "Files as modules"): a STEP file dragged from Patchwork's
 * sidebar waits, on a face too, until Body makes a body of it, imported as bytes, in one undo step;
 * the model returns it, and features use it as any other body.
 */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { CAD_MODULES, createModel, dialog, editorView, entities, modelSource, setModelSource, timelineEntry } from "../cad.ts";
import { drag, sidebarDocuments } from "../documents.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame, pressMod } from "../ui.ts";

test.use({ siteModules: CAD_MODULES });

const shots = process.env["CAD_SHOTS"];

/** A 40 × 20 × 10 block with a bore of radius 5 through it, written by OCCT 8.0 through replicad 1.1.0's `blobSTEP`. */
const BLOCK = [...readFileSync(new URL("../assets/block.step", import.meta.url))];

const PLATE = `import { sketch, plane, rect, extrude } from "@patchwork-cad/features";
export default function main() {
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [-60, -40], to: [-30, 40] }) });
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

const status = (page: Page) => page.locator(".cad-model__status").first();
const viewer = (page: Page) => page.locator(".cad-model__viewer").first();

test("a STEP file dropped in the view is a body once Body is chosen, which the model returns and features use", async ({ users }, info) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page);
  // As the sidebar uploads it: the browser knows no type for .step.
  const docs = await sidebarDocuments(page, { "block.step": { file: "block.step", mimeType: "application/octet-stream", bytes: BLOCK } });
  const box = (await page.locator(".cad-editor__stage").boundingBox())!;

  await drag(page, "block.step", { x: box.x + 40, y: box.y + 40 }, false);
  await expect(status(page)).toContainText("Insert block.step");
  await page.mouse.up();
  const roles = dialog(page).getByRole("radiogroup", { name: "Use as" }).getByRole("radio");
  await expect(roles).toHaveText(["Body", "Canvas", "Import", "Annotation"]);
  await roles.getByText("Body", { exact: true }).click();

  // Imported as bytes, a body the model returns, in one change.
  await expect(timelineEntry(page, "step1")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  const source = await modelSource(page);
  expect(source).toContain(`import block from "${docs["block.step"]}" with { type: "bytes" };`);
  expect(source).toMatch(/import \{ sketch, plane, rect, extrude, step \} from "@patchwork-cad\/features";/);
  expect(source).toContain("const step1 = step({ file: block });");
  expect(source).toContain("return { plate, step1 };");
  await expect(dialog(page)).toHaveAttribute("data-feature", "step1");
  await expect(viewer(page)).toHaveAttribute("data-shapes", /\bstep1:\d+/, { timeout: 30_000 });
  await expect(page.locator('.cad-editor__document-row[data-role="import"]')).toHaveCount(1);
  if (shots) await page.screenshot({ path: `${shots}/step-body-${info.project.name}.png` });

  // The import and the body are one undo step.
  await page.waitForTimeout(600);
  await page.locator(".cad-editor__stage").focus();
  await pressMod(page, "z");
  await expect.poll(() => modelSource(page)).toBe(PLATE);

  // In code, a join onto its top face and a fillet of its edges by their names, as any body's.
  const model = `import { sketch, plane, rect, extrude, fillet, edge, step } from "@patchwork-cad/features";
import block from "${docs["block.step"]}" with { type: "bytes" };
export default function main() {
  const part = step({ file: block });
  const sketch1 = sketch({ plane: part.faceAt([0, 0, 10]), body: part, profile: rect({ from: [12, -5], to: [18, 5] }) });
  const boss = extrude({ sketch: sketch1, distance: 5, operation: "join", target: part });
  const rounded = fillet({ body: boss, edges: [edge(part.faceAt([0, 0, 10]), part.faceAt([0, -10, 5]))], radius: 1 });
  return { rounded };
}
`;
  await setModelSource(page, model, "replace");
  await expect(timelineEntry(page, "rounded")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  for (const name of ["part", "sketch1", "boss"]) await expect(timelineEntry(page, name)).toHaveAttribute("data-status", "ok");
});

test("a STEP file dropped on a face waits for its role", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page);
  await sidebarDocuments(page, { "block.step": { file: "block.step", mimeType: "application/octet-stream", bytes: BLOCK } });
  const [face] = await entities(page, "face");
  const at = await viewer(page).evaluate((el, e) => (el as unknown as { cadViewer: { screenPoint(e: unknown): { x: number; y: number } | undefined } }).cadViewer.screenPoint(e), face);
  if (!at) throw new Error("the plate's face isn't in the view");
  await drag(page, "block.step", at, false);
  await expect(status(page)).toContainText("Insert block.step to the face");
  await page.mouse.up();
  await expect(page.locator('.cad-editor__dialog[data-feature="insert"]')).toBeVisible();
  expect(await modelSource(page)).toBe(PLATE);
});
