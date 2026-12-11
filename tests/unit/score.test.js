import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame, run } from './helpers.js';
import { createScore } from '../../src/systems/score.js';

function setup() {
  const game = makeTestGame();
  const score = createScore(game);
  game.systems.score = score;
  return { game, score };
}
const far = new THREE.Vector3(-1000, 300, -1000);
function kill(game, type, opts = {}) {
  const enemy = { type, def: opts.def, pos: (opts.pos || far).clone(), alive: false };
  game.events.emit('enemy:killed', { enemy, cause: 'ram', pos: enemy.pos, byPlayer: opts.byPlayer ?? true });
}
const adds = game => game.eventLog.filter(e => e.name === 'score:add').map(e => e.payload);

test('kill awards def.score, falls back to a table by type', () => {
  const { game, score } = setup();
  kill(game, 'scout', { def: { score: 120, name: 'Scout' } });
  assert.equal(score.score, 120);
  assert.equal(score.kills, 1);
  const a = adds(game)[0];
  assert.equal(a.points, 120); assert.equal(a.label, 'SCOUT'); assert.equal(a.combo, 1);
  assert.ok(a.pos instanceof THREE.Vector3);
  const s2 = setup();
  kill(s2.game, 'carrier');
  assert.ok(s2.score.score > 500);
  const s3 = setup();
  kill(s3.game, 'mystery');
  assert.equal(s3.score.score, 100);
});

test('kills not by the player are ignored', () => {
  const { game, score } = setup();
  kill(game, 'scout', { byPlayer: false });
  assert.equal(score.score, 0); assert.equal(score.kills, 0); assert.equal(adds(game).length, 0);
});

test('combo steps up on consecutive kills and caps at 8', () => {
  const { game, score } = setup();
  const seen = [];
  for (let i = 0; i < 10; i++) { kill(game, 'scout', { def: { score: 100 } }); seen.push(score.combo); run(game, 1, [score]); }
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7, 8, 8, 8]);
  assert.equal(score.comboTimer > 0.5, true);
  assert.equal(adds(game)[2].points, 300);
  assert.equal(score.score, 100 * (1 + 2 + 3 + 4 + 5 + 6 + 7 + 8 + 8 + 8));
});

test('combo timer counts down and the combo expires after the window', () => {
  const { game, score } = setup();
  kill(game, 'scout'); kill(game, 'scout');
  assert.equal(score.combo, 2);
  assert.equal(score.comboTimer, 1);
  run(game, 2, [score]);
  assert.ok(Math.abs(score.comboTimer - 0.5) < 0.02);
  run(game, 2.1, [score]);
  assert.equal(score.combo, 1); assert.equal(score.comboTimer, 0);
  kill(game, 'scout');
  assert.equal(score.combo, 1, 'chain restarted');
});

test('kill inside the window refreshes the timer', () => {
  const { game, score } = setup();
  kill(game, 'scout'); run(game, 3, [score]); kill(game, 'scout'); run(game, 3, [score]);
  assert.equal(score.combo, 2);
});

test('player drone destroyed resets combo and counts lost drones', () => {
  const { game, score } = setup();
  kill(game, 'scout'); kill(game, 'scout');
  game.events.emit('player:destroyed', { cause: 'ram', pos: far });
  assert.equal(score.combo, 1); assert.equal(score.comboTimer, 0);
  assert.equal(score.stats.lostDrones, 1);
});

test('boosted ram bonus and ram stats', () => {
  const { game, score } = setup();
  game.events.emit('ram', { enemy: {}, pos: far, speed: 30, damage: 1, killed: true, boosted: false });
  assert.equal(score.score, 0);
  game.events.emit('ram', { enemy: {}, pos: far, speed: 40, damage: 2, killed: true, boosted: true });
  assert.equal(score.stats.rams, 2); assert.equal(score.stats.boostedRams, 1);
  assert.ok(score.score > 0);
  assert.equal(adds(game)[0].label, 'BOOST RAM');
});

test('last-second bonus when the kill happens near an alive target only', () => {
  const { game, score } = setup();
  const house = game.world.targets.find(t => t.id === 'house-1');
  const near = house.pos.clone().add(new THREE.Vector3(house.radius + 10, 20, 0));
  kill(game, 'kamikaze', { def: { score: 150 }, pos: near });
  const labels = adds(game).map(a => a.label);
  assert.ok(labels.includes('LAST SECOND'));
  assert.ok(score.score > 150);
  const s2 = setup();
  kill(s2.game, 'kamikaze', { def: { score: 150 }, pos: far });
  assert.equal(s2.score.score, 150);
  // destroyed targets do not count; kill right on top of dead ones elsewhere too
  const s3 = setup();
  for (const t of s3.game.world.targets) t.alive = false;
  kill(s3.game, 'kamikaze', { def: { score: 150 }, pos: near });
  assert.equal(s3.score.score, 150);
});

