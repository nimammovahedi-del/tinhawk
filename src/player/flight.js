// Force-based quadcopter flight model for the player interceptor.
//
// Physics (both modes): the airframe is a rigid body whose only control force is THRUST along its own
// up axis. Every step:
//   a = up * thrust * groundEffect + gravity + drag(v - wind) + rotorDrag + assist
//   - thrust   0 .. thrustToWeight * g (x boostThrust while boosting), scaled by battery power (env.power)
//              and by prop inflow: a prop moving into its own wash at propSpeed makes no thrust, so top
//              speeds come out of the physics instead of a speed clamp.
//   - drag     quadratic on the air-relative velocity; the frame is far draggier flat-on (air along the
//              thrust axis: falling flat, punching straight up) than edge-on (knifing forward in a dive).
//   - rotorDrag the H-force of loaded props sliding edgewise: grows with thrust, so hard pulls bleed speed.
//   - ground effect: extra lift within a metre or two of the surface (floaty, cushioned landings).
// Orientation changes are rate limited (the motors can only rotate the frame so fast).
//
// Two ways to fly the same physics:
//   'angle' (default, mouse friendly): the pilot points the nose (the camera). A flight controller computes
//           the acceleration needed to fly at the throttle's speed setpoint along that direction (plus
//           strafe / climb input, altitude hold hands-off), turns it into a thrust vector, tilts the frame
//           toward it at the frame's rate limit and sets the collective. It never thrusts backward along a
//           path the pilot is throttling down, so dives gain real speed, climbs cost it, and hard turns
//           are limited by thrust to weight (bank and g are real).
//   'acro'  (rate mode, sticks): sticks command body rotation rates, throttle is direct collective, no
//           self-levelling. The camera is fixed to the frame with an uptilt, like a real FPV quad.
//
// Orientation conventions: `quat` is the VIEW (camera-style, forward = local -Z, up = +Y, Euler 'YXZ').
//   yaw   about world Y; turning right DEcreases yaw. forward = (-sin yaw cos pitch, sin pitch, -cos yaw cos pitch)
//   pitch nose up +;  roll + = banked LEFT.
// `bodyQuat` is the airframe (thrust axis = its local +Y), `up` its thrust axis in world space.
import * as THREE from 'three';
import { registerTuning } from '../config.js';
import { clamp, clamp01, lerp, smoothstep, DEG, TAU } from '../core/math.js';
import { LAYOUT } from '../world/layout.js';

export const PHYS = registerTuning('physics', {
  gravity: 9.81,
  thrustToWeight: 4.0,    // max static thrust / weight (no boost)
  boostThrust: 1.7,       // thrust multiplier while boosting (overdrive)
  propSpeed: 70,          // m/s of axial inflow at which the props stop producing thrust
  boostPropSpeed: 115,    // the same while boosting (higher rpm)
  dragEdge: 0.0016,       // 1/m, quadratic drag with the air edge-on to the frame
  dragFlat: 0.012,        // 1/m, quadratic drag with the air along the thrust axis
  rotorDrag: 0.012,       // 1/s per g of thrust, edgewise prop drag
  groundEffect: 0.3,      // extra thrust fraction at the surface
  groundEffectHeight: 1.2,// m, decay height of the ground effect
  idleThrust: 0.05,       // fraction of max thrust the armed motors never go below (air mode)
  spinUpTime: 0.55,       // s from arming until full thrust is available
  motorResponse: 28,      // 1/s, how fast the props reach a new thrust
  maxSpeed: 95,           // safety cap (impulses), physics tops out below it
}, {
  gravity: { min: 1, max: 20, step: 0.01 }, thrustToWeight: { min: 1.2, max: 10, step: 0.05 }, boostThrust: { min: 1, max: 3, step: 0.05 },
  propSpeed: { min: 20, max: 200, step: 1 }, boostPropSpeed: { min: 20, max: 250, step: 1 },
  dragEdge: { min: 0, max: 0.02, step: 0.0001 }, dragFlat: { min: 0, max: 0.06, step: 0.0005 }, rotorDrag: { min: 0, max: 0.1, step: 0.001 },
  groundEffect: { min: 0, max: 1, step: 0.01 }, groundEffectHeight: { min: 0.1, max: 5, step: 0.05 }, idleThrust: { min: 0, max: 0.3, step: 0.005 },
  spinUpTime: { min: 0.05, max: 3, step: 0.05 }, motorResponse: { min: 2, max: 80, step: 1 }, maxSpeed: { min: 30, max: 200, step: 1 },
});

