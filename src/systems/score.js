// Score: kill points, combo multiplier, bonuses, stats and a persisted best score.
// Campaign update: piloting skill bonuses (skill:bonus) add points, mission objectives award points
// through score.award, and medalFor(score, medals) turns a mission score into a medal.
// The persisted best score is the endless (Long Watch) high score: campaign runs do not touch it.
import * as THREE from 'three';
import { registerTuning } from '../config.js';

const T = registerTuning('score', {
  comboWindow: 4,          // s to chain the next kill
  maxCombo: 8,
  boostedRamBonus: 60,
  lastSecondBonus: 80,
  lastSecondRange: 45,     // m from a living target's footprint edge
  waveBase: 200,
  wavePerIndex: 50,
}, {
  comboWindow: { min: 1, max: 10, step: 0.1 },
  maxCombo: { min: 1, max: 16, step: 1 },
  boostedRamBonus: { min: 0, max: 500, step: 5 },
  lastSecondBonus: { min: 0, max: 500, step: 5 },
  lastSecondRange: { min: 5, max: 150, step: 1 },
  waveBase: { min: 0, max: 2000, step: 10 },
  wavePerIndex: { min: 0, max: 500, step: 5 },
});

export const FALLBACK_SCORE = { scout: 100, kamikaze: 150, bomber: 250, splitter: 200, swarmlet: 50, carrier: 1500, carrierPod: 300 };
const STORAGE_KEY = 'fpv-interceptor-best';

function newStats() { return { byType: {}, rams: 0, boostedRams: 0, lostDrones: 0, wavesCleared: 0, time: 0, skillPoints: 0, skillByKind: {}, objectivePoints: 0, deflects: 0 }; }

export const MEDALS = ['bronze', 'silver', 'gold'];
/** Medal for a mission score: thresholds { bronze, silver, gold }. Returns null below bronze. */
export function medalFor(points, medals) {
  if (!medals) return null;
  if (points >= (medals.gold ?? Infinity)) return 'gold';
  if (points >= (medals.silver ?? Infinity)) return 'silver';
  if (points >= (medals.bronze ?? Infinity)) return 'bronze';
  return null;
}
/** Better of two medals (null < bronze < silver < gold). */
export function betterMedal(a, b) { return MEDALS.indexOf(a) >= MEDALS.indexOf(b) ? (a || null) : (b || null); }

function loadBest() {
  try {
    const ls = typeof localStorage !== 'undefined' ? localStorage : null;
    const v = ls ? parseInt(ls.getItem(STORAGE_KEY), 10) : 0;
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch { return 0; }
}
const BESTS_KEY = 'fpv-interceptor-longwatch';
const BESTS_KEEP = 5;
/** One table per map: the valley keeps the original key (old saves stay), other maps get '<key>-<mapId>'. */
const bestsKey = mapId => (!mapId || mapId === 'valley' ? BESTS_KEY : `${BESTS_KEY}-${mapId}`);
function loadBests(mapId) {
  try {
    const ls = typeof localStorage !== 'undefined' ? localStorage : null;
    const a = ls ? JSON.parse(ls.getItem(bestsKey(mapId)) || '[]') : [];
    return Array.isArray(a) ? a.filter(r => r && typeof r === 'object' && Number.isFinite(r.wave)) : [];
  } catch { return []; }
}
function saveBests(list, mapId) {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(bestsKey(mapId), JSON.stringify(list)); } catch { /* ignore */ }
}
/** Long Watch table order: furthest wave first, then score, then the longer watch. */
const byBest = (a, b) => (b.wave - a.wave) || (b.score - a.score) || (b.time - a.time);
function saveBest(v) {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, String(v)); } catch { /* ignore */ }
}

