// Ground plan (the valley's builder; other maps bring their own, see maps/coastPlan.js): where fields, roads, lanes, yards, ponds, farms, hamlets, wind turbines, pylons, the
// river works (bridge, weir, jetty, gravel bars), the forward sites and the gorge dressing go.
// Pure deterministic data (no three.js) shared by the painted ground texture (groundMap.js),
// the scenery placement (scenery.js), obstacles.js and actors.js, so that hedges follow field
// edges, trees keep off roads and water, fences enclose the painted yards, and so on.
//
// Conventions: x east, z south, y up (metres). `rotY` is a three.js rotation.y (local +X is turned
// onto (cos rotY, 0, -sin rotY)). Vegetation arrays are flat tuples, documented at `veg` below.
import { mulberry32, hash2, smoothstep, clamp, fbm } from '../core/math.js';
import { LAYOUT, MAP } from './layout.js';
import { heightAt, RIVER, GORGE, LAKE, POST, WATER_LEVEL, riverHalfAt, lakeField, gorgeFloorAt, GORGE_HALF } from './terrain.js';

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

/**
 * Fast distance to a dense polyline [[x, z, s], ...] through a bucket grid (only valid up to `reach` metres;
 * further than that returns 1e9). res = { d, s, i } (s = distance along the line, i = segment index).
 */
export function lineIndex(poly, reach = 260, CS = 60) {
  const cells = new Map(), key = (i, j) => i * 100003 + j;
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i], b = poly[i + 1];
    const i0 = Math.floor((Math.min(a[0], b[0]) - reach) / CS), i1 = Math.floor((Math.max(a[0], b[0]) + reach) / CS);
    const j0 = Math.floor((Math.min(a[1], b[1]) - reach) / CS), j1 = Math.floor((Math.max(a[1], b[1]) + reach) / CS);
    for (let ci = i0; ci <= i1; ci++) for (let cj = j0; cj <= j1; cj++) { const k = key(ci, cj); let l = cells.get(k); if (!l) cells.set(k, l = []); l.push(i); }
  }
  return (x, z, res) => {
    const l = cells.get(key(Math.floor(x / CS), Math.floor(z / CS)));
    let best = 1e18, bs = 0, bi = -1;
    if (l) for (const i of l) {
      const a = poly[i], b = poly[i + 1], ex = b[0] - a[0], ez = b[1] - a[1];
      const u = clamp(((x - a[0]) * ex + (z - a[1]) * ez) / (ex * ex + ez * ez), 0, 1);
      const dx = x - a[0] - ex * u, dz = z - a[1] - ez * u, d2 = dx * dx + dz * dz;
      if (d2 < best) { best = d2; bs = a[2] + (b[2] - a[2]) * u; bi = i; }
    }
    const d = bi < 0 ? 1e9 : Math.sqrt(best);
    if (res) { res.d = d; res.s = bs; res.i = bi; }
    return d;
  };
}
const riverQ = lineIndex(RIVER, 300), gorgeQ = lineIndex(GORGE, 300);
const _rq = { d: 0, s: 0, i: 0 };
/** Signed distance (m) from the river's water edge (negative in the water); 1e9 far away / beyond the rim. */
export function riverEdge(x, z, res = _rq) {
  const d = riverQ(x, z, res); if (d > 1e8 || Math.hypot(x, z) > 1300) return 1e9;
  return d - riverHalfAt(res.s);
}
/** Signed radial distance (m) from the lake shore line (negative in the lake). */
export function lakeEdge(x, z) {
  const lf = lakeField(x, z), r = Math.hypot(x - LAKE.x, z - LAKE.z);
  return r * (1 - 1 / Math.max(lf, 1e-3));
}
/** Distance (m) to the gorge floor centreline (up to ~300 m, then 1e9). res = { d, s }. */
export function gorgeDistFast(x, z, res = _rq) { return gorgeQ(x, z, res); }
/** Point and unit direction of a dense polyline at distance s: returns [x, z, dx, dz]. */
export function lineAt(poly, s) {
  s = clamp(s, 0, poly[poly.length - 1][2]);
  let lo = 0, hi = poly.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (poly[m][2] <= s) lo = m; else hi = m; }
  const a = poly[lo], b = poly[hi], L = Math.max(1e-6, b[2] - a[2]), u = (s - a[2]) / L;
  const dx = (b[0] - a[0]) / L, dz = (b[1] - a[1]) / L, l = Math.hypot(dx, dz) || 1;
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, dx / l, dz / l];
}

/** Brindle Bridge geometry (from LAYOUT.bridge). */
export function bridgeGeom() {
  const B = LAYOUT.bridge, ax = B.axis[0], az = B.axis[1], h = B.length / 2;
  return {
    ...B, ax, az, nx: -az, nz: ax,
    W: [B.x - ax * h, B.z - az * h], E: [B.x + ax * h, B.z + az * h],
    piers: [-22, 22].map(o => [B.x + ax * o, B.z + az * o]),
    /** signed along-axis and across-axis coordinates of (x, z) */
    local: (x, z) => [(x - B.x) * ax + (z - B.z) * az, -(x - B.x) * az + (z - B.z) * ax],
  };
}

// ---------------- min-heap for path searches ----------------
function heap() {
  const k = [], v = [];
  return {
    get size() { return k.length; },
    push(key, val) { k.push(key); v.push(val); let i = k.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= k[i]) break; [k[p], k[i]] = [k[i], k[p]]; [v[p], v[i]] = [v[i], v[p]]; i = p; } },
    pop() {
      const top = v[0], lk = k.pop(), lv = v.pop();
      if (k.length) { k[0] = lk; v[0] = lv; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < k.length && k[l] < k[m]) m = l; if (r < k.length && k[r] < k[m]) m = r; if (m === i) break; [k[m], k[i]] = [k[i], k[m]]; [v[m], v[i]] = [v[i], v[m]]; i = m; } }
      return top;
    },
  };
}
/**
 * Track up a slope: cheapest path from a to b on a G-metre grid inside the box, preferring grades
 * under maxGrade (steeper costs a lot, twice as steep is forbidden), never through `avoid(x, z)`.
 * Returns control points [[x, z], ...] (every few nodes), or null.
 */
function gradePath(a, b, box, G, maxGrade, avoid) {
  const [x0, z0, x1, z1] = box, nx = Math.ceil((x1 - x0) / G) + 1, nz = Math.ceil((z1 - z0) / G) + 1, N = nx * nz;
  const H = new Float32Array(N), bad = new Uint8Array(N);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const x = x0 + i * G, z = z0 + j * G, n = j * nx + i; H[n] = heightAt(x, z); bad[n] = avoid && avoid(x, z) ? 1 : 0; }
  const node = p => clamp(Math.round((p[1] - z0) / G), 0, nz - 1) * nx + clamp(Math.round((p[0] - x0) / G), 0, nx - 1);
  const s0 = node(a), s1 = node(b); bad[s0] = bad[s1] = 0;
  const dist = new Float32Array(N).fill(1e18), prev = new Int32Array(N).fill(-1), q = heap();
  const moves = []; for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) if ((di || dj) && !(Math.abs(di) === 2 && Math.abs(dj) === 2) && !(Math.abs(di) + Math.abs(dj) === 2 && Math.abs(di) !== 1)) moves.push([di, dj, Math.hypot(di, dj) * G]);
  dist[s0] = 0; q.push(0, s0);
  while (q.size) {
    const u = q.pop(); if (u === s1) break;
    const ui = u % nx, uj = (u / nx) | 0, du = dist[u];
    for (const [di, dj, len] of moves) {
      const i = ui + di, j = uj + dj; if (i < 0 || j < 0 || i >= nx || j >= nz) continue;
      const w = j * nx + i; if (bad[w]) continue;
      const gr = Math.abs(H[w] - H[u]) / len; if (gr > maxGrade * 2) continue;
      const c = du + len * (1 + 6 * Math.pow(gr / maxGrade, 4)) + 0.4 * G;
      if (c < dist[w]) { dist[w] = c; prev[w] = u; q.push(c, w); }
    }
  }
  if (prev[s1] < 0) return null;
  const path = []; for (let k = s1; k >= 0; k = prev[k]) path.push([x0 + (k % nx) * G, z0 + ((k / nx) | 0) * G]);
  path.reverse();
  const out = [a.slice()];
  for (let k = 1; k < path.length - 1; k++) out.push(path[k]);
  out.push(b.slice());
  return out;
}

let cached = null, cachedFor = null, cachedLanding = null;

/**
 * Build (or return the cached) plan for a set of targets and pads.
 * @returns plan object; see the bottom of this function for its fields.
 */
