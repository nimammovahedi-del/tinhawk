// Campaign progress: unlocks, medals, best scores and ratings, persisted in localStorage (guarded for Node).
// A mission unlocks when the one before it has been completed. Interface: docs/CAMPAIGN.md.
//   createCampaign({ storage?, key? }) -> { list(), isUnlocked(id), record(result), next(id), reset(), unlockAll(), get(id),
//     attempts(id), fails(id), offerAssist(id), assist }
// Safety net: after 3 failed attempts at a mission (never won), the next mission unlocks anyway and the
// retry can be flown with "Reduced threat": set campaign.assist = true before starting it (the director
// reads it at mission start: enemy counts x0.75, site damage x0.75, medal capped at silver, stated in the
// result as result.assist / result.assistText). record() clears assist after each run.
import { MISSIONS } from './missions.js';
import { betterMedal } from '../systems/score.js';

const KEY = 'fpv-interceptor-campaign';
const NET = 3;          // failed attempts before the next mission opens and reduced threat is offered

function defaultStorage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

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

  function isUnlocked(id) {
    if (data.__all) return indexOf(id) >= 0;
    const i = indexOf(id);
    if (i < 0) return false;
    if (i === 0) return true;
    const prev = entry(MISSIONS[i - 1].id);
    return !!prev?.done || (prev?.fails || 0) >= NET;
  }
  const offerAssist = id => { const d = entry(id); return !!d && !d.done && (d.fails || 0) >= NET; };

  const c = {
    list: () => MISSIONS.map(m => {
      const d = entry(m.id) || {};
      return { id: m.id, index: m.index, name: m.name, tagline: m.tagline, unlocked: isUnlocked(m.id), medal: d.medal || null, best: d.best || 0,
        bestRating: d.bestRating || 0, done: !!d.done, attempts: d.attempts || 0, fails: d.fails || 0, assistOffered: offerAssist(m.id), bestTime: d.bestTime ?? null, medals: m.medals, conditions: m.conditions };
    }),
    isUnlocked,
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
      if (!r || !r.missionId || indexOf(r.missionId) < 0) return null;
      if (r.skipped) { c.assist = false; return null; }      // a debug walk (skipPhase) never counts
      if (typeof data[r.missionId] !== 'object' || !data[r.missionId]) data[r.missionId] = {};
      const d = data[r.missionId];
      d.attempts = (d.attempts || 0) + 1;
      if (!r.success) d.fails = (d.fails || 0) + 1;
      c.assist = false;                         // reduced threat is chosen per retry
      if (r.success) {
        d.done = true;
        d.medal = betterMedal(d.medal || null, r.medal || null);
        d.bestRating = Math.max(d.bestRating || 0, r.rating || 0);
        if (r.time != null) d.bestTime = d.bestTime == null ? r.time : Math.min(d.bestTime, r.time);
      }
      d.best = Math.max(d.best || 0, r.score || 0);
      save();
      return { ...d };
    },
    /** Id of the mission after `id`, or null after the last one. */
    next(id) { const i = indexOf(id); return i >= 0 && i + 1 < MISSIONS.length ? MISSIONS[i + 1].id : null; },
    /** Debug / demo: open every mission. */
    unlockAll() { data.__all = true; save(); },
    reset() { data = {}; save(); },
  };
  try { if (typeof location !== 'undefined') { const q = new URLSearchParams(location.search); if (q.get('unlock') === '1') data.__all = true; if (q.get('assist') === '1') c.assist = true; } } catch { /* no url */ }
  return c;
}
