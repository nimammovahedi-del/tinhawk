# Tinhawk

An original browser 3D game. You fly a first-person interceptor drone and **ram** incoming hostile
drones out of the sky before they reach a village, a power station and a radio relay in a fictional
mountain valley. Built with Three.js, plain ES modules, no build step.

Everything in the game is fictional and generic: no real places, factions or conflicts.

## Play

1. Double-click `start.bat` (or run `npm start`). It starts a tiny local web server and opens
   <http://localhost:8080>.
2. Choose **Campaign**, pick a mission, read the short briefing and press **Launch**.
3. Click the game to capture the mouse. You start on the ground at a launch pad: press **E** to arm,
   then hold **Space** to lift off.

The game must be served over http (browsers block ES modules from `file://`), which is all
`start.bat` does. Node.js is the only requirement; there is nothing to install or build to play.

### Controls (default "angle" mode)

| Action | Keyboard + mouse | Gamepad | Touch |
|---|---|---|---|
| Arm / disarm | E or Space (Enter also arms) | A (or Back / R3) | tap CLIMB or ARM |
| Lift off / climb | hold Space | hold A | hold CLIMB |
| Mute sound | N | (pause menu) | pause menu |
| Forward / brake | W / S | RT / LT, left stick | left stick |
| Steer | mouse | right stick | drag right thumb |
| Strafe | A / D | left stick X | left stick X |
| Boost | Shift | X or RB | hold BOOST, or push the left stick out |
| Descend / land | C or Q | B or LB | hold DESC |
| Angle / acro mode | M | L3 | Settings |
| Camera view (FPV, chase, high chase, cinematic, top-down) | V | d-pad down | CAM |
| Pick a launch pad | 1 / 2 / 3 | d-pad | PAD buttons |
| Flip back over after a bad landing | hold E | hold Back | hold ARM |
| Self-destruct and take a spare airframe | hold R | hold Y | hold SPARE |
| Pause | Esc or P | Start | II button |

In **angle** mode the drone holds its height and levels itself; the mouse points where you want to
go and a small diamond on the display shows your aim when it leads the nose. **Acro** mode is rate
control like a real FPV quad: W / S (or the trigger) is throttle, A / D roll, the mouse or arrows
pitch and yaw, and arming is its own press (E or Enter). Settings has camera uptilt, rates, expo,
a rigid camera, mouse-roll for acro, and a setup page that maps the sticks of a gamepad or a radio
plugged in over USB. On a phone or tablet (held sideways) thumb sticks appear wherever your thumbs land, with CLIMB, DESC, BOOST and ARM buttons on the right; Settings > Touch controls turns them on or off. The full tables for your mode are under **Controls** in the title and pause menus.

### The campaign

Eight missions and an endless mode, each starting from a cold launch on a pad:

| # | Mission | What you do |
|---|---|---|
| 1 | First Light | Pre-flight, a ring course through the valley, your first scouts, a landing |
| 2 | Crosswind | Defend two sites in a gale while the wind keeps turning |
| 3 | Iron Road | Escort a convoy along the valley road and over Brindle Bridge |
| 4 | Static | Hunt the jammers that are cutting your video link, in the rain |
| 5 | Night Shift | Keep Kessler Power Station alive until dawn; land to swap packs and restart it after the blackout |
| 6 | Kestrel Gap | Runners break for the gorge, the river, the hills or the lake: hear the call and cut them off |
| 7 | Storm Front | Armoured raiders come in low over the lake in a thunderstorm; dive on them |
| 8 | Carrier Down | A three-act fight against a shielded carrier and its escort |
| | Long Watch | Endless waves over all three sites, with time of day moving on |

### Races and arcade

Always open, on both maps: pick a map in **Play**, then the **Races** or **Arcade** tab.

- **Races** (R1 to R4 on each map): ring courses built from the map's own routes. River run, gorge climb
  (up, a hairpin at the top, back down), road rally, and a two-lap circuit round the sites. The clock starts
  at ring 1; the display shows your split against your best at every ring; medals are times. Your best run is
  kept in the browser and flies beside you as a pale ghost next time.
- **Arcade** (A1 to A5 on each map): **Blitz** (three minutes of raiders, kills inside 5 s chain up to x5),
  **Pursuit** (runners break along the routes, each catch adds 25 s, three escapes end it), **Duel** (hunters
  one at a time, each sharper, four minutes), **Free Flight** (no enemies, no clock; land on a pad to finish) and
  **Salvo** (six salvos of long-range one-way drones; one warhead sets off the next).

`?mission=rv1` to `rv4` and `rc1` to `rc4` start a race, `av1` to `av5` and `ac1` to `ac5` an arcade mode.

Missions are seeded, so attack directions, routes and emitter positions change between tries, and
the director adjusts pressure to how you are doing. Each mission ends in a debrief with a rating,
a bronze, silver or gold medal and what was missing for the next one. After three failed tries the
next mission unlocks anyway and a reduced-threat option appears.

### How it works

- **Ram to kill.** There are no guns. Hit an enemy at speed and it is a ram; a boosted ram does more.
  Touching one slowly is a bump that hurts you instead. Armoured raiders shrug off slow hits: dive
  or boost above the speed the display shows, or hit them from behind or above.
- **Eleven enemy types**, each a different flying problem: scouts weave, kamikazes wind up and
  dive, bombers make runs and leave, splitters burst into swarms unless you get them first, jammers
  degrade your link, hunters lock on to you (break hard when the tone speeds up), couriers run
  routes, heavies are armoured, and the carrier launches pods and escorts.
