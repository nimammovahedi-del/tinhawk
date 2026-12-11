// Wave director (Long Watch / endless mode): authored waves 1..10, then endless looping with scaling counts.
// The campaign's enemy types join from wave 6 on (heavy raiders, hunters that go for the pilot, jammers),
// and every loop adds a hunter pair and a heavy so late loops keep changing. Missing types fall back
// to stand-ins (see missions/spawn.js) so the mode runs while the enemy module is mid-update.
import * as THREE from 'three';
import { registerTuning } from '../config.js';
import { mulberry32 } from '../core/math.js';
import { LAYOUT } from '../world/layout.js';
import { heightAt } from '../world/terrain.js';
import { safeSpawn } from '../missions/spawn.js';

const T = registerTuning('waves', {
  firstCountdown: 5,      // s before wave 1
  breather: 12,           // s between waves (from wave:clear)
  clearHold: 2,           // s the state reads 'clear' before 'countdown'
  safetyTimeout: 150,     // s after the last spawn before leftovers are despawned
  loopScale: 0.3,         // extra count fraction per full loop of 10 waves
  seed: 7141,
  minJitter: 6,           // m, spacing jitter for multi-enemy groups
  clearRepair: 0.5,       // max fraction of max hp each standing building gets back when a wave is cleared,
                          // scaled by the share of that wave's enemies the pilot destroyed
  kamikazeSite: 0.8,      // dive-drone damage to sites in Long Watch (defense.sourceScale)
  milestoneEvery: 3,      // a wave:milestone (and a radio call) every this many waves held
  carrierSlow: 2.5,       // carrier launch intervals x this in the first loop (0.5 less each loop, at least 1)
}, {
  firstCountdown: { min: 0, max: 30, step: 0.5 },
  breather: { min: 1, max: 60, step: 0.5 },
  clearHold: { min: 0, max: 10, step: 0.5 },
  safetyTimeout: { min: 10, max: 600, step: 5 },
  loopScale: { min: 0, max: 2, step: 0.05 },
  seed: { min: 1, max: 99999, step: 1 },
  minJitter: { min: 0, max: 30, step: 1 },
  clearRepair: { min: 0, max: 0.5, step: 0.01 },
  kamikazeSite: { min: 0, max: 1, step: 0.05 },
  milestoneEvery: { min: 1, max: 10, step: 1 },
  carrierSlow: { min: 1, max: 5, step: 0.1 },
});

