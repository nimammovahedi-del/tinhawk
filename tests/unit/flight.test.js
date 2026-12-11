import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createFlight, FLIGHT, PHYS, ACRO, hoverThrottle, rateCurve } from '../../src/player/flight.js';
import { heightAt, surfaceAt } from '../../src/world/terrain.js';
import { LAYOUT } from '../../src/world/layout.js';
import { mulberry32 } from '../../src/core/math.js';

const DEGR = Math.PI / 180;
const flat = () => 0;
const deep = () => -5000;
function make(h = deep, y = 200, opts = {}) {
  const f = createFlight({ heightAt: h });
  if (opts.mode) f.setMode(opts.mode);
  if (opts.rigid) f.setRigid(true);
  f.reset({ pos: new THREE.Vector3(0, y, 0), yaw: 0, pitch: opts.pitch || 0, vel: opts.vel, grounded: opts.grounded });
  return f;
}
function run(f, ctrl, seconds, dt = 1 / 60, env = {}) {
  const n = Math.round(seconds / dt);
  let maxG = 0, minAgl = Infinity;
  for (let i = 0; i < n; i++) {
    f.step(dt, typeof ctrl === 'function' ? ctrl(i * dt, f) : ctrl, env);
    maxG = Math.max(maxG, f.gLoad); minAgl = Math.min(minAgl, f.aglHint);
  }
  f.maxG = maxG; f.minAgl = minAgl;
  return f;
}
/** Hold the frame at a fixed attitude (acro tests): up axis tilted forward by deg. */
function holdTilt(f, deg) {
  f.up.set(0, Math.cos(deg * DEGR), -Math.sin(deg * DEGR));
  f.bodyQuat.setFromUnitVectors(new THREE.Vector3(0, 1, 0), f.up);
}
const hs = f => Math.hypot(f.vel.x, f.vel.z);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ------------------------------------------------------------------ hover and thrust

test('hover: hands off holds altitude at 1/TW thrust; acro hover throttle is about a third', () => {
  const f = run(make(), {}, 3);
  assert.ok(Math.abs(f.pos.y - 200) < 0.05, `altitude held (${f.pos.y.toFixed(3)})`);
  assert.ok(Math.abs(f.thrust - 1 / PHYS.thrustToWeight) < 0.01, `hover thrust ${f.thrust.toFixed(3)}`);
  assert.ok(Math.abs(f.gLoad - 1) < 0.02, `1 g in a hover (${f.gLoad.toFixed(3)})`);
  const h = hoverThrottle();
  assert.ok(h > 0.28 && h < 0.36, `hover throttle ${h.toFixed(3)} in 28..36 %`);
  const a = run(make(deep, 200, { mode: 'acro' }), { throttle: h }, 4);
  assert.ok(Math.abs(a.vel.y) < 0.05 && Math.abs(a.pos.y - 200) < 0.3, `acro hover vy ${a.vel.y.toFixed(3)}`);
  const up = run(make(deep, 200, { mode: 'acro' }), { throttle: h + 0.1 }, 2), down = run(make(deep, 200, { mode: 'acro' }), { throttle: h - 0.1 }, 2);
  assert.ok(up.vel.y > 3 && down.vel.y < -3, `above hover climbs (${up.vel.y.toFixed(1)}), below sinks (${down.vel.y.toFixed(1)})`);
});

test('angle cruise: W reaches the setpoint, holds altitude and flies toward -Z; 0 to 100 km/h in about 2 s', () => {
  const f = make();
  let t100 = 0;
  for (let i = 0; i < 600; i++) { f.step(1 / 60, { forward: 1 }, {}); if (!t100 && f.speed >= 27.8) t100 = (i + 1) / 60; }
  assert.ok(Math.abs(f.speed - FLIGHT.cruiseSpeed) < 0.5, `cruise ${f.speed.toFixed(2)}`);
  assert.ok(Math.abs(f.pos.y - 200) < 1, `level (${f.pos.y.toFixed(2)})`);
  assert.ok(f.pos.z < -200 && Math.abs(f.pos.x) < 0.5, 'yaw 0 flies toward -Z');
  assert.ok(t100 > 1.2 && t100 < 2.6, `0-100 km/h in ${t100.toFixed(2)} s`);
  assert.ok(f.tilt > 25 * DEGR && f.tilt < 60 * DEGR, `the frame leans into its drag (${(f.tilt / DEGR).toFixed(0)} deg)`);
});

test('acro punch: full throttle at 45 deg reaches 100 km/h in 1.3..1.8 s', () => {
  const f = make(deep, 300, { mode: 'acro' });
  let t = 0;
  for (let i = 0; i < 600; i++) { holdTilt(f, 46); f.step(1 / 60, { throttle: 1 }, {}); if (hs(f) >= 27.8) { t = (i + 1) / 60; break; } }
  assert.ok(t > 1.2 && t < 1.8, `0-100 in ${t.toFixed(2)} s`);
});

