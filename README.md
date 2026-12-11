# FPV Interceptor

An original browser 3D game. You fly a first-person interceptor drone and **ram** incoming hostile
drones out of the sky before they reach a village, a power station and a radio relay in a fictional
mountain valley. Built with Three.js, plain ES modules, no build step.

Everything in the game is fictional and generic: no real places, factions or conflicts.

## Play

1. Double-click `start.bat` (or run `npm start`). It starts a tiny local web server and opens
   <http://localhost:8080>.
2. Press **Start**, click the game to capture the mouse, pick a launch pad with **1 / 2 / 3**.

The game must be served over http (browsers block ES modules from `file://`), which is all
`start.bat` does. Node.js is the only requirement; there is nothing to install or build to play.

### Controls

| Action | Keyboard + mouse | Gamepad |
|---|---|---|
| Steer | mouse | right stick |
| Throttle / brake | W / S | left stick Y, or RT / LT |
| Strafe | A / D | left stick X |
| Climb / descend | Space / Ctrl (or C) | A / B, bumpers |
| Boost | Shift | RT full / X |
| Pick launch pad | 1 / 2 / 3 | d-pad |
| Self-destruct and redeploy | hold R | hold Y |
| Pause | Esc / P | Start |
| Debug tuning panel | F1 or backquote | |

### How it works

- **Ram to kill.** Hit an enemy while moving at 72 km/h or more and it is a ram. A boosted ram does
  double damage. Touching one while hovering is a bump that hurts you instead.
- **Triage.** Three sites: Brindle Hollow (village), Kessler Power Station, Relay Hill. The run ends
  when the village or the station falls below 35% integrity.
- **Battery** drains as you fly and faster when boosting; kills recharge a little. An empty battery,
  a wrecked hull or a lost signal costs you the drone, and you redeploy from a pad of your choice.
  Time is the resource you are really spending.
- **Signal** comes from the relay mast. Fly far away or low behind hills and the feed fills with
  static. Lose the mast and your range collapses.
- **Enemies:** scouts weave, kamikazes dive, bombers drop bombs with splash damage, splitters burst
  into swarmlets, and every fifth wave brings a carrier whose four engine pods must go before the core.
- Time of day and weather advance with the waves: dawn, clear day, overcast, dusk, night.

### Art themes

The game's look is **B, the gritty analog FPV feed**: an overcast valley seen through a goggle
camera with scanlines, grain and static, and a HUD laid out like a real goggle on-screen display
(link quality, cell voltage, flight timer, speed and altitude tapes, artificial horizon, heading
tape, home arrow). The title screen can still switch to the other three looks (A low-poly sunrise,
C bright toon, D dusk neon); the choice is remembered. `mockups/index.html` is the original style
comparison.

The valley is generated in code, with no image or model files: a ground plan (`src/world/plan.js`)
lays out field parcels, roads, village lanes and yards, ponds, farms, hamlets and a wind farm; a
painted ground map (`src/world/groundMap.js`) turns that plan into crop rows, road markings and soft
shadows; and `src/world/scenery.js` fills it with about 10,000 trees, hedgerows, fences, farm
buildings, vehicles, street lamps and power-station clutter. Only the defended buildings have
collision and health.

## Tuning the feel

Press **F1** in game for the debug panel. Every tunable number (flight, camera, combat, enemies,
waves, battery, signal, score, effects, post-processing, audio) is a live slider. Changes are saved
in the browser, "copy JSON" exports them, "reset" restores the defaults in the source.

Useful URL options: `?theme=A|B|C|D`, `?mood=dawn|day|overcast|dusk|night`, `?wave=5` (jump ahead),
`?autostart=1`, `?demo=1` (autopilot flies), `?pr=1` (pixel ratio cap).

## Tests

```
npm install          # once, only needed for tests: three + puppeteer-core as dev dependencies
npm test             # 140 unit tests: flight, input, collisions, AI, enemies, combat, systems
npm run bot          # headless bot: the autopilot plays for 90 s in Edge/Chrome
node tests/bot.cjs --secs 300 --wave 5 --theme D
```

The bot test launches the real game headless, lets the built-in autopilot fly, and fails on any
console or page error, a stalled simulation, no successful rams, or low average FPS. It writes
`test-output/bot/report.json`, an FPS log `fps.csv` (fps, worst frame, draw calls, triangles, enemy
count per second) and screenshots. `node tools/shot.cjs <page> <out.png>` screenshots any page.

## Project layout

```
index.html            entry page (import map points at vendor/three)
start.bat             starts the local server and opens the browser
src/main.js           boot, state machine, main loop
src/config.js         tuning registry used by the debug panel
src/core/             events, math helpers, input (keyboard, mouse, gamepad)
src/world/            layout, height field, targets, ground plan, painted ground map, scenery,
                      themed terrain / props / sky, themes and moods
src/player/           flight model, FPV camera rig, drone lifecycle and redeploy, autopilot
src/enemies/          enemy types, steering AI, manager, models
src/combat/           swept collision helpers, ram / bump / impact resolution, aim assist
src/systems/          defense (building hp), waves, battery, signal, score
src/fx/               explosions, smoke, hit-stop, shake, post-processing (static, scanlines, bloom)
src/audio/            WebAudio synthesized sound (no audio files)
src/ui/               HUD canvas, menus, debug panel
tests/unit/           node:test unit tests        tests/bot.cjs   headless bot test
tools/                static server, screenshot helper
dev/                  sandbox pages for individual modules
docs/DESIGN.md        design, locked scope, stretch list
docs/ARCHITECTURE.md  module contracts and event catalogue
vendor/three/         Three.js r187 (MIT), vendored so the game runs offline
```

## Credits

Three.js (MIT license) is vendored under `vendor/three/`. Everything else, including all sound, is
generated by the code in this repository.
