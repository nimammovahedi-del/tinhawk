// Terrain height field. Pure (no three.js) so it can be used by AI, physics and node tests.
// The rendered mesh (terrainMesh.js) uses exactly this grid and triangulation, so heightAt()
// matches what the player sees.
import { fbm, smoothstep, clamp } from '../core/math.js';
import { LAYOUT } from './layout.js';

const HALF = LAYOUT.worldHalf, CELL = LAYOUT.cell;
export const GRID_N = Math.round((HALF * 2) / CELL);       // cells per side
export const GRID_V = GRID_N + 1;                          // vertices per side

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
