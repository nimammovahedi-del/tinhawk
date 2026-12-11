// Arcade "angle mode" flight model for the player interceptor.
//
// The player aims the nose (mouse = direct angle change, stick = rate). Velocity does NOT snap to
// the nose: every step we build a *commanded velocity* (throttle along the nose + strafe + climb +
// wind) and let the real velocity converge toward it with exponential damping. The convergence is
// split relative to the CURRENT velocity direction:
//   - the "along" part (speeding up / slowing down) uses thrust (accelTau, capped by accel) when
//     speeding up, and either a gentle coast (coastTau, momentum) or a hard brake when slowing;
//   - the "perpendicular" part (bending the path toward the nose) is the grip (gripTau, capped by
//     gripAccel). Grip is looser while boosting, so hard boosted turns drift and carve.
// All rates use 1 - exp(-dt / tau), so the result is near frame-rate independent.
//
// Orientation: camera-style quaternion (forward = local -Z, up = +Y), Euler order 'YXZ'.
//   yaw   rotation about world Y; forward = (-sin yaw * cos pitch, sin pitch, -cos yaw * cos pitch).
//         Turning right DEcreases yaw (three.js convention, same as LAYOUT.pads[].yaw).
//   pitch nose up is +.
//   roll  three.js Euler Z: + = banked LEFT (counter-clockwise as seen from behind).
import * as THREE from 'three';
import { registerTuning } from '../config.js';
import { clamp, clamp01, lerp, DEG, TAU } from '../core/math.js';
import { LAYOUT } from '../world/layout.js';

