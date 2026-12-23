# Website

A small static site for the game: plain HTML and one stylesheet, no framework, no
external fonts, scripts or trackers. It is meant for a static host such as Cloudflare Pages, and the
pages also open straight from disk (`file://`), except the game itself, which needs http.

## Files

| File | What it is |
|---|---|
| `index.html` | Home (sheet 01): hero with the Play button and the valley picture, the spec strip, number tiles (the only page with the full set), how a sortie works, four featured missions with a link to all 20, more ways to fly, a gallery of the two maps |
| `how-to-play.html` | Sheet 02, in learning order: lift-off, controls (keyboard diagram, essentials, full table in a disclosure), the ram speed scale, the battery loop, boost / signal / weather, the 20 threats as picture tiles, the medal rating (First Light as the example), a hangar pointer, challenge cards, the Long Watch timeline |
| `assets.html` | Field guide (sheet 03): a jump row and the 20 threat cards, the numbered valley and coast maps, weather (wind chart with gusts, rain and lightning beside it), every mission grouped Campaign / Pack 2 / Coast with an Easy / Medium / Hard tag, and Long Watch |
| `hangar.html` | Hangar (sheet 04): eight picture cards (each one link to its section), a section per airframe (`#warden` `#wisp` `#anvil` `#tern` `#dart` `#gannet` `#midge` `#drayman`: picture, best for, special rule, every stat against the Warden, previous / next), four bar charts and the full table |
| `development.html` | Sheet 05: pillars, architecture diagram, flight and enemies, director, world and sound, test pyramid, mission pipeline |
| `roadmap.html` | Sheet 06: now / next / later board and a shipped list with links (no dates; no page menu, the page has two sections) |
| `404.html` | Not-found page ("signal lost"), served by the host for any unknown path; all its links are root-absolute |
| `style.css` | The one shared stylesheet (the "drawing sheet" look, below) |
| `img/` | Screenshots from the real game, JPEG (see below) |
| `build.cjs` | Assembles the deploy folder |

The ruler, header and footer are repeated in all seven pages (no includes without a build step): change
every page when the navigation changes. Each page sets `aria-current="page"` on its own nav link and
"Sheet NN / 06" and the page name in the ruler (the 404 is not a sheet: its ruler reads "Error 404").

Navigation: the header (wordmark, six page links, Play) on every page; on phones a charcoal line under
the header says the game needs a keyboard and mouse or a gamepad. Long pages have an "On this page" bar
that sticks to the top (one row, sideways-scrollable on phones, 49 px, with "Top" at the right);
`html { scroll-padding-top }` keeps anchors and focused controls below it. Each page head has Play plus
one secondary button (the next step); each page ends with the previous / Play / next pager and the
footer band (headline, Play, one row of page links).

## Images

Every image is a JPEG captured from the game itself with `tools/shot.cjs`, in a `<figure>` with `width`
and `height` set to the real size. The newer pictures are taken without the HUD:
`index.html?hud=0&conditions=clear&mission=m3&cam=x,y,z,yaw,pitch` (or `map=coast&mission=endless`),
then cropped inside the goggle frame and resized to 1280x720.

- `img/valley-wide.jpg` 1280x720, no HUD (home hero)
- `img/coast.jpg` 1280x720, no HUD (home numbers, field guide coast map)
- `img/hangar.jpg` 1280x720: the game's hangar screen with all eight airframes (hangar page head)
- `img/airframe-<id>.jpg` 800x600 for `warden wisp anvil tern dart gannet midge drayman`: each model from `src/player/droneModels.js` rendered with `dev/drones.html?set=airframes&views=q&cols=4&cell=800x600&bg=e3dfd3&floor=cfc9bb&labels=0` (paper-2), same three-quarter angle and lighting as the game's hangar turntable, framed to fill (so sizes do not compare); used on the hangar page and in the airframe link rows on the home and how-to-play pages
- `img/gallery-terminal.jpg` 1280x720, `gallery-bridge.jpg` and `gallery-lighthouse.jpg` 960x540: home gallery, no HUD, in colour
- `img/map-valley.jpg` and `img/map-coast.jpg` 900x900: plain relief rasters with no text, drawn from `heightAt` in `src/world/terrain.js` (extent ±1080 m, north up). Markers and labels are HTML over them (`.pinmap` with `.mk-site` squares, `.mk-pad` circles, `.mk-home` lettered pads and `.ml` labels), so text stays 13 px; on phones the map keeps 560 px and scrolls sideways inside its frame
- `img/enemy-<id>.jpg` 640x360 for `scout kamikaze bomber splitter swarmlet jammer hunter courier heavy carrier carrierpod decoy tether runner delta screamer lance spotter longbow arrow`
- `img/mission-1.jpg` to `img/mission-14.jpg` and `img/mission-k1.jpg` to `mission-k6.jpg` 640x360. M01, M05, M08 and all six coast pictures are HUD-free views chosen per mission (`cam=` in the address); the other valley ones still show the HUD

Keep each file under about 200 KB. Wide pictures (`.mono`) are shown in greyscale and turn to colour on
hover; the gallery, enemy portraits and mission pictures always stay in colour.

## Look

