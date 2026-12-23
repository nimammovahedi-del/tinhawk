# Campaign update: design and contracts

Read `docs/DESIGN.md` and `docs/ARCHITECTURE.md` first. This file adds the **campaign update** and wins
where it differs. Ground rules from ARCHITECTURE.md still hold (plain ES modules, no build step, files
with unit tests must import in Node, tuning through `registerTuning`, everything fictional and generic,
no allocations in hot paths, do not run `git`, do not `npm install`).

## What the player asked for

"At least 7 different missions, each starting from being launched from the ground. Invest heavily in
developed graphics, world building / design of the environment, controls with realistic and rewarding
physics and piloting skill, and dynamic challenges." The look is theme **B** (gritty analog FPV feed with a
goggle-style OSD); themes A, C, D only have to keep working.

So the four pillars of this update:

1. **Missions.** 8 scripted missions plus the old endless mode. Every run starts with the drone sitting on
   the ground at a launch pad: arm, spin up, lift off.
2. **Piloting.** A force-based quadcopter you can feel: thrust, gravity, drag, energy in dives and climbs,
   wind and gusts, ground effect, battery sag. Skill is rewarded: low flying, threading gaps, dive rams,
   clean landings to recharge.
3. **World.** A valley with places worth flying through: a river trench with a bridge to fly under, a lake,
   a gorge through a mountain massif, forward launch sites, traffic and life, solid scenery you can hit.
4. **Dynamic challenges.** Missions react: random attack axes, events (gust fronts, jamming, power cuts,
   reinforcements), an adaptive director, optional objectives, enemies that hunt the player.

## The valley (lead, already in the code)

`src/world/terrain.js` now exports designed features next to `heightAt`:

- `WATER_LEVEL` (-7): the river and the lake lie in a trench below the valley floor.
  `surfaceAt(x, z)` = ground or water surface, `waterDepth(x, z)`.
- `RIVER`: dense centreline `[[x, z, s], ...]` north to south ("the Cut"), `riverDist(x, z, res?)`,
  `riverHalfAt(s)`. The trench is about 130 m wide at the top with water about 60 m wide, 9 m below the fields.
- `LAKE` (Lake Marrow, south-east), `lakeField(x, z)` (< 1 inside).
- `GORGE`: floor centreline of **Kestrel Gap**, a winding gorge about 900 m long through a new north-east
  massif (walls over 100 m). `gorgeDist`, `gorgeFloorAt(s)`. Mouth near (470, -400), exits the play area near (900, -990).
- `POST`: flat hilltop (72 m) on the west shoulder of the gorge for the forward launch site.

`src/world/layout.js`:

- `LAYOUT.bridge = { x, z, axis, rotY, length: 132, width: 12, deckY: 2.2, clearance: 8 }`: the road bridge over
  the trench between the village pad and the plant pad. Flying under it is a skill moment.
- `LAYOUT.sites.bridge` (`extra: true`) and `world.extraTargets`: three bridge-span targets (`site: 'bridge'`,
  `kind: 'bridge'`). Extra sites are only defended when a mission calls `world.enableSite('bridge')`.
- `LAYOUT.forwardPads`: `pad-d` FARM STRIP (west fields), `pad-e` KESTREL POST (on `POST`), `pad-f` LAKESIDE.

`world` (src/world/world.js) data API:

```js
world.targets        // Target[] defended in THIS run (base sites + enabled extra sites). Same array all session.
world.baseTargets, world.extraTargets, world.allTargets
world.pads           // Pad[] the player may deploy from right now (1..3 entries, keys 1..3). Same array all session.
world.allPads        // all six pads
world.setActivePads(ids | null)        // null = the three home pads
world.enableSite(siteId, on = true)
world.reset()        // full hp, base targets, home pads, clears actors
world.heightAt(x, z), world.surfaceAt(x, z), world.waterDepth(x, z), world.waterLevel
world.setConditions(id, seconds)       // mission weather, ids in theme.js CONDITIONS:
                                       // dawn day clear haze windy rain storm dusk night stormnight
world.weather        // { id, rain 0..1, lightning 0..1, gust 0..1, wind m/s, vis } eased every frame
world.windAt(pos, out) -> Vector3      // air velocity at a point: steady wind + rolling gusts (deterministic)
world.wind           // steady wind vector (legacy)
world.sky.flash(amount)                // lightning: lights sky and ground for a moment
world.sky.mood       // .night 0..1, .fog, ...
world.actors         // see Actors (world agent)
world.obstacles      // see Obstacles (world agent)
world.routes         // named routes for missions (world agent)
world.landmarks      // named places for missions and HUD (world agent)
```

## Game flow (lead, `src/main.js`)

- `game.mode`: `'campaign' | 'endless'`. `game.state`: `'menu' | 'playing' | 'paused' | 'debrief' | 'gameover'`.
- `game.mission`: the mission director (below). `game.campaign`: progress store. `game.systems.skill`.
- `game.settings = { flightMode: 'angle'|'acro', sensitivity, invertY, quality: 'high'|'low', shadows, volume, assist: 0..1 }`,
  persisted by main. Change one with `events.emit('ui:setting', { key, value })`; main emits `settings:changed { key, value }`.
- `game.startMission(id)` with id `m1`..`m8` or `'endless'`: resets everything, `game.mission.start(id)`,
  then `game.player.beginRun({ select })`. URL: `index.html?mission=m3` starts a mission directly
  (`&bot=1` lets the autopilot fly it, `&theme=B`).
- Sim step order: `player.update` → `enemies.update` → `combat.update` → `game.mission.update` (which runs
  `systems.waves.update` itself in endless mode) → `defense` → `battery` → `signal` → `score` → `skill`.
