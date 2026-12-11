// Map registry. Each map is one module under src/world/maps/ (see docs/MAPS.md for the format).
//
// The active map is chosen once, when the page (or a Node process) loads, because the terrain height grid,
// LAYOUT and the ground plan are module-level data that every system imports. It comes from, in order:
//   globalThis.TINHAWK_MAP, the TINHAWK_MAP environment variable (Node tests and tools), the `map` URL
//   parameter (?map=coast), else DEFAULT_MAP. An unknown id falls back to DEFAULT_MAP.
// To change map in the browser, reload with another ?map= (mapUrl() builds that URL).
import valley from './valley.js';
import coast from './coast.js';

export const DEFAULT_MAP = 'valley';
const MAPS = [valley, coast];
const BY_ID = Object.fromEntries(MAPS.map(m => [m.id, m]));

/** Every map, in menu order: { id, name, description, sites: [{ id, name, role }], pads: [{ id, name, label }], conditions }. */
export function listMaps() {
  return MAPS.map(m => ({
    id: m.id, name: m.name, description: m.description,
    sites: Object.values(m.layout.sites).filter(s => !s.extra).map(s => ({ id: s.id, name: s.name, role: m.roles?.[s.id] || s.id })),
    pads: [...m.layout.pads, ...m.layout.forwardPads].map(p => ({ id: p.id, name: p.name, label: p.label })),
    conditions: m.sky?.conditions || 'day',
    default: m.id === DEFAULT_MAP,
  }));
}
/** The full definition of a map, or null for an unknown id. */
export function getMap(id) { return BY_ID[id] || null; }
/** True when `id` names a registered map. */
export const hasMap = id => Object.hasOwn(BY_ID, id);

function pickActive() {
  let id = null;
  try { id = globalThis.TINHAWK_MAP || null; } catch { /* no global */ }
  if (!id) try { id = globalThis.process?.env?.TINHAWK_MAP || null; } catch { /* no process */ }
  if (!id) try { id = new URLSearchParams(globalThis.location?.search || '').get('map'); } catch { /* no location */ }
  id = String(id || DEFAULT_MAP).toLowerCase();
  return hasMap(id) ? id : DEFAULT_MAP;
}
/** The map this page runs (fixed for the life of the page). */
export const ACTIVE_MAP_ID = pickActive();
export const ACTIVE_MAP = BY_ID[ACTIVE_MAP_ID];

/** The map a mission definition plays on: def.map, 'valley' when it has none; null = any map (Long Watch). */
export function missionMap(def) { return def && def.map === null ? null : (def?.map || DEFAULT_MAP); }
/** True when the mission can run on the active map. */
export function missionFitsActiveMap(def) { const m = missionMap(def); return m === null || m === ACTIVE_MAP_ID; }

/**
 * URL that loads the game on `mapId`, keeping the current query (theme, dev flags...) and optionally starting
 * a mission there: mapUrl('coast', 'endless') -> 'index.html?map=coast&mission=endless'.
 * The valley drops the parameter (it is the default).
 */
export function mapUrl(mapId, missionId = null, base = globalThis.location?.href || 'http://localhost/index.html') {
  const u = new URL(base);
  if (!mapId || mapId === DEFAULT_MAP) u.searchParams.delete('map'); else u.searchParams.set('map', mapId);
  if (missionId) u.searchParams.set('mission', missionId); else u.searchParams.delete('mission');
  return u.pathname.replace(/^.*\//, '') + (u.search || '');
}
