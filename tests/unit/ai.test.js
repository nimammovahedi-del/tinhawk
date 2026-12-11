import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame, run } from './helpers.js';
import { createEnemyManager } from '../../src/enemies/manager.js';
import { createCombat } from '../../src/combat/combat.js';
import { SpatialGrid, steer, avoidTerrain, pickTarget, seek, arrive, pursue, evade } from '../../src/enemies/ai.js';
import { ENEMY_TYPES } from '../../src/enemies/types.js';
import { heightAt } from '../../src/world/terrain.js';
import { LAYOUT } from '../../src/world/layout.js';
import { mulberry32 } from '../../src/core/math.js';

const DT = 1 / 30;

/** Headless world: manager + combat + a fake defense that records hits. Player parked out of the way. */
function makeSim(seed = 3) {
  const game = makeTestGame();
  game.player.alive = false; game.player.state = 'dead';
  const hits = [];
  game.systems.defense = {
    damageTarget(t, amount, pos, source) { hits.push({ kind: 'target', target: t, amount, type: source?.type }); t.hp -= amount; if (t.hp <= 0) t.alive = false; return !t.alive; },
    damageArea(pos, radius, amount, source) { hits.push({ kind: 'area', pos: pos.clone(), radius, amount, type: source?.type }); },
  };
  game.enemies = createEnemyManager(game, { seed });
  game.combat = createCombat(game);
  const step = (seconds, until) => {
    const n = Math.round(seconds / DT);
    for (let i = 0; i < n; i++) {
      game.time.now += DT; game.time.dt = DT;
      game.enemies.update(DT); game.combat.update(DT);
      if (until && until()) return true;
    }
    return false;
  };
  return { game, hits, step, E: game.enemies };
}
const events = (game, name) => game.eventLog.filter(e => e.name === name).map(e => e.payload);

test('SpatialGrid query matches brute force', () => {
  const rng = mulberry32(5);
  const list = [];
  for (let i = 0; i < 300; i++) list.push({ alive: true, pos: new THREE.Vector3((rng() - 0.5) * 600, 0, (rng() - 0.5) * 600) });
  const g = new SpatialGrid(24, 256, 16);   // small bucket table + capacity growth on purpose
  g.rebuild(list);
  for (let k = 0; k < 50; k++) {
    const x = (rng() - 0.5) * 600, z = (rng() - 0.5) * 600, r = 5 + rng() * 40;
    const out = [];
    g.query(x, z, r, out);
    const got = new Set(out.filter(e => Math.hypot(e.pos.x - x, e.pos.z - z) <= r));
    const want = list.filter(e => Math.hypot(e.pos.x - x, e.pos.z - z) <= r);
    assert.equal(got.size, want.length);
    for (const e of want) assert.ok(got.has(e));
    assert.equal(new Set(out).size, out.length, 'no duplicates');
  }
});

test('seek / arrive / pursue / evade directions', () => {
  const e = { pos: new THREE.Vector3(0, 0, 0) };
  const out = new THREE.Vector3();
  seek(e, new THREE.Vector3(10, 0, 0), 5, out);
  assert.deepEqual(out.toArray(), [5, 0, 0]);
  arrive(e, new THREE.Vector3(10, 0, 0), 20, 40, out);
  assert.ok(Math.abs(out.x - 5) < 1e-9);
  pursue(e, new THREE.Vector3(10, 0, 0), new THREE.Vector3(0, 0, 10), 10, out);
  assert.ok(out.z > 0 && out.x > 0);
  evade(e, new THREE.Vector3(10, 0, 0), new THREE.Vector3(0, 0, 0), 10, out);
  assert.ok(out.x < 0);
});

test('steer limits sideways acceleration but not the terrain climb', () => {
  const e = { vel: new THREE.Vector3(0, 0, 30), lonMax: 10, latMax: 5, noTerrain: false, vyMin: -Infinity };
  const ctx = { T: { response: 3, accelScale: 1, climbAccel: 40 } };
  const acc = new THREE.Vector3();
  steer(e, ctx, new THREE.Vector3(30, 0, 0), acc);
  assert.ok(Math.hypot(acc.x, acc.y) <= 5 + 1e-9);
  assert.ok(Math.abs(acc.z) <= 10 + 1e-9);
  e.vyMin = 20;
  steer(e, ctx, new THREE.Vector3(30, 0, 0), acc);
  assert.ok(acc.y >= 39, 'terrain climb overrides the turn limit');
});