- End of a mission: the director emits `mission:complete` or `mission:failed` with `{ result }`. Main sets
  state `'debrief'`, calls `campaign.record(result)` and shows `menus.show('debrief', { result, next })`.
  Endless mode still ends with `game:over` and the `'gameover'` menu.
- UI events main listens for: `ui:launch { id }`, `ui:retry`, `ui:next`, `ui:menu { menu? }` (back to a menu,
  default `'title'`), `ui:start` (endless), `ui:resume`, `ui:theme`, `ui:volume`, `ui:setting`.

## Piloting (piloting agent)

Owns `src/player/*` (flight, camera, player, autopilot), `src/core/input.js`, `src/systems/battery.js`,
`src/systems/skill.js`, `src/ui/debugPanel.js`, `dev/flight.html`, their unit tests.

**Flight model.** Replace the commanded-velocity model with forces: thrust along the airframe's up axis,
gravity, quadratic drag (body more draggy flat-on than edge-on), a thrust-to-weight limit, angular rate
limits, ground effect near the surface, air mass velocity from `env.wind`, thrust scaled by `env.power`
(battery sag). Dives must gain real speed, climbs must cost it, a hard pull must load up g and bleed
speed. Two control modes over the same physics:

- `angle` (default, mouse and keyboard friendly): the pilot points the camera, a flight controller tilts
  the airframe and sets thrust to follow, with altitude hold when hands are off. It must stay as easy to
  pick up as today, but the momentum, the bank and the limits are real.
- `acro` (rate mode, for sticks): sticks command rotation rates, throttle is direct collective, no
  self-levelling. Mouse may steer rates too.

Keep the existing `flight` fields and add:

```js
flight.mode              // 'angle' | 'acro' (follows game.settings.flightMode; flight.setMode(m))
flight.armed             // motors running
flight.grounded          // resting on the ground / a pad
flight.thrust            // 0..1 collective actually applied (audio pitch, rotor blur)
flight.gLoad             // load factor in g (1 in level flight)
flight.airspeed          // speed relative to the air mass
flight.aglHint           // height above surfaceAt
flight.reset({ pos, yaw, pitch?, vel?, grounded? })   // grounded: true = sitting on the ground, disarmed
flight.arm(), flight.disarm()
flight.step(dt, controls, env)   // env: { assist?, authority?, wind?: Vector3 air velocity, power?: 0..1 }
flight.groundHit         // unchanged: { speed, normal } when the surface was touched this step
```

**Ground start and landing** (`player.js`). New states: `'ready'` (on the pad, on the ground; press
confirm / throttle up to arm, a short spin-up, then the pilot lifts off) and `'landed'` (touched down
gently, motors idle). `player.alive` is true in ready, launching, flying, landed. `'launching'` is the first
second after liftoff (invulnerable, as today).

```js
player.beginRun({ select })   // select true: pad menu first. Otherwise deploy on world.pads[0] straight away.
player.deploy(i)              // put the drone on the ground at world.pads[i], state 'ready'
player.airframes              // drones left, Infinity by default; the director sets it. At 0 a loss emits 'player:out'.
player.onPad                  // Pad | null while grounded on a pad
```

A redeploy after a loss also starts on the ground (keep it quick: about 2 s from deploy to airborne for a
pilot who throttles up at once). Landing on any active pad recharges the battery and repairs the hull over
a few seconds (a pit stop that costs time but saves an airframe). Hard landings damage or destroy.
Water (`world.surfaceAt`) is fatal like the ground. Check `world.obstacles.hit(prevPos, pos, radius)` each
step: `soft` obstacles (tree canopies) cost hull and speed, hard ones follow the crash speed rules.

Events: `player:ready { pad, index }`, `player:armed {}`, `player:takeoff { pad }` (also emit the legacy
`player:launch { pad, index }` at liftoff), `player:landed { pad, speed, quality }` (quality 0..1),
`player:recharge { battery, hull }` while pitting, `player:out {}`, `player:mode { mode }`.
`player:destroyed` causes add `'water'`, `'obstacle'`, `'hunter'`.

**Battery** (`battery.js`): drain follows real power use (thrust, boost), exposes `battery.sag` 0..1 for
`env.power`, recharges while landed on a pad. Missions may set `battery.capacityScale`.

**Skill bonuses** (`skill.js`): watch the flight and emit `skill:bonus { kind, points, label, pos }`.
Ideas: `lowpass` (sustained fast flight a few metres up), `threadgap` (through an `obstacles` gap, between
the cooling towers, under power lines), `underbridge`, `gorgerun` (full gorge without throttling back),
`diveram` / `headon` / `boostram` / `highg` on a ram, `butter` (soft pad landing), `chain`. `skill.stats`
counts them per run. The missions agent's score module adds the points; do not add score here.

**Autopilot** (`autopilot.js`): the bot must arm, take off, fly the new physics, avoid terrain, water and
`world.obstacles`, ram, and keep working in every mission (follow `game.mission.markers` when there is
nothing to ram, land to recharge when low). The headless bot test depends on it.

**Input**: keep `controls`, add `controls.arm` (edge), `controls.modeToggle` (edge), `controls.throttle`
(0..1 absolute, from a gamepad trigger or stick in acro), honour `game.settings.sensitivity / invertY`.

**Camera**: real FPV camera feel (camera uptilt, the horizon rolls when you bank, prop-wash shake, ground
rush), without making mouse aiming seasick. On the ground the view sits on the pad looking down the rail.

