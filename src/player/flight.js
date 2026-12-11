// Force-based quadcopter flight model for the player interceptor (a tamed 5-inch freestyle quad).
//
// Physics (every mode): the airframe is a rigid body whose only control force is THRUST along its own
// up axis. Every step:
//   a = up * thrust * groundEffect + gravity + drag(v - wind) + rotorDrag + assist
//   - thrust   0 .. thrustToWeight * g (x boostThrust while boosting), scaled by battery power (env.power)
//              and by prop inflow: props moving into their own wash at propSpeed make no thrust, so top
//              speeds come out of the physics instead of a speed clamp.
//   - drag     quadratic on the air-relative velocity; the frame is far draggier flat-on (air along the
//              thrust axis: falling flat, punching straight up) than edge-on (knifing forward in a dive).
//   - rotorDrag the H-force of loaded props sliding edgewise: grows with thrust, so hard pulls bleed speed.
//   - ground effect: extra lift within a metre or two of the surface (cushioned landings).
//   - prop wash: sinking fast through your own wash at low airspeed shakes the frame and costs authority.
// Attitude changes are rate limited but independent of thrust (air mode: full authority at zero throttle,
// so throttle-cut dives, flips and split-S work).
//
// Ways to fly the same physics:
//   'angle' (default, mouse friendly): the pilot points the nose. A flight controller computes the
//           acceleration needed to fly at the throttle's speed setpoint along that direction (strafe / climb
//           input, altitude hold hands-off), turns it into a thrust vector, tilts the frame toward it at the
//           frame's rate limit and sets the collective. It never thrusts backward along a path the pilot is
//           throttling down, so dives gain real speed, climbs cost it, turns are limited by thrust to
//           weight. The view is the nose carrying a share of the frame's bank, and dipping / rearing up while
//           the frame accelerates / brakes (settling back as the speed stabilises, as camera uptilt does).
//   'angle' + rigid (f.rigid, game.settings.rigidCam): classic self-levelling angle mode with the camera
//           fixed to the frame: mouse X / yaw stick = yaw rate, mouse Y and W / S = pitch tilt target,
//           A / D / roll stick = roll tilt target, collective from the throttle.
//   'acro'  (rate mode, sticks): sticks command body rotation rates (actual-rates curve), throttle is direct
//           collective, no self-levelling. The camera is fixed to the frame with an uptilt.
//
// Orientation conventions: `quat` is the VIEW (camera-style, forward = local -Z, up = +Y, Euler 'YXZ').
//   yaw   about world Y; turning right DEcreases yaw. forward = (-sin yaw cos pitch, sin pitch, -cos yaw cos pitch)
//   pitch nose up +;  roll + = banked LEFT.
// `bodyQuat` is the airframe (thrust axis = its local +Y), `up` its thrust axis in world space.
import * as THREE from 'three';
import { registerTuning } from '../config.js';
import { clamp, clamp01, lerp, smoothstep, DEG, TAU } from '../core/math.js';
import { LAYOUT } from '../world/layout.js';
import { TRAITS } from './traits.js';

export const PHYS = registerTuning('physics', {
  gravity: 9.81,
  thrustToWeight: 5.0,    // max static thrust / weight
  boostThrust: 1.3,       // thrust multiplier while boosting (6.5 : 1)
  throttleExpo: 1.45,     // thrust = throttle ^ expo (hover throttle about 33 %)
  descentPropScale: 3,    // axial flow from a powered descent (inverted dive) fades thrust this much more slowly
  propSpeed: 50,          // m/s of axial inflow at which the props stop producing thrust
  boostPropSpeed: 125,    // the same while boosting (higher rpm)
  dragEdge: 0.0024,       // 1/m, quadratic drag edge-on (unpowered vertical dive tops out near 62 m/s)
  dragFlat: 0.009,        // 1/m, quadratic drag with the air along the thrust axis
  rotorDrag: 0.02,        // 1/s per g of thrust, edgewise prop drag
  groundEffect: 0.3,      // extra thrust fraction at the surface
  groundEffectHeight: 1.2,// m, decay height of the ground effect
  idleThrust: 0.045,      // fraction of max thrust the armed motors never go below (air mode)
  spinUpTime: 0.3,        // s from arming until full thrust is available
  motorResponse: 20,      // 1/s (time constant 50 ms)
  washSink: 3,            // m/s sink into your own wash where prop wash starts
  washAirspeed: 6,        // m/s of edgewise airspeed that blows the wash away
  washWobbleDeg: 3.5,     // attitude wobble amplitude in full prop wash
  washAuthority: 0.25,    // fraction of control authority lost in full prop wash
  maxSpeed: 95,           // safety cap (impulses); the physics tops out below it
}, {
  gravity: { min: 1, max: 20, step: 0.01 }, thrustToWeight: { min: 1.2, max: 12, step: 0.05 }, boostThrust: { min: 1, max: 3, step: 0.05 },
  throttleExpo: { min: 1, max: 3, step: 0.05 }, propSpeed: { min: 20, max: 200, step: 1 }, descentPropScale: { min: 1, max: 6, step: 0.1 }, boostPropSpeed: { min: 20, max: 250, step: 1 },
  dragEdge: { min: 0, max: 0.02, step: 0.00005 }, dragFlat: { min: 0, max: 0.06, step: 0.0005 }, rotorDrag: { min: 0, max: 0.1, step: 0.001 },
  groundEffect: { min: 0, max: 1, step: 0.01 }, groundEffectHeight: { min: 0.1, max: 5, step: 0.05 }, idleThrust: { min: 0, max: 0.3, step: 0.005 },
  spinUpTime: { min: 0.05, max: 3, step: 0.05 }, motorResponse: { min: 2, max: 80, step: 1 },
  washSink: { min: 0.5, max: 10, step: 0.1 }, washAirspeed: { min: 1, max: 20, step: 0.5 }, washWobbleDeg: { min: 0, max: 15, step: 0.1 },
  washAuthority: { min: 0, max: 0.9, step: 0.01 }, maxSpeed: { min: 30, max: 200, step: 1 },
});