test('avoidTerrain raises desired climb when a hill is ahead', () => {
  const { game } = makeSim();
  // find a steep slope: sample until the ground 60 m ahead is much higher than here
  let found = null;
  for (let x = -1100; x < 1100 && !found; x += 20) for (let z = -1100; z < 1100 && !found; z += 20) {
    if (Math.hypot(x, z) > 1150) continue;
    const h0 = heightAt(x, z), h1 = heightAt(x + 60, z);
    if (h1 - h0 > 25) found = { x, z, h0, h1 };
  }
  assert.ok(found, 'test needs a hill');
  const e = { pos: new THREE.Vector3(found.x, found.h0 + 14, found.z), vel: new THREE.Vector3(30, 0, 0) };
  const desired = new THREE.Vector3(30, 0, 0);
  avoidTerrain(e, { game }, desired, 12, 66);
  assert.ok(desired.y > 3, `climb ${desired.y}`);
  // flat open sky: nothing changes
  const e2 = { pos: new THREE.Vector3(0, 300, 0), vel: new THREE.Vector3(30, 0, 0) };
  const d2 = new THREE.Vector3(30, -1, 0);
  avoidTerrain(e2, { game }, d2, 12, 66);
  assert.equal(d2.y, -1);
});

test('pickTarget: alive only, prefers the biased site, falls back to other sites', () => {
  const { game } = makeSim();
  const ctx = { game, rng: mulberry32(9) };
  const e = { pos: new THREE.Vector3(0, 100, 0), def: ENEMY_TYPES.scout };
  const counts = {};
  for (let i = 0; i < 200; i++) { const t = pickTarget(e, ctx, { site: 'relay' }); counts[t.site] = (counts[t.site] || 0) + 1; }
  assert.ok(counts.relay > 60, JSON.stringify(counts));
  for (const t of game.world.targets) if (t.site === 'relay') t.alive = false;
  for (let i = 0; i < 50; i++) { const t = pickTarget(e, ctx, { site: 'relay' }); assert.ok(t.alive); assert.notEqual(t.site, 'relay'); }
  for (const t of game.world.targets) t.alive = false;
  assert.equal(pickTarget(e, ctx), null);
});

test('enemies re-target when their target dies, staying on the same site if possible', () => {
  const { E, step, game } = makeSim();
  const e = E.spawnOnRing('scout', 1.0);
  const first = e.target;
  assert.ok(first);
  first.alive = false;
  step(0.1);
  assert.ok(e.target && e.target.alive && e.target !== first);
  assert.equal(e.target.site, first.site);
  assert.ok(game.world.targets.includes(e.target));
});

for (const type of ['scout', 'kamikaze', 'swarmlet']) {
  test(`${type} reaches a target and damages it`, () => {
    const { E, step, hits } = makeSim(11);
    const e = E.spawnOnRing(type, 2.4);
    const reached = step(150, () => hits.length > 0);
    assert.ok(reached, `${type} never hit (state ${e.state}, pos ${e.pos.toArray().map(Math.round)})`);
    assert.equal(hits[0].kind, 'target');
    assert.equal(hits[0].type, type);
    assert.equal(hits[0].amount, ENEMY_TYPES[type].damage);
    assert.equal(e.alive, false);
  });
}

test('kamikaze commits to a dive and emits enemy:dive', () => {
  const { E, step, game } = makeSim(4);
  const e = E.spawnOnRing('kamikaze', 0.3);
  assert.equal(e.state, 'cruise');
  step(150, () => e.state === 'dive');
  assert.equal(e.state, 'dive');
  const dives = events(game, 'enemy:dive');
  assert.equal(dives.length, 1);
  assert.equal(dives[0].enemy, e);
  assert.equal(dives[0].target, e.target);
  // at commit time it is high above the target and still some way out
  assert.ok(e.pos.y - e.target.pos.y > 60);
  // it accelerates to dive speed and cannot turn sharply once committed
  step(1.5);
  assert.ok(e.vel.length() > ENEMY_TYPES.kamikaze.speed + 8);
  assert.equal(e.latMax, ENEMY_TYPES.kamikaze.diveTurnAccel);
});

