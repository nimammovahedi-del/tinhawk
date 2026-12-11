import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createObstacles } from '../../src/world/obstacles.js';
import { createPlan } from '../../src/world/plan.js';
import { createTargets, createExtraTargets, createPads } from '../../src/world/targets.js';
import { LAYOUT } from '../../src/world/layout.js';
import { WATER_LEVEL } from '../../src/world/terrain.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const extra = createExtraTargets();
const all = [...createTargets(), ...extra];
const plan = createPlan(all, createPads());
const game = { world: { allTargets: all, targets: all } };
const ob = createObstacles(game, plan);

test('obstacles: trees and the bridge hit from the side, from above and not when missing', () => {
  const local = createObstacles({ world: {} }, { veg: { conifers: [], broadleaf: [] }, decor: [] });
  assert.ok(local.list.length > 0, 'bridge obstacles always present');
  // side hit on a real tree from the plan
  const t = plan.veg.broadleaf[0], [x, y, z, s] = t;
  const h = ob.hit(V(x - 20, y + 2, z), V(x + 20, y + 2, z), 0.5);
  assert.ok(h, 'hits the trunk');
  assert.ok(h.point.x < x, 'contact before the centre');
  assert.ok(h.normal.x < -0.5, 'normal faces back');
  // the canopy is soft and is met first a little higher up
  const c = ob.hit(V(x - 20, y + 6 * s, z), V(x + 20, y + 6 * s, z), 0.5);
  assert.ok(c && c.obstacle.kind === 'canopy' && c.soft);
  // passing well above misses
  assert.equal(ob.hit(V(x - 20, y + 40, z), V(x + 20, y + 40, z), 0.5), null);
});

test('obstacles: query returns nearby obstacles without duplicates', () => {
  const t = plan.veg.conifers[0];
  const out = ob.query(t[0], t[2], 10, []);
  assert.ok(out.length >= 2);
  assert.equal(new Set(out).size, out.length);
  const far = ob.query(5000, 5000, 10, []);
  assert.equal(far.length, 0);
});

test('obstacles: clear air under Brindle Bridge between the piers, deck is solid', () => {
  const B = LAYOUT.bridge, ax = B.axis[0], az = B.axis[1], nx = -az, nz = ax;
  // fly across the bridge axis under the centre span, 6 m above the water
  const y = WATER_LEVEL + 6, p0 = V(B.x - nx * 60, y, B.z - nz * 60), p1 = V(B.x + nx * 60, y, B.z + nz * 60);
  assert.equal(ob.hit(p0, p1, 0.9), null, 'under the centre span is clear');
  // same line at deck height hits the deck
  const d = ob.hit(V(B.x - nx * 40, B.deckY - 0.5, B.z - nz * 40), V(B.x + nx * 40, B.deckY - 0.5, B.z + nz * 40), 0.9);
  assert.ok(d && d.obstacle.kind === 'bridgeDeck');
  // piers are hard
  const px = B.x + ax * 22, pz = B.z + az * 22;
  const p = ob.hit(V(px - ax * 30, y, pz - az * 30), V(px + ax * 30, y, pz + az * 30), 0.9);
  assert.ok(p && p.obstacle.kind === 'bridgePier' && !p.soft);
  // a destroyed span no longer blocks
  const span = extra.find(t => t.kind === 'bridge' && t.dims.span === 0);
  span.alive = false;
  assert.equal(ob.hit(V(B.x - nx * 40, B.deckY - 0.5, B.z - nz * 40), V(B.x + nx * 40, B.deckY - 0.5, B.z + nz * 40), 0.9)?.obstacle.kind === 'bridgeDeck', false);
  span.alive = true;
});

test('obstacles: coverage of the documented kinds', () => {
  for (const k of ['trunk', 'canopy', 'pylon', 'turbine', 'building', 'silo', 'lamp', 'floodMast', 'bridgeDeck', 'bridgePier', 'footbridge', 'cable', 'mast'])
    assert.ok(ob.counts[k] > 0, `has ${k}`);
  for (const o of ob.list) assert.ok(o.y1 > o.y0 && o.r > 0 && Number.isFinite(o.x) && Number.isFinite(o.z));
});

