/**
 * Build progress (research/23-build-progress.md): a slow build reports each feature, so the kernel's
 * watchdog limits one feature, not the build; after a delay the status bar shows the running feature,
 * a bar and Abort, the timeline and the code pane what the build is doing, the view the bodies it
 * is done with and the sketches it changed, and Abort stops it.
 */
import type { Page } from "@playwright/test";
import { CAD_MODULES, cadView, createModel, editorView, openCode, setModelSource, timelineEntry, vertices } from "../cad.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame } from "../ui.ts";

test.use({ siteModules: CAD_MODULES });

/** The kernel watchdog's limit in these tests; each feature below stays under it, the builds don't. */
const TIMEOUT_MS = 5000;

/** Three boxes adopted with body(), each busy for its ms first, as a slow kernel call would be. */
const slow = (a: number, b: number, c: number, x = 10) => `import { drawRectangle } from "replicad";
import { body } from "@patchwork-cad/features";

const busy = (ms) => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};

export default function main() {
  const a = body(() => {
    busy(${a});
    return drawRectangle(5, 5).sketchOnPlane().extrude(5);
  });
  const b = body(() => {
    busy(${b});
    return drawRectangle(5, 5).sketchOnPlane().extrude(5).translate(${x}, 0, 0);
  });
  const c = body(() => {
    busy(${c});
    return drawRectangle(5, 5).sketchOnPlane().extrude(5).translate(${2 * x}, 0, 0);
  });
  return [a, b, c];
}
`;

const status = (page: Page) => page.locator(".cad-model__status");
const progress = (page: Page) => page.locator(".cad-model__progress");
const bar = (page: Page) => page.getByRole("progressbar", { name: "Build progress" });
const restarts = async (page: Page) => Number((await cadView(page).getAttribute("data-kernel-restarts")) ?? 0);
const executed = async (page: Page) => Number((await cadView(page).getAttribute("data-builds-executed")) ?? 0);

