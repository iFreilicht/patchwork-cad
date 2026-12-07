/**
 * PlaneGCS on the page, for drags in the sketch mode (research/28, "Dragging"): the library's own
 * solving, with a module of its own, loaded when a sketch is first edited. Its fixed memory aborts it
 * on a drawing too large for it; it is loaded again for the next drag.
 */
import { planeGCSOptions, setPlaneGCS, solverBroken } from "@patchwork-cad/features/drawing";
import wasmUrl from "@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url";

let loading: Promise<void> | undefined;
let ready = false;

/** Loads the solver once, or again after it broke; resolves when drags can be solved. */
export function loadSolver(): Promise<void> {
  if (loading && !solverBroken()) return loading;
  ready = false;
  const options = planeGCSOptions(wasmUrl);
  loading = import("@salusoft89/planegcs")
    .then(({ init_planegcs_module }) => (init_planegcs_module as (options: object) => Promise<unknown>)(options))
    .then((m) => {
      setPlaneGCS(m, options.memory());
      ready = true;
    });
  return loading;
}

/** Whether drags can be solved now. */
export const solverReady = (): boolean => ready && !solverBroken();
