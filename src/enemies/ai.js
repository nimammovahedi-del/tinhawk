// Enemy AI: a small steering toolkit plus one "brain" per enemy type.
//
// Everything here is a pure function over enemy state + a context object, so it runs in Node
// without a scene. The manager drives it every step:
//
//   desired.set(0, 0, 0)
//   routeTransit(...) or BRAINS[def.brain](e, ctx, desired)   // writes a desired velocity (m/s)
//   separation / containment / avoidTerrain                  // shared modifiers (skipped while e.noTerrain)
//   steer(e, ctx, desired, acc)                               // desired velocity -> acceleration with turn limits
//
// ctx = { game, manager, T /* enemies tuning */, rng, dt, now, grid /* SpatialGrid */,
//         player /* game.player */, airborne /* player is flying or launching */ }
// Brains may call ctx.manager.kill / dropBomb / spawn / launchFrom / emit.
//
// Per-step flags a brain may set (the manager resets them every step):
//   e.speedCap, e.lonMax, e.latMax     speed and acceleration limits
//   e.noTerrain                        no terrain avoidance, separation, containment or floor clamp (dives)
//   e.terminal                         straight-in attack: no look-ahead, lower floor clamp
//   e.crashable                        look-ahead stays on but the safety floor is off: it can fly into the ground
//   e.clearNow, e.lookNow, e.climbMax  override clearance, look-ahead distance and max climb accel
//   e.noContain                        do not push back inside the play radius (route runners)
//
// The ground for enemies is world.surfaceAt (water counts as ground).
import * as THREE from 'three';
import { clamp, lerp, angleDelta } from '../core/math.js';
import { heightAt as terrainHeight, segmentHitsTerrain, WATER_LEVEL, inBounds, riverDist, gorgeDist, gorgeFloorAt, riverHalfAt } from '../world/terrain.js';
import { LAYOUT } from '../world/layout.js';
import { TUNING } from '../config.js';

const UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const _f = new THREE.Vector3();
const _s1 = new THREE.Vector3(), _s2 = new THREE.Vector3(), _s3 = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _qTarget = new THREE.Quaternion();
const NEIGH = [];     // scratch neighbour list (enemy refs), reused every query
const _route = { x: 0, z: 0, tx: 0, tz: 0, end: false };

/** Height of the surface under (x, z) for enemies: ground, or the water over the river and lake. */
export function surfaceY(ctx, x, z) {
  const w = ctx.game.world;
  if (w && w.surfaceAt) return w.surfaceAt(x, z);
  const h = ((w && w.heightAt) || terrainHeight)(x, z);
  return h > WATER_LEVEL ? h : WATER_LEVEL;
}
const hAt = surfaceY;

/** True while the player is in the air and can be hunted / rammed ('flying' or 'launching'). */
export function isAirborne(p) {
  if (!p || !p.alive || !p.pos) return false;
  const s = p.state;
  return s == null || s === 'flying' || s === 'launching';
}

const _ref = { cruise: 37.7, boost: 54.7, lat: 35.5 };
/**
 * The player's measured performance, the shared reference for enemy speeds: level full-throttle
 * top speed, boost top speed and max sideways accel (enemies tuning playerCruise / playerBoost /
 * playerLatAccel, measured from src/player/flight.js by tests/unit/enemies.test.js measurePlayer()). Hunter / courier speeds are offsets from these, so retuning the
 * player means updating three numbers. Returns a shared object: read it, do not keep it.
 */
export function playerRef() {
  const en = TUNING.enemies;
  _ref.cruise = en?.playerCruise ?? 37.7; _ref.boost = en?.playerBoost ?? 54.7; _ref.lat = en?.playerLatAccel ?? 35.5;
  return _ref;
}

/** Skill factor: 1 at skill 0.5, 1 - spread at skill 0, 1 + spread at skill 1. */
export const skillScale = (e, spread) => 1 + ((e.skill ?? 0.5) - 0.5) * 2 * spread;
const sk = skillScale;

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
  const h = Math.hypot(dx, dz) || 1, s = Math.sin(e.age * freq + (e.weavePhase || 0)) * amp;
  out.x += (-dz / h) * s; out.z += (dx / h) * s;
  return out;
}

/** Set out.y so the enemy drifts toward altitude y (absolute). */
export function holdAltitude(e, y, speed, out, gain = 0.8) {
  out.y = clamp((y - e.pos.y) * gain, -speed * 0.55, speed * 0.6);
  return out;
}

/** Horizontal circle around (cx, cz): tangential speed plus a radial pull onto radius R. Writes out.x/z. */
export function orbit(e, cx, cz, R, speed, dir, out) {
  const rx = e.pos.x - cx, rz = e.pos.z - cz, rl = Math.max(Math.hypot(rx, rz), 1e-3);
  const radial = clamp((rl - R) / R, -1, 1);
  out.x = ((-rz / rl) * dir - (rx / rl) * radial) * speed;
  out.z = ((rx / rl) * dir - (rz / rl) * radial) * speed;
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
 * speed change (e.lonMax) and sideways turning (e.latMax). Terrain climb (e.vyMin) overrides,
 * up to T.climbAccel (or e.climbMax when set).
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
    let lat = acc.length();
    // desired is (nearly) straight behind: turn round instead of only braking
    if (lon < 0 && lat < -lon * 0.5 && desired.dot(_f) < 0 && s > 4) {
      if (lat > 1e-3) acc.multiplyScalar(-lon * 0.5 / lat);
      else { acc.set(-_f.z, 0, _f.x).multiplyScalar(-lon * 0.5 * (e.orbitDir || 1)); }
      lat = acc.length();
    }
    if (lat > latMax) acc.multiplyScalar(latMax / lat);
    lon = clamp(lon, -lonMax, lonMax);
    if (e.minSpeed && s < e.minSpeed + 1 && lon < 0) lon = s < e.minSpeed ? lonMax * 0.5 : 0;   // no stalling in a turn
    acc.addScaledVector(_f, lon);
  } else {
    const m = Math.max(lonMax, latMax), l = acc.length();
    if (l > m) acc.multiplyScalar(m / l);
  }
  if (!e.noTerrain && e.vyMin > e.vel.y) {
    const climb = e.climbMax ? Math.min(e.climbMax, ctx.T.climbAccel) : ctx.T.climbAccel;
    acc.y = Math.max(acc.y, Math.min(climb, (e.vyMin - e.vel.y) * 4));
  }
  return acc;
}

// ---------------------------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------------------------

/** Aim point on a target (upright cylinder): 60% up its height. Works for actors without height. */
export function aimPointOf(t, out) {
  return out.set(t.pos.x, t.pos.y + (t.height || 4) * 0.6, t.pos.z);
}

/**
 * Pick a target by weight, site preference and distance, with some randomness.
 * Unknown sites (bridge, convoy trucks...) weigh prefs[site] ?? 1.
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
    let w = (t.weight ?? 1) * (prefs[t.site] ?? 1);
    if (bias && t.site === bias) w *= 3;
    const s = (w / (1 + d / 350)) * (0.5 + ctx.rng());
    if (s > bestScore) { bestScore = s; best = t; }
  }
  if (!best && opts.exclude && opts.exclude.alive) best = opts.exclude;
  return best;
}

/** Write the aim point for e.target into e.aim, leading mobile targets (target.mobile + target.vel). */
export function aimAt(e, ctx) {
  const t = e.target;
  aimPointOf(t, e.aim);
  if (t.mobile && t.vel) {
    const d = Math.hypot(e.aim.x - e.pos.x, e.aim.z - e.pos.z);
    const s = Math.max(e.speedCap || e.def.speed, 5);
    const lt = clamp(d / s, 0, 8) * (0.6 + 0.8 * (e.skill ?? 0.5));
    e.aim.x += t.vel.x * lt; e.aim.z += t.vel.z * lt;
  }
  return e.aim;
}

/** Keep e.target valid (re-target when it dies or leaves world.targets) and write its aim point to e.aim. */
export function ensureTarget(e, ctx) {
  if (e.target && e.target.alive && !e.pinned && ctx.now >= (e.checkAt || 0)) {
    e.checkAt = ctx.now + 1;               // a mission removed the target from the defended list
    const ts = ctx.game.world?.targets;
    if (ts && !ts.includes(e.target)) e.target = null;
  }
  if (!e.target || !e.target.alive) {
    const old = e.target;
    if (old) e.siteBias = old.site;               // stay on the same site if anything is left there
    e.target = pickTarget(e, ctx, { exclude: old, onlySite: old?.site });
    if (e.target && e.target !== old) { e.retargets = (e.retargets || 0) + 1; e.pinned = false; e.planned = false; }
  }
  if (e.target) aimAt(e, ctx);
  else if (!e.hasLoiter) {                          // nothing left alive anywhere: circle the valley centre
    e.aim.set(0, hAt(ctx, 0, 0) + 80, 0);
  }
  return e.target;
}

const IDLE_LOITER = { scout: 1, kamikaze: 1, bomber: 1, splitter: 1, heavy: 1, swarmlet: 1, decoy: 1, runner: 1, oneway: 1, lance: 1 };
/**
 * Nothing left to attack (no live target anywhere): circle the valley centre instead of parking on
 * the aim point. Called by the manager after the brain; no-op for brains with their own idle logic.
 */
export function loiterIfIdle(e, ctx, desired) {
  if (e.target || !IDLE_LOITER[e.def.brain] || e.state === 'dive' || e.state === 'windup' || e.state === 'leave') return;
  const dh = Math.hypot(e.aim.x - e.pos.x, e.aim.z - e.pos.z);
  if (dh > 400) return;                               // still on its way to the centre
  const sp = e.def.speed;
  orbit(e, e.aim.x, e.aim.z, 260, sp, e.orbitDir || 1, desired);
  holdAltitude(e, groundAhead(e, ctx, 2) + e.altPref, sp, desired, 0.6);
  e.speedCap = sp; e.terminal = false; e.noTerrain = false;
  e.state = 'loiter';
}

/** Replace a dead / missing target with a live one now (any site). True if one was found. */
export function pickNewTarget(e, ctx) {
  const old = e.target;
  e.target = pickTarget(e, ctx, { exclude: old, site: old?.site });
  if (e.target && !e.target.alive) e.target = null;
  if (e.target) { e.pinned = false; e.planned = false; e.retargets = (e.retargets || 0) + 1; aimAt(e, ctx); }
  return !!e.target;
}

/** Throttled line-of-sight check from the enemy to e.aim (cached for 0.25 s). */
export function losClear(e, ctx, clearance = 1.5) {
  if (ctx.now >= e.losAt) {
    e.losAt = ctx.now + 0.25;
    e.los = segmentHitsTerrain(e.pos, e.aim, clearance, 5) < 0;
  }
  return e.los;
}

/** Preferred cruise height above the ground right now (scouts drop into the folds when chased). */
const altOf = (e, ctx) => (ctx.now < (e.lowUntil || 0) ? e.def.clearance + 5 : e.altPref);

/**
 * Shared cruise behaviour: horizontal seek toward e.aim at `speed`, holding the enemy's
 * preferred band altitude above the ground ahead. Returns the horizontal distance to the aim.
 */
