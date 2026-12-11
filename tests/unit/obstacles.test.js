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
