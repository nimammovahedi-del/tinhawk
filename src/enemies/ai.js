// Enemy AI: a small steering toolkit plus one "brain" per enemy type.
//
// Everything here is a pure function over enemy state + a context object, so it runs in Node
// without a scene. The manager drives it every step:
//
//   desired.set(0, 0, 0)
//   BRAINS[def.brain](e, ctx, desired)      // brain writes a desired velocity (m/s), may change state
//   separation / containment / avoidTerrain // shared modifiers (skipped while e.noTerrain)
//   steer(e, ctx, desired, acc)             // desired velocity -> acceleration with turn limits
//
// ctx = { game, manager, T /* enemies tuning */, rng, dt, now, grid /* SpatialGrid */ }
// Brains may call ctx.manager.kill / dropBomb / spawn / emit.
import * as THREE from 'three';
import { clamp, lerp, angleDelta } from '../core/math.js';
import { heightAt as terrainHeight, segmentHitsTerrain } from '../world/terrain.js';
import { LAYOUT } from '../world/layout.js';
import { targetAimPoint } from '../world/targets.js';

const UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const _aim = new THREE.Vector3(), _f = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _qTarget = new THREE.Quaternion();
const NEIGH = [];     // scratch neighbour list (enemy refs), reused every query

const hAt = (ctx, x, z) => (ctx.game.world?.heightAt || terrainHeight)(x, z);

// ---------------------------------------------------------------------------------------------
// Spatial hash grid over XZ for neighbour queries: O(n) rebuild, O(k) query.
// ---------------------------------------------------------------------------------------------
export class SpatialGrid {
  constructor(cell = 24, buckets = 2048, capacity = 1024) {
    this.cell = cell; this.mask = buckets - 1;
    this.heads = new Int32Array(buckets);
    this.next = new Int32Array(capacity);
    this.items = new Array(capacity);
    this.count = 0;
  }
  _hash(cx, cz) { return ((Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) >>> 0) & this.mask; }
  rebuild(list) {
    this.heads.fill(-1);
    if (list.length > this.next.length) { this.next = new Int32Array(list.length * 2); this.items.length = list.length * 2; }
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (!e.alive) continue;
      const h = this._hash(Math.floor(e.pos.x / this.cell), Math.floor(e.pos.z / this.cell));
      this.items[n] = e; this.next[n] = this.heads[h]; this.heads[h] = n; n++;
    }
    this.count = n;
  }
  /** Fill out[] with candidates near (x, z) within radius (caller still checks distance). Returns count. */
  query(x, z, radius, out = NEIGH) {
    out.length = 0;
    const c = this.cell;
    const x0 = Math.floor((x - radius) / c), x1 = Math.floor((x + radius) / c);
    const z0 = Math.floor((z - radius) / c), z1 = Math.floor((z + radius) / c);
    const seen = this._seen || (this._seen = new Int32Array(64));
    let ns = 0;
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const h = this._hash(cx, cz);
      let dup = false;
      for (let k = 0; k < ns; k++) if (seen[k] === h) { dup = true; break; }
      if (dup) continue;
      if (ns < 64) seen[ns++] = h;
      for (let i = this.heads[h]; i !== -1; i = this.next[i]) out.push(this.items[i]);
    }
    return out.length;
  }
}

// ---------------------------------------------------------------------------------------------
// Steering toolkit. Each writes or adds to a desired velocity vector (m/s).
// ---------------------------------------------------------------------------------------------

/** out = full-speed velocity toward point. */
export function seek(e, point, speed, out) {
  out.subVectors(point, e.pos);
  const d = out.length();
  return d > 1e-6 ? out.multiplyScalar(speed / d) : out.set(0, 0, 0);
}

/** Like seek but slows down inside slowRadius. */
export function arrive(e, point, speed, slowRadius, out) {
  out.subVectors(point, e.pos);
  const d = out.length();
  if (d < 1e-6) return out.set(0, 0, 0);
  return out.multiplyScalar(speed * Math.min(1, d / slowRadius) / d);
}

