// Ground plan: where fields, roads, lanes, yards, ponds, farms, hamlets and wind turbines go.
// Pure deterministic data (no three.js) shared by the painted ground texture (groundMap.js)
// and the scenery placement (scenery.js), so that hedges follow field edges, trees keep off
// roads, fences enclose the painted yards, and so on.
import { mulberry32, hash2, smoothstep, clamp, fbm } from '../core/math.js';
import { LAYOUT } from './layout.js';
import { heightAt } from './terrain.js';

// ---------------- field grid (rotated parcels) ----------------
const FA = Math.atan2(0.39, 0.92);
export const FIELD = { angle: FA, c: Math.cos(FA), s: Math.sin(FA), U: 128, V: 76, margin: 2.4 };
/** world -> field coords */
export const fieldU = (x, z) => x * FIELD.c + z * FIELD.s;
export const fieldV = (x, z) => -x * FIELD.s + z * FIELD.c;
/** field coords -> world */
export const fieldX = (u, v) => u * FIELD.c - v * FIELD.s;
export const fieldZ = (u, v) => u * FIELD.s + v * FIELD.c;

// crop types: 0 plowed, 1 green crop, 2 stubble (bales), 3 meadow, 4 dark crop, 5 woodlot, 6 orchard
export const CROP = { PLOWED: 0, GREEN: 1, STUBBLE: 2, MEADOW: 3, DARK: 4, WOOD: 5, ORCHARD: 6 };

/** Deterministic description of field cell (iu, iv). */
export function fieldCell(iu, iv) {
  const h = hash2(iu * 3 + 11, iv * 5 - 7), h2 = hash2(iu - 91, iv + 37), h3 = hash2(iu * 7 + 3, iv * 2 + 51);
  let type = h < 0.2 ? CROP.PLOWED : h < 0.42 ? CROP.GREEN : h < 0.6 ? CROP.STUBBLE : h < 0.8 ? CROP.MEADOW : h < 0.92 ? CROP.DARK : CROP.WOOD;
  const split = h2 < 0.3 ? 1 : h2 < 0.42 ? 2 : 0;       // 1: two halves along u, 2: three strips along v
  return { type, type2: Math.floor(h3 * 5), split, dir: h2 * 7 % 1 < 0.6 ? 0 : 1, shade: 0.9 + h3 * 0.2 };
}
/** Boundary treatment of the edge on the low-u side ('u') or low-v side ('v') of a cell: 0 none, 1 hedge, 2 tree line, 3 fence. */
export function fieldEdge(iu, iv, side) {
  const h = side === 'u' ? hash2(iu * 13 + 5, iv * 17 + 1) : hash2(iu * 19 - 8, iv * 23 + 9);
  return h < 0.3 ? 0 : h < 0.62 ? 1 : h < 0.84 ? 2 : 3;
}

// ---------------- helpers ----------------
function catmull(pts, spacing) {
  // centripetal-ish Catmull-Rom sampled at roughly `spacing` metres; returns [[x, z], ...]
  const out = [];
  const P = i => pts[clamp(i, 0, pts.length - 1)];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    const n = Math.max(1, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / spacing));
    for (let k = 0; k < n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      out.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  out.push(pts[pts.length - 1].slice());
  return out;
}
function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  const t = l2 > 0 ? clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1) : 0;
  return Math.hypot(px - ax - dx * t, pz - az - dz * t);
}

let cached = null, cachedFor = null;

/**
 * Build (or return the cached) plan for a set of targets and pads.
 * @returns plan object; see the bottom of this function for its fields.
 */
