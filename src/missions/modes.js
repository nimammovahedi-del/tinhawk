// Race courses and arcade modes, on both maps. Flown by the mission director like any mission.
//
// Races (kind 'race', ids rv1..rv4 on the valley, rc1..rc4 on the coast): a line of rings built at run time
// from the map's own routes (river, gorge, road) or round its sites. The clock starts at ring 1 and stops at the
// last ring; it shows on the display with the split against your best at every ring. Medals are times
// (def.raceTimes = [bronze, silver, gold] seconds). Your best run is kept as a ghost: a pale drone that flies
// your best line beside you on the next try.
//
// Arcade (kind 'arcade', ids av1..av5 / ac1..ac5): modes built from the parts the missions already use.
//   Blitz        three minutes of raiders from every side; kills within 5 s chain up to x5
//   Pursuit      couriers break along the map's routes; every catch adds time, three escapes end it
//   Duel         hunters come for you one at a time, each sharper than the last
//   Free Flight  no enemies and no clock; land on a pad to end the flight
//   Salvo        six salvos of the long-range drones; fifteen of them through to the sites ends it
// Arcade medals are points, catches or kills (def.scoreMedals = [bronze, silver, gold]); Free Flight has none.
//
// Hooks these definitions add for the director and the menus: medalOf(M) (the medal of a finished run),
// bestOf(M) -> { value, low } (what the menus keep as "your best": low = smaller is better), medalLines (the
// medal lines in words for the briefing).
import * as THREE from 'three';
import { RACES, ARCADE, registerMissions, notKill } from './missions.js';
import { heightAt, WATER_LEVEL, segmentHitsTerrain } from '../world/terrain.js';
import { routeHits } from './routes.js';
import { LAYOUT } from '../world/layout.js';

