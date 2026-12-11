// Routes and paths for missions: convoy road, gorge run, river trench run, plus helpers to follow them.
// Prefers world.routes (built by the world module) and falls back to routes derived from the terrain
// data (RIVER, GORGE, LAYOUT.bridge) so missions work before / without the world agent's routes.
import * as THREE from 'three';
import { LAYOUT } from '../world/layout.js';
import { heightAt, RIVER, GORGE, WATER_LEVEL, gorgeFloorAt } from '../world/terrain.js';

const B = LAYOUT.bridge;

/** Height a ground vehicle drives at: the bridge deck over the trench, otherwise the ground. */
export function roadY(x, z) {
  const dx = x - B.x, dz = z - B.z;
  const along = dx * B.axis[0] + dz * B.axis[1], across = -dx * B.axis[1] + dz * B.axis[0];
  const h = heightAt(x, z);
  if (Math.abs(along) <= B.length / 2 + 4 && Math.abs(across) <= B.width) return Math.max(h, B.deckY);
  return Math.max(h, WATER_LEVEL);
}

/** True when (x, y, z) is under the bridge deck, over the water (a skill moment). */
export function underBridge(p) {
  const dx = p.x - B.x, dz = p.z - B.z;
  const along = dx * B.axis[0] + dz * B.axis[1], across = -dx * B.axis[1] + dz * B.axis[0];
  return Math.abs(along) < 32 && Math.abs(across) < B.width / 2 + 1.5 && p.y < B.deckY - 0.4 && p.y > WATER_LEVEL;
}

const v = (x, y, z) => new THREE.Vector3(x, y, z);
function resample(ctrl, yFn, step = 25) {
  const out = [];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const [ax, az] = ctrl[i], [bx, bz] = ctrl[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
    for (let k = 0; k < n; k++) { const x = ax + (bx - ax) * k / n, z = az + (bz - az) * k / n; out.push(v(x, yFn(x, z, out.length), z)); }
  }
  const [lx, lz] = ctrl[ctrl.length - 1];
  out.push(v(lx, yFn(lx, lz, out.length), lz));
  return out;
}

const bridgeW = [B.x - B.axis[0] * (B.length / 2 + 6), B.z - B.axis[1] * (B.length / 2 + 6)];
const bridgeE = [B.x + B.axis[0] * (B.length / 2 + 6), B.z + B.axis[1] * (B.length / 2 + 6)];
/** West road entry, past the farm strip, over Brindle Bridge, to the plant's south gate. */
export const CONVOY_CTRL = [[-1080, -95], [-880, -112], [-690, -118], [-500, -92], [-320, -55], [-170, -40], bridgeW, bridgeE, [120, -66], [157, -81]];

function fallbackConvoy() { return resample(CONVOY_CTRL, roadY, 12); }
/** Up the gorge floor from the valley mouth to the pass (flight altitude above the floor). */
function fallbackGorge(alt = 14) {
  const out = [];
  for (let i = 0; i < GORGE.length; i += 3) { const [x, z, s] = GORGE[i]; if (Math.hypot(x, z) > LAYOUT.playRadius + 60) break; out.push(v(x, Math.max(heightAt(x, z), gorgeFloorAt(s)) + alt, z)); }
  return out;
}
/** Down the river trench from Lake Marrow north, under the bridge, to the north rim (low over the water). */
function fallbackRiver(alt = 4.5) {
  const out = [];
  for (let i = RIVER.length - 1; i >= 0; i -= 3) { const [x, z] = RIVER[i]; if (Math.hypot(x, z) > LAYOUT.playRadius - 20) { if (out.length) break; continue; } out.push(v(x, WATER_LEVEL + alt, z)); }
  return out;
}

function valid(r) { return Array.isArray(r) && r.length >= 2 && r[0] && typeof r[0].x === 'number'; }

/** Named route as Vector3[] (copies; safe to keep). name: convoy | gorge | river */
export function getRoute(world, name) {
  const w = world?.routes?.[name];
  if (valid(w)) return w.map(p => v(p.x, p.y, p.z));
  if (name === 'convoy') return fallbackConvoy();
  if (name === 'gorge') return fallbackGorge();
  if (name === 'river') return fallbackRiver();
  return null;
}

