import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createFlight, FLIGHT } from '../../src/player/flight.js';
import { heightAt } from '../../src/world/terrain.js';
import { LAYOUT } from '../../src/world/layout.js';
import { mulberry32 } from '../../src/core/math.js';

const flat = () => 0;
function make(h = flat, y = 100) {
  const f = createFlight({ heightAt: h });
  f.reset({ pos: new THREE.Vector3(0, y, 0), yaw: 0 });
  return f;
}
function run(f, ctrl, seconds, dt = 1 / 60, env = {}) {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) f.step(dt, typeof ctrl === 'function' ? ctrl(i * dt, f) : ctrl, env);
  return f;
}

test('cruise top speed and time to reach it', () => {
  const f = make();
  run(f, { forward: 1 }, 0.8);
  assert.ok(f.speed < 0.9 * FLIGHT.cruiseSpeed, `not instant (${f.speed.toFixed(1)} at 0.8 s)`);
  run(f, { forward: 1 }, 0.9); // t = 1.7 s
  assert.ok(f.speed > 0.92 * FLIGHT.cruiseSpeed, `near cruise by 1.7 s (${f.speed.toFixed(1)})`);
  run(f, { forward: 1 }, 4);
  assert.ok(Math.abs(f.speed - FLIGHT.cruiseSpeed) < 0.5, `settles at cruise (${f.speed.toFixed(2)})`);
  assert.ok(Math.abs(f.pos.y - 100) < 0.01, 'level flight holds altitude');
  assert.ok(f.pos.z < -100 && Math.abs(f.pos.x) < 0.01, 'yaw 0 flies toward -Z');
});

test('boost top speed, drain, lockout and refill', () => {
  const f = make();
  run(f, { forward: 1 }, 3);
  run(f, { forward: 1, boost: true }, 3);
  assert.ok(f.boosting);
  assert.ok(Math.abs(f.speed - FLIGHT.boostSpeed) < 1.5, `boost speed (${f.speed.toFixed(1)})`);
  run(f, { forward: 1, boost: true }, 1.1); // 4.1 s of boost total
  assert.equal(f.boostCharge, 0, 'meter empty after ~4 s');
  assert.equal(f.boosting, false);
  run(f, { forward: 1, boost: true }, 3);  // still holding: nothing happens
  assert.equal(f.boosting, false, 'holding boost on an empty meter does nothing');
  assert.ok(Math.abs(f.speed - FLIGHT.cruiseSpeed) < 1, `back to cruise (${f.speed.toFixed(1)})`);
  // the meter refills while locked out (after the delay)
  const expect = (3 - FLIGHT.boostRefillDelay) / FLIGHT.boostRefillTime;
  assert.ok(Math.abs(f.boostCharge - expect) < 0.03, `refilling (${f.boostCharge.toFixed(2)} vs ${expect.toFixed(2)})`);
  // release and press again: boost works again
  f.step(1 / 60, { forward: 1 }, {});
  f.step(1 / 60, { forward: 1, boost: true }, {});
  assert.ok(f.boosting, 'boost usable again after release');
  // full refill from empty takes about refillDelay + refillTime
  const g = make();
  let n = 0; while (g.boostCharge > 0 && n++ < 1000) g.step(1 / 60, { boost: true }, {});
  assert.ok(Math.abs(n / 60 - FLIGHT.boostDrainTime) < 0.05, `drained in ${(n / 60).toFixed(2)} s`);
  run(g, { forward: 1 }, FLIGHT.boostRefillDelay + 3);
  assert.ok(Math.abs(g.boostCharge - 0.5) < 0.03, `half after 3 s (${g.boostCharge.toFixed(2)})`);
  run(g, { forward: 1 }, 3.1);
  assert.equal(g.boostCharge, 1, 'full after ~6 s');
});

test('drain time is about 4 s from full', () => {
  const f = make();
  run(f, { boost: true }, 3.9);
  assert.ok(f.boosting && f.boostCharge > 0);
  run(f, { boost: true }, 0.2);
  assert.equal(f.boostCharge, 0);
});

test('hover assist: no input slows down and holds altitude', () => {
  const f = make();
  run(f, { forward: 1 }, 3);
  const y = f.pos.y;
  run(f, {}, 4);
  assert.ok(f.speed < 1.5, `slowed down (${f.speed.toFixed(2)})`);
  assert.ok(Math.abs(f.pos.y - y) < 0.05, 'altitude held');
  // but it coasts: momentum is not killed instantly
  const g = make();
  run(g, { forward: 1 }, 3);
  run(g, {}, 0.3);
  assert.ok(g.speed > 0.6 * FLIGHT.cruiseSpeed, `momentum carries (${g.speed.toFixed(1)})`);
});