test('terminal speeds come from the physics: level 40-48, boost 55-66, unpowered vertical dive 58-68', () => {
  const level = (deg, boost) => {
    const f = make(deep, 2000, { mode: 'acro' });
    for (let i = 0; i < 60 * 20; i++) { holdTilt(f, deg); f.step(1 / 60, { throttle: 1, boost }, {}); f.boostCharge = 1; }
    return f;
  };
  // the best level speed over a few tilts (vertical speed near zero at the fastest one)
  let best = 0; for (const d of [45, 50, 55, 60]) { const f = level(d, false); if (Math.abs(f.vel.y) < 4) best = Math.max(best, hs(f)); }
  assert.ok(best > 40 && best < 48, `full-throttle level top ${best.toFixed(1)}`);
  let bb = 0; for (const d of [60, 65, 70, 74]) { const f = level(d, true); if (Math.abs(f.vel.y) < 6) bb = Math.max(bb, hs(f)); }
  assert.ok(bb > 55 && bb < 66, `boost level top ${bb.toFixed(1)}`);
  const dive = make(deep, 3000, { mode: 'acro' });
  for (let i = 0; i < 60 * 25; i++) { dive.up.set(0, 0, 1); dive.bodyQuat.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dive.up); dive.step(1 / 60, { throttle: 0 }, {}); }
  assert.ok(dive.speed > 58 && dive.speed < 68, `unpowered dive ${dive.speed.toFixed(1)}`);
  assert.ok(dive.speed < PHYS.maxSpeed - 5, 'below the safety cap');
});

test('boost: faster setpoint, extra thrust, 4 s meter, lockout until released, refill', () => {
  const f = make();
  run(f, { forward: 1 }, 4);
  run(f, { forward: 1, boost: true }, 3.5);
  assert.ok(f.boosting && f.speed > 50, `boosted to ${f.speed.toFixed(1)}`);
  run(f, { forward: 1, boost: true }, 0.6);
  assert.equal(f.boostCharge, 0); assert.equal(f.boosting, false);
  run(f, { forward: 1, boost: true }, 2);
  assert.equal(f.boosting, false, 'holding boost on an empty meter does nothing');
  f.step(1 / 60, { forward: 1 }, {}); f.step(1 / 60, { forward: 1, boost: true }, {});
  assert.ok(f.boosting, 'usable again after release');
  const g = make();
  let n = 0; while (g.boostCharge > 0 && n++ < 1000) g.step(1 / 60, { forward: 1, boost: true }, {});
  assert.ok(Math.abs(n / 60 - FLIGHT.boostDrainTime) < 0.05, `drained in ${(n / 60).toFixed(2)} s`);
  run(g, { forward: 1 }, FLIGHT.boostRefillDelay + FLIGHT.boostRefillTime + 0.1);
  assert.equal(g.boostCharge, 1);
  // boost is not available on the ground or while spinning up
  const h = make(flat, 0, { grounded: true });
  h.arm(); h.step(1 / 60, { boost: true }, {});
  assert.equal(h.boosting, false);
});

// ------------------------------------------------------------------ energy

test('energy: an aimed dive gains real speed, a climb costs it, a zoom climb trades speed for height', () => {
  const dive = make(deep, 1500, { pitch: -1.2 }), level = make(deep, 1500), climb = make(deep, 200);
  run(level, { forward: 1 }, 6);
  run(dive, { forward: 1 }, 6);
  assert.ok(dive.speed > level.speed * 1.3, `dive ${dive.speed.toFixed(1)} vs level ${level.speed.toFixed(1)}`);
  // pull up from cruise into a steep climb: speed drops below cruise
  run(climb, { forward: 1 }, 5);
  run(climb, (t, fl) => ({ forward: 1, lookPitch: fl.aimPitch < 1.3 ? 0.03 : 0 }), 4);   // the pilot keeps pulling (the aim leads the nose by at most maxAimLead)
  assert.ok(climb.speed < level.speed - 1.5, `climb ${climb.speed.toFixed(1)} < level ${level.speed.toFixed(1)}`);
  // throttle released, dive energy carries on (momentum), not snapped back to cruise
  run(dive, { forward: 1 }, 0); const v0 = dive.speed;
  run(dive, (t, fl) => ({ forward: 1, pitchRate: fl.pitch < 0 ? 0.5 : 0 }), 1.6);   // a progressive pull-out
  assert.ok(dive.speed > FLIGHT.cruiseSpeed + 5, `kept dive energy after levelling (${v0.toFixed(1)} -> ${dive.speed.toFixed(1)})`);
  // zoom: straight up at 40 m/s with the throttle cut climbs a bit less than v^2 / 2g
  const z = make(deep, 100, { mode: 'acro', vel: new THREE.Vector3(0, 40, 0) });
  let top = z.pos.y; for (let i = 0; i < 60 * 8; i++) { z.step(1 / 60, { throttle: 0 }, {}); top = Math.max(top, z.pos.y); }
  const gain = top - 100, ideal = 40 * 40 / (2 * PHYS.gravity);
  assert.ok(gain < ideal && gain > ideal * 0.45, `zoom climb ${gain.toFixed(0)} m (ideal ${ideal.toFixed(0)})`);
});

test('a hard pull loads up g and bleeds speed; turns bank right for a right turn', () => {
  const f = make();
  run(f, { forward: 1 }, 5);
  const v0 = f.speed;
  run(f, { forward: 1, yawRate: 0.6 }, 2.5);
  assert.ok(f.maxG > 3.5 && f.maxG < PHYS.thrustToWeight + 0.3, `turn g ${f.maxG.toFixed(2)}`);
  assert.ok(f.speed < v0 - 2, `bled speed ${v0.toFixed(1)} -> ${f.speed.toFixed(1)}`);
  assert.ok(f.roll < -25 * DEGR && f.roll >= -FLIGHT.maxBankDeg * DEGR - 1e-6, `view banked right ${(f.roll / DEGR).toFixed(0)}`);
  assert.ok(f.tilt > 60 * DEGR, `frame really banked ${(f.tilt / DEGR).toFixed(0)}`);
  run(f, { forward: 1 }, 3);
  assert.ok(Math.abs(f.roll) < 5 * DEGR, 'levels out');
  // acro: 80 deg bank, full throttle at about 40 m/s pulls about 3.5 g (the inflow costs thrust).
  // (below the ceiling: the old 4.5 g at 1000 m came from the uncapped ceiling push)
  const a = make(deep, 300, { mode: 'acro', vel: new THREE.Vector3(0, 0, -40) });
  a.up.set(0.985, 0.174, 0); a.bodyQuat.setFromUnitVectors(new THREE.Vector3(0, 1, 0), a.up);
  run(a, { throttle: 1 }, 0.5);
  assert.ok(a.gLoad > 3.2 && a.gLoad < 5.3, `acro 80 deg bank ${a.gLoad.toFixed(2)} g`);
});

