// Content round 3, the long-range wave: delta formations and their warheads, screamer, lance, spotter, longbow, arrow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame } from './helpers.js';
import { createEnemyManager } from '../../src/enemies/manager.js';
import { createCombat } from '../../src/combat/combat.js';
import { createDefense } from '../../src/systems/defense.js';
import { ENEMY_TYPES, SPAWNABLE_TYPES, CONTENT3_TYPES } from '../../src/enemies/types.js';
import { BRAINS, playerRef } from '../../src/enemies/ai.js';
import { veeSpacing } from '../../src/enemies/longrange.js';
import { heightAt } from '../../src/world/terrain.js';

const DT = 1 / 30;
function makeSim(seed = 3) {
  const game = makeTestGame();
  game.player.alive = false; game.player.state = 'dead';
  const hits = [];
  game.systems.defense = { damageTarget(t, amount, pos, source) { hits.push({ t, amount, source }); return false; }, damageArea() {} };
  game.enemies = createEnemyManager(game, { seed });
  game.combat = createCombat(game);
  const P = game.player;
  const step = (seconds, before) => {
    for (let i = 0, n = Math.round(seconds / DT); i < n; i++) {
      game.time.now += DT; game.time.dt = DT;
      if (before && before(i) === false) return;
      P.prevPos.copy(P.pos);
      if (P.alive) P.pos.addScaledVector(P.vel, DT);
      game.enemies.update(DT); game.combat.update(DT);
    }
  };
  return { game, E: game.enemies, P, hits, step };
}
const events = (game, name) => game.eventLog.filter(e => e.name === name).map(e => e.payload);
const fly = (P, pos, vel) => { P.alive = true; P.state = 'flying'; P.hull = 100; P.pos.copy(pos); P.prevPos.copy(pos); P.vel.copy(vel); };
/** n deltas in one squad, already in a vee, heading for the plant. */
function flight(sim, n, skill = 0.5) {
  const list = [];
  for (let i = 0; i < n; i++) list.push(sim.E.spawn('delta', new THREE.Vector3(900 + i * 8, 190, 100 + (i % 2 ? 1 : -1) * i * 9), { squad: 'v', site: 'plant', skill }));
  return list;
}

test('content3 types: data, brains, models with beacons, launch-only arrow', async () => {
  const M = await import('../../src/enemies/models.js');
  for (const id of CONTENT3_TYPES) {
    const d = ENEMY_TYPES[id];
    for (const k of ['role', 'hint', 'label', 'threat', 'size', 'radius', 'visual', 'score', 'contactAsp', 'brain']) assert.ok(d[k] !== undefined, `${id}.${k}`);
    assert.equal(typeof BRAINS[d.brain], 'function', `${id} brain`);
    assert.equal(SPAWNABLE_TYPES.includes(id), id !== 'arrow');
    assert.ok(M.MODEL_TYPES.includes(id) && M.BEACONS[id], `${id} model and beacon`);
    let tris = 0;
    M.createEnemyMesh(id).traverse(o => { if (o.isMesh) tris += o.geometry.attributes.position.count / 3; });
    assert.ok(tris > 500 && tris < 6000, `${id} ${tris} triangles`);
    const r = M.modelRadius(id);
    assert.ok(r > d.radius * 0.9 && r < d.radius * 2.2, `${id}: model ${r.toFixed(1)} m fits its collision sphere ${d.radius}`);
    assert.ok(M.createWreckMesh(id).isMesh);
  }
  const { cruise, boost } = playerRef();
  assert.ok(ENEMY_TYPES.delta.speed < cruise - 5, 'a delta can be run down at cruise');
  assert.ok(ENEMY_TYPES.screamer.speed > cruise + 5 && ENEMY_TYPES.screamer.speed < boost - 5, 'a screamer only on boost');
});

test('delta: a flight holds its vee, warns, dives and hits the site; it never dodges', () => {
  const sim = makeSim(), { E, game, hits, step } = sim;
  const f = flight(sim, 5);
  step(8);
  const L = f[0], sp = veeSpacing(L, L.squad);
  assert.ok(f.slice(1).every(e => e.inFormation && e.state === 'cruise'), 'in formation');
  const gaps = f.slice(1, 3).map(e => e.pos.distanceTo(L.pos));
  for (const g of gaps) assert.ok(Math.abs(g - sp * Math.hypot(1, 0.8)) < 6, `slot ${g.toFixed(1)} for spacing ${sp}`);
  step(60);
  assert.equal(f.filter(e => e.alive).length, 0);
  assert.ok(hits.length >= 4, `${hits.length} of 5 reached the site`);
  assert.ok(hits.every(h => h.source.type === 'delta' && h.t.site === 'plant'));
  assert.ok(events(game, 'enemy:telegraph').filter(t => t.type === 'dive').length >= 5);
  assert.equal(events(game, 'enemy:evade').length, 0);
});

test('delta warhead: a ram in the middle takes the neighbours, credited to the pilot; a sharp flight loses fewer', () => {
  const chainOf = skill => {
    const sim = makeSim(), { E, game, P, step } = sim, f = flight(sim, 5, skill);
    step(9);
    const L = f[0], dir = L.vel.clone().normalize();
    fly(P, L.pos.clone().addScaledVector(dir, 40), dir.clone().multiplyScalar(-35));
    step(2);
    const down = f.filter(e => !e.alive).length, k = events(game, 'enemy:killed');
    assert.ok(k.every(x => x.byPlayer), 'all credited');
    assert.equal(events(game, 'warhead:chain').length, down - 1);
    return down;
  };
  assert.ok(chainOf(0.2) >= 4, 'a green flight goes up together');
  assert.ok(chainOf(1) <= 2, 'a sharp one keeps its distance');
});

