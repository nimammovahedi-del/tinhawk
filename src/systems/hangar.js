// Hangar: the airframes the pilot can fly and which one is selected.
//
// Every airframe is a small table of MULTIPLIERS on existing tuning values ('section.key' -> factor). The
// standard airframe has an empty table, so it flies exactly as the base game: nothing is touched. The one path
// that changes numbers is apply(game) (called by main.js when a mission starts, before the player is placed),
// and reset(game) (called when the game returns to the menus) puts every touched value back. apply() always
// resets first, so nothing leaks from one mission into the next.
//
//   game.hangar = createHangar(game)
//   hangar.list()          -> [{ id, name, role, description, unlocked, selected, look }]
//   hangar.selected        -> id of the airframe that will fly (a locked or unknown choice reads as 'standard')
//   hangar.select(id)      -> true when accepted (known and unlocked); saved in the settings storage
//   hangar.isUnlocked(id)
//   hangar.stats(id)       -> [{ key, label, rel, value, text }] rel = 1 for the standard, > 1 is better
//   hangar.apply(game) / hangar.reset(game)
//   hangar.active          -> id of the airframe applied to the running mission, or null in the menus
//   hangar.current()       -> the airframe definition that is selected (name, description, look)
//   hangar.unlockRule      -> the unlock rule in words
//
// Unlocking (the owner's rule): the other airframes open once the FIRST campaign mission has been completed.
// For testing they are all open while UNLOCK_ALL_FOR_TESTING (src/core/testing.js, the one switch for missions,
// packs, challenges and airframes) is true; ?locks=on (or ?hangar=locked) applies the real rule anyway, ?hangar=open
// opens everything.
import { TUNING } from '../config.js';
import { UNLOCK_ALL_FOR_TESTING } from '../core/testing.js';

export { UNLOCK_ALL_FOR_TESTING };

export const DEFAULT_AIRFRAME = 'standard';

// Reference numbers of the standard airframe in the real game (measured: level full throttle, boost, sustained
// 180-degree turn). Enemies are balanced against these; the airframes below are relative to them.
// armourSpeed: closing speed an armoured raider needs (src/enemies/types.js heavy.armorSpeed, checked by a unit test).
export const BASE_REF = { cruise: 37.7, boost: 54.7, lateral: 35.3, hull: 100, capacityMah: 2700, pitTime: 10, armourSpeed: 42 };

/**
 * The airframes. mods: tuning multipliers. perf: the flight model's measured top speed, boost speed and sustained
 * turn acceleration relative to the standard. Speeds were measured in the real game (level full throttle and full
 * boost at 150 m, so battery sag is included: a small pack sags more, a big one less); turning in the flight model.
 * flightMin: minutes on one pack flying flat out at full throttle (no boost), from the battery model's current at
 * that airframe's own top speed (a fast frame pays air drag, a slow one saves it).
 * tests/unit/hangar.test.js re-measures all of these through the flight code and fails if a card drifts by 3 %
 * (flight time 5 %). look: first-person tint of the rotor discs and prop guards; also the hangar model's colours.
 * bestFor: the one-line summary on the hangar card.
 */
