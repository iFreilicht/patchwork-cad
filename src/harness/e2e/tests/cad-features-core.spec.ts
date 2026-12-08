/**
 * The core features of research/26's suggested order in the editor: added from the toolbar, their
 * forms showing only the fields that apply, and their references picked in the view.
 */
import type { Page } from "@playwright/test";
import { CAD_MODULES, chooseField, createModel, dialog, editorView, entities, modelSource, pickNear, setModelSource, timelineEntry, toolbarButton, type Entity } from "../cad.ts";
import { expect, test } from "../fixtures.ts";
import { bootToFrame, hideContextSidebar } from "../ui.ts";

test.use({ siteModules: CAD_MODULES });

const shots = process.env["CAD_SHOTS"];

/** Opens a new model with `source`, once its feature `last` is built. */
async function open(page: Page, source: string, last: string) {
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await hideContextSidebar(page);
  await setModelSource(page, source, "replace");
  await expect(timelineEntry(page, last)).toHaveAttribute("data-status", "ok", { timeout: 60_000 });
  await expect.poll(() => entities(page, "face").then((f) => f.length), { timeout: 60_000 }).toBeGreaterThan(0);
}

/** The labels of the open dialog's fields, in order. */
const fields = (page: Page) => dialog(page).locator(".cad-editor__field > span:first-child");

/** A 40 × 20 × 10 plate and, on XZ, a 10 × 10 square beside the origin. */
const PLATE = `import { sketch, plane, rect, extrude } from "@patchwork-cad/features";

export default function main() {
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 20] }) });
  const plate = extrude({ sketch: sketch1, distance: 10 });
  const sketch2 = sketch({ plane: plane("XZ"), profile: rect({ from: [50, 0], to: [60, 10] }) });
  return { plate, sketch2 };
}
`;

test("an extrusion's form shows the fields its direction, extent and operation use", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page, PLATE, "plate");
  await timelineEntry(page, "plate").click();
  await expect(fields(page)).toHaveText(["Sketch", "Profiles", "Distance", "Operation", "Extent", "Direction", "Taper", "Thin"]);
  // Thin shows its wall's fields; unchecked, they go from the code too.
  await dialog(page).getByLabel("Thin", { exact: true }).check();
  await expect(fields(page)).toHaveText(["Sketch", "Profiles", "Paths", "Distance", "Operation", "Extent", "Direction", "Taper", "Thin", "Wall thickness", "Wall location"]);
  await chooseField(page, "Wall location", "outside");
  await expect.poll(() => modelSource(page)).toContain(`extrude({ sketch: sketch1, distance: 10, thin: true, wall: "outside" })`);
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok");
  // Along the sketch's paths, open or closed, instead of its profiles.
  await dialog(page).getByLabel("Paths polygon", { exact: true }).check();
  await expect.poll(() => modelSource(page)).toContain(`extrude({ sketch: sketch1, distance: 10, thin: true, wall: "outside", paths: ["polygon"] })`);
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok");
  await dialog(page).getByLabel("Thin", { exact: true }).uncheck();
  await expect.poll(() => modelSource(page)).toContain(`extrude({ sketch: sketch1, distance: 10 })`);

  await chooseField(page, "Direction", "two");
  await expect.poll(() => modelSource(page)).toContain(`extrude({ sketch: sketch1, distance: 10, direction: "two" })`);
  await expect(fields(page)).toHaveText(["Sketch", "Profiles", "Distance", "Operation", "Extent", "Direction", "Distance 2", "Thin"]);
  await dialog(page).getByLabel("Distance 2", { exact: true }).fill("4");
  await dialog(page).getByLabel("Distance 2", { exact: true }).press("Enter");
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "ok");

  // Up to a face, the distances and the direction go, from the form and from the code.
  await chooseField(page, "Extent", "to");
  await expect(fields(page)).toHaveText(["Sketch", "Profiles", "Operation", "Extent", "To face", "Taper", "Thin"]);
  await expect.poll(() => modelSource(page)).toContain(`extrude({ sketch: sketch1, extent: "to" })`);
  // Up to a face fails until one is picked.
  await expect(timelineEntry(page, "plate")).toHaveAttribute("data-status", "failed");

  await chooseField(page, "Extent", "distance");
  await chooseField(page, "Operation", "intersect");
  await expect(dialog(page).locator('.cad-editor__field[data-param="target"]')).toHaveCount(1);
  await chooseField(page, "Operation", "new");
  await expect(dialog(page).locator('.cad-editor__field[data-param="target"]')).toHaveCount(0);
  if (shots) await page.screenshot({ path: `${shots}/features-extrude-options.png` });
});

