import type { Owned, PieceRewrite, RefDiagnostic } from "@patchwork-cad/features/runtime";
import type { ReplicadMeshedEdges, ReplicadMeshedFaces } from "replicad-threejs-helper";
import type { Imports } from "./imports.ts";
import type { JointKind } from "@patchwork-cad/features/motion";
import type { Drawing, Solution } from "@patchwork-cad/features/drawing";

/** Milliseconds per phase, measured inside the worker with performance.now(). */
export interface InitTimings {
  /** Fetching and compiling OCCT's wasm (WebAssembly.compileStreaming). */
  compile: number;
  /** Instantiating it and running OCCT's static initialisation. */
  instantiate: number;
  wasmBytes: number;
  /** Whether the wasm came from the Cache API. */
  cached: boolean;
}

export interface BuildTimings {
  /** Evaluating the model code and running main(), including all kernel calls. */
  build: number;
  total: number;
}

export interface MeshedShape {
  name: string;
  color: string | undefined;
  opacity: number | undefined;
  faces: ReplicadMeshedFaces;
  edges: ReplicadMeshedEdges | undefined;
  /** The feature-library body this shape shows, if it is one; its faces and edges can be picked. */
  body: string | undefined;
  /** For each of `faces.faceGroups`, the face's index in the body (-1 if unknown). */
  faceIndex: number[] | undefined;
  /** For each of `edges.edgeGroups`, the edge's index in the body. */
  edgeIndex: number[] | undefined;
  /** The body's faces and edges by the feature that created or split them (research/12). */
  features: Owned | undefined;
  /** The features that made each of the body's faces, by face index, not those that split it: what a pick of features takes (research/26, "Patterns of features"). */
  creators?: string[][] | undefined;
  /**
   * The body's identity in its worker: the same key, the same body, so the same geometry. Bodies don't
   * change (research/25), so a running build that is done with a returned body tells the view whether
   * the shown one is still right by its key (research/23, "The view").
   */
  key: string | undefined;
  /** The images on its faces (research/21, "Decal"). */
  decals?: ShownDecal[] | undefined;
  /** Its cosmetic threads, each a helix on its face as a polyline in world coordinates (research/26, "Threads"). */
  threads?: { name: string; points: [number, number, number][] }[] | undefined;
  /** The joints that placed it, from the one nearest the ground to its own (research/27), which a drag moves it by. */
  joints?: ShownJoint[] | undefined;
}

/** A joint that placed a body (`Joint` of the feature library's `motion.ts`), in world coordinates as the build placed it. */
export interface ShownJoint {
  /** The joint feature's name. */
  name: string;
  kind: JointKind;
  /** Its base's connector, the frame its values are in: about its z a revolute turns, along it a slider moves; `x` is where angle 0 points. */
  origin: [number, number, number];
  axis: [number, number, number];
  x: [number, number, number];
  /** The values it was built with, by name, angles in degrees. */
  values: Record<string, number>;
  /** The ranges of the values it moves its part by, those it has. */
  ranges?: Record<string, [number, number]> | undefined;
}

/**
 * A decal of a body (`Decal` of the feature library): a rectangle in a plane, which the view fills
 * with the image on the body's faces in that plane.
 */
export interface ShownDecal {
  /** The feature that placed it. */
  name: string;
  /** The image's identity in its worker: the same key, the same bytes, so that the view decodes them once. */
  key: string;
  image: Uint8Array;
  mimeType: string;
  center: [number, number, number];
  /** Along the image's width, up its height, and out of the faces. */
  u: [number, number, number];
  v: [number, number, number];
  normal: [number, number, number];
  width: number;
  height: number;
}

/** A polyline in world coordinates, e.g. a path of a sketch's profile. */
export interface Polyline {
  points: [number, number, number][];
  closed: boolean;
}

/** A region of a sketch: a part of its plane that its curves bound on every side. */
export interface SketchRegion {
  /** The code that names it, e.g. `sketch2.region("a", "b")`. */
  code: string;
  /** Whether a fill of the profile covers it, e.g. a letter but not its hole. */
  filled: boolean;
  /** Its triangles in world coordinates: x, y and z of each corner, three corners each. */
  triangles: number[];
}

/**
 * A sketch's drawing (research/28): its points, curves and constraints as its code evaluated, how
 * they solved, the points and curves not yet fully constrained, and its plane.
 */
