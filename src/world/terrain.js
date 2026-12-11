// Terrain height field. Pure (no three.js) so it can be used by AI, physics and node tests.
// The rendered mesh (terrainMesh.js) uses exactly this grid and triangulation, so heightAt()
// matches what the player sees.
import { fbm, smoothstep, clamp } from '../core/math.js';
import { LAYOUT } from './layout.js';

const HALF = LAYOUT.worldHalf, CELL = LAYOUT.cell;
export const GRID_N = Math.round((HALF * 2) / CELL);       // cells per side
export const GRID_V = GRID_N + 1;                          // vertices per side

// ---------------------------------------------------------------- designed features
/** Water surface height. The river ("the Cut") and Lake Marrow sit in a trench below the valley floor. */
export const WATER_LEVEL = -11;

function catmull(ctrl, step = 12) {
  const out = [], n = ctrl.length;
  for (let i = 0; i < n - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)], p1 = ctrl[i], p2 = ctrl[i + 1], p3 = ctrl[Math.min(n - 1, i + 2)];
    const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), k = Math.max(2, Math.round(len / step));
    for (let j = 0; j < k; j++) {
      const u = j / k, u2 = u * u, u3 = u2 * u;
      out.push([
        0.5 * (2 * p1[0] + (p2[0] - p0[0]) * u + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * u2 + (3 * p1[0] - p0[0] - 3 * p2[0] + p3[0]) * u3),
        0.5 * (2 * p1[1] + (p2[1] - p0[1]) * u + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * u2 + (3 * p1[1] - p0[1] - 3 * p2[1] + p3[1]) * u3),
      ]);
    }
  }
  out.push(ctrl[n - 1].slice());
  let s = 0; out[0][2] = 0;
  for (let i = 1; i < out.length; i++) { s += Math.hypot(out[i][0] - out[i - 1][0], out[i][1] - out[i - 1][1]); out[i][2] = s; }
  out.length_ = s;
  return out;
}
/** Distance from (x, z) to a dense polyline [[x, z, s], ...]; res = { d, s } with s = distance along the line. */
function polyDist(poly, x, z, res) {
  let best = Infinity, bs = 0;
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i], b = poly[i + 1], ex = b[0] - a[0], ez = b[1] - a[1];
    const u = clamp(((x - a[0]) * ex + (z - a[1]) * ez) / (ex * ex + ez * ez), 0, 1);
    const dx = x - a[0] - ex * u, dz = z - a[1] - ez * u, d2 = dx * dx + dz * dz;
    if (d2 < best) { best = d2; bs = a[2] + (b[2] - a[2]) * u; }
  }
  res.d = Math.sqrt(best); res.s = bs;
  return res;
}

/** River centreline, north to south: [x, z, distanceAlong]. It ends in the lake. */
export const RIVER = catmull([[170, -1400], [150, -1180], [178, -960], [112, -760], [60, -540], [36, -330], [12, -170], [20, -50], [42, 70], [150, 178], [300, 238], [410, 372], [432, 520], [345, 662], [235, 765]]);
export const RIVER_HALF = 31;                                  // half-width of the water at the centre of a reach
export const LAKE = { x: 215, z: 795, rx: 165, rz: 92 };       // Lake Marrow, a rough ellipse
/** The gorge ("Kestrel Gap") through the north-east massif: floor centreline, valley mouth first. */
export const GORGE = catmull([[470, -400], [560, -520], [612, -660], [722, -762], [800, -880], [902, -992], [1010, -1100], [1150, -1240], [1300, -1400], [1460, -1570]]);
export const GORGE_HALF = 30;                                  // half-width of the flat floor
/** Flat hilltop for the forward launch site on the west shoulder of the gorge. */
export const POST = { x: 440, z: -640, y: 72, r: 30 };

const _r = { d: 0, s: 0 };
/** Half-width of the water at distance s along the river (it meanders between narrow and wide reaches). */
export function riverHalfAt(s) { return RIVER_HALF + 7 * Math.sin(s * 0.0125 + 1.3) + 4 * Math.sin(s * 0.031); }
/** Distance to the river centreline (m). Optional res = { d, s }. */
export function riverDist(x, z, res = _r) { return polyDist(RIVER, x, z, res).d; }
/** Distance to the gorge floor centreline (m). Optional res = { d, s }. */
export function gorgeDist(x, z, res = _r) { return polyDist(GORGE, x, z, res).d; }
/** < 1 inside the lake outline, 1 on the shore, > 1 outside. */
export function lakeField(x, z) {
  const a = Math.atan2(z - LAKE.z, x - LAKE.x), wob = 1 + 0.13 * Math.sin(a * 3 + 0.7) + 0.07 * Math.sin(a * 5 + 2.1);
  return Math.hypot((x - LAKE.x) / (LAKE.rx * wob), (z - LAKE.z) / (LAKE.rz * wob));
}
/** Gorge floor height at distance s along it: it climbs gently from the valley to the pass. */
export function gorgeFloorAt(s) { return 5 + 42 * clamp(s / 900, 0, 1.25) + 30 * clamp((s - 1125) / 900, 0, 1); }