export const FLIGHT = registerTuning('flight', {
  // angle-mode flight controller: speed setpoints (m/s)
  cruiseSpeed: 38,        // full throttle along the nose
  boostSpeed: 60,         // full throttle + boost
  reverseSpeed: 8,
  strafeSpeed: 18,
  climbSpeed: 20,         // Space vertical rate
  descendSpeed: 6,        // C: assisted descent rate cap (kept below the prop-wash sink, see washAssistSink)
  washAssistSink: 6.5,    // m/s: an assisted (C) descent slower than this stays out of its own wash
  // controller gains (1/s) and limits (m/s^2)
  accelGain: 3.2,         // speeding up along the path
  brakeGain: 4,           // S: braking along the path
  gripGain: 3.2,          // bending the path toward the nose
  turnBleed: 4.5,         // m/s^2 a hard carve bleeds (rotor drag at full thrust): sustained turns lose speed
  turnBrake: 3,           // max deceleration spent swinging the path round a sharp turn
  coastGain: 1.1,         // hands off: horizontal speed bleeds off (hover assist)
  coastDecel: 10,
  vertGain: 3,            // hands off: vertical speed hold
  altHoldGain: 1.2,       // 1/s altitude hold when no climb input
  altHoldMax: 4,          // m/s max correction
  altHoldBandDeg: 4,      // nose within this pitch while throttling = level flight, altitude held
  windHold: 0.4,          // 0 = drift with the air mass, 1 = the controller cancels all drift
  maxTiltDeg: 70,         // frame tilt limit for speeding up / braking (angle mode)
  boostTiltDeg: 76,       // the same while boosting
  turnTiltDeg: 80,        // tilt limit when banking into a turn
  rigidTiltDeg: 55,       // rigid angle mode: pitch / roll target limit
  tiltResponse: 7,        // 1/s self-level / tilt response (time constant about 0.14 s)
  maxTiltRate: 11.7,      // rad/s frame rotation rate limit (670 deg/s)
  landSink: 0.6,          // m/s descent allowed at touchdown (C held near the ground): a butter landing
  landZone: 5,            // m: below this, descending, the controller feathers (tilt cap, soft response)
  landTiltDeg: 12,        // tilt cap while feathering a landing
  landTiltSoft: 0.35,     // tilt response factor while feathering
  landFinalSink: 2.5,     // m/s descent target inside landFinalZone
  landFinalZone: 3,
  landDecel: 1.6,         // m/s^2: the allowed sink grows as sqrt(2 a h) above the ground (it can always stop in time)
  takeoffClimb: 5,        // m/s minimum climb while lifting off with throttle up
  launchHold: 28,         // m above the pad the climb-out holds at least
  launchClimb: 16,        // m/s max altitude-hold climb during the climb-out
  launchLook: 220,        // m along the heading scanned for terrain / obstacles during the climb-out
  launchMargin: 12,       // m above the highest thing found there
  launchHandover: 60,     // m from the pad before a climb / descend key hands the height back to the pilot
  launchMaxTime: 6,       // s: the climb-out hold ends after this anyway
  floorLook: 1.2,         // s ahead the hands-off altitude hold looks for rising ground (angle mode)
  floorMargin: 6,         // m above terrain / obstacles there that the hold never goes below
  diveAimDeg: 20,         // aim this far below the horizon: the frame may thrust downward
  diveThrust: 0.65,       // ... up to this fraction of the thrust available (at cruise the inflow has already cut it)
  diveSpeedup: 0.45,      // a nose-down W raises the speed setpoint by up to this fraction (gravity helps)
  pathOffMinDeg: 40,      // the nose may lead the flight path by this much at speed (no over-steer decoupling)
  pathOffSpeedLo: 8, pathOffSpeedHi: 25,   // m/s: the limit blends from 180 deg (slow) to pathOffMinDeg (fast)
  landBleed: 2.5,         // 1/s: horizontal speed bleed while C is held near the ground
  slideSpeed: 6,          // m/s: a ground contact slower than this (and level) slides to rest
  slideTiltDeg: 20,
  slideFriction: 5,       // 1/s friction while sliding to rest
  powerSpeedShare: 0.6,   // share of cruise / boost speed and acceleration that scales with battery power
  diveBoost: 0.5,         // boosting in a steep aimed dive raises the speed setpoint by this fraction
  // aiming
  steerResponse: 30,      // 1/s, how quickly the nose follows the aim at full authority
  stickYawRate: 2.6,      // rad/s at full right stick
  stickPitchRate: 2.0,
  maxYawRate: 3.8,        // rad/s nose / frame yaw rate limit (about 218 deg/s)
  maxPitchRate: 6,        // rad/s nose pitch rate limit
  maxPitchDeg: 80,
  maxAimLead: 0.35, maxAimPending: 1.6,       // rad, how far the aim may run ahead of a lagging nose (shown as the aim reticle)
  authorityCurve: 1.6,    // steering speed scales with authority^curve
  minAuthority: 0.06,
  authorityGrip: 0.55,    // at authority 0 the grip is this fraction as strong
  // boost meter (heat / charge)
  boostDrainTime: 4,
  boostRefillTime: 6,
  boostRefillDelay: 0.7,
  // view (angle mode): the horizon rolls with the real bank, the view dips with acceleration
  viewRollGain: 0.65,     // fraction of the frame's bank shown in the view
  maxBankDeg: 70,         // view roll limit
  bankResponse: 10,
  viewPitchGain: 0.6,     // fraction of a CHANGE in the frame's tilt shown as dip / rear-up
  leanSettle: 1.1,        // s, the view settles back as the speed stabilises
  maxLeanDeg: 14,
  leanResponse: 8,
  // ground / ceiling
  clearance: 0.25,        // m, height of the frame centre above the surface it sits on (landing gear)
  bounce: 0.3,
  bounceMinSpeed: 5,
  groundFriction: 1.8,    // 1/s sliding friction while in contact
  restSpeed: 1.2,         // m/s below which a contact settles into resting on the ground
  ceilingBand: 30,
  ceilingPush: 3,
  ceilingMaxG: 2,         // g, the ceiling push never exceeds this
  throttleResponse: 8,
}, {
  cruiseSpeed: { min: 10, max: 80, step: 1 }, boostSpeed: { min: 20, max: 120, step: 1 }, reverseSpeed: { min: 0, max: 30, step: 0.5 },
  strafeSpeed: { min: 0, max: 50, step: 0.5 }, climbSpeed: { min: 0, max: 40, step: 0.5 }, descendSpeed: { min: 1, max: 30, step: 0.5 },
  launchHold: { min: 0, max: 80, step: 0.5 }, launchClimb: { min: 0, max: 40, step: 0.5 }, launchLook: { min: 0, max: 500, step: 10 }, launchMargin: { min: 0, max: 40, step: 0.5 },
  launchHandover: { min: 0, max: 300, step: 5 }, launchMaxTime: { min: 0, max: 20, step: 0.5 }, floorLook: { min: 0, max: 4, step: 0.1 }, floorMargin: { min: 0, max: 30, step: 0.5 },
  diveAimDeg: { min: 0, max: 80, step: 1 }, diveThrust: { min: 0, max: 1, step: 0.05 }, diveSpeedup: { min: 0, max: 1.5, step: 0.05 }, washAssistSink: { min: 0, max: 20, step: 0.5 },
  landZone: { min: 0, max: 20, step: 0.5 }, landTiltDeg: { min: 2, max: 60, step: 1 }, landTiltSoft: { min: 0.05, max: 1, step: 0.05 }, landFinalSink: { min: 0.3, max: 10, step: 0.1 }, landFinalZone: { min: 0, max: 15, step: 0.5 }, pathOffMinDeg: { min: 10, max: 180, step: 1 },
  pathOffSpeedLo: { min: 0, max: 40, step: 0.5 }, pathOffSpeedHi: { min: 1, max: 60, step: 0.5 }, landBleed: { min: 0, max: 10, step: 0.1 },
  slideSpeed: { min: 0, max: 20, step: 0.5 }, slideTiltDeg: { min: 0, max: 60, step: 1 }, slideFriction: { min: 0, max: 20, step: 0.5 },
  powerSpeedShare: { min: 0, max: 1, step: 0.05 }, diveBoost: { min: 0, max: 2, step: 0.05 },
  accelGain: { min: 0.2, max: 10, step: 0.1 }, brakeGain: { min: 0.2, max: 15, step: 0.1 }, gripGain: { min: 0.2, max: 12, step: 0.1 },
  turnBrake: { min: 0, max: 40, step: 0.5 }, coastGain: { min: 0, max: 5, step: 0.05 }, coastDecel: { min: 0, max: 40, step: 0.5 },
  vertGain: { min: 0.2, max: 10, step: 0.1 }, altHoldGain: { min: 0, max: 5, step: 0.05 }, altHoldMax: { min: 0, max: 15, step: 0.5 },
  altHoldBandDeg: { min: 0, max: 20, step: 0.5 }, windHold: { min: 0, max: 1, step: 0.05 },
  maxTiltDeg: { min: 20, max: 89, step: 1 }, boostTiltDeg: { min: 20, max: 89, step: 1 }, turnTiltDeg: { min: 20, max: 89, step: 1 }, rigidTiltDeg: { min: 10, max: 89, step: 1 },
  tiltResponse: { min: 1, max: 60, step: 0.5 }, maxTiltRate: { min: 1, max: 40, step: 0.5 }, turnBleed: { min: 0, max: 12, step: 0.25 }, landSink: { min: 0.3, max: 10, step: 0.1 },
  landDecel: { min: 0.2, max: 8, step: 0.1 }, takeoffClimb: { min: 0, max: 15, step: 0.5 },
  steerResponse: { min: 1, max: 60, step: 0.5 }, stickYawRate: { min: 0.2, max: 8, step: 0.1 }, stickPitchRate: { min: 0.2, max: 8, step: 0.1 },
  maxYawRate: { min: 1, max: 40, step: 0.1 }, maxPitchRate: { min: 1, max: 40, step: 0.1 }, maxPitchDeg: { min: 30, max: 89, step: 1 }, maxAimLead: { min: 0.1, max: 3, step: 0.05 }, maxAimPending: { min: 0.2, max: 3.2, step: 0.05 },
  authorityCurve: { min: 0.5, max: 4, step: 0.1 }, minAuthority: { min: 0, max: 0.5, step: 0.01 }, authorityGrip: { min: 0, max: 1, step: 0.05 },
  boostDrainTime: { min: 0.5, max: 20, step: 0.1 }, boostRefillTime: { min: 0.5, max: 30, step: 0.1 }, boostRefillDelay: { min: 0, max: 5, step: 0.05 },
  viewRollGain: { min: 0, max: 1, step: 0.01 }, maxBankDeg: { min: 0, max: 85, step: 1 }, bankResponse: { min: 0.5, max: 30, step: 0.5 },
  viewPitchGain: { min: 0, max: 1.5, step: 0.01 }, leanSettle: { min: 0.1, max: 5, step: 0.05 }, maxLeanDeg: { min: 0, max: 40, step: 0.5 }, leanResponse: { min: 0.5, max: 30, step: 0.5 },
  clearance: { min: 0.05, max: 3, step: 0.05 }, bounce: { min: 0, max: 1, step: 0.05 }, bounceMinSpeed: { min: 0, max: 30, step: 0.5 },
  groundFriction: { min: 0, max: 10, step: 0.1 }, restSpeed: { min: 0.1, max: 5, step: 0.1 },
  ceilingBand: { min: 1, max: 200, step: 1 }, ceilingPush: { min: 0, max: 20, step: 0.1 }, ceilingMaxG: { min: 0.2, max: 10, step: 0.1 }, throttleResponse: { min: 0.5, max: 30, step: 0.5 },
});

