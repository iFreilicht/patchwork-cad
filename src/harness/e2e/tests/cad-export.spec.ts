import { readFile } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import { CAD_MODULES, createModel, editorView, hideSidebars, setModelSource, timelineEntry } from "../cad.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame } from "../ui.ts";

test.use({ siteModules: CAD_MODULES });

const MODEL = `import { sketch, plane, circle, extrude } from "@patchwork-cad/features";
export default function main() {
  const profile = sketch({ plane: plane("YZ"), profile: circle({ center: [4, 6], radius: 25 }) });
  const part = extrude({ sketch: profile, distance: 18 });
  return { roller: part };
}
`;

async function download(page: Page, row: Locator, format: string, name: string) {
  await row.click({ button: "right" });
  const [file] = await Promise.all([
    page.waitForEvent("download", { timeout: 15_000 }),
    page.getByRole("menuitem", { name: `Export as ${format}`, exact: true }).click(),
  ]);
  expect(file.suggestedFilename()).toBe(`${name}.${format.toLowerCase()}`);
  return readFile(await file.path());
}

test("sketches and bodies download usable files from their context menus", async ({ users }) => {
  const [user] = await users(1);
  if (!user) throw new Error("users(1) returned no user");
  const { page } = user;
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await hideSidebars(page);
  await setModelSource(page, MODEL, "replace");
  await expect(timelineEntry(page, "part")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await expect(editorView(page)).toHaveAttribute("data-state", "ready");

  const roller = page.locator('.cad-editor__browser-row[data-kind="body"][data-name="roller"]');
  const step = (await download(page, roller, "STEP", "roller")).toString();
  expect(step).toMatch(/^ISO-10303-21;/);
  expect(step).toContain("MANIFOLD_SOLID_BREP");
  expect(step).toContain("CYLINDRICAL_SURFACE");

  const stl = await download(page, roller, "STL", "roller");
  const count = stl.readUInt32LE(80);
  expect(stl.length).toBe(84 + 50 * count);
  let maxDeviation = 0;
  let wallTriangles = 0;
  for (let offset = 84; offset < stl.length; offset += 50) {
    const corners = [12, 24, 36].map((start) => [0, 4, 8].map((i) => stl.readFloatLE(offset + start + i)));
    if (corners.every(([x]) => x === corners[0]![0])) continue;
    wallTriangles++;
    for (const [i, a] of corners.entries()) {
      const b = corners[(i + 1) % 3]!;
      const r = Math.hypot((a[1]! + b[1]!) / 2 - 4, (a[2]! + b[2]!) / 2 - 6);
      maxDeviation = Math.max(maxDeviation, 25 - r);
    }
  }
  expect(wallTriangles).toBeGreaterThan(200);
  expect(maxDeviation).toBeLessThan(0.006);

  // The consumed sketch remains exportable from the timeline. Its output uses its own XY coordinates.
  const svg = (await download(page, timelineEntry(page, "profile"), "SVG", "profile")).toString();
  expect(svg).toContain('viewBox="-21.2 -31.2 50.4 50.4"');
  expect(svg).toContain("M 29 -6 A 25 25");
  const marker = page.getByRole("slider", { name: "Timeline marker" });
  await marker.focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  const profile = page.locator('.cad-editor__browser-row[data-kind="sketch"][data-name="profile"]');
  const dxf = (await download(page, profile, "DXF", "profile")).toString();
  expect(dxf).toContain("$INSUNITS\n70\n4\n");
  expect(dxf).toContain("100\nAcDbCircle\n10\n4\n20\n6\n30\n0\n40\n25\n");
});
