/** The sketch mode in tests: its drawing over the view, its tools, and what they write. */
import type { Page } from "@playwright/test";
import { editorView, modelSource } from "./cad.ts";
import { expect } from "./fixtures.ts";

export const overlay = (page: Page) => page.locator(".cad-sketch");
export const item = (page: Page, key: string) => overlay(page).locator(`[data-item="${key}"]`);
export const status = (page: Page) => page.locator(".cad-model__status").first();

/** One Escape puts the tool down, with what it was doing, and clears the selection. */
export async function escape(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(editorView(page)).toHaveAttribute("data-sketch-tool", "");
  await expect(overlay(page).locator('[class*="--selected"]')).toHaveCount(0);
}

/** Where a point of the sketch's plane is on the page. */
export async function at(page: Page, p: [number, number]): Promise<{ x: number; y: number }> {
  // After the view has drawn what the last click changed, e.g. its size.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const s = await overlay(page).evaluate((el, q) => (el as unknown as { cadSketch: { screenPoint(p: [number, number]): { x: number; y: number } | undefined } }).cadSketch.screenPoint(q), p);
  if (!s) throw new Error(`[${p.join(", ")}] isn't on the screen`);
  return s;
}

/** Moves the pointer to a point of the plane, as a pointer moves, so that the tool's preview and snaps follow it. */
export async function moveTo(page: Page, p: [number, number]): Promise<{ x: number; y: number }> {
  const s = await at(page, p);
  if (await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".cad-editor__palette"), s)) throw new Error(`[${p.join(", ")}] is under the palette`);
  await page.mouse.move(s.x - 5, s.y - 5);
  await page.mouse.move(s.x, s.y);
  return s;
}

export async function clickAt(page: Page, p: [number, number]): Promise<void> {
  const s = await moveTo(page, p);
  await page.mouse.click(s.x, s.y);
}

/** A double click at a point of the plane. */
export async function dblclickAt(page: Page, p: [number, number]): Promise<void> {
  const s = await moveTo(page, p);
  await page.mouse.dblclick(s.x, s.y);
}

export async function useTool(page: Page, group: "Create" | "Modify" | "Constraints", label: string): Promise<void> {
  const toolbar = page.locator(".cad-editor__toolbar");
  await toolbar.getByRole("button", { name: group, exact: true }).click();
  // Its label, and its key if it has one.
  await toolbar.getByRole("menu", { name: group }).getByRole("menuitem", { name: new RegExp(`^${label.replace(/[/.]/g, "\\$&")}( [A-Z])?$`) }).click();
  await expect(editorView(page)).not.toHaveAttribute("data-sketch-tool", "");
}

/** Where point `id` is written in `source`. */
export function pointIn(source: string, id: string): [number, number] {
  const m = new RegExp(`\\b${id}: \\[(-?[\\d.]+), (-?[\\d.]+)\\]`).exec(source);
  if (!m) throw new Error(`${id} isn't written as a place`);
  return [Number(m[1]), Number(m[2])];
}

/** Waits until the source has `text` and the build of it is done. */
export async function built(page: Page, text: string | RegExp): Promise<string> {
  await expect.poll(() => modelSource(page), { timeout: 15_000 }).toMatch(typeof text === "string" ? new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) : text);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  return modelSource(page);
}
