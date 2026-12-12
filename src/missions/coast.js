// The Coast pack (k1..k6): six missions on the Gullhaven Coast map (map: 'coast'), each built on something the
// valley does not have: the harbour basin and breakwater, the sea arch, sea fog and the lighthouse, the freighter
// and its cranes, the coast road over Sallow Creek, and a sea approach. Same definition format and script API as
// the campaign (missions.js, director.js); registered into COAST. Opens once Static (M4) is completed.
//   k1 Harbour Lines    familiarisation: rings round the breakwater, through the sea arch, up the creek, scouts
//   k2 Fog Watch        sea fog, no radar: raiders come in low over the water, found by the light, the beacon, sound
//   k3 Unloading        the freighter at the quay and the terminal under bomber runs with decoys; thread the cranes
//   k4 Coast Road       convoy from Creek End over the bridge to the terminal; runners on the road, a hunter
//   k5 Lights Out       night: jammers smother Corran Head; clear them, restart the relay, hold the light
//   k6 Sea Carrier      a carrier comes round the breakwater on the sea route and parks over the basin
// Everything positional is computed at mission time from the loaded map (these only ever run on the coast).
import * as THREE from 'three';
import { heightAt, WATER_LEVEL } from '../world/terrain.js';
import { LAYOUT } from '../world/layout.js';
import { getMap } from '../world/maps/index.js';
import {
  COAST, registerMissions, v, notKill, pickAlive, polyLen, gentleScout, HARMLESS,
  HALT_LINES, GO_LINES, PUSH_LINES, escortNear, convoyAt,
} from './missions.js';

const NAME = { village: 'Gullhaven', plant: 'the terminal', relay: 'Corran Head', bridge: 'Sallow Creek Bridge' };
const SEA = [120, 240];                         // compass degrees of the open sea (south)
const overSea = (x, z, h) => v(x, Math.max(heightAt(x, z), WATER_LEVEL) + h, z);
const yawTo = (a, b) => Math.atan2(b.x - a.x, b.z - a.z);
const seaBearing = M => M.range(SEA[0], SEA[1]);
/** A ring at p, lifted in 4 m steps (up to 40 m) until its fly-through line is clear of buildings and terrain. */
function clearRing(M, p, yaw) {
  const q = p.clone();
  for (let k = 0; k < 10 && M.gateHits(q, yaw).length; k++) q.y += 4;
  return q;
}
function slowed(M, e, k = 0.85) { if (M.assist && e.def) e.def = { ...e.def, speed: (e.def.speed ?? 14) * k }; }


// ---------------------------------------------------------------- briefing-map geometry (menus.js reads
// def.mapRoutes / def.mapPoints, [x, z] points). Built from the coast definition itself, so it is right whichever
// map the page has loaded; the road and sea routes are named world routes (string form) where the plan builds them.
const CM = getMap('coast'), CL = CM?.layout || { sites: {}, pads: [], forwardPads: [] }, CF = CM?.features || {};
const site = id => (CL.sites[id] ? [CL.sites[id].x, CL.sites[id].z] : [0, 0]);
const padAt = id => { const p = [...(CL.pads || []), ...(CL.forwardPads || [])].find(q => q.id === id); return p ? [p.x, p.z] : [0, 0]; };
const MOLE_HEAD = CF.MOLE ? CF.MOLE[CF.MOLE.length - 1] : [74, 430], STACK_XZ = CF.STACK ? [CF.STACK.x, CF.STACK.z] : [-640, 745];
const BRIDGE_XZ = CL.bridge ? [CL.bridge.x, CL.bridge.z] : [712, 250];
const ARCH_XZ = CF.ARCH ? [CF.ARCH.a[0] + (CF.ARCH.b[0] - CF.ARCH.a[0]) * 0.65, CF.ARCH.a[1] + (CF.ARCH.b[1] - CF.ARCH.a[1]) * 0.65] : [-622, 711];
const LIGHT_XZ = [site('relay')[0] + 2, site('relay')[1] + 92];
const K1_RINGS = [['Basin', 40, 230], ['Mouth', 0, 380], ['Breakwater', MOLE_HEAD[0] + 10, MOLE_HEAD[1] + 90], ['Cliffs', -330, 640],
  ['Stack', STACK_XZ[0] + 10, STACK_XZ[1] + 95], ['Town', -100, 480], ['Creek', 700, 430], ['Bridge', BRIDGE_XZ[0], BRIDGE_XZ[1]], ['Up the creek', 724, 0]];
const seaRaid = (name, x, z, to) => ({ name, points: [[x, z], site(to)] });

