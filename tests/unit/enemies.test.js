import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame } from './helpers.js';
import { createEnemyManager } from '../../src/enemies/manager.js';
import { createCombat } from '../../src/combat/combat.js';
import { ENEMY_TYPES, CARRIER_POD_OFFSETS, SPAWNABLE_TYPES } from '../../src/enemies/types.js';
import { heightAt } from '../../src/world/terrain.js';
import { TUNING, TUNING_META } from '../../src/config.js';

const DT = 1 / 30;

function makeSim(seed = 1, { defense = true } = {}) {
  const game = makeTestGame();
  game.player.alive = false; game.player.state = 'dead';
  const hits = [];
  if (defense) game.systems.defense = {
    damageTarget(t, amount, pos, source) { hits.push({ t, amount, source }); t.hp -= amount; if (t.hp <= 0) t.alive = false; return !t.alive; },
    damageArea(pos, radius, amount, source) { hits.push({ area: true, pos: pos.clone(), radius, amount, source }); },
  };
  game.enemies = createEnemyManager(game, { seed });
  game.combat = createCombat(game);
  const step = (seconds, each) => {
    const n = Math.round(seconds / DT);
    for (let i = 0; i < n; i++) {
      game.time.now += DT; game.time.dt = DT;
      game.enemies.update(DT); game.combat.update(DT);
      if (each) each(i);
    }
  };
  return { game, E: game.enemies, hits, step };
}
const events = (game, name) => game.eventLog.filter(e => e.name === name).map(e => e.payload);

test('types: every type has the fields the manager, HUD and meshes rely on', () => {
  for (const [id, d] of Object.entries(ENEMY_TYPES)) {
    assert.equal(d.id, id);
    for (const k of ['name', 'label', 'brain', 'radius', 'hp', 'speed', 'damage', 'score', 'threat', 'alt', 'mass', 'visual', 'size']) {
      assert.ok(d[k] !== undefined, `${id}.${k}`);
    }
  }
  assert.equal(CARRIER_POD_OFFSETS.length, 4);
  assert.ok(SPAWNABLE_TYPES.every(t => ENEMY_TYPES[t]));
  assert.ok(TUNING.enemies && TUNING_META.enemies.speedScale);
});

test('spawn: Enemy shape, enemy:spawn payload, list identity and aliveCount', () => {
  const { E, game } = makeSim();
  const list = E.list;
  const e = E.spawn('scout', new THREE.Vector3(800, 150, 0));
  for (const k of ['id', 'type', 'def', 'pos', 'vel', 'prevPos', 'quat', 'radius', 'hp', 'maxHp', 'alive', 'age', 'target', 'state', 'isBoss', 'mesh']) {
    assert.ok(k in e, k);
  }
  assert.equal(e.type, 'scout');
  assert.equal(e.def, ENEMY_TYPES.scout);
  assert.equal(e.mesh, null);
  assert.equal(e.isBoss, false);
  assert.ok(e.target && e.target.alive);
  assert.equal(events(game, 'enemy:spawn')[0].enemy, e);
  assert.equal(E.aliveCount, 1);
  E.kill(e, 'ram');
  assert.equal(E.list, list);
  assert.equal(E.aliveCount, 0);
  const k = events(game, 'enemy:killed')[0];
  assert.equal(k.enemy, e); assert.equal(k.cause, 'ram'); assert.equal(k.byPlayer, true); assert.ok(k.pos.isVector3);
});

test('update tracks prevPos and moves enemies; quat points +Z along the heading', () => {
  const { E, step } = makeSim();
  const e = E.spawn('scout', new THREE.Vector3(800, 150, 0), { vel: new THREE.Vector3(-30, 0, 0) });
  step(DT);
  assert.ok(e.prevPos.distanceTo(e.pos) > 0.5);
  const p = e.pos.clone();
  step(DT);
  assert.ok(e.prevPos.distanceTo(p) < 1e-9);
  step(2);
  const nose = new THREE.Vector3(0, 0, 1).applyQuaternion(e.quat);
  const h = new THREE.Vector3(e.vel.x, 0, e.vel.z).normalize();
  assert.ok(new THREE.Vector3(nose.x, 0, nose.z).normalize().dot(h) > 0.95);
});

