/**
 * Projecting and modifying in the sketch mode (research/28, "Projected geometry" and "Modifying"):
 * Project writes the edge picked in the view, or the edges of the face, as linked curves, which
 * follow the model and can be drawn from; Trim, Extend, Fillet, Offset and Mirror change the
 * drawing's code, a fillet's radius and an offset's distance typed next; each is one undo step. A
 * double click on a curve selects the chain it is in, which Delete, X, Fix, Horizontal/Vertical and
 * Offset take as one.
 */
import { CAD_MODULES, createModel, editorView, modelSource, palette, pickNear, setModelSource, timelineEntry } from "../cad.ts";
import { expect, test } from "../fixtures.ts";
import { at, built, clickAt, dblclickAt, escape, item, moveTo, overlay, pointIn, status, useTool } from "../sketch.ts";
import { bootToFrame, pressMod } from "../ui.ts";

test.use({ siteModules: CAD_MODULES });

/** A rectangle crossed by a line that overhangs it, a stub above it, and a circle beside a mirror line. */
const DRAWING = `import { sketch, plane, drawing, line, circle, fix, horizontal, vertical } from "@patchwork-cad/features";
export default function main() {
  const sketch1 = sketch({
    plane: plane("XY"),
    profile: drawing({
      points: {
        o: [-6, -5],
        a: [4, -5],
        b: [4, 3],
        c: [-6, 3],
        p: [-8, -1],
        q: [6, -1],
        s: [-2, 4],
        t: [-2, 6],
        x: [-9, -6],
        y: [-9, 6],
        m: [-11, 3],
      },
      curves: {
        front: line("o", "a"),
        right: line("a", "b"),
        back: line("b", "c"),
        left: line("c", "o"),
        cut: line("p", "q"),
        stub: line("s", "t"),
        axis: line("x", "y", { construction: true }),
        hole: circle("m", 1),
      },
      constraints: [
        fix("o"),
        horizontal("front"),
        horizontal("back"),
        vertical("left"),
        vertical("right"),
      ],
    }),
  });
  return sketch1;
}
`;

/** A skewed quadrilateral and a circle in it, and lines meeting at g: ef and fg run on, up to where gh and gi go off. */
const CHAINS = `import { sketch, plane, drawing, line, circle, fix } from "@patchwork-cad/features";
export default function main() {
  const sketch1 = sketch({
    plane: plane("XY"),
    profile: drawing({
      points: {
        a: [0, 0],
        b: [10, 1],
        c: [11, 9],
        d: [-1, 8],
        e: [-9, 2],
        f: [-9, -4],
        g: [-3, -4],
        h: [-3, -8],
        i: [2, -4],
        m: [5, 4],
      },
      curves: {
        bottom: line("a", "b"),
        right: line("b", "c"),
        top: line("c", "d"),
        left: line("d", "a"),
        ef: line("e", "f"),
        fg: line("f", "g"),
        gh: line("g", "h"),
        gi: line("g", "i"),
        hole: circle("m", 1.5),
      },
      constraints: [
        fix("a"),
      ],
    }),
  });
  return sketch1;
}
`;

const BOX = (w: number) => `import { sketch, plane, rect, extrude, drawing } from "@patchwork-cad/features";
export default function main() {
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [-6, -4], to: [${w}, 4] }) });
  const extrude1 = extrude({ sketch: sketch1, distance: 3 });
  const sketch2 = sketch({ plane: plane("XY", 5), profile: drawing() });
  return { extrude1, sketch2 };
}
`;

/** Boots a CAD model with `source` and edits sketch `name` in the sketch mode. */
async function sketching(page: import("@playwright/test").Page, source: string, name: string): Promise<void> {
  await bootToFrame(page);
  await createModel(page);
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
  await setModelSource(page, source, "replace");
  // The new model's own features go, which have a sketch1 too, before the sketch is edited.
  await expect(timelineEntry(page, "plate")).toHaveCount(0, { timeout: 60_000 });
  await expect(editorView(page)).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
  await expect(timelineEntry(page, name)).toHaveAttribute("data-status", "ok");
  await timelineEntry(page, name).dblclick();
  await expect(editorView(page)).toHaveAttribute("data-sketching", name);
  await expect(overlay(page)).toBeVisible();
  await expect(page.locator(".cad-model__viewer").first()).toHaveAttribute("data-turning", "false");
}