// Group: { type, count, delay (s after wave start), spread (m), sector (compass name | 'any' | degrees), interval? (s between members),
//          skill? (0..1, passed to the enemy) }
export const WAVES = [
  { name: 'First Contact', groups: [
    { type: 'scout', count: 3, delay: 0, spread: 40, sector: 'N' },
  ] },
  { name: 'Dive Test', groups: [
    { type: 'scout', count: 3, delay: 0, spread: 50, sector: 'NE' },
    { type: 'kamikaze', count: 2, delay: 8, spread: 60, sector: 'E' },
  ] },
  { name: 'Heavy Lift', groups: [
    { type: 'bomber', count: 1, delay: 0, spread: 0, sector: 'W' },
    { type: 'scout', count: 3, delay: 3, spread: 40, sector: 'W' },
  ] },
  { name: 'Split Decision', groups: [
    { type: 'splitter', count: 2, delay: 0, spread: 60, sector: 'S' },
    { type: 'swarmlet', count: 6, delay: 6, spread: 50, sector: 'SE' },
    { type: 'swarmlet', count: 5, delay: 16, spread: 50, sector: 'SW' },
  ] },
  { name: 'Carrier Inbound', groups: [
    { type: 'carrier', count: 1, delay: 0, spread: 0, sector: 'N' },
    { type: 'scout', count: 4, delay: 5, spread: 50, sector: 'NW' },
    { type: 'kamikaze', count: 2, delay: 20, spread: 60, sector: 'NE' },
  ] },
  { name: 'Pincer', groups: [
    { type: 'scout', count: 4, delay: 0, spread: 50, sector: 'N' },
    { type: 'kamikaze', count: 3, delay: 5, spread: 60, sector: 'S' },
    { type: 'splitter', count: 1, delay: 10, spread: 0, sector: 'E' },
    { type: 'heavy', count: 1, delay: 18, spread: 0, sector: 'NW', skill: 0.4 },
  ] },
  { name: 'Bomb Run', groups: [
    { type: 'bomber', count: 2, delay: 0, spread: 80, sector: 'E', interval: 4 },
    { type: 'scout', count: 4, delay: 4, spread: 50, sector: 'W' },
    { type: 'hunter', count: 1, delay: 9, spread: 0, sector: 'SE', skill: 0.45 },
    { type: 'swarmlet', count: 8, delay: 12, spread: 60, sector: 'NW' },
  ] },
  { name: 'Dive Bombers', groups: [
    { type: 'kamikaze', count: 5, delay: 0, spread: 80, sector: 'N' },
    { type: 'jammer', count: 1, delay: 2, spread: 0, sector: 'E', skill: 0.5 },
    { type: 'splitter', count: 2, delay: 6, spread: 60, sector: 'S' },
    { type: 'bomber', count: 1, delay: 12, spread: 0, sector: 'SW' },
  ] },
  { name: 'Full Spectrum', groups: [
    { type: 'scout', count: 5, delay: 0, spread: 60, sector: 'NE' },
    { type: 'kamikaze', count: 4, delay: 6, spread: 70, sector: 'SW' },
    { type: 'bomber', count: 2, delay: 10, spread: 80, sector: 'E', interval: 3 },
    { type: 'splitter', count: 2, delay: 16, spread: 60, sector: 'W' },
    { type: 'heavy', count: 2, delay: 20, spread: 70, sector: 'N', interval: 5, skill: 0.5 },
    { type: 'hunter', count: 2, delay: 26, spread: 40, sector: 'SE', skill: 0.55 },
    { type: 'swarmlet', count: 8, delay: 22, spread: 60, sector: 'S' },
  ] },
  { name: 'Carrier Prime', groups: [
    { type: 'carrier', count: 1, delay: 0, spread: 0, sector: 'W' },
    { type: 'scout', count: 6, delay: 4, spread: 60, sector: 'NW' },
    { type: 'bomber', count: 2, delay: 12, spread: 80, sector: 'E', interval: 3 },
    { type: 'kamikaze', count: 4, delay: 24, spread: 80, sector: 'N' },
    { type: 'jammer', count: 1, delay: 8, spread: 0, sector: 'SW', skill: 0.6 },
    { type: 'swarmlet', count: 8, delay: 34, spread: 60, sector: 'S' },
  ] },
];

/** Groups every loop past wave 10 adds on top of the authored wave (count grows with the loop). */
const LOOP_EXTRAS = [
  { type: 'hunter', count: 2, delay: 10, spread: 40, sector: 'any', interval: 3 },
  { type: 'heavy', count: 1, delay: 16, spread: 0, sector: 'any' },
];

const SECTOR_BEARING = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
const SECTOR_HALF = 22.5;

/** Resolve wave number n (1-based) to { index, name, boss, groups } including loop scaling. */
export function waveDef(n, scaleBy = T.loopScale) {
  const base = WAVES[(n - 1) % WAVES.length];
  const loop = Math.floor((n - 1) / WAVES.length);
  const scale = 1 + scaleBy * loop;
  const groups = base.groups.map(g => {
    let count = g.type === 'carrier' ? 1 + Math.floor(loop / 2) : Math.ceil(g.count * scale);
    return { ...g, count, delay: loop > 0 ? g.delay * Math.max(0.5, 1 - 0.08 * loop) : g.delay, skill: g.skill != null ? Math.min(1, g.skill + 0.1 * loop) : undefined };
  });
  if (loop > 0) for (const g of LOOP_EXTRAS) groups.push({ ...g, count: g.count + Math.floor((loop - 1) / 2), skill: Math.min(1, 0.45 + 0.1 * loop) });
  return {
    index: n,
    name: loop > 0 ? `${base.name} +${loop}` : base.name,
    boss: groups.some(g => g.type === 'carrier'),
    groups,
  };
}

