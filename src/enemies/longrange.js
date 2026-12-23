// Brains of the long-range wave (content round 3): one-way attack drones in formation (delta, screamer), a
// loitering munition (lance), a spotter plane, a stand-off strike plane (longbow) and the glide bomb it drops (arrow).
// Same contract as ai.js: brain(e, ctx, desired) writes a desired velocity. Importing this file adds them to BRAINS.
import { clamp, lerp } from '../core/math.js';
import { LAYOUT } from '../world/layout.js';
import {
  BRAINS, INIT_STATE, seek, orbit, holdAltitude, groundAhead, surfaceY, ensureTarget, pickTarget, pickNewTarget, aimAt, leaderOf, losClear,
} from './ai.js';
import * as THREE from 'three';

const _slot = new THREE.Vector3(), _from = new THREE.Vector3(), _vel = new THREE.Vector3();
const bySkill = (e, [a, b]) => lerp(a, b, e.skill ?? 0.5);

/** Horizontal velocity toward e.aim at `speed`; returns the horizontal distance. */
function headFor(e, x, z, speed, desired) {
  const dx = x - e.pos.x, dz = z - e.pos.z, d = Math.hypot(dx, dz);
  if (d > 1e-3) { desired.x = (dx / d) * speed; desired.z = (dz / d) * speed; }
  return d;
}

/** Spacing of the vee a type with def.formation flies: wider with skill, and wider still once one was lost. */
export function veeSpacing(e, squad) {
  const F = e.def.formation;
  return bySkill(e, F.spacing) * (squad && squad.members.length < squad.count ? F.openUp : 1);
}
/** Place in the vee behind leader L: the n-th living follower, alternating sides. Written to out. */
export function veePoint(e, L, out) {
  let n = 0;
  for (const m of e.squad.members) { if (m === e) break; if (m.alive && m !== L) n++; }
  const rank = Math.floor(n / 2) + 1, side = n % 2 ? -1 : 1, sp = veeSpacing(L, e.squad);
  const h = Math.hypot(L.vel.x, L.vel.z) || 1, hx = L.vel.x / h, hz = L.vel.z / h, back = e.def.formation.back;
  return out.set(L.pos.x + (-hz * side - hx * back) * sp * rank, L.pos.y + rank * 1.2, L.pos.z + (hx * side - hz * back) * sp * rank);
}

/** Shared dive: strobe and a warning for `windup` s, then straight at the target. Returns true while it runs. */
function dive(e, ctx, desired) {
  const def = e.def;
  if (e.state === 'windup') {
    e.timer -= ctx.dt; e.strobe = 1;
    if (e.target) aimAt(e, ctx);
    headFor(e, e.aim.x, e.aim.z, def.speed * 0.85, desired);
    desired.y = e.vertical ? 3 : 0;
    if (e.timer > 0) return true;
    e.state = 'dive'; e.timer = 0;
    ctx.manager.emit('enemy:dive', { enemy: e, target: e.target });
  }
  if (e.state !== 'dive') return false;
  e.timer += ctx.dt; e.noTerrain = true;
  const under = () => { e.aim.y = Math.min(e.aim.y, surfaceY(ctx, e.aim.x, e.aim.z) - 2); };
  if (e.target && e.target.alive) aimAt(e, ctx);
  else if (e.timer < (def.diveAbortTime ?? 1) && pickNewTarget(e, ctx)) { e.state = 'cruise'; e.onStation = 0; e.noTerrain = false; e.strobe = 0; return false; }
  else under();                                         // its target is gone: finish into the ground under it
  if (e.timer > (def.diveMaxTime ?? 9)) under();
  e.speedCap = def.diveSpeed; e.lonMax = def.diveAccel; e.latMax = e.timer < 1 ? def.diveAccel * 1.6 : def.diveTurnAccel;
  seek(e, e.aim, def.diveSpeed, desired);
  return true;
}
function startDive(e, ctx, desired, extra) {
  e.state = 'windup'; e.timer = e.def.windup; e.strobe = 1;
  ctx.manager.emit('enemy:telegraph', { id: e.id, type: 'dive', enemy: e, target: e.target, time: e.def.windup, ...extra });
  dive(e, ctx, desired);
}