test("a revolution from the toolbar picks its axis next: an edge in the view, or an origin axis or a sketch's line from the list", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page, PLATE, "plate");
  await toolbarButton(page, "Revolve").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "revolve1");
  await expect.poll(() => modelSource(page)).toContain("const revolve1 = revolve({ sketch: sketch2 });");
  // Without an axis it fails, and its axis is being picked.
  await expect(timelineEntry(page, "revolve1")).toHaveAttribute("data-status", "failed");
  const axisField = dialog(page).locator('.cad-editor__field[data-param="axis"]');
  await expect(axisField.getByRole("button", { name: "Done selecting" })).toBeVisible();

  // The sketch's own lines are offered: its left side, x = 50, turned about, makes a ring.
  await expect(axisField.getByRole("combobox")).toContainText("sketch2 left");
  await chooseField(page, "Axis", 'sketch2.line("left")');
  await expect.poll(() => modelSource(page)).toContain(`const revolve1 = revolve({ sketch: sketch2, axis: sketch2.line("left") });`);
  await expect(timelineEntry(page, "revolve1")).toHaveAttribute("data-status", "ok");

  // An origin axis imports axis().
  await chooseField(page, "Axis", 'axis("Z")');
  await expect.poll(() => modelSource(page)).toContain(`revolve({ sketch: sketch2, axis: axis("Z") })`);
  await expect.poll(() => modelSource(page)).toMatch(/import \{ [^}]*\baxis\b[^}]* \} from "@patchwork-cad\/features";/);
  await expect(timelineEntry(page, "revolve1")).toHaveAttribute("data-status", "ok");

  // An edge of the plate, picked in the view, with its body.
  await axisField.getByRole("button", { name: "Select edge or face" }).click();
  await pickNear(page, "edge", [40, 10, 10], "plate");
  await expect.poll(() => modelSource(page)).toMatch(/revolve\(\{ sketch: sketch2, axis: edge\([^)]*\), axisBody: plate \}\)/);
  // Its axis runs along y at x = 40, which the square beside it on XZ is perpendicular to.
  await expect(timelineEntry(page, "revolve1")).toHaveAttribute("data-status", "failed");
  await expect(dialog(page).locator(".cad-editor__problem")).toContainText("perpendicular");
  // Back to an origin axis, the body of the edge goes.
  await chooseField(page, "Axis", 'axis("Z")');
  await expect.poll(() => modelSource(page)).toContain(`revolve({ sketch: sketch2, axis: axis("Z") })`);
  if (shots) await page.screenshot({ path: `${shots}/features-revolve.png` });
});

