// Long Watch rebuild: timed raids, loop modifiers, kill-scaled repair and the personal-best table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTestGame, run } from './helpers.js';
import { createWaves, waveDef, LOOP_MODS, WAVES } from '../../src/systems/waves.js';
import { createDefense } from '../../src/systems/defense.js';
import { createScore } from '../../src/systems/score.js';
import { TUNING } from '../../src/config.js';
import { heightAt } from '../../src/world/terrain.js';

function fakeEnemies(game) {
  const list = [];
  let id = 0;
  const en = {
    list, spawned: [],
    get aliveCount() { return list.length; },
    spawn(type, pos, opts) {
      const e = { id: ++id, type, pos: pos.clone(), alive: true, opts, def: type === 'decoy' ? { decoy: true } : {}, isBoss: type === 'carrier' };
      list.push(e); en.spawned.push(e); game.events.emit('enemy:spawn', { enemy: e }); return e;
    },
    kill(e, cause) {
      const i = list.indexOf(e); if (i >= 0) list.splice(i, 1);
      e.alive = false; game.events.emit('enemy:killed', { enemy: e, cause, byPlayer: cause === 'ram' });
    },
  };
  return en;
}
function setup() {
  const game = makeTestGame({ mode: 'endless' });
  game.enemies = fakeEnemies(game);
  game.systems.defense = createDefense(game);
  game.systems.waves = createWaves(game);
  return game;
}

test('raids are timed: an unstopped raider leaves after raidTime, hunters stay', () => {
  const game = setup(), w = game.systems.waves;
  for (let i = 0; i < 6; i++) w.skip();
  const before = game.enemies.spawned.length;
  w.skip();                                               // wave 7: scouts, dive drones, hunters, a heavy
  run(game, 20, [w], 0.5);
  const scouts = game.enemies.spawned.slice(before).filter(e => e.type === 'scout');
  assert.ok(scouts.length > 0 && scouts.every(e => e.alive));
  run(game, TUNING.waves.raidTime, [w], 0.5);
  assert.ok(scouts.every(e => !e.alive), 'scouts turned for home');
  assert.ok(w.egressed >= scouts.length);
  assert.ok(game.enemies.list.some(e => e.type === 'hunter'), 'hunters do not leave');
});

test('repair at a wave clear scales with the share of that wave the pilot downed', () => {
  const repairOf = share => {
    const game = setup(), w = game.systems.waves, t = game.world.targets.find(x => x.site === 'plant');
    w.skip(); run(game, 1, [w], 0.5);
    t.hp = t.maxHp * 0.5;
    const list = [...game.enemies.list];
    list.forEach((e, i) => game.enemies.kill(e, i < list.length * share ? 'ram' : 'despawn'));
    run(game, 0.5, [w], 0.5);
    assert.equal(w.state, 'clear');
    return t.hp / t.maxHp - 0.5;
  };
  assert.equal(repairOf(0), 0);
  assert.ok(repairOf(1) > repairOf(0.34) && repairOf(0.34) > 0);
});

test('loops change the conditions: night, then a gale with a jammer, then a storm with elite hunters', () => {
  const at = loop => loop * WAVES.length + 1;               // first wave of a loop
  assert.equal(waveDef(5).loop, 0);
  assert.equal(waveDef(at(1)).mods.conditions, 'night');
  assert.ok(!waveDef(at(1)).groups.some(g => g.type === 'jammer' && g.delay === 6 && g.sector === 'any'));
  assert.equal(waveDef(at(2)).mods.conditions, 'windy');
  assert.ok(waveDef(at(2)).groups.some(g => g.type === 'jammer' && g.sector === 'any'));
  assert.ok(waveDef(at(3)).mods.elite && waveDef(at(4) + 4).mods === LOOP_MODS[3]);
  const game = setup(), w = game.systems.waves, set = [];
  game.world.setConditions = (id) => set.push(id);
  for (let i = 0; i < at(1); i++) w.skip();
  assert.equal(w.loop, 1);
  assert.deepEqual(set, ['night']);
  assert.equal(game.eventLog.filter(e => e.name === 'wave:loop').length, 1);
});