- **Battery and airframes.** Flying drains the pack, boosting faster, and voltage sags under load.
  Land on any friendly pad for a pit stop: about seven seconds for a fresh pack and repairs (quicker after a soft landing). A crash, an
  empty pack or a lost link costs an airframe; missions give you a limited number.
- **Signal** comes from the relay mast and from repeaters at the forward pads. Fly far away or low
  behind hills and the feed fills with static.
- **Piloting bonuses** pay for flying well: under the bridge, low along the river trench, the gorge
  run, tight gaps, high-g turns, clean landings and fast scrambles. They refill boost, and repeats
  pay less, so variety beats farming.
- **Weather matters.** Wind pushes you and shifts, rain and mist cut visibility, lightning can hit
  a drone flying high in the open, and night missions are flown by lamp light and running lights.

### The look and the world

The game's look is **B, the gritty analog FPV feed**: a valley seen through a goggle camera with
scanlines, grain and static, and a display laid out like a real goggle on-screen display (link
quality, cell voltage, mAh, flight timer, speed and altitude, horizon, heading, home arrow). The
title screen can switch to three other looks (A low-poly sunrise, C bright toon, D dusk neon)
between missions. Settings has comfort options for camera shake, feed effects, flashes and display
size, and a Low quality level that turns shadows off.

The valley is generated in code, with no image or model files: a village, a power station, a relay
hill, a river trench with a road bridge, a weir and a footbridge, a lake, a rock gorge with a pass
gate, farms and three forward launch sites, filled with trees, hedgerows, fences, vehicles, street
lamps, traffic and ground clutter. All sound is synthesised at run time.

## Tuning the feel

Open the game with `?dev=1` and press **F1** for the tuning panel (it is off in normal play). Every tunable number (flight, camera, combat, enemies,
waves, battery, signal, score, effects, post-processing, audio) is a live slider. Changes are saved
in the browser, "copy JSON" exports them, "reset" restores the defaults in the source.

Useful URL options: `?mission=m1` to `m8` or `endless` (start at once), `?seed=7`, `?unlock=1` (open every mission),
`?theme=A|B|C|D`, `?conditions=dawn|day|clear|haze|windy|rain|storm|dusk|night|stormnight`, `?bot=1` (the
autopilot flies), `?cam=x,y,z,yaw,pitch` with `?hud=0` (free camera), `?quality=low`, `?pr=1` (pixel ratio cap).

## Tests

```
npm install          # once, only needed for tests: three + puppeteer-core as dev dependencies
npm test             # about 340 unit tests: flight, input, collisions, AI, combat, systems, missions, balance
npm run bot          # headless bot: the autopilot plays for 90 s in Edge/Chrome
node tests/bot.cjs --secs 90 --mission m3
```

The bot test launches the real game headless, lets the built-in autopilot fly, and fails on any
console or page error, a stalled simulation, a failed launch, or low average FPS. It writes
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
src/player/           flight model, FPV camera rig, ground start, landing and pit stops, autopilot
src/missions/         mission director, the eight missions and endless mode, campaign progress, routes
src/enemies/          enemy types, steering AI, manager, models
src/combat/           swept collision helpers, ram / bump / impact resolution, aim assist
src/systems/          defense (building hp), waves, battery, signal, score, piloting skill bonuses
src/fx/               explosions, smoke, hit-stop, shake, post-processing (static, scanlines, bloom)
src/audio/            WebAudio synthesized sound (no audio files)
src/ui/               HUD canvas, menus, debug panel
tests/unit/           node:test unit tests        tests/bot.cjs   headless bot test
tools/                static server, screenshot helper
dev/                  sandbox pages for individual modules
docs/DESIGN.md        design, locked scope, stretch list
docs/ARCHITECTURE.md  module contracts and event catalogue
docs/CAMPAIGN.md      campaign design          docs/JUDGING.md, docs/JUDGE_LOG.md   review panel protocol and results
vendor/three/         Three.js r187 (MIT), vendored so the game runs offline
```

## Credits

Three.js (MIT license) is vendored under `vendor/three/`. Everything else, including all sound, is
generated by the code in this repository.

## Known weak spots

Found by the blind judge panel and the testers (`docs/JUDGE_LOG.md` has every round and score) and not yet fixed:

- Mission 8 (Carrier Down) is the hardest: the average test pilot wins about half its runs and the weak one none, also with Reduced threat for the average pilot. Mission 6 medal lines are close together, and mission 8 gold can still be won after losing three airframes.
- Long Watch (endless) lasts 16 to 20 minutes and ends around wave 10 to 12 whatever the skill: kamikaze hits on the power station decide it more than the pilot does.
- Broadleaf trees and bushes are smooth lumps up close; the river banks are bare; the lake shore and the gorge have empty stretches; there are few signs of life (vehicles, animals) at pilot height.
- Haze looks close to a clear day, and the far ridge is a flat pale band at dawn and in a storm.
- The under-attack alarm and the site klaxon are still the most alike pair of alerts. Nobody has listened to the sound: every audio number comes from offline renders.
- At 400 m by day some enemy beacons are hard to tell apart by colour alone (swarm and scout, hunter and jammer, heavy and kamikaze).
- `?mission=`, `?unlock=1` and `?assist=1` work without `?dev=1`. Gamepad buttons cannot be rebound (keys can, on the Controls page).
- Balance numbers come from scripted test pilots. They now react slower at night, in rain and under jamming, but they are still not people.
