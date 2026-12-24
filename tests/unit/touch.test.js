import test from 'node:test';
import assert from 'node:assert/strict';
import { createInputCore } from '../../src/core/input.js';
import { stickValue } from '../../src/ui/touch.js';

const dt = 1 / 60;
const blank = () => ({ lx: 0, ly: 0, rx: 0, ry: 0, throttle: 0, up: false, down: false, boost: false, arm: false, pause: false, selfDestruct: false, pad: 0, fresh: false });

test('stick maths: dead zone, clamp to the ring, up is positive', () => {
  assert.deepEqual(stickValue(0, 0, 60), [0, 0, 0, 0]);
  const [x0, y0] = stickValue(2, 0, 60);
  assert.equal(x0, 0); assert.equal(y0 === 0 || Object.is(y0, -0), true);
  const [x, y, kx, ky] = stickValue(0, -200, 50);
  assert.equal(y, 1); assert.equal(Math.abs(x), 0); assert.equal(ky, -50); assert.equal(Math.abs(kx), 0);
  const [, yd] = stickValue(0, 25, 50);
  assert.ok(yd < 0 && yd > -0.5);
});

test('touch angle layout: left stick moves, right stick aims, CLIMB arms and climbs', () => {
  const c = createInputCore();
  const t = blank(); c.setTouch(t);
  t.fresh = true;
  let k = c.update(dt);
  assert.equal(k.device, 'touch', 'the overlay appearing switches prompts to touch');
  t.ly = 1; t.lx = -0.5; t.rx = 0.6; t.ry = 0.4;
  k = c.update(dt);
  assert.equal(k.forward, 1); assert.equal(k.strafe, -0.5);
  assert.ok(k.yawRate > 0 && k.pitchRate > 0, 'aim right and up');
  t.up = true;
  k = c.update(dt);
  assert.equal(k.vertical, 1); assert.equal(k.confirm, true, 'CLIMB press confirms (arms in angle mode)');
  k = c.update(dt);
  assert.equal(k.confirm, false, 'once per press'); assert.equal(k.vertical, 1);
  t.up = false; t.down = true; t.boost = true;
  k = c.update(dt);
  assert.equal(k.vertical, -1); assert.equal(k.boost, true);
});

test('touch buttons: arm, pause and pad are edges; SPARE is a hold', () => {
  const c = createInputCore();
  const t = blank(); c.setTouch(t);
  t.arm = true; t.pause = true; t.pad = 2;
  let k = c.update(dt);
  assert.equal(k.arm, true); assert.equal(k.armHeld, true); assert.equal(k.pause, true); assert.equal(k.padSelect, 2);
  k = c.update(dt);
  assert.equal(k.arm, false); assert.equal(k.armHeld, true); assert.equal(k.pause, false); assert.equal(k.padSelect, 0);
  t.selfDestruct = true;
  let fired = false;
  for (let i = 0; i < 120; i++) fired = c.update(dt).selfDestruct || fired;
  assert.equal(fired, true);
});

test('touch rate layout: absolute throttle and mode-2 sticks', () => {
  const c = createInputCore({ flightMode: 'acro' });
  const t = blank(); c.setTouch(t);
  t.throttle = 0.6; t.lx = 0.5; t.rx = -1; t.ry = 1;
  const k = c.update(dt);
  assert.equal(k.device, 'touch');
  assert.equal(k.throttle, 0.6);
  assert.ok(k.yawRate > 0); assert.equal(k.rollRate, -1);
  assert.ok(k.pitchRate < 0, 'right stick forward = nose down');
});

test('touch off: device goes back to keyboard and the keyboard still works', () => {
  const c = createInputCore();
  const t = blank(); c.setTouch(t); t.fresh = true; c.update(dt);
  c.setTouch(null);
  c.keyDown('KeyW');
  const k = c.update(dt);
  assert.equal(k.device, 'keyboard'); assert.equal(k.forward, 1);
});

test('touch drag-to-aim turns the aim like a mouse and is consumed once', () => {
  const c = createInputCore();
  const t = blank(); c.setTouch(t);
  t.dx = 100; t.dy = -50; t.aimSpeed = 1;
  let k = c.update(dt);
  assert.equal(k.device, 'touch');
  assert.ok(k.lookYaw > 0.3 && k.lookYaw < 0.8, 'a 100 px swipe right turns a useful amount');
  assert.ok(k.lookPitch > 0, 'swipe up = nose up');
  assert.equal(t.dx, 0); assert.equal(t.dy, 0);
  k = c.update(dt);
  assert.equal(k.lookYaw, 0);
  t.dx = 100; t.aimSpeed = 2;
  const k2 = c.update(dt).lookYaw;
  assert.ok(Math.abs(k2 - 2 * 0.0055 * 100) < 1e-9 || k2 > 0.9, 'aim speed multiplies');
});

test('touch push-past-ring boosts in angle mode only', () => {
  const c = createInputCore();
  const t = blank(); c.setTouch(t);
  t.ly = 1; t.boostPush = true;
  assert.equal(c.update(dt).boost, true);
  const a = createInputCore({ flightMode: 'acro' });
  const t2 = blank(); a.setTouch(t2); t2.boostPush = true; t2.throttle = 0.5;
  assert.equal(a.update(dt).boost, false);
});