test("mirror, patterns and rotate from the toolbar work on the body at the marker; a mirror's plane is an origin plane or a picked face", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page, PLATE, "plate");
  await timelineEntry(page, "plate").click();

  // A mirror goes on with the plate, which it consumes: the result shows it in the plate's place.
  await toolbarButton(page, "Mirror").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "mirror1");
  await expect.poll(() => modelSource(page)).toContain("const mirror1 = mirror({ body: plate, plane: plane(\"YZ\") });");
  await expect.poll(() => modelSource(page)).toContain("return { plate: mirror1, sketch2 };");
  await expect(timelineEntry(page, "mirror1")).toHaveAttribute("data-status", "ok");
  await expect(fields(page)).toHaveText(["Body", "Plane"]);
  // The plate's right face: its image lies against it, and the two are one solid.
  await dialog(page).locator('.cad-editor__field[data-param="plane"]').getByRole("button", { name: "Select faces" }).click();
  await pickNear(page, "face", [40, 10, 5], "plate");
  await expect.poll(() => modelSource(page)).toMatch(/mirror\(\{ body: plate, plane: plate\.side\.right, planeBody: plate \}\)/);
  await expect(timelineEntry(page, "mirror1")).toHaveAttribute("data-status", "ok");
  // Back to an origin plane, the face's body goes.
  await dialog(page).getByRole("button", { name: "Origin plane" }).click();
  await expect.poll(() => modelSource(page)).toContain(`mirror({ body: plate, plane: plane("XY") })`);

  await toolbarButton(page, "Linear pattern").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "linearPattern1");
  await expect.poll(() => modelSource(page)).toContain("const linearPattern1 = linearPattern({ body: mirror1, count: 3, x: 20 });");
  await expect(timelineEntry(page, "linearPattern1")).toHaveAttribute("data-status", "ok");
  await expect(fields(page)).toHaveText(["Body", "Features", "Count", "X", "Y", "Z"]);

  await toolbarButton(page, "Circular pattern").click();
  await expect.poll(() => modelSource(page)).toContain("const circularPattern1 = circularPattern({ body: linearPattern1, axis: axis(\"Z\"), count: 4 });");
  await expect(timelineEntry(page, "circularPattern1")).toHaveAttribute("data-status", "ok");
  await chooseField(page, "Axis", 'axis("X")');
  await expect.poll(() => modelSource(page)).toContain(`circularPattern({ body: linearPattern1, axis: axis("X"), count: 4 })`);

  // A rotation turns the body in place: it goes on with it.
  await toolbarButton(page, "Rotate").click();
  await expect.poll(() => modelSource(page)).toContain("const rotate1 = rotate({ body: circularPattern1, axis: axis(\"Z\"), angle: 90 });");
  await expect(timelineEntry(page, "rotate1")).toHaveAttribute("data-status", "ok");
  await expect.poll(() => modelSource(page)).toMatch(/return \{ plate: rotate1, sketch2 \};/);
  // A scale too.
  await toolbarButton(page, "Scale").click();
  await expect.poll(() => modelSource(page)).toContain("const scale1 = scale({ body: rotate1, factor: 2 });");
  await expect(timelineEntry(page, "scale1")).toHaveAttribute("data-status", "ok");
  await expect(fields(page)).toHaveText(["Body", "Factor", "Center"]);
  if (shots) await page.screenshot({ path: `${shots}/features-transforms.png` });
});

test("a shell and a draft from the toolbar pick their faces next, on the body they work on", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page, PLATE, "plate");
  await toolbarButton(page, "Shell").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "shell1");
  await expect.poll(() => modelSource(page)).toContain("const shell1 = shell({ body: plate, faces: [], thickness: 1 });");
  // Without open faces, it is a closed hollow.
  await expect(timelineEntry(page, "shell1")).toHaveAttribute("data-status", "ok");
  await expect(fields(page)).toHaveText(["Open faces", "Thickness", "Direction"]);
  await pickNear(page, "face", [20, 0, 5], "plate");
  await expect.poll(() => modelSource(page)).toContain("const shell1 = shell({ body: plate, faces: [plate.side.front], thickness: 1 });");
  await expect(timelineEntry(page, "shell1")).toHaveAttribute("data-status", "ok");
  await dialog(page).getByRole("button", { name: "Done selecting" }).click();

  await toolbarButton(page, "Draft").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "draft1");
  await expect.poll(() => modelSource(page)).toContain(`const draft1 = draft({ body: shell1, faces: [], angle: 3, plane: plane("XY") });`);
  await expect(fields(page)).toHaveText(["Faces", "Angle", "Pull plane"]);
  await pickNear(page, "face", [40, 10, 5], "shell1");
  await expect.poll(() => modelSource(page)).toContain(`const draft1 = draft({ body: shell1, faces: [plate.side.right], angle: 3, plane: plane("XY") });`);
  await expect(timelineEntry(page, "draft1")).toHaveAttribute("data-status", "ok");
  if (shots) await page.screenshot({ path: `${shots}/features-offsets.png` });
});

