# Architecture and module contracts

Read `docs/DESIGN.md` first for what the game is. This file is the contract between modules.
If you are building one module, **only edit the files you own** (see the table at the end),
and build against the interfaces here even if the other module does not exist yet.

## Ground rules

- Plain ES modules, **no build step, no bundler, no TypeScript**. Browser loads `index.html` directly
  from a static server (`npm start`). Three.js r187 is vendored in `vendor/three/` and mapped with an
  import map, so always write `import * as THREE from 'three'`. Addons: `three/addons/...`
  (only `postprocessing/` and `shaders/` are vendored).
- The same source files must import cleanly in **Node 26** (for `node --test`), where `three`
  resolves from `node_modules`. So: no top-level use of `window`, `document`, `navigator`,
  `localStorage`, `AudioContext` etc. in modules that have unit tests. Touch browser globals only
  inside functions, and guard with `typeof window !== 'undefined'` where a module may run in both.
- Units: metres, seconds, radians, m/s. **Y is up. +X east, +Z south.**
- Orientation conventions: the **player** `flight.quat` is camera-style (forward is local **-Z**,
  up is local +Y) so the camera can copy it. **Enemy** `quat` points local **+Z** along the heading
  (enemy meshes are modelled with the nose toward +Z).
- No allocations in per-frame hot paths where avoidable: reuse module-level scratch `THREE.Vector3`s.
- Tuning numbers go through `registerTuning(section, defaults, meta)` from `src/config.js` and are
  read from the returned object every frame so the debug panel can edit them live.
- Shared helpers: `src/core/math.js` (clamp, lerp, damp, smoothstep, wrapAngle, mulberry32, fbm...),
  `src/core/events.js`, `src/world/terrain.js` (`heightAt`, `normalAt`, `segmentHitsTerrain`, `inBounds`),
  `src/world/layout.js` (`LAYOUT`), `src/world/targets.js` (`createTargets`, `createPads`, `targetAimPoint`).
- Communicate through `game.events` (below) rather than calling into other modules, except for the
  direct calls this document names.
- Do not run `git`, do not `npm install`, do not edit `package.json`, `index.html`, `src/main.js`,
  or files owned by someone else. The lead integrates and commits.
- Everything fictional and generic. No real places, militaries, flags or conflicts.

## The `game` object

Created by `src/main.js` and passed to every `createX(game)` factory. Fields may be filled in
after your factory runs, so look them up lazily (at update time), not at creation time.

```js
game = {
  scene, camera, renderer,          // three.js objects. UNDEFINED in node tests: guard `if (game.scene)`
  events,                           // createEvents(): on(name, fn) -> unsubscribe, off, emit(name, payload)
  time: { now, dt, real, scale },   // now = sim seconds since run start; scale = 1 normally, <1 during hit-stop
  state,                            // 'menu' | 'playing' | 'paused' | 'gameover'
  world: { heightAt, layout, targets /* Target[] */, pads /* Pad[] */ },
  player,                           // see Player
  enemies,                          // EnemyManager
  combat,                           // Combat
  systems: { defense, waves, battery, signal, score },
  fx, audio, hud, menus, input, debugPanel,
  theme,                            // active art theme (colours, HUD style)
}
```

Update order each simulation step (main.js): `input` → `player.update` (uses `combat.getAimAssist`,
steps flight) → `enemies.update` → `combat.update` → `systems.waves/defense/battery/signal/score.update`
→ `fx.update` → camera rig → `audio.update` → `hud.update` + draw → render.
Simulation `dt` is already clamped (max 1/30 s) and multiplied by `time.scale`.

Node tests can build a minimal game with `tests/unit/helpers.js` → `makeTestGame()`.

## Player (lead owns `src/player/player.js`)

```js
game.player = {
  flight,            // Flight object (below)
  pos, vel,          // the same Vector3 instances as flight.pos / flight.vel
  prevPos,           // Vector3: position at the start of the current sim step (for swept tests)
  radius,            // collision radius, about 0.9 m
  state,             // 'idle' | 'selecting' | 'launching' | 'flying' | 'dead'
  alive,             // true while 'launching' or 'flying'
  hull, maxHull,     // 0..100
  battery,           // 0..1, written by systems/battery.js
  signal,            // 0..1, written by systems/signal.js
  boost,             // 0..1 boost meter (mirrors flight.boostCharge)
  boosting,          // boolean
  speed,             // m/s
  damage(amount, cause),   // lowers hull, emits 'player:damaged', destroys at 0
  destroy(cause),          // 'ram' | 'terrain' | 'building' | 'blast' | 'battery' | 'signal' | 'self'
  deploy(padIndex),        // start launch from world.pads[padIndex]
}
```

