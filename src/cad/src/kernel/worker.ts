/// <reference lib="webworker" />
import initOpenCascade from "replicad-opencascadejs";
import wasmUrl from "replicad-opencascadejs/wasm?url";
import * as replicad from "replicad";
import { createBuilder } from "replicad-evaluator/builder";
import { createBrowserCodeEvaluator } from "replicad-evaluator/evaluate/browser";
import * as features from "@patchwork-cad/features";
import { beginBuild, copyShape, decalsOf, placementOf, stoppedAt, changedVolume, pieceRewrites, faceEdges, currentTrace, FeatureCache, keyed, liveBodies, locate, meshable, outline, owners, creators, shapeOf, pickCode, pickData, pickRegion, extentOf, pathsOf, samplePath, sketchLines, sketchPoints, threadsOf, datumOutline, type CosmeticThread, type Decal, type Joint, type RefData as LibraryRefData, type TraceEntry } from "@patchwork-cad/features/runtime";
import { init_planegcs_module as initPlaneGCS } from "@salusoft89/planegcs";
import planegcsWasmUrl from "@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url";
import { freedom, planeGCSOptions, setPlaneGCS, solverBroken, type Drawing } from "@patchwork-cad/features/drawing";
import { loadFonts, mayDrawText } from "./fonts.ts";
import { exportSketch } from "./sketchExport.ts";
import { moduleKey, type Imports } from "./imports.ts";
import { dataNamespace, evaluate, fileNamespace, lineFromStack, type Namespace } from "./modules.ts";
import { DERIVED, KEYED, prepare, prepareImported, PrepareError, PROVIDED, type Resolve } from "./prepare.ts";
import { analyze } from "../model/analyze.ts";
import { graph } from "../model/deps.ts";
import { timeline } from "../model/timeline.ts";
import type { BuildParams, BuildTimings, ParamValues, FeatureTrace, InitTimings, MeshedShape, ModelError, RefPoints, ShownDecal, ShownDrawing, ShownJoint, ShownSketch, SketchRegion, WorkerRequest, WorkerResponse } from "./protocol.ts";

declare const self: DedicatedWorkerGlobalScope;

function post(message: WorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(message, transfer);
}

/**
 * The wasm through the Cache API: WebKit (Playwright 1.59.1) keeps the 23 MB
 * response in no HTTP cache, so it would be downloaded on every load. The URL
 * is content-hashed, so a cached copy never goes stale.
 */
async function fetchWasm(): Promise<{ response: Response; cached: boolean }> {
  const cache = await caches.open("patchwork-cad-occt").catch(() => undefined);
  const hit = await cache?.match(wasmUrl);
  if (hit) return { response: hit, cached: true };
  const response = await fetch(wasmUrl);
  if (!response.ok) throw new Error(`Fetching ${wasmUrl} failed: ${response.status}`);
  // Stores a copy while the original streams into the compiler.
  cache?.put(wasmUrl, response.clone()).catch((error: unknown) => console.warn("patchwork-cad: caching OCCT failed", error));
  return { response, cached: false };
}

/** OCCT's memory, once loaded. Its size only grows; the engine restarts the worker when it gets large. */
let memory: WebAssembly.Memory | undefined;
const heapBytes = () => memory?.buffer.byteLength ?? 0;

async function loadKernel(): Promise<{ oc: unknown; timings: InitTimings }> {
  const t0 = performance.now();
  const { response, cached } = await fetchWasm();
  const bytes = Number(response.headers.get("content-length") ?? 0);
  const module = await WebAssembly.compileStreaming(response);
  const t1 = performance.now();
  const oc = await initOpenCascade({
    instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
      void WebAssembly.instantiate(module, imports).then((instance) => done(instance, module));
      return {};
    },
  });
  const t2 = performance.now();
  memory = (oc as { wasmMemory: WebAssembly.Memory }).wasmMemory;
  return { oc, timings: { compile: t1 - t0, instantiate: t2 - t1, wasmBytes: bytes, cached } };
}

// The feature library is provided like replicad (prepare.ts rewrites its imports to this global).
(globalThis as Record<string, unknown>)[PROVIDED["@patchwork-cad/features"]!] = features;

/** For scripts without exports, which the builder runs with `runInContext`; modules run with `evaluate`. */
const browserEvaluator = createBrowserCodeEvaluator();

/** The running build's values of parameters, over the model's `defaultParams` (research/17-parameters.md). */
let params: BuildParams | undefined;
/** `main`'s argument: the module's defaults, with the build's values over them. */
const withParams = (defaults: unknown): unknown => (params ? { ...(typeof defaults === "object" && defaults ? defaults : {}), ...params } : defaults);
/** What the running build's `main` got, and its derived parameters' values, which prepare.ts makes them report. */
let paramValues: ParamValues = { params: {}, derived: {} };
/** A value as JSON, if it is one: numbers, strings, booleans, and arrays and plain objects of them. */
const json = (value: unknown): unknown => {
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    return undefined;
  }
};
(globalThis as Record<string, unknown>)[DERIVED] = (name: string, value: unknown) => (paramValues.derived[name] = json(value));
/** Marks body() closures that a build may reuse, as prepare.ts found them (research/25, "Closures"). */
(globalThis as Record<string, unknown>)[KEYED] = keyed;