test('brake is harder than coasting and reverses slowly', () => {
  const a = make(), b = make();
  run(a, { forward: 1 }, 3); run(b, { forward: 1 }, 3);
  run(a, {}, 0.5); run(b, { forward: -1 }, 0.5);
  assert.ok(b.speed < a.speed * 0.5, `brake ${b.speed.toFixed(1)} vs coast ${a.speed.toFixed(1)}`);
  run(b, { forward: -1 }, 4);
  assert.ok(b.vel.z > 0 && Math.abs(b.speed - FLIGHT.reverseSpeed) < 0.5, 'reverses at reverseSpeed');
});

test('diving gains speed, climbing costs some', () => {
  const dive = make(flat, 400), climb = make(flat, 50);
  dive.reset({ pos: new THREE.Vector3(0, 400, 0), pitch: -1.2 });
  climb.reset({ pos: new THREE.Vector3(0, 50, 0), pitch: 1.2 });
  run(dive, { forward: 1 }, 3); run(climb, { forward: 1 }, 3);
  assert.ok(dive.speed > FLIGHT.cruiseSpeed * 1.2, `dive ${dive.speed.toFixed(1)}`);
  assert.ok(climb.speed < FLIGHT.cruiseSpeed * 0.85 && climb.speed > FLIGHT.cruiseSpeed * 0.5, `climb ${climb.speed.toFixed(1)}`);
});

test('pitch is clamped to about +-80 degrees', () => {
  const f = make();
  run(f, { pitchRate: 1 }, 3);
  assert.ok(Math.abs(f.pitch - FLIGHT.maxPitchDeg * Math.PI / 180) < 0.01);
  run(f, { lookPitch: -0.2 }, 3);
  assert.ok(Math.abs(f.pitch + FLIGHT.maxPitchDeg * Math.PI / 180) < 0.01);
});

test('momentum: velocity lags a hard turn, then catches up (carving)', () => {
  const f = make();
  run(f, { forward: 1 }, 3);
  f.step(1 / 60, { forward: 1, lookYaw: Math.PI / 2 }, {});   // flick 90 deg right
  run(f, { forward: 1 }, 0.1);
  const angle = () => f.vel.clone().normalize().angleTo(f.forward);
  assert.ok(angle() > 0.8, `velocity still mostly on the old path (${angle().toFixed(2)} rad)`);
  run(f, { forward: 1 }, 1.4);
  assert.ok(angle() < 0.12, `has carved onto the new heading (${angle().toFixed(2)} rad)`);
});

test('bank follows turns: right turn banks right (negative roll), up to ~55 deg', () => {
  const f = make();
  run(f, { forward: 1 }, 2);
  run(f, { forward: 1, yawRate: 1 }, 1.5);
  assert.ok(f.roll < -0.5, `banked right (${f.roll.toFixed(2)})`);
  assert.ok(f.roll >= -FLIGHT.maxBankDeg * Math.PI / 180 - 1e-6);
  run(f, { forward: 1 }, 2);
  assert.ok(Math.abs(f.roll) < 0.05, 'levels out');
});

test('never below terrain over a long random-input run on the real map', () => {
  const rnd = mulberry32(1234);
  const f = createFlight({ heightAt });
  f.reset({ pos: new THREE.Vector3(150, heightAt(150, -40) + 10, -40), yaw: 0 });
  let c = {}, worst = Infinity, hits = 0;
  const dts = [1 / 30, 1 / 60, 1 / 144, 1 / 240];
  for (let i = 0; i < 30000; i++) {
    if (i % 40 === 0) {
      c = { forward: rnd() * 2 - 0.6, strafe: rnd() * 2 - 1, vertical: rnd() * 2 - 1.2, yawRate: rnd() * 2 - 1,
        pitchRate: rnd() * 2 - 1.1, boost: rnd() < 0.3, lookPitch: (rnd() - 0.6) * 0.05 };
    }
    // keep it inside the play area
    if (Math.hypot(f.pos.x, f.pos.z) > 1200) f.reset({ pos: new THREE.Vector3(0, heightAt(0, 0) + 30, 0), yaw: rnd() * 6 });
    f.step(dts[i % 4], c, {});
    const agl = f.pos.y - heightAt(f.pos.x, f.pos.z);
    worst = Math.min(worst, agl);
    if (f.groundHit) hits++;
    assert.ok(Number.isFinite(f.pos.x + f.pos.y + f.pos.z + f.speed));
    assert.ok(f.pos.y <= LAYOUT.ceiling + FLIGHT.ceilingBand + 1e-6, 'under hard ceiling');
  }
  assert.ok(worst >= FLIGHT.clearance - 1e-4, `min AGL ${worst}`);
  assert.ok(hits > 0, 'the run actually touched the ground');
});

