import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame, addWorldApi, addRealWorld, makeFakeEnemies } from './helpers.js';
import { createMissionDirector } from '../../src/missions/director.js';
import { MISSIONS, ENDLESS, missionById, RATING } from '../../src/missions/missions.js';
import { createCampaign } from '../../src/missions/campaign.js';
import { createDefense } from '../../src/systems/defense.js';
import { createScore } from '../../src/systems/score.js';
import { createSignal } from '../../src/systems/signal.js';
import { createWaves } from '../../src/systems/waves.js';
import { getRoute, makePath, underBridge } from '../../src/missions/routes.js';
import { GORGE, RIVER, heightAt, WATER_LEVEL } from '../../src/world/terrain.js';
import { LAYOUT } from '../../src/world/layout.js';

function setup(id, seed = 1234, o = {}) {
  const game = makeTestGame({ mode: id === 'endless' ? 'endless' : 'campaign' });
  if (o.real) addRealWorld(game); else addWorldApi(game);
  if (o.battery) game.systems.battery = { capacityScale: 1 };
  game.enemies = makeFakeEnemies(game);
  game.systems.defense = createDefense(game);
  game.systems.score = createScore(game);
  game.systems.signal = createSignal(game);
  game.systems.waves = createWaves(game);
  const mission = createMissionDirector(game);
  game.mission = mission;
  mission.start(id, { seed });
  return { game, mission };
}
const evs = (game, n) => game.eventLog.filter(e => e.name === n).map(e => e.payload);
function step(game, seconds, dt = 0.1) {
  const { mission } = game; const d = game.systems.defense;
  for (let t = 0; t < seconds - 1e-9; t += dt) {
    game.time.now += dt;
    mission.update(dt); d.update(dt); game.systems.signal.update(dt); game.systems.score.update(dt);
  }
}
function takeoff(game) { game.events.emit('player:armed', {}); game.events.emit('player:takeoff', { pad: game.world.pads[0] }); game.events.emit('player:launch', { pad: game.world.pads[0], index: 0 }); }
function killAll(game, cause = 'ram') { for (const e of [...game.enemies.list]) game.enemies.kill(e, cause); }
/** Play a mission to the end the way a perfect pilot would: fly the gates, kill everything, land on markers. */
function playToEnd(game, maxSeconds = 2000) {
  const { mission } = game, p = game.player;
  takeoff(game);
  let t = 0;
  while (t < maxSeconds && (mission.state === 'prelaunch' || mission.state === 'active')) {
    step(game, 0.5); t += 0.5;
    killAll(game);
    const gate = mission.markers.find(m => m.kind === 'gate');
    if (gate) { p.prevPos.copy(gate.pos).add(new THREE.Vector3(-5, 0, 0)); p.pos.copy(gate.pos).add(new THREE.Vector3(5, 0, 0)); }
    const land = mission.markers.find(m => m.kind === 'land');
    if (land) { const pad = game.world.allPads.find(q => q.pos.distanceTo(land.pos) < 1); game.events.emit('player:landed', { pad, speed: 1, quality: 0.9 }); }
  }
  return t;
}

