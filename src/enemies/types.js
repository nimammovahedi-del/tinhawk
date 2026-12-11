// Enemy type data. Plain data only: the AI (ai.js), manager, combat, HUD, waves and mesh builder
// all read from here. Units: metres, seconds, m/s, m/s^2.
//
// Common fields
//   id, name, label (short HUD tag), brain (ai.js brain name)
//   radius        collision radius (deliberately generous so ramming feels good)
//   hp            hit points (a normal ram = 1 damage, boosted ram = 2)
//   speed         cruise speed;  accel = max change of speed (m/s^2), turnAccel = max sideways accel
//   damage        impact damage when it hits a target (0 = never impacts on purpose)
//   score         base points for a kill
//   threat        0..3 for HUD emphasis / radar (0 none, 1 low, 2 medium, 3 high / boss)
//   alt           [min, max] preferred height above the ground while cruising
//   clearance     minimum terrain clearance the look-ahead keeps (until the terminal attack)
//   lookTime / lookMin   terrain look-ahead: max(speed * lookTime, lookMin) metres
//   terminalRange horizontal distance to the target at which it stops cruising and goes straight in
//   separation    personal space for separation steering (m)
//   mass          relative mass for ram/bump knockback (1 = scout)
//   ramHull       hull cost to the player for a clean ram on this type; bumpHull for a slow bump
//   prefs         site preference weights for target selection
//   visual        orientation feel: pitchFollow (0..1 of flight-path pitch), tilt (rad per m/s of
//                 horizontal speed, quads lean forward), bank (rad per m/s^2 of sideways accel), maxBank
//   size          rough visual size hint (m) for mesh builders / HUD brackets
//   role          one word for HUD / briefing: 'raider' | 'bomber' | 'swarm' | 'boss' | 'support' | 'hunter' | 'runner' | 'armour'
//   hint          one short line on how to beat it (HUD / briefing tooltips)
//   huntsPlayer   true: targets the player, not the sites (HUD lock warnings)
//   armorSpeed    (heavy) closing speed a ram needs to count; below it the player bounces off
//   jam           (jammer) { radius, strength }: link jamming field, see ai.js jamLevelAt()
//   skill         every enemy has e.skill 0..1 (spawn opts, default 0.5): it scales evasion, aggression
//                 and reaction time. The numbers here are the values at skill 0.5.