**Targets from the judge panel (round 0, FPV-pilot judge).** A 5 inch freestyle quad, slightly tamed:
thrust-to-weight 5:1 (6.5:1 on boost), hover throttle 28 to 35 % in acro, level top speed 40 to 45 m/s,
boost 55 to 60 m/s, vertical dive 60 to 65 m/s, 0 to 100 km/h in 1.3 to 1.6 s, angle tilt limit 55 deg,
acro rates up to 670 deg/s, a full-throttle 80 deg bank at 40 m/s holds about 4.5 g and bleeds speed.
The camera is fixed to the airframe with uptilt (rigid in acro; in angle the view carries most of the
bank and a pitch dip under acceleration; `settings.rigidCam` makes angle rigid too). Airmode. Prop wash
is physics (wobble and lost authority in slow vertical descents). Arming needs low throttle and a level
drone (`player:armfail`). Touchdown limits decide butter / bounce / tip-over; a tipped drone can be
flipped back (`'flipped'` state). Battery: loaded voltage sags on punches (`battery.voltage / amps / mah`),
160 to 200 s of mixed flight. Skill pays in resources as well as points (boost refill, faster recharge,
combo time) with firm thresholds and cooldowns.

## Missions and systems (missions agent)

Owns `src/missions/*`, `src/systems/defense.js`, `waves.js`, `signal.js`, `score.js`, their unit tests,
`tests/unit/missions.test.js`.

`src/missions/missions.js`: `MISSIONS` (8), `ENDLESS`, `missionById(id)`. Each mission:

```js
{ id, index, name, tagline, briefing: [paragraphs], conditions, pads: [padIds, launch pad first],
  sites: [siteIds that can lose the mission], airframes, batteryScale?, par: { time, score },
  medals: { bronze, silver, gold },            // score thresholds
  objectives: [{ id, text, kind: 'primary' | 'bonus' }], phases / script ... }
```

`src/missions/director.js`: `createMissionDirector(game) -> mission`

```js
mission.def                 // active mission data (ENDLESS in endless mode) | null
mission.state               // 'idle' | 'prelaunch' | 'active' | 'complete' | 'failed'
mission.phase               // { id, name, index, count } | null
mission.objectives          // [{ id, text, kind, state: 'hidden'|'active'|'done'|'failed', progress: 0..1|null, count: '2/5'|null }]
mission.markers             // [{ id, kind: 'objective'|'friendly'|'threat'|'waypoint'|'gate'|'land', pos: Vector3, label, radius? }]
mission.timer               // { label, seconds, warn } | null   (a countdown the HUD shows)
mission.comms               // [{ from, text, kind, t }] recent radio lines, newest last (HUD shows the last one or two)
mission.intensity           // 0..1 how hard the director is pushing (audio / music)
mission.time                // seconds since mission start
mission.start(id), mission.update(dt), mission.reset(), mission.skipPhase()
mission.result              // { missionId, success, reason, score, medal: null|'bronze'|'silver'|'gold', time,
                            //   integrity: { siteId: 0..1 }, objectives: [...], stats: {...score.stats, skill: skill.stats} }
```

`mission.start(id)` configures the world itself: `world.setConditions`, `world.setActivePads`,
`world.enableSite`, actors, `player.airframes`, signal sources. The first phase of every mission is
**prelaunch**: the player is on the pad; nothing hostile arrives until `player:takeoff` (plus a grace period).

Events: `mission:start { mission }`, `mission:phase { phase }`, `mission:objective { objective }` (state
changed), `mission:comms { from, text, kind: 'info'|'warn'|'good'|'bad' }`, `mission:event { id, ... }`
(dynamic events: `gustfront`, `jamming`, `powercut`, `reinforcements`, `lightning-strike`, ...),
`mission:complete { result }`, `mission:failed { result }`.

`src/missions/campaign.js`: `createCampaign() -> { list() -> [{ id, index, name, tagline, unlocked, medal, best, done }],
isUnlocked(id), record(result), next(id) -> id|null, reset() }` (localStorage, guarded for Node).
A mission unlocks when the one before is complete.

**The eight missions** (the script details are yours; keep the spine):

| # | Name | Conditions | Launch | Core idea |
|---|---|---|---|---|
| 1 | First Light | dawn | pad-a | Pre-flight, lift off, fly a short gate course (bonus: under the bridge), first scouts, land back on the pad. Teaches arm, takeoff, ram, landing. |
| 2 | Crosswind | windy | pad-d | Hold the western farms and the village in a gale. Scouts and kamikazes from attack axes chosen at run time. Gust fronts. |
| 3 | Iron Road | day | pad-a, pad-d | Escort a truck convoy along the main road and over Brindle Bridge to the plant gate. Bombers go for the bridge, hunters go for you. The convoy stops when threatened. |
| 4 | Static | rain | pad-c | Jammers roam the valley and shrink the control link. Hunt them down while swarms press Relay Hill. |
| 5 | Night Shift | night | pad-b | Defend the power station in the dark: nav lights, searchlights, a power cut when the substation is hit. Tight battery: land to recharge. |
| 6 | Kestrel Gap | dusk | pad-e | A courier drone runs for the gorge with escorts. Catch it before it clears the pass. A second runner takes the river trench under the bridge. Route picked at run time. |
| 7 | Storm Front | storm | pad-f, pad-c | Armoured raiders that only fall to a fast ram, in heavy gusts and lightning. Limited airframes. |
| 8 | Carrier Down | stormnight | pad-a, pad-b, pad-c | The finale: carrier, escorts, jammers, all three sites, three phases. |