/** Seek the predicted position of a moving body. */
export function pursue(e, pos, vel, speed, out, maxLead = 2) {
  const d = e.pos.distanceTo(pos);
  const t = Math.min(maxLead, d / Math.max(speed, 1));
  _c.copy(pos).addScaledVector(vel, t);
  return seek(e, _c, speed, out);
}

/** Flee the predicted position of a moving body. */
export function evade(e, pos, vel, speed, out, maxLead = 1) {
  pursue(e, pos, vel, speed, out, maxLead);
  return out.negate();
}

/** Add a separation push away from nearby enemies. */
export function separation(e, ctx, radius, weight, out) {
  if (!ctx.grid || radius <= 0) return out;
  const n = ctx.grid.query(e.pos.x, e.pos.z, radius + 6);
  for (let i = 0; i < n; i++) {
    const o = NEIGH[i];
    if (o === e || !o.alive || o.def.attached || o === e.parent || o.parent === e) continue;
    const r = radius + o.radius;
    _a.subVectors(e.pos, o.pos);
    const d2 = _a.lengthSq();
    if (d2 >= r * r || d2 < 1e-8) continue;
    const d = Math.sqrt(d2);
    // heavier neighbours push harder, light ones barely move a heavy enemy
    const mo = o.def.mass || 1, me = e.def.mass || 1;
    const m = Math.min(1, (2 * mo) / (mo + me));
    out.addScaledVector(_a, (weight * m * (1 - d / r)) / d);
  }
  return out;
}

/** Boids-lite cohesion + alignment + separation with same-type neighbours. Adds to out. */
export function flock(e, ctx, params, speed, out) {
  if (!ctx.grid) return out;
  const n = ctx.grid.query(e.pos.x, e.pos.z, params.radius);
  let cnt = 0;
  _a.set(0, 0, 0); _b.set(0, 0, 0);
  const r2 = params.radius * params.radius;
  for (let i = 0; i < n; i++) {
    const o = NEIGH[i];
    if (o === e || !o.alive || o.type !== e.type) continue;
    if (o.pos.distanceToSquared(e.pos) > r2) continue;
    _a.add(o.pos); _b.add(o.vel); cnt++;
  }
  if (cnt > 0) {
    _a.multiplyScalar(1 / cnt).sub(e.pos);          // toward centre
    const dl = _a.length();
    if (dl > 1e-6) out.addScaledVector(_a, (params.cohesion * speed * Math.min(1, dl / params.radius)) / dl);
    _b.multiplyScalar(1 / cnt);
    const bl = _b.length();
    if (bl > 1e-6) out.addScaledVector(_b, (params.alignment * speed * 0.5) / bl);
  }
  return out;
}

/** Random-walk wander: adds a sideways horizontal component. */
export function wander(e, ctx, amount, out) {
  e.wanderAngle = (e.wanderAngle || 0) + (ctx.rng() - 0.5) * 4 * ctx.dt;
  e.wanderAngle = clamp(e.wanderAngle, -1, 1);
  const h = Math.hypot(e.vel.x, e.vel.z) || 1;
  out.x += (-e.vel.z / h) * e.wanderAngle * amount;
  out.z += (e.vel.x / h) * e.wanderAngle * amount;
  return out;
}

/** Sinusoidal sideways weave relative to the direction (dx, dz). */
export function weave(e, dx, dz, amp, freq, out) {
  const h = Math.hypot(dx, dz) || 1, s = Math.sin(e.age * freq + e.phase) * amp;
  out.x += (-dz / h) * s; out.z += (dx / h) * s;
  return out;
}

/** Set out.y so the enemy drifts toward altitude y (absolute). */
export function holdAltitude(e, y, speed, out, gain = 0.8) {
  out.y = clamp((y - e.pos.y) * gain, -speed * 0.55, speed * 0.6);
  return out;
}

/** Ground height ahead: max over the current position and a point `ahead` seconds out. */
export function groundAhead(e, ctx, ahead = 1.5) {
  return Math.max(hAt(ctx, e.pos.x, e.pos.z), hAt(ctx, e.pos.x + e.vel.x * ahead, e.pos.z + e.vel.z * ahead));
}

