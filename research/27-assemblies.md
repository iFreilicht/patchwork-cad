# Assemblies

How a model places other parts by joints, and shapes its own geometry by their motion: a part inserted with a revolute joint, and a clearance cut from the original part for its rotation. [Scene](https://github.com/inkandswitch/patchwork-experiments/tree/scene-stage/scene) arranges and composes 3D objects, but it won't constrain their motion or shape geometry from other models, so this is the model's own; step 9 of [21](21-embedding.md#suggested-order) leaves it here. A report with two prototypes ([`experiment/`](27-assemblies/experiment/)): joints as features of the library ([Prototype A](#prototype-a-joints)), and the volume a part sweeps through a joint's range ([Prototype B](#prototype-b-swept-volumes)).

## The problem

Two problems that the example joins:

1. **Placing a part by a joint:** where the part lies follows from a face or edge of each part and the joint's value, an angle or an offset, within a range. This is what CAD assemblies do.
2. **Shaping geometry by motion:** what a part sweeps through its joint's range, grown by a gap, cut from another part. CAD programs leave this to the user ([Prior art](#swept-volumes)).

Both must stay in the model's code: the clearance changes what the model is, and a model "MUST stay plain, portable JS" ([02](02-model-storage.md#design-goal-portable-models)).

## Prior art

### CAD programs

- **Fusion separates bodies from components, and only components move:** "A Body is a single container for a contiguous 3D shape", "Each component can contain multiple bodies, but you cannot create joints or motion between bodies", and "If you need to create joints and motion between bodies, they need to reside in separate components" ([Bodies](https://help.autodesk.com/cloudhelp/ENU/Fusion-Assemble/files/GUID-C1AB4941-D7AD-4D27-A035-2FA9208635B6.htm)). It has seven joint types: "The Rigid joint type locks components together and removes all degrees of freedom", "The Revolute joint type lets a component rotate around the Joint Origin, with no additional translation", "The Slider joint type moves a component along a single axis, with no additional rotation", "The Cylindrical joint type lets a component rotate around and move along a single axis", "The Pin-Slot joint type lets a component rotate around one axis and move along a different axis", "The Planar joint type lets a component move along two axes and rotate around a single axis", and Ball, which "lets a component rotate around all 3 axes using a gimbal system (3 nested rotations)" ([Joint types](https://help.autodesk.com/cloudhelp/ENU/Fusion-Assemble/files/GUID-8818AE31-958A-4A59-989B-9875A174C67A.htm)). A component of another design is edited where it is placed, and geometry it takes from the others is an explicit reference: "When you reference the geometry of an inactive component, an Assembly Reference folder is created in the Browser" ([Edit an external component in context](https://help.autodesk.com/cloudhelp/ENU/Fusion-Assemble/files/ASM-EDIT-COMP-PARENT.htm)).
- **Onshape mates connectors: frames on the parts:** "Mate connectors are local coordinate systems located on or between entities. They are used in a Mate feature to locate and orient instances with respect to each other." Its mates are Fusion's joints and a few more (Fastened, Revolute, Slider, Planar, Cylindrical, Pin slot, Ball, Parallel, Tangent, Width), with limits, "Use Limits to restrict a mate's range of motion", solved together: "Onshape solves Mates simultaneously so order won't affect a Mate" ([Mates](https://cad.onshape.com/help/Content/mate.htm)). Geometry taken from an assembly into a part is a snapshot: "An Assembly context (snapshot) is created", "Updates are never applied automatically", and "You can also create multiple Contexts of the same Assembly in various articulated positions" ([Modeling In-Context](https://cad.onshape.com/help/Content/Assembly/modeling_in_context.htm)).
- **FreeCAD 1.0's Assembly workbench** has the joint types `Fixed`, `Revolute`, `Cylindrical`, `Slider`, `Ball`, `Distance`, `Parallel`, `Perpendicular`, `Angle`, `RackPinion`, `Screw`, `Gears` and `Belt` ([`JointObject.py`](https://github.com/FreeCAD/FreeCAD/blob/main/src/Mod/Assembly/JointObject.py)), solved by OndselSolver ([`AssemblyObject.cpp`](https://github.com/FreeCAD/FreeCAD/blob/main/src/Mod/Assembly/App/AssemblyObject.cpp) includes `OndselSolver/ASMTAssembly.h`). [OndselSolver](https://github.com/FreeCAD/OndselSolver) is C++17 under the LGPL 2.1, about 42,000 lines without dependencies (commit `4be80ee`, counted), so a wasm build looks possible; it wasn't tried.

### Code-CAD

- **build123d places a part once, by a pair of joints, without a solver:** "Joint’s enable Solid and Compound objects to be arranged relative to each other in an intuitive manner", "with the same degree of motion that is found with the equivalent physical joints", and "Joint’s always work in pairs". `connect_to` moves the other part: "the connect_to() method can be used to repositioning another part relative to self which stay fixed", and "The connect_to() method only does a one time re-position of a part and does not bind them in any way". Its pairs: "RevoluteJoint | RigidJoint | Hinge", "LinearJoint | RigidJoint, RevoluteJoint | Slider or Pin Slot", "CylindricalJoint | RigidJoint | Screw", "BallJoint | RigidJoint | Gimbal", "RigidJoint | RigidJoint | Fixed" ([Joints](https://build123d.readthedocs.io/en/stable/joints.html)). A chain of joints is placed part by part, each on one placed before.
- **CadQuery solves constraints numerically:** "When at least one constraint is supplied and the method solve() is run, an optimization problem is set up", and "The solver varies the location of the assembly's children and attempts to minimize the sum of all cost functions"; it warns that "In an underconstrained system the solver may not move an object if it does not contribute to the cost function" and "initial locations can cause the solver to converge on one particular solution" ([Assemblies](https://cadquery.readthedocs.io/en/latest/assy.html)). The optimizer is casadi's IPOPT ([`solver.py`](https://github.com/CadQuery/cadquery/blob/master/cadquery/occ_impl/solver.py): `import casadi as ca`, `"ipopt"`).
- **replicad has no assemblies;** its `createAssembly` only exports ([01](01-basic-idea-and-literature.md#problems-and-risks)).

### Swept volumes

Searching Fusion's and Onshape's help found no tool for the volume a moving part sweeps. Siemens NX's Swept Volume, since NX 11, "Sweeps a solid body along a path using various options to control the orientation of the tool with respect to the path" and can "either substract it from or intersect it with a target body" ([NX video tutorials](https://nxcadtutorials.blogspot.com/2018/06/nx-11-swept-volume.html)): a tool's path, for machining, not a joint's range. A clearance for a joint's motion is left to the user, e.g. with copies of the part at steps of the motion.

## Design questions

1. **Where an assembly lives:** in the model's code. A joint is a feature; a part of another model is an import adopted as bodies ([`body()`](11-adopting-shapes.md#body), as [21](21-embedding.md#files-as-modules) imports a model), with the [configuration](17-parameters.md#configurations-and-named-views-in-the-model-document) it is built with. Fusion's split of bodies and components isn't needed for motion: any body can be a joint's part.
2. **Connectors:** a frame taken from a face or an edge of each part, as Onshape's mate connectors and Fusion's joint origins: a plane's centroid and normal, a cylinder's axis, a circle's centre and axis.
3. **Trees or loops:** build123d's one-time placement composes along a tree of joints without a solver; a loop, e.g. a four-bar linkage, needs one (OndselSolver, or a solver as CadQuery's).
4. **Motion into geometry:** a clearance, the part's swept volume grown by a gap, cut from another body.

## Prototype A: joints

[`joints.ts`](27-assemblies/experiment/src/joints.ts) defines `rigid`, `revolute` and `slider` as features of the library ([`defineFeature`](../src/features/src/feature.ts)), and `clearance`, which cuts what a joint's part sweeps through the joint's range from a body (prototype B's sweep):

```js
const base = body(() => base_model.default(base_model.defaultParams));
const lid = body(() => lid_model.default(lid_model.defaultParams));
const hinge = revolute({ base, at: base.faceAt([0, 20, 10]), part: lid, to: lid.faceAt([-20, 0, 0]), angle: 30, range: [0, 120] });
const cleared = clearance({ body: base, joint: hinge, gap: 0.5 });
return { base: cleared, lid: hinge };
```

- **A joint places a copy of its part** so that the part's connector `to` lies on the base's connector `at`, facing it (z against z, as faces in contact; `flip` turns it round), turned by `angle` about the connector's z, or moved by `offset` along it. Its faces are named through the joint, as `move` names its copy's ([07](07-poc-modelling-ui.md#the-feature-library)): `hinge.lid.faceAt([-20, 0, 0])`. A value outside `range` fails the joint ("angle: 130 is outside its range, 0 to 120"), and a lenient build goes on, as with any failing feature.
- **A connector's frame is taken in its body's own coordinates and carried with the body.** Taken from the world, its x, and so a joint's angle 0, didn't turn with a placed part: a chain's second arm measured its angle from world X, not from the first arm (arm tips at (40, −40) and (0, −80) for 90° and 0°, and 90° and 90°). Each placed body keeps its placement, the joints' transformations composed, which `connector` inverts to find the face in the part's coordinates.
- **Results** ([`results-joints.json`](27-assemblies/experiment/results-joints.json)): the lid's bore axis lies on the base's at 0°, 45° and 110° (0 apart), and the lid's centre turns about it by exactly the angle; a chain of two arms ends at (80, 0), (0, −80) and (−40, −40) for (0°, 0°), (90°, 0°) and (90°, 90°), its second joint on `j1.arm1.faceAt([40, 1.273, 2.5])`; the hinge's clearance in the base, through 0–120°, removes 1200.4 mm³ in 2.3 s exactly (21 faces), and 1196.5 mm³ in 3.0 s with 32 copies (30 faces); with a gap of 0.5 mm, the exact sweep fails on a torus of the grown lid that folds and can't be split by a plane, and 32 copies remove 1297.4 mm³ in 24.8 s.
- **Changing the angle rebuilds the clearance,** though it depends on the range alone: its joint argument, the placed part, changed. Computed in the joint's frame, from the unplaced part, it would be reused ([25](25-feature-caching.md)).

## Prototype B: swept volumes

[`sweep.ts`](27-assemblies/experiment/src/sweep.ts) computes what a part sweeps through a revolute's or a slider's range in two ways, for four cases: a lever turning about its bore, a filleted flap about a hinge axis below it, an arm with a boss and a slanted end about a skewed axis, and the lever sliding diagonally.

- **Copies:** the part at n + 1 steps of the range, fused in pairs, then pairs of those (one fuse of 129 copies ran OCCT out of its wasm memory). Each copy lies inside the swept volume, so copies cut too little, by the slivers between them: about r·Δθ²/8 deep at radius r for steps of Δθ, e.g. 0.02 mm at 40 mm for 32 steps through 120°.
- **Exact:** a point the part sweeps is first reached by a face that moves out of the body there, unless the part covers it at the start. So the swept volume is the part at the start and what its faces that move outwards (v·n > 0, with v the velocity of a point and n the face's normal) sweep: each such face revolved about the axis (`BRepPrimAPI_MakeRevol`) or extruded along the slide (`BRepPrimAPI_MakePrism`), fused. Faces that move along themselves (perpendicular to the axis, or surfaces of revolution about it) sweep no volume.
- **A face whose normal turns through the motion's direction folds:** part of it moves outwards and part inwards, and its sweep is no solid, which OCCT's booleans fail on or misread. Such a face is split where v·n = 0, its silhouette for the motion, which for a rotation is a plane through the axis for planes, spheres and cylinders parallel to the axis, and for a slide a plane through the axis of a cylinder, a sphere or a torus; other candidate planes through the axis and the face's centroid, circle centres or vertices are tried, and a split is kept if no piece folds. A face whose silhouette isn't planar, e.g. a cylinder about an axis skewed to the rotation's, can't be split so, and the exact method gives up.
- **OCCT's fuses of the sweeps are fragile:** a sweep meets its neighbours tangentially along their common edges, and the split pieces along the silhouette, where the swept surface touches the face. A fuse fails in one order and succeeds in another, and fuzzy values (1e-6 to 1e-2) don't help; it can also succeed with a valid solid that has lost volume. Six variants are tried in turn (outward faces only or all, with or without the part at the end of the range, in either order), and a fuse that has less volume than either of its arguments counts as failed.

Results ([`results-sweep.json`](27-assemblies/experiment/results-sweep.json), Node 24, replicad-opencascadejs 1.1.0; volumes in mm³, the deficit is what copies lack of the exact volume):

| Case (faces) | Exact | 8 copies | 32 copies | 128 copies | Clearance cut, exact / 32 copies | Exact, part grown by 0.5 |
|---|---|---|---|---|---|---|
| Lever, revolute 0–90° (10) | 12143.4, 1.6 s, 10 faces | −1.6 %, 0.3 s | −0.096 %, 0.9 s | −0.006 %, 4.8 s | 7 / 25 faces | every variant fails, 136 s |
| Flap, revolute 0–120° (26) | 17134.2, 15.1 s, 38 faces, 6 split | −22 %, 0.8 s | −0.49 %, 7.7 s, 634 faces | −0.045 %, 58 s, 1818 faces | 12 / 112 faces | 19195.0, 4.4 s |
| Arm, skewed axis −30–60° (11) | unsupported: a cylinder folds | 0.4 s | 3.0 s, 542 faces | 27 s, 2156 faces | – / 79 faces | the part can't be grown |
| Lever, slider 30 (10) | 10012.6, 0.15 s, 4 split | −1.5 %, 0.2 s | −0.022 %, 0.9 s | −0.001 %, 5.0 s | 7 / 7 faces | 12262.4, 6.8 s |

- **The exact volume is right where it succeeds:** each of five copies at positions between the steps lies inside it (nothing of them is outside), and the copies converge on it: from 32 to 128 copies, their deficit shrinks 16 times for the lever and the slider, as 1/n², and 11 times for the flap. Grown by the gap, the slider's exact volume and 32 grown copies of it agree (12262.4 and 12260.0), as do the flap's (19195.0 and 19122.0).
- **Exact is cheap when it works at once** (0.15 s), and costs where variants fail first (15 s for the flap, 136 s for the grown lever that fails in all six); copies cost what their count does, from 0.03 s per copy of the lever to 0.25 s per copy of the filleted flap at 32, and more per copy at 128 (0.45 s for the flap), as each fuse meets more faces.
- **Exact geometry is what a designer would draw:** the lever's clearance has 7 faces, against 25 for copies, the flap's 12 against 112; copies leave a scalloped surface, as many faces as copies along the swept edges, which every later feature carries.

### Failures, explained

| Failure | Class | What it was |
|---|---|---|
| Fuses of sweeps empty or with negative volume | implementation bug, fixed | A reversed face sweeps a solid inside out; it is reversed back |
| One general fuse of all sweeps fails | kernel limitation | One piece breaks the fuse of all; pairwise fuses succeed |
| One fuse of 129 copies: "memory access out of bounds" | kernel limitation | OCCT's wasm heap; fused in pairs instead |
| A fillet's sweep breaks the fuse, at every order and fuzzy value | strategy limitation, worked around | The face folds; split at its silhouette |
| Faces split correctly still folded | implementation bug, fixed | Signs sampled over the face's parameter rectangle, outside a trimmed face; sampled at mesh nodes instead |
| Fuses fail at tangent seams, depending on order | kernel limitation | Variants tried in turn |
| A fuse valid but smaller than its arguments | kernel limitation | Checked by volume; counts as failed |
| Every gap failed, with absurd volumes | implementation bug, fixed | OCCT's offset of replicad's compound is a shell; the solid is offset and made a solid |
| The arm's skewed cylinder folds and can't be split | strategy limitation | Its silhouette isn't planar |
| The arm can't be grown | kernel limitation | OCCT's offset of it isn't a valid solid |

## Recommendation

- **Joints as features of the library, placed once, as build123d's:** `rigid`, `revolute` and `slider` first, with connectors from faces and edges taken in the part's own coordinates, an angle or offset, a range, and names through the joint. Without a solver, a model's joints form a tree, which covers parts on parts and the example; a loop is an error at its joint for now. The model stays plain JS: a joint is a function call, as every feature is.
- **Parts are bodies:** of the model itself, or of another model, imported and adopted with `body()` in a configuration; no separate notion of components. Whether Fusion's split is needed for a bill of materials or for Scene is left [open](#open).
- **A clearance feature with copies, exact where it can be:** copies are the method that never failed, and their error is known and small, so the default is copies of the part grown by the gap, as many as the gap needs: steps of Δθ ≤ √(8·tol/r) at the part's largest radius r for a tolerance tol well below the gap. The exact sweep is tried first, for its clean geometry: with the volume check it fails visibly, and copies take over. Both are slow for a model edited live (seconds), so the clearance is computed in the joint's frame, from the unplaced part, and so reused while only the joint's angle changes, and shown as progress ([23](23-build-progress.md)).
- **Interference, not geometry, for everything else:** whether placed parts overlap at the joint's value, or anywhere in its range at its steps, is a check with a warning.

## Suggested order

1. **Joints in the library:** `rigid`, `revolute`, `slider`, connectors from faces and edges, placements carried with placed bodies, ranges; tests as prototype A's.
2. **Joints in the editor:** the joint dialog with its connector picks on both bodies, the angle or offset and the range; a part placed from another model by a drop, with the role Part in "Use as" ([21](21-embedding.md#dropping-pasting-inserting)).
3. **Clearance:** copies of the grown part, the exact sweep where it succeeds, cached in the joint's frame.
4. **Interference checks** along a joint's range.
5. **Joints with more freedom:** cylindrical, pin-slot, planar, ball.
6. **Loops:** a solver, OndselSolver in wasm or another.

## Open

- Loops of joints and a solver: whether OndselSolver builds to wasm, its size, and how its joints map to the library's.
- Joints with two or three degrees of freedom (cylindrical, pin-slot, planar, ball), and a clearance for them: a sweep over two parameters.
- Contact and interference between placed parts, as a check rather than geometry.
- How Scene shows an assembly: the placed parts as one model's bodies, or each as a part of its own.