`style.css` is a "drawing sheet": paper (`#eeeae0`) and charcoal (`#1b1c1a`) surfaces, one orange
(`#f05a28`) used as a solid fill only for Play, the current / "now" state and the closing footer band, hairline cell grids, one chamfered corner on cards and the play button,
mono caps for labels and numbered section heads (`01 · Label` over a big condensed heading, with a one-line
takeaway beside it). The wordmark always sits on a charcoal plate at the left of the header; the orange
Play cell sits at the right. Every page ends in the orange footer band (about 260 px) with the mark, the
"Launch. Hunt. Ram." call, Play and one row of page links. Number tiles are hairline-outlined on paper,
with at most one charcoal tile highlighted. Labels are mono caps; sentences are always in the body face;
nothing is smaller than 13 px.

Colour comes from surface variables, so a block only has to say which surface it is:

| Surface | Background | Text | Muted | Accent text |
|---|---|---|---|---|
| paper (default) | `#eeeae0` / `#e4dfd3` | `#0f100e` | `#4c4942` | `#a8361a` |
| `.dark`, roadmap "now" column | `#1b1c1a` / `#232422` | `#eeeae0` | `#b4b0a5` | `#f05a28` |
| orange blocks (`.foot`, the roadmap "now" card) | `#f05a28` | `#0f100e` | ink | ink |

One accent-text tone per surface: never put `#f05a28` text on paper (2.8:1); it is a fill there. The
lowest text pair in use is `#f05a28` on `#232422` at 4.6:1. Buttons are drawn with an inset outline;
focus is a 3 px outline in the text colour, drawn inside clipped controls. Targets are at least 44 px.
Motion (hover transitions, the disclosure chevron) stops under `prefers-reduced-motion`; `prefers-contrast: more`
darkens the muted text and lines and shows the pictures in colour; `forced-colors` adds borders. The pages
have no script at all. Disclosures (`details.more`) are closed by default and show a turning chevron.

## Charts and numbers

Every chart is HTML and CSS only, with no script: the numbers are written in the markup as text and the
bars are drawn from custom properties (`--v` value and `--max` scale for bars, `--n` filled out of `--of` for
meters and pips). To add an airframe, copy one `<li>` in each of the three hangar charts and one row of the
table in "Every airframe in full". The figures come from the code; check them again when it changes:

- airframes: `airframeStats(id)`, `bestFor` and `description` in `src/systems/hangar.js`; the special-rule lines on the hangar page are written from each airframe's `traits` (see `src/player/traits.js`);
- mission difficulty tags: each mission's `skill` (base enemy skill) in `src/missions/missions.js`, `pack2.js` and `coast.js`: Easy up to 0.3, Medium 0.35 to 0.45, Hard 0.5 and up;
- threat card blink patterns: the beacon set-up in `src/enemies/models.js`;
- hangar detail bars: a longer bar is always better; on "lower is better" rows the bar is the best of the eight divided by this airframe's value;
- coast places and pads: `src/world/maps/coast.js`; weather kinds: `src/world/theme.js`;
- threat cards: `speed` (m/s x 3.6), `hp` and `threat` in `src/enemies/types.js`;
- ram scale: `ramMinSpeed` in `src/combat/combat.js`, the armoured raider's 42 / 28 m/s; the Warden's cruise and boost sit on their own track below;
- map markers: site and pad coordinates in `src/world/maps/valley.js` and `coast.js`, as (x + 1080) / 21.6 and (z + 1080) / 21.6 percent of the map;
- rating bar: `RATING` in `src/missions/missions.js`, drawn for First Light (maximum 10,300) with its medal lines from `MEDAL_POINTS` and `prepareMission` (every mission has its own lines); test counts: `tests/unit`.

Long reference tables sit in `<details class="more">` disclosures.

## Brand and social tags

The header shows `brand/tinhawk-lockup-on-dark.svg`; the icons and the link preview card (`favicon.ico`,
`favicon.svg`, `apple-touch-icon.png`, `og-image.png`) are served from the site root. All of them live in the
project's `brand/` folder, which the build copies (Markdown notes left out); see `brand/README.md`. Opened straight from `site/` the mark is missing: its `<img>` has an empty alt and the CSS hides
any alt text, so only a small blank space shows, never a broken-image icon or text.

Each page carries Open Graph and Twitter card tags. Their absolute URLs are written as `%SITE_URL%`, which
`build.cjs` replaces with the `SITE_URL` constant at the top of that file (default
`https://tinhawk.pages.dev`). Change the constant when the site gets its own domain.

The build also puts `style.css` and the header logo inside every page it writes, so a deployed page keeps its
look when the browser gets the page but none of its files. Give any new inline `<svg>` a `width` and `height`
for the same reason: without them an icon grows to fill the window when no CSS applies.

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
  index.html  how-to-play.html  assets.html  hangar.html  development.html  roadmap.html  404.html  style.css  img/  brand/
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

Deploys are automatic: every push to `main` on GitHub runs `.github/workflows/deploy.yml`, which runs the unit
tests, builds `dist/` and uploads only that folder to the Cloudflare Pages project `tinhawk`. It needs the repository
secret `CLOUDFLARE_API_TOKEN` (permission: Account, Cloudflare Pages, Edit). Never run
wrangler from the project folder itself: it can upload the source.

Check a build: `node tools/shot.cjs "dist/play/index.html" out.png --wait "window.__ready === true"`
loads the game from the deploy folder in a headless browser and reports any page error.
