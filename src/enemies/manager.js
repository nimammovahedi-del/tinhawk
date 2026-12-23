// EnemyManager: owns the enemy list and bombs, runs the AI, integrates motion, syncs meshes.
// See docs/ARCHITECTURE.md "Enemies and combat". Runs headless (no scene) in node tests.
import * as THREE from 'three';
import { registerTuning } from '../config.js';
import { mulberry32 } from '../core/math.js';
import { heightAt as terrainHeight, WATER_LEVEL } from '../world/terrain.js';
import { LAYOUT } from '../world/layout.js';
import { sphereVsTarget } from '../combat/collision.js';
import { ENEMY_TYPES } from './types.js';
import {
  BRAINS, SpatialGrid, initBrain, orient, separation, contain, avoidTerrain, steer, pickTarget,
  routeTransit, isAirborne, createSquad, squadLeader, jamLevelAt, breakOff, loiterIfIdle,
} from './ai.js';
import './longrange.js';      // adds the long-range wave's brains

export const ENEMY_TUNING = registerTuning('enemies', {
  speedScale: 1,        // multiplies every enemy speed cap
  accelScale: 1,        // multiplies every enemy accel / turn limit
  response: 2.5,        // 1/s: how hard enemies chase their desired velocity
  separationWeight: 14, // m/s of push at full overlap
  climbAccel: 40,       // max priority climb accel for terrain avoidance (m/s^2)
  floorClamp: 1,        // 1 = hard safety floor under enemies that are not diving
  gravity: 9.81,        // bombs
  bombSlack: 6,         // m of extra radius when deciding to drop on a target
  maxAlive: 90,         // carrier launches stop at this many enemies
  damageScale: 1,       // multiplies impact / bomb damage dealt to targets
  // The player's performance MEASURED from the real angle-mode flight model (src/player/flight.js)
  // by tests/unit/enemies.test.js measurePlayer() (it fails if these drift more than 4%; 2026-12-11:
  // cruise 37.6, boost 54.8, sustained 180-degree turn 35.3 m/s^2). Enemy speeds are offsets from these.
  playerCruise: 37.7,   // level full-throttle top speed (m/s)
  playerBoost: 54.7,    // boost top speed
  playerLatAccel: 35.5, // sustained sideways accel in a full-rate turn at cruise (m/s^2): hunter turn limits
}, {
  speedScale: { min: 0.3, max: 2, step: 0.05 },
  accelScale: { min: 0.3, max: 3, step: 0.05 },
  response: { min: 0.5, max: 8, step: 0.1 },
  separationWeight: { min: 0, max: 40, step: 1 },
  climbAccel: { min: 5, max: 80, step: 1 },
  floorClamp: { min: 0, max: 1, step: 1 },
  gravity: { min: 2, max: 20, step: 0.1 },
  bombSlack: { min: 0, max: 20, step: 0.5 },
  maxAlive: { min: 10, max: 200, step: 1 },
  damageScale: { min: 0, max: 3, step: 0.05 },
  playerCruise: { min: 10, max: 100, step: 0.5 }, playerBoost: { min: 10, max: 150, step: 0.5 },
  playerLatAccel: { min: 10, max: 100, step: 1 },
});

const _desired = new THREE.Vector3(), _acc = new THREE.Vector3(), _v = new THREE.Vector3(), _q = new THREE.Quaternion();
const _lp = new THREE.Vector3(), _lv = new THREE.Vector3(), _lo = new THREE.Vector3();   // spawn scratch (never shared with the step loop)

/**
 * @param {object} game
 * @param {object} [opts] { seed, models: { createEnemyMesh, createBombMesh } (override for sandboxes) }
 */