export const FLIGHT = registerTuning('flight', {
  // speeds (m/s)
  cruiseSpeed: 38,        // full throttle top speed
  boostSpeed: 62,         // full throttle + boost
  reverseSpeed: 8,        // holding brake eventually backs up this fast
  strafeSpeed: 20,
  climbSpeed: 16,         // Space / Ctrl vertical rate
  maxSpeed: 95,           // absolute cap (dives, impulses)
  // speeding up along the path
  accel: 30,              // m/s^2 thrust cap at cruise
  boostAccel: 48,         // m/s^2 thrust cap while boosting
  accelTau: 0.38,         // s, how fast speed approaches the target once under the cap
  // slowing down along the path
  coastTau: 0.85,         // s, throttle released: momentum bleeds off (hover assist)
  brakeTau: 0.2,          // s, brake (S) is much harder
  brakeAccel: 75,         // m/s^2 cap for any slowing
  // bending the path toward the nose (grip)
  gripTau: 0.34,          // s, at cruise. Lower = more FPS-like, higher = more ice
  boostGripTau: 0.62,     // s, looser while boosting so hard turns drift
  gripAccel: 80,          // m/s^2 cap on lateral acceleration (~8 g)
  // gravity feel: target speed scales with nose pitch while throttling
  diveGain: 0.4,          // straight down at full throttle = +40 % target speed
  climbCost: 0.3,         // straight up = -30 %
  // steering
  steerResponse: 30,      // 1/s, how quickly the nose follows the aim at full authority
  stickYawRate: 2.6,      // rad/s at full right stick
  stickPitchRate: 2.0,    // rad/s
  maxPitchDeg: 80,
  maxAimLead: 1.2,        // rad, how far the aim may run ahead of a lagging nose (low authority)
  authorityCurve: 1.6,    // steering speed scales with authority^curve
  minAuthority: 0.06,
  authorityGrip: 0.55,    // at authority 0 the grip is this fraction as strong
  // boost meter
  boostDrainTime: 4,      // s of continuous boost from full to empty
  boostRefillTime: 6,     // s from empty to full
  boostRefillDelay: 0.7,  // s after boosting before refill starts
  // visual bank / lean (in quat, not in `forward`)
  maxBankDeg: 55,
  bankYawGain: 0.5,       // rad of bank per rad/s of yaw rate
  bankAccelGain: 0.9,     // rad of bank per g of lateral acceleration
  bankSlipGain: 0.2,      // rad of bank per (lateral speed / cruise)
  bankResponse: 7,        // 1/s smoothing
  leanGain: 0.012,        // rad of nose-down lean per m/s^2 of forward acceleration
  maxLeanDeg: 7,
  leanResponse: 5,
  // terrain / ceiling
  clearance: 1.2,         // m above heightAt
  bounce: 0.35,           // restitution on firm contact
  bounceMinSpeed: 5,      // m/s into the ground before it bounces instead of sliding
  groundFriction: 1.8,    // 1/s tangential slowdown while in contact
  ceilingBand: 30,        // m above LAYOUT.ceiling where the push-down grows to a hard stop
  ceilingPush: 3,         // 1/s^2 spring per metre above the ceiling
  windInfluence: 1,       // how strongly env.wind (m/s air velocity) drags the drone along
  throttleResponse: 6,
}, {
  cruiseSpeed: { min: 10, max: 80, step: 1 }, boostSpeed: { min: 20, max: 120, step: 1 },
  reverseSpeed: { min: 0, max: 30, step: 0.5 }, strafeSpeed: { min: 0, max: 50, step: 0.5 },
  climbSpeed: { min: 0, max: 40, step: 0.5 }, maxSpeed: { min: 30, max: 200, step: 1 },
  accel: { min: 2, max: 120, step: 1 }, boostAccel: { min: 2, max: 150, step: 1 },
  accelTau: { min: 0.05, max: 2, step: 0.01 }, coastTau: { min: 0.1, max: 5, step: 0.05 },
  brakeTau: { min: 0.05, max: 2, step: 0.01 }, brakeAccel: { min: 5, max: 200, step: 1 },
  gripTau: { min: 0.05, max: 2, step: 0.01 }, boostGripTau: { min: 0.05, max: 3, step: 0.01 },
  gripAccel: { min: 5, max: 250, step: 1 },
  diveGain: { min: 0, max: 1.5, step: 0.05 }, climbCost: { min: 0, max: 0.9, step: 0.05 },
  steerResponse: { min: 1, max: 60, step: 0.5 }, stickYawRate: { min: 0.2, max: 8, step: 0.1 },
  stickPitchRate: { min: 0.2, max: 8, step: 0.1 }, maxPitchDeg: { min: 30, max: 89, step: 1 },
  maxAimLead: { min: 0.1, max: 3, step: 0.05 }, authorityCurve: { min: 0.5, max: 4, step: 0.1 },
  minAuthority: { min: 0, max: 0.5, step: 0.01 }, authorityGrip: { min: 0, max: 1, step: 0.05 },
  boostDrainTime: { min: 0.5, max: 20, step: 0.1 }, boostRefillTime: { min: 0.5, max: 30, step: 0.1 },
  boostRefillDelay: { min: 0, max: 5, step: 0.05 },
  maxBankDeg: { min: 0, max: 85, step: 1 }, bankYawGain: { min: 0, max: 2, step: 0.02 },
  bankAccelGain: { min: 0, max: 3, step: 0.05 }, bankSlipGain: { min: 0, max: 2, step: 0.02 },
  bankResponse: { min: 0.5, max: 30, step: 0.5 }, leanGain: { min: 0, max: 0.05, step: 0.001 },
  maxLeanDeg: { min: 0, max: 25, step: 0.5 }, leanResponse: { min: 0.5, max: 30, step: 0.5 },
  clearance: { min: 0.2, max: 5, step: 0.1 }, bounce: { min: 0, max: 1, step: 0.05 },
  bounceMinSpeed: { min: 0, max: 30, step: 0.5 }, groundFriction: { min: 0, max: 10, step: 0.1 },
  ceilingBand: { min: 1, max: 200, step: 1 }, ceilingPush: { min: 0, max: 20, step: 0.1 },
  windInfluence: { min: 0, max: 2, step: 0.05 }, throttleResponse: { min: 0.5, max: 30, step: 0.5 },
});

