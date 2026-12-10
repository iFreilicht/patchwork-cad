/**
 * The view's wheel and pinch (research/07, "Viewport input"): over the 3D view's canvas, and over
 * what is drawn on it, zooming the camera, and never the page. Chrome and Firefox send a pinch on a
 * touchpad as a wheel event with `ctrlKey`, which zooms the page unless an event handler prevents
 * it; a headless browser doesn't zoom, so these tests assert its cause: whether the event is
 * `defaultPrevented` when it is done, and when it reaches the document. A document with its own
 * wheel handling, e.g. tldraw edited in place or in an annotation, takes the wheel as before.
 */
import type { Locator, Page } from "@playwright/test";
import { join } from "node:path";
import { CAD_MODULES, createModel, dialog, docUrl, editorView, hideSidebars, openWithTool, setModelSource, timelineEntry } from "../cad.ts";
import { sidebarDocuments, type Repo } from "../documents.ts";
import { expect, test } from "../fixtures.ts";
import { HARNESS_DIR } from "../stack.ts";
import { bootToFrame, createViaMenu, hideContextSidebar } from "../ui.ts";

// With the CAD canvas view of tldraw (research/22-document-canvases/tldraw-view), which the editor uses for tldraw drawings.
test.use({ siteModules: { ...CAD_MODULES, "tldraw-view": join(HARNESS_DIR, "..", "..", "research", "22-document-canvases", "tldraw-view") } });

/** A plate with a sketch that has curves, points, glyphs and dimensions. */
const PLATE = `import { sketch, plane, drawing, line, circle, fix, horizontal, vertical, distance, diameter, midpoint, extrude } from "@patchwork-cad/features";
export default function main() {
  const sketch1 = sketch({
    plane: plane("XY"),
    profile: drawing({
      points: { o: [0, 0], a: [40, 0], b: [40, 24], c: [0, 24], m: [20, 12] },
      curves: { front: line("o", "a"), right: line("a", "b"), back: line("b", "c"), left: line("c", "o"), diagonal: line("o", "b", { construction: true }), hole: circle("m", 4) },
      constraints: [fix("o"), horizontal("front"), horizontal("back"), vertical("left"), vertical("right"), distance("o", "a", 40, { at: [20, -6] }), midpoint("m", "diagonal"), diameter("hole", 8), distance("o", "b")],
    }),
  });
  const plate = extrude({ sketch: sketch1, regions: sketch1.bounded("front", "right", "back", "left"), distance: 5 });
  return { plate };
}
`;

const viewer = (page: Page) => page.locator(".cad-model__viewer").first();
const distance = (view: Locator) => view.evaluate((el) => (el as unknown as { cadViewer: { lens(): { distance: number } } }).cadViewer.lens().distance);

/** The middle of an element on the screen. */
async function centreOf(target: Locator): Promise<{ x: number; y: number }> {
  const box = await target.first().boundingBox();
  if (!box) throw new Error("the element isn't on the screen");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

interface Wheeled {
  /** The element the browser hit at the point. */
  hit: string;
  /** Whether it is in `over`, an element or what is drawn there. */
  inside: boolean;
  /** Whether the event was `defaultPrevented` when its dispatch was done, which is what keeps the page from zooming. */
  prevented: boolean;
  /** Whether each wheel event that reached the document did so `defaultPrevented`, in the bubble phase, where a page's own handling comes last. */
  reached: boolean[];
  /** How much the camera's distance changed, 1 for none. */
  ratio: number;
}

/**
 * A wheel event as the browser hits it at `at`: a pinch, which touchpads send as a wheel event with
 * `ctrlKey` while no key is down, or the plain wheel.
 */
async function wheelAt(page: Page, at: { x: number; y: number }, over: string, deltaY: number, ctrlKey: boolean, view = viewer(page)): Promise<Wheeled> {
  const before = await distance(view);
  const result = await page.evaluate(
    ({ x, y, over, deltaY, ctrlKey }) => {
      const hit = document.elementFromPoint(x, y)!;
      const reached: boolean[] = [];
      const reaches = (e: Event) => void reached.push(e.defaultPrevented);
      document.addEventListener("wheel", reaches);
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, deltaY, ctrlKey, view: window });
      hit.dispatchEvent(event);
      document.removeEventListener("wheel", reaches);
      return { hit: `${hit.tagName.toLowerCase()}${hit.className && typeof hit.className === "string" ? "." + hit.className.split(" ").join(".") : ""}`, inside: !!hit.closest(over), prevented: event.defaultPrevented, reached };
    },
    { ...at, over, deltaY, ctrlKey },
  );
  return { ...result, ratio: (await distance(view)) / before };
}