function cruise(e, ctx, desired, speed) {
  const dx = e.aim.x - e.pos.x, dz = e.aim.z - e.pos.z, dh = Math.hypot(dx, dz);
  if (dh > 1e-3) { desired.x = (dx / dh) * speed; desired.z = (dz / dh) * speed; }
  const ground = groundAhead(e, ctx, 1.5);
  let y = ground + altOf(e, ctx);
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
// Squads: formation, escorts, staggered attacks
// ---------------------------------------------------------------------------------------------

const LEAD_RANK = { carrier: 6, bomber: 5, courier: 5, heavy: 4, longbow: 4, splitter: 3, jammer: 3, delta: 3, screamer: 2, kamikaze: 2, hunter: 2, scout: 1, swarmlet: 0 };
/** Types that escorts stay with and screen. */
export const ESCORTED = { bomber: true, heavy: true, courier: true, carrier: true };

/** New squad record (the manager keeps them by id). */
export function createSquad(id) {
  return { id, members: [], leader: null, count: 0, nextDiveAt: 0, nextAttackAt: 0, bearings: [] };
}
/** Current leader: the highest-ranked alive member (bomber > heavy > ... > scout), lowest slot first. */
export function squadLeader(s) {
  if (!s) return null;
  if (s.leader && s.leader.alive) return s.leader;
  let best = null, br = -1;
  for (const m of s.members) {
    if (!m.alive) continue;
    const r = LEAD_RANK[m.type] ?? 1;
    if (r > br || (r === br && m.slot < best.slot)) { best = m; br = r; }
  }
  s.leader = best;
  return best;
}
export const leaderOf = e => { const L = squadLeader(e.squad); return L && L !== e ? L : null; };
function squadCount(s, type) { let n = 0; for (const m of s.members) if (m.alive && m.type === type) n++; return n; }

/** Formation slot (a V behind the leader) written to out. */
export function formationPoint(e, L, out) {
  let hx = L.vel.x, hz = L.vel.z;
  const h = Math.hypot(hx, hz);
  if (h < 0.5) { hx = Math.sin(L.yaw); hz = Math.cos(L.yaw); } else { hx /= h; hz /= h; }
  const slot = Math.max(1, e.slot), rank = Math.ceil(slot / 2), side = slot % 2 ? 1 : -1;
  const sp = Math.max(12, (L.radius + e.radius) * 3.2);
  return out.set(L.pos.x + (-hz * side - hx * 0.8) * sp * rank, L.pos.y + 2 * rank, L.pos.z + (hx * side - hz * 0.8) * sp * rank);
}

/** Fly the formation slot: match the leader's velocity and close on the slot. */
function followLeader(e, ctx, L, desired) {
  formationPoint(e, L, _s1);
  desired.subVectors(_s1, e.pos).multiplyScalar(0.7).add(L.vel);
  const fast = e.def.attackSpeed || e.def.evadeSpeed || e.def.speed * 1.4;
  const cap = Math.max(e.def.speed * 1.25, Math.min(L.vel.length() * 1.1, fast));
  e.speedCap = cap;
  const l = desired.length();
  if (l > cap) desired.multiplyScalar(cap / l);
  e.inFormation = true;
}

// ---------------------------------------------------------------------------------------------
// Routes (couriers, and covered approaches for any type given opts.route)
// ---------------------------------------------------------------------------------------------

/** Advance e.routeI past reached / passed waypoints. Returns true at the end of the route. */
function routeAdvance(e, reach) {
  const R = e.route, n = R.length;
  while (e.routeI < n) {
    const a = R[e.routeI - 1], b = R[e.routeI];
    const ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez || 1e-6;
    const u = ((e.pos.x - a.x) * ex + (e.pos.z - a.z) * ez) / l2;
    if (u >= 1 || Math.hypot(e.pos.x - b.x, e.pos.z - b.z) < reach) e.routeI++;
    else break;
  }
  return e.routeI >= n;
}

/** Point `dist` metres further along the route from the projection of e.pos (into _route). */
function routeCarrot(e, dist) {
  const R = e.route, n = R.length;
  let i = Math.min(e.routeI, n - 1);
  let a = R[i - 1], b = R[i];
  let ex = b.x - a.x, ez = b.z - a.z;
  const l2 = ex * ex + ez * ez || 1e-6;
  const u = clamp(((e.pos.x - a.x) * ex + (e.pos.z - a.z) * ez) / l2, 0, 1);
  let px = a.x + ex * u, pz = a.z + ez * u;
  let rem = Math.hypot(b.x - px, b.z - pz);
  while (dist > rem && i < n - 1) {
    dist -= rem; i++; a = R[i - 1]; b = R[i]; px = a.x; pz = a.z; rem = Math.hypot(b.x - px, b.z - pz);
  }
  ex = b.x - a.x; ez = b.z - a.z;
  const sl = Math.hypot(ex, ez) || 1;
  _route.tx = ex / sl; _route.tz = ez / sl;
  const k = rem > 1e-6 ? Math.min(dist, rem) / rem : 0;
  _route.x = px + (b.x - px) * k; _route.z = pz + (b.z - pz) * k;
  _route.end = i >= n - 1 && dist >= rem;
  return _route;
}

/** Highest surface over the next `secs` seconds of flight (a few samples) and the point (x, z). */
function hugGround(e, ctx, x, z, secs) {
  let g = Math.max(hAt(ctx, e.pos.x, e.pos.z), hAt(ctx, x, z));
  for (let k = 1; k <= 3; k++) {
    const t = (secs * k) / 3;
    g = Math.max(g, hAt(ctx, e.pos.x + e.vel.x * t, e.pos.z + e.vel.z * t));
  }
  return g;
}

/** Fallback route when a runner has none: world.routes.gorge, else a straight run across the valley. */
function defaultRoute(e, ctx) {
  const r = ctx.game.world?.routes?.gorge;
  if (Array.isArray(r) && r.length >= 2) return r.map(p => new THREE.Vector3(p.x, p.y || 0, p.z));
  const l = Math.hypot(e.pos.x, e.pos.z) || 1, R = LAYOUT.playRadius - 60;
  return [e.pos.clone(), new THREE.Vector3(0, 0, 0), new THREE.Vector3((-e.pos.x / l) * R, 0, (-e.pos.z / l) * R)];
}

/**
 * Covered approach along e.route for types other than the courier: low, terrain-hugging transit
 * (the river trench, the gorge). At the end of the route the normal brain takes over.
 * Returns false (and sets e.routeDone) when the route is finished.
 */
export function routeTransit(e, ctx, desired) {
  const def = e.def;
  if (!e.route || e.route.length < 2 || routeAdvance(e, 30)) { e.routeDone = true; e.state = e.initState; return false; }
  const c = routeCarrot(e, Math.max(25, def.speed * 1.2));
  const dx = c.x - e.pos.x, dz = c.z - e.pos.z, dh = Math.hypot(dx, dz) || 1;
  desired.x = (dx / dh) * def.speed; desired.z = (dz / dh) * def.speed;
  holdAltitude(e, hugGround(e, ctx, c.x, c.z, 1.2) + def.clearance + 4, def.speed, desired, 1.2);
  e.noContain = true;
  e.state = 'route';
  return true;
}

// ---------------------------------------------------------------------------------------------
// Brains
// ---------------------------------------------------------------------------------------------

/**
 * Dodge out of the player's line of flight: away from the side of his velocity the enemy is
 * already on (more miss distance), diving for cover when high, popping up when low.
 * Writes the break direction into out (unit).
 */
function breakDir(e, ctx, out) {
  const p = ctx.player;
  _a.subVectors(e.pos, p.pos).normalize();             // away from the player
  const ps = p.vel.length();
  if (ps > 1) { _b.copy(p.vel).multiplyScalar(1 / ps); out.copy(_a).addScaledVector(_b, -_a.dot(_b)); }
  else out.set(0, 0, 0);
  out.y *= 0.4;
  if (out.lengthSq() < 0.02) {
    out.crossVectors(_a, UP);
    if (out.lengthSq() < 1e-6) out.set(1, 0, 0);
    if (ctx.rng() < 0.5) out.negate();
  }
  out.normalize();
  const clr = e.pos.y - hAt(ctx, e.pos.x, e.pos.z);
  out.y += clr > 30 ? -0.45 : 0.35;
  out.addScaledVector(_a, 0.3).normalize();
  return out;
}

/** Player close and closing fast? Returns the closing speed or 0. */
function threatClosing(e, ctx, range) {
  const p = ctx.player;
  _a.subVectors(e.pos, p.pos);
  const d = _a.length();
  if (d >= range || d < 1e-3) return 0;
  _a.multiplyScalar(1 / d);
  _b.subVectors(p.vel, e.vel);
  return Math.max(0, _b.dot(_a));
}

function scoutBrain(e, ctx, desired) {
  const def = e.def, p = ctx.player, now = ctx.now;
  ensureTarget(e, ctx);
  e.evadeCd -= ctx.dt;

  if (e.state === 'jink') {
    e.timer -= ctx.dt;
    e.speedCap = def.evadeSpeed;
    desired.copy(e.jinkDir).multiplyScalar(def.evadeSpeed);
    if (e.timer <= 0) { e.state = 'approach'; e.evadeCd = lerp(def.evadeCooldown, def.evadeCooldownHard ?? def.evadeCooldown, e.skill); }
    return;
  }

  // break when the player is close and closing fast (skill: earlier, more often)
  if (e.state !== 'attack' && ctx.airborne && e.evadeCd <= 0) {
    const closing = threatClosing(e, ctx, def.evadeRange * sk(e, 0.25));
    if (closing > def.evadeClosing) {
      const chance = e.skill <= 0.3 ? (def.evadeChanceLow ?? def.evadeChance)
        : lerp(def.evadeChance, def.evadeChanceHard ?? def.evadeChance, (e.skill - 0.3) / 0.7);
      if (ctx.rng() < chance) {
        breakDir(e, ctx, e.jinkDir);
        e.state = 'jink'; e.timer = def.evadeTime;
        e.speedCap = def.evadeSpeed;
        desired.copy(e.jinkDir).multiplyScalar(def.evadeSpeed);
        ctx.manager.emit('enemy:evade', { enemy: e });
        return;
      }
      e.evadeCd = lerp(def.evadeCooldown, def.evadeCooldownHard ?? def.evadeCooldown, e.skill) * 0.5;   // decided not to dodge: no re-roll every frame
    }
  }

  // chased from behind: drop into the folds of the ground for a while
  if (ctx.airborne && e.skill > 0.25) {
    _a.subVectors(p.pos, e.pos);
    const d = _a.length(), hs = Math.hypot(e.vel.x, e.vel.z);
    if (d < 280 && d > 1 && hs > 1 && (_a.x * e.vel.x + _a.z * e.vel.z) / (d * hs) < -0.3) e.lowUntil = now + 2.5;
  }
  // a long tail chase tires it: chased (player behind, inside tireRange) for tireAfter s, it eases
  // to tireSpeed for tireTime s (then needs tireRecover s before it can tire again): predictable to catch
  if (def.tireAfter) {
    let chased = false;
    if (ctx.airborne) {
      _a.subVectors(p.pos, e.pos);
      const d = _a.length(), hs = Math.hypot(e.vel.x, e.vel.z);
      chased = d < def.tireRange && d > 1 && hs > 1 && (_a.x * e.vel.x + _a.z * e.vel.z) / (d * hs) < -0.5;
    }
    if (now < e.tiredUntil) { e.speedCap = Math.min(e.speedCap || def.tireSpeed, def.tireSpeed); e.tired = 1; }
    else {
      e.tired = 0;
      e.chasedT = chased ? e.chasedT + ctx.dt : Math.max(0, e.chasedT - ctx.dt * 2);
      if (e.chasedT > def.tireAfter && now > e.tiredUntil + def.tireRecover) { e.tiredUntil = now + def.tireTime; e.chasedT = 0; ctx.manager.emit('enemy:tired', { enemy: e }); }
    }
  }

  const L = leaderOf(e);
  if (L && ESCORTED[L.type]) {
    // escort: stay on the leader, screen it when the player comes for it
    if (ctx.airborne && p.pos.distanceTo(L.pos) < def.escortRange) {
      e.state = 'screen';
      _s1.subVectors(p.pos, L.pos);
      const d = Math.max(_s1.length(), 1e-3);
      _s1.multiplyScalar(Math.min(70, d * 0.5) / d).add(L.pos).addScaledVector(p.vel, 0.35);
      e.speedCap = def.evadeSpeed;
      seek(e, _s1, def.evadeSpeed, desired);
      L.screenedAt = now;
      return;
    }
    e.state = 'escort';
    followLeader(e, ctx, L, desired);
    return;
  }

  const dh = Math.hypot(e.aim.x - e.pos.x, e.aim.z - e.pos.z);
  if (L && dh > 520) { e.state = 'formation'; followLeader(e, ctx, L, desired); return; }
  if (e.target && dh < def.terminalRange && losClear(e, ctx)) { e.state = 'attack'; attack(e, desired, def.speed); return; }
  e.state = 'approach';
  if (e.squad && e.squad.members.length > 1 && dh > def.terminalRange) {
    // squads split onto two bearings and pinch in on the target
    const side = e.slot % 2 ? 1 : -1, off = clamp((dh - def.terminalRange) * 0.45, 0, def.flankOffset) * side;
    const ux = (e.aim.x - e.pos.x) / dh, uz = (e.aim.z - e.pos.z) / dh;
    const ax = e.aim.x, az = e.aim.z;
    e.aim.x += -uz * off; e.aim.z += ux * off;
    cruise(e, ctx, desired, def.speed);
    e.aim.x = ax; e.aim.z = az;
  } else cruise(e, ctx, desired, def.speed);
  weave(e, e.aim.x - e.pos.x, e.aim.z - e.pos.z, def.speed * def.weaveAmp * Math.min(1, e.skill * 2), def.weaveFreq, desired);
}

/**
 * Pick the bearing (around the target) of the setup point a kamikaze dives from: clear line of
 * sight down the dive, a short detour, away from the player, not on a squad mate's bearing.
 */
function planDive(e, ctx) {
  const def = e.def, s = e.squad, p = ctx.player;
  const drop = Math.max(40, e.altPref * 0.8);
  const cd = drop / Math.tan(def.diveAngle) + 40;
  const base = Math.atan2(e.pos.z - e.aim.z, e.pos.x - e.aim.x);
  let best = -Infinity, bb = base;
  for (let k = 0; k < 8; k++) {
    const b = base + ((k % 2 ? 1 : -1) * Math.ceil(k / 2) * Math.PI) / 4;
    _s2.set(e.aim.x + Math.cos(b) * cd, e.aim.y + drop, e.aim.z + Math.sin(b) * cd);
    let sc = -Math.abs(angleDelta(base, b)) * 1.1;
    if (segmentHitsTerrain(_s2, e.aim, 2, 8) >= 0) sc -= 6;
    if (!inBounds(_s2.x, _s2.z, 150)) sc -= 4;
    if (ctx.airborne) sc += Math.min(600, Math.hypot(_s2.x - p.pos.x, _s2.z - p.pos.z)) / 300 * sk(e, 0.5);
    if (s) for (const o of s.bearings) if (Math.abs(angleDelta(o, b)) < 0.9) sc -= 6;
    if (sc > best) { best = sc; bb = b; }
  }
  e.diveBearing = bb; e.planned = true;
  if (s) { s.bearings.push(bb); if (s.bearings.length > 8) s.bearings.shift(); }
}

function kamikazeBrain(e, ctx, desired) {
  const def = e.def;
  if (e.state === 'windup') {
    // telegraph before the dive: nose up into a wing-over, strobe on (e.strobe for the model)
    e.timer -= ctx.dt;
    e.strobe = 1;
    const dx = e.aim.x - e.pos.x, dz = e.aim.z - e.pos.z, dl = Math.hypot(dx, dz) || 1;
    desired.set((dx / dl) * def.speed * 0.75, def.windupClimb, (dz / dl) * def.speed * 0.75);
    if (e.timer > 0) return;
    e.state = 'dive'; e.timer = 0; e.noTerrain = true;
    ctx.manager.emit('enemy:dive', { enemy: e, target: e.target });
  }
  if (e.state === 'dive') {
    e.timer += ctx.dt;
    e.noTerrain = true;
    // committed: track the target while it lives. If it dies early in the dive, pull out and pick a
    // new one; later, finish the dive into the ground under the last aim point (never hover).
    if (e.target && e.target.alive) aimAt(e, ctx);
    else if (e.timer < def.diveAbortTime && pickNewTarget(e, ctx)) { e.state = 'cruise'; e.planned = false; e.noTerrain = false; e.strobe = 0; return; }
    else e.aim.y = Math.min(e.aim.y, surfaceY(ctx, e.aim.x, e.aim.z) - 2);
    if (e.timer > def.diveMaxTime) e.aim.y = Math.min(e.aim.y, surfaceY(ctx, e.aim.x, e.aim.z) - 2);
    e.speedCap = def.diveSpeed;
    e.lonMax = def.diveAccel;
    e.latMax = e.timer < def.diveEntryTime ? def.diveEntryAccel : def.diveTurnAccel;
    seek(e, e.aim, def.diveSpeed, desired);
    return;
  }
  if (e.state === 'jink') {
    e.timer -= ctx.dt;
    e.speedCap = def.jinkSpeed;
    desired.copy(e.jinkDir).multiplyScalar(def.jinkSpeed);
    if (e.timer > 0) return;
    e.state = 'cruise';
  }
  // one sharp jink when the player gets close before it has committed
  // skill >= 0.5: a second jink, from further out (jinkRange2), when he lines up again
  const jinks = e.skill >= 0.5 ? 2 : 1;
  const jr = e.jinkCount === 0 ? def.jinkRange * sk(e, 0.25) : lerp(def.jinkRange2[0], def.jinkRange2[1], clamp((e.skill - 0.5) / 0.5, 0, 1));
  if (e.jinkCount < jinks && ctx.airborne && threatClosing(e, ctx, jr) > 5) {
    e.jinked = true; e.jinkCount++;
    breakDir(e, ctx, e.jinkDir);
    e.jinkDir.y = Math.max(e.jinkDir.y, 0.1);       // never jink down into the dive early
    e.jinkDir.normalize();
    e.state = 'jink'; e.timer = def.jinkTime;
    ctx.manager.emit('enemy:evade', { enemy: e });
    desired.copy(e.jinkDir).multiplyScalar(def.jinkSpeed);
    return;
  }
  ensureTarget(e, ctx);
  e.state = 'cruise';
  const L = leaderOf(e);
  let dx = e.aim.x - e.pos.x, dz = e.aim.z - e.pos.z;
  const dh = Math.hypot(dx, dz);
  const drop = e.pos.y - e.aim.y;
  const commitDist = drop / Math.tan(def.diveAngle);
  const planRange = commitDist + 420;
  if (L && L.state === 'cruise' && dh > planRange + 150) { followLeader(e, ctx, L, desired); return; }
  if (e.target && !e.planned && dh < planRange) planDive(e, ctx);
  // fly to the setup point on the chosen dive line, then straight in
  let toSetup = false;
  if (e.planned && dh > commitDist * 0.9) {
    const cd = commitDist + 40;
    const sx = e.aim.x + Math.cos(e.diveBearing) * cd, sz = e.aim.z + Math.sin(e.diveBearing) * cd;
    const ds = Math.hypot(sx - e.pos.x, sz - e.pos.z);
    // off the line by more than the setup gap: go round to it
    const along = (-dx * Math.cos(e.diveBearing) - dz * Math.sin(e.diveBearing)) / Math.max(dh, 1e-3);
    if (ds > 70 && along < 0.94) { dx = sx - e.pos.x; dz = sz - e.pos.z; toSetup = true; }
  }
  const dl = Math.hypot(dx, dz);
  if (dl > 1e-3) { desired.x = (dx / dl) * def.speed; desired.z = (dz / dl) * def.speed; }
  const ground = groundAhead(e, ctx, 3);
  holdAltitude(e, Math.max(ground + e.altPref, e.aim.y + def.cruiseAlt * 0.8), def.speed, desired, 0.6);
  if (!e.target || toSetup) return;
  const s = e.squad;
  if (dh <= commitDist && drop > 10 && losClear(e, ctx, 2)) {
    if (s && ctx.now < s.nextDiveAt && dh > commitDist * 0.45) {
      // staggered dives: wait for the squad mate ahead, circling just outside
      orbit(e, e.aim.x, e.aim.z, commitDist * 0.9, def.speed, e.orbitDir, desired);
      return;
    }
    if (s) s.nextDiveAt = ctx.now + (def.diveGap + def.windupTime) / sk(e, 0.3);
    e.state = 'windup'; e.timer = def.windupTime; e.strobe = 1;
    ctx.manager.emit('enemy:telegraph', { id: e.id, type: 'dive', enemy: e, target: e.target, time: def.windupTime });
    kamikazeBrain(e, ctx, desired);
  }
}

function bomberBrain(e, ctx, desired) {
  const def = e.def, B = def.bomb, g = ctx.T.gravity;
  e.bombCd -= ctx.dt;
  if (e.state === 'leave') {
    // bombed out: head straight out of the valley and escape at the rim
    const r = Math.hypot(e.pos.x, e.pos.z) || 1;
    desired.set((e.pos.x / r) * def.speed * 1.2, 0, (e.pos.z / r) * def.speed * 1.2);
    e.speedCap = def.speed * 1.2; e.noContain = true;
    holdAltitude(e, groundAhead(e, ctx, 3) + e.altPref, def.speed, desired, 0.5);
    bomberDodge(e, ctx, desired);
    if (r > LAYOUT.playRadius - 80) { ctx.manager.emit('enemy:escaped', { enemy: e, pos: e.pos }); ctx.manager.kill(e, 'escape'); }
    return;
  }
  if (e.state === 'egress') {
    e.timer -= ctx.dt;
    if (e.target && e.target.alive) aimAt(e, ctx);
    // keep flying straight-ish through the pass
    const h = Math.hypot(e.vel.x, e.vel.z) || 1;
    desired.set((e.vel.x / h) * def.speed, 0, (e.vel.z / h) * def.speed);
    wander(e, ctx, def.speed * 0.3, desired);
    holdAltitude(e, groundAhead(e, ctx, 3) + e.altPref, def.speed, desired, 0.5);
    bomberDodge(e, ctx, desired);
    tryDrop(e, ctx, g, B);
    if (e.timer <= 0) {
      e.passes++;
      if (e.passes >= B.maxPasses) { e.state = 'leave'; return; }
      e.state = 'run'; e.runTime = 0; e.passDrops = 0; e.runInAt = -1; e.bayOpen = 0;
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
  if (dh > 160) bomberDodge(e, ctx, desired);        // committed on the bomb run itself
  // run-in telegraph (bay lights, enemy:telegraph 'bombrun') about B.windup s before the release point
  if (e.runInAt < 0 && e.target) {
    const fall = Math.sqrt(Math.max(0, 2 * (e.pos.y - e.aim.y) / g));
    if (dh < def.speed * (fall + B.windup + 0.4)) {
      e.runInAt = ctx.now; e.bayOpen = 1;
      ctx.manager.emit('enemy:telegraph', { id: e.id, type: 'bombrun', enemy: e, target: e.target, time: B.windup });
    }
  }
  if (tryDrop(e, ctx, g, B)) { e.state = 'egress'; e.timer = B.egressTime; }
  else if (e.runTime > B.maxRunTime) { e.runTime = 0; e.target = pickTarget(e, ctx, { exclude: e.target }); }
}

/** Bombers sidestep and climb away from a player closing in (harder when its escorts are screening). */
function bomberDodge(e, ctx, desired) {
  if (!ctx.airborne) return;
  const p = ctx.player, def = e.def;
  // skill >= 0.5: a fast player coming head-on inside popRange gets a 15 m pop-up or a sideslip
  if (e.skill >= 0.5 && def.pop) {
    const P = def.pop, now = ctx.now;
    if (now >= e.popCd) {
      _a.subVectors(e.pos, p.pos); const d = _a.length(), ps = p.vel.length();
      if (d < P.range && ps > 30 && p.vel.dot(_a) / (ps * d) > 0.9 && threatClosing(e, ctx, P.range) > 30) {
        e.popUntil = now + P.time; e.popCd = now + P.cooldown; e.popMode = ctx.rng() < 0.5 ? 1 : 2;
        e.popY = e.pos.y + P.climb;
        ctx.manager.emit('enemy:evade', { enemy: e });
      }
    }
    if (now < e.popUntil) {
      e.latMax = P.accel; e.lonMax = Math.max(e.lonMax || 0, P.accel);
      if (e.popMode === 1) desired.y = clamp((e.popY - e.pos.y) * 2, 0, P.climb);
      else { const hs = Math.hypot(e.vel.x, e.vel.z) || 1; desired.x += (-e.vel.z / hs) * P.slip; desired.z += (e.vel.x / hs) * P.slip; }
      return;
    }
  }
  const closing = threatClosing(e, ctx, 170 * sk(e, 0.3));
  if (closing < 6) return;
  const hs = Math.hypot(e.vel.x, e.vel.z) || 1, fx = e.vel.x / hs, fz = e.vel.z / hs;
  const side = (p.pos.x - e.pos.x) * -fz + (p.pos.z - e.pos.z) * fx;   // + = player on the right
  const k = def.speed * 0.55 * (ctx.now - (e.screenedAt ?? -9) < 0.5 ? 1.3 : 1) * sk(e, 0.4);
  desired.x -= -fz * Math.sign(side || 1) * k; desired.z -= fx * Math.sign(side || 1) * k;
  // chased from below: climb away from him (he loses speed climbing after it)
  desired.y += p.pos.y < e.pos.y - 5 ? 9 * sk(e, 0.4) : 3;
}

/** Drop a bomb if the ballistic impact point lands on an alive target (mobile targets: predicted). */
function tryDrop(e, ctx, g, B) {
  if (e.bombCd > 0 || e.passDrops >= B.perPass) return false;
  if (e.runInAt < 0 || ctx.now - e.runInAt < B.windup) return false;   // no drop without the run-in telegraph
  const targets = ctx.game.world?.targets;
  if (!targets) return false;
  const t0 = e.target || null;
  const baseY = t0 ? t0.pos.y : hAt(ctx, e.pos.x, e.pos.z);
  const h = e.pos.y - baseY;
  if (h <= 2) return false;
  const vy = e.vel.y;
  const tf = (vy + Math.sqrt(vy * vy + 2 * g * h)) / g;
  const ix = e.pos.x + e.vel.x * tf, iz = e.pos.z + e.vel.z * tf;
  let hit = null;
  if (t0 && t0.alive) {
    const mx = t0.mobile && t0.vel ? t0.vel.x * tf : 0, mz = t0.mobile && t0.vel ? t0.vel.z * tf : 0;
    if (Math.hypot(ix - t0.pos.x - mx, iz - t0.pos.z - mz) < t0.radius + ctx.T.bombSlack) hit = t0;
  }
  if (!hit && e.state === 'egress') {       // second bomb of a stick: anything alive under the impact point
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

/**
 * Splitter: approaches its target and bursts into swarmlets on its own trigger only (inside
 * splitRange of the target, or after splitTime s alive), telegraphed splitWarn s ahead: state
 * 'telegraph', e.splitOpen 0..1 for the model (body opens, strobe), and enemy:telegraph
 * { id, type: 'split', enemy, time }. A ram kill before the split spawns nothing.
 */
function splitterBrain(e, ctx, desired) {
  const def = e.def;
  ensureTarget(e, ctx);
  if (e.state === 'telegraph') {
    e.timer -= ctx.dt;
    e.splitOpen = clamp(1 - e.timer / def.splitWarn, 0, 1);
    if (e.timer <= 0) { ctx.manager.kill(e, 'split'); return; }
    cruise(e, ctx, desired, def.speed * 0.7);
    return;
  }
  if (e.age > 0.5 && ((e.target && e.pos.distanceTo(e.aim) < def.splitRange) || e.age > def.splitTime)) {
    e.state = 'telegraph'; e.timer = def.splitWarn; e.splitOpen = 0;
    ctx.manager.emit('enemy:telegraph', { id: e.id, type: 'split', enemy: e, time: def.splitWarn });
    cruise(e, ctx, desired, def.speed * 0.7);
    return;
  }
  const L = leaderOf(e);
  if (L && Math.hypot(e.aim.x - e.pos.x, e.aim.z - e.pos.z) > def.splitRange * 3) { e.state = 'formation'; followLeader(e, ctx, L, desired); return; }
  e.state = 'approach';
  cruise(e, ctx, desired, def.speed);
  wander(e, ctx, def.speed * 0.25, desired);
}

const _reform = new WeakMap();
function reformParams(F) {
  let r = _reform.get(F);
  if (!r) { r = { ...F, cohesion: F.cohesion * 2.6, alignment: F.alignment * 0.6, radius: F.radius * 1.8 }; _reform.set(F, r); }
  return r;
}

const _roofs = [];
/** Highest roof (obstacle top) within 22 m of e, ignoring the obstacles of `own` (its target); -Infinity if none. */
function roofFloor(e, ctx, own) {
  const ob = ctx.game.world?.obstacles;
  if (!ob?.query) return -Infinity;
  ob.query(e.pos.x, e.pos.z, 22, _roofs);
  let top = -Infinity;
  for (let i = 0; i < _roofs.length; i++) { const o = _roofs[i]; if (own && o.target === own) continue; if (o.y1 > top) top = o.y1; }
  return top;
}

function swarmletBrain(e, ctx, desired) {
  const def = e.def, F = def.flock;
  e.scatterCd -= ctx.dt;
  if (e.state === 'scatter') {
    // a charging player scatters the swarm like a shoal...
    e.timer -= ctx.dt;
    e.speedCap = def.speed * 1.35;
    desired.copy(e.jinkDir).multiplyScalar(def.speed * 1.35);
    if (e.timer <= 0) { e.state = 'reform'; e.timer = def.reformTime; }
    return;
  }
  ensureTarget(e, ctx);
  if (ctx.airborne && e.scatterCd <= 0 && e.state !== 'attack') {
    const closing = threatClosing(e, ctx, def.scatterRange * sk(e, 0.25));
    if (closing > 10) {
      breakDir(e, ctx, e.jinkDir);
      e.jinkDir.y = Math.max(e.jinkDir.y, 0.25); e.jinkDir.normalize();   // scatter up and out, never down among the roofs
      e.state = 'scatter'; e.timer = def.scatterTime * (0.8 + 0.4 * ctx.rng()); e.scatterCd = def.scatterCooldown;
      e.speedCap = def.speed * 1.35;
      desired.copy(e.jinkDir).multiplyScalar(def.speed * 1.35);
      return;
    }
  }
  const dh = Math.hypot(e.aim.x - e.pos.x, e.aim.z - e.pos.z);
  if (e.target && dh < def.terminalRange && losClear(e, ctx)) {
    e.state = 'attack';
    attack(e, desired, def.speed);
    separation(e, ctx, def.separation, def.speed * 0.4, desired);
    // roof floor: over built-up ground it stays roofFloor m above the roofs; it only goes lower on
    // open ground, or straight down onto its own target's roof line from above
    // (building obstacles carry no target reference, so near its own target there is simply no floor: it must be able to reach the roof it attacks)
    const fl = dh < def.roofOwn + (e.target.radius || 0) ? -Infinity : roofFloor(e, ctx, null);
    if (fl > -Infinity && e.pos.y < fl + def.roofFloor) desired.y = Math.max(desired.y, (fl + def.roofFloor - e.pos.y) * 1.5);
    return;
  }
  if (e.state === 'reform') {
    // ...then it pulls back together before pressing on, re-forming above the pilot (chasing it climbs away from roofs)
    e.timer -= ctx.dt;
    cruise(e, ctx, desired, def.speed * F.home * 0.5);
    flock(e, ctx, reformParams(F), def.speed, desired);
    if (ctx.airborne) { const want = ctx.player.pos.y + def.reformAbove; if (e.pos.y < want) desired.y = Math.max(desired.y, Math.min(8, (want - e.pos.y) * 0.8)); }
    if (e.timer <= 0) e.state = 'flock';
    return;
  }
  e.state = 'flock';
  cruise(e, ctx, desired, def.speed * F.home);
  flock(e, ctx, F, def.speed, desired);
  wander(e, ctx, def.speed * 0.15, desired);
}

const CARRIER_PHASES = ['approach', 'siege', 'assault', 'exposed'];
function setPhase(e, ctx, phase) {
  if (e.phase === phase) return;
  e.phase = phase; e.phaseIndex = CARRIER_PHASES.indexOf(phase);
  ctx.manager.emit('boss:phase', { enemy: e, phase, index: e.phaseIndex });
}

/**
 * Carrier phases (enemy.phase): 'approach' (inbound to the standoff), 'siege' (orbits the standoff,
 * launches kamikazes and swarm packs), 'assault' (half its pods gone: moves in closer, launches
 * faster and sends hunters after the player), 'exposed' (no pods: the core is open; it climbs,
 * orbits faster and throws out swarm screens).
 */
function carrierBrain(e, ctx, desired) {
  const def = e.def;
  if (!e.standoffSet) {
    // standoff point: on the line from the power station toward where the carrier came from
    const P = LAYOUT.sites.plant;
    let dx = e.pos.x - P.x, dz = e.pos.z - P.z;
    const l = Math.hypot(dx, dz) || 1;
    e.homeDirX = dx / l; e.homeDirZ = dz / l;
    e.standoffSet = true;
    e.orbitDir = ctx.rng() < 0.5 ? 1 : -1;
  }
  const pods = e.children ? e.podsAlive : def.podOffsets.length;
  const phase = pods === 0 ? 'exposed' : pods <= def.assaultPods ? 'assault' : e.state === 'loiter' ? 'siege' : 'approach';
  setPhase(e, ctx, phase);
  const standoff = phase === 'assault' || phase === 'exposed' ? def.assaultStandoff : def.standoff;
  const P = LAYOUT.sites.plant;
  e.home.set(P.x + e.homeDirX * standoff, 0, P.z + e.homeDirZ * standoff);

  // HUD target: the most valuable plant structure still standing
  if (!e.target || !e.target.alive) e.target = pickTarget(e, ctx, { site: 'plant' });
  if (e.target) aimAt(e, ctx);

  const ground = groundAhead(e, ctx, 6);
  const altY = ground + e.altPref + (phase === 'exposed' ? def.exposedClimb : 0);
  const dx = e.home.x - e.pos.x, dz = e.home.z - e.pos.z, dh = Math.hypot(dx, dz);
  if (e.state !== 'loiter' && dh < 40) e.state = 'loiter';
  if (e.state === 'loiter') {
    const R = phase === 'exposed' ? def.loiterRadius * 0.7 : def.loiterRadius;
    const sp = def.loiterSpeed * (phase === 'exposed' ? def.exposedSpeed : 1);
    if (phase === 'exposed') e.speedCap = def.speed * def.exposedSpeed;
    orbit(e, e.home.x, e.home.z, R, sp, e.orbitDir, desired);
  } else {
    e.state = 'approach';
    const s = def.speed * Math.min(1, Math.max(0.35, dh / 150));
    if (dh > 1e-3) desired.set((dx / dh) * s, 0, (dz / dh) * s);
  }
  holdAltitude(e, altY, def.speed, desired, 0.4);

  // launches
  if (e.age > def.launchDelay) {
    const rate = phase === 'assault' ? def.assaultRate : 1;
    e.kTimer -= ctx.dt * rate; e.pTimer -= ctx.dt * (phase === 'exposed' ? def.launchPackEvery / def.exposedPackEvery : rate);
    if (e.kTimer <= 0 && phase !== 'exposed') { e.kTimer = def.launchKamikazeEvery; ctx.manager.launchFrom(e, 'kamikaze', 1); }
    if (e.pTimer <= 0) { e.pTimer = def.launchPackEvery; ctx.manager.launchFrom(e, 'swarmlet', def.packSize); }
    if (phase === 'assault' || phase === 'exposed') {
      e.hTimer -= ctx.dt;
      if (e.hTimer <= 0) {
        e.hTimer = def.launchHunterEvery;
        if (countHunters(ctx.manager, e) < def.maxHunters) ctx.manager.launchFrom(e, 'hunter', 1);
      }
    }
  }
}

function attachedBrain() { /* pods are positioned by the manager */ }

// ------------------------------------------------------------------------- jammer

/** Pick a jamming station around the target's site: a short hop, or far from `avoid` when running. */
function chooseStation(e, ctx, avoid) {
  const def = e.def, t = e.target;
  let cx = t ? t.pos.x : 0, cz = t ? t.pos.z : 0;
  // stay reachable: stations within def.anchorRange of the anchor (opts.anchor or the relay)
  const A = e.anchor || LAYOUT.sites.relay, AR = def.anchorRange;
  const ad = Math.hypot(cx - A.x, cz - A.z);
  if (ad > AR - def.standoff[0]) { const k = (AR - def.standoff[0]) / ad; cx = A.x + (cx - A.x) * k; cz = A.z + (cz - A.z) * k; }
  e.stationSite = t ? t.site : null;
  const base = Math.atan2(e.pos.z - cz, e.pos.x - cx);
  let best = -Infinity, bx = e.pos.x, bz = e.pos.z;
  for (let k = 0; k < 12; k++) {
    const a = base + (k / 12) * Math.PI * 2;
    const R = lerp(def.standoff[0], def.standoff[1], ctx.rng());
    const x = cx + Math.cos(a) * R, z = cz + Math.sin(a) * R;
    if (!inBounds(x, z, 170) || Math.hypot(x - A.x, z - A.z) > AR) continue;
    let s = -Math.abs(angleDelta(base, a)) * (avoid ? 0.25 : 1.2);
    s -= Math.max(0, hAt(ctx, x, z) - 110) * 0.02;            // not over the mountain tops
    if (avoid) {
      s += Math.min(Math.hypot(x - avoid.x, z - avoid.z), 900) / 250;
      if (Math.hypot(x - e.pos.x, z - e.pos.z) < def.relocateMin) s -= 3;
    }
    s += ctx.rng() * 0.3;
    if (s > best) { best = s; bx = x; bz = z; }
  }
  if (best === -Infinity) { bx = lerp(A.x, cx, 0.5); bz = lerp(A.z, cz, 0.5); }   // nothing valid: between anchor and site
  e.home.set(bx, 0, bz);
  e.stationSet = true;
}

/**
 * Jammer: transits to a station 360..520 m from its target site, orbits it and jams the link
 * (e.jamPower spins up to 1 on station). When the player closes in it runs to a new station far
 * from him, low over the ground, jamming at reduced power while it moves.
 */
function jammerBrain(e, ctx, desired) {
  const def = e.def, p = ctx.player, now = ctx.now, dt = ctx.dt;
  ensureTarget(e, ctx);
  if (!e.stationSet || (e.target && e.target.site !== e.stationSite)) {
    chooseStation(e, ctx, null);
    if (e.state !== 'relocate') e.state = 'transit';
  }
  if (ctx.airborne && e.state !== 'relocate' && now >= e.relocateAt) {
    const d = e.pos.distanceTo(p.pos);
    if (d < def.relocateRange * sk(e, 0.3)) {
      chooseStation(e, ctx, p.pos);
      e.state = 'relocate'; e.relocateAt = now + def.relocateCooldown / sk(e, 0.3);
      ctx.manager.emit('enemy:relocate', { enemy: e, to: e.home });
    }
  }
  const dx = e.home.x - e.pos.x, dz = e.home.z - e.pos.z, dh = Math.max(Math.hypot(dx, dz), 1e-3);
  let want = 1;
  if (e.state === 'relocate') {
    want = def.jamWhileMoving;
    e.speedCap = def.fleeSpeed;
    desired.set((dx / dh) * def.fleeSpeed, 0, (dz / dh) * def.fleeSpeed);
    if (ctx.airborne) {
      _a.subVectors(e.pos, p.pos); _a.y = 0;
      const d = _a.length();
      if (d < 150 && d > 1e-3) desired.addScaledVector(_a, (def.fleeSpeed * 0.7 * (1 - d / 150)) / d);
    }
    holdAltitude(e, groundAhead(e, ctx, 2) + def.clearance + 8, def.fleeSpeed, desired, 0.8);
    if (dh < 60) e.state = 'station';
  } else if (e.state !== 'station' || dh > def.loiterRadius * 2.5) {
    e.state = 'transit'; want = 0.7;
    desired.set((dx / dh) * def.speed, 0, (dz / dh) * def.speed);
    holdAltitude(e, groundAhead(e, ctx, 3) + e.altPref, def.speed, desired, 0.6);
    if (dh < def.loiterRadius * 1.5) e.state = 'station';
  } else {
    orbit(e, e.home.x, e.home.z, def.loiterRadius, def.loiterSpeed, e.orbitDir, desired);
    holdAltitude(e, groundAhead(e, ctx, 3) + e.altPref, def.speed, desired, 0.5);
  }
  const rate = want > e.jamPower ? dt / def.jamSpinUp : dt * 2;
  e.jamPower += clamp(want - e.jamPower, -rate, rate);
}

/**
 * Link jamming level 0..1 at pos from every jammer in list. Each jammer gives
 * strength * jamPower at full inside 40% of its radius, fading linearly to 0 at the radius;
 * several jammers combine as 1 - prod(1 - level).
 */
export function jamLevelAt(list, pos) {
  let keep = 1;
  for (let i = 0; i < list.length; i++) {
    const e = list[i], J = e.def.jam;
    if (!J || !e.alive) continue;
    const dx = e.pos.x - pos.x, dy = e.pos.y - pos.y, dz = e.pos.z - pos.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= J.radius * J.radius) continue;
    const d = Math.sqrt(d2), r0 = J.radius * 0.4;
    const f = d <= r0 ? 1 : 1 - (d - r0) / (J.radius - r0);
    keep *= 1 - clamp(J.strength * (e.jamPower ?? 1) * f, 0, 1);
  }
  return 1 - keep;
}

// ------------------------------------------------------------------------- hunter

const _rd = { d: 0, s: 0 };
/**
 * Radar shadow: the player is low inside the river trench or the gorge (below the rim), where
 * hunters cannot hold a lock. Pure function of a position; see also seePlayer (terrain LOS).
 */
export function inRadarShadow(pos, ctx, shadowAlt = 14) {
  const h = (ctx.game.world?.heightAt || terrainHeight)(pos.x, pos.z);
  const surf = h > WATER_LEVEL ? h : WATER_LEVEL;
  if (pos.y - surf > shadowAlt) return false;
  const rd = riverDist(pos.x, pos.z, _rd);
  if (rd < riverHalfAt(_rd.s) + 22 && pos.y < WATER_LEVEL + shadowAlt + 4) return true;
  const gd = gorgeDist(pos.x, pos.z, _rd);
  if (gd < 48 && pos.y < gorgeFloorAt(_rd.s) + shadowAlt + 6) return true;
  return false;
}

/** Sees the airborne player: in range, not in a radar shadow, terrain line of sight (cached 0.2 s). */
function seePlayer(e, ctx) {
  if (!ctx.airborne) return false;
  const p = ctx.player;
  const d = e.pos.distanceTo(p.pos);
  if (d > e.def.detectRange * sk(e, 0.25)) return false;
  if (ctx.now >= e.losPAt) {
    e.losPAt = ctx.now + 0.2;
    // right on top of him (< 40 m) the shadow does not help any more
    e.shadow = d > 40 && inRadarShadow(p.pos, ctx, e.def.shadowAlt);
    e.losP = !e.shadow && segmentHitsTerrain(e.pos, p.pos, 0.3, 8) < 0;
  }
  return e.losP;
}

/** 1 with the hunter behind / beside the player, 0 when it is dead ahead of him (no lead past itself). */
function leadFactor(e, p, d) {
  const ps = p.vel.length();
  if (ps < 1 || d < 1e-3) return 1;
  const c = ((e.pos.x - p.pos.x) * p.vel.x + (e.pos.y - p.pos.y) * p.vel.y + (e.pos.z - p.pos.z) * p.vel.z) / (d * ps);
  return clamp(0.5 - 0.5 * c, 0, 1);
}

/**
 * Where the player will be in tau seconds if he keeps turning at his current rate (e.pW, yaw
 * rate smoothed by the hunter): a turning target is led around its circle, a straight one along
 * the line. A sudden hard break after the prediction was made is what beats it.
 */
function predictPlayer(e, p, tau, out) {
  const w = e.pW, vx = p.vel.x, vz = p.vel.z;
  if (Math.abs(w) < 1e-3) return out.set(p.pos.x + vx * tau, p.pos.y + p.vel.y * tau, p.pos.z + vz * tau);
  const th = w * tau, A = Math.sin(th) / w, B = (1 - Math.cos(th)) / w;
  return out.set(p.pos.x + A * vx + B * vz, p.pos.y + p.vel.y * tau, p.pos.z + A * vz - B * vx);
}

/** End a ram run: lock off, extend straight away and come round again later. */
export function breakOff(e, ctx, reason = 'break') {
  if (e.lockedOn) { e.lockedOn = false; ctx.manager.emit('enemy:lockoff', { enemy: e, reason }); }
  const wasRun = e.state === 'attack';
  e.state = 'extend';
  e.timer = e.def.extendTime * (1.3 - 0.6 * (e.skill ?? 0.5)) * (e.def.teach && (e.skill ?? 0.5) < e.def.teach.skill ? e.def.teach.extendMul : 1);
  e.attackT = 0; e.commitHold = 0; e.attackEta = -1; e.runArmed = false; e.aimFrozen = false;
  // a run that missed (he passed it or out-turned it): punish window, a straight extend with no
  // evade at a speed his boost catches
  if (wasRun && (reason === 'pass' || reason === 'outturned') && e.def.punishTime) {
    // it flies on past him first; the punishTime window starts once he is behind it (extend block)
    e.timer = Math.max(e.timer, e.def.punishTime + 2); e.punishUntil = (ctx.now ?? 0) + e.timer; e.punishPast = false; e.punishFrom = ctx.now ?? 0;
  }
  // he simply out-ran it: two in a row and it goes raiding the valley instead (hunterBrain)
  if (wasRun) e.outruns = reason === 'timeout' || reason === 'lost' ? (e.outruns || 0) + 1 : 0;
  e.jinkDir.set(e.vel.x, 0, e.vel.z);
  if (e.jinkDir.lengthSq() < 1e-4) e.jinkDir.set(Math.sin(e.yaw), 0, Math.cos(e.yaw));
  e.jinkDir.normalize();
}

/** Nearest live world target (horizontal distance), or null. */
function nearestTarget(e, ctx) {
  const ts = ctx.game.world?.targets; let best = null, bd = Infinity;
  if (ts) for (let i = 0; i < ts.length; i++) {
    const t = ts[i]; if (!t.alive) continue;
    const d = Math.hypot(t.pos.x - e.pos.x, t.pos.z - e.pos.z);
    if (d < bd) { bd = d; best = t; }
  }
  return best;
}

/**
 * Hunter: 'stalk' (heads for the player's area, or patrols its site while the player is on the
 * ground) -> 'pursue' (sees him: lead pursuit with height advantage; squad mates come in from two
 * bearings) -> 'attack' (lock-on: fast committed ram run with a short terrain look-ahead and a
 * weak pull-up, so it can be dragged into the ground) -> 'extend' (break-off, straight out and up)
 * -> 'pursue' again. Loses the player: 'search' (circles the last known position) -> 'stalk'.
 */
function hunterBrain(e, ctx, desired) {
  const def = e.def, p = ctx.player, now = ctx.now, dt = ctx.dt;
  const R = playerRef();
  // speeds relative to the player: pursuit a little above his cruise, far pursuit more, the run
  // itself below his boost (boosting away escapes a run, cruising away does not)
  const teachSp = !!def.teach && e.skill < def.teach.skill;
  const vPursue = R.cruise + (teachSp ? def.teach.pursueOver : def.pursueOver), vFar = vPursue + def.farOver, vAttack = R.boost - def.attackUnderBoost;
  const latAttack = R.lat * def.attackTurnFrac * sk(e, 0.2);
  ensureTarget(e, ctx);
  const see = seePlayer(e, ctx);
  if (see) {
    e.home.copy(p.pos); e.seenAt = now;
    if (p.vel.x * p.vel.x + p.vel.z * p.vel.z > 4) {            // his turn rate, smoothed
      const psi = Math.atan2(p.vel.x, p.vel.z);
      if (e.pPsi !== null && dt > 0) e.pW += (clamp(angleDelta(e.pPsi, psi) / dt, -3, 3) - e.pW) * Math.min(1, dt * 5);
      e.pPsi = psi;
    }
  } else e.pPsi = null;
  e.evadeCd -= dt;
  const teach = !!def.teach && e.skill < def.teach.skill;     // the teaching hunter (missions below skill 0.4)
  e.minSpeed = vPursue * def.minSpeedFrac;                     // never stalls in a turn (it stays rammable)

  // the player is sitting on its tail, or coming at it nose to nose fast: break hard sideways
  // into a turn (toward his side) instead of running straight or trading
  // never during the extend after a run (the punish window), at most maxEvadesPerPass between runs
  if (see && e.state !== 'attack' && e.state !== 'evade' && e.state !== 'extend' && e.state !== 'raid' && e.evadeCd <= 0 && e.evadesPass < (teach ? def.teach.maxEvades : (def.maxEvadesPerPass ?? 99))) {
    _s1.subVectors(p.pos, e.pos);
    const d = _s1.length(), vs = e.vel.length(), ps = p.vel.length();
    const behind = vs > 5 && e.vel.dot(_s1) / (vs * d) < -0.3;
    const headOn = ps > R.cruise * 0.8 && -p.vel.dot(_s1) / (ps * d) > 0.9 && d < 130;
    if (d < 170 && (behind || headOn)) e.evadeCd = def.evadeCooldown;
    // below skill 0.6 it only sometimes notices in time
    if (d < 170 && (behind || headOn) && (e.skill >= 0.6 || ctx.rng() < def.evadeChance)) {
      const side = (-e.vel.z * _s1.x + e.vel.x * _s1.z) >= 0 ? 1 : -1;     // player left (+) or right of the heading
      e.jinkDir.set(-e.vel.z * side, 0, e.vel.x * side).normalize();
      e.state = 'evade'; e.timer = def.evadeTime; e.evadesPass++;
      ctx.manager.emit('enemy:evade', { enemy: e });
    }
  }
  if (e.state === 'evade') {
    e.timer -= dt;
    e.speedCap = vPursue; e.latMax = latAttack;
    desired.copy(e.jinkDir).multiplyScalar(vPursue);
    holdAltitude(e, groundAhead(e, ctx, 2) + e.altPref, vPursue, desired, 0.6);
    if (e.timer > 0) return;
    e.state = 'pursue';
  }

  if (e.state === 'attack') {
    e.attackT += dt;
    if (!ctx.airborne) { breakOff(e, ctx, 'lost'); }
    else {
      _s1.subVectors(p.pos, e.pos);
      const d = Math.max(_s1.length(), 1e-3);
      _s1.multiplyScalar(1 / d);
      _s2.subVectors(e.vel, p.vel);
      const closing = _s2.dot(_s1);
      // lead: full intercept time near the end of the run (skill sets how well it judges it)
      const lf = d < def.terminalLead ? 1 : leadFactor(e, p, d);
      const lead = clamp(d / Math.max(closing, 12), 0, 1.6) * (0.55 + 0.9 * e.skill) * lf;
      const eta = d / Math.max(closing, 1);
      const armed = now - e.lockAt >= def.lockWarn;
      const ps = Math.hypot(p.vel.x, p.vel.z), psi = ps > 2 ? Math.atan2(p.vel.x, p.vel.z) : e.runPsi;
      if (armed) {
        e.attackEta = eta;                                     // HUD / audio countdown (s to impact)
        if (!e.runArmed) {
          e.runArmed = true; e.runPsi = psi;
          ctx.manager.emit('enemy:telegraph', { id: e.id, type: 'hunter-run', enemy: e, time: eta });
        }
        // the break window: before breakWindow s out his heading is the reference; a hard break
        // (breakTurn) inside the window leaves the run behind
        if (eta > def.breakWindow) e.runPsi = psi;
        else if (eta > def.breakLate && Math.abs(angleDelta(e.runPsi, psi)) > def.breakTurn) { breakOff(e, ctx, 'outturned'); return; }
      } else e.attackEta = -1;
      // the last aimFreeze s: committed to a straight-line aim point (a late break makes it miss)
      if (armed && eta < def.aimFreeze) {
        if (!e.aimFrozen) { e.aimFrozen = true; e.runAim.set(p.pos.x + p.vel.x * eta, p.pos.y + p.vel.y * eta, p.pos.z + p.vel.z * eta); }
        _s3.copy(e.runAim);
      } else predictPlayer(e, p, lead, _s3);
      e.speedCap = vAttack; e.lonMax = def.attackAccel; e.latMax = latAttack;
      e.crashable = true; e.clearNow = def.attackClearance; e.climbMax = def.attackClimb;
      e.lookNow = Math.max(10, e.vel.length() * def.attackLook);
      const vs = e.vel.length(), nose = vs > 1 ? e.vel.dot(_s1) / vs : 1;
      // target drifting off the nose: bleed speed to tighten the turn (a hard pull, not an orbit)
      seek(e, _s3, vAttack * clamp(0.35 + nose * 0.75, 0.6, 1), desired);
      // committed and nose-down, it pulls up weakly: lead it into the deck and pull out late
      if (e.vel.y < 0) desired.y = Math.min(desired.y, e.vel.y + (latAttack * def.attackPull) / ctx.T.response);
      if (d < 30 && closing < 0) breakOff(e, ctx, 'pass');
      else if (nose < def.breakCone && d < def.commitRange) breakOff(e, ctx, 'outturned');
      else if (e.attackT > (teach ? def.teach.lock + 3 : def.attackTime)) breakOff(e, ctx, 'timeout');
      else if (now - e.seenAt > 0.8) breakOff(e, ctx, e.shadow ? 'shadow' : 'lost');
      else return;
    }
  }
  if (e.state === 'extend') {
    e.timer -= dt;
    let punish = now < e.punishUntil;
    if (punish && !e.punishPast && ctx.airborne) {
      // overshoot past him, then coast straight and slow while he turns round; the window proper
      // (punishTime, longer if he starts far back: his boost must be able to close it) starts once
      // he is behind its tail and pointing at it
      const rx = e.pos.x - p.pos.x, rz = e.pos.z - p.pos.z, rh = Math.hypot(rx, rz) || 1;
      const behind = rx * e.jinkDir.x + rz * e.jinkDir.z > 0;
      const ph = Math.hypot(p.vel.x, p.vel.z) || 1, facing = (rx * p.vel.x + rz * p.vel.z) / (rh * ph);
      if (behind && facing > 0.7) {
        const win = clamp(rh / ((R.boost - (R.cruise + def.punishOver)) * 0.6) + 1, def.punishTime, def.punishTimeMax);   // boost does not last the whole way: ~60% of its closing
        e.punishPast = true; e.punishUntil = now + win; e.timer = Math.max(e.timer, win);
      } else e.punishUntil = Math.max(e.punishUntil, now + 0.5);   // still turning: keep coasting (capped below)
      if (now - e.punishFrom > def.punishWaitMax) { e.punishPast = true; e.punishUntil = now; }
    }
    // he is right on its tail and still closing: hold the window a little longer (bounded)
    if (e.punishPast && now < e.punishUntil + 0.05 && ctx.airborne && now - e.punishFrom < def.punishWaitMax + def.punishTimeMax + 3) {
      _s1.subVectors(e.pos, p.pos);
      const dd = _s1.length();
      if (dd < 40 && dd > 1e-3 && (p.vel.dot(_s1) - e.vel.dot(_s1)) / dd > 1) e.punishUntil = Math.max(e.punishUntil, now + 0.3);
    }
    punish = now < e.punishUntil;
    // punish window: level and below his cruise, tail to him; while he is still turning it coasts slower
    const vx = punish ? R.cruise + (e.punishPast ? (teach ? def.teach.punishOver : def.punishOver) : def.punishCoastOver) : vPursue;
    e.speedCap = vx;
    desired.copy(e.jinkDir).multiplyScalar(vx);
    // climb away, but only into a band above the ground (never up to the ceiling)
    const top = groundAhead(e, ctx, 2) + e.altPref + def.extendBand;
    desired.y = punish ? clamp((groundAhead(e, ctx, 2) + def.clearance + 6 - e.pos.y) * 0.8, 0, 4) : clamp((top - e.pos.y) * 0.8, -6, 7);
    const far = e.fresh && ctx.airborne ? e.pos.distanceTo(p.pos) > def.freshDist : false;
    if ((e.timer > 0 || punish) && !far) return;
    e.fresh = false;
    e.state = 'pursue';
    e.reattackAt = Math.max(e.reattackAt, now + def.reattackDelay * (1.3 - 0.6 * e.skill));
    // out-run twice in a row without a fight: it leaves him and raids the nearest site for a while
    if (e.outruns >= 2 && def.raidTime) {
      e.outruns = 0;
      const t = nearestTarget(e, ctx);
      if (t) {
        e.target = t; e.state = 'raid'; e.raidHit = false;
        e.raidUntil = now + lerp(def.raidTime[0], def.raidTime[1], ctx.rng());
        ctx.manager.emit('enemy:telegraph', { id: e.id, type: 'hunter-raid', enemy: e, time: e.raidUntil - now, target: t });
      }
    }
  }
  if (e.state === 'raid') {
    const t = e.target;
    if (!t || !t.alive || now >= e.raidUntil) { e.state = 'pursue'; e.reattackAt = Math.max(e.reattackAt, now + 1); }
    else {
      aimPointOf(t, e.aim);
      const dh = Math.hypot(e.aim.x - e.pos.x, e.aim.z - e.pos.z);
      _s3.copy(e.aim); _s3.y = Math.max(e.aim.y + def.raidAlt, groundAhead(e, ctx, 1.5) + def.raidAlt);
      if (e.raidHit) _s3.y += 40;                              // strafed: pull up and away until the raid ends
      e.speedCap = vFar;
      seek(e, _s3, vFar, desired);
      if (!e.raidHit && dh < def.raidReach) {
        e.raidHit = true;
        ctx.game.systems?.defense?.damageTarget?.(t, def.raidDamage * (ctx.T.damageScale ?? 1), e.pos, e);
        ctx.manager.emit('enemy:raid', { enemy: e, target: t });
      }
      return;
    }
  }
  if (e.state === 'pursue') {
    if (!ctx.airborne || now - e.seenAt > (e.shadow ? 1.5 : 4)) { e.state = 'search'; e.timer = def.searchTime; }
    else {
      const tp = see ? p.pos : e.home;
      _s1.subVectors(tp, e.pos);
      const d = Math.max(_s1.length(), 1e-3);
      const lead = see ? clamp(d / vPursue, 0, 2) * (0.5 + e.skill) * leadFactor(e, p, d) : 0;
      if (see) predictPlayer(e, p, lead, _s3); else _s3.copy(tp);
      // height advantage before the run (within its altitude band, never a climb to the ceiling)
      if (d > def.commitRange * 1.3) _s3.y = Math.min(_s3.y + 25, Math.max(tp.y, groundAhead(e, ctx, 2) + e.altPref + def.extendBand));
      if (e.squad && squadCount(e.squad, 'hunter') > 1) {     // pincer: two bearings
        const side = e.slot % 2 ? 1 : -1, hl = Math.hypot(_s1.x, _s1.z) || 1;
        const off = Math.min(90, d * 0.35) * side;
        _s3.x += (-_s1.z / hl) * off; _s3.z += (_s1.x / hl) * off;
      }
      // stand-off: not attacking and close, it slides out to his beam instead of flying through him
      if (see && d < def.commitMin + 20) {
        const vx = p.vel.x, vz = p.vel.z, vh = Math.hypot(vx, vz);
        if (vh > 3) {
          const side = ((e.pos.x - p.pos.x) * -vz + (e.pos.z - p.pos.z) * vx) >= 0 ? 1 : -1;
          _s3.set(p.pos.x - (vz / vh) * def.standOff * side, Math.max(_s3.y, p.pos.y + 8), p.pos.z + (vx / vh) * def.standOff * side);
        } else {
          const hl = Math.hypot(_s1.x, _s1.z) || 1;
          _s3.set(p.pos.x - (_s1.x / hl) * def.standOff, p.pos.y + 8, p.pos.z - (_s1.z / hl) * def.standOff);
        }
      }
      const spd = d > def.commitMin * 1.7 ? vFar : vPursue;
      e.speedCap = spd;
      seek(e, _s3, spd, desired);
      const vs = e.vel.length(), nose = vs > 1 ? e.vel.dot(_s1) / (vs * d) : 0;
      const gate = !e.squad || now >= e.squad.nextAttackAt;
      // too close to set up a run: open the distance first (twice at most, then a fresh approach)
      if (d < def.commitMin && nose < 0.9) {
        e.repos++;
        breakOff(e, ctx, 'reposition');
        if (e.repos > 2) { e.repos = 0; e.fresh = true; e.timer = 6; } else e.timer = 0.9;
        return;
      }
      // time to reach him at attack speed, given how fast he runs away along the line
      const away = see ? (p.vel.x * _s1.x + p.vel.y * _s1.y + p.vel.z * _s1.z) / d : 0;
      const tgo = d / Math.max(vAttack - away, 8);
      // a lock-on means a run that can connect: the sideways accel needed to reach his lead point
      let reachable = false;
      if (see && vs > 1) {
        predictPlayer(e, p, tgo * leadFactor(e, p, d), _s2).sub(e.pos);
        const along = _s2.dot(e.vel) / vs, lat = Math.sqrt(Math.max(0, _s2.lengthSq() - along * along));
        // plus part of what it takes to follow a turning target at the end of the run
        const need = (2 * lat) / Math.max(tgo * tgo, 0.25) + vAttack * Math.abs(e.pW) * def.turnFollow;
        reachable = along > 0 && vs > vPursue * 0.7 && need < latAttack * def.commitMargin;
      }
      const ps = p.vel.length();
      if (see && ps > R.cruise * 0.8 && -p.vel.dot(_s1) / (ps * d) > 0.9) reachable = false;   // he faces it: no trade
      // the lock is announced lockWarn s before it can arrive: no run he cannot see coming
      // teaching version (low mission skill): the lock comes teach.lock s before it can arrive
      const lockOk = teach ? tgo > def.teach.lock - 0.5 && tgo < def.teach.lock + 1.5 && d < Math.max(def.commitRange, vAttack * (def.teach.lock + 1.5))
        : d < def.commitRange * sk(e, 0.2) && tgo < def.attackTime * 0.75 && tgo > def.lockWarn + 0.4;
      if (see && reachable && lockOk && nose > def.commitCone && now >= e.reattackAt && gate) {
        e.commitHold += dt;
        if (e.commitHold >= lerp(0.6, 0.1, e.skill)) {         // reaction time
          e.state = 'attack'; e.attackT = 0; e.commitHold = 0; e.lockedOn = true; e.repos = 0; e.lockAt = now;
          e.evadesPass = 0; e.runArmed = false; e.aimFrozen = false;
          if (e.squad) e.squad.nextAttackAt = now + 1.5;
          ctx.manager.emit('enemy:lockon', { enemy: e });
        }
      } else e.commitHold = 0;
      return;
    }
  }
  if (e.state === 'search') {
    e.timer -= dt;
    if (see) { e.state = 'pursue'; e.reattackAt = Math.max(e.reattackAt, now + 0.5); }
    else if (e.timer <= 0) e.state = 'stalk';
    orbit(e, e.home.x, e.home.z, 140, vPursue * 0.75, e.orbitDir, desired);
    e.speedCap = vPursue;
    holdAltitude(e, groundAhead(e, ctx, 2) + e.altPref, vPursue, desired, 0.6);
    return;
  }
  // stalk
  e.state = 'stalk';
  e.speedCap = vPursue;
  if (see) { e.state = 'pursue'; e.reattackAt = Math.max(e.reattackAt, now + 0.5); }
  const L = leaderOf(e);
  if (L) { followLeader(e, ctx, L, desired); return; }
  if (ctx.airborne) {                                       // rough track of the player's area
    const dx = p.pos.x - e.pos.x, dz = p.pos.z - e.pos.z, dh = Math.hypot(dx, dz) || 1;
    desired.set((dx / dh) * vPursue, 0, (dz / dh) * vPursue);
  } else {                                                  // nobody to hunt: patrol over the site
    orbit(e, e.aim.x, e.aim.z, 260, def.speed * 0.7, e.orbitDir, desired);
  }
  holdAltitude(e, groundAhead(e, ctx, 2) + e.altPref, vPursue, desired, 0.6);
}

// ------------------------------------------------------------------------- courier

/**
 * Courier: very fast run along e.route a few metres above the surface (path following with a
 * carrot point), jinking from side to side of the route when the player is close. At the end of
 * the route it emits enemy:escaped and is removed with cause 'escape'.
 */
function courierBrain(e, ctx, desired) {
  const def = e.def, p = ctx.player, dt = ctx.dt;
  if (!e.route || e.route.length < 2) { e.route = defaultRoute(e, ctx); e.routeI = 1; }
  e.noContain = true;
  const R = e.route, last = R[R.length - 1];
  if (routeAdvance(e, def.reach) || Math.hypot(e.pos.x - last.x, e.pos.z - last.z) < def.reach) {
    ctx.manager.emit('enemy:escaped', { enemy: e, pos: e.pos });
    ctx.manager.kill(e, 'escape');
    return;
  }
  e.routeProgress = (e.routeI - 1) / (R.length - 1);
  let speed = playerRef().cruise + def.cruiseOver, off = 0;
  e.state = 'run';
  // tight bends of the route (gorge, river): it slows down, so flying the line well gains ground
  const n0 = routeCarrot(e, 8), t0x = n0.tx, t0z = n0.tz;
  const n1 = routeCarrot(e, def.bendLook);
  const bend = Math.acos(clamp(t0x * n1.tx + t0z * n1.tz, -1, 1));
  const slow = def.bendSlow * clamp((bend - 0.35) / 0.35, 0, 1);
  speed *= 1 - slow;
  e.bendSlow = slow;
  // jinks: one at a time with a cooldown, and only while the player closes slowly enough to answer
  e.jinkCd -= dt;
  if (e.jinkT > 0) {
    e.jinkT -= dt;
    off = e.jinkSide * def.jinkOffset * (0.6 + 0.8 * e.skill);
    speed -= def.jinkLoss; e.state = 'jink';        // jinking costs speed: a boosted tail chase closes
    if (e.jinkT <= 0) e.jinkCd = def.jinkCooldown;
  } else if (ctx.airborne && e.jinkCd <= 0) {
    _s1.subVectors(p.pos, e.pos);
    const d = _s1.length();
    const closing = d > 1e-3 ? -(_s1.x * (p.vel.x - e.vel.x) + _s1.y * (p.vel.y - e.vel.y) + _s1.z * (p.vel.z - e.vel.z)) / d : 0;   // how fast the gap shrinks
    if (d < def.jinkRange * sk(e, 0.2) && closing > 0 && closing < def.jinkMaxClosing) {
      e.jinkSide = e.jinkSide > 0 ? -1 : 1;
      e.jinkT = def.jinkPeriod * (0.8 + 0.4 * ctx.rng());
    }
  }
  e.speedCap = speed;
  const c = routeCarrot(e, Math.max(20, Math.hypot(e.vel.x, e.vel.z) * def.carrot));
  const cx = c.x - c.tz * off, cz = c.z + c.tx * off;
  const dx = cx - e.pos.x, dz = cz - e.pos.z, dh = Math.hypot(dx, dz) || 1;
  desired.x = (dx / dh) * speed; desired.z = (dz / dh) * speed;
  holdAltitude(e, hugGround(e, ctx, cx, cz, 1.3) + e.altPref, speed, desired, 1.6);
}

// ------------------------------------------------------------------------- heavy

/** Armoured raider: plods to its target in formation or alone, then a straight descending ram. */
function heavyBrain(e, ctx, desired) {
  const def = e.def;
  ensureTarget(e, ctx);
  const dh = Math.hypot(e.aim.x - e.pos.x, e.aim.z - e.pos.z);
  const L = leaderOf(e);
  if (L && dh > def.terminalRange * 3) { e.state = 'formation'; followLeader(e, ctx, L, desired); return; }
  if (e.target && dh < def.terminalRange && losClear(e, ctx)) {
    e.state = 'ram';
    e.speedCap = def.speed * 1.3;
    attack(e, desired, def.speed * 1.3);
    return;
  }
  e.state = 'approach';
  cruise(e, ctx, desired, def.speed);
  // a player closing in: swing the armoured nose toward him (rear and top are its weak spots)
  if (ctx.airborne) {
    const p = ctx.player;
    const d = e.pos.distanceTo(p.pos);
    if (d < def.braceRange * sk(e, 0.2) && threatClosing(e, ctx, def.braceRange * sk(e, 0.2)) > 4) {
      e.state = 'brace';
      const hx = p.pos.x - e.pos.x, hz = p.pos.z - e.pos.z, hl = Math.hypot(hx, hz) || 1;
      desired.x = (hx / hl) * def.speed * 0.7; desired.z = (hz / hl) * def.speed * 0.7;
      e.latMax = Math.min(def.turnAccel, Math.max(2, e.vel.length()) * def.braceTurnRate * 0.95);   // a slow swing, not a snap
      return;
    }
  }
  if (e.skill > 0.5) weave(e, e.aim.x - e.pos.x, e.aim.z - e.pos.z, def.speed * 0.3 * (e.skill - 0.5) * 2, 0.6, desired);
}

/** Hunters alive that this carrier launched (or any hunter, if launches are not tracked). */
function countHunters(M, carrier) {
  let n = 0;
  for (let i = 0; i < M.list.length; i++) { const o = M.list[i]; if (o.alive && o.type === 'hunter' && (o.parent === carrier || o.parent == null)) n++; }
  return n;
}

// ------------------------------------------------------------------------- content round 2

/** Decoy speed for its skill: speedLow (0) .. speed (0.5) .. speedHigh (1). */
export function decoySpeed(e) {
  const d = e.def, s = e.skill ?? 0.5;
  return s <= 0.5 ? lerp(d.speedLow, d.speed, s * 2) : lerp(d.speed, d.speedHigh, (s - 0.5) * 2);
}

/**
 * Decoy: a bomber's routine without bombs. Bomb run at a site (with the same 'bombrun' telegraph,
 * flagged decoy: true, and bay lights), overfly, egress, turn, repeat; after run.passes passes or
 * run.life s it climbs out of the valley and is removed quietly (cause 'despawn', no escape event).
 */
function decoyBrain(e, ctx, desired) {
  const def = e.def, R = def.run, speed = decoySpeed(e);
  e.speedCap = speed;
  if (e.state !== 'leave' && (e.age > R.life || e.passes >= R.passes)) { e.state = 'leave'; e.bayOpen = 0; }
  if (e.state === 'leave') {
    const r = Math.hypot(e.pos.x, e.pos.z) || 1;
    desired.set((e.pos.x / r) * speed * 1.2, 0, (e.pos.z / r) * speed * 1.2);
    e.speedCap = speed * 1.2; e.noContain = true;
    holdAltitude(e, groundAhead(e, ctx, 3) + e.altPref + 30, speed, desired, 0.5);
    if (r > LAYOUT.playRadius - 80) ctx.manager.kill(e, 'despawn');
    return;
  }
  if (e.state === 'egress') {
    e.timer -= ctx.dt;
    const h = Math.hypot(e.vel.x, e.vel.z) || 1;
    desired.set((e.vel.x / h) * speed, 0, (e.vel.z / h) * speed);
    wander(e, ctx, speed * 0.3, desired);
    holdAltitude(e, groundAhead(e, ctx, 3) + e.altPref, speed, desired, 0.5);
    bomberDodge(e, ctx, desired);
    if (e.timer <= 0) {
      e.passes++;
      e.state = 'run'; e.runTime = 0; e.runInAt = -1; e.bayOpen = 0;
      const old = e.target;
      e.target = pickTarget(e, ctx, { exclude: old, site: old?.site });
    }
    return;
  }
  ensureTarget(e, ctx);
  e.state = 'run';
  e.runTime += ctx.dt;
  const dx = e.aim.x - e.pos.x, dz = e.aim.z - e.pos.z, dh = Math.hypot(dx, dz);
  if (dh > 1e-3) { desired.x = (dx / dh) * speed; desired.z = (dz / dh) * speed; }
  holdAltitude(e, groundAhead(e, ctx, 3) + e.altPref, speed, desired, 0.5);
  if (dh > 160) bomberDodge(e, ctx, desired);
  // the same run-in telegraph as a bomber (flagged decoy: true for tools; the HUD may choose to show it)
  if (e.runInAt < 0 && e.target) {
    const fall = Math.sqrt(Math.max(0, 2 * (e.pos.y - e.aim.y) / ctx.T.gravity));
    if (dh < speed * (fall + R.windup + 0.4)) {
      e.runInAt = ctx.now; e.bayOpen = 1;
      ctx.manager.emit('enemy:telegraph', { id: e.id, type: 'bombrun', enemy: e, target: e.target, time: R.windup, decoy: true });
    }
  }
  // over the target (or past it): a dry pass, then egress
  if (e.runInAt >= 0 && (dh < 10 || (dh < 60 && dx * e.vel.x + dz * e.vel.z < 0))) {
    e.state = 'egress'; e.timer = R.egress; e.bayOpen = 0;
    ctx.manager.emit('decoy:pass', { enemy: e, target: e.target });
  }
  if (e.runTime > 60) { e.runTime = 0; e.target = pickTarget(e, ctx, { exclude: e.target }); }
}

// segment / segment closest distance (scratch results; no allocation)
const _seg = { d: Infinity, s: 0, t: 0 };
/** Closest distance between segments p0-p1 and q0-q1; _seg.s / _seg.t = params on each (0..1). */
export function segSegDist(p0, p1, q0, q1) {
  const ux = p1.x - p0.x, uy = p1.y - p0.y, uz = p1.z - p0.z;
  const vx = q1.x - q0.x, vy = q1.y - q0.y, vz = q1.z - q0.z;
  const wx = p0.x - q0.x, wy = p0.y - q0.y, wz = p0.z - q0.z;
  const a = ux * ux + uy * uy + uz * uz, b = ux * vx + uy * vy + uz * vz, c = vx * vx + vy * vy + vz * vz;
  const d = ux * wx + uy * wy + uz * wz, f = vx * wx + vy * wy + vz * wz;
  const den = a * c - b * b;
  let s = 0, t;
  if (a < 1e-9) { s = 0; t = c > 1e-9 ? clamp(f / c, 0, 1) : 0; }
  else {
    s = den > 1e-9 ? clamp((b * f - c * d) / den, 0, 1) : 0;
    t = c > 1e-9 ? (b * s + f) / c : 0;
    if (t < 0) { t = 0; s = clamp(-d / a, 0, 1); } else if (t > 1) { t = 1; s = clamp((b - d) / a, 0, 1); }
  }
  const dx = wx + ux * s - vx * t, dy = wy + uy * s - vy * t, dz = wz + uz * s - vz * t;
  _seg.d = Math.sqrt(dx * dx + dy * dy + dz * dz); _seg.s = s; _seg.t = t;
  return _seg;
}

/** Drop a tether pair's link (cause 'stretch' | 'cut' | other) for its skill's link.down seconds. */
export function dropLink(e, ctx, cause) {
  const o = e.partner, L = e.def.link;
  if (!o || !e.linked) return false;
  // a cut overloads the link: longer down and both drones reel (slow) for reelTime: time to turn back
  const down = lerp(L.down[0], L.down[1], e.skill ?? 0.5) * (cause === 'cut' ? L.cutDownMul : 1);
  e.linked = o.linked = false;
  e.linkDownUntil = o.linkDownUntil = ctx.now + down;
  e.linkWarned = o.linkWarned = false;
  e.reelUntil = o.reelUntil = cause === 'cut' ? ctx.now + L.reelTime : -1;
  e.scissorUntil = -1; e.scissorAt = ctx.now + down + lerp(L.scissorEvery[0], L.scissorEvery[1], e.skill ?? 0.5);
  ctx.manager.emit('tether:break', { enemy: e, partner: o, cause, time: down });
  return true;
}

/** The lead runs the pair's link: stretch drop, fly-through cut, relink (with telegraphs), span. */
function tetherLink(e, o, ctx) {
  const L = e.def.link, now = ctx.now, p = ctx.player;
  const dist = e.pos.distanceTo(o.pos);
  e.linkDist = o.linkDist = dist;
  if (e.linked) {
    if (dist > L.breakAt) dropLink(e, ctx, 'stretch');
    else if (ctx.airborne && p.prevPos) {
      // flown through: his path this step crosses the beam away from both drones
      const r = segSegDist(p.prevPos, p.pos, e.pos, o.pos);
      if (r.d < L.radius && r.t > L.cutEnds && r.t < 1 - L.cutEnds) dropLink(e, ctx, 'cut');
    }
  } else {
    if (!e.linkWarned && now >= e.linkDownUntil - L.warn) {
      e.linkWarned = o.linkWarned = true;
      ctx.manager.emit('enemy:telegraph', { id: e.id, type: 'tether-relink', enemy: e, partner: o, time: Math.max(0, e.linkDownUntil - now) });
    }
    if (now >= e.linkDownUntil && dist < L.relinkAt) {
      e.linked = o.linked = true;
      ctx.manager.emit('tether:link', { enemy: e, partner: o, linked: true });
    }
  }
  // spacing: normal, tight while he is near (skill), wide during a scissor
  if (e.scissorAt < 0) e.scissorAt = now + lerp(L.scissorEvery[0], L.scissorEvery[1], e.skill ?? 0.5) * (0.6 + 0.4 * ctx.rng());
  let goal = L.span;
  if (e.linked && e.state !== 'attack' && now >= e.scissorAt && e.scissorUntil < now) {
    e.scissorUntil = now + L.scissorTime;
    e.scissorAt = now + L.scissorTime + lerp(L.scissorEvery[0], L.scissorEvery[1], e.skill ?? 0.5);
    ctx.manager.emit('enemy:telegraph', { id: e.id, type: 'tether-stretch', enemy: e, partner: o, time: Math.max(0.3, (L.breakAt - dist) / (L.scissorSpeed * 0.62)) });   // the pair lags the span goal: about 0.62 x scissorSpeed apart
  }
  if (now < e.scissorUntil) goal = L.scissorSpan;
  else if (e.linked && (e.skill ?? 0.5) >= L.tightSkill && ctx.airborne && p.pos.distanceTo(e.pos) < L.tightRange) goal = L.spanTight;
  const step = L.scissorSpeed * ctx.dt;
  e.linkSpan += clamp(goal - e.linkSpan, -step, step);
  o.linkSpan = e.linkSpan;
}

/** Tether pair. The lead flies the attack; the wing holds station beside it at linkSpan. */
function tetherBrain(e, ctx, desired) {
  const def = e.def, o = e.partner;
  if (e.frantic || !o || !o.alive) return tetherFrantic(e, ctx, desired);
  if (e.tetherLead) tetherLink(e, o, ctx);
  if (ctx.now < e.reelUntil) {
    // link cut: reeling, slow and wobbling, nose still along its track
    const L = def.link, hs = Math.hypot(e.vel.x, e.vel.z) || 1, w = Math.sin(ctx.now * 9 + e.id) * 0.5;
    desired.set((e.vel.x / hs) * L.reelSpeed - (e.vel.z / hs) * L.reelSpeed * w, 0, (e.vel.z / hs) * L.reelSpeed + (e.vel.x / hs) * L.reelSpeed * w);
    holdAltitude(e, groundAhead(e, ctx, 1.5) + e.altPref, def.speed, desired, 0.6);
    e.speedCap = def.speed; e.lonMax = def.accel * 1.5;
    e.state = 'reel';
    return;
  }
  // link down, skill >= 0.5: one break from a fast closing player per drone (like a scout)
  if (e.jinkT > 0) {
    e.jinkT -= ctx.dt;
    e.speedCap = def.speed * 1.4;
    desired.copy(e.jinkDir).multiplyScalar(def.speed * 1.4);
    return;
  }
  if (!e.linked && ctx.airborne && e.skill >= 0.5 && ctx.now >= e.evadeCd && threatClosing(e, ctx, 60) > 22) {
    e.evadeCd = ctx.now + 4;
    if (ctx.rng() < lerp(0.3, 0.7, (e.skill - 0.5) * 2)) {
      breakDir(e, ctx, e.jinkDir); e.jinkT = 0.8;
      ctx.manager.emit('enemy:evade', { enemy: e });
      return;
    }
  }
  if (e.tetherLead) {
    ensureTarget(e, ctx);
    const dh = Math.hypot(e.aim.x - e.pos.x, e.aim.z - e.pos.z);
    if (e.target && dh < def.terminalRange && losClear(e, ctx)) {
      if (e.state !== 'attack') ctx.manager.emit('enemy:telegraph', { id: e.id, type: 'tether-attack', enemy: e, partner: o, target: e.target, time: dh / (def.speed * 1.2) });
      e.state = 'attack'; e.speedCap = def.speed * 1.2; attack(e, desired, def.speed * 1.2); return;
    }
    e.state = e.linked ? 'linked' : 'open';
    cruise(e, ctx, desired, def.speed);
    return;
  }
  // wing: station on the lead's left at linkSpan, matching its velocity
  if (o.state === 'attack') {
    e.target = o.target;
    if (e.target) aimAt(e, ctx);
    e.state = 'attack'; e.speedCap = def.speed * 1.2; attack(e, desired, def.speed * 1.2); return;
  }
  const hv = Math.hypot(o.vel.x, o.vel.z) || 1;
  const sx = o.pos.x - (o.vel.z / hv) * e.linkSpan, sz = o.pos.z + (o.vel.x / hv) * e.linkSpan;
  desired.set(o.vel.x + (sx - e.pos.x) * 0.9, 0, o.vel.z + (sz - e.pos.z) * 0.9);
  const lim = def.speed * 1.6, l = Math.hypot(desired.x, desired.z);
  if (l > lim) { desired.x *= lim / l; desired.z *= lim / l; }
  const gy = groundAhead(e, ctx, 1.5) + def.clearance;
  holdAltitude(e, Math.max(gy, o.pos.y), lim, desired, 1.2);
  e.speedCap = lim; e.latMax = def.turnAccel * 1.5; e.lonMax = def.accel * 1.5;
  e.state = o.state;
}

/** The survivor of a tether pair: fast, weaving, straight for its target. */
function tetherFrantic(e, ctx, desired) {
  const def = e.def, F = def.frantic;
  e.state = 'frantic';
  ensureTarget(e, ctx);
  const sp = F.speed * sk(e, 0.06);
  e.speedCap = sp; e.lonMax = F.accel; e.latMax = F.turnAccel; e.minSpeed = sp * 0.6;
  const dx = e.aim.x - e.pos.x, dz = e.aim.z - e.pos.z, dh = Math.hypot(dx, dz);
  if (e.target && dh < def.terminalRange * 1.3 && losClear(e, ctx)) { attack(e, desired, sp); return; }
  cruise(e, ctx, desired, sp);
  weave(e, dx, dz, sp * F.weave, 2.2, desired);
}

// --- runner
const _bridgeQ = { d: Infinity, u: 0 };
/** Horizontal distance from (x, z) to the bridge deck line (LAYOUT.bridge). */
function bridgeDist(x, z) {
  const B = LAYOUT.bridge;
  if (!B) { _bridgeQ.d = Infinity; return _bridgeQ; }
  const ax = B.axis[0], az = B.axis[1], h = B.length / 2;
  const u = clamp((x - B.x) * ax + (z - B.z) * az, -h, h);
  _bridgeQ.d = Math.hypot(x - (B.x + ax * u), z - (B.z + az * u)); _bridgeQ.u = u;
  return _bridgeQ;
}
/** Is (x, z), flying along yaw, a bridge slow spot? Crossing the deck line (over / under it), or at
 *  either end of the deck when it runs along the road over it (the abutments, not the whole span). */
function atBridge(x, z, yaw, range) {
  const B = LAYOUT.bridge;
  if (!B) return false;
  const q = bridgeDist(x, z);
  if (q.d >= range) return false;
  const along = Math.abs(Math.sin(yaw) * B.axis[0] + Math.cos(yaw) * B.axis[1]) > 0.7;
  return !along || Math.abs(Math.abs(q.u) - B.length / 2) < 1 || q.d > B.width;
}

/** Valley seeking: the heading (yaw) from (x, z) toward e.aim that keeps lowest, with a pull to the target. */
function planValley(e, ctx, x, z, prevYaw) {
  const P = e.def.plan;
  const ty = Math.atan2(e.aim.x - x, e.aim.z - z);
  const dist = Math.hypot(e.aim.x - x, e.aim.z - z);
  let best = ty, bestC = Infinity;
  for (let k = -P.fan; k <= P.fan; k++) {
    const yaw = ty + k * P.step, sx = Math.sin(yaw), sz = Math.cos(yaw);
    let hi = -Infinity;
    for (let j = 0; j < P.look.length; j++) {
      const L = Math.min(P.look[j], dist);
      const h = hAt(ctx, x + sx * L, z + sz * L);
      if (h > hi) hi = h;
    }
    const off = k * P.step;
    const c = hi * P.climb + P.offAxis * off * off + 8 * Math.abs(angleDelta(prevYaw, yaw));
    if (c < bestC) { bestC = c; best = yaw; }
  }
  return best;
}

/**
 * Runner: low (alt 6..10 m) fast run to its target along the low ground (or opts.route), slowing
 * for bends and the bridge; ducks sideways from a steep dive; terminal run straight in.
 */
function runnerBrain(e, ctx, desired) {
  const def = e.def, now = ctx.now, dt = ctx.dt, p = ctx.player;
  ensureTarget(e, ctx);
  const fast = playerRef().cruise + def.straightOver;
  if (e.runSpeed <= 0) e.runSpeed = Math.hypot(e.vel.x, e.vel.z) || fast * 0.7;
  const dx = e.aim.x - e.pos.x, dz = e.aim.z - e.pos.z, dh = Math.hypot(dx, dz);
  // terminal: straight in at full speed
  if (e.target && dh < def.terminalRange && losClear(e, ctx)) {
    if (e.state !== 'attack') ctx.manager.emit('enemy:telegraph', { id: e.id, type: 'runner-attack', enemy: e, target: e.target, time: dh / fast });
    e.state = 'attack'; e.runSpeed = Math.min(fast, e.runSpeed + def.accel * dt); e.speedCap = e.runSpeed;
    attack(e, desired, e.runSpeed);
    return;
  }
  const velYaw = Math.atan2(e.vel.x, e.vel.z);
  let yaw, bend = 0, aheadBend = 0, ax = 0, az = 0;
  const useRoute = e.route && !e.routeDone && !routeAdvance(e, 26);
  if (e.route && !useRoute) e.routeDone = true;
  e.noContain = !!useRoute;
  if (useRoute) {
    const c = routeCarrot(e, Math.max(20, Math.hypot(e.vel.x, e.vel.z) * 0.75));
    yaw = Math.atan2(c.x - e.pos.x, c.z - e.pos.z);
    const n0 = routeCarrot(e, 8), t0x = n0.tx, t0z = n0.tz;
    const n1 = routeCarrot(e, def.bendLook);
    bend = Math.acos(clamp(t0x * n1.tx + t0z * n1.tz, -1, 1));
    const look = fast * def.slowWarn;
    const n2 = routeCarrot(e, look), t2x = n2.tx, t2z = n2.tz; ax = n2.x; az = n2.z;
    const n3 = routeCarrot(e, look + def.bendLook);
    aheadBend = Math.acos(clamp(t2x * n3.tx + t2z * n3.tz, -1, 1));
  } else {
    if (now >= e.planAt) {
      e.planYaw = planValley(e, ctx, e.pos.x, e.pos.z, e.planAt > 0 ? e.planYaw : velYaw);
      e.planAt = now + def.plan.every;
      const look = fast * def.slowWarn;
      ax = e.pos.x + Math.sin(e.planYaw) * look; az = e.pos.z + Math.cos(e.planYaw) * look;
      e.planYaw2 = planValley(e, ctx, ax, az, e.planYaw);
      e.aheadX = ax; e.aheadZ = az;
    }
    yaw = e.planYaw; ax = e.aheadX; az = e.aheadZ;
    bend = Math.abs(angleDelta(velYaw, yaw));
    aheadBend = Math.abs(angleDelta(e.planYaw, e.planYaw2));
  }
  // speed: full on straights, cornerSpeed through hard bends, bridgeSpeed near the bridge
  // speed: full on straights; a slow section (cornerSpeed, bridgeSpeed) is announced slowWarn s ahead
  // and then honoured for cornerHold s whether or not the bend turns out as sharp (the telegraph is
  // reliable); a hard bend nobody saw coming slows it at once (telegraph time 0)
  const bq = bridgeDist(e.pos.x, e.pos.z);
  const kb = clamp((bend - def.bend[0]) / (def.bend[1] - def.bend[0]), 0, 1);
  if (kb >= 1 && now >= e.slowUntil && e.age > 1.5) {
    e.slowAt = now; e.slowUntil = now + def.cornerHold; e.slowWhy = 'corner';
    e.slowPos.set(e.pos.x, 0, e.pos.z);
    ctx.manager.emit('enemy:telegraph', { id: e.id, type: 'runner-slow', enemy: e, reason: 'corner', time: 0, pos: e.slowPos });
  }
  if (atBridge(e.pos.x, e.pos.z, yaw, def.bridgeRange) && now >= e.slowUntil) { e.slowAt = now; e.slowUntil = now + 0.3; e.slowWhy = 'bridge'; }
  if (now >= e.slowUntil && e.slowAt <= now && e.age > 1.5) {
    // look ahead for the next one
    const bAhead = atBridge(ax, az, yaw, def.bridgeRange);
    const why = bAhead ? 'bridge' : aheadBend > def.bend[0] + 0.25 ? 'corner' : null;
    if (why) {
      e.slowAt = now + def.slowWarn; e.slowUntil = e.slowAt + (why === 'bridge' ? def.bridgeHold : def.cornerHold); e.slowWhy = why;
      e.slowPos.set(ax, 0, az);
      ctx.manager.emit('enemy:telegraph', { id: e.id, type: 'runner-slow', enemy: e, reason: why, time: def.slowWarn, pos: e.slowPos });
    }
  }
  const slowing = now >= e.slowAt && now < e.slowUntil;
  const reason = slowing ? e.slowWhy : null;
  const goal = slowing ? (reason === 'bridge' ? def.bridgeSpeed : lerp(def.cornerSpeed, fast * 0.75, 1 - Math.max(kb, 0.6))) : lerp(fast, def.cornerSpeed, kb * 0.6);
  e.slowReason = reason;
  e.runSpeed = e.runSpeed > goal ? Math.max(goal, e.runSpeed - def.brake * dt) : Math.min(goal, e.runSpeed + def.accel * dt);
  e.speedCap = e.runSpeed;
  e.lonMax = Math.max(def.accel, def.brake);
  let sp = e.runSpeed;
  desired.x = Math.sin(yaw) * sp; desired.z = Math.cos(yaw) * sp;
  // duck: a player diving on it steeply from above gets a sideways hop (skill: more often)
  const D = def.duck;
  if (now < e.duckUntil) {
    e.state = 'duck';
    const hs = Math.hypot(e.vel.x, e.vel.z) || 1;
    desired.x += (-e.vel.z / hs) * D.speed * e.jinkSide; desired.z += (e.vel.x / hs) * D.speed * e.jinkSide;
  } else if (ctx.airborne && now >= e.duckCd) {
    _a.subVectors(e.pos, p.pos);
    const d = _a.length(), ps = p.vel.length();
    // steeply above it, and his line of flight (relative to it) passes within 8 m in the next 2.5 s
    _b.subVectors(p.vel, e.vel);
    const vr2 = _b.lengthSq(), tca = vr2 > 1 ? _a.dot(_b) / vr2 : -1;
    const mx = -_a.x + _b.x * tca, my = -_a.y + _b.y * tca, mz = -_a.z + _b.z * tca;
    if (d < D.range && d > 1 && ps > 15 && -_a.y / d > Math.sin(D.angle) && tca > 0 && tca < 2.5 && mx * mx + my * my + mz * mz < 64) {
      e.duckCd = now + D.cooldown;
      if (ctx.rng() < lerp(D.chance[0], D.chance[1], e.skill)) {
        e.duckUntil = now + D.time; e.jinkSide = -e.jinkSide;
        ctx.manager.emit('enemy:evade', { enemy: e, kind: 'duck' });
      }
    }
  }
  if (now >= e.duckUntil) e.state = reason ? 'slow' : 'run';
  // height: alt above the ground ahead; under the bridge deck when the trench allows, else over it
  let y = hugGround(e, ctx, e.pos.x + desired.x * 0.8, e.pos.z + desired.z * 0.8, 1.0) + e.altPref;
  if (bq.d < 30 && LAYOUT.bridge) {
    const B = LAYOUT.bridge, under = B.deckY - 2.4;
    y = hAt(ctx, e.pos.x, e.pos.z) + 5 < under - 3 ? Math.min(y, under - 3.5) : Math.max(y, B.deckY + 6);
  }
  holdAltitude(e, y, sp, desired, 1.6);
  e.latMax = def.turnAccel;
}

/** Brain name -> step function. longrange.js adds the long-range wave's brains. */
export const BRAINS = {
  scout: scoutBrain, kamikaze: kamikazeBrain, bomber: bomberBrain,
  splitter: splitterBrain, swarmlet: swarmletBrain, carrier: carrierBrain, attached: attachedBrain,
  jammer: jammerBrain, hunter: hunterBrain, courier: courierBrain, heavy: heavyBrain,
  decoy: decoyBrain, tether: tetherBrain, runner: runnerBrain,
};

/** State each brain starts in (longrange.js adds its own). */
export const INIT_STATE = {
  scout: 'approach', kamikaze: 'cruise', bomber: 'run', splitter: 'approach', swarmlet: 'flock', carrier: 'approach',
  attached: 'attached', jammer: 'transit', hunter: 'stalk', courier: 'run', heavy: 'approach',
  decoy: 'run', tether: 'linked', runner: 'run',
};

/** Initial per-type state, called by the manager on spawn. */
export function initBrain(e, ctx) {
  const def = e.def;
  e.altPref = lerp(def.alt[0], def.alt[1], ctx.rng());
  e.weavePhase = ctx.rng() * Math.PI * 2;
  e.wanderAngle = 0;
  e.timer = 0; e.evadeCd = 0.5 + ctx.rng(); e.losAt = 0; e.los = false;
  e.bombCd = 0; e.passDrops = 0; e.runTime = 0;
  e.kTimer = 2; e.pTimer = 5; e.hTimer = 4;
  e.standoffSet = false;
  e.orbitDir = ctx.rng() < 0.5 ? 1 : -1;
  // new brains
  e.jamPower = 0; e.stationSet = false; e.stationSite = null; e.relocateAt = 0;
  e.seenAt = -1e9; e.losPAt = 0; e.losP = false; e.attackT = 0; e.reattackAt = 0; e.commitHold = 0; e.lockedOn = false;
  e.checkAt = 0; e.homeDirX = 0; e.homeDirZ = 0; e.screenedAt = -9; e.retargets = e.retargets || 0;
  e.repos = 0; e.lockAt = -1e9; e.runInAt = -1; e.bayOpen = 0; e.strobe = 0; e.splitOpen = 0; e.minSpeed = 0; e.fresh = false; e.pW = 0; e.pPsi = null; e.evadeCd = 0; e.jinked = false; e.jinkCount = 0; e.popUntil = -1; e.popCd = 0; e.popMode = 0; e.popY = 0; e.passes = 0; e.deflectUntil = 0;
  e.jinkT = 0; e.jinkCd = 0; e.bendSlow = 0; e.jinkSide = ctx.rng() < 0.5 ? -1 : 1; e.routeProgress = 0;
  e.scatterCd = ctx.rng(); e.lowUntil = 0; e.planned = false; e.diveBearing = 0;
  e.attackEta = -1; e.runArmed = false; e.runPsi = 0; e.aimFrozen = false; e.chasedT = 0; e.tiredUntil = -1e9; e.tired = 0; e.punishUntil = -1; e.punishPast = false; e.punishFrom = -1; e.evadesPass = 0; e.outruns = 0; e.raidUntil = -1; e.raidHit = false;
  if (def.brain === 'hunter') e.runAim = new THREE.Vector3();
  // content round 2: tether link timers, runner planning / speed / duck
  e.scissorAt = -1; e.scissorUntil = -1; e.linkDist = 0; e.reelUntil = -1;
  e.runSpeed = 0; e.planAt = 0; e.planYaw = 0; e.planYaw2 = 0; e.aheadX = 0; e.aheadZ = 0; e.slowWarnAt = 0; e.slowAt = -1; e.slowUntil = -1; e.slowWhy = null; e.slowReason = null; e.duckUntil = -1; e.duckCd = 0;
  e.slowPos = def.brain === 'runner' ? new THREE.Vector3() : null;
  // content round 3 (longrange.js): time on station, sight, launches
  e.onStation = 0; e.spotting = false; e.launches = 0; e.launchAt = 0; e.seen = false; e.vertical = 0; e.glideFrom = 0; e.glideY = 0;
  e.initState = INIT_STATE[def.brain] || 'idle';
  e.state = e.initState;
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