/** A plate under the origin, a path up z, a square above and a circle at the origin, last. */
const SECTIONS = `import { sketch, plane, rect, circle, polyline, extrude } from "@patchwork-cad/features";

export default function main() {
  const plate = extrude({ sketch: sketch({ plane: plane("XY", -5), profile: rect({ from: [-10, -10], to: [10, 10] }) }), distance: 2 });
  const route = sketch({ plane: plane("XZ"), profile: polyline({ up: [0, 0], top: [0, 20] }) });
  const square = sketch({ plane: plane("XY", 20), profile: rect({ from: [-4, -4], to: [4, 4] }) });
  const round = sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 2 }) });
  return { plate, route, square, round };
}
`;

test("a sweep picks its path next, a sketch's from the list or edges; a loft its other sections", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page, SECTIONS, "plate");
  await toolbarButton(page, "Sweep").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "sweep1");
  await expect.poll(() => modelSource(page)).toContain("const sweep1 = sweep({ sketch: round });");
  await expect(timelineEntry(page, "sweep1")).toHaveAttribute("data-status", "failed");
  const pathField = dialog(page).locator('.cad-editor__field[data-param="path"]');
  await expect(pathField.getByRole("button", { name: "Done selecting" })).toBeVisible();
  // The open path comes first, before the closed ones.
  await expect(pathField.getByRole("combobox").locator("option").nth(1)).toHaveText('route.path("polyline")');
  await chooseField(page, "Path", 'route.path("polyline")');
  await expect.poll(() => modelSource(page)).toContain(`const sweep1 = sweep({ sketch: round, path: route.path("polyline") });`);
  await expect(timelineEntry(page, "sweep1")).toHaveAttribute("data-status", "ok");

  await toolbarButton(page, "Loft").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "loft1");
  await expect.poll(() => modelSource(page)).toMatch(/const loft1 = loft\(\{ sections: \[(round|square)\] \}\);/);
  const first = /sections: \[(\w+)\]/.exec(await modelSource(page))![1]!;
  const other = first === "round" ? "square" : "round";
  await timelineEntry(page, other).click();
  await expect.poll(() => modelSource(page)).toContain(`const loft1 = loft({ sections: [${first}, ${other}] });`);
  await expect(timelineEntry(page, "loft1")).toHaveAttribute("data-status", "ok");
  if (shots) await page.screenshot({ path: `${shots}/features-sweep-loft.png` });
});

test("a split from the toolbar declares both its parts, which show in the result", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page, PLATE, "plate");
  await toolbarButton(page, "Split").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "above");
  await expect.poll(() => modelSource(page)).toContain(`const { above, below } = split({ body: plate, plane: plane("XY") });`);
  await expect.poll(() => modelSource(page)).toContain("return { plate: above, sketch2, below };");
  // XY only touches the plate's bottom.
  await expect(timelineEntry(page, "above")).toHaveAttribute("data-status", "failed");
  await expect(dialog(page).locator(".cad-editor__problem")).toContainText("doesn't cut plate");
  await dialog(page).getByLabel("Offset", { exact: true }).fill("4");
  await dialog(page).getByLabel("Offset", { exact: true }).press("Enter");
  await expect.poll(() => modelSource(page)).toContain(`const { above, below } = split({ body: plate, plane: plane("XY", 4) });`);
  await expect(timelineEntry(page, "above")).toHaveAttribute("data-status", "ok");
  if (shots) await page.screenshot({ path: `${shots}/features-split.png` });
});

