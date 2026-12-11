// Combat: player-vs-enemy rams (swept, no tunnelling), player-vs-building, enemy-vs-target impacts,
// enemy-vs-terrain crashes, bomb blasts on the player, and aim assist. See docs/ARCHITECTURE.md.
import * as THREE from 'three';
import { registerTuning, TUNING } from '../config.js';
import { clamp, lerp } from '../core/math.js';
import { heightAt as terrainHeight, WATER_LEVEL } from '../world/terrain.js';
import { isAirborne } from '../enemies/ai.js';
import { sweptSpheres, sweptSphereTarget, lerpPoint } from './collision.js';
import { TRAITS } from '../player/traits.js';

export const COMBAT_TUNING = registerTuning('combat', {
  ramMinSpeed: 20,        // ram if the player's speed OR the closing speed reaches this (m/s); else a bump
  hitBonus: 0.6,          // extra radius added to the player for ram tests (m)
  ramDamage: 1,
  boostRamDamage: 2,
  ramHullScale: 1,        // multiplies def.ramHull (hull cost of a clean ram)
  ramKeepSpeed: 0.92,     // fraction of speed the player keeps after a killing ram
  ramDeflect: 0.55,       // fraction of the closing speed removed when a ram does not kill
  hitCooldown: 0.35,      // s before the same enemy can be hit again after a non-lethal ram
  ramContactCooldown: 0.4,  // s: after a ram that did not kill, no deflect or second contact on the same pass
  bumpHull: 12,           // hull damage of a slow bump
  bumpKnock: 9,           // m/s separation impulse on a bump
  bumpCooldown: 0.5,
  hitstopRam: 0.05,       // non-lethal ram
  hitstopKill: 0.08,
  hitstopBoost: 0.11,     // boosted kill
  hitstopBoss: 0.22,      // boss core kill
  shakeRam: 0.3, shakeKill: 0.45, shakeBump: 0.3, shakeBlast: 0.6,
  buildingCrashSpeed: 20, // m/s into a wall / roof that destroys the drone
  buildingScrape: 4,      // below this normal speed contact is a free slide
  buildingDamage: 14,     // hull damage for a slow building hit (scaled by speed)
  buildingBounce: 0.4,
  blastDamage: 40,        // bomb blast damage to the player at the centre
  blastRadiusScale: 1.3,  // bomb splash radius multiplier for the player
  assistCone: 12,         // half-angle in degrees
  assistConeNear: 18,     // half-angle inside assistNearRange (blends back to assistCone by 1.5x that)
  assistNearRange: 30,    // m
  assistRange: 70,        // m
  assistGain: 2.2,        // 1/s: how fast the sideways velocity error is corrected
  assistMax: 26,          // m/s^2 cap
  assistNear: 1.6,        // gain multiplier at point-blank range
  assistFar: 0.5,         // gain multiplier at max range
  assistBoost: 1.35,      // gain multiplier while boosting
  assistLead: 1.2,        // max lead time (s)
  lockHold: 1.3,          // cone multiplier for the current lock (hysteresis)
  // armour (def.armorSpeed): slower rams bounce off
  armorScale: 1,          // multiplies def.armorSpeed
  // hunters: who rammed whom
  hunterNose: 0.5,        // cos of the angle off the hunter's nose that counts as "it is pointing at you"
  hunterMinHit: 14,       // m/s of hunter approach speed below which a nose-on contact is just a bump
  hunterDamageScale: 1,   // multiplies def.hitDamage
  hunterTrade: 0.5,       // nose to nose: the hunter dies and the player takes this x hitDamage
  hunterTradeCone: 25 * Math.PI / 180,   // a trade needs the player flying at the hunter within this
  hunterBump: 12,         // hull cost of any hunter contact outside an armed run (no hunter death)
  hunterBumpCooldown: 1.5,
  ramOwnSpeed: 0.5,       // a clean ram also needs the player's own speed >= this x ramMinSpeed
  ramMinClosing: 5,       // ... and a closing speed of at least this (m/s): slower touches are bumps. Low enough that a tail chase at cruise on a slower enemy is a kill
  nudgeHull: 4,           // hull cost of such a slow touch (the enemy loses 1 hp unless that would kill it)
  bumpBase: 3, bumpPer20: 6,   // bump hull = bumpBase + bumpPer20 x closing / 20, capped at the bump's own value
  deflectRepeatWindow: 5, deflectRepeatHull: 2,   // armour deflects after the first within this many s cost this
  hitstopHunter: 0.09, shakeHunter: 0.7,
}, {
  ramMinSpeed: { min: 0, max: 40, step: 0.5 },
  hitBonus: { min: 0, max: 3, step: 0.05 },
  ramDamage: { min: 1, max: 4, step: 1 },
  boostRamDamage: { min: 1, max: 6, step: 1 },
  ramHullScale: { min: 0, max: 4, step: 0.1 },
  ramKeepSpeed: { min: 0.3, max: 1, step: 0.01 },
  ramDeflect: { min: 0, max: 1.5, step: 0.05 },
  hitCooldown: { min: 0, max: 1.5, step: 0.05 },
  ramContactCooldown: { min: 0, max: 1.5, step: 0.05 },
  bumpHull: { min: 0, max: 50, step: 1 },
  bumpKnock: { min: 0, max: 30, step: 0.5 },
  bumpCooldown: { min: 0, max: 2, step: 0.05 },
  hitstopRam: { min: 0, max: 0.3, step: 0.005 },
  hitstopKill: { min: 0, max: 0.3, step: 0.005 },
  hitstopBoost: { min: 0, max: 0.3, step: 0.005 },
  hitstopBoss: { min: 0, max: 0.5, step: 0.01 },
  shakeRam: { min: 0, max: 1, step: 0.05 },
  shakeKill: { min: 0, max: 1, step: 0.05 },
  shakeBump: { min: 0, max: 1, step: 0.05 },
  shakeBlast: { min: 0, max: 1, step: 0.05 },
  buildingCrashSpeed: { min: 5, max: 60, step: 0.5 },
  buildingScrape: { min: 0, max: 15, step: 0.5 },
  buildingDamage: { min: 0, max: 60, step: 1 },
  buildingBounce: { min: 0, max: 1, step: 0.05 },
  blastDamage: { min: 0, max: 100, step: 1 },
  blastRadiusScale: { min: 0.5, max: 3, step: 0.05 },
  assistCone: { min: 0, max: 40, step: 0.5 },
  assistConeNear: { min: 0, max: 40, step: 0.5 }, assistNearRange: { min: 0, max: 100, step: 1 },
  assistRange: { min: 10, max: 200, step: 1 },
  assistGain: { min: 0, max: 8, step: 0.05 },
  assistMax: { min: 0, max: 80, step: 1 },
  assistNear: { min: 0, max: 4, step: 0.05 },
  assistFar: { min: 0, max: 4, step: 0.05 },
  assistBoost: { min: 0.5, max: 3, step: 0.05 },
  assistLead: { min: 0, max: 3, step: 0.05 },
  lockHold: { min: 1, max: 2, step: 0.05 },
  armorScale: { min: 0.3, max: 2, step: 0.05 },
  hunterNose: { min: -1, max: 1, step: 0.05 },
  hunterMinHit: { min: 0, max: 40, step: 0.5 },
  hunterDamageScale: { min: 0, max: 3, step: 0.05 },
  hunterTrade: { min: 0, max: 1.5, step: 0.05 },
  hunterTradeCone: { min: 0.05, max: 1.2, step: 0.01 },
  hunterBump: { min: 0, max: 40, step: 1 },
  hunterBumpCooldown: { min: 0, max: 5, step: 0.1 },
  ramOwnSpeed: { min: 0, max: 1, step: 0.05 },
  ramMinClosing: { min: 0, max: 40, step: 0.5 }, nudgeHull: { min: 0, max: 30, step: 1 },
  bumpBase: { min: 0, max: 20, step: 0.5 }, bumpPer20: { min: 0, max: 30, step: 0.5 },
  deflectRepeatWindow: { min: 0, max: 15, step: 0.5 }, deflectRepeatHull: { min: 0, max: 20, step: 1 },
  hitstopHunter: { min: 0, max: 0.3, step: 0.005 },
  shakeHunter: { min: 0, max: 1, step: 0.05 },
});

