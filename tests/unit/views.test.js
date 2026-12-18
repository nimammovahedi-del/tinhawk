import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { VIEWS, VIEW_IDS, nextView, viewName, chaseOffset, lineOfSight, pickCineSpot, createViews } from '../../src/player/views.js';
import { createInputCore, keysOf, PAD } from '../../src/core/input.js';

const dt = 1 / 60;

test('views: five views, cycling wraps both ways, unknown ids start from FPV', () => {
  assert.deepEqual(VIEW_IDS, ['fpv', 'chase', 'far', 'cine', 'top']);
  assert.equal(VIEWS.length, 5);
  let v = 'fpv';
  for (let i = 0; i < VIEW_IDS.length; i++) v = nextView(v);
  assert.equal(v, 'fpv');
  assert.equal(nextView('fpv', -1), 'top');
  assert.equal(nextView('bogus'), 'chase');
  assert.equal(viewName('cine'), 'CINEMATIC');
});

test('chase offset sits behind and above the heading', () => {
  const o = chaseOffset(0, 0, 2, 0.6);            // heading -Z
  assert.ok(o.z > 1.9 && Math.abs(o.x) < 1e-9 && Math.abs(o.y - 0.6) < 1e-9);
  const r = chaseOffset(-Math.PI / 2, 0, 2, 0);   // heading +X (turned right)
  assert.ok(r.x < -1.9);
  const up = chaseOffset(0, 0.5, 2, 0);           // nose up: the camera drops below
  assert.ok(up.y < 0);
});

test('line of sight and cinematic spots stay above the ground', () => {
  const hill = (x) => (Math.abs(x - 50) < 5 ? 40 : 0);
  assert.equal(lineOfSight(hill, { x: 0, y: 5, z: 0 }, { x: 100, y: 5, z: 0 }), false);
  assert.equal(lineOfSight(hill, { x: 0, y: 50, z: 0 }, { x: 100, y: 50, z: 0 }), true);
  const flat = () => 10;
  let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 20; i++) {
    const s = pickCineSpot({ x: 0, y: 30, z: 0 }, { x: 0, y: 0, z: -30 }, 0, flat, rnd);
    assert.ok(s.y >= 11, 'above ground');
    assert.ok(s.z < 0, 'ahead of a drone flying -Z');
    assert.ok(s.clear);
  }
});

function fakeFlight() {
  return { pos: new THREE.Vector3(0, 20, 0), vel: new THREE.Vector3(0, 0, -30), forward: new THREE.Vector3(0, 0, -1), yaw: 0, pitch: 0, roll: 0, speed: 30, grounded: false };
}

test('outside views place the camera off the drone, above ground, looking at it; FPV leaves the camera alone', () => {
  const cam = new THREE.PerspectiveCamera(82, 16 / 9, 0.3, 5000);
  const ground = () => 0;
  const v = createViews(cam, { heightAt: ground });
  const f = fakeFlight();
  assert.equal(v.update(dt, f, { view: 'fpv' }), false);
  for (const id of ['chase', 'far', 'cine', 'top']) {
    v.reset();
    for (let i = 0; i < 90; i++) { f.pos.addScaledVector(f.vel, dt); v.update(dt, f, { view: id, rnd: () => 0.5 }); }
    const d = cam.position.distanceTo(f.pos);
    assert.ok(d > 1 && d < 120, `${id}: camera ${d.toFixed(1)} m from the drone`);
    assert.ok(cam.position.y > 0.5, `${id}: above ground`);
    cam.updateMatrixWorld();
    const p = f.pos.clone().project(cam);
    assert.ok(Math.abs(p.x) < 0.9 && Math.abs(p.y) < 0.9 && p.z < 1, `${id}: drone on screen (${p.x.toFixed(2)}, ${p.y.toFixed(2)})`);
    if (id === 'chase' || id === 'far') assert.ok(cam.position.z > f.pos.z, `${id}: behind the drone`);
    if (id === 'top') assert.ok(cam.position.y > f.pos.y + 20, 'top: high above');
  }
});

test('camera view input: V, gamepad d-pad down and the touch CAM button are single presses', () => {
  assert.deepEqual(keysOf('camera'), ['KeyV']);
  const c = createInputCore();
  c.keyDown('KeyV');
  assert.equal(c.update(dt).viewCycle, true);
  assert.equal(c.update(dt).viewCycle, false, 'once per press');
  c.keyUp('KeyV');
  const btn = Array(17).fill(0);
  c.setGamepad({ axes: [0, 0, 0, 0], buttons: btn.slice() });
  c.update(dt);
  const down = btn.slice(); down[PAD.DOWN] = 1;
  c.setGamepad({ axes: [0, 0, 0, 0], buttons: down });
  assert.equal(c.update(dt).viewCycle, true);
  assert.equal(c.update(dt).viewCycle, false);
  const t = { lx: 0, ly: 0, rx: 0, ry: 0, throttle: 0, up: false, down: false, boost: false, arm: false, pause: false, cam: false, selfDestruct: false, pad: 0, fresh: false };
  const c2 = createInputCore(); c2.setTouch(t);
  t.cam = true;
  assert.equal(c2.update(dt).viewCycle, true);
  assert.equal(c2.update(dt).viewCycle, false);
});
