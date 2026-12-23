// Wave director (Long Watch / endless mode): authored waves 1..12, then endless looping with scaling counts.
// The campaign's enemy types join from wave 7 on (heavy raiders, hunters that go for the pilot, jammers),
// and every loop adds a hunter pair and a heavy so late loops keep changing. Wave 3 is a formation of one-way
// attack drones, wave 9 the whole long-range wave (deltas, jets, a loiterer, a spotter and a stand-off bomber). Missing types fall back
// to stand-ins (see missions/spawn.js) so the mode runs while the enemy module is mid-update.
import * as THREE from 'three';
import { registerTuning } from '../config.js';
import { mulberry32 } from '../core/math.js';
import { LAYOUT } from '../world/layout.js';
import { heightAt } from '../world/terrain.js';
import { safeSpawn } from '../missions/spawn.js';

// Per-map overrides of the tuning below (Long Watch runs on any map). The coast's skill spread was narrow (every
// pilot fell at wave 7..12 to bombers on the terminal): more site damage, more kill-share repair, so a pilot who
// stops more of each wave lasts longer and one who stops few goes sooner.
// bomberRepair: fraction of max hp every standing building gets back when the pilot downs a bomber (the coast is
// lost to bombers on the terminal; this makes each bomber stopped worth a visible patch).
export const MAP_TUNE = { coast: { siteScale: 2.4, clearRepair: 0.85, bomberRepair: 0.12 } };
const T = registerTuning('waves', {
  firstCountdown: 5,      // s before wave 1
  breather: 12,           // s between waves (from wave:clear)
  clearHold: 2,           // s the state reads 'clear' before 'countdown'
  safetyTimeout: 150,     // s after the last spawn before leftovers are despawned
  loopScale: 0.3,         // extra count fraction per full loop of the authored waves
  seed: 7141,
  minJitter: 6,           // m, spacing jitter for multi-enemy groups
  clearRepair: 0.5,       // max fraction of max hp each standing building gets back when a wave is cleared,
                          // scaled by the share of that wave's enemies the pilot destroyed
  kamikazeSite: 0.6,      // dive-drone damage to sites in Long Watch (defense.sourceScale)
  oneWaySite: 0.7,        // the same for the one-way drones of the long-range wave (delta, screamer, lance)
  milestoneEvery: 3,      // a wave:milestone (and a radio call) every this many waves held
  raidTime: 55,           // s a site raider stays over the valley before it turns for home (heavies and bombers 1.6x)
  siteScale: 2.0,         // Long Watch damage scale on the sites (defense.damageScale from wave 1): few raiders, each worth stopping
  carrierSlow: 4,         // carrier launch intervals x this in the first loop (0.5 less each loop, at least 1)
  streamGap: 7,           // s between members of a raider group with no interval of its own (from wave 2): raiders
                          // arrive one after another, so each kill is a separate interception (swarm packs half this)
  carrierRepair: 0.35,    // fraction of max hp every standing building gets back when the pilot downs a carrier
  podSilence: 22,         // s a carrier stops launching after the pilot strips one of its pods
  carrierApproach: 0.6,   // carrier transit speed x this in the first loop (more time to meet it before the siege)
  exposedStay: 90,        // s a carrier with every pod stripped stays on station (past its raid time) for the kill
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
  oneWaySite: { min: 0, max: 1, step: 0.05 },
  milestoneEvery: { min: 1, max: 10, step: 1 },
  raidTime: { min: 10, max: 300, step: 5 },
  siteScale: { min: 0.1, max: 3, step: 0.05 },
  carrierSlow: { min: 1, max: 5, step: 0.1 },
  streamGap: { min: 0, max: 20, step: 0.5 },
  carrierRepair: { min: 0, max: 1, step: 0.05 },
  podSilence: { min: 0, max: 60, step: 1 },
  carrierApproach: { min: 0.2, max: 1, step: 0.05 },
  exposedStay: { min: 0, max: 300, step: 5 },
});