const ALIAS = { farms: 'farm', farm: 'farms' };
/** Landmark position (Vector3 copy) with fallbacks. */
export function landmark(world, name) {
  const l = world?.landmarks?.[name] || world?.landmarks?.[ALIAS[name]];
  const p = l?.pos || (l && typeof l.x === 'number' ? l : null);
  if (p) return v(p.x, p.y ?? heightAt(p.x, p.z), p.z);
  const S = LAYOUT.sites;
  switch (name) {
    case 'bridge': return v(B.x, B.deckY, B.z);
    case 'gorgeMouth': return v(GORGE[0][0], heightAt(GORGE[0][0], GORGE[0][1]), GORGE[0][1]);
    case 'gorgeExit': { const g = GORGE.find(p => Math.hypot(p[0], p[1]) > LAYOUT.playRadius - 40) || GORGE[GORGE.length - 1]; return v(g[0], heightAt(g[0], g[1]), g[1]); }
    case 'plantGate': return v(157, heightAt(157, -81), -81);
    case 'lake': return v(215, WATER_LEVEL, 795);
    case 'village': return v(S.village.x, heightAt(S.village.x, S.village.z), S.village.z);
    case 'plant': return v(S.plant.x, heightAt(S.plant.x, S.plant.z), S.plant.z);
    case 'relay': return v(S.relay.x, heightAt(S.relay.x, S.relay.z), S.relay.z);
    case 'farm': case 'farms': return S.farms ? v(S.farms.x, heightAt(S.farms.x, S.farms.z), S.farms.z) : null;
    default: return null;
  }
}

/** Polyline with arc length; sample(s, out) writes the point at distance s. */
export function makePath(points) {
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + points[i].distanceTo(points[i - 1]));
  const length = cum[cum.length - 1];
  let hint = 0;
  function seg(s) {
    if (s <= 0) return 0;
    if (s >= length) return points.length - 2;
    if (hint >= points.length - 1 || cum[hint] > s) hint = 0;
    while (hint < points.length - 2 && cum[hint + 1] < s) hint++;
    return hint;
  }
  return {
    points, cum, length,
    sample(s, out) {
      const i = seg(s), a = points[i], b = points[i + 1], L = cum[i + 1] - cum[i] || 1;
      const u = Math.min(1, Math.max(0, (s - cum[i]) / L));
      return out.set(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u, a.z + (b.z - a.z) * u);
    },
    heading(s) { const i = seg(s), a = points[i], b = points[i + 1]; return Math.atan2(b.x - a.x, b.z - a.z); },
    /** Distance along the path of the point nearest to p (searched near the previous answer when given). */
    project(p, from = 0) {
      let best = Infinity, bs = from;
      for (let i = 0; i < points.length - 1; i++) {
        const a = points[i], b = points[i + 1], ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez || 1;
        const u = Math.min(1, Math.max(0, ((p.x - a.x) * ex + (p.z - a.z) * ez) / l2));
        const dx = p.x - a.x - ex * u, dz = p.z - a.z - ez * u, d = dx * dx + dz * dz;
        if (d < best) { best = d; bs = cum[i] + (cum[i + 1] - cum[i]) * u; }
      }
      return bs;
    },
  };
}

// ------------------------------------------------------------------ obstacle clearance
const _p0 = new THREE.Vector3(), _p1 = new THREE.Vector3();
/** Height a route point is flown / driven at for an obstacle check. spec.alt: 'given' (point y), 'surface' (+height over ground or water), 'road' (+height over the road). */
function routeY(world, p, spec) {
  if (spec.alt === 'surface') return Math.max(heightAt(p.x, p.z), WATER_LEVEL) + (spec.height ?? 7.5);
  if (spec.alt === 'road') return (world?.plan?.roadY || roadY)(p.x, p.z) + (spec.height ?? 2);
  return p.y;
}
/** Hard obstacles a route runs into: [{ kind, x, z, i }] (soft canopies and spec.skip kinds ignored). */
export function routeHits(world, pts, spec = {}) {
  const ob = world?.obstacles, out = [];
  if (!ob?.hit || !pts || pts.length < 2) return out;
  const r = spec.radius ?? 2, skip = spec.skip || [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 4));
    for (let k = 0; k < n; k++) {
      _p0.copy(a).lerp(b, k / n); _p1.copy(a).lerp(b, (k + 1) / n);
      _p0.y = routeY(world, _p0, spec); _p1.y = routeY(world, _p1, spec);
      const h = ob.hit(_p0, _p1, r);
      if (h && !h.soft && !skip.includes(h.obstacle.kind)) { out.push({ kind: h.obstacle.kind, x: h.obstacle.x, z: h.obstacle.z, r: h.obstacle.r, i }); break; }
    }
  }
  return out;
}
/**
 * Copy of a route nudged sideways around hard obstacles (trees, masts, buildings, lamps, parked vehicles),
 * for routes handed to enemies or actors, which do not avoid world.obstacles themselves. Points are
 * resampled to ~10 m so a nudge stays local; no point moves more than spec.maxShift metres.
 */