test("a hole from the toolbar picks its face next; a counterbore shows its own fields", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page, PLATE, "plate");
  await toolbarButton(page, "Hole").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "hole1");
  await expect.poll(() => modelSource(page)).toContain("const hole1 = hole({ body: plate, diameter: 5, depth: 10 });");
  await expect(fields(page)).toHaveText(["Face", "Center", "Diameter", "Extent", "Depth", "Tip angle", "Kind"]);
  await pickNear(page, "face", [40, 10, 5], "plate");
  await expect.poll(() => modelSource(page)).toContain("const hole1 = hole({ body: plate, diameter: 5, depth: 10, face: plate.side.right });");
  await expect(timelineEntry(page, "hole1")).toHaveAttribute("data-status", "ok");
  // On the right face, its frame's x is world y, its y world z: the middle of the face.
  await dialog(page).getByLabel("Center x", { exact: true }).fill("10");
  await dialog(page).getByLabel("Center x", { exact: true }).press("Enter");
  await dialog(page).getByLabel("Center y", { exact: true }).fill("5");
  await dialog(page).getByLabel("Center y", { exact: true }).press("Enter");
  await expect.poll(() => modelSource(page)).toContain("center: [10, 5]");
  await chooseField(page, "Kind", "counterbore");
  await expect(fields(page)).toHaveText(["Face", "Center", "Diameter", "Extent", "Depth", "Tip angle", "Kind", "Counterbore diameter", "Counterbore depth"]);
  await expect(timelineEntry(page, "hole1")).toHaveAttribute("data-status", "ok");
  if (shots) await page.screenshot({ path: `${shots}/features-hole.png` });
});

test("an offset face picks its faces next; primitives are new bodies from the toolbar", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page, PLATE, "plate");
  await toolbarButton(page, "Offset face").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "offsetFace1");
  await expect.poll(() => modelSource(page)).toContain("const offsetFace1 = offsetFace({ body: plate, faces: [], distance: 2 });");
  await pickNear(page, "face", [40, 10, 5], "plate");
  await expect.poll(() => modelSource(page)).toContain("const offsetFace1 = offsetFace({ body: plate, faces: [plate.side.right], distance: 2 });");
  await expect(timelineEntry(page, "offsetFace1")).toHaveAttribute("data-status", "ok");
  await dialog(page).getByRole("button", { name: "Done selecting" }).click();

  for (const [label, code] of [
    ["Box", `const box1 = box({ plane: plane("XY"), width: 20, depth: 20, height: 20 });`],
    ["Cylinder", `const cylinder1 = cylinder({ plane: plane("XY"), radius: 10, height: 20 });`],
    ["Sphere", `const sphere1 = sphere({ radius: 10 });`],
    ["Torus", `const torus1 = torus({ plane: plane("XY"), radius: 20, tube: 5 });`],
  ] as const) {
    await toolbarButton(page, label).click();
    await expect.poll(() => modelSource(page)).toContain(code);
    const name = /const (\w+)/.exec(code)![1]!;
    await expect(timelineEntry(page, name)).toHaveAttribute("data-status", "ok");
  }
  await chooseField(page, "Operation", "join");
  await expect(dialog(page).locator('.cad-editor__field[data-param="target"]')).toHaveCount(1);
  if (shots) await page.screenshot({ path: `${shots}/features-primitives.png` });
});