function waveEnemyCount(def) { return def.groups.reduce((a, g) => a + g.count, 0); }

export function createWaves(game) {
  let rng = mulberry32(T.seed);
  let pending = [];      // { t, type, bearing, offX, offZ }
  let waveTime = 0;
  let lastSpawnAt = 0;
  let clearHold = 0;

  const waves = {
    index: 0, state: 'idle', countdown: 0, remaining: 0, current: null, next: null,
    kills: 0, killsThis: 0, spawnedThis: 0, lastShare: 0,     // pilot kills (run, this wave), enemies met this wave
    start, update, reset, skip,
  };
  // the share of a wave's enemies the pilot destroyed drives the repair at its clear (Long Watch only runs waves)
  game.events.on('enemy:spawn', p => { if (waves.state === 'active' && p?.enemy && !p.enemy.def?.attached) waves.spawnedThis++; });
  game.events.on('enemy:killed', p => { if (waves.state !== 'idle' && p?.byPlayer) { waves.killsThis++; waves.kills++; } });

  function aliveCount() { return game.enemies ? game.enemies.aliveCount || 0 : 0; }

  function pickBearing(sector) {
    if (typeof sector === 'number') return (sector + (rng() - 0.5) * 2 * SECTOR_HALF) * Math.PI / 180;
    if (sector === 'any' || SECTOR_BEARING[sector] === undefined) return rng() * Math.PI * 2;
    return (SECTOR_BEARING[sector] + (rng() - 0.5) * 2 * SECTOR_HALF) * Math.PI / 180;
  }

  function buildPending(def) {
    const list = [];
    for (let gi = 0; gi < def.groups.length; gi++) {
      const g = def.groups[gi];
      const bearing = pickBearing(g.sector);
      for (let k = 0; k < g.count; k++) {
        const a = rng() * Math.PI * 2;
        const r = Math.sqrt(rng()) * Math.max(g.spread || 0, g.count > 1 ? T.minJitter : 0);
        list.push({ t: g.delay + k * (g.interval || 0), type: g.type, bearing, offX: Math.cos(a) * r, offZ: Math.sin(a) * r, alt: rng(), skill: g.skill });
      }
    }
    list.sort((a, b) => a.t - b.t);
    return list;
  }

  function spawnPos(p) {
    const R = LAYOUT.spawnRadius;
    const x = Math.sin(p.bearing) * R + p.offX;
    const z = -Math.cos(p.bearing) * R + p.offZ;
    const [a0, a1] = LAYOUT.spawnAltitude;
    return new THREE.Vector3(x, heightAt(x, z) + a0 + p.alt * (a1 - a0), z);
  }

  function emitCountdown(index, seconds) {
    waves.next = waveDef(index);
    game.events.emit('wave:countdown', { index, seconds, boss: waves.next.boss });
  }

  function beginWave(n) {
    const def = waveDef(n);
    waves.index = n;
    waves.current = { index: n, name: def.name, boss: def.boss };
    waves.state = 'active';
    waves.countdown = 0;
    pending = buildPending(def);
    waveTime = 0; lastSpawnAt = 0;
    waves.killsThis = 0; waves.spawnedThis = 0;
    if (n === 1 && game.systems?.defense) game.systems.defense.sourceScale = { kamikaze: T.kamikazeSite };
    waves.remaining = pending.length + aliveCount();
    game.events.emit('wave:start', { index: n, name: def.name, boss: def.boss, count: waveEnemyCount(def) });
    spawnDue();
  }

  function spawnDue() {
    if (!game.enemies) return;
    while (pending.length && pending[0].t <= waveTime) {
      const p = pending.shift();
      const e = safeSpawn(game, p.type, spawnPos(p), p.skill != null ? { skill: p.skill, tag: 'wave' } : {});
      if (e && e.type === 'carrier' && e.def) tameCarrier(e);
      lastSpawnAt = waveTime;
    }
  }

  // The carrier's own launches were most of the damage in Long Watch (one carrier at wave 5 took the plant
  // from 0.93 to zero in 160 s for every pilot). Its cadence starts slow and tightens each loop of 10 waves.
  function tameCarrier(e) {
    const loop = Math.floor((waves.index - 1) / WAVES.length);
    const k = Math.max(1, T.carrierSlow - 0.5 * loop), d = e.def;
    e.def = { ...d, launchKamikazeEvery: (d.launchKamikazeEvery || 9) * k, launchPackEvery: (d.launchPackEvery || 14) * k,
      packSize: Math.min(d.packSize || 5, 3 + loop), launchHunterEvery: (d.launchHunterEvery || 30) * k };
  }

  function siteIntegrity() {
    const d = game.systems && game.systems.defense;
    const f = id => (d ? d.integrity(id) : 1);
    return { village: f('village'), plant: f('plant'), relay: f('relay') };
  }

  function despawnLeftovers() {
    const en = game.enemies;
    if (!en || !en.list) return;
    for (const e of [...en.list]) if (e.alive) en.kill(e, 'despawn');
  }

  // ground crews patch what still stands between waves (destroyed buildings stay down), so damage does not
  // simply add up wave after wave: the watch is lost to a bad wave, not to the sum of good ones
  function repairSites() {
    const ts = game.world && game.world.targets;
    const share = waves.spawnedThis > 0 ? Math.min(1, waves.killsThis / waves.spawnedThis) : 0;
    waves.lastShare = share;
    if (!ts || !(T.clearRepair > 0) || !(share > 0)) return;
    for (const t of ts) if (t.alive && t.maxHp > 0) t.hp = Math.min(t.maxHp, t.hp + t.maxHp * T.clearRepair * share);
  }

  function finishWave() {
    repairSites();
    if (T.milestoneEvery > 0 && waves.index % T.milestoneEvery === 0) game.events.emit('wave:milestone', { index: waves.index, kills: waves.kills, share: waves.lastShare });
    waves.remaining = 0;
    waves.state = 'clear';
    clearHold = T.clearHold;
    waves.countdown = T.breather;
    game.events.emit('wave:clear', { index: waves.index, integrity: siteIntegrity() });
    emitCountdown(waves.index + 1, waves.countdown);
  }

  function start() {
    reset();
    waves.state = 'countdown';
    waves.countdown = T.firstCountdown;
    emitCountdown(1, waves.countdown);
  }

  function update(dt) {
    if (game.state && game.state !== 'playing') return;
    if (waves.state === 'countdown' || waves.state === 'clear') {
      waves.countdown -= dt;
      if (waves.state === 'clear') {
        clearHold -= dt;
        if (clearHold <= 0) waves.state = 'countdown';
      }
      if (waves.countdown <= 0) { waves.countdown = 0; beginWave(waves.index + 1); }
      return;
    }
    if (waves.state !== 'active') return;
    waveTime += dt;
    spawnDue();
    const alive = aliveCount();
    waves.remaining = pending.length + alive;
    if (pending.length === 0) {
      if (alive === 0) { finishWave(); return; }
      if (waveTime - lastSpawnAt > T.safetyTimeout) {
        despawnLeftovers();
        finishWave();
      }
    }
  }

  function skip() {
    if (waves.state === 'idle') { start(); }
    pending = [];
    despawnLeftovers();
    beginWave(waves.index + 1);
  }

  function reset() {
    rng = mulberry32(T.seed);
    pending = []; waveTime = 0; lastSpawnAt = 0; clearHold = 0;
    waves.index = 0; waves.state = 'idle'; waves.countdown = 0; waves.remaining = 0;
    waves.current = null; waves.next = null;
    waves.kills = 0; waves.killsThis = 0; waves.spawnedThis = 0; waves.lastShare = 0;
    if (game.systems?.defense) game.systems.defense.sourceScale = {};
  }

  return waves;
}
