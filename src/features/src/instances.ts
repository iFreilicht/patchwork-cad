/**
 * Patterns of features (research/26, "Copies"): features repeated at other places, each instance run
 * again on the body with its placement moved, as Fusion's pattern of features and SolidWorks' sketch
 * driven pattern repeat them. A feature placed by a sketch, a plane, an axis or a point moves with its
 * placement; a fillet or chamfer goes along with the features whose edges it rounds. An instance's
 * faces are named through the pattern and its number, as a pattern's copies are: `pattern1.copy2.pin.end`.
 */
import { add, cross, dot, sub, type Vec } from "./geom.ts";
import { mapName, type Name } from "./names.ts";
import { renameTopo } from "./topo.ts";
import { Body, callOf, FeatureError, isDatum, madeFrom, rerun, Sketch, type Frame } from "./feature.ts";
import { transformDir, transformPoint, type Matrix } from "./motion.ts";
import { Ref, resolve } from "./refs.ts";
import { frameOnFace, XY } from "./datums.ts";
import { schemas, type ParamSpec } from "./schema.ts";

/** The features whose instances move with their placement, and fillets and chamfers, which go along with them. */
const PATTERNABLE = new Set(["extrude", "revolve", "sweep", "loft", "emboss", "rib", "hole", "thread", "box", "cylinder", "sphere", "torus", "fillet", "chamfer"]);
/** The features that only round or bevel edges of others: each of their references has to name a face of one that is repeated. */
const ALONG = new Set(["fillet", "chamfer"]);

const isFrameLike = (v: unknown): v is Frame => typeof v === "object" && v !== null && "normal" in v && "xDir" in v && !("broken" in v);
const isAxisLike = (v: unknown): v is { origin: Vec; dir: Vec } => typeof v === "object" && v !== null && "origin" in v && "dir" in v && !("broken" in v);

/** A sketch moved by `m`: its plane moved, its profile as it was, its name too, which its regions are named by. */
const movedSketch = (s: Sketch, m: Matrix): Sketch => new Sketch(s.name, { origin: transformPoint(m, s.frame.origin), normal: transformDir(m, s.frame.normal), xDir: transformDir(m, s.frame.xDir) }, s.profile, s.broken);

/** Whether a name is of a face that a feature in `features` made, as written, not through a copy. */
function namesAny(n: Name, features: ReadonlySet<string>): boolean {
  let found = false;
  mapName(
    n,
    (r) => {
      if (!r.via?.length && features.has(r.feature)) found = true;
      return undefined;
    },
    (op) => op,
  );
  return found;
}

/**
 * Repeats `features`, the results of features in `body`'s history, one after another, at the places
 * `places` moves them to, each instance on the body as the ones before it left it: a feature pattern.
 * `name` is the pattern's, which names the instances' faces, `name.copy2.pin.end` for the first
 * place, the features themselves being the first instance, or by `labels`, e.g. an instance pattern's point ids.
 */