/** What `main` returned in the running build, to find the bodies behind the meshed shapes. */
let returned: unknown;
/** The last successful build's trace, with its bodies, for rollback and picking. */
let lastTrace: readonly TraceEntry[] = [];
/** The last successful build's returned geometry, including raw Replicad shapes. */
type ExportableShape = Pick<replicad.AnyShape, "wrapped" | "blobSTEP">;
let lastOutputs = new Map<string, ExportableShape>();
/** The results of the last builds' features, which a build reuses where its calls are the same (research/25). */
const cache = new FeatureCache();
/** A body as the evaluator meshes it: a copy of its shape, which leaves the body as it was (`meshable`). */
const asShown = (name: string, body: features.Body) => ({ name, shape: meshable(body).meshes });

/** A body without faces, which a failed feature leaves behind; there is nothing to mesh. */
const isEmptyBody = (v: unknown) => v instanceof features.Body && v.topo.faces.length === 0;

/** Whether main returned an object of outputs, `{ plate: notched, lid }`, rather than a shape or a list of them. */
const isOutputs = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype && !("shape" in value);

/**
 * Wraps a model module so that its `main` result is recorded, without empty bodies. The evaluator
 * gets it without sketches, which it can't show; the view draws them itself. Outputs of an object
 * are named by their keys (research/15, "Output").
 */
function recordMain(module: Record<string, unknown>): Record<string, unknown> {
  const main = module["default"];
  if (typeof main !== "function") return module;
  return {
    ...module,
    default: (...args: unknown[]) => {
      // The builder passes the module's defaults, as it gets no values of its own.
      const arg = params ? withParams(module["defaultParams"]) : args[0];
      paramValues.params = (json(arg) ?? {}) as Record<string, unknown>;
      const value = (main as (...a: unknown[]) => unknown)(arg, ...args.slice(1));
      if (isOutputs(value)) {
        const entries = Object.entries(value).filter(([, v]) => !isEmptyBody(v));
        returned = entries.map(([, v]) => v);
        return entries.flatMap(([name, v]) => (v instanceof features.Sketch ? [] : v instanceof features.Body ? [asShown(name, v)] : v instanceof replicad.Shape ? [{ name, shape: v }] : [v]));
      }
      returned = Array.isArray(value) ? value.filter((v) => !isEmptyBody(v)) : isEmptyBody(value) ? [] : value;
      const shown = (v: unknown) => (v instanceof features.Body ? asShown(v.name, v) : v);
      return Array.isArray(returned) ? returned.filter((v) => !(v instanceof features.Sketch)).map(shown) : returned instanceof features.Sketch ? [] : shown(returned);
    },
  };
}
/**
 * The model module of the running build. buildShapesFromCode imports the model
 * a second time only to read `defaultName`, which runs its top level again
 * (research/08); within one build, the first import is reused instead.
 */
let buildModule: { code: string; module: Promise<Record<string, unknown>> } | undefined;

/**
 * Imported documents' modules, by their code or content: a document that didn't change stays one
 * module, evaluated once in the worker's life, and one that changed is a new module.
 */
const documentModules = new Map<string, Promise<Namespace>>();
const evaluated = new Map<string, Namespace>();
const load = (key: string): Namespace => {
  const module = evaluated.get(key);
  if (!module) throw new Error("an imported document was used before it was evaluated");
  return module;
};

/**
 * Evaluates a prepared module once the documents it imports (`keys`) are, and once the globals that
 * its imports of replicad read are there (`provided`): a build resolves the documents a model
 * imports before it waits for the kernel, which in a new worker is still loading.
 */
async function run(code: string, name: "cad-model" | "cad-document", keys: readonly string[]): Promise<Namespace> {
  await Promise.all([provided, ...keys.map((key) => documentModules.get(key))]);
  return evaluate(code, name, load);
}

/**
 * Makes the documents of `imports` modules, each after the documents it imports itself: the
 * `Resolve` it returns for a module collects the keys of the documents that module imports in `keys`.
 */
function resolver(imports: Imports): (keys: string[]) => Resolve {
  const resolving = new Set<string>();
  const resolveInto = (keys: string[]): Resolve => (specifier, type) => {
    const name = moduleKey(specifier, type);
    const imported = imports[name];
    if (!imported) throw new Error("it wasn't loaded");
    if (imported.kind === "problem") throw new Error(imported.problem);
    if (resolving.has(name)) throw new Error("it imports itself, through the documents it imports");
    let key: string;
    let make: () => Promise<Namespace>;
    if (imported.kind === "js") {
      resolving.add(name);
      const own: string[] = [];
      let code: string;
      try {
        code = prepareImported(imported.code, resolveInto(own));
      } catch (error) {
        throw error instanceof PrepareError ? new Error(`${error.message} (its line ${error.line})`) : error;
      } finally {
        resolving.delete(name);
      }
      key = `js\n${code}`;
      make = () => run(code, "cad-document", own);
    } else if (imported.kind === "data") {
      key = `data\n${imported.json ? "json" : ""}\n${JSON.stringify(imported.value)}`;
      make = async () => dataNamespace(imported.value, imported.json);
    } else if (imported.kind === "text") {
      key = `text\n${imported.text}`;
      make = async () => fileNamespace(imported.text);
    } else {
      key = `bytes\n${imported.id}`;
      make = async () => fileNamespace(imported.bytes);
    }
    // One that fails isn't kept, so that the next build evaluates it again rather than failing as this one did.
    if (!documentModules.has(key))
      documentModules.set(
        key,
        make().then(
          (module) => (evaluated.set(key, module), module),
          (error: unknown) => {
            documentModules.delete(key);
            throw error;
          },
        ),
      );
    keys.push(key);
    return key;
  };
  return resolveInto;
}
/** The running build's or check's documents. */
let resolveInto = resolver({});
const kernel = loadKernel();

