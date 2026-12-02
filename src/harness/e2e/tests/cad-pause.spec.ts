/**
 * Typing pauses (research/23, "Typing pauses"): a slow model builds once edits pause, so that typing
 * `1.2` doesn't build `1.` first; a fast model builds on every edit, and a configuration at once.
 * With `CAD_MEASURE`, typing a number at several speeds measures builds and latency with and without the pause.
 */
import { writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { CAD_MODULES, cadView, createModel, editorView, hideSidebars, openCode, setModelSource, timelineEntry } from "../cad.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame } from "../ui.ts";

test.use({ siteModules: CAD_MODULES });

/** A model that takes `busy` ms to build, with a distance to edit. */
const model = (busy: number, distance: string) => `import { drawRoundedRectangle } from "replicad";
import { body, sketch, plane, rect, extrude } from "@patchwork-cad/features";

export default function main() {
  const slow = body(() => {
    const end = performance.now() + ${busy};
    while (performance.now() < end);
    return drawRoundedRectangle(5, 5).sketchOnPlane().extrude(5);
  });
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [10, 0], to: [20, 10] }) });
  const block = extrude({ sketch: sketch1, distance: ${distance} });
  return { slow, block };
}
`;

const stat = async (page: Page, name: "requested" | "executed") => Number((await cadView(page).getAttribute(`data-builds-${name}`)) ?? 0);
const status = (page: Page) => page.locator(".cad-model__status").first();

async function open(page: Page, busy: number): Promise<void> {
  await bootToFrame(page);
  await createModel(page);
  await hideSidebars(page);
  await expect(timelineEntry(page, "bore")).toHaveAttribute("data-status", "ok", { timeout: 120_000 });
  await setModelSource(page, model(busy, "1"));
  await expect(timelineEntry(page, "block")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
}

test("two quick edits of a slow model build once, after a pause, with Building… meanwhile", async ({ users }) => {
  test.setTimeout(180_000);
  const [user] = await users(1);
  const { page } = user!;
  await open(page, 1200);
  const requested = await stat(page, "requested");
  const executed = await stat(page, "executed");
  await setModelSource(page, model(1200, "1."));
  await expect(status(page)).toContainText("Building…");
  await setModelSource(page, model(1200, "1.2"));
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
  expect(await stat(page, "requested")).toBe(requested + 1);
  expect(await stat(page, "executed")).toBe(executed + 1);
});

test("a fast model builds on every edit", async ({ users }) => {
  test.setTimeout(180_000);
  const [user] = await users(1);
  const { page } = user!;
  await open(page, 0);
  const requested = await stat(page, "requested");
  await setModelSource(page, model(0, "1."));
  await setModelSource(page, model(0, "1.2"));
  await expect.poll(() => stat(page, "requested")).toBe(requested + 2);
});

const measure = process.env["CAD_MEASURE"];
for (const pause of [0, 300]) {
  test(`measure: typing a number into a slow model, pause ${pause} ms`, async ({ users }) => {
    test.skip(!measure, "CAD_MEASURE=1 measures");
    test.setTimeout(600_000);
    const [user] = await users(1);
    const { page } = user!;
    await page.addInitScript((ms) => void ((globalThis as { patchworkCadPause?: number }).patchworkCadPause = ms), pause);
    await open(page, 1000);
    await openCode(page);
    const rows: { interval: number; builds: number; ms: number }[] = [];
    // When the last key went down, and when the view's state last became ready, in the page's clock.
    await page.evaluate(() => {
      const w = window as unknown as { lastKey: number; ready: number };
      document.addEventListener("keydown", () => (w.lastKey = performance.now()), true);
      const view = document.querySelector(".cad-model")!;
      new MutationObserver(() => view.getAttribute("data-state") === "ready" && (w.ready = performance.now())).observe(view, { attributes: true, attributeFilter: ["data-state"] });
    });
    // Fast, mean and slow typists' intervals between keys (Dhakal et al. 2018).
    for (const interval of [120, 240, 480]) {
      for (let round = 0; round < 3; round++) {
        await setModelSource(page, model(1000, "9"));
        await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
        const before = await stat(page, "executed");
        // Selects the 9 and types 1.2 over it.
        await page.locator(".cm-line", { hasText: "distance: 9" }).click();
        await page.keyboard.press("End");
        for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("Shift+ArrowLeft");
        await page.keyboard.type("1.2", { delay: interval });
        await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
        await expect.poll(async () => (await page.locator(".cad-model__code").textContent()) ?? "").toContain("distance: 1.2");
        const ms = await page.evaluate(() => {
          const w = window as unknown as { lastKey: number; ready: number };
          return w.ready - w.lastKey;
        });
        rows.push({ interval, builds: (await stat(page, "executed")) - before, ms: Math.round(ms) });
      }
    }
    console.log(JSON.stringify({ pause, rows }));
    writeFileSync(`test-results/pause-${pause}.json`, JSON.stringify({ pause, rows }));
  });
}