const UP = new THREE.Vector3(0, 1, 0);
// scratch (no per-step allocation)
const _right = new THREE.Vector3(), _cmd = new THREE.Vector3(), _err = new THREE.Vector3();
const _u = new THREE.Vector3(), _perp = new THREE.Vector3(), _dv = new THREE.Vector3();
const _vOld = new THREE.Vector3(), _n = new THREE.Vector3(), _tan = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const kTau = (dt, tau) => 1 - Math.exp(-dt / Math.max(1e-4, tau));
const kRate = (dt, lambda) => 1 - Math.exp(-lambda * dt);

export function createFlight({ heightAt } = {}) {
  const groundAt = heightAt || (() => 0);
  const hit = { speed: 0, normal: new THREE.Vector3(0, 1, 0) }; // reused groundHit object

  // Surface normal from the supplied height function (central differences).
  function normalFrom(x, z, out) {
    const e = 2;
    const dx = groundAt(x + e, z) - groundAt(x - e, z), dz = groundAt(x, z + e) - groundAt(x, z - e);
    return out.set(-dx, 2 * e, -dz).normalize();
  }

  const f = {
    pos: new THREE.Vector3(), vel: new THREE.Vector3(),
    quat: new THREE.Quaternion(),
    forward: new THREE.Vector3(0, 0, -1),
    yaw: 0, pitch: 0, roll: 0, lean: 0,
    aimYaw: 0, aimPitch: 0,          // where the player is asking the nose to be (nose lags at low authority)
    yawRate: 0,                      // rad/s of the nose, smoothed (left +)
    accel: new THREE.Vector3(),      // m/s^2 produced by the flight model last step (no assist/impulses)
    speed: 0, throttle: 0,
    boosting: false, boostCharge: 1,
    boostLocked: false,              // true after the meter ran dry until the boost button is released
    groundHit: null,
    authority: 1,

    reset({ pos, yaw = 0, vel, pitch = 0 } = {}) {
      if (pos) f.pos.copy(pos);
      if (vel) f.vel.copy(vel); else f.vel.set(0, 0, 0);
      f.yaw = f.aimYaw = yaw;
      f.pitch = f.aimPitch = pitch;
      f.roll = f.lean = f.yawRate = 0;
      f.accel.set(0, 0, 0);
      f.throttle = 0;
      f.boosting = false; f.boostCharge = 1; f.boostLocked = false; refillWait = 0;
      f.groundHit = null;
      f.authority = 1;
      f.speed = f.vel.length();
      updateOrientation();
    },

    applyImpulse(dv) { f.vel.add(dv); f.speed = f.vel.length(); },

    step(dt, c = {}, env = {}) {
      if (!(dt > 0)) return;
      const T = FLIGHT;
      f.groundHit = null;

      // ---- control authority (weak radio signal) --------------------------------------------
      // Steering response is scaled by authority^curve: at 0.3 the nose lags ~0.25 s behind the
      // aim and the grip is softer, so it feels sluggish but you can still fly.
      const auth = clamp01(env.authority ?? 1);
      f.authority = auth;
      const authK = Math.max(T.minAuthority, Math.pow(auth, T.authorityCurve));

      // ---- aim (mouse = absolute angle change, stick = rate) -------------------------------
      const maxPitch = T.maxPitchDeg * DEG;
      f.aimYaw -= num(c.lookYaw) + num(c.yawRate) * T.stickYawRate * dt;      // right is +
      f.aimPitch += num(c.lookPitch) + num(c.pitchRate) * T.stickPitchRate * dt; // nose up is +
      f.aimPitch = clamp(f.aimPitch, -maxPitch, maxPitch);
      // never let the aim run away from a lagging nose
      f.aimYaw = clamp(f.aimYaw, f.yaw - T.maxAimLead, f.yaw + T.maxAimLead);
      f.aimPitch = clamp(f.aimPitch, f.pitch - T.maxAimLead, f.pitch + T.maxAimLead);

      const prevYaw = f.yaw;
      const ks = kRate(dt, T.steerResponse * authK);
      f.yaw += (f.aimYaw - f.yaw) * ks;
      f.pitch += (f.aimPitch - f.pitch) * ks;
      // keep yaw bounded (aim moves with it so the difference is preserved)
      if (f.yaw > Math.PI) { f.yaw -= TAU; f.aimYaw -= TAU; }
      else if (f.yaw < -Math.PI) { f.yaw += TAU; f.aimYaw += TAU; }
      let dy = f.yaw - prevYaw; if (dy > Math.PI) dy -= TAU; else if (dy < -Math.PI) dy += TAU;
      f.yawRate += (dy / dt - f.yawRate) * kRate(dt, 20);

      const cy = Math.cos(f.yaw), sy = Math.sin(f.yaw), cp = Math.cos(f.pitch), sp = Math.sin(f.pitch);
      f.forward.set(-sy * cp, sp, -cy * cp);
      _right.set(cy, 0, -sy);   // horizontal right

      // ---- boost meter -----------------------------------------------------------------------
      // Hold to boost; drains in boostDrainTime. Once it runs dry the button must be released
      // before boost works again, so holding Shift on an empty meter does nothing.
      if (!c.boost) f.boostLocked = false;
      f.boosting = !!c.boost && !f.boostLocked && f.boostCharge > 0;
      if (f.boosting) {
        f.boostCharge -= dt / T.boostDrainTime;
        refillWait = T.boostRefillDelay;
        if (f.boostCharge <= 0) { f.boostCharge = 0; f.boostLocked = true; }
      } else if (refillWait > 0) {
        refillWait -= dt;
      } else {
        f.boostCharge = Math.min(1, f.boostCharge + dt / T.boostRefillTime);
      }

      // ---- commanded velocity ----------------------------------------------------------------
      let fwd = clamp(num(c.forward), -1, 1);
      if (f.boosting) fwd = 1;                                  // boost implies full throttle
      const strafe = clamp(num(c.strafe), -1, 1), vert = clamp(num(c.vertical), -1, 1);
      let tgt;
      if (fwd >= 0) {
        // diving with throttle gains speed, climbing costs some (gravity feel without stalls)
        const pitchFactor = 1 + T.diveGain * Math.max(0, -sp) - T.climbCost * Math.max(0, sp);
        tgt = fwd * (f.boosting ? T.boostSpeed : T.cruiseSpeed) * pitchFactor;
      } else {
        tgt = fwd * T.reverseSpeed;
      }
      _cmd.copy(f.forward).multiplyScalar(tgt)
        .addScaledVector(_right, strafe * T.strafeSpeed)
        .addScaledVector(UP, vert * T.climbSpeed);
      if (env.wind) _cmd.addScaledVector(env.wind, T.windInfluence);

      // ---- converge velocity toward the command ---------------------------------------------
      _vOld.copy(f.vel);
      _err.subVectors(_cmd, f.vel);
      const speed0 = f.vel.length();
      // reference direction: where we are going (or where we want to go when nearly stopped)
      if (speed0 > 1) _u.copy(f.vel).divideScalar(speed0);
      else if (_cmd.lengthSq() > 1e-6) _u.copy(_cmd).normalize();
      else _u.copy(f.forward);
      const eAlong = _err.dot(_u);
      _perp.copy(_err).addScaledVector(_u, -eAlong);

      // along the path: thrust when speeding up, coast or brake when slowing
      let tau, cap;
      if (eAlong > 0) { tau = T.accelTau; cap = f.boosting ? T.boostAccel : T.accel; }
      else if (fwd < 0) { tau = T.brakeTau; cap = T.brakeAccel; }
      else { tau = T.coastTau; cap = T.brakeAccel; }
      const dAlong = clamp(eAlong * kTau(dt, tau), -cap * dt, cap * dt);

      // across the path: grip. Weaker at low authority, looser while boosting.
      const gripScale = lerp(T.authorityGrip, 1, authK);
      const gTau = (f.boosting ? T.boostGripTau : T.gripTau) / Math.max(0.05, gripScale);
      _dv.copy(_perp).multiplyScalar(kTau(dt, gTau));
      const maxPerp = T.gripAccel * gripScale * dt;
      if (_dv.lengthSq() > maxPerp * maxPerp) _dv.setLength(maxPerp);
      _dv.addScaledVector(_u, dAlong);

      f.vel.add(_dv);
      f.accel.copy(_dv).divideScalar(dt);

      // external accelerations
      if (env.assist) f.vel.addScaledVector(env.assist, dt);
      if (f.vel.lengthSq() > T.maxSpeed * T.maxSpeed) f.vel.setLength(T.maxSpeed);

      // ---- integrate (trapezoid for better dt independence) ---------------------------------
      f.pos.addScaledVector(_vOld, dt * 0.5).addScaledVector(f.vel, dt * 0.5);

      // ---- soft ceiling ----------------------------------------------------------------------
      const ceil = LAYOUT.ceiling;
      if (f.pos.y > ceil) {
        const over = f.pos.y - ceil;
        f.vel.y -= over * T.ceilingPush * dt;
        if (f.vel.y > 0) f.vel.y *= Math.exp(-dt * over * 0.2);
        if (f.pos.y > ceil + T.ceilingBand) { f.pos.y = ceil + T.ceilingBand; if (f.vel.y > 0) f.vel.y = 0; }
      }

      // ---- terrain contact -------------------------------------------------------------------
      // Never below ground + clearance. Shallow contact slides, firm contact bounces softly.
      const floor = groundAt(f.pos.x, f.pos.z) + T.clearance;
      if (f.pos.y < floor) {
        f.pos.y = floor;
        normalFrom(f.pos.x, f.pos.z, _n);
        const into = -f.vel.dot(_n);              // speed toward the surface
        if (into > 0) f.vel.addScaledVector(_n, into * (into > T.bounceMinSpeed ? 1 + T.bounce : 1));
        // tangential scrub
        _tan.copy(f.vel).addScaledVector(_n, -f.vel.dot(_n));
        f.vel.addScaledVector(_tan, -kRate(dt, T.groundFriction));
        hit.speed = Math.max(0, into);
        hit.normal.copy(_n);
        f.groundHit = hit;
      }

      f.speed = f.vel.length();

      // ---- visual bank and lean ----------------------------------------------------------------
      // Bank follows the nose's yaw rate (scaled by how fast we move: hovering pivots stay flat)
      // plus the sideways acceleration the grip is producing, like a real quad tilting into its
      // acceleration. Positive roll = left bank.
      const spdK = clamp(f.speed / T.cruiseSpeed, 0.25, 1.3);
      const latAcc = f.accel.dot(_right);           // m/s^2, + = accelerating to the right
      const slip = f.vel.dot(_right) / T.cruiseSpeed;
      const maxBank = T.maxBankDeg * DEG;
      const bankTarget = clamp(
        T.bankYawGain * f.yawRate * spdK - T.bankAccelGain * (latAcc / 9.81) - T.bankSlipGain * slip,
        -maxBank, maxBank);
      f.roll += (bankTarget - f.roll) * kRate(dt, T.bankResponse);

      // Lean: nose dips while gaining speed, lifts while braking (from the along-path change only,
      // so a steady carving turn does not tilt the view).
      const maxLean = T.maxLeanDeg * DEG;
      const fAcc = dAlong / dt;
      f.lean += (clamp(-fAcc * T.leanGain, -maxLean, maxLean) - f.lean) * kRate(dt, T.leanResponse);

      const thr = f.boosting ? 1 : Math.max(Math.abs(fwd), 0.6 * Math.abs(strafe), 0.6 * Math.abs(vert), 0.12);
      f.throttle = clamp01(f.throttle + (thr - f.throttle) * kRate(dt, T.throttleResponse));

      updateOrientation();
    },
  };

  let refillWait = 0;

  function updateOrientation() {
    _euler.set(f.pitch + f.lean, f.yaw, f.roll, 'YXZ');
    f.quat.setFromEuler(_euler);
    const cp = Math.cos(f.pitch);
    f.forward.set(-Math.sin(f.yaw) * cp, Math.sin(f.pitch), -Math.cos(f.yaw) * cp);
  }

  updateOrientation();
  return f;
}