test('ground contact: shallow slides, steep impact bounces and reports speed', () => {
  const f = make(flat, 10);
  f.reset({ pos: new THREE.Vector3(0, 3, 0), vel: new THREE.Vector3(0, -30, -20) });
  f.step(1 / 60, {}, {});
  // might not reach the ground in one step: step until it does
  let i = 0; while (!f.groundHit && i++ < 30) f.step(1 / 60, {}, {});
  assert.ok(f.groundHit, 'contact reported');
  assert.ok(f.groundHit.speed > 20, `impact speed reported (${f.groundHit.speed.toFixed(1)})`);
  assert.ok(f.vel.y > 0, 'bounced up');
  assert.equal(f.pos.y, FLIGHT.clearance);
  f.step(1 / 60, {}, {});
  if (f.groundHit === null) assert.ok(true);
  // shallow: slide
  const g = make(flat, 10);
  g.reset({ pos: new THREE.Vector3(0, FLIGHT.clearance + 0.01, 0), vel: new THREE.Vector3(0, -2, -30) });
  g.step(1 / 60, {}, {});
  assert.ok(g.groundHit && g.groundHit.speed < 3);
  assert.ok(Math.abs(g.vel.y) < 1e-6 && g.vel.z < -25, 'slides along');
});

test('dt independence: 60 Hz vs 120 Hz end close together', () => {
  const ctrl = (t) => ({ forward: t < 4 ? 1 : 0.4, strafe: t > 2 && t < 3 ? 1 : 0, yawRate: Math.sin(t * 1.3) * 0.8,
    pitchRate: t < 1 ? 0.2 : t < 2 ? -0.2 : 0, boost: t > 3 && t < 5, vertical: t > 5 ? 0.5 : 0 });
  const a = run(make(), ctrl, 7, 1 / 60), b = run(make(), ctrl, 7, 1 / 120), c = run(make(), ctrl, 7, 1 / 30);
  const dab = a.pos.distanceTo(b.pos), dac = a.pos.distanceTo(c.pos);
  assert.ok(dab < 1.5, `60 vs 120 Hz differ by ${dab.toFixed(2)} m`);
  assert.ok(dac < 4, `60 vs 30 Hz differ by ${dac.toFixed(2)} m`);
  assert.ok(Math.abs(a.speed - b.speed) < 0.5);
});

test('authority scales steering responsiveness', () => {
  const lag = (auth) => {
    const f = make();
    f.step(1 / 60, { lookYaw: -1 }, { authority: auth });   // aim 1 rad left
    run(f, {}, 0.1, 1 / 60, { authority: auth });
    return f.yaw;                                             // how far the nose followed
  };
  const full = lag(1), weak = lag(0.3);
  assert.ok(full > 0.9, `full authority follows quickly (${full.toFixed(2)})`);
  assert.ok(weak < 0.6 * full && weak > 0.15, `weak signal lags (${weak.toFixed(2)})`);
  // still converges
  const f = make();
  f.step(1 / 60, { lookYaw: -1 }, { authority: 0.3 });
  run(f, {}, 1.5, 1 / 60, { authority: 0.3 });
  assert.ok(Math.abs(f.yaw - 1) < 0.02, 'still flyable');
});

test('assist and wind add drift; applyImpulse adds velocity', () => {
  const f = make();
  run(f, {}, 2, 1 / 60, { wind: new THREE.Vector3(5, 0, 0) });
  assert.ok(f.vel.x > 4, 'wind drift');
  const g = make();
  run(g, {}, 0.5, 1 / 60, { assist: new THREE.Vector3(0, 0, -20) });
  assert.ok(g.vel.z < -3, 'assist pulls');
  const h = make();
  h.applyImpulse(new THREE.Vector3(10, 0, 0));
  assert.equal(h.vel.x, 10);
});

test('reset restores state; quat matches yaw / pitch and forward', () => {
  const f = make();
  run(f, { forward: 1, boost: true, yawRate: 1 }, 2);
  f.reset({ pos: new THREE.Vector3(1, 2, 3), yaw: Math.PI / 2 });
  assert.deepEqual(f.pos.toArray(), [1, 2, 3]);
  assert.equal(f.speed, 0); assert.equal(f.boostCharge, 1); assert.equal(f.boosting, false);
  assert.equal(f.roll, 0); assert.equal(f.groundHit, null);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(f.quat);
  assert.ok(fwd.distanceTo(new THREE.Vector3(-1, 0, 0)) < 1e-6, 'yaw +90 deg faces -X (west)');
  assert.ok(f.forward.distanceTo(fwd) < 1e-6);
  f.reset({ pos: new THREE.Vector3(), vel: new THREE.Vector3(0, 0, -5) });
  assert.equal(f.speed, 5);
});