export const AIRFRAMES = [
  {
    id: 'standard', name: 'Warden', role: 'Standard',
    description: 'The all-round interceptor: balanced speed, hull and battery.',
    mods: {},
    perf: { cruise: 1, boost: 1, lateral: 1, flightMin: 5.5 },
    bestFor: 'Every mission while you learn it; no weak spot.',
    look: { rotor: '#101216', guard: null, size: 1 },
  },
  {
    id: 'light', name: 'Wisp', role: 'Light racer',
    description: 'Stripped down and quick: fastest flat out and on boost, but fragile, twitchy and short on battery.',
    mods: {
      'flight.cruiseSpeed': 1.10, 'flight.boostSpeed': 1.12, 'physics.boostPropSpeed': 1.12,
      'flight.tiltResponse': 1.25, 'flight.steerResponse': 1.2, 'flight.accelGain': 1.2,
      'player.maxHull': 0.7, 'battery.capacityMah': 0.8,
    },
    perf: { cruise: 1.08, boost: 1.07, lateral: 1.06, flightMin: 3.4 },
    bestFor: 'Running down fast scouts and runners; short sorties.',
    look: { rotor: '#2c2a24', guard: '#d8c25a', size: 0.9 },
  },
  {
    id: 'heavy', name: 'Anvil', role: 'Heavy rammer',
    description: 'Armoured nose: soaks up hits and cracks armour at lower speed, but slow, heavy to turn and power hungry.',
    mods: {
      'player.maxHull': 1.5, 'combat.ramHullScale': 0.6, 'combat.armorScale': 0.85,
      'flight.cruiseSpeed': 0.92, 'flight.boostSpeed': 0.92, 'flight.turnTiltDeg': 0.96,
      'flight.tiltResponse': 0.8, 'flight.steerResponse': 0.85, 'flight.accelGain': 0.85,
      'battery.idleAmps': 1.3, 'battery.fullAmps': 1.3, 'battery.airAmps': 1.3,
    },
    perf: { cruise: 0.92, boost: 0.92, lateral: 0.90, flightMin: 5.1 },
    bestFor: 'Armoured raiders and head-on rams; taking hits.',
    look: { rotor: '#1a1c20', guard: '#8a9096', size: 1.12 },
  },
  {
    id: 'endurance', name: 'Tern', role: 'Long range',
    description: 'Big pack and a quick pit stop for long patrols; a little slower, average hull.',
    mods: {
      'battery.capacityMah': 1.4, 'battery.pitTime': 0.7, 'player.repairTime': 0.7,
      'flight.cruiseSpeed': 0.96, 'flight.boostSpeed': 0.96,
    },
    perf: { cruise: 0.97, boost: 0.98, lateral: 0.99, flightMin: 8.5 },
    bestFor: 'Long patrols, escorts and far-flung sites.',
    look: { rotor: '#121c18', guard: '#5aa880', size: 1 },
  },
];

const byId = id => AIRFRAMES.find(a => a.id === id) || null;
const m = (af, path) => (af.mods[path] ?? 1);

/** A saved or requested id checked against the registry: anything unknown is the standard airframe. */
export function validAirframe(id) { return typeof id === 'string' && byId(id) ? id : DEFAULT_AIRFRAME; }

/**
 * Stats of an airframe for the hangar: one row per stat with the real value and unit (text), the raw number (value)
 * and rel = how it compares with the standard where bigger is always better (for bars). better: 'high' | 'low' says
 * which way the raw value is better (used to mark the best airframe per row).
 */
export function airframeStats(id) {
  const af = byId(validAirframe(id)), p = af.perf;
  const pit = Math.max(m(af, 'battery.pitTime'), m(af, 'player.repairTime'));
  const ram = m(af, 'combat.ramHullScale'), armour = m(af, 'combat.armorScale'), hull = m(af, 'player.maxHull');
  const fmin = p.flightMin ?? 5.5, base = AIRFRAMES[0].perf.flightMin;
  const row = (key, label, rel, value, text, better = 'high') => ({ key, label, rel: +rel.toFixed(3), value: +value.toFixed(2), text, better });
  const kmh = BASE_REF.cruise * p.cruise * 3.6, bkmh = BASE_REF.boost * p.boost * 3.6, lat = BASE_REF.lateral * p.lateral / 9.81;
  const arm = BASE_REF.armourSpeed * armour * 3.6;
  return [
    row('speed', 'Top speed', p.cruise, kmh, Math.round(kmh) + ' km/h'),
    row('boost', 'Boost', p.boost, bkmh, Math.round(bkmh) + ' km/h'),
    row('agility', 'Turning', p.lateral, lat, lat.toFixed(1) + ' g'),
    row('hull', 'Hull', hull, BASE_REF.hull * hull, Math.round(BASE_REF.hull * hull) + ''),
    row('ram', 'Ram damage taken', 1 / ram, ram * 100, Math.round(ram * 100) + '%', 'low'),
    row('armour', 'Armour speed needed', 1 / armour, arm, Math.round(arm) + ' km/h', 'low'),
    row('battery', 'Flight time', fmin / base, fmin, fmin.toFixed(1) + ' min'),
    row('pit', 'Pit stop', 1 / pit, BASE_REF.pitTime * pit, Math.round(BASE_REF.pitTime * pit) + ' s', 'low'),
  ];
}