export function createEnemyManager(game, opts = {}) {
  const T = ENEMY_TUNING;
  const list = [];
  const bombs = [];
  const blasts = [];              // warheads set off by the pilot, waiting to take their neighbours: { t, pos, W, links, down }
  const grid = new SpatialGrid(24, 2048, 512);
  let rng = mulberry32(opts.seed ?? 1337);
  let nextId = 1;
  let updating = false, dirty = false;
  let models = opts.models || null, modelsLoading = false;
  const meshPool = new Map();     // typeId -> Object3D[]
  const stats = { floorClamps: 0, steps: 0, spawned: 0, killed: 0, bombsDropped: 0, minClearance: Infinity };

  const squads = new Map();       // squad id -> { id, members, leader, ... } (see ai.js createSquad)
  const ctx = { game, manager: null, T, rng: () => rng(), dt: 0, now: 0, grid, player: null, airborne: false };
  // the surface under enemies and bombs: ground, or water over the river and the lake
  const hAt = (x, z) => {
    const w = game.world;
    if (w?.surfaceAt) return w.surfaceAt(x, z);
    const h = (w?.heightAt || terrainHeight)(x, z);
    return h > WATER_LEVEL ? h : WATER_LEVEL;
  };

  function emit(name, payload) { game.events?.emit(name, payload); }

  // ------------------------------------------------------------------ meshes
  function ensureModels() {
    if (models || modelsLoading || !game.scene) return;
    modelsLoading = true;
    import('./models.js').then(m => { models = m; }).catch(err => {
      console.warn('[enemies] models.js not available, enemies have no meshes', err?.message);
    });
  }
  function takeMesh(kind, factory) {
    const pool = meshPool.get(kind);
    if (pool && pool.length) { const m = pool.pop(); m.visible = true; m.userData.reset?.(); return m; }
    return factory();
  }
  function releaseMesh(kind, mesh) {
    if (!mesh) return;
    mesh.parent?.remove(mesh);
    if (!meshPool.has(kind)) meshPool.set(kind, []);
    meshPool.get(kind).push(mesh);
  }
  function attachMesh(e) {
    if (e.mesh || !game.scene || !models?.createEnemyMesh) return;
    e.mesh = takeMesh(e.type, () => models.createEnemyMesh(e.type));
    if (!e.mesh) return;
    game.scene.add(e.mesh);
    e.mesh.position.copy(e.pos); e.mesh.quaternion.copy(e.quat);
  }
  function attachBombMesh(b) {
    if (b.mesh || !game.scene || !models?.createBombMesh) return;
    b.mesh = takeMesh('__bomb', () => models.createBombMesh());
    if (b.mesh) { game.scene.add(b.mesh); b.mesh.position.copy(b.pos); }
  }

  // ------------------------------------------------------------------ spawn / kill
  /**
   * opts: { target?, route?: Vector3[] (XZ path; y ignored), skill?: 0..1 (default 0.5), squad?: id,
   *         tag?: any (copied to enemy.tag for mission scripts), vel?, parent?, site? (bias),
   *         anchor?: {x, z} (jammers: stations stay within def.anchorRange of it; default the relay) }
   */
  function spawn(typeId, pos, o = {}) {
    const def = ENEMY_TYPES[typeId];
    if (!def) throw new Error(`unknown enemy type "${typeId}"`);
    const e = {
      id: nextId++, type: typeId, def,
      pos: new THREE.Vector3().copy(pos), vel: new THREE.Vector3(), prevPos: new THREE.Vector3().copy(pos),
      acc: new THREE.Vector3(), quat: new THREE.Quaternion(), aim: new THREE.Vector3(), jinkDir: new THREE.Vector3(),
      home: new THREE.Vector3(),
      radius: def.radius, hp: def.hp, maxHp: def.hp, alive: true, age: 0,
      target: o.target || null, state: 'idle', isBoss: !!def.isBoss, mesh: null,
      parent: o.parent || null, children: null, podIndex: -1, podsAlive: 0,
      // tether pair (content round 2): partner, link state; linkMesh only on the lead
      partner: null, tetherLead: false, linked: false, linkDownUntil: 0, linkWarned: false, frantic: false, linkMesh: null, linkSpan: 0,
      siteBias: o.site || null, yaw: 0, pitch: 0, roll: 0,
      noTerrain: false, terminal: false, vyMin: -Infinity,
      lonMax: def.accel, latMax: def.turnAccel, speedCap: def.speed,
      hitFlash: 0, shieldFlash: 0, noHitUntil: 0, lastHitAt: -1, retargets: 0, lastDeflectAt: -1e9, deflectCount: 0, attackEta: -1, punishUntil: -1, evadesPass: 0, raidUntil: -1, outruns: 0,
      // campaign update
      skill: Math.min(1, Math.max(0, o.skill ?? 0.5)), tag: o.tag ?? null, squad: null, slot: 0,
      anchor: o.anchor ? { x: o.anchor.x, z: o.anchor.z } : null, shadow: false,
      pinned: !!o.target, phase: null, phaseIndex: -1,
      route: o.route && o.route.length >= 2 ? o.route.map(p => new THREE.Vector3(p.x, p.y || 0, p.z)) : null,
      routeI: 1, routeDone: false,
      crashable: false, clearNow: 0, lookNow: 0, climbMax: 0, noContain: false, inFormation: false,
    };
    ctx.dt = 0; ctx.now = game.time?.now ?? 0;
    ctx.player = game.player || null; ctx.airborne = isAirborne(ctx.player);
    initBrain(e, ctx);
    if (o.squad != null) joinSquad(e, o.squad);
    if (!e.target && !def.attached && def.brain !== 'carrier') e.target = pickTarget(e, ctx, { site: e.siteBias });
    if (o.vel) e.vel.copy(o.vel);
    else if (!def.attached) {
      // start moving toward the route / target (or the valley centre) at a fraction of cruise speed
      const r1 = e.route ? e.route[1] : null;
      const tx = r1 ? r1.x : e.target ? e.target.pos.x : 0, tz = r1 ? r1.z : e.target ? e.target.pos.z : 0;
      const dx = tx - pos.x, dz = tz - pos.z, l = Math.hypot(dx, dz) || 1;
      e.vel.set((dx / l) * def.speed * 0.7, 0, (dz / l) * def.speed * 0.7);
    }
    e.yaw = Math.atan2(e.vel.x, e.vel.z);
    orient(e, 1);
    list.push(e);
    stats.spawned++;
    attachMesh(e);
    emit('enemy:spawn', { enemy: e });

    if (def.podOffsets && def.pod) {
      e.children = [];
      for (let i = 0; i < def.podOffsets.length; i++) {
        const pod = spawn(def.pod, e.pos, { parent: e, vel: e.vel });
        pod.podIndex = i;
        pod.target = e.target;
        placePod(pod);
        pod.prevPos.copy(pod.pos);
        e.children.push(pod);
      }
      e.podsAlive = def.podOffsets.length;
    }
    // tether pair: the first spawn is the lead and makes its wing beside it (opts.span overrides)
    if (def.link && !o.partner) {
      const span = o.span ?? def.link.span;
      const hv = Math.hypot(e.vel.x, e.vel.z) || 1;
      const px = e.pos.x - (e.vel.z / hv) * span, pz = e.pos.z + (e.vel.x / hv) * span;   // to its left
      const w = spawn(typeId, _lp.set(px, e.pos.y, pz), { ...o, partner: e, vel: e.vel, target: e.target, squad: o.squad });
      linkPair(e, w, span);
    }
    // mesh now, not at the next update: enemies spawned while paused (or by tools) are drawn at once
    ensureModels(); attachMesh(e); e.mesh?.userData.tick?.(0, e);
    return e;
  }

  function linkPair(a, b, span) {
    a.partner = b; b.partner = a;
    a.tetherLead = true; b.tetherLead = false;
    a.linked = b.linked = true;
    a.linkSpan = b.linkSpan = span;
    b.orbitDir = -a.orbitDir;
    emit('tether:link', { enemy: a, partner: b, linked: true, initial: true });
  }

  /** True while a ram on e only bounces: carrier core with pods alive, tether drone with its link up. */
  function isShielded(e) {
    return !!((e.def.immuneWhilePods && e.podsAlive > 0) || (e.def.link && e.linked));
  }

  function placePod(pod) {
    const c = pod.parent, off = c.def.podOffsets[pod.podIndex];
    pod.pos.set(off[0], off[1], off[2]).applyQuaternion(c.quat).add(c.pos);
    pod.vel.copy(c.vel);
    pod.quat.copy(c.quat);
  }

  /** Spawn children from a carrier (kamikaze / swarmlet pack). */
  function launchFrom(carrier, typeId, count) {
    for (let i = 0; i < count; i++) {
      if (list.length >= T.maxAlive) return;
      const a = (i / count) * Math.PI * 2 + rng();
      _lo.set(Math.cos(a) * 6, -12, Math.sin(a) * 6).applyQuaternion(carrier.quat);
      const p = _lp.copy(carrier.pos).add(_lo);
      const vel = _lv.copy(carrier.vel).addScaledVector(_lo, 1.2);
      vel.y = -4;
      const child = spawn(typeId, p, { vel, parent: carrier, site: 'plant' });
      child.noHitUntil = (game.time?.now ?? 0) + 0.3;
    }
  }

  function split(e) {
    const def = e.def, n = def.splitCount, children = [];
    const a0 = rng() * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      const a = a0 + (i / n) * Math.PI * 2;
      const dx = Math.cos(a), dz = Math.sin(a);
      const p = _lp.set(e.pos.x + dx * (e.radius + 1.5), e.pos.y + 0.5, e.pos.z + dz * (e.radius + 1.5));
      const vel = _lv.set(dx * def.splitSpeed, 3 + rng() * 3, dz * def.splitSpeed).addScaledVector(e.vel, 0.5);
      const c = spawn(def.child, p, { vel, parent: null, site: e.target?.site || e.siteBias, target: e.target && e.target.alive ? e.target : null });
      c.noHitUntil = (game.time?.now ?? 0) + 0.15;
      children.push(c);
    }
    emit('enemy:split', { enemy: e, children });
    return children;
  }

  function joinSquad(e, id) {
    const key = typeof id === 'object' ? (id.id ?? id) : id;
    let s = squads.get(key);
    if (!s) { s = createSquad(key); squads.set(key, s); }
    e.squad = s; e.slot = s.count++;
    s.members.push(e);
    s.leader = null; squadLeader(s);
    return s;
  }

  function kill(e, cause = 'ram', info = null) {
    if (!e || !e.alive) return;
    e.alive = false;
    if (e.lockedOn) { e.lockedOn = false; emit('enemy:lockoff', { enemy: e, reason: 'killed' }); }
    e.hp = Math.min(e.hp, 0);
    stats.killed++;
    releaseMesh(e.type, e.mesh); e.mesh = null;
    if (!updating) removeFromList(e); else dirty = true;
    if (cause === 'despawn') { killPods(e); unpair(e, cause); return; }
    const byPlayer = cause === 'ram' || !!info?.byPlayer;
    emit('enemy:killed', { enemy: e, cause, pos: e.pos, byPlayer });
    if (e.parent && e.def.attached) {
      const c = e.parent;
      c.podsAlive = Math.max(0, c.podsAlive - 1);
      if (c.podsAlive === 0 && c.alive) emit('boss:exposed', { enemy: c });
    }
    if (e.def.warhead && byPlayer) blasts.push(newBlast(e, info));
    if (e.def.splitCount && cause === 'split') split(e);    // only its own trigger splits it: a ram kill spawns nothing
    killPods(e);
    unpair(e, cause);
  }
  /** A tether drone is gone: drop the link mesh; the survivor goes frantic (not on a silent despawn). */
  function unpair(e, cause) {
    if (!e.def.link) return;
    if (e.linkMesh) { releaseMesh('__link', e.linkMesh); e.linkMesh = null; }
    const o = e.partner;
    e.partner = null; e.linked = false;
    if (!o) return;
    o.partner = null; o.linked = false; o.tetherLead = false;
    if (o.linkMesh) { releaseMesh('__link', o.linkMesh); o.linkMesh = null; }
    if (o.alive && cause !== 'despawn') {
      o.frantic = true; o.state = 'frantic';
      emit('tether:frantic', { enemy: o, lost: e, cause });
    }
  }
  function killPods(e) {
    if (!e.children) return;
    for (const c of e.children) if (c.alive) kill(c, 'despawn');
  }
  function removeFromList(e) {
    const i = list.indexOf(e);
    if (i >= 0) list.splice(i, 1);
    if (e.squad) pruneSquads();
  }
  function compact() {
    let j = 0;
    for (let i = 0; i < list.length; i++) if (list[i].alive) list[j++] = list[i];
    list.length = j;
    dirty = false;
    pruneSquads();
  }
  function pruneSquads() {
    for (const [k, s] of squads) {
      let n = 0;
      for (let i = 0; i < s.members.length; i++) if (s.members[i].alive) s.members[n++] = s.members[i];
      s.members.length = n;
      if (!n) squads.delete(k);
    }
  }

  function damage(e, amount, cause = 'ram', info = null) {
    if (!e || !e.alive || amount <= 0) return false;
    if (isShielded(e)) {
      e.shieldFlash = 1;
      emit('enemy:immune', { enemy: e, cause, reason: e.def.link ? 'link' : 'pods' });
      return false;
    }
    e.hp -= amount;
    e.hitFlash = 1;
    e.lastHitAt = game.time?.now ?? 0;
    if (e.hp <= 0) { kill(e, cause, info); return true; }
    emit('enemy:damaged', { enemy: e, amount, cause, hp: e.hp });
    return false;
  }

  // ------------------------------------------------------------------ warheads (delta)
  function newBlast(e, info) {
    const W = e.def.warhead, from = info?.blast;
    return { t: W.delay, pos: e.pos.clone(), W, links: from ? from.links - 1 : W.links, chain: from ? from.chain : { down: 0 } };
  }
  /** A warhead the pilot set off damages every enemy close to it; a warhead it sets off goes on the same way. */
  function updateBlasts(dt) {
    const n0 = blasts.length;
    if (!n0) return;
    for (let i = 0; i < n0; i++) {
      const b = blasts[i];
      if ((b.t -= dt) > 0) continue;
      b.done = true;
      if (b.links <= 0) continue;
      const n = list.length;
      for (let k = 0; k < n; k++) {
        const o = list[k];
        if (!o.alive || o.isBoss || o.def.attached || o.pos.distanceToSquared(b.pos) > b.W.radius * b.W.radius || isShielded(o)) continue;
        if (damage(o, b.W.damage, 'blast', { byPlayer: true, blast: b })) {
          b.chain.down++;
          emit('warhead:chain', { enemy: o, pos: o.pos, from: b.pos, down: b.chain.down });
        }
      }
    }
    for (let i = blasts.length - 1; i >= 0; i--) if (blasts[i].done) blasts.splice(i, 1);
  }

  // ------------------------------------------------------------------ bombs
  function dropBomb(e) {
    const B = e.def.bomb;
    const b = {
      pos: new THREE.Vector3(e.pos.x, e.pos.y - e.radius - 0.8, e.pos.z), vel: e.vel.clone(),
      radius: B.radius, alive: true, mesh: null, owner: e, damage: B.damage, splash: B.splash, age: 0,
    };
    bombs.push(b);
    stats.bombsDropped++;
    attachBombMesh(b);
    emit('bomb:drop', { pos: b.pos, enemy: e });
    return b;
  }
  function explode(b) {
    b.alive = false;
    releaseMesh('__bomb', b.mesh); b.mesh = null;
    emit('bomb:explode', { pos: b.pos, radius: b.splash, enemy: b.owner });
    game.systems?.defense?.damageArea?.(b.pos, b.splash, b.damage * T.damageScale, b.owner);
  }
  function updateBombs(dt) {
    const targets = game.world?.targets;
    for (const b of bombs) {
      if (!b.alive) continue;
      b.age += dt;
      b.vel.y -= T.gravity * dt;
      b.pos.addScaledVector(b.vel, dt);
      const g = hAt(b.pos.x, b.pos.z);
      if (b.pos.y <= g + b.radius * 0.5) { b.pos.y = g + 0.2; explode(b); continue; }
      if (targets) {
        for (let i = 0; i < targets.length; i++) {
          const t = targets[i];
          if (t.alive && sphereVsTarget(b.pos, b.radius, t)) { explode(b); break; }
        }
        if (!b.alive) continue;
      }
      if (b.age > 30) { b.alive = false; releaseMesh('__bomb', b.mesh); b.mesh = null; }
    }
    let j = 0;
    for (let i = 0; i < bombs.length; i++) if (bombs[i].alive) bombs[j++] = bombs[i];
    bombs.length = j;
  }

  // ------------------------------------------------------------------ update
  function update(dt) {
    if (!(dt > 0)) return;
    ensureModels();
    ctx.dt = dt; ctx.now = game.time?.now ?? 0;
    ctx.player = game.player || null; ctx.airborne = isAirborne(ctx.player);
    updating = true;
    grid.rebuild(list);
    const speedScale = T.speedScale;

    // carriers first so their pods follow in the same step
    for (let pass = 0; pass < 2; pass++) {
      const n = list.length;      // children spawned this step are not stepped until next frame
      for (let i = 0; i < n; i++) {
        const e = list[i];
        if (!e.alive || (pass === 0) !== (e.def.brain === 'carrier')) continue;
        stepEnemy(e, dt, speedScale);
      }
    }
    // attached pods
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.alive && e.def.attached && e.parent) {
        if (!e.parent.alive) { kill(e, 'despawn'); continue; }
        placePod(e);
        e.acc.copy(e.parent.acc);
      }
    }
    updateBombs(dt);
    updateBlasts(dt);
    updating = false;
    if (dirty) compact();
    syncMeshes(dt);
  }

  function stepEnemy(e, dt, speedScale) {
    const def = e.def;
    e.prevPos.copy(e.pos);
    e.age += dt;
    if (e.hitFlash > 0) e.hitFlash = Math.max(0, e.hitFlash - dt * 4);
    if (e.shieldFlash > 0) e.shieldFlash = Math.max(0, e.shieldFlash - dt * 4);
    if (def.attached) return;
    _desired.set(0, 0, 0);
    e.noTerrain = false; e.terminal = false; e.vyMin = -Infinity;
    e.lonMax = def.accel; e.latMax = def.turnAccel; e.speedCap = def.speed;
    e.crashable = false; e.clearNow = 0; e.lookNow = 0; e.climbMax = 0; e.minSpeed = 0; e.noContain = false; e.inFormation = false;
    if (!(e.route && !e.routeDone && !def.ownRoute && routeTransit(e, ctx, _desired))) BRAINS[def.brain](e, ctx, _desired);
    if (!e.alive) return;
    loiterIfIdle(e, ctx, _desired);
    if (!e.noTerrain) {
      if (def.separation > 0) separation(e, ctx, def.separation, T.separationWeight, _desired);
      if (!e.noContain) contain(e, ctx, _desired, def.speed);
      if (!e.terminal) avoidTerrain(e, ctx, _desired, e.clearNow || def.clearance, e.lookNow || Math.max(def.lookMin, Math.hypot(e.vel.x, e.vel.z) * def.lookTime));
    }
    steer(e, ctx, _desired, _acc);
    e.vel.addScaledVector(_acc, dt);
    const cap = e.speedCap * speedScale, s = e.vel.length();
    if (s > cap) e.vel.multiplyScalar(cap / s);
    e.pos.addScaledVector(e.vel, dt);
    e.acc.copy(_acc);

    stats.steps++;
    const g = hAt(e.pos.x, e.pos.z);
    const clr = e.pos.y - g;
    if (!e.noTerrain && !e.terminal && !e.crashable && clr < stats.minClearance) stats.minClearance = clr;
    if (T.floorClamp && !e.noTerrain && !e.crashable) {
      const floor = g + (e.terminal ? e.radius * 0.6 : Math.max(e.radius, 2));
      if (e.pos.y < floor) {
        e.pos.y = floor;
        if (e.vel.y < 0) e.vel.y = 0;
        if (!e.terminal) stats.floorClamps++;
      }
    }
    // far outside the world: give up
    if (Math.abs(e.pos.x) > LAYOUT.worldHalf - 20 || Math.abs(e.pos.z) > LAYOUT.worldHalf - 20) { kill(e, 'despawn'); return; }
    orient(e, dt);
  }

  function syncMeshes(dt) {
    if (!game.scene) return;
    models?.setEnemyNight?.(game.world?.sky?.mood?.night ?? 0);
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (!e.mesh) attachMesh(e);
      const m = e.mesh;
      if (!m) continue;
      m.position.copy(e.pos);
      m.quaternion.copy(e.quat);
      m.userData.tick?.(dt, e);
      // tether link beam: one mesh per pair, owned by the lead
      if (e.tetherLead && e.partner && models?.createTetherLink) {
        if (!e.linkMesh) { e.linkMesh = takeMesh('__link', () => models.createTetherLink()); if (e.linkMesh) game.scene.add(e.linkMesh); }
        e.linkMesh?.userData.tick?.(dt, e, e.partner, ctx.now);
      }
    }
    for (const b of bombs) {
      if (!b.mesh) attachBombMesh(b);
      if (!b.mesh) continue;
      b.mesh.position.copy(b.pos);
      _v.copy(b.vel).normalize();
      _q.setFromUnitVectors(_UPZ, _v);
      b.mesh.quaternion.copy(_q);
      b.mesh.userData.tick?.(dt, b);
    }
  }

  function clear() {
    updating = true;
    for (const e of list) {
      e.alive = false;
      releaseMesh(e.type, e.mesh); e.mesh = null;
      if (e.linkMesh) { releaseMesh('__link', e.linkMesh); e.linkMesh = null; }
    }
    list.length = 0;
    for (const b of bombs) { b.alive = false; releaseMesh('__bomb', b.mesh); b.mesh = null; }
    bombs.length = 0; blasts.length = 0;
    squads.clear();
    updating = false; dirty = false;
  }

  const manager = {
    list, bombs, stats,
    get aliveCount() { return list.length; },
    /** The alive carrier (boss) or null. */
    get boss() { for (const e of list) if (e.isBoss) return e; return null; },
    spawn, update, damage, kill, clear, dropBomb, launchFrom, emit, isShielded,
    /** Squads by id: { id, members, leader, ... }. */
    squads,
    squad(id) { return squads.get(id) || null; },
    /** Link jamming 0..1 at pos from all jammers (see ai.js jamLevelAt). */
    jamAt(pos) { return jamLevelAt(list, pos); },
    /** The hunter currently on a ram run at the player (lock-on), or null. */
    get lockedOn() { for (const e of list) if (e.lockedOn) return e; return null; },
    /** Damage multiplier on a site from the spotters circling it (1 = none; they do not add up). */
    spottedAt(site) { let k = 1; for (const e of list) if (e.spotting && e.alive && e.target?.site === site) k = Math.max(k, e.def.spot.damage); return k; },
    /** Alive enemies with this tag (mission scripts). */
    countTag(tag) { let n = 0; for (const e of list) if (e.alive && e.tag === tag) n++; return n; },
    /** Make a hunter end its run (combat calls this after it hits the player). */
    breakOff(e, reason) { if (e && e.alive && e.def.brain === 'hunter') breakOff(e, ctx, reason); },
    setSeed(seed) { rng = mulberry32(seed); },
    rng: () => rng(),
    /** Ring spawn helper for waves: angle (rad, 0 = +X, PI/2 = +Z), altitude above ground. */
    spawnOnRing(typeId, angle, o = {}) {
      const R = o.radius ?? LAYOUT.spawnRadius;
      const x = Math.cos(angle) * R, z = Math.sin(angle) * R;
      const [a0, a1] = LAYOUT.spawnAltitude;
      const y = Math.max(hAt(x, z) + 40, o.altitude ?? (a0 + (a1 - a0) * rng()));
      return spawn(typeId, _spawnPos.set(x, y, z), o);
    },
  };
  ctx.manager = manager;
  return manager;
}

const _spawnPos = new THREE.Vector3();
const _UPZ = new THREE.Vector3(0, 0, 1);
