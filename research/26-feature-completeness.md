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
| Revolve | ✓ | ✓ | ✓ boss, cut | ✓ Revolution, Groove | ✓ | ✓ | `body()` |
| Sweep | ✓ | ✓ | ✓ boss, cut | ✓ Additive/Subtractive pipe | ✓ | ✓ | `body()` |
| Loft | ✓ | ✓ | ✓ boss, cut | ✓ Additive/Subtractive loft | ✓ | ✓ | `body()` |
| Helix, coil | ✓ Coil | ~ `helix` curve, then sweep | ~ helix curve, then sweep | ✓ Additive/Subtractive helix | ~ Revolve's helix option | ~ `Helix` curve, then sweep | `body()` (`makeHelix`) |
| Pipe | ✓ | ~ sweep | ~ sweep | ~ pipe | ~ sweep | ~ sweep | `body()` |
| Thicken a surface | ✓ | ✓ | ✓ | – | ? | ✓ | – |
| Rib, web | ✓ Rib, Web | ✓ `rib` | ✓ Rib | – | – | – | – |
| Emboss, wrap | ✓ Emboss | ✓ `wrap` | ✓ Wrap | – | ✓ Wrap & Emboss | ~ `project` | – |
| Primitives | ✓ box, cylinder, sphere, torus | – | – | ✓ eight, additive and subtractive | ✓ | ✓ | `body()` |

### Changing a body

| | Fusion | Onshape | SolidWorks | FreeCAD | Shapr3D | build123d | Us |
|---|---|---|---|---|---|---|---|
| Fillet | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ constant radius |
| Chamfer | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ equal distances |
| Shell | ✓ | ✓ | ✓ | ✓ Thickness | ✓ | ✓ `offset(openings=…)` | `body()` |
| Draft | ✓ | ✓ | ✓ | ✓ | ~ Extrude's draft angle | ✓ | `body()` |
| Offset, move, replace, delete faces | ✓ Press Pull, Offset Face, Replace Face | ✓ `moveFace`, `replaceFace`, `deleteFace` | ✓ Move Face | – | ✓ Offset Face, Replace Face | – | – |
| Scale | ✓ | ✓ `transformCopy` | ✓ | ~ inside MultiTransform | ✓ | ✓ | `body()` |
| Combine (join, cut, intersect) | ✓ | ✓ `boolean` | ✓ Combine | ✓ Boolean | ✓ Union, Subtract, Intersect | ✓ | ✓ |
| Split body | ✓ Split Body, Silhouette Split | ✓ `splitpart` | ✓ Split | – | ✓ | ✓ | `body()` (`cutPlane`) |

### Copies

| | Fusion | Onshape | SolidWorks | FreeCAD | Shapr3D | build123d | Us |
|---|---|---|---|---|---|---|---|
| Move, rotate | ✓ Move/Copy, Align | ✓ `transformCopy` | ✓ Move/Copy Bodies | – | ✓ Move/Rotate, Align | ✓ | ~ `move` translates a copy; rotation in `body()` |
| Mirror | ✓ | ✓ | ✓ | ✓ Mirrored | ✓ | ✓ | `body()` |
| Linear, circular pattern | ✓ | ✓ | ✓ | ✓ | ✓ | ~ locations in code | ~ a loop |
| Pattern along a curve | ✓ Pattern on Path | ✓ `curvePattern` | ✓ Curve Driven | – | – | ~ code | ~ a loop |
| What a pattern copies | faces, features, bodies, components | features, faces, parts | features, faces, bodies | features | bodies, faces, profiles | shapes | – |

### Holes, threads and construction geometry

| | Fusion | Onshape | SolidWorks | FreeCAD | Shapr3D | build123d | Us |
|---|---|---|---|---|---|---|---|
| Hole (counterbore, countersink, tapped) | ✓ | ✓ | ✓ Hole Wizard | ✓ | – | ✓ `Hole`, `CounterBoreHole`, `CounterSinkHole` | ~ a cut extrusion of a circle |
| Thread | ✓ cosmetic or modelled | ✓ `externalThread`, tapped holes | ✓ | ~ the Hole's modelled thread | ✓ | – | – |
| Planes | ✓ eight kinds | ✓ `cplane` | ✓ | ✓ datums | ? | ✓ in code | ~ origin planes with an offset; planar faces |
| Axes, points, coordinate systems | ✓ | ✓ `mateConnector` | ✓ | ✓ | ✓ axis | ✓ in code | – |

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
| Direction | One Side, Two Sides, Symmetric | one side |
| Extent | Distance, To Object (face, adjacent faces, body, through body), All | `distance`, `through` |
| Taper angle | ✓ | – |
| Operation | Join, Cut, Intersect, New Body, New Component | `new`, `join`, `cut` |
| Thin extrude | ✓ | – |

## Where we stand

The library has extrude, fillet, chamfer, combine, translated copies, and sketches on origin planes and planar faces, made of rectangles, circles, polygons, SVG paths and text. Most of the missing core is a replicad call away in `body()` (`revolve`, `sweepSketch`, `loftWith`, `shell`, `draft`, `mirror`, `rotate`, `scale`, `cutPlane`), but without a form or history names.

Three of the missing features have their naming prototyped: revolve, pattern and shell ([`model.ts`](03-topological-naming/prototype/src/model.ts)), with OCCT's quirks known: "`BRepPrimAPI_MakeRevol` reports no `Generated` face for profile edges that touch the axis" and "OCCT's shell is fragile" ([03](03-topological-naming.md#kernel-findings)).

## Suggested order

By how many of the six programs have a feature, what it unlocks, and what the library already has:

1. **Revolve.** All six have it, naming is prototyped. It needs an axis: a sketch line, an origin axis or a straight edge.
2. **Extrude's options:** `intersect`, symmetric and two-sided, to a face, taper. Each is a small change to one feature.
3. **Transforms:** rotation and mirror next to `move`, then linear and circular patterns of bodies. Patterns of features and what a loop of features is named are open ([07](07-poc-modelling-ui.md#open)).
4. **Shell and draft,** together with [04](04-kernel-robustness.md), since both are known to fail in OCCT.
5. **Construction geometry:** offset, angled and three-point planes, axes. Sweep and loft need it to place their profiles.
6. **Sweep and loft,** with paths from sketch curves and edges.
7. **Split body**, using piece names ([24](24-piece-names.md#implementation)).
8. **Hole and thread,** conveniences over revolved and swept cuts.
9. **Primitives, rib, emboss, offset face**: conveniences, after the core.
