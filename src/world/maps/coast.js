// Map: the coast (Gullhaven). A fictional fishing and freight harbour on a rocky coast: open sea to the
// south, a harbour basin with quays and a breakwater, a freight terminal with gantry cranes and a tank
// farm, a harbour town stepping up the slope, a lighthouse on a cliff headland with a sea stack and an
// arch off its tip, a creek with a low road bridge, and a moor cut by a ravine (the Wyke) inland.
// Pure data and pure functions (no three.js, no world imports): see docs/MAPS.md.
//
// Site roles (the ids every system knows): village = Gullhaven town, plant = the freight terminal and tank
// farm, relay = Corran Head (lighthouse and relay mast). Extra site: bridge = Sallow Creek Bridge.
import { fbm, smoothstep, clamp } from '../../core/math.js';
import { catmull, polyDist } from './curve.js';
import { buildCoastPlan } from './coastPlan.js';

// ---------------------------------------------------------------- layout (units: metres, +X east, +Z south)
const LAYOUT = {
  worldHalf: 2200,
  cell: 12.5,             // finer grid than the valley: quays, the breakwater and the cliffs need it
  playRadius: 1350,
  spawnRadius: 1200,
  spawnAltitude: [110, 240],
  ceiling: 420,
  sites: {
    village: { id: 'village', name: 'Gullhaven', x: -110, z: 10, radius: 115 },
    plant: { id: 'plant', name: 'Gullhaven Terminal', x: 365, z: 150, radius: 125, rot: 0 },
    relay: { id: 'relay', name: 'Corran Head', x: -600, z: 515, radius: 45, hill: 46 },
    bridge: { id: 'bridge', name: 'Sallow Creek Bridge', x: 712, z: 250, radius: 70, extra: true },
  },
  // Sallow Creek Bridge carries the coast road over the creek just above its mouth
  bridge: { x: 712, z: 250, axis: [1, 0], rotY: 0, length: 132, width: 12, deckY: 12, clearance: 12 },
  pads: [
    { id: 'pad-a', name: 'PAD A', label: 'Town quay', x: -30, z: 92, yaw: Math.PI },                 // rail points out over the basin
    { id: 'pad-b', name: 'PAD B', label: 'Freight quay', x: 430, z: 262, yaw: -Math.PI * 0.75 },     // out to sea, clear of the tanks
    { id: 'pad-c', name: 'PAD C', label: 'Corran Head', x: -612, z: 405, yaw: -Math.PI / 2 },         // east along the headland
  ],
  forwardPads: [
    { id: 'pad-d', name: 'BREAKWATER', label: 'Breakwater head', x: 74, z: 428, yaw: Math.PI },      // south, out to sea
    { id: 'pad-e', name: 'WYKE POST', label: 'Moor shoulder', x: -420, z: -520, yaw: 2.6 },           // towards the town and the Wyke mouth
    { id: 'pad-f', name: 'CREEK END', label: 'Sallow Creek', x: 812, z: 150, yaw: -2.2 },             // south-west over the creek mouth
  ],
};

