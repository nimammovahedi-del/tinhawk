// Balance harness: the full headless game (REAL player + flight model, skill, battery, signal, enemies,
// combat, defense, score, director) flown through the controls object by honest pilots (tests/pilot-ai.mjs):
// human reaction delay, limited aim rate, aim noise, boost that drains, crashes, real takeoff and landing.
// After the round-2 judge's harness (test-output/judge-r2-missions/sim.mjs).
//   node tests/pilots.mjs <mission|all> <pilot|all> <nseeds>      prints the win-rate / length table
// Pilots: idle (never lifts), sitter (lifts, lands after 10 s, sits), rusher (flies the markers, never
// attacks), weak, average, strong (human levels), crasher (average, flies into the ground every 40 s).
import * as THREE from 'three';
import fs from 'node:fs';
import { makeTestGame, addRealWorld } from './unit/helpers.js';
import { createMissionDirector } from '../src/missions/director.js';
import { MISSIONS } from '../src/missions/missions.js';
import { createDefense } from '../src/systems/defense.js';
import { createScore } from '../src/systems/score.js';
import { createSignal } from '../src/systems/signal.js';
import { createWaves } from '../src/systems/waves.js';
import { createBattery } from '../src/systems/battery.js';
import { createSkill } from '../src/systems/skill.js';
import { createEnemyManager } from '../src/enemies/manager.js';
import { createCombat } from '../src/combat/combat.js';
import { createFlight } from '../src/player/flight.js';
import { createPlayer } from '../src/player/player.js';
import { surfaceAt } from '../src/world/terrain.js';
import { CONDITIONS } from '../src/world/theme.js';
import { createAutopilot } from './pilot-ai.mjs';

const PRIO = { courier: 8, carrierPod: 6, carrier: 6, heavy: 5, bomber: 5, jammer: 4, kamikaze: 3, splitter: 2, hunter: 1, scout: 2, swarmlet: 0 };
export const POLICIES = {
  idle:    { takeoff: false },
  sitter:  { sit: 10 },
  rusher:  { skill: 1, attack: false },
  weak:    { react: 0.3, skill: 0.55, pick: 'nearest', boost: false, aimNoise: 0.5, cruise: 0.85, pitAt: 0.12 },
  average: { react: 0.25, skill: 0.8, boost: 'armour', aimNoise: 0.2, caution: true },
  strong:  { react: 0.2, skill: 1.25, pick: 'priority', prio: PRIO, boost: true, pitAt: 0.25, smart: true },
  crasher: { react: 0.25, skill: 0.9, crashEvery: 40 },
};
export const SEEDS = n => Array.from({ length: n }, (_, i) => 11 + i * 101);
/** Upper bound of a mission's advertised length in seconds ("6 to 8 minutes" -> 480, "about 4 minutes" -> 240). */
export function advertisedMax(def) {
  const m = String(def.rules?.length || '').match(/(\d+)(?:\s*(?:to|-)\s*(\d+))?\s*min/);
  return m ? Number(m[2] || m[1]) * 60 : null;
}