test('momentum: steering 90 deg left carves: the nose leads, the path follows', () => {
  const f = make();
  run(f, { forward: 1 }, 4);
  const want = Math.PI / 2;     // the pilot keeps the mouse moving toward a heading 90 deg left
  const ctrl = (t, fl) => ({ forward: 1, lookYaw: -clamp(want - fl.aimYaw, -0.06, 0.06) });
  run(f, ctrl, 0.45);
  const ang = () => f.vel.clone().normalize().angleTo(f.forward);
  assert.ok(ang() > 0.3, `the nose leads the path (${ang().toFixed(2)})`);
  run(f, ctrl, 3);
  assert.ok(ang() < 0.1 && Math.abs(Math.atan2(-f.vel.x, -f.vel.z) - want) < 0.1, `carved onto the new heading (${ang().toFixed(2)})`);
});

test('hands off: momentum coasts, then stops and holds altitude; brake is harder and reverses slowly', () => {
  const a = make(), b = make();
  run(a, { forward: 1 }, 4); run(b, { forward: 1 }, 4);
  run(a, {}, 0.6); run(b, { forward: -1 }, 0.6);
  assert.ok(a.speed > 0.7 * FLIGHT.cruiseSpeed, `momentum carries (${a.speed.toFixed(1)})`);
  assert.ok(b.speed < a.speed - 4, `brake ${b.speed.toFixed(1)} vs coast ${a.speed.toFixed(1)}`);
  run(a, {}, 5);
  assert.ok(a.speed < 1.5 && Math.abs(a.pos.y - 200) < 1, `stopped (${a.speed.toFixed(2)}) at ${a.pos.y.toFixed(2)}`);
  run(b, { forward: -1 }, 5);
  assert.ok(b.vel.z > 0 && Math.abs(b.speed - FLIGHT.reverseSpeed) < 0.8, `reverses at ${b.speed.toFixed(1)}`);
});

// ------------------------------------------------------------------ modes

test('mode differences: acro does not self-level, angle and rigid angle do; air mode keeps full rates at zero throttle', () => {
  const a = make(deep, 300, { mode: 'acro' });
  run(a, { throttle: hoverThrottle(), rollRate: 1 }, 0.05);
  run(a, { throttle: hoverThrottle() }, 1);
  assert.ok(a.tilt > 15 * DEGR, `acro keeps its bank (${(a.tilt / DEGR).toFixed(0)})`);
  const r = make(deep, 300, { rigid: true });
  run(r, { rollRate: 1 }, 0.5);
  assert.ok(r.tilt > 30 * DEGR && r.tilt < FLIGHT.rigidTiltDeg * DEGR + 0.05, `rigid angle tilts to the limit (${(r.tilt / DEGR).toFixed(0)})`);
  run(r, {}, 1);
  assert.ok(r.tilt < 3 * DEGR, `and self-levels (${(r.tilt / DEGR).toFixed(1)})`);
  // air mode: the same roll rate at zero and full throttle
  const z = make(deep, 300, { mode: 'acro' }), full = make(deep, 300, { mode: 'acro' });
  run(z, { throttle: 0, rollRate: 1 }, 0.3); run(full, { throttle: 1, rollRate: 1 }, 0.3);
  assert.ok(Math.abs(z.rates.z - full.rates.z) < 1e-9 && Math.abs(z.rates.z) > 10, `rates ${z.rates.z.toFixed(2)} / ${full.rates.z.toFixed(2)}`);
  // acro rates: full stick 670 deg/s roll, 400 deg/s yaw, centre about 190 deg/s with 0.3 expo
  assert.ok(Math.abs(rateCurve(1, ACRO.centerRate, ACRO.rollRate) / DEGR - 670) < 5);
  assert.ok(Math.abs(rateCurve(1, ACRO.yawCenterRate, ACRO.yawRate) / DEGR - 401) < 5);
  assert.ok(Math.abs(ACRO.centerRate * 0.7 / DEGR - 196) < 15, 'centre sensitivity with gamepad expo');
  // the acro camera is rigid with an uptilt: level frame looks up by camTilt
  const c = make(deep, 300, { mode: 'acro' });
  assert.ok(Math.abs(c.pitch - ACRO.camTiltDeg * DEGR) < 1e-6, `uptilt ${c.pitch}`);
  assert.ok(new THREE.Vector3(0, 0, -1).applyQuaternion(c.quat).distanceTo(c.forward) < 1e-6);
  // switching modes mid-flight keeps the state continuous
  const s = make(); run(s, { forward: 1 }, 3); const v = s.vel.clone();
  s.setMode('acro'); s.step(1 / 60, { throttle: 0.5 }, {}); s.setMode('angle'); s.step(1 / 60, {}, {});
  assert.ok(s.vel.distanceTo(v) < 2, 'no jump on a mode switch');
});

