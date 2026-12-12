// The Coast pack (k1..k6, map 'coast'): registration, text limits, the pack in the campaign API (packs with a
// map field, packsByMap, list('coast'), unlock after M4), Long Watch bests per map and map-neutral Long Watch
// texts. The missions' own geometry needs the coast map loaded (TINHAWK_MAP=coast): tests/pilots.mjs flies them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COAST, MISSIONS, PACK2, ENDLESS, missionById } from '../../src/missions/missions.js';
import '../../src/missions/director.js';
import { createCampaign } from '../../src/missions/campaign.js';
import { createScore } from '../../src/systems/score.js';
import { makeTestGame } from './helpers.js';

const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

test('six coast missions on the coast map, complete like the others', () => {
  assert.deepEqual(COAST.map(m => m.id), ['k1', 'k2', 'k3', 'k4', 'k5', 'k6']);
  for (const m of COAST) {
    assert.equal(missionById(m.id), m);
    assert.equal(m.map, 'coast'); assert.equal(m.pack, 'coast');
    for (const k of ['name', 'tagline', 'conditions', 'rules', 'briefing', 'objectives', 'tips', 'rateTime', 'medals', 'phases', 'outro']) assert.ok(m[k], `${m.id} ${k}`);
    assert.ok(m.medals.bronze < m.medals.silver && m.medals.silver < m.medals.gold, `${m.id} medal lines ${JSON.stringify(m.medals)}`);
    assert.ok(m.objectives.some(o => o.kind === 'primary') && m.objectives.some(o => o.kind === 'bonus'), m.id);
    for (const o of m.objectives) assert.ok(o.text.length <= 34, `${m.id} "${o.text}"`);
    assert.ok(m.briefing.join(' ').length < 700, `${m.id} briefing length`);
    assert.ok(!/Brindle|Kessler|valley/i.test(JSON.stringify([m.briefing, m.rules, m.tips, m.objectives, m.outro])), `${m.id} names the valley`);
  }
  // valley missions keep the valley
  for (const m of [...MISSIONS, ...PACK2]) assert.ok(m.map === undefined || m.map === 'valley', m.id);
});

test('campaign: the Coast pack is listed with its map, grouped by map, opens after M4', () => {
  const c = createCampaign({ unlockAll: false, storage: store() });
  const packs = c.packs();
  assert.deepEqual(packs.map(p => [p.id, p.map]), [[1, 'valley'], [2, 'valley'], ['coast', 'coast']]);
  for (const p of packs) for (const k of ['id', 'name', 'map', 'unlocked', 'lockText', 'total', 'done']) assert.ok(k in p, `${p.id} ${k}`);
  assert.equal(packs[2].total, 6); assert.equal(packs[2].unlocked, false); assert.match(packs[2].lockText, /M4/);
  assert.deepEqual(c.packsByMap().map(g => [g.map, g.packs.map(p => p.id)]), [['valley', [1, 2]], ['coast', ['coast']]]);
  const rows = c.list('coast');
  assert.deepEqual(rows.map(r => r.id), ['k1', 'k2', 'k3', 'k4', 'k5', 'k6']);
  assert.ok(rows.every(r => r.map === 'coast' && r.pack === 'coast' && !r.unlocked));
  for (const id of ['m1', 'm2', 'm3', 'm4']) c.record({ missionId: id, success: true, rating: 1 });
  assert.ok(c.list('coast').every(r => r.unlocked));
  assert.equal(c.next('k1'), 'k2'); assert.equal(c.next('k6'), null);
  assert.ok(c.record({ missionId: 'k3', success: true, medal: 'silver', rating: 5000 }));
  assert.equal(c.packs()[2].done, 1);
});

test('Long Watch bests are kept per map; the valley keeps its old table', () => {
  const mem = new Map();
  globalThis.localStorage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) };
  try {
    mem.set('fpv-interceptor-longwatch', JSON.stringify([{ wave: 7, score: 900, time: 600, kills: 20, date: 'x' }]));
    const game = makeTestGame({ mode: 'endless' });
    const sc = createScore(game);
    assert.equal(sc.longWatchBests()[0].wave, 7, 'old valley table still read');
    assert.equal(sc.longWatchBests('valley')[0].wave, 7);
    assert.deepEqual(sc.longWatchBests('coast'), []);
    game.world.map = { id: 'coast' };
    sc.recordLongWatch({ wave: 9, score: 1200, time: 800, kills: 30 });
    assert.equal(sc.longWatchBests()[0].wave, 9);
    assert.equal(sc.longWatchBests('coast')[0].map, 'coast');
    assert.equal(sc.longWatchBests('valley').length, 1);
    assert.ok(mem.has('fpv-interceptor-longwatch-coast'));
  } finally { delete globalThis.localStorage; }
});

test('Long Watch texts take the loaded map\'s names (valley here)', () => {
  assert.equal(ENDLESS.map, null);
  assert.match(ENDLESS.briefing[0], /the valley/);
  assert.match(ENDLESS.rules.lose[0], /Brindle Hollow or Kessler/);
});

test('coast HUD sub-lines: no phase is named like its mission', () => {
  for (const m of COAST) for (const ph of m.phases) assert.notEqual(String(ph.name).toLowerCase(), m.name.toLowerCase(), `${m.id} phase ${ph.id}`);
});
