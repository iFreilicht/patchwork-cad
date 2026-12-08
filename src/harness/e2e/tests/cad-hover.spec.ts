/**
 * Hover highlighting (research/12): the 3D view always hovers faces and edges; in the editor, a click
 * selects one, whose reference the status bar shows to copy; hovering a feature in the timeline or
 * the code highlights what it made, on its own result past the marker; and hovering a face marks the
 * features that made it.
 */
import type { Page } from "@playwright/test";
import { CAD_MODULES, clickHome, createModel, docUrl, editorView, entities, exampleSource, hideSidebars, openCode, openWithTool, setModelSource, timelineEntry, type Entity, type EntityKind } from "../cad.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame } from "../ui.ts";

test.use({ siteModules: CAD_MODULES });

const shots = process.env["CAD_SHOTS"];

const viewer = (page: Page) => page.locator(".cad-model__viewer").first();
const marker = (page: Page) => page.getByRole("slider", { name: "Timeline marker" });
const reference = (page: Page) => page.locator(".cad-model__reference code");

interface Hook {
  cadViewer: {
    screenPoint(e: Entity): { x: number; y: number } | undefined;
    highlighted(style: "hover" | "accent"): Entity[];
  };
}

/** The hover-style highlights of `kind`, e.g. the faces of a feature hovered in the timeline. */
const hoverHighlight = (page: Page, kind: EntityKind) => viewer(page).evaluate((el, k) => (el as unknown as Hook).cadViewer.highlighted("hover").filter((e) => e.kind === k), kind);
const count = async (page: Page, kind: EntityKind) => (await hoverHighlight(page, kind)).length;
/** The bodies of the highlighted faces, each once. */
const hoveredBodies = async (page: Page) => [...new Set((await hoverHighlight(page, "face")).map((e) => e.body))];

/** Moves the mouse onto `e` and waits until the view hovers it; false if another entity is hovered there. */
async function hover(page: Page, e: Entity): Promise<boolean> {
  const point = await viewer(page).evaluate((el, x) => (el as unknown as Hook).cadViewer.screenPoint(x), e);
  if (!point) return false;
  await page.mouse.move(point.x, point.y);
  // A face's point may be close enough to an edge that the edge is hovered instead.
  await expect(viewer(page)).not.toHaveAttribute("data-hovered", "");
  return (await viewer(page).getAttribute("data-hovered")) === `${e.body}:${e.kind}:${e.index}`;
}

/** Hovers the visible entities of `kind` until the status bar names one starting with `name`; the mouse stays on it. */
async function hoverNamed(page: Page, kind: EntityKind, name: string): Promise<Entity> {
  const seen: string[] = [];
  for (const e of await entities(page, kind)) {
    if (!(await hover(page, e))) continue;
    await expect(reference(page)).toHaveCount(1);
    const shown = (await reference(page).textContent()) ?? "";
    if (shown.startsWith(name)) return e;
    seen.push(shown);
  }
  throw new Error(`no visible ${kind} named ${name}…; hovered ${seen.join(", ")}`);
}

async function openM1(page: Page): Promise<void> {
  await bootToFrame(page);
  await createModel(page);
  await hideSidebars(page);
  await setModelSource(page, exampleSource("m1"));
  await expect(timelineEntry(page, "extrude2")).toHaveAttribute("data-status", "ok", { timeout: 120_000 });
  await expect(editorView(page)).toHaveAttribute("data-state", "ready");
}