test('eight missions with the documented fields, distinct pads/conditions, 2-3 primaries and 2-3 bonuses', () => {
  assert.equal(MISSIONS.length, 8);
  const ids = MISSIONS.map(m => m.id);
  assert.deepEqual(ids, ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8']);
  for (const m of MISSIONS) {
    for (const k of ['id', 'index', 'name', 'tagline', 'briefing', 'conditions', 'pads', 'sites', 'airframes', 'par', 'medals', 'objectives', 'phases', 'rules']) assert.ok(m[k] !== undefined, `${m.id}.${k}`);
    const prim = m.objectives.filter(o => o.kind === 'primary').length, bonus = m.objectives.filter(o => o.kind === 'bonus').length;
    assert.ok(prim >= 2 && prim <= 3, `${m.id} primaries ${prim}`);
    assert.ok(bonus >= 2 && bonus <= 3, `${m.id} bonuses ${bonus}`);
    assert.ok(m.medals.bronze < m.medals.silver && m.medals.silver < m.medals.gold);
    assert.ok(m.briefing.length >= 3 && m.briefing.at(-1).startsWith('Win:'), `${m.id} rules in briefing`);
    assert.ok(m.rules.lose.length >= 2);
    if (m.index > 1) assert.ok(Number.isFinite(m.airframes) && m.airframes <= 6, `${m.id} limited airframes`);
  }
  assert.equal(new Set(MISSIONS.map(m => m.pads[0] + m.conditions)).size, 8, 'launch pad + conditions differ per mission');
  assert.equal(missionById('endless'), ENDLESS);
  assert.equal(missionById('nope'), null);
});

test('prelaunch: nothing hostile until takeoff, then the first phase after the grace period', () => {
  const { game, mission } = setup('m2');
  assert.equal(mission.state, 'prelaunch');
  assert.equal(mission.phase.id, 'prelaunch');
  step(game, 60);
  assert.equal(game.enemies.spawned.length, 0, 'no spawns on the pad');
  assert.ok(evs(game, 'mission:comms').length >= 1, 'radio during preflight');
  takeoff(game);
  assert.equal(mission.state, 'active');
  step(game, 3);
  assert.equal(mission.phase.id, 'prelaunch');
  step(game, 4);
  assert.equal(mission.phase.id, 'raid1');
  step(game, 5);
  assert.ok(game.enemies.spawned.length > 0);
  assert.ok(mission.intensity > 0);
});

test('every mission can be driven to completion headless, with phases, objectives and a medal (fallback and real world)', () => {
  for (const real of [false, true]) for (const m of MISSIONS) {
    const { game, mission } = setup(m.id, 77, { real });
    const t = playToEnd(game);
    assert.equal(mission.state, 'complete', `${m.id} completes (state ${mission.state}, phase ${mission.phase?.id}, ${mission.result?.reason})`);
    const r = mission.result;
    assert.equal(r.success, true); assert.equal(r.missionId, m.id);
    assert.ok(evs(game, 'mission:phase').length >= m.phases.length + 1, `${m.id} walked every phase`);
    assert.ok(r.objectives.filter(o => o.kind === 'primary').every(o => o.state === 'done' || o.state === 'hidden'), `${m.id} primaries done ${r.objectives.map(o => o.id + ':' + o.state)}`);
    assert.ok(r.objectives.every(o => o.state === 'done' || o.state === 'failed' || o.state === 'hidden'), `${m.id} objectives resolved`);
    assert.ok(r.rating > 0 && r.score > 0);
    assert.ok(['bronze', 'silver', 'gold'].includes(r.medal), `${m.id} medal ${r.medal} rating ${r.rating}`);
    assert.ok(r.stats && typeof r.time === 'number');
    assert.equal(evs(game, 'mission:complete').length, 1);
    assert.ok(t < 1500, `${m.id} took ${t}s`);
  }
});

test('mission lengths: the scripted content keeps the pilot busy for the advertised time', () => {
  // with an instant-kill pilot the timeline is the floor of the mission length
  const floor = { m1: 0, m5: 360, m6: 40 };
  for (const [id, min] of Object.entries(floor)) {
    const { game, mission } = setup(id, 5);
    playToEnd(game);
    assert.ok(mission.result.time >= min, `${id} ${mission.result.time}`);
  }
});

test('every mission fails when its airframes run out', () => {
  for (const m of MISSIONS) {
    const { game, mission } = setup(m.id);
    takeoff(game); step(game, 10);
    for (let i = 0; i < m.airframes; i++) game.events.emit('player:destroyed', { cause: 'terrain' });
    assert.equal(mission.state, 'failed', m.id);
    assert.equal(mission.result.reason, 'airframes');
    assert.equal(mission.result.medal, null);
    assert.equal(evs(game, 'mission:failed').length, 1);
  }
});

test('player:out fails the mission too (piloting module counts airframes)', () => {
  const { game, mission } = setup('m4');
  takeoff(game); step(game, 8);
  game.events.emit('player:out', {});
  assert.equal(mission.state, 'failed');
});

test('losing a defended site fails missions that defend it', () => {
  for (const [id, site] of [['m1', 'village'], ['m2', 'farms'], ['m3', 'bridge'], ['m4', 'relay'], ['m5', 'plant'], ['m7', 'relay'], ['m8', 'plant']]) {
    const { game, mission } = setup(id);
    takeoff(game); step(game, 10);
    // missions may scale site damage (siteDamage, assist): overkill so every target falls
    for (const t of game.world.targets.filter(t => t.site === site)) game.systems.defense.damageTarget(t, t.hp * 10, t.pos, 'test');
    step(game, 0.2);
    assert.equal(mission.state, 'failed', `${id} ${site}`);
    assert.ok(['site:' + site, 'relay', 'bridge'].includes(mission.result.reason), `${id} ${mission.result.reason}`);
    assert.equal(evs(game, 'game:over').length, 0, 'campaign defense never emits game:over');
  }
});

test('M3: three trucks lost fails, and the bridge stops mattering once the convoy is across', () => {
  const { game, mission } = setup('m3');
  takeoff(game); step(game, 5);
  const trucks = game.world.targets.filter(t => t.site === 'convoy');
  assert.equal(trucks.length, 5);
  assert.ok(game.systems.defense.sites.convoy, 'convoy site appears on demand');
  for (const t of trucks.slice(0, 2)) game.systems.defense.damageTarget(t, 1e4, t.pos);
  step(game, 0.5);
  assert.equal(mission.state, 'active', 'two trucks lost is survivable');
  game.systems.defense.damageTarget(trucks[2], 1e4, trucks[2].pos);
  assert.equal(mission.state, 'failed'); assert.equal(mission.result.reason, 'convoy');
});

test('M3: the convoy moves after takeoff, halts near hostiles and resumes after 6 clear seconds', () => {
  const { game, mission } = setup('m3');
  const lead = game.world.targets.find(t => t.name === 'Truck 1');
  const p0 = lead.pos.clone();
  step(game, 5);
  assert.ok(Math.hypot(lead.pos.x - p0.x, lead.pos.z - p0.z) < 0.01, 'parked before takeoff');
  takeoff(game); step(game, 10);
  assert.ok(lead.pos.distanceTo(p0) > 20, 'rolling');
  killAll(game);
  const e = game.enemies.spawn('scout', lead.pos.clone().add(new THREE.Vector3(30, 20, 0)), {});
  step(game, 3);
  const p1 = lead.pos.clone(); step(game, 2);
  assert.ok(lead.pos.distanceTo(p1) < 0.5, 'halted');
  game.enemies.kill(e, 'ram'); killAll(game);
  step(game, 4); const p2 = lead.pos.clone(); killAll(game); step(game, 8);
  assert.ok(lead.pos.distanceTo(p2) > 5, 'resumed');
});

test('M6: three escapes fail; two of four must be stopped', () => {
  const { game, mission } = setup('m6', 3);
  takeoff(game);
  const escapeOne = () => {
    let g = 0;
    while (!game.enemies.list.some(e => e.tag === 'courier') && g++ < 400) step(game, 0.5);
    const c = game.enemies.list.find(e => e.tag === 'courier');
    game.events.emit('enemy:escaped', { enemy: c }); game.enemies.kill(c, 'escape');
  };
  escapeOne();
  assert.equal(mission.state, 'active');
  assert.equal(mission.objectives.find(o => o.id === 'runners').state, 'active');
  escapeOne();
  assert.equal(mission.state, 'active', 'two through is still survivable');
  escapeOne();
  assert.equal(mission.state, 'failed'); assert.equal(mission.result.reason, 'escaped');
  // a courier that vanishes without a kill or escape event still resolves its run (counted as through)
  const b = setup('m6', 3).game; takeoff(b);
  let g = 0; while (!b.enemies.list.some(e => e.tag === 'courier') && g++ < 400) step(b, 0.5);
  b.enemies.kill(b.enemies.list.find(e => e.tag === 'courier'), 'despawn');
  step(b, 0.5);
  assert.equal(b.mission.phase.id, 'gap1');
  // two caught and two through wins
  const c = setup('m6', 4).game; takeoff(c);
  for (let k = 0; k < 4; k++) {
    let h = 0; while (!c.enemies.list.some(e => e.tag === 'courier') && h++ < 400) step(c, 0.5);
    const e = c.enemies.list.find(x => x.tag === 'courier');
    if (k === 1 || k === 3) { c.events.emit('enemy:escaped', { enemy: e }); c.enemies.kill(e, 'escape'); } else c.enemies.kill(e, 'ram');
    step(c, 0.5);
  }
  assert.equal(c.mission.state, 'complete');
  assert.equal(c.mission.result.objectives.find(o => o.id === 'runners').state, 'done');
  assert.ok(c.mission.flightTime > 110, `length ${c.mission.flightTime}`);   // floor with instant catches
});

test('M6: route order and starts vary with the seed; a runner is announced before it commits', () => {
  const plans = new Set();
  for (let s = 1; s <= 8; s++) { const { mission } = setup('m6', s); plans.add(JSON.stringify([mission.plan.order, mission.plan.gorgeStart, mission.plan.riverStart])); }
  assert.ok(plans.size >= 4, `${plans.size} distinct plans`);
  // with the real world the gorge runner's goal is the pass gate (two lit masts, 700 m into the gorge)
  const r = setup('m6', 9, { real: true }).mission;
  const gorge = r.script.vars.routes.gorge, pg = r.script.landmarkData('passGate');
  assert.ok(Math.hypot(gorge.at(-1).x - pg.pos.x, gorge.at(-1).z - pg.pos.z) < 40, 'gorge run ends at the pass gate');
  assert.equal(Object.keys(r.script.vars.routes).length, 4);
  const { game, mission } = setup('m6', 9);
  takeoff(game); step(game, 5);
  assert.equal(mission.phase.id, 'call1');
  assert.equal(mission.timer.label, 'COMMITS');
  assert.ok(mission.markers.some(m => m.label === 'GOAL LINE' || m.label === 'PASS GATE'));
  assert.equal(game.enemies.spawned.filter(e => e.tag === 'courier').length, 0);
  step(game, 21);                                    // the call is 20 s (round 2: time to get to the start)
  assert.equal(mission.phase.id, 'run1');
  assert.equal(game.enemies.spawned.filter(e => e.tag === 'courier').length, 1);
  assert.equal(mission.timer.label, 'ESCAPE');
});

test('the seed changes the plan (axes, event timings), the same seed replays it', () => {
  const plan = s => JSON.stringify(setup('m2', s).mission.plan);
  assert.equal(plan(42), plan(42));
  const all = new Set([1, 2, 3, 4, 5, 6, 7, 8].map(plan));
  assert.ok(all.size >= 5, `distinct plans ${all.size}`);
  const a = setup('m5', 1).mission, b = setup('m5', 999).mission;
  assert.notDeepEqual([a.plan.axes, a.plan.events], [b.plan.axes, b.plan.events]);
  // attempts without an explicit seed differ too
  const game = makeTestGame({ mode: 'campaign' }); addWorldApi(game); game.enemies = makeFakeEnemies(game); game.systems.defense = createDefense(game);
  const m = createMissionDirector(game);
  m.start('m2'); const s1 = m.seed; m.start('m2'); assert.notEqual(m.seed, s1); assert.equal(m.attempt, 2);
});

test('hot launch: threats spawn on arming before takeoff, a quick first kill scores a scramble bonus', () => {
  const { game, mission } = setup('m3');
  game.events.emit('player:armed', {});
  step(game, 3);
  assert.ok(game.enemies.spawned.length >= 2, 'inbound on arming');
  game.events.emit('player:takeoff', {});
  step(game, 5);
  game.enemies.kill(game.enemies.list[0], 'ram');
  const sc = evs(game, 'mission:event').find(e => e.id === 'scramble');
  assert.ok(sc && sc.points > 0 && sc.seconds < 10);
});

test('adaptive pressure stays within +-40% and is frozen in the final phase', () => {
  const { game, mission } = setup('m2');
  takeoff(game); step(game, 8);
  // a dominant pilot: instant kills, full sites -> adapt rises
  for (let i = 0; i < 120; i++) { step(game, 0.5); killAll(game); }
  assert.ok(mission.adapt > 0.2, `adapt ${mission.adapt}`);
  assert.ok(mission.adapt <= 1);
  const M = mission.script;
  const n = M.spawn({ type: 'scout', count: 4, sector: 'N', tag: 'probe' }).count;
  assert.ok(n >= 4 && n <= 6, `budget ${n}`);
  mission.adapt = -1;
  assert.equal(M.spawn({ type: 'scout', count: 8, sector: 'N', tag: 'probe' }).count, 5, '60% floor');
  mission.adapt = 1;
  assert.equal(M.spawn({ type: 'scout', count: 8, sector: 'N', tag: 'probe' }).count, 11, '140% ceiling');
  while (mission.phase.index < mission.phase.count - 1) mission.skipPhase();
  assert.equal(M.spawn({ type: 'scout', count: 8, sector: 'N', tag: 'probe' }).count, 8, 'final phase is not adapted');
});

test('objectives emit state changes; bonus objectives resolve at the end; comms carry kinds', () => {
  const { game, mission } = setup('m1');
  playToEnd(game);
  const obj = evs(game, 'mission:objective');
  assert.ok(obj.some(e => e.objective.id === 'gates' && e.objective.state === 'done'));
  assert.ok(obj.some(e => e.objective.id === 'land' && e.objective.state === 'done'));
  const comms = evs(game, 'mission:comms');
  assert.ok(comms.length >= 4, `comms ${comms.length}`);
  assert.ok(comms.every(c => c.from && c.text && ['info', 'warn', 'good', 'bad'].includes(c.kind)));
  assert.ok(mission.comms.length <= 6);
  const r = mission.result;
  assert.ok(r.ratingParts.some(p => p.label === 'Airframes'));
  assert.ok(r.integrity.village === 1);
});

test('M1: six ordered rings through the valley (real ring actors with next / passed), under-bridge bonus', () => {
  const { game, mission } = setup('m1', 1, { real: true });
  takeoff(game); step(game, 3);
  assert.equal(mission.phase.id, 'course');
  assert.equal(mission.markers.filter(m => m.kind === 'gate').length, 1, 'only the next ring is a marker');
  const gates = mission.script.gates;
  assert.equal(gates.length, 6);
  const rings = game.world.actors.list.filter(a => a.kind === 'gate');
  assert.equal(rings.length, 6);
  assert.equal(rings.filter(a => a.state === 'next').length, 1);
  const L = game.world.landmarks;
  // the course threads the real places: village square, footbridge, weir, trench, the bridge gap
  const near = (pos, r) => gates.some(g => Math.hypot(g.pos.x - pos.x, g.pos.z - pos.z) < r);
  // (the first ring sits over open ground beside the chapel, never inside it)
  assert.ok(near(L.village.pos, 100) && near(L.footbridge.pos, 60) && near(L.weir.pos, 5) && near(L.bridge.pos, 90));
  assert.ok(gates.filter(g => g.pos.y < 5).length >= 3, 'three rings down in the trench');
  const p = game.player, through = g => { p.prevPos.copy(g.pos).x -= 4; p.pos.copy(g.pos).x += 4; step(game, 0.2); };
  through(gates[3]);                       // out of order: does not count
  assert.equal(mission.objectives.find(o => o.id === 'gates').count, '0/6');
  through(gates[0]);
  assert.equal(mission.objectives.find(o => o.id === 'gates').count, '1/6');
  assert.equal(rings.filter(a => a.state === 'passed').length, 1);
  assert.equal(rings.filter(a => a.state === 'next').length, 1);
  const B = LAYOUT.bridge;
  p.pos.set(B.x, B.deckY - 3, B.z); assert.ok(underBridge(p.pos));
  step(game, 0.2);
  assert.equal(mission.objectives.find(o => o.id === 'bridge').state, 'done');
  // the last ring is lined up with the gap: flying on along its axis passes under the deck
  const last = gates[5], yaw = rings[5].yaw, dir = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  let under = false; for (let d = 0; d < 140; d += 4) if (underBridge(last.pos.clone().addScaledVector(dir, d))) under = true;
  assert.ok(under, 'last ring points under the bridge');
  mission.reset();
  assert.equal(game.world.actors.list.length, 0, 'rings removed on reset');
});

test('M5: a hit on the substation blacks the plant out until the pilot holds on PAD B', () => {
  const { game, mission } = setup('m5');
  takeoff(game); step(game, 5);
  const sub = game.world.targets.find(t => t.id === 'plant-substation');
  game.systems.defense.damageTarget(sub, 5, sub.pos);
  assert.ok(mission.active.powercut > 0);
  assert.ok(evs(game, 'mission:event').some(e => e.id === 'powercut'));
  assert.equal(mission.objectives.find(o => o.id === 'restart').state, 'active');
  const hp0 = game.systems.defense.integrity('plant');
  step(game, 10);
  assert.ok(game.systems.defense.integrity('plant') < hp0, 'overheating');
  const pad = game.world.allPads.find(p => p.id === 'pad-b'), p = game.player;
  p.pos.copy(pad.pos).y += 1; p.speed = 0; p.state = 'landed';
  step(game, 4.5);
  assert.equal(mission.objectives.find(o => o.id === 'restart').state, 'done');
  assert.equal(mission.active.powercut, undefined);
});

test('skipPhase walks every mission to complete', () => {
  for (const m of MISSIONS) {
    const { game, mission } = setup(m.id);
    let n = 0;
    while (mission.state !== 'complete' && n++ < 20) mission.skipPhase();
    assert.equal(mission.state, 'complete', m.id);
    assert.equal(mission.result.reason, 'skipped');
  }
});

test('endless: Long Watch runs the wave director after takeoff and never completes', () => {
  const { game, mission } = setup('endless');
  step(game, 10);
  assert.equal(game.systems.waves.state, 'idle');
  takeoff(game);
  assert.equal(mission.phase.id, 'watch');
  step(game, 6);
  assert.equal(game.systems.waves.index, 1);
  assert.ok(evs(game, 'mission:comms').some(c => /Wave 1/.test(c.text)));
  for (let i = 0; i < 20; i++) game.events.emit('player:destroyed', {});
  assert.equal(mission.state, 'active');
});

test('reset clears state and removes mission targets', () => {
  const { game, mission } = setup('m3');
  assert.ok(game.world.targets.some(t => t.site === 'convoy'));
  mission.reset();
  assert.equal(mission.state, 'idle'); assert.equal(mission.def, null);
  assert.ok(!game.world.targets.some(t => t.site === 'convoy'));
  assert.doesNotThrow(() => mission.update(0.1));
});

test('rating, not kill count, decides medals', () => {
  for (const m of MISSIONS) {
    const shown = m.objectives.filter(o => !o.hidden);   // hidden objectives are outside the maximum (round 2)
    const prim = shown.filter(o => o.kind === 'primary').length, bonus = shown.length - prim;
    const max = prim * RATING.primary + bonus * RATING.bonus + (m.sites.length ? RATING.sites : 0) + RATING.time + RATING.airframes + RATING.skill;
    assert.equal(m.ratingMax, max);
    assert.ok(m.medals.gold < max);
  }
});

test('routes: fallbacks exist, follow the terrain features and stay usable', () => {
  const w = {};
  for (const n of ['convoy', 'gorge', 'river']) {
    const r = getRoute(w, n);
    assert.ok(r.length > 10, n);
    const p = makePath(r);
    assert.ok(p.length > 600, `${n} ${p.length}`);
    const out = new THREE.Vector3();
    p.sample(p.length / 2, out); assert.ok(Number.isFinite(out.x + out.y + out.z));
  }
  const river = getRoute(w, 'river');
  assert.ok(river.every(q => q.y < 0), 'river runs below the fields');
});

// ---------------------------------------------------------------- signal coverage where the missions fly
function quality(game, pos) {
  const p = game.player; p.state = 'flying'; p.alive = true; p.pos.copy(pos);
  game.events.emit('player:takeoff', {});
  game.systems.signal.update(1 / 60);
  return game.systems.signal.quality;
}
test('signal: link stays above 0.5 along the gorge, the river trench and at the forward pads of the missions using them', () => {
  const { game } = setup('m6');
  const bad = [];
  for (const [x, z] of GORGE) { if (Math.hypot(x, z) > LAYOUT.playRadius) continue; const q = quality(game, new THREE.Vector3(x, heightAt(x, z) + 15, z)); if (q <= 0.5) bad.push(['gorge', x | 0, z | 0, q.toFixed(2)]); }
  for (const [x, z] of RIVER) { if (Math.hypot(x, z) > LAYOUT.playRadius - 60) continue; const q = quality(game, new THREE.Vector3(x, WATER_LEVEL + 4, z)); if (q <= 0.5) bad.push(['river', x | 0, z | 0, q.toFixed(2)]); }
  for (const m of MISSIONS) {
    const g = setup(m.id).game;
    for (const id of m.pads) {
      const pad = g.world.allPads.find(p => p.id === id);
      const q = quality(g, new THREE.Vector3(pad.pos.x, pad.pos.y + 8, pad.pos.z));
      if (q <= 0.5) bad.push([m.id, id, q.toFixed(2)]);
    }
  }
  assert.deepEqual(bad, []);
});

// ---------------------------------------------------------------- campaign
function memStore() { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), map: m }; }
test('campaign: m1 unlocked, each mission unlocks after the previous is complete; medals keep the best', () => {
  const storage = memStore();
  const c = createCampaign({ storage });
  assert.equal(c.isUnlocked('m1'), true); assert.equal(c.isUnlocked('m2'), false);
  c.record({ missionId: 'm1', success: false, score: 900 });
  assert.equal(c.isUnlocked('m2'), false);
  c.record({ missionId: 'm1', success: true, score: 3000, medal: 'silver', rating: 6000, time: 200 });
  assert.equal(c.isUnlocked('m2'), true); assert.equal(c.isUnlocked('m3'), false);
  c.record({ missionId: 'm1', success: true, score: 2000, medal: 'bronze', rating: 4000, time: 180 });
  const e = c.list()[0];
  assert.equal(e.medal, 'silver'); assert.equal(e.best, 3000); assert.equal(e.done, true); assert.equal(e.attempts, 3); assert.equal(e.bestTime, 180);
  assert.equal(c.next('m1'), 'm2'); assert.equal(c.next('m8'), null);
  const c2 = createCampaign({ storage });
  assert.equal(c2.isUnlocked('m2'), true, 'persisted');
  c2.reset(); assert.equal(c2.isUnlocked('m2'), false);
  const c3 = createCampaign({ storage: null });
  assert.doesNotThrow(() => c3.record({ missionId: 'm1', success: true }));
  assert.equal(c3.list().length, 8);
  c3.unlockAll(); assert.equal(c3.isUnlocked('m8'), true);
});

