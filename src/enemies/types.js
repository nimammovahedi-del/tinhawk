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
    radius: 1.6, hp: 1, speed: 30, evadeSpeed: 33, accel: 26, turnAccel: 34,   // evadeSpeed < player cruise: a tail chase closes at 4-5 m/s
    damage: 12, score: 100, threat: 1,
    ramMinClosing: 4,              // the first enemy: catching it from behind at cruise counts
    tireAfter: 3, tireRange: 320, tireSpeed: 16, tireTime: 8, tireRecover: 4,   // a long tail chase tires it (temporary speed, base speeds unchanged)
    alt: [26, 60], clearance: 12, lookTime: 2.2, lookMin: 30,
    terminalRange: 90, separation: 7, mass: 1, ramHull: 2, bumpHull: 10,
    // evasion scales with skill: it only breaks from a fast closing player (evadeClosing), at
    // skill <= 0.3 with evadeChanceLow, above that evadeChance at 0.3 rising to evadeChanceHard at 1;
    // the cooldown falls from evadeCooldown (skill 0) to evadeCooldownHard (skill 1)
    evadeRange: 65, evadeClosing: 25, evadeTime: 0.9,
    evadeCooldown: 5, evadeCooldownHard: 2.4, evadeChanceLow: 0.35, evadeChance: 0.5, evadeChanceHard: 0.8,
    weaveAmp: 0.45, weaveFreq: 1.7,   // weave amplitude x min(1, 2 x skill)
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
    diveGap: 3.5,        // squads: seconds between dives (staggered; + windupTime): a defender can take one per gap
    jinkRange: 80, jinkTime: 0.7, jinkSpeed: 34,   // one jink from a close player before it commits
    jinkRange2: [80, 110],         // skill >= 0.5: a second jink, from this far (skill 0.5 .. 1)
    windupTime: 1.6, windupClimb: 5,  // telegraph: a nose-up wing-over with a strobe before the dive
    diveAbortTime: 1.5,  // target destroyed this early in the dive: pull out and pick another
    diveMaxTime: 9,      // never longer than this in a dive: it finishes into the ground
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
    pop: { range: 90, time: 1.3, cooldown: 4, climb: 15, slip: 14, accel: 16 },   // skill >= 0.5: dodge a fast head-on player
    damage: 20, score: 300, threat: 3,
    alt: [112, 125], bombAlt: 115, clearance: 45, lookTime: 4, lookMin: 60,
    terminalRange: 0, separation: 14, mass: 3, ramHull: 4, bumpHull: 18,
    bomb: { damage: 30, splash: 18, radius: 0.7, cooldown: 1.3, perPass: 2, egressTime: 5, maxRunTime: 45, maxPasses: 4, windup: 1.2 },   // then it leaves (enemy:escaped)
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
    splitTime: 90, splitWarn: 1.5,   // also splits after this long alive; the split is telegraphed splitWarn s ahead
    prefs: { village: 1.4, plant: 1.0, relay: 0.7 },
    visual: { pitchFollow: 0.2, tilt: 0.015, bank: 0.04, maxBank: 0.6 },
    size: 2.8,
  },
  swarmlet: {
    id: 'swarmlet', name: 'Swarmlet', label: 'SWM', brain: 'swarmlet',
    radius: 1.0, hp: 1, speed: 24, accel: 24, turnAccel: 30,
    damage: 8, score: 40, threat: 1,
    alt: [25, 55], clearance: 9, lookTime: 2, lookMin: 24,
    terminalRange: 80, separation: 5, mass: 0.5, ramHull: 1, bumpHull: 6,
    flock: { radius: 24, cohesion: 0.6, alignment: 0.8, separation: 2.2, home: 1.0 },
    scatterRange: 45, scatterTime: 0.7, scatterCooldown: 4.5, roofFloor: 8, roofOwn: 14, reformAbove: 15,   // terminal attack stays 8 m over roofs except onto its own target; re-forms 15 m above the pilot
    reformTime: 2.4,   // scatter from a charging player, then regroup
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
    assaultPods: 2, assaultStandoff: 200, assaultRate: 1.5, launchHunterEvery: 30, maxHunters: 2,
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
    hint: 'Jams your link. Chase it: it runs and jams less while moving. Two rams, or one boosted.',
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
    hint: 'Hunts you. When it locks on, wait: break hard when its tone goes solid, about 2 seconds out, then boost after it while it extends and ram it from behind. Running away only sends it after the valley.',
    // Speeds are relative to the player (ai.js playerRef: live TUNING.flight cruise / boost):
    // pursuit = cruise + pursueOver, far pursuit + farOver more, ram run = boost - attackUnderBoost.
    // speed / attackSpeed below are nominal values for HUD and docs only.
    radius: 1.8, hp: 1, speed: 46, attackSpeed: 55, accel: 26, turnAccel: 30,
    pursueOver: 4, farOver: 6, attackUnderBoost: 4,   // run = boost - 4: boosting away after the break escapes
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
    evadeCooldown: 9,              // s between evade checks
    teach: { skill: 0.4, lock: 6, extendMul: 2, maxEvades: 1, punishOver: -12, pursueOver: -3 },   // below skill 0.4: lock 6 s before impact, longer extends, one evade, slower punish window
    maxEvadesPerPass: 2,           // evades between two runs at most (none in the extend after a run)
    punishTime: 4.0,               // s of straight extend (tail to him, overshooting past), no evade, after a run that missed
    punishTimeMax: 9, punishWaitMax: 7, punishCoastOver: -12,   // window up to 8 s if he starts far back; coasts at ~26 m/s up to 7 s while he turns round
    punishOver: -8,                // m/s over his cruise during that extend (~30 m/s: even his cruise closes at 8)
    breakWindow: 3.0, breakLate: 0.3, breakTurn: 25 * Math.PI / 180,   // a break of breakTurn between breakWindow and breakLate s out beats the run
    aimFreeze: 0.8,                // last s of a run: straight-line aim point, no more re-leading
    raidTime: [12, 15], raidAlt: 15, raidReach: 35, raidDamage: 20,   // after 2 out-run runs: raid the nearest site
    evadeChance: 0.6,              // below skill 0.6 it evades only this often
    minSpeedFrac: 0.7,             // never slower than this x pursuit speed outside a run (no stalls)
    standOff: 40,                  // not attacking and inside commitMin + 20: hold this far off his beam
    lockWarn: 1.0,                 // s: a run only hurts (hit or trade) this long after its lock-on was announced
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
    // Base speed = the player's measured level top speed (cruiseOver 0); missions shift it per
    // runner (missions.js COURIER_OVER, e.g. -8 / -3 / 0 / +3 m/s).
    radius: 1.7, hp: 1, speed: 38, jinkSpeed: 32, accel: 26, turnAccel: 46, ownRoute: true,
    cruiseOver: 0, jinkLoss: 6,
    jinkCooldown: 1.5,             // s after each jink
    ramMinClosing: 2,              // a tail catch at a few m/s overtake counts (the chase is the challenge)
    jinkMaxClosing: 14,            // no jinks when he closes faster than this (he could not answer it)
    bendLook: 60, bendSlow: 0.1,   // slows up to 10% where the route bends hard within bendLook m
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
    hint: 'Armoured, 3 hits. A ram needs 42 m/s of your own speed (boost or dive), 28 m/s from behind or above. Up close it turns its nose to face you, slowly: swing round it.',
    radius: 3.4, hp: 3, speed: 16, accel: 8, turnAccel: 7,
    damage: 60, score: 700, threat: 3,
    alt: [45, 70], clearance: 20, lookTime: 3.5, lookMin: 60,
    terminalRange: 110, separation: 16, mass: 8, ramHull: 6, bumpHull: 18,
    // The PLAYER's own speed a ram needs: his total speed when the hit lies within armorCone of his
    // flight direction, else his speed along the contact normal. Rear / top hits need weakSpot x that.
    armorSpeed: 42, armorCone: 50 * Math.PI / 180, weakSpot: 0.65,
    deflectHull: 8, deflectKnock: 22, deflectCooldown: 1,   // later deflects within 5 s cost 2 (combat deflectRepeat*)
    braceRange: 120,               // a closing player inside this: it swings its armoured nose toward him
    braceTurnRate: 25 * Math.PI / 180,   // ...at no more than this (rad/s): a fast pilot can get round it
    prefs: { village: 1.0, plant: 1.3, relay: 0.8, bridge: 1.6 },
    visual: { pitchFollow: 0.15, tilt: 0.01, bank: 0.03, maxBank: 0.35 },
    size: 3.8,
  },

  // ---------------------------------------------------------------- content round 2
  // Decoy: a cheap, loud drone dressed as a bomber (same orange wingtip beacons, but a quicker,
  // shorter blink, no bomb bay, a thin body and slower). It flies an obvious bomb run at a site
  // and does no damage; rammed, it bursts into harmless chaff (no hull cost, brief feed static:
  // event decoy:chaff). mimic: the type it pretends to be (HUD / radar may show it as that).
  decoy: {
    id: 'decoy', name: 'Decoy', label: 'BMB', brain: 'decoy', role: 'decoy', mimic: 'bomber', decoy: true,
    hint: 'Looks like a bomber, but blinks faster and shorter, has no bomb bay and is slower. Leave it: the real attack is somewhere else.',
    radius: 2.8, hp: 1, speed: 11.5, speedLow: 9.5, speedHigh: 13, accel: 8, turnAccel: 7,   // speed at skill 0.5 / 0 / 1 (bomber 14)
    pop: { range: 90, time: 1.3, cooldown: 6, climb: 12, slip: 12, accel: 14 },   // skill >= 0.5: copies the bomber's head-on dodge
    chaff: { static: 0.55, time: 0.45, radius: 14 },   // feed static strength 0..1 and seconds; chaff cloud radius (fx)
    damage: 0, score: 50, threat: 1,
    alt: [108, 122], clearance: 45, lookTime: 4, lookMin: 60,
    terminalRange: 0, separation: 14, mass: 0.6, ramHull: 0, bumpHull: 0,
    run: { windup: 1.2, egress: 6, passes: 4, life: 150 },   // fake run-in telegraph, egress s, passes, then it leaves quietly
    contactAsp: 1.6,
    prefs: { village: 1.0, plant: 1.4, relay: 0.8 },
    visual: { pitchFollow: 0.1, tilt: 0.02, bank: 0.06, maxBank: 0.45 },
    size: 3.2,
  },
  // Tether pair: two drones joined by an energy link. While linked both are shielded (a ram bounces).
  // The link drops for link.down s when they stretch past link.breakAt (they scissor apart now and
  // then, telegraphed) or when the player flies THROUGH the link. Killing one makes the other
  // frantic (fast, straight at its target). One spawn() makes both: the return value is the lead,
  // lead.partner the wing.
  tether: {
    id: 'tether', name: 'Tether pair', label: 'TTH', brain: 'tether', role: 'shield',
    hint: 'Shielded while the link is up. Fly through the link between them, or wait for them to stretch it, then ram one before it comes back. The survivor bolts for its target.',
    radius: 1.9, hp: 1, speed: 22, accel: 16, turnAccel: 20,
    damage: 22, score: 250, threat: 2,
    alt: [34, 58], clearance: 14, lookTime: 2.4, lookMin: 34,
    terminalRange: 90, separation: 6, mass: 1.2, ramHull: 2, bumpHull: 10,
    link: {
      span: 16, spanTight: 11, tightRange: 150, tightSkill: 0.4,   // spacing; closes up when the player is near (skill >= tightSkill)
      breakAt: 34, relinkAt: 24,                                 // link drops past breakAt; re-forms under relinkAt once the timer is out
      down: [6.5, 5],                                            // s the link stays down (skill 0 .. 1)
      cutDownMul: 1.6, reelTime: 3, reelSpeed: 6,                // flown through: down 1.6x as long, both reel at 6 m/s for 3 s
      warn: 1.2,                                                 // relink telegraph this long before it comes back
      radius: 2.4,                                               // fly-through: the player's path within this of the link
      cutEnds: 0.12,                                             // ...and not within this fraction of either end (that is a drone)
      scissorEvery: [12, 20],                                    // s between stretch manoeuvres (skill 0 .. 1)
      scissorSpan: 46, scissorTime: 3.2, scissorSpeed: 10,       // they fan out to this, for this long, this fast sideways
      shieldHull: 3,                                             // hull cost to the player for ramming a linked drone
    },
    frantic: { speed: 34, accel: 28, turnAccel: 34, weave: 0.35 },   // the survivor (player cruise 37.7: a tail chase closes)
    contactAsp: 1.8,
    prefs: { village: 1.2, plant: 1.1, relay: 1.0 },
    visual: { pitchFollow: 0.3, tilt: 0.014, bank: 0.035, maxBank: 0.8 },
    size: 2.0,
  },
  // Runner: a very low, fast terrain-follower (6 to 10 m) that picks the low ground (valleys, the
  // river trench) or follows opts.route (a road) to its target. Fast on straights (player cruise +
  // straightOver), it slows for bends and the bridge (telegraphed: enemy:telegraph 'runner-slow'),
  // which is where it can be caught. Ducks sideways from a steep dive. Moderate site damage.
  runner: {
    id: 'runner', name: 'Runner', label: 'RUN', brain: 'runner', role: 'runner', ownRoute: true,
    hint: 'Hugs the valley floor too low to dive on. Meet it head-on, or catch it where it slows: bends and the bridge.',
    radius: 1.8, hp: 1, speed: 38, accel: 20, turnAccel: 24, brake: 26,   // turnAccel: at full speed it cannot carve a bend, it has to brake
    straightOver: 0,               // straight-line speed = player cruise + this (37.7): a cruise chase holds station, a boost (17 m/s for 4 s) or a corner closes
    cornerSpeed: 20, bridgeSpeed: 18,   // through a hard bend / past the bridge
    cornerHold: 2.2, bridgeHold: 3,     // s a slow section lasts once it starts
    bend: [0.3, 0.9],              // rad of heading change within bendLook: 0 slow .. full cornerSpeed
    bendLook: 70, slowWarn: 2.5,   // telegraph a slow section this many s before it starts
    bridgeRange: 45,               // m from the bridge deck line where it slows
    plan: { every: 0.4, fan: 4, step: 14 * Math.PI / 180, look: [45, 90, 140], climb: 2.6, offAxis: 40 },   // valley seeking
    duck: { range: 75, angle: 35 * Math.PI / 180, time: 0.8, speed: 14, chance: [0.3, 0.9], cooldown: 3 },
    damage: 30, score: 350, threat: 2,
    alt: [6, 10], clearance: 4, lookTime: 1.2, lookMin: 30,
    terminalRange: 110, separation: 8, mass: 1.1, ramHull: 3, bumpHull: 10,
    contactAsp: 2.6,
    prefs: { village: 1.3, plant: 1.1, relay: 0.6, bridge: 1.4 },
    visual: { pitchFollow: 0.7, tilt: 0.004, bank: 0.03, maxBank: 0.9 },
    size: 2.2,
  },

  // ---------------------------------------------------------------- content round 3: the long-range wave
  // (brains in longrange.js). Five fixed-wing types that come from far outside the map, plus the bomb one of them drops.
  //
  // Delta: a slow one-way attack drone with a pusher engine that flies in a vee straight at a site, never dodging.
  // Numbers are the problem and the answer: each carries a big warhead, and ramming one sets it off, which downs
  // the ones flying close beside it (warhead.radius), and theirs the next ones out (warhead.links). A sharper
  // flight spreads out, so one ram takes fewer; after a blast the survivors open up as well.
  delta: {
    id: 'delta', name: 'Delta', label: 'DLT', brain: 'oneway', role: 'raider',
    hint: 'Flies in a vee and never dodges. Ram the one in the middle: its warhead takes the drones beside it.',
    radius: 2.3, hp: 1, speed: 30, diveSpeed: 40, accel: 12, turnAccel: 12, diveAccel: 16, diveTurnAccel: 16,
    formation: { spacing: [13, 22], openUp: 1.9, back: 0.8 },   // m between neighbours in the vee (skill 0 .. 1); x openUp once one is lost
    warhead: { radius: 25, damage: 1, links: 2, delay: 0.14 },
    diveAngle: 24 * Math.PI / 180, diveMin: 120, windup: 1.1,   // the dive starts at least diveMin m out
    damage: 34, score: 150, threat: 3,
    alt: [62, 92], clearance: 24, lookTime: 3, lookMin: 60,
    terminalRange: 0, separation: 6, mass: 1.6, ramHull: 4, bumpHull: 14,
    contactAsp: 2.2,
    prefs: { village: 1.0, plant: 1.4, relay: 0.7, bridge: 1.1 },
    visual: { pitchFollow: 1, tilt: 0, bank: 0.05, maxBank: 0.8 },
    size: 3.6,
  },
  // Screamer: the jet version. Alone or in pairs, high and too fast to tail at cruise: meet it head-on.
  screamer: {
    id: 'screamer', name: 'Screamer', label: 'SCR', brain: 'oneway', role: 'raider',
    hint: 'A jet: you cannot run it down from behind without boost. Get out in front, meet it head-on, and do not miss.',
    radius: 2.0, hp: 1, speed: 46, diveSpeed: 56, accel: 16, turnAccel: 14, diveAccel: 24, diveTurnAccel: 18,
    diveAngle: 26 * Math.PI / 180, diveMin: 170, windup: 1.0,
    ramMinClosing: 3,              // a boosted tail catch closes at 8 m/s
    damage: 30, score: 350, threat: 3,
    alt: [90, 130], clearance: 34, lookTime: 3, lookMin: 90,
    terminalRange: 0, separation: 14, mass: 1.4, ramHull: 3, bumpHull: 14,
    contactAsp: 2.6,
    prefs: { village: 1.1, plant: 1.3, relay: 0.8, bridge: 1.0 },
    visual: { pitchFollow: 1, tilt: 0, bank: 0.045, maxBank: 1.1 },
    size: 3.0,
  },
  // Lance: a loitering munition with two crossed pairs of wings. It circles over a site, looks for a target, then
  // drops on it nearly straight down. Its camera looks down: come up from below and it sees you and dives at once.
  lance: {
    id: 'lance', name: 'Lance', label: 'LNC', brain: 'lance', role: 'raider',
    hint: 'Circles a site, then drops straight down on it. Its camera looks down: come from above, or it dives early.',
    radius: 1.9, hp: 1, speed: 28, loiterSpeed: 20, diveSpeed: 52, accel: 16, turnAccel: 18, diveAccel: 30, diveTurnAccel: 14,
    loiterRadius: 110, loiterTime: [24, 14],     // s over the site before it dives by itself (skill 0 .. 1)
    seeRange: [90, 150], seeBelow: 12,           // sees a pilot this close (skill 0 .. 1) who is at least this far below it
    windup: 1.5, diveMaxTime: 8, diveAbortTime: 1.5,
    damage: 40, score: 250, threat: 3,
    alt: [120, 145], clearance: 45, lookTime: 3, lookMin: 60,
    terminalRange: 0, separation: 14, mass: 1.1, ramHull: 3, bumpHull: 12,
    contactAsp: 1.5,
    prefs: { village: 1.1, plant: 1.2, relay: 1.0, bridge: 1.0 },
    visual: { pitchFollow: 1, tilt: 0, bank: 0.05, maxBank: 0.7 },
    size: 3.0,
  },
  // Spotter: an unarmed scout plane that circles a site at a distance and calls in the others: while it is on station
  // everything that hits that site hits harder (spot.damage, applied by systems/defense.js). Easy to down, easy to forget.
  spotter: {
    id: 'spotter', name: 'Spotter', label: 'SPT', brain: 'spotter', role: 'support',
    hint: 'Carries no weapon, but while it circles a site every hit there does a third more damage. Down it first.',
    radius: 2.1, hp: 1, speed: 25, loiterSpeed: 19, dashSpeed: 31, accel: 12, turnAccel: 14,
    station: [200, 260], spot: { damage: 1.35, settle: 3 },
    dashRange: 150,                // breaks out of its circle from a pilot this close
    damage: 0, score: 250, threat: 2,
    alt: [105, 130], clearance: 40, lookTime: 3, lookMin: 60,
    terminalRange: 0, separation: 20, mass: 1.1, ramHull: 2, bumpHull: 10,
    contactAsp: 2.4,
    prefs: { village: 1.2, plant: 1.2, relay: 0.6 },
    visual: { pitchFollow: 0.6, tilt: 0, bank: 0.05, maxBank: 0.7 },
    size: 3.4,
  },
  // Longbow: a big, slow strike plane that never comes close: it circles far outside a site and lets go a guided glide
  // bomb (arrow) every few seconds until its racks are empty, then it leaves.
  longbow: {
    id: 'longbow', name: 'Longbow', label: 'LBW', brain: 'longbow', role: 'bomber',
    hint: 'Stands off half a kilometre out and sends guided bombs. Shoot for the plane, or ram the bombs on their way in. Two rams, or one boosted.',
    radius: 3.2, hp: 2, speed: 24, loiterSpeed: 18, accel: 8, turnAccel: 8,
    standoff: [420, 500], launch: { type: 'arrow', count: 4, every: [15, 11], windup: 1.8 },   // s between bombs (skill 0 .. 1)
    damage: 0, score: 500, threat: 3,
    alt: [130, 155], clearance: 55, lookTime: 4, lookMin: 80,
    terminalRange: 0, separation: 24, mass: 3.5, ramHull: 4, bumpHull: 18,
    contactAsp: 2.6,
    prefs: { village: 1.0, plant: 1.5, relay: 0.6, bridge: 1.2 },
    visual: { pitchFollow: 0.5, tilt: 0, bank: 0.05, maxBank: 0.45 },
    size: 6.5,
  },
  // Arrow: the longbow's glide bomb. Small, steady, no dodging: worth a ram on its way in.
  arrow: {
    id: 'arrow', name: 'Glide bomb', label: 'ARW', brain: 'arrow', role: 'raider',
    hint: 'A guided bomb on a straight glide. Cut across its line.',
    radius: 1.5, hp: 1, speed: 33, accel: 14, turnAccel: 16,
    damage: 24, score: 75, threat: 2,
    alt: [40, 60], clearance: 14, lookTime: 2, lookMin: 40,
    terminalRange: 160, separation: 4, mass: 0.5, ramHull: 1, bumpHull: 6,
    contactAsp: 2.0,
    prefs: { village: 1, plant: 1, relay: 1 },
    visual: { pitchFollow: 1, tilt: 0, bank: 0.03, maxBank: 0.5 },
    size: 1.6,
  },
};