/** A point on the canvas that nothing is drawn over. */
async function bare(page: Page, view = viewer(page)): Promise<{ x: number; y: number }> {
  const box = (await view.locator("canvas").boundingBox())!;
  const at = await page.evaluate(
    ({ x, y, width, height }) => {
      for (const fy of [0.5, 0.35, 0.65, 0.2, 0.8])
        for (const fx of [0.5, 0.35, 0.65, 0.2, 0.8]) {
          const at = { x: x + width * fx, y: y + height * fy };
          if (document.elementFromPoint(at.x, at.y)?.tagName === "CANVAS") return at;
        }
      return undefined;
    },
    box,
  );
  if (!at) throw new Error("nothing of the canvas is bare");
  return at;
}

/** A pinch (a plain wheel step of the same size) over each thing zooms the camera as over the bare canvas, and the page isn't zoomed. */
async function zoomsLikeTheCanvas(page: Page, things: Record<string, { at: Locator; over: string }>, view = viewer(page)) {
  for (const ctrlKey of [true, false]) {
    const deltaY = ctrlKey ? -10 : -100;
    const canvas = await wheelAt(page, await bare(page, view), "canvas", deltaY, ctrlKey, view);
    expect(canvas.inside).toBe(true);
    expect(canvas.ratio).toBeLessThan(1);
    expect(canvas.prevented).toBe(true);
    await wheelAt(page, await bare(page, view), "canvas", -deltaY, ctrlKey, view);
    for (const [name, { at, over }] of Object.entries(things)) {
      const wheeled = await wheelAt(page, await centreOf(at), over, deltaY, ctrlKey, view);
      const how = `${ctrlKey ? "pinch" : "wheel"} over ${name} (hit ${wheeled.hit})`;
      expect(wheeled.inside, how).toBe(true);
      expect(wheeled.prevented, how).toBe(true);
      expect(wheeled.reached.length, how).toBeGreaterThan(0);
      expect(wheeled.reached.every(Boolean), how).toBe(true);
      expect(wheeled.ratio, how).toBeCloseTo(canvas.ratio, 6);
      // So that what is drawn stays where it was, for what comes next.
      await wheelAt(page, await bare(page, view), "canvas", -deltaY, ctrlKey, view);
    }
  }
}

/** Records every wheel event on the page, to read after the browser has done with them. */
async function recordWheels(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { wheels: WheelEvent[] };
    w.wheels = [];
    window.addEventListener("wheel", (e) => w.wheels.push(e), true);
  });
}
const wheels = (page: Page) =>
  page.evaluate(() => (window as unknown as { wheels: WheelEvent[] }).wheels.map((e) => ({ trusted: e.isTrusted, ctrl: e.ctrlKey, prevented: e.defaultPrevented, target: (e.target as Element).tagName.toLowerCase() })));

test("a pinch over a sketch's dimensions, curves, points and glyphs, and over the ViewCube, zooms the camera and not the page", async ({ page }) => {
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, PLATE, "replace");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await timelineEntry(page, "sketch1").click();
  await dialog(page).getByRole("button", { name: "Edit Sketch" }).click();
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch1");
  await expect(viewer(page)).toHaveAttribute("data-turning", "false");
  const sketch = page.locator(".cad-sketch");
  await expect(sketch.locator(".cad-sketch__glyph")).toHaveCount(6);

  await zoomsLikeTheCanvas(page, {
    "a dimension's label": { at: sketch.locator('[data-item="constraint:5"] .cad-sketch__label'), over: ".cad-sketch" },
    "a curve": { at: sketch.locator('[data-item="curve:back"] .cad-sketch__hit'), over: ".cad-sketch" },
    "a point": { at: sketch.locator('[data-item="point:b"] .cad-sketch__point-dot'), over: ".cad-sketch" },
    "a constraint's glyph": { at: sketch.locator(".cad-sketch__glyph").first(), over: ".cad-sketch" },
    "the ViewCube": { at: page.locator(".cad-viewcube__cube"), over: ".cad-viewcube" },
    "a ViewCube button": { at: page.getByRole("button", { name: "Home view" }), over: ".cad-viewcube" },
  });

  // The browser's own events, with Control held as it is for a mouse: the same, over the ViewCube, which Control doesn't let the pointer through.
  await recordWheels(page);
  const cube = await centreOf(page.locator(".cad-viewcube__cube"));
  const before = await distance(viewer(page));
  await page.mouse.move(cube.x, cube.y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect.poll(() => wheels(page).then((w) => w.length)).toBeGreaterThan(0);
  const seen = await wheels(page);
  expect(seen.filter((w) => w.trusted)).toEqual([{ trusted: true, ctrl: true, prevented: true, target: expect.any(String) as unknown as string }]);
  // The event that was sent to the canvas in its place.
  expect(seen.filter((w) => !w.trusted)).toEqual([{ trusted: false, ctrl: true, prevented: true, target: "canvas" }]);
  expect(await distance(viewer(page))).toBeLessThan(before);
});