// ---------------------------------------------------------------- routes against the real world's obstacles
import { routeHits } from '../../src/missions/routes.js';
test('every route handed to an enemy or actor stays clear of world.obstacles (hard obstacles), for several seeds', () => {
  const bad = [];
  let checked = 0;
  for (const id of ['m3', 'm6', 'm7', 'm8']) for (const seed of [1, 2, 3, 4]) {
    const { game, mission } = setup(id, seed, { real: true });
    if (id === 'm7') { takeoff(game); for (let k = 0; k < 4; k++) mission.skipPhase(); }    // lake waves are built phase by phase
    assert.ok(mission.routes.length > 0, `${id} routes recorded`);
    for (const r of mission.routes) {
      checked++;
      const hits = routeHits(game.world, r.points, r.spec);
      if (hits.length) bad.push([id, seed, r.name, hits.slice(0, 3).map(h => `${h.kind}@${h.x | 0},${h.z | 0}`).join(' ')]);
    }
  }
  assert.ok(checked >= 30, `checked ${checked}`);
  assert.deepEqual(bad, []);
});

test('the river runner goes under both bridges and over the weir; the carrier crosses Brindle Bridge high on purpose', () => {
  const { game, mission } = setup('m6', 2, { real: true });
  const L = game.world.landmarks, river = mission.routes.find(r => r.name === 'courier-river').points;
  const nearest = pos => river.reduce((b, p) => (Math.hypot(p.x - pos.x, p.z - pos.z) < Math.hypot(b.x - pos.x, b.z - pos.z) ? p : b));
  const surfY = p => Math.max(heightAt(p.x, p.z), WATER_LEVEL) + 7.5;
  const fbLow = L.footbridge.pos.y - WATER_LEVEL < 13;
  assert.equal(mission.plan.riverGoal, fbLow ? 'footbridge' : 'lake');
  for (const [name, top, pos] of [['bridge', L.bridge.deckY, L.bridge.pos], ...(fbLow ? [] : [['footbridge', L.footbridge.pos.y, L.footbridge.pos]])]) {
    const p = nearest(pos);
    assert.ok(Math.hypot(p.x - pos.x, p.z - pos.z) < 25, `${name} on the route`);
    assert.ok(surfY(p) < top - 2, `${name}: courier altitude ${surfY(p).toFixed(1)} under the deck ${top.toFixed(1)}`);
  }
  if (fbLow) { const end = river.at(-1); assert.ok(Math.hypot(end.x - L.footbridge.pos.x, end.z - L.footbridge.pos.z) > 40, 'low footbridge: the run ends short of it'); }
  const w = nearest(L.weir.pos);
  assert.ok(Math.hypot(w.x - L.weir.pos.x, w.z - L.weir.pos.z) < 15, 'over the weir');
  const c = setup('m8', 2, { real: true }).mission.routes.find(r => r.name === 'carrier').points;
  const atBridge = c.reduce((b, p) => (Math.hypot(p.x - L.bridge.pos.x, p.z - L.bridge.pos.z) < Math.hypot(b.x - L.bridge.pos.x, b.z - L.bridge.pos.z) ? p : b));
  assert.ok(atBridge.y > L.bridge.deckY + 40, 'carrier is well above the deck');
});