test("the 3D view hovers and selects faces, names them, and marks the features that made them", async ({ users, browserName }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await openM1(page);
  await openCode(page);

  // The front face right of the notch: extrude1 made it, and notch split it.
  const size = await viewer(page).boundingBox();
  const face = await hoverNamed(page, "face", "extrude1.side.front.beside(extrude1.side.right)");
  expect(await hoverHighlight(page, "face")).toEqual([face]);
  // A long name doesn't grow the status bar, which would move the view under the pointer.
  expect(await viewer(page).boundingBox()).toEqual(size);
  await expect(timelineEntry(page, "extrude1")).toHaveAttribute("data-cross-hover", "true");
  await expect(timelineEntry(page, "notch")).toHaveAttribute("data-cross-hover", "true");
  await expect(timelineEntry(page, "fillet1")).not.toHaveAttribute("data-cross-hover", "true");
  await expect(page.locator(".cad-model__code .cad-model__cross-hover")).toHaveCount(2);
  if (shots) await page.screenshot({ path: `${shots}/hover-1-face.png` });

  // Leaving the view clears it all.
  await page.mouse.move(0, 0);
  await expect(viewer(page)).toHaveAttribute("data-hovered", "");
  await expect(reference(page)).toHaveCount(0);
  await expect(page.locator('.cad-editor__entry[data-cross-hover="true"]')).toHaveCount(0);

  // A click selects it: its name stays, to be copied from the status bar.
  expect(await hover(page, face)).toBe(true);
  await page.mouse.down();
  await page.mouse.up();
  await expect(viewer(page)).toHaveAttribute("data-selected", `${face.body}:face:${face.index}`);
  await page.mouse.move(0, 0);
  await expect(reference(page)).toContainText("extrude1.side.front.beside(extrude1.side.right)");
  expect(await viewer(page).boundingBox()).toEqual(size);
  if (shots) await page.screenshot({ path: `${shots}/hover-2-selected.png` });
  // Only Chromium lets a page read the clipboard back.
  if (browserName === "chromium") {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copy" }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await reference(page).textContent());
  }

  // A click elsewhere in the view clears the selection.
  const box = (await viewer(page).boundingBox())!;
  await page.mouse.click(box.x + 10, box.y + box.height - 10);
  await expect(viewer(page)).toHaveAttribute("data-selected", "");
  await page.mouse.move(0, 0);
  await expect(reference(page)).toHaveCount(0);
});

test("hovering a feature in the timeline or code highlights what it made, also past the marker", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await openM1(page);

  // An extrusion shows the volume it removed or added, as a ghost, not the faces it split (schema `hover: "difference"`).
  await timelineEntry(page, "notch").hover();
  await expect.poll(() => hoveredBodies(page)).toEqual(["notch:changed:0"]);
  await expect.poll(() => count(page, "edge")).toBeGreaterThan(0);
  // A fillet shows its faces (`hover: "faces"`).
  if (shots) await page.screenshot({ path: `${shots}/hover-3-feature.png` });
  await timelineEntry(page, "fillet1").hover();
  await expect.poll(() => count(page, "face")).toBe(1);

  await page.mouse.move(0, 0);
  await expect.poll(() => count(page, "face")).toBe(0);

  await openCode(page);
  await page.locator(".cad-model__code .cm-line", { hasText: "const fillet1" }).hover({ position: { x: 30, y: 5 } });
  await expect.poll(() => count(page, "face")).toBe(1);
  await expect(timelineEntry(page, "fillet1")).toHaveAttribute("data-cross-hover", "true");
  await page.mouse.move(0, 0);
  await expect.poll(() => count(page, "face")).toBe(0);

  // So does the cursor, while the code pane has focus; of the pointer and the cursor, the one that moved last wins.
  await page.locator(".cad-model__code .cm-line", { hasText: "const fillet1" }).click({ position: { x: 30, y: 5 } });
  await expect.poll(() => count(page, "face")).toBe(1);
  await expect(timelineEntry(page, "fillet1")).toHaveAttribute("data-cross-hover", "true");
  // The pointer stays parked on fillet1's line.
  await page.keyboard.press("ArrowUp");
  await expect(timelineEntry(page, "notch")).toHaveAttribute("data-cross-hover", "true");
  await expect(timelineEntry(page, "fillet1")).not.toHaveAttribute("data-cross-hover", "true");
  await expect.poll(() => hoveredBodies(page)).toEqual(["notch:changed:0"]);
  await page.locator(".cad-model__code .cm-line", { hasText: "const chamfer1" }).hover({ position: { x: 30, y: 5 } });
  await expect(timelineEntry(page, "chamfer1")).toHaveAttribute("data-cross-hover", "true");
  await expect(timelineEntry(page, "notch")).not.toHaveAttribute("data-cross-hover", "true");
  // Leaving the code falls back to the cursor, and losing focus clears it.
  await page.mouse.move(0, 0);
  await expect(timelineEntry(page, "notch")).toHaveAttribute("data-cross-hover", "true");
  await page.locator(".cad-model__code .cm-content").blur();
  await expect.poll(() => count(page, "face")).toBe(0);
  await expect(page.locator('.cad-editor__entry[data-cross-hover="true"]')).toHaveCount(0);

  // Rolled back before the notch, its ghost is the same: the volume doesn't depend on what the view shows.
  await marker(page).focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowLeft");
  await expect(editorView(page)).toHaveAttribute("data-marker", "3");
  await expect(editorView(page)).toHaveAttribute("data-rolled-back", "true");
  await timelineEntry(page, "notch").hover();
  await expect.poll(() => hoveredBodies(page)).toEqual(["notch:changed:0"]);
  if (shots) await page.screenshot({ path: `${shots}/hover-4-past-marker.png` });
  // extrude1 makes a new body: all of it, the block before the notch.
  await timelineEntry(page, "extrude1").hover();
  await expect.poll(async () => (await hoverHighlight(page, "face")).map((e) => e.body)).toEqual(Array(6).fill("extrude1:changed:0"));
});