// roles / hints for the original types (HUD, briefing)
Object.assign(ENEMY_TYPES.scout, { role: 'raider', hint: 'Light and jumpy: it breaks when you close fast. Come in from behind.' });
Object.assign(ENEMY_TYPES.kamikaze, { role: 'raider', hint: 'Dives on a site from high up. Catch it before it commits.' });
Object.assign(ENEMY_TYPES.bomber, { role: 'bomber', hint: 'Slow: two rams, or one boosted ram. Its escorts will try to screen you off.' });
Object.assign(ENEMY_TYPES.splitter, { role: 'swarm', hint: 'Bursts into four swarmlets near its target (it opens up and strobes first). Kill it early: two rams, or one boosted.' });
Object.assign(ENEMY_TYPES.swarmlet, { role: 'swarm', hint: 'Scatters when you charge, then regroups. Wait for it to bunch up.' });
Object.assign(ENEMY_TYPES.carrier, { role: 'boss', hint: 'Ram the four engine pods, then the core.' });
Object.assign(ENEMY_TYPES.carrierPod, { role: 'boss', hint: 'Engine pod: two rams, or one boosted ram.' });

/** Carrier pod offsets in carrier local space, as [x, y, z] arrays (same data as ENEMY_TYPES.carrier.podOffsets). */
export const CARRIER_POD_OFFSETS = ENEMY_TYPES.carrier.podOffsets;

/** Ids of the types waves may spawn directly. */
export const SPAWNABLE_TYPES = ['scout', 'kamikaze', 'bomber', 'splitter', 'swarmlet', 'carrier', 'jammer', 'hunter', 'courier', 'heavy', 'decoy', 'tether', 'runner',
  'delta', 'screamer', 'lance', 'spotter', 'longbow'];

/** Types added by the third content round: the long-range wave (the arrow is only ever launched by a longbow). */
export const CONTENT3_TYPES = ['delta', 'screamer', 'lance', 'spotter', 'longbow', 'arrow'];

/** Types added by the second content round (decoy, tether pair, runner). */
export const CONTENT2_TYPES = ['decoy', 'tether', 'runner'];

/** Types added by the campaign update (graphics, HUD and audio build extras for these). */
export const NEW_TYPES = ['jammer', 'hunter', 'courier', 'heavy'];
