/**
 * Parameter schemas of the built-in features, without any kernel code, so that an editor can
 * render forms and recognize feature calls without loading replicad.
 */

export type ParamSpec =
  /** A number: a length in millimetres, an angle in degrees, or a plain number (research/17, "Kinds, units, ranges"). */
  | { kind: "length" | "angle" | "number"; label: string; optional?: boolean; default?: number }
  | { kind: "choice"; options: readonly string[]; label: string; optional?: boolean; default?: string }
  | { kind: "sketch" | "profile"; label: string; optional?: boolean }
  /** Regions of the sketch in parameter `from`, e.g. `[sketch2.region("a")]`: all of a sketch that has one if left out. */
  | { kind: "regions"; label: string; optional?: boolean; from: string }
  /**
   * A body. `from`: the faces or edges that decide it, e.g. a fillet's `edges`. An editor then
   * doesn't offer it as a field: picking them picks their body, and one body per feature.
   */
  | { kind: "body"; label: string; optional?: boolean; from?: string }
  /** An array of bodies, e.g. a combine's tools. */
  | { kind: "bodies"; label: string; optional?: boolean }
  /** Face or edge references; `multi`: an array of references. */
  | { kind: "faces" | "edges"; multi: boolean; label: string; optional?: boolean }
  /** An origin plane (`plane("XY")`) or a planar face reference. */
  | { kind: "plane"; label: string; optional?: boolean }
  /** A point of a plane, `[x, y]`, e.g. where a decal's middle lies on its face. */
  | { kind: "point"; label: string; optional?: boolean; default?: readonly [number, number] }
  /** A file's content, given by an import, e.g. an image's bytes (research/21, "Files as modules"). */
  | { kind: "file"; label: string; optional?: boolean; accepts: "image" | "step" }
  /** Another model's module, imported as `import * as lid_model from "automerge:…"`, whose `main` a feature calls. */
  | { kind: "module"; label: string; optional?: boolean }
  /** Values for the parameters of the model in parameter `from`, by name, `{ width: 80 }`; one left out is the model's default. */
  | { kind: "params"; label: string; optional?: boolean; from: string }
  /** A face or an edge whose frame a joint places by, its connector (research/27). */
  | { kind: "connector"; label: string; optional?: boolean }
  /** A range of a joint's value, `[from, to]`, or one per value it moves by, by name, `{ angle: [from, to], … }` (research/27). */
  | { kind: "range"; label: string; optional?: boolean; values?: readonly string[] }
  /** `true` or `false`. */
  | { kind: "boolean"; label: string; optional?: boolean; default?: boolean }
  /** Code that makes shapes, e.g. a function with replicad calls; edited as code, not in a form. */
  | { kind: "code"; label: string; optional?: boolean };

export interface FeatureSchema {
  label: string;
  /** A lucide icon name. */
  icon: string;
  params: Record<string, ParamSpec>;
  /**
   * What hovering the feature shows in an editor. `faces`: the faces it made or split, which suits a
   * feature that changes a body near its faces, e.g. a fillet. `difference`: the volume it added to or
   * removed from its input bodies, as a ghost, which suits one whose faces are mostly faces it split,
   * e.g. a join extrusion. Every feature has to choose.
   */
  hover: "faces" | "difference";
}

/**
 * A joint's bodies and connectors (research/27): the part that is mounted first, then what it is
 * mounted on, as a joint is picked and read, "this part, attached there, to that one, fixed there".
 */
const CONNECTORS = {
  part: { kind: "body", label: "Part", from: "to" },
  to: { kind: "connector", label: "Attached" },
  base: { kind: "body", label: "Base", from: "at" },
  at: { kind: "connector", label: "Fixed" },
} as const;

