// Mission director: runs the scripted campaign missions (missions.js) and the endless Long Watch mode.
//
// Missions are data plus small script hooks. The director owns everything the scripts share:
//   - phases (a prelaunch phase is prepended to every mission: nothing hostile until takeoff + grace)
//   - spawn groups (type, count, sector / axis / explicit position / route, timing, skill, target, tag)
//     with an adaptive pressure model (mission.intensity, mission.adapt) that scales counts and timing
//   - triggers (time, kills, cleared, events, objectives, actor progress, gates, player position)
//   - objectives (primary / bonus, progress and counts, points), markers, a countdown timer, radio lines
//   - dynamic events on a per-run seed (gust fronts, jamming, power cuts, lightning, reinforcements)
//   - win / fail (scripted, sites below their limit, airframes gone) and the result with a medal
// Interface: docs/CAMPAIGN.md ("Missions and systems"). Script API: the `M` object below.
import * as THREE from 'three';
import { missionById, ENDLESS, CONTROL, PILOT, RATING, MISSIONS } from './missions.js';
import './pack2.js';            // registers mission pack 2 (m9..m14)
import './coast.js';            // registers the Coast pack (k1..k6, map 'coast')
import './challenges.js';       // registers the challenge cards
import './modes.js';            // registers the race courses and the arcade modes
import { mulberry32, clamp, clamp01, damp } from '../core/math.js';
import { LAYOUT } from '../world/layout.js';
import { heightAt } from '../world/terrain.js';
import { safeSpawn } from './spawn.js';
import { medalFor, betterMedal as betterOf } from '../systems/score.js';
import { getRoute, landmark, makePath, roadY, underBridge, clearRoute, routeHits, gateLineHits } from './routes.js';

const SECTOR_BEARING = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
/** Each site's proper name, from the layout (so "Hollin Farm was destroyed.", never "The farms was"). */
export const SITE_NAMES = { village: 'Brindle Hollow', plant: 'Kessler Power Station', relay: 'Relay Hill', farms: 'Hollin Farm', bridge: 'Brindle Bridge',
  ...Object.fromEntries(Object.values(LAYOUT.sites || {}).filter(x => x?.id && x.name).map(x => [x.id, x.name])), convoy: 'The convoy' };
export const DEFAULT_FAIL = { village: 0.35, plant: 0.35, relay: 0.3, bridge: 0.4 };
const COMMS_GAP = 2.6;          // s between radio lines
const COMMS_KEEP = 6;           // lines kept in mission.comms
const POINTS = { primary: 500, bonus: 800 };
const PAD_TIMEOUT = 75;         // s on the pad before the mission starts without the pilot
const ESCALATE_AFTER = 120;     // s in a player-driven phase before a stalled fight starts to escalate
const ESCALATE_EVERY = 45;      // s between escalation checks (each needs no progress since the last)
const LIMIT_CLOCK = 90;         // s before a hard limit that its clock shows and is called
const STRAGGLE_AFTER = 20;      // s with only 1-2 enemies left before they are called LAST
const STRAGGLE_LEAVE = 25;      // s after that before the LAST ones turn for home
/** Types that never straggle out: their leaving is a mission rule (leaks, runners) or they are the point. */
const STAY = new Set(['courier', 'heavy', 'carrier', 'carrierPod', 'jammer', 'bomber', 'longbow']);
/** Failure tips by what actually happened: how airframes were lost, what hurt a site most. */
const CAUSE_TIPS = {
  terrain: 'Most airframes went into the ground: keep 20 m of height when you turn, and pull out of dives earlier.',
  water: 'You went into the water: over the lake, start your pull-out higher than feels necessary.',
  building: 'Buildings cost you airframes: climb over the rooftops before chasing anything into the village.',
  obstacle: 'Masts, wires and trees cost you airframes: chase over them, not between them.',
  hunter: 'Hunters took your airframes: when a lock is called you have five seconds to break hard or dive for cover.',
  lightning: 'Lightning cost you: stay low between strikes, then climb for your dive when the call has passed.',
  signal: 'You lost the link: stay near a repeater when you go low into the gorge or the trench.',
  battery: 'Batteries ran flat in the air: land on a pad to recharge before the meter goes red.',
  kamikaze: 'Dive drones took you out: meet them head-on at speed, never let one sit on your tail.',
};
const SITE_TIPS = {
  bomber: 'Bombers did most of the damage to {site}: take them before their run, while they are still high and slow.',
  kamikaze: 'Dive drones did most of the damage to {site}: meet them on the way in, they cannot turn once committed.',
  delta: 'Deltas did most of the damage to {site}: ram the middle of the formation and its warhead takes the others.',
  screamer: 'Jets did most of the damage to {site}: get out in front of them early, you cannot run one down from behind.',
  lance: 'Lances did most of the damage to {site}: they circle before they drop, so climb and take them from above.',
  arrow: 'Glide bombs did most of the damage to {site}: go out and down the longbow that sends them.',
  swarmlet: 'Swarmlets wore down {site}: one sweep through a pack takes several, then go back to the main threat.',
  scout: 'Scouts did most of the damage to {site}: they are the easiest kill, take them on their way in.',
  heavy: 'Heavies reached {site}: stop them over open ground, diving on them from behind and above.',
  carrier: 'The carrier\'s bombardment flattened {site}: strip its pods early so it never parks over a site.',
  overheat: '{site} overheated while dark: get the power back on faster, the restart is a landing on the marked pad.',
};
const ELITE_POINTS = 400;       // rating points per elite downed (outside the medal maximum: never needed)
const ASSIST = { count: 0.75, damage: 0.75, text: 'Reduced threat: fewer enemies and sites take less damage. Medal capped at silver.' };
/** Plain debrief lines for the failure reasons the director knows about (missions may pass their own). */
const REASON_TEXT = {
  airframes: 'No airframes left.',
  time: 'Out of time: the job was not done.',
  relay: 'The relay mast was destroyed.',
  objective: 'A primary objective was not completed.',
};
/** One concrete sentence per failure reason (missions add their own in def.tips). */
const TIPS = {
  airframes: 'Fly higher between fights and pit on a pad when the hull drops below half: a crash costs more than a pit stop.',
  time: 'Watch the clock on the HUD in the last 90 seconds and go straight for the marked objective.',
  relay: 'Stay within a few hundred metres of Relay Hill and take the dive drones before they start their dive.',
  objective: 'Check the objective list before the end: every primary has to be finished.',
  site: 'Stay close to the site that is being hit and take the dive drones first: they do the most damage.',
};
/** What raises each rating part (for the debrief's "next medal" list). */
const PART_TIPS = {
  Objectives: 'Finish every primary objective.',
  'Bonus objectives': 'Go for the bonus objectives listed in the briefing.',
  Sites: 'Keep the sites healthier: meet raids further out.',
  Time: 'Finish faster: fly straight to the next objective and boost on long legs.',
  Airframes: 'Lose fewer airframes: pit on a pad when the hull is low.',
  Skill: 'Fly with style: fast rams, low passes and flying under the bridge all add skill points.',
};


const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();

/** Distance from point p to segment a-b. */
function segDist(p, a, b) {
  _c.subVectors(b, a);
  const l2 = _c.lengthSq();
  const t = l2 > 1e-9 ? clamp(_a.subVectors(p, a).dot(_c) / l2, 0, 1) : 0;
  return _b.copy(a).addScaledVector(_c, t).distanceTo(p);
}

function urlSeed() {
  try { if (typeof location !== 'undefined') { const s = new URLSearchParams(location.search).get('seed'); if (s) return Number(s) >>> 0; } } catch { /* no url */ }
  return null;
}