// ---------------------------------------------------------------- terrain features
const WATER_LEVEL = 0;
/** Sallow Creek: north to south, ends at the shore just below the bridge. */
const RIVER = catmull([[930, -1450], [900, -1200], [930, -950], [860, -700], [790, -460], [745, -220], [722, 20], [712, 200], [708, 335]]);
const RIVER_HALF = 15;
/** No lake on the coast: the ellipse sits far outside the world so lakeField() is always large. */
const LAKE = { x: 9000, z: 9000, rx: 10, rz: 10 };
/** The Wyke: a ravine from above the town up into the moor (mouth first). */
const GORGE = catmull([[-330, -130], [-400, -260], [-470, -400], [-560, -540], [-680, -690], [-820, -850], [-980, -1010], [-1150, -1180], [-1350, -1380], [-1550, -1570]]);
const GORGE_HALF = 24;
const POST = { x: -420, z: -520, y: 96, r: 28 };
/** A stone quarry: a stepped bowl in the moor north-east of the town (a landmark from the harbour). */
const QUARRY = { x: 260, z: -330, r: 60, floor: 30 };
/** Harbour basin (rounded box), quays at +4.2 m, floor at -9 m. */
const BASIN = { x0: -65, x1: 265, z0: 115, z1: 330, r: 26 };
/** Breakwater crest line, root to head. */
const MOLE = [[300, 300], [262, 372], [180, 418], [74, 430]];
const MOLE_HALF = 12, MOLE_HEAD = 20, MOLE_Y = 5.2;
/** Flat working aprons (quays, terminal): [x0, z0, x1, z1, y]. */
const APRONS = [[-80, 70, 285, 116, 4.2], [262, 30, 480, 330, 4.2]];
/** The sea stack off Corran Head, the arch's far pier. */
const STACK = { x: -640, z: 745, r: 19, y: 38 };
/** The rock arch from the headland tip to the stack: a span to thread under. */
const ARCH = { a: [-604, 672], b: [-632, 732], w: 15, under: 24, top: 33, open: 12.4 };
/** Arch frame: u along the span from its midpoint (a -> b), v across it (the flying direction through the passage). */
const archUV = (x, z) => { const [ax, az] = ARCH.a, [bx, bz] = ARCH.b, L = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / L, uz = (bz - az) / L, mx = (ax + bx) / 2, mz = (az + bz) / 2;
  return [(x - mx) * ux + (z - mz) * uz, (x - mx) * uz - (z - mz) * ux, L]; };
const HEAD = { x: -600, z: 470, rx: 95, rz: 215 };       // Corran Head lobe
/** Town streets stepping up the slope (the coast road is the lowest street); the last one climbs. */
const STREETS = [[[-215, 8], [-110, 2], [5, -2]], [[-195, -52], [-100, -60], [0, -56]], [[-120, 60], [-112, 2], [-104, -58], [-96, -110]]];

const _r = { d: 0, s: 0 };
function riverHalfAt(s) { return RIVER_HALF + 4 * Math.sin(s * 0.011 + 0.4) + 2 * Math.sin(s * 0.029); }
function lakeField(x, z) { return Math.hypot((x - LAKE.x) / LAKE.rx, (z - LAKE.z) / LAKE.rz); }
function gorgeFloorAt(s) { return 30 + 40 * clamp(s / 900, 0, 1.25) + 30 * clamp((s - 1125) / 900, 0, 1); }

/** z of the open-coast shoreline at x (the sea is south of it). */
function shoreZ(x) { return 300 + 30 * Math.sin(x * 0.0027 + 0.6) + 12 * Math.sin(x * 0.0093 + 2); }
/** Signed distance to the basin box (negative inside). */
function basinSd(x, z) {
  const B = BASIN, cx = (B.x0 + B.x1) / 2, cz = (B.z0 + B.z1) / 2, hx = (B.x1 - B.x0) / 2 - B.r, hz = (B.z1 - B.z0) / 2 - B.r;
  const qx = Math.abs(x - cx) - hx, qz = Math.abs(z - cz) - hz;
  return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - B.r;
}
function segD(px, pz, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1], t = clamp(((px - a[0]) * dx + (pz - a[1]) * dz) / (dx * dx + dz * dz), 0, 1);
  return Math.hypot(px - a[0] - dx * t, pz - a[1] - dz * t);
}
function moleDist(x, z) { let d = 1e9; for (let i = 0; i < MOLE.length - 1; i++) d = Math.min(d, segD(x, z, MOLE[i], MOLE[i + 1])); return d; }
/** Metres inland (positive on land, negative out at sea) from the coast, the basin and the headland. */
function inlandAt(x, z) {
  let d = shoreZ(x) - z;
  const head = (1 - Math.hypot((x - HEAD.x) / HEAD.rx, (z - HEAD.z) / HEAD.rz)) * HEAD.rx;
  d = Math.max(d, head);
  d = Math.min(d, basinSd(x, z));
  return d;
}
/** 1 in the low harbour band (quays, town, creek mouth), 0 on the cliff coast either side. */
const lowBand = x => smoothstep(-470, -300, x) * (1 - smoothstep(880, 1020, x));
/** A cove beach west of the creek mouth: wide shallow shore. */
const beachAt = x => Math.max(0, 1 - Math.abs(x - 560) / 90);