export function createScore(game) {
  let chain = 0;          // consecutive kills inside the window
  let timeLeft = 0;       // s of combo window left

  const score = {
    score: 0, combo: 1, comboTimer: 0, kills: 0, best: loadBest(), stats: newStats(),
    update, reset, save, award, medalFor, extendCombo,
    /**
     * Long Watch personal bests for a map (default: the loaded map), top 5: [{ wave, score, time (s), kills, date (ISO),
     * map }], best first. longWatchBests() on the valley reads the same table as before maps existed.
     */
    longWatchBests: (mapId = activeMap()) => tableOf(mapId).map(r => ({ ...r, map: mapId || 'valley' })),
    /** Record a finished Long Watch run; returns its place in the table (1..5) or 0. Called on game:over in endless. */
    recordLongWatch,
  };
  const activeMap = () => game.world?.map?.id || 'valley';
  const tables = {};
  const tableOf = mapId => (tables[mapId || 'valley'] ||= loadBests(mapId).sort(byBest).slice(0, BESTS_KEEP));
  function recordLongWatch(run) {
    if (!run || !Number.isFinite(run.wave)) return 0;
    const mapId = run.map || activeMap();
    const r = { wave: run.wave | 0, score: Math.round(run.score || 0), time: Math.round(run.time || 0), kills: run.kills | 0, date: run.date || new Date().toISOString() };
    let bests = tableOf(mapId);
    bests.push(r); bests.sort(byBest); bests = tables[mapId || 'valley'] = bests.slice(0, BESTS_KEEP);
    saveBests(bests, mapId);
    const place = bests.indexOf(r) + 1;
    game.events.emit('longwatch:record', { ...r, place, map: mapId });
    return place;
  }
  /** Skill reward (diveram, headon, highg, boostram): more time to chain the next kill. Only a live combo is extended. */
  function extendCombo(seconds) {
    if (!(seconds > 0) || timeLeft <= 0) return false;
    timeLeft = Math.min(T.comboWindow * 2, timeLeft + seconds);
    score.comboTimer = Math.min(1, timeLeft / T.comboWindow);
    return true;
  }
  const endless = () => game.mode !== 'campaign';

  function save() {
    if (!endless()) return;
    if (score.score > score.best) score.best = score.score;
    saveBest(score.best);
  }

  function award(points, label, pos) {
    points = Math.round(points);
    if (!(points > 0)) return;
    score.score += points;
    if (endless() && score.score > score.best) score.best = score.score;
    game.events.emit('score:add', {
      points, label, pos: pos ? new THREE.Vector3(pos.x, pos.y, pos.z) : null, combo: score.combo,
    });
  }

  function breakCombo() { chain = 0; timeLeft = 0; score.combo = 1; score.comboTimer = 0; }

  function nearAliveTarget(pos) {
    const list = game.world && game.world.targets;
    if (!list || !pos) return false;
    for (const t of list) {
      if (!t.alive) continue;
      const dh = Math.hypot(pos.x - t.pos.x, pos.z - t.pos.z) - t.radius;
      if (dh <= T.lastSecondRange && pos.y <= t.pos.y + t.height + T.lastSecondRange) return true;
    }
    return false;
  }

  game.events.on('enemy:killed', ev => {
    if (!ev || !ev.byPlayer || !ev.enemy) return;
    const e = ev.enemy;
    const pos = ev.pos || e.pos;
    chain = timeLeft > 0 ? chain + 1 : 1;
    timeLeft = T.comboWindow;
    score.combo = Math.min(T.maxCombo, chain);
    score.comboTimer = 1;
    score.kills++;
    score.stats.byType[e.type] = (score.stats.byType[e.type] || 0) + 1;
    const base = (e.def && e.def.score) || FALLBACK_SCORE[e.type] || 100;
    const name = (e.def && e.def.name) || e.type;
    award(base * score.combo, String(name).toUpperCase(), pos);
    if (nearAliveTarget(pos)) award(T.lastSecondBonus * score.combo, 'LAST SECOND', pos);
  });

  game.events.on('ram', ev => {
    if (!ev) return;
    score.stats.rams++;
    if (ev.boosted) {
      score.stats.boostedRams++;
      award(T.boostedRamBonus * score.combo, 'BOOST RAM', ev.pos);
    }
  });

  game.events.on('wave:clear', ev => {
    score.stats.wavesCleared++;
    const i = ev && ev.integrity ? ev.integrity : { village: 1, plant: 1, relay: 1 };
    const avg = ((i.village ?? 1) + (i.plant ?? 1) + (i.relay ?? 1)) / 3;
    const idx = (ev && ev.index) || 1;
    award((T.waveBase + T.wavePerIndex * idx) * avg, 'WAVE CLEAR', null);
  });

  // piloting skill bonuses: the skill system reports them, the score adds them (combo applies)
  game.events.on('skill:bonus', ev => {
    if (!ev || !(ev.points > 0)) return;
    if (game.state && game.state !== 'playing') return;
    const pts = Math.round(ev.points * score.combo);
    score.stats.skillPoints += pts;
    const k = ev.kind || 'skill';
    score.stats.skillByKind[k] = (score.stats.skillByKind[k] || 0) + 1;
    award(pts, String(ev.label || k).toUpperCase(), ev.pos);
  });
  game.events.on('ram:deflect', () => { score.stats.deflects++; });

  game.events.on('player:destroyed', () => { score.stats.lostDrones++; breakCombo(); });
  game.events.on('game:over', () => {
    save();
    if (endless()) {
      const w = game.systems && game.systems.waves;
      recordLongWatch({ wave: w ? w.index : 0, score: score.score, time: score.stats.time, kills: w ? w.kills : score.kills });
    }
  });

  function update(dt) {
    if (game.state && game.state !== 'playing') return;
    score.stats.time += dt;
    if (timeLeft > 0) {
      timeLeft -= dt;
      if (timeLeft <= 0) breakCombo();
      else score.comboTimer = Math.min(1, timeLeft / T.comboWindow);
    }
  }

  function reset() {
    save();
    score.score = 0; score.kills = 0; score.stats = newStats();
    breakCombo();
  }

  return score;
}