export function runMission(id, seed, pilot, o = {}) {
  return runOne(id, pilot, seed, o);
}
export function runOne(id, pilot, seed, o = {}) {
  // 'endless' runs Long Watch: endless mode, so defense.js ends it with game:over when the plant or village falls
  const endless = id === 'endless';
  const game = makeTestGame({ mode: endless ? 'endless' : 'campaign' });
  const w = addRealWorld(game);
  // weather + wind like world.js
  const windDir = new THREE.Vector3(1, 0, 0); let wTime = 0, windTarget = 0, windRate = 0;
  w.weather = { id: 'day', rain: 0, lightning: 0, gust: 0.2, wind: 4, vis: 1, dir: Math.atan2(1, 0) };
  w.setConditions = (cid) => { const c = CONDITIONS[cid] || CONDITIONS.day; Object.assign(w.weather, { id: cid, rain: c.rain, lightning: c.lightning, gust: c.gust, wind: c.wind, vis: c.vis }); };
  w.setWindDir = (a, s = 8) => { windTarget = a; windRate = s > 0 ? 1 / s : Infinity; };
  w.windAt = (pos, out) => {
    const wz = w.weather, g = wz.gust;
    const a = Math.sin(wTime * 0.37 + pos.x * 0.004 + pos.z * 0.003) + 0.6 * Math.sin(wTime * 0.91 + pos.x * 0.011 - pos.z * 0.007 + 1.7);
    const b = Math.sin(wTime * 0.53 - pos.x * 0.006 + pos.z * 0.005 + 4.1) + 0.5 * Math.sin(wTime * 1.31 + pos.z * 0.013 + 0.6);
    const burst = Math.max(0, Math.sin(wTime * 0.21 + pos.x * 0.002) * Math.sin(wTime * 0.13 + 2.0)) ** 2;
    const s = wz.wind * (1 + g * (0.35 * a + 0.9 * burst)), side = wz.wind * g * 0.45 * b, up = wz.wind * g * 0.18 * Math.sin(wTime * 1.7 + pos.x * 0.02 + pos.z * 0.017);
    return out.set(windDir.x * s - windDir.z * side, up, windDir.z * s + windDir.x * side);
  };
  w.wind = new THREE.Vector3();
  w.sky = { flash() {} };
  game.settings = { flightMode: 'angle', sensitivity: 1, invertY: false, assist: 1 };
  game.__policy = { ...POLICIES[pilot], ...(o.policy || {}), rngSeed: seed };
  const flight = createFlight({ heightAt: surfaceAt });
  game.player = createPlayer(game, flight);
  game.enemies = createEnemyManager(game, { seed });
  game.combat = createCombat(game);
  game.systems.defense = createDefense(game);
  game.systems.score = createScore(game);
  game.systems.signal = createSignal(game);
  game.systems.waves = createWaves(game);
  game.systems.battery = createBattery(game);
  game.systems.skill = createSkill(game);
  const mission = createMissionDirector(game);
  game.mission = mission;
  const ap = createAutopilot(game); ap.enabled = true; game.__ap = ap;
  const E = game.events, pl = game.player;
  const T = () => Math.round(mission.flightTime);
  const tl = [], st = { deaths: {}, kills: 0, spawns: {}, landings: 0, pits: 0, deflect: 0, bonuses: {}, events: {}, maxAlive: 0, minBattery: 1, lockons: 0 };
  const log = s => { if (o.timeline) tl.push(`${T()} ${s}`); };
  E.on('mission:phase', p => log(`PHASE ${p.phase.id}`));
  E.on('mission:comms', p => log(`RADIO[${p.kind}] ${p.text}`));
  E.on('mission:objective', p => { if (p.objective.state === 'done' || p.objective.state === 'failed') log(`OBJ ${p.objective.id}=${p.objective.state}`); });
  E.on('mission:event', p => { st.events[p.id] = (st.events[p.id] || 0) + 1; if (p.id !== 'gate' && p.id !== 'lightning-warning') log(`EVENT ${p.id}`); });
  E.on('player:destroyed', p => { st.deaths[p.cause] = (st.deaths[p.cause] || 0) + 1; log(`DEATH ${p.cause}`); });
  E.on('player:takeoff', () => log('TAKEOFF'));
  E.on('player:landed', p => { st.landings++; log(`LANDED ${p.pad?.id || 'field'} q=${(p.quality ?? 0).toFixed(2)}`); });
  E.on('target:destroyed', p => log(`LOST ${p.target?.site}:${p.target?.name}`));
  E.on('enemy:spawn', p => { const e = p.enemy; if (e.def?.attached) return; st.spawns[e.type] = (st.spawns[e.type] || 0) + 1; if (o.spawns) log(`SPAWN ${e.type} ${e.tag ?? ''}`); });
  E.on('enemy:killed', p => { if (p.byPlayer) st.kills++; });
  E.on('ram:deflect', p => { st.deflect++; log(`DEFLECT speed=${(p.speed??0).toFixed(1)} need=${(p.need??0).toFixed(1)} pspd=${pl.flight.speed.toFixed(1)} boostCharge=${pl.flight.boostCharge?.toFixed(2)}`); });
  E.on('ram', p => log(`RAM ${p.enemy?.type} boosted=${!!p.boosted} spd=${(p.speed??0).toFixed?.(1)}`));
  E.on('enemy:lockon', () => st.lockons++);
  E.on('skill:bonus', p => { st.bonuses[p.kind] = (st.bonuses[p.kind] || 0) + 1; });

  let over = null; const siteBy = {};
  E.on('game:over', p => { over = p; log(`GAMEOVER ${p.reason} wave=${game.systems.waves.index}`); });
  E.on('wave:start', p => log(`WAVE ${p.index} ${p.name}${p.boss ? ' boss' : ''}`));
  E.on('target:damaged', p => { const k = p.source?.type || (typeof p.source === 'string' ? p.source : '?'); siteBy[k] = (siteBy[k] || 0) + (p.amount || 0); });
  if (o.assist) { if (game.campaign) game.campaign.assist = true; else game.campaign = { assist: true }; }
  mission.start(id, { seed });
  pl.beginRun({ select: false });
  // camper: the first defended site of the mission, else the launch pad
  if (game.__policy.camp === 'site') {
    const s = (MISSIONS.find(m => m.id === id)?.sites || [])[0];
    const tg = s && game.world.targets.filter(t => t.site === s);
    const c = tg && tg.length ? tg.reduce((a, t) => a.add(t.pos), new THREE.Vector3()).divideScalar(tg.length) : game.world.pads[0].pos.clone();
    ap.P.camp = c;
  }
  const dt = o.dt || 1 / 60, maxT = o.maxT || 1500;
  let spawned = 0; E.on('enemy:spawn', p => { if (!p.enemy?.def?.attached) spawned++; });
  const controls = {};
  let t = 0;
  while (t < maxT && !over && (mission.state === 'prelaunch' || mission.state === 'active')) {
    t += dt; game.time.now += dt; game.time.dt = dt; wTime += dt;
    // wind direction easing
    let d = windTarget - w.weather.dir; d = Math.atan2(Math.sin(d), Math.cos(d));
    if (Math.abs(d) > 1e-4) { w.weather.dir += d * Math.min(1, dt * windRate * 2.2); }
    windDir.set(Math.sin(w.weather.dir), 0, Math.cos(w.weather.dir));
    w.wind.copy(windDir).multiplyScalar(w.weather.wind);
    for (const k in controls) delete controls[k];
    ap.apply(controls, dt);
    pl.update(dt, controls);
    game.enemies.update(dt);
    game.combat.update(dt);
    mission.update(dt);
    game.systems.defense.update(dt); game.systems.battery.update(dt); game.systems.signal.update(dt); game.systems.score.update(dt); game.systems.skill.update(dt);
    o.onStep?.(game, t, mission);
    st.maxAlive = Math.max(st.maxAlive, game.enemies.list.filter(e => e.alive).length);
    if (pl.state === 'flying') st.minBattery = Math.min(st.minBattery, game.systems.battery.level);
    if (o.sample && Math.floor(t) !== Math.floor(t - dt) && Math.floor(t) % o.sample === 0) log(`~ phase=${mission.phase?.id} adapt=${mission.adapt.toFixed(2)} int=${mission.intensity.toFixed(2)} alive=${game.enemies.list.length} bat=${game.systems.battery.level.toFixed(2)} sites=${mission.sites.map(s => s.id + ':' + s.integrity.toFixed(2)).join(',')} ps=${pl.state}`);
  }
  const r = mission.result;
  if (endless) return { id, pilot, seed, endless: true, time: +t.toFixed(0), wave: game.systems.waves.index, reason: over ? over.reason : 'survived', losses: mission.losses, kills: st.kills, deaths: st.deaths, spawns: st.spawns, score: game.systems.score.score, siteBy: Object.fromEntries(Object.entries(siteBy).map(([k, v]) => [k, Math.round(v)])), timeline: tl };
  return {
    result: r, spawned, time: +t.toFixed(0), flightTime: +mission.flightTime.toFixed(0), adapt: mission.adaptLog || null,
    id, pilot, seed, state: mission.state, reason: r?.reason, text: r?.reasonText, phase: mission.phase?.id, wall: +t.toFixed(0),
    flight: +mission.flightTime.toFixed(0), medal: r?.medal || null, rating: r?.rating, ratingParts: r?.ratingParts?.map(p => `${p.label}:${p.points}`).join(' '),
    score: r?.score, losses: mission.losses, objectives: r?.objectives?.map(o => `${o.kind[0]}:${o.id}=${o.state}`).join(' '),
    plan: JSON.stringify(mission.plan, (k, v) => (typeof v === 'number' ? Math.round(v) : v)).slice(0, 400),
    events: mission.events.map(e => `${e.id}@${Math.round(e.t)}`).filter(s => !s.startsWith('gate') && !s.startsWith('lightning-warning')).join(' '),
    ...st, timeline: tl,
  };
}