function naturalHeight(x, z) {
  const d = inlandAt(x, z), L = lowBand(x), r = Math.hypot(x, z);
  const cliffTop = 34 + 10 * fbm(x * 0.004 + 3, z * 0.004 + 1, 3);
  const top = cliffTop + (4.2 - cliffTop) * L;
  let h;
  if (d >= 0) {
    h = top + 90 * (1 - Math.exp(-d / 700));                                   // the moor climbs inland
    h += Math.max(0, fbm(x * 0.0035 + 5.1, z * 0.0035 + 8.4) - 0.34) * 120 * smoothstep(180, 700, d);   // hills
    h += fbm(x * 0.02 + 1, z * 0.02 + 4, 3) * 1.8 * smoothstep(20, 120, d);    // small undulation
    h += smoothstep(LAYOUT.playRadius - 150, LAYOUT.playRadius + 650, r) * smoothstep(100, 500, d) * (150 + 420 * Math.pow(fbm(x * 0.0016 + 40, z * 0.0016 + 11), 1.5));   // moorland rim inland
  } else {
    const off = -d, sea = -5 - Math.min(24, off * 0.07) - 3 * fbm(x * 0.01, z * 0.01, 2);
    const w = 7 + (1 - L) * 3 + beachAt(x) * 70;                               // quay wall, cliff, or a beach
    h = top + (sea - top) * smoothstep(0, w, off);
    if (basinSd(x, z) < 0) h = Math.min(h, top + (-9 - top) * smoothstep(0, 7, -basinSd(x, z)));
  }
  // Corran Head: flat top for the lighthouse and the relay
  const R = LAYOUT.sites.relay, dR = Math.hypot(x - R.x, (z - R.z) * 0.55);
  if (d > 0) { const k = smoothstep(150, 60, dR) * smoothstep(0, 25, d); h = h + (R.hill - h) * k; }
  // breakwater: a rubble mound with a flat crest, widening at the head
  const md = Math.min(moleDist(x, z) - MOLE_HALF, Math.hypot(x - MOLE[3][0], z - MOLE[3][1]) - MOLE_HEAD);
  if (md < 18) h = Math.max(h, MOLE_Y + (Math.min(h, -8) - MOLE_Y) * smoothstep(0, 16, md));
  // the sea stack
  const ds = Math.hypot(x - STACK.x, z - STACK.z) - STACK.r;
  if (ds < 12) h = Math.max(h, STACK.y + 4 * fbm(x * 0.05, z * 0.05, 2) + (h - STACK.y) * smoothstep(-2, 10, ds));
  // the Wyke: a ravine cut through a ridge of moor
  const g = polyDist(GORGE, x, z, _r), gd = g.d, gs = g.s;
  if (gd < 380) {
    // a long ridge rising gently from the town end (no cones), with a broken, craggy crest line
    const along = smoothstep(-200, 420, gs) * smoothstep(-120, 260, d - 150);
    const lump = 0.75 + 0.5 * fbm(x * 0.004 + 13, z * 0.004 + 2) + 0.12 * fbm(x * 0.03 + 3, z * 0.03 + 9, 2);
    h += 58 * along * lump * smoothstep(400, 120, gd);
    if (gd < 120) {
      const floor = gorgeFloorAt(gs), w = Math.max(0, gd - GORGE_HALF) / 95;
      const wall = floor + 95 * Math.pow(w, 1.4) + (gd > GORGE_HALF ? 3 * fbm(x * 0.03, z * 0.03 + 8, 2) : 0);
      const fade = 1 - smoothstep(1900, 2150, r);
      h = h + (Math.min(h, wall) - h) * fade * smoothstep(-40, 60, gs);
    }
  }
  // the quarry: a stepped bowl cut into the moor east of the Wyke road
  const dq = Math.hypot((x - QUARRY.x) / 1.3, z - QUARRY.z);
  if (dq < QUARRY.r + 30) { const qy = QUARRY.floor + Math.max(0, Math.floor((dq - QUARRY.r * 0.55) / 9)) * 4.5; h = h + (Math.min(h, qy) - h) * smoothstep(QUARRY.r + 30, QUARRY.r, dq); }
  // flat top for the moor post
  const dPost = Math.hypot(x - POST.x, z - POST.z);
  if (dPost < 120) { const k2 = smoothstep(105, POST.r, dPost); h = h * (1 - k2) + POST.y * k2; }
  // Sallow Creek: a steep little valley down to the sea
  const rv = polyDist(RIVER, x, z, _r), rd = rv.d, rs = rv.s;
  const reach = 1 - smoothstep(1130, 1330, r);
  if (reach > 0 && rd < 150) {
    const hw = riverHalfAt(rs), bank = 16 + 0.5 * Math.max(0, h);
    const bed = WATER_LEVEL - 2.8 + 2.4 * smoothstep(hw * 0.3, hw, rd);
    // by the bridge the banks are short and steep, so the flyable gap under the deck is the channel itself
    const nearBridge = smoothstep(90, 35, Math.abs(z - LAYOUT.bridge.z)) * smoothstep(110, 60, Math.abs(x - LAYOUT.bridge.x));
    const bankB = bank + (5 - bank) * nearBridge;
    const cut = bed + (h - bed) * smoothstep(hw, hw + bankB, rd);
    h = h + (Math.min(h, cut) - h) * reach;
  }
  // the sea-arch passage: a clean channel under the span, at least 2 x ARCH.open wide, deep water below
  { const [u, v] = archUV(x, z);
    if (Math.abs(u) < ARCH.open + 12 && Math.abs(v) < ARCH.w / 2 + 45) {
      const k = (1 - smoothstep(ARCH.open + 1, ARCH.open + 11, Math.abs(u))) * (1 - smoothstep(ARCH.w / 2 + 22, ARCH.w / 2 + 44, Math.abs(v)));
      h = h + (Math.min(h, -7) - h) * k;
    } }
  return h;
}