// ===================================================================== k1. Harbour Lines
// From the Town quay: out through the harbour mouth, round the breakwater head, west under the cliffs and
// through the sea arch off Corran Head, east along the shore to the creek mouth, under Sallow Creek Bridge and up
// the creek. Then three slow scouts over the basin. Nothing shoots back.
/** The arch is a course ring when the scripted pilots can fly it (probe), else an optional bonus ring. */
const ARCH_IN_COURSE = globalThis.process?.env?.K1_ARCH === '1';
function harbourCourse(M) {
  const g = [];
  const mouth = M.landmark('harbourMouth') || v(0, 8, 380), head = M.landmark('breakwater') || v(74, 5, 430);
  g.push({ label: 'BASIN', pos: overSea(40, 230, 14) });
  g.push({ label: 'HARBOUR MOUTH', pos: overSea(mouth.x, mouth.z, 12) });
  g.push({ label: 'BREAKWATER HEAD', pos: overSea(head.x + 10, head.z + 90, 14) });
  g.push({ label: 'CLIFFS', pos: overSea(-330, 640, 26) });
  // round the sea stack off Corran Head, on its sea side (the arch itself is the optional line: see archRing)
  const st = M.landmarkData('stack'), sx = st?.pos?.x ?? -640, sz = st?.pos?.z ?? 745;
  const ar = ARCH_IN_COURSE ? archRing(M) : null;
  if (ar) {
    // the arch as a course ring, with a line-up ring 150 m short of it on its line
    g.push({ label: 'ARCH LINE-UP', pos: overSea(ar.pos.x - ar.ux * 150, ar.pos.z - ar.uz * 150, 13), yaw: ar.yaw, fixed: true });
    g.push({ label: 'SEA ARCH', pos: ar.pos, yaw: ar.yaw, radius: ar.radius, fixed: true });
  } else g.push({ label: 'ROUND THE STACK', pos: overSea(sx + 10, sz + 95, 26) });
  g.push({ label: 'OFF THE TOWN', pos: overSea(-100, 480, 14) });
  g.push({ label: 'CREEK MOUTH', pos: overSea(700, 430, 9) });
  const B = LAYOUT.bridge;
  // over the bridge on the course; the gap under it is the optional line (bridgeRing)
  if (B) g.push({ label: 'OVER THE BRIDGE', pos: v(B.x, (B.deckY || 12) + 22, B.z), yaw: Math.PI });
  const river = M.route('river');
  if (river && river.length > 3) {
    // upstream, 250 m above the bridge (the creek runs north to the sea)
    const near = river.reduce((best, p) => (Math.abs(p.z - ((B?.z ?? 250) - 260)) < Math.abs(best.z - ((B?.z ?? 250) - 260)) ? p : best), river[0]);
    g.push({ label: 'UP THE CREEK', pos: v(near.x, Math.max(heightAt(near.x, near.z), WATER_LEVEL) + 30, near.z) });
  }
  const pad = M.pad('pad-a')?.pos || v(-30, 4, 92);
  for (let i = 0; i < g.length; i++) {
    if (g[i].yaw == null) g[i].yaw = yawTo(i ? g[i - 1].pos : pad, g[i].pos);
    if (!g[i].fixed) g[i].pos = clearRing(M, g[i].pos, g[i].yaw);
    g[i].radius = g[i].radius || 11;
  }
  return g;
}
const k1 = {
  id: 'k1', index: 1, pack: 'coast', map: 'coast', name: 'Harbour Lines', tagline: 'The breakwater, the arch and the creek',
  conditions: 'day', pads: ['pad-a', 'pad-d', 'pad-f'], sites: ['village'], siteFail: { village: 0.2 }, airframes: 6, grace: 2,
  mapRoutes: [{ name: 'Ring course', points: [padAt('pad-a'), ...K1_RINGS.map(r => [r[1], r[2]])] }],
  mapPoints: [...K1_RINGS.map((r, i) => ({ x: r[1], z: r[2], label: String(i + 1), kind: 'gate' })), { x: ARCH_XZ[0], z: ARCH_XZ[1], label: 'Arch (bonus)', kind: 'point' }],
  skill: 0.15, elite: false, escalate: false, adaptive: { min: 0.9, max: 1, groups: false },
  par: { time: 300 }, limit: 600,
  rateTime: M => ({ label: 'Course time', frac: M.vars.courseT == null ? 0 : Math.max(0, Math.min(1, 1 - (M.vars.courseT - 170) / 150)), tip: 'Carry speed between rings and line the bridge up from the creek mouth: full marks under 2:50.' }),
  stat: M => `${M.vars.rings || 0}/${M.vars.total || 0} rings`,
  medalPoints: [6500, 6620],          // from the 6-seed honest-pilot matrix on the coast (standard airframe)
  tips: {
    time: 'Fly the lit ring next and look one ahead: the arch and the bridge want a long straight line-up.',
    airframes: 'The arch is a tight gap and the bridge twelve metres high: slow down, line up 150 m out, fly level. Climb over the headland, never round it low.',
    'site:village': 'The scouts drift over the town at the end: meet them over the water before they reach the roofs.',
  },
  rules: { win: 'fly every ring in order, then down the three scouts', lose: ['all six airframes lost'], length: '5 to 8 minutes' },
  briefing: [
    'Welcome to Gullhaven, Needle. Before anything comes at us, learn the water: out through the harbour mouth, round the breakwater head, west under the cliffs and round the sea stack off Corran Head. The arch between the stack and the headland is the bonus line: low, level, near the stack end.',
    'Then back east along the shore to the creek mouth, over Sallow Creek Bridge (or under it, for the bonus) and up the creek. Last, three slow scouts will drift in over the basin. Take them and you know your way round.',
  ],
  objectives: [
    { id: 'course', text: 'Fly every ring in order', kind: 'primary', total: 9 },
    { id: 'scouts', text: 'Down the three scouts', kind: 'primary', total: 3 },
    { id: 'arch', text: 'Fly through the sea arch', kind: 'bonus' },
    { id: 'under', text: 'Fly under the creek bridge', kind: 'bonus' },
    { id: 'clean', text: 'No crash', kind: 'bonus' },
  ],
  outro: 'You know the harbour now. Welcome to the coast, Needle.',
  prelaunch(M) { M.say('Needle, Hearth. Town quay is yours. Out through the harbour mouth, then follow the rings.'); },
  on: {
    'player:destroyed': M => { if (M.isOpen('clean')) M.failObjective('clean'); M.say('Crash. Relaunch: the next ring is still lit.', 'warn'); },
  },
  phases: [
    { id: 'course', name: 'Ring course', straggle: false,
      enter(M) {
        const g = harbourCourse(M);
        M.vars.total = g.length;
        const o = M.objective('course'); if (o) { o.total = g.length; o.text = `Fly all ${g.length} rings in order`; }
        g.forEach((r, i) => M.gate(`h${i + 1}`, r.pos, { radius: r.radius, yaw: r.yaw, label: `${i + 1} ${r.label}`, index: i, ordered: true }));
        const ar = ARCH_IN_COURSE ? null : archRing(M);
        if (ar) M.gate('arch', ar.pos, { radius: ar.radius, yaw: ar.yaw, label: 'ARCH', ordered: false, marker: false });
        const br = bridgeRing();
        if (br) M.gate('under', br.pos, { radius: br.radius, yaw: br.yaw, label: 'UNDER', ordered: false, marker: false });
        M.plan.course = g.map(r => r.label);
      },
      on: {
        gate(M, g) {
          if (g?.id === 'under') { if (M.isOpen('under')) M.done('under'); M.say('Under the bridge! Twelve metres of daylight, nicely done.', 'good'); return; }
          if (g?.id === 'arch') { if (M.isOpen('arch')) M.done('arch'); M.say('Through the arch! That is the line the fishermen take.', 'good'); return; }
          const n = (M.vars.rings = (M.vars.rings || 0) + 1);
          M.progress('course', n, M.vars.total);
          if (n === 1) M.vars.t0 = M.flightTime;
          if (n === M.vars.total) M.vars.courseT = M.flightTime - (M.vars.t0 ?? 0);
          const next = M.plan.course?.[n];
          if (next === 'ROUND THE STACK') M.say('Round the stack next. Or, if you are feeling brave, through the arch between it and the headland: low, level, towards the stack end.');
          else if (next === 'OVER THE BRIDGE') M.say('Bridge next: over it, or for the bonus under the middle span, low and level.');
          else if (n === 3) M.say('Round the breakwater head. West under the cliffs next.');
        },
      },
      done: M => (M.vars.rings || 0) >= M.vars.total,
    },
    { id: 'scouts', name: 'First contact', straggle: false,
      enter(M) {
        M.say('Three scouts drifting in from the sea for the town. They are slow: meet them over the water.', 'warn');
        M.spawn({ type: 'scout', count: 3, sector: 180, target: 'village', tag: 'k1s', interval: 6, alt: [40, 70], mark: 'SCOUT', onSpawn: gentleScout });
      },
      on: { 'enemy:killed': (M, p) => { if (p.enemy?.tag === 'k1s' && !notKill(p)) M.progress('scouts', M.killed('scout'), 3); } },
      done: M => M.cleared('k1s') && M.phaseTime > 10,
    },
  ],
  finalize(M, ok) { if (!ok) return; M.done('course'); M.done('scouts'); if (M.isOpen('clean')) M.done('clean'); },
};