/**
 * Terrain avoidance by look-ahead: samples the ground along the horizontal velocity (and the
 * desired heading) and raises desired.y to a minimum climb rate that keeps `clearance` metres
 * above every sample in time. Writes e.vyMin (used by steer() as a priority override).
 */
export function avoidTerrain(e, ctx, desired, clearance, lookDist) {
  const px = e.pos.x, pz = e.pos.z, py = e.pos.y;
  let hs = Math.hypot(e.vel.x, e.vel.z);
  let vyMin = -Infinity;
  const g0 = hAt(ctx, px, pz) + clearance;
  if (py < g0) vyMin = (g0 - py) / 0.4;
  for (let pass = 0; pass < 2; pass++) {
    // pass 0: along current velocity, pass 1: along desired direction
    let dx, dz, sp;
    if (pass === 0) { dx = e.vel.x; dz = e.vel.z; sp = hs; }
    else { dx = desired.x; dz = desired.z; sp = Math.hypot(dx, dz); }
    if (sp < 0.5) continue;
    dx /= sp; dz /= sp;
    const spd = Math.max(sp, hs, 4);
    for (let k = 1; k <= 5; k++) {
      const s = (lookDist * k) / 5;
      const need = hAt(ctx, px + dx * s, pz + dz * s) + clearance;
      if (py >= need) continue;
      const t = Math.max(s / spd, 0.4);
      const v = (need - py) / t;
      if (v > vyMin) vyMin = v;
    }
  }
  e.vyMin = vyMin;
  if (vyMin > desired.y) desired.y = vyMin;
  return desired;
}

/** Keep inside the play radius and below the ceiling. */
export function contain(e, ctx, desired, speed) {
  const r = Math.hypot(e.pos.x, e.pos.z), lim = LAYOUT.playRadius - 110;
  if (r > lim) {
    const k = clamp((r - lim) / 100, 0, 1.5) * speed;
    desired.x -= (e.pos.x / r) * k; desired.z -= (e.pos.z / r) * k;
  }
  const ceil = LAYOUT.ceiling - 15;
  if (e.pos.y > ceil) desired.y = Math.min(desired.y, (ceil - e.pos.y) * 0.8);
  return desired;
}

/**
 * Convert a desired velocity into an acceleration (written to acc) with separate limits on
 * speed change (e.lonMax) and sideways turning (e.latMax). Terrain climb (e.vyMin) overrides.
 */
export function steer(e, ctx, desired, acc) {
  const k = ctx.T.response;
  acc.subVectors(desired, e.vel).multiplyScalar(k);
  const s = e.vel.length();
  const lonMax = e.lonMax * ctx.T.accelScale, latMax = e.latMax * ctx.T.accelScale;
  if (s > 0.5) {
    _f.copy(e.vel).multiplyScalar(1 / s);
    let lon = acc.dot(_f);
    acc.addScaledVector(_f, -lon);                 // acc is now the lateral part
    const lat = acc.length();
    if (lat > latMax) acc.multiplyScalar(latMax / lat);
    lon = clamp(lon, -lonMax, lonMax);
    acc.addScaledVector(_f, lon);
  } else {
    const m = Math.max(lonMax, latMax), l = acc.length();
    if (l > m) acc.multiplyScalar(m / l);
  }
  if (!e.noTerrain && e.vyMin > e.vel.y) {
    acc.y = Math.max(acc.y, Math.min(ctx.T.climbAccel, (e.vyMin - e.vel.y) * 4));
  }
  return acc;
}

// ---------------------------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------------------------

/**
 * Pick a target by weight, site preference and distance, with some randomness.
 * opts.site biases toward one site; opts.onlySite restricts the choice to one site while it has
 * anything alive; opts.exclude skips one target when others are available.
 */