export function createPlan(targets, pads) {
  if (cached && cachedFor === targets) return cached;
  // a map with its own builder (maps/<id>.js createPlan) gets the plan helpers and the active terrain
  if (MAP.createPlan) {
    const kit = { heightAt, WATER_LEVEL, catmull, lineAt, lineIndex, segDist, gradePath, bridgeGeom, FIELD, fieldU, fieldV, fieldX, fieldZ, fieldCell, CROP,
      riverEdge, lakeEdge, gorgeDistFast, RIVER, GORGE, GORGE_HALF, LAKE, POST, gorgeFloorAt, riverHalfAt, lakeField, LAYOUT };
    cached = MAP.createPlan(targets, pads, kit, MAP); cachedFor = targets;
    return cached;
  }
  const rng = mulberry32(90210);
  const V = LAYOUT.sites.village, P = LAYOUT.sites.plant, R = LAYOUT.sites.relay;
  const homePads = pads.filter(p => !p.forward && LAYOUT.pads.some(q => q.id === p.id));
  const fwd = id => pads.find(p => p.id === id) || LAYOUT.forwardPads.find(p => p.id === id);
  const padD = fwd('pad-d'), padE = fwd('pad-e'), padF = fwd('pad-f');
  const BR = bridgeGeom();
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

  // ---------- water ----------
  /** signed distance to the nearest water edge (river or lake), negative in the water */
  const waterEdge = (x, z) => Math.min(riverEdge(x, z), lakeEdge(x, z));
  /** height above the water surface */
  const aboveWater = (x, z) => heightAt(x, z) - WATER_LEVEL;
  /** true inside the river trench / lake basin (below the valley floor and near water) */
  const inTrench = (x, z) => heightAt(x, z) < -0.6 && waterEdge(x, z) < 90;
  /** a straight line between two points stays out of the trench and the water */
  const dryLine = (a, b, step = 5) => {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 0; k <= n; k++) { const x = a[0] + (b[0] - a[0]) * k / n, z = a[1] + (b[1] - a[1]) * k / n; if (heightAt(x, z) < -0.8 || waterEdge(x, z) < 6) return false; }
    return true;
  };
  /** distance to the bridge footprint (a capsule along the deck), m */
  const bridgeDist = (x, z) => segDist(x, z, BR.W[0], BR.W[1], BR.E[0], BR.E[1]) - BR.width / 2;

  // ---------- forward sites (layout of the three camps) ----------
  // farm strip: a mown grass runway running east from pad D
  const strip = { a: [padD.x - 50, padD.z], b: [padD.x + 170, padD.z], w: 22 };
  const stripDist = (x, z) => segDist(x, z, strip.a[0], strip.a[1], strip.b[0], strip.b[1]) - strip.w / 2;
  const siteZones = [
    { x: padD.x + 10, z: padD.z - 38, r: 30 },                     // farm strip hangar yard
    { x: padE.x, z: padE.z, r: POST.r + 6 },                       // the post plateau
    { x: padF.x - 12, z: padF.z, r: 34 },                          // lakeside camp
  ];
  /** in front of a launch rail: the first ~110 m along every pad's heading stay open (forward = (-sin yaw, -cos yaw)) */
  const railDist = (x, z) => {
    let b = 1e9;
    for (const p of pads) {
      const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw), dx = x - p.x, dz = z - p.z, a = dx * fx + dz * fz;
      if (a < -4 || a > 120) continue;
      b = Math.min(b, Math.abs(dx * fz - dz * fx) - (8 + Math.max(0, a) * 0.22));
    }
    return b;
  };
  const FS = LAYOUT.sites.farms;
  const farmSite = FS ? { x: FS.x, z: FS.z, r: FS.radius, rot: 0.4 } : null;
  const siteDist = (x, z) => { let b = stripDist(x, z); for (const s of siteZones) b = Math.min(b, Math.hypot(x - s.x, z - s.z) - s.r); if (farmSite) b = Math.min(b, Math.hypot(x - farmSite.x, z - farmSite.z) - farmSite.r + 8); return b; };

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
  const solids = targets.filter(t => t.kind !== 'bridge').map(t => ({ x: t.pos.x, z: t.pos.z, r: t.radius, t }));
  const solidClear = (x, z) => { let best = 1e9; for (const s of solids) best = Math.min(best, Math.hypot(s.x - x, s.z - z) - s.r); return best; };

  // ---------- village street (searched so it threads between the houses) ----------
  const vSolids = solids.filter(s => s.t.site === 'village');
  const A = [V.x - 156, V.z + 36], B = [V.x + 152, V.z - 46];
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

  // ---------- farms and hamlets (searched on flat open dry ground) ----------
  const openGround = (x, z, reach) => {
    for (const [ox, oz] of [[0, 0], [reach, 0], [-reach, 0], [0, reach], [0, -reach]]) { const h = heightAt(x + ox, z + oz); if (h > 2.2 || h < -0.3) return false; }
    return waterEdge(x, z) > reach + 55;
  };
  const steads = [];
  for (let i = 0; i < 6000 && steads.length < 13; i++) {
    const a = rng() * Math.PI * 2, r = 330 + rng() * 800, x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (!openGround(x, z, 45)) continue;
    if (Math.hypot(x - V.x, z - V.z) < 300 || Math.hypot(x - P.x, z - P.z) < 320 || Math.hypot(x - R.x, z - R.z) < 240) continue;
    if (pads.some(p => Math.hypot(p.x - x, p.z - z) < 150) || stripDist(x, z) < 90 || (farmSite && Math.hypot(x - farmSite.x, z - farmSite.z) < 260)) continue;
    if (steads.some(f => Math.hypot(f.x - x, f.z - z) < 290)) continue;
    // snap to the middle of a field cell so the yard sits inside one parcel
    const iu = Math.floor(fieldU(x, z) / FIELD.U), iv = Math.floor(fieldV(x, z) / FIELD.V);
    const u = (iu + 0.5) * FIELD.U, v = (iv + 0.5) * FIELD.V;
    const fx = fieldX(u, v), fz = fieldZ(u, v);
    if (!openGround(fx, fz, 45) || stripDist(fx, fz) < 90 || (farmSite && Math.hypot(fx - farmSite.x, fz - farmSite.z) < 260)) continue;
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
  // name: set on the roads missions and traffic care about
  const roads = [];
  const addRoad = (kind, width, ctrl, spacing = 6, name) => { const pts = catmull(ctrl, spacing); roads.push({ kind, width, pts, name }); return pts; };
  const gateS = plantW(-70, 128), gateN = plantW(5, -86);
  const west = hamlets.slice().sort((a, b) => a.x - b.x)[0], east = hamlets.slice().sort((a, b) => b.x - a.x)[0];
  const other = hamlets.find(h => h !== west && h !== east);
  const mid = (a, b, k, bend) => [a[0] + (b[0] - a[0]) * k - (b[1] - a[1]) * bend, a[1] + (b[1] - a[1]) * k + (b[0] - a[0]) * bend];
  // west hamlet -> village -> Brindle Bridge -> plant south gate
  const bw2 = [BR.W[0] - BR.ax * 26, BR.W[1] - BR.az * 26], be2 = [BR.E[0] + BR.ax * 26, BR.E[1] + BR.az * 26];
  const mainCtrl = [];
  if (west) { const w = [west.x, west.z], a0 = [V.x - 300, V.z + 100]; mainCtrl.push(w, mid(w, a0, 0.5, 0.08)); }
  mainCtrl.push([V.x - 300, V.z + 100], A, ...via, B, [-90, 12], bw2, BR.W, BR.E, be2, [138, -68], gateS);
  const mainPts = addRoad('main', 7, mainCtrl, 6, 'main');
  // plant north gate out to the east, past the mouth of Kestrel Gap
  const eastCtrl = [gateN, plantW(8, -130), [P.x + 250, P.z - 250]];
  if (east) { const e = [east.x, east.z], a0 = [P.x + 250, P.z - 250]; eastCtrl.push(mid(a0, e, 0.5, -0.07), e); } else eastCtrl.push([P.x + 480, P.z - 300]);
  const eastPts = addRoad('main', 7, eastCtrl, 6, 'east');
  // lane up to the relay
  addRoad('lane', 4.6, [[-40, 60], [0, 200], [R.x - 60, R.z - 90], [R.x - 10, R.z - 20]], 6, 'relay');
  const nearestOn = (pts, x, z) => { let b = pts[0], bd = 1e9; for (const p of pts) { const d = Math.hypot(p[0] - x, p[1] - z); if (d < bd) { bd = d; b = p; } } return b; };
  /** nearest point on the given roads that can be reached in a straight dry line from (x, z) */
  const dryJoin = (list, x, z, maxD = 700) => {
    const cand = [];
    for (const r of list) for (let i = 0; i < r.pts.length; i += 2) { const p = r.pts[i], d = Math.hypot(p[0] - x, p[1] - z); if (d < maxD) cand.push([d, p]); }
    cand.sort((a, b) => a[0] - b[0]);
    for (const [, p] of cand.slice(0, 80)) if (dryLine([x, z], p)) return p;
    return null;
  };
  // third hamlet joins the nearest dry point of the main roads
  if (other) { const j = dryJoin(roads.filter(r => r.kind === 'main'), other.x, other.z); if (j) { const o = [other.x, other.z]; addRoad('lane', 5, [o, mid(o, j, 0.5, 0.1), j]); } }
  // plant perimeter service road (closed loop, plant local coords) and links to the gates
  {
    const x0 = -95, x1 = 95, z0 = -78, z1 = 119, r = 14, loop = [];
    const corners = [[x1 - r, z0 + r, -Math.PI / 2], [x1 - r, z1 - r, 0], [x0 + r, z1 - r, Math.PI / 2], [x0 + r, z0 + r, Math.PI]];
    for (const [cx, cz, a0] of corners) for (let k = 0; k <= 4; k++) { const a = a0 + k / 4 * Math.PI / 2; loop.push(plantW(cx + Math.cos(a) * r, cz + Math.sin(a) * r)); }
    loop.push(loop[0].slice());
    const pts = [];
    for (let i = 0; i < loop.length - 1; i++) { const a = loop[i], b = loop[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 6)); for (let k = 0; k < n; k++) pts.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); }
    pts.push(loop[0].slice());
    roads.push({ kind: 'service', width: 6, pts, name: 'perimeter' });
    roads.push({ kind: 'service', width: 6, pts: catmull([gateS, plantW(-70, 119)], 4) });
    roads.push({ kind: 'service', width: 6, pts: catmull([gateN, plantW(5, -78)], 4) });
    roads.push({ kind: 'service', width: 5, pts: catmull([plantW(-95, 66), plantW(95, 66)], 6) });   // cross road south of the hall
  }
  // spurs to the valley launch pads
  for (const p of homePads) {
    if (Math.hypot(p.x - R.x, p.z - R.z) < 120) continue;
    const j = nearestOn(mainPts, p.x, p.z), d = Math.hypot(j[0] - p.x, j[1] - p.z);
    if (d > 10) addRoad('lane', 4, [[p.x, p.z], j], 5);
  }
  // ---- tracks to the forward sites and the river works ----
  const avoidWet = (x, z) => heightAt(x, z) < -0.5 || waterEdge(x, z) < 8;
  // KESTREL POST: a switchback track up the south face from the east road
  let postTrack = null;
  {
    const j = nearestOn(eastPts, padE.x - 10, padE.z + 260), top = [padE.x - 6, padE.z + POST.r - 4];
    const ctrl = gradePath(j, top, [Math.min(j[0], top[0]) - 120, top[1] - 60, Math.max(j[0], top[0]) + 60, j[1] + 20], 10, 0.17, avoidWet);
    if (ctrl) { ctrl.push([padE.x - 2, padE.z + 9]); postTrack = addRoad('track', 3.6, ctrl, 5, 'post'); }
  }
  // the floor of Kestrel Gap: a dirt track from the east road to the pass
  let gorgeTrack = null;
  {
    const ctrl = [], j = nearestOn(eastPts, GORGE[0][0], GORGE[0][1]);
    ctrl.push(j);
    for (let s = 40; s <= 900; s += 45) { const [x, z, dx, dz] = lineAt(GORGE, s), o = 7 * Math.sin(s * 0.011 + 1) - 4; ctrl.push([x - dz * o, z + dx * o]); }
    gorgeTrack = addRoad('track', 3.4, ctrl, 6, 'gorge');
  }
  // FARM STRIP: lane from the nearest road
  {
    const j = dryJoin(roads.filter(r => r.kind === 'main' || r.kind === 'lane'), padD.x + 10, padD.z - 30, 900);
    if (j) addRoad('lane', 4, [[padD.x + 12, padD.z - 34], mid([padD.x + 12, padD.z - 34], j, 0.5, 0.06), j], 6, 'farmstrip');
  }
  // LAKESIDE: lane from the east road down the east bank of the river
  {
    const j = nearestOn(eastPts, 380, -280);
    addRoad('lane', 4.2, [j, [470, -160], [482, 80], [520, 330], [528, 500], [padF.x + 6, padF.z - 26], [padF.x - 4, padF.z - 6]], 6, 'lakeside');
  }
  // lake jetty and boathouse on the west shore, reached by a track from the relay lane
  const jetty = { x: 48, z: 798, rotY: 0, len: 36, w: 2.6 };       // runs east from the shore
  for (let k = 0; k < 80 && aboveWater(jetty.x, jetty.z) > 1.0; k++) jetty.x += 1;      // start at the shore
  const boathouse = { x: jetty.x, z: jetty.z - 20, rotY: 0 };
  for (let k = 0; k < 80 && aboveWater(boathouse.x, boathouse.z) > 0.4; k++) boathouse.x += 1;
  boathouse.x -= 2;
  {
    const start = [0, 200], goal = [boathouse.x - 26, boathouse.z + 2];
    const ctrl = gradePath(start, goal, [-280, 180, 110, 840], 10, 0.17, (x, z) => avoidWet(x, z) || Math.hypot(x - R.x, z - R.z) < 70);
    if (ctrl) addRoad('track', 3.2, ctrl, 6, 'jetty');
  }
  // farm tracks (only where they reach a road without crossing water)
  for (const f of farms) {
    const j = dryJoin(roads.filter(r => r.kind === 'main' || r.kind === 'lane'), f.x, f.z), o = [f.x, f.z];
    if (j) addRoad('track', 3.2, [o, mid(o, j, 0.5, (hash2(f.seed, 3) - 0.5) * 0.25), j], 7);
  }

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
  // mark road points that are carried by the bridge (painted nowhere, the deck carries them)
  for (const r of roads) r.onBridge = r.pts.map(p => bridgeDist(p[0], p[1]) < 1 && BR.local(p[0], p[1])[0] > -BR.length / 2 - 0.5 && BR.local(p[0], p[1])[0] < BR.length / 2 + 0.5 && heightAt(p[0], p[1]) < BR.deckY - 0.5);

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
  /** Height a vehicle drives at: the ground, or the bridge deck over the trench. */
  const roadY = (x, z) => {
    const g = heightAt(x, z);
    if (bridgeDist(x, z) < 2) { const l = BR.local(x, z)[0]; if (Math.abs(l) <= BR.length / 2 + 2) return Math.max(g, BR.deckY); }
    return g;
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
      if (Math.hypot(x - R.x, z - R.z) < 330 || gorgeDistFast(x, z) < 260 || Math.hypot(x - POST.x, z - POST.z) < 250) continue;
      let top = true;
      for (let a = 0; a < 8 && top; a++) if (heightAt(x + Math.cos(a * 0.785) * 110, z + Math.sin(a * 0.785) * 110) > h + 1) top = false;
      if (top) peaks.push({ x, z, y: h });
    }
    const pool = peaks.filter(p => p.x < 100 && p.z < -250).length >= 3 ? peaks.filter(p => p.x < 100 && p.z < -250) : peaks;
    pool.sort((a, b) => b.y - a.y);
    for (const p of pool) { if (turbines.length >= 6) break; if (turbines.some(t => Math.hypot(t.x - p.x, t.z - p.z) < 170)) continue; turbines.push({ ...p, phase: rng() * 6.28, yaw: 0.6 + (rng() - 0.5) * 0.3 }); }
  }

  // ---------- pylons (power lines out of the substation), towers kept out of the trench ----------
  const power = [];
  {
    const sub = plantW(-15, 95);
    // runs are polylines; the village run dog-legs north of pad-b's climb-out corridor
    const runs = [
      [[sub[0] - 30, sub[1] + 20], [100, -82], [V.x + 175, V.z + 10]],
      [[sub[0] - 10, sub[1] + 40], [R.x + 70, R.z - 110]],
      [[sub[0] + 40, sub[1] + 30], [980, 560]],
    ];
    for (const pts of runs) for (let leg = 0; leg < pts.length - 1; leg++) {
      const [[x0, z0], [x1, z1]] = [pts[leg], pts[leg + 1]];
      const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(2, Math.round(len / 95)), ry = Math.atan2(x1 - x0, z1 - z0), towers = [];
      if (leg > 0) towers.push(power[power.length - 1].towers.at(-1));      // angle tower shared with the previous leg
      for (let k = leg > 0 ? 1 : 0; k <= n; k++) {
        let t = k / n;
        const ok = t => { const x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t; return waterEdge(x, z) > 44 && heightAt(x, z) > -0.3 && roadDist(x, z) > 6 && railDist(x, z) > 12; };
        if (!ok(t)) for (let d = 1; d < 60; d++) { const dt = d * 2 / len; if (t + dt <= 1 && ok(t + dt)) { t += dt; break; } if (t - dt >= 0 && ok(t - dt)) { t -= dt; break; } }
        const x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
        towers.push([x, heightAt(x, z), z]);
      }
      power.push({ towers, ry, shared: leg > 0 });
    }
  }

  // ---------- non-target structures (decor) ----------
  // rotY is a three.js Y rotation; x/z world; sizes in metres. scenery.js builds the meshes,
  // groundMap.js paints soft shadows under them, obstacles.js makes the solid ones collidable.
  const decor = [], vehicles = [], lamps = [], fenceRuns = [], pipes = [], beacons = [], windsocks = [], flags = [], chimneys = [];
  const steadLocal = s => {
    const sg = Math.cos(s.rot - FIELD.angle) > 0 ? 1 : -1;
    return { sg, rotY: -s.rot, w: (lx, lz) => [s.x + fieldX(lx * sg, lz * sg), s.z + fieldZ(lx * sg, lz * sg)] };
  };
  const put = (kind, x, z, rotY, o = {}) => { const d = { kind, x, z, y: heightAt(x, z), rotY, ...o }; decor.push(d); return d; };
  const car = (x, z, rotY, type = 'car') => vehicles.push({ type, x, z, y: heightAt(x, z), rotY, tint: Math.floor(rng() * 6) });
  /** local frame helper: origin (x, z), rotation rotY; returns world [x, z] of local (lx, lz) */
  const frame = (x, z, rotY) => { const c = Math.cos(rotY), s = Math.sin(rotY); return (lx, lz) => [x + lx * c + lz * s, z - lx * s + lz * c]; };
  for (const f of farms) {
    const L = steadLocal(f), r2 = mulberry32(f.seed), flip = r2() < 0.5 ? -1 : 1;
    f.half = [50, 30];
    const fh = put('farmhouse', ...L.w(-28 * flip, -9), L.rotY, { w: 11 + r2() * 2, d: 8, h: 5.4, roofH: 3.4, wall: Math.floor(r2() * 4), roof: Math.floor(r2() * 4) });
    chimneys.push([fh.x, fh.y + fh.h + fh.roofH + 0.5, fh.z]);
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
    roads.push({ kind: 'lane', width: 4.4, pts: catmull(hm.lane, 6), onBridge: [] });
    for (let k = 0; k < 7; k++) for (const side of [-1, 1]) {
      if (r2() < 0.2) continue;
      const lx = -82 + k * 27 + (r2() - 0.5) * 7, lz = side * (15 + r2() * 7);
      const w = 9 + r2() * 5, d = 7.5 + r2() * 2.5;
      const c = put('cottage', ...L.w(lx, lz), L.rotY + (side > 0 ? Math.PI : 0) + (r2() - 0.5) * 0.2, { w, d, h: 5 + r2() * 2.5, roofH: 3.2 + r2() * 1.4, wall: Math.floor(r2() * 4), roof: Math.floor(r2() * 4) });
      if (k % 2 === 0) chimneys.push([c.x, c.y + c.h + c.roofH + 0.4, c.z]);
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
    for (const [a, b, h, n] of [[[-30, 25], [-30, 3], 5, 3], [[30, 25], [34, -11], 5, 3], [[-78, 59.5], [70, 59.5], 5.5, 4], [[63, 59.5], [70, 16], 4.2, 2], [[-63, 46], [-63, 59.5], 5.5, 2]])
      pipes.push({ a: plantW(...a), b: plantW(...b), h, n });
    const F = [[-102, -84], [-3, -84], null, [13, -84], [102, -84], [102, 126], [-62, 126], null, [-78, 126], [-102, 126], [-102, -84]];
    for (let i = 0; i < F.length - 1; i++) if (F[i] && F[i + 1]) fenceRuns.push({ a: plantW(...F[i]), b: plantW(...F[i + 1]), kind: 'chain', h: 2.6 });
    for (let row = 0; row < 2; row++) for (let k = 0; k < 11; k++) if (rng() < 0.62) { const [x, z] = plantW(-48 + k * 5.4, 137.5 + row * 12.5); car(x, z, P.rot + Math.PI / 2 + (row ? Math.PI : 0) + (rng() - 0.5) * 0.08); }
    for (const [lx, lz, rot, type] of [[-95, 40, 0, 'truck'], [40, 66, Math.PI / 2, 'truck'], [-20, 66, Math.PI / 2, 'car'], [95, -20, 0, 'car'], [60, 112, 0.4, 'truck'], [-70, 100, 0, 'car']]) { const [x, z] = plantW(lx, lz); car(x, z, P.rot + rot, type); }
    // plain-coloured company pennants by the south gate
    for (const lx of [-50, -44]) { const [x, z] = plantW(lx, 133); flags.push({ x, z, y: heightAt(x, z), h: 9, tint: lx === -50 ? 0 : 1 }); }
  }
  const carPark = { corners: [plantW(-54, 131), plantW(14, 131), plantW(14, 157), plantW(-54, 157)] };
  // the plant's searchlight towers (corners of the apron), used by life.js and world.landmarks
  const searchlights = [[-100, -82], [100, -82], [100, 124], [-100, 124]].map(([lx, lz]) => { const [x, z] = plantW(lx, lz); return { x, z, y: heightAt(x, z), h: 16 }; });
  for (const s of searchlights) put('lightTower', s.x, s.z, P.rot, { h: s.h });
  // relay hill
  put('workshop', R.x + 13, R.z + 10, 0.2, { w: 4, d: 3, h: 2.4 });
  car(R.x - 9, R.z - 16, 0.9, 'car');
  // village: sheds in some yards, parked cars by the lanes, lamps along the street, a flag on the green
  for (const y of yards) {
    const c = Math.cos(-y.rot), s = Math.sin(-y.rot), toW = (lx, lz) => [y.x + lx * c - lz * s, y.z + lx * s + lz * c];
    if (y.hw - y.house.dims.w / 2 > 4.2 && rng() < 0.6) { const [x, z] = toW((y.hw - 2.2) * (rng() < 0.5 ? -1 : 1), (y.hd - 2.4) * (rng() < 0.5 ? -1 : 1)); if (solidClear(x, z) > 2.6 && roadDist(x, z) > 2) put('shed', x, z, y.rot, { w: 3.6, d: 3, h: 2.4 }); }
    if (rng() < 0.4) { const [x, z] = toW((y.house.dims.w / 2 + 2.2) * (rng() < 0.5 ? -1 : 1), (rng() - 0.5) * 4); if (solidClear(x, z) > 1.6) car(x, z, y.rot + Math.PI / 2 + (rng() - 0.5) * 0.3); }
    const hs = y.house.dims; if (rng() < 0.5) chimneys.push([y.x, y.y + hs.h + hs.roofH * 0.9, y.z]);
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
    // infill along the main street: non-target row houses and shops 10-15 m apart with yard walls
    // and parked cars between them, so the street reads as a corridor to fly down
    const decorNear = (x, z, r) => decor.some(d => Math.hypot(d.x - x, d.z - z) < r + Math.max(d.w || 3, d.d || 3) * 0.6) || vehicles.some(v => Math.hypot(v.x - x, v.z - z) < r + 2);
    let run = 0;
    for (let i = 1; i < mainPts.length; i++) {
      const a = mainPts[i - 1], b = mainPts[i], seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
      run += seg; if (run < 13) continue; run = 0;
      if (villageDist(b[0], b[1]) > V.radius - 5) continue;
      const dx = (b[0] - a[0]) / seg, dz = (b[1] - a[1]) / seg, ry = Math.atan2(-dz, dx);
      for (const side of [-1, 1]) {
        const nx = -dz * side, nz = dx * side, w = 7.5 + rng() * 2, d = 6.5 + rng() * 1.5, o = 4.2 + d / 2 + 1.2;
        const x = b[0] + nx * o, z = b[1] + nz * o, rr = Math.hypot(w, d) / 2;
        if (solidClear(x, z) > rr + 1.5 && roadDist(x, z) > d / 2 + 1 && !decorNear(x, z, rr) && Math.abs(heightAt(x, z) - heightAt(b[0], b[1])) < 1.5) {
          put('cottage', x, z, ry + (side > 0 ? Math.PI : 0), { w, d, h: 5.2 + rng() * 2.2, roofH: 3 + rng() * 1.2, wall: Math.floor(rng() * 4), roof: Math.floor(rng() * 4), infill: true });
          solids.push({ x, z, r: rr, t: { site: 'village', kind: 'infill' } });
        } else {
          const wx = b[0] + nx * 6.2, wz = b[1] + nz * 6.2;
          if (solidClear(wx, wz) > 1.5 && roadDist(wx, wz) > 1.5 && !decorNear(wx, wz, 3)) put('wall', wx, wz, ry, { len: 11, h: 1.1 });
        }
        if (rng() < 0.35) { const cx = b[0] + nx * 4.6 - dx * 6, cz = b[1] + nz * 4.6 - dz * 6; if (solidClear(cx, cz) > 2.5 && !decorNear(cx, cz, 2)) car(cx, cz, ry + (side > 0 ? Math.PI : 0)); }
      }
    }
    for (const y of yards) if (rng() < 0.35) {      // washing lines in back yards
      const c = Math.cos(-y.rot), sn = Math.sin(-y.rot), lx = (rng() - 0.5) * y.hw, lz = -(y.hd - 2.5), x = y.x + lx * c - lz * sn, z = y.z + lx * sn + lz * c;
      if (solidClear(x, z) > 3.5 && !decorNear(x, z, 3)) put('washline', x, z, y.rot, { len: 6 });
    }
    const ch = targets.find(t => t.kind === 'church');
    if (ch) { const [x, z] = frame(ch.pos.x, ch.pos.z, ch.dims.rotY || 0)(9.5, 20); flags.push({ x, z, y: heightAt(x, z), h: 10, tint: 2 }); }
  }
  // bridge approach lamps (the deck lamps are part of the span targets) and approach guard rails
  for (const s of [-1, 1]) for (const o of [10, 30]) {
    const e = s < 0 ? BR.W : BR.E, x = e[0] + BR.ax * o * s + BR.nx * 7.6, z = e[1] + BR.az * o * s + BR.nz * 7.6;
    lamps.push({ x, z, y: heightAt(x, z), h: 7, face: Math.atan2(-BR.nz, -BR.nx) });
  }

  // ---------- the river works ----------
  // weir: a low concrete step across the Cut, north of the village
  const weir = (() => {
    const s = 1060, [x, z, dx, dz] = lineAt(RIVER, s), half = riverHalfAt(s) + 9, crestY = WATER_LEVEL + 2.2;   // 0.6 m above the raised upper pool
    return { x, z, s, dx, dz, rotY: Math.atan2(dx, dz), half, crestY, crestA: [x - dz * half, crestY, z + dx * half], crestB: [x + dz * half, crestY, z - dx * half] };
  })();
  // gravel bars on the inside of the bends, just above the water
  const bars = [];
  {
    let last = -1e9;
    for (let i = 4; i < RIVER.length - 8; i++) {
      const p0 = RIVER[i - 4], p1 = RIVER[i], p2 = RIVER[i + 4], s = p1[2];
      if (Math.hypot(p1[0], p1[1]) > 1150 || lakeField(p1[0], p1[1]) < 1.6 || s - last < 140 || Math.abs(s - weir.s) < 60) continue;
      const ax = p1[0] - p0[0], az = p1[1] - p0[1], bx = p2[0] - p1[0], bz = p2[1] - p1[1];
      const cross = ax * bz - az * bx, k = cross / (Math.hypot(ax, az) * Math.hypot(bx, bz) + 1e-6);
      if (Math.abs(k) < 0.09) continue;
      if (Math.abs(BR.local(p1[0], p1[1])[0]) < 110 && Math.abs(BR.local(p1[0], p1[1])[1]) < 90) continue;
      const l = Math.hypot(bx + ax, bz + az), tx = (ax + bx) / l, tz = (az + bz) / l, side = cross > 0 ? 1 : -1;
      const hw = riverHalfAt(s), off = hw - 6;
      // inner side of the bend: left normal (tz, -tx) times side
      bars.push({ x: p1[0] + tz * off * side, z: p1[1] - tx * off * side, rotY: Math.atan2(tx, tz) + Math.PI / 2, len: 26 + hash2(i, 5) * 22, w: 7 + hash2(i, 9) * 5 });
      last = s;
    }
  }
  // jetty and boathouse on Lake Marrow, a rowing boat
  put('jetty', jetty.x, jetty.z, jetty.rotY, { len: jetty.len, w: jetty.w, deckY: WATER_LEVEL + 1.1 });
  put('boathouse', boathouse.x, boathouse.z, Math.PI / 2, { w: 10, d: 8, h: 4.2, floorY: WATER_LEVEL + 0.9 });
  put('boat', jetty.x + 18, jetty.z + 3.2, 0.05, { len: 5.2, float: true });
  put('boat', jetty.x + 27, jetty.z - 3.4, -0.1, { len: 4.4, float: true });
  windsocks.push({ x: jetty.x + jetty.len - 1, z: jetty.z - 1, y: WATER_LEVEL + 1.1, h: 5 });

  // ---------- forward sites ----------
  const sites = {};
  // FARM STRIP: grass runway, an arched hangar, fuel, a windsock and a crew hut
  {
    const L = frame(padD.x, padD.z, 0);
    const hg = put('hangar', ...L(18, -40), 0, { len: 22, w: 14, h: 7.2 });   // arched shed, open end faces +z (the strip)
    put('hut', ...L(-6, -36), Math.PI / 2, { w: 6, d: 3.2, h: 2.8 });
    put('tank', ...L(36, -38), 0, { r: 1.6, len: 6.5 });
    put('crates', ...L(-14, -18), 0.3, { n: 5 });
    put('crates', ...L(38, -24), -0.2, { n: 3 });
    put('netting', ...L(-22, 14), 0.1, { w: 10, d: 8, h: 3.2 });
    car(...L(28, -22), Math.PI / 2 + 0.2, 'truck');
    car(...L(-12, -30), 0.1, 'car');
    car(...L(4, -26), -0.4, 'trailer');
    windsocks.push({ x: padD.x + 60, z: padD.z - 18, y: heightAt(padD.x + 60, padD.z - 18), h: 7 });
    for (const sx of [0, 210]) for (const sz of [-1, 1]) { const x = strip.a[0] + sx, z = strip.a[1] + sz * (strip.w / 2 + 1); beacons.push({ x, z, y: heightAt(x, z) + 0.4, kind: 'runway', amber: true }); }
    flags.push({ x: hg.x - 12, z: hg.z + 10, y: heightAt(hg.x - 12, hg.z + 10), h: 8, tint: 3 });
    sites.farmStrip = { id: 'pad-d', x: padD.x, z: padD.z, strip, hangar: hg };
  }
  // KESTREL POST: tents, a guyed radio mast, sandbags, generator on the plateau
  {
    const y = POST.y, L = frame(padE.x, padE.z, 0.35), add = (kind, lx, lz, rot, o) => { const [x, z] = L(lx, lz); const d = put(kind, x, z, 0.35 + rot, o); d.y = Math.max(y, heightAt(x, z)); return d; };
    add('tent', -16, -10, 0.2, { w: 5, d: 7, h: 2.6 });
    add('tent', -20, 4, -0.15, { w: 5, d: 7, h: 2.6 });
    add('tent', 15, -14, 1.4, { w: 4.4, d: 6, h: 2.4 });
    const m = add('radioMast', 14, 10, 0, { h: 24 });
    add('generator', 20, 2, 0.3, {});
    add('sandbags', 0, -22, 0, { r: 7, arc: 2.2 });
    add('sandbags', -22, -6, -Math.PI / 2, { r: 6, arc: 1.8 });
    add('crates', -6, -19, 0.4, { n: 4 });
    add('netting', 20, -4, 0.2, { w: 8, d: 6, h: 2.8 });
    car(...L(-6, -28), 0.35 + 1.2, 'car');
    windsocks.push({ ...(([x, z]) => ({ x, z }))(L(-24, -18)), y, h: 6 });
    beacons.push({ x: m.x, z: m.z, y: y + 24.4, kind: 'mast' });
    sites.post = { id: 'pad-e', x: padE.x, z: padE.z, y, mast: m };
  }
  // LAKESIDE: a slipway camp on the east bank of the river where it opens into Lake Marrow
  {
    let wx = padF.x - 40, wz = padF.z;
    for (let k = 0; k < 120 && aboveWater(wx, wz) > -0.6; k++) wx -= 1;     // walk west to the water
    const top = [padF.x - 26, padF.z + 2], foot = [wx - 2, wz + 1];
    put('slipway', (top[0] + foot[0]) / 2, (top[1] + foot[1]) / 2, Math.atan2(-(foot[1] - top[1]), foot[0] - top[0]), { a: top, b: foot, w: 5 });
    const L = frame(padF.x, padF.z, Math.PI / 2);
    put('tent', ...L(-18, -16), Math.PI / 2 + 0.1, { w: 5, d: 7, h: 2.6 });
    put('tent', ...L(-26, 6), Math.PI / 2 - 0.2, { w: 5, d: 7, h: 2.6 });
    put('container', ...L(16, -16), Math.PI / 2, { tint: 4, lift: 0 });
    put('crates', ...L(10, 16), 0.3, { n: 4 });
    put('boat', top[0] + 3, top[1] - 7, 1.4, { len: 5.6, trailer: true });
    put('boat', foot[0] - 4, foot[1] + 6, 2.1, { len: 5, float: true });
    car(...L(20, 6), 0.4, 'truck');
    windsocks.push({ x: padF.x + 14, z: padF.z + 16, y: heightAt(padF.x + 14, padF.z + 16), h: 6 });
    flags.push({ x: padF.x - 8, z: padF.z - 20, y: heightAt(padF.x - 8, padF.z - 20), h: 8, tint: 1 });
    sites.lakeside = { id: 'pad-f', x: padF.x, z: padF.z, slipway: { top, foot } };
  }
  // KESTREL GAP: warning beacons at the mouth, marker posts along the track
  {
    for (const s of [-1, 1]) {
      const [x, z, dx, dz] = lineAt(GORGE, 20), o = s * (GORGE_HALF + 4), bx = x - dz * o, bz = z + dx * o;
      put('beaconMast', bx, bz, 0, { h: 14 });
      beacons.push({ x: bx, z: bz, y: heightAt(bx, bz) + 14.4, kind: 'gorge' });
      put('sign', bx + dx * 8, bz + dz * 8, Math.atan2(dx, dz) + Math.PI, {});
    }
    for (let s = 120; s < 880; s += 110) { const [x, z, dx, dz] = lineAt(GORGE, s), o = GORGE_HALF - 6, bx = x + dz * o, bz = z - dx * o; beacons.push({ x: bx, z: bz, y: heightAt(bx, bz) + 3, kind: 'marker', amber: true }); put('post', bx, bz, 0, { h: 3 }); }
  }
  // KESTREL GAP pass gate: two lit lattice masts and a cable across the floor, near the top of the pass
  const passGate = (() => {
    const s = 700, [x, z, dx, dz] = lineAt(GORGE, s), half = GORGE_HALF + 3;
    const a = [x - dz * half, z + dx * half], b = [x + dz * half, z - dx * half];
    const h = 26, y = heightAt(x, z);
    for (const p of [a, b]) { put('beaconMast', p[0], p[1], 0, { h, lattice: true }); beacons.push({ x: p[0], z: p[1], y: heightAt(p[0], p[1]) + h + 0.4, kind: 'pass' }); }
    put('gateSpan', x, z, Math.atan2(-dx, -dz) + Math.PI / 2, { a, b, ya: heightAt(a[0], a[1]) + h - 1, yb: heightAt(b[0], b[1]) + h - 1, sag: 3.5 });
    return { s, x, z, y, dx, dz, half, h, a, b };
  })();
  // a footbridge across the Cut downstream of Brindle Bridge (a threading gap for the pilot)
  const footbridge = (() => {
    // pick the crossing within +-80 m where the two bank tops are closest in height; the deck runs
    // straight from bank to bank (sloped if they still differ), so neither end floats
    const sb = (riverQ(BR.x, BR.z, _rq), _rq.s) + 330;
    let best = null;
    for (let s1 = sb - 80; s1 <= sb + 80; s1 += 4) {
      const [x, z, dx, dz] = lineAt(RIVER, s1);
      for (let o = riverHalfAt(s1) + 12; o <= riverHalfAt(s1) + 34; o += 2) {
        const a = [x - dz * o, z + dx * o], b = [x + dz * o, z - dx * o], ha = heightAt(a[0], a[1]), hb = heightAt(b[0], b[1]);
        if (ha < WATER_LEVEL + 4 || hb < WATER_LEVEL + 4) continue;
        const score = Math.abs(ha - hb) + o * 0.02 + Math.abs(s1 - sb) * 0.004;
        if (!best || score < best.score) best = { score, s: s1, x, z, a, b, ya: ha + 0.6, yb: hb + 0.6 };
      }
    }
    const { a, b, ya, yb, x, z } = best, y = Math.max(ya, yb);
    put('footbridge', x, z, Math.atan2(-(b[1] - a[1]), b[0] - a[0]), { a, b, deckY: y, ya, yb, w: 2.2 });
    return { a, b, y, ya, yb, s: best.s, x, z };
  })();
  // Hollin Farm (extra site 'farms'): a working yard, fences, a track to the road, machines
  let farmYard = null;
  if (farmSite) {
    const L = frame(farmSite.x, farmSite.z, farmSite.rot);
    farmYard = { x: farmSite.x, z: farmSite.z, rotY: farmSite.rot, hw: 66, hd: 46 };
    car(...L(-14, 4), farmSite.rot + 0.3, 'tractor');
    car(...L(20, 30), farmSite.rot + Math.PI / 2, 'trailer');
    car(...L(-48, 6), farmSite.rot + 1.4, 'car');
    put('baleStack', ...L(56, -34), farmSite.rot, { n: 4 });
    put('baleStack', ...L(-50, -30), farmSite.rot + 0.1, { n: 3 });
    put('crates', ...L(-20, 30), 0.2, { n: 3 });
    { const [x, z] = L(-34, 18); chimneys.push([x, heightAt(x, z) + 10.5, z]); }
    const j = dryJoin(roads.filter(r => r.kind === 'main' || r.kind === 'lane'), ...L(66, 0), 900);
    if (j) addRoad('track', 3.4, [L(0, 0), L(66, 0), mid(L(66, 0), j, 0.5, 0.05), j], 6, 'farm');
  }
  // launch pad dressing so the opening frame (25 degree uptilt) has something in it: rail lights
  // leading away either side of the climb-out corridor, a marker board, a windsock ahead and to one
  // side, low fencing behind, crates and a generator beside the pad. Nothing inside the corridor.
  const padFences = [];
  for (const p of pads) {
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw), sx = fz, sz = -fx;
    const P = (a, l) => [p.x + fx * a + sx * l, p.z + fz * a + sz * l];
    const clearOf = (x, z, r) => roadDist(x, z) > r && solidClear(x, z) > r && aboveWater(x, z) > 0.8;
    for (let a = 14; a <= 62; a += 8) for (const sd of [-1, 1]) {
      const [x, z] = P(a, sd * (8 + a * 0.22 + 1.6));
      if (!clearOf(x, z, 1)) continue;
      put('post', x, z, 0, { h: 0.9, pad: p.id }); beacons.push({ x, z, y: heightAt(x, z) + 1.05, kind: 'marker', amber: (a / 8) % 2 < 1 });
    }
    { const [x, z] = P(9, -(8 + 9 * 0.22 + 3.5)); if (clearOf(x, z, 2)) put('sign', x, z, p.yaw + Math.PI / 2, { pad: p.id }); }
    if (p.id !== 'pad-d' && p.id !== 'pad-f') { const [x, z] = P(30, 8 + 30 * 0.22 + 11); if (clearOf(x, z, 2)) windsocks.push({ x, z, y: heightAt(x, z), h: 6.5 }); }
    for (const l of [-12, -4, 4, 12]) { const [x, z] = P(-17, l); if (clearOf(x, z, 1)) padFences.push([x, heightAt(x, z), z, p.yaw + Math.PI / 2, 8]); }
    { const [x, z] = P(-3, 14); if (clearOf(x, z, 2.5)) put('crates', x, z, p.yaw + 0.3, { n: 4 }); }
    { const [x, z] = P(-6, -14); if (clearOf(x, z, 2.5)) put('generator', x, z, p.yaw, {}); }
  }
  // nothing in front of a launch rail: slide decor and parked vehicles sideways out of the corridors
  const fixedKinds = new Set(['slipway', 'jetty', 'footbridge', 'gateSpan', 'beaconMast', 'sign', 'post', 'lightTower']);
  for (const d of [...decor, ...vehicles]) {
    if (fixedKinds.has(d.kind)) continue;
    for (let it = 0; it < 30; it++) {
      const r = (d.r || Math.hypot(d.w || 4, d.d || d.len || 4) / 2) + 1, rd = railDist(d.x, d.z);
      if (rd > r) break;
      let best = null;
      for (const p of pads) { const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw), dx = d.x - p.x, dz = d.z - p.z, a = dx * fx + dz * fz; if (a < -4 || a > 120) continue; const side = dx * fz - dz * fx >= 0 ? 1 : -1; best = [fz * side, -fx * side]; }
      if (!best) break;
      d.x += best[0] * 2; d.z += best[1] * 2; d.y = d.float ? d.y : heightAt(d.x, d.z);
    }
  }
  const decorClear = (x, z) => { let b = 1e9; for (const d of decor) b = Math.min(b, Math.hypot(d.x - x, d.z - z) - (d.r || Math.hypot(d.w || 4, d.d || d.len || 4) / 2)); return b; };

  // ---------- queries ----------
  /** 0..1: how much (x, z) is cultivated valley floor. */
  const fieldness = (x, z) => {
    const h = heightAt(x, z); if (h > 7 || h < -0.4) return 0;
    let f = 1 - smoothstep(1.6, 7, h);
    f *= smoothstep(V.radius + 4, V.radius + 26, villageDist(x, z));
    f *= smoothstep(2, 16, apronDist(x, z));
    f *= smoothstep(1, 10, pondDist(x, z));
    for (const p of homePads) f *= smoothstep(16, 28, Math.hypot(p.x - x, p.z - z));
    f *= smoothstep(R.radius + 40, R.radius + 120, Math.hypot(x - R.x, z - R.z));
    if (f > 0) { const re = riverEdge(x, z); if (re < 60) f *= smoothstep(27, 36, re); }
    if (f > 0) f *= smoothstep(1.48, 1.62, lakeField(x, z));
    if (f > 0) f *= smoothstep(2, 10, siteDist(x, z));
    return f;
  };
  /** Signed distance (negative inside) to the nearest farmyard / hamlet rectangle. */
  const steadDist = (x, z) => {
    let b = 1e9;
    for (const s of steads) b = Math.min(b, Math.max(Math.abs(fieldU(x - s.x, z - s.z)) - s.half[0], Math.abs(fieldV(x - s.x, z - s.z)) - s.half[1]));
    return b;
  };
  /** Ground slope (rise per metre) around (x, z). */
  const slopeAt = (x, z) => { const h = heightAt(x, z); return Math.hypot(heightAt(x + 4, z) - h, heightAt(x, z + 4) - h) / 4; };
  /** Forest density 0..1 (hills and scattered woods). */
  const forest = (x, z) => {
    const h = heightAt(x, z);
    const n = fbm(x * 0.0042 + 31.7, z * 0.0042 + 17.3, 4);
    let d = smoothstep(0.42, 0.6, n) * 0.85 + 0.08;
    d *= 0.35 + 0.65 * smoothstep(4, 45, h);
    d *= 1 - smoothstep(200, 290, h);
    d *= 1 - smoothstep(0.55, 0.85, slopeAt(x, z));               // cliffs stay bare rock
    return d;
  };
  /** True when scenery of footprint radius `pad` must not be placed at (x, z). */
  const blocked = (x, z, pad = 2) => {
    if (aboveWater(x, z) < 1.0 + pad * 0.3) return true;
    if (solidClear(x, z) < pad + 1.5) return true;
    if (roadDist(x, z) < pad) return true;
    if (pondDist(x, z) < pad + 1) return true;
    for (const p of pads) if (Math.hypot(p.x - x, p.z - z) < 13 + pad) return true;
    if (siteDist(x, z) < pad) return true;
    if (bridgeDist(x, z) < pad + 16) return true;
    if (railDist(x, z) < pad) return true;
    if (footbridge && segDist(x, z, footbridge.a[0], footbridge.a[1], footbridge.b[0], footbridge.b[1]) < pad + 5) return true;
    if (Math.hypot(x - weir.x, z - weir.z) < weir.half + 6) return true;
    return false;
  };

  const reedBlocked = (x, z) => roadDist(x, z) < 1.5 || bridgeDist(x, z) < 8 || siteDist(x, z) < 0 || Math.hypot(x - weir.x, z - weir.z) < weir.half + 4 || solidClear(x, z) < 2;

  // ---------- vegetation and field furniture ----------
  // trees: [x, y, z, scale, rot, tint 0..1]; hedges: [x, y, z, rotY, length, height]; fences: [x, y, z, rotY, length]
  // rocks / outcrops / scree: [x, y, z, scale, rot, tint, tilt]; reeds: [x, y, z, scale, rot, tint]; bales: [x, y, z, rotY]
  const veg = { conifers: [], broadleaf: [], willows: [], bushes: [], hedges: [], fences: [], rocks: [], outcrops: [], reeds: [], bales: [], driftwood: [], walls: [] };
  veg.fences.push(...padFences);
  if (farmYard) {   // post-and-rail fence round Hollin Farm, with a gap where the track leaves
    const L = frame(farmYard.x, farmYard.z, farmYard.rotY), { hw, hd, rotY } = farmYard;
    for (const [lx0, lz0, lx1, lz1] of [[-hw, -hd, hw, -hd], [-hw, hd, hw, hd], [-hw, -hd, -hw, hd], [hw, -hd, hw, -9], [hw, 9, hw, hd]]) {
      const len = Math.hypot(lx1 - lx0, lz1 - lz0), n = Math.round(len / 9.6);
      for (let k = 0; k < n; k++) { const t = (k + 0.5) / n, [x, z] = L(lx0 + (lx1 - lx0) * t, lz0 + (lz1 - lz0) * t); if (roadDist(x, z) > 1 && solidClear(x, z) > 1) veg.fences.push([x, heightAt(x, z), z, rotY + (lx0 === lx1 ? Math.PI / 2 : 0), len / n]); }
    }
  }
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
      if (inTrench(x, z)) continue;
      const gd = gorgeDistFast(x, z); if (gd < GORGE_HALF + 40 && h < gorgeFloorAt(_rq.s) + 60 && gd > GORGE_HALF - 6) continue;   // gorge walls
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
        if (villageDist(x, z) < V.radius + 10 || apronDist(x, z) < 40 || steadDist(x, z) < 2 || blocked(x, z, 2.5) || inTrench(x, z)) continue;
        tree(x, z, 1, 1.0 + vr() * 0.7);
      }
    }
    // village greenery and yard fences
    for (const y of yards) {
      const c = Math.cos(-y.rot), s = Math.sin(-y.rot), toW = (lx, lz) => [y.x + lx * c - lz * s, y.z + lx * s + lz * c];
      for (let k = 0; k < 2; k++) if (vr() < 0.55) { const [x, z] = toW((y.hw - 1.6) * (vr() < 0.5 ? -1 : 1), (y.hd - 1.6) * (vr() < 0.5 ? -1 : 1)); if (!blocked(x, z, 1.6) && decorClear(x, z) > 2) tree(x, z, vr() < 0.8 ? 1 : 0, 0.6 + vr() * 0.5); }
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
    // ---- riverbanks: willows low on the banks, alders along the lip, reeds at the waterline ----
    {
      const L = RIVER[RIVER.length - 1][2];
      for (let s = 10; s < L; s += 2.2) {
        const [cx, cz, dx, dz] = lineAt(RIVER, s); if (Math.hypot(cx, cz) > 1180) continue;
        const hw = riverHalfAt(s);
        for (const side of [-1, 1]) {
          const nx = -dz * side, nz = dx * side;
          // reeds: a few metres either side of the waterline, in patches
          const patch = fbm(s * 0.02 + side * 7, 3.1, 3);
          if (patch > 0.5 && vr() < 0.85) {
            const o = hw + 2 + vr() * 7, x = cx + nx * o, z = cz + nz * o, aw = aboveWater(x, z);
            if (aw > -0.5 && aw < 1.4 && !reedBlocked(x, z) && bridgeDist(x, z) > 6) veg.reeds.push([x, heightAt(x, z), z, 0.7 + vr() * 0.7, vr() * 6.28, vr()]);
          }
          // willows on the lower bank
          if (vr() < 0.09) {
            const o = hw + 4 + vr() * 15, x = cx + nx * o, z = cz + nz * o, aw = aboveWater(x, z);
            if (aw > 1.0 && aw < 9 && !blocked(x, z, 1)) veg.willows.push([x, heightAt(x, z), z, 0.8 + vr() * 0.55, vr() * 6.28, vr()]);
          }
          // alders and bushes along the top of the trench
          if (vr() < 0.07) {
            const o = hw + 23 + vr() * 12, x = cx + nx * o, z = cz + nz * o;
            if (!blocked(x, z, 2.5) && fieldness(x, z) < 0.6 && steadDist(x, z) > 2) { if (vr() < 0.6) tree(x, z, 1, 0.8 + vr() * 0.6); else veg.bushes.push([x, heightAt(x, z), z, 0.9 + vr() * 0.8, vr() * 6.28, vr()]); }
          }
          if (vr() < 0.12) {
            const o = hw + 6 + vr() * 17, x = cx + nx * o, z = cz + nz * o, aw = aboveWater(x, z);
            if (aw > 1.4 && !blocked(x, z, 1)) veg.bushes.push([x, heightAt(x, z), z, 0.6 + vr() * 0.8, vr() * 6.28, vr()]);
          }
        }
      }
      // bank dressing (own random stream so nothing downstream moves): riprap stones at the waterline,
      // driftwood stranded on the gravel, low scrub and extra reeds on the lower bank
      const br = mulberry32(911);
      for (let s = 14; s < L; s += 3.1) {
        const [cx, cz, dx, dz] = lineAt(RIVER, s); if (Math.hypot(cx, cz) > 1180) continue;
        const hw = riverHalfAt(s);
        for (const side of [-1, 1]) {
          const nx = -dz * side, nz = dx * side;
          for (let q = 0; q < 2; q++) if (br() < 0.75) { const o = hw - 1 + br() * 5, x = cx + nx * o, z = cz + nz * o, aw = aboveWater(x, z);
            if (aw > -0.7 && aw < 2.0 && bridgeDist(x, z) > 8 && decorClear(x, z) > 3) veg.rocks.push([x, heightAt(x, z), z, 0.45 + br() * br() * 1.6, br() * 6.28, 0.15 + br() * 0.5, 0]); }
          if (br() < 0.16) { const o = hw + br() * 8, x = cx + nx * o, z = cz + nz * o, aw = aboveWater(x, z);
            if (aw > -0.4 && aw < 2.2 && bridgeDist(x, z) > 10 && decorClear(x, z) > 3) veg.driftwood.push([x, heightAt(x, z), z, 2.5 + br() * 4, Math.atan2(dx, dz) + (br() - 0.5) * 1.4, br()]); }
          if (br() < 0.3) { const o = hw + 3 + br() * 9, x = cx + nx * o, z = cz + nz * o, aw = aboveWater(x, z);
            if (aw > 0.6 && aw < 6 && !blocked(x, z, 1)) veg.bushes.push([x, heightAt(x, z), z, 0.45 + br() * 0.6, br() * 6.28, br()]); }
          if (br() < 0.45) { const o = hw - 1 + br() * 3.5, x = cx + nx * o, z = cz + nz * o, aw = aboveWater(x, z);
            if (aw > -0.3 && aw < 1.2 && !reedBlocked(x, z) && bridgeDist(x, z) > 6) veg.reeds.push([x, heightAt(x, z), z, 0.6 + br() * 0.6, br() * 6.28, br()]); }
        }
      }
      // lake shore
      for (let i = 0; i < 2600; i++) {
        const a = vr() * 6.28, k = 0.95 + vr() * 0.5, x = LAKE.x + Math.cos(a) * LAKE.rx * k * 1.05, z = LAKE.z + Math.sin(a) * LAKE.rz * k * 1.05, aw = aboveWater(x, z);
        if (aw > -0.4 && aw < 1.2 && vr() < 0.55 && fbm(x * 0.03, z * 0.03, 2) > 0.42 && !reedBlocked(x, z) && decorClear(x, z) > 4) veg.reeds.push([x, heightAt(x, z), z, 0.7 + vr() * 0.8, vr() * 6.28, vr()]);
        else if (aw > 1.5 && aw < 7 && vr() < 0.05 && !blocked(x, z, 1.5) && decorClear(x, z) > 6) veg.willows.push([x, heightAt(x, z), z, 0.8 + vr() * 0.5, vr() * 6.28, vr()]);
      }
    }
    // bushes and rocks on the open hillsides
    for (let i = 0; i < 30000 && veg.bushes.length < 3200; i++) {
      const a = vr() * Math.PI * 2, r = Math.sqrt(vr()) * 1500, x = Math.cos(a) * r, z = Math.sin(a) * r, h = heightAt(x, z);
      if (h < 3 || h > 260 || vr() > 0.5) continue;
      if (blocked(x, z, 1.5) || apronDist(x, z) < 6 || slopeAt(x, z) > 0.9) continue;
      veg.bushes.push([x, h, z, 0.7 + vr() * 1.3, vr() * 6.28, vr()]);
    }
    for (let i = 0, cap = veg.rocks.length + 1100; i < 40000 && veg.rocks.length < cap; i++) {
      const a = vr() * Math.PI * 2, r = Math.sqrt(vr()) * 1650, x = Math.cos(a) * r, z = Math.sin(a) * r, h = heightAt(x, z);
      if (h < 12) continue;
      const slope = slopeAt(x, z);
      if (vr() > smoothstep(0.18, 0.5, slope) + smoothstep(140, 260, h) * 0.6) continue;
      if (blocked(x, z, 2)) continue;
      veg.rocks.push([x, h, z, 0.6 + vr() * vr() * 3.2, vr() * 6.28, vr(), 0]);
    }
    // ---- hill domes and high slopes: boulder clusters, outcrops, heather and wind-bent trees ----
    {
      const hr = mulberry32(4242);
      const pick = () => { if (hr() < 0.45) { const c = hr() < 0.5 ? [40, 400] : [440, -640], a = hr() * 6.28, r = Math.sqrt(hr()) * 380; return [c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]; } const a = hr() * 6.28, r = Math.sqrt(hr()) * 1450; return [Math.cos(a) * r, Math.sin(a) * r]; };
      for (let i = 0, n = 0; i < 30000 && n < 900; i++) {
        const [x, z] = pick(), h = heightAt(x, z); if (h < 18 || h > 300) continue;
        const sl = slopeAt(x, z); if (fieldness(x, z) > 0.4 || blocked(x, z, 3) || railDist(x, z) < 10 || roadDist(x, z) < 5 || apronDist(x, z) < 10) continue;
        n++;
        const kind = hr();
        if (kind < 0.4) {                     // boulder cluster
          const m = 3 + Math.floor(hr() * 5), big = 0.9 + hr() * 1.6;
          for (let k = 0; k < m; k++) { const bx = x + (hr() - 0.5) * 7, bz = z + (hr() - 0.5) * 7; if (blocked(bx, bz, 1)) continue; veg.rocks.push([bx, heightAt(bx, bz), bz, (k ? 0.35 + hr() * 0.6 : 1) * big, hr() * 6.28, hr(), 0]); }
        } else if (kind < 0.55 && sl > 0.28) { // outcrop slab tilted into the slope
          veg.outcrops.push([x, h, z, 1.6 + hr() * 2.4, hr() * 6.28, hr(), 0.15 + hr() * 0.35]);
        } else if (kind < 0.93) {             // heather and gorse: low dark scrub in drifts
          const m = 3 + Math.floor(hr() * 6);
          for (let k = 0; k < m; k++) { const bx = x + (hr() - 0.5) * 9, bz = z + (hr() - 0.5) * 9; if (blocked(bx, bz, 0.8)) continue; veg.bushes.push([bx, heightAt(bx, bz) - 0.1, bz, 0.35 + hr() * 0.45, hr() * 6.28, 0.05 + hr() * 0.25]); }
        } else tree(x, z, 1, 0.55 + hr() * 0.4);   // a lone, smaller exposed tree
      }
    }
    // ---- relay compound: a post-and-wire perimeter (kept off PAD C's corridor), cabinets on the apron ----
    {
      const n = 26;
      for (let k = 0; k < n; k++) {
        const a0 = k / n * 6.2832, a1 = (k + 1) / n * 6.2832, x0 = R.x + Math.cos(a0) * 22, z0 = R.z + Math.sin(a0) * 19, x1 = R.x + Math.cos(a1) * 22, z1 = R.z + Math.sin(a1) * 19;
        const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2; if (k === 3 || railDist(mx, mz) < 4 || roadDist(mx, mz) < 1.5 || blocked(mx, mz, 0.5)) continue;
        veg.fences.push([mx, heightAt(mx, mz), mz, Math.atan2(-(z1 - z0), x1 - x0), Math.hypot(x1 - x0, z1 - z0)]);
      }
      for (const [dx, dz, ry] of [[13, 10, 0.6], [-14, 6, 2.0], [6, -15, -0.4]]) { const x = R.x + dx, z = R.z + dz; if (railDist(x, z) > 3 && !blocked(x, z, 1.5)) put('generator', x, z, ry, {}); }
    }
    // ---- the river trench between the weir and the road bridge: fishing huts with moored boats,
    //      weir warning signs, marker posts on the bank tops and two fallen trees at the waterline ----
    {
      const fr = mulberry32(31337);
      const bank = (st, side, o) => { const [cx, cz, dx, dz] = lineAt(RIVER, st), hw = riverHalfAt(st), nx = -dz * side, nz = dx * side; return { x: cx + nx * (hw + o), z: cz + nz * (hw + o), dx, dz, nx, nz }; };
      for (const [st, side] of [[1160, 1], [1290, -1], [1220, -1]]) {
        let p = null; for (let o = 6; o < 30; o += 1.5) { const q = bank(st, side, o); if (aboveWater(q.x, q.z) > 2.2) { p = q; break; } }
        if (p && !blocked(p.x, p.z, 3) && roadDist(p.x, p.z) > 4) put('shed', p.x + p.nx * 2.5, p.z + p.nz * 2.5, Math.atan2(p.nx, p.nz), { w: 3.4, d: 2.8, h: 2.3 });
        const w = bank(st + 6, side, -2.2); put('boat', w.x, w.z, Math.atan2(-w.dz, w.dx), { len: 4.6, float: true, y: WATER_LEVEL });
      }
      for (const side of [-1, 1]) { for (let o = 6; o < 30; o += 1.5) { const q = bank(1105, side, o); if (aboveWater(q.x, q.z) > 1.8) { put('sign', q.x, q.z, Math.atan2(-q.nx, -q.nz), {}); break; } } }
      for (let st = 1090; st < 1380; st += 45) { const side = (st / 45) % 2 < 1 ? 1 : -1; for (let o = 3; o < 25; o += 1.5) { const q = bank(st, side, o); if (aboveWater(q.x, q.z) > 2.5) { if (!blocked(q.x, q.z, 1) && bridgeDist(q.x, q.z) > 12) { put('post', q.x, q.z, 0, { h: 1.6 }); beacons.push({ x: q.x, z: q.z, y: heightAt(q.x, q.z) + 1.7, kind: 'marker', amber: true }); } break; } } }
      for (const [st, side] of [[1185, -1], [1345, 1]]) { const q = bank(st, side, 0.5); veg.driftwood.push([q.x, heightAt(q.x, q.z), q.z, 9 + fr() * 3, Math.atan2(q.nx, q.nz) + 0.5, 0.4]); }
    }
    // ---- feature hills (the domes seen from the farm fields, across the river and by the turbines):
    //      field walls crossing them, grey outcrops breaking the crest and the mid-slope, copses on the
    //      slope itself and a track climbing to the top ----
    {
      const fh = mulberry32(2718);
      const free = (x, z, r) => !blocked(x, z, r) && roadDist(x, z) > 3 && railDist(x, z) > 8 && aboveWater(x, z) > 1.5 && apronDist(x, z) > 8;
      for (const [hx, hz, Rr] of [[-640, 220, 170], [-20, 200, 150], [-360, -580, 190], [-560, 60, 150], [-760, 360, 160]]) {
        let cx = hx, cz = hz, ch = heightAt(hx, hz);
        for (let x = hx - 80; x <= hx + 80; x += 8) for (let z = hz - 80; z <= hz + 80; z += 8) { const h = heightAt(x, z); if (h > ch) { ch = h; cx = x; cz = z; } }
        const a0 = fh() * 6.28;
        for (const [ang, off] of [[a0, -Rr * 0.25], [a0 + 1.35, Rr * 0.18]]) {         // two walls crossing the hill
          const ux = Math.cos(ang), uz = Math.sin(ang), px = -uz, pz = ux;
          for (let t = -Rr; t < Rr; t += 3) {
            const wob = Math.sin(t * 0.02 + ang) * 6, x0 = cx + ux * t + px * (off + wob), z0 = cz + uz * t + pz * (off + wob), x1 = x0 + ux * 3, z1 = z0 + uz * 3, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
            if (!free(mx, mz, 0.8) || fh() < 0.03) continue;
            veg.walls.push([mx, heightAt(mx, mz), mz, Math.atan2(-(z1 - z0), x1 - x0), 3.5]);
          }
        }
        // outcrop clusters: one on the crest, two on the mid-slope
        for (let c = 0; c < 3; c++) {
          const a = fh() * 6.28, rr = c ? Rr * (0.35 + fh() * 0.25) : 6, ox = cx + Math.cos(a) * rr, oz = cz + Math.sin(a) * rr, m = 3 + Math.floor(fh() * 3);
          for (let k = 0; k < m; k++) { const x = ox + (fh() - 0.5) * 12, z = oz + (fh() - 0.5) * 12; if (!free(x, z, 3)) continue; veg.outcrops.push([x, heightAt(x, z), z, (k ? 2.2 : 3.6) + fh() * 2.4, fh() * 6.28, 0.3 + fh() * 0.5, 0.05 + fh() * 0.2, 1]); }   // [7] = 1: a standing tor
          for (let k = 0; k < 6; k++) { const x = ox + (fh() - 0.5) * 18, z = oz + (fh() - 0.5) * 18; if (free(x, z, 1)) veg.rocks.push([x, heightAt(x, z), z, 0.4 + fh() * 0.9, fh() * 6.28, fh(), 0]); }
        }
        // two copses on the slope, a little downhill of the crest
        for (let c = 0; c < 3; c++) {
          const a = fh() * 6.28, rr = Rr * (0.4 + fh() * 0.25), ox = cx + Math.cos(a) * rr, oz = cz + Math.sin(a) * rr, m = 9 + Math.floor(fh() * 6);
          for (let k = 0; k < m; k++) { const x = ox + (fh() - 0.5) * 26, z = oz + (fh() - 0.5) * 26; if (!free(x, z, 3)) continue; (fh() < 0.7 ? veg.broadleaf : veg.conifers).push([x, heightAt(x, z), z, 0.75 + fh() * 0.5, fh() * 6.28, fh()]); }
          for (let k = 0; k < 6; k++) { const x = ox + (fh() - 0.5) * 32, z = oz + (fh() - 0.5) * 32; if (free(x, z, 1.5)) veg.bushes.push([x, heightAt(x, z), z, 0.8 + fh() * 0.6, fh() * 6.28, fh()]); }
        }
        // a track climbing from the foot to the crest
        { const a = fh() * 6.28, fx = cx + Math.cos(a) * Rr, fz = cz + Math.sin(a) * Rr, mx = cx + Math.cos(a + 0.5) * Rr * 0.5, mz = cz + Math.sin(a + 0.5) * Rr * 0.5;
          addRoad('track', 2.6, [[fx, fz], [mx, mz], [cx + 4, cz + 4]], 6, 'hilltrack'); }
      }
    }
    // ---- dry-stone walls running up and across the open hills (old field boundaries), with gaps ----
    {
      const wr = mulberry32(777);
      for (let run = 0, tries = 0; run < 34 && tries < 4000; tries++) {
        const a = wr() * 6.28, r = 250 + Math.sqrt(wr()) * 1150; let x = Math.cos(a) * r, z = Math.sin(a) * r;
        const h0 = heightAt(x, z); if (h0 < 14 || h0 > 160 || fieldness(x, z) > 0.3 || slopeAt(x, z) > 0.5) continue;
        run++;
        // head roughly uphill or along the contour, wandering a little
        const gx = heightAt(x + 4, z) - heightAt(x - 4, z), gz = heightAt(x, z + 4) - heightAt(x, z - 4), gl = Math.hypot(gx, gz) || 1;
        let dir = wr() < 0.5 ? Math.atan2(gz / gl, gx / gl) : Math.atan2(gx / gl, -gz / gl);
        const n = 30 + Math.floor(wr() * 50);
        for (let k = 0; k < n; k++) {
          dir += (wr() - 0.5) * 0.12; const dx = Math.cos(dir) * 3, dz = Math.sin(dir) * 3, mx = x + dx / 2, mz = z + dz / 2;
          const ok = !blocked(mx, mz, 1) && roadDist(mx, mz) > 3 && railDist(mx, mz) > 6 && aboveWater(mx, mz) > 1 && slopeAt(mx, mz) < 0.7 && fieldness(mx, mz) < 0.5;
          if (!ok) { if (k > 8) break; x += dx; z += dz; continue; }
          if (wr() > 0.04) veg.walls.push([mx, heightAt(mx, mz), mz, Math.atan2(-dz, dx), 3.5]);
          x += dx; z += dz;
        }
      }
    }
    // ---- Kestrel Gap: rock outcrops on the walls, scree fans at their feet ----
    const passClear = (x, z) => Math.hypot(x - passGate.a[0], z - passGate.a[1]) > 9 && Math.hypot(x - passGate.b[0], z - passGate.b[1]) > 9;
    {
      const L = Math.min(980, GORGE[GORGE.length - 1][2]);
      for (let s = 0; s < L; s += 3) {
        const [cx, cz, dx, dz] = lineAt(GORGE, s), floor = heightAt(cx, cz);
        for (const side of [-1, 1]) {
          const nx = -dz * side, nz = dx * side;
          if (vr() < 0.2) {   // outcrops: big slabs stuck into the wall
            const o = GORGE_HALF + 4 + vr() * 46, x = cx + nx * o, z = cz + nz * o, h = heightAt(x, z), sl = slopeAt(x, z);
            if (sl > 0.5 && h > floor + 3 && railDist(x, z) > 14 && passClear(x, z) && roadDist(x, z) > 9) veg.outcrops.push([x, h, z, 2.2 + vr() * 3.2 + sl * 0.8, Math.atan2(nx, nz) + (vr() - 0.5) * 0.8, vr(), 0.25 + vr() * 0.4]);
          }
          if (vr() < 0.5) {    // scree at the foot of the walls
            const o = GORGE_HALF - 6 + vr() * 14, x = cx + nx * o, z = cz + nz * o;
            if (roadDist(x, z) > 1.2) veg.rocks.push([x, heightAt(x, z), z, 0.3 + vr() * vr() * 1.8, vr() * 6.28, vr(), 0]);
          }
        }
      }
      // the massif and the post shoulder above the gap: weathered faces on the steepest ground
      for (let i = 0; i < 26000 && veg.outcrops.length < 1500; i++) {
        const x = 300 + vr() * 900, z = -1250 + vr() * 900, h = heightAt(x, z);
        if (Math.hypot(x, z) > 1500 || h < 20) continue;
        const sl = slopeAt(x, z); if (sl < 0.75 || vr() > 0.5) continue;
        if (siteDist(x, z) < 6 || railDist(x, z) < 16 || !passClear(x, z) || roadDist(x, z) < 12) continue;
        veg.outcrops.push([x, h, z, 2.5 + vr() * 4.5, vr() * 6.28, vr(), 0.2 + vr() * 0.4]);
      }
    }
  }

  // ---------- Kestrel Gap floor kept open (no trees on the floor band or the walls) ----------
  {
    const gq = { d: 0, s: 0, i: 0 };
    const gap = (x, z, h) => { const d = gorgeDistFast(x, z, gq); if (d > GORGE_HALF + 40) return 0; const fl = gorgeFloorAt(gq.s); if (h > fl + 60) return 0; return d < GORGE_HALF - 6 && h < fl + 20 ? 2 : 1; };
    const keep = it => gap(it[0], it[2], it[1]) === 0;
    veg.conifers = veg.conifers.filter(keep); veg.broadleaf = veg.broadleaf.filter(keep); veg.willows = veg.willows.filter(keep);
    veg.bushes = veg.bushes.filter(it => { const g = gap(it[0], it[2], it[1]); return g === 0 || (g === 2 && gq.d > GORGE_HALF - 14); });
    const dr = mulberry32(1717);
    // boulders and scree against the foot of both walls, leaving the track and the gate clear
    for (let s = 15; s < 960; s += 7) {
      const [cx, cz, dx, dz] = lineAt(GORGE, s);
      for (const side of [-1, 1]) {
        if (dr() < 0.35) continue;
        const o = GORGE_HALF - 5 + dr() * 6, x = cx - dz * side * o, z = cz + dx * side * o;
        if (roadDist(x, z) < 4 || Math.hypot(x - passGate.a[0], z - passGate.a[1]) < 6 || Math.hypot(x - passGate.b[0], z - passGate.b[1]) < 6) continue;
        const big = dr() < 0.3;
        veg.rocks.push([x, heightAt(x, z), z, big ? 1.8 + dr() * 2.2 : 0.5 + dr() * 1.0, dr() * 6.28, dr(), 0]);
      }
    }
    // lit marker posts framing the pass gate on the floor
    { const p = passGate; for (const [ds, o] of [[0, -(GORGE_HALF - 9)], [0, GORGE_HALF - 9], [-40, -(GORGE_HALF - 12)], [-40, GORGE_HALF - 12]]) {
      const [cx, cz, dx, dz] = lineAt(GORGE, p.s + ds), x = cx - dz * o, z = cz + dx * o, y = heightAt(x, z);
      put('post', x, z, 0, { h: 4.5, lit: true }); beacons.push({ x, z, y: y + 4.7, kind: 'marker', amber: true });
    } }
  }
  // ---------- rocks at the trench waterline ----------
  {
    const dr = mulberry32(2323), L = RIVER[RIVER.length - 1][2];
    for (let s = 0; s < L; s += 6) {
      const [cx, cz, dx, dz] = lineAt(RIVER, s); if (Math.hypot(cx, cz) > 1290 || lakeField(cx, cz) < 1.1) continue;
      for (const side of [-1, 1]) {
        if (dr() < 0.45) continue;
        const o = riverHalfAt(s) - 1.5 + dr() * 5, x = cx - dz * side * o, z = cz + dx * side * o;
        if (bridgeDist(x, z) < 14 || Math.abs(s - weir.s) < 12 || Math.hypot(x - footbridge.x, z - footbridge.z) < 20) continue;
        veg.rocks.push([x, Math.max(heightAt(x, z), WATER_LEVEL - 0.4), z, 0.5 + dr() * dr() * 2.2, dr() * 6.28, dr(), 0]);
      }
    }
  }
  // ---------- Lake Marrow shores: reed beds, willows, rocks, moored boats and a second landing ----------
  {
    const dr = mulberry32(4545), SEG = 160;
    const edgeAt = a => { const c = Math.cos(a), sn = Math.sin(a); let lo = 0.2, hi = 2.2; for (let k = 0; k < 22; k++) { const m = (lo + hi) / 2; if (lakeEdge(LAKE.x + c * LAKE.rx * m, LAKE.z + sn * LAKE.rz * m) < 0) lo = m; else hi = m; } return [LAKE.x + c * LAKE.rx * lo, LAKE.z + sn * LAKE.rz * lo, c * LAKE.rz, sn * LAKE.rx]; };
    const jx = jetty.x, jz = jetty.z, near = (x, z, r) => Math.hypot(x - jx - jetty.len / 2, z - jz) < r || Math.hypot(x - boathouse.x, z - boathouse.z) < r * 0.7;
    // a second small landing on the north shore
    const [lx, lz, nx0, nz0] = edgeAt(-Math.PI / 2 + 0.35), nl = Math.hypot(nx0, nz0), inx = -nx0 / nl, inz = -nz0 / nl;
    const landing = { x: lx - inx * 3, z: lz - inz * 3, rotY: Math.atan2(-inz, inx), len: 16 };
    put('jetty', landing.x, landing.z, landing.rotY, { len: landing.len, w: 2.2, deckY: WATER_LEVEL + 1.0 });
    for (const [l, t] of [[9, 2.6], [14, -2.6]]) { const x = landing.x + inx * l - inz * t, z = landing.z + inz * l + inx * t; put('boat', x, z, landing.rotY + 0.1 * t, { len: 4.6, float: true }); }
    for (const [l, t, ry] of [[10, -4, 0.1], [22, 3.5, -0.05], [30, -3.8, 0.12]]) put('boat', jx + l, jz + t, ry, { len: 4.8 + (l % 3) * 0.4, float: true });
    for (let k = 0; k < SEG; k++) {
      const [ex, ez, nx, nz] = edgeAt(k / SEG * Math.PI * 2 + dr() * 0.02), l = Math.hypot(nx, nz), ux = nx / l, uz = nz / l;
      if (Math.hypot(ex, ez) > 1290 || near(ex, ez, 30) || Math.hypot(ex - landing.x, ez - landing.z) < 18) continue;
      if (roadDist(ex, ez) < 6 || siteDist(ex, ez) < 4) continue;
      const r = dr();
      if (r < 0.55) for (let j = 0; j < 3; j++) { const o = -2.5 + dr() * 5, x = ex + ux * o + uz * (dr() - 0.5) * 6, z = ez + uz * o - ux * (dr() - 0.5) * 6; veg.reeds.push([x, Math.max(heightAt(x, z), WATER_LEVEL - 0.3), z, 0.8 + dr() * 0.6, dr() * 6.28, dr()]); }
      if (r > 0.75) { const o = 6 + dr() * 10, x = ex + ux * o, z = ez + uz * o; if (heightAt(x, z) > WATER_LEVEL + 0.5) veg.willows.push([x, heightAt(x, z), z, 0.8 + dr() * 0.5, dr() * 6.28, dr()]); }
      if (dr() < 0.35) { const o = -1 + dr() * 4, x = ex + ux * o, z = ez + uz * o; veg.rocks.push([x, Math.max(heightAt(x, z), WATER_LEVEL - 0.4), z, 0.5 + dr() * 1.5, dr() * 6.28, dr(), 0]); }
    }
    cachedLanding = landing;
  }

  // ---------- routes and landmarks (pure data; actors.js turns them into Vector3s) ----------
  const convoyRoute = mainPts.filter((p, i) => i % 2 === 0 || i === mainPts.length - 1).map(p => [p[0], p[1]]);
  const gorgeRoute = []; for (let s = 0; s <= Math.min(1150, GORGE[GORGE.length - 1][2]); s += 25) { const [x, z] = lineAt(GORGE, s); gorgeRoute.push([x, z, heightAt(x, z) + 14]); }
  // river flight line: 3.5 m over the water (riding up over the pool behind the weir and hopping its crest)
  const riverRoute = []; for (let s = 380; s <= RIVER[RIVER.length - 1][2]; s += 20) {
    const [x, z] = lineAt(RIVER, s), pool = s <= weir.s - 1 ? 1.6 * Math.min(1, Math.max(0, (s - (weir.s - 650)) / 230)) : 0, hop = Math.max(0, 1 - Math.abs(s - weir.s) / 45) * 4;
    riverRoute.push([x, z, WATER_LEVEL + 3.5 + pool + hop]);
  }
  // keep parked vehicles, lamps and solid yard clutter at least 3 m clear of every road a route uses
  {
    const lake = roads.find(r => r.name === 'lakeside');
    const lines = [mainPts, eastPts, postTrack, gorgeTrack, lake ? lake.pts : null].filter(Boolean), segs = [];
    for (const L of lines) for (let i = 1; i < L.length; i++) segs.push([L[i - 1][0], L[i - 1][1], L[i][0], L[i][1]]);
    const near = (x, z, r) => { for (const [ax, az, bx, bz] of segs) { if (Math.min(ax, bx) - r > x || Math.max(ax, bx) + r < x || Math.min(az, bz) - r > z || Math.max(az, bz) + r < z) continue; const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)); if (Math.hypot(ax + dx * t - x, az + dz * t - z) < r) return true; } return false; };
    const SOLID = new Set(['cottage', 'farmhouse', 'barn', 'shed', 'silo', 'baleStack', 'workshop', 'pile', 'container', 'lightTower', 'wall', 'washline', 'hut', 'tank', 'crates', 'tent', 'generator', 'sandbags', 'radioMast']);
    const prune = (arr, keep) => { let j = 0; for (const o of arr) if (keep(o)) arr[j++] = o; arr.length = j; };
    prune(vehicles, v => !near(v.x, v.z, 3 + 2.4));
    prune(lamps, l => !near(l.x, l.z, l.flood ? 5 : 3.2));
    prune(decor, d => !SOLID.has(d.kind) || !near(d.x, d.z, 3 + (d.kind === 'wall' || d.kind === 'washline' ? 0.6 : Math.max(d.w || 2, d.d || 2) * 0.62)));
  }
  { const [x, z] = [LAKE.x - 40, LAKE.z + 10]; riverRoute.push([x, z, WATER_LEVEL + 3.5]); }

  cached = {
    FIELD, village: V, plant: P, relay: R, plantW, plantL, APRON, apronDist, villageDist,
    ponds, pondDist, roads, roadDist, roadY, lanes, yards, farms, hamlets, steads, steadDist, turbines, power,
    decor, vehicles, lamps, fenceRuns, pipes, carPark, veg, beacons, windsocks, flags, chimneys, searchlights,
    fieldness, forest, blocked, solidClear, slopeAt, streetVia: via, streetClear, gates: { south: gateS, north: gateN },
    water: { level: WATER_LEVEL, edge: waterEdge, riverEdge, lakeEdge, aboveWater, inTrench, weir, bars, jetty, boathouse, landing: cachedLanding },
    bridge: BR, bridgeDist, sites, siteDist, stripDist, railDist, passGate, footbridge, farmYard,
    tracks: { post: postTrack, gorge: gorgeTrack },
    routeData: { convoy: convoyRoute, gorge: gorgeRoute, river: riverRoute, east: eastPts.slice() },
  };
  cachedFor = targets;
  return cached;
}