/**
 * The constraint solver the library solves drawings with (research/28): PlaneGCS, set before a build as
 * OCCT is. Its memory is fixed, and a drawing too large for it aborts it; it is loaded again before the next build.
 */
const loadSolver = () => {
  // With its memory, each solve starts from the same, and comes out the same in every tab.
  const options = planeGCSOptions(planegcsWasmUrl);
  return (initPlaneGCS as (options: object) => Promise<unknown>)(options).then((m) => setPlaneGCS(m, options.memory()));
};
let solver = loadSolver();
const solverReady = async () => {
  if (solverBroken()) solver = loadSolver();
  await solver.catch((error: unknown) => console.warn("patchwork-cad: loading the constraint solver failed", error));
};
/**
 * The globals that replicad-evaluator's builder gives a model (`evaluateModule` in its builder), and
 * that its imports of `replicad` and `replicad/shape-functions` read (`PROVIDED`), there once the kernel is.
 */
const provided = kernel.then(({ oc }) => void Object.assign(globalThis, { replicad, replicadShapeFns: undefined, oc }));
const builder = createBuilder({
  runtime: async () => ({ replicad, oc: (await kernel).oc }),
  codeEvaluator: {
    runInContext: browserEvaluator.runInContext,
    evaluateModule<TModule>(code: string, options?: { globals?: Record<string, unknown> }): Promise<TModule> {
      if (buildModule?.code !== code) {
        Object.assign(globalThis, options?.globals);
        const keys: string[] = [];
        buildModule = { code, module: run(prepare(code, resolveInto(keys)), "cad-model", keys).then(recordMain) };
      }
      return buildModule.module as Promise<TModule>;
    },
  },
});

kernel.then(
  ({ timings }) => post({ type: "ready", timings }),
  (error: unknown) => post({ type: "init-failed", message: String((error as Error)?.message ?? error) }),
);


interface BuiltShape {
  name: string;
  color?: string;
  opacity?: number;
  mesh?: MeshedShape["faces"] | null;
  edges?: MeshedShape["edges"] | null;
  error?: boolean;
  message?: string | null;
  format?: string;
}

/**
 * Bodies and sketches that no feature used and main didn't return: geometry that a branch in the
 * model silently drops, e.g. after a feature was retargeted to an earlier body.
 */
function unusedResults(trace: readonly TraceEntry[], values: unknown[]): Set<features.Body | features.Sketch> {
  const shown = new Set(values.flatMap((v) => (v instanceof features.Body ? [v] : v && typeof v === "object" && "shape" in v ? [(v as { shape: unknown }).shape] : [])));
  const used = new Set(trace.flatMap((t) => t.sketches));
  const sketches = trace.flatMap((t) => (t.sketch && !used.has(t.sketch) && !values.includes(t.sketch) ? [t.sketch] : []));
  return new Set([...liveBodies().filter((b) => !shown.has(b) && !shown.has(shapeOf(b))), ...sketches]);
}

const shownSketch = (sketch: features.Sketch): ShownSketch[] => (sketch.broken ? [] : [{ name: sketch.name, outline: outline(sketch) }]);

/** The sketches that the first `end` features of a trace made and didn't use, e.g. at a rollback. */
function liveSketches(trace: readonly TraceEntry[], end: number): ShownSketch[] {
  const ran = trace.slice(0, end);
  const used = new Set(ran.flatMap((t) => t.sketches));
  return ran.flatMap((t) => (t.sketch && !used.has(t.sketch) ? shownSketch(t.sketch) : []));
}

/** How large a construction plane or axis is drawn: as large as the bodies before it, at least 20. */
function datumSize(t: TraceEntry): number {
  const o = replicad.getOC();
  const box = new o.Bnd_Box();
  for (const b of t.before) o.BRepBndLib.Add(b.topo.shape, box, true);
  const size = box.IsVoid() ? 0 : Math.sqrt(box.SquareExtent());
  box.delete();
  return Math.max(20, size);
}

/** A trace entry as a feature's progress message sends it: a sketch's outline, which the view shows early, but not its regions; not unused, which only the whole build tells. */
const brief = (t: TraceEntry): FeatureTrace => ({
  name: t.name,
  type: t.type,
  line: t.line,
  variable: t.variable,
  status: t.status,
  message: t.message,
  refs: t.refs,
  before: t.before.map((b) => b.name),
  inputs: t.inputs.map((b) => b.name),
  result: t.result?.name,
  results: t.results.map((b) => b.name),
  names: t.names,
  outline: t.sketch && !t.sketch.broken ? outline(t.sketch) : t.datum ? datumOutline(t.datum, datumSize(t)) : undefined,
  warnings: t.warnings,
  unused: false,
  ms: t.ms,
  namingMs: t.namingMs,
  cached: t.cached,
  cost: t.cost,
  uses: t.uses,
});