export const ENEMY_TYPES = {
  scout: {
    id: 'scout', name: 'Scout', label: 'SCT', brain: 'scout',
    radius: 1.6, hp: 1, speed: 30, evadeSpeed: 38, accel: 26, turnAccel: 34,
    damage: 12, score: 100, threat: 1,
    alt: [26, 60], clearance: 12, lookTime: 2.2, lookMin: 30,
    terminalRange: 90, separation: 7, mass: 1, ramHull: 2, bumpHull: 10,
    evadeRange: 65, evadeClosing: 8, evadeTime: 0.9, evadeCooldown: 2.4, evadeChance: 0.75,
    weaveAmp: 0.45, weaveFreq: 1.7,
    escortRange: 320,    // escorting a bomber / heavy / courier: screen the player inside this range of the leader
    flankOffset: 150,    // squads split onto two bearings this far off the direct line
    prefs: { village: 1.3, plant: 0.8, relay: 1.0 },
    visual: { pitchFollow: 0.3, tilt: 0.012, bank: 0.035, maxBank: 0.9 },
    size: 1.4,
  },
  kamikaze: {
    id: 'kamikaze', name: 'Kamikaze', label: 'KMK', brain: 'kamikaze',
    radius: 2.0, hp: 1, speed: 26, diveSpeed: 48, accel: 22, turnAccel: 16,
    diveAccel: 30, diveEntryAccel: 42, diveEntryTime: 1.1, diveTurnAccel: 9,
    diveAngle: 38 * Math.PI / 180, cruiseAlt: 140,
    diveGap: 1.6,        // squads: seconds between dives (staggered)
    jinkRange: 80, jinkTime: 0.7, jinkSpeed: 34,   // one jink from a close player before it commits
    damage: 45, score: 200, threat: 3,
    alt: [110, 170], clearance: 40, lookTime: 3, lookMin: 60,
    terminalRange: 0, separation: 10, mass: 1.3, ramHull: 3, bumpHull: 14,
    prefs: { village: 1.0, plant: 1.4, relay: 0.8 },
    visual: { pitchFollow: 1, tilt: 0, bank: 0.05, maxBank: 1.1 },
    size: 2.4,
  },
  bomber: {
    id: 'bomber', name: 'Bomber', label: 'BMB', brain: 'bomber',
    radius: 3.2, hp: 2, speed: 14, accel: 8, turnAccel: 6,
    damage: 20, score: 300, threat: 3,
    alt: [112, 125], bombAlt: 115, clearance: 45, lookTime: 4, lookMin: 60,
    terminalRange: 0, separation: 14, mass: 3, ramHull: 4, bumpHull: 18,
    bomb: { damage: 30, splash: 18, radius: 0.7, cooldown: 1.3, perPass: 2, egressTime: 5, maxRunTime: 45, maxPasses: 4 },   // then it leaves (enemy:escaped)
    prefs: { village: 0.9, plant: 1.5, relay: 0.7 },
    visual: { pitchFollow: 0.1, tilt: 0.02, bank: 0.05, maxBank: 0.4 },
    size: 3.6,
  },
  splitter: {
    id: 'splitter', name: 'Splitter', label: 'SPL', brain: 'splitter',
    radius: 2.8, hp: 2, speed: 20, accel: 16, turnAccel: 16,
    damage: 25, score: 200, threat: 2,
    alt: [40, 80], clearance: 18, lookTime: 2.5, lookMin: 35,
    terminalRange: 80, separation: 10, mass: 2, ramHull: 3, bumpHull: 14,
    splitRange: 120, splitCount: 4, splitSpeed: 15, child: 'swarmlet',
    prefs: { village: 1.4, plant: 1.0, relay: 0.7 },
    visual: { pitchFollow: 0.2, tilt: 0.015, bank: 0.04, maxBank: 0.6 },
    size: 2.8,
  },
  swarmlet: {
    id: 'swarmlet', name: 'Swarmlet', label: 'SWM', brain: 'swarmlet',
    radius: 1.0, hp: 1, speed: 24, accel: 24, turnAccel: 30,
    damage: 8, score: 40, threat: 1,
    alt: [18, 45], clearance: 9, lookTime: 2, lookMin: 24,
    terminalRange: 80, separation: 5, mass: 0.5, ramHull: 1, bumpHull: 6,
    flock: { radius: 24, cohesion: 0.6, alignment: 0.8, separation: 2.2, home: 1.0 },
    scatterRange: 45, scatterTime: 0.7, scatterCooldown: 3.2, reformTime: 2.4,   // scatter from a charging player, then regroup
    prefs: { village: 1.3, plant: 1.0, relay: 1.0 },
    visual: { pitchFollow: 0.3, tilt: 0.014, bank: 0.03, maxBank: 0.8 },
    size: 0.9,
  },
  carrier: {
    id: 'carrier', name: 'Carrier', label: 'BOSS', brain: 'carrier', isBoss: true,
    radius: 9, hp: 4, speed: 8, loiterSpeed: 6, accel: 3, turnAccel: 2.5,
    damage: 0, score: 2000, threat: 3,
    alt: [110, 140], clearance: 50, lookTime: 8, lookMin: 90,
    terminalRange: 0, separation: 40, mass: 40, ramHull: 6, bumpHull: 22,
    standoff: 320, loiterRadius: 80, launchDelay: 6,
    launchKamikazeEvery: 9, launchPackEvery: 14, packSize: 5,
    // phases (enemy.phase): approach -> siege (at standoff) -> assault (pods <= assaultPods) -> exposed (no pods)
    assaultPods: 2, assaultStandoff: 200, assaultRate: 1.5, launchHunterEvery: 18,
    exposedClimb: 40, exposedSpeed: 1.6, exposedPackEvery: 8,
    pod: 'carrierPod',
    // pod positions in the carrier's local space (nose toward +Z, +Y up): the tips of the
    // forward / aft pylon wings of the carrier mesh (wings span x +-11 at z +-6, y -0.6).
    // The mesh builder should put the engine pods here so collision spheres match the visuals.
    podOffsets: [
      [12.5, -0.6, 6], [-12.5, -0.6, 6], [12.5, -0.6, -6], [-12.5, -0.6, -6],
    ],
    immuneWhilePods: true,
    prefs: { village: 0.2, plant: 1.0, relay: 0.1 },
    visual: { pitchFollow: 0, tilt: 0.004, bank: 0.03, maxBank: 0.12 },
    size: 36,
  },
  carrierPod: {
    id: 'carrierPod', name: 'Engine pod', label: 'POD', brain: 'attached', attached: true,
    radius: 2.6, hp: 2, speed: 8, accel: 0, turnAccel: 0,
    damage: 0, score: 250, threat: 2,
    alt: [0, 0], clearance: 0, lookTime: 0, lookMin: 0,
    terminalRange: 0, separation: 0, mass: 6, ramHull: 3, bumpHull: 14,
    prefs: {},
    visual: { pitchFollow: 0, tilt: 0, bank: 0, maxBank: 0 },
    size: 3,
  },

  // ---- campaign update -------------------------------------------------------------------------
  // Stand-off link jammer: holds a station well outside a site, jams the control link in a wide
  // radius, and runs to a new station when the player comes for it (jamming drops while it moves).
  jammer: {
    id: 'jammer', name: 'Jammer', label: 'JAM', brain: 'jammer', role: 'support',
    hint: 'Jams your link. Chase it: it runs and jams less while moving.',
    radius: 2.4, hp: 2, speed: 18, fleeSpeed: 31, accel: 14, turnAccel: 16,
    damage: 0, score: 350, threat: 2,
    alt: [70, 105], clearance: 28, lookTime: 3, lookMin: 50,
    terminalRange: 0, separation: 30, mass: 1.6, ramHull: 3, bumpHull: 12,
    jam: { radius: 420, strength: 0.75 },
    standoff: [360, 520],          // station distance from the target site centre (m)
    loiterRadius: 60, loiterSpeed: 11,
    relocateRange: 170,            // player inside this (and closing or near) -> run to a new station
    relocateCooldown: 4, relocateMin: 260,   // min distance between stations
    anchorRange: 900,              // stations stay within this of opts.anchor (default: the relay) and inside the play area
    jamWhileMoving: 0.45,          // fraction of jam strength while relocating
    jamSpinUp: 2.5,                // s to reach full strength once on station
    prefs: { village: 0.8, plant: 1.0, relay: 2.2 },
    visual: { pitchFollow: 0.2, tilt: 0.014, bank: 0.03, maxBank: 0.5 },
    size: 2.8,
  },
  // Interceptor that hunts the player: stalk, pursue with lead, commit to a ram run (lock-on),
  // break off and come round again. Turns wider than the player and commits blind in the last
  // second, so it can be out-turned, dragged into the ground or a gorge wall, or rammed side-on.
  hunter: {
    id: 'hunter', name: 'Hunter', label: 'HNT', brain: 'hunter', role: 'hunter', huntsPlayer: true,
    hint: 'Hunts you. Boost away from a run, break hard when it locks on, drag it into the ground or hide low in the trench, and ram it side-on or from behind: nose to nose you both get hurt.',
    // Speeds are relative to the player (ai.js playerRef: live TUNING.flight cruise / boost):
    // pursuit = cruise + pursueOver, far pursuit + farOver more, ram run = boost - attackUnderBoost.
    // speed / attackSpeed below are nominal values for HUD and docs only.
    radius: 1.8, hp: 1, speed: 46, attackSpeed: 55, accel: 26, turnAccel: 30,
    pursueOver: 4, farOver: 6, attackUnderBoost: 3,
    attackTurnFrac: 0.75,          // run turn accel = this x the player's max lateral accel (x skill 0.8..1.2)
    commitMargin: 0.8,
    turnFollow: 0.45,
    terminalLead: 60,              // inside this a run leads the full intercept time               // commit check: + this x (run speed x his turn rate) of sideways accel
    attackPull: 0.45,              // nose-down in a run it pulls up at only this x its turn accel             // commit only if the sideways accel needed to connect is under this x its limit
    attackAccel: 30,
    damage: 0, score: 450, threat: 3,
    alt: [60, 100], clearance: 14, lookTime: 2.2, lookMin: 40,
    attackClearance: 3, attackLook: 0.55, attackClimb: 16,   // committed: short look-ahead, weak pull-up
    terminalRange: 0, separation: 12, mass: 1.2, ramHull: 3, bumpHull: 12,
    detectRange: 750,              // sees an airborne player this far (with line of sight)
    commitRange: 210, commitCone: 0.6,   // cos of the max off-nose angle to start a run
    commitMin: 70,                 // closer than this it opens the distance before a run
    attackTime: 6,                 // max seconds of one run (it only commits when it can arrive in ~75% of this)
    breakCone: 0.25,               // cos: player this far off the nose during a run = out-turned
    extendTime: 2.2, reattackDelay: 3,
    extendBand: 25,                // break-off climb stays below altPref + this above the ground
    freshDist: 260,                // after 3 repositions in a row it extends until this far, then a fresh approach
    evadeTime: 1.5,                // player on its tail: hard break turn this long
    hitDamage: 42,                 // hull damage when it rams the player (scaled by its closing speed)
    hitKnock: 16,
    searchTime: 8,                 // circles the last known position this long after losing the player
    shadowAlt: 14,                 // player this low inside the river trench / gorge = radar shadow, no lock
    prefs: { village: 1, plant: 1, relay: 1 },
    visual: { pitchFollow: 0.85, tilt: 0.006, bank: 0.045, maxBank: 1.25 },
    size: 1.9,
  },
  // Very fast runner along a route (opts.route), a few metres above the surface. Jinks when the
  // player is close. Reaching the end of the route = it escaped.
  courier: {
    id: 'courier', name: 'Courier', label: 'CUR', brain: 'courier', role: 'runner',
    hint: 'Runs a route low and fast. Boost to catch it, or cut the corner and wait for it.',
    // speeds relative to the player: cruise = his level top speed + cruiseOver (catchable on boost),
    // jinking costs jinkLoss m/s. speed / jinkSpeed are nominal values for HUD and docs only.
    radius: 1.7, hp: 1, speed: 45, jinkSpeed: 40, accel: 26, turnAccel: 46,
    cruiseOver: 3, jinkLoss: 6,
    damage: 0, score: 600, threat: 3,
    alt: [6, 9], clearance: 4, lookTime: 1.4, lookMin: 30,
    terminalRange: 0, separation: 8, mass: 0.9, ramHull: 2, bumpHull: 10,
    carrot: 0.75,                  // s of path look-ahead for route following
    reach: 26,                     // m: waypoint passed / route end reached
    jinkRange: 110, jinkOffset: 9, jinkPeriod: 0.55,
    prefs: { village: 1, plant: 1, relay: 1 },
    visual: { pitchFollow: 0.6, tilt: 0.01, bank: 0.03, maxBank: 1.0 },
    size: 1.8,
  },
  // Armoured raider: slow, steady, heavy impact. Rams below armorSpeed closing speed bounce off.
  heavy: {
    id: 'heavy', name: 'Armoured raider', label: 'ARM', brain: 'heavy', role: 'armour',
    hint: 'Armoured, 3 hits. A ram needs 42 m/s of your own speed (boost or dive), 32 m/s from behind or above. It turns its nose to face you.',
    radius: 3.4, hp: 3, speed: 16, accel: 8, turnAccel: 7,
    damage: 60, score: 700, threat: 3,
    alt: [45, 70], clearance: 20, lookTime: 3.5, lookMin: 60,
    terminalRange: 110, separation: 16, mass: 8, ramHull: 6, bumpHull: 18,
    // The PLAYER's own speed a ram needs: his total speed when the hit lies within armorCone of his
    // flight direction, else his speed along the contact normal. Rear / top hits need weakSpot x that.
    armorSpeed: 42, armorCone: 50 * Math.PI / 180, weakSpot: 0.75,
    deflectHull: 8, deflectKnock: 14, deflectCooldown: 1,
    braceRange: 230,               // a closing player inside this: it swings its armoured nose toward him
    prefs: { village: 1.0, plant: 1.3, relay: 0.8, bridge: 1.6 },
    visual: { pitchFollow: 0.15, tilt: 0.01, bank: 0.03, maxBank: 0.35 },
    size: 3.8,
  },
};

