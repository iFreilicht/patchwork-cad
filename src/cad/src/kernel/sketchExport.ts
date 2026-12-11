import type { Sketch } from "@patchwork-cad/features";
import { arcAt, ellipseOf, endOf, onEllipseAxes, pathsOf, sampleCurve, samplePath, sketchPoints, type Curve, type Path, type Point } from "@patchwork-cad/features/runtime";

const TURN = 2 * Math.PI;
const isFull = (sweep: number) => Math.abs(sweep) >= TURN - 1e-9;
const ccw = (c: Extract<Curve, { kind: "arc" }>) => (c.to - c.from) * (c.u[0] * c.v[1] - c.u[1] * c.v[0]) > 0;
const apart = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-9;

const svgPoint = ([x, y]: Point) => `${x} ${-y}`;
const STROKE = 0.2;
const POINT_RADIUS = 0.25;

function svgPath(path: Path): string {
  const commands = [`M ${svgPoint(path.start)}`];
  let at = path.start;
  for (const { curve: c } of path.segments) {
    if (c.kind === "arc") {
      const { a, b, angle } = ellipseOf(c);
      const sweep = c.to - c.from;
      if (a > 0 && b > 0 && sweep !== 0) {
        const arc = (end: Point, large: boolean) => `A ${a} ${b} ${(-angle * 180) / Math.PI} ${Number(large)} ${Number(!ccw(c))} ${svgPoint(end)}`;
        if (isFull(sweep)) commands.push(arc(arcAt(c, c.from + sweep / 2), false), arc(endOf(c), false));
        else commands.push(arc(endOf(c), Math.abs(sweep) > Math.PI));
      } else commands.push(`L ${svgPoint(endOf(c))}`);
    } else if (c.kind === "bezier" && (c.controls.length === 1 || c.controls.length === 2)) {
      commands.push(`${c.controls.length === 1 ? "Q" : "C"} ${[...c.controls, c.to].map(svgPoint).join(" ")}`);
    } else {
      // SVG has no general B-spline or higher-degree Bézier command.
      for (const point of sampleCurve(at, c, 0.005)) commands.push(`L ${svgPoint(point)}`);
    }
    at = endOf(c);
  }
  if (path.closed) commands.push("Z");
  return `<path d="${commands.join(" ")}"/>`;
}