// Group: { type, count, delay (s after wave start), spread (m), sector (compass name | 'any' | degrees | 'bomber'),
//          interval? (s between members), skill? (0..1, passed to the enemy), maxSkill? (cap as loops add skill),
//          max? (count cap as loops scale it), squad? (true: the group flies as one formation, no streaming) }
// sector 'bomber' (decoys): each member comes in 60..120 degrees off the bearing of the wave's real bombers.
// A tether group spawns pairs (one spawn makes both); a runner comes down the convoy road (world.routes.convoy).
// Raiders go for the sites, each on its own approach sector (an interceptable corridor); hunters go for the
// pilot. Raids are timed (raidTime): a raider that is not stopped does its damage for about a minute and
// leaves, so damage is exactly what the pilot fails to stop. Few raiders per wave, each worth stopping.
export const WAVES = [
  { name: 'First Contact', groups: [
    { type: 'scout', count: 3, delay: 0, spread: 40, sector: 'N' },
  ] },
  { name: 'Dive Test', groups: [
    { type: 'scout', count: 3, delay: 0, spread: 50, sector: 'NE' },
    { type: 'kamikaze', count: 2, delay: 8, spread: 60, sector: 'E' },
  ] },
  { name: 'Delta Flight', groups: [
    { type: 'delta', count: 3, delay: 0, spread: 30, sector: 'SE', squad: true, skill: 0.15, max: 6 },
    { type: 'scout', count: 2, delay: 12, spread: 40, sector: 'N' },
  ] },
  { name: 'Heavy Lift', groups: [
    { type: 'bomber', count: 1, delay: 0, spread: 0, sector: 'W' },
    { type: 'scout', count: 2, delay: 3, spread: 40, sector: 'W' },
  ] },
  { name: 'Split Decision', groups: [
    { type: 'splitter', count: 2, delay: 0, spread: 60, sector: 'S', interval: 6 },
    { type: 'swarmlet', count: 4, delay: 8, spread: 50, sector: 'SE' },
    { type: 'tether', count: 1, delay: 16, spread: 0, sector: 'E', skill: 0.3, maxSkill: 0.8, max: 2 },
  ] },
  { name: 'Carrier Inbound', groups: [
    { type: 'carrier', count: 1, delay: 0, spread: 0, sector: 'N' },
    { type: 'scout', count: 2, delay: 5, spread: 50, sector: 'NW' },
    { type: 'kamikaze', count: 2, delay: 20, spread: 60, sector: 'NE', interval: 4 },
  ] },
  { name: 'Pincer', groups: [
    { type: 'scout', count: 3, delay: 0, spread: 50, sector: 'N' },
    { type: 'kamikaze', count: 2, delay: 5, spread: 60, sector: 'S', interval: 4 },
    { type: 'hunter', count: 2, delay: 10, spread: 40, sector: 'E', interval: 3, skill: 0.4 },
    { type: 'heavy', count: 1, delay: 18, spread: 0, sector: 'NW', skill: 0.4 },
    { type: 'runner', count: 1, delay: 24, spread: 0, sector: 'any', skill: 0.3, max: 1 },
  ] },
  { name: 'Bomb Run', groups: [
    { type: 'bomber', count: 2, delay: 0, spread: 80, sector: 'E', interval: 5 },
    { type: 'scout', count: 2, delay: 4, spread: 50, sector: 'W' },
    { type: 'hunter', count: 2, delay: 9, spread: 40, sector: 'SE', interval: 3, skill: 0.45 },
    { type: 'swarmlet', count: 4, delay: 12, spread: 60, sector: 'NW' },
    { type: 'decoy', count: 2, delay: 2, spread: 0, sector: 'bomber', interval: 5, skill: 0.3 },
  ] },
  { name: 'Long Range', groups: [
    { type: 'spotter', count: 1, delay: 0, spread: 0, sector: 'W', skill: 0.4, max: 2 },
    { type: 'delta', count: 4, delay: 4, spread: 30, sector: 'N', squad: true, skill: 0.35, max: 7 },
    { type: 'lance', count: 1, delay: 8, spread: 0, sector: 'SW', skill: 0.4, max: 3 },
    { type: 'longbow', count: 1, delay: 12, spread: 0, sector: 'E', skill: 0.4, max: 2 },
    { type: 'screamer', count: 2, delay: 26, spread: 40, sector: 'S', interval: 12, max: 4 },
  ] },
  { name: 'Dive Bombers', groups: [
    { type: 'kamikaze', count: 3, delay: 0, spread: 80, sector: 'N', interval: 4 },
    { type: 'jammer', count: 1, delay: 2, spread: 0, sector: 'E', skill: 0.5 },
    { type: 'hunter', count: 2, delay: 6, spread: 40, sector: 'SW', interval: 3, skill: 0.5 },
    { type: 'splitter', count: 1, delay: 8, spread: 0, sector: 'S' },
    { type: 'bomber', count: 1, delay: 14, spread: 0, sector: 'SW' },
    { type: 'decoy', count: 1, delay: 14, spread: 0, sector: 'bomber', skill: 0.45 },
    { type: 'tether', count: 1, delay: 10, spread: 0, sector: 'NW', skill: 0.45, maxSkill: 0.8, max: 2 },
  ] },
  { name: 'Full Spectrum', groups: [
    { type: 'scout', count: 3, delay: 0, spread: 60, sector: 'NE' },
    { type: 'kamikaze', count: 2, delay: 8, spread: 70, sector: 'SW', interval: 4 },
    { type: 'bomber', count: 1, delay: 12, spread: 0, sector: 'E' },
    { type: 'heavy', count: 1, delay: 20, spread: 0, sector: 'N', skill: 0.5 },
    { type: 'hunter', count: 3, delay: 14, spread: 40, sector: 'SE', interval: 3, skill: 0.55 },
    { type: 'swarmlet', count: 4, delay: 26, spread: 60, sector: 'S' },
    { type: 'decoy', count: 2, delay: 12, spread: 0, sector: 'bomber', interval: 4, skill: 0.6 },
    { type: 'runner', count: 1, delay: 34, spread: 0, sector: 'any', skill: 0.6, max: 1 },
    { type: 'screamer', count: 1, delay: 30, spread: 0, sector: 'NW', max: 2 },
  ] },
  { name: 'Carrier Prime', groups: [
    { type: 'carrier', count: 1, delay: 0, spread: 0, sector: 'W' },
    { type: 'scout', count: 3, delay: 4, spread: 60, sector: 'NW' },
    { type: 'bomber', count: 1, delay: 12, spread: 0, sector: 'E' },
    { type: 'jammer', count: 1, delay: 8, spread: 0, sector: 'SW', skill: 0.6 },
    { type: 'hunter', count: 2, delay: 14, spread: 40, sector: 'S', interval: 3, skill: 0.6 },
    { type: 'kamikaze', count: 2, delay: 24, spread: 80, sector: 'N', interval: 4 },
    { type: 'decoy', count: 1, delay: 12, spread: 0, sector: 'bomber', skill: 0.7 },
    { type: 'tether', count: 2, delay: 18, spread: 0, sector: 'S', interval: 8, skill: 0.6, maxSkill: 0.8, max: 2 },
    { type: 'delta', count: 3, delay: 34, spread: 30, sector: 'E', squad: true, skill: 0.5, max: 6 },
  ] },
];