const serialize = (trace: readonly TraceEntry[], unused: Set<features.Body | features.Sketch> = new Set()): FeatureTrace[] =>
  trace.map((t) => ({
    ...brief(t),
    regions: t.sketch && !t.sketch.broken ? regionsOf(t.sketch) : undefined,
    lines: t.sketch && !t.sketch.broken ? [...sketchLines(t.sketch).keys()] : undefined,
    pointIds: t.sketch && !t.sketch.broken ? Object.keys(sketchPoints(t.sketch.profile)) : undefined,
    paths: t.sketch && !t.sketch.broken ? [...pathsOf(t.sketch.profile).paths].sort((a, b) => Number(a.closed) - Number(b.closed)).map((p) => p.id) : undefined,
    size: t.sketch && !t.sketch.broken ? sizeOf(t.sketch) : undefined,
    drawing: t.sketch ? shownDrawing(t.sketch, t) : undefined,
    unused: t.sketch ? unused.has(t.sketch) : t.results.length > 0 && t.results.every((b) => unused.has(b)),
  }));

const drawings = new WeakMap<features.Sketch, ShownDrawing>();

/**
 * A drawing as the editor can take it, whatever its code made: a constraint that isn't one, e.g. a hole in the list
 * left by a stray comma, is one of no kind on nothing, so that the others keep their indices; a curve that isn't one
 * is left out. A value passed as undefined, e.g. a misspelt parameter, is NaN: not a driven dimension, which has none.
 */
function shownCopy(drawing: Drawing): ShownDrawing["drawing"] {
  const object = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
  const points = object(drawing.points) ? drawing.points : {};
  // A projection that the sketch didn't make holds a body, which isn't data.
  const curves = object(drawing.curves) ? Object.fromEntries(Object.entries(drawing.curves).filter(([, c]) => object(c) && typeof c.kind === "string" && c.kind !== "project" && Array.isArray(c.points) && c.points.every((p) => typeof p === "string"))) : {};
  const constraints = Array.isArray(drawing.constraints) ? Array.from(drawing.constraints, (c) => (object(c) && typeof c.kind === "string" && Array.isArray(c.refs) && c.refs.every((r) => typeof r === "string") ? c : { kind: "invalid", refs: [] })) : [];
  const copy = JSON.parse(JSON.stringify({ points, curves, constraints })) as ShownDrawing["drawing"];
  constraints.forEach((c, i) => {
    if ("value" in c && c.value === undefined) copy.constraints[i]!.value = NaN;
  });
  return copy;
}

/** A sketch's drawing for the editor's sketch mode: as written, as solved, and what is still free (research/28, "The sketch mode"); kept with the sketch, which a build may reuse. */
function shownDrawing(sketch: features.Sketch, t: TraceEntry): ShownDrawing | undefined {
  const p = sketch.profile;
  if (p.kind !== "drawing") return undefined;
  let shown = drawings.get(sketch);
  if (!shown) {
    const face = faceExtent(sketch.frame, t);
    const { solution, ...drawing } = p;
    let free: ShownDrawing["free"] = { points: [], curves: [] };
    try {
      if (solution) free = freedom(drawing, solution);
    } catch {
      // A solver that stopped tells nothing more.
    }
    const copy = shownCopy(drawing);
    shown = { frame: { origin: [...sketch.frame.origin], normal: [...sketch.frame.normal], xDir: [...sketch.frame.xDir] }, drawing: copy, solution: solution && (JSON.parse(JSON.stringify(solution)) as ShownDrawing["solution"]), free, failed: sketch.broken, ...(face ? { face } : {}) };
    drawings.set(sketch, shown);
  }
  return shown;
}

/** The extent on a sketch's plane of the face it is on, if its plane is one: of each piece its reference resolved to. */
function faceExtent(frame: features.Frame, t: TraceEntry): ShownDrawing["face"] {
  const ref = t.refs.find((r) => r.param === "plane" && r.kind === "face" && r.status === "ok" && r.matches.length);
  const body = ref && t.before.find((b) => b.name === ref.body);
  const faces = body ? ref.matches.flatMap((i) => body.topo.faces[i] ?? []) : [];
  if (!faces.length) return undefined;
  const o = replicad.getOC();
  // The faces in the plane's coordinates, whose x and y are the plane's.
  const system = new o.gp_Ax3(new o.gp_Pnt(...frame.origin), new o.gp_Dir(...frame.normal), new o.gp_Dir(...frame.xDir));
  const trsf = new o.gp_Trsf();
  trsf.SetTransformation(system);
  const location = new o.TopLoc_Location(trsf);
  const box = new o.Bnd_Box();
  try {
    for (const f of faces) o.BRepBndLib.AddOptimal(f.Moved(location, false), box, false, false);
    if (box.IsVoid()) return undefined;
    const [min, max] = [box.CornerMin(), box.CornerMax()];
    const extent = { min: [min.X(), min.Y()] as [number, number], max: [max.X(), max.Y()] as [number, number] };
    return [...extent.min, ...extent.max].every(Number.isFinite) ? extent : undefined;
  } catch {
    return undefined;
  } finally {
    box.delete();
    location.delete();
    trsf.delete();
    system.delete();
  }
}

