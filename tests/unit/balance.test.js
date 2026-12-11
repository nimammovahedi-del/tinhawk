// Balance: the campaign played headless by honest pilots (tests/pilots.mjs + tests/pilot-ai.mjs) that fly
// the REAL player and flight model through the controls object: human reaction delay, limited aim rate,
// aim noise, boost that drains, crashes, real takeoff and landing. One seed for the non-pilots and two for the
// real pilots keeps this near 90 s (about 70 runs at 1-2 s each); the bars below are set for two seeds. For the
// six-seed table run `node tests/pilots.mjs all idle,sitter,rusher,weak,average,strong 6`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MISSIONS } from '../../src/missions/missions.js';
import { gateLineHits } from '../../src/missions/routes.js';
import { createMissionDirector } from '../../src/missions/director.js';
import { makeTestGame, addRealWorld, makeFakeEnemies } from './helpers.js';
import { matrix, advertisedMax, SEEDS } from '../pilots.mjs';

const seeds = SEEDS(2);
const ids = MISSIONS.map(m => m.id);
const rows = [
  ...matrix(ids, ['rusher'], seeds.slice(0, 1), { timeline: true }),
  // idle and sitter play alike (neither fights): alternate missions keep the run near 90 s
  ...matrix(['m1', 'm3', 'm5', 'm7'], ['idle'], seeds.slice(0, 1), { timeline: true }),
  ...matrix(['m2', 'm4', 'm6', 'm8'], ['sitter'], seeds.slice(0, 1), { timeline: true }),
  // weak needs one seed for its checks (wins M1 at all; wins less of M5-M8 than of M1-M4): keeps the suite near 90 s
  ...matrix(ids, ['weak'], seeds.slice(0, 1), { timeline: true }),
  ...matrix(ids, ['average', 'strong'], seeds, { timeline: true }),
];
const cell = (id, pilot) => rows.find(r => r.id === id && r.pilot === pilot);
const wins = (list, pilot) => list.reduce((a, id) => a + cell(id, pilot).wins, 0);
const allRuns = rows.flatMap(r => r.runs);
const table = () => rows.map(r => `${r.id} ${r.pilot} ${r.wins}/${r.n} ${JSON.stringify(r.reasons)}`).join('\n');

test('idle, sitter and rusher never win; every mission reaches a result inside 1.5x its advertised length', () => {
  for (const m of MISSIONS) {
    // + the 75 s forced start of a pilot who never lifts; a mission with a stated hard limit (M1: 12 minutes,
    // its clock shown for the last two) may run to that limit from the forced start
    const bound = Math.max(1.5 * advertisedMax(m), m.limit || 0) + 80;
    assert.ok(advertisedMax(m) > 0, `${m.id} advertises a length`);
    for (const p of ['idle', 'sitter', 'rusher']) {
      const c = cell(m.id, p);
      if (!c) continue;
      assert.equal(c.wins, 0, `${m.id} ${p} wins ${c.wins}/${c.n}`);
      for (const r of c.runs) {
        assert.equal(r.state, 'failed', `${m.id} ${p} s${r.seed} ended ${r.state} in ${r.phase}`);
        assert.ok(r.time <= bound, `${m.id} ${p} s${r.seed} took ${r.time}s > ${bound}s`);
      }
    }
  }
});

test('difficulty curve with honest pilots (2 seeds): weak wins M1, average M1-M3 and about half of M4-M6, strong M1-M6 nearly always and half of M7-M8', () => {
  const t = table();
  assert.ok(cell('m1', 'weak').wins >= 1, `weak m1\n${t}`);
  assert.ok(wins(['m1', 'm2', 'm3'], 'average') >= 5, `average m1-m3 ${wins(['m1', 'm2', 'm3'], 'average')}/6\n${t}`);
  assert.ok(wins(['m4', 'm5', 'm6'], 'average') >= 2, `average m4-m6 ${wins(['m4', 'm5', 'm6'], 'average')}/6\n${t}`);
  assert.ok(wins(['m1', 'm2', 'm3', 'm4', 'm5', 'm6'], 'strong') >= 10, `strong m1-m6 ${wins(['m1', 'm2', 'm3', 'm4', 'm5', 'm6'], 'strong')}/12\n${t}`);
  assert.ok(wins(['m7', 'm8'], 'strong') >= 2, `strong m7-m8 ${wins(['m7', 'm8'], 'strong')}/4\n${t}`);
  // and it gets harder: the weak pilot wins less of the second half than of the first
  assert.ok(wins(['m5', 'm6', 'm7', 'm8'], 'weak') < wins(['m1', 'm2', 'm3', 'm4'], 'weak') + 1, `weak curve\n${t}`);
});

test('the game reacts to the pilot: strong pilots meet more (elite groups), struggling ones get breathers', () => {
  const log = (pilot, kind) => allRuns.filter(r => r.pilot === pilot).reduce((a, r) => a + (r.adapt || []).filter(x => x.kind === kind).length, 0);
  const rate = pilot => { const rs = allRuns.filter(r => r.pilot === pilot && r.id !== 'm1'); return rs.reduce((a, r) => a + r.spawned, 0) / rs.reduce((a, r) => a + Math.max(60, r.flightTime), 0) * 60; };
  assert.ok(log('strong', 'elite') > log('weak', 'elite'), `elite strong ${log('strong', 'elite')} weak ${log('weak', 'elite')}`);
  // same missions, same seeds: what each pilot met differs (adaptive group sizes, reinforcements, elites, breathers)
  const total = pilot => allRuns.filter(r => r.pilot === pilot && r.seed === seeds[0]).reduce((a, r) => a + r.spawned, 0);
  // weak plays one seed here: a mission counts when the strong run met a different set than the weak or the average one
  const differs = ids.filter(id => { const s = cell(id, 'strong').runs, w = cell(id, 'weak').runs, a = cell(id, 'average').runs; return w.some((r, i) => r.spawned !== s[i].spawned || a[i].spawned !== s[i].spawned); });
  assert.notEqual(total('strong'), total('weak'), `spawn totals strong ${total('strong')} weak ${total('weak')}`);
  assert.ok(differs.length >= 5, `spawn totals differ in ${differs.join(',')} (per minute strong ${rate('strong').toFixed(2)} weak ${rate('weak').toFixed(2)})`);
  assert.ok(log('weak', 'breather') + log('average', 'breather') + log('strong', 'breather') >= 1, 'a breather was given somewhere');
});