test('M2: the wind blows from the side the raids come from; M5 pack scale is restored when the mission ends', () => {
  const { game, mission } = setup('m2', 5, { real: true });
  playToEnd(game);
  const log = game.world.windLog;
  assert.ok(log.length >= 4, `wind set ${log.length} times`);
  const COMPASS = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
  const a = log[0], b = COMPASS[mission.plan.axes.w1] * Math.PI / 180;
  // raids spawn at (sin b, -cos b); the wind blows toward (sin a, cos a): opposite directions
  assert.ok(Math.abs(Math.sin(a) + Math.sin(b)) < 1e-6 && Math.abs(Math.cos(a) - -(-Math.cos(b))) < 1e-6);
  const g5 = setup('m5', 1, { battery: true });
  assert.equal(g5.game.systems.battery.capacityScale, 0.6);
  g5.mission.skipPhase(); g5.mission.skipPhase(); g5.mission.skipPhase();
  assert.equal(g5.mission.state, 'complete');
  assert.equal(g5.game.systems.battery.capacityScale, 1);
  const g6 = setup('m5', 1, { battery: true }); g6.mission.reset();
  assert.equal(g6.game.systems.battery.capacityScale, 1);
});

test('escaped enemies are never kills; leakers are a stated win rule (M7 heavies, M5 bombers)', () => {
  // M7: three heavies may get through (the all-nine bonus fails); the fourth ends the mission
  const run7 = (escapes, seed = 3) => {
    const { game, mission } = setup('m7', seed);
    takeoff(game); step(game, 8);
    let guard = 0, out = 0;
    while (mission.state === 'active' && guard++ < 4000) {
      step(game, 0.5);
      for (const e of [...game.enemies.list]) {
        if (e.tag === 'heavy' && out < escapes) { out++; game.events.emit('enemy:escaped', { enemy: e }); game.enemies.kill(e, 'escape'); }
        else game.enemies.kill(e, 'ram');
      }
    }
    return mission;
  };
  let m = run7(3);
  assert.equal(m.state, 'complete', `ended ${m.state} in ${m.phase?.id}`);
  assert.equal(m.result.objectives.find(o => o.id === 'heavies').state, 'failed');
  assert.equal(m.result.objectives.find(o => o.id === 'leak').state, 'done');
  assert.equal(m.script.killed('heavy'), 6, 'escapes are not kills');
  m = run7(99);
  assert.equal(m.state, 'failed'); assert.equal(m.result.reason, 'heavies');
  assert.match(m.result.reasonText, /fourth heavy/i);
  assert.equal(m.script.killed('heavy'), 0);
  // M5: two bombers may get away; the third fails the night
  const run5 = escapes => {
    const b = setup('m5', 3).game;
    takeoff(b);
    let guard = 0, out = 0;
    while (b.mission.state === 'active' && guard++ < 3000) {
      step(b, 0.5);
      for (const e of [...b.enemies.list]) {
        if (e.tag === 'bomber' && out < escapes) { out++; b.events.emit('enemy:escaped', { enemy: e }); b.enemies.kill(e, 'escape'); }
        else b.enemies.kill(e, 'despawn');
      }
    }
    return b.mission;
  };
  m = run5(2);
  assert.equal(m.state, 'complete');
  assert.equal(m.result.objectives.find(o => o.id === 'bombers').state, 'failed');
  assert.equal(m.result.objectives.find(o => o.id === 'bombers').count, '0/6');
  m = run5(99);
  assert.equal(m.state, 'failed'); assert.equal(m.result.reason, 'bombers');
});