test('angle view: dips while accelerating, rears up while braking, settles at a steady speed', () => {
  const f = make();
  let minLean = 0; run(f, (t, fl) => { minLean = Math.min(minLean, fl.lean); return { forward: 1 }; }, 1);
  assert.ok(minLean < -4 * DEGR, `dips on the punch (${(minLean / DEGR).toFixed(1)})`);
  run(f, { forward: 1 }, 6);
  assert.ok(Math.abs(f.lean) < 1.5 * DEGR, `settles (${(f.lean / DEGR).toFixed(1)})`);
  let maxLean = 0; run(f, (t, fl) => { maxLean = Math.max(maxLean, fl.lean); return { forward: -1 }; }, 1);
  assert.ok(maxLean > 4 * DEGR, `rears up on the brake (${(maxLean / DEGR).toFixed(1)})`);
});

test('prop wash: sinking fast through your own wash shakes and costs authority; forward speed escapes it', () => {
  const f = make(deep, 400, { mode: 'acro' });
  run(f, { throttle: 0.05 }, 1.2);              // drop
  let wash = 0; run(f, (t, fl) => { wash = Math.max(wash, fl.propWash); return { throttle: 0.25 }; }, 1.0);
  assert.ok(wash > 0.5, `in the wash (${wash.toFixed(2)})`);
  assert.ok(f.authority < 0.95, `authority cut (${f.authority.toFixed(2)})`);
  const g = make(deep, 400, { mode: 'acro', vel: new THREE.Vector3(0, -6, -20) });
  let w2 = 0; run(g, (t, fl) => { w2 = Math.max(w2, fl.propWash); return { throttle: 0.25 }; }, 1.0);
  assert.ok(w2 < 0.2, `descending with forward speed stays clean (${w2.toFixed(2)})`);
});

// ------------------------------------------------------------------ ground

test('ground start: disarmed on the ground stays put; arming spins up; throttle lifts off; landing settles softly', () => {
  const f = make(flat, 0, { grounded: true });
  assert.ok(f.grounded && !f.armed && f.pos.y === FLIGHT.clearance);
  run(f, { forward: 1, vertical: 1 }, 1);
  assert.ok(f.grounded && f.pos.y === FLIGHT.clearance && f.speed === 0, 'disarmed: nothing moves');
  f.arm();
  run(f, {}, 1);
  assert.ok(f.grounded && f.thrust > 0.02 && f.thrust < 0.1, `idles on the ground (${f.thrust.toFixed(3)})`);
  const g = make(flat, 0, { grounded: true }); g.arm();
  let t = 0; for (let i = 0; i < 120 && g.grounded; i++) { g.step(1 / 60, i < 1 ? {} : { vertical: 1 }, {}); t = (i + 1) / 60; }
  assert.ok(!g.grounded && t < PHYS.spinUpTime + 0.25, `lifted off ${t.toFixed(2)} s after arming`);
  run(g, { vertical: 1 }, 2);
  assert.ok(g.pos.y > 10, 'climbing');
  // land: C held all the way down
  let sink = 0; for (let i = 0; i < 60 * 20 && !g.grounded; i++) { g.step(1 / 60, { vertical: -1 }, {}); if (g.groundHit) sink = Math.max(sink, g.groundHit.speed); }
  assert.ok(g.grounded, 'settled on the ground');
  assert.ok(sink < 1.5, `touchdown sink ${sink.toFixed(2)} m/s (butter)`);
  // acro: a full punch leaves the ground in under 0.3 s after spin-up
  const a = make(flat, 0, { grounded: true, mode: 'acro' }); a.arm(); run(a, { throttle: 0 }, PHYS.spinUpTime + 0.02);
  let ta = 0; for (let i = 0; i < 60 && a.grounded; i++) { a.step(1 / 60, { throttle: 1 }, {}); ta = (i + 1) / 60; }
  assert.ok(!a.grounded && ta < 0.3, `punch off the pad in ${ta.toFixed(2)} s`);
  // hover throttle on the ground does not creep off it (ground effect does not count)
  const b = make(flat, 0, { grounded: true, mode: 'acro' }); b.arm(); run(b, { throttle: hoverThrottle() }, 2);
  assert.ok(b.grounded, 'hover throttle sits');
});

test('platforms raise the floor (launch pads)', () => {
  const f = make(flat, 0, { grounded: true });
  f.platforms.push({ x: 0, z: 0, r: 5, y: 2 });
  assert.equal(f.floorAt(0, 0), 2); assert.equal(f.floorAt(10, 0), 0);
  f.reset({ pos: new THREE.Vector3(0, 2.25, 0), grounded: true });
  run(f, {}, 1);
  assert.ok(Math.abs(f.pos.y - 2 - FLIGHT.clearance) < 1e-9 && f.grounded);
});

test('ground contact: a steep impact bounces and reports speed; a shallow one slides', () => {
  const f = make(flat, 3, { vel: new THREE.Vector3(0, -30, -20) });
  let i = 0; while (!f.groundHit && i++ < 60) f.step(1 / 60, {}, {});
  assert.ok(f.groundHit && f.groundHit.speed > 20, 'impact reported');
  assert.ok(f.vel.y > 0, 'bounced');
  const g = make(flat, FLIGHT.clearance + 0.01, { vel: new THREE.Vector3(0, -2, -30) });
  g.step(1 / 60, {}, {});
  assert.ok(g.groundHit && g.groundHit.speed < 3);
  assert.ok(g.vel.z < -25 && !g.grounded, 'slides along');
});