/** Delta and screamer: straight to the target at height (in a vee behind the leader), then a shallow dive into it. */
function onewayBrain(e, ctx, desired) {
  const def = e.def;
  if (dive(e, ctx, desired)) return;
  ensureTarget(e, ctx);
  e.state = 'cruise';
  const L = def.formation ? leaderOf(e) : null;
  // the flight goes for one site, each drone for its own building there
  if (L && L.target && L.target.alive && e.target && !e.pinned && e.target.site !== L.target.site) {
    e.target = pickTarget(e, ctx, { onlySite: L.target.site }) || e.target; aimAt(e, ctx);
  }
  const drop = Math.max(10, e.pos.y - e.aim.y), reach = Math.max(def.diveMin, drop / Math.tan(def.diveAngle));
  const dh = Math.hypot(e.aim.x - e.pos.x, e.aim.z - e.pos.z);
  if (e.target && dh < reach + def.speed * def.windup && losClear(e, ctx, 1.5)) { startDive(e, ctx, desired); return; }
  if (L && L.state === 'cruise') {
    veePoint(e, L, _slot);
    desired.subVectors(_slot, e.pos).multiplyScalar(0.6).add(L.vel);
    const cap = def.speed * 1.3, l = desired.length();
    if (l > cap) desired.multiplyScalar(cap / l);
    e.speedCap = cap; e.inFormation = true;
    return;
  }
  headFor(e, e.aim.x, e.aim.z, def.speed, desired);
  holdAltitude(e, groundAhead(e, ctx, 3) + e.altPref, def.speed, desired, 0.6);
}

/** Lance: to the site, circle over it, then a steep dive; a pilot coming up from below makes it go at once. */
function lanceBrain(e, ctx, desired) {
  const def = e.def, p = ctx.player;
  if (dive(e, ctx, desired)) return;
  ensureTarget(e, ctx);
  const dh = Math.hypot(e.aim.x - e.pos.x, e.aim.z - e.pos.z);
  if (dh > def.loiterRadius * 1.6) {
    e.state = 'cruise';
    headFor(e, e.aim.x, e.aim.z, def.speed, desired);
  } else {
    if (e.state !== 'loiter' && e.target) { e.state = 'loiter'; ctx.manager.emit('enemy:station', { enemy: e, target: e.target, kind: 'loiter' }); }
    e.onStation += ctx.dt;
    orbit(e, e.aim.x, e.aim.z, def.loiterRadius, def.loiterSpeed, e.orbitDir, desired);
    e.speedCap = def.loiterSpeed * 1.3;
    if (e.target) {
      e.seen = ctx.airborne && e.onStation > 1 && p.pos.y < e.pos.y - def.seeBelow && e.pos.distanceTo(p.pos) < bySkill(e, def.seeRange);
      if ((e.seen || e.onStation > bySkill(e, def.loiterTime)) && losClear(e, ctx, 1.5)) { e.vertical = 1; startDive(e, ctx, desired, { seen: e.seen }); return; }
    }
  }
  holdAltitude(e, groundAhead(e, ctx, 3) + e.altPref, def.speed, desired, 0.6);
}

/** Spotter: circles a site; e.spotting while it is on station (manager.spottedAt reads it). Breaks away from a pilot on it. */
function spotterBrain(e, ctx, desired) {
  const def = e.def, p = ctx.player;
  ensureTarget(e, ctx);
  const R = bySkill(e, def.station), dh = Math.hypot(e.aim.x - e.pos.x, e.aim.z - e.pos.z);
  const on = !!e.target && dh < R * 1.35;
  e.onStation = on ? e.onStation + ctx.dt : 0;
  const spotting = on && e.onStation > def.spot.settle;
  if (spotting !== e.spotting) { e.spotting = spotting; ctx.manager.emit('site:spotted', { enemy: e, site: e.target?.site ?? e.siteBias, on: spotting }); }
  if (on) { e.state = 'station'; orbit(e, e.aim.x, e.aim.z, R, def.loiterSpeed, e.orbitDir, desired); e.speedCap = def.loiterSpeed * 1.3; }
  else { e.state = 'transit'; headFor(e, e.aim.x, e.aim.z, def.speed, desired); }
  if (ctx.airborne) {
    const dx = e.pos.x - p.pos.x, dz = e.pos.z - p.pos.z, d = Math.hypot(dx, dz) || 1;
    if (e.pos.distanceTo(p.pos) < def.dashRange) {       // full throttle, bending away from him
      e.speedCap = def.dashSpeed;
      desired.x += (dx / d) * def.dashSpeed * 0.8; desired.z += (dz / d) * def.dashSpeed * 0.8;
      const h = Math.hypot(desired.x, desired.z) || 1;
      desired.x *= def.dashSpeed / h; desired.z *= def.dashSpeed / h;
    }
  }
  holdAltitude(e, groundAhead(e, ctx, 3) + e.altPref, def.speed, desired, 0.6);
}