export function pickTarget(e, ctx, opts = {}) {
  const targets = ctx.game.world?.targets;
  if (!targets || !targets.length) return null;
  const prefs = e.def.prefs || {};
  const bias = opts.site ?? e.siteBias ?? null;
  let only = opts.onlySite || null;
  if (only && !targets.some(t => t.alive && t.site === only && t !== opts.exclude)) only = null;
  let best = null, bestScore = -1;
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (!t.alive || t === opts.exclude || (only && t.site !== only)) continue;
    const d = Math.hypot(t.pos.x - e.pos.x, t.pos.z - e.pos.z);
    let w = t.weight * (prefs[t.site] ?? 1);
    if (bias && t.site === bias) w *= 3;
    const s = (w / (1 + d / 350)) * (0.5 + ctx.rng());
    if (s > bestScore) { bestScore = s; best = t; }
  }
  if (!best && opts.exclude && opts.exclude.alive) best = opts.exclude;
  return best;
}

/** Keep e.target valid (re-target when it dies) and write its aim point to e.aim. */
export function ensureTarget(e, ctx) {
  if (!e.target || !e.target.alive) {
    const old = e.target;
    if (old) e.siteBias = old.site;               // stay on the same site if anything is left there
    e.target = pickTarget(e, ctx, { exclude: old, onlySite: old?.site });
    if (e.target && e.target !== old) e.retargets = (e.retargets || 0) + 1;
  }
  if (e.target) targetAimPoint(e.target, e.aim);
  else if (!e.hasLoiter) {                          // nothing left alive anywhere: circle the valley centre
    e.aim.set(0, hAt(ctx, 0, 0) + 80, 0);
  }
  return e.target;
}

/** Throttled line-of-sight check from the enemy to e.aim (cached for 0.25 s). */
function losClear(e, ctx, clearance = 1.5) {
  if (ctx.now >= e.losAt) {
    e.losAt = ctx.now + 0.25;
    e.los = segmentHitsTerrain(e.pos, e.aim, clearance, 5) < 0;
  }
  return e.los;
}

/**
 * Shared cruise behaviour: horizontal seek toward e.aim at `speed`, holding the enemy's
 * preferred band altitude above the ground ahead. Returns the horizontal distance to the aim.
 */
function cruise(e, ctx, desired, speed) {
  const dx = e.aim.x - e.pos.x, dz = e.aim.z - e.pos.z, dh = Math.hypot(dx, dz);
  if (dh > 1e-3) { desired.x = (dx / dh) * speed; desired.z = (dz / dh) * speed; }
  const ground = groundAhead(e, ctx, 1.5);
  let y = ground + e.altPref;
  // descend toward the target height on the way in
  const near = e.def.terminalRange * 2.2;
  if (near > 0 && dh < near) y = Math.max(lerp(e.aim.y + e.def.alt[0] * 0.5, y, dh / near), ground + e.def.clearance);
  holdAltitude(e, y, speed, desired);
  return dh;
}

/** Straight-in terminal attack on e.aim (terrain avoidance off, floor clamp lowered). */
function attack(e, desired, speed) {
  seek(e, e.aim, speed, desired);
  e.terminal = true;
}

// ---------------------------------------------------------------------------------------------
// Brains
// ---------------------------------------------------------------------------------------------