**Changes from the judge panel (round 0, game-designer judge).** Every mission states WIN, FAIL and a
target length. M2 defends two spread-out sites (village and the extra site `farms`, Hollin Farm) and the
wind shift moves the attack axis. M5: a substation hit blacks out the plant; land on pad-b to restart it.
M6: conditions `dusk`, pads pad-e and pad-b, the route is announced before the runner commits, the gorge
run ends at a lit pass gate 650 to 740 m in; signal repeaters are not line-of-sight tested. M7: raiders come
in low over Lake Marrow, LAKESIDE is the forward intercept, defend the relay. M8: the carrier comes through
Kestrel Gap, follows the river over the bridge and ends over a site in the dark. Limited airframes after
M1; medals from objectives, integrity, time, airframes left and skill, not kill count; the director is
scales group sizes between 0.6x and 1.4x (each mission can narrow that with `adaptive { min, max }`),
adds or drops whole small groups and shifts event cadence by up to 35 %, and does not adapt in the final
phase. Round 2: escalation only in phases the pilot has to finish and only while he makes no progress; an
optional ELITE hunter for a pilot winning easily (rating bonus outside the maximum); a breather after the
second airframe lost; stragglers called LAST and sent home; all logged in `mission.adaptLog`. Hot launches with a `scramble` bonus
in M3, M5, M8. Heavy armour is gated on the player's own speed. Hunters lose lock on a player low in the
trench or gorge. The water level is -11 with steep banks; the gorge is a real pass.

**Round 2 (missions fix, balanced with the honest pilots in `tests/pilots.mjs` + `tests/pilot-ai.mjs`).**
Rules: M1 has a 12-minute limit (clock shown for the last two) and gentle scouts, two alive and six in all.
M2 needs two of four raids broken (hit or down one drone of each). M3 needs two raiders downed, the
convoy waits for its escort (within 1 km) and gets one free push, plus one more per drone downed, and the
delivery window is 8:00. M5: a dark plant at dawn fails, and the restart can be needed twice. M6: stop two
of four runners, and the courier offsets are `[-16,-14,-12,-10]`. M7: three heavies may leak; a heavy
reaching its route end escapes for 14 relay hp; teaching heavies take one dive. M8: the carrier has 5 hits,
pods have 1, and there are six airframes. Every hard limit shows a clock for its last 90 s (`limitWarn`).
Mission fields: `siteDamage` (scale on attacks on sites), `rateTime(M) -> { label, frac, tip }` (a
player-driven rating part in place of time), `tips { reason }`, `objectiveText { id }`, `elite: false`,
`straggle: false`, and per-phase `escalate: false` / `straggle: false`. Medals: bronze 0.5, silver 0.66,
gold 0.78 of the rating maximum (hidden objectives excluded).
Result: `missed [{ part, have, need, tip }]`, `nextMedal`, `tip`, `assist`, `assistText`, `skipped`, `adapt`
(a copy of `mission.adaptLog`). Campaign: `attempts(id)`, `fails(id)`, `offerAssist(id)`; after three
fails the next mission unlocks; `campaign.assist = true` (or `?assist=1`) plays the next run at 0.75x
enemy counts and site damage, capped at silver. `record()` ignores skipped runs.

Plus `endless` ("Long Watch"): the existing wave mode, with the new enemy types mixed into later waves.

**Round 3.** M8: the carrier launches far less often (dive drones 3x, packs 3x, hunters 4x the type interval),
so stripping pods in the river phase is the job. Its bombardment starts 9 s after it parks and ramps from one
bomb every 9 s to one every 5 s, and every core hit stops it for 15 s, which the radio says.
Long Watch: the carrier's launch cadence is 2.5x slower in the first loop of twelve waves (0.5 less each loop,
`waves.carrierSlow`). Each standing building gets 8 % of max hp back when a wave is cleared
(`waves.clearRepair`). Harness: `runOne('endless', pilot, seed)` plays Long Watch in endless mode until
`game:over` and reports the wave, deaths and site damage by source.
Pilot model (`tests/pilot-ai.mjs`):
- Caution (average pilot): it does not follow a target below roof height plus 10 m near buildings.
- Perception (all pilots, `perception: false` turns it off):
  - Contacts are always known from the radar; one out of sight takes longer to pick out.
  - Sight range is 1100 m, scaled by weather visibility and rain, 0.7 at night.
  - Under heavy jamming only contacts within 250 m (or marked) can be worked.
- The terrain margin grows only in steep dives.

**Round 4.**
- `M.assist` (reduced-threat retry) now eases each mission's losing rule:
  - M6: runners are 15 % slower.
  - M7: five leaks allowed; heavies are 15 % slower and need 80 % of the armour speed.
  - M8: bombardment gap 2x; siege drone waves every 60 s, at most 2.
  - Every mission keeps the earlier 0.75x counts and site damage.