/** Groups every loop past the authored waves adds on top of the authored wave (count grows with the loop). */
const LOOP_EXTRAS = [
  { type: 'hunter', count: 2, delay: 10, spread: 40, sector: 'any', interval: 3 },
  { type: 'heavy', count: 1, delay: 16, spread: 0, sector: 'any' },
];

/**
 * Each loop past the first twelve waves changes the conditions instead of only adding drones: night, then wind
 * and a jammer, then a storm at night with elite hunters. The last entry repeats.
 */
export const LOOP_MODS = [
  { name: null },
  { name: 'Night', conditions: 'night' },
  { name: 'Gale', conditions: 'windy', jam: 1 },
  { name: 'Black Storm', conditions: 'stormnight', jam: 1, elite: true },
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
    if (g.max) count = Math.min(count, g.max);
    return { ...g, count, delay: loop > 0 ? g.delay * Math.max(0.5, 1 - 0.08 * loop) : g.delay, skill: g.skill != null ? Math.min(g.maxSkill ?? 1, g.skill + 0.1 * loop) : undefined };
  });
  const mods = LOOP_MODS[Math.min(loop, LOOP_MODS.length - 1)];
  if (loop > 0) for (const g of LOOP_EXTRAS) groups.push({ ...g, count: g.count + Math.floor((loop - 1) / 2), skill: Math.min(1, 0.45 + 0.1 * loop + (mods.elite && g.type === 'hunter' ? 0.2 : 0)) });
  if (mods.jam) groups.push({ type: 'jammer', count: mods.jam, delay: 6, spread: 0, sector: 'any', skill: Math.min(1, 0.5 + 0.1 * loop) });
  return {
    index: n,
    name: loop > 0 ? `${base.name} +${loop}` : base.name,
    boss: groups.some(g => g.type === 'carrier'),
    groups, loop, mods,
  };
}