/** Two plates adopted with one body(), and a feature after them (research/11). */
const adopted = `import { body, sketch, plane, rect, extrude } from "@patchwork-cad/features";
import { drawRoundedRectangle } from "replicad";

const plate = (x) => drawRoundedRectangle(40, 40, 4).sketchOnPlane().extrude(10).translate(x, 0, 0);

export default function main() {
  const { left, right } = body(() => ({ left: plate(-30), right: plate(30) }));
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [-5, -5], to: [5, 5] }) });
  const extrude1 = extrude({ sketch: sketch1, distance: 20 });
  return { left, right, extrude1 };
}
`;

test("a body() entry highlights all its bodies, and opening code highlights at its cursor", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await bootToFrame(page);
  await createModel(page);
  await hideSidebars(page);
  await setModelSource(page, adopted);
  await expect(timelineEntry(page, "extrude1")).toHaveAttribute("data-status", "ok", { timeout: 120_000 });
  await expect(editorView(page)).toHaveAttribute("data-state", "ready");
  const faces = await entities(page, "face");
  const of = (body: string) => faces.filter((e) => e.body === body).length;
  const bodies = async () => (await hoverHighlight(page, "face")).map((e) => e.body).sort();
  const expected = [...Array(of("left")).fill("left"), ...Array(of("right")).fill("right")];

  // Its faces are owned by each body's own name, not the entry's.
  await timelineEntry(page, "left").hover();
  await expect.poll(bodies).toEqual(expected);
  // And a face of the second body marks the entry.
  for (const e of faces.filter((f) => f.body === "right")) if (await hover(page, e)) break;
  await expect(timelineEntry(page, "left")).toHaveAttribute("data-cross-hover", "true");
  // Past the marker, both bodies are fetched by name.
  await marker(page).focus();
  await page.keyboard.press("Home");
  await expect(editorView(page)).toHaveAttribute("data-marker", "0");
  await timelineEntry(page, "left").hover();
  await expect.poll(bodies).toEqual(expected);
  await page.keyboard.press("End");
  // Past the return, after the three entries.
  await expect(editorView(page)).toHaveAttribute("data-marker", "4");

  // "Edit code" in a body() entry's context menu opens its code with the cursor at its start: once
  // the pointer leaves the timeline, the cursor highlights it, and moving the cursor moves the highlight.
  await timelineEntry(page, "left").click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Edit code" }).click();
  await expect(page.locator(".cad-model__code .cm-content")).toBeFocused();
  await page.mouse.move(0, 0);
  await expect.poll(bodies).toEqual(expected);
  await page.keyboard.press("ArrowDown");
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-cross-hover", "true");
  await expect.poll(bodies).toEqual([]);
  await page.keyboard.press("ArrowDown");
  // An extrusion: its volume, the new body.
  await expect.poll(async () => [...new Set(await bodies())]).toEqual(["extrude1:changed:0"]);

  // Again, from elsewhere in the code.
  await timelineEntry(page, "left").click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Edit code" }).click();
  await page.mouse.move(0, 0);
  await expect.poll(bodies).toEqual(expected);
});

