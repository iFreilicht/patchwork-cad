/**
 * Parameter schemas of the built-in features, without any kernel code, so that an editor can
 * render forms and recognize feature calls without loading replicad.
 */

/**
 * When an editor shows a parameter: only while each of these choice or boolean parameters has one of
 * the values given, as its code or its default has it, e.g. a second distance only for two sides, a
 * wall's thickness only for a thin extrusion (`"true"`).
 */
type Shown = { when?: Readonly<Record<string, readonly string[]>> };

export type ParamSpec = Shown &
  (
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
  /** An array of features by their results' variables, e.g. the features a pattern repeats. */
  | { kind: "features"; label: string; optional?: boolean }
  /** An array of sketches, e.g. a loft's sections. */
  | { kind: "sketches"; label: string; optional?: boolean }
  /** A path to sweep along: a sketch's path (`sketch2.path("route")`) or edges, whose body is the parameter whose `from` it is. */
  | { kind: "path"; label: string; optional?: boolean }
  /** Face or edge references; `multi`: an array of references. */
  | { kind: "faces" | "edges"; multi: boolean; label: string; optional?: boolean }
  /** An origin plane (`plane("XY")`) or a planar face reference, whose body is the parameter whose `from` it is. */
  | { kind: "plane"; label: string; optional?: boolean }
  /** A point in space, `[x, y, z]`, e.g. one a construction plane goes through. */
  | { kind: "vector"; label: string; optional?: boolean; default?: readonly [number, number, number] }
  /** One of the points of the sketch in parameter `from` (`points()`), by its id, e.g. an instance pattern's origin. */
  | { kind: "pointId"; label: string; optional?: boolean; from: string }
  /** Some of the points of the sketch in parameter `from`, by their ids, `["a", "b"]`; left out, all of them but the origin. */
  | { kind: "pointIds"; label: string; optional?: boolean; from: string }
  /** Some of the paths of the sketch in parameter `from`, by their ids, `["a", "b"]`, e.g. what a thin extrusion goes along. */
  | { kind: "pathIds"; label: string; optional?: boolean; from: string }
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
  | { kind: "code"; label: string; optional?: boolean }
  /**
   * An axis: an origin axis (`axis("Z")`), a straight line of a sketch (`sketch1.line("left")`), or a
   * straight or circular edge or a cylindrical face, whose body is the parameter whose `from` it is.
   */
  | { kind: "axis"; label: string; optional?: boolean }
  );

