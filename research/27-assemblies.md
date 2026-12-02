# Assemblies

How a model places parts by joints, and how a user moves them: a part inserted with a revolute joint, turned by dragging it. [Scene](https://github.com/inkandswitch/patchwork-experiments/tree/scene-stage/scene) arranges and composes 3D objects, but it won't constrain their motion or shape geometry from other models, so this is the model's own; step 9 of [21](21-embedding.md#suggested-order) leaves it here. A report with two prototypes ([`experiment/`](27-assemblies/experiment/)): joints as features of the library ([Prototype A](#prototype-a-joints)), and, for later, the volume a part sweeps through a joint's range ([Prototype B](#prototype-b-swept-volumes)); and the design of [moving joints](#moving-joints).

## The problem

1. **Placing a part by a joint:** where the part lies follows from a face or edge of each part and the joint's value, an angle or an offset, within a range. This is what CAD assemblies do.
2. **Moving a joint:** a user turns the lid to see it open, by dragging it or typing an angle. Where that value lives decides what dragging changes: the model, a user's view of it, or a named position ([Moving joints](#moving-joints)).
3. **Shaping geometry by motion,** e.g. a clearance cut for a part's rotation, is out of scope: a user gets it with simpler means, a body projected into a sketch before the joint is made and a circle constrained to it, once sketches can do that ([00](00-status.md#not-started)). Prototype B keeps what was found for later.

Placing must stay in the model's code: where a part lies is what the model returns, and a model "MUST stay plain, portable JS" ([02](02-model-storage.md#design-goal-portable-models)).

## Prior art

### CAD programs

- **Fusion separates bodies from components, and only components move:** "A Body is a single container for a contiguous 3D shape", "Each component can contain multiple bodies, but you cannot create joints or motion between bodies", and "If you need to create joints and motion between bodies, they need to reside in separate components" ([Bodies](https://help.autodesk.com/cloudhelp/ENU/Fusion-Assemble/files/GUID-C1AB4941-D7AD-4D27-A035-2FA9208635B6.htm)). It has seven joint types: "The Rigid joint type locks components together and removes all degrees of freedom", "The Revolute joint type lets a component rotate around the Joint Origin, with no additional translation", "The Slider joint type moves a component along a single axis, with no additional rotation", "The Cylindrical joint type lets a component rotate around and move along a single axis", "The Pin-Slot joint type lets a component rotate around one axis and move along a different axis", "The Planar joint type lets a component move along two axes and rotate around a single axis", and Ball, which "lets a component rotate around all 3 axes using a gimbal system (3 nested rotations)" ([Joint types](https://help.autodesk.com/cloudhelp/ENU/Fusion-Assemble/files/GUID-8818AE31-958A-4A59-989B-9875A174C67A.htm)). A component of another design is edited where it is placed, and geometry it takes from the others is an explicit reference: "When you reference the geometry of an inactive component, an Assembly Reference folder is created in the Browser" ([Edit an external component in context](https://help.autodesk.com/cloudhelp/ENU/Fusion-Assemble/files/ASM-EDIT-COMP-PARENT.htm)).
- **Onshape mates connectors: frames on the parts:** "Mate connectors are local coordinate systems located on or between entities. They are used in a Mate feature to locate and orient instances with respect to each other." Its mates are Fusion's joints and a few more (Fastened, Revolute, Slider, Planar, Cylindrical, Pin slot, Ball, Parallel, Tangent, Width), with limits, "Use Limits to restrict a mate's range of motion", solved together: "Onshape solves Mates simultaneously so order won't affect a Mate" ([Mates](https://cad.onshape.com/help/Content/mate.htm)). Geometry taken from an assembly into a part is a snapshot: "An Assembly context (snapshot) is created", "Updates are never applied automatically", and "You can also create multiple Contexts of the same Assembly in various articulated positions" ([Modeling In-Context](https://cad.onshape.com/help/Content/Assembly/modeling_in_context.htm)).
- **FreeCAD 1.0's Assembly workbench** has the joint types `Fixed`, `Revolute`, `Cylindrical`, `Slider`, `Ball`, `Distance`, `Parallel`, `Perpendicular`, `Angle`, `RackPinion`, `Screw`, `Gears` and `Belt` ([`JointObject.py`](https://github.com/FreeCAD/FreeCAD/blob/main/src/Mod/Assembly/JointObject.py)), solved by OndselSolver ([`AssemblyObject.cpp`](https://github.com/FreeCAD/FreeCAD/blob/main/src/Mod/Assembly/App/AssemblyObject.cpp) includes `OndselSolver/ASMTAssembly.h`). [OndselSolver](https://github.com/FreeCAD/OndselSolver) is C++17 under the LGPL 2.1, about 42,000 lines without dependencies (commit `4be80ee`, counted), so a wasm build looks possible; it wasn't tried.

### Code-CAD

- **build123d places a part once, by a pair of joints, without a solver:** "Joint’s enable Solid and Compound objects to be arranged relative to each other in an intuitive manner", "with the same degree of motion that is found with the equivalent physical joints", and "Joint’s always work in pairs". `connect_to` moves the other part: "the connect_to() method can be used to repositioning another part relative to self which stay fixed", and "The connect_to() method only does a one time re-position of a part and does not bind them in any way". Its pairs: "RevoluteJoint | RigidJoint | Hinge", "LinearJoint | RigidJoint, RevoluteJoint | Slider or Pin Slot", "CylindricalJoint | RigidJoint | Screw", "BallJoint | RigidJoint | Gimbal", "RigidJoint | RigidJoint | Fixed" ([Joints](https://build123d.readthedocs.io/en/stable/joints.html)). A chain of joints is placed part by part, each on one placed before.
- **CadQuery solves constraints numerically:** "When at least one constraint is supplied and the method solve() is run, an optimization problem is set up", and "The solver varies the location of the assembly's children and attempts to minimize the sum of all cost functions"; it warns that "In an underconstrained system the solver may not move an object if it does not contribute to the cost function" and "initial locations can cause the solver to converge on one particular solution" ([Assemblies](https://cadquery.readthedocs.io/en/latest/assy.html)). The optimizer is casadi's IPOPT ([`solver.py`](https://github.com/CadQuery/cadquery/blob/master/cadquery/occ_impl/solver.py): `import casadi as ca`, `"ipopt"`).
- **replicad has no assemblies;** its `createAssembly` only exports ([01](01-basic-idea-and-literature.md#problems-and-risks)).

### Moving joints

- **Fusion's joints have a value in the design, and dragging moves components outside it until it is captured.** "Use Drive Joints to move the joint with more precision. Enter exact values in the dialog or drag the manipulator handles in the canvas"; "Lock Motion locks the location of the joint", and "The home position is where the joint was first created, relative to the linked component. To redefine the home position, move the joint to the location you want, then click Set as Home Position" ([Edit joints](https://help.autodesk.com/cloudhelp/ENU/Fusion-Assemble/files/GUID-C0DCB65B-87F6-43AC-8A62-CC68B27EEB6E.htm)). A joint's limits have a Minimum, a Maximum and a Rest, which "Sets the resting position for components within the range of motion", and "Each change you make to joint limits has a parameter associated with it" ([Joint limits](https://help.autodesk.com/view/fusion360/ENU/?contextId=ASM-JOINT-LIMIT)). Components dragged are a state of their own: "The Capture Position command captures the positions of components that you recently moved or rotated", "Positions are captured silently as you move them until you activate a command that requires you to decide", then "A message displays, notifies you that some components have moved, and prompts you to capture or revert their positions", and Revert returns them: "The components in the assembly revert to their most recently captured position" ([Capture Position](https://help.autodesk.com/cloudhelp/ENU/Fusion-Assemble/files/ASM-CAPTURE-POSITION.htm)).
- **Onshape drags instances freely and saves positions by name, apart from its features:** a named position stores "the Mate degree of freedom values, and absolute transforms for instances with no Mates", "A named position references the position of every part in the Assembly", "Mates are not required in order to create named positions"; to make one, "Click and drag to move parts to their desired positions in the graphics area"; applied, "Whatever the Mate values are at the time of selecting this option, the Assembly updates to reflect these values", and "A named position will fail if the degree of freedom is outside the limit definition placed on a mate" ([Named Positions](https://cad.onshape.com/help/Content/Assembly/named_positions.htm)). Mates can be animated, "Animate works with only one degree of freedom at a time" ([Mates](https://cad.onshape.com/help/Content/mate.htm)).
- **FreeCAD drags a part by the joint that holds it:** dragging a part looks up the joint that connects it towards the grounded part (`getJointOfPartConnectingToGround`), takes its type for the drag (rotation on a plane for a revolute, translation along an axis for a slider, both for a cylindrical, a ball's rotations) and moves the parts downstream with it; a part fixed to another moves the joint above it instead: "If fixed joint we need to find the upstream joint to find move mode. For example : Gnd -(revolute)- A -(fixed)- B : if user try to move B, then we should actually move A" ([`ViewProviderAssembly.cpp`](https://github.com/FreeCAD/FreeCAD/blob/main/src/Mod/Assembly/Gui/ViewProviderAssembly.cpp), `findDragMode`). The solver runs at every step of the drag (`doDragStep` in [`AssemblyObject.h`](https://github.com/FreeCAD/FreeCAD/blob/main/src/Mod/Assembly/App/AssemblyObject.h)), and the parts' placements, which the drag writes, are the document's.
- **In code-CAD, the value is an argument:** build123d's `connect_to` takes the angle ([Joints](https://build123d.readthedocs.io/en/stable/joints.html)); moving means editing the code.

### Swept volumes

Searching Fusion's and Onshape's help found no tool for the volume a moving part sweeps. Siemens NX's Swept Volume, since NX 11, "Sweeps a solid body along a path using various options to control the orientation of the tool with respect to the path" and can "either substract it from or intersect it with a target body" ([NX video tutorials](https://nxcadtutorials.blogspot.com/2018/06/nx-11-swept-volume.html)): a tool's path, for machining, not a joint's range. A clearance for a joint's motion is left to the user, e.g. with copies of the part at steps of the motion.

## Design questions

1. **Where an assembly lives:** in the model's code. A joint is a feature; its part is any body: one of the model's own, e.g. several bodies designed from one sketch and then assembled, which is much simpler in one file, or one of another model, imported and adopted with [`body()`](11-adopting-shapes.md#body) as [21](21-embedding.md#files-as-modules) imports a model, in the [configuration](17-parameters.md#configurations-and-named-views-in-the-model-document) it is built with. Fusion's split of bodies and components isn't needed: any body can be a joint's part.
2. **Connectors:** a frame taken from a face or an edge of each part, as Onshape's mate connectors and Fusion's joint origins: a plane's centroid and normal, a cylinder's axis, a circle's centre and axis.
3. **Joints as the source of truth, a solver only where asked for:** build123d's one-time placement composes along a tree of joints without a solver, and each joint's value is set, not solved. Fusion's solver often makes it hard to move any part of an assembly, even where that is physically possible. A solver, for a loop such as a four-bar linkage, is to be opt-in per joint: a joint marked as driven takes its value from the others, which stay the source of truth.
4. **Moving joints:** where a joint's value lives, and what dragging a part changes ([Moving joints](#moving-joints)).

## Prototype A: joints

[`joints.ts`](27-assemblies/experiment/src/joints.ts) defines `rigid`, `revolute` and `slider` as features of the library ([`defineFeature`](../src/features/src/feature.ts)), and, trying prototype B's sweep, `clearance`, which cuts what a joint's part sweeps through the joint's range from a body:

```js
const base = body(() => base_model.default(base_model.defaultParams));
const lid = body(() => lid_model.default(lid_model.defaultParams));
const hinge = revolute({ base, at: base.faceAt([0, 20, 10]), part: lid, to: lid.faceAt([-20, 0, 0]), angle: 30, range: [0, 120] });
return { base, lid: hinge };
```

- **A joint places a copy of its part** so that the part's connector `to` lies on the base's connector `at`, facing it (z against z, as faces in contact; `flip` turns it round), turned by `angle` about the connector's z, or moved by `offset` along it. Its faces are named through the joint, as `move` names its copy's ([07](07-poc-modelling-ui.md#the-feature-library)): `hinge.lid.faceAt([-20, 0, 0])`. A value outside `range` fails the joint ("angle: 130 is outside its range, 0 to 120"), and a lenient build goes on, as with any failing feature.
- **A connector's frame is taken in its body's own coordinates and carried with the body.** Taken from the world, its x, and so a joint's angle 0, didn't turn with a placed part: a chain's second arm measured its angle from world X, not from the first arm (arm tips at (40, −40) and (0, −80) for 90° and 0°, and 90° and 90°). Each placed body keeps its placement, the joints' transformations composed, which `connector` inverts to find the face in the part's coordinates.
- **Results** ([`results-joints.json`](27-assemblies/experiment/results-joints.json)): the lid's bore axis lies on the base's at 0°, 45° and 110° (0 apart), and the lid's centre turns about it by exactly the angle; a chain of two arms ends at (80, 0), (0, −80) and (−40, −40) for (0°, 0°), (90°, 0°) and (90°, 90°), its second joint on `j1.arm1.faceAt([40, 1.273, 2.5])`; the hinge's clearance in the base, through 0–120°, removes 1200.4 mm³ in 2.3 s exactly (21 faces), and 1196.5 mm³ in 3.0 s with 32 copies (30 faces); with a gap of 0.5 mm, the exact sweep fails on a torus of the grown lid that folds and can't be split by a plane, and 32 copies remove 1297.4 mm³ in 24.8 s.
- **Changing the angle rebuilds the clearance,** though it depends on the range alone: its joint argument, the placed part, changed. Computed in the joint's frame, from the unplaced part, it would be reused ([25](25-feature-caching.md)).

## Moving joints

The questions: where a joint's value lives, what dragging a part changes, who sees it, and how a drag is shown while the model takes seconds to build.

### Where the value lives

| Option | What it means | For | Against |
|---|---|---|---|
| **A literal in the code** | `revolute({ …, angle: 30 })`; dragging rewrites it, as a dialog's field does | One place, portable: the model returns the parts where they are; collaborators see the same; undo as any edit ([16](16-undo-redo.md)) | Every drag is a change of the model; a value to look at, not to keep, is written too |
| **A parameter** | `angle: lid_angle`, with `defaultParams`; dragging writes the default or the shown [configuration](17-parameters.md#configurations-and-named-views-in-the-model-document)'s override | Positions are configurations: "Open", "Closed", picked per user and embedded as configurations are; expressions and limits as parameters; Fusion gives every limit a parameter | One more name per joint; a joint is moved through the configuration shown, which one may not expect |
| **Tool data, per user** | The code has a rest value; each user's pose lies over it in tool storage, as the camera does ([10](10-view-state.md)) | Looking at motion changes nothing; nobody else's lid opens | Two values for one joint: what the view shows isn't what the code says, nor what features after the joint were built with; Fusion's Capture Position and Revert exist to settle that, and our own per-user layer of tried parameter values was confusing in use ([17](17-parameters.md#configurations-in-the-dialog)) |
| **Tool data, named** | Positions as named views are, in the `cad` field, as Onshape's named positions | Positions apart from the code, listed and picked | Not portable: another runtime builds the parts where the code has them; a second mechanism beside configurations |

A joint's value changes what the model returns, where its parts lie, and what features after it build on, so it is the model's, as a dimension is: in the code, a literal or a parameter. Views and configurations are the precedent for keeping values apart from the code only where they don't change what the code means: a view changes nothing, a configuration only chooses among values the code declares. Positions are therefore configurations of parameters, not a mechanism of their own.

### What a drag does

- **A drag edits the value where it is written:** a literal in the code, or the parameter in the defaults or in the shown configuration, as a value picked for a field does ([21](21-embedding.md#dropping-pasting-inserting)); one change and one undo step per drag, written when it ends. Typing the value in the joint's dialog does the same, at once. "Make a parameter of this value" (ƒ, [17](17-parameters.md)) turns a literal into a parameter, from which configurations can position the joint.
- **Drag or orbit:** a left drag orbits the view today, anywhere (three's `OrbitControls`, [`Viewer.tsx`](../src/cad/src/components/Viewer.tsx)). A drag that starts on a part a joint can move moves it instead, as a drag on a part in FreeCAD's assembly does; one on anything else, or with the orbit's modifier, orbits; a click without moving still selects. The cursor shows a movable part on hover, and the status bar names the joint ("Drag to turn hinge"). The other choices keep a drag on a part orbiting: a tool to pick up first, as Scene's Move is ("**Move** (`V`) is a tool", [README](https://github.com/inkandswitch/patchwork-experiments/blob/scene-stage/scene/README.md)), which costs a step every time, or a modifier to move, which is hard to discover.
- **What a drag moves:** the joint that placed the body under the pointer, as FreeCAD's: a placed body knows its joint, and a body placed rigidly moves the joint above it. Parts placed on the dragged one move with it. A joint whose value isn't a number or a parameter, e.g. an expression of other values, can't be dragged, and the status bar says why.
- **From pointer to value:** a revolute's angle is where the pointer's ray meets the plane across the axis through the connector, from where the drag started; a slider's offset is the point of its axis nearest to the ray. Seen edge-on, the plane gives no angle, and the pointer's movement across the screen does instead. Values are clamped to the joint's range, and the status bar shows the value; a modifier key snaps it to whole degrees or millimetres.
- **Shown at once, built when it ends:** a placed part is a rigid copy, so while dragging, the view moves its mesh and those of the parts on it by the joints' transformations, without building; the worker gives each placed body its joint, axis, value, range and the joint it sits on. When the drag ends, the value is written and the model builds; features that depend on the position, e.g. a sketch on a placed face, are right only then, and the view marks them stale meanwhile ([23](23-build-progress.md)).
- **The viewer drags too, and writes nothing:** a reader can try a hinge in an embed without changing the model, the pose gone with the view; the editor writes, as it edits every value.
- **Collaborators** see a drag when it is written, and while it runs as the dragging user's presence, as a selection is shared ([13](13-collaboration.md)).
- **Manipulators,** a ring or an arrow on the joint as Fusion's Drive Joints has, are the precise handle; they belong to the research on manipulators for all features ([00](00-status.md#not-started)).
- **Driven joints,** when there is a solver: a joint marked driven takes its value from the solver and can't be dragged or typed; dragging a part on it moves the joints that drive it, as far as they have freedom.

## Prototype B: swept volumes

Out of scope for now ([The problem](#the-problem)); kept for a clearance feature later. [`sweep.ts`](27-assemblies/experiment/src/sweep.ts) computes what a part sweeps through a revolute's or a slider's range in two ways, for four cases: a lever turning about its bore, a filleted flap about a hinge axis below it, an arm with a boss and a slanted end about a skewed axis, and the lever sliding diagonally.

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

- **Joints as features of the library, placed once, as build123d's:** `rigid`, `revolute` and `slider` first, with connectors from faces and edges taken in the part's own coordinates, an angle or offset, a range, and names through the joint. Without a solver, a model's joints form a tree, which covers parts on parts; a loop is an error at its joint. The model stays plain JS: a joint is a function call, as every feature is.
- **Parts are bodies,** of the model itself or of another model, adopted with `body()` in a configuration; no separate notion of components.
- **A joint's value is in the code,** a literal or a parameter; dragging a part edits it there, shown at once by moving meshes and built when the drag ends ([Moving joints](#moving-joints)). Positions are configurations.
- **A solver later, opt-in per joint:** joints are the source of truth; one marked driven is solved from the others.
- **No clearance feature for now;** prototype B's findings are for when one is wanted: copies of the part grown by the gap are robust, the exact sweep is clean but fragile in OCCT.

## Suggested order

1. **Joints in the library:** `rigid`, `revolute`, `slider`, connectors from faces and edges, placements carried with placed bodies, ranges; tests as prototype A's.
2. **Joints in the editor:** the joint dialog with its connector picks on both bodies, the value and the range; a part of another model placed by a drop, with a role in "Use as" ([21](21-embedding.md#dropping-pasting-inserting)).
3. **Dragging:** the worker's joint tree with each placed body, meshes moved while dragging, the value written when it ends; the viewer's drags that write nothing.
4. **Positions as configurations:** "Make a parameter" for a joint's value, and configurations named for positions.
5. **Joints with more freedom:** cylindrical, pin-slot, planar, ball, with drags on two or three values.
6. **Driven joints:** an opt-in solver, OndselSolver in wasm or another.

## Open

- Loops of joints and a solver: whether OndselSolver builds to wasm, its size, how its joints map to the library's, and how a drag moves the joints that drive a driven one.
- Joints with two or three degrees of freedom (cylindrical, pin-slot, planar, ball): which of their values a drag changes.
- Contact and interference between placed parts, as a check rather than geometry.
- Clearances and other geometry shaped by motion, from prototype B, and projecting a body into a sketch as the simpler means.
- Dragging on touch, where a drag on the model orbits the camera ([11](11-adopting-shapes.md#touch)).
- How Scene shows an assembly: the placed parts as one model's bodies, or each as a part of its own.
