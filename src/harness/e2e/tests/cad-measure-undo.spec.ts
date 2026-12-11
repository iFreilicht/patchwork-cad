/**
 * How long an undo or redo blocks the page in the CAD editor (research/16, "Experiments"): after a history
 * of n typed characters, one per change, the deletion of 400 of them in one change, undone, redone and
 * undone again, then the typing's last step undone and redone. Run alone:
 *   CAD_MEASURE=1 pnpm test:e2e --workers=1 cad-measure-undo
 */
import type { Page } from "@playwright/test";
import { CAD_MODULES, docUrl, editorView, exampleSource, modelSource, openCode, setModelSource } from "../cad.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame, createViaMenu, editor } from "../ui.ts";

test.skip(!process.env["CAD_MEASURE"], "set CAD_MEASURE=1 to measure");
test.use({ siteModules: CAD_MODULES });

type Handle = { change(fn: (d: { content: string }) => void): void };
type Splice = (d: unknown, path: string[], at: number, del: number, text?: string) => void;

/** Changes the model's code through the tab's repo, one change per call of `edit`. */
async function edit(page: Page, n: number, kind: "type" | "delete") {
  await page.evaluate(
    async ([url, n, kind]) => {
      const repo = (window as unknown as { repo: { find(u: string): Promise<Handle> } }).repo;
      // The page's importmap provides the same automerge as the repo's.
      const specifier = "@automerge/automerge";
      const { splice } = (await import(specifier)) as { splice: Splice };
      const handle = await repo.find(url);
      if (kind === "delete") return handle.change((d) => splice(d, ["content"], d.content.length - 3 - n - 50, n));
      handle.change((d) => splice(d, ["content"], d.content.length, 0, "\n/*\n*/\n"));
      for (let i = 0; i < n; i++) {
        handle.change((d) => splice(d, ["content"], d.content.length - 3, 0, "abcdefghij klmnop\n"[i % 18]!));
        // Lets the page breathe, and the tab's undo history renew its copy of the document now and then.
        if (i % 200 === 0) await new Promise((r) => setTimeout(r, 0));
      }
    },
    [docUrl(page), n, kind] as const,
  );
  // The undo history groups changes less than 500 ms apart.
  await page.waitForTimeout(1000);
}

/** Milliseconds that Mod+Z (or Mod+Shift+Z) takes on the main thread, and until the next frame. */
async function press(page: Page, redo: boolean): Promise<[number, number]> {
  const times = await page.evaluate(async (redo) => {
    const target = document.querySelector(".cad-model__code .cm-content")!;
    const mac = /Mac/.test(navigator.platform);
    const t0 = performance.now();
    target.dispatchEvent(new KeyboardEvent("keydown", { key: redo ? "Z" : "z", ctrlKey: !mac, metaKey: mac, shiftKey: redo, bubbles: true, composed: true, cancelable: true }));
    const sync = performance.now() - t0;
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    return [sync, performance.now() - t0] as [number, number];
  }, redo);
  await page.waitForTimeout(1000);
  return times;
}

for (const typed of [3000, 15_000]) {
  test(`undo and redo after ${typed} typed characters`, async ({ users }) => {
    test.setTimeout(600_000);
    const [user] = await users(1);
    const page = user!.page;
    await bootToFrame(page);
    await createViaMenu(page, "CAD Model");
    await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
    await setModelSource(page, exampleSource("m1"));
    await openCode(page);
    await editor(page).focus();
    await edit(page, typed, "type");
    await edit(page, 400, "delete");
    const deleted = (await modelSource(page)).length;
    const rows: [string, [number, number]][] = [];
    rows.push(["undo of the deletion", await press(page, false)]);
    expect((await modelSource(page)).length).toBe(deleted + 400);
    rows.push(["its redo", await press(page, true)]);
    rows.push(["its undo again", await press(page, false)]);
    rows.push(["undo of typing", await press(page, false)]);
    rows.push(["its redo", await press(page, true)]);
    for (const [label, [sync, frame]] of rows) console.log(`${test.info().project.name}, ${typed} typed: ${label}: ${sync.toFixed(0)} ms, next frame after ${frame.toFixed(0)} ms`);
  });
}