test("Safari's gesture events over the view are prevented, and the spread of the fingers zooms the camera", async ({ page }) => {
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, PLATE, "replace");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await hideSidebars(page);
  // Playwright's WebKit has no gesture events: `GestureEvent` is a stub whose instances aren't events, and `createEvent` refuses it. A plain event with the names and fields of Safari's is what the page's listeners see.
  const gesture = (at: { x: number; y: number }, type: string, scale: number) =>
    page.evaluate(
      ({ x, y, type, scale }) => {
        const hit = document.elementFromPoint(x, y)!;
        const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale, clientX: x, clientY: y });
        hit.dispatchEvent(event);
        return event.defaultPrevented;
      },
      { ...at, type, scale },
    );
  for (const where of [await bare(page), await centreOf(page.locator(".cad-viewcube__cube"))]) {
    const before = await distance(viewer(page));
    expect(await gesture(where, "gesturestart", 1)).toBe(true);
    expect(await gesture(where, "gesturechange", 1.25)).toBe(true);
    expect(await gesture(where, "gesturechange", 1.5)).toBe(true);
    expect(await gesture(where, "gestureend", 1.5)).toBe(true);
    // The spread of the fingers is the zoom: a pinch out of 1.5 times brings the camera in to 1 / 1.5 of its distance.
    expect((await distance(viewer(page))) / before).toBeCloseTo(1 / 1.5, 6);
    // Out again.
    await gesture(where, "gesturestart", 1);
    await gesture(where, "gesturechange", 1 / 1.5);
    await gesture(where, "gestureend", 1 / 1.5);
    expect((await distance(viewer(page))) / before).toBeCloseTo(1, 6);
  }

  // A pinch that comes as wheel events too zooms by them alone, and so does one by fingers on the screen, which OrbitControls follows.
  const where = await bare(page);
  const before = await distance(viewer(page));
  await gesture(where, "gesturestart", 1);
  await wheelAt(page, where, "canvas", -10, true);
  const wheeled = (await distance(viewer(page))) / before;
  expect(wheeled).toBeLessThan(1);
  await gesture(where, "gesturechange", 2);
  await gesture(where, "gestureend", 2);
  expect((await distance(viewer(page))) / before).toBeCloseTo(wheeled, 9);
  const touch = (type: string) => page.evaluate((type) => document.querySelector(".cad-editor__stage")!.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch", pointerId: 7 })), type);
  await touch("pointerdown");
  await gesture(where, "gesturestart", 1);
  await gesture(where, "gesturechange", 2);
  await gesture(where, "gestureend", 2);
  expect((await distance(viewer(page))) / before).toBeCloseTo(wheeled, 9);
  await touch("pointerup");
  await gesture(where, "gesturestart", 1);
  await gesture(where, "gesturechange", 2);
  await gesture(where, "gestureend", 2);
  expect((await distance(viewer(page))) / before).toBeCloseTo(wheeled / 2, 9);
});

const NOTES = [
  ["notes.txt", "Anodize black"],
  ["todo.txt", "Deburr"],
  ["more.txt", "More"],
] as const;

