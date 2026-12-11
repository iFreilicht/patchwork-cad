import { readFileSync } from "node:fs";
import * as A from "@automerge/automerge";
import type { DocHandle } from "@automerge/automerge-repo";
import { expect, test } from "vitest";
import { analyze } from "../src/model/analyze.ts";
import { apply, appendElement, applyToText, callingBy, deleteFeature, insertFeature, libraryNames, removeProps, resketch, retarget, setProp, usedFunctions, type Edit } from "../src/model/splice.ts";
import { timeline, type FeatureEntry } from "../src/model/timeline.ts";
import type { FeatureTrace } from "../src/kernel/protocol.ts";
import type { CadModelDoc } from "../src/types.ts";

const example = (name: string) => readFileSync(new URL(`../../features/examples/${name}.js`, import.meta.url), "utf8");

/** Just enough of a DocHandle for apply(). */
function fakeHandle(source: string) {
  let doc = A.from({ title: "t", content: source }) as A.Doc<CadModelDoc>;
  const handle = { change: (fn: (d: CadModelDoc) => void) => (doc = A.change(doc, fn)), doc: () => doc };
  return { handle: handle as unknown as DocHandle<CadModelDoc>, source: () => doc.content };
}

const edit = (source: string, edits: (a: ReturnType<typeof analyze>) => Edit[]) => {
  const h = fakeHandle(source);
  apply(h.handle, edits(analyze(source)));
  return h.source();
};

const feature = (source: string, name: string) => timeline(source, analyze(source), []).entries.find((e): e is FeatureEntry => e.kind === "feature" && e.name === name)!;

test("M1's timeline is a list of features", () => {
  const source = example("m1");
  const tl = timeline(source, analyze(source), []);
  expect(tl.entries.map((e) => (e.kind === "feature" ? e.name : "script"))).toEqual(["sketch1", "extrude1", "sketch2", "notch", "fillet1", "chamfer1", "sketch3", "extrude2"]);
  expect(source.slice(tl.returned!.start, tl.returned!.end)).toBe("return { block: extrude2 };");
});

test("M3's rib loop is a Custom Script entry with the features it ran", () => {
  const source = example("m3");
  const trace = [16, 16].map((line, i): FeatureTrace => ({ name: `rib${i}`, type: "extrude", line, variable: false, status: "ok", message: undefined, refs: [], before: [], inputs: [], result: `rib${i}`, results: [`rib${i}`], names: undefined, outline: undefined, warnings: undefined, unused: false, ms: 0, namingMs: 0, cached: false, cost: 0, uses: [] }));
  const tl = timeline(source, analyze(source), trace);
  expect(tl.entries.map((e) => (e.kind === "feature" ? e.name : `script ${e.lines.join("-")}`))).toEqual(["sketch1", "base", "sketch2", "upright", "script 12-18", "fillet1", "chamfer1", "sketch3", "extrude1"]);
  const script = tl.entries[4]!;
  expect(script.kind === "script" && script.features.map((f) => f.name)).toEqual(["rib0", "rib1"]);
});

test("a form edit replaces only the argument's span", () => {
  const source = example("m1");
  const out = edit(source, () => setProp(feature(source, "extrude1").call, "distance", "h * 2"));
  expect(out).toBe(source.replace("extrude({ sketch: sketch1, distance: h })", "extrude({ sketch: sketch1, distance: h * 2 })"));
});

test("a picked edge is appended to the edge list", () => {
  const source = example("m1");
  const out = edit(source, () => appendElement(feature(source, "fillet1").call, "edges", "edge(extrude1.start, notch.side.c)"));
  expect(out).toContain("edges: [edge(extrude1.end, notch.side.c), edge(extrude1.start, notch.side.c)]");
});

test("a new feature goes before the return, which shows its result under the same key", () => {
  const source = example("m1");
  const out = edit(source, (a) => insertFeature(source, a, "fillet2", "fillet({ body: extrude2, edges: [], radius: 1 })", { consumes: "extrude2", shows: true }));
  expect(out).toContain("  const fillet2 = fillet({ body: extrude2, edges: [], radius: 1 });\n  return { block: fillet2 };");
  // A key that is its variable's name stays as well: callers keep getting the body by it.
  const shorthand = source.replace("{ block: extrude2 }", "{ extrude2 }");
  expect(returnOf(edit(shorthand, (a) => insertFeature(shorthand, a, "fillet2", "fillet({ body: extrude2, edges: [], radius: 1 })", { consumes: "extrude2", shows: true })))).toBe("return { extrude2: fillet2 };");
});