test('delta warhead: no chain when one hits the site by itself; survivors open up', () => {
  const sim = makeSim(), { E, game, step } = sim, f = flight(sim, 3);
  step(6);
  const before = veeSpacing(f[0], f[0].squad);
  E.kill(f[1], 'impact');
  step(1);
  assert.equal(events(game, 'warhead:chain').length, 0);
  assert.ok(f[0].alive && f[2].alive);
  assert.ok(veeSpacing(f[0], f[0].squad) > before * 1.5);
});

test('screamer: arrives fast, dives, and can be met head-on', () => {
  const { E, game, P, hits, step } = makeSim();
  const s = E.spawn('screamer', new THREE.Vector3(1000, 200, 100), { site: 'plant' });
  step(4);
  assert.ok(s.vel.length() > 43, `speed ${s.vel.length().toFixed(1)}`);
  const s2 = E.spawn('screamer', new THREE.Vector3(1000, 200, -100), { site: 'plant' });
  step(5);
  const dir = s2.vel.clone().normalize();
  fly(P, s2.pos.clone().addScaledVector(dir, 45), dir.multiplyScalar(-30));
  step(2);
  assert.equal(s2.alive, false);
  P.alive = false; P.state = 'dead';
  step(30);
  assert.ok(hits.some(h => h.source === s), 'the other one got through');
});

test('lance: loiters over the site before it dives; a pilot from below sets it off, one from above does not', () => {
  const setup = () => {
    const sim = makeSim(5), e = sim.E.spawn('lance', new THREE.Vector3(500, 220, 100), { site: 'plant' });
    sim.step(60, () => e.state !== 'loiter');
    assert.equal(e.state, 'loiter');
    sim.step(3);
    return { ...sim, e };
  };
  const a = setup();
  a.step(3); assert.equal(a.e.state, 'loiter', 'takes its time');
  a.step(60);
  assert.ok(a.hits.some(h => h.source === a.e), 'then it hits');
  const drop = events(a.game, 'enemy:dive')[0];
  assert.ok(drop);
  const hold = dy => {
    const s = setup();
    s.step(4, () => { fly(s.P, s.e.pos.clone().add(new THREE.Vector3(40, dy, 0)), new THREE.Vector3()); });
    return s.e.state;
  };
  assert.notEqual(hold(-60), 'loiter', 'seen from below: it goes at once');
  assert.equal(hold(60), 'loiter', 'from above: it never saw him');
});

test('spotter: on station the site takes more damage; none once it is down', () => {
  const { E, game, step } = makeSim();
  const real = createDefense(game); game.systems.defense = real; game.state = 'playing';
  const e = E.spawn('spotter', new THREE.Vector3(700, 230, 100), { site: 'plant' });
  assert.equal(E.spottedAt('plant'), 1);
  step(60, () => !e.spotting);
  assert.ok(e.spotting);
  const site = e.target.site, t = game.world.targets.find(x => x.site === site && x.alive);
  assert.equal(events(game, 'site:spotted').at(-1).on, true);
  const src = { type: 'scout' }, hit = () => { t.hp = t.maxHp; real.damageTarget(t, 2, null, src); return t.maxHp - t.hp; };
  assert.ok(Math.abs(hit() - 2 * ENEMY_TYPES.spotter.spot.damage) < 1e-9);
  E.kill(e, 'ram');
  assert.equal(hit(), 2);
  step(1);
  const far = events(game, 'target:damaged').length;
  assert.ok(far >= 2);
});

test('longbow: stays far out, warns, sends its bombs one at a time, then leaves; an arrow can be rammed', () => {
  const { E, game, P, hits, step } = makeSim();
  const L = E.spawn('longbow', new THREE.Vector3(900, 230, 200), { site: 'plant' });
  let near = Infinity;
  step(110, () => { if (L.alive && L.target && L.state !== 'leave') near = Math.min(near, Math.hypot(L.pos.x - L.aim.x, L.pos.z - L.aim.z)); });
  const W = ENEMY_TYPES.longbow.launch, sent = events(game, 'longbow:launch');
  assert.equal(sent.length, W.count);
  assert.ok(near > 340, `closest ${near.toFixed(0)} m`);
  assert.equal(events(game, 'enemy:telegraph').filter(t => t.type === 'launch').length, W.count);
  assert.ok(hits.filter(h => h.source.type === 'arrow').length >= W.count - 1, 'the bombs arrive');
  step(90);
  assert.equal(L.alive, false);
  assert.ok(events(game, 'enemy:escaped').some(x => x.enemy === L));
  const a = E.spawn('arrow', new THREE.Vector3(600, 200, 0), { site: 'plant' });
  step(2);
  const dir = a.vel.clone().normalize();
  fly(P, a.pos.clone().addScaledVector(dir, 50), dir.multiplyScalar(-30));
  step(1.5);
  assert.equal(a.alive, false);
  assert.ok(events(game, 'enemy:killed').at(-1).byPlayer);
});

test('every long-range type clears the terrain on its way in', () => {
  const { E, step } = makeSim(9);
  for (let i = 0; i < 15; i++) E.spawnOnRing(['delta', 'screamer', 'lance', 'spotter', 'longbow'][i % 5], i * 0.42);
  let low = Infinity;
  step(40, () => { for (const e of E.list) if (!e.noTerrain && !e.terminal) low = Math.min(low, e.pos.y - heightAt(e.pos.x, e.pos.z)); });
  assert.ok(low > 8, `lowest ${low.toFixed(1)} m`);
  assert.equal(E.stats.floorClamps, 0);
});
