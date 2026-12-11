// Balance: the campaign played headless by scripted pilots (tests/pilots.mjs) with the real director,
// enemies, combat, defense, battery and signal. Three seeds per cell keeps this to ~25 s; for the full
// six-seed table run `node tests/pilots.mjs all all 6`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MISSIONS } from '../../src/missions/missions.js';
import { gateLineHits } from '../../src/missions/routes.js';
import { createMissionDirector } from '../../src/missions/director.js';
import { makeTestGame, addRealWorld, makeFakeEnemies } from './helpers.js';
import { runMission, matrix, advertisedMax, SEEDS } from '../pilots.mjs';

const seeds = SEEDS(3);
const ids = MISSIONS.map(m => m.id);
const rows = matrix(ids, ['idle', 'sitter', 'weak', 'mid', 'strong'], seeds);
const cell = (id, pilot) => rows.find(r => r.id === id && r.pilot === pilot);
const allRuns = rows.flatMap(r => r.runs);

test('idle and sitter pilots never win, and every mission reaches a result inside 1.5x its advertised length', () => {
  for (const m of MISSIONS) {
    const bound = 1.5 * advertisedMax(m);
    assert.ok(bound > 0, `${m.id} advertises a length`);
    for (const p of ['idle', 'sitter']) {
      const c = cell(m.id, p);
      assert.equal(c.wins, 0, `${m.id} ${p} wins ${c.wins}/${c.n}`);
      for (const r of c.runs) {
        assert.ok(r.state === 'failed', `${m.id} ${p} s${r.seed} ended ${r.state} in ${r.phase}`);
        assert.ok(r.time <= bound, `${m.id} ${p} s${r.seed} took ${r.time}s > ${bound}s`);
      }
    }
  }
});

test('difficulty curve: weak wins m1-m3, mid wins m1-m5, strong wins every mission', () => {
  const need = (id, pilot) => { const c = cell(id, pilot); assert.ok(c.wins >= 2, `${id} ${pilot} wins ${c.wins}/${c.n} ${JSON.stringify(c.reasons)}`); };
  for (const id of ['m1', 'm2', 'm3']) need(id, 'weak');
  for (const id of ['m1', 'm2', 'm3', 'm4', 'm5']) need(id, 'mid');
  for (const id of ids) need(id, 'strong');
  // and it gets harder: the weak pilot is out of his depth from m4, the mid pilot (no boost) from m7
  for (const id of ['m6', 'm7', 'm8']) assert.ok(cell(id, 'weak').wins === 0, `${id} weak`);
  for (const id of ['m7', 'm8']) assert.ok(cell(id, 'mid').wins <= 1, `${id} mid`);
});

test('the finale is an arc: the strong pilot needs at least 6 minutes for the carrier', () => {
  for (const r of cell('m8', 'strong').runs.filter(x => x.state === 'complete')) assert.ok(r.flightTime >= 360, `m8 won in ${r.flightTime}s`);
});

test('wins are real: no complete result carries a failed or open primary; hidden objectives stay hidden', () => {
  for (const r of allRuns) {
    if (!r.result) continue;
    const def = MISSIONS.find(m => m.id === r.id);
    const hidden = new Set(def.objectives.filter(o => o.hidden).map(o => o.id));
    for (const o of r.result.objectives) {
      if (r.state === 'complete' && o.kind === 'primary') assert.ok(o.state === 'done' || o.state === 'hidden', `${r.id} ${r.pilot} won with ${o.id} ${o.state}`);
      if (!hidden.has(o.id)) assert.notEqual(o.state, 'hidden', `${r.id} ${o.id}`);
    }
  }
});

test('every failure has a plain debrief line, and site integrity in the result is current', () => {
  for (const r of allRuns.filter(x => x.state === 'failed')) {
    const t = r.result.reasonText;
    assert.ok(t && t !== 'Mission failed.' && !/site:|[a-z]+:[a-z]/.test(t), `${r.id} ${r.reason}: "${t}"`);
    assert.ok(/[A-Z]/.test(t[0]) && t.length <= 90, `${r.id} "${t}"`);
    if (r.reason?.startsWith('site:')) {
      const s = r.reason.slice(5), def = MISSIONS.find(m => m.id === r.id);
      const failAt = def.siteFail?.[s] ?? { village: 0.35, plant: 0.35, relay: 0.3, bridge: 0.4 }[s];
      assert.ok(r.result.integrity[s] < failAt, `${r.id} ${s} integrity ${r.result.integrity[s]} at fall`);
    }
  }
});

test('radio lines stay under 90 characters and objective texts under 34', () => {
  for (const m of MISSIONS) for (const o of m.objectives) assert.ok(o.text.length <= 34, `${m.id} objective "${o.text}" (${o.text.length})`);
  const lines = new Set();
  for (const id of ids) for (const p of ['idle', 'weak', 'strong']) for (const s of seeds.slice(0, 2)) {
    const r = runMission(id, s, p, { timeline: true });
    for (const l of r.timeline) if (l.includes(' RADIO ')) lines.add(`${id} ${l.split(' RADIO ')[1]}`);
  }
  assert.ok(lines.size > 80, `${lines.size} lines heard`);
  for (const l of lines) assert.ok(l.length - 3 <= 90, `radio line ${l.length - 3}: ${l}`);
});

test('gate rings: the fly-through line (60 m either side) misses buildings, hard obstacles and terrain', () => {
  for (const m of MISSIONS) for (const seed of [1, 2, 3, 4]) {
    const game = makeTestGame({ mode: 'campaign' }); addRealWorld(game); game.enemies = makeFakeEnemies(game);
    const mission = createMissionDirector(game);
    mission.start(m.id, { seed });
    game.events.emit('player:takeoff', {});
    for (let i = 0; i < 200 && mission.state !== 'complete'; i++) mission.update(0.1);
    for (const g of mission.script.gates) {
      const hits = gateLineHits(game.world, g.pos, g.yaw, 60);
      assert.deepEqual(hits, [], `${m.id} s${seed} ${g.label}: ${JSON.stringify(hits)}`);
    }
    mission.reset();
  }
});
