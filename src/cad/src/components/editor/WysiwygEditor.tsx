import { createEffect, createMemo, createSignal, ErrorBoundary, Match, on, onCleanup, Show, Switch, untrack, type Component } from "solid-js";
import { makesDatum, sweepsProfile } from "@patchwork-cad/features/schema";
import type { DocHandle } from "@automerge/automerge-repo";
import { bindUndo } from "@patchwork-cad/undo";
import type { GeometryExport, MeshedShape, ShownSketch } from "../../kernel/protocol.ts";
import type { Span } from "../../model/analyze.ts";
import { ownersOf, type Entry, type FeatureEntry } from "../../model/timeline.ts";
import type { CadModelDoc, CameraState, NamedView } from "../../types.ts";
import { CodeEditor, type RelatedSpan } from "../CodeEditor.tsx";
import { createModel, faceRefs, modelAttributes } from "../createModel.ts";
import { StatusBar } from "../StatusBar.tsx";
import { Viewer, type Entity, type Highlight, type ShownCanvas, type ViewerApi, type ViewerProps } from "../Viewer.tsx";
import { createEntityName } from "../entityName.ts";
import { CodeDialog, FeatureDialog, type ModelParam } from "./FeatureDialog.tsx";
import { paramsOfModel } from "../../model/params.ts";
import { createEditor, type Selectable } from "./state.ts";
import { Timeline } from "./Timeline.tsx";
import { Toolbar, TOOL_KEYS } from "./Toolbar.tsx";
import { createUiState } from "../uiState.ts";
import { createPeerHighlights, joinPresence, peerMarkers } from "../presence.ts";
import type { TimelinePeer } from "./Timeline.tsx";
import { createEmbed } from "../embed.ts";
import { createNamedViews } from "../namedViews.ts";
import { createComments } from "../comments.ts";
import { createEntityComments } from "../entityComments.tsx";
import { createPins } from "../pins.tsx";
import { createFeatureHighlights } from "../featureHighlights.ts";
import { createBodies, type BodyRow } from "./bodies.ts";
import { Browser, ResultDialog, ViewDialog, viewItems, type BrowserPeer, type ViewsSection } from "./Browser.tsx";
import { Menu, type MenuItem } from "./Menu.tsx";
import { createConfigurations } from "../configurations.ts";
import { createJointDrag } from "./jointDrag.ts";
import { createSketchMode } from "./sketchMode.ts";
import { createSketchTools } from "./sketchTools.ts";
import { createWriteBack } from "./writeBack.ts";
import { SketchOverlay } from "./SketchOverlay.tsx";
import { SketchPalette } from "./SketchPalette.tsx";
import { createParams } from "./parameters.ts";
import { ParamsDialog } from "./ParamsDialog.tsx";
import { createDocumentInfo } from "../documentInfo.ts";
import { annotationRowId, canvasRowId, createDocuments, type DocumentRow } from "./documents.ts";
import { ANCHOR_PICK, DocumentDialog, InsertDialog } from "./DocumentDialog.tsx";
import { createInserts, type PendingInsert } from "./inserts.ts";
import { UNDO_IGNORE } from "../../model/locks.ts";
import { migratePieces } from "./migration.ts";
import { getRegistry, type ToolDescription } from "@inkandswitch/patchwork-plugins";
import { createAnnotationStore, placeAnnotations } from "../annotations.tsx";
import { HOME } from "../../model/views.ts";
import { createCanvasImages, createCanvasStore, onFace, placeCanvases, placeNewCanvas } from "../canvases.ts";
import { canvasCorners, centredAt, storedPlacement, toPlane } from "../../model/canvases.ts";
import { headsOf, withHeads, withoutHeads } from "../imports.ts";
import { DEFAULT_DOCUMENT_ASPECT, DOCUMENT_PX, fitCamera, isTldraw, tldrawBounds } from "../documentCanvases.ts";
import { onPlane } from "../../model/canvases.ts";
import type { DocumentCamera, StoredCanvas } from "../../types.ts";
import { CANVAS_PICK, createCalibration } from "./CanvasFields.tsx";
import { chosenRegions, sketchVariable, toggleRegion } from "./regions.ts";
import { changedSketches } from "../progress.ts";

const EDITOR_TOOL_ID = "cad-model";
/** Experiment: a view of tldraw documents without UI or background, for canvases (research/22-document-canvases/tldraw-view). */
const CANVAS_VIEW_TOOL_ID = "tldraw-canvas-view";

/** The source span of a feature's parameter value, or an empty span. */
const spanOf = (entry: FeatureEntry, key: string): [number, number] => {
  const p = entry.call.props?.find((x) => x.key === key);
  return p ? [p.value.start, p.value.end] : [0, 0];
};

/**
 * The Fusion-like editor (tool `cad-model`, the default): toolbar, 3D view, timeline and feature
 * dialogs on one kernel worker; the shared code editor opens next to it on demand.
 */
/** What a host that draws the model itself (a scene) can ask of the editor. */
export interface EditorControls {
  /** One step of Escape: stop picking, editing in place or calibrating, else handle the sketch or close the selection; false if there was nothing to do. */
  escape(): boolean;
}

export interface WysiwygEditorProps {
  handle: DocHandle<CadModelDoc>;
  element: HTMLElement;
  /**
   * The 3D view, in place of the built-in one, e.g. one that draws the model in a scene. With it the
   * editor lays its panels over the host's view, its own stage cell left clear, and leaves Escape to
   * the host, which calls `escape()` of the controls it is handed, and the undo: the editor binds none of
   * its own, and the host records what it writes through the `handle` it gives (e.g. a scene's undo).
   */
  viewer?: Component<ViewerProps> | undefined;
  /** Input surface beneath the editor when a host draws the model. */
  hostPort?: HTMLElement | undefined;
  onControls?: ((controls: EditorControls) => void) | undefined;
}

