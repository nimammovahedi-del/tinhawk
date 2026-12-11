// Combat: player-vs-enemy rams (swept, no tunnelling), player-vs-building, enemy-vs-target impacts,
// enemy-vs-terrain crashes, bomb blasts on the player, and aim assist. See docs/ARCHITECTURE.md.
import * as THREE from 'three';
import { registerTuning, TUNING } from '../config.js';
import { clamp, lerp } from '../core/math.js';
import { heightAt as terrainHeight } from '../world/terrain.js';
import { LAYOUT } from '../world/layout.js';
import { sweptSpheres, sweptSphereTarget, lerpPoint } from './collision.js';

export const COMBAT_TUNING = registerTuning('combat', {
  ramMinSpeed: 20,        // ram if the player's speed OR the closing speed reaches this (m/s); else a bump
  hitBonus: 0.6,          // extra radius added to the player for ram tests (m)
  ramDamage: 1,
  boostRamDamage: 2,
  ramHullScale: 1,        // multiplies def.ramHull (hull cost of a clean ram)
  ramKeepSpeed: 0.92,     // fraction of speed the player keeps after a killing ram
  ramDeflect: 0.55,       // fraction of the closing speed removed when a ram does not kill
  hitCooldown: 0.35,      // s before the same enemy can be hit again after a non-lethal ram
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
  assistRange: 70,        // m
  assistGain: 2.2,        // 1/s: how fast the sideways velocity error is corrected
  assistMax: 26,          // m/s^2 cap
  assistNear: 1.6,        // gain multiplier at point-blank range
  assistFar: 0.5,         // gain multiplier at max range
  assistBoost: 1.35,      // gain multiplier while boosting
  assistLead: 1.2,        // max lead time (s)
  lockHold: 1.3,          // cone multiplier for the current lock (hysteresis)
}, {
  ramMinSpeed: { min: 0, max: 40, step: 0.5 },
  hitBonus: { min: 0, max: 3, step: 0.05 },
  ramDamage: { min: 1, max: 4, step: 1 },
  boostRamDamage: { min: 1, max: 6, step: 1 },
  ramHullScale: { min: 0, max: 4, step: 0.1 },
  ramKeepSpeed: { min: 0.3, max: 1, step: 0.01 },
  ramDeflect: { min: 0, max: 1.5, step: 0.05 },
  hitCooldown: { min: 0, max: 1.5, step: 0.05 },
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
  assistRange: { min: 10, max: 200, step: 1 },
  assistGain: { min: 0, max: 8, step: 0.05 },
  assistMax: { min: 0, max: 80, step: 1 },
  assistNear: { min: 0, max: 4, step: 0.05 },
  assistFar: { min: 0, max: 4, step: 0.05 },
  assistBoost: { min: 0.5, max: 3, step: 0.05 },
  assistLead: { min: 0, max: 3, step: 0.05 },
  lockHold: { min: 1, max: 2, step: 0.05 },
});

const _p = new THREE.Vector3(), _q = new THREE.Vector3(), _n = new THREE.Vector3(), _rel = new THREE.Vector3();
const _dv = new THREE.Vector3(), _hitPos = new THREE.Vector3(), _to = new THREE.Vector3(), _fwd = new THREE.Vector3();
const _aim = new THREE.Vector3(), _err = new THREE.Vector3();