test("a thread from the toolbar picks its cylindrical face next", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(
    page,
    `import { sketch, plane, circle, extrude } from "@patchwork-cad/features";

export default function main() {
  const shaft = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 5 }) }), distance: 12 });
  return { shaft };
}
`,
    "shaft",
  );
  await toolbarButton(page, "Thread").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "thread1");
  await expect.poll(() => modelSource(page)).toContain("const thread1 = thread({ body: shaft, pitch: 1.5 });");
  await expect(fields(page)).toHaveText(["Face", "Pitch", "Depth", "Left-hand", "Cosmetic"]);
  await pickNear(page, "face", [0, 0, 6], "shaft");
  await expect.poll(() => modelSource(page)).toContain("const thread1 = thread({ body: shaft, pitch: 1.5, face: shaft.side.c });");
  await expect(timelineEntry(page, "thread1")).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  if (shots) await page.screenshot({ path: `${shots}/features-thread.png` });
  // Cosmetic, it is drawn on the face, which stays as it is; its depth goes.
  await expect(fields(page)).toHaveText(["Face", "Pitch", "Depth", "Left-hand", "Cosmetic"]);
  await dialog(page).getByLabel("Cosmetic", { exact: true }).check();
  await expect.poll(() => modelSource(page)).toContain("const thread1 = thread({ body: shaft, pitch: 1.5, face: shaft.side.c, cosmetic: true });");
  await expect(fields(page)).toHaveText(["Face", "Pitch", "Left-hand", "Cosmetic"]);
  await expect(timelineEntry(page, "thread1")).toHaveAttribute("data-status", "ok");
  await expect(page.locator(".cad-model__viewer").first()).toHaveAttribute("data-threads", "thread1");
  if (shots) await page.screenshot({ path: `${shots}/features-thread-cosmetic.png` });
});

test("a construction plane from the Construct menu is drawn while open, isn't in the result, and a sketch can lie on it", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(page, PLATE, "plate");
  await toolbarButton(page, "Offset plane").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "offsetPlane1");
  await expect.poll(() => modelSource(page)).toContain(`const offsetPlane1 = offsetPlane({ plane: plane("XY"), distance: 10 });`);
  await expect.poll(() => modelSource(page)).toContain("return { plate, sketch2 };");
  await expect(timelineEntry(page, "offsetPlane1")).toHaveAttribute("data-status", "ok");
  // Up from the plate's top.
  await dialog(page).locator('.cad-editor__field[data-param="plane"]').getByRole("button", { name: "Select faces" }).click();
  await pickNear(page, "face", [20, 10, 10], "plate");
  await expect.poll(() => modelSource(page)).toMatch(/offsetPlane\(\{ plane: plate\.(end|side\.\w+), distance: 10, planeBody: plate \}\)/);
  await expect(timelineEntry(page, "offsetPlane1")).toHaveAttribute("data-status", "ok");
  if (shots) await page.screenshot({ path: `${shots}/features-construct.png` });

  // A new sketch lists it among the planes.
  await toolbarButton(page, "Sketch").click();
  await expect(dialog(page).getByLabel("Origin plane", { exact: true }).locator("option")).toHaveText(["XY", "XZ", "YZ", "offsetPlane1"]);
  await chooseField(page, "Origin plane", "offsetPlane1");
  await expect.poll(() => modelSource(page)).toMatch(/const sketch3 = sketch\(\{ plane: offsetPlane1, profile: drawing\(\) \}\)/);
  // Its plane chosen, a new sketch enters the sketch mode.
  await expect(editorView(page)).toHaveAttribute("data-sketching", "sketch3");
  await expect(timelineEntry(page, "sketch3")).toHaveAttribute("data-status", "ok");
});