// ===================================================================== k2. Fog Watch
// Sea fog and no radar (mission.active.radarDown). Raiders come in low over the water from the south. Three
// things find them: the Corran Light's beam (a contact it sweeps is marked for a few seconds), the beacon on the
// breakwater head (marks anything passing within 300 m) and Hearth's ears (the bearing of the nearest engine).
const FOG_RAIDS = [
  { at: 20, type: 'scout', count: 3, target: 'village', interval: 3 },
  { at: 55, type: 'kamikaze', count: 3, target: 'plant', interval: 4 },
  { at: 100, type: 'bomber', count: 2, target: 'village', interval: 8 },
  { at: 125, type: 'scout', count: 4, target: 'plant', interval: 3 },
  { at: 140, type: 'kamikaze', count: 3, target: 'village', interval: 3 },
  { at: 160, type: 'kamikaze', count: 3, target: 'village', interval: 3 },
  { at: 200, type: 'bomber', count: 2, target: 'plant', interval: 7 },
  { at: 215, type: 'kamikaze', count: 3, target: 'plant', interval: 3 },
  { at: 240, type: 'swarmlet', count: 8, target: 'village' },
];
const k2 = {
  id: 'k2', index: 2, pack: 'coast', map: 'coast', name: 'Fog Watch', tagline: 'Low over the water, in the fog',
  conditions: 'seafog', pads: ['pad-a', 'pad-d', 'pad-c'], sites: ['village', 'plant'], siteFail: { village: 0.6, plant: 0.6 }, airframes: 5, grace: 4,
  mapRoutes: [seaRaid('Raids from the sea', -350, 1150, 'village'), seaRaid('Raids from the sea', 450, 1150, 'plant'), seaRaid('Raids from the sea', 50, 1200, 'village')],
  mapPoints: [{ x: LIGHT_XZ[0], z: LIGHT_XZ[1], label: 'Corran Light', kind: 'point' }, { x: MOLE_HEAD[0], z: MOLE_HEAD[1], label: 'Beacon', kind: 'point' }],
  skill: 0.5, elite: false, siteDamage: 1.5, par: { time: 330 }, limit: 540,
  rateTime: M => ({ label: 'Sites held', frac: (M.integrity('village') + M.integrity('plant')) / 2, tip: 'Hold off the breakwater head: raids are found earlier there, and every one you meet at sea is roof you keep.' }),
  stat: M => `${M.vars.lit || 0} found by the light`,
  medalPoints: [5600, 5900],          // from the 6-seed honest-pilot matrix on the coast (standard airframe)
  tips: {
    site: 'Sit off the breakwater head between raids: the light and the beacon find them there, and you are in front of both sites.',
    'site:village': 'Raids for Gullhaven come straight in from the south: hold over the harbour mouth, low.',
    'site:plant': 'Raids for the terminal pass east of the breakwater: listen for Hearth\'s bearing and turn early.',
    airframes: 'Fog and water look the same: keep 30 m up and watch the altimeter, not the sea.',
  },
  rules: { win: `break ${FOG_RAIDS.length} raids out of the fog`, lose: ['Gullhaven or the terminal below 60%', 'all five airframes lost'], length: '6 to 9 minutes' },
  briefing: [
    'Sea fog over the harbour and the radar is blind to anything this low. Raiders will come in off the water, under the fog, for the town and the terminal.',
    'Three things find them: the Corran Light\'s beam marks whatever it sweeps, the beacon on the breakwater head flares for anything that passes it, and Hearth will call the bearing of engines she hears. Stay low and close to the harbour mouth.',
  ],
  objectives: [
    { id: 'raids', text: `Break ${FOG_RAIDS.length} raids`, kind: 'primary', total: FOG_RAIDS.length },
    { id: 'sites', text: 'Both sites above 75%', kind: 'bonus' },
    { id: 'light', text: 'Down 6 caught in the beam', kind: 'bonus', total: 6 },
  ],
  outro: 'Fog is lifting. Nothing got through we did not see. Good ears, Needle.',
  setup(M) { M.vars.marked = new Map(); M.vars.lit = 0; },
  prelaunch(M) {
    M.setActive('radarDown', 3600);
    M.say('Needle, Hearth. Fog on the water and the radar is blind down low. Watch for the light. Listen to me.', 'warn');
  },
  on: {
    'enemy:killed'(M, p) {
      const e = p.enemy;
      if (!e || notKill(p)) return;
      if (M.vars.marked.has(e) || e.__lit) { M.vars.lit += 1; M.progress('light', M.vars.lit, 6); }
    },
  },
  update(M, dt) {
    const V = M.vars, en = M.game.enemies?.list || [];
    // the beam: two opposite arms, a turn every 12 s
    V.beam = ((V.beam || 0) + dt * Math.PI * 2 / 12) % (Math.PI * 2);
    const L = M.landmark('lighthouse') || v(-598, 70, 607), B = M.landmark('breakwater') || v(74, 5, 430);
    for (const e of en) {
      if (!e.alive || e.def?.attached || e.tag === 'k2x') continue;
      const dx = e.pos.x - L.x, dz = e.pos.z - L.z, d = Math.hypot(dx, dz);
      let hit = false;
      if (d < 1400) { const a = Math.atan2(dx, dz), da = Math.abs(((a - V.beam) % Math.PI + Math.PI * 1.5) % Math.PI - Math.PI / 2); hit = da < 0.12; }
      if (!hit && Math.abs(e.pos.x - B.x) < 300 && Math.abs(e.pos.z - B.z) < 300 && Math.hypot(e.pos.x - B.x, e.pos.z - B.z) < 300) hit = true;
      if (hit) {
        if (!V.marked.has(e)) { M.marker(`fog${e.id}`, 'threat', e.pos, 'LIGHT', { follow: e }); e.__lit = true; }
        V.marked.set(e, 4);
      }
    }
    for (const [e, t] of V.marked) {
      const left = t - dt;
      if (left <= 0 || !e.alive) { V.marked.delete(e); M.unmark(`fog${e.id}`); } else V.marked.set(e, left);
    }
    // Hearth's ears: the bearing of the nearest unmarked engine, every 18 s
    V.earT = (V.earT ?? 12) - dt;
    if (V.earT <= 0) {
      V.earT = 18;
      const p = M.player?.pos; let best = null, bd = 1e9;
      if (p) for (const e of en) if (e.alive && !V.marked.has(e) && !e.def?.attached && !HARMLESS.has(e.state)) { const d = e.pos.distanceTo(p); if (d < bd) { bd = d; best = e; } }
      if (best) {
        const b = (Math.atan2(best.pos.x - p.x, -(best.pos.z - p.z)) * 180 / Math.PI + 360) % 360;
        const dir = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(b / 45) % 8];
        M.say(`Engines ${dir} of you, about ${Math.round(bd / 100) * 100} metres. ${best.pos.y - heightAt(best.pos.x, best.pos.z) < 40 ? 'Low.' : ''}`.trim());
      }
    }
  },
  phases: [
    { id: 'fog', name: 'Raids in the fog', escalate: false,
      enter(M) {
        FOG_RAIDS.forEach((r, i) => M.after(r.at, M2 => {
          const n = M2.assist ? Math.max(1, Math.round(r.count * 0.75)) : r.count;
          M2.spawn({ type: r.type, count: n, sector: seaBearing(M2), target: r.target, tag: `f${i}`, interval: r.interval || 0, spread: r.type === 'swarmlet' ? 30 : 0,
            alt: r.type === 'bomber' ? [40, 60] : [16, 30], fixed: r.type === 'bomber', onSpawn: (M3, e) => slowed(M3, e) });
          M2.vars.sent = i + 1;
        }));
      },
      update(M) {
        let n = 0; for (let i = 0; i < (M.vars.sent || 0); i++) if (M.cleared(`f${i}`)) n++;
        M.progress('raids', n, FOG_RAIDS.length); M.vars.broken = n;
      },
      done: M => (M.vars.sent || 0) >= FOG_RAIDS.length && M.vars.broken >= FOG_RAIDS.length && M.phaseTime > 30,
    },
  ],
  finalize(M, ok) {
    for (const e of M.vars.marked?.keys?.() || []) M.unmark(`fog${e.id}`);
    if (!ok) return; M.done('raids'); if (['village', 'plant'].every(s => M.integrity(s) >= 0.75)) M.done('sites');
  },
};