test("a return that isn't an object yet becomes one when an edit changes it, keyed by the variables", () => {
  const source = example("m1").replace("{ block: extrude2 }", "extrude2");
  expect(returnOf(edit(source, (a) => insertFeature(source, a, "fillet2", "fillet({ body: extrude2, edges: [], radius: 1 })", { consumes: "extrude2", shows: true })))).toBe("return { extrude2: fillet2 };");
  const list = sketches("[plate, sketch2, sketch3]");
  expect(returnOf(edit(list, (a) => insertFeature(list, a, "extrude1", "extrude({ sketch: sketch2, distance: 4 })", { shows: true, hides: "sketch2" })))).toBe("return { plate, extrude1, sketch3 };");
  // Without a return, the first body shown starts one.
  const none = list.replace("  return [plate, sketch2, sketch3];\n", "");
  expect(returnOf(edit(none, (a) => insertFeature(none, a, "extrude1", "extrude({ sketch: sketch2, distance: 4 })", { shows: true, hides: "sketch2" })))).toBe("return { extrude1 };");
});

test("a key that a variable would get twice is numbered, and a rewired output named by its variable is shorthand", () => {
  const source = sketches("{ sketch3: plate }");
  expect(returnOf(edit(source, (a) => insertFeature(source, a, "extrude1", "extrude({ sketch: sketch3, distance: 4 })", { shows: true, hides: "sketch3" })))).toBe("return { sketch3: plate, extrude1 };");
  expect(returnOf(edit(source, (a) => insertFeature(source, a, "sketch4", "sketch({ plane: plane(\"XY\"), profile: circle({ center: [0, 0], radius: 1 }) })", { shows: true })))).toBe("return { sketch3: plate, sketch4 };");
  const taken = sketches("{ sketch4: plate }");
  expect(returnOf(edit(taken, (a) => insertFeature(taken, a, "sketch4", "sketch({ plane: plane(\"XY\"), profile: circle({ center: [0, 0], radius: 1 }) })", { shows: true })))).toBe("return { sketch4: plate, sketch4_2: sketch4 };");
});

test("a new body is added to the return, and its functions are imported", () => {
  const source = example("m1");
  const out = edit(source, (a) => insertFeature(source, a, "extrude3", "extrude({ sketch: polygon({}), distance: 1 })", { shows: true }));
  expect(out).toContain("return { block: extrude2, extrude3 };");
  expect(out).toContain('chamfer, edge, polygon } from "@patchwork-cad/features"');
});

test("deleting a feature rewires its users and turns references to it into ref lookups", () => {
  const source = example("m1");
  const out = edit(source, (a) => deleteFeature(source, a, feature(source, "notch")));
  expect(out).not.toContain("const notch");
  expect(out).toContain("const fillet1 = fillet({ body: extrude1, edges: [edge(extrude1.end, ref.notch.side.c)], radius: 1.5 });");
  // References that name the notch's pieces by the faces they touch don't name the notch.
  expect(out).toContain("edges: [edge(extrude1.end, extrude1.side.front).beside(extrude1.side.right)]");
  expect(out).toContain('edge, ref } from "@patchwork-cad/features"');
  expect(analyze(out).calls).toHaveLength(analyze(source).calls.length - 1);
});

/** A plate and two sketches on its top face; `returned` is what main returns. */
const sketches = (returned: string) => `import { sketch, plane, rect, circle, extrude } from "@patchwork-cad/features";
export default function main() {
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [60, 40] }) });
  const plate = extrude({ sketch: sketch1, distance: 10 });
  const sketch2 = sketch({ body: plate, plane: plate.end, profile: circle({ center: [10, 10], radius: 4 }) });
  const sketch3 = sketch({ body: plate, plane: plate.end, profile: circle({ center: [30, 10], radius: 4 }) });
  return ${returned};
}
`;
const returnOf = (source: string) => /return .*;/.exec(source)![0];

test("a new extrusion shows in place of the sketch it uses", () => {
  const source = sketches("{ plate, sketch2, sketch3 }");
  const out = edit(source, (a) => insertFeature(source, a, "extrude1", "extrude({ sketch: sketch2, distance: 4 })", { shows: true, hides: "sketch2" }));
  expect(returnOf(out)).toBe("return { plate, extrude1, sketch3 };");
  // A sketch under a key of its own leaves the key to the body made of it.
  const keyed = sketches("{ plate, profile: sketch2 }");
  expect(returnOf(edit(keyed, (a) => insertFeature(keyed, a, "extrude1", "extrude({ sketch: sketch2, distance: 4 })", { shows: true, hides: "sketch2" })))).toBe("return { plate, profile: extrude1 };");
});