test("a rib chooses its path from the sketches' open paths", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(
    page,
    `import { sketch, plane, rect, polyline, extrude } from "@patchwork-cad/features";

export default function main() {
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 20] }) }), distance: 10 });
  const top = sketch({ plane: plane("XZ", -10), profile: polyline({ a: [5, 20], b: [35, 20] }) });
  return { plate, top };
}
`,
    "plate",
  );
  await timelineEntry(page, "plate").click();
  await toolbarButton(page, "Rib").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "rib1");
  await expect.poll(() => modelSource(page)).toContain("const rib1 = rib({ body: plate, thickness: 2 });");
  await expect(dialog(page).locator('.cad-editor__field[data-param="path"]').getByRole("button")).toHaveCount(0);
  await chooseField(page, "Path", 'top.path("polyline")');
  await expect.poll(() => modelSource(page)).toContain(`const rib1 = rib({ body: plate, thickness: 2, path: top.path("polyline") });`);
  await expect(timelineEntry(page, "rib1")).toHaveAttribute("data-status", "ok");
  if (shots) await page.screenshot({ path: `${shots}/features-rib.png` });
});

test("an emboss from the toolbar raises the last sketch on the face picked next", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(
    page,
    `import { sketch, plane, rect, extrude } from "@patchwork-cad/features";

export default function main() {
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [40, 20] }) }), distance: 10 });
  const mark = sketch({ plane: plane("YZ", 60), profile: rect({ from: [5, 2], to: [15, 8] }) });
  return { plate, mark };
}
`,
    "plate",
  );
  await toolbarButton(page, "Emboss").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "emboss1");
  await expect.poll(() => modelSource(page)).toContain("const emboss1 = emboss({ sketch: mark, body: plate, depth: 1 });");
  await expect.poll(() => modelSource(page)).toContain("return { plate: emboss1 };");
  await pickNear(page, "face", [40, 10, 5], "plate");
  await expect.poll(() => modelSource(page)).toContain("const emboss1 = emboss({ sketch: mark, body: plate, depth: 1, face: plate.side.right });");
  await expect(timelineEntry(page, "emboss1")).toHaveAttribute("data-status", "ok");
  await chooseField(page, "Operation", "deboss");
  await expect.poll(() => modelSource(page)).toContain(`operation: "deboss"`);
  await expect(timelineEntry(page, "emboss1")).toHaveAttribute("data-status", "ok");
  if (shots) await page.screenshot({ path: `${shots}/features-emboss.png` });
});