test('M8: a carrier that leaves without being killed ends the mission instead of hanging', () => {
  const { game, mission } = setup('m8', 2);
  takeoff(game);
  let g = 0; while (!game.enemies.list.some(e => e.tag === 'carrier') && g++ < 600) { step(game, 0.5); for (const e of [...game.enemies.list]) if (e.tag === 'jammer') game.enemies.kill(e, 'ram'); }
  const c = game.enemies.list.find(e => e.tag === 'carrier');
  assert.ok(c, 'carrier spawned');
  game.enemies.kill(c, 'despawn');
  step(game, 0.5);
  assert.equal(mission.state, 'failed'); assert.equal(mission.result.reason, 'carrier');
});

test('after the last mission the result carries the campaign summary', () => {
  const { game, mission } = setup('m8', 5);
  game.campaign = createCampaign({ storage: null });
  game.campaign.record({ missionId: 'm1', success: true, medal: 'gold', rating: 9000, time: 200 });
  playToEnd(game);
  const r = mission.result;
  assert.equal(r.success, true);
  const c = r.campaignComplete;
  assert.ok(c && c.total === 8 && c.endlessUnlocked === true);
  assert.equal(c.medals.gold + c.medals.silver + c.medals.bronze, 2);
  assert.equal(c.bestTimes.m1, 200); assert.ok(c.bestTimes.m8 > 0);
  const m1 = setup('m1', 5); playToEnd(m1.game);
  assert.equal(m1.mission.result.campaignComplete, null);
});