export interface ShownDrawing {
  frame: { origin: [number, number, number]; normal: [number, number, number]; xDir: [number, number, number] };
  drawing: Drawing;
  /** Undefined if it isn't a drawing the solver takes, e.g. a curve on a point that isn't there: `failed` says. */
  solution: Solution | undefined;
  free: { points: string[]; curves: string[] };
  /** Why the sketch failed, e.g. its conflicting constraints. */
  failed: string | undefined;
  /** The extent on its plane of the face it is on, if its plane is one, which the sketch mode looks at while the drawing is empty. */
  face?: { min: [number, number]; max: [number, number] };
}

/** One executed feature call, from the feature library's trace. */
export interface FeatureTrace {
  name: string;
  type: string;
  line: number | undefined;
  variable: boolean;
  status: "ok" | "broken" | "failed";
  message: string | undefined;
  refs: RefDiagnostic[];
  /** Names of the bodies visible before the feature ran. */
  before: string[];
  /** Names of the bodies it worked on, its body or target first, e.g. to tell which body a pick is on. */
  inputs: string[];
  result: string | undefined;
  /** All bodies it made: several for a destructured `body()` (research/11). */
  results: string[];
  /** The variables of a destructured `body()`. */
  names: string[] | undefined;
  /** A sketch's paths as polylines in world coordinates. */
  outline: Polyline[] | undefined;
  /** What of its input it couldn't use, e.g. an SVG's elements that aren't drawn. */
  warnings: string[] | undefined;
  /** A sketch's width and height on its plane. */
  size?: [number, number] | undefined;
  /** A sketch's regions, which an extrusion picks (research/21, "Sketch from a drawing"). */
  regions?: SketchRegion[] | undefined;
  /** The ids of a sketch's straight segments, which a revolution turns about (`sketch1.line("left")`). */
  lines?: string[] | undefined;
  /** The ids of a sketch's paths, which a sweep goes along (`sketch2.path("route")`), open ones first. */
  paths?: string[] | undefined;
  /** The ids of a sketch's points (`points()`), which an instance pattern places its instances at. */
  pointIds?: string[] | undefined;
  /** A sketch's drawing, if its profile is one, for the sketch mode. */
  drawing?: ShownDrawing | undefined;
  /** The feature's body or sketch is used by no later feature and not returned by main, so it doesn't show. */
  unused: boolean;
  /** Milliseconds the feature took, and the part spent naming faces and edges. */
  ms: number;
  namingMs: number;
  /** Whether its result is an earlier build's, so that it didn't run (research/25); the features that did are where an edit lands. */
  cached: boolean;
  /** Milliseconds it took when it last ran, also for a cached one. */
  cost: number;
  /** The names of the bodies and sketches among its arguments. */
  uses: string[];
}

/** A sketch the view shows: one that main returned, or at a rollback one that no feature used yet. */
export interface ShownSketch {
  name: string;
  /** Its paths as polylines in world coordinates. */
  outline: Polyline[];
}

/** A reference to faces or edges as data (`RefData` of the feature library), e.g. a collaborator's pick; its names are opaque here. */
export interface RefData {
  kind: "face" | "edge";
  names: unknown[];
  near?: readonly [number, number, number];
}

/** A feature of a build that is broken or failed, by its name. */
export interface Failure {
  name: string;
  status: "broken" | "failed";
  message: string | undefined;
}

export interface ModelError {
  message: string;
  /** 1-based line in the model source, when it can be determined. */
  line: number | undefined;
  kind: "import" | "syntax" | "runtime" | "kernel" | "mesh";
}

/** A reference that names a piece by its number, and what a pick writes for it now (`PieceRewrite` of the feature library). */
export type Rewrite = PieceRewrite;

/** Where references to pieces resolved in earlier builds (`CadData.points`, research/24-piece-names.md). */
export type RefPoints = Record<string, number[]>;

/** Values of a model's parameters, by key, that replace those of its `defaultParams`. */
export type BuildParams = Record<string, unknown>;

/** What a build's parameters and derived parameters were, as far as they are JSON (research/17-parameters.md). */
export interface ParamValues {
  params: Record<string, unknown>;
  derived: Record<string, unknown>;
}

export type GeometryExport = { format: "svg" | "dxf"; version: string } | { format: "step" | "stl"; version: string; output?: string };

