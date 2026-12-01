/**
 * References to pieces (research/24-piece-names.md): old references by piece number are rewritten
 * when a model loads in the editor, and where references to pieces resolved is kept in the document.
 */
import type { Page } from "@playwright/test";
import { CAD_MODULES, createModel, docUrl, editorView, exampleSource, modelSource, reloadStored, setModelSource, timelineEntry } from "../cad.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame } from "../ui.ts";

test.use({ siteModules: CAD_MODULES });

/** M1 with its references as picks wrote them before. */
const legacy = () =>
  exampleSource("m1", [
    ["edges: [edge(extrude1.end, extrude1.side.front).beside(extrude1.side.right)]", "edges: [edge(extrude1.end, extrude1.side.front).piece(notch, 1, { near: [49.75, 0, 20] })]"],
    ["plane: extrude1.side.front.beside(extrude1.side.right)", "plane: extrude1.side.front.piece(notch, 2, { near: [49.501, 0, 9.499] })"],
  ]);

/** The points the editor keeps in the model document. */
const points = (page: Page) =>
  page.evaluate(async (url) => {
    const repo = (window as unknown as { repo: { find(u: string): Promise<{ doc(): { cad?: { points?: Record<string, number[]> } } }> } }).repo;
    return (await repo.find(url)).doc().cad?.points ?? {};
  }, docUrl(page));

test("a model whose references name pieces by number has them rewritten when it loads, and keeps where they resolved", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, legacy());
  await expect(timelineEntry(page, "extrude2")).toHaveAttribute("data-status", "ok", { timeout: 120_000 });
  // Changed while open, it stays as it is: only a model as it loads is rewritten.
  expect(await modelSource(page)).toBe(legacy());

  await reloadStored(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await expect.poll(() => modelSource(page), { timeout: 30_000 }).toBe(exampleSource("m1"));
  await expect(timelineEntry(page, "extrude2")).toHaveAttribute("data-status", "ok");
  // Both references name a piece by the faces it touches, so the editor keeps where they resolved.
  await expect.poll(async () => Object.keys(await points(page)).sort()).toEqual([
    "chamfer1 edge(ref.extrude1.end, ref.extrude1.side.front).beside(ref.extrude1.side.right)",
    "sketch3 ref.extrude1.side.front.beside(ref.extrude1.side.right)",
  ]);
});