// ------------------------------------------------------------------ robustness

test('frame-rate independence: 30 / 60 / 120 Hz end close together (angle and acro)', () => {
  const ctrl = t => ({ forward: t < 4 ? 1 : 0.4, strafe: t > 2 && t < 3 ? 1 : 0, yawRate: Math.sin(t * 1.3) * 0.8,
    pitchRate: t < 1 ? 0.2 : t < 2 ? -0.2 : 0, boost: t > 3 && t < 5, vertical: t > 5 ? 0.5 : 0 });
  const a = run(make(), ctrl, 7, 1 / 60), b = run(make(), ctrl, 7, 1 / 120), c = run(make(), ctrl, 7, 1 / 30);
  assert.ok(a.pos.distanceTo(b.pos) < 2.5, `angle 60 vs 120 Hz: ${a.pos.distanceTo(b.pos).toFixed(2)} m`);
  assert.ok(a.pos.distanceTo(c.pos) < 6, `angle 60 vs 30 Hz: ${a.pos.distanceTo(c.pos).toFixed(2)} m`);
  assert.ok(Math.abs(a.speed - b.speed) < 1);
  const actrl = t => ({ throttle: 0.55 + 0.3 * Math.sin(t), rollRate: t > 1 && t < 1.2 ? 0.5 : 0, pitchRate: t > 2 && t < 2.3 ? -0.5 : 0 });
  const x = run(make(deep, 300, { mode: 'acro' }), actrl, 5, 1 / 60), y = run(make(deep, 300, { mode: 'acro' }), actrl, 5, 1 / 120);
  assert.ok(x.pos.distanceTo(y.pos) < 4, `acro 60 vs 120 Hz: ${x.pos.distanceTo(y.pos).toFixed(2)} m`);
});

test('fuzz: long random inputs in every mode on the real map never produce NaN or sink below the surface', () => {
  const rnd = mulberry32(1234);
  const f = createFlight({ heightAt: surfaceAt });
  f.reset({ pos: new THREE.Vector3(150, surfaceAt(150, -40) + 10, -40), yaw: 0 });
  let c = {}, worst = Infinity, hits = 0;
  const dts = [1 / 30, 1 / 60, 1 / 144, 1 / 240];
  const modes = [['angle', false], ['acro', false], ['angle', true]];
  for (let i = 0; i < 40000; i++) {
    if (i % 40 === 0) {
      c = { forward: rnd() * 2 - 0.6, strafe: rnd() * 2 - 1, vertical: rnd() * 2 - 1.2, yawRate: rnd() * 2 - 1, rollRate: rnd() * 2 - 1,
        pitchRate: rnd() * 2 - 1.1, boost: rnd() < 0.3, lookPitch: (rnd() - 0.6) * 0.05, lookYaw: (rnd() - 0.5) * 0.1,
        throttle: rnd() < 0.5 ? rnd() : -1 };
      if (rnd() < 0.02) { const [m, r] = modes[(rnd() * 3) | 0]; f.setMode(m); f.setRigid(r); }
      if (rnd() < 0.01) f.applyImpulse(new THREE.Vector3(rnd() * 20 - 10, rnd() * 20 - 10, rnd() * 20 - 10));
      if (rnd() < 0.01) { if (f.armed && rnd() < 0.5) f.disarm(); else f.arm(); }
    }
    if (Math.hypot(f.pos.x, f.pos.z) > 1200) f.reset({ pos: new THREE.Vector3(0, heightAt(0, 0) + 30, 0), yaw: rnd() * 6 });
    const env = { wind: new THREE.Vector3(Math.sin(i * 0.001) * 8, 0, 3), power: 0.6 + 0.4 * rnd(), authority: rnd() < 0.1 ? rnd() : 1 };
    f.step(dts[i % 4], c, env);
    const agl = f.pos.y - surfaceAt(f.pos.x, f.pos.z);
    worst = Math.min(worst, agl);
    if (f.groundHit) hits++;
    assert.ok(Number.isFinite(f.pos.x + f.pos.y + f.pos.z + f.speed + f.gLoad + f.thrust + f.quat.x + f.up.y), `finite at ${i}`);
    assert.ok(f.pos.y <= LAYOUT.ceiling + FLIGHT.ceilingBand + 1e-6, 'under the hard ceiling');
    assert.ok(Math.abs(f.quat.length() - 1) < 1e-6 && Math.abs(f.up.length() - 1) < 1e-6, 'normalised');
  }
  assert.ok(worst >= FLIGHT.clearance - 1e-4, `min AGL ${worst}`);
  assert.ok(hits > 0, 'the run actually touched the ground');
});

test('authority scales steering responsiveness; still flyable at low signal', () => {
  const lag = auth => { const f = make(); f.step(1 / 60, { lookYaw: -0.5 }, { authority: auth }); run(f, {}, 0.1, 1 / 60, { authority: auth }); return f.yaw; };
  const full = lag(1), weak = lag(0.3);
  assert.ok(full > 0.3, `full authority follows (${full.toFixed(2)})`);
  assert.ok(weak < 0.6 * full && weak > 0.05, `weak signal lags (${weak.toFixed(2)})`);
  const f = make(); f.step(1 / 60, { lookYaw: -0.3 }, { authority: 0.3 }); run(f, {}, 2, 1 / 60, { authority: 0.3 });
  assert.ok(Math.abs(f.yaw - 0.3) < 0.02, 'converges');
});