## Flight, camera, input, debug panel (flight agent)

`src/player/flight.js`
```js
createFlight({ heightAt }) -> flight
flight.pos, flight.vel            // THREE.Vector3
flight.quat                       // THREE.Quaternion, camera-style, includes pitch and bank
flight.yaw, flight.pitch, flight.roll
flight.forward                    // unit Vector3 of the nose direction, refreshed every step
flight.speed                      // |vel|
flight.throttle                   // 0..1 smoothed, for audio
flight.boosting, flight.boostCharge   // boolean, 0..1
flight.groundHit                  // null, or { speed, normal } when the ground was touched during the last step
flight.reset({ pos, yaw, vel })   // vel optional
flight.step(dt, controls, env)    // env: { assist?: Vector3 accel m/s^2, authority?: 0..1 control authority (weak signal), wind?: Vector3 }
flight.applyImpulse(dv)           // add a velocity change (knockback)
```
`flight.step` keeps the drone above the terrain itself (slide or soft bounce) and reports the contact
in `flight.groundHit`; the player module decides whether that was a fatal crash.

`src/core/input.js`
```js
createInput(domElement) -> input
input.update(dt) -> controls      // call once per frame
controls = {
  forward,   // -1..1  (W / S, left stick Y, triggers)
  strafe,    // -1..1  (A / D, left stick X), right is +
  vertical,  // -1..1  (Space / Ctrl or C), up is +
  yawRate, pitchRate,     // -1..1 from gamepad right stick or arrow keys; right / nose-up are +
  lookYaw, lookPitch,     // radians of direct aim change this frame from mouse movement (pointer lock)
  boost,     // boolean
  padSelect, // 0 = none, else 1..3, true only on the frame it was pressed
  selfDestruct, // boolean, true once after holding R / Y for 0.8 s
  pause, debug, confirm,  // boolean edge-triggered (true only on the frame pressed)
  device,    // 'keyboard' | 'gamepad' (last used)
}
input.requestPointerLock(), input.hasPointerLock
```

`src/player/camera.js`
```js
createCameraRig(camera) -> rig
rig.update(dt, flight, { shake /* 0..1 trauma */, fovPunch /* extra degrees, decays in fx */ })
```
Sets camera position, orientation (FPV camera, slight uptilt, extra bank lean), FOV (speed + boost kick), shake.

`src/ui/debugPanel.js`
```js
createDebugPanel(game) -> { toggle(), visible, update(dt) }
```
DOM panel listing every `TUNING` section with sliders / number inputs (ranges from `TUNING_META` or
guessed), live FPS and flight readouts, "copy JSON", "reset", persistence in localStorage.

## Enemies and combat (enemy agent)

`src/enemies/types.js` exports `ENEMY_TYPES` (plain data per type: name, radius, hp, speeds, damage,
score, behaviour parameters) for: `scout`, `kamikaze`, `bomber`, `splitter`, `swarmlet`, `carrier`
(boss), plus `carrierPod` if pods are separate entities.

`src/enemies/manager.js`
```js
createEnemyManager(game) -> enemies
enemies.list            // Enemy[]: alive enemies only, same array instance for the whole run
enemies.bombs           // Bomb[]: { pos, vel, radius, alive, mesh }
enemies.aliveCount      // number of alive enemies (not bombs)
enemies.spawn(typeId, pos, opts) -> Enemy     // opts: { target?: Target, vel?: Vector3, parent?: Enemy }
enemies.update(dt)
enemies.damage(enemy, amount, cause, info) -> boolean   // true if it died
enemies.kill(enemy, cause)   // cause: 'ram' | 'impact' | 'crash' | 'split' | 'despawn'
enemies.clear()

Enemy = { id, type /* typeId */, def /* ENEMY_TYPES[type] */, pos, vel, prevPos, quat, radius,
          hp, maxHp, alive, age, target /* Target|null */, state /* string */, isBoss, mesh /* Object3D|null */ }
```
Meshes: when `game.scene` exists, the manager calls `createEnemyMesh(typeId)` from
`src/enemies/models.js` (lead owns it), adds it to the scene, copies `pos`/`quat` to it every update,
calls `mesh.userData.tick?.(dt, enemy)`, and removes it on death. In node tests there is no scene
and `mesh` stays null. Bombs use `createBombMesh()` from the same file.