/** Flattened spots: aprons, the bridge abutments and every launch pad. */
const FLATS = (() => {
  const out = [];
  const B = LAYOUT.bridge;
  for (const e of [-1, 1]) out.push({ x: B.x + B.axis[0] * e * (B.length / 2 + 14), z: B.z + B.axis[1] * e * (B.length / 2 + 14), r: 22, R: 60, y: B.deckY - 0.3 });
  return out;
})();
const PAD_Y = new Map();
function rawHeight(x, z) {
  let h = naturalHeight(x, z);
  for (const [x0, z0, x1, z1, y] of APRONS) {
    const dx = Math.max(x0 - x, 0, x - x1), dz = Math.max(z0 - z, 0, z - z1), dd = Math.hypot(dx, dz);
    if (dd < 45 && h > -1) { const k = smoothstep(45, 4, dd); if (inlandAt(x, z) > -1) h = h + (y - h) * k; }
  }
  for (const f of FLATS) { const dd = Math.hypot(x - f.x, z - f.z); if (dd < f.R) h = h + (f.y - h) * smoothstep(f.R, f.r, dd); }
  for (const p of [...LAYOUT.pads, ...LAYOUT.forwardPads]) {
    const dd = Math.hypot(x - p.x, z - p.z); if (dd > 40 || p.id === 'pad-d') continue;    // the breakwater head is already flat
    let py = PAD_Y.get(p.id); if (py === undefined) PAD_Y.set(p.id, py = naturalHeight(p.x, p.z));
    h = h + (py - h) * smoothstep(40, 16, dd);
  }
  return h;
}

// ---------------------------------------------------------------- defended structures
/**
 * Targets for the three base sites. `make(id, site, kind, name, x, z, radius, height, hp, weight, dims)` is
 * world/targets.js's constructor (pos.y from the terrain); rng is seeded with seeds.targets.
 */
