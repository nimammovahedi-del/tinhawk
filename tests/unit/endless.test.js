// Long Watch rebuild: timed raids, loop modifiers, kill-scaled repair and the personal-best table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTestGame, run } from './helpers.js';
import { createWaves, waveDef, LOOP_MODS } from '../../src/systems/waves.js';
import { createDefense } from '../../src/systems/defense.js';
import { createScore } from '../../src/systems/score.js';
import { TUNING } from '../../src/config.js';

function fakeEnemies(game) {
  const list = [];
  let id = 0;
  const en = {
    list, spawned: [],
    get aliveCount() { return list.length; },
    spawn(type, pos, opts) {
      const e = { id: ++id, type, pos: pos.clone(), alive: true, opts, def: {}, isBoss: type === 'carrier' };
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
  for (let i = 0; i < 5; i++) w.skip();
  const before = game.enemies.spawned.length;
  w.skip();                                               // wave 6: scouts, dive drones, hunters, a heavy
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
  assert.equal(waveDef(5).loop, 0);
  assert.equal(waveDef(11).mods.conditions, 'night');
  assert.ok(!waveDef(11).groups.some(g => g.type === 'jammer' && g.delay === 6 && g.sector === 'any'));
  assert.equal(waveDef(21).mods.conditions, 'windy');
  assert.ok(waveDef(21).groups.some(g => g.type === 'jammer' && g.sector === 'any'));
  assert.ok(waveDef(31).mods.elite && waveDef(45).mods === LOOP_MODS[3]);
  const game = setup(), w = game.systems.waves, set = [];
  game.world.setConditions = (id) => set.push(id);
  for (let i = 0; i < 11; i++) w.skip();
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
