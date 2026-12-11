# Website

A small static site for the game: plain HTML and one stylesheet, no framework, no
external fonts, scripts or trackers. It is meant for a static host such as Cloudflare Pages, and the
pages also open straight from disk (`file://`), except the game itself, which needs http.

## Files

| File | What it is |
|---|---|
| `index.html` | Landing page: hero with the PLAY button, what you do, the fourteen missions, challenges / Long Watch / hangar, gallery, controls |
| `how-to-play.html` | Arming, the ram rule, battery and pit stops, boost, threats, medals, Reduced threat, hangar, challenge cards, Long Watch, rebinding |
| `development.html` | How the game is built and tested |
| `assets.html` | Field guide: the fourteen enemy types, sites and regions, pads, weather, missions of both packs, Long Watch |
| `roadmap.html` | In the game now, next on the valley, groundwork, new maps, reaching more players (no dates) |
| `404.html` | Not-found page ("signal lost"), served by the host for any unknown path; all its links are root-absolute |
| `style.css` | The one shared stylesheet: the game's ground-station / goggle OSD look |
| `img/` | Screenshots from the real game, JPEG (see below) |
| `build.cjs` | Assembles the deploy folder |

Header and footer are repeated in each page (no includes without a build step): change all five when
the navigation changes.

## Images

Every image is a JPEG captured from the game itself (`tools/shot.cjs`, with the free camera for the enemy
portraits), in a `<figure class="slot">` with `width` and `height` set to the real size:

- `img/hero.jpg` 1280x720 (landing page hero, also the social preview image), under 260 KB
- `img/gallery-1.jpg` to `gallery-3.jpg` 1280x720 (landing page gallery)
- `img/hangar.jpg` 1280x720 (how to play, the hangar screen)
- `img/valley-map.jpg` 720x720 (field guide, the briefing map)
- `img/enemy-<id>.jpg` 640x360 for `scout kamikaze bomber splitter swarmlet jammer hunter courier heavy carrier carrierpod decoy tether runner`
- `img/mission-1.jpg` to `img/mission-14.jpg` 640x360

Keep each file under about 180 KB. A missing file shows as an empty dark box: there is no placeholder.

## Look

`style.css` follows the game's menus and OSD (`src/ui/ui.css`, theme B): near-black panels with off-white
keylines, mono caps for labels and headings, inverse video with a double-line frame for the primary action,
an amber double-line focus frame, a "GROUND STATION // PAGE" strip and the drawn wordmark in the header, numbered
briefing headers, target-card brackets on the enemy pictures and a checklist on the roadmap. Paragraphs stay
in the system sans at 18 px. Scanlines and grain are drawn over pictures only, never over text; the REC dot,
title cursor and scanline drift stop under 'prefers-reduced-motion', and 'prefers-contrast: more' turns
the effects off. The strip and the OSD readouts around the hero are decoration ('aria-hidden'); the
readouts repeat what the hero screenshot shows (M3 Iron Road, LQ 100, 3.94V, delivery 07:21).

## Brand and social tags

Each page uses `brand/favicon.svg` as its icon and shows `brand/tinhawk-mark.svg` beside the name in the
header. Both live in the project's `brand/` folder, which the build copies to `dist/brand/` and `dist/play/brand/` (the game page loads it too; Markdown notes
left out). Opened straight from `site/` the mark is missing: its `<img>` has an empty alt and the CSS hides
any alt text, so only a small blank space shows, never a broken-image icon or text.

Each page carries Open Graph and Twitter card tags. Their absolute URLs are written as `%SITE_URL%`, which
`build.cjs` replaces with the `SITE_URL` constant at the top of that file (default
`https://tinhawk.pages.dev`). Change the constant when the site gets its own domain.

## The name

The working title is written literally as `Tinhawk` (always this exact spelling; headings show
it in capitals through CSS only). To rename, replace that string in `site/*.html`; it is not used in
any file name.

## Deploy folder

```
node site/build.cjs            # writes dist/ in the project root (dist/ is git-ignored)
node site/build.cjs some/dir   # or another folder inside the project
```

Layout of `dist/`:

```
dist/
  index.html  how-to-play.html  development.html  assets.html  roadmap.html  style.css  img/  brand/
  play/
    index.html        the game's entry page (import map points at ./vendor/three/...)
    src/              all game modules, plus src/ui/ui.css (loaded by src/ui/menus.js by URL)
    vendor/three/     build/three.module.js, build/three.core.js, addons/ (postprocessing, shaders, utils), LICENSE
```

What the game loads at runtime, found by reading `index.html` and following the imports:

- `index.html`: inline styles and scripts only, an import map for `three` and `three/addons/`, and
  `./src/main.js`.
- `src/**`, copied whole: `src/main.js` reaches the modules through static imports, plus
  `src/enemies/models.js` imported dynamically by the enemy manager. The only non-JS file is
  `src/ui/ui.css`, which `src/ui/menus.js` adds as a stylesheet by URL.
- `vendor/three/build/three.module.js` and `three.core.js`, and from `vendor/three/addons/`:
  `postprocessing/` (EffectComposer, RenderPass, ShaderPass, OutputPass, UnrealBloomPass and the passes
  and the `shaders/` they import) and `utils/BufferGeometryUtils.js`. The build copies `vendor/` whole (about
  2.7 MB), which also carries the Three.js licence.

Nothing else in the project root is needed to play: `dev/`, `docs/`, `tests/`, `tools/`, `mockups/`,
`node_modules/`, `test-output/`, `start.bat` and `package.json` stay out. The game has no image, model
or audio files (it generates them), and stores progress in the browser's localStorage.

On Cloudflare Pages: no build command; either run `node site/build.cjs` and upload `dist/`, or set the
build command to `node site/build.cjs` and the output directory to `dist`.

Check a build: `node tools/shot.cjs "dist/play/index.html" out.png --wait "window.__ready === true"`
loads the game from the deploy folder in a headless browser and reports any page error.