function targets(make, rng, heightAt) {
  const out = [];
  const V = LAYOUT.sites.village, P = LAYOUT.sites.plant, R = LAYOUT.sites.relay;
  // ---- Gullhaven town: a chapel, a water tower and houses stepping up the slope above the quay
  out.push(make('church', 'village', 'church', 'Chapel', V.x - 40, V.z - 30, 16, 34, 140, 2.2, { rotY: 0.1 }));
  out.push(make('watertower', 'village', 'watertower', 'Water tower', V.x + 70, V.z - 70, 8, 29, 70, 1.4, {}));
  const taken = [{ x: V.x - 40, z: V.z - 30, r: 22 }, { x: V.x + 70, z: V.z - 70, r: 14 }];
  for (const p of LAYOUT.pads) taken.push({ x: p.x, z: p.z, r: 26 });
  let n = 0;
  for (let tries = 0; tries < 1500 && n < 36; tries++) {
    const a = rng() * Math.PI * 2, r = 18 + Math.pow(rng(), 0.8) * (V.radius - 20);
    const x = V.x + Math.cos(a) * r * 1.15, z = V.z + Math.sin(a) * r * 0.85;
    if (taken.some(h => Math.hypot(h.x - x, h.z - z) < h.r + 9)) continue;
    if (basinSd(x, z) < 16 || inlandAt(x, z) < 20 || z > 46) continue;          // keep off the quay apron and the water
    if (STREETS.some(st => st.some((q, i) => i > 0 && segD(x, z, st[i - 1], q) < 10)) || Math.abs(z - 62) < 14) continue;   // and off the streets
    const sl = Math.abs(heightAt(x + 6, z) - heightAt(x - 6, z)) + Math.abs(heightAt(x, z + 6) - heightAt(x, z - 6));
    if (sl > 3.2) continue;
    taken.push({ x, z, r: 9 });
    const w = 8 + rng() * 5, d = 7.5 + rng() * 3, h = 5.5 + rng() * 3.5, roofH = 3.4 + rng() * 1.6;
    const rotY = Math.floor(rng() * 2) * Math.PI / 2 + (rng() - 0.5) * 0.15;      // gables face the harbour or run along the slope
    n++;
    out.push(make(`house-${n}`, 'village', 'house', `House ${n}`, x, z, Math.hypot(w, d) / 2, h + roofH, 40, 1,
      { w, d, h, roofH, rotY, wall: Math.floor(rng() * 4), roof: Math.floor(rng() * 4) }));
  }
  // ---- Gullhaven Terminal: warehouse, harbour office, tank farm, substation
  const T = (id, kind, name, x, z, radius, height, hp, weight, dims) => out.push(make(id, 'plant', kind, name, x, z, radius, height, hp, weight, { rotY: 0, ...dims }));
  T('plant-hall', 'hall', 'Transit shed', 330, 95, 36, 18, 320, 3, { w: 62, h: 18, d: 26, rotY: 0 });
  T('plant-block', 'block', 'Harbour office', 300, 48, 12, 22, 200, 2, { w: 16, h: 22, d: 14 });
  for (let k = 0; k < 4; k++) T(`plant-tank-${k + 1}`, 'tank', `Fuel tank ${k + 1}`, 402 + (k % 2) * 34, 58 + Math.floor(k / 2) * 34, 9, 11, 110, 1.5, {});
  T('plant-substation', 'substation', 'Substation', 452, 150, 24, 9, 240, 2.5, { w: 26, h: 9, d: 40, rotY: Math.PI / 2 });
  T('plant-stack-1', 'stack', 'Boiler stack', 466, 108, 4, 46, 130, 1.2, {});
  // ---- Corran Head: the lighthouse, the relay mast and the keeper's cottage
  out.push(make('relay-mast', 'relay', 'mast', 'Relay mast', R.x - 18, R.z - 40, 6, 52, 180, 2.5, {}));
  out.push(make('relay-light', 'relay', 'lighthouse', 'Corran Light', R.x + 2, R.z + 92, 6, 31, 200, 2.2, { r: 4.6, h: 34 }));
  out.push(make('relay-hut', 'relay', 'hut', "Keeper's cottage", R.x + 20, R.z + 12, 6, 5, 60, 0.6, { w: 9, h: 5, d: 6, rotY: 0.1 }));
  return out;
}
/** Extra targets: the three spans of Sallow Creek Bridge (same shape as the valley's road bridge). */
function extraTargets(make) {
  const out = [], B = LAYOUT.bridge;
  for (let k = -1; k <= 1; k++) {
    const x = B.x + B.axis[0] * k * 44, z = B.z + B.axis[1] * k * 44;
    const t = make(`bridge-${k + 2}`, 'bridge', 'bridge', ['West span', 'Centre span', 'East span'][k + 1], x, z, 23, 7, 260, 2,
      { rotY: B.rotY, span: k, len: 44, width: B.width, deckY: B.deckY, w: 44, h: 1.4, d: B.width });
    t.pos.y = B.deckY - 5;
    out.push(t);
  }
  return out;
}