test("a pinch over annotations zooms the camera, in the editor and in the viewer; a document in one takes the wheel", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await hideContextSidebar(page);
  await setModelSource(page, PLATE, "replace");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  const docs = await sidebarDocuments(page, {
    ...Object.fromEntries(NOTES.map(([file, text]) => [file, { file, mimeType: "text/plain", text }])),
    Bracket: { data: { "@patchwork": { type: "cad-model" }, title: "Bracket", content: PLATE, mimeType: "application/javascript", cad: {} } },
  });
  // On the model as a whole: its pin is at the bottom left of the view; another model is shown in its own viewer.
  await page.evaluate(
    async ({ url, urls }) => {
      const handle = await (window as unknown as { repo: Repo }).repo.find(url);
      handle.change((d) => {
        const doc = d as { cad?: { annotations?: unknown[] } };
        doc.cad ??= {};
        doc.cad.annotations = urls.map((u, i) => ({ id: `note${i}`, doc: u, ...(i === urls.length - 1 ? { tool: "cad-model-viewer" } : {}) }));
      });
    },
    { url: docUrl(page), urls: Object.values(docs) },
  );
  const pin = page.locator(".cad-model__pin--model");
  await expect(pin).toBeVisible({ timeout: 30_000 });

  await zoomsLikeTheCanvas(page, { "the model's pin": { at: pin, over: ".cad-model__pin" } });

  // Open, the annotations in the dialog: over what is not a document, the view zooms; over a document, as over any, it takes the wheel.
  await pin.click();
  const list = page.getByRole("dialog", { name: "Annotations on the model" });
  await expect(list.locator(".embed-frame")).toHaveCount(4, { timeout: 30_000 });
  await zoomsLikeTheCanvas(page, { "the dialog's title": { at: list.locator("header strong"), over: ".cad-editor__pin-dialog" } });
  // A pinch over a document that doesn't take it isn't sent to the camera, and doesn't zoom the page either.
  const pinched = await wheelAt(page, await centreOf(list.locator(".embed-frame .content").first()), ".embed-frame", -10, true);
  expect(pinched.inside).toBe(true);
  expect(pinched.ratio).toBeCloseTo(1, 9);
  expect(pinched.prevented).toBe(true);

  // The other model's viewer is a view of its own, and a pinch over what is drawn on it zooms that one.
  const nested = list.locator(".cad-model--viewer");
  await expect(nested).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
  await nested.scrollIntoViewIfNeeded();
  const outer = await distance(viewer(page));
  await zoomsLikeTheCanvas(page, { "the nested viewer's ViewCube": { at: nested.getByRole("button", { name: "ViewCube" }), over: ".cad-viewcube" } }, nested.locator(".cad-model__viewer"));
  expect(await distance(viewer(page))).toBeCloseTo(outer, 6);
  await page.keyboard.press("Escape");

  // The viewer tool has the same view with the same overlays.
  await openWithTool(page, "cad-model-viewer");
  await expect(page.locator(".cad-model--viewer")).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
  await expect(page.locator(".cad-model--viewer .cad-model__pin--model")).toBeVisible({ timeout: 30_000 });
  await zoomsLikeTheCanvas(page, {
    "the model's pin": { at: page.locator(".cad-model--viewer .cad-model__pin--model"), over: ".cad-model__pin" },
    "the ViewCube's toggle": { at: page.locator(".cad-model--viewer").getByRole("button", { name: "ViewCube" }), over: ".cad-viewcube" },
  });
});

test("what scrolls itself or is typed in over the view keeps the wheel, but not the pinch; outside the view the page keeps both", async ({ page }) => {
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, PLATE, "replace");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  // The sketch's dialog lists its points and dimensions, and scrolls when the view is low.
  await timelineEntry(page, "sketch1").click();
  const open = dialog(page);
  await expect(open.getByRole("textbox").first()).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 480 });
  await expect.poll(() => open.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(20);
  const field = open.getByRole("textbox").first();
  await field.scrollIntoViewIfNeeded();
  const label = open.locator("label, span").first();

  const canvas = await wheelAt(page, await bare(page), "canvas", -100, false);
  await wheelAt(page, await bare(page), "canvas", 100, false);
  // The wheel over the field, or the dialog's text, is theirs, and moves nothing in the view: the dialog scrolls.
  const scrollTop = () => open.evaluate((el) => el.scrollTop);
  const top = await scrollTop();
  for (const [name, at] of [["a field", await centreOf(field)], ["a label", await centreOf(label)]] as const) {
    const wheeled = await wheelAt(page, at, ".cad-editor__dialog", 100, false);
    expect(wheeled.inside, name).toBe(true);
    expect(wheeled.ratio, name).toBeCloseTo(1, 9);
    expect(wheeled.reached.some((prevented) => !prevented), name).toBe(true);
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, 40);
  }
  await expect.poll(scrollTop).toBeGreaterThan(top);
  // Outside the view, the timeline and the toolbar, the page keeps the pinch.
  for (const [name, outside] of [["the timeline", page.locator(".cad-editor__timeline")], ["the toolbar", page.locator(".cad-editor__toolbar")]] as const) {
    const pinch = await wheelAt(page, await centreOf(outside), "body", -10, true);
    expect(pinch.prevented, name).toBe(false);
    expect(pinch.reached, name).toEqual([false]);
    expect(pinch.ratio, name).toBeCloseTo(1, 9);
  }
  // The pinch is the view's, there too: the page isn't zoomed.
  await field.scrollIntoViewIfNeeded();
  const pinched = await wheelAt(page, await centreOf(field), ".cad-editor__dialog", -10, true);
  expect(pinched.inside, pinched.hit).toBe(true);
  expect(pinched.prevented).toBe(true);
  expect(pinched.reached.every(Boolean)).toBe(true);
  expect(pinched.ratio).toBeLessThan(1);
  expect(canvas.ratio).toBeLessThan(1);
});