export type WorkerRequest =
  /** `params`: values of parameters that replace the model's defaults (research/17-parameters.md); `imports`: the documents it imports; `stopAt`: the line to stop before (research/23, "Building up to the marker"). */
  | { type: "build"; id: number; source: string; params?: BuildParams; imports?: Imports; points?: RefPoints; stopAt?: number }
  /** The bodies visible before feature `feature` of the last build (or after it), for picking while it is edited and for the timeline marker. */
  | { type: "rollback"; id: number; feature: string; after?: boolean }
  /** The reference code for entity `index` of body `body` of the last build, picked at `point`. */
  | { type: "pick"; id: number; body: string; kind: "face" | "edge"; index: number; point?: [number, number, number] }
  /** The reference code of each edge around face `face` of body `body` of the last build, e.g. to project the face into a sketch (research/28). */
  | { type: "outline"; id: number; body: string; face: number }
  /** Body `body` of the last build, meshed, e.g. a feature's result past the timeline marker. */
  | { type: "result"; id: number; body: string }
  | ({ type: "exportGeometry"; id: number } & GeometryExport)
  /** The volume feature `feature` of the last build added or removed, meshed, for hovering a feature whose schema says `hover: "difference"`. */
  | { type: "difference"; id: number; feature: string }
  /** The references to faces of the last build, as data, e.g. what a close-up shows (research/20). */
  | { type: "refs"; id: number; faces: { body: string; index: number }[] }
  /** The entities of bodies `bodies` of the last build that each of `refs` names, e.g. collaborators' picks. */
  | { type: "locate"; id: number; bodies: string[]; refs: RefData[] }
  /** The references of the last build that name a piece by its number, with what a pick writes for them now (research/24-piece-names.md). */
  | { type: "rewrites"; id: number }
  /** A trial build of `source` without meshing, e.g. before moving a Custom Script; it leaves the last build as it is. */
  | { type: "check"; id: number; source: string; params?: BuildParams; imports?: Imports; points?: RefPoints }
  /** What the JS module of document `specifier` exports, as far as it is JSON, run with `imports`, the documents it imports and itself (research/21, "Dropping, pasting, inserting"). */
  | { type: "exports"; id: number; specifier: string; imports: Imports };

export type WorkerResponse =
  | { type: "ready"; timings: InitTimings }
  | { type: "init-failed"; message: string }
  /** `dropped`: how many of the values main returned can't be shown, e.g. a string. */
  /** Feature `name` of build `id` started (research/23); `variable`: whether its name is a variable. */
  | { type: "featureStarted"; id: number; name: string; featureType: string; line: number | undefined; variable: boolean }
  /** A feature of build `id` is done: its trace without a sketch's regions and size, and without `unused`, which only the whole build tells. */
  | { type: "featureDone"; id: number; feature: FeatureTrace }
  /**
   * A body that build `id` returns as output `output` is done, as no later feature changes it
   * (research/23, "The view"): `shape` is its mesh, or undefined when it is the body the last build
   * showed there, which has key `key`.
   */
  | { type: "bodyDone"; id: number; output: string; key: string; shape: MeshedShape | undefined }
  /** `stoppedAt`: the line it stopped before (`stopAt`), so that main returned nothing and there are no shapes. */
  | { type: "built"; id: number; shapes: MeshedShape[]; sketches: ShownSketch[]; dropped: number; trace: FeatureTrace[]; timings: BuildTimings; heapBytes: number; paramValues: ParamValues; stoppedAt?: number }
  | { type: "failed"; id: number; error: ModelError; trace: FeatureTrace[]; timings: BuildTimings; heapBytes: number }
  | { type: "rolledBack"; id: number; shapes: MeshedShape[]; sketches: ShownSketch[] }
  | { type: "picked"; id: number; code: string; ref: RefData }
  | { type: "outlined"; id: number; codes: string[] }
  /** For each of the request's faces, its reference, null if it has none, e.g. its body is gone. */
  | { type: "refsMade"; id: number; refs: (RefData | null)[] }
  /** For each of the request's refs, the entities it names, by body. */
  | { type: "located"; id: number; found: { body: string; indices: number[] }[][] }
  | { type: "resultMeshed"; id: number; shape: MeshedShape | undefined }
  | { type: "geometryExported"; id: number; file: Blob }
  | { type: "differenceMeshed"; id: number; shapes: MeshedShape[] }
  /** The trial build's error, or how many of its features are broken or failed, and which. */
  | { type: "checked"; id: number; error: ModelError | undefined; problems: number; failures: Failure[] }
  | { type: "exported"; id: number; value: unknown }
  | { type: "rewritten"; id: number; rewrites: Rewrite[] }
  | { type: "requestFailed"; id: number; message: string };
