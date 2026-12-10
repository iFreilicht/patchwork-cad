import { setOC } from "replicad";
import init from "replicad-opencascadejs";
import { init_planegcs_module } from "@salusoft89/planegcs";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { planeGCSOptions, setPlaneGCS } from "../src/drawing.ts";

let loaded: Promise<void> | undefined;

/** Loads OCCT and hands it to replicad, as a model's host would. */
export const loadOC = () => (loaded ??= init().then((oc) => setOC(oc)));

let solver: Promise<void> | undefined;

/** Loads PlaneGCS and hands it to the library, as a model's host would (research/28). */
export const loadGCS = () =>
  (solver ??= (async () => {
    const wasm = createRequire(import.meta.url).resolve("@salusoft89/planegcs").replace(/dist\/.*$/, "dist/planegcs_dist/planegcs.wasm");
    const options = planeGCSOptions(readFileSync(wasm));
    setPlaneGCS(await init_planegcs_module(options as never), options.memory());
  })());