/** A sketch's width and height on its plane, as far as its curves reach. */
function sizeOf(sketch: features.Sketch): [number, number] | undefined {
  const { paths } = pathsOf(sketch.profile);
  const rough = extentOf(paths);
  if (!rough) return undefined;
  const tolerance = Math.max(rough.max[0] - rough.min[0], rough.max[1] - rough.min[1]) * 1e-5;
  const min = [Infinity, Infinity];
  const max = [-Infinity, -Infinity];
  for (const p of paths)
    for (const point of samplePath(p, tolerance))
      for (const i of [0, 1]) {
        min[i] = Math.min(min[i]!, point[i]!);
        max[i] = Math.max(max[i]!, point[i]!);
      }
  return [max[0]! - min[0]!, max[1]! - min[1]!];
}

/** A sketch's regions, with the code a pick of each writes and its triangles in world coordinates. */
function regionsOf(sketch: features.Sketch): SketchRegion[] {
  const { origin, normal, xDir } = sketch.frame;
  const yDir = [normal[1] * xDir[2] - normal[2] * xDir[1], normal[2] * xDir[0] - normal[0] * xDir[2], normal[0] * xDir[1] - normal[1] * xDir[0]] as const;
  return sketch.regions.map((r, i) => {
    const triangles: number[] = [];
    for (let k = 0; k < r.triangles.length; k += 2) for (let a = 0; a < 3; a++) triangles.push(origin[a]! + xDir[a]! * r.triangles[k]! + yDir[a]! * r.triangles[k + 1]!);
    return { code: String(pickRegion(sketch, i)), filled: r.filled, triangles };
  });
}

/** Bodies of a trace by name: results, and whatever was visible before each feature. */
function bodiesOf(trace: readonly TraceEntry[]): Map<string, features.Body> {
  const out = new Map<string, features.Body>();
  for (const t of trace) for (const b of [...t.before, ...t.results, ...t.after]) out.set(b.name, b);
  return out;
}

const MESH = { tolerance: 0.1, angularTolerance: 30 };

/** Meshes a body, as replicad-evaluator would, with its pickable entity indices; a copy, which leaves the body as it was (`meshable`). */
function meshBody(body: features.Body): MeshedShape {
  const shape = meshable(body).meshes as unknown as { mesh(o: typeof MESH): MeshedShape["faces"]; meshEdges(o: typeof MESH): NonNullable<MeshedShape["edges"]> };
  const faces = shape.mesh(MESH);
  const edges = shape.meshEdges(MESH);
  return { name: body.name, color: undefined, opacity: undefined, faces, edges, ...indices(body, faces, edges) };
}

function indices(body: features.Body, faces: MeshedShape["faces"], edges: MeshedShape["edges"]) {
  const { faceIds, edgeIds } = meshable(body);
  return {
    body: body.name,
    faceIndex: faces.faceGroups?.map((g) => faceIds.indexOf(g.faceId)),
    edgeIndex: edges?.edgeGroups?.map((g) => edgeIds.indexOf(g.edgeId)),
    features: owners(body),
    creators: creators(body),
    key: keyOf(body),
    decals: decalsOf(body).map(shownDecal),
    threads: threadsOf(body).map(shownThread),
    joints: placementOf(body)?.joints.map(shownJoint),
  };
}

/** A cosmetic thread as a polyline for the view: a helix a hair off its face, so that the face doesn't hide it. */
function shownThread(t: CosmeticThread): { name: string; points: [number, number, number][] } {
  const y = [t.axis[1] * t.x[2] - t.axis[2] * t.x[1], t.axis[2] * t.x[0] - t.axis[0] * t.x[2], t.axis[0] * t.x[1] - t.axis[1] * t.x[0]];
  const r = t.radius * (t.internal ? 0.99 : 1.01);
  const turns = t.length / t.pitch;
  const steps = Math.min(20000, Math.max(16, Math.ceil(turns * 48)));
  const points: [number, number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * turns * 2 * Math.PI * (t.lefthand ? -1 : 1);
    const along = (i / steps) * t.length;
    points.push([0, 1, 2].map((k) => t.origin[k]! + t.axis[k]! * along + r * (Math.cos(a) * t.x[k]! + Math.sin(a) * y[k]!)) as [number, number, number]);
  }
  return { name: t.name, points };
}

/** A joint as data for the view (research/27). */
function shownJoint(j: Joint): ShownJoint {
  const v = (x: readonly number[]) => [x[0]!, x[1]!, x[2]!] as [number, number, number];
  return { name: j.name, kind: j.kind, origin: v(j.origin), axis: v(j.axis), x: v(j.x), values: { ...j.values }, ...(j.ranges ? { ranges: Object.fromEntries(Object.entries(j.ranges).map(([k, r]) => [k, [r[0], r[1]] as [number, number]])) } : {}) };
}