test('storm lightning is called 2 s ahead and only hurts a drone high in the open', () => {
  const hit = agl => {
    const { game, mission } = setup('m7', 9, { real: true });
    takeoff(game); step(game, 8);
    const p = game.player, dmg = [];
    p.damage = (a, cause) => dmg.push(cause);
    const x = 300, z = 600, gy = Math.max(heightAt(x, z), WATER_LEVEL);
    const place = () => { p.state = 'flying'; p.pos.set(x, gy + agl, z); p.prevPos.copy(p.pos); };
    place();
    mission.script.rng = () => 0;                 // bolt as close as it comes
    let warned = 0;
    game.events.on('mission:event', e => { if (e.id === 'lightning-warning') warned++; });
    const ev = mission.def.events.find(e => e.id === 'lightning-strike');
    ev.run(mission.script, { count: 1 });
    assert.equal(warned, 1);
    assert.ok(mission.markers.some(m => m.label === 'STRIKE'));
    for (let i = 0; i < 25; i++) { place(); step(game, 0.1); }
    return dmg.includes('lightning');
  };
  assert.equal(hit(80), true, 'high in the open');
  assert.equal(hit(15), false, 'low is safe');
});

// ------------------------------------------------------------------ fix round 2
// TODO for the world / layout owners (not missions files): at +10 m pad-a's rail clips House 17 and House 26
// (11-12 m tall, 77 m and 121 m out), pad-b's (yaw 3pi/4) runs into a pylon, pad-e's into rising terrain.
test('launch rails: every start pad is clear of obstacles and buildings for 150 m at +10 m, and of terrain at climb-out height', async () => {
  const { gateLineHits } = await import('../../src/missions/routes.js');
  const game = makeTestGame({ mode: 'campaign' }); addRealWorld(game);
  for (const m of MISSIONS) {
    const pad = (game.world.allPads || game.world.pads).find(p => p.id === m.pads[0]);
    assert.ok(pad, `${m.id} start pad ${m.pads[0]}`);
    // the rail points along (-sin yaw, -cos yaw): the gate-line check runs along (sin, cos) both ways
    const fx = -Math.sin(pad.yaw), fz = -Math.cos(pad.yaw);
    const mid = new THREE.Vector3(pad.pos.x + fx * 85, pad.pos.y + 10, pad.pos.z + fz * 85);
    // buildings and hard obstacles at +10 m; rising ground at the climb-out hold height (pad + 28 m), which the
    // player's climb-out reaches before it lets the drone go forward fast
    const hits = gateLineHits(game.world, mid, pad.yaw, 70).filter(h => h.name !== pad.name && h.kind !== 'terrain');
    assert.deepEqual(hits, [], `${m.id} ${pad.id} rail: ${JSON.stringify(hits)}`);
    mid.y = pad.pos.y + 28;
    const ground = gateLineHits(game.world, mid, pad.yaw, 70).filter(h => h.kind === 'terrain');
    assert.deepEqual(ground, [], `${m.id} ${pad.id} rail at climb-out height: ${JSON.stringify(ground)}`);
  }
});

