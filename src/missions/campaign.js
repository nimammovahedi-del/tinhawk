// Campaign progress: unlocks, medals, best scores and ratings, persisted in localStorage (guarded for Node).
// A mission unlocks when the one before it has been completed. Interface: docs/CAMPAIGN.md.
//   createCampaign({ storage?, key? }) -> { list(), isUnlocked(id), record(result), next(id), reset(), unlockAll(), get(id),
//     attempts(id), fails(id), offerAssist(id), assist }
// Safety net: after 3 failed attempts at a mission (never won), the next mission unlocks anyway and the
// retry can be flown with "Reduced threat": set campaign.assist = true before starting it (the director
// reads it at mission start: enemy counts x0.75, site damage x0.75, medal capped at silver, stated in the
// result as result.assist / result.assistText). record() clears assist after each run.
import { MISSIONS, PACK2, CHALLENGES, COAST, RACES, ARCADE } from './missions.js';
import { betterMedal } from '../systems/score.js';
import { unlockAllForTesting } from '../core/testing.js';

const KEY = 'fpv-interceptor-campaign';
const NET = 3;          // failed attempts before the next mission opens and reduced threat is offered
const PACK2_AFTER = 'm4', CHALLENGES_AFTER = 'm1', COAST_AFTER = 'm4';   // pack 2 opens after Static, the challenge cards after First Light

function defaultStorage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

const packList = pack => (pack === 2 ? PACK2 : pack === 'coast' || pack === 3 ? COAST : MISSIONS);

