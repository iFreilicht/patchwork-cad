/**
 * Text of its own in a sketch (research/21, "Text"): `text("Label", { size: 8 })`, a profile of its
 * glyphs' outlines, in the fonts that `svg()` draws an SVG's texts in, laid out as an SVG `<text>`
 * is, since it is one: what `svg()` draws, says and names, a text does too.
 */
import type { Profile } from "./feature.ts";
import { svg } from "./svg.ts";

export interface TextProfileOptions {
  /** The font size in model units: an em, about the height of a line. 10 by default. */
  size?: number;
  /** A font family, or a CSS list of them, e.g. `"Liberation Mono"`; Liberation Sans by default. */
  font?: string;
  bold?: boolean;
  italic?: boolean;
  /** How lines are aligned with one another. */
  align?: "start" | "middle" | "end";
  /** Where the middle of the drawn text lies on the sketch. */
  center?: [number, number];
  /** Extra space between letters, in model units. */
  spacing?: number;
  /** The distance between lines' baselines, in sizes; 1.2 by default. */
  lineHeight?: number;
  /** Fonts by family, as TTF or OTF bytes, e.g. an imported font file; besides the ones the library has. */
  fonts?: Record<string, Uint8Array | ArrayBuffer>;
}

const ALIGNS = ["start", "middle", "end"];

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const failed = (error: string): Profile => ({ kind: "paths", paths: [], fills: [], warnings: [], error });
const bad = (option: string, value: unknown, want: string) => `text(): ${option} must be ${want}, got ${JSON.stringify(value) ?? String(value)}`;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * A profile of text: each line of `content` from its own baseline, `lineHeight` sizes below the one
 * before, in `font` at `size`, its middle at `center`. Its loops are named as an SVG's texts are, by
 * the line, `text` for one line, `line1`, `line2` for several, and the outline's number,
 * `text.3`; `filled` is its letters without their holes. A font that isn't there is drawn in
 * another, and said so in the sketch's warnings.
 */
export function text(content: string | number, options: TextProfileOptions = {}): Profile {
  if (typeof content !== "string" && !finite(content)) return failed(bad("its text", content, "a string"));
  const { size = 10, font = "Liberation Sans", bold = false, italic = false, align = "start", center, spacing = 0, lineHeight = 1.2, fonts } = options;
  if (!finite(size) || size <= 0) return failed(bad("size", size, "a length greater than 0"));
  if (typeof font !== "string" || !font.trim()) return failed(bad("font", font, "a font family"));
  if (!ALIGNS.includes(align)) return failed(bad("align", align, `one of ${ALIGNS.join(", ")}`));
  if (!finite(spacing)) return failed(bad("spacing", spacing, "a length"));
  if (!finite(lineHeight) || lineHeight <= 0) return failed(bad("lineHeight", lineHeight, "a number greater than 0"));
  if (center !== undefined && !(Array.isArray(center) && center.length === 2 && center.every(finite))) return failed(bad("center", center, "[x, y]"));
  const lines = String(content).split(/\r\n|\r|\n/);
  const attributes = [`font-family="${xml(font)}"`, `font-size="${size}"`, `text-anchor="${align}"`, ...(bold ? [`font-weight="bold"`] : []), ...(italic ? [`font-style="italic"`] : []), ...(spacing ? [`letter-spacing="${spacing}"`] : [])];
  // Spaces are kept as typed.
  const texts = lines.map((line, i) => `<text id="${lines.length === 1 ? "text" : `line${i + 1}`}" x="0" y="${i * lineHeight * size}" xml:space="preserve">${xml(line)}</text>`);
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg"><g ${attributes.join(" ")}>${texts.join("")}</g></svg>`;
  // A user unit is a model unit.
  const profile = svg(drawing, { scale: 1, ...(center ? { center } : {}), ...(fonts ? { fonts } : {}) });
  if (profile.kind !== "paths") return profile;
  const warnings = profile.warnings.map((w) => (w === "nothing in it is drawn" ? "the text draws nothing" : w));
  return { ...profile, warnings, ...(profile.error ? { error: profile.error.replace(/^svg\(\)/, "text()") } : {}) };
}