test('rating: the best reachable rating clears gold by 5 %; hidden primaries are outside the maximum', () => {
  for (const m of MISSIONS) {
    const prim = m.objectives.filter(o => o.kind === 'primary' && !o.hidden).length, bonus = m.objectives.filter(o => o.kind === 'bonus').length;
    const max = prim * RATING.primary + bonus * RATING.bonus + (m.sites.length ? RATING.sites : 0) + RATING.time + RATING.airframes + RATING.skill;
    assert.equal(m.ratingMax, max, m.id);
    assert.ok(max >= m.medals.gold * 1.05, `${m.id} max ${max} gold ${m.medals.gold}`);
    assert.ok(m.medals.bronze < m.medals.silver && m.medals.silver < m.medals.gold, m.id);
  }
  // M5: no airframe bonus counted twice, lights and restart never both reachable
  const m5 = missionById('m5');
  assert.ok(!m5.objectives.some(o => o.id === 'noloss'));
  assert.ok(m5.objectives.find(o => o.id === 'restart').hidden);
});

test('escalation: never in timed phases or under a mission clock, only when the pilot makes no progress', () => {
  // M5's shift runs under the DAWN clock: no escalation in 330 s of a pilot doing nothing
  const a = setup('m5', 7);
  a.game.events.emit('player:takeoff', {});
  for (let i = 0; i < 3300 && a.mission.state === 'active'; i++) a.mission.update(0.1);
  assert.equal(a.mission.events.filter(e => e.id === 'escalation').length, 0, 'm5 escalated');
  // M3's road and bridge phases are off too
  assert.equal(missionById('m3').phases.find(p => p.id === 'road').escalate, false);
  assert.equal(missionById('m3').phases.find(p => p.id === 'bridge').escalate, false);
  // a player-driven phase with no progress escalates; one with kills does not
  const b = setup('m2', 7);
  b.game.events.emit('player:takeoff', {});
  for (let i = 0; i < 2000 && b.mission.phase?.id !== 'raid1'; i++) b.mission.update(0.1);
  b.mission.script.vars.noEnd = true;
  const ph = b.mission.def.phases[0]; const keep = ph.done; ph.done = () => false;
  b.game.player.state = 'landed';                   // not engaging: sat on a pad
  for (let i = 0; i < 1900; i++) b.mission.update(0.1);
  const idle = b.mission.events.filter(e => e.id === 'escalation').length;
  ph.done = keep;
  assert.ok(idle >= 1, `idle pilot: ${idle} escalations`);
  assert.ok(b.mission.adaptLog.some(x => x.kind === 'escalation'));
});

