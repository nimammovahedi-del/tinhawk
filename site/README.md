# Website

A small static site for the game: plain HTML and one stylesheet, no framework, no build step, no
external fonts, scripts or trackers. It is meant for a static host such as Cloudflare Pages, and the
pages also open straight from disk (`file://`), except the game itself, which needs http.

## Files

| File | What it is |
|---|---|
| `index.html` | Landing page: hero with the PLAY button, what you do, the eight missions, gallery, controls |
| `how-to-play.html` | Arming, the ram rule, battery and pit stops, boost, threats, medals, Reduced threat, rebinding |
| `development.html` | How the game is built and tested |
| `assets.html` | Field guide: enemy types, sites and regions, pads, weather, missions |
| `roadmap.html` | Stub: Missions, Enemies, Maps, Modes headings, to be filled |
| `style.css` | The one shared stylesheet |
| `img/` | Screenshots (not created yet, see below) |
| `build.cjs` | Assembles the deploy folder |

Header and footer are repeated in each page (no includes without a build step): change all five when
the navigation changes.

## Images

Every image is in a `<figure class="slot">` with `width` and `height` set. While a file is missing, a
striped placeholder with the expected path and size shows instead (pure CSS). Expected files:

- `img/hero.jpg` 1280x720 (landing page hero)
- `img/gallery-1.jpg`, `img/gallery-2.jpg`, `img/gallery-3.jpg` 1280x720 (landing page gallery)
- `img/valley-map.jpg` 1280x720 (field guide)
- `img/enemy-<id>.jpg` 640x360 for `scout kamikaze bomber splitter swarmlet jammer hunter courier heavy carrier carrierpod`
- `img/mission-1.jpg` to `img/mission-8.jpg` 640x360

Use other formats by changing the `src`; keep `width` / `height` at the image's real ratio.

## The name

The working title is written literally as `FPV Interceptor` (always this exact spelling; headings show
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
  index.html  how-to-play.html  development.html  assets.html  roadmap.html  style.css  img/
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
