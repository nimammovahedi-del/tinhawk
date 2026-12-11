// Balance harness: plays a campaign mission headless with the real director, enemy manager, combat,
// defense, score, signal and battery, flown by scripted pilots of different strengths (after the blind
// judge's harness, test-output/judge-missions/sim.mjs). Used by tests/unit/balance.test.js.
//   node tests/pilots.mjs [mission|all] [pilot|all] [seeds]      prints the win-rate and length table
// Pilots:
//   idle    never lifts off
//   sitter  lifts off, hovers 8 s, then sits on the pad for the rest of the mission
//   weak    level speed, flies at the nearest enemy without leading, misses half its passes
//   mid     cruise speed, leads its target, priority targeting, no boost or dives
//   strong  leads, boosts into heavies and anything within 350 m, never misses
// mid and strong also get low for 3 s when a lightning strike is called.
//   crash   a decent pilot who flies into the ground every 35 s of flight
// Every pilot except idle looks where it flies: it climbs over a hard obstacle or building in its next 1.2 s of path
// (a player sees the cooling tower; the judge's pilots did not, which made night missions a crash test).
import * as THREE from 'three';
import { makeTestGame, addRealWorld } from './unit/helpers.js';
import { createMissionDirector } from '../src/missions/director.js';
import { MISSIONS } from '../src/missions/missions.js';
import { createDefense } from '../src/systems/defense.js';
import { createScore } from '../src/systems/score.js';
import { createSignal } from '../src/systems/signal.js';
import { createWaves } from '../src/systems/waves.js';
import { createBattery } from '../src/systems/battery.js';
import { createEnemyManager } from '../src/enemies/manager.js';
import { createCombat } from '../src/combat/combat.js';
import { heightAt, WATER_LEVEL } from '../src/world/terrain.js';

export const PILOTS = {
  idle:   { takeoff: false },
  sitter: { takeoff: true, speed: 30, accel: 20, sit: 8, minAgl: 6, pit: 0 },
  weak:   { takeoff: true, speed: 42, accel: 22, nearest: true, lead: false, miss: 0.5, boost: false, minAgl: 6, pit: 0.22 },
  mid:    { takeoff: true, speed: 44, accel: 30, lead: true, miss: 0.25, boost: false, minAgl: 5, pit: 0.22 },
  strong: { takeoff: true, speed: 44, boostSpeed: 60, accel: 40, lead: true, miss: 0, boost: true, minAgl: 4, pit: 0.25 },
  crash:  { takeoff: true, speed: 38, accel: 30, lead: true, miss: 0.2, boost: true, minAgl: 5, pit: 0.2, crashEvery: 35 },
};
const PRIORITY = { courier: 6, carrierPod: 5, carrier: 4, heavy: 4, bomber: 4, jammer: 3, kamikaze: 3, splitter: 3, hunter: 2, scout: 2, swarmlet: 1 };
export const SEEDS = n => Array.from({ length: n }, (_, i) => 101 + i * 37);

/** Upper bound of a mission's advertised length in seconds ("6 to 8 minutes" -> 480, "about 4 minutes" -> 240). */
export function advertisedMax(def) {
  const m = String(def.rules?.length || '').match(/(\d+)(?:\s*(?:to|-)\s*(\d+))?\s*min/);
  return m ? Number(m[2] || m[1]) * 60 : null;
}