test('wind drifts the drone, assist pulls it, power sag weakens it, applyImpulse adds velocity', () => {
  const f = run(make(), {}, 3, 1 / 60, { wind: new THREE.Vector3(8, 0, 0) });
  assert.ok(f.vel.x > 2.5 && f.vel.x < 8, `drifts with the air (${f.vel.x.toFixed(2)})`);
  assert.ok(f.airspeed < 6, 'airspeed is relative to the air mass');
  const g = run(make(), {}, 0.5, 1 / 60, { assist: new THREE.Vector3(0, 0, -20) });
  assert.ok(g.vel.z < -3, 'assist pulls');
  const strong = run(make(deep, 200, { mode: 'acro' }), { throttle: 1 }, 1), weak = run(make(deep, 200, { mode: 'acro' }), { throttle: 1 }, 1, 1 / 60, { power: 0.6 });
  assert.ok(weak.vel.y < strong.vel.y * 0.75, `sagging pack is mushy (${weak.vel.y.toFixed(1)} vs ${strong.vel.y.toFixed(1)})`);
  const h = make(); h.applyImpulse(new THREE.Vector3(10, 0, 0)); assert.equal(h.vel.x, 10);
});

test('reset restores state; quat, yaw and forward agree; pitch is clamped in angle mode', () => {
  const f = make();
  run(f, { forward: 1, boost: true, yawRate: 1 }, 2);
  f.reset({ pos: new THREE.Vector3(1, 2, 3), yaw: Math.PI / 2 });
  assert.deepEqual(f.pos.toArray(), [1, 2, 3]);
  assert.equal(f.speed, 0); assert.equal(f.boostCharge, 1); assert.equal(f.boosting, false);
  assert.equal(f.roll, 0); assert.equal(f.groundHit, null);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(f.quat);
  assert.ok(fwd.distanceTo(new THREE.Vector3(-1, 0, 0)) < 1e-6, 'yaw +90 deg faces -X (west)');
  assert.ok(f.forward.distanceTo(fwd) < 1e-6);
  run(f, { pitchRate: 1 }, 3);
  assert.ok(Math.abs(f.pitch - FLIGHT.maxPitchDeg * DEGR) < 0.01);
  for (const k of ['mode', 'armed', 'grounded', 'thrust', 'gLoad', 'airspeed', 'aglHint']) assert.ok(k in f, k);
  assert.equal(typeof f.arm, 'function'); assert.equal(typeof f.disarm, 'function'); assert.equal(typeof f.setMode, 'function');
});

// ---------------------------------------------------------------- judge round 1
test('over-steer: the path turn rate never drops as the aim rate rises; the nose stays near the path; the view banks the right way', () => {
  let last = 0;
  for (const r of [40, 60, 80, 100, 140, 200]) {
    const f = make(); run(f, { forward: 1 }, 5);
    let prev = Math.atan2(-f.vel.x, -f.vel.z), turned = 0, maxOff = 0, wrong = 0;
    for (let i = 0; i < 240; i++) {
      f.step(1 / 60, { forward: 1, lookYaw: r * DEGR / 60 }, {});
      const h = Math.atan2(-f.vel.x, -f.vel.z); let d = h - prev; d -= 2 * Math.PI * Math.round(d / (2 * Math.PI)); prev = h;
      if (i >= 60) turned += d;
      let off = f.yaw - h; off -= 2 * Math.PI * Math.round(off / (2 * Math.PI)); maxOff = Math.max(maxOff, Math.abs(off));
      if (i > 15 && f.roll > 0) wrong++;
    }
    const rate = -turned / 3 / DEGR;
    assert.ok(rate >= last - 1.5, `aim ${r}: path ${rate.toFixed(1)} deg/s after ${last.toFixed(1)}`);
    assert.ok(maxOff < (FLIGHT.pathOffMinDeg + 2) * DEGR, `nose off the path ${(maxOff / DEGR).toFixed(0)} deg`);
    assert.equal(wrong, 0, 'right turn: the view banks right throughout');
    last = Math.max(last, rate);
  }
  assert.ok(last > 55, `saturates at a real turn (${last.toFixed(0)} deg/s)`);
});

test('aim assist goes through thrust: none in acro or rigid, bounded by thrust-to-weight in angle', () => {
  const side = new THREE.Vector3(200, 0, 0);
  for (const opts of [{ mode: 'acro' }, { rigid: true }]) {
    const f = make(deep, 300, opts);
    run(f, opts.mode ? { throttle: hoverThrottle() } : {}, 1, 1 / 60, { assist: side });
    assert.ok(Math.abs(f.vel.x) < 0.5, `no free push (${f.vel.x.toFixed(2)})`);
  }
  const a = make(); run(a, {}, 1, 1 / 60, { assist: side });
  assert.ok(a.vel.x > 3, 'angle: it bends the path');
  assert.ok(a.maxG <= PHYS.thrustToWeight + 0.05, `within thrust (${a.maxG.toFixed(2)} g)`);
  assert.ok(a.tilt > 20 * DEGR, 'by tilting the frame');
  assert.ok(Math.abs(a.pos.y - 200) < 3, 'still holding height');
});

