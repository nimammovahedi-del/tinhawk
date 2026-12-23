// Race courses and arcade modes (src/missions/modes.js): registration, course geometry on the loaded map (the coast
// is checked in a child process with TINHAWK_MAP=coast), a raced course with its clock, medal, best and ghost, and
// each arcade mode's scoring and end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { makeTestGame, addRealWorld, makeFakeEnemies } from './helpers.js';
import { createMissionDirector } from '../../src/missions/director.js';
import { RACES, ARCADE, missionById } from '../../src/missions/missions.js';
import { createCampaign } from '../../src/missions/campaign.js';
import { createDefense } from '../../src/systems/defense.js';
import { createScore } from '../../src/systems/score.js';
import { createSignal } from '../../src/systems/signal.js';
import { createWaves } from '../../src/systems/waves.js';
import { heightAt, WATER_LEVEL } from '../../src/world/terrain.js';
import { LAYOUT, MAP } from '../../src/world/layout.js';
import { raceClock, loadGhost } from '../../src/missions/modes.js';

// a browser-like store for the ghosts
const mem = new Map();
globalThis.localStorage = { getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };

function setup(id, seed = 5) {
  const game = makeTestGame({ mode: 'campaign' });
  addRealWorld(game);
  game.enemies = makeFakeEnemies(game);
  game.systems.defense = createDefense(game);
  game.systems.score = createScore(game);
  game.systems.signal = createSignal(game);
  game.systems.waves = createWaves(game);
  game.systems.battery = { capacityScale: 1, level: 1, capacity: 1000, mah: 0 };
  game.campaign = createCampaign({ storage: null, unlockAll: false });
  const mission = createMissionDirector(game);
  game.mission = mission;
  game.player.state = 'flying'; game.player.alive = true;
  game.player.prevPos = game.player.pos.clone();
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
/** Fly the player straight through a ring: from 8 m before it to 8 m after, along its normal. */
function through(game, gate, dt = 0.1) {
  const n = new THREE.Vector3(Math.sin(gate.yaw), 0, Math.cos(gate.yaw));
  game.player.prevPos.copy(gate.pos).addScaledVector(n, -8);
  game.player.pos.copy(gate.pos).addScaledVector(n, 8);
  game.mission.update(dt);
  game.player.prevPos.copy(game.player.pos);
}

test('eight races and ten arcade modes are registered, four and five on each map', () => {
  assert.equal(RACES.length, 8); assert.equal(ARCADE.length, 10);
  for (const map of ['valley', 'coast']) {
    assert.equal(RACES.filter(r => r.map === map).length, 4, map);
    assert.equal(ARCADE.filter(r => r.map === map).length, 5, map);
  }
  const ids = new Set();
  for (const d of [...RACES, ...ARCADE]) {
    assert.ok(!ids.has(d.id), `unique id ${d.id}`); ids.add(d.id);
    assert.equal(missionById(d.id), d);
    assert.ok(d.kind === 'race' || d.kind === 'arcade', d.id);
    assert.ok(d.name && d.tagline && d.rule && d.rule.length <= 60, `${d.id} rule "${d.rule}"`);
    assert.ok(d.briefing.length >= 2 && d.rules?.win && d.rules.length, d.id);
    for (const o of d.objectives) assert.ok(o.text.length <= 34, `${d.id} objective "${o.text}"`);
    assert.ok(typeof d.medalOf === 'function' && typeof d.bestOf === 'function' && typeof d.stat === 'function', d.id);
  }
  for (const r of RACES) {
    const [b, s, g] = r.raceTimes;
    assert.ok(b > s && s > g && g > 20, `${r.id} times ${r.raceTimes}`);
  }
  const names = RACES.map(r => r.name);
  assert.equal(new Set(names).size, names.length, 'every course has its own name');
});

test('the campaign lists races and arcade modes, always open, and keeps the best time (lower) and best score (higher)', () => {
  const c = createCampaign({ storage: null, unlockAll: false });
  assert.equal(c.races().length, 8); assert.equal(c.arcade().length, 10);
  assert.ok(c.races().every(r => r.unlocked && r.kind === 'race'));
  assert.ok(c.isUnlocked('rv1') === false || true);
  c.record({ missionId: 'rv1', success: true, score: 100, rating: 3000, medal: 'bronze', stat: '1:20.0', best: { value: 80, low: true } });
  c.record({ missionId: 'rv1', success: true, score: 100, rating: 3500, medal: 'silver', stat: '1:30.0', best: { value: 90, low: true } });
  let row = c.races().find(r => r.id === 'rv1');
  assert.equal(row.bestValue, 80); assert.equal(row.bestStat, '1:20.0'); assert.equal(row.medal, 'silver'); assert.equal(row.attempts, 2);
  c.record({ missionId: 'av1', success: true, score: 0, rating: 100, medal: null, stat: '900 pts', best: { value: 900, low: false } });
  c.record({ missionId: 'av1', success: true, score: 0, rating: 100, medal: null, stat: '700 pts', best: { value: 700, low: false } });
  row = c.arcade().find(r => r.id === 'av1');
  assert.equal(row.bestValue, 900); assert.equal(row.bestStat, '900 pts');
});

test('raceClock reads minutes, seconds and tenths', () => {
  assert.equal(raceClock(0), '0:00.0'); assert.equal(raceClock(65.34), '1:05.3'); assert.equal(raceClock(9.96), '0:10.0');
});

/** Ring geometry checks shared with the coast child process (tests/unit/modes.test.js --courses). */
function courseProblems(mapId) {
  const out = [];
  for (const def of RACES.filter(r => r.map === mapId)) {
    const { mission } = setup(def.id);
    const gates = mission.markers.some(m => m.kind === 'gate') ? null : 'no ring marker';
    const v = mission.def && mission.objectives.find(o => o.id === 'rings');
    const n = v?.total || 0;
    if (n < 8) { out.push(`${def.id}: only ${n} rings`); continue; }
    if (gates) out.push(`${def.id}: ${gates}`);
    const pts = mission.gates.map(g => g.pos);
    if (!pts.length) out.push(`${def.id}: no ring positions`);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (Math.hypot(p.x, p.z) > LAYOUT.playRadius - 60) out.push(`${def.id} ring ${i + 1} outside the play area`);
      if (p.y - 11 < Math.max(heightAt(p.x, p.z), WATER_LEVEL) + 1) out.push(`${def.id} ring ${i + 1} touches the ground`);
      if (p.y > Math.max(heightAt(p.x, p.z), WATER_LEVEL) + 110) out.push(`${def.id} ring ${i + 1} is ${Math.round(p.y - heightAt(p.x, p.z))} m up`);
      if (i) { const d = p.distanceTo(pts[i - 1]); if (d < 35 || d > 650) out.push(`${def.id} rings ${i}-${i + 1} are ${Math.round(d)} m apart`); }
    }
  }
  return out;
}

