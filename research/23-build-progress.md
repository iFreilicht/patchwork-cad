# Build Progress

What the editor can show while a slow model builds, and what it costs: research on waiting, prior art in CAD, an experiment on reporting progress from the kernel worker, and a design. Experiment: [23-build-progress/experiment/](23-build-progress/experiment/), run with `pnpm --filter build-progress-experiment experiment` in `nix develop` (about 12 minutes for all three browsers); results in its `results-*.json`.

## The problem

Without progress reports, the worker says nothing until a build is done ([`worker.ts`](../src/cad/src/kernel/worker.ts)): the status bar can only say "building…", the view keeps the last shapes, and the timeline the last trace. A watchdog that replaces a worker that hasn't answered for 10 s ([08](08-module-evaluation.md#conclusions)) then fails every model that takes longer; the experiment's plate with 20 × 14 holes takes 12 s in Chromium. The models of the PoCs build in 20–150 ms ([07](07-poc-modelling-ui.md#rebuild-performance)), where none of this matters.

## Prior art

### Research on waiting

- **Limits.** "1.0 second is about the limit for the user's flow of thought to stay uninterrupted", "10 seconds is about the limit for keeping the user's attention focused on the dialogue" ([Nielsen](https://www.nngroup.com/articles/response-times-3-important-limits/)). NN/g recommends a looped animation only "for actions that take between 2-10 seconds" and "percent-done progress indicators … for longer processes that take 10 or more seconds"; users who saw an animated progress bar "were willing to wait on average 3 times longer" ([progress indicators](https://www.nngroup.com/articles/progress-indicators/)).
- **Why progress helps.** In [Myers 1985](https://www.cs.cmu.edu/~bam/papers/percentdoneCHI85.pdf), "people prefer to have progress indicators". Among his reasons: "When people do not know how long the wait will be, it is impossible for them to schedule a different task of the appropriate duration, or even to relax effectively", and an alternative is "an actual number or an analog display of the actual time left until the task is completed, if this can be estimated". He notes that progress bars are drawn rather than given as numbers because "exact times can only rarely be determined".
- **Waits feel longer when uncertain, unexplained and unoccupied** ([Maister 1985](http://davidmaister.com/blog/201/)).
- **How a bar moves matters.** "participants perceived progress bars with pauses as taking longer to complete (peak effect). Secondly, accelerating progress was strongly favored. The latter two effects had an exaggerated perceptual impact when located towards the end of the process" ([Harrison et al. 2007](https://chrisharrison.net/projects/progressbars/ProgBarHarrison.pdf)). The bar's texture matters too: "Progress bars with animated ribbing that move backwards in a decelerating manner proved to have the strongest effect", reducing "the perceived duration among our participants by 11%" ([Harrison et al. 2010](https://www.chrisharrison.net/projects/progressbars2/ProgressBarsHarrison.pdf)).
- **Partial results beat waiting.** In exploratory data analysis, progressive visualizations, which show approximate results that improve, did as well as instantaneous ones, and blocking ones with 6 or 12 s of latency did worse ([Zgraggen et al. 2017](https://doi.org/10.1109/TVCG.2016.2607714)).

### In CAD systems

- **Fusion** shows a progress bar during "Compute All". When a 2023 update lost it, a user reported that "no progress bar is shown, so the program just appears to be frozen until the compute completes" ([Autodesk forum](https://forums.autodesk.com/t5/fusion-support-forum/compute-all-progress-bar-not-displaying/td-p/11899912)).
- **Onshape** regenerates on its servers. "Show regeneration times" "opens the Regeneration times for each feature in a separate panel"; it warns when an "Individual Feature Regeneration Time is greater than 10 seconds" ([Performance panel](https://cad.onshape.com/help/Content/Home/performance_panel.htm)). Its advice: "Move longer regenerating features to the end of the Features list" and "Pause regeneration when working with configuration tables and Part Studios that take a long time to generate" ([Performance considerations](https://cad.onshape.com/help/Content/Home/performance_considerations.htm)).
- **SOLIDWORKS**: "Feature Statistics is a tool that displays the amount of time it takes to rebuild each feature in a part. Use this tool to reduce rebuild time by suppressing features that take a long time to rebuild" ([help](https://help.solidworks.com/2015/English/SolidWorks/sldworks/HIDD_FEATURE_REPORT.htm)).
- **FreeCAD** marks objects in its tree that are out of date: a white check mark on blue "indicates that the object has to be recomputed, due to changes made to the model"; objects depending on one with an error "may still show some old state" ([Tree view](https://wiki.freecad.org/Tree_view)).
- **OpenSCAD** counts progress by nodes of the CSG tree, which misleads: the "progress bar jumps relatively quickly (or at least - perceptibly) to 999/1000, then is stuck there", because "The progress bar looks at progress through walking the geometry tree" and "the bulk of the work is at the final top-level union" ([openscad#6041](https://github.com/openscad/openscad/issues/6041)).

So the CAD systems report progress by feature, show time per feature as a diagnosis after the fact, and let the user stop or pause rebuilds. None paints progress into the model.

## What the worker can report

- **Per feature, not inside one.** The feature library runs every feature through one function, `defineFeature`'s `call` ([`feature.ts`](../src/features/src/feature.ts)), which already times it for the trace; a hook there sees every feature finish. OCCT's own progress API isn't usable: replicad-opencascadejs 1.1.0 binds only an empty `Message_ProgressRange` ("Constructor of the empty range"), no `Message_ProgressIndicator` that JS could implement, so neither progress nor a user break inside a boolean or fillet is available without a custom OCCT build.
- **Aborting means terminating the worker.** A synchronous build can't receive a message. A flag in a `SharedArrayBuffer` would let the hook stop between features, but that needs a cross-origin-isolated page. Neither patchwork.inkandswitch.com nor sub.patchwork.inkandswitch.com sends COOP/COEP headers, and in Chromium both report `crossOriginIsolated` false and have no `SharedArrayBuffer`, also under their service worker.
- **Models stay as they are.** The hook is in the library and the worker; a model file is unchanged and runs without them ([02](02-model-storage.md#design-goal-portable-models)).

## Experiment

A page without Patchwork runs a worker like the tool's: the feature library with replicad-opencascadejs 1.1.0, models run as functions without the evaluator ([08](08-module-evaluation.md#evaluation-without-import) evaluates them that way too), restarted past a 1 GiB heap as the tool does. The hook is the trace's `push`, which the library calls when a feature starts, reporting the previous feature as done. Models: M1 and M3 with three ribs ([03](03-topological-naming.md)), and a [plate](23-build-progress/experiment/src/plate.js) made slow on purpose: a grid of holes, then one fillet of all their top edges and a chamfer, with the holes cut one feature at a time (12 × 10, 244 features) or extruded as bodies and cut by one `combine` (16 × 12, 389 features), which then takes most of the build. Modes of reporting after each feature:

- **none:** as the tool today.
- **events:** a message with the feature's name, status and time.
- **mesh:** also the bodies the feature made, meshed as the tool meshes, in transferred typed arrays.
- **throttled:** also every visible body, meshed, at most every 250 ms.
- **budget:** as throttled, but also only when meshing has taken at most 10 % of the time since the last meshing began.

Chromium 156, Firefox 157 and WebKit 27.2 (Playwright 1.64.1) on an Apple Silicon Mac with a load average of 5–6 on 8 cores. Under that load, whole builds varied by 10–25 % between repetitions, more than the cost of reporting; the costs below are therefore what the worker measured inside the hook, which doesn't depend on that noise.

### Reporting cost

Medians, in ms; in brackets, relative to the build without reporting. M1 and M3 build in less than 250 ms, so throttled and budget never mesh them. Firefox and WebKit time in whole milliseconds.

| | Chromium | Firefox | WebKit |
|---|---|---|---|
| **M1** (8 features): build | 27 | 32 | 30 |
| events | 0.1 | 0 | 0 |
| meshing every feature | 6.8 (25 %) | 9 (28 %) | 8 (27 %) |
| **M3, 3 ribs** (14 features): build | 31 | 55 | 33 |
| events | 0.1 | 0 | 1 |
| meshing every feature | 9.1 (30 %) | 15 (27 %) | 9 (27 %) |
| **Plate, cuts** (244 features): build | 2,554 | 3,281 | 2,566 |
| events | 4.3 | 4 | 7 |
| meshing every feature | 4,842 (190 %) | 6,006 (183 %) | 4,519 (176 %) |
| meshing, throttled | 506 (20 %) | 826 (25 %) | 426 (17 %) |
| meshing, budget | 263 (10 %) | 338 (10 %) | 235 (9 %) |
| **Plate, one combine** (389 features): build | 5,552 | 6,922 | 5,545 |
| events | 3.5 | 2 | 6 |
| meshing every feature | 740 (13 %) | 809 (12 %) | 667 (12 %) |
| meshing, throttled | 587 (11 %) | 671 (10 %) | 510 (9 %) |
| meshing, budget | 268 (5 %) | 320 (5 %) | 269 (5 %) |

- **A message per feature costs nothing measurable:** 2–7 ms in a build of 244–389 features. With it, the page heard of the first feature 1–5 ms after posting the build (up to 32 ms in WebKit for the plate with one combine), instead of after the whole build.
- **Meshing every feature costs more than the build** when each feature changes a large body: every cut re-meshes the whole plate, 608,000 triangles over 123 meshes. Throttling to 250 ms still cost up to 25 %; the budget kept to its 10 % and sent 6–7 meshes over a 2.6–3.3 s build, the first after about 265 ms.
- **One long feature is a long silence:** with events, the longest time without news was 190–234 ms for the plate with cuts, and 4.1–5.0 s for the plate with one combine, which is that combine.
- **The page keeps drawing.** It drew 55–74 frames per second during every build in every browser, so the view and the timeline can animate while the worker builds.

### Latency

Progress messages of the plate with cuts, three builds each (732 messages), from the worker's `postMessage` to the page's handler, by `performance.timeOrigin + performance.now()` on both sides:

| | Chromium | Firefox | WebKit |
|---|---|---|---|
| page idle: median / max | 0 / 0.6 ms | 0 / 1 ms | 1 / 67 ms |
| page blocked for 1 s: median / p95 / max | 90 / 944 / 1,002 ms | 1 / 920 / 998 ms | 132 / 946 / 1,001 ms |
| build, idle vs. blocked page | 3,255 vs. 2,562 ms | 3,245 vs. 3,210 ms | 2,621 vs. 2,486 ms |

Messages wait for a busy page, as any task does, but the build doesn't: unlike a worker's `import()` in Firefox and WebKit ([08](08-module-evaluation.md#imports-wait-for-the-page-in-firefox-and-webkit)), `postMessage` from a running build never waited for the page.

### Prediction

A sequence of edits to the plate (cuts, 12 × 10), each build estimated from the one before ([Estimates](#estimates)), against the fraction of its time actually elapsed at each feature. Error in percentage points, mean / max, Chromium; Firefox and WebKit were within 1 point of it in every row.

| edit | features | by time | by count |
|---|---|---|---|
| none | 244 | 0.1 / 0.5 | 15 / 21 |
| none | 244 | 0.1 / 0.3 | 15 / 21 |
| hole radius 3 → 3.5 | 244 | 1.1 / 2.2 | 13 / 18 |
| fillet 0.8 → 1.2 | 244 | 0.6 / 1.5 | 16 / 21 |
| 12 → 14 columns | 284 | 7.9 / 19 | 23 / 33 |
| 14 → 10 columns | 204 | 15 / 38 | 6 / 22 |
| cuts → one combine | 205 | 7.0 / 40 | 36 / 73 |
| none | 205 | 0.1 / 0.3 | 36 / 73 |

- **While a model's features stay the same, time predicts to within about 2 points;** most edits are of that kind. Counting features is 15–36 points off on average, always ahead: at a quarter of the plate's time, 44 % of its features are done, because each cut works on a body with more holes, and with one combine, 86–95 % are.
- **When an edit adds features, the estimate runs ahead and then stalls:** with 14 columns, at 25, 50 and 75 % of the time it said 32, 64 and 88 %, the late pause Harrison et al. found worst. When an edit removes features, it lags and then jumps: with 10 columns it said 15, 29 and 44 %, then the build was done. The new combine, which the previous build didn't have, took 60 % of the build, during which the estimate stood at 46–55 %.
- One build later, the estimate is accurate again.

### Restart

A new worker until OCCT is ready, warm, median of 5: 111 ms in Chromium, 364 ms in Firefox, 152 ms in WebKit. That is what aborting a build costs.

## Design

### Reporting

- **A hook in the library, a message per feature.** `beginBuild` takes an `onFeature` callback that `call` invokes with the feature's trace entry when it starts and when it is done; the worker posts the start with the name and line, and the end with the entry `serialize` makes, minus what only the final trace needs (a sketch's geometry, whether a result is unused). The engine passes both on. The start is what names the running feature; two messages per feature cost twice the 2–7 ms per build of [Reporting cost](#reporting-cost).
- **The watchdog becomes per feature for free.** It restarts on every message from the worker ([`engine.ts`](../src/cad/src/kernel/engine.ts), `#watch`), so with a message per feature only a single feature, or model code between two features, that runs too long without finishing is cut off; a model of any length builds. Whether one long feature is stuck or slow can't be told ([08](08-module-evaluation.md#conclusions)); with an abort button the user can decide, so the automatic limit is a minute, which stays for viewers that nobody watches. Its error names the feature: "fillet3 didn't finish within 60 s, so the kernel was restarted".

### Estimates

- **Time, from the previous build, by feature name.** The estimate is the elapsed time over the elapsed time plus the previous build's times of the features that haven't run yet and its final meshing; a feature the previous build reused counts with what it took when it last ran ([24](24-feature-caching.md#progress-and-estimates)). It is what Myers calls "an actual number … of the actual time left": edits rarely change which features a model has, so the last build is a good predictor ([results](#prediction)).
- **Within a long feature, by its expected duration.** Between messages the bar moves on by the running feature's previous time, slowing towards a cap if it overruns instead of stopping; otherwise a 4 s `combine` is a 4 s pause.
- **Biased towards an accelerating end.** An estimate that is too long makes the bar jump to the end when the build finishes early, the movement Harrison et al. found favoured; one that is too short makes it stall near the end, the one they found worst. So the remaining time is rounded up, the bar stays below 100 % until the result arrives, and never moves back.
- **Not by count.** Features done over features is what OpenSCAD's stuck 999/1000 comes from; later features work on larger bodies and take longer, and one feature can take most of a build ([results](#prediction)).
- **Kept across sessions, in the browser.** A slow build's feature times (1 s or more) are kept in the browser's `localStorage` by model, as cameras are ([10](10-view-state.md)), so the first build after opening a slow model has an estimate too. They are this machine's times, so they don't sync to the user's other devices as the per-user state would.
- **Only times of the same model.** Once a build has run features and none of them were in the previous build, e.g. after the code was replaced, the bar is indeterminate, as it is without times: the times are another model's.

### Status bar

- **At once, a word in a fixed place.** The status bar's slot for the build always exists and changes its text from the last build time to "Building…" when a build starts, so the view is never taken for the new result while it is stale; text that changes in place doesn't flicker as a bar that appears does.
- **The bar only after a delay,** since "1.0 second is about the limit for the user's flow of thought to stay uninterrupted" ([Nielsen](https://www.nngroup.com/articles/response-times-3-important-limits/)), almost every build of a part is far below it, and a bar that flashes on every edit is noise. After the delay (0.5 s, to be tuned), and once shown for at least half a second: the running feature's name, the elapsed time, a bar with backward-moving ribbing (Harrison et al. 2010) and an Abort button: "Anything slower than 10 seconds needs a percent-done indicator as well as a clearly signposted way for the user to interrupt the operation" ([Nielsen](https://www.nngroup.com/articles/response-times-3-important-limits/)). From 10 s on, also the estimated remaining time in words ("about 20 s left").
- **The status bar's build time stays**, and after a slow build also says what took longest, the diagnosis the CAD systems give in a separate panel.

### Timeline and code

- **Each entry has a build state** once the bar shows, not before, which would flash on every edit as the bar would: done in this build, waiting, or running. Waiting entries keep their last status but are dimmed, as FreeCAD's "has to be recomputed" mark; the running one has the bar's ribbing; a done one shows its new status at once. So a reference that broke in the third feature shows while the three-hundredth still builds, and the user can fix it, or abort, without waiting.
- **The running entry is a build cursor** that moves along the timeline, as the marker does ([07](07-poc-modelling-ui.md#the-timeline-marker)), in its lane ([15](15-bodies.md)). The code pane marks the running feature's line the same way.
- **Slow features are visible afterwards:** an entry's tooltip has its time, and features that take a large share of the build are marked, so that a user can put the marker before them, as Onshape advises.

### The view

The view never shows what may still change as if it were built. No face can be told final before the build ends, as a later feature may still cut into it; but a body doesn't change once made ([24](24-feature-caching.md#bodies-dont-change)), so a body that `main` returns is final as soon as the feature that makes it is done. Three layers, cheapest first; the first two are built:

1. **Each returned body once it is final, the others see-through.** The worker reads from the code which features' variables `main` returns, and as which output (`return { plate: notched }`, `return [a, b]`; [`deps.ts`](../src/cad/src/model/deps.ts)), and once such a feature is done, it sends the body's mesh, or only its key when the view already shows that body (`bodyDone` in [`protocol.ts`](../src/cad/src/kernel/protocol.ts)). The view keeps the last result, replaces each body the build is done with, and draws the others see-through until the result arrives; a body the last result didn't have shows once it is final, so a model's first build, where progress matters most, shows its bodies one by one. The worker meshes the body with replicad-evaluator's options, so the meshing at the end reuses that mesh (`meshable` keeps a body's meshes by their options); sending it costs no measurable time: medians of the worker's build time in Chromium, two runs each alternately, at a host load of 13–40, with every feature rerun:

   | | without | with |
   |---|---|---|
   | M4 (two returned bodies), 12 builds | 32.9, 30.7 ms | 31.8, 31.1 ms |
   | Plate with cuts (244 features), 6 builds | 2,381, 2,397 ms | 2,309, 2,372 ms |

   The page receives a changed body's mesh twice, with the result again, which these times don't include. A returned value that isn't a feature's variable, e.g. a shape that `main` computes in its `return`, and every body of a `main` that returns anywhere but at its end, waits for the result; rolled back to the marker, the view shows every body see-through until the result, as only what `main` returns is reported.
   - **Features run in code order.** An unchanged body that the code makes after the edited, slow feature stays see-through until the build reaches it: the edit may still change it, e.g. through a parameter or a Custom Script, which only the build tells ([24](24-feature-caching.md#where-an-edit-lands)). With the cache, the build reaches it within milliseconds of the slow feature.
2. **Changed sketches at once.** A sketch's done message carries its outline, and the view draws the outlines that are new or differ from the last build's, as sketches are drawn, until the result arrives: a new profile shows before the booleans that use it.
3. **Intermediate bodies, within a budget: not built.** Meshing every feature's result triples a build ([results](#reporting-cost)); within 10 % of the time, the model would grow a few times per second. But it replaces the old result with an unfinished one, e.g. holes without their fillets, which may read as a regression, and it would help most in a model's first build, which no cache speeds up and which meshing slows down most.

A model with two slow returned bodies (`cad-progress.spec.ts`), the base made before the peg:

| | light | dark |
|---|---|---|
| an edit of the peg: the base is final at once, the peg see-through, its new sketch outlined | ![](23-build-progress/view/view-light-edit.png) | ![](23-build-progress/view/view-dark-edit.png) |
| its first build after a reload: the base once it is final; the peg's sketch outlined | ![](23-build-progress/view/view-light-first.png) | ![](23-build-progress/view/view-dark-first.png) |

#### The look of stale bodies

What may still change has to look inactive next to what is built, in both themes, from every angle. Bodies are a grey between background and text ([14](14-edge-contrast.md)), which in dark mode is close to the background, so a darker or less saturated grey hardly shows, and shading changes lightness with the angle anyway. Five looks, compared on M3 paused after its upright, with every face stale but the base's bottom one:

| | light | dark |
|---|---|---|
| built | ![](23-build-progress/stale/light-built.png) | ![](23-build-progress/stale/dark-built.png) |
| see-through (chosen) | ![](23-build-progress/stale/light-ghost-1.png) | ![](23-build-progress/stale/dark-ghost-1.png) |
| hatched | ![](23-build-progress/stale/light-hatch-1.png) | ![](23-build-progress/stale/dark-hatch-1.png) |
| flat, unlit, half way to the background | ![](23-build-progress/stale/light-flat-1.png) | ![](23-build-progress/stale/dark-flat-1.png) |
| edges only | ![](23-build-progress/stale/light-edges-1.png) | ![](23-build-progress/stale/dark-edges-1.png) |
| see-through and hatched | ![](23-build-progress/stale/light-ghosthatch-1.png) | ![](23-build-progress/stale/dark-ghosthatch-1.png) |
| see-through, paused after the hole's sketch, its new outline over the old hole | ![](23-build-progress/stale/light-ghost-2.png) | ![](23-build-progress/stale/dark-ghost-2.png) |

- **Flat** is hardly visible in dark mode. **Hatched** is loud in light mode and faint in dark mode, and reads as a texture of the material rather than as inactive.
- **Edges only** is the strongest, but the old faces vanish, which reads as removed rather than as waiting.
- **See-through** is clear in both themes whatever the shading: stale bodies look as the bodies that can't be picked (25 % opacity), so inactive looks the same everywhere in the view, as rolled-back and suppressed features are drawn in CAD systems. Edges stay, so the shape stays legible. Hatching adds nothing to it.

With per-feature caching ([24](24-feature-caching.md#where-an-edit-lands)), only the features an edit changes and those that use them run; the others are done at once, so the waiting timeline entries are what the edit affects, and a returned body that the code makes before them is final at once.

### Aborting and superseded builds

- **Abort terminates the worker** and starts a new one, which takes 110–150 ms, 360 ms in Firefox ([Restart](#restart), as in [06](06-poc-replicad-in-patchwork.md#re-run-cost)). The edit stays; the view keeps the last result, the timeline marks the features that didn't run, and nothing builds until the next edit. In place of the error, the status bar offers "Build again", for an abort by mistake or a wait that turns out worth it; the new worker has no result to pick in until then, and no feature cache, so that build runs every feature ([24](24-feature-caching.md#aborting-and-restarts)).
- **No Rebuild button otherwise.** Every change of the code, the parameters or an imported document builds, so the result always matches them; building the same inputs again would only change a model that isn't a function of them, e.g. one that uses `Math.random()`, which should take a parameter instead. Kernel trouble needs none either: the engine replaces its worker by itself, and the next edit builds in the new one ([08](08-module-evaluation.md#conclusions)). If paused rebuilding (Onshape's "Pause regeneration") is ever added, its control builds too.
- **Superseded builds finish.** The engine finishes a running build even when a newer source waits ([`engine.ts`](../src/cad/src/kernel/engine.ts)), and only the newest waits. Aborting it would cost a restart and the worker's state of the shown build: picking and rollback would wait for the new build, and the feature cache would be lost, so the waiting build would run every feature ([24](24-feature-caching.md#aborting-and-restarts)). Stopping it between features instead needs a cross-origin-isolated page ([What the worker can report](#what-the-worker-can-report)). Typing makes most superseded builds, and a slow model waits for typing to pause instead ([Typing pauses](#typing-pauses)).


### Building up to the marker

A setting of the marker, per user and model, beside ⏭ in the timeline ("Build only up to the marker"), stored with the marker in the user's tool storage ([10](10-view-state.md)). For a slow model with the marker before its slow features, an edit before the marker then doesn't run them at all.

![The setting on, after an edit: the slow step past the marker didn't run](23-build-progress/view/marker.png)

- **Where it stops.** The editor passes the line of the first timeline entry past the marker, and the library stops before the first feature called on that line or after it (`stopAt` in [`feature.ts`](../src/features/src/feature.ts)), which throws `BuildStopped` through `main`; only calls that the editor's preparation gave a line count, so a feature in a `body()` closure or a helper stops with the call around it. Code past the marker that calls no feature still runs until the next feature.
- **What it shows.** `main` returns nothing, so the build has no shapes: the view shows the bodies at the marker, as it does when rolled back, and the entries past the marker didn't run. The worker keeps the build's trace for rollback and picking. A stopped build doesn't teach the estimates, and decides no locks of followed documents ([21](21-embedding.md#following-and-pinning)).
- **When it builds.** Every edit builds up to the marker. Moving the marker back builds nothing, as the last build ran what lies before it; moving it past where the last build stopped, or turning the setting off, builds on.
- **The cache keeps what lies past it.** A build that stops counts the cached results of the calls it didn't reach as used (`FeatureCache.stopped`), so that edits before the marker don't age them out of the cache's two builds ([24](24-feature-caching.md)): moving the marker on reuses the slow features the edits didn't change.
- **Not on opening.** A model's first build after opening runs everything: it starts before the marker and the setting arrive from the user's storage.

### Typing pauses

Typing `1.2` is three edits, `1`, `1.` and `1.2`. The engine builds the first at once, and the newest of the others waits for it, so a slow model builds twice, and the result of `1.2` comes a whole build later; the cache can't help when a slow feature depends on the number ([24](24-feature-caching.md#closures)). Waiting for a pause in typing avoids that build, at the price of the pause on every edit:

- **Typists' intervals between keys** average 238.66 ms (SD 111.60) over 136 million keystrokes; "For fast typists, the average IKI is ∼120 ms", "while slow typists have an IKI of over 480 ms" ([Dhakal et al. 2018](https://userinterfaces.aalto.fi/136Mkeystrokes/resources/chi-18-analysis.pdf)).
- **Editors wait about that long before work on the code:** IntelliJ reparses after `AUTOREPARSE_DELAY_DEFAULT = 300` ms ([DaemonCodeAnalyzerSettings.java](https://github.com/JetBrains/intellij-community/blob/master/platform/analysis-impl/src/com/intellij/codeInsight/daemon/DaemonCodeAnalyzerSettings.java)); CodeMirror's linter waits "after a change before running the linter. Defaults to 750ms" ([lint.ts](https://github.com/codemirror/lint/blob/main/src/lint.ts)). Compiler Explorer raised its delay before compiling from 750 to 1500 ms against server load, "as today every slight hesitation triggers re-compilation" ([#6669](https://github.com/compiler-explorer/compiler-explorer/pull/6669)).

So a slow model, one whose last build or whose features as they last ran took at least 1 s, builds once there has been no edit for 300 ms, longer than a mean typist's interval; a fast model builds on every edit, which costs less than waiting. It applies to edits of the code, also through a dialog's field, which writes on every input, and to changes of a followed document, which a collaborator may be typing; showing another configuration, the second build of a held-back document and a change of the document that leaves its code as built, e.g. a comment on a face, build at once. The status bar says "Building…" during the pause, as during a build: the view isn't the code's result. The model decides, not the engine, which sees only sources, not why they changed ([`createModel.ts`](../src/cad/src/components/createModel.ts)).

Typing `1.2` over a `9` in a model that builds in 1.0 s, Chromium, from the last key to the result, three times each (`cad-pause.spec.ts` with `CAD_MEASURE`):

| interval between keys | without pause: builds, ms | with 300 ms: builds, ms |
|---|---|---|
| 120 ms | 2, 1,766–1,769 | 1, 1,320–1,323 |
| 240 ms | 2, 1,533–1,534 | 1, 1,320–1,323 |
| 480 ms | 2, 1,032–1,050 | 2, 1,348–1,364 |

Typists faster than the pause get the result 0.2–0.45 s sooner and one build instead of two; slow typists get it 0.3 s later and still two builds, as each key is a pause.

## Suggested order

1. The hook and the progress message, forwarded by the engine. This alone removes the 10 s limit on builds ([Reporting](#reporting)).
2. The status bar: "Building…" at once; after a delay the running feature, elapsed time, Abort; the estimate from the previous build, stored per user.
3. Build states in the timeline and the code pane, with statuses as features finish.
4. The view: each returned body once it is final, the others see-through; changed sketches at once.
5. Typing pauses for slow models; "Build again" after an abort.
6. A setting to try with users: building up to the marker.

## Implementation

Steps 1–6 of the [suggested order](#suggested-order):

- **Library:** `beginBuild({ lenient, onFeature })` ([`feature.ts`](../src/features/src/feature.ts)); `progress.test.ts` checks the calls, also of a feature that fails in a strict build.
- **Kernel:** the worker's `featureStarted` and `featureDone` messages ([`protocol.ts`](../src/cad/src/kernel/protocol.ts)); the engine forwards them with a `build` and an `ended` event around each build, keeps the features that were done for a build it replaces, and has `abort()` ([`engine.ts`](../src/cad/src/kernel/engine.ts)). An aborted build fails as aborted with the features that were done: the shapes stay, the timeline greys out what didn't run, and nothing builds until the next edit, also not a newer source that waited.
- **Progress:** the model turns the events into a progress state ten times a second, once a build has run for 0.5 s, and keeps it at least 0.5 s, full at the end ([`createModel.ts`](../src/cad/src/components/createModel.ts)); estimates, times and texts are in [`progress.ts`](../src/cad/src/components/progress.ts).
- **Status bar:** "Building…" at once in place of the last build time; from 0.5 s the running feature, the ribbed bar, the elapsed time, from 10 s the remaining time, and Abort; after a slow build its slowest feature, e.g. "build 6.1 s, slowest a 2.0 s" ([`StatusBar.tsx`](../src/cad/src/components/StatusBar.tsx)). Without motion where the user asks for reduced motion.
- **Timeline and code:** entries and lane nodes get `data-build` (done, running, waiting), statuses as features finish, and their last time in the tooltip ([`Timeline.tsx`](../src/cad/src/components/editor/Timeline.tsx)); the code pane ribs the running feature's line ([`CodeEditor.tsx`](../src/cad/src/components/CodeEditor.tsx)).
- **View:** the worker's `outputsOf` (the returned variables of features, from `analyze`, `timeline` and `graph`), its `bodyDone` messages with `resultMesh`, and the meshes' `key` ([`worker.ts`](../src/cad/src/kernel/worker.ts)); the engine's `body` event; the model's `shown` and `stale` from `whileBuilding`; the viewer's `stale` shapes, which take the see-through material, and the outlines of changed sketches from `changedSketches` ([`Viewer.tsx`](../src/cad/src/components/Viewer.tsx), [`progress.ts`](../src/cad/src/components/progress.ts)), in the editor and the viewer.
- **Typing pauses:** `edited` in [`createModel.ts`](../src/cad/src/components/createModel.ts), `PAUSE_MS` and `fullTime` in [`progress.ts`](../src/cad/src/components/progress.ts); `cad-pause.spec.ts` checks that two quick edits of a slow model build once, with "Building…" meanwhile, and that a fast model builds on each, in every browser.
- **Building up to the marker:** `stopAt`, `BuildStopped` and `stoppedAt` in the library and `FeatureCache.stopped`; the build request's `stopAt` and the result's `stoppedAt` ([`protocol.ts`](../src/cad/src/kernel/protocol.ts)); the model's `stopAt` option, which the editor sets from the marker and `buildToMarker` in the UI state ([`uiState.ts`](../src/cad/src/components/uiState.ts)), and the toggle in [`Timeline.tsx`](../src/cad/src/components/editor/Timeline.tsx). `cache.test.ts` stops three builds before a slow feature and reuses it in the fourth; `cad-progress.spec.ts` edits a model with the marker before its slow step, moves the marker back, which builds nothing, and to the end, which runs the step.
- **Trying it out:** the library's `delay(seconds)` waits as a slow feature would ([`features.ts`](../src/features/src/features.ts)). Like any feature it is reused while its seconds are the same ([24](24-feature-caching.md)), unlike a closure that reads the clock; `delay({ seconds, body })` also waits whenever its body changes and passes the body on, so that it sits in the chain like a slow fillet.
- **Tests:** `cad-progress.spec.ts` builds three features of 2 s each under a 5 s watchdog in every browser, with the states of the status bar, the timeline and the code pane on the way and an estimate in the second build, aborts a 60 s feature, builds a model with two slow returned bodies in light and dark mode, where an edit of the second leaves the first final at once and the second see-through with its new sketch, and after a reload the first shows alone with the mesh the result has (screenshots with `CAD_SHOTS`), and checks that `delay()` waits again only when its arguments change; `progress.test.ts` checks `whileBuilding`, and the library's `progress.test.ts` the calls of `onFeature`.

## Open

- Whether intermediate bodies would communicate progress better than the last result with its final bodies; only users can tell, and the first build of a model, where they would help most, is where they cost most.
- Progress inside one OCCT operation, and stopping one, which need a `Message_ProgressIndicator` that JS can implement in a custom OCCT build.
- A cooperative stop between features, which needs a cross-origin-isolated Patchwork; it would keep the feature cache, which an abort loses ([24](24-feature-caching.md#aborting-and-restarts)).
- Slow typists still build at every key of a slow model; a pause longer than 300 ms would cost every edit more.
- Matching features of two builds by name fails for unnamed features after their line moved (`extrude@L12#3`, [07](07-poc-modelling-ui.md#open)); position and type can stand in.
