# Feature Completeness

Which part-modelling features CAD programs offer, where they overlap, and which of them the feature library ([`schema.ts`](../src/features/src/schema.ts)) has. Sketch tools, surfaces, sheet metal and assemblies are out of scope. They get a row each in [Out of scope](#out-of-scope), not a breakdown.

## Programs compared

| Program | Why | Source of the list |
|---|---|---|
| **Fusion** | The UX target | Solid tab: [Create from sketches](https://help.autodesk.com/cloudhelp/ENU/Fusion-Model/files/SLD-CREATE-SOLID-FROM-SKETCH.htm), [primitives](https://help.autodesk.com/cloudhelp/ENU/Fusion-Model/files/SLD-CREATE-SOLID-PRIMITIVE.htm), [hole and thread](https://help.autodesk.com/cloudhelp/ENU/Fusion-Model/files/SLD-HOLE-THREAD.htm), [Modify](https://help.autodesk.com/cloudhelp/ENU/Fusion-Model/files/SLD-MODIFY-SOLID-BODY.htm), [Construct](https://help.autodesk.com/cloudhelp/ENU/Fusion-Model/files/SLD-CONSTRUCT-TOOLS.htm), pattern, mirror and thicken in [Simulation's model tools](https://help.autodesk.com/view/fusion360/ENU/?guid=SIM-CREATE-MODEL) |
| **Onshape** | Browser CAD whose toolbar is a library of functions, as ours is ([02](02-model-storage.md#feature-types)) | The "Onshape features" modules of the [Standard Library](https://cad.onshape.com/FsDoc/library.html) |
| **SolidWorks** | Feature vocabulary most others follow | [Features toolbar](https://help.solidworks.com/2020/english/SolidWorks/sldworks/r_Features_Toolbar_features.htm) |
| **FreeCAD PartDesign** | Runs on OCCT, our kernel | [PartDesign Workbench](https://github.com/FreeCAD/FreeCAD-documentation/blob/main/wiki/PartDesign_Workbench.md) (the wiki's mirror) |
| **Shapr3D** | The small end: few tools, each with many options | [Manual](https://support.shapr3d.com/hc/en-us/articles/9760033847964-Shapr3D-Manual) and its tool articles (from search results; the site refuses scripted fetches) |
| **build123d** | Code-CAD on OCCT, the closest to models as code | [Operations](https://build123d.readthedocs.io/en/stable/operations.html), [objects](https://build123d.readthedocs.io/en/stable/objects.html) |

Left out: CATIA and NX, whose part features are a superset of Fusion's and Onshape's; Tinkercad and OpenSCAD, which only combine primitives. replicad is no column of its own: it is what [`body()`](11-adopting-shapes.md#body) reaches today, so it is the "body()" in our column.

## Catalogue

✓ a feature (or tool) of its own · ~ an option of another feature, or partly · – none · ? not found in its docs. **Us:** ✓ a library feature with a form and history names · `body()` only as replicad code in [`body()`](11-adopting-shapes.md#body): no form, faces named by position · – missing.

### Solids from profiles

| | Fusion | Onshape | SolidWorks | FreeCAD | Shapr3D | build123d | Us |
|---|---|---|---|---|---|---|---|
| Extrude | ✓ | ✓ | ✓ boss, cut | ✓ Pad, Pocket | ✓ | ✓ | ✓ |
| Revolve | ✓ | ✓ | ✓ boss, cut | ✓ Revolution, Groove | ✓ | ✓ | ✓ |
| Sweep | ✓ | ✓ | ✓ boss, cut | ✓ Additive/Subtractive pipe | ✓ | ✓ | ✓ |
| Loft | ✓ | ✓ | ✓ boss, cut | ✓ Additive/Subtractive loft | ✓ | ✓ | ✓ |
| Helix, coil | ✓ Coil | ~ `helix` curve, then sweep | ~ helix curve, then sweep | ✓ Additive/Subtractive helix | ~ Revolve's helix option | ~ `Helix` curve, then sweep | `body()` (`makeHelix`) |
| Pipe | ✓ | ~ sweep | ~ sweep | ~ pipe | ~ sweep | ~ sweep | `body()` |
| Thicken a surface | ✓ | ✓ | ✓ | – | ? | ✓ | – |
| Rib, web | ✓ Rib, Web | ✓ `rib` | ✓ Rib | – | – | – | ~ rib up to the body |
| Emboss, wrap | ✓ Emboss | ✓ `wrap` | ✓ Wrap | – | ✓ Wrap & Emboss | ~ `project` | ✓ emboss and deboss, projected or wrapped round a cylinder |
| Primitives | ✓ box, cylinder, sphere, torus | – | – | ✓ eight, additive and subtractive | ✓ | ✓ | ✓ box, cylinder, sphere, torus |

### Changing a body

| | Fusion | Onshape | SolidWorks | FreeCAD | Shapr3D | build123d | Us |
|---|---|---|---|---|---|---|---|
| Fillet | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ constant radius |
| Chamfer | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ equal distances |
| Shell | ✓ | ✓ | ✓ | ✓ Thickness | ✓ | ✓ `offset(openings=…)` | ✓ |
| Draft | ✓ | ✓ | ✓ | ✓ | ~ Extrude's draft angle | ✓ | ✓, and Extrude's taper |
| Offset, move, replace, delete faces | ✓ Press Pull, Offset Face, Replace Face | ✓ `moveFace`, `replaceFace`, `deleteFace` | ✓ Move Face | – | ✓ Offset Face, Replace Face | – | ~ offset of planar faces |
| Scale | ✓ | ✓ `transformCopy` | ✓ | ~ inside MultiTransform | ✓ | ✓ | ✓ uniform |
| Combine (join, cut, intersect) | ✓ | ✓ `boolean` | ✓ Combine | ✓ Boolean | ✓ Union, Subtract, Intersect | ✓ | ✓ |
| Split body | ✓ Split Body, Silhouette Split | ✓ `splitpart` | ✓ Split | – | ✓ | ✓ | ✓ by a plane, a face or a body |

### Copies

| | Fusion | Onshape | SolidWorks | FreeCAD | Shapr3D | build123d | Us |
|---|---|---|---|---|---|---|---|
| Move, rotate | ✓ Move/Copy, Align | ✓ `transformCopy` | ✓ Move/Copy Bodies | – | ✓ Move/Rotate, Align | ✓ | ✓ `move` and `rotate` in place, `copy` |
| Mirror | ✓ | ✓ | ✓ | ✓ Mirrored | ✓ | ✓ | ✓ joined |
| Linear, circular pattern | ✓ | ✓ | ✓ | ✓ | ✓ | ~ locations in code | ✓ joined |
| Pattern along a curve | ✓ Pattern on Path | ✓ `curvePattern` | ✓ Curve Driven | – | – | ~ code | ~ a loop |
| What a pattern copies | faces, features, bodies, components | features, faces, parts | features, faces, bodies | features | bodies, faces, profiles | shapes | bodies, features |

### Holes, threads and construction geometry

| | Fusion | Onshape | SolidWorks | FreeCAD | Shapr3D | build123d | Us |
|---|---|---|---|---|---|---|---|
| Hole (counterbore, countersink, tapped) | ✓ | ✓ | ✓ Hole Wizard | ✓ | – | ✓ `Hole`, `CounterBoreHole`, `CounterSinkHole` | ✓ simple, counterbore, countersink; not tapped |
| Thread | ✓ cosmetic or modelled | ✓ `externalThread`, tapped holes | ✓ | ~ the Hole's modelled thread | ✓ | – | ✓ cosmetic or modelled |
| Planes | ✓ eight kinds | ✓ `cplane` | ✓ | ✓ datums | ? | ✓ in code | ✓ offset, at an angle, through three points; origin planes, planar faces |
| Axes, points, coordinate systems | ✓ | ✓ `mateConnector` | ✓ | ✓ | ✓ axis | ✓ in code | ~ axes through two points, where two planes meet; origin axes, sketch lines, edges and cylinders; no points or coordinate systems |

### Out of scope

| | Fusion | Onshape | SolidWorks | FreeCAD | Shapr3D | build123d | Us |
|---|---|---|---|---|---|---|---|
| Plastic-part features | Boss, Snap Fit, Lip, Rest | `gusset` | Dome, Indent, Flex, Deform | – | – | – | – |
| Surfaces | Surface tab, T-spline forms | a dozen surface features (`bsurf`, `fillSurface`, `ruledSurface`, `offsetSurface`, …) | ✓ | other workbenches | ~ | ✓ faces and shells | – |
| Sheet metal | ✓ | ✓ | ✓ | other workbenches | – | ~ `make_brake_formed` | – |
| Parts of other documents | ✓ | ✓ `importDerived`, `importForeign` | ✓ Insert Part | ✓ shape binder, clone | ✓ import | ✓ import | ✓ `model()` with values for a model's parameters ([27](27-assemblies.md#other-models-as-parts)); STEP files with `step()` ([21](21-embedding.md#implementation)) |

## Overlaps

Most features are a few operations in disguise:

- **One sweep family.** Extrude sweeps a profile along a line, revolve along an arc, sweep along a curve, coil along a helix (FreeCAD's helix is a sweep), loft between profiles. Pipe is a sweep with its own section. Primitives are a sketch plus an extrude or revolve.
- **Booleans in every creating feature.** Fusion, Onshape and Shapr3D give each creating feature an operation: "Many of our tools are 'combination' tools and serve many purposes like creating new material …" ([Onshape, Feature Basics](https://cad.onshape.com/help/Content/PartStudio/feature_basics.htm)). SolidWorks and FreeCAD split each into a pair (Extruded Boss/Cut, Pad/Pocket). Combine is the same boolean on bodies.
- **Offsets.** Shell, thicken, offset face, Fusion's thin extrude ("Wall Thickness", "Wall Location: Side 1, Side 2, Center", [Extrude](https://help.autodesk.com/cloudhelp/ENU/Fusion-Model/files/SLD-EXTRUDE-SOLID.htm)) and rib offset faces or profiles. Draft rotates faces instead, Shapr3D folds it into Extrude.
- **Conveniences over cuts.** Hole is a revolved or extruded cut with standard sizes at sketch points. A modelled thread is a helical sweep cut. Emboss and wrap project a profile onto a face, then extrude it. Rib and web are thin extrusions up to the next faces.
- **Copies.** Move, mirror, scale and patterns are transforms of a copy, joined or not. They differ in what they copy: a feature (re-applied at each place, FreeCAD only knows this kind), faces, or bodies. In code-CAD a pattern is a loop.
- **One gesture, many features.** Fusion's Press Pull dispatches by what is selected: a profile opens Extrude, an edge Fillet, a face Offset Face ([Press Pull](https://help.autodesk.com/view/fusion360/ENU/?guid=GUID-02F9ADA3-7556-42A9-8AD1-552728D537AB)).

So the core that the other features build on is: sweeps (extrude, revolve, sweep, loft), booleans, blends (fillet, chamfer), offsets (shell, draft, thicken, offset face), transforms with patterns and mirror, split, and construction geometry to place sketches and axes. Everything else is a convenience over it.

## Extrude's options

Our only creating feature, against Fusion's ([Extrude](https://help.autodesk.com/cloudhelp/ENU/Fusion-Model/files/SLD-EXTRUDE-SOLID.htm)):

| Option | Fusion | Us |
|---|---|---|
| Profiles | sketch profiles or faces | sketch regions ([21](21-embedding.md#implementation)) |
| Start | Profile Plane, Offset, Object | the sketch's plane |
| Direction | One Side, Two Sides, Symmetric | `one`, `two`, `symmetric` |
| Extent | Distance, To Object (face, adjacent faces, body, through body), All | `distance`, `through`, `to` the plane of a planar face |
| Taper angle | ✓ | `taper`, to one side |
| Operation | Join, Cut, Intersect, New Body, New Component | `new`, `join`, `cut`, `intersect` |
| Thin extrude | ✓ | `thin`, `thickness`, `wall`: `inside`, `outside`, `center`; of regions or of a sketch's `paths`, open or closed |

## Where we stand

The library has extrude with Fusion's options, revolve, sweep, loft, fillet, chamfer, shell, draft, combine, moves, rotations, scales and copies, mirrors, and linear, circular and instance patterns of bodies and of features, construction planes and axes, splits by a plane, a face or a body, holes, cosmetic and modelled threads, ribs, emboss, primitives, offsets of planar faces, and sketches on origin planes, construction planes and planar faces, made of rectangles, circles, polygons, SVG paths and text ([Implementation](#implementation)). What is missing of the core is a replicad call away in `body()` (non-uniform scaling), but without a form or history names; of the conveniences, webs and wrapping onto other faces than cylinders are missing.

## Suggested order

By how many of the six programs have a feature, what it unlocks, and what the library already has:

1. **Revolve.** All six have it, naming is prototyped. It needs an axis: a sketch line, an origin axis or a straight edge.
2. **Extrude's options:** `intersect`, symmetric and two-sided, to a face, taper. Each is a small change to one feature.
3. **Transforms:** rotation and mirror next to `move`, then linear and circular patterns of bodies and of features.
4. **Shell and draft,** together with [04](04-kernel-robustness.md), since both are known to fail in OCCT.
5. **Construction geometry:** offset, angled and three-point planes, axes. Sweep and loft need it to place their profiles.
6. **Sweep and loft,** with paths from sketch curves and edges.
7. **Split body**, using piece names ([24](24-piece-names.md#implementation)).
8. **Hole and thread,** conveniences over revolved and swept cuts.
9. **Primitives, rib, emboss, offset face**: conveniences, after the core.

## Implementation

The whole [suggested order](#suggested-order), in the feature library: [`sweeps.ts`](../src/features/src/sweeps.ts) (revolve, sweep, loft), [`features.ts`](../src/features/src/features.ts) (extrude), [`transforms.ts`](../src/features/src/transforms.ts), [`instances.ts`](../src/features/src/instances.ts), [`offsets.ts`](../src/features/src/offsets.ts), [`split.ts`](../src/features/src/split.ts), [`hole.ts`](../src/features/src/hole.ts), [`thread.ts`](../src/features/src/thread.ts), [`rib.ts`](../src/features/src/rib.ts), [`emboss.ts`](../src/features/src/emboss.ts), [`primitives.ts`](../src/features/src/primitives.ts), [`construct.ts`](../src/features/src/construct.ts), with axes and planes in [`datums.ts`](../src/features/src/datums.ts) and what the creating features share in [`ops.ts`](../src/features/src/ops.ts). Tests: [`revolve.test.ts`](../src/features/test/revolve.test.ts), [`sweep-loft.test.ts`](../src/features/test/sweep-loft.test.ts), [`extrude-options.test.ts`](../src/features/test/extrude-options.test.ts), [`transforms.test.ts`](../src/features/test/transforms.test.ts), [`copy.test.ts`](../src/features/test/copy.test.ts), [`feature-patterns.test.ts`](../src/features/test/feature-patterns.test.ts), [`offsets.test.ts`](../src/features/test/offsets.test.ts), [`split.test.ts`](../src/features/test/split.test.ts), [`hole.test.ts`](../src/features/test/hole.test.ts), [`thread.test.ts`](../src/features/test/thread.test.ts), [`rib.test.ts`](../src/features/test/rib.test.ts), [`emboss.test.ts`](../src/features/test/emboss.test.ts), [`primitives.test.ts`](../src/features/test/primitives.test.ts), [`construct.test.ts`](../src/features/test/construct.test.ts), and in the editor [`cad-features-core.spec.ts`](../src/harness/e2e/tests/cad-features-core.spec.ts).

- **Axes.** An axis parameter takes an origin axis, `axis("Z")`, a construction axis, a sketch's straight segment from its start to its end, `sketch1.line("left")`, or a straight or circular edge or a cylindrical face, whose body is a parameter of its own (`axisBody`), as a sketch's face's is (`body`). The form lists the origin axes, the construction axes before the feature and the lines of its own sketch, and picks edges and faces in the view.
- **Revolve** names its faces as an extrusion does: a side face by the segment it was swept from, the caps of a revolution that isn't all the way round `start` and `end`. A segment that ends on the axis of a revolution all the way round makes a disc that OCCT's history doesn't report ([kernel findings](#kernel-findings)); it is named by the segment whose middle lies on it, as research/03's prototype names it. A profile on both sides of the axis, or an axis perpendicular to the sketch, fails with why. `direction` and `angle2` are an extrusion's `direction` and `distance2`.
- **Sweep and loft.** A sweep goes along a path of a sketch, `sketch2.path("route")`, an SVG's or an open `polyline()`, or along edges of a body that make one path end to end (`BRepOffsetAPI_MakePipe`); the profile keeps its place relative to the path. A loft goes through one profile of each of its sketches, smooth or `ruled` (`BRepOffsetAPI_ThruSections`), and its side faces are named by the segments of the first section, numbered where one segment starts several faces, as a ruled loft through three sections does. Profiles with holes don't loft. The editor offers the sketches' paths, open ones first, and picks edges, and a loft's sections are picked as a combine's tools are.
- **Extrude's options.** Two sides start the extrusion on the second side, so its start cap is there. Up to a face goes to the plane of a planar face: one parallel to the sketch at its distance, a slanted one by cutting the extrusion off with the plane's half-space, whose face in it is the end cap. A face whose plane crosses the profile, one along the extrusion, and curved faces fail. A taper tilts the side faces about the sketch's plane with `BRepOffsetAPI_DraftAngle`, as a draft does. A thin extrusion extrudes a wall along the outline of one region without holes, inside, outside or centred on it (`BRepOffsetAPI_MakeOffset` with sharp corners): its outer sides are named by their segments and its inner sides as their offsets, `extrude1.offset(extrude1.side.front)`. Given a sketch's `paths` instead, as Fusion's thin extrusion of sketch curves, it extrudes a wall along each: a closed one as a region's outline, so that a region with a hole is its two loops; an open one as a strip to its left, its right or both, its ends `extrude1.side.start` and `.end`, which makes a simple web.
- **Moves and copies.** `move`, `rotate` and `scale`, uniformly about a point, transform a body in place, as Fusion's Move does without "Create Copy": they consume it, and its faces keep their names, so that references to them hold. `copy` makes a copy, a lineage of its own, whose faces are named through it. `mirror` and the patterns join the body with its copies, fused where they overlap, so that a half mirrored in its middle is one solid, and consume it. The body's own faces keep their names; a copy's are named through the feature, as a `copy`'s are ([07](07-poc-modelling-ui.md#the-reference-syntax)): `mirror1.plate.end`, and by number, the body being the first, `pattern1.copy2.plate.end`.
- **Patterns of features.** A linear or circular pattern given `features` repeats them instead of copying its body: `linearPattern({ body: rounded, features: [pin, rounded], count: 3, x: 20 })`. The library runs each feature's call again for every instance, on the body as the instance before left it, with its placement moved: its sketch's plane, its origin plane, axis or point in space, and a point on a face that isn't moved, e.g. a hole's centre on a plate, along that face. A fillet or chamfer goes along: its references to the repeated features' faces are put through the instance, and one whose edge touches none of them fails the pattern, as every instance would round that edge again. Features without a place of their own, e.g. a shell or a combine, can't be repeated. An instance's faces are named through the pattern and its number, `pins.copy2.pin.end`, what it split through the pattern. The features have to be in the pattern's body's history, the first working on a body before them; they are repeated on the body as it is, e.g. a cut made before a chamfer elsewhere on it. The form picks them as features, not bodies: "Select features" takes a timeline entry, or in the view the feature that made the face clicked (the latest that made it, e.g. a pattern rather than what it repeats, not one that only split it), and hovering a face shows that feature as hovering its entry does, its faces or what it added.
- **Instance patterns** repeat a body or features at the points of a sketch, `points({ o: [5, 10], a: [22, 4], b: [31, 15] })`, each moved by where its point is from the point `origin`, at all the others or those in `at`, and name each instance by its point, `pins.b.pin.end`, so that adding a point names no other instance anew. They place things where a sketch says, however irregular, as SolidWorks' Sketch Driven Pattern does for features; Fusion only places holes at sketch points. Points are drawn as small crosses. Turning instances, and editing or skipping one, remain open.
- **Shell and draft.** A shell's walls go inside or outside; without open faces it is a closed hollow, the body's offset cut out of it. Each wall's other side is named as the offset of the face it lies under, `shell1.offset(plate.side.front)`, a new kind of name; an opened face's rim keeps the face's name, as OCCT reports it modified into the rim. A draft tilts faces about a plane, narrowing the way the plane faces for a positive angle; its faces keep their names.
- **Split.** `const { above, below } = split({ body, plane })` makes two bodies, the part on the side the plane's normal points to and the other, each possibly several solids, as Fusion's Split Body makes several bodies of one. A face the plane cuts in two is a piece in each part, which its own name names there, since each part has one (research/24's piece names); the faces along the plane are `split1.cut`, a new kind of name. A failed split leaves the body above and nothing below, so that what uses either goes on. The editor declares both parts, by their keys, and shows the second beside the first. A face that isn't flat splits by its surface beyond its edges, as far as a body reaches along a cylinder or a cone, all of a sphere or a torus, a free-form face as it is; above is where the face faces, by the point of a part farthest from the surface, as a ring's centroid lies on its axis. A body splits into what is outside it, above, and inside it, below, the faces along its cut named as its own through the split, `split1.cutter.side.front`.
- **Holes** are a revolved cut at a point of a planar face, in the face's sketch frame, as Fusion's Hole at a point: simple, counterbored or countersunk, by a depth with a drill point of `tip` degrees or through. Their faces are named by the parts of a hole, `hole1.side.wall`, `.tip`, `.bore`, `.floor`, `.sink`, and the cut starts a millimetre above the face, so that it never meets the face exactly. Holes at several points are a pattern of one; a tapped hole is a hole and a thread.
- **Threads** are modelled: a 60° V groove, ISO metric's depth by default, swept along a helix on a cylindrical face (`BRepOffsetAPI_MakePipeShell` in binormal mode, which keeps the V in the plane through the axis) and cut, into a shaft or out of a hole, as the face faces away from its axis or towards it. Its flanks are `thread1.side.flank` and `.flank2`. A cut takes about half a second for a dozen turns. A cosmetic thread, `cosmetic: true`, leaves the face as it is: the body carries it as it carries a decal, through later features, moves, copies, patterns and joints, and the view draws it as a helix a hair off the face.
- **Ribs** reach from an open path of a sketch, across the sketch's plane and square to the line from the path's start to its end, until they meet the body, half their thickness to each side of the plane, as Fusion's Rib "To Next": a long slab, cut by the body, of which the part along the path is joined. A diagonal in the corner of an L fills the triangle. The top is named by the path's segments, `rib1.side.a`, the flat sides `rib1.start` and `rib1.end`. Webs, which Fusion grows from a sketch's curves into a network, remain open.
- **Emboss** raises regions of a sketch from a face of a body, or sinks them into it, projected along the sketch's normal: the layer between the body and its offset by the depth, within the projection, on that face, as Fusion's Emboss without "Wrap to face". On a cylinder, the raised profile's top is round as the cylinder is and its outline is the projection's; where a closed face meets the projection twice, the near side, which the sketch looks at, is raised. The tops are `emboss1.offset(face)`, the walls `emboss1.side.a`. With `wrap: true`, the profile wraps round a cylindrical face instead, as with Fusion's "Wrap to face": lengths across the axis become lengths round the cylinder and those along it stay, so that a label keeps its size and area. The sketch lies along the axis. Its edges become edges in the cylinder's parameters, lines as lines and curves through points of them, which bound a face on the cylinder, thickened by the depth (`MakeThickSolidBySimple`). Wrapping onto cones and free-form faces remains open.
- **Primitives** are a sketch and a sweep in one: a box and a cylinder on a plane, named as extrusions of a rectangle (`box1.side.front`) and a circle (`cylinder1.side.wall`) are, a sphere and a torus of one face each (`sphere1.side.surface`), each with an operation as an extrusion has.
- **Offset face** moves planar faces along their normals as Fusion's Press Pull does, by a prism of each joined or cut, and keeps names: the moved face its own, and the strip from each of its edges the name of the face across that edge, so that a side face that grows stays one face, as unifying merges the strip into it.
- **Construction geometry.** `offsetPlane`, `anglePlane`, `pointsPlane`, `pointsAxis` and `planesAxis` are features, so that a plane made from a face follows the face, and what they make is the plain data an origin plane or axis is, which every plane or axis parameter takes. The trace has it (`datum`); one that fails makes a broken plane or axis, which fails what uses it. The editor draws one as an outline, a square for a plane and a line for an axis, while it is open or hovered, adds them from the toolbar's Construct menu, and lists them in plane and axis fields.
- **Forms show only what applies.** A parameter's schema says which choices it depends on (`when`), e.g. an extrusion's `distance2` only for two sides, and a choice that hides parameters takes their arguments out of the code, a target that was consumed coming back into the result.

### Kernel findings

- `BRepOffsetAPI_DraftAngle` reports no `Modified` faces for the faces it tilts, only `ModifiedShape`; `modification` in [`ops.ts`](../src/features/src/ops.ts) asks for both.
- `BRepOffsetAPI_MakeThickSolid` with walls thicker than the body allows returns either a shape that isn't valid or the body as it was, without walls, and reports success; a shell checks for both.
- `BRepPrimAPI_MakeRevol` reports the discs of segments that end on the axis for a revolution part of the way round, but not for one all the way round.