export const FLIGHT = registerTuning('flight', {
  // angle-mode flight controller: speed setpoints (m/s)
  cruiseSpeed: 38,        // full throttle along the nose
  boostSpeed: 62,         // full throttle + boost
  reverseSpeed: 8,
  strafeSpeed: 18,
  climbSpeed: 14,         // Space / C vertical rate
  // controller gains (1/s) and limits (m/s^2)
  accelGain: 2.4,         // speeding up along the path
  brakeGain: 4,           // S: braking along the path
  gripGain: 3.2,          // bending the path toward the nose
  turnBrake: 7,           // max deceleration spent swinging the path round in a turn
  coastGain: 1.1,         // hands off: horizontal speed bleeds off (hover assist)
  coastDecel: 10,
  vertGain: 3,            // hands off: vertical speed hold
  altHoldGain: 1.2,       // 1/s altitude hold when no climb input
  altHoldMax: 4,          // m/s max correction
  altHoldBandDeg: 4,      // nose within this pitch while throttling = level flight, altitude held
  windHold: 0.4,          // 0 = drift with the air mass, 1 = the controller cancels all drift
  maxTiltDeg: 82,         // frame tilt limit in angle mode
  tiltResponse: 16,       // 1/s, frame tilt toward the wanted thrust vector
  maxTiltRate: 10,        // rad/s, frame rotation rate limit
  landSink: 2.2,          // m/s descent allowed at touchdown (C held near the ground)
  landSinkGain: 1.2,      // extra allowed sink per metre of height
  takeoffClimb: 5,        // m/s minimum climb while lifting off with throttle up
  // aiming
  steerResponse: 30,      // 1/s, how quickly the nose follows the aim at full authority
  stickYawRate: 2.6,      // rad/s at full right stick
  stickPitchRate: 2.0,
  maxYawRate: 14,         // rad/s nose rate limit
  maxPitchDeg: 80,
  maxAimLead: 1.2,        // rad, how far the aim may run ahead of a lagging nose
  authorityCurve: 1.6,    // steering speed scales with authority^curve
  minAuthority: 0.06,
  authorityGrip: 0.55,    // at authority 0 the grip is this fraction as strong
  // boost meter (heat / charge)
  boostDrainTime: 4,
  boostRefillTime: 6,
  boostRefillDelay: 0.7,
  // view (angle mode): the horizon rolls with the real bank, the view dips with the frame
  viewRollGain: 0.55,     // fraction of the frame's bank shown in the view
  maxBankDeg: 50,         // view roll limit
  bankResponse: 9,
  viewPitchGain: 0.12,    // fraction of the frame's forward tilt shown as nose-down lean
  maxLeanDeg: 7,
  leanResponse: 6,
  // ground / ceiling
  clearance: 0.25,        // m, height of the frame centre above the surface it sits on (landing gear)
  bounce: 0.3,
  bounceMinSpeed: 5,
  groundFriction: 1.8,    // 1/s sliding friction while in contact
  restSpeed: 1.2,         // m/s below which a contact settles into resting on the ground
  ceilingBand: 30,
  ceilingPush: 3,
  throttleResponse: 8,
}, {
  cruiseSpeed: { min: 10, max: 80, step: 1 }, boostSpeed: { min: 20, max: 120, step: 1 }, reverseSpeed: { min: 0, max: 30, step: 0.5 },
  strafeSpeed: { min: 0, max: 50, step: 0.5 }, climbSpeed: { min: 0, max: 40, step: 0.5 },
  accelGain: { min: 0.2, max: 10, step: 0.1 }, brakeGain: { min: 0.2, max: 15, step: 0.1 }, gripGain: { min: 0.2, max: 12, step: 0.1 },
  turnBrake: { min: 0, max: 40, step: 0.5 }, coastGain: { min: 0, max: 5, step: 0.05 }, coastDecel: { min: 0, max: 40, step: 0.5 },
  vertGain: { min: 0.2, max: 10, step: 0.1 }, altHoldGain: { min: 0, max: 5, step: 0.05 }, altHoldMax: { min: 0, max: 15, step: 0.5 },
  altHoldBandDeg: { min: 0, max: 20, step: 0.5 }, windHold: { min: 0, max: 1, step: 0.05 }, maxTiltDeg: { min: 20, max: 89, step: 1 },
  tiltResponse: { min: 1, max: 60, step: 0.5 }, maxTiltRate: { min: 1, max: 40, step: 0.5 }, landSink: { min: 0.3, max: 10, step: 0.1 },
  landSinkGain: { min: 0, max: 5, step: 0.05 }, takeoffClimb: { min: 0, max: 15, step: 0.5 },
  steerResponse: { min: 1, max: 60, step: 0.5 }, stickYawRate: { min: 0.2, max: 8, step: 0.1 }, stickPitchRate: { min: 0.2, max: 8, step: 0.1 },
  maxYawRate: { min: 1, max: 40, step: 0.5 }, maxPitchDeg: { min: 30, max: 89, step: 1 }, maxAimLead: { min: 0.1, max: 3, step: 0.05 },
  authorityCurve: { min: 0.5, max: 4, step: 0.1 }, minAuthority: { min: 0, max: 0.5, step: 0.01 }, authorityGrip: { min: 0, max: 1, step: 0.05 },
  boostDrainTime: { min: 0.5, max: 20, step: 0.1 }, boostRefillTime: { min: 0.5, max: 30, step: 0.1 }, boostRefillDelay: { min: 0, max: 5, step: 0.05 },
  viewRollGain: { min: 0, max: 1, step: 0.01 }, maxBankDeg: { min: 0, max: 85, step: 1 }, bankResponse: { min: 0.5, max: 30, step: 0.5 },
  viewPitchGain: { min: 0, max: 1, step: 0.01 }, maxLeanDeg: { min: 0, max: 25, step: 0.5 }, leanResponse: { min: 0.5, max: 30, step: 0.5 },
  clearance: { min: 0.05, max: 3, step: 0.05 }, bounce: { min: 0, max: 1, step: 0.05 }, bounceMinSpeed: { min: 0, max: 30, step: 0.5 },
  groundFriction: { min: 0, max: 10, step: 0.1 }, restSpeed: { min: 0.1, max: 5, step: 0.1 },
  ceilingBand: { min: 1, max: 200, step: 1 }, ceilingPush: { min: 0, max: 20, step: 0.1 }, throttleResponse: { min: 0.5, max: 30, step: 0.5 },
});

