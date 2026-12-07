/**
 * A constrained sketch as the library might take it (research/28): points by id, curves on them by id,
 * constraints on those; solved by PlaneGCS (@salusoft89/planegcs) from the points as written, which
 * are the starting guess.
 */
import { Algorithm, DebugMode, GcsWrapper, init_planegcs_module, SolveStatus, type SketchPrimitive } from "@salusoft89/planegcs";

export type P = [number, number];

export interface Sketch {
  points: Record<string, P>;
  /** Points the solver doesn't move, e.g. the origin or a projected edge's ends. */
  fixed?: string[];
  lines?: Record<string, [string, string]>;
  /** Counterclockwise from `from` to `to` about `center`. */
  arcs?: Record<string, { center: string; from: string; to: string }>;
  circles?: Record<string, { center: string; radius: number }>;
  constraints: C[];
}

export type C =
  | { kind: "horizontal" | "vertical"; line: string }
  | { kind: "coincident"; a: string; b: string }
  | { kind: "distance"; a: string; b: string; value: number }
  /** Signed: b's x minus a's x, or y. */
  | { kind: "dx" | "dy"; a: string; b: string; value: number }
  | { kind: "parallel" | "perpendicular" | "equal"; a: string; b: string }
  /** Directed angle from line a to line b, radians. */
  | { kind: "angle"; a: string; b: string; value: number }
  /** Tangent anywhere: the distance from the arc's centre to the line is its radius. */
  | { kind: "tangent"; line: string; arc: string }
  /** Tangent at a point on both curves, running the same way there (angle 0) or opposite ways (π), as FreeCAD's endpoint tangency. */
  | { kind: "tangentAt"; a: string; b: string; point: string; opposite?: boolean }
  | { kind: "onCircle"; point: string; circle: string }
  | { kind: "tangentArcs"; a: string; b: string }
  | { kind: "radius"; arc: string; value: number }
  | { kind: "diameter"; circle: string; value: number }
  | { kind: "onLine"; point: string; line: string }
  | { kind: "symmetric"; a: string; b: string; line: string };

export interface Solved {
  status: "ok" | "failed" | "invalid";
  points: Record<string, P>;
  dof: number;
  conflicting: string[];
  redundant: string[];
  partiallyRedundant: string[];
  ms: number;
}

let wrapper: GcsWrapper | undefined;
export let loadMs = 0;

export async function gcs(): Promise<GcsWrapper> {
  if (!wrapper) {
    const t = performance.now();
    const mod = await init_planegcs_module();
    wrapper = new GcsWrapper(new mod.GcsSystem(), mod);
    wrapper.debug_mode = DebugMode.NoDebug;
    loadMs = performance.now() - t;
  }
  return wrapper;
}

const angleOf = (c: P, p: P) => Math.atan2(p[1] - c[1], p[0] - c[0]);