function rawHeight(x, z) {
  const { village, plant, relay } = LAYOUT.sites;
  const dV = Math.hypot(x - village.x, z - village.z) - village.radius;
  const dP = Math.hypot(x - plant.x, z - plant.z) - plant.radius;
  const flat = smoothstep(50, 520, Math.min(dV, dP));
  // rolling hills that fade out to a flat valley floor around the sites
  let h = Math.max(0, fbm(x * 0.0036 + 7.3, z * 0.0036 + 2.1) - 0.36) * 190 * flat;
  h += fbm(x * 0.02 + 3, z * 0.02 + 9, 3) * 2.2 * flat;   // small undulation
  // relay hill with a flat top
  const dR = Math.hypot(x - relay.x, z - relay.z);
  const k = smoothstep(230, 48, dR);
  h = h * (1 - k) + relay.hill * k;
  // mountain rim around the play area
  const r = Math.hypot(x, z);
  const rim = smoothstep(LAYOUT.playRadius - 150, LAYOUT.playRadius + 650, r);
  h += rim * (150 + 460 * Math.pow(fbm(x * 0.0016 + 40, z * 0.0016 + 11), 1.5));

  // north-east massif with the gorge cut through it
  const g = polyDist(GORGE, x, z, _r), gd = g.d, gs = g.s;
  if (gd < 420) {
    const along = smoothstep(0, 190, gs) * smoothstep(-135, 130, dP - 135);
    const lump = 0.72 + 0.56 * fbm(x * 0.006 + 21, z * 0.006 + 5);
    h += 135 * along * lump * smoothstep(400, 95, gd);
    if (gd < 130) {
      const floor = gorgeFloorAt(gs), w = Math.max(0, gd - GORGE_HALF) / 62;
      const wall = floor + 175 * Math.pow(w, 1.55) + (gd > GORGE_HALF ? 3 * fbm(x * 0.03, z * 0.03 + 8, 2) : 0);
      const fade = 1 - smoothstep(1900, 2150, r);                 // the pass runs on into the mountains, out of sight
      h = h + (Math.min(h, wall) - h) * fade * smoothstep(-40, 60, gs);
    }
  }
  // flat hilltop for the forward post
  const dPost = Math.hypot(x - POST.x, z - POST.z);
  if (dPost < 120) { const k2 = smoothstep(105, POST.r, dPost); h = h * (1 - k2) + POST.y * k2; }

  // the river trench and the lake basin, below the valley floor
  const rv = polyDist(RIVER, x, z, _r), rd = rv.d, rs = rv.s;
  const reach = 1 - smoothstep(1130, 1330, r);                    // the river rises out of a dry ravine at the rim
  if (reach > 0 && rd < 190) {
    const hw = riverHalfAt(rs), bank = 24 + 0.6 * Math.max(0, h);      // steep banks: a real corridor to fly in
    const bed = WATER_LEVEL - 3.4 + 3.0 * smoothstep(hw * 0.3, hw, rd);      // deepest in the middle, shallow at the edge
    const cut = bed + (h - bed) * smoothstep(hw, hw + bank, rd);
    h = h + (Math.min(h, cut) - h) * reach;
  }
  const lf = lakeField(x, z);
  if (lf < 1.5) {
    const bed = WATER_LEVEL - 5.5 + 5.1 * smoothstep(0.45, 1.0, lf);
    const cut = bed + (h - bed) * smoothstep(1.0, 1.42, lf);
    h = Math.min(h, cut);
  }
  return h;
}

// Height samples at grid vertices, row-major: index = j * GRID_V + i  (i along X, j along Z)
export const heights = new Float32Array(GRID_V * GRID_V);
for (let j = 0; j < GRID_V; j++) {
  for (let i = 0; i < GRID_V; i++) heights[j * GRID_V + i] = rawHeight(-HALF + i * CELL, -HALF + j * CELL);
}

/** Ground height (metres) at world x, z. Matches the rendered triangles exactly. */
export function heightAt(x, z) {
  const fx = clamp((x + HALF) / CELL, 0, GRID_N - 1e-4), fz = clamp((z + HALF) / CELL, 0, GRID_N - 1e-4);
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j;
  const o = j * GRID_V + i;
  const h00 = heights[o], h10 = heights[o + 1], h01 = heights[o + GRID_V], h11 = heights[o + GRID_V + 1];
  return (u + v <= 1)
    ? h00 + (h10 - h00) * u + (h01 - h00) * v
    : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
}

/** Height of whatever is under you: the ground, or the water surface over the river and the lake. */
export function surfaceAt(x, z) { return Math.max(heightAt(x, z), WATER_LEVEL); }
/** Depth of water at x, z in metres (0 on dry land). */
export function waterDepth(x, z) { return Math.max(0, WATER_LEVEL - heightAt(x, z)); }

/** Approximate surface normal; writes into out {x, y, z} and returns it. */
export function normalAt(x, z, out = { x: 0, y: 1, z: 0 }) {
  const e = CELL * 0.5;
  const dx = heightAt(x + e, z) - heightAt(x - e, z), dz = heightAt(x, z + e) - heightAt(x, z - e);
  const nx = -dx, ny = 2 * e, nz = -dz, l = Math.hypot(nx, ny, nz);
  out.x = nx / l; out.y = ny / l; out.z = nz / l;
  return out;
}

/**
 * March a segment p0->p1 ({x, y, z}) against the terrain.
 * Returns the fraction t in [0, 1] of the first point at or below ground (+clearance), or -1.
 */
export function segmentHitsTerrain(p0, p1, clearance = 0, step = 6) {
  const dx = p1.x - p0.x, dy = p1.y - p0.y, dz = p1.z - p0.z;
  const len = Math.hypot(dx, dy, dz), n = Math.max(1, Math.ceil(len / step));
  for (let s = 0; s <= n; s++) {
    const t = s / n;
    if (p0.y + dy * t <= heightAt(p0.x + dx * t, p0.z + dz * t) + clearance) return t;
  }
  return -1;
}

export function inBounds(x, z, margin = 0) { return Math.hypot(x, z) <= LAYOUT.playRadius - margin; }