- M8 siege:
  - Parked, the carrier sends no hunters.
  - The siege hunter only comes for a pilot doing well.
  - Stripping a pod silences the guns for 20 s.
  - Low adaptation gives 1.5x the gap between bombs.
  - Every 20 s without progress Hearth names what is wrong (pods still on it, or the core not being hit, with the site's percentage).
- M1: ring two is a boost beat (bonus: pass it above 140 km/h).
- M4: an optional slow heavy (1 hp, 11 m/s, marked DIVE ON IT, bonus `dive`) crosses south of Relay Hill and leaves after 150 s.
- M3: two raiders downed is a bonus.
- A skipPhase run shows no medal.
- Medals: any win is at least bronze. Silver and gold are fixed points per mission (`MEDAL_POINTS`): silver above the best weak-pilot win, gold for the strong pilot's good runs.
- Long Watch:
  - Each cleared wave repairs standing buildings by `clearRepair` (0.5) x the share of that wave's enemies the pilot destroyed.
  - Dive-drone site damage is `kamikazeSite` (0.8), through `defense.sourceScale`.
  - `wave:milestone` fires every 3 waves, with a radio call.

**Dynamic director**: track pressure (site integrity, kills per minute, airframes lost) and adapt spawn
timing and counts within bounds; pick attack axes, routes and event timings with a per-run seed so no
two attempts play the same; fire `mission:event`s; give bonus objectives.

**Defense**: sites are dynamic (any `site` id present in `world.targets`; `defense.sites[id]` appears on
demand, `defense.addTarget(t)`, `defense.removeTarget(t)` for mission actors with hp). In campaign mode
defense does **not** end the game: the director decides failure from `def.sites`. In endless mode it emits
`game:over` as before. `target.mobile` targets move (`target.vel`).

**Signal**: `signal.addSource(pos, range)`, `signal.clearSources()` (repeaters at forward posts so the gorge
is flyable), `signal.jammed` 0..1 from enemies whose `def.jam` is set (`{ radius, strength }`), emits
`signal:jammed { level }`.

**Score**: listen for `skill:bonus` and add the points (`score:add` with the label), medals from the mission
thresholds, keep `score.stats`.

**Content round: pack 2, challenge cards, Long Watch.**

Mission pack 2 (`src/missions/pack2.js`):
- Missions m9..m14, registered into `PACK2`. `MISSIONS` stays the eight-mission campaign; `missionById` finds all.
- The pack opens once M4 is completed, all six at once.

| Mission | Idea |
|---|---|
| m9 Lamplight | Night convoy, no convoy marker (`def.escortSite`); Hearth calls the lights' position. |
| m10 Span | Four bomber runs at the bridge from new sides; three passes under the deck are a bonus. |
| m11 Dark Relay | `mission.active.radarDown` until three repeater pads are held 4 s each, and no threat markers. |
| m12 Two Fronts | Two driven carriers park over the village and the plant and bombard. |
| m13 Gauntlet | Time trial; `def.timeTrial`, and `def.timeWeight: 4` makes the clock part 4000. |
| m14 Duel | Three hunters of rising skill over the lake. |

Challenge cards (`src/missions/challenges.js`):
- c1..c8 with `kind: 'challenge'`, registered into `CHALLENGES`. They open after M1.
- Results carry `kind` and `stat` (`def.stat(M, ok)`, a short headline).

Campaign API:
- `list(pack = 1)`: rows also carry `pack`.
- `packs()` -> `[{ id, name, unlocked, lockText, total, done }]`.
- `challenges()` -> `[{ id, name, rule, tagline, length, unlocked, lockText, medal, medals, best, bestRating, bestTime, bestStat, attempts, done }]`.
- `next(id)` stays within a pack.
- `def.medalPoints = [silver, gold]` sets a definition's medal lines.

HUD contract:
- While `game.mission.active.radarDown > 0`, hide the radar and the threat markers. `land` markers stay; they are the repeater beacons.

### Long Watch rebuild

Why every pilot killed only 1.5 to 3 drones a wave (probed with honest pilots, `runOne('endless', ...)`):
- Scouts, dive drones and swarm packs are one-shot raiders: they die on impact with a site. They spawned as one bunch about 1,200 m out and hit within 30 to 40 s, so any pilot got one or two per bunch and the rest hit. Skill barely mattered.
- The average and strong pilots spent 25 to 35 % of a run chasing hunters across the valley, with almost no kills.
- The strong pilot lost 3 to 5 airframes a run to the plant's buildings, chasing raiders down among the roofs.
- Perception and the radio logic were fine with no mission markers. The pilots were not landing or pitting too much.

Pilot fixes (`tests/pilot-ai.mjs`, Long Watch only):
- `endlessBias`: a hunter more than 150 m away is not chased. The weak pilot, who picks the nearest target, still chases it.
- The smart pilot uses the rooftop caution the average pilot already has.

Mode changes (`src/systems/waves.js`, tuning `waves.*`):
- Streams: from wave 2, a scout, dive-drone or splitter group with no interval of its own comes in `streamGap` (7 s) apart. Swarm packs come half that apart. Each kill is a separate interception.
- Carrier:
  - Downing one repairs `carrierRepair` (35 %) of max hp on every standing building, emits `wave:carrierdown` and gets a radio line.
  - A stripped pod silences its launches for `podSilence` (22 s).
  - In the first loop it transits at `carrierApproach` (0.6x speed).
  - Once every pod is gone it stays on station for `exposedStay` (90 s), even past its raid time and the wave's safety timeout.
- Damage: `kamikazeSite` 0.6 and `siteScale` 2.0. Dive drones are the damage no pilot can stop much, so skill-dependent damage carries more weight.
- New types in the tables:
  - Decoy:
    - It comes with the bomber waves from Bomb Run on, 1 to 2 per real bomber.
    - It comes in 60 to 120 degrees off the bombers' bearing (`sector: 'bomber'`), skill 0.3 to 1.
    - It is not counted as met, downed or alive. It is not in the wave's start count or the repair share, and leftovers despawn at the clear.
  - Tether pair: 1 pair in Split Decision and Dive Bombers, 2 in Carrier Prime, skill 0.3 to 0.8 (`maxSkill`, `max` group caps).
  - Runner:
    - One each in Pincer and Full Spectrum, never more than one a wave.
    - It comes down `world.routes.convoy`, 9 m over the surface.
    - With no road published, it is skipped.

### Follow-up round: pack 2 tuning and the new enemy types

- **m11 Dark Relay:** blind raids while the radar is down, each sent at the site the pilot is furthest from, from beyond it (`blindRaid`): one bomber at 30 s, then pairs at 70, 110 and 150 s, and four dive drones at 230 s. A raid is only sent while the radar is still down, so restoring it early is the skill. Sites fail below 50 %.
- **m12 Two Fronts:**
  - A carrier with every pod stripped turns for home and counts as beaten. Killing a core is now the `cores` bonus.
  - On the way in a carrier launches only a swarm pack every 56 s; dive drones start once it parks.
  - The second carrier launches at 95 s and its bombs do 12 instead of 15.
- **New enemy types (never in M1 to M8; a unit test checks):**
  - m10: one decoy per bomber from run 3, 60 to 120 degrees off the run. Bonus `nodecoy`. Decoys are tagged apart, so they never hold a run open.
  - m9: no runner. A trial put one on the convoy road at 200 s; the trucks halted for it and Lamplight timed out (weak 0/6, average 3/6, strong 2/6), so it was taken out until a human has played runners.
  - m14: a tether pair over the lake between rounds 2 and 3. Bonus `tether`.
  - Challenge cards c9 (cut the link), c10 (spot the decoy) and c11 (roadblock): see `challenges.js`.
- **Pilot (`tests/pilot-ai.mjs`):**
  - Ignores a decoy once it has passed within 120 m.
  - Skips a tether drone while `linked`.
  - Only the strong (smart) pilot takes a runner, and only head-on (inside 400 m, closing) or while it is slowed below 24 m/s. The others cannot see obstacles at that height and leave it.

### The Coast pack and Long Watch on other maps

- **Coast pack** (`src/missions/coast.js`, registered into `COAST`): k1 to k6, `map: 'coast'`, `pack: 'coast'`. Positions are computed at mission time from the loaded map (landmarks `arch`, `stack`, `breakwater`, `harbourMouth`, `lighthouse`, `plantGate`; routes `sea`, `convoy`, `river`; `plan.ship` and `plan.cranes`).
  - k1 Harbour Lines: rings out of the basin, round the breakwater head, under the cliffs, round the sea stack, over Sallow Creek Bridge and up the creek, then three slow scouts. The sea arch and the gap under the bridge are optional rings (`gate(..., { marker: false })`: no HUD marker, no autopilot pull) worth bonuses.
  - k2 Fog Watch: `seafog`, `radarDown`. Seven low raids from the sea arc; the Corran Light's beam (two arms, one turn every 12 s), the breakwater beacon (300 m) and Hearth's bearing calls (every 18 s) mark contacts.
  - k3 Unloading: the freighter is a defended actor (fails below 40 %); four bomber runs from the sea or the moor with one decoy per bomber from run 2; two crane gaps are a bonus line.
  - k4 Coast Road: four trucks from the east road past Creek End over the bridge to the terminal gate (M3 halt logic; runners, hunters and decoys do not halt the column). Two runners down the coast road from the west (bonus; none under reduced threat).
  - k5 Lights Out: night, four jammers round Corran Head (three under reduced threat), restart the relay by landing 5 s on the Corran Head pad (3 s reduced), then hold the light for 2:00 against a raid with a tether pair.
  - k6 Sea Carrier: a carrier on the `sea` route parks over the basin and bombards Gullhaven. Pods take two hits; a carrier with no pods turns for the sea (beaten). Raids from the sea for the town and the terminal come with it; a tether pair is a bonus.
- **Campaign API:**
  - `packs()` returns `[{ id, name, map, unlocked, ruleLocked, lockText, total, done }]`, ids `1`, `2`, `'coast'`.
  - `packsByMap()` returns `[{ map, packs: [...] }]`.
  - `list('coast')` returns the coast rows, with `map` and `pack`.
  - `next('k1')` returns `'k2'`.
  - The Coast pack opens when M4 is done.
- **Director:** `gate(id, pos, { marker: false })` makes an optional ring.
- **Long Watch on any map:**
  - Its texts take the loaded map's names (`LW_AREA`, `LW_VILLAGE`, `LW_PLANT`).
  - Carriers come in on `world.routes.sea` when the map has one.
  - Runners use `routes.convoy`.
  - Bests are kept per map: `score.longWatchBests(mapId = loaded map)`. The valley keeps the old key `fpv-interceptor-longwatch`; other maps use `fpv-interceptor-longwatch-<mapId>`. `recordLongWatch` stores under the loaded map and the `longwatch:record` event carries `map`.
- **Briefing map:** k1–k6 declare `mapRoutes` and `mapPoints`, built from the coast definition itself (`getMap('coast')`), so they are right whichever map is loaded. k1 has its numbered ring course with the arch as a bonus point. k2 and k3 have their raid directions plus the light, the beacon, the freighter and the crane gaps. k4 has the `convoy` road with its start and gate. k5 has the jammers and the restart pad. k6 has the `sea` route and where the carrier parks.
- **Small round after the arch fix:**
  - HUD sub-lines: k1–k6 phase names differ from the mission name ('Ring course', 'Raids in the fog', 'Quay road'...). A unit test checks this.
  - The k1 arch ring sits at the builder's best line (t 0.5, y 12, radius 7). It stays a bonus: with `K1_ARCH=1` (the arch as a course ring) average wins 6/6, but weak and strong crash out 0/6.
  - k5 jammers are slower and take one ram each under reduced threat, and for everyone after 4:00 in the jammer phase ("batteries fading"). The time limit is 10:00.
  - Escort picking: a strong pilot with a friendly marker up also takes anything within 150 m of the column first (−450), so it no longer ignores swarm packs on the trucks.
  - Coast Long Watch: `MAP_TUNE.coast.bomberRepair = 0.12` gives every standing building 12 % of its max hp back per bomber the pilot downs.
- **Per-map Long Watch tuning:** `MAP_TUNE` in `waves.js` (`{ coast: { siteScale, clearRepair } }`) overrides `siteScale` and `clearRepair` for the loaded map.
- **Escort picking:** a strong (priority) pilot with a friendly marker up weighs threats to the column more (`dt × 1.4` instead of `× 0.8`).
- **Harness:** run `TINHAWK_MAP=coast node tests/pilots.mjs k1,k2 weak,average,strong 6`, or `endless`. `tests/unit/helpers.js` publishes `world.map` like `world.js`. The pilot ignores Long Watch targets outside the radio link (88 % of the mast's or a repeater's range): on the coast the mast does not reach the north-east moor.

## Enemies and combat (enemy agent)

Owns `src/enemies/types.js`, `ai.js`, `manager.js`, `src/combat/*`, `dev/enemies.html`, their unit tests.

New types (ids are fixed, the graphics agent builds meshes for them):

- `jammer`: stand-off drone that loiters at range and jams the link (`def.jam = { radius, strength }`),
  relocates when the player closes in.
- `hunter`: interceptor that hunts **the player**: pursues, tries to ram, breaks off and re-attacks. Beat it
  by out-turning it, luring it into terrain or obstacles, or ramming it from an angle at speed. Emits
  `enemy:lockon { enemy }` when it commits and `enemy:lockoff { enemy }`.
- `courier`: very fast runner that follows a route (`opts.route`: Vector3[]) hugging the terrain, jinks when
  the player is close, emits `enemy:escaped { enemy }` (killed with cause `'escape'`) at the end of the route.
- `heavy`: armoured raider: a ram only counts above `def.armorSpeed` closing speed (about 42 m/s, so boost or
  dive), otherwise the player bounces off with hull damage. Emits `ram:deflect { enemy, speed, need }`.

`enemies.spawn(typeId, pos, opts)`: `opts = { target?, route?: Vector3[], skill?: 0..1, squad?, tag? }`.
`skill` scales evasion and aggression (missions raise it). Site preference falls back to 1 for unknown sites
(`prefs[site] ?? 1`); mobile targets are led. Existing brains get sharper: coordinated approach, formation
flying, flanking, evasive breaks that depend on `skill`. Player-vs-obstacle is the piloting agent's job;
enemy-vs-terrain stays yours. Enemies may use the gorge and the river trench as approach routes
(`world.routes`).

## World (world agent)

Owns `src/world/plan.js`, `groundMap.js`, `scenery.js`, `props.js`, `terrainMesh.js`, `actors.js`,
`obstacles.js`, `dev/world.html`. The lead keeps `terrain.js`, `layout.js`, `targets.js`, `theme.js`, `sky.js`,
`world.js` (ask for changes in your report).

1. **Water and the river**: the plan must respect water (nothing planted, built or ploughed in the trench or
   the lake; roads cross only on bridges). Water surfaces for river and lake with a moving, sky-tinted
   shader that suits the analog look, darker at night, shore foam or gravel banks painted in the ground map.
   Riverbank life: reeds, willows, a jetty and boathouse on the lake, a weir or ford, gravel bars.
2. **Brindle Bridge** at `LAYOUT.bridge`: deck, piers, parapets, lamps; the main road rerouted across it.
   `build.bridge` in props for the three span targets (damage states: smoking, then a collapsed span).
3. **Forward sites** at the three forward pads (FARM STRIP with a grass strip, hangar shed and windsock;
   KESTREL POST: a hilltop post with tents, a mast and a track up; LAKESIDE: a slipway camp). **Kestrel Gap**:
   rock faces, scree, a track along the floor, warning beacons at the mouth.
4. **Life**: traffic on the roads, tractors, birds, smoke, flags and windsocks that follow `world.windAt`,
   headlights and lit windows at night, searchlights at the plant (`world.landmarks.searchlights`).
5. **Obstacles**: `createObstacles(game, plan) -> { list, query(x, z, range, out) -> out, hit(p0, p1, radius) -> { obstacle, point, normal, soft } | null }`
   over a spatial hash. Obstacle = `{ kind, x, z, r, y0, y1, soft }` (upright cylinders; trunks hard, canopies
   soft, pylons, turbine towers, silos, farm buildings, the bridge deck and piers as boxes or runs of
   cylinders, power lines optional). Pure data so it works in Node.
6. **Actors**: `createActors(game, theme, mat, plan) -> { list, group, spawn(kind, opts) -> Actor, remove(a), clear(), update(dt, mood, time), dispose() }`.
   Kinds: `truck`, `tanker`, `radarVan`, `gate` (a ring marker to fly through), `beacon`, `searchlight`.
   Actor = Target fields (`id, site, kind, name, pos, radius, height, hp, maxHp, alive, weight, dims`) plus
   `{ yaw, vel, mobile, mesh, speed, setPath(points, speed, { loop }), stopped, progress 0..1, onArrive }`.
   Vehicles follow the road surface, show damage (smoke, burnt wreck) from their own hp.
7. `world.routes = { convoy: Vector3[] (west road entry to the plant gate over the bridge), gorge: Vector3[],
   river: Vector3[] (down the trench, under the bridge, to the lake), ... }` and
   `world.landmarks = { bridge, gorgeMouth, gorgeExit, post, lake, plantGate, ... }` (each `{ pos, ... }`).
   Set them on `game.world` from scenery or actors (the lead wires nothing else).
8. Keep 60 fps: instancing, chunk culling, no per-frame allocations.

## Graphics and effects (graphics agent)

Owns `src/fx/*` (effects, post, new `weather.js` and others), `src/enemies/models.js`, `dev/fx.html`.

- **Weather** driven by `world.weather` and `world.windAt`: rain streaks around the camera that lean with
  the wind and the drone's speed, drops and smear on the lens, mist, lightning bolts with `world.sky.flash`
  and `weather:lightning { pos, distance }`, wind-blown leaves and dust. Create and update it from `createFx`.
- **Explosions and wreckage**: layered flash, fireball, sparks, tumbling debris, smoke that drifts with the
  wind, falling burning wrecks that hit the ground, scorch marks, water splashes over the river and lake.
- **Enemy models** for all types (`scout kamikaze bomber splitter swarmlet carrier carrierPod jammer hunter
  courier heavy`): more detail, spinning rotors with blur discs, nav lights that read at night, engine glow,
  damage smoke. Keep `createEnemyMesh(typeId)`, `createBombMesh()`, `modelRadius(typeId)`, `setEnemyTheme`.
- **Player feel**: dust and grass kicked up at takeoff, landing and low passes, spray over water, speed
  streaks, rotor wash.
- **Post** (`post.js`): the analog feed reacts: break-up and rolling bars on weak signal or jamming, a hit of
  static on lightning, rain on the lens, low-battery brown-out. Keep themes A, C, D working.
- Listen to the new events (`player:takeoff`, `player:landed`, `skill:bonus`, `ram:deflect`, `enemy:escaped`,
  `mission:event`, `weather:lightning`).

## UI (UI agent)

Owns `src/ui/hud.js`, `menus.js`, `ui.css`, `dev/hud.html`.

- **Menus**: `title` (Campaign, Long Watch, Settings), `missions` (the eight missions with lock state, medal
  and best score from `game.campaign.list()`), `briefing` (mission text, a schematic map of the valley with
  the launch pad and objectives, conditions, controls reminder; Launch emits `ui:launch { id }`), `pause`
  (objectives, restart, abort to menu), `debrief` (`{ result, next }`: success or failure, medal, score
  breakdown, objectives, skill bonuses; Next / Retry / Missions emit `ui:next`, `ui:retry`, `ui:menu { menu: 'missions' }`),
  `gameover` (endless), `settings` (flight mode, sensitivity, invert Y, volume, look; emits `ui:setting`).
- **HUD** (OSD style for theme B, legacy style for A, C, D): pre-flight panel in `'ready'` (DISARMED, how to
  arm, then THROTTLE UP), landed and recharging panel, flight mode, g meter, wind arrow and speed, objective
  list, mission timer, radio line (`mission.comms`), markers from `mission.markers` on screen and on the
  radar (gates as rings to fly through), pad list from `world.pads` (1 to 3 entries, any site), site bars for
  whichever sites the mission uses (`defense.sites`), airframes left, skill bonus pops (`skill:bonus`),
  hunter warning (`enemy:lockon`), jamming indicator (`signal.jammed`), `ram:deflect` cue ("TOO SLOW FOR ARMOUR").

## Audio (audio agent)

Owns `src/audio/*`, `dev/audio.html`. Motor sound from `flight.thrust`, `flight.armed`, `flight.gLoad`
(arming tones, spin-up, idle on the ground, strain under g, prop wash), wind and gusts from `world.windAt`,
rain, thunder delayed by distance on `weather:lightning`, radio squelch and a short voice-like blip on
`mission:comms`, stingers for `mission:phase`, `mission:complete`, `mission:failed`, `skill:bonus`,
hunter lock tone, jamming noise, new enemy voices, landing thump, recharge hum. A dynamic bed that follows
`mission.intensity`.

## Events added in this update

`mission:*` (above), `player:ready`, `player:armed`, `player:takeoff`, `player:landed`, `player:recharge`,
`player:out`, `player:mode`, `skill:bonus`, `enemy:lockon`, `enemy:lockoff`, `enemy:escaped`, `ram:deflect`,
`signal:jammed`, `weather:lightning`, `settings:changed`, `ui:launch`, `ui:retry`, `ui:next`, `ui:menu`, `ui:setting`.

## Working together

Several agents edit this folder at the same time, each in their own files. Placeholders exist for
`src/missions/*`, `src/world/actors.js`, `src/world/obstacles.js`, `src/systems/skill.js` so the game runs
throughout: replace yours, read the others through `game.*` at update time and guard with `?.` because a
neighbour's part may still be a placeholder (`world.obstacles.hit` returns null, `mission.markers` is
empty, `flight.grounded` may be undefined). `tests/unit/helpers.js` is shared: additive edits only, re-read
it before you edit. If a test or the game breaks in a file you do not own, do not fix it there: note it in
your report. Verify your own part in your `dev/` page and with unit tests; run the whole game
(`node tools/shot.cjs "index.html?mission=m1&bot=1&theme=B" test-output/<name>.png --wait "window.__ready" --script <file>`)
knowing others are mid-edit.

