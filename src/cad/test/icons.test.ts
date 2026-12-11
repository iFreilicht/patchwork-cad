import { describe, expect, it } from "vitest";
import { schemas } from "@patchwork-cad/features/schema";
import { ACCENTS, ICONS, iconContent, themed } from "../src/components/cadIcons.ts";
import { ROLES } from "../src/components/editor/inserts.ts";
import { TOOL_ICONS, TOOL_LABELS } from "../src/components/editor/sketchTools.ts";

const FILES = Object.keys(import.meta.glob("../src/assets/icons/*/*.svg"));

describe("icons", () => {
  it("has one for every feature, every role and the timeline's other entries", () => {
    const names = [...Object.values(schemas).map((s) => s.icon), ...ROLES.map((r) => r.icon), "open", "code", "params"];
    expect(names.filter((n) => !ICONS.has(n))).toEqual([]);
  });

  it("has one for every sketch tool, each its own, and for Finish Sketch and Construction", () => {
    const names = Object.values(TOOL_ICONS);
    expect(Object.keys(TOOL_ICONS).sort()).toEqual(Object.keys(TOOL_LABELS).sort());
    expect([...names, "finish", "construction"].filter((n) => !ICONS.has(n))).toEqual([]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("gives an accent only to icons there are", () => {
    expect([...ACCENTS.keys()].filter((n) => !ICONS.has(n))).toEqual([]);
    expect([...Object.values(TOOL_ICONS), "finish", "construction"].filter((n) => !ACCENTS.has(n))).toEqual([]);
  });

  it("names each by one file", () => {
    expect(FILES.length).toBe(ICONS.size);
  });

  it("draws every icon with the theme's colours only", () => {
    for (const [name, svg] of ICONS) {
      const content = themed(svg);
      expect(content, name).not.toMatch(/#[0-9a-f]{3,6}\b|<title/i);
      expect(content, name).toMatch(/var\(--cad-icon-/);
    }
  });

  it("erases what a gap covers, beneath it, with a mask of its own", () => {
    const svg = `<svg viewBox="0 0 64 64"><title>T</title><path d="M0 0L9 9" fill="#e2e8ef"/><path d="M1 1L8 8" fill="none" stroke="#ffffff" stroke-width="4"/><path d="M1 1L8 8" stroke="#236ead"/></svg>`;
    expect(themed(svg)).toBe(
      `<mask id="\u0000-0" maskUnits="userSpaceOnUse" x="-8" y="-8" width="80" height="80"><rect x="-8" y="-8" width="80" height="80" fill="white"/><path d="M1 1L8 8" fill="none" stroke="black" stroke-width="4"/></mask>` +
        `<g mask="url(#\u0000-0)"><path d="M0 0L9 9" fill="var(--cad-icon-p1)"/><path d="M1 1L8 8" fill="none" stroke="none" stroke-width="4"/></g><path d="M1 1L8 8" stroke="var(--cad-icon-a3)"/>`,
    );
    const [a, b] = [iconContent("joint"), iconContent("joint")];
    expect(a.match(/id="([^"]+)"/)?.[1]).not.toBe(b.match(/id="([^"]+)"/)?.[1]);
    expect(a).not.toContain("\u0000");
  });

  it("refuses what it can't draw", () => {
    expect(() => themed(`<svg><path d="M0 0" fill="#123456"/></svg>`)).toThrow("no role for #123456");
    expect(() => themed(`<svg><g><path d="M0 0"/></g></svg>`)).toThrow("can't draw");
  });
});