test("an instance pattern places features at a sketch's points: its origin from a list, its points checked, its features picked", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(
    page,
    `import { sketch, plane, rect, circle, points, extrude, fillet, edge } from "@patchwork-cad/features";

export default function main() {
  const plate = extrude({ sketch: sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [60, 20] }) }), distance: 5 });
  const pin = extrude({ sketch: sketch({ plane: plate.end, body: plate, profile: circle({ center: [50, 10], radius: 5 }) }), distance: 8, operation: "join", target: plate });
  const rounded = fillet({ body: pin, edges: [edge(pin.end, pin.side.c)], radius: 0.5 });
  const spots = sketch({ plane: plane("XY"), profile: points({ o: [50, 10], a: [32, 6], b: [12, 13] }) });
  return { plate: rounded, spots };
}
`,
    "rounded",
  );
  await toolbarButton(page, "Instance pattern").click();
  await expect(dialog(page)).toHaveAttribute("data-feature", "instancePattern1");
  await expect.poll(() => modelSource(page)).toContain("const instancePattern1 = instancePattern({ body: rounded, sketch: spots });");
  await expect(timelineEntry(page, "instancePattern1")).toHaveAttribute("data-status", "failed");
  await chooseField(page, "Origin", "o");
  await expect.poll(() => modelSource(page)).toContain(`instancePattern({ body: rounded, sketch: spots, origin: "o" })`);
  await expect(timelineEntry(page, "instancePattern1")).toHaveAttribute("data-status", "ok");
  // Its features: the pin, picked by a face of it in the view, which shows the pin's faces and not the whole body; and its fillet, picked in the timeline.
  await dialog(page).locator('.cad-editor__field[data-param="features"]').getByRole("button", { name: "Select features" }).click();
  const viewer = page.locator(".cad-model__viewer").first();
  const hovered = () => viewer.evaluate((el) => (el as unknown as { cadViewer: { highlighted(style: "hover"): Entity[] } }).cadViewer.highlighted("hover"));
  await expect(editorView(page)).toHaveAttribute("data-rolled-back", "true");
  const side = (await entities(page, "face")).filter((e) => e.body === "rounded");
  let onPin: Entity | undefined;
  for (const e of side) {
    const point = await viewer.evaluate((el, x) => (el as unknown as { cadViewer: { screenPoint(e: Entity): { x: number; y: number } | undefined } }).cadViewer.screenPoint(x), e);
    if (!point) continue;
    await page.mouse.move(point.x, point.y);
    const shown = await hovered();
    // On the pin: only the pin's entry is marked, and the view shows what the pin made, not the whole body.
    if ((await timelineEntry(page, "pin").getAttribute("data-cross-hover")) === "true") {
      expect(await timelineEntry(page, "plate").getAttribute("data-cross-hover")).toBeNull();
      expect(shown.filter((x) => x.kind === "face").length).toBeLessThan(side.length);
      onPin = e;
      break;
    }
  }
  expect(onPin).toBeDefined();
  if (shots) await page.screenshot({ path: `${shots}/features-pick-feature.png` });
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => modelSource(page)).toContain(`instancePattern({ body: rounded, sketch: spots, origin: "o", features: [pin] })`);
  await timelineEntry(page, "rounded").click();
  await expect.poll(() => modelSource(page)).toContain(`instancePattern({ body: rounded, sketch: spots, origin: "o", features: [pin, rounded] })`);
  await dialog(page).locator('.cad-editor__field[data-param="features"]').getByRole("button", { name: "Done selecting" }).click();
  await expect(timelineEntry(page, "instancePattern1")).toHaveAttribute("data-status", "ok");
  // All but the origin by default; unchecked, a point is left out.
  await expect(dialog(page).getByLabel("At a", { exact: true })).toBeChecked();
  await dialog(page).getByLabel("At b", { exact: true }).uncheck();
  await expect.poll(() => modelSource(page)).toContain(`features: [pin, rounded], at: ["a"] })`);
  await expect(timelineEntry(page, "instancePattern1")).toHaveAttribute("data-status", "ok");
  if (shots) await page.screenshot({ path: `${shots}/features-instance-pattern.png` });
});

test("an emboss wraps its sketch round a cylinder once Wrap to face is checked", async ({ users }) => {
  const [a] = await users(1);
  if (!a) throw new Error("users(1) returned no user");
  const { page } = a;
  await open(
    page,
    `import { sketch, plane, rect, circle, extrude } from "@patchwork-cad/features";

export default function main() {
  const shaft = extrude({ sketch: sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: 10 }) }), distance: 30 });
  const label = sketch({ plane: plane("XZ", 20), profile: rect({ from: [-10, 10], to: [10, 20] }) });
  return { shaft, label };
}
`,
    "shaft",
  );
  await toolbarButton(page, "Emboss").click();
  await expect.poll(() => modelSource(page)).toContain("const emboss1 = emboss({ sketch: label, body: shaft, depth: 1 });");
  await pickNear(page, "face", [0, 0, 15], "shaft");
  await expect.poll(() => modelSource(page)).toContain("emboss({ sketch: label, body: shaft, depth: 1, face: shaft.side.c })");
  await expect(timelineEntry(page, "emboss1")).toHaveAttribute("data-status", "ok");
  await dialog(page).getByLabel("Wrap to face", { exact: true }).check();
  await expect.poll(() => modelSource(page)).toContain("emboss({ sketch: label, body: shaft, depth: 1, face: shaft.side.c, wrap: true })");
  await expect(timelineEntry(page, "emboss1")).toHaveAttribute("data-status", "ok");
  if (shots) await page.screenshot({ path: `${shots}/features-wrap.png` });
});