test('wave 1 sets the Long Watch site scale and the softer dive-drone damage; reset clears them', () => {
  const game = setup(), w = game.systems.waves, d = game.systems.defense;
  w.skip();
  assert.equal(d.damageScale, TUNING.waves.siteScale);
  assert.equal(d.sourceScale.kamikaze, TUNING.waves.kamikazeSite);
  w.reset();
  assert.deepEqual(d.sourceScale, {});
});

test('Long Watch personal bests: top five, furthest wave first, stored locally, recorded on game:over', () => {
  const store = new Map();
  globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  try {
    const game = setup(), score = createScore(game);
    game.systems.score = score;
    assert.deepEqual(score.longWatchBests(), []);
    for (const [wave, s] of [[4, 900], [9, 3000], [7, 2500], [9, 3500], [2, 100], [12, 6000]]) score.recordLongWatch({ wave, score: s, time: wave * 100, kills: wave * 2 });
    const b = score.longWatchBests();
    assert.equal(b.length, 5);
    assert.deepEqual(b.map(r => r.wave), [12, 9, 9, 7, 4]);
    assert.equal(b[1].score, 3500);
    assert.ok(b.every(r => typeof r.date === 'string' && r.kills >= 0 && r.time > 0));
    // persisted, and a new score system reads the table back
    assert.equal(createScore(setup()).longWatchBests().length, 5);
    // game:over in endless records the run (wave from the wave director)
    const g2 = setup(), s2 = createScore(g2); g2.systems.score = s2;
    for (let i = 0; i < 13; i++) g2.systems.waves.skip();
    g2.events.emit('game:over', { reason: 'plant' });
    assert.equal(s2.longWatchBests()[0].wave, 13);
    assert.ok(g2.eventLog.some(e => e.name === 'longwatch:record' && e.payload.place === 1));
  } finally { delete globalThis.localStorage; }
});

// ---------------------------------------------------------------- follow-up round: new types, streams, carrier
test('decoys, tether pairs and a runner join the loop tables from wave 5, with capped counts and skills', () => {
  const groups = (n, type) => waveDef(n).groups.filter(g => g.type === type);
  for (let n = 1; n <= 4; n++) for (const t of ['decoy', 'tether', 'runner']) assert.equal(groups(n, t).length, 0, `wave ${n} ${t}`);
  for (let n = 5; n <= 48; n++) {
    const def = waveDef(n), bombers = groups(n, 'bomber').reduce((a, g) => a + g.count, 0);
    const decoys = groups(n, 'decoy').reduce((a, g) => a + g.count, 0);
    if (decoys) assert.ok(bombers > 0 && decoys >= bombers && decoys <= 2 * bombers, `wave ${n}: ${decoys} decoys for ${bombers} bombers`);
    for (const g of groups(n, 'decoy')) assert.ok(g.skill >= 0.3 && g.skill <= 1);
    for (const g of groups(n, 'tether')) assert.ok(g.count <= 2 && g.skill >= 0.3 && g.skill <= 0.8, `wave ${n} tether`);
    assert.ok(groups(n, 'runner').reduce((a, g) => a + g.count, 0) <= 1, `wave ${n} runner`);
    if (n < 7) assert.equal(groups(n, 'runner').length, 0);
    assert.ok(def.groups.every(g => g.sector));
  }
  assert.ok([5, 10].every(n => groups(n, 'tether').length) && groups(12, 'tether')[0].count === 2);
  assert.ok(groups(7, 'runner').length && groups(11, 'runner').length);
});