test("deleting an extrusion shows its sketch again, unless another feature uses it", () => {
  const source = sketches("{ plate, sketch2 }").replace("  return", "  const boss = extrude({ sketch: sketch3, distance: 4 });\n  return");
  expect(returnOf(edit(source, (a) => deleteFeature(source, a, feature(source, "boss"))))).toBe("return { plate, sketch2, sketch3 };");
  const shared = source.replace("  return", "  const boss2 = extrude({ sketch: sketch3, distance: 8 });\n  return");
  expect(returnOf(edit(shared, (a) => deleteFeature(shared, a, feature(shared, "boss"))))).toBe("return { plate, sketch2 };");
});

test("deleting a sketch on a face takes it out of the result, without showing the face's body twice", () => {
  const source = sketches("{ plate, sketch2 }");
  expect(returnOf(edit(source, (a) => deleteFeature(source, a, feature(source, "sketch2"))))).toBe("return { plate };");
});

test("an extrusion that switches sketches hides the new one and shows the old one again", () => {
  const source = sketches("{ plate, sketch3 }").replace("  return", "  const boss = extrude({ sketch: sketch2, distance: 4 });\n  return");
  const out = edit(source, (a) => {
    const call = a.calls.find((c) => c.variable === "boss")!;
    return [...setProp(call, "sketch", "sketch3"), ...resketch(a, call, "sketch2", "sketch3")];
  });
  expect(out).toContain("extrude({ sketch: sketch3, distance: 4 })");
  expect(returnOf(out)).toBe("return { plate, sketch2 };");
});

/** A plate whose chamfer runs around a filleted edge, with an extrusion that is retargeted. */
const branching = (target: string, returned: string) => `import { sketch, plane, rect, circle, extrude, fillet, edge, chamfer } from "@patchwork-cad/features";

export default function main() {
  const sketch1 = sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [60, 40] }) });
  const plate = extrude({ sketch: sketch1, distance: 12 });
  const fillet1 = fillet({ body: plate, edges: [edge(plate.end, plate.side.front)], radius: 5 });
  const chamfer1 = chamfer({ body: fillet1, edges: [edge(plate.end, plate.side.left)], distance: 3 });
  const sketch2 = sketch({ plane: plane("XY"), profile: rect({ from: [0, 0], to: [20, 10] }) });
  const extrude1 = extrude({ sketch: sketch2, distance: -10${target ? `, operation: "join", target: ${target}` : ""} });
  return ${returned};
}
`;

/** Sets extrude1's target the way the form does, and returns the new return statement. */
function retargetExtrude(source: string, next: string): string {
  const out = edit(source, (a) => {
    const call = a.calls.find((c) => c.variable === "extrude1")!;
    const current = call.props!.find((p) => p.key === "target");
    const previous = current ? source.slice(current.value.start, current.value.end) : undefined;
    return [...setProp(call, "target", next), ...retarget(a, call, "extrude1", previous, next)];
  });
  return /return [^;]*;/.exec(out)![0];
}

test("a feature that works on a returned body replaces it in the result", () => {
  expect(retargetExtrude(branching("", "{ chamfer1, extrude1 }"), "chamfer1")).toBe("return { chamfer1: extrude1 };");
  // Of two keys for it, the first stays; one it takes over keeps its key.
  expect(retargetExtrude(branching("", "{ plate: chamfer1 }"), "chamfer1")).toBe("return { plate: extrude1 };");
});

test("a body that a retargeted feature no longer uses comes back into the result instead of being dropped", () => {
  expect(retargetExtrude(branching("chamfer1", "{ extrude1 }"), "fillet1")).toBe("return { extrude1, chamfer1 };");
});

test("a body that another feature still uses doesn't come back", () => {
  // fillet1 stays used by chamfer1.
  expect(retargetExtrude(branching("fillet1", "{ extrude1, chamfer1 }"), "chamfer1")).toBe("return { extrude1 };");
});

test("generated code imports the library functions it calls, `text` only where it is called", () => {
  expect(usedFunctions('sketch({ plane: plane("XY"), profile: text("Hi", { size: 8 }) })')).toEqual(["sketch", "plane", "text"]);
  expect(usedFunctions('decal({ body: plate, face: plate.end, image: label, width: 20 })')).toEqual(["decal"]);
  // An import's attribute, or a variable named text, is no call.
  expect(usedFunctions('import logo from "automerge:x" with { type: "text" };')).toEqual([]);
  expect(usedFunctions("svg(text)")).toEqual(["svg"]);
  expect(usedFunctions("step({ file: bracket })")).toEqual(["step"]);
  expect(usedFunctions("move({ body: b, x: step * 2 })")).toEqual(["move"]);
});