test('angle: 0-100 km/h in 1.3-1.6 s; Space climbs ~20 m/s; C sinks at most 8 m/s', () => {
  const f = make(); let t = 0;
  for (let i = 0; i < 300 && !t; i++) { f.step(1 / 60, { forward: 1 }, {}); if (f.speed >= 27.8) t = (i + 1) / 60; }
  assert.ok(t >= 1.3 && t <= 1.6, `0-100 in ${t.toFixed(2)} s`);
  const c = run(make(), { vertical: 1 }, 3);
  assert.ok(Math.abs(c.vel.y - FLIGHT.climbSpeed) < 1 && FLIGHT.climbSpeed >= 18, `climb ${c.vel.y.toFixed(1)}`);
  const d = make(deep, 400); let minVy = 0; run(d, (t2, fl) => { minVy = Math.min(minVy, fl.vel.y); return { vertical: -1 }; }, 4);
  assert.ok(minVy > -FLIGHT.descendSpeed - 0.5, `descent ${minVy.toFixed(1)}`);
});

test('a sagging pack is felt in angle mode: lower cruise and softer punch', () => {
  const full = run(make(), { forward: 1 }, 8), low = run(make(), { forward: 1 }, 8, 1 / 60, { power: 0.65 });
  assert.ok(low.speed < full.speed * 0.85, `cruise ${low.speed.toFixed(1)} vs ${full.speed.toFixed(1)}`);
  const tTo = env => { const f = make(); for (let i = 0; i < 600; i++) { f.step(1 / 60, { forward: 1 }, env); if (f.speed >= 25) return i; } return 600; };
  assert.ok(tTo({ power: 0.65 }) > tTo({}) * 1.15, 'slower punch');
});

test('dives: an inverted power dive beats an unpowered edge-on one; boost raises the angle-mode dive speed', () => {
  const dive = (thr, boost) => {
    const f = make(deep, 4000, { mode: 'acro' });
    for (let i = 0; i < 60 * 25; i++) {
      f.up.set(0, thr ? -1 : 0, thr ? 0 : 1); f.bodyQuat.setFromUnitVectors(new THREE.Vector3(0, 1, 0), f.up);
      f.step(1 / 60, { throttle: thr, boost }, {}); f.boostCharge = 1;
    }
    return f.speed;
  };
  const edge = dive(0, false), inv = dive(1, false), invB = dive(1, true);
  assert.ok(inv > edge && invB > inv, `edge ${edge.toFixed(1)} < inverted ${inv.toFixed(1)} < boosted ${invB.toFixed(1)}`);
  const ang = boost => { const f = make(deep, 4000, { pitch: -1.3 }); run(f, (t, fl) => { fl.boostCharge = 1; return { forward: 1, boost }; }, 12); return f.speed; };
  assert.ok(ang(true) > ang(false) + 3, `angle dive boost ${ang(true).toFixed(1)} vs ${ang(false).toFixed(1)}`);
});

test('C held near the ground with a little W lands: the horizontal speed bleeds and the contact slides to rest', () => {
  const f = make(flat, 10);
  run(f, { forward: 1 }, 3);
  let n = 0, hits = 0;
  while (!f.grounded && n++ < 60 * 12) { f.step(1 / 60, { forward: 0.3, vertical: -1 }, {}); if (f.groundHit) hits++; }
  assert.ok(f.grounded, `landed (${hits} contact steps, speed ${f.speed.toFixed(1)})`);
  assert.ok(n < 60 * 10, `within ${(n / 60).toFixed(1)} s`);
  // a level 5 m/s touchdown slides to rest instead of bouncing along
  const g = make(flat, FLIGHT.clearance + 0.05, { vel: new THREE.Vector3(0, -1, -5) });
  run(g, { vertical: -1 }, 3);
  assert.ok(g.grounded, 'slid to rest');
});

test('acro mouse roll: with acroMouseRoll, mouse X rolls the frame instead of yawing it', () => {
  const y = make(deep, 300, { mode: 'acro' }), r = make(deep, 300, { mode: 'acro' });
  r.acroMouseRoll = true;
  y.step(1 / 60, { throttle: hoverThrottle(), lookYaw: 0.3 }, {}); r.step(1 / 60, { throttle: hoverThrottle(), lookYaw: 0.3 }, {});
  assert.ok(y.tilt < 0.02 && Math.abs(y.yaw) > 0.25, 'yaws');
  assert.ok(r.tilt > 0.25 && r.roll < 0, 'rolls right');
});

// ---------------------------------------------------------------- judge round 2
test('aim reticle: aimDir / aimLead are exposed, the aim leads the nose by at most maxAimLead (0.35 rad)', () => {
  const f = make(); run(f, { forward: 1 }, 4);
  let maxLead = 0;
  run(f, (t, fl) => { maxLead = Math.max(maxLead, fl.aimLead); return { forward: 1, lookYaw: 0.05 }; }, 2);
  assert.equal(FLIGHT.maxAimLead, 0.35);
  assert.ok(maxLead <= 0.35 + 0.02 && maxLead > 0.3, `lead ${maxLead.toFixed(3)}`);
  const want = new THREE.Vector3(-Math.sin(f.aimYaw) * Math.cos(f.aimPitch), Math.sin(f.aimPitch), -Math.cos(f.aimYaw) * Math.cos(f.aimPitch));
  assert.ok(f.aimDir.distanceTo(want) < 1e-9 && Math.abs(f.aimDir.length() - 1) < 1e-9);
  const a = make(deep, 200, { mode: 'acro' }); a.step(1 / 60, { throttle: hoverThrottle() }, {});
  assert.ok(a.aimDir.distanceTo(a.forward) < 1e-9 && a.aimLead === 0, 'acro: the aim is the camera');
});