export const schemas = {
  sketch: {
    label: "Sketch",
    icon: "PenLine",
    // A sketch makes no faces; editors show its profile.
    hover: "faces",
    params: {
      plane: { kind: "plane", label: "Plane" },
      profile: { kind: "profile", label: "Profile" },
      body: { kind: "body", label: "Body of the face", optional: true, from: "plane" },
    },
  },
  extrude: {
    label: "Extrude",
    icon: "ArrowUpFromLine",
    // A join or cut splits many faces of its target; the volume shows what it did.
    hover: "difference",
    params: {
      sketch: { kind: "sketch", label: "Sketch" },
      regions: { kind: "regions", label: "Profiles", optional: true, from: "sketch" },
      distance: { kind: "length", label: "Distance", optional: true, default: 10 },
      operation: { kind: "choice", label: "Operation", options: ["new", "join", "cut"], optional: true, default: "new" },
      target: { kind: "body", label: "Target body", optional: true },
      extent: { kind: "choice", label: "Extent", options: ["distance", "through"], optional: true, default: "distance" },
    },
  },
  fillet: {
    label: "Fillet",
    icon: "SquareRoundCorner",
    hover: "faces",
    params: {
      body: { kind: "body", label: "Body", from: "edges" },
      edges: { kind: "edges", label: "Edges", multi: true },
      radius: { kind: "length", label: "Radius" },
    },
  },
  chamfer: {
    label: "Chamfer",
    icon: "Slash",
    hover: "faces",
    params: {
      body: { kind: "body", label: "Body", from: "edges" },
      edges: { kind: "edges", label: "Edges", multi: true },
      distance: { kind: "length", label: "Distance" },
    },
  },
  combine: {
    label: "Combine",
    icon: "Combine",
    // As a join or cut extrusion: the volume shows what it did to its target.
    hover: "difference",
    params: {
      target: { kind: "body", label: "Target body" },
      tools: { kind: "bodies", label: "Tool bodies" },
      operation: { kind: "choice", label: "Operation", options: ["join", "cut", "intersect"], optional: true, default: "join" },
    },
  },
  move: {
    label: "Move",
    icon: "Move",
    // A copy: its body is all it made.
    hover: "difference",
    params: {
      body: { kind: "body", label: "Body" },
      x: { kind: "length", label: "X", optional: true, default: 0 },
      y: { kind: "length", label: "Y", optional: true, default: 0 },
      z: { kind: "length", label: "Z", optional: true, default: 0 },
    },
  },
  decal: {
    label: "Decal",
    icon: "Sticker",
    // It makes no faces: the image lies on the body's.
    hover: "faces",
    params: {
      body: { kind: "body", label: "Body", from: "face" },
      face: { kind: "faces", label: "Face", multi: false },
      image: { kind: "file", label: "Image", accepts: "image" },
      width: { kind: "length", label: "Width" },
      center: { kind: "point", label: "Center", optional: true, default: [0, 0] },
      angle: { kind: "angle", label: "Angle", optional: true, default: 0 },
    },
  },
  step: {
    label: "STEP",
    icon: "Box",
    // Its body is new: its faces are all it made.
    hover: "faces",
    params: {
      file: { kind: "file", label: "File", accepts: "step" },
    },
  },
  rigid: {
    label: "Rigid",
    icon: "Lock",
    // A placed copy: its faces are all it made.
    hover: "faces",
    params: {
      ...CONNECTORS,
      angle: { kind: "angle", label: "Angle", optional: true, default: 0 },
      offset: { kind: "length", label: "Offset", optional: true, default: 0 },
      flip: { kind: "boolean", label: "Flip", optional: true, default: false },
    },
  },
  revolute: {
    label: "Revolute",
    icon: "RotateCw",
    // A placed copy: its faces are all it made.
    hover: "faces",
    params: {
      ...CONNECTORS,
      angle: { kind: "angle", label: "Angle", optional: true, default: 0 },
      offset: { kind: "length", label: "Offset", optional: true, default: 0 },
      range: { kind: "range", label: "Range", optional: true },
      flip: { kind: "boolean", label: "Flip", optional: true, default: false },
    },
  },
  slider: {
    label: "Slider",
    icon: "MoveHorizontal",
    // A placed copy: its faces are all it made.
    hover: "faces",
    params: {
      ...CONNECTORS,
      angle: { kind: "angle", label: "Angle", optional: true, default: 0 },
      offset: { kind: "length", label: "Offset", optional: true, default: 0 },
      range: { kind: "range", label: "Range", optional: true },
      flip: { kind: "boolean", label: "Flip", optional: true, default: false },
    },
  },
  cylindrical: {
    label: "Cylindrical",
    icon: "Cylinder",
    // A placed copy: its faces are all it made.
    hover: "faces",
    params: {
      ...CONNECTORS,
      angle: { kind: "angle", label: "Angle", optional: true, default: 0 },
      offset: { kind: "length", label: "Offset", optional: true, default: 0 },
      range: { kind: "range", label: "Range", optional: true, values: ["angle", "offset"] },
      flip: { kind: "boolean", label: "Flip", optional: true, default: false },
    },
  },
  pinSlot: {
    label: "Pin-slot",
    icon: "Pin",
    // A placed copy: its faces are all it made.
    hover: "faces",
    params: {
      ...CONNECTORS,
      angle: { kind: "angle", label: "Angle", optional: true, default: 0 },
      slide: { kind: "length", label: "Slide", optional: true, default: 0 },
      offset: { kind: "length", label: "Offset", optional: true, default: 0 },
      range: { kind: "range", label: "Range", optional: true, values: ["angle", "slide"] },
      flip: { kind: "boolean", label: "Flip", optional: true, default: false },
    },
  },
  planar: {
    label: "Planar",
    icon: "Square",
    // A placed copy: its faces are all it made.
    hover: "faces",
    params: {
      ...CONNECTORS,
      x: { kind: "length", label: "X", optional: true, default: 0 },
      y: { kind: "length", label: "Y", optional: true, default: 0 },
      angle: { kind: "angle", label: "Angle", optional: true, default: 0 },
      offset: { kind: "length", label: "Offset", optional: true, default: 0 },
      range: { kind: "range", label: "Range", optional: true, values: ["x", "y", "angle"] },
      flip: { kind: "boolean", label: "Flip", optional: true, default: false },
    },
  },
  ball: {
    label: "Ball",
    icon: "Globe",
    // A placed copy: its faces are all it made.
    hover: "faces",
    params: {
      ...CONNECTORS,
      pitch: { kind: "angle", label: "Pitch", optional: true, default: 0 },
      yaw: { kind: "angle", label: "Yaw", optional: true, default: 0 },
      roll: { kind: "angle", label: "Roll", optional: true, default: 0 },
      offset: { kind: "length", label: "Offset", optional: true, default: 0 },
      range: { kind: "range", label: "Range", optional: true, values: ["pitch", "yaw", "roll"] },
      flip: { kind: "boolean", label: "Flip", optional: true, default: false },
    },
  },
  model: {
    label: "Model",
    icon: "Package",
    // Its bodies are new: their faces are all it made.
    hover: "faces",
    params: {
      of: { kind: "module", label: "Model" },
      params: { kind: "params", label: "Parameters", optional: true, from: "of" },
    },
  },
  body: {
    label: "Body",
    icon: "Box",
    // Its bodies are new: their faces are all it made.
    hover: "faces",
    params: {
      source: { kind: "code", label: "Shapes" },
    },
  },
  delay: {
    label: "Delay",
    icon: "Hourglass",
    // It makes nothing: the body it passes on is the one it got.
    hover: "faces",
    params: {
      seconds: { kind: "number", label: "Seconds" },
      body: { kind: "body", label: "Body", optional: true },
    },
  },
} as const satisfies Record<string, FeatureSchema>;

export type FeatureType = keyof typeof schemas;

export const isFeatureType = (name: string): name is FeatureType => Object.hasOwn(schemas, name);
