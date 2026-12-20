// FPV camera rig. The camera sits in the drone and copies flight.quat, which already is the FPV view:
//   - acro / rigid angle: the camera is fixed to the frame with an uptilt (flight builds it),
//   - angle: the aimed nose, carrying a share of the frame's bank and its dip / rear-up (flight builds it).
// On top of that the rig adds:
//   - FOV that widens with speed, kicks on boost and widens a little more in ground rush (fast and low),
//   - trauma-based shake (fx), driven by smooth value noise, squared so small knocks stay subtle,
//   - physical vibration: prop wash wobble, motor buzz at idle on the ground, a strain buzz under high g,
//     all small and high frequency so mouse aim never gets seasick,
//   - a tiny gear-height sag while the drone sits on the ground (spin-up wobble when arming),
//   - on the ground the uptilt blends down to padTiltDeg (the opening frame shows the pad, the rail and
//     the valley, not grey sky), and back to the pilot's uptilt over padTiltBlend s after liftoff,
//   - the airframe's own FPV profile (fpvProfiles.js, set as rig.profile): FOV and speed stretch, extra uptilt
//     (a tailsitter's view tips up when slow), and its vibration character (buzz pitch, heavy sway, wind wander).
import * as THREE from 'three';
import { registerTuning, TUNING } from '../config.js';
import { ACRO } from './flight.js';
import { clamp01, smoothstep, DEG, vnoise } from '../core/math.js';
import { fpvProfile, profileTilt } from './fpvProfiles.js';

export const CAMERA = registerTuning('camera', {
  baseFov: 82,          // vertical degrees at hover
  speedFov: 9,          // extra degrees at boostSpeed (scales with speed / boostSpeed)
  boostFov: 8,          // extra degrees while boosting
  rushFov: 5,           // extra degrees flying fast within rushHeight of the ground
  rushHeight: 8,
  fovResponse: 4,       // 1/s smoothing
  maxFov: 115,
  uptiltDeg: 2,         // extra uptilt on top of the flight view (angle mode)
  bankExtra: 0,         // extra roll as a fraction of flight.roll
  bankResponse: 5,
  shakeYawDeg: 2.6,
  shakePitchDeg: 2.6,
  shakeRollDeg: 5,
  shakeOffset: 0.22,    // metres
  shakeFreq: 16,        // noise samples per second (higher = more violent)
  speedRumble: 0.04,    // tiny constant trauma at boost speed (0 = off)
  washShakeDeg: 1.6,    // prop wash camera wobble (on top of the real frame wobble)
  idleBuzzDeg: 0.12,    // motors idling on the ground
  strainBuzzDeg: 0.25,  // under high g
  rushShakeDeg: 0.35,   // fast and low: turbulence off the ground
  padTiltDeg: 6,        // effective camera uptilt while on the ground
  padTiltBlend: 1.2,    // s to blend back to the pilot's uptilt after leaving the ground
}, {
  baseFov: { min: 50, max: 120, step: 1 }, speedFov: { min: 0, max: 30, step: 0.5 },
  boostFov: { min: 0, max: 30, step: 0.5 }, rushFov: { min: 0, max: 20, step: 0.5 }, rushHeight: { min: 1, max: 40, step: 0.5 },
  fovResponse: { min: 0.5, max: 20, step: 0.5 },
  maxFov: { min: 60, max: 150, step: 1 }, uptiltDeg: { min: -10, max: 30, step: 0.5 },
  bankExtra: { min: 0, max: 1, step: 0.01 }, bankResponse: { min: 0.5, max: 30, step: 0.5 },
  shakeYawDeg: { min: 0, max: 15, step: 0.1 }, shakePitchDeg: { min: 0, max: 15, step: 0.1 },
  shakeRollDeg: { min: 0, max: 20, step: 0.1 }, shakeOffset: { min: 0, max: 2, step: 0.01 },
  shakeFreq: { min: 1, max: 60, step: 0.5 }, speedRumble: { min: 0, max: 0.4, step: 0.01 },
  washShakeDeg: { min: 0, max: 10, step: 0.1 }, idleBuzzDeg: { min: 0, max: 2, step: 0.01 },
  strainBuzzDeg: { min: 0, max: 3, step: 0.01 }, rushShakeDeg: { min: 0, max: 3, step: 0.01 },
  padTiltDeg: { min: -10, max: 40, step: 0.5 }, padTiltBlend: { min: 0.05, max: 5, step: 0.05 },
});

const _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _off = new THREE.Vector3();
const n1 = (t, seed) => vnoise(t, seed) * 2 - 1;   // smooth noise in -1..1