export const ACRO = registerTuning('acro', {
  rollRate: 11.7,         // rad/s at full stick (670 deg/s)
  pitchRate: 11.7,
  yawRate: 7,             // 400 deg/s
  centerRate: 4.9,        // rad/s per unit stick at the centre before expo (with 0.3 stick expo: about 195 deg/s)
  yawCenterRate: 4.3,
  rateResponse: 25,       // 1/s, how fast the frame reaches the commanded rate
  camTiltDeg: 25,         // FPV camera uptilt on the frame (game.settings.uptilt overrides)
  mouseGain: 1,           // mouse movement rotates the frame directly (radians per radian of look)
  substepHz: 240,         // acro / rigid: the step is split into sub-steps of at most 1/substepHz s (frame-rate independence)
}, {
  substepHz: { min: 60, max: 960, step: 10 },
  rollRate: { min: 1, max: 25, step: 0.1 }, pitchRate: { min: 1, max: 25, step: 0.1 }, yawRate: { min: 0.5, max: 15, step: 0.1 },
  centerRate: { min: 0.5, max: 15, step: 0.1 }, yawCenterRate: { min: 0.5, max: 15, step: 0.1 },
  rateResponse: { min: 2, max: 80, step: 1 }, camTiltDeg: { min: 0, max: 60, step: 0.5 }, mouseGain: { min: 0, max: 3, step: 0.05 },
});

/** Throttle stick 0..1 that holds a hover (thrust fraction 1 / thrustToWeight). */
export function hoverThrottle() {
  return Math.pow(1 / Math.max(1.01, PHYS.thrustToWeight), 1 / Math.max(0.2, PHYS.throttleExpo));
}
/** Actual-rates style curve: centre sensitivity c, max rate m, stick x in -1..1. */
export const rateCurve = (x, c, m) => c * x + Math.max(0, m - c) * x * x * x;

const UP = new THREE.Vector3(0, 1, 0);
// scratch (no per-step allocation)
const _rightH = new THREE.Vector3(), _hdir = new THREE.Vector3(), _vdes = new THREE.Vector3(), _err = new THREE.Vector3();
const _uref = new THREE.Vector3(), _perp = new THREE.Vector3(), _acmd = new THREE.Vector3(), _F = new THREE.Vector3();
const _udes = new THREE.Vector3(), _vrel = new THREE.Vector3(), _vedge = new THREE.Vector3(), _a = new THREE.Vector3();
const _vOld = new THREE.Vector3(), _n = new THREE.Vector3(), _tan = new THREE.Vector3(), _wind = new THREE.Vector3();
const _bx = new THREE.Vector3(), _bz = new THREE.Vector3(), _fb = new THREE.Vector3(), _hd = new THREE.Vector3();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _qi = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ'), _ax = new THREE.Vector3();
const AX_X = new THREE.Vector3(1, 0, 0), AX_Y = new THREE.Vector3(0, 1, 0);

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const kRate = (dt, lambda) => 1 - Math.exp(-lambda * dt);

/** Rotate unit vector u toward unit vector target by at most maxStep radians (in place). */
function rotateToward(u, target, maxStep) {
  const ang = Math.acos(clamp(u.dot(target), -1, 1));
  if (ang < 1e-6 || ang <= maxStep) { u.copy(target); return; }
  if (Math.PI - ang < 1e-4) { _ax.set(1, 0, 0); if (Math.abs(u.x) > 0.9) _ax.set(0, 0, 1); _ax.cross(u).normalize(); _qi.setFromAxisAngle(_ax, maxStep); u.applyQuaternion(_qi).normalize(); return; }
  _q.setFromUnitVectors(u, target);
  _qi.identity().slerp(_q, maxStep / ang);
  u.applyQuaternion(_qi).normalize();
}