/** Every stat row with all airframes side by side, and which airframe(s) are best in each row. */
export function compareAirframes() {
  const all = AIRFRAMES.map(a => ({ id: a.id, rows: airframeStats(a.id) }));
  return all[0].rows.map((r, i) => {
    const cells = all.map(a => ({ id: a.id, ...a.rows[i] }));
    const vals = cells.map(c => c.value), bestV = r.better === 'low' ? Math.min(...vals) : Math.max(...vals);
    return { key: r.key, label: r.label, better: r.better, cells: cells.map(c => ({ ...c, best: Math.abs(c.value - bestV) < 1e-6 })) };
  });
}

function readQuery() {
  try { return typeof location !== 'undefined' ? new URLSearchParams(location.search) : null; } catch { return null; }
}

/**
 * opts.unlockAll overrides the testing switch and the URL (unit tests); opts.campaign / opts.tuning override
 * game.campaign / the shared tuning registry.
 */
export function createHangar(game = {}, opts = {}) {
  const tuning = opts.tuning || game.tuning || TUNING;
  const q = opts.query !== undefined ? opts.query : readQuery();
  const urlMode = q && q.get ? (q.get('locks') === 'on' ? 'locked' : q.get('hangar')) : null;
  const unlockAll = opts.unlockAll != null ? !!opts.unlockAll
    : urlMode === 'locked' ? false : urlMode === 'open' ? true : UNLOCK_ALL_FOR_TESTING;
  const campaign = () => opts.campaign || game.campaign || null;
  const settings = () => game.settings || (game.settings = {});
  let saved = null;           // 'section.key' -> the value it had before apply()
  let appliedVal = null;      // 'section.key' -> the value apply() wrote

  if (settings().airframe !== undefined) settings().airframe = validAirframe(settings().airframe);

  /** The owner's rule: the first campaign mission has been completed (read from game.campaign). */
  function firstMissionDone() {
    const c = campaign();
    try {
      const list = c && c.list ? c.list() : null;
      if (list && list.length) return !!list[0].done;
    } catch { /* fall through to the saved state */ }
    try { // no campaign object: read its saved progress the way the menus would
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('fpv-interceptor-campaign') : null;
      const d = raw ? JSON.parse(raw) : null;
      return !!(d && d.m1 && typeof d.m1 === 'object' && d.m1.done);
    } catch { return false; }
  }
  function isUnlocked(id) {
    if (!byId(id)) return false;
    return id === DEFAULT_AIRFRAME || unlockAll || firstMissionDone();
  }
  function selectedId() {
    const id = validAirframe(settings().airframe);
    return isUnlocked(id) ? id : DEFAULT_AIRFRAME;
  }
  function select(id) {
    if (!byId(id) || !isUnlocked(id)) return false;
    settings().airframe = id;
    if (opts.save) opts.save(id);
    else game.events?.emit?.('ui:setting', { key: 'airframe', value: id });   // main.js persists settings
    return true;
  }

  function reset() {
    if (saved) {
      for (const path in saved) {
        const [s, k] = path.split('.'), sec = tuning[s];
        // a value someone edited live during the mission (dev tuning panel) is left as they set it
        if (sec && sec[k] === appliedVal[path]) sec[k] = saved[path];
      }
    }
    saved = null; appliedVal = null; h.active = null;
  }
  function apply() {
    reset();
    const af = byId(selectedId());
    saved = {}; appliedVal = {};
    for (const path in af.mods) {
      const [s, k] = path.split('.'), sec = tuning[s];
      if (!sec || typeof sec[k] !== 'number') continue;
      saved[path] = sec[k];
      sec[k] = sec[k] * af.mods[path];
      appliedVal[path] = sec[k];
    }
    h.active = af.id;
    return af;
  }

  const h = {
    active: null,
    unlockAll,
    unlockRule: 'Complete mission 01 (First Light) to unlock.',
    get selected() { return selectedId(); },
    current: () => byId(selectedId()),
    get: id => byId(id),
    list: () => AIRFRAMES.map(a => ({ id: a.id, name: a.name, role: a.role, description: a.description, bestFor: a.bestFor, look: { ...a.look },
      unlocked: isUnlocked(a.id), selected: a.id === selectedId() })),
    isUnlocked, select, stats: airframeStats, compare: compareAirframes, apply, reset,
  };
  return h;
}