// ===================================================================== k3. Unloading
// The freighter is alongside the freight quay and the cranes are working. Bomber runs from the sea and the moor
// with decoys among them; the ship is a defended target of its own. Two gaps between the cranes are a bonus line.
const SHIP_HP = 420;
const UNLOAD_RUNS = [
  [['bomber', 1, 0], ['scout', 2, 3]],
  [['bomber', 2, 7], ['kamikaze', 2, 4]],
  [['bomber', 3, 6], ['swarmlet', 6, 0]],
  [['bomber', 3, 6], ['kamikaze', 2, 3]],
];
const UNLOAD_BOMBERS = UNLOAD_RUNS.reduce((a, r) => a + r.filter(g => g[0] === 'bomber').reduce((b, g) => b + g[1], 0), 0);
const k3 = {
  id: 'k3', index: 3, pack: 'coast', map: 'coast', name: 'Unloading', tagline: 'Bombers for the freighter and the terminal',
  conditions: 'day', pads: ['pad-b', 'pad-a', 'pad-f'], sites: ['plant'], siteFail: { plant: 0.45 }, airframes: 5, grace: 4,
  mapRoutes: [seaRaid('Bombers from the sea', 250, 1200, 'plant'), { name: 'Bombers over the moor', points: [[850, -900], site('plant')] }],
  mapPoints: [{ x: 251, z: 232, label: 'Freighter', kind: 'goal' }, { x: 276, z: 191, label: 'Crane gap', kind: 'point' }, { x: 276, z: 238, label: 'Crane gap', kind: 'point' }],
  skill: 0.5, siteDamage: 1, par: { time: 330 }, limit: 540,
  rateTime: M => ({ label: 'Ship and terminal', frac: ((M.vars.ship ? M.vars.ship.hp / M.vars.ship.maxHp : 1) + M.integrity('plant')) / 2, tip: 'Meet the bombers over the water or the moor, not over the quay: by then they have lined up.' }),
  stat: M => `ship ${Math.round(100 * (M.vars.ship ? M.vars.ship.hp / M.vars.ship.maxHp : 1))}%`,
  medalPoints: [5600, 6100],          // from the 6-seed honest-pilot matrix on the coast (standard airframe)
  tips: {
    site: 'Meet each bomber on its approach: once it is over the cranes it has already lined up.',
    'site:plant': 'Meet each bomber on its approach: once it is over the cranes it has already lined up.',
    ship: 'Bombers for the ship come in from the sea: wait off the breakwater head, not over the quay.',
    airframes: 'The cranes\' booms reach out over the ship: cross the quay above 40 m unless you are threading a gap.',
  },
  rules: { win: 'break four bomber runs with the freighter and the terminal standing', lose: ['the terminal below 45%', 'the freighter below 40%', 'all five airframes lost'], length: '5 to 8 minutes' },
  briefing: [
    'A freighter is alongside the freight quay and the cranes are unloading her. Four bomber runs are coming for the ship and the terminal behind her, some from the sea and some over the moor.',
    'There are decoys among the bombers: they blink fast and carry nothing. Leave them. The two gaps between the three cranes are a line you can fly: thread both in one pass for the bonus, slow and level.',
  ],
  objectives: [
    { id: 'runs', text: 'Break four bomber runs', kind: 'primary', total: 4 },
    { id: 'ship', text: 'Keep the freighter above 40%', kind: 'primary' },
    { id: 'thread', text: 'Thread both crane gaps', kind: 'bonus', total: 2 },
    { id: 'nodecoy', text: 'Leave every decoy alone', kind: 'bonus' },
    { id: 'bombers', text: `Down all ${UNLOAD_BOMBERS} bombers`, kind: 'bonus', total: UNLOAD_BOMBERS },
  ],
  outro: 'Hatches are closed and the ship is whole. Cranes are back to work.',
  setup(M) {
    const sh = M.world?.plan?.ship, x = sh?.x ?? 251, z = sh?.z ?? 232;
    M.vars.ship = M.actor('freighter', { pos: v(x, WATER_LEVEL + 6, z), hp: M.assist ? SHIP_HP * 1.3 : SHIP_HP, name: 'Freighter', site: 'ship', radius: 22, height: 14, defended: true, weight: 3 });
    M.vars.sides = M.shuffle([150, 190, 230, 20, 60]).slice(0, 4);
  },
  prelaunch(M) { M.say('Needle, Hearth. Ship is alongside and unloading. Bombers forming up. Four runs.'); },
  on: {
    'enemy:killed'(M, p) {
      if (notKill(p)) return;
      if (p.enemy?.type === 'bomber') M.progress('bombers', M.killed('bomber'), UNLOAD_BOMBERS);
      if (p.enemy?.def?.decoy && p.byPlayer !== false && M.isOpen('nodecoy')) { M.failObjective('nodecoy'); M.say('That was a decoy. The real ones are heavier and slower to blink.', 'info'); }
    },
    'target:damaged'(M, p) {
      const s = M.vars.ship;
      if (p?.target !== s || !s) return;
      const f = s.hp / s.maxHp;
      if (f < 0.4) M.fail('ship', 'The freighter is burning at the quay. Unloading is over.');
      else if (f < 0.6 && !M.vars.shipWarned) { M.vars.shipWarned = true; M.say('The freighter is hit hard! Keep them off her.', 'bad'); }
    },
  },
  update(M) {
    // the crane gaps: a pass through each counts once
    const gaps = M.vars.gaps; if (!gaps) return;
    const p = M.player?.pos; if (!p) return;
    for (const g of gaps) if (!g.done && Math.abs(p.x - g.x) < 6 && Math.abs(p.z - g.z) < 9 && p.y > g.y0 && p.y < g.y1) {
      g.done = true; M.vars.threads = (M.vars.threads || 0) + 1; M.progress('thread', M.vars.threads, 2);
      M.say(M.vars.threads === 2 ? 'Both gaps! The crane drivers are cheering.' : 'Through a crane gap. One more.', 'good');
    }
  },
  phases: UNLOAD_RUNS.map((w, i) => ({
    id: `u${i + 1}`, name: `Run ${i + 1}`, escalate: false, intensity: 0.1 * i,
    enter(M) {
      if (i === 0) {
        const cr = (M.world?.plan?.cranes || []).map(c => c.z).sort((a, b) => a - b), cx = (M.world?.plan?.cranes || [])[0]?.x ?? 276;
        const zs = cr.length >= 3 ? [(cr[0] + cr[1]) / 2, (cr[1] + cr[2]) / 2] : [191, 238];
        M.vars.gaps = zs.map(z => ({ x: cx, z, y0: 4 + 4, y1: 4 + 26, done: false }));
      }
      const deg = M.vars.sides[i], fromSea = deg > 100 && deg < 260;
      M.say(`Run ${i + 1} of 4, ${fromSea ? 'from the sea' : 'over the moor'}. ${i ? 'Decoys with them.' : 'One bomber, take it out there.'}`, 'warn');
      w.forEach(([type, count, interval], k) => M.spawn({ type, count, sector: deg, target: type === 'bomber' && k === 0 && i % 2 === 0 ? pickAlive('ship') : 'plant', tag: `u${i}`, delay: 6 + k * 10, interval, fixed: type === 'bomber', spread: type === 'swarmlet' ? 30 : 0, onSpawn: (M2, e) => slowed(M2, e) }));
      if (i >= 1) {
        const nb = w.filter(g => g[0] === 'bomber').reduce((a, g) => a + g[1], 0);
        for (let k = 0; k < nb; k++) M.spawn({ type: 'decoy', count: 1, sector: (deg + M.pick([-1, 1]) * M.range(60, 120) + 360) % 360, target: 'plant', tag: 'decoy', delay: 3 + k * 5, alt: [108, 122], skill: Math.min(1, 0.3 + 0.2 * i), fixed: true });
      }
    },
    done: M => M.cleared(`u${i}`) && M.phaseTime > 15,
    exit(M) { M.progress('runs', i + 1, 4); if (i < 3) M.say(`Run ${i + 1} broken. ${i === 2 ? 'One more.' : 'Next one forming.'}`, 'good'); },
  })),
  finalize(M, ok) { M.despawn('decoy'); if (!ok) return; M.done('runs'); M.done('ship'); if (M.isOpen('nodecoy')) M.done('nodecoy'); },
};