`src/enemies/ai.js`: steering behaviours and the per-type brains (pure functions over enemy state
plus `game.world`, `game.player`), unit-testable without a scene.

`src/combat/collision.js`: pure helpers, for example `sweptSpheres(p0, p1, r0, q0, q1, r1) -> t|null`
(two moving spheres over one step), `sphereVsTarget(...)` (targets are upright cylinders: `pos`,
`radius`, `height`).

`src/combat/combat.js`
```js
createCombat(game) -> combat
combat.update(dt)              // player-vs-enemy rams, player-vs-building, enemy-vs-target impacts
combat.getAimAssist(out) -> Vector3   // acceleration (m/s^2) nudging the player toward the best enemy; zero if none
combat.lock                    // Enemy|null currently favoured by aim assist (HUD shows the RAM cue on it)
```
Ram resolution: closing speed >= `ramMinSpeed` → `enemies.damage(enemy, boosting ? 2 : 1, 'ram')`,
emit `ram`, small hull cost, the player keeps most of their speed. Below that speed → emit `bump`,
bigger hull cost via `player.damage`, both get knocked apart (`flight.applyImpulse`). Enemy reaching
its target → `systems.defense.damageTarget(target, def.damage, pos, enemy)` then `kill(enemy, 'impact')`.

## Systems (systems agent)

```js
createDefense(game) -> defense
defense.damageTarget(target, amount, pos, source) -> boolean destroyed
defense.damageArea(pos, radius, amount, source)      // splash, linear falloff, hits every target in range
defense.integrity(siteId) -> 0..1                    // 'village' | 'plant' | 'relay'
defense.sites   // { village: { integrity, alive, total, underAttack /* bool, recent damage */ }, plant: {...}, relay: {...} }
defense.update(dt), defense.reset()

createWaves(game) -> waves
waves.index        // 0 before the first wave, then 1, 2, 3...
waves.state        // 'idle' | 'countdown' | 'active' | 'clear'
waves.countdown    // seconds until the next wave starts (during 'countdown')
waves.remaining    // enemies still to spawn in this wave + enemies alive
waves.current      // { index, name, boss } | null
waves.start(), waves.update(dt), waves.reset(), waves.skip()

createBattery(game) -> battery     // writes game.player.battery (0..1)
battery.update(dt), battery.reset()

createSignal(game) -> signal       // writes game.player.signal (0..1)
signal.quality, signal.range, signal.lostFor   // seconds spent at zero signal
signal.update(dt), signal.reset()

createScore(game) -> score
score.score, score.combo /* multiplier, 1 = none */, score.comboTimer /* 0..1 remaining */,
score.kills, score.best, score.stats /* { byType, rams, boostedRams, lostDrones, wavesCleared, time } */
score.update(dt), score.reset()
```

## Events

Emit with `game.events.emit(name, payload)`. Positions are `THREE.Vector3` and may be reused by the
emitter after the call returns: **copy if you keep them**.

| Event | Payload | Emitted by |
|---|---|---|
| `game:start` | `{}` | main |
| `game:over` | `{ reason: 'plant' \| 'village', stats }` | defense (stats filled by main) |
| `game:pause` / `game:resume` | `{}` | main |
| `wave:countdown` | `{ index, seconds, boss }` | waves |
| `wave:start` | `{ index, name, boss, count }` | waves |
| `wave:clear` | `{ index, integrity: { village, plant, relay } }` | waves |
| `enemy:spawn` | `{ enemy }` | enemies |
| `enemy:killed` | `{ enemy, cause, pos, byPlayer }` | enemies |
| `enemy:split` | `{ enemy, children }` | enemies |
| `enemy:dive` | `{ enemy, target }` (a kamikaze commits to its dive) | enemies |
| `ram` | `{ enemy, pos, speed, damage, killed, boosted }` | combat |
| `bump` | `{ enemy, pos, speed }` | combat |
| `bomb:drop` | `{ pos, enemy }` | enemies |
| `bomb:explode` | `{ pos, radius }` | enemies |
| `target:damaged` | `{ target, amount, pos, source }` | defense |
| `target:destroyed` | `{ target, pos }` | defense |
| `site:critical` | `{ site }` (integrity fell below 50%, once per site) | defense |
| `player:damaged` | `{ amount, hull, cause }` | player |
| `player:destroyed` | `{ cause, pos }` | player |
| `player:select` | `{}` (waiting for pad choice) | player |
| `player:launch` | `{ pad, index }` | player |
| `battery:low` / `battery:critical` | `{ level }` | battery |
| `signal:weak` / `signal:lost` / `signal:restored` | `{ quality }` | signal |
| `score:add` | `{ points, label, pos, combo }` | score |
| `fx:shake` | `{ amount }` (0..1 trauma to add) | anyone |
| `fx:hitstop` | `{ duration }` (seconds) | anyone |
| `ui:start` / `ui:resume` / `ui:restart` | `{}` | menus |
| `ui:toast` | `{ text, kind }` (kind: info, warn, good, bad) | anyone |