test('damage: multi-hp enemies survive one hit; returns true on death', () => {
  const { E, game } = makeSim();
  const b = E.spawn('bomber', new THREE.Vector3(800, 150, 0));
  assert.equal(E.damage(b, 1, 'ram'), false);
  assert.equal(b.hp, 1);
  assert.equal(b.alive, true);
  assert.equal(E.damage(b, 1, 'ram'), true);
  assert.equal(b.alive, false);
  assert.equal(E.damage(b, 1, 'ram'), false, 'dead enemies take no damage');
  assert.equal(events(game, 'enemy:killed').length, 1);
});

test('splitter: a ram kill spawns nothing; its own split bursts into 4; despawn spawns nothing', () => {
  const { E, game } = makeSim();
  const r = E.spawn('splitter', new THREE.Vector3(700, 150, 300));
  E.damage(r, 2, 'ram');
  assert.equal(r.alive, false);
  assert.equal(events(game, 'enemy:split').length, 0, 'killed early: nothing');
  assert.equal(E.aliveCount, 0);
  const s = E.spawn('splitter', new THREE.Vector3(700, 150, 100));
  E.kill(s, 'split');
  const sp = events(game, 'enemy:split');
  assert.equal(sp.length, 1);
  assert.equal(sp[0].enemy, s);
  assert.equal(sp[0].children.length, 4);
  for (const c of sp[0].children) {
    assert.equal(c.type, 'swarmlet');
    assert.ok(c.alive);
    const out = new THREE.Vector3().subVectors(c.pos, s.pos);
    assert.ok(c.vel.clone().sub(s.vel.clone().multiplyScalar(0.5)).dot(out) > 0, 'outward velocity');
  }
  assert.equal(E.aliveCount, 4);
  const s2 = E.spawn('splitter', new THREE.Vector3(700, 150, -100));
  E.kill(s2, 'despawn');
  assert.equal(events(game, 'enemy:split').length, 1);
  assert.equal(E.aliveCount, 4);
});

test('carrier: 4 pods at the offsets, core immune until all pods die', () => {
  const { E, game, step } = makeSim();
  const c = E.spawn('carrier', new THREE.Vector3(900, 200, 300));
  assert.equal(c.isBoss, true);
  assert.equal(E.boss, c);
  const pods = E.list.filter(e => e.type === 'carrierPod');
  assert.equal(pods.length, 4);
  step(1);
  for (const p of pods) {
    const off = new THREE.Vector3(...CARRIER_POD_OFFSETS[p.podIndex]).applyQuaternion(c.quat).add(c.pos);
    assert.ok(p.pos.distanceTo(off) < 1e-6, 'pod sits at its offset');
    assert.equal(p.parent, c);
  }
  assert.equal(E.damage(c, 10, 'ram'), false);
  assert.equal(c.hp, ENEMY_TYPES.carrier.hp, 'core immune');
  for (const p of pods) { E.damage(p, 1, 'ram'); assert.ok(p.alive); E.damage(p, 1, 'ram'); assert.ok(!p.alive); }
  assert.equal(c.podsAlive, 0);
  assert.equal(events(game, 'boss:exposed').length, 1);
  for (let i = 0; i < ENEMY_TYPES.carrier.hp - 1; i++) assert.equal(E.damage(c, 1, 'ram'), false);
  assert.equal(E.damage(c, 1, 'ram'), true);
  assert.equal(E.boss, null);
});

test('carrier despawn removes its pods silently', () => {
  const { E, game } = makeSim();
  const c = E.spawn('carrier', new THREE.Vector3(900, 200, 300));
  E.kill(c, 'despawn');
  assert.equal(E.aliveCount, 0);
  assert.equal(events(game, 'enemy:killed').length, 0);
});

test('bombs: drop, fall, explode on the ground with the documented payloads', () => {
  const { E, game, step, hits } = makeSim();
  const b = E.spawn('bomber', new THREE.Vector3(600, 160, 600));
  const bomb = E.dropBomb(b);
  assert.equal(E.bombs.length, 1);
  assert.deepEqual(Object.keys(events(game, 'bomb:drop')[0]).sort(), ['enemy', 'pos']);
  for (const k of ['pos', 'vel', 'radius', 'alive', 'mesh']) assert.ok(k in bomb, k);
  step(8);
  assert.equal(bomb.alive, false);
  assert.equal(E.bombs.length, 0);
  const ex = events(game, 'bomb:explode')[0];
  assert.ok(ex.pos.isVector3);
  assert.ok(Math.abs(ex.pos.y - heightAt(ex.pos.x, ex.pos.z)) < 1.5);
  assert.equal(ex.radius, ENEMY_TYPES.bomber.bomb.splash);
  assert.ok(hits.some(h => h.area));
});

