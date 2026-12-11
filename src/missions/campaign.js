// Campaign progress (unlocks, medals, best scores). PLACEHOLDER written by the lead; the missions agent
// owns this file. Interface: docs/CAMPAIGN.md.
import { MISSIONS } from './missions.js';
const KEY = 'fpv-interceptor-campaign';
export function createCampaign() {
  let data = {};
  try { if (typeof localStorage !== 'undefined') data = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { data = {}; }
  const save = () => { try { if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* private mode */ } };
  const c = {
    list: () => MISSIONS.map((m, i) => ({ id: m.id, index: m.index, name: m.name, tagline: m.tagline, unlocked: true, medal: data[m.id]?.medal || null, best: data[m.id]?.best || 0, done: !!data[m.id]?.done })),
    isUnlocked: () => true,
    record: r => { if (!r || !r.missionId) return; const d = data[r.missionId] || (data[r.missionId] = {}); if (r.success) d.done = true; d.best = Math.max(d.best || 0, r.score || 0); if (r.medal) d.medal = r.medal; save(); },
    next: id => { const i = MISSIONS.findIndex(m => m.id === id); return i >= 0 && i + 1 < MISSIONS.length ? MISSIONS[i + 1].id : null; },
    reset: () => { data = {}; save(); },
  };
  return c;
}