export function WysiwygEditor(props: WysiwygEditorProps) {
  const ui = createUiState(props.element, props.handle.url);
  // The parameters this user shows the model with: a configuration and values they try (research/17).
  const [code, setCode] = createSignal(props.handle.doc()?.content ?? "");
  const onCode = () => setCode(props.handle.doc()?.content ?? "");
  props.handle.on("change", onCode);
  onCleanup(() => props.handle.off("change", onCode));
  const params = createParams(props.handle, code, createConfigurations(props.handle), ui);
  // The editor alone writes locks of the documents the model follows (research/21, "Following and pinning").
  // Building up to the marker (research/23): the line of the first timeline entry past it.
  const [stopAt, setStopAt] = createSignal<number>();
  const model = createModel(props.handle, params.shown, { writeLocks: true, writePoints: true, stopAt });
  const editor = createEditor(props.handle, model, ui);
  const joints = createJointDrag(editor, params, model);
  createEffect(() => {
    const entry = ui.buildToMarker() ? editor.timeline().entries[editor.marker()] : undefined;
    setStopAt(entry ? editor.source().slice(0, entry.span.start).split("\n").length : undefined);
  });
  const documentInfo = createDocumentInfo();
  // Documents shown at places on the model (research/21, "Annotation"); where they show is placed with the view, below.
  const annotationStore = createAnnotationStore(props.handle);
  // Images on planes, to trace or compare (research/21, "Canvas"); where they are is placed with the view, below.
  const canvasStore = createCanvasStore(props.handle);
  const canvasImage = createCanvasImages(documentInfo, () => canvasStore.list().map((c) => c.image));
  const documents = createDocuments({
    handle: props.handle,
    editor,
    model,
    configurations: params.configurations.list,
    annotations: annotationStore,
    canvases: canvasStore,
    canvasImage,
    onShow: (id) => showAnnotation(id),
    info: documentInfo,
    element: props.element,
  });
  // Documents dropped, pasted or inserted (research/21, "Dropping, pasting, inserting").
  const inserts = createInserts({
    handle: props.handle,
    editor,
    model,
    documents,
    params,
    annotations: annotationStore,
    anchorOf: (...a) => annotations.anchorOf(...a),
    faceAt: (x, y) => viewer?.faceAt(x, y),
    pointAt: (x, y) => viewer?.pointAt(x, y),
    canvases: canvasStore,
    placeCanvas: (face, anchor, point) => placeNewCanvas(shown(), face, anchor, point),
    info: documentInfo,
    element: props.element,
    // A host's view lets the pointer through to the host: its place is the stage cell.
    hostView: props.viewer ? () => stage : undefined,
  });
  const bodies = createBodies(editor, ui);
  const resultHovered = editor.resultHovered;
  const presence = joinPresence(props.element, props.handle, "editor");
  migratePieces(props.handle, model, presence.alone);
  const comments = createComments(props.element, props.handle);
  // Comments, Patchwork's metadata (`@…`) and the locks aren't undone (research/16-undo-redo.md).
  // A host with its own view keeps the undo too: its writes reach the host through the handle it gives (EditorControls).
  const undo = props.viewer ? undefined : bindUndo(props.element, props.handle, { ignore: UNDO_IGNORE });
  onCleanup(() => undo?.unbind());
  // Drawings' solved positions go into their code after this tab's edits (research/28, "Writing back"); typing is what the code pane has focus for.
  // Scene records each write as a separate step, so write-back needs the local undo's amend support.
  if (undo) createWriteBack({ handle: props.handle, model, undo: undo.manager, typing: () => !!document.activeElement?.closest(".cad-model__code") && props.element.contains(document.activeElement) });
  const codeOpen = ui.codeOpen;
  const setCodeOpen = ui.setCodeOpen;

  // The camera: the one this user last left, a named view gone to, and the one shown now (research/18-named-views.md).
  let viewer: ViewerApi | undefined;
  /** The view's API as a signal, for what is drawn over it, e.g. the sketch mode's drawing. */
  const [viewerApi, setViewerApi] = createSignal<ViewerApi>();
  /** A named view gone to, as a new object each time, which the view applies even if it showed it before. */
  const [goTo, setGoTo] = createSignal<CameraState>();
  /** The camera as the view last reported it, or as this editor moved it to a named view. */
  const [camera, setCamera] = createSignal<CameraState>();
  // A host with its own view keeps its camera: the editor neither stores it per user nor opens at the stored one.
  const saveCamera = (view: CameraState) => {
    setCamera(view);
    if (!props.viewer) ui.setView(EDITOR_TOOL_ID, view);
  };
  const storedCamera = () => (props.viewer ? undefined : ui.view(EDITOR_TOOL_ID));
  /** The Home view or a configuration is hovered in the browser: the ViewCube's Home button or the parameters entry show it. */
  const [homeHovered, setHomeHovered] = createSignal(false);
  const [configurationHovered, setConfigurationHovered] = createSignal(false);
  const views: ViewsSection = {
    views: createNamedViews(props.handle),
    camera() {
      // Read for making or updating a view, which is then where the camera is.
      const now = viewer?.camera();
      if (now) setCamera(now);
      return now;
    },
    current: () => camera() ?? storedCamera(),
    goTo(view: NamedView) {
      setGoTo({ ...view.camera });
      saveCamera(view.camera);
    },
    goHome: () => viewer?.home(),
    homeCamera: () => viewer?.homeCamera(),
    setHomeHovered,
    embed: (view) => createEmbed(props.handle, { view }),
  };

  // The sketch mode (research/28): a drawing edited in the view, looking at its plane.
  const checkpoint = () => undo?.manager.checkpoint();
  const sketchMode = createSketchMode({
    editor,
    model,
    viewer: () => viewer,
    goTo: (camera) => {
      setGoTo({ ...camera });
      saveCamera(camera);
    },
    checkpoint,
  });
  // Its tools (research/28, "Drawing and constraining").
  const sketchTools = createSketchTools({ editor, mode: sketchMode, checkpoint });

  // The selection (research/19-selection.md): a selected view or configuration that is deleted, e.g. by a collaborator, is no longer selected.
  const selectedView = () => {
    const s = editor.selection();
    return s?.kind === "view" ? viewItems(views.views).find((v) => v.id === s.id) : undefined;
  };
  const selectedDocument = () => {
    const s = editor.selection();
    return s?.kind === "document" ? documents.rows().find((r) => r.id === s.id) : undefined;
  };
  createEffect(() => {
    const s = editor.selection();
    if ((s?.kind === "view" && !selectedView()) || (s?.kind === "configuration" && s.id && !params.configurations.list().some((c) => c.id === s.id))) editor.select(undefined, "dialog");
    // A document no longer imported, e.g. removed by a collaborator; not while the code doesn't parse, when the list is its last valid state,
    // nor before the list has followed an edit of the code.
    if (s?.kind === "document" && !selectedDocument() && !editor.syntaxError() && editor.source() === (props.handle.doc()?.content ?? "")) editor.select(undefined, "dialog");
  });
  // A configuration selected is the one the model is shown with, also when that changes in the dialog or by "+" in the browser.
  createEffect(
    on(
      () => params.selected()?.id ?? "",
      (id) => {
        const s = untrack(editor.selection);
        if (s?.kind === "configuration" && s.id !== id) editor.select({ kind: "configuration", id }, "dialog");
      },
    ),
  );
  /**
   * What the open dialog shows, kept after it closes: a field's blur, which Chrome sends when the
   * dialog is removed, reads it then, and Match's own accessor throws after the Match has switched.
   */
  const dialogEntry = createMemo<FeatureEntry | undefined>((previous) => editor.open() ?? previous);
  /** The selected Custom Script or body(), which has no form, only its code's dialog. */
  const codeEntry = () => {
    const index = editor.selectedIndex();
    const entry = index === undefined || editor.open() ? undefined : editor.timeline().entries[index];
    return entry && index !== undefined ? { entry, index } : undefined;
  };
  const dialogCode = createMemo<ReturnType<typeof codeEntry>>((previous) => codeEntry() ?? previous);
  const dialogView = createMemo<ReturnType<typeof selectedView>>((previous) => selectedView() ?? previous);
  const dialogDocument = createMemo<DocumentRow | undefined>((previous) => selectedDocument() ?? previous);
  const dialogInsert = createMemo<PendingInsert | undefined>((previous) => inserts.pending() ?? previous);
  /** The documents an entry uses, with their titles, for "Edit ‹document›". */
  const documentsOf = (index: number) => editor.documentsOf(index).flatMap((id) => {
    const row = documents.rows().find((r) => r.id === id);
    return row ? [{ id, title: documents.title(row) }] : [];
  });
  // Picking a document for a field happens in the browser's documents, which open for it.
  createEffect(() => {
    if (editor.pickTarget()?.kind === "document" && !untrack(ui.browserOpen)) ui.setBrowserOpen(true);
  });
  const documentPickStatus = () => (editor.pickTarget()?.kind === "document" ? "Select a model in Models & Code, or drop one on Model" : undefined);
  /** The parameters of the model the code imports as `local`, from its code, for model()'s dialog (research/27, "Other models as parts"). */
  const modelParams = (local: string): ModelParam[] | undefined => {
    const module = documents.rows().find((r) => r.statements.some((s) => s.name === local))?.module;
    return module?.kind === "js" ? paramsOfModel(module.code) : undefined;
  };
  /** Which table of the Parameters dialog was used last: the code pane scrolls to its code. */
  const [paramsSection, setParamsSection] = createSignal<"params" | "derived">("params");
  const [codeFocus, setCodeFocus] = createSignal<Span>();
  const [pickError, setPickError] = createSignal<string>();
  const pick = (entity: Parameters<typeof editor.pick>[0]) => {
    setPickError(undefined);
    // The sketch mode's Project takes the model's edges, and the edges of a face (research/28, "Projected geometry").
    if (sketchTools.tool() === "project") return void project(entity);
    // While features are picked, a face picks the feature that made it (research/26, "Patterns of features").
    if (editor.pickingFeature()) {
      const name = entity.kind === "face" ? creatorOf(entity) : undefined;
      if (name) editor.setNotice(editor.pickVersion(name));
      else setPickError("no feature before this one made that face");
      return;
    }
    // A face picked for a canvas puts it on the face, centred on it (research/21, "Canvas").
    const canvas = selectedDocument()?.canvas;
    if (editor.pickTarget()?.param === CANVAS_PICK && canvas) {
      editor.setPickTarget(undefined);
      const shape = shown().find((s) => s.body === entity.body);
      if (entity.kind !== "face" || !shape) return;
      void model.engine.pick(entity.body, "face", entity.index).then(
        ({ code, ref }) => {
          const placed = ref && code ? onFace(shape, entity.index, annotations.anchorOf(entity, ref, code)) : undefined;
          // Its image centred there, as far as it is drawn.
          const image = placedCanvases().find((c) => c.canvas.id === canvas.id)?.image;
          if (placed) canvasStore.update(canvas.id, { plane: placed.plane, ...(image ? storedPlacement(centredAt(image.placement, image.box, placed.center)) : {}) });
          else setPickError(ref && code ? "the face isn't planar" : "it has no reference");
        },
        (error: unknown) => setPickError(String((error as Error)?.message ?? error)),
      );
      return;
    }
    // A face or edge picked for an annotation pins it there (research/21, "Annotation").
    const target = editor.pickTarget()?.param;
    const annotation = selectedDocument()?.annotation;
    if ((target === ANCHOR_PICK.face || target === ANCHOR_PICK.edge) && annotation) {
      editor.setPickTarget(undefined);
      if (entity.kind !== "face" && entity.kind !== "edge") return;
      model.engine.pick(entity.body, entity.kind, entity.index).then(
        ({ code, ref }) => (ref && code ? annotations.setAnchor(annotation.id, annotations.anchorOf(entity, ref, code)) : setPickError("it has no reference")),
        (error: unknown) => setPickError(String((error as Error)?.message ?? error)),
      );
      return;
    }
    editor.pick(entity).catch((error: unknown) => setPickError(String((error as Error)?.message ?? error)));
  };

  /** Projects the edge picked, or the edges around the face picked, into the sketch being edited. */
  const project = (entity: Parameters<typeof editor.pick>[0]) => {
    // The sketch names the body by its variable.
    if (!model.trace().some((t) => t.variable && (t.result === entity.body || t.names?.includes(entity.body)))) return sketchTools.refuse(`${entity.body} has no variable in the code, so the sketch can't name it`);
    const name = editor.sketching();
    const refs = entity.kind === "edge" ? model.engine.pick(entity.body, "edge", entity.index, entity.point).then(({ code }) => (code ? [code] : [])) : model.engine.outline(entity.body, entity.index);
    refs.then(
      (codes) => editor.sketching() === name && sketchTools.tool() === "project" && sketchTools.project(entity.body, codes),
      (error: unknown) => sketchTools.refuse(String((error as Error)?.message ?? error)),
    );
  };

  /** The names of the features the last build ran in timeline entries. */
  const ran = (entry: Entry) => (entry.kind === "feature" ? (entry.trace ? [entry.trace.name] : []) : entry.features.map((f) => f.name));
  /**
   * The state at the timeline marker, if it isn't at the end: the bodies visible before the first
   * feature that runs after it, or else after the last one before it, or else none.
   */
  const atMarker = (): { feature: string; after: boolean } | "nothing" | undefined => {
    const entries = editor.timeline().entries;
    const marker = editor.marker();
    // Past the return, the view shows what main returns.
    if (marker > entries.length) return undefined;
    const next = entries.slice(marker).flatMap(ran)[0];
    if (next) return { feature: next, after: false };
    const previous = entries.slice(0, marker).flatMap(ran).at(-1);
    return previous ? { feature: previous, after: true } : "nothing";
  };
  // While a reference is picked, the view rolls back to the bodies the feature works on, as in
  // Fusion's timeline; the feature's resolved references are highlighted there. Otherwise it shows
  // the model at the timeline marker.
  const rollbackTo = () => {
    const entry = editor.open();
    // In the sketch mode, the model as it is at the sketch, as if the marker stood just after it (research/28, "The sketch mode").
    const sketching = editor.sketching();
    if (sketching !== undefined && entry?.trace) return { feature: entry.trace.name, after: true };
    return editor.pickTarget() && entry?.trace ? { feature: entry.trace.name, after: false } : atMarker();
  };
  const rollbackKey = () => JSON.stringify(rollbackTo() ?? null);
  const [rolledBackTo, setRolledBack] = createSignal<{ shapes: MeshedShape[]; sketches: ShownSketch[] }>();
  createEffect(() => {
    const to = rollbackTo();
    const key = rollbackKey();
    model.last();
    if (!to || to === "nothing") {
      setRolledBack(to ? { shapes: [], sketches: [] } : undefined);
      return;
    }
    model.engine.rollback(to.feature, to.after).then(
      (state) => rollbackKey() === key && setRolledBack(state),
      () => setRolledBack(undefined),
    );
  });
  const rolledBack = () => rolledBackTo()?.shapes;
  /**
   * What the view would show: what main returns, or what exists where it is rolled back to, which
   * is what the browser lists there (research/15, "Visibility"). The build drops a body once a
   * feature consumes it; one that exists there all the same, a returned version a later feature
   * continues or what the open feature branches from, comes from the last build, meshed on demand.
   */
  const built = () => {
    const shapes = rolledBack();
    if (!shapes) return model.shown() ?? [];
    // In the sketch mode, what exists at the sketch, which the browser, at the marker, doesn't list.
    if (editor.sketching() !== undefined) return shapes;
    const consumed = consumedHere().flatMap((name) => meshes().get(name) ?? []);
    return consumed.length ? [...shapes, ...consumed] : shapes;
  };

  // Bodies that don't show, e.g. hidden or consumed ones, as the browser or a pick hovers them,
  // meshed by the worker once per build (research/15, "Visibility").
  const [meshes, setMeshes] = createSignal(new Map<string, MeshedShape | null>());
  createEffect(on(model.last, () => setMeshes(new Map())));
  /** The version of the lineage hovered in the browser or the lanes, which a click there opens or picks. */
  const lineageVersion = () => editor.hoveredLane()?.version;
  /** While a body or sketch is picked, the version a click on the hovered timeline entry or node would pick. */
  const hoveredVersion = () => (editor.pickingVersion() ? editor.hoveredVersion() : undefined);
  const kindOf = (version: string | undefined) => (version ? editor.lanes()?.versions.get(version)?.kind : undefined);
  /** While rolled back, the bodies that exist there but that the build had consumed by then. */
  const consumedHere = createMemo(
    () => {
      const shapes = rolledBack();
      return shapes ? bodies.rows().flatMap((r) => (r.kind === "body" && !shapes.some((s) => s.body === r.version) ? [r.version] : [])) : [];
    },
    [],
    { equals: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]) },
  );
  const wantedMeshes = createMemo(() => [...consumedHere(), ...[lineageVersion(), hoveredVersion()].filter((n): n is string => !!n && kindOf(n) === "body")]);
  createEffect(() => {
    const cache = meshes();
    for (const name of wantedMeshes()) {
      if (cache.has(name) || rolledBack()?.some((s) => s.body === name) || (!rolledBack() && model.shapes()?.some((s) => s.body === name))) continue;
      cache.set(name, null);
      model.engine.result(name).then(
        (shape) => meshes() === cache && setMeshes(new Map(cache).set(name, shape ?? null)),
        () => undefined,
      );
    }
  });
  const meshOf = (name: string) => built().find((s) => s.body === name) ?? meshes().get(name) ?? undefined;
  /** The same shapes stay the same array: a new one would reset the view's selection. */
  const sameShapes = (a: MeshedShape[], b: MeshedShape[]) => a.length === b.length && a.every((s, i) => s === b[i]);
  /** What this user sees: what exists at the marker, without the bodies they hid. */
  const shown = createMemo(() => built().filter((s) => !s.body || bodies.shows(s.body)), [], { equals: sameShapes });
  /** Bodies the view would show but this user hid: collaborators' highlights on them show as ghosts. */
  const hidden = createMemo(() => built().filter((s) => s.body && !bodies.shows(s.body)), [], { equals: sameShapes });
  /**
   * While a slow build's progress shows, the shown shapes that may still change (research/23, "The
   * view"); rolled back, all of them, as the build tells only when what main returns is final.
   */
  const stale = createMemo(() => (!model.buildStates() ? undefined : rolledBack() ? new Set(shown()) : model.stale()));
  /** While a slow build runs, the outlines of the sketches it changed, shown before the features that use them have run (research/23). */
  const builtSketches = createMemo(() => {
    const states = model.buildStates();
    return states ? changedSketches(states.done, model.trace()) : [];
  });
  const shownSketches = () => [...(rolledBackTo()?.sketches ?? model.sketches()).filter((s) => bodies.shows(s.name) && s.name !== editor.sketching()), ...builtSketches()];
  /** All faces of a shown body, or of a mesh of it as a ghost. */
  const wholeBody = (name: string, style: Highlight["style"]): Highlight[] => {
    const visible = shown().find((s) => s.body === name);
    const shape = visible ?? meshOf(name);
    if (!shape) return [];
    const indices = [...new Set((shape.faceIndex ?? []).filter((i) => i >= 0))];
    return [{ body: name, kind: "face", indices, style, ...(visible ? {} : { shape, ghost: true }) }];
  };
  /** While a body field or the return is picked, the bodies it holds; while a reference is, what it resolves to. */
  const references = (): Highlight[] => {
    const target = editor.pickTarget();
    if (target?.param === "return") return [...(editor.lanes()?.returned ?? [])].flatMap((n) => wholeBody(n, "accent"));
    const entry = editor.open();
    if (!rolledBack() || !target || !entry) return [];
    if (target.kind === "body" || target.kind === "sketch") {
      const value = entry.call.props?.find((p) => p.key === target.param)?.node;
      const names = value?.type === "Identifier" ? [value.name] : value?.type === "ArrayExpression" ? value.elements.flatMap((e) => (e?.type === "Identifier" ? [e.name] : [])) : [];
      return names.flatMap((n) => wholeBody(n, "accent"));
    }
    return (entry.trace?.refs ?? []).flatMap((d) => (d.kind === "region" ? [] : [{ body: d.body, kind: d.kind, indices: d.matches, style: "accent" as const }]));
  };
  /** The body hovered in the browser or the lanes, what a pick would take, and what main returns while the return entry is hovered. */
  const bodyHighlights = (): Highlight[] => {
    const lineage = lineageVersion();
    const fromBrowser = lineage && kindOf(lineage) === "body" ? wholeBody(lineage, "hover") : [];
    const pointed = bodyUnderPointer();
    const fromView = pointed && editor.pickingVersion() ? wholeBody(pointed, "hover") : [];
    const version = hoveredVersion();
    const fromTimeline = version && kindOf(version) === "body" ? wholeBody(version, "hover") : [];
    const fromResult = resultHovered() ? [...(editor.lanes()?.returned ?? [])].flatMap((n) => wholeBody(n, "hover")) : [];
    return [...fromBrowser, ...fromView, ...fromTimeline, ...fromResult];
  };
  /** The sketch hovered in the browser or the lanes, or in the timeline while a version is picked, as an overlay. */
  const hoveredSketch = () => {
    const name = [lineageVersion(), hoveredVersion()].find((n) => kindOf(n) === "sketch");
    return name ? model.trace().find((t) => t.name === name)?.outline : undefined;
  };

  /** What the features hovered in the timeline or code made, by their schema's `hover`. */
  const featureHighlights = createFeatureHighlights(model, shown);
  const featureHighlight = (): Highlight[] => {
    const under = featureUnderPointer();
    return featureHighlights(under && !editor.hoveredFeatures().includes(under) ? [...editor.hoveredFeatures(), under] : editor.hoveredFeatures(), "hover");
  };

  // Hovering a face or edge marks the features that made it in the timeline and code; the status bar names it, or the selected one.
  const hoverName = createEntityName(model, 100);
  const selectedName = createEntityName(model, 0);
  const [selectedEntity, setSelectedEntity] = createSignal<Entity>();
  const onSelect = (entity: Entity | undefined) => {
    setSelectedEntity(entity);
    selectedName.set(entity);
  };
  const [viewFeatures, setViewFeatures] = createSignal<string[]>([]);
  /** The feature that made a face, of those a pick of features may take: the latest, e.g. a pattern rather than what it repeats. */
  const creatorOf = (entity: Entity): string | undefined => {
    const shape = shown().find((s) => s.body === entity.body);
    return [...(shape?.creators?.[entity.index] ?? [])].reverse().find((name) => editor.pickable(name));
  };
  /** While features are picked, the one a click on the face under the pointer picks, whose faces show as a hover does. */
  const [featureUnderPointer, setFeatureUnderPointer] = createSignal<string>();
  /** While a body is picked, the body under the pointer, which a click picks as a whole. */
  const [bodyUnderPointer, setBodyUnderPointer] = createSignal<string>();
  const onHover = (entity: Entity | undefined) => {
    hoverName.set(entity);
    setBodyUnderPointer(editor.pickingVersion() ? entity?.body : undefined);
    const creator = editor.pickingFeature() && entity?.kind === "face" ? creatorOf(entity) : undefined;
    setFeatureUnderPointer(creator);
    const shape = entity && shown().find((s) => s.body === entity.body);
    const names = Object.entries(shape?.features ?? {}).flatMap(([name, owned]) => ((entity!.kind === "face" ? owned.faces : owned.edges).includes(entity!.index) ? [name] : []));
    // While features are picked, only the one a click would pick, in the timeline and the code too.
    setViewFeatures(editor.pickingFeature() ? (creator ? [creator] : []) : names);
  };
  /** The code of the features hovered in the 3D view: their statements, or in a Custom Script the lines that ran them. */
  const viewHoveredCode = (): Span[] => {
    const names = new Set(viewedFeatures());
    if (editor.syntaxError()) return [];
    // The code of the features that use the hovered or selected document (research/21, "The documents list").
    const focused = editor.documents().find((d) => d.id === editor.focusedDocument());
    if (focused) return focused.users.entries.flatMap((i) => (editor.timeline().entries[i] ? [editor.timeline().entries[i]!.span] : []));
    if (names.size === 0) return [];
    const text = editor.source();
    const lineStarts = [0, ...[...text.matchAll(/\n/g)].map((m) => m.index + 1)];
    return editor.timeline().entries.flatMap((e): Span[] => {
      if (e.kind === "feature") return ownersOf(e).some((n) => names.has(n)) ? [e.span] : [];
      return e.features.flatMap((f) => (names.has(f.name) && f.line !== undefined && lineStarts[f.line - 1] !== undefined ? [{ start: lineStarts[f.line - 1]!, end: (lineStarts[f.line] ?? text.length + 1) - 1 }] : []));
    });
  };

  /** The code past the timeline marker, from the start of its first line. */
  const pastMarker = (): Span | undefined => {
    const entries = editor.timeline().entries;
    const first = entries[editor.marker()];
    if (editor.syntaxError()) return undefined;
    // Before the return, the return is rolled back.
    if (!first) return editor.marker() === entries.length ? editor.timeline().returned : undefined;
    return { start: first.span.start, end: editor.timeline().returned?.end ?? entries[entries.length - 1]!.span.end };
  };
  /**
   * The code of the entry whose dependencies are shown, and of its dependencies and dependents; and,
   * as if hovered, but without them, the return's while it is hovered and that of the entry a click
   * on the hovered lineage opens.
   */
  const relatedCode = (): RelatedSpan[] => {
    const index = editor.focused();
    const entries = editor.timeline().entries;
    if (editor.syntaxError()) return [];
    const self = (span: Span | undefined): RelatedSpan[] => (span ? [{ ...span, relation: "self", link: "hard" }] : []);
    const primary = editor.lineage()?.primary;
    const hovered = [...(primary !== undefined && primary !== index ? self(entries[primary]?.span) : []), ...(resultHovered() ? self(editor.timeline().returned) : [])];
    if (index === undefined || !entries[index]) return hovered;
    return [...self(entries[index]!.span), ...[...editor.related().values()].map((r) => ({ ...entries[r.index]!.span, relation: r.relation, link: r.link })), ...hovered];
  };

  /**
   * While an extrusion's profiles are picked (research/21, "Sketch from a drawing"): its sketch's
   * regions in the view, those it extrudes accented; a click adds or removes one.
   */
  const pickedRegions = createMemo(() => {
    const entry = editor.open();
    if (editor.pickTarget()?.kind !== "region" || !entry || !sweepsProfile(entry.type)) return undefined;
    const sketch = sketchVariable(entry.call);
    const regions = model.trace().find((t) => t.name === sketch)?.regions;
    if (!regions) return undefined;
    const chosen = chosenRegions(entry.call, editor.source(), entry.trace?.refs ?? [], regions);
    const outline = model.trace().find((t) => t.name === sketch)?.outline ?? [];
    return { regions, sketch: { name: sketch!, outline }, shown: regions.map((r, i) => ({ key: String(i), triangles: r.triangles, chosen: chosen.has(i) })) };
  });
  const [hoveredRegion, setHoveredRegion] = createSignal<string>();
  const pickRegion = (key: string) => {
    const regions = pickedRegions()?.regions;
    if (!regions) return;
    editor.editOpen((call, _, source) => toggleRegion(call, source, editor.open()?.trace?.refs ?? [], regions, Number(key)));
  };
  /** What a click on the hovered region does, for the status bar. */
  const regionStatus = () => {
    const picked = pickedRegions();
    const key = hoveredRegion();
    const region = key === undefined ? undefined : picked?.regions[Number(key)];
    return region && `${picked!.shown[Number(key)]!.chosen ? "Remove" : "Add"} ${region.code}`;
  };

  /** The open sketch's profile, or the sketch of the open extrude, the open construction plane or axis, and the profiles of hovered sketches and construction geometry. */
  const overlays = () => {
    const entry = editor.open();
    // While its profiles are picked, an extrusion's sketch is drawn as thin as a shown one, so that its regions' states stand out.
    // A construction plane or axis shows as its outline, as a sketch does.
    const sketchName = entry?.type === "sketch" && entry.name === editor.sketching() ? undefined : entry?.type === "sketch" || (entry && makesDatum(entry.type)) ? entry.name : entry && sweepsProfile(entry.type) && !pickedRegions() ? editor.source().slice(...spanOf(entry, "sketch")) : undefined;
    const names = new Set([...(sketchName ? [sketchName] : []), ...editor.hoveredFeatures()]);
    const sketch = hoveredSketch();
    // While the return entry is hovered, the sketches main returns, as its bodies are highlighted.
    if (resultHovered()) for (const n of editor.lanes()?.returned ?? []) if (editor.lanes()?.versions.get(n)?.kind === "sketch") names.add(n);
    return [...model.trace().flatMap((t) => (names.has(t.name) && t.outline ? t.outline : [])), ...(sketch ?? [])];
  };

  // What collaborators see of this view (research/13), and what this view shows of theirs.
  // Hovered and selected faces and edges go out as references once the worker has named them.
  createEffect(() => presence.set({ hover: hoverName.ref() }));
  createEffect(() => presence.set({ selected: selectedName.ref() }));
  createEffect(() => presence.set({ features: editor.hoveredFeatures() }));
  createEffect(() => presence.set({ marker: ui.marker() }));
  createEffect(() => presence.set({ selection: editor.shared() }));
  const peers = presence.peers;
  const peerHighlights = createPeerHighlights(model, shown, peers, hidden);
  const entityComments = createEntityComments({
    comments,
    model,
    shown,
    entries: () => editor.timeline().entries,
    source: editor.source,
    selected: () => {
      const entity = selectedEntity();
      const ref = selectedName.ref();
      const name = selectedName.name();
      return entity && ref && name ? { entity, ref, name } : undefined;
    },
    current: () => !editor.syntaxError(),
    complete: () => !rolledBack(),
  });
  /** Goes to a named view by its id, or Home, as opening an annotation with a view does. */
  const goToView = (id: string) => {
    if (id === HOME) return views.goHome();
    const view = views.views.views().find((v) => v.id === id);
    if (view) views.goTo(view);
  };
  const annotations = placeAnnotations({
    store: annotationStore,
    model,
    shown,
    entries: () => editor.timeline().entries,
    source: editor.source,
    complete: () => !rolledBack(),
  });
  // Comments and annotations, one pin per face or edge and one for the model (research/21, "Annotation").
  const pins = createPins({
    comments,
    entityComments,
    annotations,
    info: documentInfo,
    goToView,
    selected: () => selectedDocument()?.annotation?.id,
    edit: (id) => editor.select({ kind: "document", id: annotationRowId(id) }, "view"),
    hoverAnnotation: (id) => editor.setHoveredDocument(id === undefined ? undefined : annotationRowId(id)),
    // An open pin is the selection, with its dialog (research/19).
    selection: {
      selected: () => {
        const s = editor.selection();
        return s?.kind === "pin" ? s.id : undefined;
      },
      select: (key) => editor.select(key === undefined ? undefined : { kind: "pin", id: key }, "view"),
    },
  });
  // Canvases (research/21, "Canvas"): where each is, whether this user shows it, and Calibrate.
  const placedCanvases = placeCanvases({ list: canvasStore.list, model, shown, complete: () => !rolledBack(), image: canvasImage });
  const canvasVisible = (id: string) => ui.visibility()[`canvas:${id}`] ?? true;
  const setCanvasVisible = (id: string, visible: boolean) => ui.setVisibility(`canvas:${id}`, visible ? undefined : false);
  const calibration = createCalibration({
    canvases: canvasStore,
    placed: placedCanvases,
    selected: () => selectedDocument()?.canvas?.id,
    picking: () => !!editor.pickTarget(),
    stopPicking: () => editor.setPickTarget(undefined),
    setNotice: (notice) => editor.setNotice(notice),
    // A document's part on the canvas is fixed once it is scaled, so that the scale stays when the document grows.
    onScale: (canvas) => (canvas.view ? {} : (fittedView(canvas) ? { view: fittedView(canvas)! } : {})),
  });
  // Experiment: documents that aren't images on canvases, fitted and edited in place (research/22).
  /** All of a tldraw drawing on its canvas, laid out as the canvas shows it. */
  const fittedView = (canvas: StoredCanvas): DocumentCamera | undefined => {
    const value = documentInfo(withoutHeads(canvas.image)).value;
    const bounds = isTldraw(value) ? tldrawBounds(value) : undefined;
    return bounds && fitCamera(bounds, DOCUMENT_PX, DOCUMENT_PX * (canvas.aspect ?? DEFAULT_DOCUMENT_ASPECT));
  };
  /** The canvas edited in place, which the camera looks at face on. */
  const [editing, setEditing] = createSignal<string>();
  const editCanvas = (canvas: StoredCanvas) => {
    const placed = placedCanvases().find((p) => p.canvas.id === canvas.id);
    if (!placed?.frame || !placed.image) return;
    const { placement, box } = placed.image;
    const [width0, height0] = [placement.scale * box.width, placement.scale * box.height];
    // In the room beside the dialog, which lies over the view's left: the view shows more to the left of the canvas.
    const view = stage.getBoundingClientRect();
    const dialog = stage.querySelector(".cad-editor__dialog")?.getBoundingClientRect();
    const covered = dialog && view.width > 0 ? Math.min(0.6, Math.max(0, (dialog.right - view.left) / view.width)) : 0;
    const width = (width0 * 1.1) / (1 - covered);
    const [x, y] = toPlane(placement, [box.x + box.width / 2, box.y + box.height / 2]);
    const target = onPlane(placed.frame, [x - (covered / 2) * width, y]);
    const camera: CameraState = { direction: [...placed.frame.normal], target, extent: [width, height0 * 1.1], projection: views.current()?.projection ?? "perspective" };
    setGoTo(camera);
    saveCamera(camera);
    setEditing(canvas.id);
  };
  // Editing ends with the canvas's dialog.
  createEffect(() => {
    const id = editing();
    if (id && selectedDocument()?.canvas?.id !== id) setEditing(undefined);
  });
  /** The canvases this user shows, with their images drawn: the selected one is outlined, a hovered row's too. */
  const shownCanvases = createMemo((): ShownCanvas[] =>
    placedCanvases().flatMap(({ canvas, frame, image }): ShownCanvas[] => {
      if (!frame || !image || !canvasVisible(canvas.id)) return [];
      const row = canvasRowId(canvas.id);
      const highlight = editor.isSelected({ kind: "document", id: row }) ? "accent" : editor.hoveredDocument() === row ? "hover" : undefined;
      const corners = canvasCorners(image.placement, frame, image.box);
      if (!image.image) {
        // Experiment: read-only at the document's current version, as tools are at fixed heads, unless shown live.
        const camera = canvas.view ?? fittedView(canvas);
        // A tldraw drawing in the CAD canvas view of tldraw, if it is installed (research/22): shapes alone, live, read-only by itself.
        if (!canvas.tool && isTldraw(documentInfo(withoutHeads(canvas.image)).value) && getRegistry<ToolDescription>("patchwork:tool").get(CANVAS_VIEW_TOOL_ID)) {
          return [{ id: canvas.id, document: { url: canvas.image, tool: CANVAS_VIEW_TOOL_ID, camera, cameraAttribute: true }, corners, opacity: canvas.opacity, through: canvas.through, highlight }];
        }
        // While it is edited in place, the URL stays, so that the canvas's own view isn't mounted again for every edit.
        const heads = documentInfo(withoutHeads(canvas.image)).heads;
        const url = canvas.live || editing() === canvas.id || headsOf(canvas.image) || !heads ? canvas.image : withHeads(canvas.image, heads);
        return [{ id: canvas.id, document: { url, tool: canvas.tool, bare: canvas.bare, camera }, corners, opacity: canvas.opacity, through: canvas.through, highlight }];
      }
      return [{ id: canvas.id, image: image.image, corners, opacity: canvas.opacity, through: canvas.through, highlight }];
    }),
  );
  /** The document edited in place, as the view lays it over its canvas: live, at its URL without heads. */
  const editedDocument = () => {
    const canvas = canvasStore.list().find((c) => c.id === editing());
    return canvas && { id: canvas.id, url: withoutHeads(canvas.image), tool: canvas.tool, camera: canvas.view ?? fittedView(canvas) };
  };

  /** Opens an annotation from its row, at the pin that holds it. */
  const showAnnotation = (id: string) => pins.show(id, stage);
  /** The features that made the open pin's face or edge, which are marked as if it were hovered (research/21, "Annotation"). */
  const pinFeatures = () => {
    const at = pins.opened();
    const shape = at && shown().find((s) => s.body === at.body);
    return Object.entries(shape?.features ?? {}).flatMap(([name, owned]) => ((at!.kind === "face" ? owned.faces : owned.edges).some((i) => at!.indices.includes(i)) ? [name] : []));
  };
  /** What the 3D view marks in the timeline and code: the hovered face's or edge's features, and the open pin's. */
  const viewedFeatures = createMemo(() => [...new Set([...viewFeatures(), ...pinFeatures()])], [], { equals: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]) });
  createEffect(() => editor.setViewHover(viewedFeatures()));
  const toolName = (id: string) => getRegistry<ToolDescription>("patchwork:tool").get(id)?.name ?? id;
  /** The face a document is dragged over, as a hovered one is. */
  const dropFaceHighlight = (): Highlight[] => {
    const face = inserts.dropFace();
    return face ? [{ body: face.body, kind: "face", indices: [face.index], style: "hover" }] : [];
  };
  let stage!: HTMLDivElement;
  /** Collaborators in the editor, with the timeline entry they selected, if they selected one. */
  const editorPeers = createMemo(() =>
    presence
      .peers()
      .filter((p) => p.state.tool === "editor")
      .map((p) => ({ ...p, entry: editor.entryOf(p.state.selection) })),
  );
  const timelinePeers = (): TimelinePeer[] => {
    const entries = editor.timeline().entries;
    return editorPeers().map((p) => {
      const names = new Set(p.state.features ?? []);
      const marked = new Set(entries.flatMap((e, i) => (i === p.entry || ownersOf(e).some((n) => names.has(n)) ? [i] : [])));
      return { key: p.key, color: p.color, contactUrl: p.contactUrl, marker: editor.markerOf(p.state.marker), entries: marked };
    });
  };
  /** The colour of the first collaborator whose selection is of one of `kinds`. */
  const peerOfKind = (...kinds: string[]) => editorPeers().find((p) => kinds.includes(p.state.selection?.kind ?? ""))?.color;
  const browserPeers = (): BrowserPeer[] =>
    editorPeers().map((p) => {
      const s = p.state.selection;
      return { color: p.color, ...(p.entry !== undefined ? { entry: p.entry } : {}), ...(s?.kind === "view" ? { view: s.id } : {}), ...(s?.kind === "configuration" ? { configuration: s.id } : {}), ...(s?.kind === "document" ? { document: s.id } : {}) };
    });

  /** The code of what is selected as `{ kind, id }`, by this user or a collaborator, if it has code. */
  const codeOf = (kind: string | undefined, entry: number | undefined, section: "params" | "derived" = "params", id?: string): Span | undefined => {
    if (editor.syntaxError()) return undefined;
    const info = params.info();
    if (entry !== undefined) return editor.timeline().entries[entry]?.span;
    if (kind === "return") return editor.timeline().returned;
    if (kind === "document") return editor.documents().find((d) => d.id === id)?.statements[0]?.span;
    if (kind !== "params" && kind !== "configuration") return undefined;
    const derived = info?.derived ?? [];
    if (kind === "params" && section === "derived" && derived.length) return { start: derived[0]!.statement.start, end: derived[derived.length - 1]!.statement.end };
    return info?.defaults?.statement ?? info?.mainStatement;
  };
  const peerItems = () => editorPeers().flatMap((p) => {
    const span = codeOf(p.state.selection?.kind, p.entry, "params", p.state.selection?.id);
    return span ? [{ ...span, color: p.color }] : [];
  });

  /** The items in the code, with where each one's code is, from the start of its first line to the end of its last (research/19-selection.md, "The code pane"). */
  const codeItems = createMemo(() => {
    if (editor.syntaxError()) return [];
    const text = editor.source();
    const info = params.info();
    const items: { item: Selectable; span: Span; section?: "params" | "derived" }[] = editor.timeline().entries.map((e, index) => ({ item: { kind: "entry", index }, span: e.span }));
    const returned = editor.timeline().returned;
    if (returned) items.push({ item: { kind: "return" }, span: returned });
    if (info?.defaults) items.push({ item: { kind: "params" }, span: info.defaults.statement, section: "params" });
    for (const d of info?.derived ?? []) items.push({ item: { kind: "params" }, span: d.statement, section: "derived" });
    // main's head, `export default function main({ … } = defaultParams) {`, takes the parameters.
    if (info?.mainStatement && info.mainBody) items.push({ item: { kind: "params" }, span: { start: info.mainStatement.start, end: info.mainBody.start + 1 }, section: "params" });
    // An import of a document selects the document (research/21, "The documents list").
    for (const d of editor.documents()) for (const statement of d.statements) items.push({ item: { kind: "document", id: d.id }, span: statement.span });
    // Blanks before and after a statement on its lines are part of it: only lines without an item, e.g. blank ones, have none.
    const blank = (from: number, to: number) => /^[ \t]*$/.test(text.slice(from, to));
    return items.map((x) => {
      const lineStart = text.lastIndexOf("\n", x.span.start - 1) + 1;
      const next = text.indexOf("\n", x.span.end);
      const lineEnd = next < 0 ? text.length : next;
      return { ...x, from: blank(lineStart, x.span.start) ? lineStart : x.span.start, to: blank(x.span.end, lineEnd) ? lineEnd : x.span.end };
    });
  });
  /** The selection follows the code pane's cursor while it has focus (research/19-selection.md, "The code pane"). */
  const onCodeCursor = (offset: number | undefined) => {
    editor.setCodeCursor(offset);
    if (offset === undefined || editor.syntaxError()) return;
    // In the sketch mode, the cursor in its drawing selects what it is in; elsewhere, e.g. at a parameter to edit, nothing, and the sketch stays open.
    if (editor.sketching() !== undefined) {
      sketchFromCode = true;
      if (!sketchMode.cursorAt(offset)) sketchMode.select(undefined);
      sketchFromCode = false;
      return;
    }
    const hit = codeItems()
      .filter((x) => x.from <= offset && offset <= x.to)
      .sort((a, b) => a.span.end - a.span.start - (b.span.end - b.span.start))[0];
    if (hit?.section) setParamsSection(hit.section);
    if (hit ? editor.isSelected(hit.item) : !editor.selection()) return;
    editor.select(hit?.item, "code");
  };
  /** Whether the sketch's selection comes from the code pane's cursor, which doesn't scroll it. */
  let sketchFromCode = false;
  /** Code to scroll to: the selection's, when it is made elsewhere, the code pane opens, or another table of the Parameters dialog is used. */
  const [reveal, setReveal] = createSignal<Span>();
  const revealSelection = () => {
    const span = untrack(() => codeOf(editor.selection()?.kind, editor.selectedIndex(), paramsSection(), editor.selection()?.id));
    if (span) setReveal({ ...span });
  };
  createEffect(on(editor.selection, (s) => s && s.from !== "code" && revealSelection()));
  createEffect(
    on(sketchMode.selected, () => {
      const span = sketchMode.selectedSpan();
      if (span && !sketchFromCode) setReveal({ ...span });
      sketchFromCode = false;
    }),
  );
  createEffect(on(codeOpen, (open) => open && revealSelection()));
  createEffect(on(paramsSection, () => editor.selection()?.kind === "params" && revealSelection(), { defer: true }));

  /** Opens the code pane at an entry's code, e.g. a Custom Script's or a body()'s, which have no dialog. */
  const openCode = (span: Span) => {
    setCodeFocus({ ...span });
    setCodeOpen(true);
  };
  /** Opens the code pane at main's parameters, or at its derived values, which are at the start of main, in another place. */
  const editParams = (section: "params" | "derived") => {
    const info = params.info();
    const derived = info?.derived ?? [];
    const first = derived[0];
    const last = derived[derived.length - 1];
    const at = section === "derived" ? (first && last ? { start: first.statement.start, end: last.statement.end } : info?.mainBody) : (info?.defaults?.statement ?? info?.mainStatement);
    if (at) setCodeFocus({ ...at });
    setCodeOpen(true);
  };
  /** What the view shows the model with, if not its defaults. */
  const shownWith = () => {
    const configuration = params.selected()?.name;
    return configuration ? `Shown with configuration "${configuration}"` : undefined;
  };
  /** Opens the code pane at the return. */
  const editReturn = () => {
    const returned = editor.timeline().returned;
    if (returned) setCodeFocus({ ...returned });
    setCodeOpen(true);
  };
  const returnCount = () => (editor.returnEditable() ? (editor.lanes()?.returned.size ?? 0) : undefined);
  const editCode = () => {
    const entry = editor.open();
    if (entry) setCodeFocus({ ...entry.span });
    setCodeOpen(true);
  };

  // Closing (research/19-selection.md, "Closing"): Escape, unless something used it first, and a
  // click elsewhere, in the view or on empty space in the browser or the timeline. Before menus and
  // popovers see the press, which closes them alone. Capturing, so that what is pressed can't stop it.
  /** Whether a press on `target` is elsewhere: on no item or control. The lanes say so themselves. */
  const elsewhere = (target: Element) =>
    target.matches(".cad-model__viewer > canvas") ||
    (!!target.closest(".cad-editor__browser, .cad-editor__timeline-wrap") && !target.closest("button, input, select, textarea, a, li, svg, [draggable], .cad-editor__actions, .cad-editor__marker-drawing"));
  let press: { x: number; y: number } | undefined;
  const onPress = (event: PointerEvent) => {
    const target = event.target as Element;
    const popup = props.element.querySelector(".cad-editor__menu, .cad-model__comments-popover, .cad-model__comment-popover");
    press = event.button === 0 && !popup && props.element.contains(target) && elsewhere(target) ? { x: event.clientX, y: event.clientY } : undefined;
  };
  const onRelease = (event: PointerEvent) => {
    const p = press;
    press = undefined;
    // As the ViewCube's click: a drag orbits or pans, and keeps the dialog. While a field picks, a click picks, and so while Calibrate does.
    if (!p || Math.hypot(event.clientX - p.x, event.clientY - p.y) > 4 || editor.pickTarget() || calibration.state()) return;
    // A sketch tool's clicks are its own.
    if (sketchTools.tool()) return;
    // In the sketch mode, a click elsewhere clears the sketch's selection, and the sketch stays open.
    if (editor.sketching() !== undefined) return sketchMode.select(undefined);
    editor.select(undefined, "view");
  };
  /** One step of Escape: a field that picks stops picking first, and so does Calibrate, and editing in place. */
  const escapeStep = () => {
    if (editor.pickTarget()) editor.setPickTarget(undefined);
    else if (editing()) setEditing(undefined);
    else if (calibration.state()) calibration.stop();
    else if (editor.sketching() !== undefined) {
      // Escape clears the tool or selection before finishing the sketch.
      if (!sketchTools.escape()) sketchMode.finish();
    } else if (editor.selection()) editor.select(undefined, "dialog");
    else return false;
    return true;
  };
  props.onControls?.({ escape: escapeStep });
  const onEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const target = event.target as Node;
    if (target !== document.body && !props.element.contains(target)) return;
    // A document edited in place takes its own Escape.
    if ((event.target as Element).closest?.(".cad-model__document-edit")) return;
    if (escapeStep()) event.preventDefault();
  };
  /** The sketch mode's keys, as Fusion's: a tool's letter, X for construction, Delete for the selected item; not while typing. */
  const onSketchKey = (event: KeyboardEvent) => {
    if (editor.sketching() === undefined || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as Element;
    // The host can focus its keyboard root around the port after a pointer press.
    const hostPort = props.hostPort;
    const inHost = hostPort && (hostPort.contains(target) || target.contains(hostPort));
    if (target !== document.body && !props.element.contains(target) && !inHost) return;
    if (target.closest?.("input, textarea, select, [contenteditable], .cad-model__code")) return;
    const key = event.key.toUpperCase();
    const tool = (Object.keys(TOOL_KEYS) as (keyof typeof TOOL_KEYS)[]).find((t) => TOOL_KEYS[t] === key);
    if (tool) sketchTools.setTool(tool);
    else if (!(key === "X" ? sketchTools.toggleConstruction() : (event.key === "Delete" || event.key === "Backspace") && sketchTools.deleteSelected())) return;
    event.preventDefault();
    if (props.hostPort) event.stopPropagation();
  };
  const captureSketchKey = !!props.hostPort;
  document.addEventListener("pointerdown", onPress, true);
  document.addEventListener("pointerup", onRelease, true);
  // A host with its own view routes Escape itself (EditorControls).
  if (!props.viewer) document.addEventListener("keydown", onEscape);
  document.addEventListener("keydown", onSketchKey, captureSketchKey);
  onCleanup(() => {
    document.removeEventListener("keydown", onSketchKey, captureSketchKey);
    document.removeEventListener("pointerdown", onPress, true);
    document.removeEventListener("pointerup", onRelease, true);
    document.removeEventListener("keydown", onEscape);
  });

  const exportFile = async (target: GeometryExport, name: string) => {
    const format = target.format.toUpperCase();
    if (model.building()) {
      editor.setNotice(`Wait for the build to finish before exporting ${name}.`);
      return;
    }
    try {
      const file = await model.engine.exportGeometry(target);
      const link = document.createElement("a");
      const url = URL.createObjectURL(file);
      link.href = url;
      link.download = `${name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")}.${target.format}`;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
      editor.setNotice(undefined);
    } catch (error) {
      editor.setNotice(`Couldn't export ${name} as ${format}. ${String((error as Error)?.message ?? error)}`);
    }
  };
  const exportActions = ({ kind, version, name, output }: Pick<BodyRow, "kind" | "version" | "name" | "output">, qualify = false): MenuItem[] => {
    const action = (target: GeometryExport): MenuItem => ({
      label: qualify ? `Export ${name} as ${target.format.toUpperCase()}` : `Export as ${target.format.toUpperCase()}`,
      run: () => void exportFile(target, name),
    });
    if (kind === "sketch") return [action({ format: "svg", version }), action({ format: "dxf", version })];
    const body = { version, ...(output !== undefined ? { output } : {}) };
    return [action({ format: "step", ...body }), action({ format: "stl", ...body })];
  };
  const entryExportActions = (index: number): MenuItem[] => {
    const lanes = editor.lanes();
    if (!lanes) return [];
    const versions = [...lanes.versions.values()].filter((v) => v.entry === index);
    return versions.flatMap(({ name, kind }) => {
      const output = lanes.keys.get(name);
      return exportActions({ name, kind, version: name, ...(output !== undefined ? { output } : {}) }, versions.length > 1);
    });
  };

  /** A body's context menu can also edit the feature that created the picked face. */
  const [viewMenu, setViewMenu] = createSignal<{ items: MenuItem[]; label: string; x: number; y: number }>();
  const onViewMenu = (entity: Entity | undefined, at: { x: number; y: number }) => {
    if (!entity || editor.pickTarget()) return;
    const row = bodies.rows().find((r) => r.kind === "body" && r.version === entity.body);
    const name = row?.name ?? entity.body;
    const actions = exportActions(row ?? { kind: "body", version: entity.body, name });
    if (entity.kind !== "face") {
      setViewMenu({ items: actions, label: `Actions for ${name}`, ...at });
      return;
    }
    model.engine.pick(entity.body, entity.kind, entity.index).then(
      ({ code }) => {
        const base = /^[A-Za-z_$][\w$]*/.exec(code)?.[0];
        const index = base === undefined ? -1 : editor.timeline().entries.findIndex((e) => ownersOf(e).includes(base));
        const entry = editor.timeline().entries[index];
        if (entry) {
          const label = entry.kind === "feature" ? entry.name : `the Custom Script at lines ${entry.lines.join("–")}`;
          actions.unshift({ label: `Edit ${label}`, run: () => editor.select({ kind: "entry", index }, "view") });
        }
        setViewMenu({ items: actions, label: `Actions for ${code || name}`, ...at });
      },
      () => setViewMenu({ items: actions, label: `Actions for ${name}`, ...at }),
    );
  };

  /** Selects an item from the timeline, or closes it if it is selected. */
  const toggle = (item: Selectable) => editor.select(editor.isSelected(item) ? undefined : item, "timeline");
  /** The selection for tests and styles: its kind, and the entry's index or the item's id. */
  const selectionKey = () => {
    const s = editor.selection();
    if (!s) return "";
    if (s.kind === "feature" || s.kind === "script") return `${s.kind}:${editor.selectedIndex() ?? ""}`;
    return s.kind === "configuration" || s.kind === "view" || s.kind === "document" || s.kind === "pin" ? `${s.kind}:${s.id}` : s.kind === "insert" ? `insert:${inserts.pending()?.url ?? ""}` : s.kind;
  };

  /** Documents held back at their locks, with what their newer version brings (research/21, "Following and pinning"). */
  const heldBack = () =>
    documents.rows().flatMap((r) => (r.held ? [`${documents.title(r)} is held back at the version the model last built with: ${r.held.errors.join("; ")}`] : []));
  /** The documents the code imports, for their titles in the code pane, and the lines of the held-back ones. */
  const codeDocuments = () =>
    documents.rows().flatMap((r) => {
      const state = documents.state(r);
      return r.statements.map((s) => ({ specifier: s.specifier, title: documents.title(r) + (r.path ?? ""), state: state.state, label: state.label }));
    });
  const heldLines = () => documents.rows().flatMap((r) => (r.held ? r.statements.map((s) => s.line) : []));
  const openUrl = (url: string) => props.element.dispatchEvent(new CustomEvent("patchwork:open-document", { detail: { url }, bubbles: true, composed: true }));
  const openDocument = (specifier: string) => {
    const row = documents.rows().find((r) => r.statements.some((s) => s.specifier === specifier));
    if (row) documents.open(row);
  };

  /** Why a body() failed: it has no dialog to say it (research/11), so the status bar does. */
  const undialogued = () => editor.timeline().entries.flatMap((e) => (e.kind === "feature" && e.type === "body" && e.trace && e.trace.status !== "ok" && e.trace.message ? [`body() ${e.names.join(", ")}: ${e.trace.message}`] : []));

  const View = props.viewer ?? Viewer;
  return (
    <div class="cad-model cad-model--editor" classList={{ "cad-model--with-code": codeOpen(), "cad-model--with-browser": ui.browserOpen(), "cad-model--hide-names": !ui.featureNames(), "cad-model--over-host": !!props.viewer }} {...modelAttributes(model)} data-open={editor.open()?.name ?? ""} data-selection={selectionKey()} data-rolled-back={rolledBack() ? "true" : "false"} data-marker={editor.marker()} data-sketching={editor.sketching() ?? ""} data-sketch-tool={sketchTools.tool() ?? ""}>
      <Toolbar editor={editor} sketching={editor.sketching()} onFinishSketch={sketchMode.finish} tools={sketchTools} codeOpen={codeOpen()} onToggleCode={() => setCodeOpen(!codeOpen())} browserOpen={ui.browserOpen()} onToggleBrowser={() => ui.setBrowserOpen(!ui.browserOpen())} featureNames={ui.featureNames()} onToggleFeatureNames={() => ui.setFeatureNames(!ui.featureNames())} onInsert={(role) => (role ? inserts.beginAs(role) : inserts.begin(undefined, undefined, "toolbar"))} />
      <Show when={ui.browserOpen()}>
        <Browser
          editor={editor}
          exportActions={exportActions}
          bodies={bodies}
          views={views}
          params={params}
          documents={documents}
          peers={browserPeers()}
          onHoverConfiguration={setConfigurationHovered}
          embedConfiguration={(configuration) => createEmbed(props.handle, { configuration })}
          dragging={inserts.dragging()}
          canvases={{ placed: placedCanvases, visible: canvasVisible, setVisible: setCanvasVisible }}
          onPickDocument={(row) => {
            editor.setPickTarget(undefined);
            void inserts.useAsModel(row.specifier, documents.title(row));
          }}
        />
      </Show>
      <div class="cad-editor__stage" ref={stage} tabindex="-1" data-drop="insert">
        <View
          shapes={rolledBack() || model.shown() ? shown() : undefined}
          stale={stale()}
          pick={sketchTools.tool() === "project" ? "any" : editor.pickTarget()?.kind === "body" || editor.pickTarget()?.kind === "version" || editor.pickTarget()?.kind === "feature" ? "face" : editor.pickTarget()?.kind === "sketch" || editor.pickTarget()?.kind === "region" || editor.pickTarget()?.kind === "document" ? undefined : editor.pickTarget()?.kind === "connector" ? "any" : (editor.pickTarget()?.kind as "face" | "edge" | undefined)}
          drag={rolledBack() ? undefined : joints.drag}
          pose={joints.pose()}
          onPick={pick}
          hoverHighlight={!editor.pickingVersion() && !editor.pickingFeature()}
          pickable={editor.boundBody() === undefined ? undefined : (body) => body === editor.boundBody()}
          onHover={onHover}
          onSelect={onSelect}
          onContextMenu={onViewMenu}
          onPointer={(pointer) => presence.set({ pointer })}
          highlight={[...peerHighlights(), ...pins.highlight(), ...references(), ...featureHighlight(), ...bodyHighlights(), ...dropFaceHighlight()]}
          pins={pins.pins()}
          onPin={pins.onPin}
          onPinHover={pins.onPinHover}
          peers={peerMarkers(peers())}
          overlays={[...overlays(), ...calibration.overlays()]}
          canvases={shownCanvases()}
          regions={pickedRegions()?.shown}
          onRegionPick={pickRegion}
          onRegionHover={setHoveredRegion}
          canvasPick={calibration.state()?.id}
          onCanvasPick={calibration.pick}
          onCanvasHover={calibration.hover}
          editing={editedDocument()}
          onEditCamera={(id, view) => canvasStore.update(id, { view })}
          sketches={[...shownSketches().filter((s) => s.name !== pickedRegions()?.sketch.name), ...(pickedRegions() ? [pickedRegions()!.sketch] : [])]}
          view={goTo() ?? storedCamera()}
          onViewChange={(view) => {
            // Moving the camera ends editing in place, whose overlay is laid out for the camera it started with.
            setEditing(undefined);
            saveCamera(view);
          }}
          onApi={(api) => {
            viewer = api;
            setViewerApi(api);
          }}
          home={views.views.home()}
          faceRefs={faceRefs(model)}
          homeHovered={homeHovered()}
        />
        <Show when={viewerApi() && sketchMode.shown() && sketchMode.positions() ? { api: viewerApi()!, shown: sketchMode.shown()!, positions: sketchMode.positions()! } : undefined}>
          {(s) => (
            // A drawing that can't be drawn loses its drawing over the view until the next build, not the editor.
            <ErrorBoundary
              fallback={(error: unknown, reset) => {
                console.warn("patchwork-cad: drawing the sketch failed", error);
                createEffect(on(sketchMode.shown, reset, { defer: true }));
                return null;
              }}
            >
            <SketchOverlay
              api={s().api}
              hostPort={props.hostPort}
              shown={s().shown}
              positions={s().positions}
              expression={sketchMode.expression}
              selected={sketchMode.selected()}
              chain={sketchMode.chain()}
              hovered={sketchTools.tool() ? sketchTools.hovered() : sketchMode.hovered()}
              onHover={sketchMode.hover}
              onSelect={sketchMode.select}
              onSelectChain={sketchMode.selectChain}
              onEdit={(item) => {
                sketchMode.select(item);
                sketchMode.focusValue();
              }}
              onDrag={sketchMode.onDrag}
              onCancel={sketchMode.cancelDrag}
              solveMs={sketchMode.solveMs()}
              tool={sketchTools.tool() && sketchTools.tool() !== "project" ? { preview: sketchTools.preview(), onMove: sketchTools.move, onDown: sketchTools.down, onUp: sketchTools.up } : undefined}
              passThrough={sketchTools.tool() === "project"}
            />
            </ErrorBoundary>
          )}
        </Show>
        {/* The selected item's dialog (research/19-selection.md): every selected item has one; a sketch in the sketch mode has the mode's palette instead (research/28, "The sketch mode"). */}
        <Switch>
          <Match when={editor.open() && editor.open()!.name === editor.sketching()}>
            <SketchPalette editor={editor} entry={dialogEntry()!} selected={sketchMode.selected()} focusing={sketchMode.focusing()} onFocused={sketchMode.focused} onLeaveValue={() => sketchMode.select(undefined)} construction={sketchTools.construction()} onToggleConstruction={() => sketchTools.toggleConstruction()} onEditCode={editCode} onFinish={sketchMode.finish} />
          </Match>
          <Match when={editor.open()}>
            <FeatureDialog editor={editor} entry={dialogEntry()!} onEditCode={editCode} promote={params.promote} modelParams={modelParams} documents={documentsOf(editor.timeline().entries.indexOf(dialogEntry()!))} />
          </Match>
          <Match when={codeEntry()}>
            <CodeDialog editor={editor} entry={dialogCode()!.entry} index={dialogCode()!.index} onEditCode={() => openCode(dialogCode()!.entry.span)} documents={documentsOf(dialogCode()!.index)} />
          </Match>
          <Match when={editor.isSelected({ kind: "params" })}>
            <ParamsDialog params={params} editor={editor} values={model.paramValues} onClose={() => editor.select(undefined, "dialog")} onEditCode={editParams} onSection={setParamsSection} />
          </Match>
          <Match when={editor.selection()?.kind === "return"}>
            <ResultDialog editor={editor} onClose={() => editor.select(undefined, "dialog")} onEditCode={editReturn} />
          </Match>
          <Match when={selectedView()}>
            <ViewDialog section={views} view={dialogView()!} onClose={() => editor.select(undefined, "dialog")} />
          </Match>
          <Match when={selectedDocument()}>
            <DocumentDialog
              documents={documents}
              row={dialogDocument()!}
              editor={editor}
              annotation={{ annotations, views: viewItems(views.views).map((v) => ({ id: v.id, name: v.name })), toolName, goToView }}
              canvas={{
                canvases: canvasStore,
                placed: placedCanvases,
                calibration,
                documents: {
                  fits: (canvas) => isTldraw(documentInfo(withoutHeads(canvas.image)).value),
                  fit: (canvas) => {
                    const view = fittedView(canvas);
                    if (view) canvasStore.update(canvas.id, { view });
                  },
                  editable: (canvas) => !headsOf(canvas.image) && documentInfo(withoutHeads(canvas.image)).status === "ready",
                  editing,
                  edit: editCanvas,
                  done: () => setEditing(undefined),
                },
              }}
              onClose={() => editor.select(undefined, "dialog")}
            />
          </Match>
          <Match when={editor.selection()?.kind === "pin"}>{pins.dialog()}</Match>
          <Match when={inserts.pending()}>
            <InsertDialog inserts={inserts} pending={dialogInsert()!} editor={editor} onOpen={openUrl} onClose={() => editor.select(undefined, "dialog")} />
          </Match>
        </Switch>
        <Show when={viewMenu()}>{(m) => <Menu items={m().items} label={m().label} at={m()} wrap={stage} down onClose={() => setViewMenu(undefined)} />}</Show>
        <Show when={pickError()}>{(message) => <p class="cad-editor__banner" role="alert">Can't refer to that: {message()}</p>}</Show>
        {pins.view(() => stage)}
        <Show when={editor.syntaxError()}>{(message) => <p class="cad-editor__banner">The code doesn't parse ({message()}); the timeline shows its last valid state.</p>}</Show>
      </div>
      <Show when={codeOpen()}>
        <div class="cad-editor__code" data-drop="import">
          <CodeEditor
            handle={props.handle}
            undo={undo?.manager}
            errorLine={model.error()?.line}
            focus={codeFocus()}
            onFocusDone={() => setCodeFocus(undefined)}
            past={pastMarker()}
            related={[...relatedCode(), ...sketchMode.selectedSpans().map((span) => ({ ...span, relation: "self" as const, link: "hard" as const }))]}
            reveal={reveal()}
            onHover={(offset) => {
              editor.setCodeHover(offset);
              sketchMode.hoverCode(offset);
            }}
            onCursor={onCodeCursor}
            crossHover={[...viewHoveredCode(), ...(sketchMode.hoveredSpan() ? [sketchMode.hoveredSpan()!] : [])]}
            onSelection={(code) => presence.set({ code })}
            peerSelections={presence.peers().flatMap((p) => (p.state.code ? [{ key: p.key, color: p.color, contactUrl: p.contactUrl, ...p.state.code }] : []))}
            peerItems={peerItems()}
            comments={comments}
            documents={codeDocuments()}
            onOpenDocument={openDocument}
            markedLines={heldLines()}
            runningLine={model.buildStates()?.running?.line}
          />
        </div>
      </Show>
      <Timeline
        editor={editor}
        exportActions={entryExportActions}
        onOpenCode={openCode}
        featureNames={ui.featureNames()}
        buildToMarker={{
          get on() {
            return ui.buildToMarker();
          },
          set: (on) => ui.setBuildToMarker(on),
        }}
        peers={timelinePeers()}
        documentsOf={documentsOf}
        comments={comments}
        result={{
          get open() {
            return editor.isSelected({ kind: "return" });
          },
          get count() {
            return returnCount();
          },
          get peer() {
            return peerOfKind("return");
          },
          onOpen: () => toggle({ kind: "return" }),
        }}
        parameters={{
          get open() {
            return editor.isSelected({ kind: "params" });
          },
          get peer() {
            return peerOfKind("params", "configuration");
          },
          get count() {
            return (params.info()?.params.length ?? 0) + (params.info()?.derived.length ?? 0);
          },
          get hovered() {
            return configurationHovered();
          },
          onOpen: () => toggle({ kind: "params" }),
        }}
      />
      <StatusBar model={model} notice={editor.notice()} action={(sketchTools.status() ? [sketchTools.status(), sketchMode.status()].filter(Boolean).join(" · ") : sketchMode.status()) ?? inserts.status() ?? calibration.status() ?? regionStatus() ?? documentPickStatus() ?? joints.status()} problems={[...undialogued(), ...heldBack(), ...params.problems()]} context={shownWith()} reference={selectedName.name() ? { code: selectedName.name()!, selected: true } : hoverName.name() ? { code: hoverName.name()!, selected: false } : undefined} />
    </div>
  );
}
