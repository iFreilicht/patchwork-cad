/**
 * Dragging in the sketch mode, measured on the page's main thread (research/28, "Dragging"): a corner
 * of the first of n rectangles, all one part to solve, their widths and heights free, dragged in 30
 * steps. Run alone:
 *   CAD_MEASURE=1 pnpm test:e2e --workers=1 cad-measure-sketch
 */
import type { Page } from "@playwright/test";
import { CAD_MODULES, cameraDirection, createModel, dialog, editorView, palette, setModelSource, timelineEntry } from "../cad.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame } from "../ui.ts";

test.skip(!process.env["CAD_MEASURE"], "set CAD_MEASURE=1 to measure");
test.use({ siteModules: CAD_MODULES });

/** n rectangles in a row, each 10 beside the last and level with the first, their sizes free: one part, 4n curves. */
function rects(n: number): string {
  const points: string[] = [];
  const curves: string[] = [];
  const constraints: string[] = ['fix("p0")'];
  for (let i = 0; i < n; i++) {
    const x = i * 50;
    points.push(`p${i}: [${x}, 0]`, `a${i}: [${x + 40}, 0]`, `b${i}: [${x + 40}, 24]`, `c${i}: [${x}, 24]`);
    curves.push(`front${i}: line("p${i}", "a${i}")`, `right${i}: line("a${i}", "b${i}")`, `back${i}: line("b${i}", "c${i}")`, `left${i}: line("c${i}", "p${i}")`);
    constraints.push(`horizontal("front${i}")`, `horizontal("back${i}")`, `vertical("left${i}")`, `vertical("right${i}")`);
    if (i) constraints.push(`horizontalDistance("a${i - 1}", "p${i}", 10)`, `verticalDistance("p0", "p${i}", 0)`);
  }
  return `import { sketch, plane, drawing, line, fix, horizontal, vertical, horizontalDistance, verticalDistance } from "@patchwork-cad/features";
export default function main() {
  const sketch1 = sketch({
    plane: plane("XY"),
    profile: drawing({
      points: { ${points.join(", ")} },
      curves: { ${curves.join(", ")} },
      constraints: [${constraints.join(", ")}],
    }),
  });
  return sketch1;
}
`;
}

const overlay = (page: Page) => page.locator(".cad-sketch");

async function dragCorner(page: Page): Promise<number[]> {
  const box = (await overlay(page).locator('[data-item="point:b0"] .cad-sketch__point-dot').boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++) await page.mouse.move(at.x + i, at.y - i / 2);
  await page.mouse.up();
  await expect.poll(async () => ((await overlay(page).getAttribute("data-solve-ms")) ?? "").split(" ").filter(Boolean).length).toBeGreaterThanOrEqual(25);
  return ((await overlay(page).getAttribute("data-solve-ms")) ?? "").split(" ").map(Number);
}

const median = (values: number[]) => [...values].sort((x, y) => x - y)[Math.floor(values.length / 2)] ?? NaN;

for (const n of [25, 80])
  test(`dragging a corner among ${4 * n} curves, one part`, async ({ page, browserName }, testInfo) => {
    test.setTimeout(300_000);
    await bootToFrame(page);
    await createModel(page);
    await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
    await setModelSource(page, rects(n), "replace");
    await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
    await timelineEntry(page, "sketch1").click();
    await dialog(page).getByRole("button", { name: "Edit Sketch" }).click();
    await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch1");
    await expect(palette(page)).toHaveAttribute("data-sketch", "sketch1");
    await expect(overlay(page).locator('[data-item="point:b0"]')).toBeVisible();
    // The camera has turned to look at the plane.
    await expect.poll(() => cameraDirection(page).then((d) => d[2]), { timeout: 10_000 }).toBeGreaterThan(0.999);
    await expect(page.locator(".cad-model__viewer").first()).toHaveAttribute("data-turning", "false");
    const times = await dragCorner(page);
    const result = { browser: browserName, curves: 4 * n, steps: times.length, medianMs: Math.round(median(times) * 100) / 100, maxMs: Math.round(Math.max(...times) * 100) / 100 };
    console.log(JSON.stringify(result));
    testInfo.annotations.push({ type: "measurement", description: JSON.stringify(result) });
  });