const _p = new THREE.Vector3(), _q = new THREE.Vector3(), _n = new THREE.Vector3(), _rel = new THREE.Vector3();
const _dv = new THREE.Vector3(), _hitPos = new THREE.Vector3(), _to = new THREE.Vector3(), _fwd = new THREE.Vector3();
const _aim = new THREE.Vector3(), _err = new THREE.Vector3();
const _an = new THREE.Vector3(), _armor = { need: 0, have: 0, weak: false, ok: true }, _armorHud = { need: 0, have: 0, weak: false, ok: true };

export function createCombat(game) {
  const T = COMBAT_TUNING;
  // enemies crash on the surface: ground, or water over the river and the lake
  const hAt = (x, z) => {
    const w = game.world;
    if (w?.surfaceAt) return w.surfaceAt(x, z);
    const h = (w?.heightAt || terrainHeight)(x, z);
    return h > WATER_LEVEL ? h : WATER_LEVEL;
  };
  let buildingCd = 0;
  let siteCache = null;
  const cacheKey = [];          // the targets this cache was built from (rebuilt when world.targets changes)
  const stats = { rams: 0, kills: 0, bumps: 0, impacts: 0, crashes: 0, buildingHits: 0, deflects: 0, hunterHits: 0 };

  const now = () => game.time?.now ?? 0;
  const emit = (n, p) => game.events?.emit(n, p);

  function applyImpulse(P, dv) {
    if (P.flight?.applyImpulse) P.flight.applyImpulse(dv);
    else P.vel?.add(dv);
  }

  // ------------------------------------------------------------------ player vs enemy
  function playerVsEnemies(P, E) {
    const list = E.list;
    const rP = ((P.radius ?? 0.9) + T.hitBonus) * TRAITS.ramReach;   // airframe trait: a wide ram frame
    const p0 = P.prevPos || P.pos, p1 = P.pos;
    const pStep = p0.distanceTo(p1);
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      if (!e || !e.alive || now() < e.noHitUntil) continue;
      const reach = pStep + e.prevPos.distanceTo(e.pos) + rP + e.radius + 1;
      if (p1.distanceToSquared(e.pos) > reach * reach) continue;
      const t = sweptSpheres(p0, p1, rP, e.prevPos, e.pos, e.radius);
      if (t === null) continue;
      resolveHit(P, E, e, t, p0, p1, rP);
      if (!P.alive) return;
    }
  }

  function resolveHit(P, E, e, t, p0, p1, rP) {
    lerpPoint(p0, p1, t, _p);
    lerpPoint(e.prevPos, e.pos, t, _q);
    _n.subVectors(_q, _p);
    if (_n.lengthSq() < 1e-8) { _n.copy(P.vel); if (_n.lengthSq() < 1e-8) _n.set(0, 0, -1); }
    _n.normalize();                                   // from player toward enemy
    _rel.subVectors(P.vel, e.vel);
    const closing = _rel.dot(_n);
    if (t === 0 && closing <= 0) return;              // already overlapping and separating
    _hitPos.copy(_p).addScaledVector(_n, Math.min(rP, _p.distanceTo(_q)));
    const boosted = !!(P.boosting || P.flight?.boosting);
    const def = e.def, mass = def.mass || 1;
    const tNow = now();

    if (E.isShielded ? E.isShielded(e) : (def.immuneWhilePods && e.podsAlive > 0)) {
      // shielded core / linked tether drone: glance off, no damage to it (the manager emits enemy:immune)
      E.damage(e, 1, 'ram', { byPlayer: true });
      deflect(P, e, closing, 1.0, mass);
      e.noHitUntil = tNow + T.bumpCooldown;
      stats.bumps++;
      emit('bump', { enemy: e, pos: _hitPos, speed: closing, immune: true, shield: def.link ? 'link' : 'pods' });
      emit('fx:shake', { amount: T.shakeBump });
      const sh = def.link?.shieldHull || 0;
      if (sh > 0 && P.alive) P.damage(sh, 'bump');
      return;
    }
    if (def.chaff) {
      // decoy: any contact bursts it into harmless chaff. No hull cost, no slow-down, brief feed static.
      E.kill(e, 'ram', { byPlayer: true, chaff: true });
      stats.rams++; stats.kills++;
      emit('ram', { enemy: e, pos: _hitPos, speed: closing, damage: 1, killed: true, boosted, chaff: true });
      emit('decoy:chaff', { enemy: e, pos: _hitPos, static: def.chaff.static, time: def.chaff.time, radius: def.chaff.radius });
      emit('fx:shake', { amount: T.shakeBump * 0.5 });
      return;
    }

    const pSpeed = P.vel.length();
    // a clean ram needs the player to be moving himself (a parked drone is not a rammer)
    // a clean ram needs the player moving himself AND a real closing speed (a slow tail nudge is a bump)
    const fast = (pSpeed >= T.ramMinSpeed || closing >= T.ramMinSpeed) && pSpeed >= T.ramMinSpeed * T.ramOwnSpeed && closing >= (def.ramMinClosing ?? T.ramMinClosing);   // a type may ask less (courier: tail catches)
    if (def.huntsPlayer && hunterContact(P, E, e, closing, pSpeed, boosted, fast)) return;
    // armour: the PLAYER's own speed must reach armorSpeed (boost or a dive), whatever the enemy
    // does. Measured as his total speed when the hit is within armorCone of his flight direction,
    // else his speed along the contact normal. Rear and top hits need weakSpot x armorSpeed.
    if (def.armorSpeed && fast) {
      const a = armorRule(e, P, _n, _armor);
      if (!a.ok) {
        deflectArmor(P, e, closing, a.have, a.need, a.weak, def, mass, tNow);
        return;
      }
    }
    if (fast) {
      let dmg = boosted ? T.boostRamDamage : T.ramDamage;
      const DR = TRAITS.diveRam;                                     // airframe traits: a dive ram hits harder,
      if (DR && P.vel.y < -DR.sink) dmg += DR.damage;
      if (TRAITS.ramDamageMax > 0) dmg = Math.min(dmg, TRAITS.ramDamageMax);   // a micro frame hits softer
      const killed = E.damage(e, dmg, 'ram', { byPlayer: true, boosted });
      stats.rams++;
      if (killed) {
        stats.kills++;
        _dv.copy(P.vel).multiplyScalar(-(1 - T.ramKeepSpeed));
        applyImpulse(P, _dv);
      } else {
        deflect(P, e, closing, T.ramDeflect, mass);
        // one contact per pass: a contact cooldown and the player pushed clear along the normal
        e.noHitUntil = tNow + Math.max(T.hitCooldown, T.ramContactCooldown);
        e.deflectUntil = Math.max(e.deflectUntil || 0, tNow + T.ramContactCooldown);
        const clear = rP + e.radius + 0.3;
        if (P.pos.distanceToSquared(e.pos) < clear * clear) P.pos.copy(e.pos).addScaledVector(_n, -clear);
        // and leave the pass separating, so the next touch is a new pass, not the tail of this one
        const c0 = Math.max(closing, 0), rem = c0 * (1 - T.ramDeflect * Math.min(1, mass / (mass + 1))) - 2 - (c0 * 0.5) / mass;
        if (rem > -2) { _dv.copy(_n).multiplyScalar(-(rem + 2)); applyImpulse(P, _dv); }
      }
      const HF = TRAITS.ramHullFalloff;                              // airframe trait: speed is armour
      const hull = (def.ramHull || 0) * T.ramHullScale * (HF ? lerp(1, HF.min, Math.min(1, Math.max(0, (pSpeed - HF.from) / (HF.to - HF.from)))) : 1);
      emit('ram', { enemy: e, pos: _hitPos, speed: closing, damage: dmg, killed, boosted });
      const stop = killed ? (e.isBoss ? T.hitstopBoss : boosted ? T.hitstopBoost : T.hitstopKill) : T.hitstopRam;
      emit('fx:hitstop', { duration: stop });
      emit('fx:shake', { amount: killed ? (e.isBoss ? 1 : T.shakeKill) : T.shakeRam });
      if (hull > 0 && P.alive) P.damage(hull, 'ram');
    } else {
      _dv.copy(_n).multiplyScalar(-(Math.max(closing, 0) + T.bumpKnock));
      applyImpulse(P, _dv);
      e.vel.addScaledVector(_n, T.bumpKnock / mass);
      e.noHitUntil = tNow + T.bumpCooldown;
      // armoured types (deflectCooldown) shove a slow player about without hurting him every frame
      if (def.deflectCooldown) { if (tNow < (e.deflectUntil || 0)) return; e.deflectUntil = tNow + def.deflectCooldown; }
      stats.bumps++;
      emit('bump', { enemy: e, pos: _hitPos, speed: closing });
      emit('fx:shake', { amount: T.shakeBump });
      const nudge = closing < (def.ramMinClosing ?? T.ramMinClosing) && pSpeed >= T.ramMinSpeed * T.ramOwnSpeed;
      // a slow touch from a moving player: small damage to both, never a kill
      if (nudge && !def.armorSpeed && e.hp > 1) E.damage(e, 1, 'bump', { byPlayer: true });
      // it slammed into a (nearly) parked player: both get hurt (armour shrugs it off)
      else if (!nudge && closing >= T.ramMinSpeed && !def.armorSpeed) E.damage(e, 1, 'bump', { byPlayer: true });
      const hull = bumpScale(nudge ? T.nudgeHull : T.bumpHull, closing);
      if (hull > 0 && P.alive) P.damage(hull, 'bump');
    }
  }

  /**
   * The armour rule, the one function used by the ram resolution and (through combat.armorCheck)
   * by the HUD. n = unit vector from the player toward the enemy (the contact normal in a hit).
   * have = the player's own speed as counted: his total speed when n lies within def.armorCone of
   * his flight direction, else his speed along n. need = armorSpeed, x weakSpot for a rear or top
   * hit. Writes { need, have, weak, ok } into out and returns it.
   */
  function armorRule(e, P, n, out) {
    const def = e.def, pSpeed = P.vel.length();
    const pFacing = pSpeed > 1 ? P.vel.dot(n) / pSpeed : 0;
    out.have = pFacing >= Math.cos(def.armorCone ?? 0.87) ? pSpeed : Math.max(0, P.vel.dot(n));
    const fx = Math.sin(e.yaw), fz = Math.cos(e.yaw);
    const front = -(fx * n.x + fz * n.z);             // > 0: the player meets its nose
    out.weak = front < -0.3 || -n.y > 0.6;            // rear, or from above
    out.need = (def.armorSpeed || 0) * T.armorScale * (out.weak ? (def.weakSpot ?? 1) : 1);
    const DR = TRAITS.diveRam;
    if (DR && P.vel.y < -DR.sink) out.need *= DR.armour;           // airframe trait: a dive ram cracks armour sooner
    out.ok = !def.armorSpeed || out.have >= out.need;
    if (def.armorSpeed && TRAITS.noArmourBreak) out.ok = false;    // airframe trait: a micro frame never breaks armour
    else if (def.armorSpeed && TRAITS.armourBreak > 0 && pSpeed >= TRAITS.armourBreak) out.ok = true;   // a sprint frame at full speed always does
    return out;
  }

  /**
   * HUD / tooling view of the armour rule for a ram from where the player is now, flying as he
   * is now: { need, have, weak, ok } (shared object, read it straight away). Unarmoured: ok true.
   */
  function armorCheck(e, P = game.player) {
    if (!e || !P) return null;
    _an.subVectors(e.pos, P.pos);
    if (_an.lengthSq() < 1e-8) _an.copy(P.vel);
    if (_an.lengthSq() < 1e-8) _an.set(0, 0, -1);
    _an.normalize();
    return armorRule(e, P, _an, _armorHud);
  }

  /** Armour deflect: bounce the player off, hull cost at most once per deflectCooldown per enemy. */
  function deflectArmor(P, e, closing, measured, need, weak, def, mass, tNow) {
    _dv.copy(_n).multiplyScalar(-(Math.max(closing, 0) * 0.9 + (def.deflectKnock || T.bumpKnock)));
    applyImpulse(P, _dv);
    e.vel.addScaledVector(_n, Math.max(closing, 0) * 0.3 / mass);
    e.noHitUntil = tNow + T.bumpCooldown;
    if (tNow < (e.deflectUntil || 0)) return true;     // still bouncing off the same plate: no extra cost
    e.deflectUntil = tNow + (def.deflectCooldown ?? 1);
    stats.deflects++;
    // repeat deflects within deflectRepeatWindow s cost only deflectRepeatHull (no bleeding to death)
    const repeat = tNow - (e.lastDeflectAt ?? -1e9) < T.deflectRepeatWindow;
    e.deflectCount = repeat ? (e.deflectCount || 0) + 1 : 1;
    e.lastDeflectAt = tNow;
    e.shieldFlash = 1;
    emit('ram:deflect', { enemy: e, speed: measured, need, weak, pos: _hitPos, closing });
    emit('fx:shake', { amount: T.shakeBump * 1.4 });
    emit('fx:hitstop', { duration: T.hitstopRam });
    const hull = repeat ? Math.min(T.deflectRepeatHull, def.deflectHull ?? T.bumpHull) : (def.deflectHull ?? T.bumpHull);
    if (hull > 0 && P.alive) P.damage(hull, 'armor');
    // the second deflect in a row: tell the HUD (flash "BOOST OR HIT REAR")
    if (e.deflectCount === 2) emit('heavy:hint', { enemy: e, need, have: measured, weak, rearNeed: (def.armorSpeed || 0) * T.armorScale * (def.weakSpot ?? 1) });
    return true;
  }

  /**
   * Player vs hunter. _n points from the player to the hunter. Returns true if handled here.
   * - Hunter's nose not on the player (flank / rear contact): the normal ram rules (a fast player kills it).
   * - Nose on, but not an ARMED run (attack state, lock-on announced at least def.lockWarn s ago):
   *   a hunterBump (12) with no hunter death and a 1.5 s contact cooldown. No hit without a warning.
   * - Armed run, and the player's own nose is on the hunter (flying at it within hunterTradeCone,
   *   fast enough to ram): a trade. The hunter dies and the player takes hunterTrade x hitDamage.
   * - Armed run otherwise (it hits him from the side, the rear, or he is slow): a hit. hitDamage
   *   scaled by its speed (cause 'hunter'), knockback, it breaks off.
   */
  function hunterContact(P, E, e, closing, pSpeed, boosted, fast) {
    const def = e.def;
    const hAppr = Math.max(0, -e.vel.dot(_n));         // hunter speed toward the player
    const vs = e.vel.length();
    const nose = vs > 1 ? -e.vel.dot(_n) / vs : 0;     // 1 = hunter pointing straight at the player
    if (nose < T.hunterNose) return false;             // flank / rear: normal ram or bump
    if (P.state === 'launching') return false;         // launch invulnerability: plain bump
    const tNow = now();
    if (!hunterArmed(e, tNow)) {
      if (fast) return false;                          // a fast ram outside an armed run: normal ram rules (kill)
      stats.bumps++;
      _dv.copy(_n).multiplyScalar(-(Math.max(closing, 0) * 0.5 + T.bumpKnock));
      applyImpulse(P, _dv);
      e.vel.addScaledVector(_n, T.bumpKnock / (def.mass || 1));
      e.noHitUntil = tNow + T.hunterBumpCooldown;
      emit('bump', { enemy: e, pos: _hitPos, speed: closing, hunter: true });
      emit('fx:shake', { amount: T.shakeBump });
      const hb = bumpScale(T.hunterBump, closing);
      if (hb > 0 && P.alive) P.damage(hb, 'bump');
      return true;
    }
    const facing = pSpeed > 1 ? P.vel.dot(_n) / pSpeed : 0;
    const trade = fast && facing >= Math.cos(T.hunterTradeCone);
    const k = clamp(hAppr / (def.attackSpeed || 50), 0.5, 1.2);
    const dmg = (def.hitDamage || 40) * (trade ? 1 : k) * T.hunterDamageScale * (trade ? T.hunterTrade : 1);
    stats.hunterHits++;
    _dv.copy(_n).multiplyScalar(-((def.hitKnock || 16) * k * (trade ? 0.5 : 1)));
    _dv.addScaledVector(e.vel, 0.25);
    applyImpulse(P, _dv);
    emit('fx:shake', { amount: T.shakeHunter });
    if (trade) {
      stats.rams++; stats.kills++;
      emit('hunter:hit', { enemy: e, pos: _hitPos, speed: hAppr, damage: dmg, trade: true });
      E.damage(e, e.hp, 'ram', { byPlayer: true, boosted, trade: true });
      emit('ram', { enemy: e, pos: _hitPos, speed: closing, damage: e.maxHp, killed: true, boosted, trade: true });
      emit('fx:hitstop', { duration: T.hitstopHunter });
    } else {
      e.vel.addScaledVector(_n, (closing * 0.5) / (def.mass || 1));
      e.noHitUntil = tNow + T.hunterBumpCooldown;
      emit('hunter:hit', { enemy: e, pos: _hitPos, speed: hAppr, damage: dmg, trade: false });
      emit('fx:hitstop', { duration: T.hitstopHunter });
      E.breakOff?.(e, 'hit');
    }
    if (P.alive) P.damage(dmg, 'hunter');
    return true;
  }

  /** Bump hull cost grows with the closing speed: bumpBase + bumpPer20 x closing / 20, capped at `cap`. */
  function bumpScale(cap, closing) {
    return Math.min(cap, T.bumpBase + T.bumpPer20 * Math.max(0, closing) / 20);
  }

  /** A hunter's contact hurts only in an announced run: attack state, locked on >= def.lockWarn s ago. */
  function hunterArmed(e, tNow) {
    return e.state === 'attack' && e.lockedOn && tNow - (e.lockAt ?? -1e9) >= (e.def.lockWarn ?? 0);
  }

  /** Remove part of the player's closing velocity along n and shove the enemy away. */
  function deflect(P, e, closing, frac, mass) {
    const c = Math.max(closing, 0);
    _dv.copy(_n).multiplyScalar(-c * frac * Math.min(1, mass / (mass + 1)) - 2);
    applyImpulse(P, _dv);
    e.vel.addScaledVector(_n, (c * 0.5) / mass);
  }

  // ------------------------------------------------------------------ player vs buildings
  function playerVsTargets(P, targets) {
    if (P.state && P.state !== 'flying') return;
    const p0 = P.prevPos || P.pos, p1 = P.pos, r = P.radius ?? 0.9;
    const step = p0.distanceTo(p1);
    for (let i = 0; i < targets.length; i++) {
      const tg = targets[i];
      if (!tg.alive) continue;
      // the bridge's combat cylinders cover the air under the deck (for dives and bombs); its real
      // shape (deck, piers, abutments) is world.obstacles, which the player code already tests
      if (tg.kind === 'bridge' || tg.site === 'bridge') continue;
      const reach = tg.radius + step + r + 2;
      const dx = p1.x - tg.pos.x, dz = p1.z - tg.pos.z;
      if (dx * dx + dz * dz > reach * reach) continue;
      const t = sweptSphereTarget(p0, p1, r, tg, _n);
      if (t === null) continue;
      const vn = -P.vel.dot(_n);                     // speed into the surface
      stats.buildingHits++;
      if (vn >= T.buildingCrashSpeed) {
        emit('fx:shake', { amount: 1 });
        P.destroy('building');
        return;
      }
      // slide / bounce: put the drone back on the surface and reflect the normal component
      lerpPoint(p0, p1, t, _p);
      P.pos.copy(_p).addScaledVector(_n, 0.05);
      if (vn > 0) { _dv.copy(_n).multiplyScalar(vn * (1 + T.buildingBounce)); applyImpulse(P, _dv); }
      if (vn > T.buildingScrape && now() >= buildingCd) {
        buildingCd = now() + 0.4;
        emit('fx:shake', { amount: 0.25 + 0.4 * vn / T.buildingCrashSpeed });
        P.damage(T.buildingDamage * clamp(vn / T.buildingCrashSpeed, 0.2, 1), 'building');
        if (!P.alive) return;
      }
    }
  }

  // ------------------------------------------------------------------ enemies vs world
  /**
   * Static targets grouped by site (any site id, centre = centroid of its targets) for a cheap
   * broad phase; mobile targets (convoy trucks...) are kept apart and tested every frame.
   * Rebuilt whenever world.targets changes (missions enable sites and add actors).
   */
  function sitesFor(targets) {
    let same = siteCache && cacheKey.length === targets.length;
    for (let i = 0; same && i < targets.length; i++) if (cacheKey[i] !== targets[i]) same = false;
    if (same) return siteCache;
    cacheKey.length = 0; cacheKey.push(...targets);
    const groups = new Map(), mobile = [];
    for (const t of targets) {
      if (t.mobile) { mobile.push(t); continue; }
      const k = t.site ?? '_';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    }
    const sites = [];
    for (const [k, ts] of groups) {
      let x = 0, z = 0;
      for (const t of ts) { x += t.pos.x; z += t.pos.z; }
      x /= ts.length; z /= ts.length;
      let rr = 0;
      for (const t of ts) rr = Math.max(rr, Math.hypot(t.pos.x - x, t.pos.z - z) + t.radius + (t.height || 0) * 0.1);
      sites.push({ id: k, x, z, reach: rr + 12, targets: ts });
    }
    siteCache = { sites, mobile };
    return siteCache;
  }

  function impact(E, e, tg) {
    stats.impacts++;
    const dmg = e.def.damage * (TUNING.enemies?.damageScale ?? 1);
    game.systems?.defense?.damageTarget?.(tg, dmg, e.pos, e);
    E.kill(e, 'impact', { target: tg });
  }

  function enemiesVsWorld(E, targets) {
    const list = E.list;
    const cache = targets ? sitesFor(targets) : null;
    const sites = cache ? cache.sites : null, mobile = cache ? cache.mobile : null;
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      if (!e || !e.alive || e.def.attached) continue;
      if (e.pos.y <= hAt(e.pos.x, e.pos.z) + e.radius * 0.3) {
        stats.crashes++;
        E.kill(e, 'crash');
        continue;
      }
      if (!(e.def.damage > 0)) continue;
      // its own target if that is a moving actor (it may not be in world.targets)
      const own = e.target;
      if (own && own.alive && own.mobile && own.pos && sweptSphereTarget(e.prevPos, e.pos, e.radius, withHeight(own)) !== null) { impact(E, e, own); continue; }
      if (!sites) continue;
      for (let m = 0; m < mobile.length; m++) {
        const tg = mobile[m];
        if (!tg.alive || tg === own) continue;
        if (sweptSphereTarget(e.prevPos, e.pos, e.radius, withHeight(tg)) === null) continue;
        impact(E, e, tg);
        break;
      }
      if (!e.alive) continue;
      for (let s = 0; s < sites.length; s++) {
        const S = sites[s];
        const dx = e.pos.x - S.x, dz = e.pos.z - S.z, R = S.reach + e.radius;
        if (dx * dx + dz * dz > R * R) continue;
        for (let k = 0; k < S.targets.length; k++) {
          const tg = S.targets[k];
          if (!tg.alive) continue;
          if (sweptSphereTarget(e.prevPos, e.pos, e.radius, tg) === null) continue;
          impact(E, e, tg);
          break;
        }
        if (!e.alive) break;
      }
    }
  }

  // actors may lack radius / height: give them a sane cylinder without allocating
  const _cyl = { pos: null, radius: 2, height: 3 };
  function withHeight(t) {
    if (t.radius > 0 && t.height > 0) return t;
    _cyl.pos = t.pos; _cyl.radius = t.radius > 0 ? t.radius : 2.5; _cyl.height = t.height > 0 ? t.height : 3;
    return _cyl;
  }

  // ------------------------------------------------------------------ bomb blasts on the player
  const unsub = game.events?.on?.('bomb:explode', ({ pos, radius }) => {
    const P = game.player;
    if (!isAirborne(P)) return;
    const R = radius * T.blastRadiusScale, d = P.pos.distanceTo(pos);
    if (d >= R) return;
    emit('fx:shake', { amount: T.shakeBlast * (1 - d / R) });
    _dv.subVectors(P.pos, pos);
    if (_dv.lengthSq() > 1e-6) { _dv.setLength(12 * (1 - d / R)); applyImpulse(P, _dv); }
    P.damage(T.blastDamage * (1 - d / R), 'blast');
  });

  // ------------------------------------------------------------------ aim assist
  function getAimAssist(out = new THREE.Vector3()) {
    out.set(0, 0, 0);
    const P = game.player, E = game.enemies;
    if (!P || !P.alive || !E || (P.state && P.state !== 'flying')) { combat.lock = null; return out; }
    // (aim assist only in free flight; launching stays hands-off)
    const speed = P.vel.length();
    if (P.flight?.forward) _fwd.copy(P.flight.forward);
    else if (speed > 1e-3) _fwd.copy(P.vel).multiplyScalar(1 / speed);
    else { combat.lock = null; return out; }
    if (_fwd.lengthSq() < 1e-8) { combat.lock = null; return out; }
    _fwd.normalize();
    const cone = T.assistCone * Math.PI / 180, coneNear = T.assistConeNear * Math.PI / 180, range = T.assistRange;
    const nearR = T.assistNearRange;
    const prev = combat.lock && combat.lock.alive ? combat.lock : null;
    let best = null, bestScore = Infinity, bestD = 0;
    const list = E.list;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (!e.alive || (E.isShielded ? E.isShielded(e) : (e.def.immuneWhilePods && e.podsAlive > 0))) continue;
      _to.subVectors(e.pos, P.pos);
      const d = _to.length();
      if (d < 1e-3 || d > range + e.radius) continue;
      const ang = Math.acos(clamp(_to.dot(_fwd) / d, -1, 1));
      let half = (d <= nearR ? coneNear : d >= nearR * 1.5 ? cone : lerp(coneNear, cone, (d - nearR) / (nearR * 0.5))) + Math.atan(e.radius / d);
      if (e === prev) half *= T.lockHold;
      if (ang > half) continue;
      let score = ang / half + 0.6 * d / range;
      if (e === prev) score *= 0.7;
      if (score < bestScore) { bestScore = score; best = e; bestD = d; }
    }
    combat.lock = best;
    if (!best || speed < 4) return out;
    // lead the target by its velocity
    _to.subVectors(best.pos, P.pos).multiplyScalar(1 / Math.max(bestD, 1e-3));
    _rel.subVectors(P.vel, best.vel);
    const closing = _rel.dot(_to);
    const tgo = clamp(bestD / Math.max(closing, 8), 0, T.assistLead);
    _aim.copy(best.pos).addScaledVector(best.vel, tgo).sub(P.pos);
    if (_aim.lengthSq() < 1e-6) return out;
    _aim.setLength(speed);                             // desired velocity
    _err.subVectors(_aim, P.vel);
    _dv.copy(P.vel).multiplyScalar(1 / speed);
    _err.addScaledVector(_dv, -_err.dot(_dv));         // sideways part only: curve, don't speed up
    const boosted = !!(P.boosting || P.flight?.boosting);
    const near = 1 - clamp(bestD / range, 0, 1);
    const gain = T.assistGain * lerp(T.assistFar, T.assistNear, near) * (boosted ? T.assistBoost : 1);
    out.copy(_err).multiplyScalar(gain);
    const max = T.assistMax * (boosted ? T.assistBoost : 1);
    if (out.length() > max) out.setLength(max);
    return out;
  }

  // ------------------------------------------------------------------ update
  function update(dt) {
    const E = game.enemies;
    if (!E) return;
    if (combat.lock && !combat.lock.alive) combat.lock = null;
    const P = game.player;
    const targets = game.world?.targets;
    // rams only while airborne: a player sitting on a pad ('ready' / 'landed') is not rammable
    if (P && P.pos && P.vel && isAirborne(P)) {
      playerVsEnemies(P, E);
      if (P.alive && targets) playerVsTargets(P, targets);
    }
    enemiesVsWorld(E, targets);
  }

  const combat = {
    lock: null, stats, armorCheck,
    /** Live ram threshold (m/s) for the HUD. */
    get ramMinSpeed() { return T.ramMinSpeed; },
    update, getAimAssist,
    reset() { combat.lock = null; buildingCd = 0; siteCache = null; cacheKey.length = 0; },
    dispose() { unsub?.(); },
  };
  return combat;
}