/** Longbow: circles far out and lets go a glide bomb at a time; out of bombs, it turns for home. */
function longbowBrain(e, ctx, desired) {
  const def = e.def, W = def.launch, M = ctx.manager;
  if (e.state === 'leave') {
    const r = Math.hypot(e.pos.x, e.pos.z) || 1, sp = def.speed * 1.1;
    desired.set((e.pos.x / r) * sp, 0, (e.pos.z / r) * sp);
    e.speedCap = sp; e.noContain = true;
    holdAltitude(e, groundAhead(e, ctx, 3) + e.altPref, def.speed, desired, 0.5);
    if (r > LAYOUT.playRadius - 80) { M.emit('enemy:escaped', { enemy: e, pos: e.pos }); M.kill(e, 'escape'); }
    return;
  }
  ensureTarget(e, ctx);
  const R = bySkill(e, def.standoff), dh = Math.hypot(e.aim.x - e.pos.x, e.aim.z - e.pos.z);
  if (dh > R * 1.2) { e.state = 'transit'; headFor(e, e.aim.x, e.aim.z, def.speed, desired); }
  else {
    if (e.state === 'transit') { e.state = 'station'; e.launchAt = ctx.now + 3; M.emit('enemy:station', { enemy: e, target: e.target, kind: 'standoff' }); }
    orbit(e, e.aim.x, e.aim.z, R, def.loiterSpeed, e.orbitDir, desired);
    e.speedCap = def.loiterSpeed * 1.3;
  }
  if (e.target && e.state === 'station' && ctx.now >= e.launchAt) {
    e.state = 'launch'; e.timer = W.windup; e.bayOpen = 1;
    M.emit('enemy:telegraph', { id: e.id, type: 'launch', enemy: e, target: e.target, time: W.windup });
  }
  if (e.state === 'launch') {
    e.timer -= ctx.dt;
    if (e.timer <= 0) {
      e.launches++; e.bayOpen = 0;
      if (e.target) {
        _from.set(e.pos.x, e.pos.y - e.radius - 1.5, e.pos.z);
        _vel.copy(e.vel); _vel.y -= 3;
        const b = M.spawn(W.type, _from, { vel: _vel, target: e.target, parent: e, skill: e.skill, tag: e.tag });
        b.noHitUntil = ctx.now + 0.3;
        M.emit('longbow:launch', { enemy: e, bomb: b, target: e.target, left: W.count - e.launches });
      }
      e.launchAt = ctx.now + bySkill(e, W.every);
      e.state = e.launches >= W.count ? 'leave' : 'station';
    }
  }
  holdAltitude(e, groundAhead(e, ctx, 3) + e.altPref, def.speed, desired, 0.5);
}

/** Arrow: a straight glide from where it was let go to its target. */
function arrowBrain(e, ctx, desired) {
  const def = e.def;
  ensureTarget(e, ctx);
  const dh = headFor(e, e.aim.x, e.aim.z, def.speed, desired);
  if (!e.glideFrom) { e.glideFrom = Math.max(dh, 1); e.glideY = e.pos.y; }
  if (dh < def.terminalRange) { e.state = 'dive'; e.terminal = true; seek(e, e.aim, def.speed, desired); return; }
  e.state = 'glide';
  holdAltitude(e, lerp(e.aim.y + 6, e.glideY, clamp(dh / e.glideFrom, 0, 1)), def.speed, desired, 1);
}

Object.assign(BRAINS, { oneway: onewayBrain, lance: lanceBrain, spotter: spotterBrain, longbow: longbowBrain, arrow: arrowBrain });
Object.assign(INIT_STATE, { oneway: 'cruise', lance: 'cruise', spotter: 'transit', longbow: 'transit', arrow: 'glide' });