test('flick: the wanted heading keeps the whole mouse move (90 deg instant or over 0.25 s), no overshoot; 30 deg settles < 0.5 s', () => {
  const ph = f => Math.atan2(-f.vel.x, -f.vel.z);
  const flick = (fwd, total, spread, nose) => {
    const f = make(); run(f, { forward: fwd }, 8);
    const h0 = nose ? f.yaw : ph(f), n = Math.max(1, Math.round(spread * 60)), hist = [];
    let mx = 0;
    for (let i = 0; i < 240; i++) {
      f.step(1 / 60, { forward: fwd, lookYaw: i < n ? -total / n : 0 }, {});
      let h = (nose ? f.yaw : ph(f)) - h0; h -= 2 * Math.PI * Math.round(h / (2 * Math.PI));
      hist.push(h); mx = Math.max(mx, h);
      if (i === 0 && n === 1) assert.ok(f.aimLead <= FLIGHT.maxAimLead + 1e-6 && f.aimPending > total - FLIGHT.maxAimLead - 0.1, 'the reticle is clamped; the rest is pending (chevron)');
    }
    let last = -1; hist.forEach((h, k) => { if (Math.abs(h - total) > 3 * DEGR) last = k; });
    return { final: hist.at(-1) / DEGR, over: (mx - total) / DEGR, settle: (last + 1) / 60 };
  };
  for (const [fwd, spread] of [[1, 0], [1, 0.25], [0, 0], [0, 0.25]]) {
    const r = flick(fwd, Math.PI / 2, spread, fwd === 0);
    assert.ok(Math.abs(r.final - 90) <= 6 && r.over <= 8, `fwd ${fwd} spread ${spread}: final ${r.final.toFixed(1)}, overshoot ${r.over.toFixed(1)}`);
  }
  for (const fwd of [0, 1]) {
    const r = flick(fwd, 30 * DEGR, 0, true);
    assert.ok(r.settle < 0.5 && r.over <= 8, `30 deg correction fwd ${fwd}: nose settles in ${r.settle.toFixed(2)} s`);
  }
  // the pending excess is bounded (no wind-up): a 400 deg jerk turns at most 1.6 rad past the nose
  const f = make(); run(f, { forward: 1 }, 2); f.step(1 / 60, { forward: 1, lookYaw: 7 }, {});
  assert.ok(Math.abs(f.wantYaw - f.yaw) <= FLIGHT.maxAimPending + 1e-6);
});

test('dive: aiming 30 deg down with W bends the path down in < 1.4 s and reaches 45 m/s within 3 s', () => {
  const f = make(deep, 2000); run(f, { forward: 1 }, 8, 1 / 120);
  let tPath = 0, v3 = 0;
  for (let i = 0; i < 120 * 4; i++) {
    f.step(1 / 120, { forward: 1, lookPitch: clamp(-30 * DEGR - f.aimPitch, -0.05, 0.05) }, {});
    if (!tPath && Math.asin(f.vel.y / f.speed) <= -28.5 * DEGR) tPath = (i + 1) / 120;
    if (i === 359) v3 = f.speed;
  }
  assert.ok(tPath > 0 && tPath < 1.4, `path down 30 deg in ${tPath.toFixed(2)} s`);
  assert.ok(v3 >= 45, `speed after 3 s ${v3.toFixed(1)}`);
});

test('assisted C descent stays out of its own prop wash; touches down slowly', () => {
  const f = make(flat, 60); let wash = 0, minVy = 0;
  run(f, (t, fl) => { wash = Math.max(wash, fl.propWash); minVy = Math.min(minVy, fl.vel.y); return { vertical: -1 }; }, 25);
  assert.ok(wash < 0.05, `wash ${wash.toFixed(2)}`);
  assert.ok(minVy > -FLIGHT.washAssistSink, `sink ${minVy.toFixed(1)}`);
  assert.ok(f.grounded, 'landed');
});

test('env inputs are sanitised: NaN / Infinity in power, authority, wind or assist never poison the state', () => {
  const bad = [NaN, Infinity, -Infinity, undefined, null, 'x'];
  for (const mode of ['angle', 'acro']) for (const field of ['power', 'authority', 'wind', 'assist']) for (const v of bad) {
    const f = make(deep, 200, { mode: mode === 'acro' ? 'acro' : undefined });
    const env = {};
    env[field] = field === 'wind' || field === 'assist' ? new THREE.Vector3(v, 0, 0) : v;
    for (let i = 0; i < 120; i++) f.step(1 / 60, mode === 'acro' ? { throttle: 0.5 } : { forward: 0.5 }, env);
    assert.ok([f.pos.x, f.pos.y, f.pos.z, f.vel.x, f.quat.x, f.speed, f.thrust].every(Number.isFinite), `${mode} ${field}=${v}`);
  }
});

test('on the ground in angle mode only climb lifts off: W alone waits on the pad', () => {
  const f = make(flat, 0, { grounded: true }); f.arm();
  run(f, { forward: 1 }, 1);
  assert.ok(f.grounded, 'W alone stays down');
  run(f, { forward: 1, vertical: 1 }, 0.4);
  assert.ok(!f.grounded, 'climb lifts off');
});

test('a saturated angle-mode turn holds 4.2 g for well over 0.6 s (the high-g bonus is reachable)', () => {
  const f = make(); run(f, { forward: 1 }, 6);
  let held = 0, best = 0;
  run(f, (t, fl) => { if (fl.gLoad >= 4.2) { held += 1 / 60; best = Math.max(best, held); } else held = 0; return { forward: 1, lookYaw: 0.05 }; }, 3);
  assert.ok(best > 1, `4.2 g held ${best.toFixed(2)} s`);
});