async function openModel(page: Page): Promise<void> {
  await page.addInitScript((ms) => void ((globalThis as { patchworkCadTimeout?: number }).patchworkCadTimeout = ms), TIMEOUT_MS);
  await bootToFrame(page);
  await createModel(page);
  await openCode(page);
  await expect(cadView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
}

test("a slow build shows its progress and outlives the watchdog", async ({ users }) => {
  test.setTimeout(120_000);
  const [user] = await users(1);
  const { page } = user!;
  await openModel(page);
  const before = await restarts(page);

  // 3 × 2 s: longer than the watchdog's limit, which each feature stays under.
  await setModelSource(page, slow(2000, 2000, 2000));
  await expect(status(page)).toContainText("Building…");
  // The first build of this model has no feature times to estimate with: the bar only moves.
  await expect(bar(page)).toHaveAttribute("data-indeterminate", "true");
  await expect(progress(page).locator(".cad-model__progress-feature")).toHaveText("a");
  await expect(timelineEntry(page, "a")).toHaveAttribute("data-build", "running");
  await expect(timelineEntry(page, "c")).toHaveAttribute("data-build", "waiting");
  await expect(page.locator(".cad-model__code .cm-line[data-running]")).toHaveText("  const a = body(() => {");
  await expect(timelineEntry(page, "b")).toHaveAttribute("data-build", "running", { timeout: 5000 });
  await expect(timelineEntry(page, "a")).toHaveAttribute("data-build", "done");
  await expect(progress(page).getByRole("button", { name: "Abort" })).toBeVisible();

  await expect(cadView(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  expect(await restarts(page)).toBe(before);
  await expect(progress(page)).toHaveCount(0);
  await expect(timelineEntry(page, "c")).not.toHaveAttribute("data-build", /./);
  await expect(status(page)).toContainText(/build \d+\.\d s, slowest [abc] 2\.\d s/);

  // The next build is estimated from this one's feature times.
  await setModelSource(page, slow(2000, 2000, 2000, 12));
  await expect(bar(page)).toHaveAttribute("aria-valuenow", /\d+/);
  const early = Number(await bar(page).getAttribute("aria-valuenow"));
  await expect.poll(async () => Number(await bar(page).getAttribute("aria-valuenow")), { timeout: 10_000 }).toBeGreaterThan(early + 20);
  await expect(cadView(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
});

test("Abort stops a slow build and keeps the last result", async ({ users }) => {
  test.setTimeout(120_000);
  const [user] = await users(1);
  const { page } = user!;
  await openModel(page);
  await setModelSource(page, slow(0, 0, 0));
  await expect.poll(() => page.locator(".cad-editor__entry").count()).toBe(3);
  await expect(cadView(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  const shown = await vertices(page);
  const before = await restarts(page);

  // c would take 60 s, longer than the watchdog allows; Abort stops it before.
  await setModelSource(page, slow(0, 0, 60_000));
  await expect(timelineEntry(page, "c")).toHaveAttribute("data-build", "running");
  await progress(page).getByRole("button", { name: "Abort" }).click();
  await expect(cadView(page)).toHaveAttribute("data-state", "error");
  await expect(status(page)).toContainText("the build was aborted");
  expect(await restarts(page)).toBe(before + 1);
  expect(await vertices(page)).toBe(shown);
  // The features that were done keep their status; the one that didn't finish didn't run.
  await expect(timelineEntry(page, "a")).toHaveAttribute("data-status", "ok");
  await expect(timelineEntry(page, "c")).toHaveAttribute("data-status", "not-run");
  // Nothing builds until the next edit, which does. The count is read once a result is shown.
  const builds = await executed(page);
  await page.waitForTimeout(500);
  expect(await executed(page)).toBe(builds);
  await setModelSource(page, slow(0, 0, 0, 12));
  await expect(cadView(page)).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
  await expect(timelineEntry(page, "c")).toHaveAttribute("data-status", "ok");
});

/** Two returned bodies, each waiting `seconds` once it is made: the base, then the peg with radius `r`. */
const twoBodies = (r: number, seconds: number) => `import { circle, delay, extrude, plane, rect, sketch } from "@patchwork-cad/features";

export default function main() {
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [20, 10] }) });
  const base = extrude({ sketch: sketch1, distance: 4 });
  const slowBase = delay({ seconds: ${seconds}, body: base });
  const sketch2 = sketch({ plane: plane("XY"), profile: circle({ center: [40, 5], radius: ${r} }) });
  const peg = extrude({ sketch: sketch2, distance: 8 });
  const slowPeg = delay({ seconds: ${seconds}, body: peg });
  return { base: slowBase, peg: slowPeg };
}
`;

// The view (research/23, "The view"): while a slow build runs, a returned body shows as it will be
// once the build is done with it, and the others see-through, as they may still change; a sketch that
// changed shows at once; a first build shows each body once it is final. Screenshots to `CAD_SHOTS`,
// if set, in light and dark mode.
for (const colorScheme of ["light", "dark"] as const)
  test.describe(colorScheme, () => {
    test.use({ colorScheme });
    test("a slow build shows each returned body once it is final, the others see-through", async ({ users }) => {
      test.setTimeout(120_000);
      const [user] = await users(1);
      const { page } = user!;
      await openModel(page);
      const viewer = page.locator(".cad-model__viewer").first();
      /** The shown shapes by name, with their vertex counts. */
      const shapes = async () => Object.fromEntries(((await viewer.getAttribute("data-shapes")) ?? "").split(" ").filter(Boolean).map((s) => s.split(":") as [string, string]));
      const shot = async (name: string) => {
        const shots = process.env["CAD_SHOTS"];
        if (shots) await viewer.screenshot({ path: `${shots}/view-${colorScheme}-${name}.png` });
      };
      await setModelSource(page, twoBodies(3, 2));
      await expect(cadView(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
      await expect(viewer).toHaveAttribute("data-shapes", /^base:\d+ peg:\d+$/);
      await expect(viewer).toHaveAttribute("data-stale", "");

      // An edit of the peg: the base is the body shown, done at once; the peg waits, see-through, and its new sketch shows.
      await setModelSource(page, twoBodies(5, 2));
      await expect(timelineEntry(page, "slowPeg")).toHaveAttribute("data-build", "running");
      await expect(viewer).toHaveAttribute("data-stale", "peg");
      await expect(viewer).toHaveAttribute("data-sketches", /\bsketch2\b/);
      await shot("edit");
      await expect(cadView(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
      await expect(viewer).toHaveAttribute("data-stale", "");
      await expect(viewer).not.toHaveAttribute("data-sketches", /\bsketch2\b/);
      const built = await shapes();

      // A first build, after a reload: the base shows once it is done, as the result will have it, while the peg still waits.
      await page.reload();
      await expect(viewer).toHaveAttribute("data-shapes", /^base:\d+$/, { timeout: 60_000 });
      await expect(cadView(page)).toHaveAttribute("data-state", "building");
      expect((await shapes())["base"]).toBe(built["base"]);
      await shot("first");
      await expect(cadView(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
      expect(await shapes()).toEqual(built);
    });
  });

/** delay() from the library: b waits whenever a changes, the delay on line 7 whenever its seconds do. */
const delayed = (h: number, seconds: number) => `import { drawRectangle } from "replicad";
import { body, delay } from "@patchwork-cad/features";

export default function main() {
  const a = body(() => drawRectangle(5, 5).sketchOnPlane().extrude(${h}));
  const b = delay({ seconds: 1, body: a });
  delay(${seconds});
  return [b];
}
`;

test("delay() waits, and again only when its arguments change", async ({ users }) => {
  test.setTimeout(120_000);
  const [user] = await users(1);
  const { page } = user!;
  await openModel(page);
  await expect(page.getByRole("toolbar").getByRole("button", { name: "Delay" })).toHaveCount(0);
  await setModelSource(page, delayed(5, 1.5));
  await expect(status(page)).toContainText(/build [2-9]\.\d s, slowest delay on line 7 1\.5 s/, { timeout: 30_000 });
  await setModelSource(page, delayed(6, 1.5));
  await expect(status(page)).toContainText(/build 1\.\d s, slowest b 1\.0 s/, { timeout: 30_000 });
  await setModelSource(page, delayed(6, 1.2));
  await expect(status(page)).toContainText(/build 1\.\d s, slowest delay on line 7 1\.2 s/, { timeout: 30_000 });
});

/** A base and a slow step on it, past which the marker stands. */
const pastMarker = (h: number) => `import { delay, extrude, plane, rect, sketch } from "@patchwork-cad/features";

export default function main() {
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [20, 10] }) });
  const base = extrude({ sketch: sketch1, distance: ${h} });
  const slow = delay({ seconds: 2, body: base });
  return { base: slow };
}
`;

test("building up to the marker leaves the features past it until the marker moves on", async ({ users }) => {
  test.setTimeout(120_000);
  const [user] = await users(1);
  const { page } = user!;
  await openModel(page);
  await setModelSource(page, pastMarker(4));
  await expect(cadView(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  const total = async () => (JSON.parse((await cadView(page).getAttribute("data-build"))!) as { total: number }).total;
  const marker = page.getByRole("slider", { name: "Timeline marker" });
  await marker.focus();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(editorView(page)).toHaveAttribute("data-marker", "2");
  const setting = page.getByRole("button", { name: "Build only up to the marker" });
  await setting.click();
  await expect(setting).toHaveAttribute("aria-pressed", "true");

  // An edit builds up to the marker: the slow step doesn't run, and the view shows the base at the marker.
  await setModelSource(page, pastMarker(6));
  await expect(timelineEntry(page, "base")).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  await expect(cadView(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await expect(timelineEntry(page, "slow")).toHaveAttribute("data-status", "not-run");
  expect(await total()).toBeLessThan(1000);
  await expect(page.locator(".cad-model__viewer").first()).toHaveAttribute("data-shapes", /^base:\d+$/);
  if (process.env["CAD_SHOTS"]) await page.locator(".cad-editor__timeline-wrap").screenshot({ path: `${process.env["CAD_SHOTS"]}/marker.png` });

  // Moved back further, nothing builds; moved to the end, it builds on.
  const builds = await executed(page);
  await marker.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(editorView(page)).toHaveAttribute("data-marker", "1");
  await page.waitForTimeout(500);
  expect(await executed(page)).toBe(builds);
  await page.getByRole("button", { name: "Move the timeline marker to the end" }).click();
  await expect(timelineEntry(page, "slow")).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  await expect(cadView(page)).toHaveAttribute("data-state", "ready");
  expect(await total()).toBeGreaterThan(2000);
  expect(await executed(page)).toBe(builds + 1);
});