export const ACRO = registerTuning('acro', {
  rollRate: 9,            // rad/s at full stick (about 515 deg/s)
  pitchRate: 9,
  yawRate: 4.5,
  rateResponse: 22,       // 1/s, how fast the frame reaches the commanded rate
  camTiltDeg: 22,         // FPV camera uptilt on the frame
  mouseGain: 1,           // mouse movement rotates the frame directly (radians per radian of look)
  hoverStick: 0.5,        // throttle stick position that gives hover thrust (throttle curve mid point)
}, {
  rollRate: { min: 1, max: 25, step: 0.1 }, pitchRate: { min: 1, max: 25, step: 0.1 }, yawRate: { min: 0.5, max: 15, step: 0.1 },
  rateResponse: { min: 2, max: 80, step: 1 }, camTiltDeg: { min: 0, max: 50, step: 0.5 }, mouseGain: { min: 0, max: 3, step: 0.05 },
  hoverStick: { min: 0.2, max: 0.8, step: 0.01 },
});

const UP = new THREE.Vector3(0, 1, 0);
// scratch (no per-step allocation)
const _rightH = new THREE.Vector3(), _hdir = new THREE.Vector3(), _vdes = new THREE.Vector3(), _err = new THREE.Vector3();
const _uref = new THREE.Vector3(), _perp = new THREE.Vector3(), _acmd = new THREE.Vector3(), _F = new THREE.Vector3();
const _udes = new THREE.Vector3(), _vrel = new THREE.Vector3(), _vedge = new THREE.Vector3(), _a = new THREE.Vector3();
const _vOld = new THREE.Vector3(), _n = new THREE.Vector3(), _tan = new THREE.Vector3(), _wind = new THREE.Vector3();
const _bx = new THREE.Vector3(), _by = new THREE.Vector3(), _bz = new THREE.Vector3(), _fb = new THREE.Vector3();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _qi = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ'), _ax = new THREE.Vector3();
const AX_X = new THREE.Vector3(1, 0, 0), AX_Y = new THREE.Vector3(0, 1, 0), AX_Z = new THREE.Vector3(0, 0, 1);

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const kRate = (dt, lambda) => 1 - Math.exp(-lambda * dt);

/** Rotate unit vector u toward unit vector target by at most maxStep radians (in place). */
function rotateToward(u, target, maxStep) {
  const d = clamp(u.dot(target), -1, 1), ang = Math.acos(d);
  if (ang < 1e-6) { u.copy(target); return; }
  if (ang <= maxStep) { u.copy(target); return; }
  _q.setFromUnitVectors(u, target);
  _qi.identity().slerp(_q, maxStep / ang);
  u.applyQuaternion(_qi).normalize();
}

/** Throttle stick 0..1 -> thrust fraction 0..1 with the hover point at `stick` (piecewise linear curve). */
export function throttleCurve(t, hoverFrac, stick = 0.5) {
  t = clamp01(t);
  const h = clamp(hoverFrac, 0.02, 0.98), s = clamp(stick, 0.05, 0.95);
  return t < s ? (t / s) * h : h + ((t - s) / (1 - s)) * (1 - h);
}

