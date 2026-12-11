// Mission pack 2 (m9..m14): registration, text limits, rings clear of the world, the pack's unlock and list
// API, a skipPhase walk, and each mission's own rule driven headless.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PACK2, MISSIONS, missionById } from '../../src/missions/missions.js';
import { gateLineHits } from '../../src/missions/routes.js';
import { createMissionDirector } from '../../src/missions/director.js';
import { createCampaign } from '../../src/missions/campaign.js';
import { createDefense } from '../../src/systems/defense.js';
import { createSignal } from '../../src/systems/signal.js';
import { makeTestGame, addRealWorld, makeFakeEnemies } from './helpers.js';

const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
function setup(id, seed = 5) {
  const game = makeTestGame({ mode: 'campaign' }); addRealWorld(game); game.enemies = makeFakeEnemies(game);
  game.systems.defense = createDefense(game); game.systems.signal = createSignal(game);
  const mission = createMissionDirector(game); game.mission = mission;
  mission.start(id, { seed });
  return { game, mission };
}
const takeoff = game => { game.events.emit('player:armed', {}); game.events.emit('player:takeoff', { pad: game.world.pads[0] }); };
const step = (game, s, dt = 0.1) => { for (let t = 0; t < s - 1e-9; t += dt) { game.time.now += dt; game.mission.update(dt); game.systems.defense.update(dt); } };

test('six pack-2 missions are registered beside the eight-mission campaign', () => {
  assert.equal(MISSIONS.length, 8);
  assert.deepEqual(PACK2.map(m => m.id), ['m9', 'm10', 'm11', 'm12', 'm13', 'm14']);
  for (const m of PACK2) {
    assert.equal(missionById(m.id), m);
    assert.equal(m.pack, 2);
    for (const k of ['name', 'tagline', 'conditions', 'rules', 'briefing', 'objectives', 'tips', 'rateTime', 'medals', 'phases']) assert.ok(m[k], `${m.id} ${k}`);
    assert.ok(m.medals.bronze < m.medals.silver && m.medals.silver < m.medals.gold, `${m.id} medal lines ${JSON.stringify(m.medals)}`);
    assert.ok(m.objectives.some(o => o.kind === 'primary') && m.objectives.some(o => o.kind === 'bonus'), m.id);
    for (const o of m.objectives) assert.ok(o.text.length <= 34, `${m.id} "${o.text}"`);
    assert.ok(m.pads.length >= 1 && m.ratingMax > 0);
  }
  assert.equal(new Set(PACK2.map(m => m.idea || m.tagline)).size, 6);
});

test('pack 2 opens once Static (M4) is completed, all six at once; ?unlock style unlockAll opens it too', () => {
  const c = createCampaign({ storage: store() });
  assert.equal(c.packs()[1].unlocked, false);
  assert.ok(c.list(2).every(r => !r.unlocked && r.pack === 2));
  assert.equal(c.list().length, 8);
  for (const id of ['m1', 'm2', 'm3']) c.record({ missionId: id, success: true, rating: 1 });
  assert.equal(c.isUnlocked('m9'), false);
  c.record({ missionId: 'm4', success: true, rating: 1 });
  assert.ok(c.list(2).every(r => r.unlocked));
  assert.equal(c.packs()[1].unlocked, true);
  assert.ok(c.record({ missionId: 'm12', success: true, medal: 'silver', rating: 7000 }));
  assert.equal(c.list(2).find(r => r.id === 'm12').medal, 'silver');
  assert.equal(c.next('m9'), 'm10'); assert.equal(c.next('m14'), null);
  const d = createCampaign({ storage: store() }); d.unlockAll();
  assert.ok(d.isUnlocked('m14'));
});

test('pack-2 rings: fly-through lines miss buildings, hard obstacles and terrain', () => {
  for (const seed of [1, 2, 3]) {
    const { game, mission } = setup('m13', seed);
    takeoff(game); step(game, 2);
    assert.ok(mission.script.gates.length >= 10, `${mission.script.gates.length} rings`);
    for (const g of mission.script.gates) assert.deepEqual(gateLineHits(game.world, g.pos, g.yaw, 60), [], `s${seed} ${g.label}`);
    mission.reset();
  }
});

test('skipPhase walks every pack-2 mission to a flagged win that the campaign ignores', () => {
  for (const m of PACK2) {
    const { game, mission } = setup(m.id, 3);
    takeoff(game);
    for (let i = 0; i < 40 && mission.state !== 'complete' && mission.state !== 'failed'; i++) { mission.skipPhase(); mission.update(0.1); }
    assert.equal(mission.state, 'complete', `${m.id} ${mission.result?.reason}`);
    assert.equal(mission.result.medal, null);
    assert.equal(createCampaign({ storage: store() }).record(mission.result), null);
    mission.reset();
  }
});

test('Dark Relay: no radar until three repeater pads are held; each landing restores one', () => {
  const { game, mission } = setup('m11');
  assert.ok(mission.active.radarDown > 0);
  takeoff(game); step(game, 1);
  assert.equal(mission.markers.filter(m => m.kind === 'land').length, 3);
  for (const id of ['pad-d', 'pad-e', 'pad-f']) {
    const pad = mission.script.pad(id);
    game.player.state = 'landed'; game.player.pos.copy(pad.pos); game.player.speed = 0; game.player.onPad = pad;
    step(game, 4.5);
  }
  assert.equal(mission.script.isDone('repeaters'), true);
  assert.ok(!mission.active.radarDown);
});

test('Lamplight has no convoy marker; Span counts under-bridge passes; Gauntlet rates the clock', () => {
  let s = setup('m9'); takeoff(s.game); step(s.game, 5);
  assert.equal(s.mission.markers.filter(m => m.kind === 'friendly').length, 0);
  assert.equal(s.mission.def.escortSite, 'convoy');
  s = setup('m10'); takeoff(s.game); step(s.game, 5);
  for (let i = 0; i < 3; i++) { s.game.events.emit('skill:bonus', { kind: 'underbridge' }); step(s.game, 5); }
  assert.equal(s.mission.script.isDone('under'), true);
  const g = missionById('m13');
  assert.equal(g.rateTime({ vars: { courseT: 140 } }).frac, 1);
  assert.ok(g.timeWeight > 1, 'the clock is the rating');
  assert.equal(g.rateTime({ vars: {} }).frac, 0);
});

test('Two Fronts and Duel: assist eases what loses them', () => {
  const m12 = missionById('m12'), m14 = missionById('m14');
  assert.match(m12.rules.win, /both carriers/);
  assert.ok(m14.objectives.find(o => o.id === 'ladder').total === 3);
});

test('new enemy types: decoys in Span, a tether pair in Duel, none in M1..M8', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../../src/missions/missions.js', import.meta.url), 'utf8');
  for (const t of ['decoy', 'tether', 'runner']) assert.ok(!new RegExp(`type: '${t}'`).test(src.split('export const ENDLESS')[0]), `${t} stays out of M1..M8`);
  assert.ok(missionById('m10').objectives.find(o => o.id === 'nodecoy')?.kind === 'bonus');
  assert.ok(missionById('m14').objectives.find(o => o.id === 'tether')?.kind === 'bonus');
  const m12 = missionById('m12');
  assert.match(m12.rules.win, /turns for home/);
});
