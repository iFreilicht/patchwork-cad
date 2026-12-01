/**
 * Old references to pieces by number replaced with what a pick writes now (research/24-piece-names.md,
 * "Existing references"): M1 as research/03 wrote it, with `.piece(notch, k, { near })`.
 */
import { readFileSync } from "node:fs";
import * as A from "@automerge/automerge";
import type { DocHandle } from "@automerge/automerge-repo";
import { measureVolume } from "replicad";
import { beforeAll, expect, test } from "vitest";
import * as features from "@patchwork-cad/features";
import { beginBuild, currentTrace, pieceRewrites } from "@patchwork-cad/features/runtime";
import { loadOC } from "../../features/test/oc.ts";
import { analyze } from "../src/model/analyze.ts";
import { hasPieces, rewriteEdits } from "../src/model/migrate.ts";
import { apply } from "../src/model/splice.ts";
import { prepare } from "../src/kernel/prepare.ts";
import { start } from "../src/kernel/modules.ts";
import type { CadModelDoc } from "../src/types.ts";

beforeAll(loadOC);

const example = (name: string) => readFileSync(new URL(`../../features/examples/${name}.js`, import.meta.url), "utf8");

const CHAMFER = "edges: [edge(extrude1.end, extrude1.side.front).beside(extrude1.side.right)]";
const PLANE = "plane: extrude1.side.front.beside(extrude1.side.right)";
/** M1 with its references as picks wrote them before. */
const legacy = (chamfer = "edges: [edge(extrude1.end, extrude1.side.front).piece(notch, 1, { near: [49.75, 0, 20] })]") =>
  example("m1").replace(CHAMFER, chamfer).replace(PLANE, "plane: extrude1.side.front.piece(notch, 2, { near: [49.501, 0, 9.499] })");

/** Runs a model as the editor's worker does, its features named by their variables; returns its one output. */
function run(source: string): features.Body {
  (globalThis as Record<string, unknown>)["patchworkCadFeatures"] = features;
  const { namespace } = start(prepare(source), "cad-model", () => ({}));
  beginBuild({ lenient: true });
  const main = namespace["default"] as (p: unknown) => Record<string, unknown>;
  const [output] = Object.values(main(namespace["defaultParams"]));
  return output as features.Body;
}

function migrate(source: string): string {
  run(source);
  let doc = A.from({ title: "t", content: source }) as A.Doc<CadModelDoc>;
  const handle = { change: (fn: (d: CadModelDoc) => void) => (doc = A.change(doc, fn)) } as unknown as DocHandle<CadModelDoc>;
  apply(handle, rewriteEdits(source, analyze(source), pieceRewrites(currentTrace())));
  return doc.content;
}

const volume = (b: features.Body) => measureVolume(b.shape as Parameters<typeof measureVolume>[0]);

test("M1's references to pieces by number are written as a pick writes them now, and name the same faces and edges", () => {
  const source = legacy();
  expect(source).not.toBe(example("m1"));
  const before = volume(run(source));
  const migrated = migrate(source);
  expect(hasPieces(migrated)).toBe(false);
  expect(migrated).toBe(example("m1"));
  expect(volume(run(migrated))).toBeCloseTo(before, 6);
  expect(currentTrace().every((t) => t.status === "ok")).toBe(true);
});

test("a reference whose point no longer agrees, or that the code builds at run time, stays", () => {
  // The chamfer's edge named by the wrong piece: its point is on the other one.
  const wrong = "edges: [edge(extrude1.end, extrude1.side.front).piece(notch, 2, { near: [49.75, 0, 20] })]";
  expect(migrate(legacy(wrong))).toContain(wrong);
  const computed = "edges: [1].map((k) => edge(extrude1.end, extrude1.side.front).piece(notch, k, { near: [49.75, 0, 20] }))";
  expect(migrate(legacy(computed))).toContain(computed);
  // A number from a parameter.
  const parameter = "edges: [edge(extrude1.end, extrude1.side.front).piece(notch, w > 100 ? 2 : 1)]";
  expect(migrate(legacy(parameter))).toContain(parameter);
  // A spread: the list's positions at run time aren't its elements'.
  const spread = "edges: [...[edge(extrude1.end, extrude1.side.front).piece(notch, 2, { near: [11, 0, 20] })], edge(extrude1.end, extrude1.side.front).piece(notch, 1, { near: [49.75, 0, 20] })]";
  expect(migrate(legacy(spread))).toContain(spread);
});
