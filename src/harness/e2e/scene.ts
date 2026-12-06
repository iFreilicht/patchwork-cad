/** A CAD model in pvh's scene tool (research/23-scene-editing.md). */
import { expect, type Page } from "@playwright/test";
import { CAD_MODULES, createModel, docUrl, hideSidebars, setModelSource, type Entity } from "./cad.ts";
import { drag } from "./documents.ts";
import { SCENE_DIR } from "./scene-dir.ts";
import { createViaMenu } from "./ui.ts";

export { SCENE_DIR };
export const SCENE_MODULES = { ...CAD_MODULES, scene: SCENE_DIR };

export const scenePort = (page: Page) => page.locator(".scene-tool canvas").first();

type SceneObject = { name?: string; sourceUrl?: string; providerId?: string; renderUrl?: string };

/** The scene's objects, read from the tab's repo. */
export async function sceneObjects(page: Page, scene: string): Promise<SceneObject[]> {
  return page.evaluate(async (url) => {
    const repo = (window as unknown as { repo: { find(u: string): Promise<{ doc(): { objects?: Record<string, SceneObject> } }> } }).repo;
    return Object.values((await repo.find(url)).doc().objects ?? {});
  }, scene);
}

/**
 * Creates a model of `source` titled `title`, then a scene, and drops the model into the scene from the
 * sidebar; returns both URLs. The sidebars are hidden then, unless `sidebar`, which keeps the document
 * sidebar to drag from.
 */
export async function modelInScene(page: Page, source: string, title: string, { sidebar = false } = {}): Promise<{ model: string; scene: string }> {
  await createModel(page);
  await setModelSource(page, source);
  const model = docUrl(page);
  await page.evaluate(
    async ([url, t]) => {
      const repo = (window as unknown as { repo: { find(u: string): Promise<{ change(fn: (d: { title: string }) => void): void }> } }).repo;
      (await repo.find(url!)).change((d) => (d.title = t!));
    },
    [model, title],
  );
  await createViaMenu(page, "Scene");
  const scene = docUrl(page);
  await scenePort(page).waitFor({ timeout: 60_000 });
  await drag(page, title, scenePort(page));
  await expect.poll(() => sceneObjects(page, scene), { timeout: 30_000 }).toEqual([expect.objectContaining({ sourceUrl: model, providerId: "cad-model-scene" })]);
  if (sidebar) await page.getByRole("button", { name: "Hide context sidebar", exact: true }).click();
  else await hideSidebars(page);
  // Built: the object's render doc has a GLB.
  await expect.poll(() => built(page, scene), { timeout: 60_000 }).toBe(true);
  return { model, scene };
}

/** Whether every object of the scene has a built GLB. */
export async function built(page: Page, scene: string): Promise<boolean> {
  return page.evaluate(async (url) => {
    const repo = (window as unknown as { repo: { find(u: string): Promise<{ doc(): Record<string, unknown> }> } }).repo;
    const objects = Object.values(((await repo.find(url)).doc()["objects"] ?? {}) as Record<string, SceneObject>);
    const renders = await Promise.all(objects.map(async (o) => (o.renderUrl ? ((await repo.find(o.renderUrl)).doc()["result"] as { glbUrl?: string } | null)?.glbUrl : undefined)));
    return renders.length > 0 && renders.every(Boolean);
  }, scene);
}

/** The editor laid over the scene by a model's Open. */
export const sceneEditor = (page: Page) => page.locator(".cad-scene-editor .cad-model--editor");

/** Opens the selected object with the inspector's Open. */
export async function openSelected(page: Page): Promise<void> {
  await page.locator('.scene-tool button[data-command="cad-edit"]').click();
  await expect(sceneEditor(page)).toBeVisible({ timeout: 30_000 });
}

/** The scene view's element, which carries the editor's view state and test hook (sceneViewer.ts). */
export const hostView = (page: Page) => page.locator(".cad-model__viewer--host");

type Hook = { cadViewer: { screenPoint(e: Entity): { x: number; y: number } | undefined; highlighted(style: string): Entity[] } };

export const entityKey = (e: Entity) => `${e.body}:${e.kind}:${e.index}`;