function setupTyped(withRoute) {
  const game = setup();
  if (withRoute) game.world.routes = { convoy: [{ x: 300, y: 20, z: 300 }, { x: 0, y: 20, z: 0 }].map(p => pos(p)) };
  return game;
}
const pos = p => ({ x: p.x, y: p.y, z: p.z, clone() { return { ...this }; } });

test('decoys come in off the bombers\' bearing and never count toward a wave (met, downed, alive)', () => {
  const game = setupTyped(), w = game.systems.waves;
  for (let i = 0; i < 7; i++) w.skip();
  const before = game.enemies.spawned.length;
  w.skip();                                                 // wave 8: two bombers, two decoys
  assert.equal(w.index, 8);
  run(game, 8, [w], 0.5);
  const bomber = game.enemies.list.find(e => e.type === 'bomber'), decoys = game.enemies.list.filter(e => e.type === 'decoy');
  assert.ok(bomber && decoys.length === 2);
  const brg = e => Math.atan2(e.pos.x, -e.pos.z);
  for (const d of decoys) {
    let off = Math.abs(brg(d) - brg(bomber)) * 180 / Math.PI; if (off > 180) off = 360 - off;
    assert.ok(off > 50 && off < 130, `decoy ${off.toFixed(0)} deg off the bomber`);
  }
  assert.equal(w.spawnedThis, game.enemies.spawned.slice(before).filter(e => e.type !== 'decoy').length, 'decoys are not met');
  game.enemies.kill(decoys[0], 'ram');
  assert.equal(w.killsThis, 0, 'a decoy kill is not a wave kill');
  run(game, 60, [w], 0.5);
  for (const e of [...game.enemies.list]) if (e.type !== 'decoy') game.enemies.kill(e, 'ram');
  run(game, 0.5, [w], 0.5);
  assert.equal(w.state, 'clear', 'the decoy left alive does not hold the wave open');
  assert.ok(!game.enemies.list.some(e => e.type === 'decoy'), 'leftover decoys are cleared with the wave');
  assert.equal(game.eventLog.filter(e => e.name === 'wave:start').pop().payload.count, waveDef(8).groups.reduce((a, g) => a + (g.type === 'decoy' ? 0 : g.count), 0));
});

test('raider groups stream in from wave 2; the runner comes down the convoy road about 9 m up', () => {
  const game = setupTyped(true), w = game.systems.waves;
  w.skip(); game.enemies.list.slice().forEach(e => game.enemies.kill(e, 'ram')); run(game, 0.5, [w], 0.5);
  w.skip();                                                 // wave 2
  const scouts = () => game.enemies.spawned.filter(e => e.type === 'scout').length;
  const s0 = scouts();
  run(game, TUNING.waves.streamGap + 0.5, [w], 0.5);
  assert.equal(scouts() - s0, 1, 'one more scout a stream gap later');
  for (let i = 0; i < 5; i++) w.skip();                     // wave 7: the runner at +24 s
  run(game, 25, [w], 0.5);
  const r = game.enemies.spawned.find(e => e.type === 'runner');
  assert.ok(r, 'runner spawned');
  assert.equal(r.opts.route, game.world.routes.convoy);
  const h = (game.world.surfaceAt || game.world.heightAt || heightAt)(300, 300);
  assert.ok(Math.abs(r.pos.y - h - 9) < 0.01 && r.pos.x === 300);
  const g2 = setupTyped(false), w2 = g2.systems.waves;      // no road: the wave goes on without it
  for (let i = 0; i < 7; i++) w2.skip();
  assert.doesNotThrow(() => run(g2, 30, [w2], 0.5));
  assert.ok(!g2.enemies.spawned.some(e => e.type === 'runner'));
});