// ===================================================================== k4. Coast Road
// Four trucks from Creek End west over Sallow Creek Bridge to the terminal gate, M3 halt logic. Runners come down
// the coast road the other way (fast, low, they slow at the bridge and the bends); a hunter is after you.
// Runners only cost hull: stopping them is a bonus, never needed to win.
const TRUCKS4 = 4;
function coastRoad(M) {
  const road = (M.route('convoy') || []).slice();
  if (road.length < 3) return null;
  // from the east road 300 m beyond Creek End, so the column has the bend, the bridge and the quay road to cover
  const pfp = M.pad('pad-f')?.pos || v(812, 0, 150), pf = v(pfp.x + 290, 0, pfp.z + 40), gate = M.landmark('plantGate') || v(LAYOUT.sites.plant.x + 110, 0, LAYOUT.sites.plant.z);
  const near = q => road.reduce((bi, p, i) => (Math.hypot(p.x - q.x, p.z - q.z) < Math.hypot(road[bi].x - q.x, road[bi].z - q.z) ? i : bi), 0);
  let a = near(pf), b = near(gate);
  let seg = a > b ? road.slice(b, a + 1).reverse() : road.slice(a, b + 1);
  if (seg.length < 2) seg = road.slice(-6).reverse();
  return seg;
}
const k4 = {
  id: 'k4', index: 4, pack: 'coast', map: 'coast', name: 'Coast Road', tagline: 'A convoy over Sallow Creek, runners on the road',
  conditions: 'overcast', pads: ['pad-f', 'pad-b'], sites: [], watch: ['convoy'], airframes: 5, grace: 2, skill: 0.45,
  mapRoutes: ['convoy'],
  mapPoints: [{ x: padAt('pad-f')[0] + 290, z: padAt('pad-f')[1] + 40, label: 'Trucks start', kind: 'point' }, { x: 300, z: 22, label: 'Terminal gate', kind: 'goal' }, { x: -1300, z: -25, label: 'Runners', kind: 'point' }],
  elite: false, siteDamage: 0.8, par: { time: 300 }, limit: 540,
  rateTime: M => ({ label: 'Convoy', frac: (M.vars.trucks || []).reduce((a, t) => a + (t.alive && t.progress >= 0.999 ? 0.6 + 0.4 * (t.hp / (t.maxHp || 1)) : 0), 0) / TRUCKS4, tip: 'Bring more trucks in whole: meet the dive drones out over the creek, before they reach the road.' }),
  medalPoints: [3800, 4300],          // from the 6-seed honest-pilot matrix on the coast (standard airframe)
  tips: {
    convoy: 'The column halts for anything near it: meet the raids out ahead, and stay within 400 m so they push on.',
    time: 'The trucks only roll with cover: stay close to the lead truck and they will not stop for long.',
    airframes: 'A runner is too low to dive on: meet it head-on on the straight or where it slows on the bridge.',
  },
  rules: { win: 'three of the four trucks reach the terminal gate inside 8:00', lose: ['two trucks destroyed', 'the delivery window runs out', 'all five airframes lost'], length: '5 to 8 minutes' },
  briefing: [
    'Four trucks come in on the east road past Creek End for the terminal: west over Sallow Creek Bridge and along the coast road. They stop for any drone within 150 m and only push through trouble with you overhead.',
    'Expect dive drones off the sea, a hunter that wants you, and runners: fast drones that come down the road itself, too low to dive on. Meet them head-on, or where they slow for the bridge. A runner only dents a truck.',
  ],
  objectives: [
    { id: 'escort', text: 'Bring 3 trucks to the terminal', kind: 'primary' },
    { id: 'runners', text: 'Stop both runners', kind: 'bonus', total: 2 },
    { id: 'hunter', text: 'Down the hunter', kind: 'bonus' },
    { id: 'intact', text: 'Every truck home', kind: 'bonus' },
  ],
  outro: 'Trucks are inside the gate. The road is open again.',
  setup(M) {
    M.axis('sea', [150, 180, 210]); M.axis('moor', ['N', 'NE', 'NW']);
    const seg = coastRoad(M);
    const path = M.path(M.safeRoute(seg || [v(812, 0, 150), v(480, 0, 150)], { name: 'coastroad', radius: 1.3, alt: 'road', height: 2, maxShift: 2.5, skip: ['bridgeDeck', 'bridgePier', 'abutment', 'bridgeRail'] }));
    M.vars.path = path; M.vars.bridgeS = path.project(M.landmark('bridge'));
    M.vars.trucks = []; M.vars.movers = [];
    const hp = M.assist ? 125 : 90;
    for (let i = 0; i < TRUCKS4; i++) {
      const s = Math.max(0, 60 - i * 20), pos = path.sample(s, new THREE.Vector3());
      const kind = i === 2 ? 'tanker' : 'truck';
      const t = M.actor(kind, { pos, yaw: path.heading(s), hp, name: kind === 'tanker' ? 'Tanker' : `Truck ${i + 1}`, site: 'convoy', radius: 4.5, height: 4, defended: true, weight: 2.2 });
      M.vars.trucks.push(t); M.vars.movers.push(M.follow(t, path, { start: s, speed: 0 }));
    }
    M.marker('convoy', 'friendly', M.vars.trucks[0].pos, 'CONVOY', { follow: M.vars.trucks[0] });
  },
  prelaunch(M) { M.say('Needle, Hearth. Column is on the east road past Creek End, engines running. Lift and they roll.'); },
  on: {
    takeoff: M => {
      if (M.vars.rolling) return;
      M.vars.rolling = true; M.say('Convoy rolling for the bridge.');
      M.timer('DELIVERY', 480, { warn: 60, onExpire: M2 => M2.fail('time', 'The delivery window closed short of the terminal.') });
    },
    'enemy:killed'(M, p) {
      if (notKill(p)) { if (p.enemy?.tag === 'runner' && M.isOpen('runners')) M.failObjective('runners'); return; }
      if (p.enemy?.tag === 'hunter') M.done('hunter');
      if (p.enemy?.tag === 'runner') { M.vars.runK = (M.vars.runK || 0) + 1; M.progress('runners', M.vars.runK, 2); M.say('Runner off the road!', 'good'); }
      if (p.byPlayer !== false) M.vars.downed = (M.vars.downed || 0) + 1;
    },
    'target:destroyed'(M, p) {
      if (p.target?.site !== 'convoy') return;
      if (M.isOpen('intact')) M.failObjective('intact');
      const left = M.vars.trucks.filter(t => t.alive).length;
      if (left < 3) M.fail('convoy', 'Two trucks lost on the coast road. The delivery is off.');
      else M.say(`Lost the ${p.target.name.toLowerCase()}. ${left} left, we need three.`, 'bad');
      const lead = M.vars.trucks.find(t => t.alive && t.progress < 0.999); if (lead) M.marker('convoy', 'friendly', lead.pos, 'CONVOY', { follow: lead });
    },
  },
  update(M, dt) {
    const V = M.vars;
    if (!V.rolling) return;
    const en = M.game.enemies?.list || [];
    let threat = false;
    for (const t of V.trucks) {
      if (!t.alive || t.progress >= 0.999) continue;
      for (const e of en) if (e.alive && !e.def?.attached && e.type !== 'hunter' && e.type !== 'runner' && !e.def?.decoy && !HARMLESS.has(e.state) && Math.abs(e.pos.x - t.pos.x) < 150 && Math.abs(e.pos.z - t.pos.z) < 150 && e.pos.distanceTo(t.pos) < 150) { threat = true; break; }
      if (threat) break;
    }
    V.clearFor = threat ? 0 : (V.clearFor || 0) + dt;
    if (V.halted) {
      V.haltFor += dt;
      if (V.clearFor >= 6) { V.halted = false; M.say(M.pick(GO_LINES)); }
      else if (V.haltFor > 25 && escortNear(M, 400) && (!V.pushed || (V.downed || 0) > V.pushedAt)) { V.pushed = true; V.pushedAt = V.downed || 0; V.halted = false; V.pushing = 8; M.say(M.pick(PUSH_LINES), 'warn'); }
    } else if (threat && !(V.pushing > 0)) { V.halted = true; V.haltFor = 0; M.say(M.pick(HALT_LINES), 'warn'); M.event('convoy-halt', {}); }
    if (V.pushing > 0) V.pushing -= dt;
    V.noCover = escortNear(M, 1000) ? 0 : (V.noCover || 0) + dt;
    for (const m of V.movers) { m.speed = 6; m.stopped = V.halted || V.noCover > 15; }
    const arrived = V.trucks.filter(t => t.alive && t.progress >= 0.999).length;
    const lead = Math.max(0, ...V.trucks.filter(t => t.alive).map(t => t.progress || 0));
    M.progress('escort', arrived >= 1 ? arrived / 3 : lead * 0.3);
  },
  phases: [
    { id: 'creek', name: 'Creek End', escalate: false,
      enter(M) {
        M.spawn({ type: 'kamikaze', count: 3, sector: 'sea', target: pickAlive('convoy'), tag: 'a', delay: 25, interval: 4 });
        M.spawn({ type: 'scout', count: 3, sector: 'moor', target: pickAlive('convoy'), tag: 'a', delay: 50, interval: 3 });
        M.spawn({ type: 'kamikaze', count: 3, sector: 'sea', target: pickAlive('convoy'), tag: 'a', delay: 90, interval: 3 });
        M.spawn({ type: 'hunter', count: 1, sector: 'moor', tag: 'hunter', delay: 70, alt: [60, 90], skill: 0.45, fixed: true });
        M.after(72, M2 => M2.say('Hunter off the moor, it is after you, not the trucks.', 'warn'));
        M.after(45, M2 => runner(M2, 0));
      },
      done: M => convoyAt(M) >= M.vars.bridgeS + 40,
    },
    { id: 'quay', name: 'Quay road', intensity: 0.1, escalate: false,
      enter(M) {
        M.say('Over the bridge. Bomber off the sea for the column, and a second runner on the road.', 'warn');
        M.spawn({ type: 'bomber', count: 1, sector: 'sea', target: pickAlive('convoy'), tag: 'b', fixed: true, onSpawn: (M2, e) => slowed(M2, e) });
        M.spawn({ type: 'kamikaze', count: 3, sector: 'sea', target: pickAlive('convoy'), tag: 'b', delay: 15, interval: 3 });
        M.spawn({ type: 'swarmlet', count: M.assist ? 4 : 6, sector: 'moor', target: pickAlive('convoy'), tag: 'b', delay: 35, spread: 30 });
        M.after(10, M2 => runner(M2, 1));
      },
      done: M => M.vars.trucks.every(t => !t.alive || t.progress >= 0.999),
    },
  ],
  finalize(M, ok) { M.despawn('runner'); if (!ok) return; M.done('escort'); if (M.isOpen('intact') && M.vars.trucks.every(t => t.alive)) M.done('intact'); },
};
/** A runner down the coast road from the west, towards the column (k4). Reduced threat: none. */
function runner(M, n) {
  if (M.assist) { if (M.isOpen('runners')) M.progress('runners', (M.vars.runK || 0), 2); return; }
  const road = M.route('convoy'); if (!road || road.length < 3) return;
  const pts = road.map(q => v(q.x, Math.max(heightAt(q.x, q.z), WATER_LEVEL) + 9, q.z));
  M.spawn({ type: 'runner', count: 1, pos: pts[0], route: pts, tag: 'runner', skill: 0.4 + 0.2 * n, fixed: true,
    onSpawn(M2, e) { e.def = { ...e.def, damage: 18 }; } });
  M.say(n === 0 ? 'Runner on the coast road, coming east through the town. It slows for the bridge.' : 'Second runner on the road.', 'warn');
}