/** Moves the mouse off the scene's view, which clears the hover, then onto `e`, and waits until the view hovers something; whether that is `e`. */
export async function hoverInScene(page: Page, e: Entity): Promise<boolean> {
  const point = await hostView(page).evaluate((el, x) => (el as unknown as Hook).cadViewer.screenPoint(x), e);
  if (!point) return false;
  await page.mouse.move(0, 0);
  await expect(hostView(page)).toHaveAttribute("data-hovered", "");
  await page.mouse.move(point.x, point.y);
  await expect(hostView(page)).not.toHaveAttribute("data-hovered", "");
  return (await hostView(page).getAttribute("data-hovered")) === entityKey(e);
}

/** The scene view's highlights of `style`. */
export const highlightedInScene = (page: Page, style: "hover" | "accent" | "peer") => hostView(page).evaluate((el, s) => (el as unknown as Hook).cadViewer.highlighted(s), style);

/** A model's source, read from the tab's repo by its URL: in a scene, the open document is the scene. */
export async function sourceOf(page: Page, model: string): Promise<string> {
  return page.evaluate(async (url) => {
    const repo = (window as unknown as { repo: { find(u: string): Promise<{ doc(): { content: string } }> } }).repo;
    return String((await repo.find(url)).doc().content);
  }, model);
}

/** A model's annotations, read from the tab's repo by its URL. */
export async function annotationsOf(page: Page, model: string): Promise<{ id: string; doc: string }[]> {
  return page.evaluate(async (url) => {
    const repo = (window as unknown as { repo: { find(u: string): Promise<{ doc(): { cad?: { annotations?: unknown[] } } }> } }).repo;
    return JSON.parse(JSON.stringify((await repo.find(url)).doc().cad?.annotations ?? []));
  }, model);
}

/** The scene object's built GLB's bounds, as its render doc keeps them, once it has some. */
export async function builtBounds(page: Page, scene: string): Promise<{ min: number[]; max: number[] } | undefined> {
  return page.evaluate(async (url) => {
    const repo = (window as unknown as { repo: { find(u: string): Promise<{ doc(): Record<string, unknown> }> } }).repo;
    const o = Object.values(((await repo.find(url)).doc()["objects"] ?? {}) as Record<string, { renderUrl?: string }>)[0];
    const render = o?.renderUrl ? (await repo.find(o.renderUrl)).doc() : undefined;
    const bounds = (render?.["result"] as { bounds?: unknown } | null)?.bounds;
    return bounds ? JSON.parse(JSON.stringify(bounds)) : undefined;
  }, scene);
}

/** The scene object's built GLB's JSON chunk, read from its render doc's GLB file, once it has one. */
export async function builtGlb(page: Page, scene: string): Promise<{ layers: { id: string; name: string }[]; images: { mimeType: string }[]; materials: { extras?: object }[]; meshes: { name: string; primitives: { attributes: { POSITION: number }; material: number }[] }[]; accessors: { min?: number[]; max?: number[] }[] } | undefined> {
  return page.evaluate(async (url) => {
    const repo = (window as unknown as { repo: { find(u: string): Promise<{ doc(): Record<string, unknown> }> } }).repo;
    const o = Object.values(((await repo.find(url)).doc()["objects"] ?? {}) as Record<string, { renderUrl?: string }>)[0];
    const render = o?.renderUrl ? (await repo.find(o.renderUrl)).doc() : undefined;
    const glbUrl = (render?.["result"] as { glbUrl?: string } | null)?.glbUrl;
    if (!glbUrl) return undefined;
    const bytes = (await repo.find(glbUrl)).doc()["content"] as Uint8Array;
    // GLB: a 12-byte header, then the JSON chunk's length, its type, and the JSON.
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true))));
    return { layers: json.scenes[0].extras?.layers ?? [], images: json.images ?? [], materials: json.materials ?? [], meshes: json.meshes, accessors: json.accessors };
  }, scene);
}

/** Selects an object of the scene by its row in the Inspector's tree, opening the Inspector first if it is closed. */
export async function selectInScene(page: Page, name: string): Promise<void> {
  // WebKit doesn't size the scene's grid column again when an edge that was empty (display: none by the
  // stage's :has() rule) fills, e.g. with the drawer's rail: it keeps 0 px until the page is laid out
  // anew. A resize of a pixel and back does that.
  const size = page.viewportSize();
  if (size) {
    await page.setViewportSize({ width: size.width + 1, height: size.height });
    await page.setViewportSize(size);
  }
  const row = page.locator(".scene-tool .stage-drawer").getByText(name, { exact: true }).first();
  if (!(await row.isVisible())) await page.locator('.scene-tool button[aria-label="Inspector"]').click();
  await row.click();
}
