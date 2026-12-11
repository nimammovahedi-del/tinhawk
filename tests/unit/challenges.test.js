import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame, addWorldApi, makeFakeEnemies } from './helpers.js';
import { createMissionDirector } from '../../src/missions/director.js';
import { CHALLENGES, missionById } from '../../src/missions/missions.js';
import { createCampaign } from '../../src/missions/campaign.js';
import { createDefense } from '../../src/systems/defense.js';
import { createScore } from '../../src/systems/score.js';
import { createSignal } from '../../src/systems/signal.js';
import { createWaves } from '../../src/systems/waves.js';

function setup(id, seed = 77) {
  const game = makeTestGame({ mode: 'campaign' });
  addWorldApi(game);
  game.enemies = makeFakeEnemies(game);
  game.systems.defense = createDefense(game);
  game.systems.score = createScore(game);
  game.systems.signal = createSignal(game);
  game.systems.waves = createWaves(game);
  game.systems.battery = { capacityScale: 1, level: 1, capacity: 1000, mah: 0 };
  const mission = createMissionDirector(game);
  game.mission = mission;
  mission.start(id, { seed });
  return { game, mission };
}
function step(game, seconds, dt = 0.1) {
  for (let t = 0; t < seconds - 1e-9; t += dt) {
    game.time.now += dt;
    game.mission.update(dt); game.systems.defense.update(dt); game.systems.signal.update(dt); game.systems.score.update(dt);
  }
}
function takeoff(game) { game.events.emit('player:armed', {}); game.events.emit('player:takeoff', { pad: game.world.pads[0] }); game.events.emit('player:launch', { pad: game.world.pads[0], index: 0 }); }
/** Launched and the card's first phase running, with its first enemies out. */
function flying(id, seconds = 30) { const s = setup(id); takeoff(s.game); step(s.game, seconds); return s; }