// roles / hints for the original types (HUD, briefing)
Object.assign(ENEMY_TYPES.scout, { role: 'raider', hint: 'Light and jumpy: it breaks when you close fast. Come in from behind.' });
Object.assign(ENEMY_TYPES.kamikaze, { role: 'raider', hint: 'Dives on a site from high up. Catch it before it commits.' });
Object.assign(ENEMY_TYPES.bomber, { role: 'bomber', hint: 'Slow, two hits. Its escorts will try to screen you off.' });
Object.assign(ENEMY_TYPES.splitter, { role: 'swarm', hint: 'Bursts into four swarmlets near its target. Kill it early.' });
Object.assign(ENEMY_TYPES.swarmlet, { role: 'swarm', hint: 'Scatters when you charge, then regroups. Wait for it to bunch up.' });
Object.assign(ENEMY_TYPES.carrier, { role: 'boss', hint: 'Ram the four engine pods, then the core.' });
Object.assign(ENEMY_TYPES.carrierPod, { role: 'boss', hint: 'Engine pod: two rams.' });

/** Carrier pod offsets in carrier local space, as [x, y, z] arrays (same data as ENEMY_TYPES.carrier.podOffsets). */
export const CARRIER_POD_OFFSETS = ENEMY_TYPES.carrier.podOffsets;

/** Ids of the types waves may spawn directly. */
export const SPAWNABLE_TYPES = ['scout', 'kamikaze', 'bomber', 'splitter', 'swarmlet', 'carrier', 'jammer', 'hunter', 'courier', 'heavy'];

/** Types added by the campaign update (graphics, HUD and audio build extras for these). */
export const NEW_TYPES = ['jammer', 'hunter', 'courier', 'heavy'];
