// Where references to pieces resolved, kept in the model document (research/24-piece-names.md, "Implementation").
import * as A from "@automerge/automerge";
import type { DocHandle } from "@automerge/automerge-repo";
import { expect, test } from "vitest";
import { writePoints } from "../src/components/createModel.ts";
import type { BuildResult } from "../src/kernel/engine.ts";
import type { FeatureTrace } from "../src/kernel/protocol.ts";
import type { CadModelDoc } from "../src/types.ts";

const handleOf = (doc: A.Doc<CadModelDoc>) => {
  let current = doc;
  const handle = { doc: () => current, change: (fn: (d: CadModelDoc) => void) => (current = A.change(current, fn)) } as unknown as DocHandle<CadModelDoc>;
  return { handle, doc: () => current };
};

const feature = (name: string, status: FeatureTrace["status"], points: { key: string; at?: [number, number, number] }[]): FeatureTrace =>
  ({ name, status, refs: points.map((point) => ({ param: "edges", body: "b", kind: "edge", matches: [], code: "", status: point.at ? "ok" : "ambiguous", point })) }) as unknown as FeatureTrace;
const result = (trace: FeatureTrace[]) => ({ ok: true, trace }) as unknown as BuildResult;

test("a build's points are kept, rounded; a reference that didn't resolve and a feature that failed or is gone keep theirs", () => {
  const { handle, doc } = handleOf(A.from({ title: "t", content: "" }) as A.Doc<CadModelDoc>);
  writePoints(handle, result([feature("f", "ok", [{ key: "f a", at: [0.9999999999999999, 2, 3] }]), feature("g", "ok", [{ key: "g a", at: [4, 5, 6] }])]));
  expect(doc().cad?.points).toEqual({ "f a": [1, 2, 3], "g a": [4, 5, 6] });
  // f's reference is ambiguous: its point stays. g no longer has it. h failed, i is gone: theirs stay.
  handle.change((d) => Object.assign(d.cad!.points!, { "h a": [7, 8, 9], "i a": [1, 1, 1] }));
  writePoints(handle, result([feature("f", "broken", [{ key: "f a" }]), feature("g", "ok", []), feature("h", "failed", [])]));
  expect(doc().cad?.points).toEqual({ "f a": [1, 2, 3], "h a": [7, 8, 9], "i a": [1, 1, 1] });
  // Nothing changed, nothing written.
  const heads = A.getHeads(doc());
  writePoints(handle, result([feature("f", "broken", [{ key: "f a" }])]));
  expect(A.getHeads(doc())).toEqual(heads);
});