export function createCombat(game) {
  const T = COMBAT_TUNING;
  const hAt = (x, z) => (game.world?.heightAt || terrainHeight)(x, z);
  let buildingCd = 0;
  let siteCache = null, siteCacheFor = null;
  const stats = { rams: 0, kills: 0, bumps: 0, impacts: 0, crashes: 0, buildingHits: 0 };

  const now = () => game.time?.now ?? 0;
  const emit = (n, p) => game.events?.emit(n, p);

  function applyImpulse(P, dv) {
    if (P.flight?.applyImpulse) P.flight.applyImpulse(dv);
    else P.vel?.add(dv);
  }

  // ------------------------------------------------------------------ player vs enemy
  function playerVsEnemies(P, E) {
    const list = E.list;
    const rP = (P.radius ?? 0.9) + T.hitBonus;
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

    if (def.immuneWhilePods && e.podsAlive > 0) {
      // shielded core: glance off, no damage to it
      E.damage(e, 1, 'ram', { byPlayer: true });       // lets the manager flag the shield hit
      deflect(P, e, closing, 1.0, mass);
      if (def.ramHull > 0) P.damage(def.ramHull * T.ramHullScale, 'ram');
      e.noHitUntil = tNow + T.bumpCooldown;
      stats.bumps++;
      emit('bump', { enemy: e, pos: _hitPos, speed: closing, immune: true });
      emit('fx:shake', { amount: T.shakeBump });
      return;
    }

    const pSpeed = P.vel.length();
    if (pSpeed >= T.ramMinSpeed || closing >= T.ramMinSpeed) {
      const dmg = boosted ? T.boostRamDamage : T.ramDamage;
      const killed = E.damage(e, dmg, 'ram', { byPlayer: true, boosted });
      stats.rams++;
      if (killed) {
        stats.kills++;
        _dv.copy(P.vel).multiplyScalar(-(1 - T.ramKeepSpeed));
        applyImpulse(P, _dv);
      } else {
        deflect(P, e, closing, T.ramDeflect, mass);
        e.noHitUntil = tNow + T.hitCooldown;
      }
      const hull = (def.ramHull || 0) * T.ramHullScale;
      emit('ram', { enemy: e, pos: _hitPos, speed: closing, damage: dmg, killed, boosted });
      const stop = killed ? (e.isBoss ? T.hitstopBoss : boosted ? T.hitstopBoost : T.hitstopKill) : T.hitstopRam;
      emit('fx:hitstop', { duration: stop });
      emit('fx:shake', { amount: killed ? (e.isBoss ? 1 : T.shakeKill) : T.shakeRam });
      if (hull > 0 && P.alive) P.damage(hull, 'ram');
    } else {
      stats.bumps++;
      _dv.copy(_n).multiplyScalar(-(Math.max(closing, 0) + T.bumpKnock));
      applyImpulse(P, _dv);
      e.vel.addScaledVector(_n, T.bumpKnock / mass);
      e.noHitUntil = tNow + T.bumpCooldown;
      emit('bump', { enemy: e, pos: _hitPos, speed: closing });
      emit('fx:shake', { amount: T.shakeBump });
      const hull = T.bumpHull;
      if (hull > 0 && P.alive) P.damage(hull, 'bump');
    }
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
  function sitesFor(targets) {
    if (siteCacheFor === targets && siteCache) return siteCache;
    const S = LAYOUT.sites;
    siteCache = Object.keys(S).map(k => {
      const ts = targets.filter(t => t.site === k);
      let rr = S[k].radius;
      for (const t of ts) rr = Math.max(rr, Math.hypot(t.pos.x - S[k].x, t.pos.z - S[k].z) + t.radius);
      return { id: k, x: S[k].x, z: S[k].z, reach: rr + 12, targets: ts };
    });
    siteCacheFor = targets;
    return siteCache;
  }

  function enemiesVsWorld(E, targets) {
    const list = E.list;
    const sites = targets ? sitesFor(targets) : null;
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      if (!e || !e.alive || e.def.attached) continue;
      if (e.pos.y <= hAt(e.pos.x, e.pos.z) + e.radius * 0.3) {
        stats.crashes++;
        E.kill(e, 'crash');
        continue;
      }
      if (!sites || !(e.def.damage > 0)) continue;
      for (let s = 0; s < sites.length; s++) {
        const S = sites[s];
        const dx = e.pos.x - S.x, dz = e.pos.z - S.z, R = S.reach + e.radius;
        if (dx * dx + dz * dz > R * R) continue;
        for (let k = 0; k < S.targets.length; k++) {
          const tg = S.targets[k];
          if (!tg.alive) continue;
          if (sweptSphereTarget(e.prevPos, e.pos, e.radius, tg) === null) continue;
          stats.impacts++;
          const dmg = e.def.damage * (TUNING.enemies?.damageScale ?? 1);
          game.systems?.defense?.damageTarget?.(tg, dmg, e.pos, e);
          E.kill(e, 'impact', { target: tg });
          break;
        }
        if (!e.alive) break;
      }
    }
  }

  // ------------------------------------------------------------------ bomb blasts on the player
  const unsub = game.events?.on?.('bomb:explode', ({ pos, radius }) => {
    const P = game.player;
    if (!P || !P.alive || !P.pos) return;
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
    const speed = P.vel.length();
    if (P.flight?.forward) _fwd.copy(P.flight.forward);
    else if (speed > 1e-3) _fwd.copy(P.vel).multiplyScalar(1 / speed);
    else { combat.lock = null; return out; }
    if (_fwd.lengthSq() < 1e-8) { combat.lock = null; return out; }
    _fwd.normalize();
    const cone = T.assistCone * Math.PI / 180, range = T.assistRange;
    const prev = combat.lock && combat.lock.alive ? combat.lock : null;
    let best = null, bestScore = Infinity, bestD = 0;
    const list = E.list;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (!e.alive || (e.def.immuneWhilePods && e.podsAlive > 0)) continue;
      _to.subVectors(e.pos, P.pos);
      const d = _to.length();
      if (d < 1e-3 || d > range + e.radius) continue;
      const ang = Math.acos(clamp(_to.dot(_fwd) / d, -1, 1));
      let half = cone + Math.atan(e.radius / d);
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
    if (P && P.alive && P.pos && P.vel) {
      playerVsEnemies(P, E);
      if (P.alive && targets) playerVsTargets(P, targets);
    }
    enemiesVsWorld(E, targets);
  }

  const combat = {
    lock: null, stats,
    /** Live ram threshold (m/s) for the HUD. */
    get ramMinSpeed() { return T.ramMinSpeed; },
    update, getAimAssist,
    reset() { combat.lock = null; buildingCd = 0; },
    dispose() { unsub?.(); },
  };
  return combat;
}