export function createCampaign(opts = {}) {
  const storage = opts.storage !== undefined ? opts.storage : defaultStorage();
  const key = opts.key || KEY;
  let data = {};
  try { data = (storage && JSON.parse(storage.getItem(key) || '{}')) || {}; } catch { data = {}; }
  if (typeof data !== 'object' || Array.isArray(data)) data = {};
  const save = () => { try { storage?.setItem(key, JSON.stringify(data)); } catch { /* private mode or full */ } };
  // a damaged save (an entry that is not an object) reads as no entry
  const entry = id => (data[id] && typeof data[id] === 'object' ? data[id] : null);
  const indexOf = id => MISSIONS.findIndex(m => m.id === id);
  const inPack2 = id => PACK2.some(m => m.id === id), isChallenge = id => CHALLENGES.some(m => m.id === id), inCoast = id => COAST.some(m => m.id === id);
  const isCard = id => RACES.some(m => m.id === id) || ARCADE.some(m => m.id === id);
  const known = id => indexOf(id) >= 0 || inPack2(id) || isChallenge(id) || inCoast(id) || isCard(id);
  const doneOf = id => !!entry(id)?.done;
  // pack 2 opens once Static (M4) is completed, every mission of it at once; challenges once First Light (M1) is
  // the testing switch (src/core/testing.js) opens everything for play; the real rules still decide ruleLocked and
  // lockText. opts.unlockAll overrides the switch (unit tests pass false to check the real rules).
  const testOpen = opts.unlockAll != null ? !!opts.unlockAll : unlockAllForTesting();
  const pack2Rule = () => !!data.__all || doneOf(PACK2_AFTER);
  const challengesRule = () => !!data.__all || doneOf(CHALLENGES_AFTER);
  const coastRule = () => !!data.__all || doneOf(COAST_AFTER);
  const pack2Open = () => testOpen || pack2Rule();
  const challengesOpen = () => testOpen || challengesRule();

  function isUnlocked(id) { return ruleUnlocked(id) || (testOpen && known(id)); }
  function ruleUnlocked(id) {
    if (inPack2(id)) return pack2Rule();
    if (inCoast(id)) return coastRule();
    if (isChallenge(id)) return challengesRule();
    if (data.__all) return indexOf(id) >= 0;
    const i = indexOf(id);
    if (i < 0) return false;
    if (i === 0) return true;
    const prev = entry(MISSIONS[i - 1].id);
    return !!prev?.done || (prev?.fails || 0) >= NET;
  }
  function row(m, pack) {
    const d = entry(m.id) || {};
    return { id: m.id, index: m.index, name: m.name, tagline: m.tagline, map: m.map === undefined ? 'valley' : m.map, unlocked: isUnlocked(m.id), ruleLocked: !ruleUnlocked(m.id), medal: d.medal || null, best: d.best || 0,
      bestRating: d.bestRating || 0, done: !!d.done, attempts: d.attempts || 0, fails: d.fails || 0, assistOffered: offerAssist(m.id), bestTime: d.bestTime ?? null, medals: m.medals, conditions: m.conditions, pack };
  }
  function cardRow(m) {
    const d = entry(m.id) || {};
    return { id: m.id, index: m.index, name: m.name, rule: m.rule, tagline: m.tagline, map: m.map || 'valley', kind: m.kind, length: m.rules?.length || null,
      unlocked: true, ruleLocked: false, lockText: null, medal: d.medal || null, medalLines: m.medalLines || null, best: d.best || 0,
      bestValue: d.bestValue ?? null, bestStat: d.bestStat ?? null, attempts: d.attempts || 0, done: !!d.done };
  }
  const offerAssist = id => { const d = entry(id); return !!d && !d.done && (d.fails || 0) >= NET; };

  const c = {
    /**
     * A pack's missions: `list()` / `list(1)` the campaign (M1 to M8), `list(2)` pack 2 (M9 to M14), `list('coast')` the
     * Coast pack (K1 to K6, map 'coast'). Same row shape, plus `pack` and `map`.
     */
    list: (pack = 1) => packList(pack).map(m => row(m, pack)),
    /**
     * Mission packs for the menu tabs, in order: [{ id, name, map, unlocked, ruleLocked, lockText, total, done }].
     * `map` is the map the pack plays on ('valley', 'coast'): group the tabs by it (see packsByMap()).
     */
    packs: () => [
      { id: 1, name: 'Campaign', map: 'valley', unlocked: true, ruleLocked: false, lockText: null, total: MISSIONS.length, done: MISSIONS.filter(m => doneOf(m.id)).length },
      { id: 2, name: 'Pack 2', map: 'valley', unlocked: pack2Open(), ruleLocked: !pack2Rule(), lockText: pack2Rule() ? null : 'Complete Static (M4) to open', total: PACK2.length, done: PACK2.filter(m => doneOf(m.id)).length },
      { id: 'coast', name: 'Coast', map: 'coast', unlocked: testOpen || coastRule(), ruleLocked: !coastRule(), lockText: coastRule() ? null : 'Complete Static (M4) to open', total: COAST.length, done: COAST.filter(m => doneOf(m.id)).length },
    ],
    /** The packs grouped by map, maps in first-seen order: [{ map, packs: [pack, ...] }]. */
    packsByMap: () => { const out = []; for (const p of c.packs()) { let g = out.find(x => x.map === p.map); if (!g) out.push(g = { map: p.map, packs: [] }); g.packs.push(p); } return out; },
    /**
     * Challenge cards: [{ id, name, rule, tagline, length, unlocked, lockText, medal, medals, best, bestRating, bestTime,
     * bestStat, attempts, done }]. `rule` is the card's one rule; `bestStat` the headline of the best run ("9 kills").
     * Start one like a mission: startMission(id).
     */
    challenges: () => CHALLENGES.map(m => {
      const d = entry(m.id) || {};
      return { id: m.id, name: m.name, rule: m.rule, tagline: m.tagline, map: m.map === undefined ? 'valley' : m.map, length: m.rules?.length || null, unlocked: challengesOpen(), ruleLocked: !challengesRule(),
        lockText: challengesRule() ? null : 'Complete First Light (M1) to open', medal: d.medal || null, medals: m.medals,
        best: d.best || 0, bestRating: d.bestRating || 0, bestTime: d.bestTime ?? null, bestStat: d.bestStat ?? null, attempts: d.attempts || 0, done: !!d.done };
    }),
    /**
     * Race courses and arcade modes (always open): [{ id, index, name, rule, tagline, map, kind, length, unlocked, medal,
     * medalLines, best, bestValue, bestStat, attempts, done }]. bestValue is the run's own measure (a race time in seconds,
     * points, catches), bestStat its headline ("1:04.2").
     */
    races: () => RACES.map(m => cardRow(m)),
    arcade: () => ARCADE.map(m => cardRow(m)),
    isUnlocked,
    /** True while the testing switch opens everything (src/core/testing.js; ?locks=on applies the real rules). */
    testUnlock: testOpen,
    get: id => ({ ...(entry(id) || {}) }),
    /** Runs flown of a mission (wins and losses). */
    attempts: id => entry(id)?.attempts || 0,
    /** Failed runs of a mission. */
    fails: id => entry(id)?.fails || 0,
    /** True when the menu should offer "Reduced threat" for this mission (3+ failures, never won). */
    offerAssist,
    /** Set true before starting a mission to fly it with reduced threat; cleared by record(). */
    assist: false,
    /** Store a mission result ({ missionId, success, score, rating, medal, time }). Returns the updated entry. */
    record(r) {
      if (!r || !r.missionId || !known(r.missionId)) return null;
      if (r.skipped) { c.assist = false; return null; }      // a debug walk (skipPhase) never counts
      if (typeof data[r.missionId] !== 'object' || !data[r.missionId]) data[r.missionId] = {};
      const d = data[r.missionId];
      d.attempts = (d.attempts || 0) + 1;
      if (!r.success) d.fails = (d.fails || 0) + 1;
      c.assist = false;                         // reduced threat is chosen per retry
      if (r.success) {
        d.done = true;
        d.medal = betterMedal(d.medal || null, r.medal || null);
        if (!r.best && (r.rating || 0) >= (d.bestRating || 0) && r.stat != null) d.bestStat = r.stat;
        d.bestRating = Math.max(d.bestRating || 0, r.rating || 0);
        if (r.time != null) d.bestTime = d.bestTime == null ? r.time : Math.min(d.bestTime, r.time);
      }
      d.best = Math.max(d.best || 0, r.score || 0);
      // a race or arcade run keeps its own best (a time: lower is better; points or catches: higher)
      if (r.success && r.best && typeof r.best.value === 'number' && Number.isFinite(r.best.value)) {
        const better = d.bestValue == null || (r.best.low ? r.best.value < d.bestValue : r.best.value > d.bestValue);
        if (better) { d.bestValue = r.best.value; if (r.stat != null) d.bestStat = r.stat; }
      }
      save();
      return { ...d };
    },
    /** Id of the mission after `id`, or null after the last one. */
    next(id) {
      const i = indexOf(id); if (i >= 0) return i + 1 < MISSIONS.length ? MISSIONS[i + 1].id : null;
      for (const L of [PACK2, COAST]) { const k = L.findIndex(m => m.id === id); if (k >= 0) return k + 1 < L.length ? L[k + 1].id : null; }
      return null;
    },
    /** Debug / demo: open every mission. */
    unlockAll() { data.__all = true; save(); },
    reset() { data = {}; save(); },
  };
  try { if (typeof location !== 'undefined') { const q = new URLSearchParams(location.search); if (q.get('unlock') === '1') data.__all = true; if (q.get('assist') === '1') c.assist = true; } } catch { /* no url */ }
  return c;
}