// ===================================================================== k5. Lights Out
// Night. Jammers have settled round Corran Head and smothered the relay; the light is dark. Clear the jammers,
// land on the Corran Head pad to restart the relay (5 s), then hold the light for two minutes against a raid.
const JAM5 = [[-420, 640], [-760, 380], [-520, 260], [-780, 700]];
const k5 = {
  id: 'k5', index: 5, pack: 'coast', map: 'coast', name: 'Lights Out', tagline: 'Jammers on Corran Head, at night',
  conditions: 'night', pads: ['pad-a', 'pad-c', 'pad-d'], sites: ['relay', 'village'], siteFail: { relay: 0.3, village: 0.35 }, airframes: 5, grace: 4,
  mapRoutes: [],
  mapPoints: [...JAM5.map(([x, z]) => ({ x, z, label: 'Jammer', kind: 'point' })), { x: padAt('pad-c')[0], z: padAt('pad-c')[1], label: 'Restart: land', kind: 'goal' }, { x: LIGHT_XZ[0], z: LIGHT_XZ[1], label: 'Corran Light', kind: 'point' }],
  skill: 0.45, elite: false, siteDamage: 0.8, par: { time: 360 }, limit: 600,
  rateTime: M => ({ label: 'Light back', frac: M.vars.relitT == null ? 0 : Math.max(0, Math.min(1, 1 - (M.vars.relitT - 120) / 180)), tip: 'Take the jammers in a loop, nearest first, and land on Corran Head straight after the last one.' }),
  stat: M => (M.vars.relitT == null ? 'dark' : `lit at ${Math.floor(M.vars.relitT / 60)}:${String(Math.round(M.vars.relitT % 60)).padStart(2, '0')}`),
  medalPoints: [6200, 7150],          // from the 6-seed honest-pilot matrix on the coast (standard airframe)
  tips: {
    relay: 'The jammers are marked: take the nearest first, then land on Corran Head straight away. The raid starts once the light is back.',
    'site:relay': 'Hold over the headland after the restart: the raid comes for the mast and the light.',
    'site:village': 'Some of the raid goes for the town: cut it off over the harbour mouth.',
    airframes: 'With the jammers up your link is weak far from the headland: stay close to it until they are down.',
  },
  rules: { win: 'down the jammers, restart the relay on the Corran Head pad, hold the light for 2:00', lose: ['Corran Head below 30%', 'Gullhaven below 35%', 'all five airframes lost'], length: '5 to 10 minutes' },
  briefing: [
    'Night, and the Corran Light is out. Jammers have settled round the headland and smothered the relay: your link is weak until they are gone. They are marked.',
    'Down all of them, then land on the Corran Head pad and hold five seconds to restart the relay. With the light back on, the raiders will come for it: hold the headland for two minutes.',
  ],
  objectives: [
    { id: 'jammers', text: 'Down the jammers', kind: 'primary', total: JAM5.length },
    { id: 'restart', text: 'Restart the relay at Corran Head', kind: 'primary' },
    { id: 'hold', text: 'Hold the light for 2:00', kind: 'primary' },
    { id: 'quick', text: 'Light back inside 3:00', kind: 'bonus' },
    { id: 'lamp', text: 'The lighthouse untouched', kind: 'bonus' },
  ],
  outro: 'The Corran Light is turning again. Ships can find the harbour tonight.',
  setup(M) { M.vars.jams = M.assist ? JAM5.slice(0, 3) : JAM5; const o = M.objective('jammers'); if (o) { o.total = M.vars.jams.length; o.text = `Down the ${M.vars.jams.length} jammers`; } },
  prelaunch(M) { M.say('Needle, Hearth. The light is out and the link is full of noise. Jammers round Corran Head, marked.', 'warn'); },
  on: {
    'target:damaged'(M, p) { if (p?.target?.kind === 'lighthouse' && M.isOpen('lamp')) M.failObjective('lamp'); },
    'enemy:killed'(M, p) {
      if (p.enemy?.tag !== 'jam5' || notKill(p)) return;
      const n = (M.vars.jamK = (M.vars.jamK || 0) + 1);
      M.progress('jammers', n, M.vars.jams.length);
      M.say(n >= M.vars.jams.length ? 'Last jammer down! Land on Corran Head and restart the relay.' : `Jammer down. ${M.vars.jams.length - n} to go.`, 'good');
    },
  },
  phases: [
    { id: 'jam', name: 'Jammers', escalate: false,
      enter(M) {
        M.vars.jams.forEach(([x, z], i) => M.spawn({ type: 'jammer', count: 1, pos: v(x, Math.max(heightAt(x, z), WATER_LEVEL) + 70, z), tag: 'jam5', delay: i * 2, skill: M.assist ? 0.15 : 0.3 + 0.05 * i, fixed: true, mark: 'JAMMER',
          // reduced threat: slower and one ram each
          onSpawn(M2, e) { if (M2.assist) tireJammer(e); } }));
        M.spawn({ type: 'scout', count: 2, sector: 200, target: 'village', tag: 'j', delay: 40, interval: 3 });
        M.spawn({ type: 'kamikaze', count: 2, sector: 250, target: 'relay', tag: 'j', delay: 80, interval: 4 });
      },
      update(M) {
        // jammers on station a long time run their batteries down: after 4:00 the rest are slower and go down
        // to one ram (a pilot who cannot catch them at night still can then; the radio says so)
        if (M.vars.tired || M.phaseTime < 240) return;
        M.vars.tired = true;
        for (const e of M.game.enemies?.list || []) if (e.alive && e.tag === 'jam5') tireJammer(e);
        M.say('Their batteries are fading: the jammers are slower now. One ram each.', 'info');
      },
      done: M => (M.vars.jamK || 0) >= M.vars.jams.length,
    },
    { id: 'restart', name: 'Restart', escalate: false,
      enter(M) { const p = M.pad('pad-c'); if (p) M.marker('restart', 'land', p.pos, 'RESTART: LAND 5 S'); },
      update(M, dt) {
        if (M.onPad('pad-c')) { M.vars.padT = (M.vars.padT || 0) + dt; if (!M.vars.padSaid) { M.vars.padSaid = true; M.say('Hold it there. Relay is spinning up.'); } }
        else M.vars.padT = 0;
      },
      done: M => (M.vars.padT || 0) >= (M.assist ? 3 : 5),
      exit(M) {
        M.unmark('restart'); M.done('restart'); M.vars.relitT = M.flightTime;
        if (M.flightTime <= 180) M.done('quick'); else M.failObjective('quick');
        M.event('powerrestored', { site: 'relay', lights: true });
        M.say('Relay is up and the light is turning! Here they come for it. Hold two minutes.', 'good');
      },
    },
    { id: 'hold', name: 'Hold the light', intensity: 0.15,
      enter(M) {
        M.timer('HOLD', 120, { onExpire: M2 => { M2.vars.held = true; } });
        M.spawn({ type: 'kamikaze', count: 2, sector: 230, target: 'relay', tag: 'h', delay: 8, interval: 5 });
        M.spawn({ type: 'bomber', count: 1, sector: 280, target: 'relay', tag: 'h', delay: 20, fixed: true, onSpawn: (M2, e) => slowed(M2, e) });
        M.spawn({ type: 'tether', count: 1, sector: 190, target: 'relay', tag: 'h', delay: 40, skill: 0.4, fixed: true });
        M.spawn({ type: 'scout', count: 3, sector: 160, target: 'village', tag: 'h', delay: 55, interval: 2 });
        M.spawn({ type: 'kamikaze', count: 2, sector: 250, target: 'relay', tag: 'h', delay: 80, interval: 5 });
      },
      done: M => !!M.vars.held,
      exit(M) { M.done('hold'); },
    },
  ],
  finalize(M, ok) { M.despawn('h'); if (!ok) return; M.done('jammers'); M.done('restart'); M.done('hold'); if (M.isOpen('lamp')) M.done('lamp'); },
};

