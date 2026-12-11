/**
 * Seating (research/28, "Drawing and constraining"): a new constraint first moves one of its
 * objects to where it holds, as jamescarruthers/sketch does, then the solver corrects the rest, so
 * that a large correction doesn't take the cheapest path, e.g. a line made parallel turns about its
 * middle rather than shrinking. The second object moves, or the first where only it can. What moves
 * is written as positions, which the build solves from.
 */
import { curveAt, type Drawing, type DrawingConstraint, type Positions } from "@patchwork-cad/features/drawing";
import { nearestOn } from "./inference.ts";
import { isPlace, type P2 } from "./sketchGeometry.ts";

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: P2, b: P2): P2 => [a[0] + b[0], a[1] + b[1]];
const mul = (a: P2, k: number): P2 => [a[0] * k, a[1] * k];
const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const len = (a: P2) => Math.hypot(a[0], a[1]);
const unit = (a: P2): P2 => mul(a, 1 / (len(a) || 1));
const mid = (a: P2, b: P2): P2 => mul(add(a, b), 0.5);

export interface Seated {
  points: Record<string, P2>;
  radii: Record<string, number>;
}

/**
 * Where constraint `c` moves its objects to hold, from positions `at`; `movable` says which points
 * and circles may move, e.g. not fully constrained ones. Constraints it can't seat move nothing.
 */
export function seat(d: Drawing, at: Positions, c: DrawingConstraint, movable: (id: string) => boolean): Seated {
  const out: Seated = { points: {}, radii: {} };
  const pt = (id: string): P2 | undefined => (isPlace(out.points[id] ?? at.points[id]) ? ([...(out.points[id] ?? at.points[id])!] as P2) : undefined);
  const curve = (id: string) => d.curves[id];
  const pointsOf = (id: string): string[] => (Object.hasOwn(d.points, id) ? [id] : (curve(id)?.points ?? []));
  const free = (id: string) => pointsOf(id).every(movable) && (curve(id)?.kind !== "circle" || movable(id));
  const line = (id: string): [string, string] | undefined => (curve(id)?.kind === "line" ? (curve(id)!.points as [string, string]) : undefined);
  /** The object that moves: the second, else the first where only it can; undefined where neither can. */
  const pick = (a: string, b: string): [string, string] | undefined => (free(b) ? [a, b] : free(a) ? [b, a] : undefined);
  /** Turns line `id` about its middle to run along `dir`, whichever way is nearer how it runs. */
  const turn = (id: string, dir: P2) => {
    const [p, q] = line(id)!.map(pt) as [P2, P2];
    const m = mid(p, q);
    const half = len(sub(q, p)) / 2;
    const u = dot(dir, sub(q, p)) < 0 ? mul(unit(dir), -1) : unit(dir);
    out.points[line(id)![0]] = sub(m, mul(u, half));
    out.points[line(id)![1]] = add(m, mul(u, half));
  };
  const direction = (id: string): P2 => {
    const [p, q] = line(id)!.map(pt) as [P2, P2];
    return sub(q, p);
  };
  try {
    const [a, b, third] = c.refs as [string, string, string | undefined];
    switch (c.kind) {
      case "horizontal":
      case "vertical": {
        const [p, q] = line(a) ?? [a, b];
        if (!p || !q || !pt(p) || !pt(q)) break;
        const k = c.kind === "horizontal" ? 1 : 0;
        const [from, to] = movable(q) ? [p, q] : movable(p) ? [q, p] : [];
        if (!from || !to) break;
        const moved = pt(to)!;
        moved[k] = pt(from)![k];
        out.points[to] = moved;
        break;
      }
      case "parallel":
      case "perpendicular": {
        if (!line(a) || !line(b)) break;
        const which = pick(a, b);
        if (!which) break;
        const dir = direction(which[0]);
        turn(which[1], c.kind === "parallel" ? dir : [-dir[1], dir[0]]);
        break;
      }
      case "collinear": {
        if (!line(a) || !line(b)) break;
        const which = pick(a, b);
        if (!which) break;
        const [p] = line(which[0])!.map(pt) as [P2, P2];
        const u = unit(direction(which[0]));
        for (const id of line(which[1])!) out.points[id] = add(p, mul(u, dot(sub(pt(id)!, p), u)));
        break;
      }
      case "equal": {
        const which = pick(a, b);
        if (!which) break;
        const [from, to] = which;
        if (line(from) && line(to)) {
          const [p, q] = line(to)!.map(pt) as [P2, P2];
          const m = mid(p, q);
          const u = unit(sub(q, p));
          const half = len(direction(from)) / 2;
          out.points[line(to)![0]] = sub(m, mul(u, half));
          out.points[line(to)![1]] = add(m, mul(u, half));
          break;
        }
        const [gf, gt] = [curveAt(d, from, at), curveAt(d, to, at)];
        if (gf.kind === "line" || gt.kind === "line" || gf.kind === "curve" || gt.kind === "curve") break;
        if (gt.kind === "circle") out.radii[to] = gf.radius;
        else {
          const [center, start, end] = curve(to)!.points as [string, string, string];
          for (const id of [start, end]) out.points[id] = add(pt(center)!, mul(unit(sub(pt(id)!, pt(center)!)), gf.radius));
        }
        break;
      }
      case "midpoint": {
        const [p, l] = Object.hasOwn(d.points, a) ? [a, b] : [b, a];
        if (!line(l)) break;
        const [s, e] = line(l)!;
        const m = mid(pt(s)!, pt(e)!);
        if (movable(p)) out.points[p] = m;
        else if (movable(s) && movable(e)) {
          const shift = sub(pt(p)!, m);
          out.points[s] = add(pt(s)!, shift);
          out.points[e] = add(pt(e)!, shift);
        }
        break;
      }
      case "on": {
        const [p, l] = Object.hasOwn(d.points, a) ? [a, b] : [b, a];
        if (!movable(p) || !curve(l)) break;
        const g = curveAt(d, l, at);
        if (g.kind === "curve") {
          // A projected ellipse or spline: to its nearest point, as drawn (a polyline close to it), which the solver then puts on it exactly.
          const near = nearestOn(d, l, at, pt(p)!);
          if (near) out.points[p] = near.at;
          break;
        }
        if (g.kind === "line") {
          const u = unit(sub(g.to as P2, g.from as P2));
          out.points[p] = add(g.from as P2, mul(u, dot(sub(pt(p)!, g.from as P2), u)));
        } else out.points[p] = add(g.center as P2, mul(unit(sub(pt(p)!, g.center as P2)), g.radius));
        break;
      }
      case "symmetric": {
        if (!third || !line(third)) break;
        const [s, e] = line(third)!.map(pt) as [P2, P2];
        const u = unit(sub(e, s));
        const mirror = (p: P2): P2 => {
          const foot = add(s, mul(u, dot(sub(p, s), u)));
          return sub(mul(foot, 2), p);
        };
        if (movable(b)) out.points[b] = mirror(pt(a)!);
        else if (movable(a)) out.points[a] = mirror(pt(b)!);
        break;
      }
      case "tangent":
        seatTangent(d, at, a, b, movable, pt, out);
        break;
      default:
        break;
    }
  } catch {
    return { points: {}, radii: {} };
  }
  // Only places: a degenerate drawing seats nothing.
  for (const [id, p] of Object.entries(out.points)) if (!isPlace(p)) delete out.points[id];
  for (const [id, r] of Object.entries(out.radii)) if (!Number.isFinite(r) || r <= 0) delete out.radii[id];
  return out;
}