export function runMission(id, seed, pilotName, o = {}) {
  const P = PILOTS[pilotName];
  let rs = seed * 7919 + 13; const rnd = () => { rs = (rs * 1103515245 + 12345) & 0x7fffffff; return rs / 0x7fffffff; };
  const game = makeTestGame({ mode: 'campaign' });
  addRealWorld(game);
  game.enemies = createEnemyManager(game, { seed });
  game.combat = createCombat(game);
  game.systems.defense = createDefense(game);
  game.systems.score = createScore(game);
  game.systems.signal = createSignal(game);
  game.systems.waves = createWaves(game);
  game.systems.battery = createBattery(game);
  const mission = createMissionDirector(game);
  game.mission = mission;
  const pl = game.player, E = game.events;
  const stats = { deaths: {}, kills: 0, spawned: 0 };
  let deadT = 0;
  pl.onPad = null; pl.state = 'ready'; pl.alive = true;
  pl.damage = (amount, cause) => {
    if (!(amount > 0) || !(pl.state === 'flying' || pl.state === 'landed' || pl.state === 'ready')) return;
    pl.hull = Math.max(0, pl.hull - amount);
    E.emit('player:damaged', { amount, hull: pl.hull, cause });
    if (pl.hull <= 0) pl.destroy(cause);
  };
  pl.destroy = cause => {
    if (!pl.alive) return;
    pl.alive = false; pl.state = 'dead'; deadT = 5.5; stats.deaths[cause] = (stats.deaths[cause] || 0) + 1;
    pl.vel.set(0, 0, 0); pl.boosting = false;
    E.emit('player:destroyed', { cause, pos: pl.pos.clone() });
  };
  E.on('enemy:spawn', p => { if (!p.enemy?.def?.attached) stats.spawned++; });
  E.on('enemy:killed', p => { if (p.byPlayer) stats.kills++; });
  // mid and strong pilots hear the strike call and get low for a few seconds
  let duckT = 0;
  if (P.lead) E.on('mission:event', ev => { if (ev.id === 'lightning-warning') duckT = 3; });
  const timeline = [];
  if (o.timeline) {
    const T = () => +mission.flightTime.toFixed(0);
    E.on('mission:phase', p => timeline.push(`${T()} PHASE ${p.phase.id}`));
    E.on('mission:comms', p => timeline.push(`${T()} RADIO ${p.text}`));
    E.on('player:destroyed', p => timeline.push(`${T()} DEATH ${p.cause}`));
    E.on('target:destroyed', p => timeline.push(`${T()} LOST ${p.target?.site}:${p.target?.name}`));
    E.on('enemy:spawn', p => { if (!p.enemy?.def?.attached) timeline.push(`${T()} SPAWN ${p.enemy.type} ${p.enemy.tag ?? ''} ${p.enemy.parent ? 'from-carrier' : ''}`); });
  }

  mission.start(id, { seed });
  const pads = () => game.world.pads;
  const launchPad = pads()[0];
  const placeOnPad = pad => { pl.pos.set(pad.pos.x, pad.pos.y + 0.5, pad.pos.z); pl.prevPos.copy(pl.pos); pl.vel.set(0, 0, 0); pl.onPad = pad; };
  placeOnPad(launchPad);
  let readyT = 0, armed = false, landedT = 0, landing = null, flightClock = 0, nextCrash = P.crashEvery || Infinity;
  const aimErr = new THREE.Vector3(); let aimErrT = 0;
  const dt = o.dt || 1 / 30, maxT = o.maxT || 1500;
  const aim2 = new THREE.Vector3(), dir = new THREE.Vector3(), want = new THREE.Vector3(), aim = new THREE.Vector3(), ahead = new THREE.Vector3();
  const surf = (x, z) => Math.max(heightAt(x, z), WATER_LEVEL);
  const obstacles = game.world.obstacles;
  // the target buildings (houses, towers, halls) are combat cylinders, not world.obstacles
  function targetAhead(p0, p1) {
    for (const tg of game.world.targets) {
      if (!tg.alive || tg.kind === 'bridge' || tg.site === 'bridge') continue;
      const top = (tg.pos.y || 0) + (tg.height || 10) + 2;
      if (Math.min(p0.y, p1.y) > top) continue;
      const ex = p1.x - p0.x, ez = p1.z - p0.z, L2 = ex * ex + ez * ez || 1;
      const u = Math.max(0, Math.min(1, ((tg.pos.x - p0.x) * ex + (tg.pos.z - p0.z) * ez) / L2));
      if (Math.hypot(p0.x + ex * u - tg.pos.x, p0.z + ez * u - tg.pos.z) < tg.radius + 3) return true;
    }
    return false;
  }
  function takeoff() {
    if (!armed) { armed = true; E.emit('player:armed', {}); }
    pl.state = 'flying'; pl.onPad = null; pl.pos.y += 2; pl.flight.throttle = 0.6;
    E.emit('player:takeoff', { pad: launchPad }); E.emit('player:launch', { pad: launchPad, index: 0 });
  }
  function pickEnemy() {
    let best = null, bs = -Infinity;
    for (const e of game.enemies.list) {
      if (!e.alive || e.invulnerable) continue;
      if (e.type === 'carrier' && e.podsAlive > 0) continue;
      const d = e.pos.distanceTo(pl.pos);
      const s = P.nearest ? -d : (PRIORITY[e.type] || 1) * 300 - d;
      if (s > bs) { bs = s; best = e; }
    }
    return best;
  }
  let t = 0;
  while (t < maxT && (mission.state === 'prelaunch' || mission.state === 'active')) {
    t += dt; game.time.now += dt; game.time.dt = dt;
    if (pl.state === 'ready' && P.takeoff) { readyT += dt; if (readyT > (armed ? 1.5 : 3)) takeoff(); }
    if (pl.state === 'dead') { deadT -= dt; if (deadT <= 0 && mission.state === 'active') { pl.alive = true; pl.hull = 100; pl.state = 'ready'; readyT = 0; placeOnPad(pads()[0]); E.emit('player:ready', { pad: pads()[0], index: 0 }); } }
    if (pl.state === 'landed' && landing !== 'sit') {
      landedT += dt;
      const needCharge = game.systems.battery.level < 0.97 && landing === 'pit';
      const hold = landing === 'land' ? landedT < 6 : false;
      if (!needCharge && !hold) { landing = null; takeoff(); }
    }
    if (P.sit && pl.state === 'flying' && flightClock > P.sit) { pl.state = 'landed'; landing = 'sit'; placeOnPad(launchPad); E.emit('player:landed', { pad: launchPad, speed: 1, quality: 0.8 }); }
    if (pl.state === 'flying') { flightClock += dt; if (flightClock > nextCrash) { nextCrash += P.crashEvery; pl.destroy('terrain'); } }
    if (pl.state === 'flying') {
      pl.prevPos.copy(pl.pos);
      let speed = P.speed, goal = null, landPad = null;
      const bat = game.systems.battery.level;
      const landMk = mission.markers.find(m => m.kind === 'land');
      const gateMk = mission.markers.find(m => m.kind === 'gate');
      if (bat < P.pit) { let bd = Infinity; for (const pd of pads()) { const d = pd.pos.distanceTo(pl.pos); if (d < bd) { bd = d; landPad = pd; } } landing = 'pit'; }
      else if (landMk) { landPad = game.world.allPads.find(q => q.pos.distanceTo(landMk.pos) < 2) || null; landing = 'land'; }
      if (landPad) goal = aim.copy(landPad.pos).setY(landPad.pos.y + 1);
      else if (gateMk) goal = aim.copy(gateMk.pos).setY(gateMk.pos.y + (gateMk.radius || 8) * 0.6);
      else {
        const target = pickEnemy();
        if (target) {
          const d = target.pos.distanceTo(pl.pos);
          if (P.boost && d < 350) speed = P.boostSpeed || P.speed;
          if (P.lead) aim.copy(target.pos).addScaledVector(target.vel, Math.min(3, d / speed)); else aim.copy(target.pos);
          if (P.miss) { aimErrT -= dt; if (aimErrT <= 0) { aimErrT = 2.5; aimErr.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).setLength(rnd() < P.miss ? 6 : 0); } aim.add(aimErr); }
          if (target.type === 'heavy' && P.boost) speed = P.boostSpeed || P.speed;
          goal = aim;
        } else {
          const mk = mission.markers.find(m => m.kind === 'objective' || m.kind === 'friendly' || m.kind === 'threat' || m.kind === 'waypoint');
          if (mk) goal = aim.copy(mk.pos).setY(Math.max(mk.pos.y, surf(mk.pos.x, mk.pos.z) + 40));
          else goal = aim.set(0, surf(0, 0) + 60, 100);
          speed = Math.min(speed, 30);
        }
      }
      pl.boosting = speed > 50; pl.flight.boosting = pl.boosting;
      if (duckT > 0) { duckT -= dt; goal = aim2.copy(goal); goal.y = Math.min(goal.y, surf(pl.pos.x, pl.pos.z) + 20); }
      const hd = Math.hypot(goal.x - pl.pos.x, goal.z - pl.pos.z);
      if (hd > 110 && !(duckT > 0)) goal = aim2.copy(goal).setY(Math.max(goal.y, surf(pl.pos.x, pl.pos.z) + 40, surf(goal.x, goal.z) + 40));
      dir.subVectors(goal, pl.pos); const dist = dir.length();
      if (landPad && dist < 3) { pl.state = 'landed'; landedT = 0; placeOnPad(landPad); E.emit('player:landed', { pad: landPad, speed: 1, quality: 0.8 }); }
      else {
        if (landPad) speed = Math.min(speed, Math.max(4, dist * 0.8));
        want.copy(dir).setLength(Math.min(speed, dist / dt));
        // look ahead: a hard obstacle on the next 1.2 s of path -> pull up over it
        if (obstacles?.hit && !(landPad && dist < 40)) {
          ahead.copy(pl.pos).addScaledVector(pl.vel, 1.2);
          const h = obstacles.hit(pl.pos, ahead, 2);
          if ((h && !h.soft) || targetAhead(pl.pos, ahead)) { want.y = Math.max(want.y, speed * 0.8); want.x *= 0.5; want.z *= 0.5; }
        }
        const dv = want.sub(pl.vel); const lim = P.accel * dt; if (dv.length() > lim) dv.setLength(lim);
        pl.vel.add(dv);
        pl.pos.addScaledVector(pl.vel, dt);
        const floor = surf(pl.pos.x, pl.pos.z) + (landPad && dist < 30 ? 0.5 : P.minAgl);
        if (pl.pos.y < floor) { pl.pos.y = floor; if (pl.vel.y < 0) pl.vel.y = 0; }
      }
      pl.speed = pl.vel.length(); pl.flight.speed = pl.speed; pl.flight.throttle = pl.boosting ? 0.75 : 0.32;
    } else { pl.vel.set(0, 0, 0); pl.speed = 0; pl.flight.speed = 0; }
    game.enemies.update(dt);
    game.combat.update(dt);
    mission.update(dt);
    game.systems.defense.update(dt);
    game.systems.signal.update(dt);
    game.systems.score.update(dt);
    game.systems.battery.update(dt);
  }
  const r = mission.result;
  return {
    id, seed, pilot: pilotName, state: mission.state, reason: r?.reason, reasonText: r?.reasonText, phase: mission.phase?.id,
    time: +t.toFixed(0), flightTime: +mission.flightTime.toFixed(0), medal: r?.medal || null, rating: r?.rating,
    objectives: r?.objectives, timeline, kills: stats.kills, spawned: stats.spawned, deaths: stats.deaths, losses: mission.losses, result: r,
  };
}

