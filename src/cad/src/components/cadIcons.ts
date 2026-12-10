/**
 * The editor's icons for features and for what the toolbar inserts: SolidCraft's and those drawn in
 * their style (`src/cad/icons/README.md`), named by their file names. Their colours are SolidCraft's
 * roles, which CSS variables give, so that they follow the theme (`styles.css`, `.cad-icon`).
 */
const FILES = import.meta.glob<string>("../assets/icons/*/*.svg", { query: "?raw", import: "default", eager: true });

/** Each icon's SVG, by its name. */
export const ICONS: ReadonlyMap<string, string> = new Map(Object.entries(FILES).map(([path, svg]) => [path.slice(path.lastIndexOf("/") + 1, -".svg".length), svg]));

/** The roles of SolidCraft's source colours (its `palette.toml`): outlines, passive faces, active faces and strokes, guides. */
const ROLES: Record<string, string> = {
  "#34465b": "ink",
  "#e2e8ef": "p1",
  "#b8c3cf": "p2",
  "#8e9faf": "p3",
  "#b9ddf8": "a1",
  "#328bd3": "a2",
  "#236ead": "a3",
  "#6f879c": "guide",
};

/** SolidCraft's gap role: it erases what was drawn before it, e.g. round an arrow over a face. */
const GAP = "#ffffff";

/** The accent an icon takes where it isn't SolidCraft's blue (`styles.css`, `.cad-icon`): Sketch's green, the sketch's constraints' red, construction's orange, as SolidCraft's `icon-accents` have them. */
export type Accent = "sketch" | "constraint" | "construction";

/** The accent of each icon that has one, by name: the sketch mode's tools (`sketchTools.ts`) and the sketch and SVG features. */
export const ACCENTS: ReadonlyMap<string, Accent> = new Map<string, Accent>([
  ...["sketch", "svg", "line", "rect", "rect_center", "circle", "arc3", "arc_center", "arc_tangent", "point", "project", "dimension", "trim", "extend", "sketch_fillet", "offset", "sketch_mirror", "finish"].map((name): [string, Accent] => [name, "sketch"]),
  ...["c_coincident", "c_hv", "c_parallel", "c_perpendicular", "c_tangent", "c_equal", "c_midpoint", "c_concentric", "c_collinear", "c_symmetry", "c_fix"].map((name): [string, Accent] => [name, "constraint"]),
  ["construction", "construction"],
]);

/** Where a mask's id goes; each drawn icon gets its own. */
const ID = "\u0000";

const paint = /(fill|stroke)="([^"]*)"/g;

/**
 * An icon's content with its colours as CSS variables and its gaps as masks over what was drawn
 * before them. Throws for what it can't draw: anything but paths and circles, or a colour that
 * isn't a role.
 */
export function themed(svg: string): string {
  const body = /<svg\b[^>]*>([\s\S]*)<\/svg>/.exec(svg)?.[1]?.replace(/<title>[\s\S]*?<\/title>/, "");
  if (body === undefined) throw new Error("not an SVG");
  const elements = body.match(/<(?:path|circle)\b[^>]*\/>/g) ?? [];
  const rest = elements.reduce((text, e) => text.replace(e, ""), body).trim();
  if (rest) throw new Error(`can't draw ${rest.slice(0, 40)}`);
  let drawn = "";
  let masks = 0;
  for (const element of elements) {
    const own = element.replace(paint, (_, attribute: string, value: string) => {
      if (value === "none" || value === "currentColor") return `${attribute}="${value}"`;
      if (value === GAP) return `${attribute}="none"`;
      const role = ROLES[value.toLowerCase()];
      if (!role) throw new Error(`no role for ${value}`);
      return `${attribute}="var(--cad-icon-${role})"`;
    });
    if (!element.includes(GAP)) {
      drawn += own;
      continue;
    }
    // The gap paints black in a mask of everything so far, the element's other paints included; they are drawn under it.
    const gap = element.replace(paint, (_, attribute: string, value: string) => `${attribute}="${value === GAP ? "black" : "none"}"`);
    const id = `${ID}-${masks++}`;
    drawn = `<mask id="${id}" maskUnits="userSpaceOnUse" x="-8" y="-8" width="80" height="80"><rect x="-8" y="-8" width="80" height="80" fill="white"/>${gap}</mask><g mask="url(#${id})">${drawn}${own}</g>`;
  }
  return drawn;
}

const cache = new Map<string, string>();
let count = 0;

/** The content of icon `name`, with ids of its own; empty for an icon there isn't. */
export function iconContent(name: string): string {
  let svg = cache.get(name);
  if (svg === undefined) {
    const file = ICONS.get(name);
    svg = file === undefined ? "" : themed(file);
    cache.set(name, svg);
  }
  return svg.includes(ID) ? svg.replaceAll(ID, `cad-icon-${++count}`) : svg;
}