export function createFlight({ heightAt } = {}) {
  const groundAt = heightAt || (() => 0);
  const hit = { speed: 0, normal: new THREE.Vector3(0, 1, 0) }; // reused groundHit object
  let refillWait = 0, holdY = 0, spool = 0, onPlatform = false;

  /** Floor height at x, z: the surface, raised by any platform (launch pads) covering the point. */
  function floorAt(x, z) {
    let h = groundAt(x, z);
    onPlatform = false;
    const P = f.platforms;
    for (let i = 0; i < P.length; i++) {
      const p = P[i], dx = x - p.x, dz = z - p.z;
      if (dx * dx + dz * dz <= p.r * p.r && p.y > h) { h = p.y; onPlatform = true; }
    }
    return h;
  }
  function normalFrom(x, z, out) {
    if (onPlatform) return out.set(0, 1, 0);
    const e = 2;
    const dx = groundAt(x + e, z) - groundAt(x - e, z), dz = groundAt(x, z + e) - groundAt(x, z - e);
    return out.set(-dx, 2 * e, -dz).normalize();
  }

  const f = {
    pos: new THREE.Vector3(), vel: new THREE.Vector3(),
    quat: new THREE.Quaternion(),           // view (camera) orientation
    bodyQuat: new THREE.Quaternion(),       // airframe orientation
    up: new THREE.Vector3(0, 1, 0),         // thrust axis
    forward: new THREE.Vector3(0, 0, -1),
    yaw: 0, pitch: 0, roll: 0, lean: 0,
    aimYaw: 0, aimPitch: 0,
    yawRate: 0,
    rates: new THREE.Vector3(),             // acro body rates (x pitch, y yaw, z roll) rad/s
    accel: new THREE.Vector3(),             // non-gravity acceleration last step (thrust + aero + assist)
    aero: new THREE.Vector3(),              // aerodynamic acceleration last step
    speed: 0, throttle: 0, thrust: 0, thrustAccel: 0, gLoad: 1, airspeed: 0, aglHint: 0,
    mode: 'angle', armed: false, grounded: false, spool: 0,
    boosting: false, boostCharge: 1, boostLocked: false,
    groundHit: null, authority: 1, power: 1,
    platforms: [],                          // [{ x, z, r, y }] flat discs that act as ground (launch pads)
    floorAt: (x, z) => floorAt(x, z),

    setMode(m) {
      m = m === 'acro' ? 'acro' : 'angle';
      if (m === f.mode) return;
      f.mode = m;
      f.rates.set(0, 0, 0);
      if (m === 'angle') {
        f.aimYaw = f.yaw; f.aimPitch = clamp(f.pitch, -FLIGHT.maxPitchDeg * DEG, FLIGHT.maxPitchDeg * DEG);
        f.pitch = f.aimPitch; holdY = f.pos.y;
      }
    },
    arm() { if (f.armed) return; f.armed = true; spool = 0; f.spool = 0; },
    disarm() { f.armed = false; spool = 0; f.spool = 0; f.boosting = false; },

    reset({ pos, yaw = 0, vel, pitch = 0, grounded = false } = {}) {
      if (pos) f.pos.copy(pos);
      if (vel) f.vel.copy(vel); else f.vel.set(0, 0, 0);
      f.yaw = f.aimYaw = yaw;
      f.pitch = f.aimPitch = pitch;
      f.roll = f.lean = f.yawRate = 0;
      f.rates.set(0, 0, 0);
      f.accel.set(0, 0, 0); f.aero.set(0, 0, 0);
      f.up.set(0, 1, 0);
      f.throttle = 0; f.gLoad = 1;
      f.boosting = false; f.boostCharge = 1; f.boostLocked = false; refillWait = 0;
      f.groundHit = null;
      f.authority = 1; f.power = 1;
      f.grounded = !!grounded;
      if (grounded) { f.armed = false; spool = 0; f.vel.set(0, 0, 0); f.thrustAccel = 0; }
      else { f.armed = true; spool = 1; f.thrustAccel = PHYS.gravity; }
      f.spool = spool;
      f.thrust = f.thrustAccel / (PHYS.thrustToWeight * PHYS.gravity);
      holdY = f.pos.y;
      f.speed = f.vel.length(); f.airspeed = f.speed;
      f.aglHint = f.pos.y - floorAt(f.pos.x, f.pos.z);
      buildBodyFromUp();
      updateView(0);
    },

    applyImpulse(dv) { f.vel.add(dv); f.speed = f.vel.length(); if (dv.y > 0.5 || dv.lengthSq() > 4) f.grounded = false; },

    step(dt, c = {}, env = {}) {
      if (!(dt > 0)) return;
      const T = FLIGHT, P = PHYS, g = P.gravity;
      f.groundHit = null;
      const acro = f.mode === 'acro';

      // ---- control authority (weak radio signal) ---------------------------------------------
      const auth = clamp01(env.authority ?? 1);
      f.authority = auth;
      const authK = Math.max(T.minAuthority, Math.pow(auth, T.authorityCurve));
      const power = clamp(env.power ?? 1, 0.2, 1);
      f.power = power;
      if (env.wind) _wind.copy(env.wind); else _wind.set(0, 0, 0);

      // ---- motors: arming spin-up ----------------------------------------------------------------
      if (f.armed) spool = Math.min(1, spool + dt / Math.max(0.01, P.spinUpTime)); else spool = 0;
      f.spool = spool;

      // ---- boost meter ---------------------------------------------------------------------------
      if (!c.boost) f.boostLocked = false;
      f.boosting = !!c.boost && !f.boostLocked && f.boostCharge > 0 && f.armed && spool >= 1;
      if (f.boosting) {
        f.boostCharge -= dt / T.boostDrainTime;
        refillWait = T.boostRefillDelay;
        if (f.boostCharge <= 0) { f.boostCharge = 0; f.boostLocked = true; }
      } else if (refillWait > 0) refillWait -= dt;
      else f.boostCharge = Math.min(1, f.boostCharge + dt / T.boostRefillTime);

      // ---- available thrust ----------------------------------------------------------------------
      _vrel.subVectors(f.vel, _wind);
      const inflow = Math.max(0, _vrel.dot(f.up));
      const ps = f.boosting ? P.boostPropSpeed : P.propSpeed;
      const fade = clamp01(1 - inflow / Math.max(1, ps));
      const tMaxStatic = P.thrustToWeight * g * (f.boosting ? P.boostThrust : 1);
      const tAvail = f.armed ? tMaxStatic * power * spool * fade : 0;
      const tIdle = f.armed ? P.idleThrust * P.thrustToWeight * g * spool : 0;
      const floorY = floorAt(f.pos.x, f.pos.z);
      const agl = f.pos.y - floorY;

      let thrustCmd = 0;
      if (!acro) thrustCmd = angleController(dt, c, env, T, P, g, authK, tAvail, tIdle, agl);
      else thrustCmd = acroController(dt, c, authK, tAvail, tIdle);

      // motor response
      f.thrustAccel += (thrustCmd - f.thrustAccel) * kRate(dt, P.motorResponse);
      if (!f.armed) f.thrustAccel = 0;

      // ---- sitting on the ground -----------------------------------------------------------------
      if (f.grounded) {
        // the frame rests level on its gear until the thrust lifts it
        const lift = f.thrustAccel - g;           // ground effect does not count: hover thrust stays put
        if (lift <= 0.05 || !f.armed) {
          f.vel.set(0, 0, 0);
          f.pos.y = floorY + T.clearance;
          f.up.lerp(UP, kRate(dt, 10)).normalize();
          if (!acro) buildBodyFromUp(); else levelBodyKeepHeading(dt);
          finish(dt, f.thrustAccel, power);
          return;
        }
        f.grounded = false;
      }

      // ---- forces ---------------------------------------------------------------------------------
      _vrel.subVectors(f.vel, _wind);
      const vr = _vrel.length();
      f.airspeed = vr;
      const ge = 1 + P.groundEffect * Math.exp(-Math.max(0, agl - T.clearance) / Math.max(0.05, P.groundEffectHeight));
      const along = vr > 1e-4 ? _vrel.dot(f.up) / vr : 0;
      const kd = P.dragEdge + (P.dragFlat - P.dragEdge) * along * along;
      f.aero.copy(_vrel).multiplyScalar(-kd * vr);
      _vedge.copy(_vrel).addScaledVector(f.up, -_vrel.dot(f.up));
      f.aero.addScaledVector(_vedge, -P.rotorDrag * f.thrustAccel / g);
      _a.copy(f.up).multiplyScalar(f.thrustAccel * ge).add(f.aero);
      if (env.assist) _a.add(env.assist);
      f.accel.copy(_a);
      const gl = _a.length() / g;
      f.gLoad += (gl - f.gLoad) * kRate(dt, 14);
      _a.y -= g;

      // ---- integrate (trapezoid position) ------------------------------------------------------------
      _vOld.copy(f.vel);
      f.vel.addScaledVector(_a, dt);
      if (f.vel.lengthSq() > P.maxSpeed * P.maxSpeed) f.vel.setLength(P.maxSpeed);
      f.pos.addScaledVector(_vOld, dt * 0.5).addScaledVector(f.vel, dt * 0.5);

      // ---- soft ceiling ----------------------------------------------------------------------------
      const ceil = LAYOUT.ceiling;
      if (f.pos.y > ceil) {
        const over = f.pos.y - ceil;
        f.vel.y -= over * T.ceilingPush * dt;
        if (f.vel.y > 0) f.vel.y *= Math.exp(-dt * over * 0.2);
        if (f.pos.y > ceil + T.ceilingBand) { f.pos.y = ceil + T.ceilingBand; if (f.vel.y > 0) f.vel.y = 0; }
      }

      // ---- surface contact -----------------------------------------------------------------------------
      const floor = floorAt(f.pos.x, f.pos.z) + T.clearance;
      if (f.pos.y < floor) {
        f.pos.y = floor;
        normalFrom(f.pos.x, f.pos.z, _n);
        const into = -f.vel.dot(_n);
        if (into > 0) f.vel.addScaledVector(_n, into * (into > T.bounceMinSpeed ? 1 + T.bounce : 1));
        _tan.copy(f.vel).addScaledVector(_n, -f.vel.dot(_n));
        f.vel.addScaledVector(_tan, -kRate(dt, T.groundFriction));
        hit.speed = Math.max(0, into);
        hit.normal.copy(_n);
        f.groundHit = hit;
        // settle: slow, on a gentle slope, not enough thrust to climb away
        const netUp = f.thrustAccel * ge * f.up.y - g;
        if (f.vel.length() < T.restSpeed && _n.y > 0.75 && (netUp < 0.3 || !f.armed)) {
          f.grounded = true; f.vel.set(0, 0, 0); holdY = f.pos.y;
        }
      }

      finish(dt, f.thrustAccel, power);
    },
  };

  // ---------------------------------------------------------------- angle mode
  function angleController(dt, c, env, T, P, g, authK, tAvail, tIdle, agl) {
    const maxPitch = T.maxPitchDeg * DEG;
    // aim: mouse = absolute angle change, stick = rate
    f.aimYaw -= num(c.lookYaw) + num(c.yawRate) * T.stickYawRate * dt;
    f.aimPitch += num(c.lookPitch) + num(c.pitchRate) * T.stickPitchRate * dt;
    f.aimPitch = clamp(f.aimPitch, -maxPitch, maxPitch);
    f.aimYaw = clamp(f.aimYaw, f.yaw - T.maxAimLead, f.yaw + T.maxAimLead);
    f.aimPitch = clamp(f.aimPitch, f.pitch - T.maxAimLead, f.pitch + T.maxAimLead);
    // the nose follows the aim, rate limited
    const prevYaw = f.yaw;
    const ks = kRate(dt, T.steerResponse * authK), rmax = T.maxYawRate * dt;
    f.yaw += clamp((f.aimYaw - f.yaw) * ks, -rmax, rmax);
    f.pitch += clamp((f.aimPitch - f.pitch) * ks, -rmax, rmax);
    if (f.yaw > Math.PI) { f.yaw -= TAU; f.aimYaw -= TAU; } else if (f.yaw < -Math.PI) { f.yaw += TAU; f.aimYaw += TAU; }
    let dy = f.yaw - prevYaw; if (dy > Math.PI) dy -= TAU; else if (dy < -Math.PI) dy += TAU;
    f.yawRate += (dy / dt - f.yawRate) * kRate(dt, 20);

    const cy = Math.cos(f.yaw), sy = Math.sin(f.yaw), cp = Math.cos(f.pitch), sp = Math.sin(f.pitch);
    f.forward.set(-sy * cp, sp, -cy * cp);
    _rightH.set(cy, 0, -sy);
    _hdir.set(-sy, 0, -cy);

    // ---- velocity setpoint
    let fwd = clamp(num(c.forward), -1, 1);
    if (f.boosting) fwd = 1;
    const strafe = clamp(num(c.strafe), -1, 1), vert = clamp(num(c.vertical), -1, 1);
    _vdes.set(0, 0, 0);
    if (fwd > 0) _vdes.copy(f.forward).multiplyScalar(fwd * (f.boosting ? T.boostSpeed : T.cruiseSpeed));
    else if (fwd < 0) _vdes.copy(_hdir).multiplyScalar(fwd * T.reverseSpeed);
    _vdes.addScaledVector(_rightH, strafe * T.strafeSpeed);
    _vdes.y += vert * T.climbSpeed;
    if (env.wind) _vdes.addScaledVector(env.wind, 1 - T.windHold);
    // altitude hold: level throttling or hands off holds the height it was left at
    const aimed = fwd > 0 && Math.abs(f.pitch) > T.altHoldBandDeg * DEG;
    if (vert !== 0 || aimed || f.grounded) holdY = f.pos.y;
    else _vdes.y += clamp((holdY - f.pos.y) * T.altHoldGain, -T.altHoldMax, T.altHoldMax);
    // landing assist: a commanded descent slows down near the surface (an aimed dive does not)
    if (_vdes.y < 0 && !aimed) {
      const allowed = T.landSink + Math.max(0, agl - 1) * T.landSinkGain;
      _vdes.y = Math.max(_vdes.y, -allowed);
    }
    // takeoff assist: throttling up on the ground climbs off it before going anywhere
    if ((env.launch || f.grounded || agl < 1.5) && (fwd > 0 || vert > 0) && f.armed) _vdes.y = Math.max(_vdes.y, T.takeoffClimb);

    if (f.grounded && !(fwd > 0 || vert > 0)) return f.armed ? tIdle : 0;

    // ---- acceleration command
    _err.subVectors(_vdes, f.vel);
    const gripScale = lerp(T.authorityGrip, 1, authK);
    const speed = f.vel.length();
    if (fwd === 0) {
      const gainH = strafe !== 0 ? T.gripGain * gripScale : T.coastGain;
      _acmd.set(_err.x * gainH, 0, _err.z * gainH);
      const capH = strafe !== 0 ? 1e9 : T.coastDecel, lh = Math.hypot(_acmd.x, _acmd.z);
      if (lh > capH) _acmd.multiplyScalar(capH / lh);
      _acmd.y = _err.y * T.vertGain;
    } else {
      if (speed > 3) _uref.copy(f.vel).divideScalar(speed);
      else if (_vdes.lengthSq() > 1e-6) _uref.copy(_vdes).normalize();
      else _uref.copy(f.forward);
      const eA = _err.dot(_uref);
      _perp.copy(_err).addScaledVector(_uref, -eA);
      const aA = eA * (fwd < 0 && eA < 0 ? T.brakeGain : T.accelGain);
      _acmd.copy(_perp).multiplyScalar(T.gripGain * gripScale).addScaledVector(_uref, aA);
    }
    // thrust vector = wanted acceleration minus gravity minus the drag the frame is feeling
    _F.copy(_acmd); _F.y += g; _F.sub(f.aero);
    if (fwd > 0 && speed > 3) {
      // never thrust backward along a path the pilot is throttling down: dives keep their energy.
      // Swinging the path round a corner may brake a little (turnBrake).
      const vd = _vdes.length();
      const dirErr = vd > 1e-3 ? Math.acos(clamp(_vdes.dot(_uref) / vd, -1, 1)) : 0;
      const floorA = -T.turnBrake * smoothstep(0.3, 0.9, dirErr);
      const Fa = _F.dot(_uref);
      if (Fa < floorA) _F.addScaledVector(_uref, floorA - Fa);
    }
    // limits: no pushing down, frame tilt limit, thrust limit (vertical first)
    if (_F.y < 0) _F.y = 0;
    const tanMax = Math.tan(T.maxTiltDeg * DEG);
    let h = Math.hypot(_F.x, _F.z);
    if (h > _F.y * tanMax) {
      // too much sideways for the available lift direction: tilt to the limit and raise the vertical part
      _F.y = h / tanMax;
    }
    const mag = _F.length();
    if (mag > tAvail && tAvail > 0) {
      if (_F.y >= tAvail) { _F.y = tAvail; _F.x = 0; _F.z = 0; }
      else { const hmax = Math.sqrt(tAvail * tAvail - _F.y * _F.y); h = Math.hypot(_F.x, _F.z); if (h > hmax) { _F.x *= hmax / h; _F.z *= hmax / h; } }
    }
    const fm = _F.length();
    if (fm > 0.3) _udes.copy(_F).divideScalar(fm);
    else {
      // nothing to do (a free dive): knife edge-on into the air with the nose leading
      _udes.copy(UP);
      if (speed > 5) { _udes.addScaledVector(f.vel, -f.vel.y / (speed * speed)); if (_udes.lengthSq() < 0.05) _udes.copy(_hdir).negate(); }
      _udes.normalize();
      if (_udes.y < Math.cos(T.maxTiltDeg * DEG)) { _udes.y = Math.cos(T.maxTiltDeg * DEG); _udes.normalize(); }
    }
    if (!f.grounded) {
      const ang = Math.acos(clamp(f.up.dot(_udes), -1, 1));
      const step = Math.min(ang * kRate(dt, T.tiltResponse * authK), T.maxTiltRate * dt);
      rotateToward(f.up, _udes, Math.max(step, 0));
    }
    buildBodyFromUp();
    // collective: the useful component along the actual thrust axis
    return f.armed ? clamp(_F.dot(f.up), tIdle, Math.max(tIdle, tAvail)) : 0;
  }

  // ---------------------------------------------------------------- acro mode
  function acroController(dt, c, authK, tAvail, tIdle) {
    const A = ACRO;
    const rx = clamp(num(c.pitchRate), -1, 1) * A.pitchRate;          // nose up +
    const ryw = -clamp(num(c.yawRate), -1, 1) * A.yawRate;            // right = negative about +Y
    const rz = -clamp(num(c.rollRate), -1, 1) * A.rollRate;           // right roll = negative about +Z
    const k = kRate(dt, A.rateResponse * authK);
    f.rates.x += (rx - f.rates.x) * k; f.rates.y += (ryw - f.rates.y) * k; f.rates.z += (rz - f.rates.z) * k;
    if (!f.grounded) {
      // body-frame rotation this step (rates) plus direct mouse rotation
      const lp = num(c.lookPitch) * A.mouseGain * Math.max(0.3, authK), ly = -num(c.lookYaw) * A.mouseGain * Math.max(0.3, authK);
      _ax.set(f.rates.x * dt + lp, f.rates.y * dt + ly, f.rates.z * dt);
      const ang = _ax.length();
      if (ang > 1e-9) { _q2.setFromAxisAngle(_ax.divideScalar(ang), ang); f.bodyQuat.multiply(_q2).normalize(); }
      f.up.copy(AX_Y).applyQuaternion(f.bodyQuat);
    }
    // collective: absolute throttle (stick) or keys around the hover point
    let t = c.throttle;
    if (!(typeof t === 'number' && Number.isFinite(t))) t = clamp01(0.5 + 0.5 * clamp(num(c.forward) + num(c.vertical), -1, 1));
    if (f.boosting) t = 1;
    const hover = 1 / Math.max(1.01, PHYS.thrustToWeight);
    const frac = throttleCurve(t, hover, A.hoverStick);
    return f.armed ? Math.max(tIdle, frac * tAvail) : 0;
  }

  /** Airframe orientation from the thrust axis and the nose heading (angle mode). */
  function buildBodyFromUp() {
    _fb.set(-Math.sin(f.yaw), 0, -Math.cos(f.yaw));
    _fb.addScaledVector(f.up, -_fb.dot(f.up));
    if (_fb.lengthSq() < 1e-6) _fb.set(0, 0, -1).applyQuaternion(f.bodyQuat).addScaledVector(f.up, -0.0);
    _fb.normalize();
    _bx.crossVectors(_fb, f.up).normalize();   // right
    _bz.copy(_fb).negate();
    _m.makeBasis(_bx, f.up, _bz);
    f.bodyQuat.setFromRotationMatrix(_m);
  }
  /** Acro on the ground: level the frame, keep its heading. */
  function levelBodyKeepHeading() {
    _fb.set(0, 0, -1).applyQuaternion(f.bodyQuat); _fb.y = 0;
    if (_fb.lengthSq() < 1e-6) _fb.set(-Math.sin(f.yaw), 0, -Math.cos(f.yaw));
    _fb.normalize();
    const yaw = Math.atan2(-_fb.x, -_fb.z);
    f.up.set(0, 1, 0);
    const keep = f.yaw; f.yaw = yaw; buildBodyFromUp(); f.yaw = keep;
  }

  function finish(dt, thrustAccel, power) {
    const P = PHYS, T = FLIGHT;
    f.speed = f.vel.length();
    _vrel.subVectors(f.vel, _wind);
    f.airspeed = _vrel.length();
    if (f.grounded) { f.gLoad += (1 - f.gLoad) * kRate(dt, 14); f.accel.set(0, 0, 0); }
    f.thrust = clamp01(thrustAccel / (P.thrustToWeight * P.gravity));
    f.throttle = clamp01(f.throttle + (f.thrust - f.throttle) * kRate(dt, T.throttleResponse));
    f.aglHint = f.pos.y - floorAt(f.pos.x, f.pos.z);
    updateView(dt);
  }

  /** View quaternion and the yaw / pitch / roll / forward fields. */
  function updateView(dt) {
    const T = FLIGHT;
    if (f.mode === 'acro') {
      _q2.setFromAxisAngle(AX_X, ACRO.camTiltDeg * DEG);
      f.quat.copy(f.bodyQuat).multiply(_q2);
      _euler.setFromQuaternion(f.quat, 'YXZ');
      const prevYaw = f.yaw;
      f.pitch = _euler.x; f.yaw = _euler.y; f.roll = _euler.z; f.lean = 0;
      f.aimYaw = f.yaw; f.aimPitch = clamp(f.pitch, -T.maxPitchDeg * DEG, T.maxPitchDeg * DEG);
      f.forward.set(0, 0, -1).applyQuaternion(f.quat);
      if (dt > 0) { let dy = f.yaw - prevYaw; if (dy > Math.PI) dy -= TAU; else if (dy < -Math.PI) dy += TAU; f.yawRate += (dy / dt - f.yawRate) * kRate(dt, 20); }
      return;
    }
    // angle: view = the aimed nose, rolled with a share of the frame's real bank and dipped with its tilt
    const cy = Math.cos(f.yaw), sy = Math.sin(f.yaw);
    const ur = f.up.x * cy - f.up.z * sy;                 // up toward the right
    const uf = -f.up.x * sy - f.up.z * cy;                // up toward the nose (= nose down tilt)
    // bank is felt about the flight path when moving (a carving turn), about the nose when hovering
    const hs = Math.hypot(f.vel.x, f.vel.z), w = smoothstep(4, 12, hs);
    let urv = ur;
    if (w > 0) urv = (f.up.x * -f.vel.z + f.up.z * f.vel.x) / hs;   // up toward the right of the path
    const bank = Math.atan2(lerp(ur, urv, w), Math.max(1e-3, f.up.y));  // + = banked right
    const tilt = Math.atan2(uf, Math.max(1e-3, f.up.y));  // + = nose down
    const maxBank = T.maxBankDeg * DEG, maxLean = T.maxLeanDeg * DEG;
    const rollT = maxBank > 0 ? maxBank * Math.tanh((-bank * T.viewRollGain) / maxBank) : 0;
    const leanT = clamp(-tilt * T.viewPitchGain, -maxLean, maxLean);
    if (dt > 0) {
      f.roll += (rollT - f.roll) * kRate(dt, T.bankResponse);
      f.lean += (leanT - f.lean) * kRate(dt, T.leanResponse);
    } else { f.roll = rollT; f.lean = leanT; }
    _euler.set(f.pitch + f.lean, f.yaw, f.roll, 'YXZ');
    f.quat.setFromEuler(_euler);
    const cp = Math.cos(f.pitch);
    f.forward.set(-sy * cp, Math.sin(f.pitch), -cy * cp);
  }

  f.reset({ pos: new THREE.Vector3(0, 0, 0) });
  return f;
}