export function createPlan(targets, pads) {
  if (cached && cachedFor === targets) return cached;
  const rng = mulberry32(90210);
  const V = LAYOUT.sites.village, P = LAYOUT.sites.plant, R = LAYOUT.sites.relay;
  const pc = Math.cos(P.rot), ps = Math.sin(P.rot);
  /** plant local -> world */
  const plantW = (lx, lz) => [P.x + lx * pc + lz * ps, P.z - lx * ps + lz * pc];
  /** world -> plant local */
  const plantL = (x, z) => { const dx = x - P.x, dz = z - P.z; return [dx * pc - dz * ps, dx * ps + dz * pc]; };
  const APRON = { x0: -104, x1: 104, z0: -86, z1: 128 };
  const apronDist = (x, z) => {  // signed distance to the plant apron rectangle (negative inside)
    const [lx, lz] = plantL(x, z);
    const dx = Math.max(APRON.x0 - lx, lx - APRON.x1), dz = Math.max(APRON.z0 - lz, lz - APRON.z1);
    return dx > 0 && dz > 0 ? Math.hypot(dx, dz) : Math.max(dx, dz);
  };
  const villageDist = (x, z) => Math.hypot((x - V.x) / 1.12, (z - V.z) / 0.86);   // houses fill an ellipse

  // ---------- ponds ----------
  const [cpx, cpz] = plantW(-141, 28);
  const ponds = [
    { x: cpx, z: cpz, rx: 24, rz: 52, rot: P.rot, name: 'cooling pond' },
    { x: V.x + 34, z: V.z + 136, rx: 20, rz: 13, rot: 0.3, name: 'village pond' },
  ];
  const pondDist = (x, z) => {   // approx signed distance (negative inside), metres
    let best = 1e9;
    for (const p of ponds) {
      const c = Math.cos(p.rot), s = Math.sin(p.rot), dx = x - p.x, dz = z - p.z;
      const lx = dx * c - dz * s, lz = dx * s + dz * c;
      const k = Math.hypot(lx / p.rx, lz / p.rz);
      best = Math.min(best, (k - 1) * Math.min(p.rx, p.rz));
    }
    return best;
  };

  // ---------- structures to keep clear of ----------
  const solids = targets.map(t => ({ x: t.pos.x, z: t.pos.z, r: t.radius, t }));
  const solidClear = (x, z) => { let best = 1e9; for (const s of solids) best = Math.min(best, Math.hypot(s.x - x, s.z - z) - s.r); return best; };

  // ---------- village street (searched so it threads between the houses) ----------
  const vSolids = solids.filter(s => s.t.site === 'village');
  const A = [V.x - 156, V.z + 36], B = [V.x + 152, V.z - 46];
  // shortest path on a 4 m grid that keeps a clearance from every building
  let via = [], streetClear = 0;
  {
    const G = 4, x0 = V.x - 164, z0 = V.z - 64, nx = 83, nz = 37, N = nx * nz;
    const clear = new Float32Array(N);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      let m = 1e9; const x = x0 + i * G, z = z0 + j * G;
      for (const s of vSolids) m = Math.min(m, Math.hypot(s.x - x, s.z - z) - s.r);
      clear[j * nx + i] = m;
    }
    const node = p => clamp(Math.round((p[1] - z0) / G), 0, nz - 1) * nx + clamp(Math.round((p[0] - x0) / G), 0, nx - 1);
    for (const need of [5.2, 4.2, 3.2, 0]) {
      const dist = new Float32Array(N).fill(1e9), prev = new Int32Array(N).fill(-1), done = new Uint8Array(N);
      const s0 = node(A), s1 = node(B); dist[s0] = 0;
      for (;;) {
        let u = -1, bd = 1e9;
        for (let k = 0; k < N; k++) if (!done[k] && dist[k] < bd) { bd = dist[k]; u = k; }
        if (u < 0 || u === s1) break;
        done[u] = 1;
        const ui = u % nx, uj = (u / nx) | 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue;
          const i = ui + di, j = uj + dj; if (i < 0 || j < 0 || i >= nx || j >= nz) continue;
          const v = j * nx + i; if (done[v] || clear[v] < need) continue;
          const w = Math.hypot(di, dj) * G * (1 + Math.max(0, 7 - clear[v]) * 0.12), nd = dist[u] + w;
          if (nd < dist[v]) { dist[v] = nd; prev[v] = u; }
        }
      }
      if (prev[s1] < 0) continue;
      streetClear = need;
      const path = []; for (let k = s1; k >= 0; k = prev[k]) path.push([x0 + (k % nx) * G, z0 + ((k / nx) | 0) * G]);
      path.reverse();
      for (let k = 5; k < path.length - 4; k += 5) via.push(path[k]);
      break;
    }
  }

  // ---------- farms and hamlets (searched on flat open ground) ----------
  const openGround = (x, z, reach) => {
    for (const [ox, oz] of [[0, 0], [reach, 0], [-reach, 0], [0, reach], [0, -reach]]) if (heightAt(x + ox, z + oz) > 2.2) return false;
    return true;
  };
  const steads = [];
  for (let i = 0; i < 6000 && steads.length < 13; i++) {
    const a = rng() * Math.PI * 2, r = 330 + rng() * 800, x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (!openGround(x, z, 45)) continue;
    if (Math.hypot(x - V.x, z - V.z) < 300 || Math.hypot(x - P.x, z - P.z) < 320 || Math.hypot(x - R.x, z - R.z) < 240) continue;
    if (pads.some(p => Math.hypot(p.x - x, p.z - z) < 150)) continue;
    if (steads.some(f => Math.hypot(f.x - x, f.z - z) < 290)) continue;
    // snap to the middle of a field cell so the yard sits inside one parcel
    const iu = Math.floor(fieldU(x, z) / FIELD.U), iv = Math.floor(fieldV(x, z) / FIELD.V);
    const u = (iu + 0.5) * FIELD.U, v = (iv + 0.5) * FIELD.V;
    const fx = fieldX(u, v), fz = fieldZ(u, v);
    if (!openGround(fx, fz, 45)) continue;
    steads.push({ x: fx, z: fz, y: heightAt(fx, fz), rot: FIELD.angle + Math.floor(rng() * 2) * Math.PI, iu, iv, seed: Math.floor(rng() * 1e6) });
  }
  // the three steads furthest out (in different directions) become hamlets
  const hamlets = [];
  const byDist = steads.slice().sort((a, b) => Math.hypot(b.x, b.z) - Math.hypot(a.x, a.z));
  for (const s of byDist) {
    if (hamlets.length >= 3) break;
    if (hamlets.some(h => Math.hypot(h.x - s.x, h.z - s.z) < 800)) continue;
    hamlets.push(s);
  }
  const farms = steads.filter(s => !hamlets.includes(s));

  // ---------- roads ----------
  // kind: 'main' asphalt, 'lane' gravel, 'track' dirt ruts, 'service' plant concrete road
  const roads = [];
  const addRoad = (kind, width, ctrl, spacing = 6) => { const pts = catmull(ctrl, spacing); roads.push({ kind, width, pts }); return pts; };
  const gateS = plantW(-70, 128), gateN = plantW(5, -86);
  const west = hamlets.slice().sort((a, b) => a.x - b.x)[0], east = hamlets.slice().sort((a, b) => b.x - a.x)[0];
  const other = hamlets.find(h => h !== west && h !== east);
  const mid = (a, b, k, bend) => [a[0] + (b[0] - a[0]) * k - (b[1] - a[1]) * bend, a[1] + (b[1] - a[1]) * k + (b[0] - a[0]) * bend];
  // village <-> plant through the valley centre, continuing through the village
  const mainCtrl = [];
  if (west) { const w = [west.x, west.z], a0 = [V.x - 300, V.z + 100]; mainCtrl.push(w, mid(w, a0, 0.5, 0.08)); }
  mainCtrl.push([V.x - 300, V.z + 100], A, ...via, B, [-90, 60], [60, -20], plantW(-90, 190), plantW(-70, 150), gateS);
  const mainPts = addRoad('main', 7, mainCtrl);
  // plant north gate out to the east
  const eastCtrl = [gateN, plantW(8, -130), [P.x + 250, P.z - 250]];
  if (east) { const e = [east.x, east.z], a0 = [P.x + 250, P.z - 250]; eastCtrl.push(mid(a0, e, 0.5, -0.07), e); } else eastCtrl.push([P.x + 480, P.z - 300]);
  addRoad('main', 7, eastCtrl);
  // lane up to the relay
  addRoad('lane', 4.6, [[-40, 60], [0, 200], [R.x - 60, R.z - 90], [R.x - 10, R.z - 20]]);
  // third hamlet joins the nearest point of the main road
  const nearestOn = (pts, x, z) => { let b = pts[0], bd = 1e9; for (const p of pts) { const d = Math.hypot(p[0] - x, p[1] - z); if (d < bd) { bd = d; b = p; } } return b; };
  if (other) { const j = nearestOn(mainPts, other.x, other.z), o = [other.x, other.z]; addRoad('lane', 5, [o, mid(o, j, 0.5, 0.1), j]); }
  // plant perimeter service road (closed loop, plant local coords) and links to the gates
  {
    const x0 = -95, x1 = 95, z0 = -78, z1 = 119, r = 14, loop = [];
    const corners = [[x1 - r, z0 + r, -Math.PI / 2], [x1 - r, z1 - r, 0], [x0 + r, z1 - r, Math.PI / 2], [x0 + r, z0 + r, Math.PI]];
    for (const [cx, cz, a0] of corners) for (let k = 0; k <= 4; k++) { const a = a0 + k / 4 * Math.PI / 2; loop.push(plantW(cx + Math.cos(a) * r, cz + Math.sin(a) * r)); }
    loop.push(loop[0].slice());
    const pts = [];
    for (let i = 0; i < loop.length - 1; i++) { const a = loop[i], b = loop[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 6)); for (let k = 0; k < n; k++) pts.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); }
    pts.push(loop[0].slice());
    roads.push({ kind: 'service', width: 6, pts });
    roads.push({ kind: 'service', width: 6, pts: catmull([gateS, plantW(-70, 119)], 4) });
    roads.push({ kind: 'service', width: 6, pts: catmull([gateN, plantW(5, -78)], 4) });
    roads.push({ kind: 'service', width: 5, pts: catmull([plantW(-95, 66), plantW(95, 66)], 6) });   // cross road south of the hall
  }
  // spurs to the valley launch pads
  for (const p of pads) {
    if (Math.hypot(p.x - R.x, p.z - R.z) < 120) continue;
    const j = nearestOn(mainPts, p.x, p.z), d = Math.hypot(j[0] - p.x, j[1] - p.z);
    if (d > 10) addRoad('lane', 4, [[p.x, p.z], j], 5);
  }
  // farm tracks
  for (const f of farms) { const j = nearestOn(mainPts, f.x, f.z), o = [f.x, f.z]; addRoad('track', 3.2, [o, mid(o, j, 0.5, (hash2(f.seed, 3) - 0.5) * 0.25), j], 7); }

  // ---------- village lanes: grow a tree from the street to every house ----------
  const lanes = [];
  {
    const street = mainPts.filter(p => villageDist(p[0], p[1]) < V.radius + 30);
    const tree = street.map(p => [p[0], p[1]]);
    const left = vSolids.slice();
    while (left.length && tree.length) {
      let bi = 0, bj = 0, bd = 1e9;
      for (let i = 0; i < left.length; i++) for (let j = 0; j < tree.length; j++) {
        const d = Math.hypot(left[i].x - tree[j][0], left[i].z - tree[j][1]);
        if (d < bd) { bd = d; bi = i; bj = j; }
      }
      const s = left.splice(bi, 1)[0];
      lanes.push({ a: [s.x, s.z], b: tree[bj].slice() });
      tree.push([s.x, s.z]);
    }
    for (const l of lanes) roads.push({ kind: 'lane', width: 3.4, pts: catmull([l.a, l.b], 4), village: true });
  }

  // ---------- road lookup grid ----------
  const RC = 28, roadGrid = new Map();
  for (const r of roads) for (const p of r.pts) {
    const key = Math.floor(p[0] / RC) + ',' + Math.floor(p[1] / RC);
    let cell = roadGrid.get(key); if (!cell) roadGrid.set(key, cell = []);
    cell.push(p[0], p[1], r.width / 2);
  }
  /** Distance (m) from (x, z) to the nearest road edge; large if none nearby. Negative on the road. */
  const roadDist = (x, z) => {
    const cx = Math.floor(x / RC), cz = Math.floor(z / RC);
    let best = 1e9;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const cell = roadGrid.get((cx + i) + ',' + (cz + j)); if (!cell) continue;
      for (let k = 0; k < cell.length; k += 3) { const d = Math.hypot(cell[k] - x, cell[k + 1] - z) - cell[k + 2]; if (d < best) best = d; }
    }
    return best;
  };

  // ---------- village yards ----------
  const yards = [];
  for (const s of vSolids) {
    const t = s.t; if (t.kind !== 'house') continue;
    let clear = 1e9;
    for (const o of vSolids) if (o !== s) clear = Math.min(clear, Math.hypot(o.x - s.x, o.z - s.z) - o.r - 0.8);
    const { w, d, rotY } = t.dims;
    let hw = w / 2 + 4 + rng() * 5, hd = d / 2 + 4 + rng() * 6;
    const k = Math.min(1, clear / Math.hypot(hw, hd));
    hw *= k; hd *= k;
    if (hw < w / 2 + 1.6 || hd < d / 2 + 1.6) continue;
    yards.push({ x: s.x, z: s.z, y: t.pos.y, hw, hd, rot: rotY, kind: Math.floor(rng() * 4), house: t });
  }

  // ---------- wind turbines on a ridge ----------
  const turbines = [];
  {
    const peaks = [];
    for (let x = -1250; x <= 1250; x += 50) for (let z = -1250; z <= 1250; z += 50) {
      if (Math.hypot(x, z) > 1240) continue;
      const h = heightAt(x, z); if (h < 45 || h > 230) continue;
      if (Math.hypot(x - R.x, z - R.z) < 330) continue;
      let top = true;
      for (let a = 0; a < 8 && top; a++) if (heightAt(x + Math.cos(a * 0.785) * 110, z + Math.sin(a * 0.785) * 110) > h + 1) top = false;
      if (top) peaks.push({ x, z, y: h });
    }
    // prefer one compact group: sort by distance from the highest peak in the north-west quarter, fall back to any
    const pool = peaks.filter(p => p.x < 100 && p.z < -250).length >= 3 ? peaks.filter(p => p.x < 100 && p.z < -250) : peaks;
    pool.sort((a, b) => b.y - a.y);
    for (const p of pool) { if (turbines.length >= 6) break; if (turbines.some(t => Math.hypot(t.x - p.x, t.z - p.z) < 170)) continue; turbines.push({ ...p, phase: rng() * 6.28, yaw: 0.6 + (rng() - 0.5) * 0.3 }); }
  }

  // ---------- non-target structures (decor) ----------
  // rotY is a three.js Y rotation; x/z world; sizes in metres. scenery.js builds the meshes,
  // groundMap.js paints soft shadows under them.
  const decor = [], vehicles = [], lamps = [], fenceRuns = [], pipes = [];
  const steadLocal = s => {
    const sg = Math.cos(s.rot - FIELD.angle) > 0 ? 1 : -1;
    return { sg, rotY: -s.rot, w: (lx, lz) => [s.x + fieldX(lx * sg, lz * sg), s.z + fieldZ(lx * sg, lz * sg)] };
  };
  const put = (kind, x, z, rotY, o = {}) => { const d = { kind, x, z, y: heightAt(x, z), rotY, ...o }; decor.push(d); return d; };
  const car = (x, z, rotY, type = 'car') => vehicles.push({ type, x, z, y: heightAt(x, z), rotY, tint: Math.floor(rng() * 6) });
  for (const f of farms) {
    const L = steadLocal(f), r2 = mulberry32(f.seed), flip = r2() < 0.5 ? -1 : 1;
    f.half = [50, 30];
    put('farmhouse', ...L.w(-28 * flip, -9), L.rotY, { w: 11 + r2() * 2, d: 8, h: 5.4, roofH: 3.4, wall: Math.floor(r2() * 4), roof: Math.floor(r2() * 4) });
    put('barn', ...L.w(8 * flip, -8), L.rotY, { w: 24 + r2() * 6, d: 12, h: 6.5, roofH: 4.2, roof: Math.floor(r2() * 4) });
    put('shed', ...L.w(6 * flip, 15), L.rotY + Math.PI, { w: 15, d: 7, h: 3.8 });
    put('silo', ...L.w(31 * flip, -12), 0, { r: 3.1, h: 12 + r2() * 4 });
    if (r2() < 0.6) put('silo', ...L.w(31 * flip, -4), 0, { r: 2.6, h: 10 + r2() * 3 });
    put('baleStack', ...L.w(30 * flip, 14), L.rotY, { n: 2 + Math.floor(r2() * 3) });
    car(...L.w(-10 * flip, 12), L.rotY + r2() * 0.6, 'tractor');
    if (r2() < 0.7) car(...L.w(-30 * flip, 4), L.rotY + Math.PI / 2 + (r2() - 0.5) * 0.3, 'car');
    if (r2() < 0.5) car(...L.w(-18 * flip, 14), L.rotY + (r2() - 0.5) * 0.5, 'trailer');
  }
  for (const hm of hamlets) {
    const L = steadLocal(hm), r2 = mulberry32(hm.seed);
    hm.half = [100, 44]; hm.lane = [L.w(-96, 0), L.w(96, 0)];
    roads.push({ kind: 'lane', width: 4.4, pts: catmull(hm.lane, 6) });
    for (let k = 0; k < 7; k++) for (const side of [-1, 1]) {
      if (r2() < 0.2) continue;
      const lx = -82 + k * 27 + (r2() - 0.5) * 7, lz = side * (15 + r2() * 7);
      const w = 9 + r2() * 5, d = 7.5 + r2() * 2.5;
      put('cottage', ...L.w(lx, lz), L.rotY + (side > 0 ? Math.PI : 0) + (r2() - 0.5) * 0.2, { w, d, h: 5 + r2() * 2.5, roofH: 3.2 + r2() * 1.4, wall: Math.floor(r2() * 4), roof: Math.floor(r2() * 4) });
      if (r2() < 0.45) put('shed', ...L.w(lx + (r2() < 0.5 ? -9 : 9), lz + side * 9), L.rotY + (side > 0 ? 0 : Math.PI), { w: 5, d: 4, h: 2.6 });
      if (r2() < 0.4) car(...L.w(lx + 6, side * 5.2), L.rotY + (r2() < 0.5 ? 0 : Math.PI));
    }
    put('barn', ...L.w(-60 + r2() * 120, 36 * (r2() < 0.5 ? -1 : 1)), L.rotY, { w: 20, d: 10, h: 6, roofH: 4, roof: 1 });
    for (let k = 0; k < 5; k++) { const [x, z] = L.w(-80 + k * 40, k % 2 ? 4.6 : -4.6); lamps.push({ x, z, y: heightAt(x, z), h: 6 }); }
  }
  // plant yard
  {
    const W = (kind, lx, lz, o = {}, rot = 0) => put(kind, ...plantW(lx, lz), P.rot + rot, o);
    W('gatehouse', -60, 123, { w: 6, d: 5, h: 3.2 });
    W('gatehouse', 14, -82, { w: 5, d: 4, h: 3.0 });
    W('workshop', -6, -66, { w: 16, d: 9, h: 4.6 });
    W('workshop', 80, 104, { w: 12, d: 9, h: 5 }, Math.PI / 2);
    for (const [lx, lz, r, h] of [[32, 97, 10, 6], [50, 101, 12, 7.5], [68, 95, 9, 5.5]]) W('pile', lx, lz, { r, h, tone: 0 });
    W('pile', 84, 84, { r: 6, h: 3.4, tone: 1 });
    W('conveyor', 51, 71, { len: 38, h0: 2.5, h1: 20 }, Math.PI / 2);
    for (const [lx, lz, r, h] of [[86, 56, 2.6, 8], [86, 49, 2.6, 8], [-84, 20, 3.4, 6]]) W('silo', lx, lz, { r, h });
    let ci = 0;
    for (let row = 0; row < 3; row++) for (let k = 0; k < 3; k++) {
      const lx = -84 + k * 7.0 + (row === 1 ? 0.6 : 0), lz = 80 + row * 13.4;
      const n = 1 + ((row * 3 + k) * 7 % 3 === 0 ? 1 : 0) + ((row + k) % 4 === 0 ? 1 : 0);
      for (let s = 0; s < n; s++) put('container', ...plantW(lx, lz), P.rot + Math.PI / 2 + (s ? 0.03 : 0), { tint: ci++ % 5, lift: s * 2.62 });
    }
    for (const [lx, lz] of [[-88, -72], [88, -72], [-88, 20], [88, 20], [-88, 112], [88, 112], [0, 122], [-20, -80]]) { const [x, z] = plantW(lx, lz); lamps.push({ x, z, y: heightAt(x, z), h: 20, flood: true }); }
    // pipe racks (local endpoints, height, pipe count)
    for (const [a, b, h, n] of [[[-30, 25], [-30, 3], 5, 3], [[30, 25], [34, -11], 5, 3], [[-78, 59.5], [70, 59.5], 5.5, 4], [[63, 59.5], [70, 16], 4.2, 2], [[-63, 46], [-63, 59.5], 5.5, 2]])
      pipes.push({ a: plantW(...a), b: plantW(...b), h, n });
    // perimeter fence with gaps at the two gates
    const F = [[-102, -84], [-3, -84], null, [13, -84], [102, -84], [102, 126], [-62, 126], null, [-78, 126], [-102, 126], [-102, -84]];
    for (let i = 0; i < F.length - 1; i++) if (F[i] && F[i + 1]) fenceRuns.push({ a: plantW(...F[i]), b: plantW(...F[i + 1]), kind: 'chain', h: 2.6 });
    // staff car park outside the south gate, a few vehicles inside
    for (let row = 0; row < 2; row++) for (let k = 0; k < 11; k++) if (rng() < 0.62) { const [x, z] = plantW(-48 + k * 5.4, 137.5 + row * 12.5); car(x, z, P.rot + Math.PI / 2 + (row ? Math.PI : 0) + (rng() - 0.5) * 0.08); }
    for (const [lx, lz, rot, type] of [[-95, 40, 0, 'truck'], [40, 66, Math.PI / 2, 'truck'], [-20, 66, Math.PI / 2, 'car'], [95, -20, 0, 'car'], [60, 112, 0.4, 'truck'], [-70, 100, 0, 'car']]) { const [x, z] = plantW(lx, lz); car(x, z, P.rot + rot, type); }
  }
  const carPark = { corners: [plantW(-54, 131), plantW(14, 131), plantW(14, 157), plantW(-54, 157)] };
  // relay hill
  put('workshop', R.x + 13, R.z + 10, 0.2, { w: 4, d: 3, h: 2.4 });
  car(R.x - 9, R.z - 16, 0.9, 'car');
  // village: sheds in some yards, parked cars by the lanes, lamps along the street
  for (const y of yards) {
    const c = Math.cos(-y.rot), s = Math.sin(-y.rot), toW = (lx, lz) => [y.x + lx * c - lz * s, y.z + lx * s + lz * c];
    if (y.hw - y.house.dims.w / 2 > 4.2 && rng() < 0.6) { const [x, z] = toW((y.hw - 2.2) * (rng() < 0.5 ? -1 : 1), (y.hd - 2.4) * (rng() < 0.5 ? -1 : 1)); if (solidClear(x, z) > 2.6 && roadDist(x, z) > 2) put('shed', x, z, y.rot, { w: 3.6, d: 3, h: 2.4 }); }
    if (rng() < 0.4) { const [x, z] = toW((y.house.dims.w / 2 + 2.2) * (rng() < 0.5 ? -1 : 1), (rng() - 0.5) * 4); if (solidClear(x, z) > 1.6) car(x, z, y.rot + Math.PI / 2 + (rng() - 0.5) * 0.3); }
  }
  {
    let acc = 0, side = 1;
    for (let i = 1; i < mainPts.length; i++) {
      const a = mainPts[i - 1], b = mainPts[i]; acc += Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (acc < 30) continue; acc = 0; side = -side;
      const inVillage = villageDist(b[0], b[1]) < V.radius + 20;
      if (!inVillage) continue;
      const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1, x = b[0] - dz / l * 5.6 * side, z = b[1] + dx / l * 5.6 * side;
      if (solidClear(x, z) > 2) lamps.push({ x, z, y: heightAt(x, z), h: 6.5 });
    }
  }
  const decorClear = (x, z) => { let b = 1e9; for (const d of decor) b = Math.min(b, Math.hypot(d.x - x, d.z - z) - (d.r || Math.hypot(d.w || 4, d.d || 4) / 2)); return b; };

  // ---------- queries ----------
  /** 0..1: how much (x, z) is cultivated valley floor. */
  const fieldness = (x, z) => {
    const h = heightAt(x, z); if (h > 7) return 0;
    let f = 1 - smoothstep(1.6, 7, h);
    f *= smoothstep(V.radius + 4, V.radius + 26, villageDist(x, z));
    f *= smoothstep(2, 16, apronDist(x, z));
    f *= smoothstep(1, 10, pondDist(x, z));
    for (const p of pads) f *= smoothstep(16, 28, Math.hypot(p.x - x, p.z - z));
    f *= smoothstep(R.radius + 40, R.radius + 120, Math.hypot(x - R.x, z - R.z));
    return f;
  };
  /** Signed distance (negative inside) to the nearest farmyard / hamlet rectangle. */
  const steadDist = (x, z) => {
    let b = 1e9;
    for (const s of steads) b = Math.min(b, Math.max(Math.abs(fieldU(x - s.x, z - s.z)) - s.half[0], Math.abs(fieldV(x - s.x, z - s.z)) - s.half[1]));
    return b;
  };
  /** Forest density 0..1 (hills and scattered woods). */
  const forest = (x, z) => {
    const h = heightAt(x, z);
    const n = fbm(x * 0.0042 + 31.7, z * 0.0042 + 17.3, 4);
    let d = smoothstep(0.42, 0.6, n) * 0.85 + 0.08;
    d *= 0.35 + 0.65 * smoothstep(4, 45, h);
    d *= 1 - smoothstep(200, 290, h);
    return d;
  };
  /** True when scenery of footprint radius `pad` must not be placed at (x, z). */
  const blocked = (x, z, pad = 2) => {
    if (solidClear(x, z) < pad + 1.5) return true;
    if (roadDist(x, z) < pad) return true;
    if (pondDist(x, z) < pad + 1) return true;
    for (const p of pads) if (Math.hypot(p.x - x, p.z - z) < 13 + pad) return true;
    return false;
  };

  // ---------- vegetation and field furniture ----------
  // trees: [x, y, z, scale, rot, tint 0..1]; hedges: [x, y, z, rotY, length, height]; fences: [x, y, z, rotY, length]
  const veg = { conifers: [], broadleaf: [], bushes: [], hedges: [], fences: [], rocks: [], bales: [] };
  {
    const vr = mulberry32(555);
    const tree = (x, z, kind, s) => {
      (kind ? veg.broadleaf : veg.conifers).push([x, heightAt(x, z), z, s, vr() * 6.28, vr()]);
    };
    // forests and scattered trees
    for (let i = 0; i < 90000 && veg.conifers.length + veg.broadleaf.length < 9000; i++) {
      const a = vr() * Math.PI * 2, r = Math.sqrt(vr()) * 1620, x = Math.cos(a) * r, z = Math.sin(a) * r;
      const h = heightAt(x, z); if (h > 290) continue;
      if (vr() > forest(x, z)) continue;
      if (h < 7 && fieldness(x, z) > 0.25) continue;
      if (apronDist(x, z) < 8 || steadDist(x, z) < 2 || blocked(x, z, 2.5)) continue;
      tree(x, z, vr() > smoothstep(15, 110, h) * 0.75 + 0.12 ? 1 : 0, 0.85 + vr() * 0.9);
    }
    // field cells: woodlots, hedges, tree lines, fences, bales
    const span = Math.ceil(1500 / FIELD.V);
    for (let iu = -span; iu <= span; iu++) for (let iv = -span; iv <= span; iv++) {
      const u0 = iu * FIELD.U, v0 = iv * FIELD.V, cx = fieldX(u0 + FIELD.U / 2, v0 + FIELD.V / 2), cz = fieldZ(u0 + FIELD.U / 2, v0 + FIELD.V / 2);
      if (Math.hypot(cx, cz) > 1500) continue;
      const cell = fieldCell(iu, iv), fc = fieldness(cx, cz), inStead = steadDist(cx, cz) < 0;
      if (fc > 0.5 && !inStead) {
        if (cell.type === CROP.WOOD) for (let k = 0; k < 70; k++) {
          const u = u0 + 5 + vr() * (FIELD.U - 10), v = v0 + 5 + vr() * (FIELD.V - 10), x = fieldX(u, v), z = fieldZ(u, v);
          if (fieldness(x, z) > 0.4 && !blocked(x, z, 2.5)) tree(x, z, vr() < 0.8 ? 1 : 0, 0.9 + vr() * 0.8);
        }
        if (cell.type === CROP.STUBBLE || (cell.split && cell.type2 === CROP.STUBBLE)) {
          const n = 5 + Math.floor(vr() * 9);
          for (let k = 0; k < n; k++) {
            const u = u0 + 8 + vr() * (FIELD.U - 16), v = v0 + 8 + vr() * (FIELD.V - 16), x = fieldX(u, v), z = fieldZ(u, v);
            if (fieldness(x, z) > 0.8 && !blocked(x, z, 2)) veg.bales.push([x, heightAt(x, z), z, -FIELD.angle + (cell.dir ? Math.PI / 2 : 0) + (vr() - 0.5) * 0.3]);
          }
        }
      }
      // boundaries on the low-u and low-v sides
      for (const side of ['u', 'v']) {
        const kind = fieldEdge(iu, iv, side); if (!kind) continue;
        const len = side === 'u' ? FIELD.V : FIELD.U, step = kind === 2 ? 10.5 : 9.6;
        const rotY = -FIELD.angle + (side === 'u' ? -Math.PI / 2 : 0);
        for (let s = step / 2; s < len; s += step) {
          const u = side === 'u' ? u0 : u0 + s, v = side === 'u' ? v0 + s : v0, x = fieldX(u, v), z = fieldZ(u, v);
          if (fieldness(x, z) < 0.3 || steadDist(x, z) < 1 || blocked(x, z, 1.5)) continue;
          const y = heightAt(x, z);
          if (kind === 1) veg.hedges.push([x, y, z, rotY, step + 0.6, 1.5 + vr() * 1.1]);
          else if (kind === 2) { if (vr() < 0.8) tree(x + (vr() - 0.5) * 2, z + (vr() - 0.5) * 2, vr() < 0.85 ? 1 : 0, 0.8 + vr() * 0.9); if (vr() < 0.5) veg.bushes.push([x + (vr() - 0.5) * 6, y, z + (vr() - 0.5) * 6, 0.8 + vr() * 0.8, vr() * 6.28, vr()]); }
          else veg.fences.push([x, y, z, rotY, step]);
        }
      }
    }
    // avenue trees along the open stretches of the main roads
    for (const r of roads) {
      if (r.kind !== 'main') continue;
      let acc = 0, side = 1;
      for (let i = 1; i < r.pts.length; i++) {
        const a = r.pts[i - 1], b = r.pts[i]; acc += Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (acc < 24) continue; acc = 0; side = -side;
        if (vr() < 0.35) continue;
        const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1, x = b[0] - dz / l * 8.5 * side, z = b[1] + dx / l * 8.5 * side;
        if (villageDist(x, z) < V.radius + 10 || apronDist(x, z) < 40 || steadDist(x, z) < 2 || blocked(x, z, 2.5)) continue;
        tree(x, z, 1, 1.0 + vr() * 0.7);
      }
    }
    // village greenery and yard fences
    for (const y of yards) {
      const c = Math.cos(-y.rot), s = Math.sin(-y.rot), toW = (lx, lz) => [y.x + lx * c - lz * s, y.z + lx * s + lz * c];
      for (let k = 0; k < 2; k++) if (vr() < 0.55) { const [x, z] = toW((y.hw - 1.6) * (vr() < 0.5 ? -1 : 1), (y.hd - 1.6) * (vr() < 0.5 ? -1 : 1)); if (!blocked(x, z, 1.6) && decorClear(x, z) > 2) tree(x, z, vr() < 0.8 ? 1 : 0, 0.6 + vr() * 0.5); }
      // fence or hedge on the sides that no lane crosses
      const sides = [[0, -y.hd, 0, y.hw * 2], [0, y.hd, 0, y.hw * 2], [-y.hw, 0, Math.PI / 2, y.hd * 2], [y.hw, 0, Math.PI / 2, y.hd * 2]];
      const hedge = y.kind === 0 && vr() < 0.5;
      for (const [lx, lz, lr, len] of sides) {
        let ok = true;
        for (let k = -1; k <= 1 && ok; k++) { const o = k * len * 0.4, [x, z] = toW(lx + (lr ? 0 : o), lz + (lr ? o : 0)); if (roadDist(x, z) < 0.8 || solidClear(x, z) < 0.6) ok = false; }
        if (!ok) continue;
        const [x, z] = toW(lx, lz);
        if (hedge) veg.hedges.push([x, y.y, z, y.rot + lr, len, 1.3]); else veg.fences.push([x, y.y, z, y.rot + lr, len]);
      }
    }
    for (let i = 0; i < 500; i++) {
      const a = vr() * 6.28, r = Math.sqrt(vr()) * (V.radius + 45), x = V.x + Math.cos(a) * r * 1.12, z = V.z + Math.sin(a) * r * 0.86;
      if (blocked(x, z, 2.2) || decorClear(x, z) < 2.5) continue;
      if (vr() < 0.3) tree(x, z, vr() < 0.75 ? 1 : 0, 0.6 + vr() * 0.6); else if (vr() < 0.4) veg.bushes.push([x, heightAt(x, z), z, 0.7 + vr() * 0.7, vr() * 6.28, vr()]);
    }
    // farm and hamlet trees
    for (const st of steads) for (let k = 0; k < (st.half[0] > 60 ? 26 : 9); k++) {
      const L = steadLocal(st), [x, z] = L.w((vr() * 2 - 1) * (st.half[0] - 3), (vr() * 2 - 1) * (st.half[1] - 3));
      if (decorClear(x, z) > 4 && !blocked(x, z, 2.5)) tree(x, z, vr() < 0.85 ? 1 : 0, 0.8 + vr() * 0.7);
    }
    // bushes and rocks on the open hillsides
    for (let i = 0; i < 30000 && veg.bushes.length < 2600; i++) {
      const a = vr() * Math.PI * 2, r = Math.sqrt(vr()) * 1500, x = Math.cos(a) * r, z = Math.sin(a) * r, h = heightAt(x, z);
      if (h < 3 || h > 260 || vr() > 0.5) continue;
      if (blocked(x, z, 1.5) || apronDist(x, z) < 6) continue;
      veg.bushes.push([x, h, z, 0.7 + vr() * 1.3, vr() * 6.28, vr()]);
    }
    for (let i = 0; i < 40000 && veg.rocks.length < 1100; i++) {
      const a = vr() * Math.PI * 2, r = Math.sqrt(vr()) * 1650, x = Math.cos(a) * r, z = Math.sin(a) * r, h = heightAt(x, z);
      if (h < 12) continue;
      const slope = Math.hypot(heightAt(x + 8, z) - h, heightAt(x, z + 8) - h) / 8;
      if (vr() > smoothstep(0.18, 0.5, slope) + smoothstep(140, 260, h) * 0.6) continue;
      if (blocked(x, z, 2)) continue;
      veg.rocks.push([x, h, z, 0.6 + vr() * vr() * 3.2, vr() * 6.28, vr()]);
    }
  }

  cached = {
    FIELD, village: V, plant: P, relay: R, plantW, plantL, APRON, apronDist, villageDist,
    ponds, pondDist, roads, roadDist, lanes, yards, farms, hamlets, steads, steadDist, turbines,
    decor, vehicles, lamps, fenceRuns, pipes, carPark, veg,
    fieldness, forest, blocked, solidClear, streetVia: via, streetClear, gates: { south: gateS, north: gateN },
  };
  cachedFor = targets;
  return cached;
}