test("generated code calls the library by the names the model has for it: a parameter scale doesn't hide scale()", () => {
  const source = `import { sketch, plane, circle, extrude } from "@patchwork-cad/features";
export const defaultParams = { scale: 2 };
export default function main({ scale }) {
  const sketch1 = sketch({ plane: plane("XY"), profile: circle({ center: [0, 0], radius: scale }) });
  const extrude1 = extrude({ sketch: sketch1, distance: 4 });
  return { extrude1 };
}
`;
  const out = edit(source, (a) => insertFeature(source, a, "scale1", "scale({ body: extrude1, factor: 2 })", { shows: true, consumes: "extrude1" }));
  expect(out).toContain("const scale1 = scale_({ body: extrude1, factor: 2 });");
  expect(out).toContain('import { sketch, plane, circle, extrude, scale as scale_ } from "@patchwork-cad/features";');
  // Where nothing hides it, it is called by its own name.
  const free = edit(source.replace("{ scale }", "{ size }").replace("radius: scale", "radius: size"), (a) => insertFeature(source, a, "scale1", "scale({ body: extrude1, factor: 2 })", { shows: true, consumes: "extrude1" }));
  expect(free).toContain("const scale1 = scale({ body: extrude1, factor: 2 });");
});

test("a library function the model binds otherwise, e.g. a parameter angle, is imported and called by another name", () => {
  const source = `import { sketch, plane, drawing, line, radius as r } from "@patchwork-cad/features";
export const defaultParams = { angle: 30, line_: 1 };
export default function main({ angle, line_ }) {
  const s = sketch({ plane: plane("XY"), profile: drawing() });
  return anglePlane({ angle: angle * line_ });
}
`;
  const names = libraryNames(analyze(source), ["angle", "line", "radius", "distance", "drawing"]);
  // Imported ones keep their local names; the parameter `angle` takes `angle`'s; a key `angle:` takes none.
  expect(Object.fromEntries(names.local)).toEqual({ angle: "angle_", line: "line", radius: "r", distance: "distance", drawing: "drawing" });
  const text = applyToText(source, names.edits);
  expect(text).toContain('import { sketch, plane, drawing, line, radius as r, angle as angle_, distance } from "@patchwork-cad/features";');
  expect(callingBy('angle("l1", "l2", 30, { at: [0, 1] })', names.local)).toBe('angle_("l1", "l2", 30, { at: [0, 1] })');
  expect(callingBy('radius("a", 2)', names.local)).toBe('r("a", 2)');
  // Taken by the alias already, the next is numbered; once imported, it is used.
  const after = libraryNames(analyze(text), ["angle"]);
  expect([...after.local]).toEqual([["angle", "angle_"]]);
  expect(after.edits).toEqual([]);
  expect(Object.fromEntries(libraryNames(analyze(source.replace("line_: 1", "angle_: 1").replace("line_ }", "angle_ }").replace("* line_", "* angle_")), ["angle"]).local)).toEqual({ angle: "angle_2" });
});

test("several properties go at once, neighbours or not, without edits that overlap", () => {
  const source = `const e = extrude({ sketch: s, distance: 10, thin: true, wall: "outside", direction: "two", distance2: 3 });\n`;
  const call = analyze(`import { extrude } from "@patchwork-cad/features";\nexport default function main() {\n  ${source}}\n`).calls[0]!;
  const text = `import { extrude } from "@patchwork-cad/features";\nexport default function main() {\n  ${source}}\n`;
  const cut = (keys: string[]) => applyToText(text, removeProps(call, keys)).split("\n")[2]!.trim();
  expect(cut(["thin", "wall"])).toBe(`const e = extrude({ sketch: s, distance: 10, direction: "two", distance2: 3 });`);
  expect(cut(["direction", "distance2"])).toBe(`const e = extrude({ sketch: s, distance: 10, thin: true, wall: "outside" });`);
  expect(cut(["distance", "wall", "distance2"])).toBe(`const e = extrude({ sketch: s, thin: true, direction: "two" });`);
  expect(cut(["sketch", "distance", "thin", "wall", "direction", "distance2"])).toBe(`const e = extrude({});`);
});
