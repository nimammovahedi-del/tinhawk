# FPV Interceptor: design doc

An original browser game. You fly a first-person interceptor drone and **ram** incoming hostile
drones out of the sky before they reach a village, a power station and a radio relay in a
fictional mountain valley. Everything is generic and fictional: no real places, factions or conflicts.

## Pillars

1. **Speed you can feel.** Arcade flight with momentum, banking, boost, camera tilt and FOV kick.
2. **The hit is the reward.** Ramming gives hit-stop, shake, an explosion and a score pop.
3. **Triage.** Several sites, limited battery and signal. You cannot be everywhere; choose.

## Core loop

Launch from a pad, find threats (radar ring, threat arrows, brackets), chase, ram, repeat.
Between waves there is a short breather. Battery drains as you fly; landing is not needed:
when the battery dies or the drone is wrecked you **redeploy** from a launch pad of your choice,
which costs a few seconds while enemies keep coming. Time is the real resource.

## The player drone

- Arcade "angle mode": you steer where you look. Velocity has momentum and drifts toward your
  heading, so hard turns slide a little. Hover assist holds altitude when you let go.
- **Boost** (hold): higher top speed and acceleration, FOV kick, drains a boost meter that
  refills when not boosting, and drains battery faster.
- **Ram**: touching an enemy at a closing speed above `ramMinSpeed` destroys or damages it.
  A boosted ram deals double damage. A slow bump hurts you instead.
- **Aim assist**: within a short range and narrow cone, velocity is nudged toward the nearest enemy.
- **Hull** 100. Clean rams cost a little hull, slow bumps and bomb blasts cost a lot, hitting
  terrain or buildings at speed destroys the drone.
- **Battery** about 150 s of normal flight. Kills give a small recharge. Empty battery = drone lost.
- **Signal**: quality falls with distance from the relay mast and when flying low behind hills.
  Weak signal adds static and input lag feel; zero signal for a few seconds = drone lost.
  If the relay mast is destroyed, range shrinks sharply.
- **Redeploy**: 3 pads (village, plant, relay hill). After a loss, pick a pad (1/2/3) or wait for
  auto-pick; a short launch sequence throws you into the air.

## Enemies (locked scope)

| Type | Look | Behaviour | HP | Threat |
|---|---|---|---|---|
| Scout | small fast quad | weaves toward a target, jinks away when the player closes in, light impact damage | 1 | low |
| Kamikaze | delta wing | cruises high, then commits to a fast dive on a target; heavy impact damage | 1 | high |
| Bomber | heavy hexacopter | slow; flies over targets and drops bombs with splash damage; keeps going until killed | 2 | high |
| Splitter | bulbous carrier | medium speed; when killed, or when close to its target, bursts into 4 swarmlets | 2 | medium |
| Swarmlet | tiny quad | flocks (boids-lite) and homes on targets; weak impact damage; also spawns in packs | 1 | low each |
| Boss: Carrier | large airship-drone | slow approach; 4 engine pods must be rammed, then the core; launches kamikazes and swarmlets | pods 2 each, core 4 | boss |

Enemy AI is steering-based: seek / arrive / separation / terrain avoidance / wander, per type.
Enemies pick targets by weight and distance, and re-target if theirs is destroyed.

## Defended sites

- **Brindle Hollow** (village): ~38 houses, a chapel, a water tower.
- **Kessler Power Station**: two cooling towers, turbine hall, boiler house, two stacks, fuel tanks, substation.
- **Relay Hill**: the relay mast (your signal source) and a hut.

Each structure has hp, shows damage states (intact, damaged with smoke, destroyed rubble with fire).
Site integrity = total hp / total max hp.

**Fail state**: the run ends when the power station's or the village's integrity falls below 35%.
Losing the relay mast does not end the run but cripples signal range.

## Waves

Escalating waves with a 12 s breather between them. Each wave is a list of spawn groups
(type, count, delay, direction). Every 5th wave is a boss wave. Later waves loop with scaling
(more, faster). Weather and time of day shift between waves (clear morning, overcast, dusk, night-ish).

## Scoring

Points per kill by type, multiplied by a combo that grows with quick consecutive kills and
decays after a few seconds. Bonus for boosted rams, for kills close to a target ("last second"),
and a wave-clear bonus scaled by site integrity. High score saved in localStorage.

## Controls

| Action | Keyboard + mouse | Gamepad |
|---|---|---|
| Steer (pitch / yaw) | mouse (pointer lock) | right stick |
| Throttle forward / brake | W / S | left stick Y or RT / LT |
| Strafe | A / D | left stick X |
| Climb / descend | Space / Ctrl (or C) | A / B, or bumpers |
| Boost | Shift | RT full / X |
| Redeploy pad select | 1 / 2 / 3 | d-pad |
| Self-destruct and redeploy | R (hold) | Y (hold) |
| Pause | Esc / P | Start |
| Debug tuning panel | F1 or backquote | (none) |

## Feedback and juice

Hit-stop on ram (60 to 120 ms), screen shake, FOV punch, explosion with debris and smoke,
score popup, combo sound ladder, propwash and wind audio that follow speed, alarm when a site
is under attack, static tied to signal, warning beeps for battery.

## Locked scope (must ship)

Everything above. Six milestones:

1. Foundation: terrain, village, power station, relay, sky and fog, this doc, architecture doc.
2. Flight feel: flight model, camera rig, inputs, debug tuning panel.
3. Threats and ramming: five enemy types, steering AI, swept collisions, aim assist, explosions, hit-stop, shake, redeploy.
4. Defense layer: building hp and damage visuals, waves, radar ring, threat arrows, battery, signal static.
5. Content and juice: weather and day-night, boss wave, WebAudio SFX, score, fail state, menus.
6. Polish: headless bot test, FPS log, console error capture, perf pass, README.

## Stretch list (only after the six milestones are solid)

- Escort enemy that hunts the player.
- Jammer enemy that degrades signal nearby.
- Friendly flak turret pickups, or an EMP burst ability.
- Upgrades between waves (battery, boost, hull).
- Second map layout.
- Replay or kill-cam of the last ram.
- Touch controls.
- Generative music layer.
