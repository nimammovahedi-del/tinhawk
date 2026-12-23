import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame, run } from './helpers.js';
import { createWaves, waveDef, WAVES } from '../../src/systems/waves.js';
import { createDefense } from '../../src/systems/defense.js';
import { LAYOUT } from '../../src/world/layout.js';
import { heightAt } from '../../src/world/terrain.js';
import { TUNING } from '../../src/config.js';

function fakeEnemies() {
  const list = [];
  let id = 0;
  const en = {
    list, spawned: [], killed: [],
    get aliveCount() { return list.length; },
    spawn(type, pos, opts) {
      const e = { id: ++id, type, pos: pos.clone(), alive: true, opts };
      list.push(e); en.spawned.push(e); return e;
    },
    kill(e, cause) {
      const i = list.indexOf(e); if (i >= 0) list.splice(i, 1);
      e.alive = false; en.killed.push([e, cause]);
    },
    killAll() { for (const e of [...list]) en.kill(e, 'ram'); },
  };
  return en;
}
function setup() {
  const game = makeTestGame();
  game.enemies = fakeEnemies();
  const defense = createDefense(game);
  game.systems.defense = defense;
  const waves = createWaves(game);
  game.systems.waves = waves;
  return { game, waves, en: game.enemies, defense };
}
const evs = (game, n) => game.eventLog.filter(e => e.name === n).map(e => e.payload);
function runUntil(game, waves, cond, max = 600) {
  let t = 0;
  while (!cond() && t < max) { run(game, 0.25, [waves], 0.25); t += 0.25; }
  return t;
}

const N = WAVES.length;
/** 1-based number of an authored wave by its name. */
const waveNo = name => WAVES.findIndex(w => w.name === name) + 1;

test('starts idle', () => {
  const { waves } = setup();
  assert.equal(waves.state, 'idle'); assert.equal(waves.index, 0); assert.equal(waves.current, null);
  assert.equal(waves.remaining, 0);
});

test('start() runs a 5 s countdown, then wave 1 begins', () => {
  const { game, waves, en } = setup();
  waves.start();
  assert.equal(waves.state, 'countdown');
  assert.equal(waves.countdown, 5);
  assert.deepEqual(evs(game, 'wave:countdown')[0], { index: 1, seconds: 5, boss: false });
  run(game, 4.5, [waves]);
  assert.equal(waves.state, 'countdown'); assert.ok(waves.countdown > 0 && waves.countdown < 1);
  assert.equal(en.spawned.length, 0);
  run(game, 1, [waves]);
  assert.equal(waves.state, 'active'); assert.equal(waves.index, 1);
  const st = evs(game, 'wave:start')[0];
  assert.deepEqual(st, { index: 1, name: 'First Contact', boss: false, count: 3 });
  assert.equal(waves.current.name, 'First Contact');
  assert.equal(en.spawned.length, 3);
  assert.ok(en.spawned.every(e => e.type === 'scout'));
  assert.equal(waves.remaining, 3);
});

test('spawn positions: ring, sector, altitude above terrain, empty opts', () => {
  const { game, waves, en } = setup();
  waves.start(); run(game, 5.1, [waves]);
  for (const e of en.spawned) {
    const { x, y, z } = e.pos;
    const r = Math.hypot(x, z);
    assert.ok(Math.abs(r - LAYOUT.spawnRadius) < 60, `ring ${r}`);
    const north = Math.atan2(x, -z) * 180 / Math.PI;
    assert.ok(Math.abs(north) < 22.5 + 8, `bearing ${north}`);
    const above = y - heightAt(x, z);
    assert.ok(above >= LAYOUT.spawnAltitude[0] - 1e-6 && above <= LAYOUT.spawnAltitude[1] + 1e-6, `alt ${above}`);
    assert.deepEqual(e.opts, {});
  }
});

test('seeded RNG makes spawns deterministic and reset replays them', () => {
  const a = setup(), b = setup();
  for (const s of [a, b]) { s.waves.start(); run(s.game, 5.1, [s.waves]); }
  assert.deepEqual(a.en.spawned.map(e => e.pos.toArray()), b.en.spawned.map(e => e.pos.toArray()));
  a.en.list.length = 0; a.waves.reset(); a.waves.start(); run(a.game, 5.1, [a.waves]);
  assert.deepEqual(a.en.spawned.slice(3).map(e => e.pos.toArray()), b.en.spawned.map(e => e.pos.toArray()));
});