test('eleven challenge cards are registered with the fields the menu and the director need', () => {
  assert.equal(CHALLENGES.length, 11);
  assert.deepEqual(CHALLENGES.map(c => c.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10', 'c11']);
  for (const c of CHALLENGES) {
    assert.equal(c.kind, 'challenge', c.id);
    assert.equal(missionById(c.id), c);
    assert.ok(c.name && c.tagline && c.rule && c.rule.length <= 60, `${c.id} rule "${c.rule}"`);
    assert.ok(c.briefing.length >= 2 && c.rules?.win && c.rules.lose.length && c.rules.length, c.id);
    assert.ok(c.limit >= 150 && c.limit <= 180, `${c.id} limit ${c.limit}`);
    assert.ok(c.pads.length >= 1 && c.conditions && c.airframes >= 1, c.id);
    assert.ok(typeof c.stat === 'function' && typeof c.rateTime === 'function', c.id);
    assert.ok(c.medals.bronze < c.medals.silver && c.medals.silver < c.medals.gold && c.medals.gold <= c.ratingMax, `${c.id} ${JSON.stringify(c.medals)} max ${c.ratingMax}`);
    for (const o of c.objectives) assert.ok(o.text.length <= 34, `${c.id} objective "${o.text}"`);
    assert.ok(c.objectives.some(o => o.kind === 'primary') && c.objectives.some(o => o.kind === 'bonus'), c.id);
    for (const t of Object.values(c.tips || {})) assert.ok(t.length > 25 && /\.$/.test(t), `${c.id} tip "${t}"`);
  }
});

test('radio lines of every card stay under 90 characters', () => {
  for (const c of CHALLENGES) {
    const { game } = flying(c.id, 60);
    for (const e of game.eventLog.filter(x => x.name === 'mission:comms')) assert.ok(e.payload.text.length <= 90, `${c.id}: "${e.payload.text}"`);
  }
});

test('c1: a ram that does not kill ends the card', () => {
  const { game, mission } = flying('c1', 20);
  const e = game.enemies.list.find(x => x.tag === 'sweep');
  assert.ok(e, 'scouts are out');
  game.events.emit('ram', { enemy: e, killed: false, speed: 30 });
  assert.equal(mission.state, 'failed'); assert.equal(mission.result.reason, 'rule');
  assert.ok(mission.result.tip && /boost/i.test(mission.result.tip));
});

test('c2: boosting ends the card; the same flight without boost does not', () => {
  let s = flying('c2', 10);
  assert.equal(s.mission.state, 'active');
  s.game.player.boosting = true; step(s.game, 0.2);
  assert.equal(s.mission.state, 'failed'); assert.equal(s.mission.result.reason, 'rule');
});

test('c3: landing after takeoff ends the card', () => {
  const { game, mission } = flying('c3', 10);
  game.events.emit('player:landed', { pad: game.world.pads[0], speed: 1, quality: 0.9 });
  assert.equal(mission.state, 'failed'); assert.equal(mission.result.reason, 'rule');
});

test('c4: time above 30 m is added to the course time', () => {
  const { game, mission } = flying('c4', 5);
  const p = game.player;
  // fly every ring (two of them with a second high in between)
  for (let i = 0; i < 8; i++) {
    const g = mission.markers.find(m => m.kind === 'gate');
    assert.ok(g, `ring ${i + 1} marked`);
    if (i === 3) { p.pos.set(g.pos.x, g.pos.y + 200, g.pos.z); step(game, 2); }
    p.prevPos.copy(g.pos).add(new THREE.Vector3(-5, 0, 0)); p.pos.copy(g.pos).add(new THREE.Vector3(5, 0, 0));
    step(game, 0.5);
  }
  step(game, 3);
  assert.equal(mission.state, 'complete');
  assert.ok(mission.script.vars.penalty >= 1.8, `penalty ${mission.script.vars.penalty}`);
  assert.equal(mission.result.objectives.find(o => o.id === 'low').state, 'failed');
  assert.match(mission.result.stat, /high/);
});

test('c5: the courier escaping ends the card', () => {
  const { game, mission } = flying('c5', 15);
  const e = game.enemies.list.find(x => x.tag === 'runner');
  assert.ok(e, 'courier out');
  game.events.emit('enemy:escaped', { enemy: e });
  assert.equal(mission.state, 'failed'); assert.equal(mission.result.reason, 'escaped');
});

test('c6: a hit during a committed hunter run ends the card; three misses win it', () => {
  let s = flying('c6', 10);
  let e = s.game.enemies.list.find(x => x.tag === 'bull');
  assert.ok(e, 'hunter out');
  s.game.events.emit('enemy:lockon', { enemy: e });
  s.game.player.hull -= 20; step(s.game, 0.2);
  assert.equal(s.mission.state, 'failed'); assert.equal(s.mission.result.reason, 'rule');
  s = flying('c6', 10);
  e = s.game.enemies.list.find(x => x.tag === 'bull');
  for (let i = 0; i < 3; i++) { s.game.events.emit('enemy:lockon', { enemy: e }); step(s.game, 8); }
  step(s.game, 3);
  assert.equal(s.mission.state, 'complete');
  assert.match(s.mission.result.stat, /3 misses/);
});

test('c7: seven of the pack through ends the card', () => {
  const { game, mission } = flying('c7', 20);
  const pack = game.enemies.list.filter(x => x.tag === 'pack');
  assert.equal(pack.length, 16);
  for (let i = 0; i < 7; i++) game.enemies.kill(pack[i], 'impact');
  assert.equal(mission.state, 'failed'); assert.equal(mission.result.reason, 'rule');
});

test('c8: the battery fails over the marker; landing on another pad fails, on FARM STRIP wins', () => {
  const run = padId => {
    const s = flying('c8', 5), p = s.game.player, V = s.mission.script.vars;
    p.pos.set(V.spot.x, 400, V.spot.z); step(s.game, 0.5);
    assert.equal(V.cut, true, 'cut over the marker');
    assert.ok(s.game.systems.battery.level < 0.1);
    assert.ok(s.mission.markers.some(m => m.kind === 'land'));
    const pad = s.game.world.allPads.find(q => q.id === padId) || { id: padId };
    s.game.events.emit('player:landed', { pad, speed: 1, quality: 0.9 });
    step(s.game, 3);
    return s.mission;
  };
  const bad = run('pad-a');
  assert.equal(bad.state, 'failed'); assert.equal(bad.result.reason, 'rule');
  const good = run('pad-d');
  assert.equal(good.state, 'complete'); assert.match(good.result.stat, /left/);
});

test('c9: downing a tether drone before its link is cut ends the card; after a fly-through it counts', () => {
  let s = flying('c9', 12);
  let e = s.game.enemies.list.find(x => x.tag === 't0');
  assert.ok(e, 'first pair out');
  s.game.enemies.kill(e, 'ram');
  assert.equal(s.mission.state, 'failed'); assert.equal(s.mission.result.reason, 'rule');
  assert.match(s.mission.result.text || s.mission.result.reasonText || JSON.stringify(s.mission.result), /link/);
  s = flying('c9', 12);
  e = s.game.enemies.list.find(x => x.tag === 't0');
  e.reelUntil = s.game.time.now + 3; step(s.game, 0.2);
  assert.equal(s.mission.script.vars.pairs[0].cut, true, 'the fly-through is seen');
  s.game.enemies.kill(e, 'ram'); step(s.game, 0.2);
  assert.equal(s.mission.state, 'active');
  assert.equal(s.mission.script.vars.k, 1);
});

test('c10: popping a decoy while its bomber flies ends the card; after the bomber it does not', () => {
  let s = flying('c10', 12);
  const d = s.game.enemies.list.filter(x => x.tag === 'd0'), b = s.game.enemies.list.find(x => x.tag === 'b0');
  assert.equal(d.length, 1); assert.ok(b, 'bomber out');
  s.game.enemies.kill(d[0], 'ram');
  assert.equal(s.mission.state, 'failed'); assert.equal(s.mission.result.reason, 'rule');
  s = flying('c10', 12);
  s.game.enemies.kill(s.game.enemies.list.find(x => x.tag === 'b0'), 'ram');
  s.game.enemies.kill(s.game.enemies.list.find(x => x.tag === 'd0'), 'ram'); step(s.game, 0.2);
  assert.equal(s.mission.state, 'active');
  assert.equal(s.mission.script.vars.chaff, 1);
  step(s.game, 15);
  assert.equal(s.game.enemies.list.filter(x => x.tag === 'd1').length, 2, 'raid two brings two decoys');
});

test('c11: a runner across the bridge ends the card; one stopped short counts with its margin', () => {
  let s = flying('c11', 10);
  const V = s.mission.script.vars;
  let r = s.game.enemies.list.find(x => x.tag === 'r0');
  assert.ok(r && V.path && V.sB > 100, 'runner out on the road');
  V.path.sample(V.sB + 20, r.pos); step(s.game, 0.2);
  assert.equal(s.mission.state, 'failed'); assert.equal(s.mission.result.reason, 'rule');
  s = flying('c11', 10);
  const W = s.mission.script.vars;
  r = s.game.enemies.list.find(x => x.tag === 'r0');
  W.path.sample(W.sB - 400, r.pos); step(s.game, 0.2);
  s.game.enemies.kill(r, 'ram'); step(s.game, 0.2);
  assert.equal(s.mission.state, 'active'); assert.equal(W.k, 1);
  assert.ok(Math.abs(W.margin - 400) < 30, `margin ${W.margin}`);
});

test('campaign.challenges(): locked until First Light is done, then listed with best results', () => {
  const store = { d: {}, getItem(k) { return this.d[k] ?? null; }, setItem(k, v) { this.d[k] = v; } };
  const c = createCampaign({ unlockAll: false, storage: store });
  let list = c.challenges();
  assert.equal(list.length, 11);
  const keys = ['id', 'name', 'rule', 'tagline', 'length', 'unlocked', 'lockText', 'medal', 'medals', 'best', 'bestRating', 'bestTime', 'bestStat', 'attempts', 'done'];
  for (const r of list) { for (const k of keys) assert.ok(k in r, `${r.id} has ${k}`); assert.equal(r.unlocked, false); assert.ok(r.lockText); }
  c.record({ missionId: 'm1', success: true, medal: 'bronze', rating: 5000, score: 1 });
  c.record({ missionId: 'c4', success: true, medal: 'silver', rating: 3900, score: 900, time: 70, stat: '1:05 (+0 s high)' });
  list = c.challenges();
  const c4 = list.find(r => r.id === 'c4');
  assert.equal(c4.unlocked, true); assert.equal(c4.medal, 'silver'); assert.equal(c4.bestStat, '1:05 (+0 s high)'); assert.equal(c4.attempts, 1); assert.equal(c4.done, true);
});