export function createFlight({ heightAt } = {}) {
  const groundAt = heightAt || (() => 0);
  const hit = { speed: 0, normal: new THREE.Vector3(0, 1, 0) }; // reused groundHit object
  const _cs = {};                                                // reused sub-step control object
  const _hitN = new THREE.Vector3();
  let refillWait = 0, holdY = 0, spool = 0, onPlatform = false, tiltSlow = 0, washT = 0;
  let rigPitch = 0, rigRoll = 0, kbThrottle = -1, holdClimb = 0, floorRise = false;
  // climb-out after a pad launch (angle mode): hold a safe height until the pilot takes over
  const guard = { on: false, x: 0, z: 0, y: 0, t: 0, recheck: 0, top: -1e9 };
  /** highest thing (terrain, obstacle, building) at x, z that a drone at height refY would hit */
  const topAt = (x, z, refY) => (f.groundTop ? f.groundTop(x, z, refY) : groundAt(x, z));

  /** Floor height at x, z: the surface, raised by any platform (launch pads) covering the point, and by
   *  landable tops (roofs, the bridge deck) below the drone when the player provides f.solidTop. */
  function floorAt(x, z) {
    let h = groundAt(x, z);
    onPlatform = false;
    if (f.solidTop) { const st = f.solidTop(x, z, f.pos.y + 1.5); if (st > h) { h = st; onPlatform = true; } }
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
    aimYaw: 0, aimPitch: 0,                 // the aim reticle: the pilot's wanted heading, clamped to maxAimLead around the nose
    wantYaw: 0, wantPitch: 0,               // the pilot's full wanted heading (unclamped; excess bounded at maxAimPending)
    aimPending: 0,                          // rad of wanted turn beyond the reticle (HUD chevron when > 0)
    yawRate: 0,
    rates: new THREE.Vector3(),             // acro body rates (x pitch, y yaw, z roll) rad/s
    accel: new THREE.Vector3(),             // non-gravity acceleration last step (thrust + aero + assist)
    aero: new THREE.Vector3(),              // aerodynamic acceleration last step
    speed: 0, throttle: 0, thrust: 0, thrustAccel: 0, collective: 0, gLoad: 1, airspeed: 0, aglHint: 0,
    tilt: 0,                                // rad, frame tilt from level
    propWash: 0,                            // 0..1
    mode: 'angle', rigid: false, armed: false, grounded: false, spool: 0,
    ratesScale: 1,                          // game.settings.rates
    acroMouseRoll: false,                   // game.settings.acroMouseRoll: mouse X rolls instead of yaws in acro
    camTiltDeg: null,                       // game.settings.uptilt (null = ACRO.camTiltDeg)
    boosting: false, boostCharge: 1, boostLocked: false,
    groundHit: null, authority: 1, power: 1,
    limp: 1,                                // airframe trait 'limp': top speed and agility factor (set by the player)
    drainMul: 1,                            // airframe trait 'wing': battery drain factor (glide / wallow), read by the battery
    wallow: 0,                              // airframe trait 'wing': 0..1 how deep below the transition speed it is
    aimDir: new THREE.Vector3(0, 0, -1),    // world-space aim direction (angle mode: the aim reticle; else = forward)
    aimLead: 0,                             // rad between the aim and the nose
    climbOut: false,                        // the post-launch climb-out hold is active
    groundTop: null,                        // optional (x, z, refY) -> top of terrain / obstacles / buildings (set by the player)
    solidTop: null,                         // optional (x, z, refY) -> landable floor height from tops below refY (set by the player)
    platforms: [],                          // [{ x, z, r, y }] flat discs that act as ground (launch pads)
    floorAt: (x, z) => floorAt(x, z),

    setMode(m) {
      m = m === 'acro' ? 'acro' : 'angle';
      if (m === f.mode) return;
      f.mode = m;
      onStyleChange();
    },
    setRigid(on) { on = !!on; if (on === f.rigid) return; f.rigid = on; onStyleChange(); },
    arm() { if (f.armed) return; f.armed = true; spool = 0; f.spool = 0; },
    disarm() { f.armed = false; spool = 0; f.spool = 0; f.boosting = false; },

    reset({ pos, yaw = 0, vel, pitch = 0, grounded = false } = {}) {
      if (pos) f.pos.copy(pos);
      if (vel) f.vel.copy(vel); else f.vel.set(0, 0, 0);
      f.yaw = f.aimYaw = f.wantYaw = yaw;
      f.pitch = f.aimPitch = f.wantPitch = pitch; f.aimPending = 0;
      f.roll = f.lean = f.yawRate = 0;
      f.rates.set(0, 0, 0);
      f.accel.set(0, 0, 0); f.aero.set(0, 0, 0);
      f.up.set(0, 1, 0);
      f.throttle = 0; f.gLoad = 1; f.propWash = 0; f.tilt = 0; tiltSlow = 0; rigPitch = 0; rigRoll = 0; kbThrottle = -1;
      f.boosting = false; f.boostCharge = 1; f.boostLocked = false; refillWait = 0;
      f.groundHit = null;
      f.authority = 1; f.power = 1; guard.on = false; f.climbOut = false;
      f.grounded = !!grounded;
      if (grounded) { f.armed = false; spool = 0; f.vel.set(0, 0, 0); f.thrustAccel = 0; f.pos.y = floorAt(f.pos.x, f.pos.z) + FLIGHT.clearance; }
      else { f.armed = true; spool = 1; f.thrustAccel = PHYS.gravity; }
      f.spool = spool;
      f.thrust = f.thrustAccel / (PHYS.thrustToWeight * PHYS.gravity);
      f.collective = f.armed ? hoverThrottle() : 0;
      holdY = f.pos.y;
      f.speed = f.vel.length(); f.airspeed = f.speed;
      f.aglHint = f.pos.y - floorAt(f.pos.x, f.pos.z);
      buildBodyFromUp(f.yaw);
      if (f.mode === 'acro' || f.rigid) {
        // a rigid camera starts level, pitched by the requested amount
        _q2.setFromAxisAngle(AX_X, pitch);
        f.bodyQuat.multiply(_q2);
        f.up.copy(AX_Y).applyQuaternion(f.bodyQuat);
      }
      updateView(0);
    },

    /** Angle mode: hold this altitude (hands off / level throttle), climbing at up to `climb` m/s to it. */
    holdAltitude(y, climb = 0) { holdY = y; holdClimb = climb; },
    /** Angle mode: after a pad launch, climb out to a safe height (see launchHold .. launchMaxTime). */
    startClimbOut(padPos) {
      guard.on = true; guard.x = padPos.x; guard.z = padPos.z; guard.y = padPos.y; guard.t = 0; guard.recheck = 0; guard.top = -1e9;
      f.climbOut = true;
    },

    applyImpulse(dv) { f.vel.add(dv); f.speed = f.vel.length(); if (dv.y > 0.5 || dv.lengthSq() > 4) f.grounded = false; },

    step(dt, c = {}, env = {}) {
      if (!(dt > 0)) return;
      const style = f.mode === 'acro' || f.rigid ? 1 : 0;
      const n = style ? Math.min(32, Math.ceil(dt * Math.max(60, ACRO.substepHz) - 1e-6)) : 1;
      if (n <= 1) { stepCore(dt, c || {}, env || {}); return; }
      // acro / rigid: integrate the rate controller and the frame in short sub-steps so the attitude
      // (and so the thrust direction) does not depend on the frame rate. Mouse deltas are split evenly.
      c = c || {}; env = env || {};
      for (const k in _cs) _cs[k] = undefined;
      for (const k in c) _cs[k] = c[k];
      _cs.lookYaw = num(c.lookYaw) / n; _cs.lookPitch = num(c.lookPitch) / n;
      let hitSpeed = -1; const h = dt / n;
      for (let i = 0; i < n; i++) {
        stepCore(h, _cs, env);
        if (f.groundHit) { if (f.groundHit.speed > hitSpeed) { hitSpeed = f.groundHit.speed; _hitN.copy(f.groundHit.normal); } }
      }
      if (hitSpeed >= 0) { hit.speed = hitSpeed; hit.normal.copy(_hitN); f.groundHit = hit; }
    },
  };

  function stepCore(dt, c, env) {
    {
      const T = FLIGHT, P = PHYS, g = P.gravity;
      f.groundHit = null;
      const style = f.mode === 'acro' ? 2 : f.rigid ? 1 : 0;

      // ---- control authority (weak radio signal, prop wash) ------------------------------------
      const envAuth = Number.isFinite(env.authority) ? env.authority : 1;
      const auth = clamp01(envAuth) * (1 - P.washAuthority * f.propWash);
      f.authority = auth;
      const authK = Math.max(T.minAuthority, Math.pow(auth, T.authorityCurve));
      const power = clamp(Number.isFinite(env.power) ? env.power : 1, 0.2, 1);
      f.power = power;
      const w = env.wind;
      if (w && Number.isFinite(w.x) && Number.isFinite(w.y) && Number.isFinite(w.z)) _wind.copy(w); else _wind.set(0, 0, 0);

      // ---- motors: arming spin-up ----------------------------------------------------------------
      if (f.armed) spool = Math.min(1, spool + dt / Math.max(0.01, P.spinUpTime)); else spool = 0;
      f.spool = spool;

      // ---- boost meter ---------------------------------------------------------------------------
      if (!c.boost) f.boostLocked = false;
      f.boosting = !!c.boost && !f.boostLocked && f.boostCharge > 0 && f.armed && spool >= 1 && !f.grounded;
      if (f.boosting) {
        f.boostCharge -= dt / T.boostDrainTime;
        refillWait = T.boostRefillDelay;
        if (f.boostCharge <= 0) { f.boostCharge = 0; f.boostLocked = true; }
      } else if (refillWait > 0) refillWait -= dt;
      else f.boostCharge = Math.min(1, f.boostCharge + dt / T.boostRefillTime);

      // ---- available thrust ----------------------------------------------------------------------
      _vrel.subVectors(f.vel, _wind);
      const inflow = Math.max(0, _vrel.dot(f.up));
      // flow from a powered descent (thrust pointing down, moving down) costs less than a climb's
      const vrl = _vrel.length(), down = vrl > 1 && inflow > 0 ? clamp01(-_vrel.y / vrl) : 0;
      const ps = (f.boosting ? P.boostPropSpeed : P.propSpeed) * lerp(1, P.descentPropScale, down);
      const fade = clamp01(1 - inflow / Math.max(1, ps));
      const tMaxStatic = P.thrustToWeight * g * (f.boosting ? P.boostThrust : 1);
      // spinning up: the props only reach idle; full thrust once spooled
      const tIdle = f.armed ? P.idleThrust * P.thrustToWeight * g * spool : 0;
      let tAvail = f.armed ? (spool >= 1 ? tMaxStatic * power * fade : tIdle) : 0;
      const floorY = floorAt(f.pos.x, f.pos.z);
      const agl = f.pos.y - floorY;
      if (TRAITS.wing) tAvail = wingStep(tAvail, agl); else { f.drainMul = 1; f.wallow = 0; }

      let thrustCmd;
      if (style === 0) {
        thrustCmd = angleController(dt, c, env, T, g, authK, tAvail, tIdle, agl);
        // a commanded descent allows for ground effect (else the cushion holds it a centimetre up)
        if (num(c.vertical) < 0) thrustCmd = Math.max(tIdle, thrustCmd / (1 + P.groundEffect * Math.exp(-Math.max(0, agl - T.clearance) / Math.max(0.05, P.groundEffectHeight))));
      }
      else { thrustCmd = rateController(dt, c, authK, tAvail, tIdle, style); f.aimDir.copy(f.forward); f.aimLead = 0; guard.on = false; f.climbOut = false; }

      // motor response
      f.thrustAccel += (thrustCmd - f.thrustAccel) * kRate(dt, P.motorResponse);
      if (!f.armed) f.thrustAccel = 0;

      // ---- sitting on the ground -----------------------------------------------------------------
      if (f.grounded) {
        // the frame rests level on its gear until the thrust (without ground effect) lifts it
        if (f.thrustAccel - g <= 0.05 || !f.armed) {
          f.vel.set(0, 0, 0);
          f.pos.y = floorY + T.clearance;
          levelOnGround(dt);
          f.propWash = 0;
          finish(dt, f.thrustAccel);
          return;
        }
        f.grounded = false;
      }

      // ---- prop wash: sinking into your own wash at low airspeed -----------------------------------
      _vrel.subVectors(f.vel, _wind);
      const sink = -_vrel.dot(f.up);
      _vedge.copy(_vrel).addScaledVector(f.up, sink);
      const assistedSink = style === 0 && num(c.vertical) < 0 && sink < T.washAssistSink;
      const washTarget = f.armed && !assistedSink ? smoothstep(P.washSink * 0.8, P.washSink * 1.8, sink) * (1 - smoothstep(P.washAirspeed * 0.6, P.washAirspeed * 1.3, _vedge.length())) : 0;
      f.propWash += (washTarget - f.propWash) * kRate(dt, 6);
      if (f.propWash > 0.01) {
        washT += dt;
        const a = P.washWobbleDeg * DEG * f.propWash;
        _ax.set(Math.sin(washT * TAU * 7.3) + 0.5 * Math.sin(washT * TAU * 9.7 + 1.3), 0, Math.sin(washT * TAU * 8.1 + 2.1) + 0.5 * Math.sin(washT * TAU * 6.3));
        // rate of the wobble angle: d/dt (a * sin) ~ a * w; apply as a small rotation this step
        _ax.multiplyScalar(a * TAU * 7.5 * dt * 0.5);
        const ang = _ax.length();
        if (ang > 1e-9) { _q2.setFromAxisAngle(_ax.divideScalar(ang), ang); f.bodyQuat.multiply(_q2).normalize(); f.up.copy(AX_Y).applyQuaternion(f.bodyQuat); }
      }

      // ---- forces ---------------------------------------------------------------------------------
      _vrel.subVectors(f.vel, _wind);
      const vr = _vrel.length();
      const ge = 1 + P.groundEffect * Math.exp(-Math.max(0, agl - T.clearance) / Math.max(0.05, P.groundEffectHeight));
      const along = vr > 1e-4 ? _vrel.dot(f.up) / vr : 0;
      const kd = P.dragEdge + (P.dragFlat - P.dragEdge) * along * along;
      f.aero.copy(_vrel).multiplyScalar(-kd * vr);
      _vedge.copy(_vrel).addScaledVector(f.up, -_vrel.dot(f.up));
      f.aero.addScaledVector(_vedge, -P.rotorDrag * f.thrustAccel / g);
      _a.copy(f.up).multiplyScalar(f.thrustAccel * ge).add(f.aero);
      f.accel.copy(_a);
      f.gLoad += (_a.length() / g - f.gLoad) * kRate(dt, 14);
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
        f.vel.y -= Math.min(over * T.ceilingPush, T.ceilingMaxG * g) * dt;   // a firm push, capped (no slingshot)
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
        // slow and level: a landing that slides to rest (no bounce, firm friction)
        const sliding = _tan.length() < T.slideSpeed && f.up.y > Math.cos(T.slideTiltDeg * DEG) && f.thrustAccel < g * 1.1;
        if (sliding && into > 0 && f.vel.dot(_n) > 0) f.vel.addScaledVector(_n, -f.vel.dot(_n));
        f.vel.addScaledVector(_tan, -kRate(dt, sliding ? T.slideFriction : T.groundFriction));
        hit.speed = Math.max(0, into);
        hit.normal.copy(_n);
        f.groundHit = hit;
        // settle: slow, on a gentle slope, not enough thrust to climb away
        if (f.vel.length() < (sliding ? T.restSpeed * 1.5 : T.restSpeed) && _n.y > 0.75 && (f.thrustAccel - g < 0.3 || !f.armed)) {
          f.grounded = true; f.vel.set(0, 0, 0); holdY = f.pos.y;
        }
      }

      finish(dt, f.thrustAccel);
    }
  }

  // airframe trait 'wing' (flying wing tailsitter): glide above the transition speed, wallow below it in the air
  function wingStep(tAvail, agl) {
    const W = TRAITS.wing, hs = Math.hypot(f.vel.x, f.vel.z);
    const glide = smoothstep(W.transition, W.transition * 1.25, f.airspeed);
    const wal = f.grounded || f.climbOut ? 0 : (1 - smoothstep(W.transition * 0.6, W.transition, hs)) * smoothstep(W.hoverAgl, W.hoverAgl * 1.6, agl);
    f.wallow = wal;
    f.drainMul = lerp(lerp(1, W.glideDrain, glide), W.wallowDrain, wal);
    return tAvail * lerp(1, W.wallowThrust, wal);
  }

  function onStyleChange() {
    f.rates.set(0, 0, 0);
    if (f.mode === 'angle' && !f.rigid) {
      f.aimYaw = f.wantYaw = f.yaw; f.aimPitch = f.wantPitch = clamp(f.pitch, -FLIGHT.maxPitchDeg * DEG, FLIGHT.maxPitchDeg * DEG);
      f.pitch = f.aimPitch; f.aimPending = 0; holdY = f.pos.y;
    } else {
      // rigid camera: start the rigid / rate controller from the frame as it is
      rigPitch = 0; rigRoll = 0;
    }
    updateView(0);
  }

  // ---------------------------------------------------------------- angle mode (follow the nose)
  function angleController(dt, c, env, T, g, authK, tAvail, tIdle, agl) {
    const maxPitch = T.maxPitchDeg * DEG;
    // aim: mouse = absolute angle change, stick = rate
    // the pilot's wanted heading keeps every bit of input (a fast flick is not thrown away); only the
    // excess beyond the nose is bounded (maxAimPending) so it cannot wind up forever
    const pend = T.maxAimPending;
    f.wantYaw -= num(c.lookYaw) + num(c.yawRate) * T.stickYawRate * dt;
    f.wantPitch += num(c.lookPitch) + num(c.pitchRate) * T.stickPitchRate * dt;
    f.wantPitch = clamp(f.wantPitch, -maxPitch, maxPitch);
    f.wantYaw = clamp(f.wantYaw, f.yaw - pend, f.yaw + pend);
    f.wantPitch = clamp(f.wantPitch, f.pitch - pend, f.pitch + pend);
    // the reticle (and what the nose chases) is the wanted heading clamped to maxAimLead around the nose
    f.aimYaw = clamp(f.wantYaw, f.yaw - T.maxAimLead, f.yaw + T.maxAimLead);
    f.aimPitch = clamp(f.wantPitch, f.pitch - T.maxAimLead, f.pitch + T.maxAimLead);
    // the nose (and the frame's heading) follows the aim, rate limited
    const prevYaw = f.yaw;
    // airframe traits: poor authority at low speed ('lowSpeed'), motor loss ('limp'); both 1 when off
    const LS = TRAITS.lowSpeed;
    const agil = (LS ? lerp(LS.min, 1, smoothstep(LS.speed * 0.5, LS.speed, Math.hypot(f.vel.x, f.vel.z))) : 1) * f.limp;
    const ks = kRate(dt, T.steerResponse * authK * agil), ry = T.maxYawRate * dt, rp = T.maxPitchRate * dt;
    f.yaw += clamp((f.aimYaw - f.yaw) * ks, -ry, ry);
    f.pitch += clamp((f.aimPitch - f.pitch) * ks, -rp, rp);
    // the nose may not run away from the flight path: at speed it leads the path by at most
    // pathOffMinDeg, so a harder aim saturates the turn at full g instead of decoupling from it
    const hsp = Math.hypot(f.vel.x, f.vel.z);
    if (hsp > 1) {
      const lim = lerp(Math.PI, T.pathOffMinDeg * DEG, smoothstep(T.pathOffSpeedLo, T.pathOffSpeedHi, hsp));
      if (lim < Math.PI - 1e-3) {
        const pathYaw = Math.atan2(-f.vel.x, -f.vel.z);
        let off = f.yaw - pathYaw; off -= TAU * Math.round(off / TAU);
        if (off > lim) f.yaw -= off - lim; else if (off < -lim) f.yaw += -lim - off;
        // (the aim keeps the pilot's wanted heading, up to maxAimLead ahead of the nose)
      }
    }
    if (f.yaw > Math.PI) { f.yaw -= TAU; f.aimYaw -= TAU; f.wantYaw -= TAU; } else if (f.yaw < -Math.PI) { f.yaw += TAU; f.aimYaw += TAU; f.wantYaw += TAU; }
    f.aimPending = Math.hypot(f.wantYaw - f.aimYaw, f.wantPitch - f.aimPitch);
    let dy = f.yaw - prevYaw; if (dy > Math.PI) dy -= TAU; else if (dy < -Math.PI) dy += TAU;
    f.yawRate += (dy / dt - f.yawRate) * kRate(dt, 20);

    const cy = Math.cos(f.yaw), sy = Math.sin(f.yaw), cp = Math.cos(f.pitch), sp = Math.sin(f.pitch);
    f.forward.set(-sy * cp, sp, -cy * cp);
    const cap = Math.cos(f.aimPitch);
    f.aimDir.set(-Math.sin(f.aimYaw) * cap, Math.sin(f.aimPitch), -Math.cos(f.aimYaw) * cap);
    f.aimLead = Math.acos(clamp(f.aimDir.dot(f.forward), -1, 1));
    _rightH.set(cy, 0, -sy);
    _hdir.set(-sy, 0, -cy);

    // ---- velocity setpoint
    let fwd = clamp(num(c.forward), -1, 1);
    if (f.boosting) fwd = 1;
    const strafe = clamp(num(c.strafe), -1, 1), vert = clamp(num(c.vertical), -1, 1);
    f.collective = Math.max(fwd, vert, 0);
    _vdes.set(0, 0, 0);
    // a sagging pack is felt: lower speeds and a softer punch
    const pk = Math.max(0.3, 1 - T.powerSpeedShare * (1 - f.power));
    let vTop = (f.boosting ? T.boostSpeed : T.cruiseSpeed) * pk * f.limp;
    if (f.boosting && f.pitch < 0) vTop *= 1 + T.diveBoost * smoothstep(0.35, 1.1, -f.pitch);    // boost into a dive
    else if (f.pitch < 0) vTop *= 1 + T.diveSpeedup * smoothstep(0.2, 0.9, -f.pitch);           // a dive gathers speed
    if (fwd > 0) _vdes.copy(f.forward).multiplyScalar(fwd * vTop);
    else if (fwd < 0) _vdes.copy(_hdir).multiplyScalar(fwd * T.reverseSpeed);
    _vdes.addScaledVector(_rightH, strafe * T.strafeSpeed);
    _vdes.y += vert > 0 ? vert * T.climbSpeed : vert * T.descendSpeed;
    // C held close to the ground: bleed the horizontal speed too, so a descent becomes a landing
    if (vert < 0 && agl < 1.5 && !f.grounded) { const k = smoothstep(0.4, 1.5, agl); _vdes.x *= k; _vdes.z *= k; }
    if (vert < 0 && agl < T.landFinalZone) _vdes.y = Math.max(_vdes.y, -T.landFinalSink);
    _vdes.addScaledVector(_wind, 1 - T.windHold);
    // altitude hold: level throttling or hands off holds the height it was left at
    const aimed = fwd > 0 && Math.abs(f.pitch) > T.altHoldBandDeg * DEG;
    // climb-out after a pad launch: hold max(pad + launchHold, highest thing ahead + launchMargin) until
    // the pilot is launchHandover from the pad and presses climb / descend, or launchMaxTime passes
    let floorHold = -Infinity;
    if (guard.on) {
      guard.t += dt;
      const dist = Math.hypot(f.pos.x - guard.x, f.pos.z - guard.z);
      if (guard.t > T.launchMaxTime || (dist >= T.launchHandover && vert !== 0) || f.grounded) guard.on = false;
      else {
        guard.recheck -= dt;
        if (guard.recheck <= 0) {
          guard.recheck = 0.15;
          let top = -1e9;
          const hx = -Math.sin(f.yaw), hz = -Math.cos(f.yaw);
          for (let d = 0; d <= T.launchLook; d += 20) top = Math.max(top, topAt(f.pos.x + hx * d, f.pos.z + hz * d, 1e9));
          guard.top = top;
        }
        floorHold = Math.max(guard.y + T.launchHold, guard.top + T.launchMargin);
      }
      f.climbOut = guard.on;
    }
    const guardOn = guard.on && vert >= 0;
    // hands-off hold over rising ground: never below terrain / obstacles floorLook seconds ahead + floorMargin
    const hsp2 = Math.hypot(f.vel.x, f.vel.z);
    if (!guardOn && vert === 0 && !aimed && !f.grounded && hsp2 > 6 && T.floorLook > 0) {
      for (let k = 1; k <= 4; k++) {
        const t = T.floorLook * k / 4;
        floorHold = Math.max(floorHold, topAt(f.pos.x + f.vel.x * t, f.pos.z + f.vel.z * t, f.pos.y) + T.floorMargin);
      }
    }
    if (!guardOn && (vert !== 0 || aimed || f.grounded)) { holdY = f.pos.y; holdClimb = 0; floorRise = false; }
    else {
      let fast = holdClimb > 0;
      if (guardOn) { holdY = Math.max(floorHold, vert > 0 ? f.pos.y : -Infinity); fast = true; }
      else if (floorHold > holdY) { holdY = floorHold; floorRise = true; }
      if (floorRise) { if (f.pos.y > holdY - 1) floorRise = false; else fast = true; }
      const up = Math.max(T.altHoldMax, holdClimb, fast ? (guardOn ? T.launchClimb : T.climbSpeed) : 0);
      const corr = clamp((holdY - f.pos.y) * T.altHoldGain * (fast ? 2 : 1), -T.altHoldMax, up);
      _vdes.y = vert > 0 ? Math.max(_vdes.y, corr) : _vdes.y + corr;
      if (holdClimb > 0 && f.pos.y > holdY - 1) holdClimb = 0;
      // well below a climb-out height: climb first, then go
      if (guardOn) { const k = 1 - 0.7 * smoothstep(4, 20, holdY - f.pos.y); _vdes.x *= k; _vdes.z *= k; }
    }
    // landing assist: a commanded descent slows down near the surface (an aimed dive does not)
    if (_vdes.y < 0 && !aimed) _vdes.y = Math.max(_vdes.y, -(T.landSink + Math.sqrt(2 * T.landDecel * Math.max(0, agl - T.clearance + Math.min(0, f.vel.y) * 0.4))));
    // takeoff assist: throttling up on the ground climbs off it before going anywhere
    if ((env.launch || f.grounded || agl < 1.5) && ((fwd > 0 && vert >= 0) || vert > 0) && f.armed) _vdes.y = Math.max(_vdes.y, T.takeoffClimb);

    // on the ground only climb (Space) lifts off: W alone waits (one clear rule: arm, then HOLD climb)
    if (f.grounded && !(vert > 0)) { buildBodyFromUp(f.yaw); return f.armed ? tIdle : 0; }

    // ---- acceleration command
    _err.subVectors(_vdes, f.vel);
    const gripScale = lerp(T.authorityGrip, 1, authK) * agil;
    const speed = f.vel.length();
    if (fwd === 0) {
      const gainH = strafe !== 0 ? T.gripGain * gripScale : T.coastGain * agil;
      _acmd.set(_err.x * gainH, 0, _err.z * gainH);
      const capH = strafe !== 0 ? 1e9 : T.coastDecel * agil, lh = Math.hypot(_acmd.x, _acmd.z);
      if (lh > capH) _acmd.multiplyScalar(capH / lh);
      _acmd.y = _err.y * T.vertGain;
    } else {
      if (speed > 3) _uref.copy(f.vel).divideScalar(speed);
      else if (_vdes.lengthSq() > 1e-6) _uref.copy(_vdes).normalize();
      else _uref.copy(f.forward);
      const eA = _err.dot(_uref);
      _perp.copy(_err).addScaledVector(_uref, -eA);
      const aA = eA * (fwd < 0 && eA < 0 ? T.brakeGain * agil : T.accelGain * pk);
      _acmd.copy(_perp).multiplyScalar(T.gripGain * gripScale).addScaledVector(_uref, aA);
    }
    // aim assist bends the commanded acceleration (it goes through the same tilt and thrust limits)
    const as = env.assist;
    if (as && Number.isFinite(as.x) && Number.isFinite(as.y) && Number.isFinite(as.z)) _acmd.add(as);
    // thrust vector = wanted acceleration minus gravity minus the drag the frame is feeling
    _F.copy(_acmd); _F.y += g; _F.sub(f.aero);
    if (fwd >= 0.5 && vert >= 0 && speed > 3) {
      // never thrust backward along a path the pilot is throttling down: dives keep their energy.
      // (Not while descending on C or barely on the throttle: then the drone brakes like a drone.)
      // Swinging the path round a corner may brake a little (turnBrake).
      const vd = _vdes.length();
      const dirErr = vd > 1e-3 ? Math.acos(clamp(_vdes.dot(_uref) / vd, -1, 1)) : 0;
      const floorA = -T.turnBrake * smoothstep(0.6, 1.2, dirErr);
      const Fa = _F.dot(_uref);
      if (Fa < floorA) _F.addScaledVector(_uref, floorA - Fa);
    }
    // ---- limits: no pushing down, tilt limits (speed vs turn), thrust limit (vertical first)
    // (boosting into a steep aimed dive is the exception: the frame rolls past the vertical and drives down)
    let h = 0;
    const powerDive = f.boosting && fwd > 0 && f.pitch < -0.6 && speed > 8;
    // aim well below the horizon with W: the frame may thrust downward (a prompt dive that gains speed)
    const diveDown = !powerDive && fwd > 0 && f.aimPitch < -T.diveAimDeg * DEG ? T.diveThrust * tAvail : 0;
    if (powerDive) { _F.y = Math.max(_F.y, -0.6 * tAvail); const fl = _F.length(); if (fl > tAvail) _F.multiplyScalar(tAvail / fl); }
    else {
    if (_F.y < -diveDown) _F.y = -diveDown;
    const hs = Math.hypot(f.vel.x, f.vel.z);
    if (hs > 3) _hd.set(f.vel.x / hs, 0, f.vel.z / hs); else _hd.copy(_hdir);
    let fa = _F.x * _hd.x + _F.z * _hd.z;                         // horizontal along the path
    let fpx = _F.x - fa * _hd.x, fpz = _F.z - fa * _hd.z;          // horizontal across it (turning)
    const yRef = Math.max(_F.y, g * 0.5);
    const capA = yRef * Math.tan((f.boosting ? T.boostTiltDeg : T.maxTiltDeg) * DEG) * pk;   // a weak pack punches softer
    if (Math.abs(fa) > capA) fa = Math.sign(fa) * capA;
    const capP = yRef * Math.tan(T.turnTiltDeg * DEG), fp = Math.hypot(fpx, fpz);
    if (fp > capP) { fpx *= capP / fp; fpz *= capP / fp; }
    _F.x = fa * _hd.x + fpx; _F.z = fa * _hd.z + fpz;
    h = Math.hypot(_F.x, _F.z);
    const tanTurn = Math.tan(T.turnTiltDeg * DEG);
    if (_F.y >= 0 && h > _F.y * tanTurn) _F.y = h / tanTurn;
    }
    if (powerDive) { /* already limited */ }
    else if (tAvail > 0 && fwd > 0 && speed > 8) {
      // flying a path: bending it gets the thrust first, what is left goes along it (a pull-out at the
      // thrust limit turns the path without braking it). A hard carve starves the along-path thrust:
      // sustained turns bleed speed.
      let Fa2 = _F.dot(_uref);
      _perp.copy(_F).addScaledVector(_uref, -Fa2);
      const pl = _perp.length();
      const carve = smoothstep(0.55, 0.85, pl / tAvail) * (1 - smoothstep(0.1, 0.5, -_uref.y));   // pull-outs keep dive energy
      if (carve > 0) Fa2 = lerp(Fa2, Math.min(Fa2, -T.turnBleed), carve);
      if (pl >= tAvail) {
        // more bend than thrust: hold height first, the rest turns
        _F.copy(_perp);
        if (Math.abs(_uref.y) > 0.3) _F.multiplyScalar(tAvail / pl);       // steep path (pull-out): all of it bends
        else if (_F.y >= tAvail) { _F.set(0, tAvail, 0); }
        else { const hm = Math.sqrt(tAvail * tAvail - Math.max(0, _F.y) ** 2), hh = Math.hypot(_F.x, _F.z); if (hh > hm) { _F.x *= hm / hh; _F.z *= hm / hh; } }
      } else _F.copy(_perp).addScaledVector(_uref, Math.sign(Fa2) * Math.min(Math.abs(Fa2), Math.sqrt(tAvail * tAvail - pl * pl)));
    } else if (_F.length() > tAvail && tAvail > 0) {
      if (_F.y >= tAvail) { _F.y = tAvail; _F.x = 0; _F.z = 0; }
      else { const hmax = Math.sqrt(tAvail * tAvail - _F.y * _F.y); h = Math.hypot(_F.x, _F.z); if (h > hmax) { _F.x *= hmax / h; _F.z *= hmax / h; } }
    }
    const fm = _F.length();
    if (fm > 0.3) _udes.copy(_F).divideScalar(fm);
    else {
      // nothing to do (a free dive): knife edge-on into the air
      _udes.copy(UP);
      if (speed > 5) { _udes.addScaledVector(f.vel, -f.vel.y / (speed * speed)); if (_udes.lengthSq() < 0.05) _udes.copy(_hdir).negate(); }
      _udes.normalize();
      const cmin = Math.cos(T.turnTiltDeg * DEG);
      if (_udes.y < cmin && !powerDive) { _udes.y = cmin; _udes.normalize(); }
    }
    // feathering a landing: low, descending: small, soft tilts (a key tap nudges instead of lurching)
    const hsl = Math.hypot(f.vel.x, f.vel.z);
    const feather = !f.grounded && agl < T.landZone && (vert < 0 || (f.vel.y < -0.3 && hsl < 10));
    if (feather) {
      const cmax = Math.cos(T.landTiltDeg * DEG);
      if (_udes.y < cmax) { const hh = Math.hypot(_udes.x, _udes.z) || 1, sh = Math.sin(T.landTiltDeg * DEG) / hh; _udes.set(_udes.x * sh, cmax, _udes.z * sh); }
    }
    if (!f.grounded) tiltToward(_udes, dt, authK * (feather ? T.landTiltSoft : 1));
    buildBodyFromUp(f.yaw);
    // collective: the useful component along the actual thrust axis
    return f.armed ? clamp(_F.dot(f.up), tIdle, Math.max(tIdle, tAvail)) : 0;
  }

  function tiltToward(target, dt, authK) {
    const T = FLIGHT;
    const ang = Math.acos(clamp(f.up.dot(target), -1, 1));
    const step = Math.min(ang * kRate(dt, T.tiltResponse * authK * 1.0 + 0), T.maxTiltRate * dt);
    rotateToward(f.up, target, Math.max(step, 0));
  }

  // ---------------------------------------------------------------- rigid camera: rate (acro) or self-levelling angle
  function rateController(dt, c, authK, tAvail, tIdle, style) {
    const A = ACRO, T = FLIGHT, rs = Math.max(0.1, f.ratesScale || 1);
    const sx = clamp(num(c.pitchRate), -1, 1), sy = clamp(num(c.yawRate), -1, 1), sz = clamp(num(c.rollRate), -1, 1);
    // collective: absolute throttle (gamepad) or keys around the hover throttle
    const hover = hoverThrottle();
    let t = c.throttle;
    if (!(typeof t === 'number' && Number.isFinite(t) && t >= 0)) {
      // keyboard: W / Space raise it, S / C lower it, released it eases back to hover
      const up = Math.max(num(c.vertical), style === 2 ? num(c.forward) : 0), down = Math.min(num(c.vertical), style === 2 ? num(c.forward) : 0);
      if (kbThrottle < 0) kbThrottle = f.grounded ? 0 : hover;
      if (up > 0) kbThrottle = Math.min(1, kbThrottle + up * 3 * dt);
      else if (down < 0) kbThrottle = Math.max(0, kbThrottle + down * 3 * dt);
      else kbThrottle += ((f.grounded ? 0 : hover) - kbThrottle) * kRate(dt, f.grounded ? 8 : 2.5);   // rests at zero on the ground
      t = kbThrottle;
    } else kbThrottle = -1;
    if (f.boosting) t = 1;
    f.collective = clamp01(t);
    const frac = Math.pow(f.collective, Math.max(0.2, PHYS.throttleExpo));

    if (!f.grounded) {
      let wx, wy, wz;
      if (style === 2) {
        // acro: actual rates
        wx = rateCurve(sx, A.centerRate, A.pitchRate) * rs;
        wy = -rateCurve(sy, A.yawCenterRate, A.yawRate) * rs;
        wz = -rateCurve(sz, A.centerRate, A.rollRate) * rs;
      } else {
        // rigid angle: pitch / roll tilt targets, self-levelling, yaw rate
        const lim = T.rigidTiltDeg * DEG;
        rigPitch = clamp(rigPitch - num(c.lookPitch) * A.mouseGain, -lim, lim);      // mouse: + = nose down tilt
        const pT = clamp(rigPitch + num(c.forward) * lim * 0.75 - sx * lim, -lim, lim);
        const rT = clamp(num(c.strafe) * lim * 0.75 + sz * lim, -lim, lim);
        // current frame tilts about the heading
        _fb.set(0, 0, -1).applyQuaternion(f.bodyQuat);
        const hy = Math.atan2(-_fb.x, -_fb.z), ch = Math.cos(hy), sh = Math.sin(hy);
        const curP = Math.atan2(-f.up.x * sh - f.up.z * ch, f.up.y);    // + = nose down
        const curR = Math.atan2(f.up.x * ch - f.up.z * sh, f.up.y);     // + = right side down
        const kl = 1 / Math.max(0.03, 1 / T.tiltResponse);
        wx = clamp(-(pT - curP) * kl * 1.6, -T.maxTiltRate, T.maxTiltRate);
        wz = clamp(-(rT - curR) * kl * 1.6, -T.maxTiltRate, T.maxTiltRate);
        wy = -rateCurve(sy, A.yawCenterRate, A.yawRate) * rs;
      }
      const k = kRate(dt, A.rateResponse * authK);
      f.rates.x += (wx - f.rates.x) * k; f.rates.y += (wy - f.rates.y) * k; f.rates.z += (wz - f.rates.z) * k;
      const mg = A.mouseGain * Math.max(0.3, authK);
      const mouseRoll = style === 2 && f.acroMouseRoll;
      const lp = style === 2 ? num(c.lookPitch) * mg : 0, ly = mouseRoll ? 0 : -num(c.lookYaw) * mg, lr = mouseRoll ? -num(c.lookYaw) * mg : 0;
      if (style === 2) {
        // body-frame rotation: rates plus the mouse moving the frame directly
        _ax.set(f.rates.x * dt + lp, f.rates.y * dt + ly, f.rates.z * dt + lr);
        const ang = _ax.length();
        if (ang > 1e-9) { _q2.setFromAxisAngle(_ax.divideScalar(ang), ang); f.bodyQuat.multiply(_q2).normalize(); }
      } else {
        // rigid angle: tilt about the body axes, yaw about the world vertical (keeps the horizon honest)
        _ax.set(f.rates.x * dt, 0, f.rates.z * dt);
        const ang = _ax.length();
        if (ang > 1e-9) { _q2.setFromAxisAngle(_ax.divideScalar(ang), ang); f.bodyQuat.multiply(_q2); }
        const yawStep = f.rates.y * dt + ly;
        if (Math.abs(yawStep) > 1e-9) { _q2.setFromAxisAngle(AX_Y, yawStep); f.bodyQuat.premultiply(_q2); }
        f.bodyQuat.normalize();
      }
      f.up.copy(AX_Y).applyQuaternion(f.bodyQuat);
    }
    return f.armed ? Math.max(tIdle, frac * tAvail) : 0;
  }

  /** Airframe orientation from the thrust axis and a heading (yaw). */
  function buildBodyFromUp(yaw) {
    _fb.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    _fb.addScaledVector(f.up, -_fb.dot(f.up));
    if (_fb.lengthSq() < 1e-6) _fb.set(0, 0, -1).applyQuaternion(f.bodyQuat).addScaledVector(f.up, -0.5);
    _fb.normalize();
    _bx.crossVectors(_fb, f.up).normalize();   // right
    _bz.copy(_fb).negate();
    _m.makeBasis(_bx, f.up, _bz);
    f.bodyQuat.setFromRotationMatrix(_m);
  }
  /** On the ground: level the frame, keep its heading. */
  function levelOnGround(dt) {
    _fb.set(0, 0, -1).applyQuaternion(f.bodyQuat); _fb.y = 0;
    let yaw = f.yaw;
    if (f.mode === 'acro' || f.rigid) { if (_fb.lengthSq() > 1e-6) yaw = Math.atan2(-_fb.x, -_fb.z); }
    f.up.lerp(UP, kRate(dt, 12)).normalize();
    buildBodyFromUp(yaw);
    f.rates.set(0, 0, 0); rigPitch = 0;
  }

  function finish(dt, thrustAccel) {
    const P = PHYS;
    f.speed = f.vel.length();
    _vrel.subVectors(f.vel, _wind);
    f.airspeed = _vrel.length();
    if (f.grounded) { f.gLoad += (1 - f.gLoad) * kRate(dt, 14); f.accel.set(0, 0, 0); }
    f.thrust = clamp01(thrustAccel / (P.thrustToWeight * P.gravity));
    f.throttle = clamp01(f.throttle + (f.thrust - f.throttle) * kRate(dt, FLIGHT.throttleResponse));
    f.aglHint = f.pos.y - floorAt(f.pos.x, f.pos.z);
    f.tilt = Math.acos(clamp(f.up.y, -1, 1));
    updateView(dt);
  }

  /** View quaternion and the yaw / pitch / roll / forward fields. */
  function updateView(dt) {
    const T = FLIGHT;
    if (f.mode === 'acro' || f.rigid) {
      const tilt = f.camTiltDeg ?? ACRO.camTiltDeg;
      _q2.setFromAxisAngle(AX_X, tilt * DEG);
      f.quat.copy(f.bodyQuat).multiply(_q2);
      _euler.setFromQuaternion(f.quat, 'YXZ');
      const prevYaw = f.yaw;
      f.pitch = _euler.x; f.yaw = _euler.y; f.roll = _euler.z; f.lean = 0;
      f.aimYaw = f.wantYaw = f.yaw; f.aimPitch = f.wantPitch = clamp(f.pitch, -T.maxPitchDeg * DEG, T.maxPitchDeg * DEG); f.aimPending = 0;
      f.forward.set(0, 0, -1).applyQuaternion(f.quat);
      if (dt > 0) { let dy = f.yaw - prevYaw; if (dy > Math.PI) dy -= TAU; else if (dy < -Math.PI) dy += TAU; f.yawRate += (dy / dt - f.yawRate) * kRate(dt, 20); }
      return;
    }
    // angle: the aimed nose, rolled with a share of the frame's real bank, dipping while the frame
    // tilts into an acceleration and rearing up while it brakes, settling back as the speed stabilises
    const cy = Math.cos(f.yaw), sy = Math.sin(f.yaw);
    const ur = f.up.x * cy - f.up.z * sy;                 // up toward the right of the nose
    const uf = -f.up.x * sy - f.up.z * cy;                // up toward the nose (= nose-down tilt)
    // bank is felt about the flight path when moving (a carving turn), about the nose when hovering
    const hs = Math.hypot(f.vel.x, f.vel.z), w = smoothstep(4, 12, hs);
    const urv = w > 0 ? (f.up.x * -f.vel.z + f.up.z * f.vel.x) / hs : ur;
    const bank = Math.atan2(lerp(ur, urv, w), Math.max(1e-3, f.up.y));  // + = banked right
    const tilt = Math.atan2(uf, Math.max(1e-3, f.up.y));                // + = nose down
    const maxBank = T.maxBankDeg * DEG, maxLean = T.maxLeanDeg * DEG;
    const rollT = maxBank > 0 ? maxBank * Math.tanh((-bank * T.viewRollGain) / maxBank) : 0;
    if (dt > 0) {
      tiltSlow += (tilt - tiltSlow) * kRate(dt, 1 / Math.max(0.05, T.leanSettle));
      const leanT = clamp(-(tilt - tiltSlow) * T.viewPitchGain, -maxLean, maxLean);
      f.roll += (rollT - f.roll) * kRate(dt, T.bankResponse);
      f.lean += (leanT - f.lean) * kRate(dt, T.leanResponse);
    } else { f.roll = rollT + 0; f.lean = 0; tiltSlow = tilt; }
    _euler.set(f.pitch + f.lean, f.yaw, f.roll, 'YXZ');
    f.quat.setFromEuler(_euler);
    const cp = Math.cos(f.pitch);
    f.forward.set(-sy * cp, Math.sin(f.pitch), -cy * cp);
  }

  f.reset({ pos: new THREE.Vector3(0, 0, 0) });
  return f;
}