/** Keys of decals' images (`ShownDecal.key`): bytes by identity, as an import's are the same while its file's version is; an SVG's text by itself. */
const imageKeys = new WeakMap<Uint8Array, string>();
const textKeys = new Map<string, string>();
let imagesKeyed = 0;
function shownDecal(d: Decal): ShownDecal {
  const text = typeof d.image === "string";
  let key = text ? textKeys.get(d.image as string) : imageKeys.get(d.image as Uint8Array);
  if (key === undefined) {
    key = `${workerKey}:image:${++imagesKeyed}`;
    if (text) {
      // Only the latest texts: an SVG edited in place is a new text in every version.
      if (textKeys.size > 32) textKeys.delete(textKeys.keys().next().value!);
      textKeys.set(d.image as string, key);
    } else imageKeys.set(d.image as Uint8Array, key);
  }
  const v = (x: readonly number[]) => [x[0]!, x[1]!, x[2]!] as [number, number, number];
  const image = text ? new TextEncoder().encode(d.image as string) : (d.image as Uint8Array);
  return { name: d.name, key, image, mimeType: d.mimeType, center: v(d.center), u: v(d.u), v: v(d.v), normal: v(d.normal), width: d.width, height: d.height };
}

/** Keys of this worker's bodies (`MeshedShape.key`); a new worker's are new. */
const workerKey = Math.random().toString(36).slice(2, 10);
const bodyKeys = new WeakMap<features.Body, string>();
let bodiesKeyed = 0;
function keyOf(body: features.Body): string {
  let key = bodyKeys.get(body);
  if (key === undefined) bodyKeys.set(body, (key = `${workerKey}:${++bodiesKeyed}`));
  return key;
}

/**
 * A returned body's mesh as the build's result will have it, with replicad-evaluator's options, so
 * that its meshing at the end reuses this one (`meshable`).
 */
function resultMesh(body: features.Body, name: string): MeshedShape {
  const shape = meshable(body).meshes as unknown as { mesh(o: object): MeshedShape["faces"]; meshEdges(o: object): NonNullable<MeshedShape["edges"]> };
  const faces = shape.mesh(MESH);
  const edges = shape.meshEdges({ tolerance: MESH.tolerance, keepMesh: true });
  return { name, color: undefined, opacity: undefined, faces, edges, ...indices(body, faces, edges) };
}

/** The returned bodies the last build showed, by output: a body that is done and is one of them needs no new mesh. */
let shown = new Map<string, features.Body>();

/** How many `return` statements a node has, outside the functions in it. */
function returns(node: unknown): number {
  if (Array.isArray(node)) return node.reduce((n: number, child) => n + returns(child), 0);
  if (!node || typeof node !== "object" || typeof (node as { type?: unknown }).type !== "string") return 0;
  const type = (node as { type: string }).type;
  if (type.includes("Function")) return 0;
  return (type === "ReturnStatement" ? 1 : 0) + Object.entries(node).reduce((n, [k, v]) => (k === "loc" ? n : n + returns(v)), 0);
}

/**
 * The outputs that `main` returns each feature's variable as, e.g. `notched` as `plate` in
 * `return { plate: notched }`, or as itself in `return [a, b]` (research/23, "The view"). A body
 * doesn't change once made (research/25), so a returned one is final as soon as its feature is
 * done. Only variables of features count, and only when `main` returns at its end alone.
 */
function outputsOf(source: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  try {
    const analysis = analyze(source);
    if (returns(analysis.main?.statements ?? []) !== 1) return out;
    const tl = timeline(source, analysis, []);
    const g = graph(analysis, tl);
    for (const u of g.uses) {
      if (u.role !== "return" || tl.entries[g.declaredBy.get(u.name) ?? -1]?.kind !== "feature") continue;
      out.set(u.name, [...(out.get(u.name) ?? []), u.output?.key ?? u.name]);
    }
  } catch {
    // The build reports what doesn't parse.
  }
  return out;
}

