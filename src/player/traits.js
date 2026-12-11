// Airframe traits: the rules (not just numbers) an airframe flies by. One shared object read by the flight model,
// the player, the battery and combat. Every trait is OFF by default (the values below), and every hook is written so
// the off value changes nothing (a multiply by 1, a null check), so the four original airframes fly exactly as before.
// The hangar (src/systems/hangar.js) writes an airframe's traits here when a mission starts and resets them in the
// menus; nothing else writes it.
//
//   signature      x the player's own collision radius (player.radius = 0.9 x signature): what enemies and
//                  obstacles hit, and the base of the ram contact sphere. Enemy code may read it (game.hangar.traits).
//   ramReach       x the ram contact sphere (combat playerVsEnemies), on top of the signature
//   lowSpeed       { speed, min }: below `speed` m/s horizontal the steering, grip and braking fall toward `min`
//   wing           { transition, glideDrain, wallowThrust, wallowDrain, hoverAgl }: a flying wing. Above `transition`
//                  m/s the battery drain is x glideDrain; airborne higher than hoverAgl below it, it wallows: thrust
//                  limited to x wallowThrust and drain x wallowDrain (hover is for take-off and landing only)
//   diveRam        { sink, damage, armour }: a ram while sinking faster than `sink` m/s does +damage and needs
//                  x armour of the armour speed
//   armourBreak    m/s of own speed at which any ram breaks armour, whatever the armour speed (0 = off)
//   noArmourBreak  rams never break armour
//   ramDamageMax   cap on the damage one ram deals (0 = off)
//   ramHullFalloff { from, to, min }: the hull a clean ram costs falls to x min between these own speeds (m/s)
//   bounce         { maxSpeed, hull }: ground and obstacle contacts slower than maxSpeed bounce off for `hull` damage
//                  (no crash, no tip-over)
//   limp           { stages: [[hullFrac, factor], ...] }: below each hull fraction, top speed and agility x factor
export const DEFAULT_TRAITS = Object.freeze({
  signature: 1, ramReach: 1, lowSpeed: null, wing: null, diveRam: null,
  armourBreak: 0, noArmourBreak: false, ramDamageMax: 0, ramHullFalloff: null, bounce: null, limp: null,
});

export const TRAITS = { ...DEFAULT_TRAITS };

/** Put every trait back to off, then copy in the given ones (unknown keys are ignored). */
export function setTraits(t = {}) {
  Object.assign(TRAITS, DEFAULT_TRAITS);
  for (const k in t) if (k in DEFAULT_TRAITS) TRAITS[k] = t[k];
  return TRAITS;
}
export function resetTraits() { return setTraits({}); }

/** Limp factor for a hull fraction (1 when the trait is off). */
export function limpFactor(hullFrac) {
  const L = TRAITS.limp;
  if (!L) return 1;
  let f = 1;
  for (const [frac, k] of L.stages) if (hullFrac < frac) f = Math.min(f, k);
  return f;
}