## Themes (lead)

`game.theme` is one of the art themes in `src/world/theme.js`. HUD and menus must take every colour,
font and line weight from `game.theme.hud`:
```js
theme.hud = { col, enemy, accent, warn, font /* CSS font-family */, weight, lw /* line width */,
              glow /* px, 0 = none */, outline /* colour or null */, osd /* true = blocky analog-goggle text style */, panel /* rgba fill */ }
```
Until the theme file exists, fall back to:
`{ col: '#ffffff', enemy: '#ff5a4a', accent: '#ffd24a', warn: '#ffb020', font: '"Segoe UI", system-ui, sans-serif', weight: 600, lw: 1.5, glow: 0, outline: null, osd: false, panel: 'rgba(20,30,40,.35)' }`.

The menus are the exception: they keep one look (white condensed italics, logo orange for what is selected, corner
brackets) over every art theme, set in `src/ui/ui.css`. Sizes are in rem, scaled to the window; phones and tablets get
their own layouts at the end of that file (sideways: `max-height: 520px`, upright: `orientation: portrait`). Mission
pictures are `src/ui/img/scenes/<mission id>.jpg`, 640x360.

## Testing and tooling

- Unit tests: `tests/unit/<module>.test.js`, Node's built-in runner (`node:test`, `node:assert/strict`).
  Run with `node --test tests/unit/`. Keep them fast and deterministic (seeded RNG).
- Browser check from the command line (headless Edge, own server on a free port):
  `node tools/shot.cjs <page> <out.png> [--w 1280 --h 720] [--wait "window.__ready === true"] [--script file.js] [--ms 500]`
  Use paths **without a leading slash** (Git Bash rewrites them), e.g. `dev/flight.html`. Put screenshots in
  `test-output/` (git-ignored) and look at them. The page should set `window.__ready = true` when loaded.
- If you want an isolated sandbox page for your module, create it under `dev/` with this import map:
  `<script type="importmap">{ "imports": { "three": "../vendor/three/build/three.module.js", "three/addons/": "../vendor/three/addons/" } }</script>`
- Headless has no real mouse: expose what a script needs on `window` in your dev page and drive it with `--script`.

## File ownership

| Files | Owner |
|---|---|
| `index.html`, `src/main.js`, `src/config.js`, `src/core/events.js`, `src/core/math.js` | lead |
| `src/world/*` (terrain, layout, targets, props, sky, theme), `src/fx/*`, `src/enemies/models.js`, `src/player/player.js` | lead |
| `src/player/flight.js`, `src/player/camera.js`, `src/core/input.js`, `src/ui/debugPanel.js`, `dev/flight.html`, `tests/unit/flight.test.js`, `tests/unit/input.test.js` | flight agent |
| `src/enemies/types.js`, `src/enemies/ai.js`, `src/enemies/manager.js`, `src/combat/*`, `dev/enemies.html`, `tests/unit/enemies.test.js`, `tests/unit/ai.test.js`, `tests/unit/collision.test.js`, `tests/unit/combat.test.js` | enemy agent |
| `src/systems/*`, `tests/unit/defense.test.js`, `tests/unit/waves.test.js`, `tests/unit/battery.test.js`, `tests/unit/signal.test.js`, `tests/unit/score.test.js` | systems agent |
| `src/audio/*`, `dev/audio.html` | audio agent |
| `src/ui/hud.js`, `src/ui/menus.js`, `src/ui/ui.css`, `dev/hud.html` | UI agent |
| `tests/bot.cjs`, `README.md` | test agent (later) |