async function build(id: number, source: string, buildParams: BuildParams | undefined, imports: Imports, points: RefPoints | undefined, stopAt: number | undefined): Promise<void> {
  params = buildParams;
  resolveInto = resolver(imports);
  paramValues = { params: {}, derived: {} };
  const t0 = performance.now();
  const fail = (error: ModelError) => {
    const t = performance.now() - t0;
    post({ type: "failed", id, error, trace: serialize(currentTrace()), timings: { build: t, total: t }, heapBytes: heapBytes() });
  };
  try {
    prepare(source, resolveInto([]));
  } catch (error) {
    if (error instanceof PrepareError) return fail({ message: error.message, line: error.line, kind: error.kind });
    throw error;
  }
  await kernel;
  await solverReady();
  if (mayDrawText(source, imports)) await loadFonts();
  const t1 = performance.now();
  buildModule = undefined;
  returned = undefined;
  const outputs = outputsOf(source);
  // A message per feature, which also tells the engine's watchdog that the build is alive, and one per returned body once it is final (research/23).
  beginBuild({
    lenient: true,
    ...(points ? { points } : {}),
    cache,
    ...(stopAt !== undefined ? { stopAt } : {}),
    onFeature: (t, done) => {
      post(done ? { type: "featureDone", id, feature: brief(t) } : { type: "featureStarted", id, name: t.name, featureType: t.type, line: t.line, variable: t.variable });
      if (!done || t.status !== "ok") return;
      for (const body of t.results)
        for (const output of outputs.get(body.name) ?? []) if (body.topo.faces.length > 0) post({ type: "bodyDone", id, output, key: keyOf(body), shape: shown.get(output) === body ? undefined : resultMesh(body, output) });
    },
  });
  const result = (await builder.buildShapesFromCode(source).finally(() => (buildModule = undefined))) as
    | BuiltShape[]
    | { error: true; message: string; stack?: unknown };
  const t2 = performance.now();
  const stopped = stoppedAt();
  if (stopped !== undefined) {
    // Stopped at the marker: the features before it are the last build, for rollback and picking; main returned nothing.
    lastTrace = [...currentTrace()];
    lastOutputs = new Map();
    shown = new Map();
    post({ type: "built", id, shapes: [], sketches: [], dropped: 0, trace: serialize(lastTrace), timings: { build: t2 - t1, total: performance.now() - t0 }, heapBytes: heapBytes(), paramValues, stoppedAt: stopped });
    return;
  }
  if (!Array.isArray(result)) {
    const line = lineFromStack(result.stack);
    return fail({ message: result.message, line, kind: line === undefined ? "kernel" : "runtime" });
  }
  const broken = result.find((shape) => shape.error);
  if (broken) return fail({ message: broken.message ?? "Could not mesh the shape", line: undefined, kind: "mesh" });
  const values = Array.isArray(returned) ? returned : returned === undefined ? [] : [returned];
  // The evaluator drops what main returned but it can't show, e.g. a string. Its shape entries are
  // what it kept, in the order of the meshes (its `$` debug shapes follow them), so a mesh's body is
  // the returned one with the entry's shape.
  const kept = builder.getShapeEntries() as { shape: unknown }[];
  const bodies = new Map(values.flatMap((v) => (v instanceof features.Body ? [[meshable(v).meshes as unknown, v] as const] : [])));
  const showing = new Map<string, features.Body>();
  const exportShapes = new Map<string, ExportableShape>();
  const shapes: MeshedShape[] = result.flatMap((shape, i) => {
    if (shape.format === "svg" || !shape.mesh) return [];
    const built = kept[i]?.shape;
    const body = bodies.get(built);
    if (body) showing.set(shape.name, body);
    if (body) exportShapes.set(shape.name, shapeOf(body));
    else if (built instanceof replicad.Shape) exportShapes.set(shape.name, built);
    const edges = shape.edges ?? undefined;
    const pickable = body ? indices(body, shape.mesh, edges) : { body: undefined, faceIndex: undefined, edgeIndex: undefined, features: undefined, key: undefined };
    return [{ name: shape.name, color: shape.color, opacity: shape.opacity, faces: shape.mesh, edges, ...pickable }];
  });
  lastTrace = [...currentTrace()];
  lastOutputs = exportShapes;
  shown = showing;
  const timings: BuildTimings = { build: t2 - t1, total: performance.now() - t0 };
  const sketches = values.flatMap((v) => (v instanceof features.Sketch ? shownSketch(v) : []));
  const dropped = values.filter((v) => !(v instanceof features.Sketch)).length - kept.length;
  post({ type: "built", id, shapes, sketches, dropped, trace: serialize(lastTrace, unusedResults(lastTrace, values)), timings, heapBytes: heapBytes(), paramValues });
}

/**
 * Runs a model on trial without meshing, keeping the last build's trace for rollback and picking.
 * Its bodies are left to the heap limit (research/08).
 */
async function check(id: number, source: string, buildParams: BuildParams | undefined, imports: Imports, points: RefPoints | undefined): Promise<void> {
  params = buildParams;
  resolveInto = resolver(imports);
  const problems = () => currentTrace().filter((t) => t.status !== "ok").length;
  const failures = () => currentTrace().flatMap((t) => (t.status === "ok" ? [] : [{ name: t.name, status: t.status, message: t.message }]));
  try {
    const keys: string[] = [];
    const code = prepare(source, resolveInto(keys));
    await kernel;
    if (mayDrawText(source, imports)) await loadFonts();
    // It reuses the last builds' results but keeps none of its own, which would push out theirs.
    beginBuild({ lenient: true, cache, cacheReadOnly: true, ...(points ? { points } : {}) });
    // The globals that replicad-evaluator's builder gives a model (`evaluateModule` in its builder).
    Object.assign(globalThis, { replicad, replicadShapeFns: undefined, oc: (await kernel).oc });
    const module = await run(code, "cad-model", keys);
    const main = module["default"];
    if (typeof main === "function") (main as (p: unknown) => unknown)(withParams(module["defaultParams"] ?? {}));
    post({ type: "checked", id, error: undefined, problems: problems(), failures: failures() });
  } catch (error) {
    const kind = error instanceof PrepareError ? error.kind : "runtime";
    const line = error instanceof PrepareError ? error.line : lineFromStack((error as Error)?.stack);
    post({ type: "checked", id, error: { message: String((error as Error)?.message ?? error), line, kind }, problems: problems(), failures: failures() });
  }
}