/** A tired jammer: slower, runs slower, one ram. */
function tireJammer(e) {
  if (e.def) e.def = { ...e.def, speed: (e.def.speed ?? 18) * 0.75, fleeSpeed: (e.def.fleeSpeed ?? 31) * 0.7 };
  e.hp = Math.min(e.hp ?? 1, 1);
}

// ===================================================================== k6. Sea Carrier
// A carrier comes in from the south-west on the sea route, round the breakwater head and into the harbour mouth,
// and parks over the basin to bombard Gullhaven. Strip its pods before it parks: a carrier with no pods turns for
// the open sea (beaten); the open core is a kill bonus. It launches small packs on the way in.
const CAR6 = { hp: 4, pod: 2, speed: 7, bomb: 7, dmg: 16 };
const k6 = {
  id: 'k6', index: 6, pack: 'coast', map: 'coast', name: 'Sea Carrier', tagline: 'A carrier round the breakwater',
  conditions: 'overcast', pads: ['pad-d', 'pad-a', 'pad-c'], sites: ['village', 'plant'], siteFail: { village: 0.35, plant: 0.3 }, airframes: 5, grace: 0,
  mapRoutes: ['sea'],
  mapPoints: [{ x: 120, z: 200, label: 'Parks here', kind: 'goal' }, { x: padAt('pad-d')[0], z: padAt('pad-d')[1], label: 'Meet it', kind: 'point' }],
  skill: 0.5, elite: false, siteDamage: 0.7, par: { time: 300 }, limit: 600,
  rateTime: M => ({ label: 'Town held', frac: M.integrity('village'), tip: 'Strip the pods while it is still out at sea: every bomb it drops on the basin is the town.' }),
  stat: M => (M.vars.parked ? 'parked' : M.vars.beaten ? 'stopped at sea' : '-'),
  medalPoints: [5150, 5320],          // from the 6-seed honest-pilot matrix on the coast (standard airframe)
  tips: {
    site: 'Meet it at sea: the BREAKWATER pad puts you right on its path. Pods first, they keep the core shut.',
    'site:village': 'Meet it at sea: the BREAKWATER pad puts you right on its path. Pods first, they keep the core shut.',
    'site:plant': 'Its packs go for the terminal: once the carrier is beaten, sweep east over the tanks.',
    airframes: 'Its packs swarm near it: hit a pod, pull away, come back. Pit at BREAKWATER, it is closest.',
  },
  rules: { win: 'beat the carrier (strip every pod and it turns for the sea, or kill the core) and break the raids with it', lose: ['Gullhaven below 35%', 'the terminal below 30%', 'all five airframes lost'], length: '4 to 8 minutes' },
  briefing: [
    'A carrier is coming in from the sea, low over the swell, round the breakwater head and into the harbour mouth. Once it parks over the basin it will bombard Gullhaven.',
    'Strip its pods before it gets there: a carrier with no pods turns back for the open sea. Each pod takes two hits. Raiders come in off the sea with it for the town and the terminal. The BREAKWATER pad puts you right on its path.',
  ],
  objectives: [
    { id: 'carrier', text: 'Beat the carrier', kind: 'primary' },
    { id: 'atsea', text: 'Beat it before it parks', kind: 'bonus' },
    { id: 'core', text: 'Kill the core', kind: 'bonus' },
    { id: 'tether', text: 'Down the tether pair', kind: 'bonus', total: 2 },
  ],
  outro: 'The carrier is going down off the breakwater. The harbour is ours.',
  prelaunch(M) { M.say('Needle, Hearth. Carrier on the sea approach, coming for the harbour. Get out to the breakwater.', 'warn'); },
  on: {
    takeoff: M => {
      if (M.vars.launched) return;
      M.vars.launched = true;
      M.after(8, M2 => launchSeaCarrier(M2));
      // raids on the town and the terminal while the carrier comes in: you cannot only chase pods
      [[40, 'scout', 2, 'plant'], [110, 'kamikaze', 3, 'village'], [150, 'kamikaze', 3, 'plant'], [190, 'bomber', 1, 'plant']].forEach(([t, type, n, site]) =>
        M.after(t, M2 => { if (t === 190) M2.vars.raidsOut = true; M2.spawn({ type, count: M2.assist ? Math.max(1, n - 1) : n, sector: M2.range(130, 230), target: site, tag: 'r6', interval: 4, fixed: type === 'bomber', onSpawn: (M3, e) => slowed(M3, e) }); }));
      M.after(45, M2 => { M2.spawn({ type: 'tether', count: 1, sector: 160, target: 'plant', tag: 'teth', skill: 0.45, fixed: true, onSpawn(M3, e) { if (e.partner) { e.partner.tag = 'teth'; M3.vars.wing = e.partner; } } }); M2.say('Tether pair coming in for the terminal. Wait for the link to drop.', 'info'); });
      if (!M.assist) M.after(120, M2 => M2.spawn({ type: 'hunter', count: 1, sector: 'N', tag: 'h6', alt: [70, 100], skill: 0.45, fixed: true }));
    },
    'enemy:killed'(M, p) {
      const e = p.enemy; if (!e) return;
      if (e.tag === 'teth' && !notKill(p)) { M.vars.teth = (M.vars.teth || 0) + 1; M.progress('tether', M.vars.teth, 2); }
      if (e.tag === 'car6' && e.type === 'carrier' && !notKill(p) && !e.__retreat) { M.done('core'); beat(M, e, 'Carrier is down! It is going into the harbour mouth.'); }
      if (e.type === 'carrierPod' && e.parent?.tag === 'car6') {
        const c = e.parent;
        if (c.__parked) M.vars.bombT = Math.max(M.vars.bombT || 0, 15);
        if (c.alive && !c.__retreat && !(c.children || []).some(k => k !== e && k.alive && k.type === 'carrierPod')) {
          c.__retreat = true; beat(M, c, 'Pods are gone! It is turning for the open sea.');
          M.after(20, M2 => { if (c.alive) M2.game.enemies?.kill?.(c, 'despawn'); });
        }
      }
    },
    arrive(M, e) {
      if (e?.tag !== 'car6' || e.__retreat) return;
      e.__parked = true; M.vars.parked = true; M.vars.hold = e.pos.clone(); M.vars.bombT = 6;
      if (M.isOpen('atsea')) M.failObjective('atsea');
      if (e.__launch) { e.def = { ...e.def, ...e.__launch }; e.kTimer = 6; e.pTimer = 12; }
      M.say('Carrier is parked over the basin and bombing the town! Pods, now!', 'bad');
    },
  },
  update(M, dt) {
    const c = M.vars.car;
    if (!c || !c.alive || !c.__parked || c.__retreat) return;
    c.pos.copy(M.vars.hold); c.vel?.set?.(0, 0, 0);
    if (c.hp < (M.vars.carHp ?? c.hp)) M.vars.bombT = Math.max(M.vars.bombT || 0, 15);
    M.vars.carHp = c.hp;
    M.vars.bombT -= dt;
    if (M.vars.bombT <= 0) {
      M.vars.bombT = CAR6.bomb * (M.assist ? 1.7 : 1);
      const list = M.targets('village').filter(t => t.alive);
      if (list.length) { const t = M.pick(list); M.game.systems?.defense?.damageArea?.(v(t.pos.x, t.pos.y + 4, t.pos.z), 22, CAR6.dmg, 'carrier'); M.event('carrier-bomb', { site: 'village' }); }
    }
  },
  phases: [
    { id: 'sea', name: 'Sea approach', escalate: false, done: M => !!M.vars.beaten },
    { id: 'mop', name: 'Clean up', straggle: true, done: M => M.vars.raidsOut && M.cleared('r6') && M.phaseTime > 10 },
  ],
  finalize(M, ok) { M.despawn('teth'); if (M.vars.wing?.alive) M.game.enemies?.kill?.(M.vars.wing, 'despawn'); if (!ok) return; M.done('carrier'); },
};
function beat(M, c, line) {
  if (M.vars.beaten) return;
  M.vars.beaten = true; M.unmark('car6'); M.done('carrier');
  if (!c.__parked && M.isOpen('atsea')) M.done('atsea');
  M.say(line, 'good');
}
function launchSeaCarrier(M) {
  const sea = (M.route('sea') || []).map(p => p.clone());
  const pts = sea.length >= 2 ? sea : [v(-300, 0, 1250), v(0, 0, 560), v(120, 0, 200)];
  // hold over the basin, 70 m up: the last point of the sea route is the basin
  const path = pts.map((p, i) => v(p.x, WATER_LEVEL + (i === pts.length - 1 ? 70 : 85), p.z));
  M.spawn({ type: 'carrier', count: 1, pos: path[0], tag: 'car6', fixed: true,
    onSpawn(M2, e) {
      e.hp = e.maxHp = CAR6.hp;
      for (const pod of e.children || []) pod.hp = pod.maxHp = CAR6.pod;
      const d = e.def || {};
      e.__launch = { launchKamikazeEvery: (d.launchKamikazeEvery || 9) * 4, launchPackEvery: (d.launchPackEvery || 14) * 3 };
      e.def = { ...d, launchKamikazeEvery: 1e6, launchPackEvery: (d.launchPackEvery || 14) * (M2.assist ? 4.5 : 3), packSize: 3, launchHunterEvery: Infinity, maxHunters: 0 };
      e.kTimer = 1e6; e.pTimer = 15;
      M2.vars.car = e; M2.vars.carHp = e.hp;
      M2.drive(e, path, CAR6.speed * (M2.assist ? 0.8 : 1));
      M2.marker('car6', 'objective', e.pos, 'CARRIER', { follow: e });
    } });
  M.say('Carrier in sight, south-west, low over the water. It parks over the basin in about three minutes.', 'warn');
}