test.describe("a drawing in tldraw", () => {
  // tldraw loads its fonts and icons from its CDN, which the egress proxy refuses. Firefox logs a font that failed as an object ("JSHandle@object"), which only the logging location, tldraw's font loader, tells.
  test.use({ pageErrorsAllowed: ["cdn.tldraw.com", "A network error occurred.", "Failed to load", "font", "/packages/tldraw5/dist/"], egressAllowed: true });
  test.setTimeout(240_000);

  /** tldraw's own zoom and pan of its drawing: its layer's transform. */
  const tldrawCamera = (canvas: Locator) => canvas.locator(".tl-html-layer").evaluate((el) => getComputedStyle(el).transform);

  test("takes the wheel and the pinch itself, in an annotation and edited in place", async ({ users }) => {
    const [a] = await users(1);
    if (!a) throw new Error("users(1) returned no user");
    const { page } = a;
    await bootToFrame(page);
    await createViaMenu(page, "tldraw");
    await page.locator(".tl-canvas").waitFor({ timeout: 60_000 });
    const drawing = docUrl(page);
    await createModel(page);
    await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
    await hideSidebars(page);
    await setModelSource(page, PLATE, "replace");
    await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
    await page.evaluate(
      async ({ url, drawing }) => {
        const handle = await (window as unknown as { repo: Repo }).repo.find(url);
        handle.change((d) => {
          const doc = d as { cad?: { annotations?: unknown[]; canvases?: unknown[] } };
          doc.cad ??= {};
          doc.cad.annotations = [{ id: "note", doc: drawing }];
          doc.cad.canvases = [{ id: "t", name: "sketch", image: drawing, tool: "tldraw5", angle: 0, opacity: 1, through: false, bare: true, plane: { origin: [0, 20, 0], normal: [0, -1, 0], xDir: [1, 0, 0] }, center: [10, 2.5], width: 44 }];
        });
      },
      { url: docUrl(page), drawing },
    );

    /** A pinch and a plain wheel over tldraw's canvas, which zoom and pan the drawing, as they do in tldraw itself, and leave the camera. */
    const tldrawTakes = async (canvas: Locator) => {
      await canvas.waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1_500);
      await recordWheels(page);
      const at = await centreOf(canvas);
      const camera = await distance(viewer(page));
      await page.mouse.move(at.x, at.y);
      for (const [ctrl, deltaY] of [[true, -100], [false, 100]] as const) {
        const before = await tldrawCamera(canvas);
        if (ctrl) await page.keyboard.down("Control");
        await page.mouse.wheel(0, deltaY);
        if (ctrl) await page.keyboard.up("Control");
        await expect.poll(() => tldrawCamera(canvas), { message: ctrl ? "tldraw zooms by a pinch" : "tldraw pans by the wheel" }).not.toBe(before);
      }
      // Only the browser's own events, and tldraw took them; none was made to forward them.
      const seen = await wheels(page);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((w) => w.trusted && w.prevented)).toBe(true);
      expect(await distance(viewer(page))).toBeCloseTo(camera, 6);
    };

    // In an annotation, in the dialog of the model's pin.
    await page.locator(".cad-model__pin--model").click();
    const list = page.getByRole("dialog", { name: "Annotations on the model" });
    await tldrawTakes(list.locator(".tl-canvas"));
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);

    // Edited in place.
    await page.getByRole("list", { name: "Canvases", exact: true }).locator(".cad-editor__browser-name").first().click();
    await page.getByRole("button", { name: "Edit in place", exact: true }).click();
    const overlay = page.locator(".cad-model__document-edit");
    await tldrawTakes(overlay.locator(".tl-canvas"));
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(overlay).toHaveCount(0);
  });
});