test("Trim, Extend, Fillet, Offset and Mirror change the drawing", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await sketching(page, DRAWING, "sketch1");

  // Trim shows what it would take out, then takes the overhangs out: the line then ends on the sides.
  await useTool(page, "Modify", "Trim");
  await moveTo(page, [-7, -1]);
  await expect(overlay(page).locator(".cad-sketch__preview-curve--gone")).toHaveCount(1);
  await clickAt(page, [-7, -1]);
  await built(page, 'on("p1", "left")');
  await clickAt(page, [5, -1]);
  let source = await built(page, 'on("p2", "right")');
  expect(source).toContain('cut: line("p1", "p2")');
  expect(source).not.toContain("p: [");
  expect(source).not.toContain("q: [");

  // Extend takes the stub's lower end down to the rectangle.
  await useTool(page, "Modify", "Extend");
  await clickAt(page, [-2, 4.2]);
  source = await built(page, 'on("s", "back")');
  expect(source).toContain("s: [-2, 3]");

  // Fillet rounds the corner clicked, whose radius is typed next.
  await useTool(page, "Modify", "Fillet");
  await clickAt(page, [4, 3]);
  source = await built(page, 'tangent("arc1", "back")');
  const radius = palette(page).getByRole("textbox", { name: 'radius("arc1")' });
  await expect(radius).toBeFocused();
  await page.keyboard.type("1.5");
  await page.keyboard.press("Enter");
  source = await built(page, /radius\("arc1", 1\.5, \{ at: \[/);
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "ok");
  await escape(page);

  // Offset: pick a side of the outline, then where the offset passes; its distance is typed next.
  await useTool(page, "Modify", "Offset");
  await clickAt(page, [-6, 1]);
  await moveTo(page, [-7, 1]);
  await expect(overlay(page).locator(".cad-sketch__preview-curve")).toHaveCount(5);
  await clickAt(page, [-7, 1]);
  source = await built(page, /offset\(\{ \w+: "left", /);
  // One field for the distance, labelled with the first copy, not the call's pairs.
  const distance = palette(page).getByRole("textbox", { name: /^offset\("\w+"(, …)?\)$/ });
  await expect(distance).toBeFocused();
  await expect(palette(page).locator('[data-option="selected"] code')).toHaveText(/^offset\("\w+", …\)$/);
  await expect(palette(page).locator('[data-option="selected"]')).not.toContainText('"left"');
  await page.keyboard.type("0.5");
  await page.keyboard.press("Enter");
  await built(page, /offset\(\{[^}]+\}, 0\.5, \{ at: \[/);
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "ok");
  await escape(page);

  // Mirror: the mirror line, then what to mirror about it.
  await useTool(page, "Create", "Mirror");
  await clickAt(page, [-9, -2]);
  await expect(status(page)).toContainText("click curves or points to mirror");
  await clickAt(page, [-11, 4]);
  source = await built(page, 'equal("hole", "circle1")');
  expect(source).toContain('symmetric("m", ');
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "ok");
  await escape(page);

  // One undo takes the mirrored circle back, and only it.
  await page.locator(".cad-editor__stage").focus();
  await pressMod(page, "z");
  source = await built(page, /^(?![\s\S]*circle1)/);
  expect(source).toContain("offset({");
  expect(errors).toEqual([]);
});

test("Project links the model's edges into a sketch, which follow it and can be drawn from", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await sketching(page, BOX(6), "sketch2");

  // An edge picked in the view is projected, drawn in its own colour.
  await useTool(page, "Create", "Project");
  await pickNear(page, "edge", [0, -4, 3], "extrude1");
  let source = await built(page, /edge1: project\(extrude1, edge\(/);
  await expect(item(page, "curve:edge1")).toHaveClass(/cad-sketch__curve--projected/);
  expect(source).toContain('import { sketch, plane, rect, extrude, drawing, edge, project } from "@patchwork-cad/features";');
  // A face projects the edges around it, without the one projected already.
  await pickNear(page, "face", [0, 0, 3], "extrude1");
  source = await built(page, "edge4: project(extrude1, ");
  expect(source).not.toContain("edge5:");
  await expect(overlay(page).locator(".cad-sketch__curve--projected")).toHaveCount(4);
  await expect(status(page)).toContainText("Fully constrained");
  await escape(page);

  // A line drawn from a projected corner shares its point.
  await useTool(page, "Create", "Line");
  await clickAt(page, [6, 4]);
  await clickAt(page, [8, 7]);
  source = await built(page, /line1: line\("edge\d\.(start|end)", "p1"\)/);
  await escape(page);

  // The model changes: the projection and what is drawn from it follow.
  const widened = source.replace("to: [6, 4]", "to: [7, 4]");
  await setModelSource(page, widened);
  await built(page, "to: [7, 4]");
  await expect(timelineEntry(page, "sketch2")).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  // The line is drawn from where the corner is now.
  await expect
    .poll(async () => {
      const d = (await item(page, "curve:line1").locator(".cad-sketch__stroke").getAttribute("d"))!;
      const [x, y] = d.slice(1).split(" ").slice(0, 2).map(Number);
      const box = (await overlay(page).boundingBox())!;
      const corner = await at(page, [7, 4]);
      return Math.hypot(box.x + x! - corner.x, box.y + y! - corner.y);
    })
    .toBeLessThan(1);

  // Deleted, the projection goes, and what was drawn from it stays, on a point of its own.
  const shared = /line1: line\("(edge\d)\./.exec(await modelSource(page))![1]!;
  // Clicked in its middle: a vertical line has no width to be clicked by as an element.
  const [x1, y1, x2, y2] = (await item(page, `curve:${shared}`).locator(".cad-sketch__stroke").getAttribute("d"))!.match(/[\d.]+/g)!.map(Number);
  const box = (await overlay(page).boundingBox())!;
  await page.mouse.click(box.x + (x1! + x2!) / 2, box.y + (y1! + y2!) / 2);
  await expect(palette(page)).toContainText("projected line");
  await page.keyboard.press("Delete");
  source = await built(page, /line1: line\("p2", "p1"\)/);
  expect(source).not.toContain(`${shared}:`);
  expect(source).toContain("p2: [7, 4]");
  await expect(timelineEntry(page, "sketch2")).toHaveAttribute("data-status", "ok", { timeout: 30_000 });

  // A projected edge that is gone breaks the sketch; the rest stays drawn, and the palette removes it.
  await setModelSource(page, source.replace("rect({ from: [-6, -4], to: [7, 4] })", "polygon({ bottom: [-6, -4], right: [7, -4], back: [7, 4], left: [-6, 4] })").replace("rect,", "polygon,"));
  await expect(timelineEntry(page, "sketch2")).toHaveAttribute("data-status", "broken", { timeout: 30_000 });
  const chip = palette(page).locator(".cad-editor__chip");
  await expect(chip).toContainText("missing");
  await expect(item(page, "curve:edge4").or(item(page, "curve:edge3")).first()).toBeAttached();
  await chip.getByRole("button", { name: "remove" }).click();
  await expect(timelineEntry(page, "sketch2")).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  expect(await modelSource(page)).not.toContain("edge1:");
  expect(errors).toEqual([]);
});

/** A cylinder and an empty sketch on a plane tilted about X, where the cylinder's top circle is an ellipse of semi-axes 5 and 2.5 about (0, 5.196). */
const TILTED = `import { sketch, plane, anglePlane, axis, cylinder, drawing } from "@patchwork-cad/features";
export default function main() {
  const cylinder1 = cylinder({ radius: 5, height: 6 });
  const sketch2 = sketch({ plane: anglePlane({ axis: axis("X"), angle: 60, plane: plane("XY") }), profile: drawing() });
  return { cylinder1, sketch2 };
}
`;

test("a point snapped or made coincident onto a projected ellipse is solved onto it", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await sketching(page, TILTED, "sketch2");
  await useTool(page, "Create", "Project");
  await pickNear(page, "edge", [0, 0, 6], "cylinder1");
  await built(page, /edge1: project\(cylinder1, edge\(/);
  await escape(page);

  // Positions are written back to a few digits.
  const offEllipse = ([x, y]: [number, number]) => Math.abs(Math.hypot(x / 5, (y - 6 * Math.sin(Math.PI / 3)) / 2.5) - 1);
  // A line's end snapped onto the ellipse is put on it.
  await useTool(page, "Create", "Line");
  await clickAt(page, [8, 2]);
  await clickAt(page, [5.05, 5.25]);
  let source = await built(page, /on\("p\d", "edge1"\)/);
  await escape(page);
  await expect(timelineEntry(page, "sketch2")).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  const snapped = /on\("(p\d)", "edge1"\)/.exec(source)![1]!;
  expect(offEllipse(pointIn(source, snapped))).toBeLessThan(1e-4);

  // A point made coincident with it, by the tool that puts a point on a curve.
  await useTool(page, "Create", "Point");
  await clickAt(page, [9, 8]);
  source = await built(page, /p3: \[/);
  await escape(page);
  await useTool(page, "Constraints", "Coincident");
  await clickAt(page, [9, 8]);
  await clickAt(page, [0, 2.7]);
  source = await built(page, /on\("p3", "edge1"\)/);
  await expect(timelineEntry(page, "sketch2")).toHaveAttribute("data-status", "ok", { timeout: 30_000 });
  expect(offEllipse(pointIn(source, "p3"))).toBeLessThan(1e-4);
  expect(errors).toEqual([]);
});

test("a double click selects the chain a curve is in, which Delete, X, Fix, Horizontal/Vertical and Offset take as one", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await sketching(page, CHAINS, "sketch1");
  const selected = overlay(page).locator(".cad-sketch__curve--selected");
  const isSelected = (ids: string[]) => expect.poll(() => selected.evaluateAll((els) => els.map((el) => el.getAttribute("data-item")).sort())).toEqual(ids.map((id) => `curve:${id}`).sort());
  const undo = async () => {
    await page.locator(".cad-editor__stage").focus();
    await pressMod(page, "z");
  };
  const quad = ["bottom", "right", "top", "left"];

  // A click selects the curve, a double click its chain, lines end to end up to where several go on; a click on one of them, that one.
  await clickAt(page, [5, 0.5]);
  await isSelected(["bottom"]);
  await dblclickAt(page, [5, 0.5]);
  await isSelected(quad);
  await clickAt(page, [10.5, 5]);
  await isSelected(["right"]);
  await dblclickAt(page, [-9, -1]);
  await isSelected(["ef", "fg"]);
  await dblclickAt(page, [-3, -6]);
  await isSelected(["gh"]);
  // A circle is a chain of its own.
  await dblclickAt(page, [6.5, 4]);
  await isSelected(["hole"]);
  // The empty view clears it.
  await clickAt(page, [-6, 6]);
  await isSelected([]);

  // X makes every curve of the chain a construction curve, or one no more, as the palette's Construction does.
  const construction = palette(page).getByRole("checkbox", { name: "Construction" });
  await dblclickAt(page, [5, 0.5]);
  await page.keyboard.press("x");
  let source = await built(page, /bottom: line\("a", "b", \{ construction: true \}\)/);
  expect(source.match(/construction: true/g)).toHaveLength(4);
  for (const id of quad) await expect(item(page, `curve:${id}`)).toHaveClass(/cad-sketch__curve--construction/);
  await isSelected(quad);
  await expect(construction).toBeChecked();
  await construction.click();
  source = await built(page, /^(?![\s\S]*construction: true)/);
  for (const id of quad) await expect(item(page, `curve:${id}`)).not.toHaveClass(/cad-sketch__curve--construction/);
  await page.keyboard.press("Escape");
  await isSelected([]);

  // Horizontal/Vertical takes each of its lines, one change, one undo step.
  await dblclickAt(page, [5, 0.5]);
  await useTool(page, "Constraints", "Horizontal/Vertical");
  source = await built(page, 'vertical("left")');
  for (const c of ['horizontal("bottom")', 'vertical("right")', 'horizontal("top")']) expect(source).toContain(c);
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "ok");
  await escape(page);
  await undo();
  source = await built(page, /^(?![\s\S]*(horizontal|vertical)\()/);
  expect(source).toContain("b: [10, 1]");

  // Fix goes on both curves of a chain, and off them where both are fixed.
  await dblclickAt(page, [-9, -1]);
  await useTool(page, "Constraints", "Fix/Unfix");
  source = await built(page, 'fix("fg")');
  expect(source).toContain('fix("ef")');
  await escape(page);
  await dblclickAt(page, [-9, -1]);
  await useTool(page, "Constraints", "Fix/Unfix");
  source = await built(page, /^(?![\s\S]*fix\("ef"\))/);
  expect(source).not.toContain('fix("fg")');
  expect(source).toContain('fix("a")');
  await escape(page);

  // Delete takes the chain with its points and constraints, and one undo brings it all back.
  await dblclickAt(page, [5, 0.5]);
  await page.keyboard.press("Delete");
  source = await built(page, /^(?![\s\S]*\bbottom:)/);
  expect(source).not.toMatch(/\b(right|top|left):/);
  expect(source).not.toMatch(/\b[abcd]: \[/);
  expect(source).not.toContain('fix("a")');
  expect(source).toContain('ef: line("e", "f")');
  expect(source).toContain('hole: circle("m", 1.5)');
  await isSelected([]);
  await undo();
  source = await built(page, 'bottom: line("a", "b")');
  for (const c of ['right: line("b", "c")', 'top: line("c", "d")', 'left: line("d", "a")', "a: [0, 0]", "d: [-1, 8]", 'fix("a")']) expect(source).toContain(c);

  // Offset takes a selected curve as its first pick, and copies its chain.
  await clickAt(page, [-3, -6]);
  await useTool(page, "Modify", "Offset");
  await expect(status(page)).toContainText("click where the offset passes");
  await escape(page);
  await dblclickAt(page, [5, 0.5]);
  await useTool(page, "Modify", "Offset");
  await expect(status(page)).toContainText("click where the offset passes");
  await isSelected(quad);
  await moveTo(page, [5, -2]);
  await expect(overlay(page).locator(".cad-sketch__preview-curve")).toHaveCount(4);
  await clickAt(page, [5, -2]);
  source = await built(page, /offset\(\{ \w+: "bottom", \w+: "right", \w+: "top", \w+: "left" \}, /);
  await expect(palette(page).getByRole("textbox", { name: /^offset\(/ })).toBeFocused();
  await page.keyboard.type("2");
  await page.keyboard.press("Enter");
  await built(page, /offset\(\{[^}]+\}, 2, \{ at: \[/);
  await expect(timelineEntry(page, "sketch1")).toHaveAttribute("data-status", "ok");
  await escape(page);

  // A tool in use takes clicks as its own: a double click is two of them, and picks no chain.
  await useTool(page, "Constraints", "Parallel");
  await dblclickAt(page, [-9, -1]);
  await isSelected(["ef"]);
  await expect(editorView(page)).toHaveAttribute("data-sketch-tool", "parallel");
  await clickAt(page, [-3, -6]);
  await built(page, 'parallel("ef", "gh")');
  await escape(page);
  expect(errors).toEqual([]);
});