/** Run a matrix and fold it into rows { id, pilot, wins, n, minT, maxT, reasons, medals }. */
export function matrix(ids, pilots, seeds, o = {}) {
  const rows = [];
  for (const id of ids) for (const p of pilots) {
    const runs = seeds.map(s => runMission(id, s, p, { maxT: o.maxT || 1500 }));
    const wins = runs.filter(r => r.state === 'complete');
    const reasons = {}, medals = {};
    for (const r of runs) { const k = r.state === 'complete' ? 'WIN' : r.state === 'failed' ? r.reason : `${r.state}@${r.phase}`; reasons[k] = (reasons[k] || 0) + 1; }
    for (const r of wins) medals[r.medal || 'none'] = (medals[r.medal || 'none'] || 0) + 1;
    const ts = runs.map(r => r.time), wt = wins.map(r => r.time);
    rows.push({ id, pilot: p, wins: wins.length, n: runs.length, minT: Math.min(...ts), maxT: Math.max(...ts), winMin: wt.length ? Math.min(...wt) : null, winMax: wt.length ? Math.max(...wt) : null, reasons, medals, runs });
  }
  return rows;
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('tests/pilots.mjs')) {
  const [, , mArg = 'all', pArg = 'all', sArg = '6'] = process.argv;
  const ids = mArg === 'all' ? MISSIONS.map(m => m.id) : mArg.split(',');
  const pilots = pArg === 'all' ? Object.keys(PILOTS) : pArg.split(',');
  const fmt = s => s == null ? '-' : `${(s / 60).toFixed(1)}`;
  for (const row of matrix(ids, pilots, SEEDS(Number(sArg)))) {
    const def = MISSIONS.find(m => m.id === row.id);
    console.log(`${row.id} ${row.pilot.padEnd(6)} win ${row.wins}/${row.n}  len ${fmt(row.minT)}-${fmt(row.maxT)} min  wins ${fmt(row.winMin)}-${fmt(row.winMax)} (advertised ${def.rules?.length})  ${JSON.stringify(row.reasons)} ${JSON.stringify(row.medals)}`);
  }
}
