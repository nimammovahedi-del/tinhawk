// Campaign progress: unlocks, medals, best scores and ratings, persisted in localStorage (guarded for Node).
// A mission unlocks when the one before it has been completed. Interface: docs/CAMPAIGN.md.
//   createCampaign({ storage?, key? }) -> { list(), isUnlocked(id), record(result), next(id), reset(), unlockAll(), get(id) }
import { MISSIONS } from './missions.js';
import { betterMedal } from '../systems/score.js';

const KEY = 'fpv-interceptor-campaign';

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
  const entry = id => data[id] || null;
  const indexOf = id => MISSIONS.findIndex(m => m.id === id);

  function isUnlocked(id) {
    if (data.__all) return indexOf(id) >= 0;
    const i = indexOf(id);
    if (i < 0) return false;
    return i === 0 || !!entry(MISSIONS[i - 1].id)?.done;
  }

  const c = {
    list: () => MISSIONS.map(m => {
      const d = entry(m.id) || {};
      return { id: m.id, index: m.index, name: m.name, tagline: m.tagline, unlocked: isUnlocked(m.id), medal: d.medal || null, best: d.best || 0,
        bestRating: d.bestRating || 0, done: !!d.done, attempts: d.attempts || 0, bestTime: d.bestTime ?? null, medals: m.medals, conditions: m.conditions };
    }),
    isUnlocked,
    get: id => ({ ...(entry(id) || {}) }),
    /** Store a mission result ({ missionId, success, score, rating, medal, time }). Returns the updated entry. */
    record(r) {
      if (!r || !r.missionId || indexOf(r.missionId) < 0) return null;
      const d = data[r.missionId] || (data[r.missionId] = {});
      d.attempts = (d.attempts || 0) + 1;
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
  try { if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('unlock') === '1') data.__all = true; } catch { /* no url */ }
  return c;
}
