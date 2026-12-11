# Tinhawk brand

Original artwork made for this project. No third-party fonts, logos or product marks are used.

## Files

| File | Use |
|---|---|
| `tinhawk-mark.svg` | Icon mark: a kestrel head in profile folded from flat sheet-metal facets, with one rivet on the neck plate. The viewBox is 64 x 64 and the background is transparent. |
| `tinhawk-wordmark.svg` | The mark followed by TIN in off-white and HAWK in amber. The letters are stroked paths on a 20 x 28 grid with chamfered corners, so no font is needed. The viewBox is 300 x 64. |
| `favicon.svg` | The mark on a near-black rounded square with an amber keyline, for browser tabs. |

The game draws the same mark inline from `src/ui/brand.js` (`markSvg(cls, mono)`):
- On the title screen, in mono (currentColor shades) for the one-colour analog-feed theme and in full colour for the other themes.
- On the boot screen in `index.html`.

If you change the facets, change them in both places.

## Palette

| Role | Hex | Where it comes from |
|---|---|---|
| Ink / background | `#0a0b0a` | Site `--bg`, the mark's eye and cuts |
| Game boot background | `#0b0d12` | `index.html` |
| Off-white (top facet, TIN) | `#ece8dd` | Site `--text` |
| Light facet | `#c9c4b7` | Mark only |
| Neck facet | `#8f8b81` | Mark only |
| Amber accent (beak, HAWK, keyline) | `#ffb238` | Site `--accent` |
| Amber light | `#ffc96e` | Site `--accent-2` |
| Analog feed HUD (theme B) | `#f4f4f4` | `hud.col` in `src/world/theme.js`: OSD text, the menus' primary buttons |
| Analog feed alert red | `#f04c3c` | `OSD_HOT` in `src/ui/hud.js`: failures, BREAK, rule broken |
| Theme B panel | `rgba(0,0,0,.25)` | `hud.panel` |

Theme B keeps the in-game HUD monochrome on purpose. Amber appears only in brand artwork and on the website, never on the flight HUD.

## Type

- **Game and OSD:** `Consolas, "Courier New", monospace`, weight 700, uppercase, wide letter spacing (0.2 to 0.3 em for labels). This is the theme B HUD font.
- **Website:** body in the system sans stack (`--sans`), labels and data in the system mono stack (`--mono`), from `site/style.css`.
- **Wordmark:** drawn letters, not a font. Do not retype the name in another face next to the mark. Where the drawn wordmark cannot be used, set TINHAWK in the mono stack, bold and uppercase, with TIN in off-white and HAWK in amber.

## Clearance and sizes

- **Clear space:** keep at least a quarter of the mark's height free on every side. In the 64 unit grid that is 16 units. For the wordmark, measure the quarter from the mark's height.
- **Smallest sizes:** the mark reads at 32 px, and the favicon was checked at 16, 32 and 64 px. Below 24 px, use `favicon.svg` (its dark plate keeps the edges) rather than the bare mark.
- **Backgrounds:** use dark backgrounds. On light backgrounds the off-white top facet loses its edge, so put the mark on its dark plate (as in `favicon.svg`).
- **Do not:**
  - recolour individual facets;
  - flip the mark (the beak points right, toward the reading direction);
  - add a glow or drop shadow (the analog feed already supplies grain);
  - outline the letters.
- **One-colour use:** use `markSvg(cls, true)`, which keeps the facet shading as opacity steps of a single colour.