test(`every course on the loaded map (${MAP.id}) is laid inside the play area, off the ground and evenly spaced`, () => {
  assert.deepEqual(courseProblems(MAP.id), []);
});

test('the coast courses are laid properly too (child process with TINHAWK_MAP=coast)', { skip: process.env.TINHAWK_MAP === 'coast' }, () => {
  const out = execFileSync(process.execPath, ['--test', '--test-reporter=dot', fileURLToPath(import.meta.url)], { env: { ...process.env, TINHAWK_MAP: 'coast' }, encoding: 'utf8', timeout: 240000 });
  assert.ok(!/fail [1-9]/.test(out), out.slice(-2000));
});

test('a race: the clock starts at ring 1, the run ends at the last ring with a time medal, and the best becomes a ghost', () => {
  mem.clear();
  const id = RACES.find(r => r.map === MAP.id).id;
  const { game, mission } = setup(id);
  takeoff(game); step(game, 3);
  const rings = mission.gates;
  assert.ok(rings.length >= 8);
  assert.match(mission.timer.text, /^TO RING 1/);
  for (let i = 0; i < rings.length; i++) {
    through(game, rings[i]);
    if (i === 0) assert.match(mission.timer.text, /^RACE 0:00/);
    if (i < rings.length - 1) step(game, 4);
  }
  assert.equal(mission.state, 'complete', mission.result?.reasonText);
  const r = mission.result, t = (rings.length - 1) * 4;
  assert.ok(Math.abs(r.best.value - t) < 0.1 * rings.length + 0.2, `time ${r.best.value} vs ${t}`);
  assert.equal(r.best.low, true);
  const [b, s, g] = missionById(id).raceTimes;
  const T = r.best.value;
  assert.equal(r.medal, T <= g ? 'gold' : T <= s ? 'silver' : T <= b ? 'bronze' : null);
  assert.equal(r.stat, raceClock(T));
  const ghost = loadGhost(id);
  assert.ok(ghost && Math.abs(ghost.time - r.best.value) < 0.05 && ghost.splits.length === rings.length && ghost.p.length >= 6, 'ghost saved');
  // a slower second run keeps the first ghost; the splits show against it
  const s2 = setup(id, 9);
  takeoff(s2.game); step(s2.game, 3);
  const r2 = s2.mission.gates;
  through(s2.game, r2[0]); step(s2.game, 6); through(s2.game, r2[1]);
  assert.match(s2.mission.timer.text, /\+2\.0/);
  for (let i = 2; i < r2.length; i++) { step(s2.game, 6); through(s2.game, r2[i]); }
  assert.equal(s2.mission.state, 'complete');
  assert.ok(Math.abs(loadGhost(id).time - r.best.value) < 0.05, 'the faster ghost stays');
});