// An edge's reach was a share of the model's size, so a chamfer narrower than twice that hovered
// only its edges, however close the camera came.
test("close up, a face narrower than an edge's reach at the home view hovers", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await bootToFrame(page);
  await createModel(page);
  await hideSidebars(page);
  // Home looks at the chamfer from 12 mm across.
  const home = { direction: [0, -1, 1].map((x) => x / Math.SQRT2), target: [0, -4.5, 9.5], extent: [12, 12], projection: "perspective" };
  await page.evaluate(
    async ([url, camera]) => {
      const repo = (window as unknown as { repo: { find(u: string): Promise<{ change(fn: (d: { cad?: { home?: unknown } }) => void): void }> } }).repo;
      (await repo.find(url as string)).change((d) => {
        d.cad ??= {};
        d.cad.home = camera;
      });
    },
    [docUrl(page), home] as const,
  );
  // A 1 mm chamfer, and blocks far apart, so that the model is large.
  await setModelSource(
    page,
    `import { sketch, plane, rect, extrude, chamfer, edge } from "@patchwork-cad/features";

export default function main() {
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [-5, -5], to: [5, 5] }) });
  const block = extrude({ sketch: sketch1, distance: 10 });
  const chamfer1 = chamfer({ body: block, edges: [edge(block.end, block.side.front)], distance: 1 });
  const sketch2 = sketch({ plane: plane("XY"), profile: rect({ from: [-205, -5], to: [-195, 5] }) });
  const left = extrude({ sketch: sketch2, distance: 10 });
  const sketch3 = sketch({ plane: plane("XY"), profile: rect({ from: [195, -5], to: [205, 5] }) });
  const right = extrude({ sketch: sketch3, distance: 10 });
  return { chamfer1, left, right };
}
`,
  );
  await expect(timelineEntry(page, "chamfer1")).toHaveAttribute("data-status", "ok", { timeout: 120_000 });
  await expect(editorView(page)).toHaveAttribute("data-state", "ready");
  await clickHome(page);
  await hoverNamed(page, "face", "chamfer1.face(edge(block.end, block.side.front))");
});

test("the viewer tool hovers faces and edges but doesn't name them", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await openM1(page);
  await openWithTool(page, "cad-model-viewer");
  await expect(page.locator(".cad-model--viewer")).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  const [face] = await entities(page, "face");
  let hovered = false;
  for (const e of await entities(page, "face")) if ((hovered = await hover(page, e))) break;
  expect(face && hovered).toBe(true);
  // Without a pick target, an edge wins where the pointer is on one.
  hovered = false;
  for (const e of await entities(page, "edge")) if ((hovered = await hover(page, e))) break;
  expect(hovered).toBe(true);
  await expect(reference(page)).toHaveCount(0);
});

// replicad-evaluator drops what main returns but can't show, e.g. a string; the bodies after it are
// still paired with their own meshes, and the status bar says what was dropped.
test("bodies after a value that isn't a shape stay pickable", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await bootToFrame(page);
  await createModel(page);
  await hideSidebars(page);
  await setModelSource(
    page,
    `import { sketch, plane, rect, extrude } from "@patchwork-cad/features";

export default function main() {
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [20, 20] }) });
  const left = extrude({ sketch: sketch1, distance: 10 });
  const sketch2 = sketch({ plane: plane("XY"), profile: rect({ from: [40, 0], to: [60, 20] }) });
  const right = extrude({ sketch: sketch2, distance: 10 });
  return [left, "test", right];
}
`,
  );
  await expect(timelineEntry(page, "right")).toHaveAttribute("data-status", "ok", { timeout: 120_000 });
  await expect(editorView(page)).toHaveAttribute("data-state", "ready");
  await expect(page.locator(".cad-model__warning")).toHaveText("main returned a value that isn't a shape; it isn't shown");

  const faces = await entities(page, "face");
  expect(new Set(faces.map((f) => f.body))).toEqual(new Set(["left", "right"]));
  await hoverNamed(page, "face", "right.");
  await expect(timelineEntry(page, "right")).toHaveAttribute("data-cross-hover", "true");
  await expect(timelineEntry(page, "left")).not.toHaveAttribute("data-cross-hover", "true");
  // Hovering the entry highlights the right body, a new extrusion, as its volume of six faces.
  await timelineEntry(page, "right").hover();
  await expect.poll(async () => (await hoverHighlight(page, "face")).map((f) => f.body)).toEqual(Array(6).fill("right:changed:0"));
});