test('runs without game.systems.defense', () => {
  const { E, step } = makeSim(2, { defense: false });
  for (let i = 0; i < 12; i++) E.spawnOnRing(['scout', 'bomber', 'kamikaze', 'splitter'][i % 4], i * 0.5, { radius: 500 });
  step(60);
  assert.ok(true);
});

test('clear() empties everything without kill events', () => {
  const { E, game, step } = makeSim();
  for (let i = 0; i < 10; i++) E.spawnOnRing('scout', i);
  E.spawnOnRing('carrier', 2);
  step(1);
  E.clear();
  assert.equal(E.aliveCount, 0);
  assert.equal(E.bombs.length, 0);
  assert.equal(events(game, 'enemy:killed').length, 0);
});

test('soak: 60 mixed enemies for 120 s never go below the terrain or fly through hills', () => {
  const { E, game, step } = makeSim(21);
  const mix = ['scout', 'scout', 'kamikaze', 'bomber', 'splitter', 'swarmlet', 'swarmlet', 'swarmlet', 'scout', 'kamikaze'];
  for (let i = 0; i < 60; i++) E.spawnOnRing(mix[i % mix.length], i * 2.39996);   // golden-angle ring
  let below = 0, checked = 0, worst = Infinity;
  step(120, i => {
    for (const e of E.list) {
      const g = heightAt(e.pos.x, e.pos.z);
      checked++;
      if (e.pos.y < g) below++;
      worst = Math.min(worst, e.pos.y - g);
    }
    // keep the population up: respawn every 20 s
    if (i % 600 === 599) for (let k = E.aliveCount; k < 60; k++) E.spawnOnRing(mix[k % mix.length], k * 1.7 + i);
  });
  assert.equal(below, 0, `below terrain ${below} times, worst ${worst}`);
  assert.ok(checked > 100000);
  // the hard floor is a safety net only: look-ahead steering should keep it (almost) unused
  assert.ok(E.stats.floorClamps <= E.stats.steps * 0.001, `floor clamps ${E.stats.floorClamps} / ${E.stats.steps}`);
  assert.ok(E.stats.minClearance > 0, `min cruise clearance ${E.stats.minClearance}`);
  // nothing crashed into hills on the way (kamikaze dives may crash only if they miss)
  const crashes = events(game, 'enemy:killed').filter(k => k.cause === 'crash' && k.enemy.type !== 'kamikaze');
  assert.equal(crashes.length, 0);
});

test('performance: 90 enemies step well under a frame budget', () => {
  const { E, game } = makeSim(5);
  const mix = ['scout', 'swarmlet', 'swarmlet', 'kamikaze', 'bomber', 'splitter'];
  for (let i = 0; i < 90; i++) E.spawnOnRing(mix[i % mix.length], i * 0.07);
  const t0 = performance.now();
  for (let i = 0; i < 300; i++) { game.time.now += 1 / 60; E.update(1 / 60); game.combat.update(1 / 60); }
  const per = (performance.now() - t0) / 300;
  assert.ok(per < 4, `${per.toFixed(3)} ms per step`);
});

// ============================================================================================
// Campaign update
// ============================================================================================
import { NEW_TYPES } from '../../src/enemies/types.js';

test('new types: data the HUD, score, models and missions use', () => {
  for (const id of NEW_TYPES) {
    const d = ENEMY_TYPES[id];
    assert.ok(d, id);
    for (const k of ['role', 'hint', 'label', 'threat', 'size', 'radius', 'visual', 'score']) assert.ok(d[k] !== undefined, `${id}.${k}`);
    assert.ok(SPAWNABLE_TYPES.includes(id));
  }
  assert.ok(ENEMY_TYPES.jammer.jam.radius > 0 && ENEMY_TYPES.jammer.jam.strength > 0);
  assert.ok(Math.abs(ENEMY_TYPES.heavy.armorSpeed - 42) < 5);
  assert.equal(ENEMY_TYPES.hunter.huntsPlayer, true);
});