const clamp01 = x => Math.max(0, Math.min(1, x));
const mmss = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
/** Race clock: 1:05.3 */
export const raceClock = t => { const d = Math.round(Math.max(0, t) * 10), m = Math.floor(d / 600), s = (d - m * 600) / 10; return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`; };
const signed = d => `${d < 0 ? '-' : '+'}${Math.abs(d).toFixed(1)}`;
const flying = M => { const p = M.player; return !!p && p.alive !== false && p.state === 'flying'; };
const ground = (x, z) => Math.max(heightAt(x, z), WATER_LEVEL);
const fmtN = n => Math.round(n || 0).toLocaleString('en-US');

/** Every race and arcade mode: no adaptive pressure, no elites, no stragglers, no escalation. */
const BASE = { sites: [], grace: 2, skill: 0.4, elite: false, straggle: false, escalate: false, adaptive: { min: 1, max: 1, groups: false }, padTimeout: 0 };
const MAPS = {
  valley: { letter: 'v', river: 'The Cut', gorge: 'Kestrel Gap', road: 'Main Road', village: 'Brindle Hollow', names: ['River Cut', 'Kestrel Climb', 'Main Road Rally', 'Valley Circuit'], circuit: ['village', 'bridge', 'plant', 'gorgeMouth', 'lake', 'relay'] },
  coast: { letter: 'c', river: 'Sallow Creek', gorge: 'The Wyke', road: 'Coast Road', village: 'Gullhaven', names: ['Creek Run', 'Wyke Climb', 'Coast Road Rally', 'Harbour Circuit'], circuit: ['village', 'harbourMouth', 'plant', 'bridge', 'gorgeMouth', 'relay'] },
};

// ===================================================================== ring placement
/**
 * Lift a ring until its frame and its approach are clear: the bottom of the ring over the ground, both sides
 * over the banks, at least `agl` m over the ground, and nothing solid on the line through it (M.gateHits).
 */
function settle(M, p, yaw, r, agl) {
  const sx = Math.cos(yaw), sz = -Math.sin(yaw);
  let y = Math.max(p.y, ground(p.x, p.z) + agl, ground(p.x, p.z) + r + 2.5);
  for (const k of [-1, -0.7, 0.7, 1]) {
    const g = ground(p.x + sx * r * k, p.z + sz * r * k);
    y = Math.max(y, g + 2.5 + r * (1 - Math.sqrt(1 - Math.min(1, k * k))) + (Math.abs(k) < 1 ? r * 0.3 : 0));
  }
  // the approach and the exit: 25 m either side of the ring at its height must clear the ground too
  for (const d of [-25, -12, 12, 25]) y = Math.max(y, ground(p.x + Math.sin(yaw) * d, p.z + Math.cos(yaw) * d) + 4);
  p.y = y;
  for (let i = 0; i < 6 && M.gateHits(p, yaw, 40).length; i++) p.y += 6;
  // nothing solid round the lower half of the ring either (a house or a tree beside it): lift until a cross of
  // lines through the ring, at the height of its lower half, clears them all
  const _a = new THREE.Vector3(), _b = new THREE.Vector3();
  for (let i = 0; i < 10; i++) {
    let hit = false;
    for (const ang of [0, Math.PI / 4, Math.PI / 2, Math.PI * 0.75]) {
      const dx = Math.sin(yaw + ang) * (r + 10), dz = Math.cos(yaw + ang) * (r + 10), hy = p.y - r * 0.6;
      _a.set(p.x - dx, hy, p.z - dz); _b.set(p.x + dx, hy, p.z + dz);
      if (routeHits(M.world, [_a, _b], { radius: 2, alt: 'given' }).length) { hit = true; break; }
    }
    if (!hit) break;
    p.y += 4;
  }
  return p;
}
/** The straight line from each ring to the next must clear the ground and anything solid: lift both ends until it does. */
function clearLegs(M, rings, terrain) {
  for (let i = 1; i < rings.length; i++) {
    const a = rings[i - 1].pos, b = rings[i].pos;
    for (let k = 0; k < 10; k++) {
      const blocked = (terrain && segmentHitsTerrain(a, b, 3) >= 0) || routeHits(M.world, [a, b], { radius: 3, alt: 'given' }).length > 0;
      if (!blocked) break;
      a.y += 5; b.y += 5;
    }
  }
}
const inside = (pts, margin) => pts.filter(p => Math.hypot(p.x, p.z) <= LAYOUT.playRadius - margin);
/** n rings along a named route of the map, from `from` to `to` (fractions of its length), `agl` over the ground. */
function alongRoute(M, name, o) {
  let pts = M.route(name);
  if (!pts || pts.length < 2) return [];
  pts = inside(pts, o.margin ?? 140);
  if (pts.length < 2) return [];
  if (o.reverse) pts = pts.slice().reverse();
  const path = M.path(pts), L = path.length, out = [];
  const a = (o.from ?? 0) * L, b = (o.to ?? 1) * L;
  for (let i = 0; i < o.n; i++) {
    const s = a + (b - a) * (i / Math.max(1, o.n - 1));
    const p = path.sample(Math.min(L - 0.01, Math.max(0.01, s)), new THREE.Vector3());
    const agl = Array.isArray(o.agl) ? o.agl[i % o.agl.length] : o.agl;
    const h = path.heading(Math.min(L - 0.5, Math.max(0.5, s)));
    if (o.side) { p.x += Math.cos(h) * o.side; p.z -= Math.sin(h) * o.side; }
    p.y = ground(p.x, p.z) + agl;
    out.push({ pos: p, yaw: h });
  }
  return out;
}
/** A closed loop through the map's landmarks: `laps` times round, each leg's ring a little off the landmark. */
function circuit(M, names, o) {
  const pts = [];
  for (const n of names) {
    const l = M.landmark(n);
    if (!l) continue;
    // pull each point 18% of the way to the map centre: a landmark is often a building or a cliff
    pts.push(new THREE.Vector3(l.x * 0.82, 0, l.z * 0.82));
  }
  if (pts.length < 3) return [];
  // a long leg gets a ring halfway, so the next ring is never far out of sight
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if (a.distanceTo(b) > 560) { pts.splice(i + 1, 0, a.clone().lerp(b, 0.5)); i++; }
  }
  const loop = [], laps = o.laps || 1;
  for (let k = 0; k < laps; k++) for (let i = 0; i < pts.length; i++) loop.push(pts[i]);
  loop.push(pts[0]);
  return loop.map((p, i) => {
    const q = loop[i + 1] || loop[1], prev = loop[i - 1] || loop[loop.length - 2];
    const dx = q.x - prev.x, dz = q.z - prev.z;
    const pos = p.clone(); pos.y = ground(pos.x, pos.z) + o.agl[i % o.agl.length];
    return { pos, yaw: Math.atan2(dx, dz) };
  });
}

// ===================================================================== ghosts (your best run, kept in the browser)
const GHOST_KEY = 'tinhawk-race-ghosts';
const GHOST_DT = 0.1;
function ghostStorage() { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } }
function readGhosts() { try { const s = ghostStorage(); const d = s && JSON.parse(s.getItem(GHOST_KEY) || '{}'); return d && typeof d === 'object' && !Array.isArray(d) ? d : {}; } catch { return {}; } }
/** The stored best run of a race: { time, splits[], p: [x, y, z, ...] in tenths of a metre every 0.1 s } or null. */
export function loadGhost(id) {
  const g = readGhosts()[id];
  return g && typeof g.time === 'number' && Array.isArray(g.splits) && Array.isArray(g.p) && g.p.length >= 6 ? g : null;
}
function saveGhost(id, g) {
  const s = ghostStorage(); if (!s) return;
  const all = readGhosts(); all[id] = g;
  try { s.setItem(GHOST_KEY, JSON.stringify(all)); } catch { /* full or private mode: the time is still recorded */ }
}
function ghostMesh() {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: 0x8fe3ff, transparent: true, opacity: 0.55, depthWrite: false });
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.28, 1.1), mat);
  g.add(body);
  for (const [x, z] of [[-0.75, -0.75], [0.75, -0.75], [-0.75, 0.75], [0.75, 0.75]]) {
    const rotor = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.07, 6, 16), mat);
    rotor.rotation.x = Math.PI / 2; rotor.position.set(x, 0.12, z); g.add(rotor);
  }
  const glow = new THREE.Mesh(new THREE.SphereGeometry(0.55, 10, 8), new THREE.MeshBasicMaterial({ color: 0xd8f6ff, transparent: true, opacity: 0.35, depthWrite: false }));
  g.add(glow);
  g.userData.ghost = true;
  return g;
}
const _g = new THREE.Vector3(), _h = new THREE.Vector3();
function ghostAt(g, t, out) {
  const n = g.p.length / 3, f = t / GHOST_DT, i = Math.min(n - 2, Math.max(0, Math.floor(f))), u = Math.min(1, Math.max(0, f - i));
  _g.set(g.p[i * 3], g.p[i * 3 + 1], g.p[i * 3 + 2]); _h.set(g.p[i * 3 + 3], g.p[i * 3 + 4], g.p[i * 3 + 5]);
  return out.lerpVectors(_g, _h, u).multiplyScalar(0.1);
}

// ===================================================================== races
/**
 * A race definition. spec: { n, name, tagline, conditions, build(M) -> [{ pos, yaw }], radius, agl, times: [b, s, g], about }
 */
function makeRace(mapId, n, spec) {
  const id = `r${MAPS[mapId].letter}${n}`;
  const [tb, ts, tg] = spec.times;
  const def = {
    ...BASE, kind: 'race', id, index: n, map: mapId, name: spec.name, tagline: spec.tagline,
    rule: 'Rings in order: the clock runs from ring 1',
    conditions: spec.conditions, pads: ['pad-a', 'pad-b', 'pad-c'], limit: spec.limit || 300, limitWarn: 30, airframes: 1,
    timeWeight: 3, raceTimes: spec.times,
    medalLines: { bronze: raceClock(tb), silver: raceClock(ts), gold: raceClock(tg) },
    briefing: [spec.about, 'The clock starts when you pass ring 1 and stops at the last one. Only the lit ring counts: miss one and you turn back for it. Your best run flies beside you as a ghost.'],
    rules: { win: 'fly every ring in order', lose: ['the airframe is lost'], length: spec.length || 'about a minute' },
    objectives: [{ id: 'rings', text: 'All rings in order', kind: 'primary', total: 0 }, { id: 'silver', text: `Finish inside ${raceClock(ts)}`, kind: 'bonus' }],
    rateTime: M => ({ label: 'Race time', frac: M.vars.courseT == null ? 0 : clamp01((tb - M.vars.courseT) / (tb - tg * 0.95)), tip: 'Carry your speed: line up the next ring before you reach this one.' }),
    stat: M => (M.vars.courseT != null ? raceClock(M.vars.courseT) : `${M.vars.rings || 0}/${M.vars.total || 0} rings`),
    bestOf: M => (M.vars.courseT != null ? { value: +M.vars.courseT.toFixed(2), low: true } : null),
    medalOf(M) { const t = M.vars.courseT; if (t == null) return null; return t <= tg ? 'gold' : t <= ts ? 'silver' : t <= tb ? 'bronze' : null; },
    tips: { airframes: 'Slow down for the tight turns: a ring is worth nothing if you clip the bank after it.', time: 'Out of time: the lit ring is the only one that counts.' },
    setup(M) {
      let rings = [];
      try { rings = spec.build(M) || []; } catch (err) { console.error('[race] build', err); rings = []; }
      const r = spec.radius || 11;
      rings = rings.map(g => ({ pos: settle(M, g.pos, g.yaw, r, spec.agl ?? 8), yaw: g.yaw }));
      clearLegs(M, rings, !!spec.overland);   // a river or gorge course follows its trench round the bends: only solid things count there
      M.vars.total = rings.length;
      M.vars.ringPos = rings.map(g => g.pos);
      const o = M.game.mission?.objectives?.find(x => x.id === 'rings');
      if (o) { o.total = rings.length; o.count = `0/${rings.length}`; o.progress = 0; }
      rings.forEach((g, i) => M.gate(`${id}-${i + 1}`, g.pos, { radius: r, yaw: g.yaw, label: i === rings.length - 1 ? 'FINISH' : `${i + 1}`, index: i, ordered: true }));
      // the launch pads nearest ring 1 (forward pads too), the nearest first; a repeater every few rings keeps the link up
      if (rings.length) {
        const first = rings[0].pos, all = [...(M.world?.allPads || [])].filter(p => p && p.pos);
        if (all.length) {
          const near = all.slice().sort((a, b) => Math.hypot(a.pos.x - first.x, a.pos.z - first.z) - Math.hypot(b.pos.x - first.x, b.pos.z - first.z)).slice(0, 3);
          M.world.setActivePads?.(near.map(p => p.id));
          for (const p of near) if (p.forward) M.signalSource(p.pos, 950, `${p.name} repeater`);
        }
        for (let i = 0; i < rings.length; i += 3) M.signalSource(rings[i].pos, 750, 'Course repeater');
      }
      M.vars.ghost = loadGhost(id);
      M.vars.track = [];
      M.vars.splits = [];
      M.stopwatch?.(rings.length ? `TO RING 1 ${raceClock(0)}` : 'NO COURSE');
    },
    prelaunch(M) {
      const g = M.vars.ghost;
      M.say(g ? `Needle, ${spec.name}. Best ${raceClock(g.time)}. Your ghost flies with you.` : `Needle, ${spec.name}. ${M.vars.total} rings. Clock starts at ring 1.`);
    },
    update(M) {
      const v = M.vars;
      if (!v.total) { if (M.time > 3 && !v.noCourse) { v.noCourse = true; M.fail('objective', 'The course could not be laid on this map.'); } return; }
      const t = v.t0 != null ? (v.courseT ?? M.time - v.t0) : 0;
      // the clock on the display, with the last split for a few seconds
      const split = v.splitShow != null && M.time - v.splitAt < 3 ? `  ${signed(v.splitShow)}` : '';
      M.stopwatch?.(v.t0 == null ? `TO RING 1 ${raceClock(0)}` : `${v.courseT != null ? 'FINISH' : 'RACE'} ${raceClock(t)}${split}`);
      if (v.t0 == null || v.courseT != null) return;
      // record this run for the ghost, every 0.1 s of the clock
      const p = M.player;
      if (p && p.pos && t >= v.track.length / 3 * GHOST_DT) v.track.push(Math.round(p.pos.x * 10), Math.round(p.pos.y * 10), Math.round(p.pos.z * 10));
      // the ghost flies the stored best line on the same clock
      const g = v.ghost;
      if (g && M.game.scene) {
        if (!v.ghostMesh) v.ghostMesh = M.own?.(ghostMesh()) || null;
        if (v.ghostMesh) {
          const on = t <= g.time + 0.5;
          v.ghostMesh.visible = on;
          if (on) { ghostAt(g, Math.min(t, g.time), v.ghostMesh.position); v.ghostMesh.rotation.y += 0.05; }
        }
      }
    },
    on: {
      gate(M, gate) {
        const v = M.vars;
        if (!gate || !String(gate.id).startsWith(`${id}-`)) return;
        const n = v.rings = (v.rings || 0) + 1;
        if (n === 1) { v.t0 = M.time; v.track = []; }
        const t = M.time - v.t0;
        v.splits.push(+t.toFixed(2));
        M.progress('rings', n, v.total);
        const best = v.ghost?.splits?.[n - 1];
        if (n > 1 && best != null) { v.splitShow = t - best; v.splitAt = M.time; }
        if (n < v.total) return;
        v.courseT = t;
        const p = M.player;
        if (p?.pos) v.track.push(Math.round(p.pos.x * 10), Math.round(p.pos.y * 10), Math.round(p.pos.z * 10));
        const prev = v.ghost;
        if (!prev || t < prev.time) {
          saveGhost(id, { time: +t.toFixed(2), splits: v.splits.slice(), p: v.track.slice(), date: new Date().toISOString().slice(0, 10) });
          M.say(prev ? `${raceClock(t)}. New best by ${(prev.time - t).toFixed(1)} s!` : `${raceClock(t)}. That is your time to beat.`, 'good');
        } else M.say(`${raceClock(t)}. Best is still ${raceClock(prev.time)}.`, 'info');
        if (t <= ts) M.done('silver');
        M.done('rings');
        M.win('complete');
      },
    },
    phases: [{ id: 'race', name: 'Race', done: M => M.isDone('rings') }],
    finalize(M, ok) { if (ok && M.isOpen('silver') && M.vars.courseT != null && M.vars.courseT <= ts) M.done('silver'); },
    medalPoints: [3000, 4000],
  };
  return def;
}

/** The four courses of a map: river, gorge, road and a circuit round the sites. */
function racesFor(mapId) {
  const m = MAPS[mapId], coast = mapId === 'coast';
  return [
    makeRace(mapId, 1, {
      name: m.names[0], tagline: `Low and fast down ${m.river}`, conditions: coast ? 'day' : 'dawn', radius: 10, agl: 7,
      about: `Ten rings down ${m.river}, a few metres over the water between the banks. Stay low: the next ring is always round the next bend.`,
      build: M => alongRoute(M, 'river', { n: 10, agl: [7, 9, 8, 10], from: 0.04, to: coast ? 0.96 : 0.9, margin: 160 }),
      times: coast ? [54, 42, 37.5] : [94, 72, 64.5],
    }),
    makeRace(mapId, 2, {
      name: m.names[1], tagline: 'Up the gorge, turn at the top, back down', conditions: coast ? 'clear' : 'day', radius: 11, agl: 10,
      about: `Up ${m.gorge} on one side of the floor, a hard turn at the top, and back down the other side to the mouth: twelve rings between the walls.`,
      build: M => [...alongRoute(M, 'gorge', { n: 6, agl: [10, 13, 11], from: 0.02, to: 0.92, margin: 90, side: -11 }),
        ...alongRoute(M, 'gorge', { n: 6, agl: [16, 12, 14], from: 0.15, to: 0.98, margin: 90, side: -11, reverse: true })],
      times: coast ? [90, 71, 63] : [62.5, 51, 45.5],
    }),
    makeRace(mapId, 3, {
      name: m.names[2], tagline: `Over the road, through ${m.village}`, conditions: coast ? 'day' : 'clear', radius: 12, agl: 22, overland: true,
      about: `Ten rings along ${m.road}, over the traffic and the rooftops of ${m.village}. Some rings sit high to clear the houses: watch the height.`,
      build: M => alongRoute(M, 'convoy', { n: 10, agl: [24, 27], from: 0.03, to: 0.97, margin: 140 }),
      times: coast ? [106, 76, 63.5] : [66, 52, 46.5],
    }),
    makeRace(mapId, 4, {
      name: m.names[3], tagline: 'Two laps round every site', conditions: coast ? 'clear' : 'day', radius: 14, agl: 30, length: 'about three minutes', overland: true,
      about: `Two laps round the map: ${coast ? 'the town, the harbour mouth, the terminal, the creek bridge, the Wyke and Corran Head' : 'the village, the bridge, the power station, the gorge mouth, the lake and Relay Hill'}. Long straights: boost between the rings.`,
      build: M => circuit(M, m.circuit, { laps: 2, agl: [30, 36, 28, 40] }),
      times: coast ? [285, 200, 162] : [233, 170, 146], limit: 420,
    }),
  ];
}

// ===================================================================== arcade
const SECTORS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const SITES = ['village', 'plant', 'relay'];
const medalByScore = lines => M => { const v = M.vars.score || 0; return v >= lines[2] ? 'gold' : v >= lines[1] ? 'silver' : v >= lines[0] ? 'bronze' : null; };
const byScoreFrac = (lines, label, tip) => M => ({ label, frac: clamp01((M.vars.score || 0) / lines[2]), tip });

function blitz(mapId) {
  const lines = [500, 1500, 3000];
  return {
    ...BASE, kind: 'arcade', id: `a${MAPS[mapId].letter}1`, index: 1, map: mapId, name: 'Blitz', tagline: 'Three minutes, raiders from every side',
    rule: 'Kills inside 5 s of each other chain up to x5',
    conditions: 'day', pads: ['pad-a', 'pad-b', 'pad-c'], airframes: 3, limit: 0,
    scoreMedals: lines, medalLines: { bronze: `${fmtN(lines[0])} pts`, silver: `${fmtN(lines[1])} pts`, gold: `${fmtN(lines[2])} pts` },
    briefing: ['Raiders pour in from every side for three minutes, more of them as the clock runs down. The sites cannot fall: this is about points.',
      'A kill is 100 points times your chain. Down the next one within five seconds and the chain climbs, up to x5. A raider that reaches a site breaks the chain.'],
    rules: { win: 'last the three minutes', lose: ['all three airframes lost'], length: '3 minutes' },
    objectives: [{ id: 'run', text: 'Last the three minutes', kind: 'primary' }, { id: 'x5', text: 'Reach a x5 chain', kind: 'bonus' }],
    rateTime: byScoreFrac(lines, 'Points', 'Keep the chain going: go straight from one kill to the next.'),
    stat: M => `${fmtN(M.vars.score)} pts, ${M.vars.kills || 0} down`,
    bestOf: M => ({ value: M.vars.score || 0, low: false }),
    medalOf: medalByScore(lines),
    tips: { airframes: 'Three drones for three minutes: pull up after every hit and keep clear of the ground.' },
    prelaunch(M) { M.say('Needle, Blitz. Three minutes. Chain your kills.'); },
    phases: [{ id: 'blitz', name: 'Blitz',
      enter(M) {
        M.vars.score = 0; M.vars.chain = 0; M.vars.kills = 0; M.vars.last = -99; M.vars.next = M.time; M.vars.wave = 0;
        M.timer('BLITZ', 180, { warn: 20, onExpire: M2 => { M2.done('run'); M2.win('complete'); } });
        M.say('Clock is running. Raiders inbound.', 'warn');
      },
      update(M) {
        const v = M.vars, el = 180 - (M.clock?.seconds ?? 180);
        if (M.clock) M.clock.text = `BLITZ ${mmss(Math.ceil(M.clock.seconds))}  x${Math.max(1, v.chain)}  ${fmtN(v.score)}`;
        const cap = 7 + Math.floor(el / 30) * 2;
        if (M.time < v.next || M.alive('blitz') >= cap) return;
        v.wave++;
        const site = SITES[v.wave % 3], sector = M.pick(SECTORS);
        const kinds = ['scout', 'swarmlet', 'scout', 'kamikaze'];
        if (el > 50) kinds.push('bomber', 'delta');
        if (el > 100) kinds.push('splitter', 'hunter', 'screamer');
        const type = M.pick(kinds);
        const count = type === 'swarmlet' ? 4 : type === 'delta' ? 3 : type === 'scout' ? 2 : 1;
        M.spawn({ type, count, sector, target: type === 'hunter' ? null : site, radius: 480, tag: 'blitz', alt: [40, 80], interval: type === 'delta' ? 0 : 0.8, squad: type === 'delta' ? `delta${v.wave}` : undefined, spread: 30, fixed: true, skill: 0.35 + el / 600 });
        v.next = M.time + Math.max(2, 5 - el / 45);
      },
    }],
    on: {
      'enemy:killed'(M, p) {
        if (p?.enemy?.tag !== 'blitz') return;
        const v = M.vars;
        if (notKill(p) || p.byPlayer === false) { if (p.cause === 'impact' && v.chain > 1) { v.chain = 0; M.say('Chain broken: one got through.', 'warn'); } return; }
        v.chain = M.time - v.last <= 5 ? Math.min(5, v.chain + 1) : 1;
        v.last = M.time; v.kills++;
        v.score += 100 * v.chain;
        if (v.chain === 5 && M.isOpen('x5')) { M.done('x5'); M.say('Chain x5! Keep it going.', 'good'); }
      },
    },
  };
}

function pursuit(mapId) {
  const lines = [2, 4, 7];
  const ROUTES = ['river', 'gorge', 'convoy', 'east', 'lakeside', 'gorgeTrack', 'headland', 'post'];
  function launch(M) {
    const v = M.vars;
    const names = ROUTES.filter(n => { const r = M.route(n); return r && r.length > 2; });
    if (!names.length) return;
    // prefer a route that passes within 500 m of you (not the last one used): the runner comes through your part of the map
    const me = M.player?.pos;
    const near = names.filter(n => n !== v.lastRoute && me && M.path(M.route(n)).points.some(p => Math.hypot(p.x - me.x, p.z - me.z) < 500));
    const name = near.length ? M.pick(near) : M.pick(names.length > 1 ? names.filter(x => x !== v.lastRoute) : names);
    v.lastRoute = name;
    let pts = M.route(name).filter(p => Math.hypot(p.x, p.z) <= LAYOUT.playRadius - 60);
    if (pts.length < 2) return;
    if (M.rng() < 0.5) pts = pts.slice().reverse();
    // a run of about 900 m that starts some 350 m before the point of the route nearest you and runs on past it
    const path = M.path(pts), L = path.length, run = Math.min(L, 900);
    const sp = me ? path.project(me) : L / 2, s0 = Math.max(0, Math.min(L - run, sp - 350));
    const cut = [];
    for (let s = s0; s <= s0 + run + 1e-6; s += 30) cut.push(path.sample(Math.min(L, s), new THREE.Vector3()));
    if (cut.length < 3) return;
    pts = cut.map(p => new THREE.Vector3(p.x, ground(p.x, p.z) + 14, p.z));
    const route = M.safeRoute(pts, { name: `runner${v.sent}`, radius: 2, alt: 'given', maxShift: 30 });
    v.sent++;
    M.spawn({ type: 'courier', count: 1, route, tag: 'runner', delay: 1.5, skill: Math.min(0.6, 0.2 + v.caught * 0.04), fixed: true,
      onSpawn(M2, e) {
        // slower than you at first (catchable without boost), a little quicker with every catch
        if (e.def?.cruiseOver != null) e.def = { ...e.def, cruiseOver: Math.min(-3, -10 + M2.vars.caught) };
        M2.marker(`runner${e.id ?? M2.vars.sent}`, 'objective', e.pos, 'RUNNER', { follow: e });
      } });
    M.say(`Runner on the ${name === 'convoy' || name === 'east' ? 'road' : name === 'river' ? 'water' : name === 'gorge' || name === 'gorgeTrack' ? 'gorge' : 'move'}. Cut it off.`, 'warn');
  }
  function gone(M, e, caught) {
    const v = M.vars;
    if (!e || v.seen.has(e)) return;
    v.seen.add(e);
    if (e.id != null) M.unmark(`runner${e.id}`);
    if (caught) {
      v.caught++; v.score = v.caught;
      if (M.clock) M.clock.seconds = Math.min(180, M.clock.seconds + 25);
      M.progress('catch', v.caught, 2);
      if (v.caught === 2) M.done('catch');
      M.say(`Caught! ${v.caught} down. Plus 25 seconds.`, 'good');
    } else {
      v.escaped++;
      if (M.isOpen('clean')) M.failObjective('clean');
      if (v.escaped >= 3) { end(M); return; }
      M.say(`One got away. ${3 - v.escaped} more and it is over.`, 'bad');
    }
    // keep one runner out (two once you have caught four), the next a moment later
    const want = v.caught >= 4 ? 2 : 1;
    M.after(2, M2 => { if (M2.alive('runner') < want) launch(M2); if (want === 2 && M2.alive('runner') < want) M2.after(4, M3 => { if (M3.alive('runner') < 2) launch(M3); }); });
  }
  function end(M) {
    if (M.vars.ended) return;
    M.vars.ended = true;
    if (M.vars.caught >= 2) M.win('complete'); else M.fail('escaped', `${M.vars.caught} caught. Two had to fall.`);
  }
  return {
    ...BASE, kind: 'arcade', id: `a${MAPS[mapId].letter}2`, index: 2, map: mapId, name: 'Pursuit', tagline: 'Runners on every route: cut them off',
    rule: 'Each catch adds 25 s. Three escapes end it',
    conditions: 'day', pads: ['pad-a', 'pad-b', 'pad-c'], airframes: 3, limit: 0,
    scoreMedals: lines, medalLines: { bronze: `${lines[0]} caught`, silver: `${lines[1]} caught`, gold: `${lines[2]} caught` },
    briefing: ['Couriers break out along the routes of the map: the water, the gorge, the roads. Each one runs for the far end. Ram it before it gets there.',
      'You start with two minutes. Every catch adds 25 seconds. Three escapes, or the clock reaching zero, ends the pursuit. After four catches they come in pairs.'],
    rules: { win: 'catch at least two runners', lose: ['the pursuit ends with fewer than two caught', 'all three airframes lost'], length: 'two to five minutes' },
    objectives: [{ id: 'catch', text: 'Catch 2 runners', kind: 'primary', total: 2 }, { id: 'clean', text: 'Let none escape', kind: 'bonus' }],
    rateTime: byScoreFrac(lines, 'Catches', 'Fly to where the route is going, not where the runner is.'),
    stat: M => `${M.vars.caught || 0} caught, ${M.vars.escaped || 0} escaped`,
    bestOf: M => ({ value: M.vars.caught || 0, low: false }),
    medalOf: medalByScore(lines),
    tips: { escaped: 'Do not tail a runner: cut across and meet it head-on, boosting into the hit.', airframes: 'Runners hug the ground: pull up as soon as you hit.' },
    prelaunch(M) { M.say('Needle, Pursuit. Runners incoming. Every catch buys time.'); },
    phases: [{ id: 'pursuit', name: 'Pursuit',
      enter(M) {
        Object.assign(M.vars, { caught: 0, escaped: 0, sent: 0, score: 0, seen: new Set() });
        M.timer('PURSUIT', 120, { warn: 15, onExpire: M2 => end(M2) });
        launch(M);
      },
      update(M) {
        if (M.clock) M.clock.text = `PURSUIT ${mmss(Math.ceil(M.clock.seconds))}  ${M.vars.caught} CAUGHT`;
        if (!M.vars.ended && M.alive('runner') === 0 && M.pending('runner') === 0 && M.time - (M.vars.idle ?? M.time) > 4) { M.vars.idle = null; launch(M); }
        else if (M.alive('runner') === 0) M.vars.idle = M.vars.idle ?? M.time; else M.vars.idle = null;
      },
    }],
    on: {
      'enemy:killed'(M, p) { if (p?.enemy?.tag === 'runner') gone(M, p.enemy, !notKill(p)); },
      'enemy:escaped'(M, p) { if (p?.enemy?.tag === 'runner') gone(M, p.enemy, false); },
      'player:destroyed'(M) { if (M.losses >= 3 && M.vars.caught >= 2 && !M.vars.ended) { M.vars.ended = true; M.win('complete'); } },
    },
  };
}

function duel(mapId) {
  const lines = [2, 4, 7];
  function send(M) {
    const v = M.vars, k = v.sent++;
    const two = v.kills >= 5;
    M.spawn({ type: 'hunter', count: two ? 2 : 1, sector: M.pick(SECTORS), radius: 600, tag: 'duel', alt: [60, 110], interval: 3, fixed: true, skill: Math.min(0.95, 0.25 + k * 0.07) });
    M.say(two ? 'Two hunters, Needle. Split them up.' : k === 0 ? 'First hunter is out. It is coming for you.' : `Hunter ${k + 1}. Sharper than the last.`, 'warn');
  }
  return {
    ...BASE, kind: 'arcade', id: `a${MAPS[mapId].letter}3`, index: 3, map: mapId, name: 'Duel', tagline: 'Hunters come for you, one at a time',
    rule: 'Four minutes, no sites: you or the hunters',
    conditions: 'clear', pads: ['pad-a', 'pad-b', 'pad-c'], airframes: 3, limit: 0,
    scoreMedals: lines, medalLines: { bronze: `${lines[0]} hunters`, silver: `${lines[1]} hunters`, gold: `${lines[2]} hunters` },
    briefing: ['Hunters lock on to you and dive. Each one you down is followed by a sharper one; from the sixth they come in pairs.',
      'When the lock tone speeds up, break hard. Make it miss, then ram it while it climbs away. Four minutes and three airframes: the duel ends when either runs out.'],
    rules: { win: 'down at least two hunters', lose: ['all three airframes lost before two hunters are down', 'fewer than two down when the clock ends'], length: '4 minutes' },
    objectives: [{ id: 'kills', text: 'Down 2 hunters', kind: 'primary', total: 2 }, { id: 'clean', text: 'Down 2 without a loss', kind: 'bonus' }],
    rateTime: byScoreFrac(lines, 'Hunters', 'Break when the tone speeds up, then hit it from behind as it climbs out.'),
    stat: M => `${M.vars.kills || 0} hunters down`,
    bestOf: M => ({ value: M.vars.kills || 0, low: false }),
    medalOf: medalByScore(lines),
    tips: { airframes: 'Break hard when the lock tone speeds up: a hunter that misses climbs away slowly.' },
    prelaunch(M) { M.say('Needle, Duel. Hunters only. They are coming for you.'); },
    phases: [{ id: 'duel', name: 'Duel',
      enter(M) {
        Object.assign(M.vars, { kills: 0, sent: 0, score: 0 });
        M.timer('DUEL', 240, { warn: 20, onExpire: M2 => { if (M2.vars.kills >= 2) M2.win('complete'); else M2.fail('objective', `${M2.vars.kills} hunter${M2.vars.kills === 1 ? '' : 's'} down. Two had to fall.`); } });
        M.after(3, send);
      },
      update(M) { if (M.clock) M.clock.text = `DUEL ${mmss(Math.ceil(M.clock.seconds))}  ${M.vars.kills} DOWN`; },
    }],
    on: {
      'enemy:killed'(M, p) {
        if (p?.enemy?.tag !== 'duel' || notKill(p) || p.byPlayer === false) return;
        const v = M.vars; v.kills++; v.score = v.kills;
        M.progress('kills', v.kills, 2);
        if (v.kills === 2) { M.done('kills'); if (M.losses === 0) M.done('clean'); }
        if (M.alive('duel') === 0) M.after(4, send);
      },
      'player:destroyed'(M) {
        if (M.isOpen('clean')) M.failObjective('clean');
        if (M.losses >= 3 && M.vars.kills >= 2) M.win('complete');
      },
    },
  };
}

function freeFlight(mapId) {
  return {
    ...BASE, kind: 'arcade', id: `a${MAPS[mapId].letter}4`, index: 4, map: mapId, name: 'Free Flight', tagline: 'No enemies, no clock: just fly',
    rule: 'Nothing to defend. Land on a pad to finish',
    conditions: mapId === 'coast' ? 'clear' : 'day', pads: ['pad-a', 'pad-b', 'pad-c'], airframes: Infinity, limit: 0,
    scoreMedals: null, medalLines: null,
    briefing: ['The map is yours. Learn the lines: under the bridges, down the water, up the gorge, between the rooftops. Piloting bonuses still count.',
      'Crashes cost nothing here: you launch again from the pad. Land on any pad after at least twenty seconds in the air to end the flight and see your bonuses.'],
    rules: { win: 'land on a pad when you are done', lose: ['nothing: crash as often as you like'], length: 'as long as you like' },
    objectives: [{ id: 'fly', text: 'Fly, then land on a pad', kind: 'primary' }, { id: 'bonus5', text: 'Earn 5 piloting bonuses', kind: 'bonus', total: 5 }],
    rateTime: M => ({ label: 'Bonuses', frac: clamp01((M.vars.bonuses || 0) / 10), tip: 'Fly the signature lines: under the bridge, the trench, the gorge.' }),
    stat: M => `${M.vars.bonuses || 0} bonuses in ${mmss(M.flightTime)}`,
    bestOf: M => ({ value: M.vars.bonuses || 0, low: false }),
    medalOf: () => null,
    prelaunch(M) { M.say('Needle, free flight. Nothing out there but you. Enjoy it.'); },
    phases: [{ id: 'free', name: 'Free flight',
      enter(M) { M.vars.bonuses = M.vars.bonuses || 0; },
      update(M) { M.stopwatch?.(`FREE FLIGHT ${mmss(M.flightTime)}  ${M.vars.bonuses} BONUSES`); },
    }],
    on: {
      'skill:bonus'(M) { const n = M.vars.bonuses = (M.vars.bonuses || 0) + 1; M.progress('bonus5', Math.min(5, n), 5); if (n === 5 && M.isOpen('bonus5')) M.done('bonus5'); },
      'player:landed'(M, p) { if (p?.pad && M.flightTime >= 20 && M.time > 25) { M.done('fly'); M.win('complete'); } },
    },
  };
}

/** The six salvos: [type, count, sector offset in degrees from the salvo's bearing, delay s, skill]. */
export const SALVOS = [
  [['delta', 3, 0, 0, 0.1]],
  [['delta', 4, 0, 0, 0.2], ['screamer', 1, 70, 14, 0.3]],
  [['spotter', 1, 180, 0, 0.3], ['delta', 3, 0, 8, 0.25], ['lance', 1, -80, 4, 0.3]],
  [['longbow', 1, 0, 0, 0.3], ['delta', 3, 120, 12, 0.3], ['screamer', 1, -100, 30, 0.4]],
  [['delta', 3, 0, 0, 0.35], ['delta', 3, 120, 20, 0.35], ['lance', 1, 70, 10, 0.4]],
  [['longbow', 1, 90, 0, 0.5], ['spotter', 1, 200, 0, 0.5], ['delta', 5, 0, 8, 0.4], ['lance', 2, -90, 16, 0.5], ['screamer', 2, 180, 34, 0.5]],
];
function salvo(mapId) {
  const lines = [1500, 3500, 5000], MAX = 15, TIME = 120;
  const text = M => `SALVO ${Math.max(1, M.vars.n)}/${SALVOS.length}  HITS ${M.vars.hits}/${MAX}  ${fmtN(M.vars.score)}`;
  const bombs = M => M.game.enemies?.list?.some(e => e.alive && e.type === 'arrow');
  /** Overrun or out of airframes: the run still counts with enough points on the board. */
  function end(M, why) { if (M.vars.score >= lines[0]) { M.done('score'); M.win('complete'); } else M.fail('objective', `${why} ${fmtN(lines[0])} points were needed.`); }
  function send(M) {
    const v = M.vars, i = v.n++, base = M.pick([0, 45, 90, 135, 180, 225, 270, 315]);
    v.sentAt = M.time; v.through = v.hits; v.waiting = false;
    SALVOS[i].forEach(([type, count, off, delay, skill], k) => M.spawn({ type, count, sector: (base + off + 360) % 360, target: type === 'delta' ? undefined : SITES[(i + k) % 2], radius: 1100, tag: 'salvo', alt: [70, 110],
      delay, interval: type === 'delta' ? 0 : 5, spread: type === 'delta' ? 24 : 40, squad: type === 'delta' ? `salvo${i}-${k}` : undefined, fixed: true, skill }));
    M.say(['First salvo: three deltas, close together. Hit the middle one.', 'Second salvo: four deltas, and a jet behind them. Meet the jet head-on.',
      'Third: a spotter is calling them in. Down it, and take the lance from above.', 'Fourth: a longbow is standing off with glide bombs. Go out and get it.',
      'Fifth: two flights of deltas from two sides.', 'Last salvo. That is everything they have.'][i], 'warn');
  }
  return {
    ...BASE, kind: 'arcade', id: `a${MAPS[mapId].letter}5`, index: 5, map: mapId, name: 'Salvo', tagline: 'Six salvos of long-range attack drones',
    rule: `Six salvos. ${MAX} hits on the sites end it`,
    conditions: 'day', pads: ['pad-a', 'pad-b', 'pad-c'], airframes: 3, limit: 0,
    scoreMedals: lines, medalLines: { bronze: `${fmtN(lines[0])} pts`, silver: `${fmtN(lines[1])} pts`, gold: `${fmtN(lines[2])} pts` },
    briefing: ['Six salvos of long-range drones: deltas in formation, jets, lances that circle and drop, a spotter that calls them in, and a longbow that throws glide bombs from half a kilometre out.',
      'Deltas carry big warheads: ram the one in the middle and it takes its neighbours, each worth more than the last. A salvo with nothing through is a bonus.'],
    rules: { win: `score ${fmtN(lines[0])} before the salvos or the sites run out`, lose: [`${MAX} hits on the sites`, 'three airframes lost'], length: '5 to 8 minutes' },
    objectives: [{ id: 'score', text: `Score ${fmtN(lines[0])} points`, kind: 'primary' }, { id: 'hold', text: 'See off all six salvos', kind: 'bonus', total: SALVOS.length }, { id: 'few', text: 'Let no more than five through', kind: 'bonus' }],
    rateTime: byScoreFrac(lines, 'Points', 'Take the deltas in the middle: one ram can bring down the whole formation.'),
    stat: M => `${fmtN(M.vars.score)} pts, ${M.vars.hits || 0} through`,
    bestOf: M => ({ value: M.vars.score || 0, low: false }),
    medalOf: medalByScore(lines),
    tips: { airframes: 'You have three drones for six salvos: pit on a pad between them.', objective: 'Too many got through. Meet each salvo well out from the sites, and go for the middle of a formation.' },
    prelaunch(M) { M.say('Needle, Salvo. Six of them, all long range. Keep them off the sites.'); },
    phases: [{ id: 'salvo', name: 'Salvo',
      enter(M) { Object.assign(M.vars, { score: 0, hits: 0, n: 0, kills: 0, through: 0, waiting: true, nextAt: M.time + 3 }); },
      update(M) {
        const v = M.vars;
        M.stopwatch?.(text(M));
        if (v.score >= lines[0] && M.isOpen('score')) { M.done('score'); M.say('That is a medal on the board. Everything from here is extra.', 'good'); }
        if (v.waiting) { if (M.time >= v.nextAt) send(M); return; }
        const late = M.time - v.sentAt > TIME;
        if (!late && (M.pending('salvo') || M.alive('salvo') || bombs(M))) return;
        if (late) M.despawn('salvo');                            // the last ones run dry and turn for home
        M.progress('hold', v.n, SALVOS.length);
        if (v.hits === v.through) { v.score += 250; M.say(`Salvo ${v.n}: nothing through. 250 bonus.`, 'good'); }
        if (v.n >= SALVOS.length) { if (v.hits <= 5) M.done('few'); end(M, 'All six salvos are through.'); return; }
        v.waiting = true; v.nextAt = M.time + 9;
      },
    }],
    on: {
      'enemy:killed'(M, p) {
        const e = p?.enemy, v = M.vars;
        if (!e || e.tag !== 'salvo' || !(v.n > 0)) return;
        if (p.cause === 'impact') {
          v.hits++;
          if (v.hits === 6 && M.isOpen('few')) M.failObjective('few');
          if (v.hits === MAX - 3) M.say(`${MAX - 3} through. Three more and it is over.`, 'warn');
          if (v.hits >= MAX) end(M, `${MAX} drones got through to the sites.`);
          return;
        }
        if (notKill(p) || p.byPlayer === false) return;
        v.kills++;
        v.score += e.def?.score || 100;
      },
      'warhead:chain'(M, p) {
        if (p?.enemy?.tag !== 'salvo') return;
        M.vars.score += 50 * p.down;                             // each further one in the same chain is worth more
        if (p.down === 3) M.say('Whole formation down in one!', 'good');
      },
      'player:destroyed'(M) { if (M.losses >= 3 && M.vars.score >= lines[0]) end(M, ''); },
    },
  };
}

registerMissions(RACES, [...racesFor('valley'), ...racesFor('coast')]);
registerMissions(ARCADE, [blitz('valley'), pursuit('valley'), duel('valley'), freeFlight('valley'), salvo('valley'), blitz('coast'), pursuit('coast'), duel('coast'), freeFlight('coast'), salvo('coast')]);