test('wave clear bonus scales with average integrity', () => {
  const a = setup(), b = setup();
  a.game.events.emit('wave:clear', { index: 3, integrity: { village: 1, plant: 1, relay: 1 } });
  b.game.events.emit('wave:clear', { index: 3, integrity: { village: 0.5, plant: 0.5, relay: 0.5 } });
  assert.ok(a.score.score > 0);
  assert.ok(Math.abs(b.score.score * 2 - a.score.score) <= 1);
  assert.equal(a.score.stats.wavesCleared, 1);
  assert.equal(adds(a.game)[0].label, 'WAVE CLEAR');
  assert.equal(adds(a.game)[0].pos, null);
});

test('stats by type and time; time only counts while playing', () => {
  const { game, score } = setup();
  kill(game, 'scout'); kill(game, 'scout'); kill(game, 'bomber');
  assert.deepEqual(score.stats.byType, { scout: 2, bomber: 1 });
  run(game, 2, [score]);
  game.state = 'paused'; run(game, 2, [score]);
  assert.ok(Math.abs(score.stats.time - 2) < 0.05);
});

test('best tracks the highest score and reset clears the run', () => {
  const { game, score } = setup();
  kill(game, 'carrier');
  const s = score.score;
  assert.equal(score.best, s);
  score.reset();
  assert.equal(score.score, 0); assert.equal(score.kills, 0); assert.equal(score.combo, 1);
  assert.deepEqual(score.stats.byType, {});
  assert.equal(score.best, s);
  kill(game, 'scout');
  assert.equal(score.best, s);
});

test('localStorage is optional and guarded; persisted best is used when present', () => {
  assert.equal(typeof localStorage, 'undefined');
  const { game, score } = setup();
  assert.doesNotThrow(() => { game.events.emit('game:over', { reason: 'plant' }); score.save(); });
  const mem = {};
  globalThis.localStorage = { getItem: k => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; } };
  try {
    mem['fpv-interceptor-best'] = '4321';
    const g2 = makeTestGame(); const s2 = createScore(g2);
    assert.equal(s2.best, 4321);
    g2.events.emit('enemy:killed', { enemy: { type: 'carrier', pos: far }, byPlayer: true, pos: far });
    g2.events.emit('game:over', { reason: 'village' });
    assert.equal(mem['fpv-interceptor-best'], String(s2.score >= 4321 ? s2.score : 4321));
    globalThis.localStorage = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
    assert.doesNotThrow(() => createScore(makeTestGame()).save());
  } finally { delete globalThis.localStorage; }
});

// ---------------------------------------------------------------- campaign update
import { medalFor, betterMedal } from '../../src/systems/score.js';
test('skill:bonus adds points with the combo and counts by kind', () => {
  const game = makeTestGame();
  const score = createScore(game);
  game.events.emit('skill:bonus', { kind: 'underbridge', points: 250, label: 'Under the bridge', pos: new THREE.Vector3() });
  assert.equal(score.score, 250);
  assert.equal(score.stats.skillPoints, 250);
  assert.equal(score.stats.skillByKind.underbridge, 1);
  const add = game.eventLog.filter(e => e.name === 'score:add').at(-1).payload;
  assert.equal(add.label, 'UNDER THE BRIDGE');
  game.events.emit('skill:bonus', { kind: 'x', points: 0 });
  assert.equal(score.score, 250);
  game.events.emit('ram:deflect', {}); assert.equal(score.stats.deflects, 1);
});
test('medalFor thresholds and betterMedal', () => {
  const m = { bronze: 100, silver: 200, gold: 300 };
  assert.equal(medalFor(99, m), null); assert.equal(medalFor(100, m), 'bronze'); assert.equal(medalFor(250, m), 'silver'); assert.equal(medalFor(300, m), 'gold');
  assert.equal(medalFor(1000, null), null);
  assert.equal(betterMedal('silver', 'bronze'), 'silver'); assert.equal(betterMedal(null, 'gold'), 'gold'); assert.equal(betterMedal(null, null), null);
});
test('campaign runs do not touch the endless best score', () => {
  const game = makeTestGame({ mode: 'campaign' });
  const score = createScore(game);
  const best = score.best;
  score.award(99999, 'OBJECTIVE');
  assert.equal(score.best, best);
});
test('extendCombo: skill rewards stretch a live combo window, never start one', () => {
  const game = makeTestGame();
  const score = createScore(game);
  assert.equal(score.extendCombo(2), false, 'no combo to extend');
  const e = { type: 'scout', pos: new THREE.Vector3(), def: { score: 100 } };
  game.events.emit('enemy:killed', { enemy: e, byPlayer: true, cause: 'ram', pos: e.pos });
  score.update(3);
  assert.ok(score.extendCombo(3));
  score.update(3);
  game.events.emit('enemy:killed', { enemy: e, byPlayer: true, cause: 'ram', pos: e.pos });
  assert.equal(score.combo, 2, 'the extension kept the chain alive past the normal window');
  assert.ok(score.comboTimer <= 1);
});