function scoutBrain(e, ctx, desired) {
  const def = e.def;
  ensureTarget(e, ctx);
  const p = ctx.game.player;
  e.evadeCd -= ctx.dt;

  if (e.state === 'jink') {
    e.timer -= ctx.dt;
    e.speedCap = def.evadeSpeed;
    desired.copy(e.jinkDir).multiplyScalar(def.evadeSpeed);
    if (e.timer <= 0) { e.state = 'approach'; e.evadeCd = def.evadeCooldown; }
    return;
  }

  // jink when the player is close and closing fast
  if (e.state !== 'attack' && p && p.alive && e.evadeCd <= 0) {
    _a.subVectors(e.pos, p.pos);
    const d = _a.length();
    if (d < def.evadeRange && d > 1e-3) {
      _a.multiplyScalar(1 / d);
      _b.subVectors(p.vel, e.vel);
      const closing = _b.dot(_a);
      if (closing > def.evadeClosing) {
        if (ctx.rng() < def.evadeChance) {
          // break sideways relative to the player's line of approach, a bit up or down
          _c.crossVectors(_a, UP);
          if (_c.lengthSq() < 1e-6) _c.set(1, 0, 0);
          _c.normalize().multiplyScalar(ctx.rng() < 0.5 ? -1 : 1);
          _c.y += (ctx.rng() - 0.35) * 0.8;
          _c.addScaledVector(_a, 0.35).normalize();
          e.jinkDir.copy(_c);
          e.state = 'jink'; e.timer = def.evadeTime;
          e.speedCap = def.evadeSpeed;
          desired.copy(e.jinkDir).multiplyScalar(def.evadeSpeed);
          ctx.manager.emit('enemy:evade', { enemy: e });
          return;
        }
        e.evadeCd = def.evadeCooldown * 0.5;   // decided not to dodge: don't re-roll every frame
      }
    }
  }

  const dh = Math.hypot(e.aim.x - e.pos.x, e.aim.z - e.pos.z);
  if (e.target && dh < def.terminalRange && losClear(e, ctx)) { e.state = 'attack'; attack(e, desired, def.speed); return; }
  if (e.state === 'attack') e.state = 'approach';
  cruise(e, ctx, desired, def.speed);
  weave(e, e.aim.x - e.pos.x, e.aim.z - e.pos.z, def.speed * def.weaveAmp, def.weaveFreq, desired);
}

function kamikazeBrain(e, ctx, desired) {
  const def = e.def;
  if (e.state === 'dive') {
    e.timer += ctx.dt;
    e.noTerrain = true;
    // committed: track the target only while it lives, otherwise hold the last aim point
    if (e.target && e.target.alive) targetAimPoint(e.target, e.aim);
    e.speedCap = def.diveSpeed;
    e.lonMax = def.diveAccel;
    e.latMax = e.timer < def.diveEntryTime ? def.diveEntryAccel : def.diveTurnAccel;
    seek(e, e.aim, def.diveSpeed, desired);
    return;
  }
  ensureTarget(e, ctx);
  e.state = 'cruise';
  const dx = e.aim.x - e.pos.x, dz = e.aim.z - e.pos.z, dh = Math.hypot(dx, dz);
  if (dh > 1e-3) { desired.x = (dx / dh) * def.speed; desired.z = (dz / dh) * def.speed; }
  const ground = groundAhead(e, ctx, 3);
  holdAltitude(e, Math.max(ground + e.altPref, e.aim.y + def.cruiseAlt * 0.8), def.speed, desired, 0.6);
  if (!e.target) return;
  const drop = e.pos.y - e.aim.y;
  const commitDist = drop / Math.tan(def.diveAngle);
  if (dh <= commitDist && drop > 10 && losClear(e, ctx, 2)) {
    e.state = 'dive'; e.timer = 0; e.noTerrain = true;
    ctx.manager.emit('enemy:dive', { enemy: e, target: e.target });
    kamikazeBrain(e, ctx, desired);
  }
}

function bomberBrain(e, ctx, desired) {
  const def = e.def, B = def.bomb, g = ctx.T.gravity;
  e.bombCd -= ctx.dt;
  if (e.state === 'egress') {
    e.timer -= ctx.dt;
    if (e.target && e.target.alive) targetAimPoint(e.target, e.aim);
    // keep flying straight-ish through the pass
    const h = Math.hypot(e.vel.x, e.vel.z) || 1;
    desired.set((e.vel.x / h) * def.speed, 0, (e.vel.z / h) * def.speed);
    wander(e, ctx, def.speed * 0.3, desired);
    holdAltitude(e, groundAhead(e, ctx, 3) + e.altPref, def.speed, desired, 0.5);
    tryDrop(e, ctx, g, B);
    if (e.timer <= 0) {
      e.state = 'run'; e.runTime = 0; e.passDrops = 0;
      const old = e.target;
      e.target = pickTarget(e, ctx, { exclude: old, site: old?.site });
    }
    return;
  }
  ensureTarget(e, ctx);
  e.state = 'run';
  e.runTime += ctx.dt;
  const dx = e.aim.x - e.pos.x, dz = e.aim.z - e.pos.z, dh = Math.hypot(dx, dz);
  if (dh > 1e-3) { desired.x = (dx / dh) * def.speed; desired.z = (dz / dh) * def.speed; }
  holdAltitude(e, groundAhead(e, ctx, 3) + e.altPref, def.speed, desired, 0.5);
  if (tryDrop(e, ctx, g, B)) { e.state = 'egress'; e.timer = B.egressTime; }
  else if (e.runTime > B.maxRunTime) { e.runTime = 0; e.target = pickTarget(e, ctx, { exclude: e.target }); }
}