test('spawn opts: skill clamped, tag copied, squad joined, route copied; countTag; squads pruned', () => {
  const { E } = makeSim();
  const route = [new THREE.Vector3(800, 0, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(-800, 0, 0)];
  const a = E.spawn('scout', new THREE.Vector3(800, 150, 0), { skill: 3, tag: 'wave-a', squad: 's' });
  const b = E.spawn('scout', new THREE.Vector3(810, 150, 0), { skill: -1, tag: 'wave-a', squad: 's', route });
  assert.equal(a.skill, 1); assert.equal(b.skill, 0);
  assert.equal(E.spawn('scout', new THREE.Vector3(820, 150, 0)).skill, 0.5);
  assert.equal(a.tag, 'wave-a');
  assert.equal(E.countTag('wave-a'), 2);
  assert.equal(E.squad('s').members.length, 2);
  assert.equal(a.squad, b.squad);
  assert.notEqual(a.slot, b.slot);
  assert.ok(b.route && b.route.length === 3 && b.route[0] !== route[0], 'route copied');
  E.kill(a, 'ram'); E.kill(b, 'ram');
  assert.equal(E.squad('s'), null, 'empty squads are dropped');
  assert.equal(E.countTag('wave-a'), 0);
});

test('jamAt: zero without jammers, rises next to an on-station jammer', () => {
  const { E, step } = makeSim();
  const p = new THREE.Vector3(0, 100, 0);
  assert.equal(E.jamAt(p), 0);
  const j = E.spawn('jammer', new THREE.Vector3(200, 150, 0));
  assert.equal(E.jamAt(j.pos), 0, 'spins up from zero');
  step(10);
  assert.ok(E.jamAt(j.pos) > 0.3);
});

test('enemy.phase: null for ordinary enemies, a carrier phase string for the carrier', () => {
  const { E, step } = makeSim();
  const s = E.spawn('scout', new THREE.Vector3(800, 150, 0));
  const c = E.spawn('carrier', new THREE.Vector3(900, 200, 300));
  step(0.5);
  assert.equal(s.phase, null);
  assert.equal(c.phase, 'approach');
});

test('long mixed simulation with every type, squads, routes and a flying player: no NaN, no ground clipping', () => {
  const { E, game } = makeSim(31);
  const P = game.player;
  P.alive = true; P.state = 'flying';
  P.damage = function (a) { this.hull = Math.max(1, this.hull - a); };   // immortal for the soak
  const types = SPAWNABLE_TYPES.filter(t => t !== 'carrier');
  const route = [new THREE.Vector3(470, 0, -400), new THREE.Vector3(612, 0, -660), new THREE.Vector3(800, 0, -880)];
  let n = 0;
  const spawnSome = () => {
    for (let i = 0; i < 24; i++, n++) {
      const t = types[n % types.length];
      E.spawnOnRing(t, n * 2.39996, { skill: (n % 5) / 4, squad: `sq${Math.floor(n / 3) % 6}`, route: t === 'courier' ? route : undefined, tag: 'soak' });
    }
  };
  spawnSome();
  E.spawnOnRing('carrier', 1.1);
  let bad = 0, below = 0, steps = 0, t = 0;
  for (let i = 0; i < 180 * 30; i++) {
    game.time.now += DT; game.time.dt = DT; t += DT;
    // the player flies figure eights around the valley, sometimes landing
    P.state = (Math.floor(t / 20) % 4 === 3) ? 'landed' : 'flying';
    P.vel.set(Math.cos(t * 0.21) * 38, Math.sin(t * 0.5) * 6, Math.sin(t * 0.42) * 38);
    P.prevPos.copy(P.pos);
    P.pos.addScaledVector(P.vel, DT);
    P.pos.y = Math.max(P.pos.y, heightAt(P.pos.x, P.pos.z) + 30);
    E.update(DT); game.combat.update(DT);
    for (const e of E.list) {
      steps++;
      if (![e.pos.x, e.pos.y, e.pos.z, e.vel.x, e.vel.y, e.vel.z, e.quat.x, e.quat.w, e.aim.x].every(Number.isFinite)) bad++;
      if (e.pos.y < heightAt(e.pos.x, e.pos.z) - 0.01 && !e.def.attached) below++;
    }
    if (i % 900 === 899 && E.aliveCount < 40) spawnSome();
  }
  assert.equal(bad, 0, `non-finite values ${bad}`);
  assert.equal(below, 0, `below ground ${below}`);
  assert.ok(steps > 50000);
  assert.ok(Number.isFinite(E.jamAt(P.pos)));
  // only hunters on a run, kamikazes on a dive or heavies ramming may meet the ground
  const crashes = events(game, 'enemy:killed').filter(k => k.cause === 'crash' && !['kamikaze', 'hunter', 'heavy'].includes(k.enemy.type));
  assert.equal(crashes.length, 0, crashes.map(c => c.enemy.type).join());
});

// ------------------------------------------------------------------ player reference vs the real flight model
import { addRealWorld } from './helpers.js';
import { createFlight } from '../../src/player/flight.js';
import { createPlayer } from '../../src/player/player.js';
import { createBattery } from '../../src/systems/battery.js';
import { surfaceAt as _surfaceAt } from '../../src/world/terrain.js';
import { playerRef } from '../../src/enemies/ai.js';

/** Measure level cruise, boost top speed and sustained turn accel of the real angle-mode flight model. */
export function measurePlayer() {
  const DT = 1 / 90;
  const make = (speed) => {
    const game = makeTestGame();
    addRealWorld(game);
    game.settings = { flightMode: 'angle', rigidCam: false, sensitivity: 1, invertY: false, assist: 1, rates: 1, uptilt: 25, expo: 0.3 };
    const flight = createFlight({ heightAt: _surfaceAt });
    const player = createPlayer(game, flight);
    game.player = player;
    game.systems.battery = createBattery(game);
    const pos = new THREE.Vector3(0, 250, 300);
    flight.reset({ pos, yaw: 0, vel: new THREE.Vector3(0, 0, -speed) });
    player.prevPos.copy(flight.pos); player.alive = true; player.state = 'flying'; player.hull = 100; player.signal = 1;
    const step = c => { game.time.dt = DT; game.time.now += DT; player.update(DT, c); game.systems.battery.update?.(DT); };
    return { game, flight, player, step };
  };
  // level cruise: full forward until steady
  const a = make(0);
  for (let t = 0; t < 6; t += DT) a.step({ forward: 1 });
  const cruise = Math.hypot(a.player.vel.x, a.player.vel.z);
  // boost top speed: the highest steady speed while the boost lasts
  let boost = 0;
  for (let t = 0; t < 4.5; t += DT) { a.step({ forward: 1, boost: true }); boost = Math.max(boost, Math.hypot(a.player.vel.x, a.player.vel.z)); }
  // sustained turn at cruise: a full-rate 180 degree turn, accel = mean speed x turn rate
  const b = make(40);
  for (let t = 0; t < 4; t += DT) b.step({ forward: 1 });
  let prev = Math.atan2(b.player.vel.x, b.player.vel.z), turned = 0, tt = 0, vs = 0, n = 0;
  for (; tt < 10 && Math.abs(turned) < Math.PI; tt += DT) {
    b.step({ forward: 1, lookYaw: -6 * DT });
    const h = Math.atan2(b.player.vel.x, b.player.vel.z);
    let d = h - prev; if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI;
    turned += d; prev = h; vs += Math.hypot(b.player.vel.x, b.player.vel.z); n++;
  }
  const lat = (vs / n) * (Math.abs(turned) / tt);
  return { cruise, boost, lat };
}

test('playerRef matches the real flight model (level cruise, boost, sustained turn accel) within 4%', () => {
  const m = measurePlayer(), R = playerRef();
  const msg = `measured cruise ${m.cruise.toFixed(1)} boost ${m.boost.toFixed(1)} lat ${m.lat.toFixed(1)} | playerRef ${JSON.stringify(R)}`;
  console.log(msg);
  for (const k of ['cruise', 'boost', 'lat']) assert.ok(Math.abs(R[k] - m[k]) <= m[k] * 0.04, `${k}: ${msg}`);
});