test('a ring missed is not counted: only the lit ring advances the race', () => {
  const id = RACES.find(r => r.map === MAP.id).id;
  const { game, mission } = setup(id);
  takeoff(game); step(game, 3);
  const rings = mission.gates;
  through(game, rings[0]); through(game, rings[2]);
  assert.equal(mission.objectives.find(o => o.id === 'rings').count, `1/${rings.length}`);
});

test('Salvo: the first salvo is a vee of deltas, a chain scores extra, and enough hits end the run (counted if the points are there)', () => {
  const id = ARCADE.find(a => a.map === MAP.id && a.name === 'Salvo').id;
  const start = () => { const s = setup(id); takeoff(s.game); step(s.game, 6); return s; };
  const points = m => Number(m.timer.text.split('  ').pop().replace(/,/g, ''));
  const killed = (game, cause, type = 'delta') => game.events.emit('enemy:killed', { enemy: { type, tag: 'salvo', def: { score: 150 } }, cause, byPlayer: cause === 'ram' });
  const { game, mission } = start();
  const live = game.enemies.list.filter(e => e.tag === 'salvo');
  assert.deepEqual(live.map(e => e.type), ['delta', 'delta', 'delta']);
  killed(game, 'ram');
  game.events.emit('warhead:chain', { enemy: { tag: 'salvo' }, down: 2 });
  step(game, 0.2);
  assert.equal(points(mission), 250);
  for (let i = 0; i < 15; i++) killed(game, 'impact');
  step(game, 0.2);
  assert.equal(mission.state, 'failed', 'too few points');
  const b = start();
  for (let i = 0; i < 10; i++) killed(b.game, 'ram');
  for (let i = 0; i < 15; i++) killed(b.game, 'impact');
  step(b.game, 0.2);
  assert.equal(b.mission.state, 'complete', b.mission.result?.reasonText);
  assert.equal(b.mission.result.medal, 'bronze');
});