test('carrier: slower in the first loop, a stripped pod silences its launches, a kill repairs every standing building', () => {
  const game = setupTyped(), w = game.systems.waves;
  for (let i = 0; i < 6; i++) w.skip();                     // wave 6: carrier
  const c = game.enemies.list.find(e => e.type === 'carrier');
  assert.ok(c);
  c.def = { speed: 10 }; c.kTimer = 2; c.pTimer = 3; c.hTimer = 1;   // (the fake manager has no carrier def: re-tame it)
  const pod = { type: 'carrierPod', parent: c, alive: true, def: { attached: true } };
  game.events.emit('enemy:killed', { enemy: pod, cause: 'ram', byPlayer: true });
  assert.equal(c.kTimer, TUNING.waves.podSilence); assert.equal(c.pTimer, TUNING.waves.podSilence); assert.equal(c.hTimer, TUNING.waves.podSilence);
  const ts = game.world.targets.filter(t => t.maxHp > 0);
  for (const t of ts) t.hp = t.maxHp * 0.3;
  const dead = ts[0]; dead.alive = false;
  game.enemies.kill(c, 'ram');
  for (const t of ts.slice(1)) assert.ok(Math.abs(t.hp / t.maxHp - (0.3 + TUNING.waves.carrierRepair)) < 1e-9);
  assert.ok(Math.abs(dead.hp / dead.maxHp - 0.3) < 1e-9, 'destroyed buildings stay down');
  assert.equal(w.carriersDown, 1);
  assert.ok(game.eventLog.some(e => e.name === 'wave:carrierdown'));
});

test('the first loop\'s carrier transits slower (carrierApproach); later loops at full speed', () => {
  const speedAt = n => {
    const game = setup(), w = game.systems.waves, en = game.enemies, spawn = en.spawn;
    en.spawn = (type, p, o) => { const e = spawn(type, p, o); if (type === 'carrier') e.def = { speed: 10 }; return e; };
    for (let i = 0; i < n; i++) w.skip();
    return game.enemies.list.find(e => e.type === 'carrier').def.speed;
  };
  assert.ok(Math.abs(speedAt(6) - 10 * TUNING.waves.carrierApproach) < 1e-9);
  assert.equal(speedAt(WAVES.length + 6), 10);
});

test('a carrier stripped of every pod stays on station past its raid time (exposedStay), then leaves', () => {
  const game = setup(), w = game.systems.waves;
  for (let i = 0; i < 6; i++) w.skip();
  const c = game.enemies.list.find(e => e.type === 'carrier');
  c.children = [{}, {}]; c.podsAlive = 2;
  run(game, 140, [w], 0.5);
  c.podsAlive = 0;                                         // stripped late in its raid
  run(game, TUNING.waves.exposedStay - 10, [w], 0.5);      // past its raid time and the wave's safety timeout
  assert.ok(c.alive, 'the open core waits for the kill');
  assert.equal(w.index, 6);
  run(game, 15, [w], 0.5);
  assert.ok(!c.alive, 'and leaves in the end');
});

test('a map with a sea approach (world.routes.sea) brings the carrier in along it; without one it uses the ring', () => {
  const game = setup(), w = game.systems.waves;
  game.world.routes = { sea: [{ x: -300, y: 30, z: 1250 }, { x: 0, y: 10, z: 560 }, { x: 120, y: 12, z: 170 }].map(p => pos(p)) };
  for (let i = 0; i < 6; i++) w.skip();                     // wave 6: Carrier Inbound
  assert.equal(w.index, 6);
  run(game, 1, [w], 0.5);
  const c = game.enemies.spawned.find(e => e.type === 'carrier');
  assert.ok(c, 'carrier spawned');
  assert.equal(c.opts.route, game.world.routes.sea);
  assert.ok(c.pos.x === -300 && c.pos.z === 1250, 'at the start of the sea route');
  const g2 = setup(), w2 = g2.systems.waves;
  for (let i = 0; i < 6; i++) w2.skip();
  run(g2, 1, [w2], 0.5);
  const c2 = g2.enemies.spawned.find(e => e.type === 'carrier');
  assert.ok(c2 && !c2.opts?.route, 'the valley keeps its spawn ring');
});
