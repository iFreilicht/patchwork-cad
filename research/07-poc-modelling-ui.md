# PoC 2: modelling UI

The second proof of concept: the Fusion-360-like experience on top of [PoC 1](06-poc-replicad-in-patchwork.md). It tests whether "the model is code, the timeline is a view" ([02](02-model-storage.md#the-timeline-is-a-view)) holds up in use.

## Scope

- **A feature library subset** defined with `defineFeature` ([feature types](02-model-storage.md#feature-types)): a sketch with simple segments, extrude, fillet, chamfer, and one boolean (extrude's operation). Enough for M1 and M3 of the [naming benchmark](03-topological-naming.md#setup).
- **The timeline editor:** parse the code text, show recognized feature calls as timeline entries and everything else as Custom Script entries. Editing a feature's parameters in a form splices only the changed argument's source span back into the text, and code and timeline edits merge live between two users.
- **Selection and references:** pick a face or edge in the 3D view to fill a reference parameter, written as a JS expression following [03's recommendation](03-topological-naming.md#recommendation) (S5), with broken references reported in the timeline.

Sketches are edited through forms with a 3D preview, not drawn. Out of scope: sandboxing (still unsandboxed and local, as in PoC 1, see [05](05-sandboxing.md)), sketch constraints, assemblies, imports of other models, user-defined features and the full feature set.

## Implementation

### The feature library

[src/features/](../src/features/) is the package `@patchwork-cad/features`, the thin library that model files import ([portable models](02-model-storage.md#design-goal-portable-models)):

```js
import { sketch, plane, rect, circle, extrude, fillet, chamfer, edge } from "@patchwork-cad/features";

export const defaultParams = { w: 60, d: 40, h: 20, a: 30, r: 8 };

export default function main({ w, d, h, a, r }) {
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [w, d] }) });
  const extrude1 = extrude({ sketch: sketch1, distance: h });
  const sketch2 = sketch({ plane: plane("XY"), profile: circle({ center: [a, 0], radius: r }) });
  const notch = extrude({ sketch: sketch2, operation: "cut", target: extrude1, extent: "through" });
  const fillet1 = fillet({ body: notch, edges: [edge(extrude1.end, notch.side.c)], radius: 1.5 });
  const chamfer1 = chamfer({ body: fillet1, edges: [edge(extrude1.end, extrude1.side.front).beside(extrude1.side.right)], distance: 1 });
  const sketch3 = sketch({ body: chamfer1, plane: extrude1.side.front.beside(extrude1.side.right), profile: circle({ center: [w - 6, h / 2], radius: 2 }) });
  const extrude2 = extrude({ sketch: sketch3, distance: 4, operation: "join", target: chamfer1 });
  return { block: extrude2 };
}
```

- **Features** are `sketch`, `extrude` (operation `new`, `join` or `cut`; extent `distance` or `through`), `fillet`, `chamfer`, `combine` ([15](15-bodies.md#combine)), `move` and `copy`. `move({ body, x, y, z })` moves its body in place, as Fusion's Move does without "Create Copy": it consumes the body, whose faces keep their names. `copy({ body })` makes a copy: it doesn't consume its body, which stays in the result next to the copy; the copy names its faces and edges through itself ([The reference syntax](#the-reference-syntax)); hovering it shows the copy. `delay(seconds)` only waits, to try out build progress ([23](23-build-progress.md#implementation)); like `body()`, it has no form and isn't in the toolbar. Their parameter schemas live in a kernel-free module ([`schema.ts`](../src/features/src/schema.ts)), so the editor renders forms without loading replicad. Profiles are `rect`, `circle` and `polygon`, whose segment ids (`front`, `c`, or the keys of a polygon) are the origin names of the swept faces, as 03 requires. The features of [26](26-feature-completeness.md#implementation) followed: revolve, sweep, loft, Extrude's other options, shell, draft, offset face, split, hole, thread, rib, emboss, primitives, rotate, mirror, patterns and construction geometry.
- **Naming** is ported from the benchmark prototype ([`topo.ts`](../src/features/src/topo.ts), [`refs.ts`](../src/features/src/refs.ts)). The operations call OCCT's builders directly, because replicad doesn't expose their history. A history name is a structured value whose canonical print is the reference expression, so picking an entity prints its names as code.
- **A body is returned as is,** under its name: `return { block: extrude2 }` ([15](15-bodies.md#output)). replicad-evaluator treats any returned object with a `shape` as a `{ shape, name }` entry (`if (!inputShape.shape) return { shape: inputShape }`), so a body, or a list of them, shows without the tool, too; an object of them needs `Object.entries` there.
- **Failures pass through:** in the tool's lenient builds, a feature with a broken reference or a kernel failure returns its input body, and the build goes on, as a failed feature does in a CAD timeline. Run directly, a failing feature throws.
- **Every call is traced:** name, line, status, its references' resolution with suggestions, the bodies visible before it, and its time.

The tool's [`prepare.ts`](../src/cad/src/kernel/prepare.ts) adds names in memory: `const extrude1 = extrude({…})` runs as `extrude({…}, { name: "extrude1", line: 9, variable: true })`, on the same line. A feature without its own `const` (in a loop, or reassigned) gets only its line; its fallback name is `extrude@L16#1`, or an explicit `{ name: \`rib${i}\` }`. Outside the tool, features are `extrude#1`, … and references still resolve, because they point to bodies within one evaluation ([portability test](../src/features/test/portability.test.ts)).

### Two tools

[src/cad](../src/cad/) registers two tools on the datatype `cad-model`. They share Solid components and one kernel worker per tool instance as modules, which is Patchwork's own rule for tools that share code ("When two tools want the same code: Make them one package", [AGENTS.md](../.claude/skills/writing-patchwork-tools/reference/patchwork-base/AGENTS.md)). Tools share nothing but the document: `<patchwork-view tool-id="…">`, which other tools embed them with, only carries a document and a tool id, and a frame may arrange tools in any way ([research/09](09-patchwork-26-features.md#tiling-frame)). So the code editor is a pane of the editor, which keeps the error line and the edited feature's code in sync with the GUI, and only the viewer is a separate tool, for embedding and for several views of one model.

| Tool id | Name | What it is |
|---|---|---|
| `cad-model` | CAD Editor | The WYSIWYG editor: toolbar, its features in menus by group as Fusion's Solid tab has them (Create: Sketch, Extrude; Modify: Fillet, Chamfer, Combine, Move; Insert: a document, for a role; Assemble: the joints), 3D view with picking, timeline, feature dialogs, and the code editor on demand. It is the default because Patchwork opens a datatype's first listed tool by id (`@inkandswitch/patchwork-plugins`, `getFallbackTool`: `sortPlugins(plugins, "supportedDatatypes", type, "id")?.filter((tool) => !tool.unlisted)?.[0]`). |
| `cad-model-viewer` | CAD Viewer | The 3D view alone, for embedding a model, and the tool of embeds (`cad-model-embed`, [18](18-named-views.md#embeds)). |

### The editor

- **The timeline** ([`timeline.ts`](../src/cad/src/model/timeline.ts)) is derived from the source on every change with acorn ([`analyze.ts`](../src/cad/src/model/analyze.ts)): each `const x = feature({…})` statement of `main` is an entry, every run of other statements a Custom Script entry, and both are matched with the last build's trace.
- **Forms** are generated from the schemas. Scalars are expression fields (`w / 2`) that apply as they are typed whenever their text is one expression and the code still parses with it; other text, e.g. `w /` or the legacy octal `01`, is marked and never reaches the code, leaving the field drops it, and Escape restores the value from before the edit. Bodies and sketches are picked in the view, the browser or the timeline ([15](15-bodies.md#availability)), references are chips with their status and a "use suggestion" button, and a sketch has a plane and a profile form whose fields edit the nested arguments (`rect({ from: [0, 0], to: [w, d] })`).
- **Every GUI edit is a minimal splice** ([`splice.ts`](../src/cad/src/model/splice.ts)): a form edit replaces only the argument's span, a pick appends one array element, a new feature is inserted at the [timeline marker](#the-timeline-marker) (at the end: before `return`, which then returns the new body or sketch, under the key of what it replaces: [15](15-bodies.md#output)), and missing imports are added to the import line.
- **Picking:** while a reference is selected, the view rolls back to the bodies the feature works on, as Fusion's timeline does, and highlights what its references resolve to. A click asks the kernel worker for the entity's reference code. replicad's meshes identify faces and edges by `ReplicadShapeHasher.HashCode`, which maps them to the body's entities. A mesh's body is the returned body whose shape replicad-evaluator kept for it (`getShapeEntries()`, in the order of the meshes): the evaluator drops returned values it can't show, e.g. a string, which the status bar reports. Hovering, also outside of picking, is described in [12](12-hover-highlighting.md).
- **Deleting a feature** rewires the features that used its body to its input, and turns references that named it into `ref.<name>` lookups, which then report themselves as broken. Without an input (a new extrude, a `body()`), its users get the `ref.<name>` lookup, and its bodies leave the result.
- **Unused results are marked.** A body or sketch that no later feature uses and `main` doesn't return is geometry the model drops, e.g. after a feature was retargeted to an earlier body, which branches the model. The timeline greys it out, and its dialog adds it to the result. When a form changes a feature's `body` or `target`, the body it no longer uses comes back into the result unless another feature uses it.
- **Sketches show while nothing uses them.** `main` returns sketches as it returns bodies, and the view draws the returned ones as lines on the model ([14](14-edge-contrast.md#the-rendering)). A new sketch goes into the result, and an extrusion takes its place there, as Fusion hides a sketch once it is extruded. Deleting the extrusion, or switching it to another sketch, brings the old sketch back unless another feature uses it. Rolled back, the view shows the sketches that no feature before the marker used, as it shows all bodies there. replicad-evaluator can't show a sketch, so the tool hands it the result without them; run elsewhere, a returned sketch is dropped.

### The timeline marker

Each user has a marker in the timeline, as in Fusion. Entries after it are rolled back: the timeline shows them dashed and in italics, the code pane greys their lines and sets them in italics, and the 3D view shows the bodies visible before the first feature after the marker, or, if none runs after it, after the last one before it. Shapes made with replicad show there once `body()` adopts them ([11](11-adopting-shapes.md)). The editor still builds the whole model, so rolled-back features keep their status, and the worker's `rollback` serves the view. The last entry is the return ([15](15-bodies.md#the-timeline-with-lanes)), and the marker can stand on either side of it: before it, the view shows every body and sketch that no feature used; past it, at the end, what `main` returns. The marker is dragged, moved with the arrow keys, or sent to the end, past the return, with ⏭ or End. Its slot in the timeline is as wide as the stem of its drawing ([`timeline-marker.svg`](../src/cad/src/assets/timeline-marker.svg)), which is anchored to the slot above the layout, so that its head sticks out of the scrolling timeline, which would clip it. A vertical wheel turn over the timeline scrolls it sideways ([`cad-timeline`](../src/harness/e2e/tests/cad-timeline.spec.ts)).

- **New features go to the marker.** A fillet or chamfer works on the body that the next feature after the marker works on, e.g. what M3's rib loop assigns to `body`, or else on the last body before the marker, and joins its chain: every later feature and the `return` that used that body use the new feature instead (`insertFeatureAt`).
- **The marker is per user.** It is UI state ([10](10-view-state.md#storage)), so moving it changes nothing for collaborators, and the model file never contains it.
- **It is anchored to the entry after it:** an automerge cursor on that entry's first character, with move semantics `"after"`. When text is deleted, the cursor moves to the next surviving character. So when another user deletes entries on both sides of the marker at once, it stays between the surviving neighbours (`markerPosition`, tested in [`reorder.test.ts`](../src/cad/test/reorder.test.ts) and [`cad-timeline`](../src/harness/e2e/tests/cad-timeline.spec.ts)). A cursor that is lost because the whole text was replaced falls back to the entry's variable name. Before the return, the cursor is on the return statement (or `main`'s closing brace); past it, at the end, there is no marker in the stored state.
- **Greyed code keeps its contrast.** The syntax tokens get `filter: grayscale(1)`, which keeps each token's luminance. Only the tokens: a filter on the line would grey the marks of related code around them, too, which are therefore drawn with the lowest precedence, as the outer elements. `cad-timeline` checks in light and dark mode that no token drops below 4.5:1, or below its own contrast where the theme's colour is lower. Patchwork's light theme has tokens at 2.9:1, which the grayscale raises to 3.4:1.

### Reordering

Entries are dragged in the timeline. A feature moves Fusion-style ([`moveEntry`](../src/cad/src/model/splice.ts)): it leaves its chain of bodies, so whatever used its result uses its input, and it joins the chain at its new place, working on the version of the body there. Moving M1's chamfer before the fillet makes the chamfer work on `notch`, the fillet on `chamfer1`, and the sketch and boss on `fillet1`. A sketch's `body:` becomes the version at its new place. The statement's text moves as it is, in one change.

- **Dependencies bound a move** ([`deps.ts`](../src/cad/src/model/deps.ts)). A use of another entry's name is either a version use (`body:`, `target:`, a returned identifier), which the move rewires, or a hard one (`sketch:`, a reference such as `notch.side.c`, Custom Script code), after which the entry has to stay. A version use is hard, too, when the body it names has no input to rewire to, e.g. a new extrude, and nothing moves before the start of a chain it works on. The timeline marks drops outside this range, and the status bar says which entry blocks them, so no move causes a `ReferenceError`.
- **Custom Script entries move verbatim,** and only if a trial build of the moved code, run by the worker without meshing (`check`), neither fails where the current build doesn't nor breaks more features.
- **Dependencies are shown:** hovering, dragging or opening an entry outlines it and underlines its code; its dependencies and dependents get thin coloured borders and underlines, and their lines a bar in a gutter of their own (a bar in the line would be greyed with the lines past the marker). Dashed marks are links a move rewires; on a related entry past the marker, this wins over the marker's dashes.
- **A drop line** of its own in the timeline shows where a dragged entry goes, red where it can't. In the gap of the marker, it goes before or after the marker, so an entry can also be dropped onto the other side of the marker in place, which moves only the marker. Drops are found in the layout of the drag's start, which the line doesn't shift. Dropping an entry where it was changes nothing.

A move merges with concurrent edits as the deletion and insertion of text it is (`reorder.test.ts`). An edit of another statement arrives. An edit inside the moved statement is left behind where the statement was, because Automerge keeps an insertion whose surrounding text was deleted, and the code doesn't parse until someone removes it. Two users moving the same feature at once leave its statement twice, a redeclared `const` that doesn't parse either. Both are visible as a syntax error, and they are properties of merging text, not of the editor.

### The ViewCube

Both tools' 3D view ([`Viewer.tsx`](../src/cad/src/components/Viewer.tsx), [`ViewCube.ts`](../src/cad/src/components/ViewCube.ts)) has a translucent ViewCube in its top-right corner, with Home, a perspective/orthographic toggle and a collapse toggle in the free corners of its square. Collapsed, only the collapse toggle stays; the cube starts expanded in the editor and collapsed in the viewer, and the state isn't stored. Feature dialogs open top left, as in Onshape, so that the cube stays usable while picking. Z is up, Front looks along +Y, Right along −X and Top along −Z. A click on one of its 26 regions (6 faces, 12 edges, 8 corners) turns the camera to look from that region's direction (each axis −1, 0 or 1) around the orbit target; Home looks from front, right and above and frames the model ([20](20-view-framing.md)). Both move the camera in an animation, as does applying a stored camera to an open view; a view that opens shows its camera at once. A model that leaves the view or shrinks to less than half is reframed along the camera's current direction, so an edit never turns the view ([20](20-view-framing.md#when-the-geometry-changes)). The e2e specs set views by clicking the cube ([`cad-viewcube.spec.ts`](../src/harness/e2e/tests/cad-viewcube.spec.ts)); they wait for the turn's end, which the view marks with `data-turning`. Dragging the cube orbits, as dragging the view does ([18](18-named-views.md#in-the-editor)).

### Viewport input

three's `OrbitControls` listens for the wheel on the canvas alone (`this.domElement.addEventListener( 'wheel', this._onMouseWheel, { passive: false } );`), so a wheel or pinch over anything drawn on the view, e.g. a sketch's dimensions, curves and glyphs, a pin, the ViewCube or an embed's controls, never reached it. Chrome and Firefox send a pinch on a touchpad as a `wheel` event with `ctrlKey` set ("Zooming actions using the wheel or trackpad also fire `wheel` events (with `ctrlKey` set to true)", [MDN](https://developer.mozilla.org/en-US/docs/Web/API/Element/wheel_event)), which zooms the page unless a handler cancels it ("If the event is canceled, no scrolling or zooming is performed"). Safari sends it as `gesturestart`, `gesturechange` and `gestureend`, "a proprietary interface specific to WebKit" ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/GestureEvent)), whose `scale` has "Values above 1.0 indicate an outward unpinch (zoom in)".

[`viewportInput.ts`](../src/cad/src/components/viewportInput.ts) has one listener on the view's root, the element that holds the [`Viewer`](../src/cad/src/components/Viewer.tsx)'s canvas and everything laid over it (the editor's stage, the viewer tool's root, an embed's stage), so that what is added later is covered without a line of its own. It handles an event after its target has, and nothing outside the root, where the page zooms as always.

- **Over the canvas,** OrbitControls handles the event, and a pinch it doesn't, e.g. during a joint drag, is cancelled.
- **Over what is drawn on the view,** an event that nothing cancelled is cancelled and sent to the canvas as a new `wheel` event with the same position, deltas and modifiers, which OrbitControls handles as one made there: the same zoom as over the bare canvas, once, as the original goes no further. An element that takes the wheel itself cancels it, e.g. the track of [`Scrolled`](../src/cad/src/components/Scrolled.tsx) ([21](21-embedding.md#annotation)), and is left alone.
- **Over what scrolls or is typed in,** i.e. an element with `overflow` `auto` or `scroll` that overflows, an input, a select or an editor, a wheel is left to it, and a pinch is the view's.
- **Over another tool's view,** a `<patchwork-view>` such as a document edited in place or an annotation's, the events are the tool's, as before ([22](22-document-canvases.md#the-experiment)): tldraw zooms and pans by them. A pinch that the tool leaves alone is cancelled, which keeps the page from zooming and does no more.
- **Safari's gesture events** are cancelled as a pinch is, and the spread of the fingers, the `scale` since the last event, is sent to the canvas as wheel events that dolly by that factor (`0.95 ** (zoomSpeed * |deltaY| / 100)`, OrbitControls' step). They aren't sent if the same pinch also came as wheel events, which zoom by themselves, or while fingers touch the screen, which OrbitControls follows with its own touch handling. Playwright's WebKit has no gesture events (`GestureEvent` is a stub whose instances aren't events), so the spec dispatches events with their names and fields; a real Safari pinch is untested.

The viewer tool's status bar lies in its root, so a pinch there is the view's too; an embed's and the editor's status bars, the timeline, the toolbar, the code pane and the sidebars aren't.

Tested in Chromium, Firefox and WebKit by [`cad-viewport-input`](../src/harness/e2e/tests/cad-viewport-input.spec.ts): the browser's `defaultPrevented` after dispatch, which is what stops a page from zooming (a headless browser doesn't), and the camera's change, for a pinch and a wheel over a sketch's dimension, curve, point and glyph, the ViewCube, a model's pin, an annotation dialog and the viewer tool's pin, each equal to the change over the bare canvas, and over a viewer nested in an annotation; the browser's own wheel events with Control held; gesture events; a wheel over a scrolling dialog and a field staying theirs, and a pinch over them and over an annotation's text document cancelled and not sent; the timeline and toolbar left to the page; and a tldraw drawing in an annotation and edited in place zooming and panning by the browser's events, with none sent.

## Results

The "done when" scenario is the spec [`cad-collab`](../src/harness/e2e/tests/cad-collab.spec.ts), which passes in Chromium, Firefox and WebKit, with [`cad-editor`](../src/harness/e2e/tests/cad-editor.spec.ts), [`cad-tools`](../src/harness/e2e/tests/cad-tools.spec.ts) and PoC 1's specs:

- User A builds M1 in the WYSIWYG editor while user B writes code in the editor's code pane. B writes the block and the notch. A adds the fillet, the chamfer, the sketch on the split front face and the boss through the toolbar, forms and picks, while B types above A's open dialog.
- B moves the notch and makes the block taller in code, and every reference still resolves. Then A deletes the notch: the fillet and the sketch report broken references, and the sketch's suggestion fixes it.
- For M3, B writes the base, the upright and the ribs in a loop. A picks the inner corner edge's pieces between the ribs, the top edge and the merged back face. The references survive moving the rib and adding a second one.

### Text vs. AST editing

**Read the AST, write text.** The editor parses with acorn and splices the argument's span. An experiment ([`merge.test.ts`](../src/cad/test/merge.test.ts)) changes a fillet radius from 1.5 to 2 three ways and merges each with a concurrent edit by another user:
- **splice:** the editor's way
- **recast:** reprints only the changed nodes, applied with `updateText`
- **astring:** prints the whole program from the AST, applied with `updateText`

| concurrent edit | splice | recast | astring |
|---|---|---|---|
| comment above, other argument of the call, comment in the call | ✓ | ✓ | ✓, but 60 other lines change and the file's comment is lost |
| another line reformatted | ✓ | ✓ | the reformatting is lost |
| the same argument (radius 3) | `23` | `32` | `2 3`, doesn't parse |

- **Splicing is as good as reprinting changed nodes,** without recast or a diff. Printing the whole program reformats the file, so it is ruled out.
- **Concurrent edits of the same argument still merge character by character** into a valid but wrong value (`23`). 02 accepts such conflicts as "visible and fixable", but nothing flags this one.

### Feature identity across re-parses

**An automerge cursor, with the variable name as a fallback.** The open dialog is anchored with `getCursor` at its call. `cad-tools` checks that it stays open on its feature while another user renames the variable everywhere or inserts a feature above it; a name-based identity would close on the rename. A cursor is lost when the whole text is replaced (assigning `content` instead of splicing, e.g. a tool rewriting the file; checked in `merge.test.ts`), so the dialog then falls back to the variable name, which `cad-tools` also checks.

The same spec found that identity is not only about the dialog. The form re-rendered its inputs after every build, because each re-parse creates new entry objects. Firefox dropped what the user was typing when a build finished; Chromium commits a removed input on blur. Inputs are now keyed by the feature type's parameters, and the spec checks that the input survives a build.

### The reference syntax

What the GUI writes for M1 and M3:

```js
edge(extrude1.end, notch.side.c)
edge(extrude1.end, extrude1.side.front).beside(extrude1.side.right)
edge(upright.side.back, upright.start).beside(ref.rib0.end)
any(base.side.front, upright.side.front)
edge(lid.plate.end, lid.plate.side.front)
```

- **Feature variables, with `ref.<name>` as a fallback.** Variables keep the file portable and make renames carry over. `ref.rib0` names features that have no variable, e.g. those an explicit `{ name }` names in a loop.
- **A copy names its faces through itself.** `copy` copies a body; the copy's faces are named by the copy, then the names they have in the original: `lid.plate.end`, a copy of a copy `lid2.lid.plate.end`. A copy and its original, or two copies, have no names in common, so a pick, a hover or a collaborator's highlight on one doesn't reach the other, and a reference into a copy only mentions the copy's variable. A feature whose name is a property of bodies (`end`, `side`, `face`, `name`, …) or isn't an identifier is reached through `of`, `lid.of("end").side.front`. Renames switch between the two forms. Pieces stay suffixes, `lid.plate.side.front.beside(lid.plate.side.right)`. A copy's faces are owned by the copy ([12](12-hover-highlighting.md)), so hovering the original's features doesn't highlight the copy.
- **A deleted feature is a problem for references.** Deleting a feature in code makes every reference to it a `ReferenceError`, so the whole model fails, although a reference only names history. The editor's delete therefore rewrites them to `ref.notch`, which reports itself as broken with a suggestion, as the benchmark expects.
- **Pieces are named by the faces they touch** (`beside`), with numbers only where nothing tells them apart, and the geometric check is one point per reference that the editor keeps beside the code, not in it ([24](24-piece-names.md#implementation)). S5's cross-check compared all sibling pieces' centroids at pick time; the point is the picked entity's, and the check takes the piece nearest to it. Rerun through the library's code path ([`bench.test.ts`](../src/features/test/bench.test.ts)), M1 and M3 have no reference silently wrong, and 7 of 54 cells reported, all with a right suggestion. A suggestion stays the user's choice: when an entity is really gone, the nearest one is still offered.
- **Blends name more faces than they were asked for.** A chamfer or fillet propagates along tangent edges, and OCCT reports the faces this creates as `Generated` from the edges of the chain, not from the picked edge. M1's chamfer meets the notch's fillet that way. Naming now asks every input edge, and a test checks that every face and edge of M1 and M3 has a name ([`names.test.ts`](../src/features/test/names.test.ts)).

### Collapsed timelines

**A Custom Script entry lists the features the build ran inside it.** It matches trace entries by source line, so M3's rib loop shows `✎ sketch@L13#3` and `⬆ rib0`. That is where references into it come from: a pick on a rib prints `ref.rib0`. Features without a stable name can still be picked, but their fallback name depends on the source line, so a reference to them breaks when lines move. They should be named explicitly. A new fillet or chamfer from the toolbar works on what `main` returns, so it also builds on bodies a Custom Script made. Selecting a Custom Script entry opens the code editor at its lines: they are marked, and the editor takes the focus with the cursor at their start. The mark goes with the next click, key or loss of focus in the editor; "Edit code" in a feature's dialog or context menu works the same way.

### Rebuild performance

**A full re-run per edit is fast enough for these parts.** Medians of 10 builds, edit to mesh, measured with [`cad-measure-features`](../src/harness/e2e/tests/cad-measure-features.spec.ts) (`CAD_MEASURE=1`, one worker) on an Apple Silicon Mac; in brackets the part of the features' time spent on naming:

| ms | Chromium | Firefox | WebKit |
|---|---|---|---|
| M1, replicad only (PoC 1) | 29.5 | 120 | 44 |
| M1, library | 21.3 (3.5) | 80 (5) | 32 (5) |
| M3, library | 22.5 (5.9) | 79 (10) | 34 (9) |
| M3, library, 3 ribs | 41.2 (14.5) | 145 (26) | 57 (22) |

Naming grows fastest with the part's size, from 22 % (M1) to 40 % (M3 with 3 ribs) of the features' time in Chromium, because it matches entities pairwise with `IsSame`. That is the first thing to make faster, by matching through hash maps; these parts don't need per-feature caching, which slower models do ([25](25-feature-caching.md)).

## Open

- **Bodies are versions, the timeline is an order.** Each feature result is a fixed version of a body, and `body:`/`target:` name a version, while references name a body's history (`plate.side.left`) and survive inserting features. The editor inserts and moves features at a position and relinks the chain, as Fusion does with its one changing body per name ([the timeline marker](#the-timeline-marker), [reordering](#reordering)). Whether `body:` should name a body's history instead, or whether models should reassign a variable, is a question of mental models, to be answered by implementing them too and trying them with users.
- The marker is per user; a way to commit it for everyone, e.g. by changing what `main` returns, is open.
- A concurrent edit inside a moved statement, or a concurrent move of the same feature, leaves code that doesn't parse ([reordering](#reordering)).
- Concurrent edits of the same argument merge into a valid wrong value, unflagged.
- Fallback names of unnamed features in loops depend on source lines.
- The editor never shows a feature's own preview while its references are being picked, because the view is rolled back then.
- Expression scope ([02](02-model-storage.md#consequences)): forms accept any expression; nothing restricts the names it uses.
- User-defined features, whose schemas would have to be loaded in the sandbox ([02](02-model-storage.md#feature-types)).