export function clearRoute(world, pts, spec = {}) {
  if (!world?.obstacles?.hit || !pts || pts.length < 2) return pts;
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], n = Math.max(1, Math.ceil(a.distanceTo(b) / 10));
    for (let k = 0; k < n; k++) out.push(a.clone().lerp(b, k / n));
  }
  out.push(pts[pts.length - 1].clone());
  const home = out.map(p => p.clone()), r = spec.radius ?? 2, maxShift = spec.maxShift ?? 30;
  for (let it = 0; it < 30; it++) {
    const hits = routeHits(world, out, spec);
    if (!hits.length) break;
    for (const h of hits) {
      // push the hit segment sideways: away from the obstacle, perpendicular to the segment
      const a = out[h.i - 1], b = out[h.i];
      const ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez || 1;
      const u = Math.min(1, Math.max(0, ((h.x - a.x) * ex + (h.z - a.z) * ez) / l2));
      let dx = a.x + ex * u - h.x, dz = a.z + ez * u - h.z, d = Math.hypot(dx, dz);
      if (d < 0.05) { dx = -ez; dz = ex; d = Math.hypot(dx, dz) || 1; }
      const need = h.r + r + 1.5 + it * 0.4 - d;
      if (need <= 0) continue;
      for (const j of [h.i - 1, h.i]) {
        const p = out[j];
        if (j === 0 || j === out.length - 1) continue;
        p.x += dx / d * need; p.z += dz / d * need;
        const sx = p.x - home[j].x, sz = p.z - home[j].z, sh = Math.hypot(sx, sz);
        if (sh > maxShift) { p.x = home[j].x + sx / sh * maxShift; p.z = home[j].z + sz / sh * maxShift; }
      }
    }
  }
  return out;
}

const _g0 = new THREE.Vector3(), _g1 = new THREE.Vector3();
/**
 * What a pilot hits flying straight through a gate: the line `reach` m either side of the ring centre along
 * its axis (yaw: heading of the normal, x = sin, z = cos) tested against hard world obstacles and the
 * world.targets cylinders (pos at the base, radius, height). Returns a list of { kind, name? } (empty = clear).
 */
export function gateLineHits(world, pos, yaw, reach = 60, radius = 1.5) {
  const out = [], dx = Math.sin(yaw), dz = Math.cos(yaw);
  _g0.set(pos.x - dx * reach, pos.y, pos.z - dz * reach); _g1.set(pos.x + dx * reach, pos.y, pos.z + dz * reach);
  const ob = world?.obstacles;
  if (ob?.hit) {
    const n = Math.ceil(reach * 2 / 4);
    for (let k = 0; k < n; k++) {
      const a = _g0.clone().lerp(_g1, k / n), b = _g0.clone().lerp(_g1, (k + 1) / n);
      const h = ob.hit(a, b, radius);
      if (h && !h.soft) { out.push({ kind: h.obstacle.kind, x: h.obstacle.x, z: h.obstacle.z }); break; }
    }
  }
  for (const t of world?.targets || []) {
    if (!t.pos || !(t.radius > 0)) continue;
    const base = t.pos.y ?? 0, top = base + (t.height || 10);
    if (pos.y < base - radius || pos.y > top + radius) continue;
    // closest approach of the XZ segment to the cylinder axis
    const ex = _g1.x - _g0.x, ez = _g1.z - _g0.z, L2 = ex * ex + ez * ez;
    const u = Math.max(0, Math.min(1, ((t.pos.x - _g0.x) * ex + (t.pos.z - _g0.z) * ez) / L2));
    const d = Math.hypot(_g0.x + ex * u - t.pos.x, _g0.z + ez * u - t.pos.z);
    if (d < t.radius + radius) out.push({ kind: t.kind || 'target', name: t.name });
  }
  for (let k = 0; k <= 12; k++) {
    const x = _g0.x + (_g1.x - _g0.x) * k / 12, z = _g0.z + (_g1.z - _g0.z) * k / 12;
    if (heightAt(x, z) > pos.y - radius) { out.push({ kind: 'terrain', x, z }); break; }
  }
  return out;
}