/** Tangency: a circle moved against a line or another circle; a line turned about the point it shares with an arc. */
function seatTangent(d: Drawing, at: Positions, a: string, b: string, movable: (id: string) => boolean, pt: (id: string) => P2 | undefined, out: Seated): void {
  const [ca, cb] = [d.curves[a], d.curves[b]];
  if (!ca || !cb) return;
  const shared = ca.points.find((p) => cb.points.includes(p) && (ca.kind !== "line" ? ca.points.indexOf(p) > 0 : true) && (cb.kind !== "line" ? cb.points.indexOf(p) > 0 : true));
  const lineId = ca.kind === "line" ? a : cb.kind === "line" ? b : undefined;
  const roundId = lineId === a ? b : lineId === b ? a : undefined;
  if (lineId && roundId) {
    const l = d.curves[lineId]!.points as [string, string];
    const round = d.curves[roundId]!;
    if (round.kind === "line") return;
    const center = round.points[0];
    if (shared) {
      // The line turns about the shared end to run square to the radius there.
      const other = l[0] === shared ? l[1] : l[0];
      if (!movable(other)) return;
      const r = sub(pt(shared)!, pt(center)!);
      const v = sub(pt(other)!, pt(shared)!);
      const t = unit([-r[1], r[0]]);
      out.points[other] = add(pt(shared)!, mul(t, Math.sign(dot(v, t)) * len(v) || len(v)));
      return;
    }
    // The circle's centre moves across the line to its radius from it, on the side it is on.
    const g = curveAt(d, roundId, at);
    if (g.kind === "line" || g.kind === "curve" || !movable(center)) return;
    const [p, q] = l.map(pt) as [P2, P2];
    const u = unit(sub(q, p));
    const foot = add(p, mul(u, dot(sub(pt(center)!, p), u)));
    const n = sub(pt(center)!, foot);
    out.points[center] = add(foot, mul(len(n) > 1e-12 ? unit(n) : [-u[1], u[0]], g.radius));
    return;
  }
  if (shared || ca.kind === "line" || cb.kind === "line") return;
  // Two circles or arcs: the second's centre moves along the line of centres to touch, outside or inside, whichever is nearer.
  const [ga, gb] = [curveAt(d, a, at), curveAt(d, b, at)];
  if (ga.kind === "line" || gb.kind === "line" || ga.kind === "curve" || gb.kind === "curve") return;
  const [from, to, gto, gfrom] = movable(cb.points[0]) ? [ca, cb, gb, ga] : movable(ca.points[0]) ? [cb, ca, ga, gb] : [];
  if (!from || !to || !gto || !gfrom) return;
  const v = sub(pt(to.points[0])!, pt(from.points[0])!);
  const now = len(v);
  const outside = gfrom.radius + gto.radius;
  const inside = Math.abs(gfrom.radius - gto.radius);
  const target = Math.abs(now - outside) <= Math.abs(now - inside) ? outside : inside;
  out.points[to.points[0]] = add(pt(from.points[0])!, mul(now > 1e-12 ? unit(v) : [1, 0], target));
}