export function createMissionDirector(game) {
  const E = game.events;
  const mission = {
    def: null, state: 'idle', phase: null, objectives: [], markers: [], timer: null, comms: [], intensity: 0, time: 0, result: null,
    // beyond the contract (HUD / audio / debug can read these)
    seed: 0, attempt: 0, plan: null, adapt: 0, flightTime: 0, losses: 0, airframes: Infinity,
    sites: [],            // [{ id, name, integrity, failAt }] the sites that matter in this mission
    routes: [],           // [{ name, points, spec, hits }] routes handed to enemies / actors (cleared of obstacles)
    events: [],           // dynamic events fired so far [{ id, t }]
    active: {},           // dynamic events currently running { gustfront: secondsLeft, powercut: ..., jamming: ... }
    nextSeed: null,
    start, update, reset, skipPhase,
    /** The run's rings: [{ id, pos, radius, yaw, index, ordered, passed }] (tests, debug views). */
    get gates() { return R ? R.gates : []; },
  };
  let R = null;           // per-run state

  // ------------------------------------------------------------------ script API
  const M = {
    get game() { return game; }, get world() { return game.world; }, get player() { return game.player; },
    get def() { return R?.def; }, get vars() { return R?.vars; }, get plan() { return R?.plan; },
    get time() { return mission.time; }, get flightTime() { return mission.flightTime; },
    get phaseTime() { return R ? mission.time - R.phaseStart : 0; },
    get adapt() { return mission.adapt; }, get losses() { return mission.losses; },
    /** Reduced-threat retry: missions ease the rule that actually loses them (leaks, speeds, bombardment). */
    get assist() { return !!R?.assist; },
    /** The mission's markers, clock, sites and running events (safe when the game has no mission slot). */
    get markers() { return mission.markers; }, get clock() { return mission.timer; }, get sites() { return mission.sites; }, get active() { return mission.active; },
    rng: () => R.rng(),
    range: (a, b) => a + (b - a) * R.rng(),
    int: (a, b) => a + Math.floor(R.rng() * (b - a + 1)),
    pick: arr => arr[Math.floor(R.rng() * arr.length) % arr.length],
    shuffle(arr) { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(R.rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; },
    /** Seeded choice recorded in mission.plan (so runs can be compared). */
    choose(key, options) { const c = M.pick(options); R.plan[key] = c; return c; },
    /** Compass axis picked once per run from candidates (recorded in plan.axes). */
    axis(name, candidates) {
      if (R.plan.axes[name] == null) R.plan.axes[name] = M.pick(candidates || Object.keys(SECTOR_BEARING));
      return R.plan.axes[name];
    },
    say(text, kind = 'info', from = CONTROL) { if (R && text) queueComms(from, text, kind); },
    /** Say it now, ahead of anything queued (time-critical calls only). */
    sayNow(text, kind = 'warn', from = CONTROL) { if (R && text) priorityComms(from, text, kind); },
    spawn: g => schedule(g),
    spawnNow(type, pos, opts = {}) { return spawnOne({ type, ...opts }, pos); },
    alive: tag => countAlive(tag),
    pending: tag => R.pending.reduce((n, p) => n + (tag == null || p.g.tag === tag ? 1 : 0), 0),
    killed: tag => (tag == null ? R.kills : R.tags[tag]?.killed || 0),
    spawned: tag => R.tags[tag]?.spawned || 0,
    escaped: tag => R.tags[tag]?.escaped || 0,
    tagged(tag) { return R.tracked.filter(e => e.alive && e.tag === tag); },
    cleared(tag) {
      if (M.pending(tag) > 0) return false;
      if (tag == null) return (game.enemies ? (game.enemies.aliveCount ?? game.enemies.list?.length ?? 0) - countAlive('elite') : countAlive()) <= 0;
      return countAlive(tag) === 0;
    },
    despawn(tag) { for (const e of R.tracked) if (e.alive && (tag == null || e.tag === tag)) game.enemies?.kill?.(e, 'despawn'); R.pending = R.pending.filter(p => tag != null && p.g.tag !== tag); },
    objective: id => R.objMap[id] || null,
    activate(id) { setObj(id, 'active'); },
    progress(id, n, total) {
      const o = R.objMap[id]; if (!o) return;
      const p = total > 0 ? clamp01(n / total) : clamp01(n);
      const count = total > 0 ? `${Math.min(n, total)}/${total}` : null;
      if (o.state === 'hidden') o.state = 'active';
      if (o.count !== count || Math.abs((o.shown ?? -1) - p) >= 0.01 || (p >= 1 && o.shown !== p)) { o.shown = p; o.count = count; o.progress = p; E.emit('mission:objective', { objective: o }); }
      else o.progress = p;                       // fine-grained progress is kept, the event fires per 1 percent
      if (total > 0 && n >= total) setObj(id, 'done');
    },
    done(id) { setObj(id, 'done'); },
    failObjective(id) { setObj(id, 'failed'); },
    isDone: id => R.objMap[id]?.state === 'done',
    isOpen: id => { const s = R.objMap[id]?.state; return s === 'active' || s === 'hidden'; },
    marker(id, kind, pos, label, o = {}) {
      M.unmark(id);
      const m = { id, kind, pos: new THREE.Vector3().copy(pos), label: label || '', radius: o.radius, follow: o.follow || null, offsetY: o.offsetY || 0, keep: !!o.keep };
      mission.markers.push(m);
      return m;
    },
    unmark(id) { const i = mission.markers.findIndex(m => m.id === id); if (i >= 0) mission.markers.splice(i, 1); },
    timer(label, seconds, o = {}) { R.timer = { onExpire: o.onExpire || null, warnAt: o.warn ?? 30 }; mission.timer = { label, seconds, warn: seconds <= (o.warn ?? 30) }; },
    clearTimer() { R.timer = null; mission.timer = null; },
    /** A clock line the mission writes itself (a race clock, a score): shown where the mission timer goes, never counts down. */
    stopwatch(text) { if (!R) return; R.timer = null; if (mission.timer && mission.timer.watch) mission.timer.text = text; else mission.timer = { label: '', seconds: 0, text, warn: false, watch: true }; },
    /** A three.js object that lives for this run only (a race ghost): added to the scene, removed when the run is reset. */
    own(obj) { if (!R || !obj) return null; if (game.scene) game.scene.add(obj); R.owned.push(obj); return obj; },
    event(id, payload = {}) { mission.events.push({ id, t: +mission.time.toFixed(1) }); E.emit('mission:event', { id, ...payload }); },
    win: reason => finish(true, reason || 'complete'),
    fail: (reason, text) => finish(false, reason || 'failed', text),
    next: () => advance(),
    goto(id) { const i = R.phases.findIndex(p => p.id === id); if (i >= 0) enterPhase(i); },
    pad(id) { return (game.world?.allPads || game.world?.pads || []).find(p => p.id === id) || null; },
    site: id => game.systems?.defense?.sites?.[id] || null,
    integrity: id => (game.systems?.defense ? game.systems.defense.integrity(id) : 1),
    targets: site => (game.world?.targets || []).filter(t => t.site === site),
    near(pos, r) { const p = game.player; return !!p && p.alive !== false && p.pos.distanceTo(pos) <= r; },
    route: name => getRoute(game.world, name),
    landmark: name => landmark(game.world, name),
    /** The world's landmark record (masts, piers, list...) or null when the world does not publish it. */
    landmarkData: name => game.world?.landmarks?.[name] || null,
    path: points => makePath(points),
    /**
     * Route for an enemy or actor, nudged clear of the world's hard obstacles and recorded in mission.routes
     * (for tests and debug views). spec: { name, radius, alt: 'given'|'surface'|'road', height, skip[], maxShift }.
     */
    safeRoute(points, spec = {}) {
      const pts = clearRoute(game.world, points, spec);
      mission.routes.push({ name: spec.name || `route${mission.routes.length}`, points: pts, spec, hits: routeHits(game.world, pts, spec).length });
      return pts;
    },
    gate: (id, pos, o = {}) => addGate(id, pos, o),
    actor: (kind, o = {}) => addActor(kind, o),
    follow: (actor, path, o = {}) => addMover(actor, path, o),
    addTarget(t) { if (game.systems?.defense?.addTarget) game.systems.defense.addTarget(t); else if (game.world?.targets && !game.world.targets.includes(t)) game.world.targets.push(t); R.addedTargets.push(t); return t; },
    condition(id, seconds = 8) { game.world?.setConditions?.(id, seconds); },
    /** Gust front: stronger wind and gusts for `seconds`. */
    gust(seconds = 14, strength = 1.6) { R.gust = { left: seconds, strength }; mission.active.gustfront = seconds; M.event('gustfront', { seconds, strength }); },
    lightning(pos, o = {}) {
      game.world?.sky?.flash?.(o.flash ?? 1);
      const p = pos ? _a.copy(pos) : null;
      M.event('lightning-strike', { pos: p ? p.clone() : null, damage: o.damage || 0 });
      if (p && o.damage > 0) game.systems?.defense?.damageArea?.(p, o.radius || 18, o.damage, 'lightning');
    },
    /** Timed state for HUD / fx (e.g. powercut, jamming): mission.active[id] counts down. */
    setActive(id, seconds) { if (seconds > 0) mission.active[id] = seconds; else delete mission.active[id]; },
    reinforce(group, text) { schedule(group); M.event('reinforcements', { type: group.type, count: group.count }); if (text) M.say(text, 'warn'); },
    onPad: id => onPad(id),
    /** Drive an enemy kinematically along a path (Vector3[] or makePath) at speed; dispatches 'arrive'. */
    drive(e, path, speed, o = {}) { if (!e) return null; const d = { e, path: path.sample ? path : makePath(path), s: o.start || 0, speed, paused: false }; R.driven.push(d); return d; },
    driveOf: e => R.driven.find(d => d.e === e) || null,
    get scramble() { return R?.scramble || null; },
    get gates() { return R?.gates || []; },
    /** Hard obstacles, target buildings and terrain on a gate's fly-through line (empty = clear). */
    gateHits: (pos, yaw, reach = 60) => gateLineHits(game.world, pos, yaw, reach),
    /** Run fn(M) after `seconds` of mission time (cancelled when the mission ends). */
    after(seconds, fn) { R.later.push({ t: mission.time + seconds, fn }); },
    get escalation() { return R?.escN || 0; },
    signalSource(pos, range, name) { return game.systems?.signal?.addSource?.(pos, range, { name }) || null; },
  };

  mission.script = M;       // the script API, for tests and the debug console

  // ------------------------------------------------------------------ comms
  function queueComms(from, text, kind) {
    R.queue.push({ from, text, kind, pre: mission.state === 'prelaunch' });
    if (R.queue.length > 5) { const i = R.queue.findIndex(q => q.kind === 'info'); R.queue.splice(i >= 0 ? i : 0, 1); }
  }
  /** A priority line: skips the queue and the gap (lightning calls must land on time). */
  function priorityComms(from, text, kind) {
    R.lastComms = mission.time;
    mission.comms.push({ from, text, kind, t: mission.time, priority: true });
    if (mission.comms.length > COMMS_KEEP) mission.comms.shift();
    E.emit('mission:comms', { from, text, kind, priority: true });
  }
  function flushComms() {
    if (!R.queue.length || mission.time - R.lastComms < COMMS_GAP) return;
    const q = R.queue.shift();
    R.lastComms = mission.time;
    mission.comms.push({ from: q.from, text: q.text, kind: q.kind, t: mission.time });
    if (mission.comms.length > COMMS_KEEP) mission.comms.shift();
    E.emit('mission:comms', { from: q.from, text: q.text, kind: q.kind });
  }

  // ------------------------------------------------------------------ objectives
  function setObj(id, state) {
    const o = R?.objMap[id];
    if (!o || o.state === state) return;
    if (o.state === 'done' || o.state === 'failed') return;      // final
    o.state = state;
    if (state === 'done') {
      o.progress = 1;
      if (o.total) o.count = `${o.total}/${o.total}`;
      const pts = o.points ?? POINTS[o.kind] ?? 500;
      R.objectivePoints += pts;
      award(pts, o.kind === 'bonus' ? 'BONUS' : 'OBJECTIVE');
    }
    E.emit('mission:objective', { objective: o });
    dispatch('objective', o);
  }
  function award(points, label) {
    const sc = game.systems?.score;
    if (sc?.award) { sc.award(points, label, null); if (sc.stats && label !== 'TIME' && label !== 'SITES') sc.stats.objectivePoints = (sc.stats.objectivePoints || 0) + points; }
    else R.localScore += points;
  }
  function score() { return game.systems?.score ? game.systems.score.score : R.localScore; }

  // ------------------------------------------------------------------ spawning
  function bearingFor(sector) {
    if (typeof sector === 'number') return (sector + (R.rng() - 0.5) * 30) * Math.PI / 180;
    if (sector && R.plan.axes[sector] != null) sector = R.plan.axes[sector];
    const b = SECTOR_BEARING[sector];
    if (b === undefined) return R.rng() * Math.PI * 2;
    return (b + (R.rng() - 0.5) * 36) * Math.PI / 180;
  }
  /** Spawn budget scale from the pressure model, 0.6x to 1.4x (or the mission's own adaptive bounds); frozen in the final phase. */
  function countScale() {
    if (finalPhase()) return 1;
    const a = mission.adapt, d = R.def.adaptive || {};
    return a >= 0 ? 1 + (Math.min(1.4, d.max ?? 1.4) - 1) * a : 1 - (1 - Math.max(0.6, d.min ?? 0.6)) * -a;
  }
  function finalPhase() { return R.phaseIndex >= R.phases.length - 1; }

  function schedule(g) {
    if (!R) return null;
    const fixed = g.fixed || !!g.route || g.count === 1;
    const k = fixed ? 1 : countScale();
    // adaptation also adds or removes whole groups (never in the final phase, never fixed / scripted ones)
    if (!fixed && !g.__copy && !finalPhase() && R.def.adaptive?.groups !== false) {
      const a = mission.adapt, r = R.rng();
      if (a > 0.3 && r < (a - 0.3) * 0.9) schedule({ ...g, __copy: true, count: Math.max(1, Math.round((g.count ?? 1) * 0.6)), delay: (g.delay || 0) + 10 });
      else if (a < -0.3 && (g.count ?? 1) <= 3 && !g.keep && r < (-a - 0.3) * 0.9) return { tag: g.tag, count: 0, dropped: true };
    }
    let count = Math.max(1, Math.round((g.count ?? 1) * k));
    // a reduced-threat retry thins every group of two or more; after a breather the next group is thinner
    if (R.assist && count > 1) count = Math.max(1, Math.round(count * ASSIST.count));
    if (R.thin && !fixed && count > 1) { count = Math.max(1, Math.round(count * 0.6)); R.thin = false; logAdapt('thin', { tag: g.tag, count }); }
    const tScale = fixed ? 1 : 1 / k;
    const bearing = bearingFor(g.sector);
    const t0 = mission.time + (g.delay || 0) * tScale;
    for (let i = 0; i < count; i++) {
      const a = R.rng() * Math.PI * 2, r = Math.sqrt(R.rng()) * (g.spread ?? (count > 1 ? 40 : 0));
      R.pending.push({ t: t0 + i * (g.interval || 0) * tScale, g, bearing, ox: Math.cos(a) * r, oz: Math.sin(a) * r, alt: R.rng(), i });
    }
    R.pending.sort((x, y) => x.t - y.t);
    if (g.tag) { const s = tagStats(g.tag); s.planned += count; }
    return { tag: g.tag, count };
  }
  function tagStats(tag) { return R.tags[tag] || (R.tags[tag] = { planned: 0, spawned: 0, killed: 0, escaped: 0, impacts: 0 }); }

  function resolveTarget(t) {
    if (!t) return null;
    if (typeof t === 'function') return t(M) || null;
    if (typeof t === 'object') return t;
    const list = (game.world?.targets || []).filter(x => x.site === t && x.alive);
    return list.length ? list[Math.floor(R.rng() * list.length) % list.length] : null;
  }

  function spawnOne(g, pos, p) {
    let at = pos;
    if (!at) {
      if (g.pos) {
        const base = typeof g.pos === 'function' ? g.pos(M) : g.pos;
        at = _a.set(base.x + (p?.ox || 0), base.y, base.z + (p?.oz || 0));
      } else if (g.route && g.route.length) {
        at = _a.copy(g.route[0]);
      } else {
        const Rr = g.radius ?? LAYOUT.spawnRadius, b = p ? p.bearing : bearingFor(g.sector);
        const x = Math.sin(b) * Rr + (p?.ox || 0), z = -Math.cos(b) * Rr + (p?.oz || 0);
        const [a0, a1] = g.alt || LAYOUT.spawnAltitude;
        at = _a.set(x, heightAt(x, z) + a0 + (p ? p.alt : 0.5) * (a1 - a0), z);
      }
    }
    const target = resolveTarget(g.target);
    const opts = { tag: g.tag, squad: g.squad, skill: clamp01((g.skill ?? R.def.skill ?? 0.3) + 0.12 * Math.max(0, mission.adapt)) };
    if (target) opts.target = target;
    if (typeof g.target === 'string') opts.site = g.target;
    if (g.route) opts.route = g.route;
    if (g.anchor) opts.anchor = g.anchor;
    const e = safeSpawn(game, g.type, at, opts);
    if (!e) return null;
    e.tag = g.tag ?? e.tag ?? null;
    e.__run = R.id;
    R.tracked.push(e);
    R.spawnEMA += 1;
    mission.spawnedTotal++;
    if (g.tag) tagStats(g.tag).spawned++;
    if (g.onSpawn) g.onSpawn(M, e);
    if (g.mark) M.marker(`e${e.id ?? R.tracked.length}`, 'threat', e.pos, typeof g.mark === 'string' ? g.mark : (e.def?.label || g.type).toUpperCase(), { follow: e });
    return e;
  }
  function spawnDue() {
    while (R.pending.length && R.pending[0].t <= mission.time) {
      const p = R.pending.shift();
      spawnOne(p.g, null, p);
    }
  }
  function countAlive(tag) {
    let n = 0;
    for (let i = 0; i < R.tracked.length; i++) { const e = R.tracked[i]; if (e.alive && (tag == null || e.tag === tag)) n++; }
    return n;
  }
  function compactTracked() { if (R.tracked.length > 40) R.tracked = R.tracked.filter(e => e.alive); }

  // ------------------------------------------------------------------ gates, actors, movers
  function addGate(id, pos, o) {
    const g = { id, pos: new THREE.Vector3().copy(pos), radius: o.radius || 12, yaw: o.yaw || 0, label: o.label || 'GATE', passed: false, actor: null,
      index: o.index ?? R.gates.length, ordered: !!o.ordered, ring: o.ring !== false };
    if (g.ring) { try { g.actor = game.world?.actors?.spawn?.('gate', { pos: g.pos, yaw: g.yaw, radius: g.radius, label: g.label }) || null; } catch { g.actor = null; } }
    if (g.actor) R.actors.push(g.actor);
    // a course shows only its next ring as a marker (the HUD and the autopilot steer to the nearest gate
    // marker); the later rings are visible in the world
    const first = !(g.ordered && R.gates.some(x => x.ordered && !x.passed));
    if (g.ordered) g.actor?.setState?.(first ? 'next' : 'open');
    if (first && o.marker !== false) M.marker(id, 'gate', g.pos, g.label, { radius: g.radius });     // marker: false = an optional ring (no HUD marker, no autopilot pull)
    R.gates.push(g);
    return g;
  }
  function checkGates() {
    const p = game.player;
    if (!p || !p.alive || !R.gates.length) return;
    const prev = p.prevPos || p.pos;
    for (let i = 0; i < R.gates.length; i++) {
      const g = R.gates[i];
      if (g.passed) continue;
      if (g.ordered && nextOrdered() !== g) continue;      // a course: only the next ring counts
      if (segDist(g.pos, prev, p.pos) <= g.radius) {
        g.passed = true;
        M.unmark(g.id);
        g.actor?.setState?.('passed');
        if (g.ordered) { const n = nextOrdered(); if (n) { n.actor?.setState?.('next'); M.marker(n.id, 'gate', n.pos, n.label, { radius: n.radius }); } }
        E.emit('mission:event', { id: 'gate', gate: g.id, index: g.index });
        dispatch('gate', g);
      }
    }
  }

  function nextOrdered() { for (const g of R.gates) if (g.ordered && !g.passed) return g; return null; }
  function addActor(kind, o) {
    const pos = o.pos ? _b.copy(o.pos) : _b.set(0, 0, 0);
    let a = null;
    try { a = game.world?.actors?.spawn?.(kind, { pos, yaw: o.yaw || 0, hp: o.hp, name: o.name, site: o.site, label: o.label }) || null; } catch { a = null; }
    if (!a) {
      a = { id: `${kind}-${R.id}-${R.actors.length}`, kind, virtual: true, mesh: null, pos: new THREE.Vector3().copy(pos), vel: new THREE.Vector3(), yaw: o.yaw || 0, stopped: false, progress: 0, dims: {} };
    } else R.actors.push(a);
    a.site = o.site ?? a.site ?? kind;
    a.name = o.name || a.name || kind;
    a.radius = a.radius || o.radius || 4;
    a.height = a.height || o.height || 3.5;
    if (o.hp != null) { a.hp = o.hp; a.maxHp = o.hp; }
    if (a.maxHp == null) { a.maxHp = 100; a.hp = 100; }
    a.alive = a.alive ?? true;
    a.weight = o.weight ?? a.weight ?? 1.5;
    a.mobile = true;
    if (!a.vel) a.vel = new THREE.Vector3();
    if (!a.dims) a.dims = {};
    if (o.defended) M.addTarget(a);
    if (a.virtual) R.virtual.push(a);
    return a;
  }
  function addMover(actor, path, o) {
    const m = { actor, path: path.length != null && path.sample ? path : makePath(path), s: o.start || 0, speed: o.speed ?? 8, cur: 0, accel: o.accel || 2,
      stopped: false, arrived: false, ground: o.ground !== false, offset: o.offset || 0, id: o.id || actor.id };
    R.movers.push(m);
    return m;
  }
  function stepMovers(dt) {
    for (let i = 0; i < R.movers.length; i++) {
      const m = R.movers[i], a = m.actor;
      if (m.arrived) continue;
      if (a.alive === false) { a.vel?.set(0, 0, 0); continue; }
      const want = m.stopped ? 0 : m.speed;
      m.cur += clamp(want - m.cur, -m.accel * 2 * dt, m.accel * dt);
      m.s = Math.min(m.path.length, m.s + m.cur * dt);
      const px = a.pos.x, pz = a.pos.z;
      m.path.sample(Math.max(0, m.s), a.pos);
      if (m.ground) a.pos.y = (game.world?.plan?.roadY || roadY)(a.pos.x, a.pos.z);
      a.yaw = m.path.heading(Math.max(0, m.s));
      if (dt > 0) a.vel.set((a.pos.x - px) / dt, 0, (a.pos.z - pz) / dt);
      a.stopped = m.cur < 0.2;
      a.progress = m.path.length > 0 ? m.s / m.path.length : 1;
      if (m.s >= m.path.length - 0.01) { m.arrived = true; a.vel.set(0, 0, 0); a.onArrive?.(a); dispatch('arrive', a); }
    }
  }

  // ------------------------------------------------------------------ phases
  function buildPhases(def) {
    const pre = {
      id: 'prelaunch', name: 'Pre-flight',
      enter(M) { def.prelaunch?.(M); },
      done: () => (R.takeoffAt != null && mission.time - R.takeoffAt >= (def.grace ?? 6)) || padTimeout(def),
    };
    return [pre, ...(def.phases || [])];
  }
  /** A pilot who never lifts off: after PAD_TIMEOUT s the mission starts anyway (sites are attacked, clocks run). */
  function padTimeout(def) {
    if (R.takeoffAt != null || def.padTimeout === 0 || mission.time < (def.padTimeout ?? PAD_TIMEOUT)) return false;
    R.forced = true; R.takeoffAt = mission.time; mission.state = 'active';
    queueComms(CONTROL, 'They are not waiting for you, Needle. Get airborne!', 'bad');
    startHot();
    if (def === ENDLESS) { const w = game.systems?.waves; if (w && w.state === 'idle') w.start(); }
    dispatch('takeoff', { forced: true });
    return true;
  }
  function enterPhase(i) {
    const prev = R.phases[R.phaseIndex];
    if (prev && R.phaseIndex !== i) prev.exit?.(M);
    R.phaseIndex = i;
    R.phaseStart = mission.time;
    R.phaseEvents = {};
    R.escN = 0; R.lastEsc = mission.time; R.escMark = progressMark(); R.fewFor = 0; R.lastCalled = false;
    const ph = R.phases[i];
    mission.phase = { id: ph.id, name: ph.name || ph.id, index: i, count: R.phases.length };
    if (ph.comms) for (const c of ph.comms) R.timed.push({ t: mission.time + (c.at || 0), text: c.text, kind: c.kind || 'info', phase: i });
    if (ph.spawns) for (const g of ph.spawns) schedule({ ...g, delay: (g.at ?? g.delay ?? 0) });
    E.emit('mission:phase', { phase: mission.phase });
    ph.enter?.(M);
  }
  function advance() {
    if (!R || R.ended) return;
    if (R.phaseIndex + 1 >= R.phases.length) {
      try { R.phases[R.phaseIndex]?.exit?.(M); } catch (err) { console.error('[mission] exit', err); }
      if (!R.ended) finish(true, 'complete');
      return;
    }
    enterPhase(R.phaseIndex + 1);
  }
  function trigger(t) {
    if (!t) return false;
    if (typeof t === 'function') return !!t(M);
    if (t.any) return t.any.some(trigger);
    if (t.all) return t.all.every(trigger);
    if (t.time != null && M.phaseTime < t.time) return false;
    if (t.kills != null && M.killed(t.tag) < t.kills) return false;
    if (t.cleared && !M.cleared(t.tag)) return false;
    if (t.event && !R.phaseEvents[t.event]) return false;
    if (t.objective && !M.isDone(t.objective)) return false;
    if (t.flight != null && mission.flightTime < t.flight) return false;
    return true;
  }

  // ------------------------------------------------------------------ events
  const LISTEN = ['player:armed', 'player:takeoff', 'player:launch', 'player:landed', 'player:destroyed', 'player:out', 'player:recharge',
    'enemy:killed', 'enemy:escaped', 'enemy:lockon', 'target:damaged', 'target:destroyed', 'skill:bonus', 'ram', 'ram:deflect', 'warhead:chain',
    'signal:lost', 'signal:jammed', 'wave:start', 'wave:clear', 'wave:milestone', 'boss:exposed', 'battery:low', 'site:critical'];
  for (const name of LISTEN) E.on(name, p => onEvent(name, p));
  // children of a mission enemy belong to the mission: split swarmlets carry their splitter's tag (so a raid
  // is not "cleared" with its swarmlets still inbound); carrier launches are tracked as 'launched'
  E.on('enemy:split', p => { const par = p?.enemy; if (R && !R.ended && par && par.__run === R.id) for (const c of p.children || []) adopt(c, par.tag); });
  E.on('enemy:spawn', p => { const e = p?.enemy; if (R && !R.ended && e && e.__run == null && e.parent && e.parent.__run === R.id && !e.def?.attached) adopt(e, 'launched'); });
  function adopt(c, tag) {
    if (!c || c.__run === R.id) return;
    c.__run = R.id; c.tag = tag ?? null;
    R.tracked.push(c);
    if (c.tag) tagStats(c.tag).spawned++;
  }
  /** Adaptation log (mission.adaptLog): elite groups, breathers, thinned groups. */
  function logAdapt(kind, o = {}) { mission.adaptLog.push({ kind, t: +mission.flightTime.toFixed(1), ...o }); }

  function dispatch(name, payload) {
    if (!R || R.ended) return;
    const ph = R.phases[R.phaseIndex];
    R.phaseEvents[name] = (R.phaseEvents[name] || 0) + 1;
    try { R.def.on?.[name]?.(M, payload); ph?.on?.[name]?.(M, payload); } catch (err) { console.error(`[mission] ${name} handler`, err); }
  }

  function onEvent(name, p) {
    if (!R || R.ended || mission.state === 'idle') return;
    if (name === 'target:damaged' && p?.target?.site) {
      // what hurt each site most (for the failure tip): enemy type, or the named source
      const k = p.source?.type || (typeof p.source === 'string' ? p.source : 'enemy');
      const by = R.siteBy[p.target.site] || (R.siteBy[p.target.site] = {});
      by[k] = (by[k] || 0) + (p.amount || 0);
    }
    switch (name) {
      case 'player:armed':
        if (R.armedAt == null) { R.armedAt = mission.time; startHot(); }
        break;
      case 'player:takeoff': case 'player:launch':
        if (R.armedAt == null) { R.armedAt = mission.time; startHot(); }
        if (R.takeoffAt == null) {
          R.takeoffAt = mission.time;
          // pre-flight chatter ("arm when ready") is stale once she is up
          R.timed = R.timed.filter(c => c.phase !== 0);
          R.queue = R.queue.filter(q => !(q.pre && q.kind === 'info'));
          if (mission.state === 'prelaunch') mission.state = 'active';
          if (R.def === ENDLESS) { const w = game.systems?.waves; if (w && w.state === 'idle') w.start(); if (R.phases.length > 1) enterPhase(1); }
          dispatch('takeoff', p);
        }
        if (name === 'player:launch' && R.sawTakeoffEvent) return;     // legacy echo of a takeoff
        if (name === 'player:takeoff') R.sawTakeoffEvent = true;
        break;
      case 'player:landed':
        if (mission.time - R.lastLanded < 3) return;
        R.lastLanded = mission.time; R.sawLanded = true;
        break;
      case 'player:destroyed':
        mission.losses++; R.lossEMA += 1;
        R.deathBy[p?.cause || 'crash'] = (R.deathBy[p?.cause || 'crash'] || 0) + 1;
        mission.airframes = (R.def.airframes ?? Infinity) - mission.losses;
        dispatch(name, p);
        if (mission.losses === 2 && !R.breather && R.def !== ENDLESS && mission.airframes > 0) breather();
        if (R.def !== ENDLESS && mission.airframes <= 0) finish(false, 'airframes', 'No airframes left.');
        return;
      case 'player:out':
        dispatch(name, p);
        if (R.def !== ENDLESS) finish(false, 'airframes', 'No airframes left.');
        return;
      case 'enemy:killed': {
        const e = p?.enemy;
        if (e && e.__run === R.id) {
          const st = e.tag ? tagStats(e.tag) : null;
          if (p.cause === 'escape') { if (st) st.escaped++; }
          else if (p.cause === 'impact') { if (st) st.impacts++; }
          else { R.kills++; if (st) st.killed++; }
        }
        if (p?.byPlayer) { R.killEMA += 1; scramble(); }
        break;
      }
      case 'enemy:escaped': {
        const e = p?.enemy;
        if (e && e.__run === R.id && !e.__escaped) { e.__escaped = true; }
        break;
      }
      case 'skill:bonus':
        if (p?.kind === 'underbridge') { if (mission.time - R.lastUnder < 4) return; R.lastUnder = mission.time; dispatch('underbridge', p); }
        break;
    }
    dispatch(name, p);
  }

  /** Two airframes down: the next group is held back 20 s and comes in thinner. Announced, logged. */
  function breather() {
    R.breather = true; R.thin = true;
    const t0 = mission.time + 6;
    for (const p of R.pending) if (p.t > mission.time) p.t = Math.max(p.t, t0) + 20;
    R.pending.sort((x, y) => x.t - y.t);
    queueComms(CONTROL, 'Take a breath, Needle. Next group in 20.', 'good');
    logAdapt('breather', { losses: mission.losses });
    M.event('breather', {});
  }
  /**
   * A pilot who is winning easily (pressure model high for 20 s) gets an optional ELITE hunter, called on the
   * radio, worth rating points outside the medal maximum. It hunts the pilot, never the sites, and pulls out
   * after 90 s. At most two per mission, never in the first or the final phase.
   */
  function stepElite(dt) {
    if (R.eliteN >= 2 || finalPhase() || R.phaseIndex < 1 || mission.state !== 'active' || R.def.elite === false) return;
    // only for a pilot who is actually winning fights: high adapt alone also happens in a quiet phase
    if (mission.adapt < 0.25 || mission.losses > 1 || R.kills < 4 || R.kills / Math.max(1, mission.flightTime / 60) < 1.2) { R.eliteHot = 0; return; }
    R.eliteHot += dt;
    if (R.eliteHot < 20 || mission.flightTime - R.lastElite < 120) return;
    R.eliteN++; R.lastElite = mission.flightTime; R.eliteHot = 0;
    schedule({ type: 'hunter', count: 1, sector: null, tag: 'elite', delay: 4, alt: [80, 120], skill: 0.85, fixed: true, mark: 'ELITE' });
    queueComms(CONTROL, 'You are making this look easy. Elite hunter inbound: optional, worth a bonus.', 'warn');
    logAdapt('elite', { n: R.eliteN, adapt: +mission.adapt.toFixed(2) });
    M.event('elite', { n: R.eliteN });
    M.after(94, () => { for (const e of R.tracked) if (e.alive && e.tag === 'elite') { game.enemies?.kill?.(e, 'despawn'); queueComms(CONTROL, 'Elite pulled out.', 'info'); } });
  }
  /**
   * Dead air: in a phase the pilot has to finish, one or two enemies left for 20 s are called LAST; 25 s later
   * the ones still flying turn for home (despawned, not counted as escapes). Leak-rule types never straggle.
   */
  function stepStragglers(dt) {
    const ph = R.phases[R.phaseIndex];
    if (mission.state !== 'active' || R.phaseIndex < 1 || ph.straggle === false || R.def.straggle === false || R.pending.length || M.phaseTime < 10 || (timeBound(ph.until) && !hasCleared(ph.until)) || (mission.timer && !hasCleared(ph.until))) { R.fewFor = 0; return; }
    let n = 0, stay = 0;
    for (const e of R.tracked) {
      if (!e.alive || e.def?.attached) continue;
      if (STAY.has(e.type) || e.isBoss || e.tag === 'elite') stay++; else n++;
    }
    if (stay || n === 0 || n > 2) { R.fewFor = 0; return; }
    R.fewFor += dt;
    if (R.fewFor >= STRAGGLE_AFTER && !R.lastCalled) {
      R.lastCalled = true;
      for (const e of R.tracked) if (e.alive && !e.def?.attached && !STAY.has(e.type)) { e.__last = true; M.marker(`last${e.id ?? 0}`, 'threat', e.pos, 'LAST', { follow: e }); }
      queueComms(CONTROL, n === 1 ? 'One left, marked LAST. It will not hang about.' : 'Two left, marked LAST. They will not hang about.', 'info');
      logAdapt('last', { n });
    }
    if (R.fewFor >= STRAGGLE_AFTER + STRAGGLE_LEAVE) {
      let gone = 0;
      for (const e of R.tracked) if (e.alive && e.__last) { game.enemies?.kill?.(e, 'despawn'); gone++; }
      R.fewFor = 0; R.lastCalled = false;
      if (gone) { queueComms(CONTROL, 'The stragglers turned for home.', 'info'); logAdapt('left', { n: gone }); }
    }
  }
  function timeBound(t) { return !!t && typeof t === 'object' && (t.time != null || (t.any || []).some(timeBound) || (t.all || []).some(timeBound)); }
  function hasCleared(t) { return !!t && typeof t === 'object' && (!!t.cleared || (t.any || []).some(hasCleared) || (t.all || []).some(hasCleared)); }
  /** Player progress so far: kills, objective progress (x10), gates. Escalation waits while it moves. */
  function progressMark() {
    let p = R.kills;
    for (const o of mission.objectives) p += o.state === 'done' ? 10 : (o.progress || 0) * 10;
    for (const g of R.gates) if (g.passed) p += 2;
    return p;
  }

  // hot launch: the first threat is already inbound when the player arms; a fast first kill scores SCRAMBLE
  function startHot() {
    const h = R.def.hotLaunch;
    if (!h || R.hot) return;
    R.hot = true;
    for (const g of h.groups || []) schedule({ ...g, fixed: true });
    if (h.text) queueComms(CONTROL, h.text, 'warn');
  }
  function scramble() {
    const h = R.def.hotLaunch;
    if (!h || !R.hot || R.scrambled || R.armedAt == null) return;
    R.scrambled = true;
    const t = mission.time - R.armedAt, win = h.window ?? 40;
    const pts = Math.round(900 * clamp01((win - t) / (win - 12)));
    R.scramble = { seconds: +t.toFixed(1), points: pts };
    mission.events.push({ id: 'scramble', t: +mission.time.toFixed(1) });
    E.emit('mission:event', { id: 'scramble', seconds: R.scramble.seconds, points: pts });
    if (pts > 0) { award(pts, 'SCRAMBLE'); queueComms(CONTROL, `Scramble to first kill: ${Math.round(t)} seconds.`, 'good'); }
  }

  /** True while the player sits on (or hovers slowly just above) the given pad. */
  function onPad(padId) {
    const p = game.player;
    if (!p || !p.pos) return false;
    if (p.onPad) return !padId || p.onPad.id === padId;
    const pad = padId ? M.pad(padId) : (game.world?.pads || []).find(q => Math.hypot(p.pos.x - q.pos.x, p.pos.z - q.pos.z) < 10);
    if (!pad || !(p.state === 'landed' || p.state === 'flying' || p.state === 'ready')) return false;
    return Math.hypot(p.pos.x - pad.pos.x, p.pos.z - pad.pos.z) < 10 && p.pos.y - pad.pos.y < 4 && (p.speed ?? 0) < 3.5;
  }

  // kinematic driving of enemies along a path (stand-in couriers, the carrier's transit)
  function stepDriven(dt) {
    for (let i = R.driven.length - 1; i >= 0; i--) {
      const d = R.driven[i], e = d.e;
      if (!e.alive) { R.driven.splice(i, 1); continue; }
      if (d.paused) { e.vel?.set?.(0, 0, 0); continue; }
      d.s = Math.min(d.path.length, d.s + d.speed * dt);
      d.path.sample(d.s, e.pos);
      e.prevPos?.copy?.(e.pos);
      const h = d.path.heading(Math.min(d.s, d.path.length - 0.5));
      e.vel?.set?.(Math.sin(h) * d.speed, 0, Math.cos(h) * d.speed);
      if (d.s >= d.path.length) { R.driven.splice(i, 1); dispatch('arrive', e); }
    }
  }

  // fallbacks for events the piloting module may not emit yet
  function fallbackChecks(dt) {
    const p = game.player;
    if (!p || !p.pos) return;
    if (p.alive && underBridge(p.pos) && mission.time - R.lastUnder >= 4) { R.lastUnder = mission.time; dispatch('underbridge', { kind: 'underbridge', synthetic: true }); }
    // landing: slow and low over an active pad (only if no real player:landed event has been seen)
    if (R.sawLanded || R.takeoffAt == null || mission.time - R.takeoffAt < 5 || !(p.state === 'flying' || p.state === 'landed')) { R.landHold = 0; return; }
    const pads = game.world?.pads || [];
    let on = null;
    for (const pad of pads) { if (Math.hypot(p.pos.x - pad.pos.x, p.pos.z - pad.pos.z) < 9 && p.pos.y - pad.pos.y < 3.5 && (p.speed ?? p.vel?.length() ?? 0) < 3.5) { on = pad; break; } }
    R.landHold = on ? R.landHold + dt : 0;
    if (on && R.landHold > 0.8 && mission.time - R.lastLanded > 6) { R.lastLanded = mission.time; R.landHold = 0; dispatch('player:landed', { pad: on, speed: 1, quality: 0.6, synthetic: true }); }
  }

  // ------------------------------------------------------------------ dynamic events
  function planEvents(def) {
    const list = [];
    for (const ev of def.events || []) {
      const [a, b] = ev.at || [30, 60];
      list.push({ ev, next: a + (b - a) * R.rng(), count: 0 });
    }
    R.dyn = list;
    R.plan.events = list.map(d => ({ id: d.ev.id, t: Math.round(d.next) }));
  }
  function stepEvents() {
    if (R.takeoffAt == null || mission.state !== 'active') return;
    const ph = R.phases[R.phaseIndex];
    for (const d of R.dyn) {
      if (d.done || mission.flightTime < d.next) continue;
      const ev = d.ev;
      if (ev.phases && !ev.phases.includes(ph.id)) continue;
      if (ev.when && !ev.when(M)) continue;
      d.count++;
      try { ev.run(M, d); } catch (err) { console.error(`[mission] event ${ev.id}`, err); }
      // adaptation changes the cadence of repeating events (+-35 %), not in the final phase
      const cad = finalPhase() ? 1 : 1 - 0.35 * mission.adapt;
      if (ev.repeat && d.count < (ev.max ?? 99)) d.next = mission.flightTime + (ev.repeat[0] + (ev.repeat[1] - ev.repeat[0]) * R.rng()) * cad;
      else d.done = true;
    }
    const rf = R.def.reinforce;
    if (rf && !finalPhase() && mission.adapt > (rf.minAdapt ?? 0.45) && mission.flightTime - R.lastReinforce > (rf.cooldown ?? 75) && (!rf.phases || rf.phases.includes(ph.id)) && R.reinforcements < (rf.max ?? 2)) {
      R.lastReinforce = mission.flightTime; R.reinforcements++;
      M.reinforce(typeof rf.group === 'function' ? rf.group(M) : rf.group, rf.text);
    }
  }

  // ------------------------------------------------------------------ pressure model
  function stepPressure(dt) {
    const k = Math.exp(-dt / 40);
    R.killEMA *= k; R.spawnEMA *= k; R.lossEMA *= Math.exp(-dt / 60);
    // objective progress (gates, trucks home, runners stopped) counts like kills in the pressure model
    const pm = progressMark() - R.kills;
    if (pm > R.lastProg) R.killEMA += (pm - R.lastProg) * 0.3;
    R.lastProg = pm;
    let health = 0.6;
    if (mission.sites.length) {
      health = 1;
      for (const s of mission.sites) { if (s.failAt == null) continue; health = Math.min(health, clamp01((s.integrity - s.failAt) / (1 - s.failAt))); }
    }
    const ratio = R.killEMA / (R.spawnEMA + 1.5);
    const target = mission.state === 'active' ? clamp(1.1 * (health - 0.6) + 0.9 * (ratio - 0.55) - 0.7 * R.lossEMA, -1, 1) : 0;
    mission.adapt = damp(mission.adapt, target, 1 / 15, dt);
    const alive = game.enemies ? (game.enemies.aliveCount ?? 0) : countAlive();
    const ph = R.phases[R.phaseIndex];
    const want = mission.state === 'prelaunch' ? 0.05
      : clamp01(0.12 + Math.min(0.45, alive * 0.045) + 0.25 * (1 - health) + 0.12 * Math.max(0, mission.adapt) + (ph?.intensity || 0) + (mission.active.gustfront ? 0.08 : 0));
    mission.intensity = damp(mission.intensity, want, 0.8, dt);
  }

  function refreshSites() { const d = game.systems?.defense; for (const s of mission.sites) s.integrity = d ? d.integrity(s.id) : 1; }
  /** Campaign-complete debrief data after the last mission (medals across the campaign, best times). */
  function campaignSummary(result) {
    const medals = { gold: 0, silver: 0, bronze: 0 }, best = {};
    let list = null;
    try { list = game.campaign?.list?.() || null; } catch { list = null; }
    for (const m of MISSIONS) {
      const e = list?.find(x => x.id === m.id);
      let medal = e?.medal || null, t = e?.bestTime ?? null;
      if (m.id === result.missionId) { medal = betterOf(medal, result.medal); t = t == null ? result.time : Math.min(t, result.time); }
      if (medal) medals[medal]++;
      if (t != null) best[m.id] = Math.round(t);
    }
    return { medals, total: MISSIONS.length, bestTimes: best, endlessUnlocked: true, text: 'Campaign complete. Every mission is open for another go, and Long Watch is waiting.' };
  }
  function stepSites() {
    const d = game.systems?.defense;
    for (const s of mission.sites) {
      s.integrity = d ? d.integrity(s.id) : 1;
      if (s.failAt == null || s.lose === false || R.ended) continue;
      const st = d?.sites?.[s.id];
      if (st && st.total > 0 && s.integrity < s.failAt) {
        dispatch('site:lost', s);
        if (!R.ended) finish(false, `site:${s.id}`, `${s.name} was destroyed.`);
      }
    }
  }

  function stepWeather(dt) {
    const g = R.gust, wz = game.world?.weather;
    if (!g) return;
    g.left -= dt;
    mission.active.gustfront = Math.max(0, g.left);
    if (wz) { wz.wind = Math.max(wz.wind, (R.baseWind ?? 6) * g.strength); wz.gust = Math.max(wz.gust, 1); }
    if (g.left <= 0) { R.gust = null; delete mission.active.gustfront; }
  }

  // ------------------------------------------------------------------ lifecycle
  function start(id, opts = {}) {
    reset();
    const def = missionById(id) || ENDLESS;
    mission.attempt++;
    const seed = (opts.seed ?? mission.nextSeed ?? urlSeed() ?? ((Date.now() ^ Math.imul(mission.attempt, 0x9e3779b1)) >>> 0)) >>> 0;
    mission.nextSeed = null;
    mission.seed = seed;
    mission.def = def;
    mission.state = 'prelaunch';
    mission.time = 0; mission.flightTime = 0; mission.losses = 0; mission.adapt = 0; mission.intensity = 0; mission.spawnedTotal = 0; mission.adaptLog = [];
    mission.airframes = def.airframes ?? Infinity;
    mission.events = []; mission.active = {}; mission.comms = []; mission.markers = []; mission.timer = null; mission.result = null; mission.routes = [];
    R = {
      id: (Math.random() * 1e9) | 0, def, rng: mulberry32(seed), plan: { seed, axes: {} }, vars: {},
      phases: buildPhases(def), phaseIndex: -1, phaseStart: 0, phaseEvents: {},
      pending: [], tracked: [], tags: {}, kills: 0, queue: [], lastComms: -99, timed: [],
      gates: [], actors: [], virtual: [], movers: [], addedTargets: [], timer: null, gust: null,
      takeoffAt: null, sawTakeoffEvent: false, sawLanded: false, lastLanded: -99, lastUnder: -99, landHold: 0,
      deathBy: {}, siteBy: {}, killEMA: 0, spawnEMA: 0, lossEMA: 0, lastReinforce: -999, reinforcements: 0, dyn: [],
      objectivePoints: 0, localScore: 0, ended: false, startScore: 0, driven: [], armedAt: null, hot: false, scrambled: false, scramble: null,
      later: [], owned: [], escN: 0, lastEsc: 0, escMark: 0, forced: false,
      fewFor: 0, lastCalled: false, eliteN: 0, eliteHot: 0, lastElite: -999, breather: false, thin: false, lastProg: 0, limitSaid: false,
      assist: def !== ENDLESS && !!(game.campaign?.assist),
    };
    mission.adaptLog = [];
    mission.assist = R.assist;
    // def.siteDamage: the mission's own scale on damage to defended targets (x0.75 more on a reduced-threat retry)
    if (game.systems?.defense) game.systems.defense.damageScale = (def.siteDamage ?? 1) * (R.assist ? ASSIST.damage : 1);
    mission.plan = R.plan;
    const w = game.world;
    if (w) {
      w.setActivePads?.(def.pads || null);
      for (const s of [...(def.sites || []), ...(def.enable || [])]) if (w.layout?.sites?.[s]?.extra) w.enableSite?.(s, true);
      // endless too: it must not inherit the last mission's night or rain; a mission for any map (map: null) takes the map's own weather
      w.setConditions?.((def.map === null && w.map?.conditions) || def.conditions || 'day', 0);
      R.baseWind = w.weather?.wind ?? 6;
    }
    game.systems?.defense?.refresh?.();
    if (game.player) game.player.airframes = def.airframes ?? Infinity;
    if (game.systems?.battery) game.systems.battery.capacityScale = def.batteryScale ?? 1;
    const sig = game.systems?.signal;
    sig?.clearSources?.();
    // every forward post carries a repeater so the link reaches the far corners of the valley
    if (def !== ENDLESS) for (const id of def.pads || []) { const pad = M.pad(id); if (pad?.forward) sig?.addSource?.(pad.pos, 950, { name: `${pad.name} repeater`, height: 14 }); }
    // the gorge run to the pass gate is a signature line: a permanent repeater on the pass keeps it flyable
    // in every mission and in Long Watch
    const pass = game.world?.landmarks?.passGate?.pos;
    if (pass) sig?.addSource?.(pass, 900, { name: 'Pass repeater', height: 14 });
    for (const r of def.repeaters || []) { const pad = M.pad(r.pad); const pos = pad ? pad.pos : r.pos; if (pos) sig?.addSource?.(pos, r.range || 900, { name: r.name || pad?.name }); }
    mission.sites = (def.sites || []).map(sid => ({ id: sid, name: SITE_NAMES[sid] || sid, integrity: 1, failAt: def.siteFail && sid in def.siteFail ? def.siteFail[sid] : (DEFAULT_FAIL[sid] ?? 0.35) }));
    for (const sid of def.watch || []) mission.sites.push({ id: sid, name: SITE_NAMES[sid] || sid, integrity: 1, failAt: null });
    mission.objectives = (def.objectives || []).map(o => ({ id: o.id, text: o.text, kind: o.kind || 'primary', state: o.hidden ? 'hidden' : 'active', progress: o.total ? 0 : null, count: o.total ? `0/${o.total}` : null, total: o.total || 0, points: o.points }));
    R.objMap = Object.fromEntries(mission.objectives.map(o => [o.id, o]));
    R.startScore = game.systems?.score?.score || 0;
    if (def.events) planEvents(def);
    def.setup?.(M);
    E.emit('mission:start', { mission: def });
    enterPhase(0);
    return mission;
  }

  function update(dt) {
    if (!R || mission.state === 'idle') return;
    if (game.state && game.state !== 'playing') return;
    mission.time += dt;
    if (R.ended) { flushComms(); return; }
    if (R.takeoffAt != null) mission.flightTime += dt;
    // timed radio lines of the current phase
    for (let i = R.timed.length - 1; i >= 0; i--) if (R.timed[i].t <= mission.time) { const c = R.timed[i]; R.timed.splice(i, 1); if (c.phase === R.phaseIndex) queueComms(CONTROL, c.text, c.kind); }
    flushComms();

    if (R.def === ENDLESS) { updateEndless(dt); return; }

    if (mission.state === 'active' || R.hot) spawnDue();
    if (R.timer && mission.timer) {
      mission.timer.seconds = Math.max(0, mission.timer.seconds - dt);
      mission.timer.warn = mission.timer.seconds <= R.timer.warnAt;
      if (mission.timer.seconds <= 0) { const cb = R.timer.onExpire; R.timer = null; mission.timer = null; cb?.(M); }
    }
    for (const m of mission.markers) if (m.follow) { m.pos.copy(m.follow.pos); m.pos.y += m.offsetY; }
    for (let i = mission.markers.length - 1; i >= 0; i--) { const m = mission.markers[i]; if (m.follow && m.follow.alive === false && !m.keep) mission.markers.splice(i, 1); }
    stepMovers(dt);
    stepDriven(dt);
    checkGates();
    fallbackChecks(dt);
    stepWeather(dt);
    for (const k in mission.active) if (k !== 'gustfront') { mission.active[k] -= dt; if (mission.active[k] <= 0) { delete mission.active[k]; dispatch('expire', k); } }
    if (R.ended) return;
    stepEvents();
    stepSites();
    if (R.ended) return;
    stepPressure(dt);
    compactTracked();

    const ph = R.phases[R.phaseIndex];
    try { ph.update?.(M, dt); R.def.update?.(M, dt); } catch (err) { console.error('[mission] update', err); }
    if (R.ended) return;
    for (let i = R.later.length - 1; i >= 0; i--) if (R.later[i].t <= mission.time) { const l = R.later[i]; R.later.splice(i, 1); try { l.fn(M); } catch (err) { console.error('[mission] after', err); } }
    if (R.ended) return;
    stepEscalation(ph);
    if (R.ended) return;
    stepElite(dt);
    stepStragglers(dt);
    const doneFn = ph.done || (ph.until ? () => trigger(ph.until) : null);
    if (doneFn && doneFn(M)) advance();
  }

  /**
   * Hard limit (def.limit, s of flight): its clock shows for the last LIMIT_CLOCK s (def.limitWarn) and is
   * called on the radio; at zero the mission fails (or def.onLimit).
   * Escalation: only in a phase whose end the pilot controls (no time trigger, no mission clock running) and
   * only while the pilot is making no progress: after ESCALATE_AFTER s, every ESCALATE_EVERY s with no kill
   * and no objective progress since the last check, pressure rises (phase.escalate / def.escalate, else a
   * dive-drone wave on a defended site picked at random). escalate: false on a phase or mission turns it off.
   */
  /** The pilot is in the fight: flying within 600 m of an objective marker, a live enemy or a defended site. */
  function engaging() {
    const p = game.player;
    if (!p || p.state !== 'flying' || p.alive === false || !p.pos) return false;
    const near = (q, r = 600) => q && Math.abs(q.x - p.pos.x) < r && Math.abs(q.z - p.pos.z) < r && Math.hypot(q.x - p.pos.x, q.z - p.pos.z) < r;
    for (const m of mission.markers) if (m && m.pos && m.kind !== 'land' && near(m.pos)) return true;
    for (const e of game.enemies?.list || []) if (e.alive && near(e.pos)) return true;
    for (const t of game.world?.targets || []) if (t.alive !== false && t.site && near(t.pos)) return true;
    return false;
  }
  function stepEscalation(ph) {
    if (mission.state !== 'active') return;
    const lim = R.def.limit;
    if (lim) {
      const left = lim - mission.flightTime, warnS = R.def.limitWarn ?? LIMIT_CLOCK;
      if (left <= warnS && !R.limitSaid) {
        R.limitSaid = true;
        queueComms(CONTROL, `${Math.round(warnS)} seconds left on the clock, Needle.`, 'warn');
        if (!mission.timer) { R.timer = { onExpire: null, warnAt: 30, limit: true }; mission.timer = { label: 'TIME LEFT', seconds: Math.max(0, left), warn: left <= 30 }; }
      }
      if (left <= 0) {
        if (R.def.onLimit) R.def.onLimit(M); else finish(false, 'time', R.def.limitText || REASON_TEXT.time);
        return;
      }
    }
    if (ph.escalate === false || R.def.escalate === false || R.phaseIndex === 0) return;
    if (timeBound(ph.until) || ph.timed || (mission.timer && !R.timer?.limit)) return;
    const after = ph.escalateAfter ?? R.def.escalateAfter ?? ESCALATE_AFTER;
    if (after == null || M.phaseTime < after) return;
    if (mission.time - R.lastEsc < (ph.escalateEvery ?? R.def.escalateEvery ?? ESCALATE_EVERY)) return;
    R.lastEsc = mission.time;
    const mark = progressMark();
    const moved = mark - R.escMark >= 2;
    R.escMark = mark;
    if (moved) return;                       // the pilot is getting somewhere: no escalation this round
    // a pilot who is trying and failing is not stalling: only push one who is also not engaging
    if (mission.adapt < -0.2 || engaging()) return;
    R.escN++;
    const fn = ph.escalate || R.def.escalate || defaultEscalate;
    try { fn(M, R.escN); } catch (err) { console.error('[mission] escalate', err); }
    M.event('escalation', { phase: ph.id, step: R.escN });
    logAdapt('escalation', { phase: ph.id, step: R.escN });
  }
  function defaultEscalate(M, n) {
    const live = mission.sites.filter(s => s.failAt != null && s.lose !== false && s.integrity > 0);
    const site = live.length ? M.pick(live).id : null;
    if (site) {
      schedule({ type: 'kamikaze', count: Math.min(3, n), sector: null, target: site, tag: 'escalate', interval: 2, fixed: true });
      if (n === 1) queueComms(CONTROL, `They are not letting up. Dive drones for ${SITE_NAMES[site] || site}.`, 'warn');
    } else {
      schedule({ type: 'hunter', count: 1, sector: null, tag: 'escalate', alt: [60, 100], fixed: true });
      if (n === 1) queueComms(CONTROL, 'A hunter is out looking for you. Keep moving.', 'warn');
    }
  }

  function updateEndless(dt) {
    const w = game.systems?.waves;
    if (mission.state !== 'active') { mission.intensity = damp(mission.intensity, 0.05, 1, dt); return; }
    w?.update(dt);
    const o = mission.objectives[0];
    if (o && w) { const c = `wave ${w.index || 1}`; if (o.count !== c) o.count = c; }
    const alive = game.enemies ? (game.enemies.aliveCount ?? 0) : 0;
    const boss = w?.current?.boss ? 0.2 : 0;
    const want = w?.state === 'active' ? clamp01(0.2 + Math.min(0.5, alive * 0.05) + boss) : 0.12;
    mission.intensity = damp(mission.intensity, want, 0.8, dt);
  }

  function finish(success, reason, text) {
    if (!R || R.ended) return;
    const def = R.def;
    if (R.skipped && def !== ENDLESS) { success = true; reason = 'skipped'; text = null; }
    if (game.systems?.defense) game.systems.defense.damageScale = 1;
    if (def === ENDLESS) return;              // endless ends with game:over
    R.ended = true;
    if (game.systems?.battery) game.systems.battery.capacityScale = 1;     // a mission's pack scale never leaks out
    refreshSites();
    if (success) def.finalize?.(M, true); else def.finalize?.(M, false);
    // a win never carries an unfinished primary: nothing is completed for the pilot here, so a primary still
    // open after finalize is a loss (missions mark their hold-type primaries done in finalize)
    if (success && reason !== 'skipped') {
      const bad = mission.objectives.find(o => o.kind === 'primary' && (o.state === 'failed' || o.state === 'active'));
      if (bad) { success = false; reason = 'objective'; text = def.objectiveText?.[bad.id] || `${bad.text}: not done.`; }
    }
    for (const o of mission.objectives) {
      if (o.state === 'done' || o.state === 'failed' || o.state === 'hidden') continue;     // hidden ones never happened
      if (success && reason === 'skipped' && o.kind === 'primary') setObjForce(o, 'done');      // debug skip only
      else setObjForce(o, 'failed');
    }
    if (!success && !text) text = REASON_TEXT[reason] || (reason?.startsWith('site:') ? `${SITE_NAMES[reason.slice(5)] || reason.slice(5)} was destroyed.` : 'Mission failed.');
    const integrity = {};
    for (const s of mission.sites) integrity[s.id] = +(s.integrity ?? 1).toFixed(3);
    const bonuses = [];
    if (success) {
      const ids = mission.sites.filter(s => s.failAt != null);
      if (ids.length) { const avg = ids.reduce((a, s) => a + s.integrity, 0) / ids.length; const pts = Math.round(1200 * avg); if (pts > 0) { award(pts, 'SITES'); bonuses.push({ label: 'Sites standing', points: pts }); } }
      const par = def.par?.time || 300, t = mission.flightTime;
      const tb = Math.round(1000 * clamp01((par * 1.4 - t) / (par * 0.6)));
      if (tb > 0) { award(tb, 'TIME'); bonuses.push({ label: 'Time', points: tb }); }
      if (mission.losses === 0 && def.airframes !== Infinity) { award(500, 'NO LOSSES'); bonuses.push({ label: 'No airframes lost', points: 500 }); }
    }
    const total = Math.max(0, score() - R.startScore);
    const sc = game.systems?.score;
    const rating = rate(def, success);
    // races and arcade modes judge medals on their own measure (a time, points, catches): def.medalOf(M)
    let medal = !success ? null : def.medalOf ? (() => { try { return def.medalOf(M) || null; } catch { return null; } })() : (medalFor(rating.total, def.medals) || 'bronze');     // bronze is finishing
    if (R.assist && medal === 'gold') medal = 'silver';
    if (R.skipped) medal = null;                 // a run walked with skipPhase earns no medal
    const result = {
      missionId: def.id, name: def.name, success, reason, reasonText: text || (success ? 'Mission complete.' : 'Mission failed.'),
      score: total, rating: rating.total, ratingParts: rating.parts, medal, medals: def.medals, par: def.par,
      assist: R.assist, assistText: R.assist ? ASSIST.text : null, skipped: !!R.skipped, kind: def.kind || 'mission',
      stat: (() => { try { return def.stat ? def.stat(M, success) : null; } catch { return null; } })(),
      // what the menus keep as "your best" for a race or an arcade mode: { value, low } (low = smaller is better)
      best: (() => { try { return def.bestOf ? def.bestOf(M, success) || null : null; } catch { return null; } })(),
      missed: missedFor(def, rating, medal, success), nextMedal: null,
      tip: success ? null : tipFor(def, reason),
      adapt: mission.adaptLog.slice(),
      scramble: R.scramble,
      time: +mission.flightTime.toFixed(1), missionTime: +mission.time.toFixed(1), integrity,
      objectives: mission.objectives.map(o => ({ id: o.id, text: o.text, kind: o.kind, state: o.state, count: o.count, points: o.points ?? POINTS[o.kind] })),
      objectivePoints: R.objectivePoints, bonuses, losses: mission.losses, airframes: def.airframes ?? Infinity,
      seed: mission.seed, attempt: mission.attempt, events: mission.events.slice(), plan: R.plan,
      stats: { ...(sc?.stats || {}), kills: sc?.kills ?? R.kills, skill: game.systems?.skill?.stats || {} },
      campaignComplete: null,
    };
    result.nextMedal = def.medalOf ? null : nextMedalFor(def, rating.total, medal, success);
    if (success && def === MISSIONS[MISSIONS.length - 1]) result.campaignComplete = campaignSummary(result);
    mission.result = result;
    mission.state = success ? 'complete' : 'failed';
    mission.timer = null; R.timer = null; R.pending.length = 0;
    mission.markers.length = 0;
    if (text && !success) { mission.comms.push({ from: CONTROL, text, kind: 'bad', t: mission.time }); E.emit('mission:comms', { from: CONTROL, text, kind: 'bad' }); }
    else if (success && def.outro) { mission.comms.push({ from: CONTROL, text: def.outro, kind: 'good', t: mission.time }); E.emit('mission:comms', { from: CONTROL, text: def.outro, kind: 'good' }); }
    while (mission.comms.length > COMMS_KEEP) mission.comms.shift();
    E.emit(success ? 'mission:complete' : 'mission:failed', { result });
  }
  /**
   * Mission rating (what medals are judged on): objectives, site integrity, a player-driven measure (time
   * against par, or the mission's own def.rateTime(M) -> { label, frac } where a fixed-length mission makes
   * time meaningless), airframes left and piloting skill, plus elite kills (outside the maximum). Kill count
   * does not enter it, so adaptive spawning cannot move medals.
   */
  function rate(def, success) {
    const parts = [];
    let prim = 0, bonus = 0;
    for (const o of mission.objectives) if (o.state === 'done') { if (o.kind === 'bonus') bonus += RATING.bonus; else prim += RATING.primary; }
    const shown = mission.objectives.filter(o => o.state !== 'hidden'), nb = shown.filter(o => o.kind === 'bonus').length;
    parts.push({ label: 'Objectives', points: prim, max: (shown.length - nb) * RATING.primary }, { label: 'Bonus objectives', points: bonus, max: nb * RATING.bonus });
    const ids = mission.sites.filter(s => s.failAt != null);
    if (ids.length) parts.push({ label: 'Sites', points: Math.round(RATING.sites * ids.reduce((a, s) => a + s.integrity, 0) / ids.length), max: RATING.sites });
    let tp = null;
    try { tp = def.rateTime?.(M) || null; } catch (err) { console.error('[mission] rateTime', err); }
    const tmax = RATING.time * (def.timeWeight || 1);       // a time trial weighs its clock part more (def.timeWeight)
    if (tp) parts.push({ label: tp.label, points: success ? Math.round(tmax * clamp01(tp.frac)) : 0, max: tmax, key: 'Time', tip: tp.tip });
    else { const par = def.par?.time || 300; parts.push({ label: 'Time', points: success ? Math.round(RATING.time * clamp01((par * 1.5 - mission.flightTime) / (par * 0.7))) : 0, max: RATING.time }); }
    const af = def.airframes;
    parts.push({ label: 'Airframes', points: Number.isFinite(af) && af > 0 ? Math.round(RATING.airframes * clamp01((af - mission.losses) / af)) : (mission.losses === 0 ? RATING.airframes : 0), max: RATING.airframes });
    const skill = (game.systems?.score?.stats?.skillPoints || 0) + (R.scramble?.points || 0);
    parts.push({ label: 'Skill', points: Math.round(Math.min(RATING.skill, skill * 0.5)), max: RATING.skill });
    const elite = R.tags.elite?.killed || 0;
    if (elite) parts.push({ label: 'Elite', points: elite * ELITE_POINTS, max: 0 });
    const total = success ? parts.reduce((a, p) => a + p.points, 0) : 0;
    return { total, parts };
  }
  /** Rating parts short of their maximum, biggest gap first: [{ part, have, need, tip }] (need = the part's maximum). */
  function missedFor(def, rating, medal, success) {
    const out = [];
    for (const p of rating.parts) {
      const max = p.max ?? 0;
      if (!(max > p.points)) continue;
      out.push({ part: p.label, have: p.points, need: max, tip: p.tip || PART_TIPS[p.key || p.label] || PART_TIPS.Objectives });
    }
    out.sort((a, b) => (b.need - b.have) - (a.need - a.have));
    return success ? out.slice(0, 3) : out.filter(x => x.part === 'Objectives').slice(0, 1);
  }
  function nextMedalFor(def, total, medal, success) {
    const order = ['bronze', 'silver', 'gold'], m = def.medals || {};
    const i = success ? order.indexOf(medal) + 1 : 0;
    if (i >= order.length || m[order[i]] == null) return null;
    if (R.assist && order[i] === 'gold') return null;
    return { medal: order[i], rating: m[order[i]], short: Math.max(0, m[order[i]] - (success ? total : 0)) };
  }
  /** One concrete sentence for a failure: the mission's own tip for the reason, else a general one. */
  /** The failure tip, from the actual cause where the run says what it was. */
  function tipFor(def, reason) {
    const r = String(reason || '');
    const top = o => Object.entries(o || {}).sort((a, b) => b[1] - a[1])[0]?.[0];
    if (r === 'airframes') {
      const c = top(R.deathBy);
      if (CAUSE_TIPS[c]) return CAUSE_TIPS[c];
    }
    if (r.startsWith('site:')) {
      const k = top(R.siteBy[r.slice(5)]), name = SITE_NAMES[r.slice(5)] || 'the site';
      if (SITE_TIPS[k]) return SITE_TIPS[k].replace('{site}', name);
    }
    const own = def.tips?.[r] ?? (r.startsWith('site:') ? def.tips?.site : null);
    return own || TIPS[r.startsWith('site:') ? 'site' : r] || TIPS.objective;
  }
  function setObjForce(o, state) { if (o.state === state) return; if (state === 'done') { setObj(o.id, 'done'); return; } o.state = state; E.emit('mission:objective', { objective: o }); }

  /**
   * Debug / test walk: ends the current phase (its enemies despawned). A run that was skipped is flagged
   * result.skipped and always ends as a win (reason 'skipped'): what the despawns set off (a carrier or a
   * courier gone) never fails it. campaign.record ignores skipped runs.
   */
  function skipPhase() {
    if (!R || R.ended) return;
    if (R.def === ENDLESS) { game.systems?.waves?.skip?.(); return; }
    R.skipped = true;
    if (R.takeoffAt == null) { R.takeoffAt = mission.time; mission.state = 'active'; dispatch('takeoff', { skipped: true }); }
    R.pending.length = 0;
    for (const e of R.tracked) if (e.alive) game.enemies?.kill?.(e, 'despawn');
    if (R.phaseIndex + 1 >= R.phases.length) finish(true, 'skipped');
    else enterPhase(R.phaseIndex + 1);
  }

  function reset() {
    if (R) {
      for (const t of R.addedTargets) game.systems?.defense?.removeTarget?.(t);
      for (const a of R.actors) { try { game.world?.actors?.remove?.(a); } catch { /* gone */ } }
      for (const o of R.owned) {
        try { o.parent?.remove(o); o.traverse?.(c => { c.geometry?.dispose?.(); if (c.material && !Array.isArray(c.material)) c.material.dispose?.(); }); } catch { /* gone */ }
      }
      R.ended = true;
    }
    R = null;
    mission.def = null; mission.state = 'idle'; mission.phase = null; mission.objectives = []; mission.markers = []; mission.timer = null;
    mission.comms = []; mission.result = null; mission.time = 0; mission.flightTime = 0; mission.intensity = 0; mission.adapt = 0;
    mission.sites = []; mission.events = []; mission.active = {}; mission.plan = null; mission.losses = 0; mission.airframes = Infinity;
    if (game.systems?.battery) game.systems.battery.capacityScale = 1;
    if (game.systems?.defense) game.systems.defense.damageScale = 1;
  }

  return mission;
}

export { PILOT };