test('delayed groups spawn on time; remaining counts unspawned plus alive', () => {
  const { game, waves, en } = setup();
  waves.skip(); // wave 1
  en.killAll(); run(game, 0.5, [waves]);
  waves.skip(); // wave 2: 3 scouts now, 2 kamikazes at +8 s
  assert.equal(waves.index, 2);
  assert.equal(en.spawned.filter(e => e.type === 'kamikaze').length, 0);
  assert.equal(waves.remaining, 5 + 0 + 0 - 0 + en.list.length - en.list.length);
  run(game, 7, [waves]);
  assert.equal(en.list.filter(e => e.type === 'kamikaze').length, 0);
  run(game, 1.5, [waves]);
  // from wave 2 raider groups stream in (streamGap apart): the second dive drone follows 7 s later
  assert.equal(en.list.filter(e => e.type === 'kamikaze').length, 1);
  assert.equal(waves.remaining, 5);
  run(game, 7, [waves]);
  assert.equal(en.list.filter(e => e.type === 'kamikaze').length, 2);
  assert.equal(en.list.filter(e => e.type === 'scout').length, 3);
  assert.equal(waves.remaining, 5);
  en.kill(en.list[0], 'ram'); run(game, 0.1, [waves]);
  assert.equal(waves.remaining, 4);
});

test('wave ends when all spawned and dead: wave:clear, then 12 s countdown, then next wave', () => {
  const { game, waves, en } = setup();
  waves.start(); run(game, 5.1, [waves]);
  run(game, 3, [waves]);
  assert.equal(waves.state, 'active');
  en.killAll(); run(game, 0.1, [waves]);
  assert.equal(waves.state, 'clear');
  const clear = evs(game, 'wave:clear');
  assert.equal(clear.length, 1);
  assert.equal(clear[0].index, 1);
  assert.deepEqual(clear[0].integrity, { village: 1, plant: 1, relay: 1 });
  const cd = evs(game, 'wave:countdown').pop();
  assert.equal(cd.index, 2); assert.equal(cd.seconds, 12); assert.equal(cd.boss, false);
  run(game, 3, [waves]);
  assert.equal(waves.state, 'countdown');
  assert.ok(waves.countdown < 9.5 && waves.countdown > 8);
  run(game, 8.5, [waves]);
  assert.equal(waves.state, 'countdown');
  run(game, 1, [waves]);
  assert.equal(waves.state, 'active'); assert.equal(waves.index, 2);
  assert.equal(waves.current.name, 'Dive Test');
});

test('wave stays active while enemies from the group are still unspawned', () => {
  const { game, waves, en } = setup();
  waves.skip(); en.killAll(); waves.skip(); // wave 2
  en.killAll(); run(game, 2, [waves]);
  assert.equal(waves.state, 'active', 'kamikazes not spawned yet');
  assert.equal(evs(game, 'wave:clear').length, 0);
});

