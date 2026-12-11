# Website

A small static site for the game: plain HTML and one stylesheet, no framework, no
external fonts, scripts or trackers. It is meant for a static host such as Cloudflare Pages, and the
pages also open straight from disk (`file://`), except the game itself, which needs http.

## Files

| File | What it is |
|---|---|
| `index.html` | Landing page: hero with the PLAY button, stat tiles, the four steps, the mission ladder, the three modes, gallery |
| `how-to-play.html` | Lift-off, the ram speed scale, the battery loop, boost / signal / weather, running lights, the rating bar, airframe bar charts, challenge cards, the Long Watch timeline, keyboard diagram and controls |
| `development.html` | Pillars, architecture diagram, flight and enemies, director, world and sound, test pyramid, mission pipeline |
| `assets.html` | Field guide: threat cards, the pinned valley map, the wind chart, every mission |
| `roadmap.html` | Now / next / later board and the shipped tiles (no dates) |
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
- `img/hangar.jpg` 1280x720: no longer used (it shows the old four-airframe hangar); the hangar is now drawn as bar charts
- `img/valley-map.jpg` 720x720 (field guide, the briefing map)
- `img/enemy-<id>.jpg` 640x360 for `scout kamikaze bomber splitter swarmlet jammer hunter courier heavy carrier carrierpod decoy tether runner`
- `img/mission-1.jpg` to `img/mission-14.jpg` 640x360

Keep each file under about 180 KB. A missing file shows as an empty dark box: there is no placeholder.

## Look

`style.css` follows the game's menus and OSD (`src/ui/ui.css`, theme B): near-black panels with off-white
keylines, mono caps for labels and headings, inverse video with a double-line frame for the primary action,
an amber double-line focus frame, a "GROUND STATION // PAGE" strip and the drawn wordmark in the header, numbered
briefing headers, target-card brackets on the enemy pictures and a now / next / later board on the roadmap. Paragraphs stay
in the system sans at 18 px. Scanlines and grain are drawn over pictures only, never over text; the REC dot,
title cursor and scanline drift stop under 'prefers-reduced-motion', and 'prefers-contrast: more' turns
the effects off. The strip and the OSD readouts around the hero are decoration ('aria-hidden'); the
readouts repeat what the hero screenshot shows (M3 Iron Road, LQ 100, 3.94V, delivery 07:21).

## Charts and numbers

Every chart is HTML and CSS only, with no script: the numbers are written in the markup as text and the
bars are drawn from custom properties (`--v` value and `--max` scale for bars, `--n` filled out of `--of` for
meters and pips). To add an airframe, copy one `<li>` in each of the three hangar charts and one row of the
table in "Every airframe in full". The figures come from the code; check them again when it changes:

- airframes: `airframeStats(id)` in `src/systems/hangar.js` (top speed, hull, flight time, boost, turn, pit stop, special);
- mission ladder meters: each mission's `skill` (base enemy skill) in `src/missions/missions.js` and `pack2.js`;
- threat cards: `speed` (m/s x 3.6), `hp` and `threat` in `src/enemies/types.js`;
- ram scale: `ramMinSpeed` in `src/combat/combat.js`, the armoured raider's 42 / 28 m/s;
- map pins: site and pad coordinates in `src/world/maps/valley.js`, as (x + 1080) / 21.6 percent of the map;
- rating bar: `RATING` in `src/missions/missions.js`; test counts: `tests/unit`.

Long reference tables sit in `<details class="more">` disclosures.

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