test('split children carry their parent tag and run, so a raid is not cleared with its swarmlets inbound', () => {
  const { game, mission } = setup('m2', 3);
  game.events.emit('player:takeoff', {});
  const parent = mission.script.spawnNow('splitter', new THREE.Vector3(0, 80, 0), { tag: 'r9' });
  assert.ok(parent);
  const kids = [game.enemies.spawn('swarmlet', new THREE.Vector3(1, 80, 0), {}), game.enemies.spawn('swarmlet', new THREE.Vector3(-1, 80, 0), {})];
  game.events.emit('enemy:split', { enemy: parent, children: kids });
  game.enemies.kill(parent, 'ram');
  assert.equal(mission.script.cleared('r9'), false, 'swarmlets still up');
  assert.ok(kids.every(k => k.tag === 'r9'));
  for (const k of kids) game.enemies.kill(k, 'ram');
  assert.equal(mission.script.cleared('r9'), true);
});

test('M5: a plant still dark at dawn is a loss, never a completed restart', () => {
  const { game, mission } = setup('m5', 5, { real: true });
  game.events.emit('player:takeoff', {});
  for (let i = 0; i < 100; i++) mission.update(0.1);
  const sub = game.world.targets.find(t => t.id === 'plant-substation');
  game.systems.defense.damageTarget(sub, 1, null, 'test');
  assert.ok(mission.script.vars.dark);
  // hold the plant up so only the dark rule can end it
  for (let i = 0; i < 6000 && mission.state === 'active'; i++) { for (const t of game.world.targets) if (t.site === 'plant') t.hp = t.maxHp; mission.update(0.1); }
  assert.equal(mission.state, 'failed');
  assert.notEqual(mission.result.objectives.find(o => o.id === 'restart').state, 'done');
  assert.ok(mission.result.tip && mission.result.tip.length > 20);
});

test('M5: a dark plant cannot outlast six minutes on its own', () => {
  const { game, mission } = setup('m5', 5, { real: true });
  game.events.emit('player:takeoff', {});
  for (let i = 0; i < 50; i++) mission.update(0.1);
  game.systems.defense.damageTarget(game.world.targets.find(t => t.id === 'plant-substation'), 1, null, 'test');
  let t = 0;
  for (; t < 360 && mission.state === 'active'; t += 0.1) mission.update(0.1);
  assert.equal(mission.state, 'failed');
  assert.ok(t < 300, `dark plant lasted ${t.toFixed(0)} s`);
});

test('M7: a heavy reaching the end of its lake route gets through: escaped, gone, a modest hit on the mast', () => {
  const { game, mission } = setup('m7', 4, { real: true });
  game.events.emit('player:takeoff', {});
  for (let i = 0; i < 300 && !mission.script.tagged('heavy').length; i++) mission.update(0.1);
  const h = mission.script.tagged('heavy')[0];
  assert.ok(h && h.__end, 'teaching heavy up');
  h.pos.set(h.__end.x, h.__end.y, h.__end.z);
  const before = mission.script.integrity('relay');
  mission.update(0.1);
  assert.equal(h.alive, false);
  assert.ok(evs(game, 'enemy:escaped').some(p => p.enemy === h));
  const cost = before - mission.script.integrity('relay');
  assert.ok(cost > 0 && cost <= 0.08, `teaching heavy cost ${(cost * 100).toFixed(1)} %`);
  assert.equal(mission.state, 'active');
});

test('result: next-medal gaps and a concrete tip on failure', () => {
  const { game, mission } = setup('m4', 2);
  game.events.emit('player:takeoff', {});
  mission.script.fail('relay', 'The relay mast is down.');
  const r = mission.result;
  assert.ok(typeof r.tip === 'string' && r.tip.length > 30 && r.tip !== 'Mission failed.');
  const w = setup('m1', 2);
  w.game.events.emit('player:takeoff', {});
  for (let i = 0; i < 40; i++) w.mission.skipPhase();
  assert.equal(w.mission.state, 'complete');
  for (const x of w.mission.result.missed) assert.ok(x.part && x.need > x.have && x.tip, JSON.stringify(x));
});

test('campaign: three failures open the next mission and offer reduced threat; assist caps the medal and thins the enemy', () => {
  const store = new Map(), storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const c = createCampaign({ storage });
  assert.equal(c.isUnlocked('m3'), false);
  for (let i = 0; i < 3; i++) c.record({ missionId: 'm2', success: false });
  // m2 is locked behind m1, but its three failures still open m3 and offer assist on m2
  assert.equal(c.attempts('m2'), 3);
  assert.equal(c.isUnlocked('m3'), true);
  assert.equal(c.offerAssist('m2'), true);
  const { game, mission } = setup('m1', 2);
  game.campaign = { assist: true };
  mission.start('m1', { seed: 2 });
  assert.equal(mission.assist, true);
  assert.equal(game.systems.defense.damageScale, 0.75);
  game.events.emit('player:takeoff', {});
  for (let i = 0; i < 40; i++) mission.skipPhase();
  assert.notEqual(mission.result.medal, 'gold');
  assert.ok(mission.result.assist && /silver/.test(mission.result.assistText));
  assert.equal(game.systems.defense.damageScale, 1);
});

test('the pass gate carries a permanent repeater in every mission and in Long Watch', () => {
  for (const id of [...MISSIONS.map(m => m.id), 'endless']) {
    const { game } = setup(id, 1, { real: true });
    const names = (game.systems.signal.sources || []).map(s => s.name);
    if (!game.world.landmarks?.passGate) continue;
    assert.ok(names.includes('Pass repeater'), `${id}: ${names.join(', ')}`);
  }
});

test('campaign: a damaged save entry (not an object) does not crash record() or list()', () => {
  const store = new Map([['k', JSON.stringify({ m1: 'x', m2: 7, m3: null })]]);
  const c = createCampaign({ key: 'k', storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) } });
  assert.doesNotThrow(() => c.list());
  const r = c.record({ missionId: 'm1', success: true, medal: 'bronze', rating: 5000, score: 1 });
  assert.ok(r !== undefined);
  assert.equal(c.attempts('m1'), 1);
  assert.doesNotThrow(() => c.record({ missionId: 'm2', success: false, medal: 'none', rating: 0, score: 0 }));
});