test('progresses through 8 waves with a fake enemy manager, boss on 6 and 12', () => {
  const { game, waves, en } = setup();
  waves.start();
  const seen = [];
  for (let w = 1; w <= 8; w++) {
    runUntil(game, waves, () => waves.state === 'active' && waves.index === w, 40);
    assert.equal(waves.index, w);
    seen.push({ ...waves.current });
    // fly the wave: kill whatever has spawned until the wave is cleared
    let guard = 0;
    while (waves.state === 'active' && guard++ < 400) { en.killAll(); run(game, 0.25, [waves], 0.25); }
    assert.equal(waves.state, 'clear', `wave ${w} cleared`);
  }
  assert.deepEqual(seen.map(s => s.index), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(seen.map(s => s.boss), [false, false, false, false, false, true, false, false]);
  const types = new Set(en.spawned.map(e => e.type));
  for (const t of ['scout', 'kamikaze', 'bomber', 'splitter', 'swarmlet', 'carrier', 'delta']) assert.ok(types.has(t), t);
  assert.equal(evs(game, 'wave:clear').length, 8);
  assert.equal(evs(game, 'wave:start').find(e => e.index === 6).boss, true);
});

test('waves 6 and 12 are boss waves, with a carrier; countdown announces the boss', () => {
  const { game, waves } = setup();
  assert.equal(waveDef(6).boss, true); assert.equal(waveDef(12).boss, true);
  assert.equal(waveDef(5).boss, false); assert.equal(waveDef(N + 6).boss, true);
  assert.ok(waveDef(6).groups.some(g => g.type === 'carrier'));
  for (let i = 0; i < 5; i++) waves.skip();
  assert.equal(waves.index, 5);
  let guard = 0;
  while (waves.state === 'active' && guard++ < 400) { game.enemies.killAll(); run(game, 0.25, [waves], 0.25); }
  assert.equal(evs(game, 'wave:countdown').pop().boss, true);
  assert.equal(waves.next.boss, true);
});

test('authored wave data: 12 waves, introduces types gradually', () => {
  assert.equal(WAVES.length, 12);
  const typesIn = i => new Set(WAVES[i].groups.map(g => g.type));
  assert.deepEqual([...typesIn(0)], ['scout']);
  assert.ok(typesIn(1).has('kamikaze'));
  assert.ok(typesIn(2).has('delta'));
  assert.ok(typesIn(3).has('bomber') && typesIn(3).has('scout'));
  assert.ok(typesIn(4).has('splitter') && typesIn(4).has('swarmlet'));
  const long = typesIn(waveNo('Long Range') - 1);
  for (const t of ['delta', 'screamer', 'lance', 'spotter', 'longbow']) assert.ok(long.has(t), t);
  for (const w of WAVES) for (const g of w.groups) {
    assert.ok(g.count > 0 && g.delay >= 0 && g.spread >= 0 && g.sector, JSON.stringify(g));
  }
  for (let i = 6; i <= 10; i++) assert.ok(new Set(WAVES[i].groups.map(g => g.sector)).size >= 2, `wave ${i + 1} two directions`);
});

test('after wave 12 waves loop endlessly with scaled counts', () => {
  const total = n => waveDef(n).groups.reduce((a, g) => a + g.count, 0);
  assert.ok(total(N + 1) > total(1));
  assert.ok(total(N + 7) > total(7));
  assert.ok(total(2 * N + 1) >= total(N + 1));
  assert.equal(waveDef(N + 1).groups[0].type, 'scout');
  assert.match(waveDef(N + 1).name, /First Contact/);
  const { game, waves } = setup();
  for (let i = 0; i < 14; i++) { waves.skip(); game.enemies.killAll(); }
  assert.equal(waves.index, 14);
  assert.equal(waves.current.boss, false);
});

test('safety timeout despawns stuck enemies and clears the wave', () => {
  const { game, waves, en } = setup();
  waves.start(); run(game, 5.1, [waves]);
  const stuck = [...en.list];
  assert.equal(stuck.length, 3);
  run(game, 140, [waves]);
  assert.equal(waves.state, 'active');
  assert.equal(en.killed.length, 0);
  run(game, 11, [waves]);
  assert.equal(en.killed.length, 3);
  assert.ok(en.killed.every(([e, c]) => stuck.includes(e) && c === 'despawn'));
  assert.equal(waves.state, 'clear');
  assert.equal(evs(game, 'wave:clear').length, 1);
});

test('safety timeout is tunable and measured from the last spawn', () => {
  const { game, waves, en } = setup();
  const old = TUNING.waves.safetyTimeout;
  TUNING.waves.safetyTimeout = 20;
  try {
    waves.skip(); en.killAll(); waves.skip(); // wave 2: last spawn (the streamed second dive drone) at +15 s
    run(game, 32, [waves]);
    assert.equal(en.killed.filter(k => k[1] === 'despawn').length, 0);
    run(game, 5, [waves]);
    assert.equal(en.killed.filter(k => k[1] === 'despawn').length, 5);
  } finally { TUNING.waves.safetyTimeout = old; }
});

test('skip() jumps to the next wave and despawns leftovers', () => {
  const { game, waves, en } = setup();
  waves.start(); run(game, 5.1, [waves]);
  assert.equal(en.list.length, 3);
  waves.skip();
  assert.equal(waves.index, 2); assert.equal(waves.state, 'active');
  assert.equal(en.killed.filter(k => k[1] === 'despawn').length, 3);
  assert.equal(en.list.length, 1, 'wave 2 first raider of the streamed group spawned');
});

test('does not advance while the game is not playing', () => {
  const { game, waves } = setup();
  waves.start(); game.state = 'paused';
  run(game, 20, [waves]);
  assert.equal(waves.state, 'countdown'); assert.equal(waves.countdown, 5);
});

test('wave:clear carries site integrity from defense', () => {
  const { game, waves, en, defense } = setup();
  const t = game.world.targets.find(t => t.id === 'relay-mast');
  defense.damageTarget(t, 9999, t.pos);
  waves.skip(); en.killAll(); run(game, 0.5, [waves]);
  const c = evs(game, 'wave:clear')[0];
  assert.ok(c.integrity.relay < 1); assert.equal(c.integrity.village, 1);
});

test('reset returns to idle; works without an enemy manager', () => {
  const { game, waves } = setup();
  waves.skip(); waves.reset();
  assert.equal(waves.state, 'idle'); assert.equal(waves.index, 0); assert.equal(waves.remaining, 0);
  game.enemies = undefined;
  waves.start();
  assert.doesNotThrow(() => run(game, 30, [waves]));
});

// ---------------------------------------------------------------- campaign update: new enemy types
test('new enemy types join from wave 7 on, and every loop adds hunters and a heavy', () => {
  const types = n => new Set(waveDef(n).groups.map(g => g.type));
  for (let n = 1; n <= 6; n++) for (const t of ['jammer', 'hunter', 'heavy', 'courier']) assert.ok(!types(n).has(t), `wave ${n} ${t}`);
  const later = new Set([7, 8, 9, 10, 11, 12].flatMap(n => [...types(n)]));
  for (const t of ['jammer', 'hunter', 'heavy']) assert.ok(later.has(t), t);
  assert.ok(types(N + 1).has('hunter') && types(N + 1).has('heavy'));
  const hunters = n => waveDef(n).groups.filter(g => g.type === 'hunter').reduce((a, g) => a + g.count, 0);
  assert.ok(hunters(4 * N + 1) > hunters(N + 1));
  assert.ok(waveDef(2 * N + 1).groups.find(g => g.type === 'hunter').skill > waveDef(N + 1).groups.find(g => g.type === 'hunter').skill);
});
test('new-type spawns carry a skill and survive a manager without the type (stand-in)', () => {
  const { game, waves } = setup();
  const calls = [];
  game.enemies = { list: [], aliveCount: 0, update() {}, kill() {}, spawn(type, pos, opts) { if (!['scout', 'kamikaze', 'bomber', 'splitter', 'swarmlet', 'carrier'].includes(type)) throw new Error('unknown'); calls.push([type, opts]); return { type, pos, alive: true }; } };
  for (let i = 0; i < 7; i++) waves.skip();
  run(game, 20, [waves], 0.5);
  assert.ok(waves.index >= 7);
  const heavy = calls.find(c => c[1] && c[1].skill != null);
  assert.ok(heavy, 'heavy spawned as a stand-in with skill');
});

test('a delta group flies as one squad, all at once; other groups still stream in', () => {
  const { game, waves } = setup();
  const calls = [];
  const spawn = game.enemies.spawn;
  game.enemies.spawn = (type, pos, opts) => { calls.push([type, opts, waves.index]); return spawn(type, pos, opts); };
  for (let i = 0; i < waveNo('Delta Flight'); i++) waves.skip();
  const d = calls.filter(c => c[0] === 'delta');
  assert.equal(d.length, 3, 'the whole formation at the start of the wave');
  assert.ok(d.every(c => c[1].squad && c[1].squad === d[0][1].squad));
  assert.ok(calls.filter(c => c[0] !== 'delta').every(c => c[1].squad === undefined));
});