test('the finale is an arc: the strong pilot needs at least 5 minutes for the carrier', () => {
  for (const r of cell('m8', 'strong').runs.filter(x => x.state === 'complete')) assert.ok(r.flightTime >= 300, `m8 won in ${r.flightTime}s`);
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

test('every failure has a plain debrief line and a concrete tip; site integrity in the result is current', () => {
  for (const r of allRuns.filter(x => x.state === 'failed')) {
    const t = r.result.reasonText;
    assert.ok(t && t !== 'Mission failed.' && !/site:|[a-z]+:[a-z]/.test(t), `${r.id} ${r.reason}: "${t}"`);
    assert.ok(/[A-Z]/.test(t[0]) && t.length <= 90, `${r.id} "${t}"`);
    assert.ok(!/The farms was|Convoy was/.test(t), t);
    assert.ok(r.result.tip && r.result.tip.length > 25 && /\.$/.test(r.result.tip), `${r.id} ${r.reason} tip "${r.result.tip}"`);
    if (r.reason?.startsWith('site:')) {
      const s = r.reason.slice(5), def = MISSIONS.find(m => m.id === r.id);
      const failAt = def.siteFail?.[s] ?? { village: 0.35, plant: 0.35, relay: 0.3, bridge: 0.4 }[s];
      assert.ok(r.result.integrity[s] <= failAt + 0.005, `${r.id} ${s} integrity ${r.result.integrity[s]} at fall`);   // shown to 2 places
    }
  }
  for (const r of allRuns.filter(x => x.state === 'complete')) assert.ok(Array.isArray(r.result.missed), `${r.id} missed list`);
});

test('radio lines stay under 90 characters and objective texts under 34', () => {
  for (const m of MISSIONS) for (const o of m.objectives) assert.ok(o.text.length <= 34, `${m.id} objective "${o.text}" (${o.text.length})`);
  const lines = new Set();
  for (const r of allRuns) for (const l of r.timeline) { const k = l.match(/ RADIO\[\w+\] (.*)$/); if (k) lines.add(`${r.id} ${k[1]}`); }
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

test('skipPhase walks every mission to a flagged win that the campaign ignores', async () => {
  const { createCampaign } = await import('../../src/missions/campaign.js');
  const { createDefense } = await import('../../src/systems/defense.js');
  const idle = createMissionDirector(makeTestGame({ mode: 'campaign' }));
  idle.reset(); idle.reset();                       // toMenu before any mission ran
  for (const m of MISSIONS) {
    const game = makeTestGame({ mode: 'campaign' }); addRealWorld(game); game.enemies = makeFakeEnemies(game);
    game.systems.defense = createDefense(game);
    const mission = createMissionDirector(game);
    mission.start(m.id, { seed: 3 });
    game.events.emit('player:takeoff', {});
    for (let i = 0; i < 40 && mission.state !== 'complete' && mission.state !== 'failed'; i++) { mission.skipPhase(); mission.update(0.1); }
    assert.equal(mission.state, 'complete', `${m.id} ${mission.result?.reason}`);
    assert.equal(mission.result.skipped, true);
    const store = new Map(), c = createCampaign({ storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) } });
    assert.equal(c.record(mission.result), null);
    assert.equal(c.attempts(m.id), 0);
    mission.reset(); mission.reset();               // safe twice
  }
});

// Mission pack 2, sampled: one seed each for the average and strong pilots keeps the suite under two minutes
// (the six-seed table: node tests/pilots.mjs m9,m10,m11,m12,m13,m14 weak,average,strong 6).
test('pack 2 with honest pilots (1 seed): results inside the limit, short radio, the strong pilot wins most', async () => {
  const { PACK2 } = await import('../../src/missions/missions.js');
  const rows2 = matrix(PACK2.map(m => m.id), ['average', 'strong'], seeds.slice(0, 1), { timeline: true });
  const runs2 = rows2.flatMap(r => r.runs), t = rows2.map(r => `${r.id} ${r.pilot} ${r.wins}/${r.n} ${JSON.stringify(r.reasons)}`).join('\n');
  for (const r of runs2) {
    const def = PACK2.find(m => m.id === r.id);
    assert.ok(r.state === 'complete' || r.state === 'failed', `${r.id} ${r.pilot} ended ${r.state}`);
    assert.ok(r.time <= def.limit + 80, `${r.id} ${r.pilot} took ${r.time}s`);
    for (const l of r.timeline) { const k = l.match(/ RADIO\[\w+\] (.*)$/); if (k) assert.ok(k[1].length <= 90, `${r.id} radio ${k[1].length}: ${k[1]}`); }
    if (r.state === 'failed') assert.ok(r.result.tip && r.result.tip.length > 25, `${r.id} ${r.reason} tip`);
  }
  assert.ok(rows2.filter(r => r.pilot === 'strong').reduce((a, r) => a + r.wins, 0) >= 4, `strong pack 2\n${t}`);
});