function answer(request: Exclude<WorkerRequest, { type: "build" | "check" | "exports" }>): void {
  const bodies = bodiesOf(lastTrace);
  if (request.type === "exportGeometry") {
    const { format, version } = request;
    let file: Blob;
    if (format === "svg" || format === "dxf") {
      const sketch = lastTrace.findLast((t) => t.sketch?.name === version)?.sketch;
      if (!sketch) throw new Error(`No sketch ${version} in the last build.`);
      file = exportSketch(sketch, format);
    } else {
      const body = bodies.get(version);
      const output = "output" in request ? request.output : undefined;
      const shape = body ? shapeOf(body) : lastOutputs.get(output ?? version);
      if (!shape || (body && !body.topo.faces.length)) throw new Error(`No exportable body ${version} in the last build.`);
      if (format === "step") file = shape.blobSTEP();
      else {
        // Mesh a fresh copy. OCCT stores triangulation on the shape, and the view has its own mesh.
        const geometry = copyShape(shape.wrapped);
        let copy: replicad.AnyShape | undefined;
        try {
          copy = replicad.cast(geometry);
          file = copy.blobSTL({ binary: true, tolerance: 0.005, angularTolerance: Math.PI / 36 });
        } finally {
          copy?.delete();
          geometry.delete();
        }
      }
    }
    post({ type: "geometryExported", id: request.id, file });
  } else if (request.type === "rollback") {
    const index = lastTrace.findIndex((t) => t.name === request.feature);
    const entry = lastTrace[index];
    if (!entry) throw new Error(`No feature ${request.feature} in the last build`);
    const shapes = (request.after ? entry.after : entry.before).filter((b) => b.topo.faces.length > 0).map(meshBody);
    post({ type: "rolledBack", id: request.id, shapes, sketches: liveSketches(lastTrace, request.after ? index + 1 : index) });
  } else if (request.type === "result") {
    const result = bodies.get(request.body);
    post({ type: "resultMeshed", id: request.id, shape: result && meshBody(result) });
  } else if (request.type === "difference") {
    const entry = lastTrace.find((t) => t.name === request.feature);
    const shapes = entry ? changedVolume(entry) : [];
    post({
      type: "differenceMeshed",
      id: request.id,
      shapes: shapes.map((shape, i) => {
        const meshable = shape as unknown as { mesh(o: typeof MESH): MeshedShape["faces"]; meshEdges(o: typeof MESH): NonNullable<MeshedShape["edges"]> };
        return { name: `${request.feature}:changed:${i}`, color: undefined, opacity: undefined, faces: meshable.mesh(MESH), edges: meshable.meshEdges(MESH), body: undefined, faceIndex: undefined, edgeIndex: undefined, features: undefined, key: undefined };
      }),
    });
  } else if (request.type === "refs") {
    const refs = request.faces.map(({ body, index }) => {
      const b = bodies.get(body);
      try {
        return b ? pickData(b, "face", index) : null;
      } catch {
        return null;
      }
    });
    post({ type: "refsMade", id: request.id, refs });
  } else if (request.type === "outline") {
    const body = bodies.get(request.body);
    if (!body) throw new Error(`No body ${request.body} in the last build`);
    post({ type: "outlined", id: request.id, codes: faceEdges(body, request.face).map((i) => pickCode(body, "edge", i, lastTrace)) });
  } else if (request.type === "rewrites") {
    post({ type: "rewritten", id: request.id, rewrites: pieceRewrites(lastTrace) });
  } else if (request.type === "locate") {
    const shown = request.bodies.flatMap((name) => {
      const body = bodies.get(name);
      return body ? [body] : [];
    });
    // Others' references are data, never code: resolving one runs nothing of theirs.
    const found = request.refs.map((ref) => shown.flatMap((body) => {
      const indices = locate(body, ref as LibraryRefData);
      return indices.length ? [{ body: body.name, indices }] : [];
    }));
    post({ type: "located", id: request.id, found });
  } else {
    const body = bodies.get(request.body);
    if (!body) throw new Error(`No body ${request.body} in the last build`);
    post({ type: "picked", id: request.id, code: pickCode(body, request.kind, request.index, lastTrace, request.point), ref: pickData(body, request.kind, request.index, request.point) });
  }
}

/** What the JS module of document `specifier` exports, as far as it is JSON: its functions, bodies and the like are left out. */
async function exportsOf(id: number, specifier: string, imports: Imports): Promise<void> {
  try {
    const key = resolver(imports)([])(specifier, undefined);
    const module = await documentModules.get(key)!;
    post({ type: "exported", id, value: json({ ...module }) });
  } catch (error) {
    post({ type: "requestFailed", id, message: String((error as Error)?.message ?? error) });
  }
}

/** Builds and checks run one after another: both use the feature library's one build context. */
let queue: Promise<void> = Promise.resolve();
const enqueue = (job: () => Promise<void>) => (queue = queue.then(job, job));

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  if (request.type === "check") {
    enqueue(() => check(request.id, request.source, request.params, request.imports ?? {}, request.points));
    return;
  }
  if (request.type === "exports") {
    // After the running build: the module may use the feature library's build context.
    enqueue(() => exportsOf(request.id, request.specifier, request.imports));
    return;
  }
  if (request.type !== "build") {
    try {
      answer(request);
    } catch (error) {
      post({ type: "requestFailed", id: request.id, message: String((error as Error)?.message ?? error) });
    }
    return;
  }
  enqueue(() => build(request.id, request.source, request.params, request.imports ?? {}, request.points, request.stopAt).catch((error: unknown) =>
    post({
      type: "failed",
      id: request.id,
      error: { message: String((error as Error)?.message ?? error), line: lineFromStack((error as Error)?.stack), kind: "runtime" },
      trace: serialize(currentTrace()),
      timings: { build: 0, total: 0 },
      heapBytes: heapBytes(),
    }),
  ));
};