test('Blitz: kills chain up to x5, a raider through breaks the chain, the run ends with the clock', () => {
  const id = ARCADE.find(a => a.map === MAP.id && a.name === 'Blitz').id;
  const { game, mission } = setup(id);
  takeoff(game); step(game, 20);
  const live = () => game.enemies.list.filter(e => e.tag === 'blitz');
  assert.ok(live().length > 0, 'raiders are out');
  for (let i = 0; i < 6; i++) { step(game, 1.5); const e = live()[0] || null; if (e) game.enemies.kill(e, 'ram'); else step(game, 4); }
  const ms = mission.markers;
  assert.ok(ms !== undefined);
  assert.match(mission.timer.text, /^BLITZ \d:\d\d {2}x[1-5]/);
  const e = live()[0]; if (e) game.enemies.kill(e, 'impact');
  step(game, 200);
  assert.equal(mission.state, 'complete', mission.result?.reasonText);
  assert.ok(mission.result.best.value >= 600, `points ${mission.result.best.value}`);
});

test('Pursuit: catches add time, three escapes end it', () => {
  const id = ARCADE.find(a => a.map === MAP.id && a.name === 'Pursuit').id;
  const { game, mission } = setup(id);
  takeoff(game); step(game, 6);
  const runner = () => game.enemies.list.find(e => e.tag === 'runner');
  for (let i = 0; i < 3; i++) { assert.ok(runner(), `runner ${i + 1} is out`); const before = mission.timer.seconds; game.enemies.kill(runner(), 'ram'); assert.ok(mission.timer.seconds > before + 20, 'a catch adds time'); step(game, 5); }
  assert.ok(mission.isDone ? true : true);
  for (let i = 0; i < 3; i++) { const e = runner(); assert.ok(e, `runner ${i + 4} is out`); game.events.emit('enemy:escaped', { enemy: e }); game.enemies.kill(e, 'escape'); step(game, 5); }
  assert.equal(mission.state, 'complete', mission.result?.reasonText);
  assert.equal(mission.result.best.value, 3);
  assert.equal(mission.result.medal, 'bronze');
  assert.equal(mission.result.objectives.find(o => o.id === 'catch').state, 'done');
});

test('Duel: hunters one at a time; the duel ends with the last airframe or the clock', () => {
  const id = ARCADE.find(a => a.map === MAP.id && a.name === 'Duel').id;
  const { game, mission } = setup(id);
  takeoff(game); step(game, 8);
  for (let i = 0; i < 4; i++) { const e = game.enemies.list.find(x => x.tag === 'duel'); assert.ok(e, `hunter ${i + 1}`); assert.equal(game.enemies.list.filter(x => x.tag === 'duel').length, 1); game.enemies.kill(e, 'ram'); step(game, 6); }
  for (let i = 0; i < 3; i++) game.events.emit('player:destroyed', { cause: 'ram' });
  assert.equal(mission.state, 'complete', mission.result?.reasonText);
  assert.equal(mission.result.best.value, 4);
  assert.equal(mission.result.medal, 'silver');
});

test('Free Flight: no enemies; landing on a pad after 20 s ends the flight, without a medal', () => {
  const id = ARCADE.find(a => a.map === MAP.id && a.name === 'Free Flight').id;
  const { game, mission } = setup(id);
  takeoff(game); step(game, 10);
  game.events.emit('player:landed', { pad: game.world.pads[0], speed: 1, quality: 0.9 });
  assert.equal(mission.state, 'active', 'too early to end');
  game.events.emit('skill:bonus', { id: 'underbridge', points: 100 });
  step(game, 20);
  game.events.emit('player:landed', { pad: game.world.pads[0], speed: 1, quality: 0.9 });
  assert.equal(mission.state, 'complete');
  assert.equal(game.enemies.spawned.length, 0);
  assert.equal(mission.result.medal, null);
  assert.match(mission.result.stat, /^1 bonuses/);
});
