# Sketches

Drawing sketches in the view and constraining them, as Fusion's Sketch tab does: curves, points, constraints, dimensions, a constraint solver, and how all of it stays plain JS ([portable models](02-model-storage.md#design-goal-portable-models)). The prototype is in [`28-sketches/experiment`](28-sketches/experiment/).

## Where we stand

- **A sketch is a plane and a profile:** `sketch({ plane, profile })` with `rect`, `circle`, `polygon`, `polyline`, `points`, `svg` or `text` ([07](07-poc-modelling-ui.md#the-feature-library), [21](21-embedding.md#sketch-from-a-drawing)). Profiles are edited in forms, not drawn, and nothing constrains them: a value is an expression, e.g. `rect({ from: [0, 0], to: [w, d] })`.
- **Profiles are paths of lines, Bézier curves and elliptical arcs,** each segment with an id that names the faces it sweeps (`extrude1.side.front`), as [03](03-topological-naming.md#recommendation) requires: "Sketch segments therefore need stable, user-visible ids, which constrains the sketch feature design." OCCT's splitter finds the regions the curves enclose, even where open paths close them together ([`profile.ts`](../src/features/src/profile.ts)), and regions are named by the closed paths they lie inside, `sketch2.region("a", "b")`.
- **Missing:** drawing in the view, constraints and dimensions, a solver, projected model edges, and the sketch tools that change curves (trim, fillet, offset, mirror). [01](01-basic-idea-and-literature.md#basic-idea-and-literature) put them after the MVP: "A big complication will be advanced sketch features like projections and constraints."

## Prior art

### CAD programs

- **Fusion** has twelve constraints: "horizontal or vertical, coincident, tangent, equal, parallel, perpendicular, fixed, midpoint, concentric, collinear, symmetrical, and curvature" ([Constraints in sketches](https://help.autodesk.com/view/fusion360/ENU/?guid=SKT-CONSTRAINTS)), plus dimensions that are expressions over parameters. Fully constrained geometry is drawn black (white on a dark background), underconstrained blue, projected purple, construction lines dashed orange; points left free are white dots, and the sketch's DOF count is shown. Project and Include copy model edges into a sketch, linked.
- **Onshape** has fifteen ("Coincident, Concentric, Parallel, Tangent, Horizontal, Vertical, Perpendicular, Equal, Midpoint, Normal, Pierce, Symmetric, Fix, Curvature, Flow"); "Blue means underconstrained. Black means fully constrained. Red means a constraint problem (overconstrained)", "Conflicting constraints are shown as white symbols on a red background", and "When sketching, constraint indicators appear next to the mouse cursor as the curves snap to inferences" ([Working with constraints](https://cad.onshape.com/help/Content/Sketch/working_with_constraints.htm)). Use (project) is its way to bring in model edges.
- **The commercial solver:** Siemens' D-Cubed 2D DCM: "CAD software vendors who license our D-Cubed geometric constraint solvers include Autodesk, DataSolid, Fujitsu, IronCAD, ISD, Onshape, PTC, Top Systems and ZWCAD" ([Siemens](https://blogs.sw.siemens.com/plm-components/geometric-constraint-solving-1-introduction/)), and "Shapr3D integrates PLM Components" ([D-Cubed](https://www.siemens.com/en-us/products/plm-components/d-cubed/)). Its users can only be studied by their UI.
- **FreeCAD** solves with PlaneGCS, numerically (DogLeg by default, falling back to Levenberg-Marquardt, BFGS and an augmented SQP, `Sketch::internalSolve` in [`Sketch.cpp`](https://github.com/FreeCAD/FreeCAD/blob/main/src/Mod/Sketcher/App/Sketch.cpp)), and diagnoses with a QR decomposition of the Jacobian: "QR is a rank revealing decomposition and the DoFs are obtained directly from the rank", and "R, which is an upper triangular matrix, contains information about which constraints are redundant/conflicting" ([FreeCAD DevTalk](https://devtalk.freecad.org/t/implement-a-new-algorithm-in-sketch-solver/6310)).
- **SolveSpace** ([tech](https://solvespace.com/tech.pl)): "these equations are solved numerically, by a modified Newton's method"; "If the sketch is not fully constrained, then the Jacobian is solved in a least squares sense", which "tends to yield 'less surprising' results when dragging points in an underconstrained sketch".

### Sketches as code

- **Onshape's FeatureScript** writes a sketch as entities and constraints by string id, solved at the end: `skLineSegment(sketch, "line1", { start, end })`, `skConstraint(sketch, "c1", { constraintType, localFirst, … })`, and `skSolve`, which "Solve[s] any constraints in the sketch and add[s] all sketch entities form the sketch to its context. Even if there are no constraints, a sketch must be solved before its entities are created" ([Standard Library](https://cad.onshape.com/FsDoc/library.html)). Ilya Baran on an angle constraint: "there's an ambiguity of which of two supplementary angles you mean" ([forum](https://forum.onshape.com/discussion/4461/how-to-set-construction-line-angle)).
- **Zoo's KCL** has sketch blocks: geometry with starting guesses and constraints, solved by their own solver, ezpz. "We built ezpz because existing constraint solvers were either expensive or had restrictive licensing" ([Zoo](https://zoo.dev/blog/announcing-solver)). A guess is marked `var`: "It is an initial guess, not a fixed dimension", and "Put identifiers and expressions in constraints when they must drive the solved result" ([Sketch blocks](https://zoo.dev/docs/kcl-lang/sketches)). Each line carries its own end points, joined by `coincident`, and a profile is a region named by two of its segments ([KCL book](https://zoo.dev/docs/kcl-book/sketch_on_face.html)):

  ```kcl
  sketch001 = sketch(on = YZ) {
    line1 = line(start = [var 5.29mm, var -4.11mm], end = [var -4.31mm, var -4.11mm])
    line2 = line(start = [var -4.31mm, var -4.11mm], end = [var 0.49mm, var 5.14mm])
    coincident([line1.end, line2.start])
    …
    horizontal(line1)
  }
  region001 = region(segments = [sketch001.line1, sketch001.line2])
  ```

- **CadQuery** has `Sketch.constrain(…)` and `solve()`, but "The 2D Sketch constraints and solver is currently experimental. So far only line segments and arcs can be used in such a use case" ([Sketch](https://cadquery.readthedocs.io/en/latest/sketch.html)). build123d's sketches have no constraints.

### Browser sketchers

- **[jamescarruthers/sketch](https://github.com/jamescarruthers/sketch)** draws Fusion's sketch tools in the browser on ezpz in wasm, chosen because "it is small, compiles to wasm, and is fast enough for a live drag"; tangency at a contact point, ellipses and splines are built from hidden helper points, which ezpz doesn't have. Its limitations are the numeric solver's: "Gauss-Newton finds a nearby solution, not a chosen one", and "A numeric solver takes the cheapest path, which for a large correction means a shorter line or a bigger circle". It seats a new constraint first, moving one object to where the constraint already holds.
- **JSketcher** has a solver of its own in JS, but its licence demands that "Any modifications made to the software must be submitted to Autodrop3d LLC with an irrevocable assignment of the copyright via git pull request" ([LICENSE](https://github.com/xibyte/jsketcher/blob/main/LICENSE)), so it is out.
- **BasicCAD** uses PlaneGCS ([01](01-basic-idea-and-literature.md#verified-claims)).

## Solvers

| Solver | Licence | In the browser | Geometry | Diagnosis |
|---|---|---|---|---|
| PlaneGCS as [@salusoft89/planegcs](https://github.com/Salusoft89/planegcs) 1.3.0 | LGPL (npm: LGPL-2.0-or-later) | wasm on npm, 484 KB (172 KB gzipped), TS wrapper and types | points, lines, circles, arcs, ellipses and their arcs, hyperbolas, parabolas, B-splines; 83 constraint types | DOF, redundant, conflicting, partially redundant |
| [ezpz](https://github.com/KittyCAD/ezpz) | MIT | Rust; its wasm crate is "Intended for the ezpz maintainers to check if ezpz compiles and works in WebAssembly", so bindings are ours | points, lines, arcs, circles; no tangency at a contact point, ellipses or splines | not documented |
| SolveSpace's libslvs ([SolverWasm](https://github.com/Box-of-Dragons/SolverWasm)) | GPL-3.0 | wasm built from a fork, not on npm | 2D and 3D | rank test, failing constraints |
| D-Cubed 2D DCM | commercial | no | points, lines, circles, ellipses, conics, splines | over-constrained models |
| Our own in TS | ours | yes | what we write | what we write |

**PlaneGCS:** it has the most geometry and diagnosis, it is maintained on npm, and FreeCAD has used it for years. The library already depends on LGPL wasm, OCCT's, loaded as a separate file that users can swap ([01](01-basic-idea-and-literature.md#problems-and-risks), risk 6), so PlaneGCS adds no new kind of obligation. A GPL solver in the library would make every portable model depend on GPL code ([27](27-assemblies.md#solvers-for-driven-joints)). ezpz is the fallback if the LGPL becomes a problem: it lacks the contact-point tangency the [prototype](#prototype-planegcs) shows we need, and we would write its bindings. Our own solver would have to repeat years of FreeCAD's work on Jacobians and diagnosis.

## Known difficulties

1. **Root identification:** constraints have several solutions, e.g. a triangle by its sides lies on either side of its base, and a numeric solver finds the one near where it starts. "Which one of the (perhaps exponentially) many solutions to select is the root-selection or chirality problem. The selection is usually made on basis of the user sketch, preserving where possible the order type of the solution" ([Hoffmann, A Brief on Constraint Solving](https://www.cs.upc.edu/~robert/ThailandFull.pdf), §7). Users of Fusion report a solver with "weird discontinuities", where reversing a drag doesn't restore what was there ([HN](https://news.ycombinator.com/item?id=30626043)).
2. **Large corrections take the cheapest path** ([jamescarruthers/sketch](#browser-sketchers)); a solve far from its start can fail or land elsewhere ([Failures, explained](#failures-explained)).
3. **Redundant and conflicting constraints are hard to tell apart.** A FreeCAD grant proposal from August 2026: "planegcs reports over/under/conflicting constraint states inconsistently", the same sketch flipping between "redundant", "under-constrained" and "conflicting" ([FPA #106](https://github.com/FreeCAD/FPA-grant-proposals/issues/106)).
4. **Underconstrained sketches** have to move sensibly when dragged: least squares moves as little as it can (SolveSpace, above).
5. **Precision:** a tangency anywhere is satisfied to second order, so a numeric solver stops before the tangent point is exact ([Prototype](#prototype-planegcs)).
6. **Names:** faces are named by segment ids ([03](03-topological-naming.md#recommendation)), so ids must survive drawing, trimming and merging points, and profiles need names that survive edits.
7. **Concurrent edits** merge as text ([02](02-model-storage.md#decision-the-model-is-code)): two users' constraints can over-constrain a sketch together, which neither did alone.

## Prototype: PlaneGCS

PlaneGCS in Node on sketches written as the [design](#a-drawing-in-code) proposes: points by id, curves on them, constraints on those; the points as written are the solver's start ([`sketch.ts`](28-sketches/experiment/src/sketch.ts), [`sketches.ts`](28-sketches/experiment/src/sketches.ts)). Every dimension sweep solves each step twice: *direct*, from the sketch as first written, as a build does when a parameter changed; and *continued*, from the previous step's solution, as when the editor writes solved points back. Each solution is compared with the exact one on the branch the sketch was drawn on ([`experiments.ts`](28-sketches/experiment/src/experiments.ts), [`results.json`](28-sketches/experiment/results.json); `pnpm run experiments`).

| Measure | Result |
|---|---|
| Loading the module | 7 ms; first solve 6 ms, then 0.2 ms for a dimensioned rectangle |
| Solving N dimensioned rectangles in one system | 40 curves 0.7 ms, 100 curves 3 ms, 200 curves 14 ms, 320 curves 62 ms; about quadratic |
| Size limit | the wasm declares a fixed memory of 337 pages (21 MiB) and aborts with `OOM` where it would grow: 95 dimensioned rectangles (380 curves) solve, 100 don't; 125 without dimensions do ([`probe-memory.ts`](28-sketches/experiment/src/probe-memory.ts)) |
| Dragging a corner with temporary constraints | 1 ms a step among 100 curves, 32 ms among 500; the other rectangles don't move, the dragged one stays a rectangle |
| Determinism | the same bits in these runs; from a drawing between two solutions, the library's tests found the solution depending on what the module solved before ([Solving in the library](#solving-in-the-library)) |
| Diagnosis | missing dimension: DOF 1; a redundant parallel, perpendicular, or a width dimensioned twice to the same value: that constraint is named redundant and the sketch solves; a width dimensioned twice to different values: both named conflicting, solve fails; two redundant constraints in one group: all eight constraints named conflicting, DOF −2, yet the solve succeeds. Reports are the same in five runs |
| Branches | a triangle by its sides down to almost flat and up to 80 by 41, rectangles down to 0.05 wide (unsigned and signed dimensions), a belt (outer tangent of two circles, one growing past the other's centre), a hinge all the way round: no flips, direct or continued, errors below 1e-9. The directed angle keeps its quadrant past 180° |
| Slot with tangency anywhere (`tangent_la`) | no flips, but the tangent points are 2–6e-5 off |
| Slot with tangency where curves meet (`angle_via_point`, FreeCAD's endpoint tangency) | exact to 1e-10, but 2 of 24 solves fail ([Failures, explained](#failures-explained)) |

### Failures, explained

- **Tangency anywhere is 2.5e-5 off** ([`precision.ts`](28-sketches/experiment/src/precision.ts)): DogLeg stops once every residual is below `DL_tolf`, `1E-10` in [`GCS.cpp`](https://github.com/FreeCAD/FreeCAD/blob/main/src/Mod/Sketcher/App/planegcs/GCS.cpp), and a tangency's residual grows with the square of the slide along the line, so the slide stops at about √(2·r·1e-10), 3e-5 for r = 5. The wrapper's convergence threshold is another setting, which doesn't change it (same error from 1e-10 to 1e-26). Library limitation; a tangency where curves meet has a linear residual and is exact.
- **DogLeg fails on large jumps with endpoint tangency** ([`failures.ts`](28-sketches/experiment/src/failures.ts), [`results-failures.json`](28-sketches/experiment/results-failures.json)): a slot written at length 40 solved directly for 0.2, and one written at 200 solved for 40. DogLeg stalls in a local minimum, with the bottom line pulled to the top in the first case, and reports `Failed`, never a wrong success. Levenberg-Marquardt solves both from the same start, and so do two interpolated steps of the length, or a first solve with tangency anywhere. BFGS reports success for the first with the slot 5.5 off: a silent flip. A limitation of numeric solving from far away, not a bug: every other algorithm and step count converges to the exact slot.

## Design

### A drawing in code

```js
const sketch1 = sketch({
  plane: plane("XY"),
  profile: drawing({
    points: { o: [0, 0], a: [40, 0], b: [40, 24], c: [0, 24], m: [20, 12] },
    curves: {
      front: line("o", "a"),
      right: line("a", "b"),
      back: line("b", "c"),
      left: line("c", "o"),
      diagonal: line("o", "b", { construction: true }),
      hole: circle("m", 4),
    },
    constraints: [
      fix("o"),
      horizontal("front"), horizontal("back"), vertical("left"), vertical("right"),
      distance("o", "a", w, { at: [20, -8] }),
      distance("a", "b", d),
      midpoint("m", "diagonal"),
      diameter("hole", 8),
    ],
  }),
});
const extrude1 = extrude({ sketch: sketch1, regions: sketch1.bounded("front", "right", "back", "left"), distance: h });
```

- **A new profile, `drawing()`,** beside the others ([Existing profiles](#existing-profiles)): plain JS, a call of the library with object literals, as `polygon` and `points` already are. The GUI edits it by splicing, as every argument ([02](02-model-storage.md#decision-the-model-is-code)): a point, a curve or a constraint is one property or element, on its own line, so concurrent edits of different ones merge.
- **Ids are keys,** written in the file: the points' and the curves', which name faces (`extrude1.side.front`), as segment ids do now. Ids from variable names, as KCL's, would change outside the tool, where the editor's name rewrite doesn't run ([03](03-topological-naming.md#references-in-code)). The editor names new ones `line1`, `arc1`, `p1`, and renaming one rewrites its uses.
- **Curves share points by id:** `line("o", "a")` and `line("a", "b")` meet at `a`. Coincidence is sharing a point, as in PlaneGCS's own model, not a constraint, so a corner's coordinates are written once and can't drift apart, and a rectangle has no coincident constraints to be redundant. The Coincident tool merges two points into one and rewrites the uses; a point on a curve is `on("p", "front")`. Curves are `line(a, b)`, `arc(center, from, to)` (counterclockwise), `circle(center, radius)`, later `ellipse`, `spline` and `bezier`; points not on any curve are sketch points, e.g. for an instance pattern ([26](26-feature-completeness.md#implementation)).
- **Positions are starting guesses,** as KCL's `var`: the solver starts from them, which picks the branch ([Known difficulties](#known-difficulties)), and a point nothing constrains stays where it is written. A value that must drive the result is a constraint: `distance("o", "a", w)`, its value any expression, e.g. a parameter ([17](17-parameters.md#building-with-values)). A dimension without a value is driven: shown, not solved for.
- **Constraints are an array,** read in the editor by the canonical print of each element without its value, `distance("o", "a")`, as references are keyed by their print ([03](03-topological-naming.md#references-in-code)): that is what a diagnosis, a selection or a comment ([13](13-collaboration.md#comments)) points at. A constraint written twice is redundant anyway.
- **Presentation in the call:** a dimension's label position `at` and `construction: true` are options the library ignores (construction curves enclose no regions but can be axes, `sketch1.line("diagonal")`).
- **Projected geometry is a curve:** `edge1: project(edge(extrude1.end, extrude1.side.front))`, projected onto the plane in every build, linked as Fusion's Project is; its points, `edge1.start` and `edge1.end`, are fixed and can be constrained to. A broken reference breaks the curve and is reported with its suggestion, as any reference ([03](03-topological-naming.md#recommendation)).

### Solving in the library

- **The library solves, in every build.** Parameters, configurations and `model()` with values build models without the editor ([17](17-parameters.md#configurations-and-named-views-in-the-model-document), [27](27-assemblies.md#other-models-as-parts)), and a changed dimension must change the geometry there too. Features are synchronous, so the host sets the solver up before a build, as it sets up OCCT for replicad (`setOC`): the library takes the module, and a script outside the tool loads both.
- **Only constrained parts are solved:** points and curves that no constraint reaches stay as written, so a large converted drawing ([Existing profiles](#existing-profiles)) costs nothing, and a sketch splits into independent systems, which also keeps them under the module's memory.
- **Starting where the code says:** DogLeg from the written positions. If it fails, the dimensions are stepped from the values they have at the written positions to the ones asked for, each step from the last (two steps sufficed in the [prototype](#failures-explained)), then Levenberg-Marquardt. Never BFGS: it flipped silently. A solve that ends on another branch than drawn is tried again in 4 and 16 steps from the drawing, and a result on the drawn branch is kept.
- **Only Success solves:** PlaneGCS's `Converged` is "Found a solution minimizing the error function", not zeroing it, e.g. a point drawn above a line, on a circle below it, and dimensioned from the line: the unsigned distance pulls it up, the circle down, and every algorithm stops between them ([`drawing.test.ts`](../src/features/test/drawing.test.ts)). It is also what redundant constraints end at ([Diagnosis](#diagnosis)). A failure is retried as above also where PlaneGCS names conflicting constraints, as it does when it is stuck in such a minimum.
- **Every solve is checked:** PlaneGCS's Success doesn't say every constraint is met. It leaves out what it finds redundant, and where it names only one equation of a constraint of several, e.g. one coordinate of a `fix` or one point of a `collinear`, a skip of the whole constraint left the rest unmet; steps and retries reached Success with constraints left out; curves shrank to a point and circles turned inside out with every constraint "met" ([`drawing.test.ts`](../src/features/test/drawing.test.ts), "no silent failures"). The library leaves out only the equations PlaneGCS names, and accepts a solve, whatever PlaneGCS says, only if each driving constraint holds by its own measure, to 1e-7 of the part's size, a direction's error in radians times that size, and no line, arc or circle shrinks below a millionth of it; else the sketch fails, naming what isn't met. Sizes are the part's own, not its distance from the origin, and each part is solved about its first point: PlaneGCS's diagnosis judges by the numbers it is given, and 1000 units from the origin it missed redundant constraints that it named at the origin. Fuzzers of 15,000 random drawings each, in two rounds, found these.
- **A branch check after every solve,** Hoffmann's "order type" ([Known difficulties](#known-difficulties)): each arc's sense and whether it spans more than a half turn, each closed chain's orientation, and each endpoint tangency's sense (running the same or opposite ways), compared with the written positions. A change is a warning of the sketch, "arc right turns the other way", rather than a silent flip. The cycles checked are one for each curve that closes a loop around a tree of the others, so a loop with a diagonal or a tail at a corner is checked too. A cycle drawn crossing or folding over itself, e.g. corners typed in the wrong order, runs neither way round.
- **Tangency where curves meet** is the endpoint tangency, exact; tangency anywhere only where they don't share a point ([Failures, explained](#failures-explained)). Its sense, the same or opposite way, is taken from the written positions.
- **Free geometry stays put:** a solve's least-squares steps move free geometry too, e.g. a free height when the width changes, which would drift edit by edit once written back. A part with freedom left is solved again with each point and radius pulled to where it is written by a temporary constraint, which PlaneGCS meets only as far as the other constraints allow, as in a drag.
- **Determinism:** PlaneGCS orders by memory addresses, so from a drawing between two solutions, e.g. a corner written straight above the one its distance is from, the solution it finds depends on what its module solved before, and two tabs can show different shapes. Given the module's memory, `setPlaneGCS(module, memory)` with `planeGCSOptions` capturing it, the library starts each of its solves from the memory the module started with, 22 MB restored in 0.5 ms: the same part solves the same whatever else the drawing has, and memory left in pieces by earlier solves runs out no sooner. A host that doesn't give it solves as before.
- **Rounded results** keep a sketch's early cutoff in the cache: a sketch that solves to the same profile is the earlier object ([25](25-feature-caching.md#the-key)). Solutions from other guesses differ in their last bits, so solved positions are rounded to 1e-9, far finer than OCCT's 1e-7. The cache keys a solved drawing by its solution, without its guesses and its labels' places, so that other guesses or a moved label rebuild nothing after the sketch; the editor reads the labels' places from the code ([`cache.ts`](../src/features/src/cache.ts)).
- **The module's fixed memory** ends in an abort that kills it. With the npm build, the library catches the abort, fails that sketch ("too large for the solver") and the host loads a new module before the next build. Building PlaneGCS ourselves in the devshell (nixpkgs has emscripten) with growing memory, and with `DL_tolf` exposed, removes the limit.

### Diagnosis

- **Underconstrained:** fine, as in Fusion; the DOF count and the free points are part of the sketch's result for the editor.
- **Redundant:** the sketch solves and warns, naming the constraints; e.g. two users who dimensioned the same width to the same value. PlaneGCS ends at `Converged` with them and solves exactly without them, which the library then does.
- **Redundant only where drawn:** PlaneGCS diagnoses where a solve starts and leaves out what it finds redundant there. Drawn degenerate, e.g. a line along the direction its distance pulls it, a constraint that isn't redundant looks so and is left unmet: a rectangle came out sheared. And where it ends, constraints can be redundant that weren't where it started, which changes the freedom left. The library diagnoses again where a solve ended, until that stays. PlaneGCS names one redundant constraint at a time, so a constraint written three times is diagnosed until it names nothing new; a constraint written again as it was is left out at once. A constraint PlaneGCS names conflicting counts as redundant if, left out, the group shrinks and it holds all the same. From where it is drawn, PlaneGCS can call most of a part conflicting although the solve holds; such trials, one solve each, took 11 s for 30 rectangles with redundant parallels, and are made only where it is solved, where it names what it means.
- **Conflicting:** the sketch fails, naming the constraints, as a feature fails ([04](04-kernel-robustness.md)), and features using it fail with it. The editor draws it at its written positions with the conflicting constraints red.
- **Conflicting yet solved:** PlaneGCS calls a group with two redundant constraints conflicting although the solve succeeds ([Prototype](#prototype-planegcs)). The library then re-solves without each reported constraint in turn and names those whose removal shrinks the group while it still solves: the redundant ones. Groups are small, solves fast.
- **Free geometry:** PlaneGCS gives the DOF count, not which points are free. In the editor, each part with freedom left is solved once more with every point and radius pulled a little, each its own way, by temporary constraints, which PlaneGCS meets as far as the others allow, as in a drag; what follows is free. Twice, with other pulls, a thousandth of the part's size, smaller where they pull it off its constraints. Fixing each point in turn, as first done, took 14 s for 320 curves of free rectangles; the pulls take 0.2 s, and agreed on 445 of 448 random drawings, differing where a point sits on another one.
- **Nothing is refused:** a constraint that over-constrains is added and shown as a conflict, with Undo to take it back; a merge can produce one anyway, and an explained failure beats a refusal.

### Regions and names

- **`sketch1.bounded("front", "right", "back", "left")`** names the region whose outer boundary lies on these curves, in any order, and a pick writes them in the order they are written; the arrangement already knows which curves each piece lies on ([`profile.ts`](../src/features/src/profile.ts)). A hole added inside keeps the name, and the extrusion gets the hole, as `region("a")` does with loops; a closed curve, e.g. `hole`, is also a loop for `region`. Several regions with the same boundary are told apart by `{ near }`, as now, and a name no region answers to is broken with a suggestion ([21](21-embedding.md#sketch-from-a-drawing)).
- **Faces keep their curves' ids** as segments' do. Trim keeps a curve's id for the piece at its start, the other piece gets a new curve with a new id, so a face on the removed side breaks visibly. Merging points changes no curve ids.

### The sketch mode

- **Editing a sketch is a mode of the CAD editor,** entered by a new sketch on a plane or face, by double-clicking a sketch in the timeline, the browser or the view, or from its dialog; the toolbar switches to Fusion's Sketch tab (Create, Modify, Constraints, Inspect, Finish Sketch). It is not a tool of its own ([composable tools](07-poc-modelling-ui.md#two-tools)): it needs the model, its timeline and its selection.
- **The view looks at the plane,** as Fusion's Look At, and shows the model as it is at the sketch, as if the timeline marker stood just after it ([07](07-poc-modelling-ui.md#the-timeline-marker)); Finish Sketch returns to the camera from before. The view keeps the world's z up, so it looks a hair off the plane's normal, towards its −y: a plane square to z shows its x to the right, as does a vertical plane whose y is z.
- **What is drawn,** on the plane in the 3D view, in the theme's colours ([14](14-edge-contrast.md#the-rendering)): curves fully constrained in the foreground colour, underconstrained in blue, construction dashed, projected in their own colour, conflicting red, with the curves on the points of a conflicting constraint; free points as hollow dots; constraint glyphs beside their curves, none for a curve shorter than 40 px on the screen; dimensions with their labels at `at`, their lines running on to a label placed beyond them, driven ones in brackets, those whose value is an expression marked ƒ. The DOF count is in the status bar. A drawing that fails is drawn as far as it goes: curves on points it hasn't, entries of its list that aren't constraints, e.g. a stray comma's hole, are left out, the others keep their places.
- **Selection and hover** are the shared selection: a curve, point, constraint or dimension selected in the view selects its line in the code and the other way round, blanks on its line counting as it ([19](19-selection.md#the-code-pane)); a constraint's glyph highlights what it constrains. A click on the empty view or Escape clears it, a click in the code outside the drawing too; the sketch stays open until Finish Sketch, as in Fusion. A selected constraint is held by its print and how many with the same print come before it, so it stays selected as constraints are added before it; until the build of such an edit comes, its field is disabled, as the code at its index may be another's.
- **The palette** takes the sketch's dialog's place: why the sketch fails, the selected point's position or dimension's value as expression fields, Finish Sketch. The sketch's dialog outside the mode has its dimensions' values and Edit Sketch.

### Drawing and constraining

- **First tools:** Line, which chains and starts a tangent arc when dragged from an end point, as Fusion's; Rectangle (two corners, centre), Circle (centre and diameter), Arc (three points, centre, tangent), Point, Construction; one Dimension tool, whose kind follows what is picked and where the label goes; the constraints Coincident, Horizontal/Vertical, Parallel, Perpendicular, Tangent, Equal, Midpoint, Concentric, Collinear, Symmetric, Fix. A rectangle is four lines and their horizontal and vertical constraints, as in Fusion.
- **Inference while drawing:** snapping to points, curves, the origin and projected geometry, and horizontal, vertical, perpendicular and tangent alignments, shown as glyphs at the cursor; what is snapped is written as the constraint, or as a shared point. A held modifier suppresses it.
- **Dimensions are expression fields** ([07](07-poc-modelling-ui.md#the-editor)): a double-click edits the value as code, with promote-to-parameter ([17](17-parameters.md#derived-parameters)).
- **Seating:** a new constraint first moves one of its objects to where it holds, then the solver corrects the rest, as jamescarruthers/sketch does, so that a large correction doesn't take the cheapest path.
- **Each tool action is one change and one undo step** ([16](16-undo-redo.md#the-model)).
- **Later tools:** Trim, Extend, Fillet, Offset, Mirror, Project, rectangular and circular patterns, Slot, Polygon, Ellipse, splines, and Fusion's AutoConstrain.

### Dragging

- **On the page, as a joint's drag** ([27](27-assemblies.md#what-a-drag-does)): the editor solves with the same library and module on the main thread at each pointer move, with temporary constraints at the pointer, and draws the result at once ([Implementation](#implementation)). When the drag ends, the points the drag moved are written at their solved positions, rounded to 1e-4, as one change, and the model builds; points the solver didn't move keep their code. A point dragged moves with the pointer, a line or an arc moves its points along, a circle's rim pulls its radius; a dimension's label goes where it is dropped, written as its `at`.
- **What a drag writes** is positions, which are guesses, so the code keeps the branch the user sees. Escape, a cancelled pointer, or the drawing gone from the view, e.g. by an error in the code, ends a drag without writing; a build whose drawing has other points or curves ends it too.
- **Writing back:** after a build of an edit this tab made, in the code, a field or a drag, each drawing's points and circles' radii as solved replace what its code says where that differs as printed, to 1e-4, in the same undo step as the edit ([`writeBack.ts`](../src/cad/src/components/editor/writeBack.ts)), and typing on where it was typed joins that step. The next solve starts where the last ended, so a shape stays on its branch however its dimensions change, and the code says what the view shows. Not written: a drawing whose points the code pane's typing changed, which would undo what is being typed; a solution that collapses a curve, or with a dimension at 0 or an angle at a half turn, e.g. one typed as `0` on the way to `0.5`, from which no branch can be told, as a signed dimension's sense comes from where its points are written; positions written as expressions; another tab's edit, which that tab writes back for; another configuration's solution, since configurations share the code and would pull it each their own way; after an undo or redo, which would end its run.
- **Fully constrained geometry doesn't move,** as in KCL.

### Collaboration

- **Presence** shows collaborators' cursors on the sketch plane and their selections in their colours ([13](13-collaboration.md#presence)).
- **Merges** of concurrent edits are text merges: separate points, curves and constraints merge, e.g. a field's edit with a drag; a constraint whose curve another user deleted is reported as referring to a missing curve. Two users dragging the same point at once both replace its `[x, y]`, and the merge keeps both, `[40, 27.18][40, 30.36]`, which is no point: the sketch fails, naming it ([Open](#open)). All of it is visible in the sketch's diagnosis.

### Existing profiles

- **`rect`, `circle`, `polygon`** stay as they are, short and parametric. "Edit in sketch" converts one into a `drawing()` with constraints that keep it what it is, e.g. a rectangle's dimensions from `to` minus `from`, and keeps its segment ids, so faces keep their names.
- **`svg` and `text`** stay linked; "Convert to sketch" ([21](21-embedding.md#sketch-from-a-drawing)) writes their curves into a `drawing()` without constraints, which needs Bézier curves among a drawing's curves. Text in a drawing, on a frame or a path that constraints place, comes later.

## Implementation

Steps 1–3 of the [suggested order](#suggested-order).

- **The library** ([`drawing.ts`](../src/features/src/drawing.ts), also the entry point `./drawing`, without kernel code): `drawing()`, `line`, `arc`, `circle("m", 4)` beside `circle({ center, radius })`, the relations `fix`, `horizontal`, `vertical`, `parallel`, `perpendicular`, `collinear`, `equal`, `tangent`, `on`, `midpoint`, `symmetric`, and the dimensions `distance`, `horizontalDistance`, `verticalDistance`, `radius`, `diameter`, `angle` (degrees). A signed dimension's and a tangency's sense come from the written positions. A value passed as `undefined`, e.g. a misspelt parameter, fails the sketch rather than making the dimension driven. Lengths below 0 and angles outside 0–180° fail it too: which way a dimension goes is where it is drawn. A distance between two lines holds both points of the first, so they are parallel. `setPlaneGCS(module, memory)` sets the solver, `planeGCSOptions(wasm)` loads it keeping its memory; a drawing without constraints or arcs needs none. The sketch feature solves a drawing; one that fails fails its sketch, which keeps the drawing as written with its constraints' statuses. Regions record their boundary's curves for `bounded()` ([`profile.ts`](../src/features/src/profile.ts)). Tests: the prototype's sketches and sweeps, and an adversarial review's findings ([`drawing.test.ts`](../src/features/test/drawing.test.ts)), sketches, regions, failures and the cache ([`sketch-drawing.test.ts`](../src/features/test/sketch-drawing.test.ts)), the memory abort and a new module ([`drawing-memory.test.ts`](../src/features/test/drawing-memory.test.ts)).
- **The worker** loads PlaneGCS beside OCCT and loads it again before the next build after an abort; a sketch's trace carries its drawing as evaluated, as solved, its free points and curves, and its plane ([`worker.ts`](../src/cad/src/kernel/worker.ts), `ShownDrawing` in [`protocol.ts`](../src/cad/src/kernel/protocol.ts)).
- **The editor:** where each item is written and the splices a drag, a label or a field writes ([`model/drawing.ts`](../src/cad/src/model/drawing.ts)); the mode ([`sketchMode.ts`](../src/cad/src/components/editor/sketchMode.ts)), its drawing over the view ([`SketchOverlay.tsx`](../src/cad/src/components/editor/SketchOverlay.tsx), [`sketchGeometry.ts`](../src/cad/src/components/editor/sketchGeometry.ts)), the forms and the palette ([`DrawingFields.tsx`](../src/cad/src/components/editor/DrawingFields.tsx)), PlaneGCS on the page ([`solver.ts`](../src/cad/src/components/editor/solver.ts)), solutions written back ([`writeBack.ts`](../src/cad/src/components/editor/writeBack.ts)) in the edit's undo step (`UndoManager.amend`, [`manager.ts`](../src/undo/src/manager.ts)). It is entered from the sketch's dialog or by a double click on its timeline entry. End to end in Chromium, Firefox and WebKit: [`cad-sketch-mode.spec.ts`](../src/harness/e2e/tests/cad-sketch-mode.spec.ts).
- **Drags on the page** ([`cad-measure-sketch.spec.ts`](../src/harness/e2e/tests/cad-measure-sketch.spec.ts)), a corner of the first of n chained rectangles with free sizes, one part, 29 steps, median (max) per step, on a host with load 4–8, each step's solve from fresh solver memory and checked:

| Curves | Chromium | Firefox | WebKit |
|---|---|---|---|
| 100 | 3 ms (11) | 5 ms (15) | 4 ms (19) |
| 320 | 23 ms (33) | 35 ms (71) | 31 ms (74) |

## Suggested order

1. **Solving in the library:** `drawing()` with points, lines, arcs, circles, construction, the first constraints and dimensions; the solver set up by the host; solving only constrained parts; DogLeg, steps, Levenberg-Marquardt; the branch check; diagnosis with the redundancy check; the prototype's sketches as tests.
2. **Regions and names:** `bounded()`, faces by curve ids, editing of drawings in the existing forms meanwhile.
3. **The sketch mode:** entering and finishing, the view on the plane, drawing curves, points, glyphs and dimensions with their states, selection and hover with the code pane, dragging with write-back.
4. **Drawing and constraining:** the first tools, inference, the Dimension tool, seating.
5. **Projected geometry** and the modify tools: Project, Trim, Extend, Fillet, Offset, Mirror.
6. **Conversions:** Edit in sketch for `rect`, `circle`, `polygon`; Convert to sketch for `svg` and `text`, with Bézier curves.
7. **Our own PlaneGCS build** with growing memory and `DL_tolf`, once sketches reach the limit.
8. **Later tools:** patterns in sketches, Slot, Polygon, Ellipse, splines, Curvature, AutoConstrain, text in drawings.

## Open

- Sketches on non-planar faces and 3D sketches; Fusion's 3D sketches have ten constraints ([3D Sketch constraints](https://help.autodesk.com/cloudhelp/ENU/Fusion-Sketch/files/SKT-REF-3D-SKETCH-SUPPORTED-CONSTRAINT.htm)).
- Planar driven joints with the same solver ([27](27-assemblies.md#solvers-for-driven-joints)).
- Touch, as for every interaction ([19](19-selection.md#open)).
- A new sketch from the toolbar is still a rectangle, and enters no mode: an empty drawing waits for step 4's tools.
- Entering the mode by a double click on a sketch in the browser, where a double click renames, or in the view, where sketches aren't picked.
- A plane whose y isn't the world's z, or square to it, shows turned in the mode: the view's camera keeps z up, and turning it about its line of sight needs the view's orbit to allow it.
- Concurrent writes of the same point, by two drags or two write-backs within one build, merge into no point; each tab writes back only for its own edits, which makes it rare. Repairing it needs one tab to choose, or positions outside the text.
- A constraint list that isn't a plain list, e.g. with a spread, has no constraints the mode can select.
- Constraints named as usual words, `distance`, `radius`, `angle`, can be shadowed by parameters of the same names in `main`, so that a call fails; the editor's imports would then need another name.
