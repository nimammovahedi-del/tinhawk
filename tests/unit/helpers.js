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
