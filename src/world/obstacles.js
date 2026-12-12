// Solid scenery the player can hit: tree trunks (hard) and canopies (soft), pylons, turbine towers,
// farm and site buildings, masts and lamps, Brindle Bridge (deck, piers, abutments), the footbridge
// and the pass-gate cable. Pure data (works in Node): every obstacle is an upright cylinder
//   { kind, x, z, r, y0, y1, soft, target? }
// Long things (bridge decks, buildings, cables) are runs of overlapping cylinders. Obstacles with a
// `target` stop counting once that target is destroyed (a fallen bridge deck is no longer there).
//
// createObstacles(game, plan) -> {
//   list,
//   query(x, z, range, out) -> out      obstacles whose circle comes within `range` of (x, z)
//   hit(p0, p1, radius) -> { obstacle, point, normal, soft, t } | null
//        earliest contact of a sphere of `radius` moving from p0 to p1 (THREE.Vector3s).
//        The result object is reused between calls: copy what you keep.
// }
import * as THREE from 'three';
import { heightAt, WATER_LEVEL } from './terrain.js';
import { LAYOUT } from './layout.js';

const CELL = 32, OFF = 4096, NROW = 8192;
const key = (ix, iz) => (ix + OFF) * NROW + (iz + OFF);

export function createObstacles(game, plan) {
  const list = [];
  const add = (kind, x, z, r, y0, y1, soft = false, target = null) => {
    if (!(r > 0) || !(y1 > y0) || !Number.isFinite(x + z + y0 + y1)) return null;
    const o = { kind, x, z, r, y0, y1, soft, target, _q: 0 }; list.push(o); return o;
  };
  /** cylinders of radius r spaced along a segment (x0, z0) -> (x1, z1); y may vary along it */
  const run = (kind, x0, z0, x1, z1, r, yA, yB, soft = false, target = null, step = r * 1.2) => {
    const L = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.ceil(L / step));
    for (let k = 0; k <= n; k++) { const t = k / n, [y0, y1] = typeof yA === 'function' ? yA(t) : [yA, yB]; add(kind, x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, r, y0, y1, soft, target); }
  };
  /** a footprint w (local x) by d (local z), rotated by rotY, as a run along its long axis */
  const footprint = (kind, x, z, rotY, w, d, y0, y1, soft = false, target = null) => {
    const c = Math.cos(rotY), s = Math.sin(rotY), long = w >= d, L = Math.max(w, d), S = Math.min(w, d);
    const ux = long ? c : s, uz = long ? -s : c, h = Math.max(0, L / 2 - S / 2);
    run(kind, x - ux * h, z - uz * h, x + ux * h, z + uz * h, S / 2 * 1.04, y0, y1, soft, target, S * 0.45);
  };

  if (plan) {
    // ---- trees: trunk (hard) and canopy (soft); sizes match the instanced models in scenery.js
    for (const t of plan.veg.conifers) { const [x, y, z, s] = t; add('trunk', x, z, 0.5 * s, y - 1, y + 11 * s); add('canopy', x, z, 2.9 * s, y + 2.4 * s, y + 13 * s, true); }
    for (const t of plan.veg.broadleaf) { const [x, y, z, s] = t; add('trunk', x, z, 0.55 * s, y - 1, y + 5.5 * s); add('canopy', x, z, 3.9 * s, y + 3.0 * s, y + 9.6 * s, true); }
    for (const t of plan.veg.willows || []) { const [x, y, z, s] = t; add('trunk', x, z, 0.7 * s, y - 1, y + 5 * s); add('canopy', x, z, 4.6 * s, y + 1.6 * s, y + 9 * s, true); }
    for (const o of plan.veg.outcrops || []) { const [x, y, z, s] = o; if (s > 1.2) add('rock', x, z, s * 1.15, y - s, y + s * (o[7] ? 1.15 : 0.75)); }
    // ---- power, turbines, lamps, parked vehicles
    for (const p of plan.power || []) for (const [x, y, z] of p.towers) add('pylon', x, z, 2.6, y - 1, y + 31);
    for (const t of plan.turbines || []) { add('turbine', t.x, t.z, 2.4, t.y - 2, t.y + 80); add('turbine', t.x, t.z, 5, t.y + 74, t.y + 84); }
    for (const l of plan.lamps || []) add(l.flood ? 'floodMast' : 'lamp', l.x, l.z, l.flood ? 0.6 : 0.3, l.y - 0.5, l.y + l.h + 0.5);
    for (const v of plan.vehicles || []) footprint('vehicle', v.x, v.z, v.rotY, v.type === 'car' ? 4.2 : 6.5, 2.2, v.y - 0.5, v.y + (v.type === 'car' ? 1.8 : 3));
    // ---- decor structures
    for (const d of plan.decor) {
      const y = d.y;
      switch (d.kind) {
        case 'farmhouse': case 'cottage': case 'barn': case 'shed': case 'workshop': case 'gatehouse': case 'hut':
          footprint('building', d.x, d.z, d.rotY, d.w, d.d, y - 1, y + d.h + (d.roofH || 1.2)); break;
        case 'hangar': footprint('building', d.x, d.z, d.rotY + Math.PI / 2, d.len, d.w, y - 1, y + d.h); break;
        case 'boathouse': footprint('building', d.x, d.z, d.rotY, d.w, d.d, WATER_LEVEL - 2, d.floorY + d.h + 2.4); break;
        case 'wall': footprint('wall', d.x, d.z, d.rotY, d.len, 0.8, y - 1, y + d.h + 0.3); break;
        case 'netting': footprint('netting', d.x, d.z, d.rotY, d.w + 1.4, d.d + 1.4, y - 1, y + d.h + 0.6, true); break;
        case 'tent': footprint('tent', d.x, d.z, d.rotY, d.w, d.d, y - 1, y + d.h); break;
        case 'container': footprint('container', d.x, d.z, d.rotY, 12, 2.5, y - 1, y + 2.6 * (1 + (d.tier ?? d.lift ?? 0))); break;
        case 'tank': footprint('tank', d.x, d.z, d.rotY, d.len, d.r * 2, y - 1, y + d.r * 2 + 0.6); break;
        case 'silo': add('silo', d.x, d.z, (d.r || 3) + 0.3, y - 1, y + (d.h || 12) + (d.r || 3)); break;
        case 'pile': add('pile', d.x, d.z, d.r * 0.8, y - 1, y + d.h * 0.8); break;
        case 'lightTower': add('mast', d.x, d.z, 0.8, y - 1, y + d.h + 1); break;
        case 'radioMast': add('mast', d.x, d.z, 0.7, y - 1, y + d.h + 3.2); break;
        case 'beaconMast': add('mast', d.x, d.z, d.lattice ? 1.5 : 0.4, y - 1, y + d.h + 0.5); break;
        case 'conveyor': {
          const c = Math.cos(d.rotY), s = Math.sin(d.rotY), h = d.len / 2;
          run('conveyor', d.x - c * h, d.z + s * h, d.x + c * h, d.z - s * h, 1.4, t => [y - 1, y + d.h0 + (d.h1 - d.h0) * t + 1.5]); break;
        }
        case 'footbridge': {    // deck and both main cables
          const [ax, az] = d.a, [bx, bz] = d.b;
          const ya = d.ya ?? d.deckY, yb = d.yb ?? d.deckY, base = t => ya + (yb - ya) * t;
          run('footbridge', ax, az, bx, bz, d.w / 2 + 0.4, t => { const y0 = base(t) - Math.sin(t * Math.PI) * 0.8; return [y0 - 0.6, y0 + 1.3]; });
          run('cable', ax, az, bx, bz, 0.6, t => { const c = base(t) + 5.4 - Math.sin(t * Math.PI) * 4.6, dk = base(t) - Math.sin(t * Math.PI) * 0.8; return [Math.min(c, dk + 1.3) - 0.3, c + 0.5]; }, false, null, 1.5);
          for (const [x, z, yy] of [[d.a[0], d.a[1], ya], [d.b[0], d.b[1], yb]]) add('mast', x, z, 1.2, heightAt(x, z) - 1, yy + 6);
          for (const t of [1 / 3, 2 / 3]) { const px = ax + (bx - ax) * t, pz = az + (bz - az) * t; run('footbridgePier', px - (bz - az) / Math.hypot(bx - ax, bz - az) * (d.w / 2 + 0.6), pz + (bx - ax) / Math.hypot(bx - ax, bz - az) * (d.w / 2 + 0.6), px + (bz - az) / Math.hypot(bx - ax, bz - az) * (d.w / 2 + 0.6), pz - (bx - ax) / Math.hypot(bx - ax, bz - az) * (d.w / 2 + 0.6), 0.9, Math.min(heightAt(px, pz), -14) - 1, base(t) - Math.sin(t * Math.PI) * 0.8 - 0.4, false, null, 1); }
          break;
        }
        case 'gateSpan': {      // the pass-gate cable with its hanging lamps and pennants
          const [ax, az] = d.a, [bx, bz] = d.b;
          run('cable', ax, az, bx, bz, 0.7, t => { const c = d.ya + (d.yb - d.ya) * t - Math.sin(t * Math.PI) * d.sag; return [c - 2.2, c + 0.4]; }, false, null, 1.2);
          break;
        }
        // ---- coast map: harbour structures
        case 'crane': {         // four legs, the portal beam, the boom out over the water and the A-frame
          const c = Math.cos(d.rotY), s = Math.sin(d.rotY), W = (lx, lz) => [d.x + lx * c + lz * s, d.z - lx * s + lz * c], hr = d.rail / 2;
          for (const lx of [-hr, hr]) for (const lz of [-5, 5]) { const [x, z] = W(lx, lz); add('crane', x, z, 1.1, y - 1, y + d.h); }
          const [x0, z0] = W(-hr - d.back, 0), [x1, z1] = W(hr + d.boom, 0);
          run('crane', x0, z0, x1, z1, 2.2, y + d.h - 1.6, y + d.h + 2.2, false, null, 2.4);
          const [ax, az] = W(0, 0); add('crane', ax, az, 2.4, y + d.h, y + d.h + 11);
          for (const lz of [-5, 5]) { const [p, q] = W(-hr, lz), [r, t] = W(hr, lz); run('crane', p, q, r, t, 1.4, y + d.h - 3, y + d.h + 1, false, null, 2); }
          break;
        }
        case 'freighter': footprint('ship', d.x, d.z, d.rotY, d.len, d.beam, y - d.draft, y + d.free + 1); { const c = Math.cos(d.rotY), s = Math.sin(d.rotY), lx = -d.len * 0.36; footprint('ship', d.x + lx * c, d.z - lx * s, d.rotY, 14, d.beam * 0.8, y, y + d.free + 15); add('mast', d.x + (-d.len * 0.4) * c, d.z - (-d.len * 0.4) * s, 1.6, y, y + d.free + 22); } break;
        case 'trawler': footprint('boat', d.x, d.z, d.rotY, d.len, d.len * 0.34, y - 1.5, y + 3.2); add('mast', d.x, d.z, 0.6, y, y + d.len * 0.62); break;
        case 'quayWall': { const [ax, az] = d.a, [bx, bz] = d.b; run('wall', ax, az, bx, bz, 1.0, d.bottom - 1, d.top + 0.9, false, null, 1.2); break; }
        case 'ruin': add('ruin', d.x, d.z, d.r + (d.intact ? 0.9 : 0.4), y - 1, y + d.h * (d.intact ? 1.3 : 0.85)); break;
        case 'pierLight': add('mast', d.x, d.z, d.r + 0.3, y - 1, y + d.h + 4.4); break;
        case 'buoy': add('buoy', d.x, d.z, 1.4, y - 1.5, y + 3.6); break;
        case 'seaArch': {       // the rock bridge over the gap; the passage under it stays open
          // the same segments scenery.js draws, filled with small cylinders kept inside each segment, so the
          // collision ends where the drawn rock ends and the passage (segments with bot > 0) stays open below
          const [ax, az] = d.a, [bx, bz] = d.b, L = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / L, uz = (bz - az) / L, mx = (ax + bx) / 2, mz = (az + bz) / 2, r = 1.6;
          for (const sg of d.segs) for (let u = sg.u0 + r; u <= sg.u1 - r + 0.01; u += Math.max(0.5, (sg.u1 - sg.u0 - 2 * r) / 2)) for (let v = -d.w / 2 + r; v <= d.w / 2 - r + 0.01; v += (d.w - 2 * r) / 4) {
            add('rock', mx + ux * u + uz * v, mz + uz * u - ux * v, r, sg.bot, sg.top + 2);
          }
          break;
        }
        default: break;
      }
    }
    // ---- the weir sill and its wing walls
    const w = plan.water?.weir;
    if (w) {
      run('weir', w.x - w.dz * w.half, w.z + w.dx * w.half, w.x + w.dz * w.half, w.z - w.dx * w.half, 1.6, WATER_LEVEL - 4, (w.crestY ?? WATER_LEVEL + 2.2) + 1.45);
      for (const sd of [-1, 1]) { const x = w.x + sd * w.dz * (w.half - 7), z = w.z - sd * w.dx * (w.half - 7); add('weir', x, z, 4, WATER_LEVEL - 4, Math.max(heightAt(x, z), heightAt(x + w.dx * 10, z + w.dz * 10)) + 1.8); }
    }
  }

  // ---- Brindle Bridge: deck (per span, gone when the span is destroyed), lamp posts, piers, abutments
  {
    const B = LAYOUT.bridge, ax = B.axis[0], az = B.axis[1], nx = -az, nz = ax, W = B.width, top = B.deckY, under = top - 2.4;
    const at = (a, c) => [B.x + ax * a + nx * c, B.z + az * a + nz * c];
    const spans = (game?.world?.allTargets || game?.world?.targets || []).filter(t => t.kind === 'bridge');
    for (let k = -1; k <= 1; k++) {
      const t = spans.find(s => s.dims?.span === k) || null, a0 = k * 44 - 22, a1 = k * 44 + 22;
      // two rows across the deck so the run stays a thin slab, not a fat tube
      const e0 = k === -1 ? a0 + 3.5 : a0, e1 = k === 1 ? a1 - 3.5 : a1;   // the round slab ends stop short of the ramps
      for (const c of [-W / 4 - 0.6, W / 4 + 0.6]) { const [x0, z0] = at(e0, c), [x1, z1] = at(e1, c); run('bridgeDeck', x0, z0, x1, z1, W / 4 + 1.0, under, top + 0.15, false, t, 2.6); }
      // parapets along both edges (the roadway between them is open to traffic and low flying)
      for (const c of [-(W / 2 - 0.2), W / 2 - 0.2]) { const [x0, z0] = at(a0, c), [x1, z1] = at(a1, c); run('bridgeDeck', x0, z0, x1, z1, 0.4, top, top + 1.2, false, t, 0.8); }
      for (const sd of [-1, 1]) { const [x, z] = at(k * 44, sd * (W / 2 + 0.6)); add('lamp', x, z, 0.25, top, top + 7.6, false, t); }
    }
    for (const a of [-22, 22]) {       // piers: a run across the river, bed to bearing
      const [x0, z0] = at(a, -(W / 2 - 0.75)), [x1, z1] = at(a, W / 2 - 0.75), [mx, mz] = at(a, 0);
      run('bridgePier', x0, z0, x1, z1, 1.6, Math.min(heightAt(mx, mz), WATER_LEVEL - 3) - 1, under, false, null, 1.6);
    }
    for (const e of [-1, 1]) { const [x0, z0] = at(e * (B.length / 2 + 1.6), -(W / 2 + 1.5)), [x1, z1] = at(e * (B.length / 2 + 1.6), W / 2 + 1.5); run('abutment', x0, z0, x1, z1, 2.2, WATER_LEVEL - 3, top - 0.9, false, null, 2.2); }
  }

  // ---------- spatial hash ----------
  const cells = new Map();
  for (const o of list) {
    const ix0 = Math.floor((o.x - o.r) / CELL), ix1 = Math.floor((o.x + o.r) / CELL), iz0 = Math.floor((o.z - o.r) / CELL), iz1 = Math.floor((o.z + o.r) / CELL);
    for (let ix = ix0; ix <= ix1; ix++) for (let iz = iz0; iz <= iz1; iz++) { const k = key(ix, iz); let c = cells.get(k); if (!c) cells.set(k, c = []); c.push(o); }
  }
  let stamp = 0;
  const live = o => !o.target || o.target.alive !== false;

  function query(x, z, range, out = []) {
    out.length = 0; stamp++;
    const ix0 = Math.floor((x - range) / CELL), ix1 = Math.floor((x + range) / CELL), iz0 = Math.floor((z - range) / CELL), iz1 = Math.floor((z + range) / CELL);
    for (let ix = ix0; ix <= ix1; ix++) for (let iz = iz0; iz <= iz1; iz++) {
      const c = cells.get(key(ix, iz)); if (!c) continue;
      for (let i = 0; i < c.length; i++) {
        const o = c[i]; if (o._q === stamp) continue; o._q = stamp;
        if (!live(o)) continue;
        const dx = o.x - x, dz = o.z - z, R = range + o.r;
        if (dx * dx + dz * dz <= R * R) out.push(o);
      }
    }
    return out;
  }

  const res = { obstacle: null, point: new THREE.Vector3(), normal: new THREE.Vector3(), soft: false, t: 0 };
  const near = [];
  /** Earliest contact of a sphere (radius) swept from p0 to p1 against the cylinders. */
  function hit(p0, p1, radius = 0.5) {
    const dx = p1.x - p0.x, dy = p1.y - p0.y, dz = p1.z - p0.z, mx = (p0.x + p1.x) / 2, mz = (p0.z + p1.z) / 2;
    const half = Math.hypot(dx, dz) / 2;
    query(mx, mz, half + radius, near);
    let best = 2, bo = null, bAxis = 0;
    for (let i = 0; i < near.length; i++) {
      const o = near[i], R = o.r + radius, ox = p0.x - o.x, oz = p0.z - o.z;
      // horizontal: |o + d t| <= R
      const a = dx * dx + dz * dz, b = 2 * (ox * dx + oz * dz), c = ox * ox + oz * oz - R * R;
      let tin, tout;
      if (a < 1e-12) { if (c > 0) continue; tin = 0; tout = 1; }
      else { const disc = b * b - 4 * a * c; if (disc < 0) continue; const sq = Math.sqrt(disc); tin = (-b - sq) / (2 * a); tout = (-b + sq) / (2 * a); }
      if (tout < 0 || tin > 1) continue;
      let axis = 0;                         // 0 = entered through the side, 1 = top, -1 = bottom
      const lo = o.y0 - radius, hi = o.y1 + radius;
      let yin = 0, yout = 1;
      if (Math.abs(dy) < 1e-9) { if (p0.y < lo || p0.y > hi) continue; }
      else { const ta = (lo - p0.y) / dy, tb = (hi - p0.y) / dy; yin = Math.min(ta, tb); yout = Math.max(ta, tb); }
      const t0 = Math.max(tin, yin, 0), t1 = Math.min(tout, yout, 1);
      if (t0 > t1) continue;
      if (yin > tin && yin >= 0) axis = dy < 0 ? 1 : -1;
      if (t0 < best || (t0 === best && bo && bo.soft && !o.soft)) { best = t0; bo = o; bAxis = axis; }
    }
    if (!bo) return null;
    const t = Math.max(0, best - 1e-3);
    res.obstacle = bo; res.soft = bo.soft; res.t = best;
    res.point.set(p0.x + dx * t, p0.y + dy * t, p0.z + dz * t);
    if (bAxis) res.normal.set(0, bAxis, 0);
    else {
      let nx = res.point.x - bo.x, nz = res.point.z - bo.z, l = Math.hypot(nx, nz);
      if (l < 1e-6) { nx = -dx; nz = -dz; l = Math.hypot(nx, nz) || 1; }
      res.normal.set(nx / l, 0, nz / l);
      if (best <= 0) {                   // started inside: push out to the surface
        const R = bo.r + radius + 0.02; res.point.x = bo.x + res.normal.x * R; res.point.z = bo.z + res.normal.z * R;
      }
    }
    return res;
  }

  const counts = {}; for (const o of list) counts[o.kind] = (counts[o.kind] || 0) + 1;
  return { list, query, hit, counts };
}