export function patternFeatures(body: Body, features: readonly unknown[], places: readonly Matrix[], name: string, labels = places.map((_, k) => `copy${k + 2}`)): Body {
  if (!Array.isArray(features) || !features.length) throw new FeatureError("features: select the features to repeat");
  const calls = features.map((f, i) => {
    const call = callOf(f);
    if (!call || !(f instanceof Body)) throw new FeatureError(`features[${i}]: expected a feature's body, e.g. an extrusion's`);
    if (!PATTERNABLE.has(call.definition.type)) throw new FeatureError(`features[${i}]: ${call.name}, a ${call.definition.type}, has no place of its own to repeat it at`);
    return { ...call, result: f };
  });
  const names = new Set(calls.map((c) => c.name));
  // The features are in the body's history: each instance repeats them on the body as it is now, e.g. a cut
  // made before a chamfer elsewhere. The body may also be a later version of what they made.
  const last = calls.at(-1)!.result;
  if (!madeFrom(body, last)) throw new FeatureError(`body: ${body.name} isn't made from ${calls.at(-1)!.name}: a pattern repeats features in its body's history`);
  const results = new Set<unknown>(calls.map((c) => c.result));
  const first = calls[0]!;
  const firstInputs = (first.definition.inputs?.(first.params) ?? []).filter((b) => b instanceof Body && !results.has(b));
  if (!firstInputs.length) throw new FeatureError(`features[0]: ${first.name} makes a body of its own; pattern its body instead`);
  // A fillet or chamfer repeats along with what it rounds: each of its edges has to be one of a repeated feature's.
  for (const c of calls) {
    if (!ALONG.has(c.definition.type)) continue;
    const refs = (c.params["edges"] as unknown[] | undefined) ?? [];
    const alone = refs.find((r) => r instanceof Ref && !r.names.some((n) => namesAny(n, names)));
    if (alone) throw new FeatureError(`features: ${c.name}'s edge ${String(alone)} touches none of the repeated features, so every instance would round it again`);
  }
  let current = body;
  places.forEach((m, k) => {
    const copy = labels[k]!;
    const via = [name, copy];
    const instanced = new Map<unknown, Body>();
    const renameRef = (r: Ref) => new Ref(r.kind, r.names.map((n) => mapName(n, (x) => (!x.via?.length && names.has(x.feature) ? { feature: x.feature, via } : undefined), (op) => (names.has(op) ? name : op))), r.near);
    for (const c of calls) {
      const internal = `${name}.${copy}.${c.name}`;
      const params = movedParams(c.definition.type, c.params, m, { body: (b) => instanced.get(b) ?? current, ref: renameRef });
      let made: unknown;
      try {
        made = rerun(c.definition, params, internal);
      } catch (error) {
        throw new FeatureError(`${copy}: ${c.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!(made instanceof Body)) throw new FeatureError(`${copy}: ${c.name} made no body`);
      // Its faces are named as the feature's, through the pattern and the instance's number; what it split, by the pattern.
      const topo = renameTopo(made.topo, (n) => mapName(n, (x) => (x.feature === internal && !x.via?.length ? { feature: c.name, via } : undefined), (op) => (op === internal ? name : op)));
      const instance = new Body(internal, topo);
      instanced.set(c.result, instance);
      current = instance;
    }
  });
  return new Body(name, current.topo);
}

/**
 * A feature's parameters moved by `m`, by their kinds: its sketches, planes, axes and points moved,
 * its references to the repeated features' faces put through the instance (`ref`), and its bodies
 * the instance's (`body`). A point on a face of a body that isn't moved, e.g. a hole's centre on a
 * plate, moves along the face, which has to take it.
 */
function movedParams(type: string, params: Record<string, unknown>, m: Matrix, map: { body: (b: Body) => Body; ref: (r: Ref) => Ref }): Record<string, unknown> {
  const specs = (schemas as Record<string, { params: Record<string, ParamSpec> }>)[type]!.params;
  const out: Record<string, unknown> = { ...params };
  const refs = (v: unknown) => (Array.isArray(v) ? v.map((r) => (r instanceof Ref ? map.ref(r) : r)) : v instanceof Ref ? map.ref(v) : v);
  const movedPlane = (v: unknown) => (isFrameLike(v) ? { ...(isDatum(v) ? { kind: "plane" } : {}), origin: transformPoint(m, v.origin), normal: transformDir(m, v.normal), xDir: transformDir(m, v.xDir) } : refs(v));
  for (const [key, spec] of Object.entries(specs)) {
    // A plane or point left out is the origin's, which moves too.
    const v = params[key] ?? (spec.kind === "plane" && spec.optional ? XY : spec.kind === "vector" ? spec.default : undefined);
    if (v === undefined) continue;
    switch (spec.kind) {
      case "sketch":
        out[key] = v instanceof Sketch ? movedSketch(v, m) : v;
        break;
      case "sketches":
        out[key] = Array.isArray(v) ? v.map((s) => (s instanceof Sketch ? movedSketch(s, m) : s)) : v;
        break;
      case "path":
        out[key] = typeof v === "object" && v !== null && "sketch" in v && (v as { sketch: unknown }).sketch instanceof Sketch ? Object.freeze({ ...(v as object), sketch: movedSketch((v as { sketch: Sketch }).sketch, m) }) : refs(v);
        break;
      case "body":
        out[key] = v instanceof Body ? map.body(v) : v;
        break;
      case "bodies":
        out[key] = Array.isArray(v) ? v.map((b) => (b instanceof Body ? map.body(b) : b)) : v;
        break;
      case "faces":
      case "edges":
      case "connector":
        out[key] = refs(v);
        break;
      case "plane":
        out[key] = movedPlane(v);
        break;
      case "axis":
        out[key] = isAxisLike(v)
          ? { origin: transformPoint(m, v.origin), dir: transformDir(m, v.dir) }
          : typeof v === "object" && v !== null && "sketch" in v && "line" in v && (v as { sketch: unknown }).sketch instanceof Sketch
            ? Object.freeze({ ...(v as object), sketch: movedSketch((v as { sketch: Sketch }).sketch, m) })
            : refs(v);
        break;
      case "vector":
        out[key] = Array.isArray(v) && v.length === 3 ? transformPoint(m, v as unknown as Vec) : v;
        break;
    }
  }
  // A point in the frame of a face the feature lies on, e.g. a hole's centre: where it was on the face, moved, in the frame of the face it lies on now.
  const onParam = Object.entries(specs).find(([, s]) => s.kind === "plane" || (s.kind === "faces" && !s.multi))?.[0];
  const bodyParam = onParam ? Object.entries(specs).find(([, s]) => s.kind === "body" && s.from === onParam)?.[0] : undefined;
  for (const [key, spec] of Object.entries(specs)) {
    if (spec.kind !== "point" || !onParam || !bodyParam) continue;
    const on = params[onParam];
    // On a plane that moved, e.g. a box's origin plane, the point moves with it.
    if (!(on instanceof Ref)) continue;
    const frameOf = (b: unknown, r: unknown, what: string) => {
      const found = b instanceof Body && r instanceof Ref ? resolve(b.topo, r, true) : undefined;
      if (!found || !("ok" in found) || !found.ok.length) throw new FeatureError(`${onParam}: ${String(r)} isn't on ${what}`);
      return frameOnFace(found.ok[0]!);
    };
    const was = frameOf(params[bodyParam], on, "its body");
    const now = frameOf(out[bodyParam], out[onParam], "the body the instance goes on");
    const [cx, cy] = (params[key] ?? spec.default) as [number, number];
    const at = transformPoint(m, add(was.origin, add(scaleVec(was.xDir, cx), scaleVec(cross(was.normal, was.xDir), cy))));
    const off = sub(at, now.origin);
    if (Math.abs(dot(off, now.normal)) > 1e-6) throw new FeatureError(`${key}: the instance would leave the face its ${key} lies on; move it within the face's plane`);
    out[key] = [dot(off, now.xDir), dot(off, cross(now.normal, now.xDir))];
  }
  return out;
}

const scaleVec = (v: Vec, s: number): Vec => [v[0] * s, v[1] * s, v[2] * s];