test('obstacles: launch rails are clear for 80 m', () => {
  for (const p of createPads()) {
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw), y = p.pos.y + 3;
    const h = ob.hit(V(p.pos.x + fx * 8, y + 2, p.pos.z + fz * 8), V(p.pos.x + fx * 80, y + 12, p.pos.z + fz * 80), 0.9);
    assert.equal(h, null, `pad ${p.id} rail blocked by ${h?.obstacle.kind}`);
  }
});

test('obstacles: Kestrel Gap centreline is clear 8 to 20 m above the floor, through the pass gate', async () => {
  const { GORGE, heightAt } = await import('../../src/world/terrain.js');
  const { lineAt } = await import('../../src/world/plan.js');
  const end = Math.min(980, GORGE[GORGE.length - 1][2]);
  assert.ok(plan.passGate.s > 600 && plan.passGate.s < end);
  for (const up of [8, 14, 20]) for (let s = 20; s < end; s += 10) {
    const [x0, z0] = lineAt(GORGE, s), [x1, z1] = lineAt(GORGE, s + 10);
    const h = ob.hit(V(x0, heightAt(x0, z0) + up, z0), V(x1, heightAt(x1, z1) + up, z1), 0.9);
    assert.equal(h, null, `gorge s=${s} at +${up} m blocked by ${h?.obstacle.kind}`);
  }
  // no trees on the gorge floor
  const trees = [...plan.veg.conifers, ...plan.veg.broadleaf, ...plan.veg.willows];
  for (let s = 0; s < end; s += 25) {
    const [x, z] = lineAt(GORGE, s);
    assert.ok(!trees.some(t => Math.hypot(t[0] - x, t[2] - z) < 20), `tree on the gorge floor near s=${s}`);
  }
});

test('obstacles: every published route is free of hard obstacles at its flying or driving height', async () => {
  const { publishRoutes } = await import('../../src/world/actors.js');
  const w = {}; publishRoutes(w, plan);
  const driving = new Set(['convoy', 'east', 'post', 'gorgeTrack', 'lakeside']);
  const bad = [];
  for (const [name, pts] of Object.entries(w.routes)) {
    const up = driving.has(name) ? 1.6 : 0, r = driving.has(name) ? 1.3 : 0.9;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], n = Math.max(1, Math.ceil(a.distanceTo(b) / 4));
      for (let k = 0; k < n; k++) {
        const p0 = a.clone().lerp(b, k / n), p1 = a.clone().lerp(b, (k + 1) / n); p0.y += up; p1.y += up;
        const h = ob.hit(p0, p1, r);
        if (h && !h.soft) bad.push(`${name} #${i} ${h.obstacle.kind} at (${h.point.x.toFixed(0)}, ${h.point.z.toFixed(0)})`);
      }
    }
  }
  assert.deepEqual([...new Set(bad)], []);
});

test('obstacles: parked vehicles and lamps stay 3 m off every route road centreline', async () => {
  const { publishRoutes } = await import('../../src/world/actors.js');
  const w = {}; publishRoutes(w, plan);
  const segs = [];
  for (const name of ['convoy', 'east', 'post', 'gorgeTrack', 'lakeside']) { const p = w.routes[name] || []; for (let i = 1; i < p.length; i++) segs.push([p[i - 1], p[i]]); }
  const dist = (x, z) => { let best = 1e9; for (const [a, b] of segs) { const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2)); best = Math.min(best, Math.hypot(a.x + dx * t - x, a.z + dz * t - z)); } return best; };
  const bad = [...plan.vehicles.map(v => ['vehicle', v]), ...plan.lamps.map(l => ['lamp', l])].filter(([, o]) => dist(o.x, o.z) < 3).map(([k, o]) => `${k} (${o.x.toFixed(0)}, ${o.z.toFixed(0)})`);
  assert.deepEqual(bad, []);
});