/** Enemies a wave sends that count (decoys do not: they never hurt the sites); a tether group is pairs. */
function waveEnemyCount(def) { return def.groups.reduce((a, g) => a + (g.type === 'decoy' ? 0 : g.type === 'tether' ? 2 * g.count : g.count), 0); }
// how much longer than raidTime a type stays: slow ones, and the ones that wait or work from a station
const RAID_X = { carrier: 2.7, longbow: 2.7, spotter: 1.8, lance: 1.8, heavy: 1.6, bomber: 1.6 };
// raider types that arrive one after another (streamGap) when their group sets no interval
const STREAM = { scout: 1, kamikaze: 1, splitter: 1, swarmlet: 0.5 };

export function createWaves(game) {
  /** A tuning value, with the loaded map's override (MAP_TUNE) when it has one. */
  const tun = k => { const o = MAP_TUNE[game.world?.map?.id]; return o && o[k] != null ? o[k] : T[k]; };
  let rng = mulberry32(T.seed);
  let pending = [];      // { t, type, bearing, offX, offZ }
  let waveTime = 0;
  let lastSpawnAt = 0;
  let clearHold = 0;

  const waves = {
    index: 0, state: 'idle', countdown: 0, remaining: 0, current: null, next: null,
    kills: 0, killsThis: 0, spawnedThis: 0, lastShare: 0,     // pilot kills (run, this wave), enemies met this wave
    egressed: 0, loop: 0, mods: LOOP_MODS[0],                  // raiders that finished their raid and left; current loop
    carriersDown: 0,                                           // carriers the pilot downed this run
    start, update, reset, skip,
  };
  let clock = 0, scanIn = 0;
  // raids are timed: a raider that is not stopped does its damage for raidTime seconds, then turns for home.
  // Damage is what the pilot fails to stop, and every kill takes a raider's remaining passes off the sites.
  const STAYS = new Set(['hunter', 'jammer', 'carrierPod']);
  // the carrier too: it launches for about two and a half minutes, then pulls out (kill it to stop it sooner)
  function raidTimeOf(e) { return T.raidTime * (RAID_X[e.type] ?? 1); }
  let holdOpen = false;    // an exposed carrier on station: the wave's safety timeout waits for it
  function egress() {
    const list = game.enemies && game.enemies.list;
    holdOpen = false;
    if (!list) return;
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      if (!e || !e.alive || e.__born == null || (e.isBoss && e.type !== 'carrier') || STAYS.has(e.type) || (e.def && e.def.attached)) continue;
      // a carrier stripped of its pods stays on station exposedStay s from that moment (even past its raid
      // time): the open core is the prize for stripping it
      if (e.type === 'carrier' && e.children && e.podsAlive === 0) {
        if (e.__exposedAt == null) e.__exposedAt = clock;
        if (clock - e.__exposedAt < T.exposedStay) { holdOpen = true; continue; }
      }
      if (clock - e.__born > raidTimeOf(e)) { waves.egressed++; game.enemies.kill(e, 'despawn'); }
    }
  }
  // the share of a wave's enemies the pilot destroyed drives the repair at its clear (Long Watch only runs waves)
  // decoys are not counted anywhere a wave is judged (met, downed, still alive): they never hurt the sites
  game.events.on('enemy:spawn', p => {
    if (waves.state === 'idle' || !p?.enemy) return;
    p.enemy.__born = clock;
    if (waves.state === 'active' && !p.enemy.def?.attached && !p.enemy.def?.decoy) waves.spawnedThis++;
  });
  game.events.on('enemy:killed', p => {
    if (waves.state === 'idle' || !p) return;
    const e = p.enemy;
    if (p.byPlayer && !e?.def?.decoy) { waves.killsThis++; waves.kills++; }
    if (!e) return;
    // a stripped pod silences the carrier's launches for a while (the crews of the bay reset)
    if (p.byPlayer && e.type === 'carrierPod' && e.parent?.alive && T.podSilence > 0) {
      const c = e.parent;
      c.kTimer = Math.max(c.kTimer || 0, T.podSilence); c.pTimer = Math.max(c.pTimer || 0, T.podSilence);
      if (c.hTimer != null) c.hTimer = Math.max(c.hTimer, T.podSilence);
    }
    // a bomber downed (maps with bomberRepair): crews patch what still stands
    const br = tun('bomberRepair');
    if (p.byPlayer && e.type === 'bomber' && br > 0) {
      const ts = game.world && game.world.targets;
      if (ts) for (const t of ts) if (t.alive && t.maxHp > 0) t.hp = Math.min(t.maxHp, t.hp + t.maxHp * br);
    }
    // a carrier downed: the crews get a long lull and patch everything that still stands
    if (p.byPlayer && e.type === 'carrier') {
      const ts = game.world && game.world.targets;
      if (ts && T.carrierRepair > 0) for (const t of ts) if (t.alive && t.maxHp > 0) t.hp = Math.min(t.maxHp, t.hp + t.maxHp * T.carrierRepair);
      waves.carriersDown++;
      game.events.emit('wave:carrierdown', { index: waves.index, repair: T.carrierRepair, integrity: siteIntegrity() });
    }
  });

  /** Enemies alive that hold a wave open (decoys never do). No allocation. */
  function aliveCount() {
    const en = game.enemies;
    if (!en) return 0;
    if (!en.list) return en.aliveCount || 0;
    let n = 0;
    for (let i = 0; i < en.list.length; i++) { const e = en.list[i]; if (e && e.alive && !e.def?.decoy) n++; }
    return n;
  }

  function pickBearing(sector) {
    if (typeof sector === 'number') return (sector + (rng() - 0.5) * 2 * SECTOR_HALF) * Math.PI / 180;
    if (sector === 'any' || SECTOR_BEARING[sector] === undefined) return rng() * Math.PI * 2;
    return (SECTOR_BEARING[sector] + (rng() - 0.5) * 2 * SECTOR_HALF) * Math.PI / 180;
  }

  function buildPending(def) {
    const list = [];
    let bomberBearing = null;
    for (let gi = 0; gi < def.groups.length; gi++) {
      const g = def.groups[gi];
      if (g.sector === 'bomber') continue;                 // decoys: placed once the bombers' bearing is known
      const bearing = pickBearing(g.sector);
      if (g.type === 'bomber' && bomberBearing == null) bomberBearing = bearing;
      // from wave 2 a raider group arrives as a stream: one interception after another, not one bunch
      const gap = g.interval || (def.index > 1 && STREAM[g.type] ? T.streamGap * STREAM[g.type] : 0);
      for (let k = 0; k < g.count; k++) {
        const a = rng() * Math.PI * 2;
        const r = Math.sqrt(rng()) * Math.max(g.spread || 0, g.count > 1 ? T.minJitter : 0);
        list.push({ t: g.delay + k * gap, type: g.type, bearing, offX: Math.cos(a) * r, offZ: Math.sin(a) * r, alt: rng(), skill: g.skill, squad: g.squad ? `wave${def.index}-${gi}` : undefined });
      }
    }
    // decoys come in 60..120 degrees off the real bombers' bearing, to one side or the other
    for (const g of def.groups) {
      if (g.sector !== 'bomber') continue;
      const base = bomberBearing ?? pickBearing('any');
      for (let k = 0; k < g.count; k++) {
        const off = (60 + rng() * 60) * Math.PI / 180 * (rng() < 0.5 ? -1 : 1);
        list.push({ t: g.delay + k * (g.interval || 0), type: g.type, bearing: base + off, offX: 0, offZ: 0, alt: rng(), skill: g.skill });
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
    if (n === 1 && game.systems?.defense) { game.systems.defense.sourceScale = { kamikaze: T.kamikazeSite, delta: T.oneWaySite, screamer: T.oneWaySite, lance: T.oneWaySite }; game.systems.defense.damageScale = tun('siteScale'); }
    // a new loop brings its conditions (night, gale, storm) with the first wave of the loop
    if (def.loop !== waves.loop || n === 1) {
      waves.loop = def.loop || 0; waves.mods = def.mods || LOOP_MODS[0];
      if (waves.loop > 0 && waves.mods.conditions) { game.world?.setConditions?.(waves.mods.conditions, 10); game.events.emit('wave:loop', { loop: waves.loop, name: waves.mods.name, conditions: waves.mods.conditions }); }
    }
    waves.remaining = pending.length + aliveCount();
    game.events.emit('wave:start', { index: n, name: def.name, boss: def.boss, count: waveEnemyCount(def) });
    spawnDue();
  }

  function spawnDue() {
    if (!game.enemies) return;
    while (pending.length && pending[0].t <= waveTime) {
      const p = pending.shift();
      lastSpawnAt = waveTime;
      if (p.type === 'runner') { spawnRunner(p); continue; }
      if (p.type === 'carrier' && seaRoute()) { const c = spawnCarrierFromSea(p); if (c && c.def) tameCarrier(c); continue; }
      const e = safeSpawn(game, p.type, spawnPos(p), p.skill == null ? {} : p.squad ? { skill: p.skill, tag: 'wave', squad: p.squad } : { skill: p.skill, tag: 'wave' });
      if (e && e.type === 'carrier' && e.def) tameCarrier(e);
    }
  }

  // The carrier's own launches were most of the damage in Long Watch (one carrier at wave 5, now 6, took the plant
  // from 0.93 to zero in 160 s for every pilot). Its cadence starts slow and tightens each loop.
  function tameCarrier(e) {
    const loop = Math.floor((waves.index - 1) / WAVES.length);
    const k = Math.max(1, T.carrierSlow - 0.5 * loop), d = e.def;
    e.def = { ...d, launchKamikazeEvery: (d.launchKamikazeEvery || 9) * k, launchPackEvery: (d.launchPackEvery || 14) * k,
      packSize: Math.min(d.packSize || 5, 3 + loop), launchHunterEvery: (d.launchHunterEvery || 30) * k,
      // the first loop's carrier comes in slower: time to meet it on the way and strip a pod before the siege
      speed: (d.speed || 10) * (loop === 0 ? T.carrierApproach : 1) };
  }

  // A map with a sea approach (the coast: world.routes.sea) brings its carriers in from the sea: round the
  // breakwater into the basin, then on to the sites. The valley has no such route and keeps the spawn ring.
  function seaRoute() { const r = game.world?.routes?.sea; return r && r.length >= 2 ? r : null; }
  function spawnCarrierFromSea(p) {
    const route = seaRoute(), s = route[0], [a0, a1] = LAYOUT.spawnAltitude;
    const y = Math.max(heightAt(s.x, s.z), 0) + a0 + p.alt * (a1 - a0) * 0.5;
    return safeSpawn(game, 'carrier', new THREE.Vector3(s.x, y, s.z), { skill: p.skill ?? 0.5, tag: 'wave', route });
  }

  // A runner comes down the convoy road about 9 m over the surface (the road is its route). With no road
  // published (a stripped-down world), the wave goes on without it.
  function spawnRunner(p) {
    const route = game.world?.routes?.convoy;
    if (!route || route.length < 2) return null;
    const s = route[0], y = (game.world.surfaceAt || game.world.heightAt || heightAt)(s.x, s.z);
    return safeSpawn(game, 'runner', new THREE.Vector3(s.x, (Number.isFinite(y) ? y : s.y) + 9, s.z), { skill: p.skill ?? 0.5, tag: 'wave', route });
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
    const rep = tun('clearRepair');
    if (!ts || !(rep > 0) || !(share > 0)) return;
    for (const t of ts) if (t.alive && t.maxHp > 0) t.hp = Math.min(t.maxHp, t.hp + t.maxHp * rep * share);
  }

  function finishWave() {
    // decoys still drifting about do not outlast their wave
    const en = game.enemies;
    if (en?.list) for (let i = en.list.length - 1; i >= 0; i--) { const e = en.list[i]; if (e && e.alive && e.def?.decoy) en.kill(e, 'despawn'); }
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
    if (waves.state !== 'idle') {
      clock += dt;
      if ((scanIn -= dt) <= 0) { scanIn = 1; egress(); }
    }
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
      if (waveTime - lastSpawnAt > T.safetyTimeout && !holdOpen) {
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
    waves.egressed = 0; waves.loop = 0; waves.mods = LOOP_MODS[0]; waves.carriersDown = 0; clock = 0; scanIn = 0; holdOpen = false;
    if (game.systems?.defense) game.systems.defense.sourceScale = {};
  }

  return waves;
}