/** Drop a bomb if the ballistic impact point lands on an alive target. */
function tryDrop(e, ctx, g, B) {
  if (e.bombCd > 0 || e.passDrops >= B.perPass) return false;
  const targets = ctx.game.world?.targets;
  if (!targets) return false;
  // predicted impact on flat ground at the target height
  const t0 = e.target || null;
  const baseY = t0 ? t0.pos.y : hAt(ctx, e.pos.x, e.pos.z);
  const h = e.pos.y - baseY;
  if (h <= 2) return false;
  const vy = e.vel.y;
  const tf = (vy + Math.sqrt(vy * vy + 2 * g * h)) / g;
  const ix = e.pos.x + e.vel.x * tf, iz = e.pos.z + e.vel.z * tf;
  let hit = null;
  if (t0 && t0.alive && Math.hypot(ix - t0.pos.x, iz - t0.pos.z) < t0.radius + ctx.T.bombSlack) hit = t0;
  else if (e.state === 'egress') {       // second bomb of a stick: anything alive under the impact point
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      if (t.alive && Math.hypot(ix - t.pos.x, iz - t.pos.z) < t.radius + ctx.T.bombSlack * 0.5) { hit = t; break; }
    }
  }
  if (!hit) return false;
  ctx.manager.dropBomb(e);
  e.bombCd = B.cooldown; e.passDrops++;
  return true;
}

function splitterBrain(e, ctx, desired) {
  const def = e.def;
  ensureTarget(e, ctx);
  if (e.target && e.pos.distanceTo(e.aim) < def.splitRange && e.age > 0.5) {
    ctx.manager.kill(e, 'split');
    return;
  }
  e.state = 'approach';
  cruise(e, ctx, desired, def.speed);
  wander(e, ctx, def.speed * 0.25, desired);
}

function swarmletBrain(e, ctx, desired) {
  const def = e.def, F = def.flock;
  ensureTarget(e, ctx);
  const dh = Math.hypot(e.aim.x - e.pos.x, e.aim.z - e.pos.z);
  if (e.target && dh < def.terminalRange && losClear(e, ctx)) {
    e.state = 'attack';
    attack(e, desired, def.speed);
    separation(e, ctx, def.separation, def.speed * 0.4, desired);
    return;
  }
  e.state = 'flock';
  cruise(e, ctx, desired, def.speed * F.home);
  flock(e, ctx, F, def.speed, desired);
  wander(e, ctx, def.speed * 0.15, desired);
}

