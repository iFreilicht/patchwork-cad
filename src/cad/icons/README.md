# Icons

The editor shows an icon on every entry of the toolbar's menus and on every timeline entry: a feature's is its schema's `icon` ([`schema.ts`](../../features/src/schema.ts)), an Insert role's its `icon` ([`inserts.ts`](../src/components/editor/inserts.ts)). An icon's name is its file's name in [`src/assets/icons`](../src/assets/icons); [`icons.test.ts`](../test/icons.test.ts) checks that every name has a file.

## Sources

- **[`solidcraft/`](../src/assets/icons/solidcraft)**: [SolidCraft](https://github.com/tangency-labs/solidcraft)'s icon masters, unchanged, from the tag `v0.40.0-nightly.20261110.117.1` (commit `9b97d8dc8f2f8039d4dcfbed1c129ea4cfbd9dd2`, `assets/icons/ui/design/svg/model/`). That version's `ATTRIBUTION.md` lists each of them under "MIT OR Apache-2.0", e.g. `extrude.svg` as "two-tone modelling icon master (64 grid), original SolidCraft artwork"; we take them under MIT ([`LICENSE-MIT`](../src/assets/icons/solidcraft/LICENSE-MIT)).
- **[`drawn/`](../src/assets/icons/drawn)**: icons SolidCraft has none for (rotate, the joint types, delay, code, annotation), drawn by [`draw.py`](draw.py) in SolidCraft's style with its own authoring helpers from the same tag ([`solidcraft/`](solidcraft): `lib.py`, `bases.py`, `palette.toml`, all "MIT OR Apache-2.0" there). The only change to them is where `lib.py` finds `palette.toml`, marked `patchwork-cad`. Run it with `nix develop -c python3 src/cad/icons/draw.py`. SolidCraft's [style guide](https://github.com/tangency-labs/solidcraft/blob/9b97d8dc8f2f8039d4dcfbed1c129ea4cfbd9dd2/assets/icons/ui/STYLE_GUIDE.md) is the spec for new ones.

Only take icons from that tag or earlier. Later versions put the artwork under a separate licence ([`LICENSE-BRAND`](https://github.com/tangency-labs/solidcraft/blob/main/LICENSE-BRAND)), which requires permission for "Using the interface icon artwork in another program, product, service or library", and which keeps earlier ones as they were: "Versions of SolidCraft published before this licence took effect stay under the licences they were published with." It was added on 2026-11-10 at 14:06 UTC, after this tag (11:56 UTC).

## Drawing them

[`cadIcons.ts`](../src/components/cadIcons.ts) inlines an icon's SVG with SolidCraft's colour roles (its source colours, e.g. `#34465b` for outlines) as the CSS variables `--cad-icon-*`, which [`styles.css`](../src/styles.css) mixes from the theme's colours, so icons follow light and dark themes. SolidCraft's gap colour, `#ffffff`, "erases earlier artwork to real transparency" (style guide): it becomes a mask over what was drawn before it. `sketch` and `svg` take SolidCraft's green Sketch accent instead of its blues.