/** The solver's primitives: points first, then curves on them, then constraints, ids `#0`, `#1`, … by index. */
export function primitives(s: Sketch, extra: SketchPrimitive[] = []): SketchPrimitive[] {
  const out: SketchPrimitive[] = [];
  const fixed = new Set(s.fixed ?? []);
  for (const [id, [x, y]] of Object.entries(s.points)) out.push({ id, type: "point", x, y, fixed: fixed.has(id) });
  for (const [id, [a, b]] of Object.entries(s.lines ?? {})) out.push({ id, type: "line", p1_id: a, p2_id: b });
  for (const [id, a] of Object.entries(s.arcs ?? {})) {
    const c = s.points[a.center]!;
    const f = s.points[a.from]!;
    const t = s.points[a.to]!;
    let end = angleOf(c, t);
    const start = angleOf(c, f);
    while (end <= start) end += 2 * Math.PI;
    out.push({ id, type: "arc", c_id: a.center, start_id: a.from, end_id: a.to, radius: Math.hypot(f[0] - c[0], f[1] - c[1]), start_angle: start, end_angle: end });
    out.push({ id: `${id}#rules`, type: "arc_rules", a_id: id });
  }
  for (const [id, c] of Object.entries(s.circles ?? {})) out.push({ id, type: "circle", c_id: c.center, radius: c.radius });
  s.constraints.forEach((c, i) => {
    const id = `#${i}`;
    switch (c.kind) {
      case "horizontal":
        return out.push({ id, type: "horizontal_l", l_id: c.line });
      case "vertical":
        return out.push({ id, type: "vertical_l", l_id: c.line });
      case "coincident":
        return out.push({ id, type: "p2p_coincident", p1_id: c.a, p2_id: c.b });
      case "distance":
        return out.push({ id, type: "p2p_distance", p1_id: c.a, p2_id: c.b, distance: c.value });
      case "dx":
      case "dy": {
        const prop = c.kind === "dx" ? "x" : "y";
        return out.push({ id, type: "difference", param1: { o_id: c.a, prop }, param2: { o_id: c.b, prop }, difference: c.value });
      }
      case "parallel":
        return out.push({ id, type: "parallel", l1_id: c.a, l2_id: c.b });
      case "perpendicular":
        return out.push({ id, type: "perpendicular_ll", l1_id: c.a, l2_id: c.b });
      case "equal":
        return out.push({ id, type: "equal_length", l1_id: c.a, l2_id: c.b });
      case "angle":
        return out.push({ id, type: "l2l_angle_ll", l1_id: c.a, l2_id: c.b, angle: c.value });
      case "tangent":
        return out.push({ id, type: "tangent_la", l_id: c.line, a_id: c.arc });
      case "tangentAt":
        return out.push({ id, type: "angle_via_point", crv1_id: c.a, crv2_id: c.b, p_id: c.point, angle: c.opposite ? Math.PI : 0 });
      case "onCircle":
        return out.push({ id, type: "point_on_circle", p_id: c.point, c_id: c.circle });
      case "tangentArcs":
        return out.push({ id, type: "tangent_aa", a1_id: c.a, a2_id: c.b });
      case "radius":
        return out.push({ id, type: "arc_radius", a_id: c.arc, radius: c.value });
      case "diameter":
        return out.push({ id, type: "circle_diameter", c_id: c.circle, diameter: c.value });
      case "onLine":
        return out.push({ id, type: "point_on_line_pl", p_id: c.point, l_id: c.line });
      case "symmetric":
        return out.push({ id, type: "p2p_symmetric_ppl", p1_id: c.a, p2_id: c.b, l_id: c.line });
    }
  });
  return [...out, ...extra];
}

/** Solves `s` from its points as written. `extra` adds primitives, e.g. temporary constraints of a drag. */
export async function solve(s: Sketch, extra: SketchPrimitive[] = [], algorithm: Algorithm = Algorithm.DogLeg): Promise<Solved> {
  const w = await gcs();
  const t = performance.now();
  w.clear_data();
  w.push_primitives_and_params(primitives(s, extra));
  const status = w.solve(algorithm);
  w.apply_solution();
  const ms = performance.now() - t;
  const points: Record<string, P> = {};
  for (const p of w.sketch_index.get_primitives()) if (p.type === "point") points[p.id] = [p.x, p.y];
  return {
    status: status === SolveStatus.Success || status === SolveStatus.Converged ? "ok" : status === SolveStatus.Failed ? "failed" : "invalid",
    points,
    dof: w.gcs.dof(),
    conflicting: w.get_gcs_conflicting_constraints(),
    redundant: w.get_gcs_redundant_constraints(),
    partiallyRedundant: w.get_gcs_partially_redundant_constraints(),
    ms,
  };
}

/** `s` with its points moved to `points`: what the editor writes back after an edit. */
export const withPoints = (s: Sketch, points: Record<string, P>): Sketch => ({ ...s, points: { ...s.points, ...points } });

/** `s` with dimension values replaced, by constraint index. */
export const withValues = (s: Sketch, values: Record<number, number>): Sketch => ({
  ...s,
  constraints: s.constraints.map((c, i) => (i in values && "value" in c ? { ...c, value: values[i]! } : c)),
});