export interface FeatureSchema {
  label: string;
  /** The editor's icon for it, by its file name in `src/cad/src/assets/icons` (`src/cad/icons/README.md`), e.g. `"extrude"`. */
  icon: string;
  params: Record<string, ParamSpec>;
  /**
   * What hovering the feature shows in an editor. `faces`: the faces it made or split, which suits a
   * feature that changes a body near its faces, e.g. a fillet. `difference`: the volume it added to or
   * removed from its input bodies, as a ghost, which suits one whose faces are mostly faces it split,
   * e.g. a join extrusion. Every feature has to choose.
   */
  hover: "faces" | "difference";
  /** What a construction feature makes (research/26, "Construction geometry"): a plane, which a plane parameter takes, or an axis, which an axis parameter takes. */
  makes?: "plane" | "axis";
  /** The keys of the bodies a feature that makes several gives, which code destructures, e.g. a split's `above` and `below`. */
  outputs?: readonly string[];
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

/** What a creating feature does with what it makes, as Fusion's operations: a new body, or joined to, cut from or intersected with its target. */
const OPERATIONS = ["new", "join", "cut", "intersect"] as const;
/** The operations that have a target. */
const TARGETED = ["join", "cut", "intersect"] as const;

export const schemas = {
  sketch: {
    label: "Sketch",
    icon: "sketch",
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
    icon: "extrude",
    // A join or cut splits many faces of its target; the volume shows what it did.
    hover: "difference",
    params: {
      sketch: { kind: "sketch", label: "Sketch" },
      regions: { kind: "regions", label: "Profiles", optional: true, from: "sketch" },
      paths: { kind: "pathIds", label: "Paths", optional: true, from: "sketch", when: { thin: ["true"] } },
      distance: { kind: "length", label: "Distance", optional: true, default: 10, when: { extent: ["distance"] } },
      operation: { kind: "choice", label: "Operation", options: OPERATIONS, optional: true, default: "new" },
      target: { kind: "body", label: "Target body", optional: true, when: { operation: TARGETED } },
      extent: { kind: "choice", label: "Extent", options: ["distance", "through", "to"], optional: true, default: "distance" },
      to: { kind: "faces", label: "To face", multi: false, optional: true, when: { extent: ["to"] } },
      toBody: { kind: "body", label: "Body of the face", optional: true, from: "to" },
      direction: { kind: "choice", label: "Direction", options: ["one", "two", "symmetric"], optional: true, default: "one", when: { extent: ["distance"] } },
      distance2: { kind: "length", label: "Distance 2", optional: true, default: 0, when: { extent: ["distance"], direction: ["two"] } },
      taper: { kind: "angle", label: "Taper", optional: true, default: 0, when: { extent: ["distance", "to"], direction: ["one"] } },
      thin: { kind: "boolean", label: "Thin", optional: true, default: false },
      thickness: { kind: "length", label: "Wall thickness", optional: true, default: 1, when: { thin: ["true"] } },
      wall: { kind: "choice", label: "Wall location", options: ["inside", "outside", "center"], optional: true, default: "inside", when: { thin: ["true"] } },
    },
  },
  revolve: {
    label: "Revolve",
    icon: "revolve",
    // As an extrusion: a join or cut splits many faces of its target; the volume shows what it did.
    hover: "difference",
    params: {
      sketch: { kind: "sketch", label: "Sketch" },
      regions: { kind: "regions", label: "Profiles", optional: true, from: "sketch" },
      axis: { kind: "axis", label: "Axis" },
      axisBody: { kind: "body", label: "Body of the axis", optional: true, from: "axis" },
      angle: { kind: "angle", label: "Angle", optional: true, default: 360 },
      direction: { kind: "choice", label: "Direction", options: ["one", "two", "symmetric"], optional: true, default: "one" },
      angle2: { kind: "angle", label: "Angle 2", optional: true, default: 0, when: { direction: ["two"] } },
      operation: { kind: "choice", label: "Operation", options: OPERATIONS, optional: true, default: "new" },
      target: { kind: "body", label: "Target body", optional: true, when: { operation: TARGETED } },
    },
  },
  sweep: {
    label: "Sweep",
    icon: "sweep",
    // As an extrusion: a join or cut splits many faces of its target; the volume shows what it did.
    hover: "difference",
    params: {
      sketch: { kind: "sketch", label: "Sketch" },
      regions: { kind: "regions", label: "Profiles", optional: true, from: "sketch" },
      path: { kind: "path", label: "Path" },
      pathBody: { kind: "body", label: "Body of the path", optional: true, from: "path" },
      operation: { kind: "choice", label: "Operation", options: OPERATIONS, optional: true, default: "new" },
      target: { kind: "body", label: "Target body", optional: true, when: { operation: TARGETED } },
    },
  },
  loft: {
    label: "Loft",
    icon: "loft",
    // As an extrusion: a join or cut splits many faces of its target; the volume shows what it did.
    hover: "difference",
    params: {
      sections: { kind: "sketches", label: "Sections" },
      ruled: { kind: "boolean", label: "Ruled", optional: true, default: false },
      operation: { kind: "choice", label: "Operation", options: OPERATIONS, optional: true, default: "new" },
      target: { kind: "body", label: "Target body", optional: true, when: { operation: TARGETED } },
    },
  },
  thread: {
    label: "Thread",
    icon: "thread",
    // A cut: the volume shows what it removed.
    hover: "difference",
    params: {
      body: { kind: "body", label: "Body", from: "face" },
      face: { kind: "faces", label: "Face", multi: false },
      pitch: { kind: "length", label: "Pitch" },
      depth: { kind: "length", label: "Depth", optional: true, when: { cosmetic: ["false"] } },
      lefthand: { kind: "boolean", label: "Left-hand", optional: true, default: false },
      cosmetic: { kind: "boolean", label: "Cosmetic", optional: true, default: false },
    },
  },
  rib: {
    label: "Rib",
    icon: "rib",
    // It adds a wall: the volume shows it.
    hover: "difference",
    params: {
      body: { kind: "body", label: "Body" },
      path: { kind: "path", label: "Path" },
      thickness: { kind: "length", label: "Thickness" },
      flip: { kind: "boolean", label: "Flip", optional: true, default: false },
    },
  },
  emboss: {
    label: "Emboss",
    icon: "emboss",
    // It raises or sinks a profile on a face: the volume shows what it did.
    hover: "difference",
    params: {
      sketch: { kind: "sketch", label: "Sketch" },
      regions: { kind: "regions", label: "Profiles", optional: true, from: "sketch" },
      body: { kind: "body", label: "Body", from: "face" },
      face: { kind: "faces", label: "Face", multi: false },
      depth: { kind: "length", label: "Depth" },
      operation: { kind: "choice", label: "Operation", options: ["emboss", "deboss"], optional: true, default: "emboss" },
      wrap: { kind: "boolean", label: "Wrap to face", optional: true, default: false },
    },
  },
  box: {
    label: "Box",
    icon: "box",
    // As an extrusion: a join or cut splits many faces of its target; the volume shows what it did.
    hover: "difference",
    params: {
      plane: { kind: "plane", label: "Plane", optional: true },
      planeBody: { kind: "body", label: "Body of the face", optional: true, from: "plane" },
      center: { kind: "point", label: "Center", optional: true, default: [0, 0] },
      width: { kind: "length", label: "Width" },
      depth: { kind: "length", label: "Depth" },
      height: { kind: "length", label: "Height" },
      operation: { kind: "choice", label: "Operation", options: OPERATIONS, optional: true, default: "new" },
      target: { kind: "body", label: "Target body", optional: true, when: { operation: TARGETED } },
    },
  },
  cylinder: {
    label: "Cylinder",
    icon: "cylinder",
    // As an extrusion: a join or cut splits many faces of its target; the volume shows what it did.
    hover: "difference",
    params: {
      plane: { kind: "plane", label: "Plane", optional: true },
      planeBody: { kind: "body", label: "Body of the face", optional: true, from: "plane" },
      center: { kind: "point", label: "Center", optional: true, default: [0, 0] },
      radius: { kind: "length", label: "Radius" },
      height: { kind: "length", label: "Height" },
      operation: { kind: "choice", label: "Operation", options: OPERATIONS, optional: true, default: "new" },
      target: { kind: "body", label: "Target body", optional: true, when: { operation: TARGETED } },
    },
  },
  sphere: {
    label: "Sphere",
    icon: "sphere",
    // As an extrusion: a join or cut splits many faces of its target; the volume shows what it did.
    hover: "difference",
    params: {
      center: { kind: "vector", label: "Center", optional: true, default: [0, 0, 0] },
      radius: { kind: "length", label: "Radius" },
      operation: { kind: "choice", label: "Operation", options: OPERATIONS, optional: true, default: "new" },
      target: { kind: "body", label: "Target body", optional: true, when: { operation: TARGETED } },
    },
  },
  torus: {
    label: "Torus",
    icon: "torus",
    // As an extrusion: a join or cut splits many faces of its target; the volume shows what it did.
    hover: "difference",
    params: {
      plane: { kind: "plane", label: "Plane", optional: true },
      planeBody: { kind: "body", label: "Body of the face", optional: true, from: "plane" },
      center: { kind: "point", label: "Center", optional: true, default: [0, 0] },
      radius: { kind: "length", label: "Radius" },
      tube: { kind: "length", label: "Tube radius" },
      operation: { kind: "choice", label: "Operation", options: OPERATIONS, optional: true, default: "new" },
      target: { kind: "body", label: "Target body", optional: true, when: { operation: TARGETED } },
    },
  },
  fillet: {
    label: "Fillet",
    icon: "fillet",
    hover: "faces",
    params: {
      body: { kind: "body", label: "Body", from: "edges" },
      edges: { kind: "edges", label: "Edges", multi: true },
      radius: { kind: "length", label: "Radius" },
    },
  },
  chamfer: {
    label: "Chamfer",
    icon: "chamfer",
    hover: "faces",
    params: {
      body: { kind: "body", label: "Body", from: "edges" },
      edges: { kind: "edges", label: "Edges", multi: true },
      distance: { kind: "length", label: "Distance" },
    },
  },
  shell: {
    label: "Shell",
    icon: "shell",
    // It changes a body near all its faces.
    hover: "faces",
    params: {
      body: { kind: "body", label: "Body", from: "faces" },
      faces: { kind: "faces", label: "Open faces", multi: true, optional: true },
      thickness: { kind: "length", label: "Thickness" },
      direction: { kind: "choice", label: "Direction", options: ["inside", "outside"], optional: true, default: "inside" },
    },
  },
  draft: {
    label: "Draft",
    icon: "draft",
    // It tilts faces of a body.
    hover: "faces",
    params: {
      body: { kind: "body", label: "Body", from: "faces" },
      faces: { kind: "faces", label: "Faces", multi: true },
      angle: { kind: "angle", label: "Angle" },
      plane: { kind: "plane", label: "Pull plane" },
      planeBody: { kind: "body", label: "Body of the face", optional: true, from: "plane" },
    },
  },
  offsetFace: {
    label: "Offset face",
    icon: "offset_face",
    // It moves faces of a body.
    hover: "difference",
    params: {
      body: { kind: "body", label: "Body", from: "faces" },
      faces: { kind: "faces", label: "Faces", multi: true },
      distance: { kind: "length", label: "Distance" },
    },
  },
  split: {
    label: "Split",
    icon: "split_body",
    // Its parts are the body's faces, cut along the plane.
    hover: "faces",
    outputs: ["above", "below"],
    params: {
      body: { kind: "body", label: "Body" },
      plane: { kind: "plane", label: "Plane or face", optional: true },
      planeBody: { kind: "body", label: "Body of the face", optional: true, from: "plane" },
      tool: { kind: "body", label: "Tool body", optional: true },
    },
  },
  hole: {
    label: "Hole",
    icon: "hole",
    // A cut: the volume shows what it removed.
    hover: "difference",
    params: {
      body: { kind: "body", label: "Body", from: "face" },
      face: { kind: "faces", label: "Face", multi: false },
      center: { kind: "point", label: "Center", optional: true, default: [0, 0] },
      diameter: { kind: "length", label: "Diameter" },
      extent: { kind: "choice", label: "Extent", options: ["distance", "through"], optional: true, default: "distance" },
      depth: { kind: "length", label: "Depth", optional: true, default: 10, when: { extent: ["distance"] } },
      tip: { kind: "angle", label: "Tip angle", optional: true, default: 118, when: { extent: ["distance"] } },
      kind: { kind: "choice", label: "Kind", options: ["simple", "counterbore", "countersink"], optional: true, default: "simple" },
      boreDiameter: { kind: "length", label: "Counterbore diameter", optional: true, when: { kind: ["counterbore"] } },
      boreDepth: { kind: "length", label: "Counterbore depth", optional: true, default: 3, when: { kind: ["counterbore"] } },
      sinkDiameter: { kind: "length", label: "Countersink diameter", optional: true, when: { kind: ["countersink"] } },
      sinkAngle: { kind: "angle", label: "Countersink angle", optional: true, default: 90, when: { kind: ["countersink"] } },
    },
  },
  combine: {
    label: "Combine",
    icon: "combine",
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
    icon: "move",
    // The body where it was and where it is: the volume shows both.
    hover: "difference",
    params: {
      body: { kind: "body", label: "Body" },
      x: { kind: "length", label: "X", optional: true, default: 0 },
      y: { kind: "length", label: "Y", optional: true, default: 0 },
      z: { kind: "length", label: "Z", optional: true, default: 0 },
    },
  },
  rotate: {
    label: "Rotate",
    icon: "rotate",
    // The body where it was and where it is: the volume shows both.
    hover: "difference",
    params: {
      body: { kind: "body", label: "Body" },
      axis: { kind: "axis", label: "Axis" },
      axisBody: { kind: "body", label: "Body of the axis", optional: true, from: "axis" },
      angle: { kind: "angle", label: "Angle" },
    },
  },
  scale: {
    label: "Scale",
    icon: "scale",
    // The body as it was and as it is: the volume shows both.
    hover: "difference",
    params: {
      body: { kind: "body", label: "Body" },
      factor: { kind: "number", label: "Factor" },
      center: { kind: "vector", label: "Center", optional: true, default: [0, 0, 0] },
    },
  },
  copy: {
    label: "Copy",
    icon: "copy",
    // A copy: its body is all it made.
    hover: "difference",
    params: {
      body: { kind: "body", label: "Body" },
    },
  },
  mirror: {
    label: "Mirror",
    icon: "mirror",
    // The image joined to the body: the volume shows what it added.
    hover: "difference",
    params: {
      body: { kind: "body", label: "Body" },
      plane: { kind: "plane", label: "Plane" },
      planeBody: { kind: "body", label: "Body of the face", optional: true, from: "plane" },
    },
  },
  linearPattern: {
    label: "Linear pattern",
    icon: "pattern_rect",
    // The copies joined to the body: the volume shows what they added.
    hover: "difference",
    params: {
      body: { kind: "body", label: "Body" },
      features: { kind: "features", label: "Features", optional: true },
      count: { kind: "number", label: "Count" },
      x: { kind: "length", label: "X", optional: true, default: 0 },
      y: { kind: "length", label: "Y", optional: true, default: 0 },
      z: { kind: "length", label: "Z", optional: true, default: 0 },
    },
  },
  circularPattern: {
    label: "Circular pattern",
    icon: "pattern_circ",
    // The copies joined to the body: the volume shows what they added.
    hover: "difference",
    params: {
      body: { kind: "body", label: "Body" },
      features: { kind: "features", label: "Features", optional: true },
      axis: { kind: "axis", label: "Axis" },
      axisBody: { kind: "body", label: "Body of the axis", optional: true, from: "axis" },
      count: { kind: "number", label: "Count" },
      angle: { kind: "angle", label: "Angle", optional: true, default: 360 },
    },
  },
  instancePattern: {
    label: "Instance pattern",
    icon: "pattern",
    // The copies joined to the body: the volume shows what they added.
    hover: "difference",
    params: {
      body: { kind: "body", label: "Body" },
      features: { kind: "features", label: "Features", optional: true },
      sketch: { kind: "sketch", label: "Points" },
      origin: { kind: "pointId", label: "Origin", from: "sketch" },
      at: { kind: "pointIds", label: "At", optional: true, from: "sketch" },
    },
  },
  offsetPlane: {
    label: "Offset plane",
    icon: "plane",
    // It makes no faces; editors draw the plane.
    hover: "faces",
    makes: "plane",
    params: {
      plane: { kind: "plane", label: "Plane" },
      planeBody: { kind: "body", label: "Body of the face", optional: true, from: "plane" },
      distance: { kind: "length", label: "Distance" },
    },
  },
  anglePlane: {
    label: "Plane at angle",
    icon: "plane_angle",
    // It makes no faces; editors draw the plane.
    hover: "faces",
    makes: "plane",
    params: {
      axis: { kind: "axis", label: "Axis" },
      axisBody: { kind: "body", label: "Body of the axis", optional: true, from: "axis" },
      plane: { kind: "plane", label: "From plane" },
      planeBody: { kind: "body", label: "Body of the face", optional: true, from: "plane" },
      angle: { kind: "angle", label: "Angle" },
    },
  },
  pointsPlane: {
    label: "Plane through points",
    icon: "plane_three_points",
    // It makes no faces; editors draw the plane.
    hover: "faces",
    makes: "plane",
    params: {
      a: { kind: "vector", label: "Point 1" },
      b: { kind: "vector", label: "Point 2" },
      c: { kind: "vector", label: "Point 3" },
    },
  },
  pointsAxis: {
    label: "Axis through points",
    icon: "axis_two_points",
    // It makes no faces; editors draw the axis.
    hover: "faces",
    makes: "axis",
    params: {
      a: { kind: "vector", label: "Point 1" },
      b: { kind: "vector", label: "Point 2" },
    },
  },
  planesAxis: {
    label: "Axis of two planes",
    icon: "axis_two_planes",
    // It makes no faces; editors draw the axis.
    hover: "faces",
    makes: "axis",
    params: {
      plane: { kind: "plane", label: "Plane" },
      planeBody: { kind: "body", label: "Body of the face", optional: true, from: "plane" },
      plane2: { kind: "plane", label: "Plane 2" },
      plane2Body: { kind: "body", label: "Body of face 2", optional: true, from: "plane2" },
    },
  },
  decal: {
    label: "Decal",
    icon: "decal",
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
    icon: "import",
    // Its body is new: its faces are all it made.
    hover: "faces",
    params: {
      file: { kind: "file", label: "File", accepts: "step" },
    },
  },
  rigid: {
    label: "Rigid",
    icon: "joint",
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
    icon: "revolute",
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
    icon: "slider",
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
    icon: "cylindrical",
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
    icon: "pin_slot",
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
    icon: "planar",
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
    icon: "ball",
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
    icon: "component",
    // Its bodies are new: their faces are all it made.
    hover: "faces",
    params: {
      of: { kind: "module", label: "Model" },
      params: { kind: "params", label: "Parameters", optional: true, from: "of" },
    },
  },
  body: {
    label: "Body",
    icon: "body",
    // Its bodies are new: their faces are all it made.
    hover: "faces",
    params: {
      source: { kind: "code", label: "Shapes" },
    },
  },
  delay: {
    label: "Delay",
    icon: "delay",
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

/** What a construction feature makes, a plane or an axis (`FeatureSchema.makes`); nothing for any other. */
export const makesDatum = (type: string): "plane" | "axis" | undefined => (isFeatureType(type) ? (schemas[type] as FeatureSchema).makes : undefined);

/** Whether a feature sweeps regions of a sketch, as an extrusion and a revolution do: it takes `sketch` and `regions`. */
export const sweepsProfile = (type: string): boolean => isFeatureType(type) && Object.values(schemas[type].params as Record<string, ParamSpec>).some((p) => p.kind === "regions");

/** Whether a feature has a target that its operation joins it to, cuts it from or intersects it with, as an extrusion has. */
export const hasTarget = (type: string): boolean => isFeatureType(type) && Object.hasOwn(schemas[type].params, "target");

/** The default of a choice or boolean parameter as `ParamSpec.when` compares it, e.g. `"false"`. */
export const whenDefault = (spec: ParamSpec | undefined): string | undefined => (spec?.kind === "choice" ? spec.default : spec?.kind === "boolean" ? String(spec.default ?? false) : undefined);