/** Run a matrix and fold it into rows { id, pilot, wins, n, runs, reasons, medals }. */
export function matrix(ids, pilots, seeds, o = {}) {
  const rows = [];
  for (const id of ids) for (const p of pilots) {
    const runs = seeds.map(s => runOne(id, p, s, o));
    const wins = runs.filter(r => r.state === 'complete');
    const reasons = {}, medals = {};
    for (const r of runs) { const k = r.state === 'complete' ? 'WIN' : r.state === 'failed' ? r.reason : `${r.state}@${r.phase}`; reasons[k] = (reasons[k] || 0) + 1; }
    for (const r of wins) medals[r.medal || 'none'] = (medals[r.medal || 'none'] || 0) + 1;
    rows.push({ id, pilot: p, wins: wins.length, n: runs.length, reasons, medals, runs, winT: wins.map(r => r.flight) });
  }
  return rows;
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('tests/pilots.mjs')) {
  const [, , mA = 'all', pA = 'idle,sitter,rusher,weak,average,strong', nA = '6', tlA = ''] = process.argv;
  const ids = mA === 'all' ? MISSIONS.map(m => m.id) : mA.split(',');
  const pilots = pA === 'all' ? Object.keys(POLICIES) : pA.split(',');
  for (const id of ids) for (const p of pilots) {
    const seeds = SEEDS(Number(nA));
    const runs = seeds.map(s => { const r = runOne(id, p, s, { timeline: !!tlA && tlA !== 'assist', sample: tlA && tlA !== 'assist' ? 30 : 0, assist: tlA === 'assist' || process.env.ASSIST === '1' }); if (tlA && tlA !== 'assist') console.log(r.timeline.join('\n')); return r; });
    const w = runs.filter(r => r.state === 'complete');
    const reasons = {}; for (const r of runs) { const k = r.state === 'complete' ? 'WIN' : r.state === 'failed' ? r.reason : r.state + '@' + r.phase; reasons[k] = (reasons[k] || 0) + 1; }
    const med = {}; for (const r of w) med[r.medal || 'none'] = (med[r.medal || 'none'] || 0) + 1;
    const avg = a => a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : '-';
    console.log(`${id} ${p.padEnd(8)} win ${w.length}/${runs.length} len ${Math.min(...runs.map(r => r.flight))}-${Math.max(...runs.map(r => r.flight))}s kills~${avg(runs.map(r => r.kills))} loss~${avg(runs.map(r => r.losses))} spawned~${avg(runs.map(r => r.spawned))} ${JSON.stringify(reasons)} ${JSON.stringify(med)} ratings ${w.map(r => r.rating).join(',')}`);
  }
}
