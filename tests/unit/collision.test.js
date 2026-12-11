import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  sweptSpheres, sphereVsTarget, sweptSphereTarget, segmentPointDistSq, closestTOnSegment, lerpPoint, distSq,
} from '../../src/combat/collision.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('sweptSpheres: head-on contact time is exact', () => {
  // A moves +x from 0 to 10, B moves -x from 20 to 10, radii 1 + 1: they touch when the gap is 2
  const t = sweptSpheres(V(0, 0, 0), V(10, 0, 0), 1, V(20, 0, 0), V(10, 0, 0), 1);
  near(t, 0.9);
});

test('sweptSpheres: glancing just inside hits, just outside misses', () => {
  const hit = sweptSpheres(V(0, 0, 0), V(20, 0, 0), 1, V(10, 1.99, 0), V(10, 1.99, 0), 1);
  assert.notEqual(hit, null);
  const miss = sweptSpheres(V(0, 0, 0), V(20, 0, 0), 1, V(10, 2.01, 0), V(10, 2.01, 0), 1);
  assert.equal(miss, null);
});

test('sweptSpheres: no tunnelling at boost speed vs diving kamikaze at dt 1/30', () => {
  const dt = 1 / 30;
  const pv = 62, ev = 48;
  // positions straddle each other at the end of the step: a discrete overlap test misses this
  const p0 = V(0, 50, 0), p1 = V(pv * dt, 50, 0);
  // a swarmlet (r 1.0) slightly off-axis, vs the player (r 0.9)
  const q0 = V(1.8, 51.5, 0), q1 = V(1.8 - ev * dt, 51.5, 0);
  assert.ok(p1.distanceTo(q1) > 1.9, 'discrete check at the end would miss');
  assert.ok(p0.distanceTo(q0) > 1.9, 'discrete check at the start would miss');
  const t = sweptSpheres(p0, p1, 0.9, q0, q1, 1.0);
  assert.notEqual(t, null);
  assert.ok(t > 0 && t < 1);
  // contact separation equals the radius sum
  const a = lerpPoint(p0, p1, t, V()), b = lerpPoint(q0, q1, t, V());
  near(a.distanceTo(b), 1.9, 1e-6);
});

test('sweptSpheres: overlapping at the start returns 0', () => {
  assert.equal(sweptSpheres(V(0, 0, 0), V(5, 0, 0), 1, V(0.5, 0, 0), V(9, 0, 0), 1), 0);
});

test('sweptSpheres: parallel motion', () => {
  // same velocity, far apart: never touch
  assert.equal(sweptSpheres(V(0, 0, 0), V(10, 0, 0), 1, V(0, 5, 0), V(10, 5, 0), 1), null);
  // same velocity, overlapping: 0
  assert.equal(sweptSpheres(V(0, 0, 0), V(10, 0, 0), 1, V(0, 1, 0), V(10, 1, 0), 1), 0);
});

test('sweptSpheres: moving apart and too short a step', () => {
  assert.equal(sweptSpheres(V(0, 0, 0), V(-5, 0, 0), 1, V(3, 0, 0), V(8, 0, 0), 1), null);
  assert.equal(sweptSpheres(V(0, 0, 0), V(1, 0, 0), 1, V(10, 0, 0), V(9, 0, 0), 1), null);
  // both stationary and apart
  assert.equal(sweptSpheres(V(0, 0, 0), V(0, 0, 0), 1, V(10, 0, 0), V(10, 0, 0), 1), null);
});

test('sweptSpheres works with plain objects', () => {
  const t = sweptSpheres({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 10 }, 1, { x: 0, y: 0, z: 6 }, { x: 0, y: 0, z: 6 }, 1);
  near(t, 0.4);
});

const tower = { pos: V(100, 10, 0), radius: 5, height: 30 };

test('sphereVsTarget: inside, outside, above, below', () => {
  assert.ok(sphereVsTarget(V(100, 20, 0), 1, tower));
  assert.ok(sphereVsTarget(V(105.5, 20, 0), 1, tower));
  assert.ok(!sphereVsTarget(V(106.5, 20, 0), 1, tower));
  assert.ok(sphereVsTarget(V(100, 40.5, 0), 1, tower));
  assert.ok(!sphereVsTarget(V(100, 41.5, 0), 1, tower));
  assert.ok(!sphereVsTarget(V(100, 8.5, 0), 1, tower));
});

test('sweptSphereTarget: side hit with radial normal', () => {
  const n = V();
  const t = sweptSphereTarget(V(80, 20, 0), V(100, 20, 0), 1, tower, n);
  near(t, (94 - 80) / 20);
  near(n.x, -1); near(n.y, 0); near(n.z, 0);
});

test('sweptSphereTarget: roof hit with up normal, flying over misses', () => {
  const n = V();
  const t = sweptSphereTarget(V(100, 60, 0), V(100, 20, 0), 1, tower, n);
  near(t, (60 - 41) / 40);
  near(n.y, 1);
  assert.equal(sweptSphereTarget(V(80, 42, 0), V(120, 42, 0), 1, tower), null);
});

test('sweptSphereTarget: start inside returns 0, fast pass through a thin mast is caught', () => {
  assert.equal(sweptSphereTarget(V(100, 20, 1), V(130, 20, 1), 1, tower), 0);
  const mast = { pos: V(0, 0, 0), radius: 0.5, height: 60 };
  // 62 m/s at dt 1/30 = 2.07 m per step, straddling the mast
  const t = sweptSphereTarget(V(-1.6, 30, 0), V(0.47 + 1.6, 30, 0), 0.9, mast);
  assert.notEqual(t, null);
  assert.ok(!sphereVsTarget(V(-1.6, 30, 0), 0.9, mast) && !sphereVsTarget(V(2.07, 30, 0), 0.9, mast));
});

test('sweptSphereTarget: moving away from the side misses', () => {
  assert.equal(sweptSphereTarget(V(90, 20, 0), V(70, 20, 0), 1, tower), null);
});

test('segment helpers', () => {
  const a = V(0, 0, 0), b = V(10, 0, 0);
  near(closestTOnSegment(a, b, V(3, 5, 0)), 0.3);
  near(closestTOnSegment(a, b, V(-3, 5, 0)), 0);
  near(segmentPointDistSq(a, b, V(3, 4, 0)), 16);
  near(segmentPointDistSq(a, b, V(13, 4, 0)), 25);
  near(distSq(a, b), 100);
  near(closestTOnSegment(a, a, V(1, 1, 1)), 0);
});
