// Shared helpers for unit tests: a minimal headless `game` object (no scene, no renderer).
import * as THREE from 'three';
import { createEvents } from '../../src/core/events.js';
import { LAYOUT } from '../../src/world/layout.js';
import { heightAt } from '../../src/world/terrain.js';
import { createTargets, createPads } from '../../src/world/targets.js';

/** A stand-in for game.player with the documented fields. */
export function makeTestPlayer(pos = new THREE.Vector3(0, 80, 0)) {
  const flight = {
    pos: pos.clone(), vel: new THREE.Vector3(), quat: new THREE.Quaternion(), forward: new THREE.Vector3(0, 0, -1),
    yaw: 0, pitch: 0, roll: 0, speed: 0, throttle: 0, boosting: false, boostCharge: 1, groundHit: null,
    applyImpulse(dv) { this.vel.add(dv); },
  };
  const player = {
    flight, pos: flight.pos, vel: flight.vel, prevPos: flight.pos.clone(), radius: 0.9,
    state: 'flying', alive: true, hull: 100, maxHull: 100, battery: 1, signal: 1, boost: 1, boosting: false, speed: 0,
    log: [],
    damage(amount, cause) { this.hull = Math.max(0, this.hull - amount); this.log.push(['damage', amount, cause]); if (this.hull <= 0) this.destroy(cause); },
    destroy(cause) { if (!this.alive) return; this.alive = false; this.state = 'dead'; this.log.push(['destroy', cause]); },
    deploy() { this.alive = true; this.state = 'flying'; this.hull = this.maxHull; },
  };
  return player;
}

/** Minimal game: events, world data, time, a fake player. Add what your module needs on top. */
export function makeTestGame(overrides = {}) {
  const events = createEvents();
  const log = [];
  events.on('*', (name, payload) => log.push({ name, payload }));
  const game = {
    events, eventLog: log,
    time: { now: 0, dt: 1 / 60, real: 0, scale: 1 },
    state: 'playing',
    world: { heightAt, layout: LAYOUT, targets: createTargets(), pads: createPads() },
    player: makeTestPlayer(),
    systems: {},
    ...overrides,
  };
  return game;
}

/** Advance a set of updatables with a fixed step. */
export function run(game, seconds, updaters, dt = 1 / 60) {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) {
    game.time.dt = dt; game.time.now += dt;
    for (const u of updaters) u.update ? u.update(dt) : u(dt);
  }
}

// ---------------------------------------------------------------- added by the missions agent (additive)
import { createExtraTargets } from '../../src/world/targets.js';
import { surfaceAt, waterDepth, WATER_LEVEL } from '../../src/world/terrain.js';

/**
 * Give a test game the world API missions use: allPads, extraTargets, enableSite, setActivePads,
 * setConditions (recorded in world.conditionsLog), reset, surfaceAt. Returns the world.
 */
export function addWorldApi(game) {
  const w = game.world;
  const allPads = createPads(), base = w.targets.slice(), extra = createExtraTargets();
  Object.assign(w, {
    surfaceAt, waterDepth, waterLevel: WATER_LEVEL, allPads, baseTargets: base, extraTargets: extra, allTargets: [...base, ...extra],
    conditionsLog: [], actors: null, routes: null, landmarks: null,
  });
  w.pads = allPads.slice(0, 3);
  w.setActivePads = ids => { const l = ids && ids.length ? ids.map(id => allPads.find(p => p.id === id)).filter(Boolean).slice(0, 3) : allPads.slice(0, 3); w.pads.length = 0; w.pads.push(...l); return w.pads; };
  w.enableSite = (id, on = true) => { for (const t of extra) { if (t.site !== id) continue; const i = w.targets.indexOf(t); if (on && i < 0) w.targets.push(t); else if (!on && i >= 0) w.targets.splice(i, 1); } };
  w.setConditions = (id, s) => w.conditionsLog.push([id, s]);
  w.reset = () => { for (const t of w.allTargets) { t.hp = t.maxHp; t.alive = true; } w.targets.length = 0; w.targets.push(...base); w.setActivePads(null); };
  return w;
}

/** A fake enemy manager: spawn/kill/list/aliveCount, emits enemy:spawn and enemy:killed like the real one. */
export function makeFakeEnemies(game) {
  const list = [];
  let id = 0;
  const en = {
    list, spawned: [],
    get aliveCount() { return list.length; },
    spawn(type, pos, opts = {}) {
      const e = { id: ++id, type, def: { score: 100, label: type.toUpperCase(), name: type }, pos: pos.clone(), vel: new THREE.Vector3(), prevPos: pos.clone(), alive: true, opts, tag: opts.tag ?? null, isBoss: type === 'carrier' };
      list.push(e); en.spawned.push(e);
      game.events.emit('enemy:spawn', { enemy: e });
      return e;
    },
    kill(e, cause = 'ram') {
      if (!e.alive) return;
      e.alive = false;
      const i = list.indexOf(e); if (i >= 0) list.splice(i, 1);
      if (cause !== 'despawn') game.events.emit('enemy:killed', { enemy: e, cause, pos: e.pos, byPlayer: cause === 'ram' });
    },
    clear() { for (const e of [...list]) en.kill(e, 'despawn'); },
  };
  return en;
}

// ---------------------------------------------------------------- the real world's mission layer (missions agent)
import { createPlan } from '../../src/world/plan.js';
import { createActors } from '../../src/world/actors.js';
import { createObstacles } from '../../src/world/obstacles.js';
let _plan = null;
/** addWorldApi + the real plan, actors (data actors, mesh null), routes, landmarks and obstacles. The plan is built once and shared. */
export function addRealWorld(game) {
  const w = addWorldApi(game);
  if (!_plan) _plan = createPlan(w.allTargets, w.allPads);
  w.plan = _plan;
  w.actors = createActors(game, null, null, _plan);
  w.obstacles = createObstacles(game, _plan);
  w.weather = w.weather || { wind: 6, dir: 0 };
  w.setWindDir = (a) => { w.weather.dir = a; w.windLog = (w.windLog || []).concat(a); };
  w.map = mapInfo(w);
  return w;
}
// the active map as world.js publishes it (TINHAWK_MAP=coast picks the coast in Node; missions agent, additive)
import { LAYOUT as _LAYOUT, MAP as _MAP } from '../../src/world/layout.js';
import { heightAt as _heightAt } from '../../src/world/terrain.js';
function mapInfo(w) {
  return {
    id: _MAP.id, name: _MAP.name, description: _MAP.description, conditions: _MAP.sky?.conditions || 'day', roles: _MAP.roles || {},
    sites: Object.values(_LAYOUT.sites).map(s => ({ id: s.id, name: s.name, role: _MAP.roles?.[s.id] || s.id, extra: !!s.extra, radius: s.radius, pos: new THREE.Vector3(s.x, _heightAt(s.x, s.z), s.z) })),
    pads: w.allPads.map(p => ({ id: p.id, name: p.name, label: p.label, forward: p.forward, pos: p.pos, yaw: p.yaw })),
    get routes() { return w.routes || {}; },
    get routeNames() { return Object.keys(w.routes || {}); },
    routeInfo: _MAP.routes || {},
    get landmarks() { return w.landmarks || {}; },
  };
}
