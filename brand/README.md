# Tinhawk brand: Dive reticle

Original artwork made for this project: an orange hawk diving inside goggle corner brackets, beside an
italic wordmark. The lettering in every SVG is converted to outlines, so no font is needed.

Colours: ink `#151515`, cream `#ece8de`, signal orange `#f05a24`.

| File | Use |
|---|---|
| `tinhawk-lockup-on-dark.svg` / `.png` | Mark and name on dark: the site header, the game's boot screen |
| `tinhawk-lockup-on-light.svg` / `.png` | Mark and name on cream or white |
| `tinhawk-lockup-white.svg`, `-black.svg` | One-colour versions |
| `tinhawk-mark-on-dark.svg`, `-on-light.svg` | The reticle and hawk alone |
| `tinhawk-wordmark-on-dark.svg`, `-on-light.svg` | The name alone |
| `favicon.svg`, `favicon.ico`, `favicon-16/32/48.png` | Browser tab icons (the 16 px one has thicker brackets) |
| `apple-touch-icon.png` (180), `icon-192.png`, `icon-512.png` | Phone home-screen icons |
| `og-image.png` (1200 x 630) | Link preview card |

`site/build.cjs` copies this folder to `dist/brand/`, and the files browsers and link previews look for
(`favicon.ico`, `favicon.svg`, `apple-touch-icon.png`, `og-image.png`) to the site root as well.

Two places draw the mark inline, so change them together with the files: `src/ui/brand.js` (the game's
title and loading screens; one colour on the analog-feed theme) and the footer band of every page in
`site/` (one colour, ink on orange).

Theme B keeps the in-game HUD monochrome on purpose: orange appears only in brand artwork, never on the
flight HUD.
