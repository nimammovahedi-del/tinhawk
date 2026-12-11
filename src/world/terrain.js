// Terrain height field of the active map (maps/<id>.js terrain.rawHeight). Pure (no three.js) so it can be used by AI, physics and node tests.
// The rendered mesh (terrainMesh.js) uses exactly this grid and triangulation, so heightAt()
// matches what the player sees.
import { clamp } from '../core/math.js';
import { LAYOUT, MAP } from './layout.js';
import { polyDist } from './maps/curve.js';

const HALF = LAYOUT.worldHalf, CELL = LAYOUT.cell;
export const GRID_N = Math.round((HALF * 2) / CELL);       // cells per side
export const GRID_V = GRID_N + 1;                          // vertices per side

// ---------------------------------------------------------------- designed features (from the active map)
const T = MAP.terrain;
/** Water surface height (the valley's river trench and lake; the coast map's sea). */
export const WATER_LEVEL = T.waterLevel;
/** River centreline: [x, z, distanceAlong]. */
export const RIVER = T.river;
export const RIVER_HALF = T.riverHalf;                       // half-width of the water at the centre of a reach
export const LAKE = T.lake;                                  // { x, z, rx, rz }: a rough ellipse
/** The gorge floor centreline, mouth first. */
export const GORGE = T.gorge;
export const GORGE_HALF = T.gorgeHalf;                       // half-width of the flat floor
/** Flat hilltop for a forward launch site. */
export const POST = T.post;

const _r = { d: 0, s: 0 };
/** Half-width of the water at distance s along the river. */
export const riverHalfAt = T.riverHalfAt;
/** Distance to the river centreline (m). Optional res = { d, s }. */
export function riverDist(x, z, res = _r) { return polyDist(RIVER, x, z, res).d; }
/** Distance to the gorge floor centreline (m). Optional res = { d, s }. */
export function gorgeDist(x, z, res = _r) { return polyDist(GORGE, x, z, res).d; }
/** < 1 inside the lake outline, 1 on the shore, > 1 outside. */
export const lakeField = T.lakeField;
/** Gorge floor height at distance s along it. */
export const gorgeFloorAt = T.gorgeFloorAt;
const rawHeight = T.rawHeight;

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