test('splitter splits into 4 swarmlets near its target and they damage it', () => {
  const { E, step, hits, game } = makeSim(8);
  const s = E.spawnOnRing('splitter', 4.0);
  step(150, () => !s.alive);
  assert.equal(s.alive, false);
  const splits = events(game, 'enemy:split');
  assert.equal(splits.length, 1);
  assert.equal(splits[0].enemy, s);
  assert.equal(splits[0].children.length, 4);
  for (const c of splits[0].children) assert.equal(c.type, 'swarmlet');
  const killed = events(game, 'enemy:killed').find(k => k.enemy === s);
  assert.equal(killed.cause, 'split');
  assert.equal(killed.byPlayer, false);
  step(60, () => hits.length > 0);
  assert.ok(hits.some(h => h.type === 'swarmlet'));
});

test('bomber drops bombs that explode on the ground and call damageArea', () => {
  const { E, step, hits, game } = makeSim(2);
  const b = E.spawnOnRing('bomber', 5.5);
  step(200, () => hits.some(h => h.kind === 'area'));
  const drops = events(game, 'bomb:drop'), booms = events(game, 'bomb:explode');
  assert.ok(drops.length >= 1);
  assert.equal(drops[0].enemy, b);
  assert.ok(drops[0].pos.isVector3);
  assert.ok(booms.length >= 1);
  assert.ok(booms[0].pos.isVector3 && booms[0].radius === ENEMY_TYPES.bomber.bomb.splash);
  const area = hits.find(h => h.kind === 'area');
  assert.equal(area.type, 'bomber');
  assert.equal(area.amount, ENEMY_TYPES.bomber.bomb.damage);
  // the bomb landed close to a target (impact prediction works)
  const nearest = Math.min(...game.world.targets.map(t => Math.hypot(t.pos.x - area.pos.x, t.pos.z - area.pos.z) - t.radius));
  assert.ok(nearest < 15, `bomb missed by ${nearest}`);
  assert.ok(b.alive, 'bomber keeps going');
  // keeps making passes
  step(90);
  assert.ok(events(game, 'bomb:drop').length >= 3);
});

test('scout jinks when the player closes in fast', () => {
  const { E, step, game } = makeSim(6);
  const s = E.spawn('scout', new THREE.Vector3(600, 150, 0));
  s.evadeCd = 0;
  const P = game.player;
  P.alive = true; P.state = 'idle';           // not 'flying': no rams, but the scout still sees it
  let jinked = false;
  for (let i = 0; i < 30 && !jinked; i++) {
    // player charging straight at the scout from 40 m away
    const dir = new THREE.Vector3().subVectors(s.pos, P.pos).normalize();
    P.pos.copy(s.pos).addScaledVector(dir.set(-1, 0, 0), 40);
    P.vel.set(60, 0, 0);
    step(DT);
    if (s.state === 'jink') jinked = true;
  }
  assert.ok(jinked);
  assert.ok(events(game, 'enemy:evade').length >= 1);
  const before = s.vel.clone();
  step(0.5);
  assert.ok(s.vel.angleTo(before) > 0.1 || Math.abs(s.vel.length() - before.length()) > 1, 'velocity changed');
  step(3);
  assert.notEqual(s.state, 'jink', 'resumes the approach');
});

test('carrier: slow approach to a standoff near the plant, loiters, launches kamikazes and swarmlets', () => {
  const { E, step, game } = makeSim(12);
  const c = E.spawnOnRing('carrier', -0.6);
  assert.equal(c.isBoss, true);
  step(240, () => c.state === 'loiter');
  assert.equal(c.state, 'loiter');
  const P = LAYOUT.sites.plant;
  const d = Math.hypot(c.pos.x - P.x, c.pos.z - P.z);
  assert.ok(d > 200 && d < 450, `standoff distance ${d}`);
  assert.ok(c.pos.y - heightAt(c.pos.x, c.pos.z) > 60, 'loiters at altitude');
  step(30);
  const spawned = events(game, 'enemy:spawn').map(s => s.enemy).filter(e => e.parent === c);
  assert.ok(spawned.some(e => e.type === 'kamikaze'));
  assert.ok(spawned.filter(e => e.type === 'swarmlet').length >= ENEMY_TYPES.carrier.packSize);
});