export default {
  id: 'coast',
  name: 'Gullhaven Coast',
  description: 'A fishing and freight harbour on a rocky coast: quays and cranes, a hillside town, a lighthouse headland and open sea.',
  builder: 'coast',
  seeds: { targets: 7741, plan: 3141 },
  layout: LAYOUT,
  terrain: { waterLevel: WATER_LEVEL, river: RIVER, riverHalf: RIVER_HALF, riverHalfAt, lake: LAKE, lakeField, gorge: GORGE, gorgeHalf: GORGE_HALF, gorgeFloorAt, post: POST, rawHeight },
  // feature data the coast builder and the tests read
  features: { archUV, QUARRY, STREETS, shoreZ, inlandAt, basinSd, moleDist, BASIN, MOLE, MOLE_HALF, MOLE_HEAD, MOLE_Y, APRONS, STACK, ARCH, HEAD, lowBand },
  water: { river: true, lake: false, sea: { level: WATER_LEVEL, extent: 9000 } },
  roles: { village: 'harbour town', plant: 'freight terminal and tank farm', relay: 'lighthouse headland' },
  routes: {
    convoy: 'Coast road: clifftop from the west, down through Gullhaven, along the quay, over Sallow Creek Bridge to the east',
    east: 'Coast road east of the terminal gate, over the bridge',
    gorge: 'The Wyke floor, 14 m up, mouth above the town to the moor rim',
    river: 'Sallow Creek, 3.5 m over the water, from the moor down to the sea',
    sea: 'Sea approach: low over the water from the south into the harbour mouth (carriers, raiders)',
    post: 'Track up to Wyke Post', gorgeTrack: 'Track on the floor of the Wyke', headland: 'Lane out to Corran Head',
  },
  landmarks: ['bridge', 'gorgeMouth', 'gorgeExit', 'post', 'plantGate', 'searchlights', 'lighthouse', 'arch', 'stack', 'breakwater', 'harbourMouth', 'village', 'plant', 'relay'],
  // enemies may come from anywhere on the ring; the sea arc is where carriers and low raiders come from
  approach: { ring: LAYOUT.spawnRadius, altitude: LAYOUT.spawnAltitude, bearings: null, sea: [110, 250] },
  sky: { conditions: 'seafog', fogScale: 1 },
  // ground texture overlays: shore/beach band and the Wyke's scree floor ([x0, z0, x1, z1, metres per pixel]); paved aprons
  groundMap: { waterBox: [-1500, -420, 1500, 1300, 2], gorgeBox: [-1620, -1620, -300, -100], aprons: [APRONS[0].slice(0, 4)] },
  // bird flocks [x, z, height above ground, radius]: gulls over the harbour, the cliffs and the headland
  flocks: [[100, 210, 22, 80], [-380, 330, 45, 110], [-620, 640, 40, 70], [320, -520, 60, 120], [80, 430, 18, 60], [520, 380, 25, 90]],
  dressing: { trees: { conifer: 0.15, broadleaf: 0.85, windBent: true }, fields: 'moor pasture', forest: false, clutter: 'coastal scrub' },
  createPlan: buildCoastPlan,
  targets, extraTargets,
};