function svg(paths: Path[], points: Point[]): string {
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  const include = ([x, y]: Point, pad: number) => {
    left = Math.min(left, x - pad);
    bottom = Math.min(bottom, y - pad);
    right = Math.max(right, x + pad);
    top = Math.max(top, y + pad);
  };
  for (const path of paths) {
    for (const point of samplePath(path, 0.005)) include(point, STROKE);
    // Bounding boxes of the actual SVG arcs, including extrema between sample points.
    for (const { curve: c } of path.segments) {
      if (c.kind === "bezier") for (const point of c.controls) include(point, STROKE);
      if (c.kind !== "arc") continue;
      const sweep = c.to - c.from;
      for (const axis of [0, 1] as const) {
        const extremum = Math.atan2(c.v[axis], c.u[axis]);
        for (const t of [extremum, extremum + Math.PI]) {
          const distance = ((Math.sign(sweep) * (t - c.from)) % TURN + TURN) % TURN;
          if (distance <= Math.abs(sweep)) include(arcAt(c, t), STROKE);
        }
      }
    }
  }
  for (const point of points) include(point, POINT_RADIUS + STROKE);
  const width = right - left;
  const height = top - bottom;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="${left} ${-top} ${width} ${height}">`,
    `<g fill="none" stroke="black" stroke-width="${STROKE}" stroke-linejoin="round">`,
    ...paths.map(svgPath),
    ...points.map(([x, y]) => `<circle cx="${x}" cy="${-y}" r="${POINT_RADIUS}" fill="black" stroke="none"/>`),
    "</g>",
    "</svg>",
  ].join("\n");
}

type Group = [code: number, value: string | number];
const xyz = (code: number, [x, y]: Point): Group[] => [[code, x], [code + 10, y], [code + 20, 0]];

function dxf(paths: Path[], points: Point[]): string {
  const groups: Group[] = [[0, "SECTION"], [2, "HEADER"], [9, "$ACADVER"], [1, "AC1015"], [9, "$INSUNITS"], [70, 4], [9, "$MEASUREMENT"], [70, 1], [0, "ENDSEC"], [0, "SECTION"], [2, "ENTITIES"]];
  let handle = 256;
  const entity = (type: string, subclass: string, ...data: Group[]) => {
    groups.push([0, type], [5, (handle++).toString(16).toUpperCase()], [100, "AcDbEntity"], [8, "0"], [100, subclass], ...data);
  };
  const line = (from: Point, to: Point) => {
    if (apart(from, to)) entity("LINE", "AcDbLine", ...xyz(10, from), ...xyz(11, to));
  };
  const spline = (poles: Point[], degree: number, knots: number[], weights?: number[]) => {
    entity("SPLINE", "AcDbSpline", [210, 0], [220, 0], [230, 1], [70, weights ? 12 : 8], [71, degree], [72, knots.length], [73, poles.length], [74, 0],
      ...knots.map((k): Group => [40, k]), ...(weights ?? []).map((w): Group => [41, w]), ...poles.flatMap((p) => xyz(10, p)));
  };
  for (const path of paths) {
    if (path.segments.length > 1 && path.segments.every(({ curve }) => curve.kind === "line")) {
      const vertices = [path.start, ...path.segments.map(({ curve }) => endOf(curve))];
      if (path.closed && !apart(vertices[0]!, vertices.at(-1)!)) vertices.pop();
      entity("LWPOLYLINE", "AcDbPolyline", [90, vertices.length], [70, Number(path.closed)], ...vertices.flatMap(([x, y]): Group[] => [[10, x], [20, y]]));
      continue;
    }
    let at = path.start;
    for (const { curve: c } of path.segments) {
      const end = endOf(c);
      if (c.kind === "line" || (c.kind === "bezier" && c.controls.length === 0)) line(at, end);
      else if (c.kind === "spline") {
        spline(c.poles, c.degree, c.knots.flatMap((k, i) => Array<number>(c.multiplicities[i]!).fill(k)), c.weights);
      } else if (c.kind === "bezier") {
        const knots = Array<number>(c.controls.length + 2).fill(0);
        spline([at, ...c.controls, end], c.controls.length + 1, [...knots, ...knots.map(() => 1)]);
      } else {
        const { center, a, b, angle } = ellipseOf(c);
        const sweep = Math.abs(c.to - c.from);
        if (b <= a * 1e-12 || sweep === 0) {
          for (const p of sampleCurve(at, c, 0.005)) {
            line(at, p);
            at = p;
          }
        } else {
          // DXF arcs run counterclockwise in the sketch plane.
          const start = ccw(c) ? arcAt(c, c.from) : end;
          const [x, y] = onEllipseAxes({ center, a, b, angle }, start);
          const t = (Math.atan2(y / b, x / a) + TURN) % TURN;
          if (a - b <= a * 1e-12) {
            if (isFull(sweep)) entity("CIRCLE", "AcDbCircle", ...xyz(10, center), [40, a]);
            else {
              const degrees = ((t + angle + TURN) % TURN) * 180 / Math.PI;
              entity("ARC", "AcDbCircle", ...xyz(10, center), [40, a], [100, "AcDbArc"], [50, degrees], [51, (degrees + sweep * 180 / Math.PI) % 360]);
            }
          } else {
            entity("ELLIPSE", "AcDbEllipse", ...xyz(10, center), ...xyz(11, [a * Math.cos(angle), a * Math.sin(angle)]), [40, b / a],
              [41, isFull(sweep) ? 0 : t], [42, isFull(sweep) ? TURN : (t + sweep) % TURN]);
          }
        }
      }
      at = end;
    }
    if (path.closed) line(at, path.start);
  }
  for (const p of points) entity("POINT", "AcDbPoint", ...xyz(10, p));
  groups.push([0, "ENDSEC"], [0, "EOF"]);
  return groups.map(([code, value]) => `${code}\n${value}\n`).join("");
}

/** Export the built profile in the sketch's own XY coordinates, in millimetres. */
export function exportSketch(sketch: Sketch, format: "svg" | "dxf"): Blob {
  if (sketch.broken) throw new Error(sketch.broken);
  const paths = pathsOf(sketch.profile).paths.filter((path) => path.segments.length > 0);
  const points = Object.values(sketchPoints(sketch.profile));
  if (!paths.length && !points.length) throw new Error("The sketch has no geometry.");
  return format === "svg" ? new Blob([svg(paths, points)], { type: "image/svg+xml" }) : new Blob([dxf(paths, points)], { type: "application/dxf" });
}