## Content round 3: the long-range wave

Six long-range types, all built on real-world outlines with invented names. Data in `src/enemies/types.js`
(`CONTENT3_TYPES`), flying in `src/enemies/longrange.js` (brains `oneway`, `lance`, `spotter`, `longbow`, `arrow`).

| Type | What it does | How to beat it |
| --- | --- | --- |
| `delta` Delta | One-way attack drone. Flies in a vee, never dodges, dives on a site | Ram the middle one: its warhead takes the drones beside it (`warhead`, event `warhead:chain`). The vee opens up after a loss |
| `screamer` Screamer | The jet version, 166 km/h | Meet it head-on or boost: there is no catching it from behind at cruise |
| `lance` Lance | Loiters over a site, then drops nearly straight down | Come from above. It sees a pilot below it and dives early |
| `spotter` Spotter | Unarmed. While on station, hits on that site do 1.35x (`site:spotted`, `enemies.spottedAt`) | Down it first |
| `longbow` Longbow | Circles 420 to 500 m out and lets go four glide bombs, then leaves (`longbow:launch`) | Two rams, or one boosted; or catch the bombs |
| `arrow` Glide bomb | The longbow's bomb, straight glide | Cut across its line |

- Long Watch has twelve authored waves: Delta Flight (3) and Long Range (9) are new, and later waves get deltas and
  screamers too. A group with `squad: true` spawns at once and flies as one formation. One-way hits are scaled by
  `waves.oneWaySite` (0.7), as `kamikazeSite` does for dive drones.
- Arcade **Salvo** (`av5`, `ac5`): six salvos, 15 hits on the sites end it; bronze 1,500, silver 3,500, gold 5,000.
  Blitz mixes in deltas after 50 s and screamers after 100 s.
- Models: enemy shapes are in `src/enemies/designs.js` and airframes in `src/player/droneModels.js`, both on the shape
  helpers in `src/core/geo.js`. `dev/drones.html` renders all of them side by side in one light: check any new model there.