registerMissions(COAST, [k1, k2, k3, k4, k5, k6]);
/** The sea arch as an optional ring (no marker): the clear part of the passage, flown westwards. */
function archRing(M) {
  const arch = M.landmarkData('arch');
  if (!arch?.a || !arch?.b) return null;
  // the middle of the passage (the world builder opened it to 20 m; best line (-618, 12, 702))
  const T = 0.5, mx = arch.a[0] + (arch.b[0] - arch.a[0]) * T, mz = arch.a[1] + (arch.b[1] - arch.a[1]) * T, dx = arch.b[0] - arch.a[0], dz = arch.b[1] - arch.a[1];
  let nx = dz, nz = -dx; if (nx > 0) { nx = -nx; nz = -nz; }
  return { label: 'SEA ARCH', pos: v(mx, WATER_LEVEL + 12, mz), yaw: Math.atan2(nx, nz), radius: 7, ux: nx / Math.hypot(nx, nz), uz: nz / Math.hypot(nx, nz) };
}
/** The gap under Sallow Creek Bridge as an optional ring (no marker), flown upstream (north). */
function bridgeRing() {
  const B = LAYOUT.bridge; if (!B) return null;
  return { label: 'UNDER THE BRIDGE', pos: v(B.x, WATER_LEVEL + Math.max(4, (B.deckY || 12) * 0.45), B.z), yaw: Math.PI, radius: 5.5 };
}
export { harbourCourse, archRing, bridgeRing };     // for the course probes and tests