export function createCameraRig(camera) {
  let fov = CAMERA.baseFov, bank = 0, t = 0, ground = 1;
  const rig = {
    profile: fpvProfile('standard'),   // the airframe's FPV profile (main.js sets it when a mission starts)
    tilt: 0,       // degrees of profile uptilt applied this frame
    fov,
    rush: 0,       // 0..1 ground rush amount (HUD / audio may use it)
    padTilt: 0,    // degrees the view is tilted down from the pilot's uptilt (on the ground)
    update(dt, flight, { shake = 0, fovPunch = 0 } = {}) {
      const C = CAMERA, F = TUNING.flight || {}, P = rig.profile || fpvProfile('standard'), V = P.vib;
      t += dt;
      const boostSpeed = F.boostSpeed || 60;

      // FOV: speed fraction + boost kick + ground rush, smoothed so it breathes rather than snaps
      const spd = clamp01(flight.speed / boostSpeed);
      const agl = typeof flight.aglHint === 'number' ? flight.aglHint : 100;
      const rush = flight.grounded ? 0 : (1 - smoothstep(C.rushHeight * 0.4, C.rushHeight, agl)) * smoothstep(18, 40, flight.speed);
      rig.rush = rush;
      const target = C.baseFov + (P.fov || 0) + (C.speedFov * spd + (flight.boosting ? C.boostFov : 0) + C.rushFov * rush) * (P.speedFov ?? 1);
      fov += (target - fov) * (1 - Math.exp(-C.fovResponse * dt));
      const outFov = Math.min(C.maxFov, fov + fovPunch);
      rig.fov = outFov;
      if (camera && Math.abs(camera.fov - outFov) > 1e-3) { camera.fov = outFov; camera.updateProjectionMatrix(); }

      bank += ((flight.roll || 0) * C.bankExtra - bank) * (1 - Math.exp(-C.bankResponse * dt));

      // trauma: squared so small knocks are subtle and big hits are violent
      const trauma = clamp01(shake * (V.impact ?? 1) + (flight.boosting ? C.speedRumble * spd * (V.rumble ?? 1) : 0));
      const s = trauma * trauma;
      const nt = t * C.shakeFreq;
      let sy = s * C.shakeYawDeg * DEG * n1(nt, 11.3);
      let sp = s * C.shakePitchDeg * DEG * n1(nt, 47.9);
      let sr = s * C.shakeRollDeg * DEG * n1(nt, 83.1);

      // physical vibration (high frequency, small)
      const wash = flight.propWash || 0;
      const armedGround = flight.armed && flight.grounded;
      const strain = smoothstep(2.5, 5, flight.gLoad || 1);
      const buzz = ((armedGround ? C.idleBuzzDeg * (0.4 + (flight.spool ?? 1)) : 0) + strain * C.strainBuzzDeg + rush * C.rushShakeDeg) * (V.buzz ?? 1);
      const washDeg = wash * C.washShakeDeg * (V.wash ?? 1);
      if (washDeg > 0.01 || buzz > 0) {
        const wt = t * 9, bt = t * (V.buzzHz || 55);
        sp += (washDeg * n1(wt, 3.7) + buzz * n1(bt, 7.1)) * DEG;
        sr += (washDeg * n1(wt, 9.2) + buzz * n1(bt, 2.9)) * DEG;
        sy += buzz * 0.5 * n1(bt, 5.5) * DEG;
      }
      // airframe character in the air: a heavy frame's slow sway, a tiny frame's wind wander (more with speed)
      if (!flight.grounded && flight.armed !== false) {
        const sw = V.sway || 0, gu = (V.gust || 0) * (0.5 + 0.5 * spd);
        if (sw > 0) { const st = t * (V.swayHz || 1); sr += sw * n1(st, 13.3) * DEG; sp += sw * 0.5 * n1(st, 29.1) * DEG; }
        if (gu > 0) { const gt = t * 2.3; sy += gu * 0.6 * n1(gt, 41.7) * DEG; sp += gu * 0.5 * n1(gt, 17.9) * DEG; sr += gu * n1(gt, 61.3) * DEG; }
      }

      // on the ground: uptilt blends down to padTiltDeg; linear in time (frame-rate independent), eased
      const blend = Math.max(0.05, C.padTiltBlend);
      ground = flight.grounded ? Math.min(1, ground + dt / (blend * 0.5)) : Math.max(0, ground - dt / blend);
      const gb = ground * ground * (3 - 2 * ground);
      const uptilt = flight.mode === 'acro' || flight.rigid ? (flight.camTiltDeg ?? ACRO.camTiltDeg) : C.uptiltDeg;
      rig.padTilt = Math.max(0, uptilt - C.padTiltDeg) * gb;
      rig.tilt = profileTilt(P, flight.speed || 0, gb);

      if (!camera) return;
      camera.position.copy(flight.pos);
      camera.quaternion.copy(flight.quat);
      const up = flight.mode === 'angle' && !flight.rigid ? C.uptiltDeg : 0;
      _e.set((up - rig.padTilt + rig.tilt) * DEG + sp, sy, bank + sr, 'YXZ');
      camera.quaternion.multiply(_q.setFromEuler(_e));
      if (s > 0) {
        _off.set(n1(nt, 5.1), n1(nt, 91.7), 0).multiplyScalar(s * C.shakeOffset).applyQuaternion(camera.quaternion);
        camera.position.add(_off);
      }
    },
    reset() { fov = CAMERA.baseFov + (rig.profile?.fov || 0); bank = 0; rig.rush = 0; ground = 1; rig.padTilt = 0; rig.tilt = 0; },
  };
  return rig;
}
