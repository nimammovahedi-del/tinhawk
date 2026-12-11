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

export const ENEMY_TYPES = {
  scout: {
    id: 'scout', name: 'Scout', label: 'SCT', brain: 'scout',
    radius: 1.6, hp: 1, speed: 30, evadeSpeed: 38, accel: 26, turnAccel: 34,
    damage: 12, score: 100, threat: 1,
    alt: [26, 60], clearance: 12, lookTime: 2.2, lookMin: 30,
    terminalRange: 90, separation: 7, mass: 1, ramHull: 2, bumpHull: 10,
    evadeRange: 65, evadeClosing: 8, evadeTime: 0.9, evadeCooldown: 2.4, evadeChance: 0.75,
    weaveAmp: 0.45, weaveFreq: 1.7,
    prefs: { village: 1.3, plant: 0.8, relay: 1.0 },
    visual: { pitchFollow: 0.3, tilt: 0.012, bank: 0.035, maxBank: 0.9 },
    size: 1.4,
  },
  kamikaze: {
    id: 'kamikaze', name: 'Kamikaze', label: 'KMK', brain: 'kamikaze',
    radius: 2.0, hp: 1, speed: 26, diveSpeed: 48, accel: 22, turnAccel: 16,
    diveAccel: 30, diveEntryAccel: 42, diveEntryTime: 1.1, diveTurnAccel: 9,
    diveAngle: 38 * Math.PI / 180, cruiseAlt: 140,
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
    bomb: { damage: 30, splash: 18, radius: 0.7, cooldown: 1.3, perPass: 2, egressTime: 5, maxRunTime: 45 },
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
};

/** Carrier pod offsets in carrier local space, as [x, y, z] arrays (same data as ENEMY_TYPES.carrier.podOffsets). */
export const CARRIER_POD_OFFSETS = ENEMY_TYPES.carrier.podOffsets;

/** Ids of the types waves may spawn directly. */
export const SPAWNABLE_TYPES = ['scout', 'kamikaze', 'bomber', 'splitter', 'swarmlet', 'carrier'];