function carrierBrain(e, ctx, desired) {
  const def = e.def;
  if (!e.standoffSet) {
    // standoff point: on the line from the power station toward where the carrier came from
    const P = LAYOUT.sites.plant;
    let dx = e.pos.x - P.x, dz = e.pos.z - P.z;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    e.home.set(P.x + dx * def.standoff, 0, P.z + dz * def.standoff);
    e.standoffSet = true;
    e.orbitDir = ctx.rng() < 0.5 ? 1 : -1;
  }
  // HUD target: the most valuable plant structure still standing
  if (!e.target || !e.target.alive) e.target = pickTarget(e, ctx, { site: 'plant' });
  if (e.target) targetAimPoint(e.target, e.aim);

  const ground = groundAhead(e, ctx, 6);
  const altY = ground + e.altPref;
  const dx = e.home.x - e.pos.x, dz = e.home.z - e.pos.z, dh = Math.hypot(dx, dz);
  if (e.state !== 'loiter' && dh < 40) e.state = 'loiter';
  if (e.state === 'loiter') {
    // slow orbit around the standoff point
    const R = def.loiterRadius, rx = -dx, rz = -dz, rl = Math.max(dh, 1e-3);
    const tx = (-rz / rl) * e.orbitDir, tz = (rx / rl) * e.orbitDir;
    const radial = clamp((dh - R) / R, -1, 1);
    desired.set(tx * def.loiterSpeed + (dx / rl) * radial * def.loiterSpeed, 0, tz * def.loiterSpeed + (dz / rl) * radial * def.loiterSpeed);
  } else {
    e.state = 'approach';
    const s = def.speed * Math.min(1, Math.max(0.35, dh / 150));
    if (dh > 1e-3) desired.set((dx / dh) * s, 0, (dz / dh) * s);
  }
  holdAltitude(e, altY, def.speed, desired, 0.4);

  // launches
  if (e.age > def.launchDelay) {
    e.kTimer -= ctx.dt; e.pTimer -= ctx.dt;
    if (e.kTimer <= 0) { e.kTimer = def.launchKamikazeEvery; ctx.manager.launchFrom(e, 'kamikaze', 1); }
    if (e.pTimer <= 0) { e.pTimer = def.launchPackEvery; ctx.manager.launchFrom(e, 'swarmlet', def.packSize); }
  }
}

function attachedBrain() { /* pods are positioned by the manager */ }

export const BRAINS = {
  scout: scoutBrain, kamikaze: kamikazeBrain, bomber: bomberBrain,
  splitter: splitterBrain, swarmlet: swarmletBrain, carrier: carrierBrain, attached: attachedBrain,
};

/** Initial per-type state, called by the manager on spawn. */
export function initBrain(e, ctx) {
  const def = e.def;
  e.altPref = lerp(def.alt[0], def.alt[1], ctx.rng());
  e.phase = ctx.rng() * Math.PI * 2;
  e.wanderAngle = 0;
  e.timer = 0; e.evadeCd = 0.5 + ctx.rng(); e.losAt = 0; e.los = false;
  e.bombCd = 0; e.passDrops = 0; e.runTime = 0;
  e.kTimer = 2; e.pTimer = 5;
  e.standoffSet = false;
  e.state = { scout: 'approach', kamikaze: 'cruise', bomber: 'run', splitter: 'approach', swarmlet: 'flock', carrier: 'approach', attached: 'attached' }[def.brain] || 'idle';
}

/**
 * Visual orientation: nose (+Z) along the flight path, partial pitch follow, forward tilt for
 * multirotors, bank into sideways acceleration. Smoothly damped. Writes e.quat.
 */
export function orient(e, dt) {
  const v = e.def.visual, vel = e.vel;
  const hs = Math.hypot(vel.x, vel.z);
  if (hs > 0.5) {
    const yaw = Math.atan2(vel.x, vel.z);
    e.yaw += angleDelta(e.yaw, yaw) * Math.min(1, dt * 6);
  }
  const s = Math.max(vel.length(), 1e-3);
  const pathPitch = Math.asin(clamp(-vel.y / s, -1, 1));
  const pitch = clamp(pathPitch * v.pitchFollow + hs * v.tilt, -1.3, 1.3);
  const right = -Math.cos(e.yaw) * e.acc.x + Math.sin(e.yaw) * e.acc.z;   // (f x up) . acc
  const roll = clamp(right * v.bank, -v.maxBank, v.maxBank);
  const k = Math.min(1, dt * 5);
  e.pitch += (pitch - e.pitch) * k;
  e.roll += (roll - e.roll) * k;
  _euler.set(e.pitch, e.yaw, e.roll, 'YXZ');
  _qTarget.setFromEuler(_euler);
  e.quat.copy(_qTarget);
  return e.quat;
}
