// FPV camera rig: the camera sits at the drone and copies flight.quat, plus
//   - a small fixed uptilt (FPV cameras are tilted up so a forward lean still looks ahead),
//   - a smoothed extra bank (exaggerates the roll a little for a sense of carving),
//   - FOV that widens with speed and kicks on boost (smoothed), plus an fx-driven fovPunch,
//   - trauma-based shake: intensity = shake^2, driven by smooth value noise (not random jitter),
//     rotating the view and nudging its position a few centimetres.
import * as THREE from 'three';
import { registerTuning, TUNING } from '../config.js';
import { clamp01, DEG, vnoise } from '../core/math.js';

export const CAMERA = registerTuning('camera', {
  baseFov: 82,          // vertical degrees at hover
  speedFov: 9,          // extra degrees at boostSpeed (scales with speed / boostSpeed)
  boostFov: 9,          // extra degrees while boosting
  fovResponse: 4,       // 1/s smoothing
  maxFov: 115,
  uptiltDeg: 4,
  bankExtra: 0.12,      // extra roll as a fraction of flight.roll
  bankResponse: 5,
  shakeYawDeg: 2.6,
  shakePitchDeg: 2.6,
  shakeRollDeg: 5,
  shakeOffset: 0.22,    // metres
  shakeFreq: 16,        // noise samples per second (higher = more violent)
  speedRumble: 0.04,    // tiny constant trauma at boost speed (0 = off)
}, {
  baseFov: { min: 50, max: 120, step: 1 }, speedFov: { min: 0, max: 30, step: 0.5 },
  boostFov: { min: 0, max: 30, step: 0.5 }, fovResponse: { min: 0.5, max: 20, step: 0.5 },
  maxFov: { min: 60, max: 150, step: 1 }, uptiltDeg: { min: -10, max: 30, step: 0.5 },
  bankExtra: { min: 0, max: 1, step: 0.01 }, bankResponse: { min: 0.5, max: 30, step: 0.5 },
  shakeYawDeg: { min: 0, max: 15, step: 0.1 }, shakePitchDeg: { min: 0, max: 15, step: 0.1 },
  shakeRollDeg: { min: 0, max: 20, step: 0.1 }, shakeOffset: { min: 0, max: 2, step: 0.01 },
  shakeFreq: { min: 1, max: 60, step: 0.5 }, speedRumble: { min: 0, max: 0.4, step: 0.01 },
});

const _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _off = new THREE.Vector3();
const n1 = (t, seed) => vnoise(t, seed) * 2 - 1;   // smooth noise in -1..1

export function createCameraRig(camera) {
  let fov = CAMERA.baseFov, bank = 0, t = 0;
  const rig = {
    fov,
    update(dt, flight, { shake = 0, fovPunch = 0 } = {}) {
      const C = CAMERA, F = TUNING.flight || {};
      t += dt;
      const boostSpeed = F.boostSpeed || 62;

      // FOV: speed fraction + boost kick, smoothed so it breathes rather than snaps
      const spd = clamp01(flight.speed / boostSpeed);
      const target = C.baseFov + C.speedFov * spd + (flight.boosting ? C.boostFov : 0);
      fov += (target - fov) * (1 - Math.exp(-C.fovResponse * dt));
      const outFov = Math.min(C.maxFov, fov + fovPunch);
      rig.fov = outFov;
      if (camera && Math.abs(camera.fov - outFov) > 1e-3) { camera.fov = outFov; camera.updateProjectionMatrix(); }

      bank += (flight.roll * C.bankExtra - bank) * (1 - Math.exp(-C.bankResponse * dt));

      // trauma: squared so small knocks are subtle and big hits are violent
      const trauma = clamp01(shake + (flight.boosting ? C.speedRumble * spd : 0));
      const s = trauma * trauma;
      const nt = t * C.shakeFreq;
      const sy = s * C.shakeYawDeg * DEG * n1(nt, 11.3);
      const sp = s * C.shakePitchDeg * DEG * n1(nt, 47.9);
      const sr = s * C.shakeRollDeg * DEG * n1(nt, 83.1);

      if (!camera) return;
      camera.position.copy(flight.pos);
      camera.quaternion.copy(flight.quat);
      _e.set(C.uptiltDeg * DEG + sp, sy, bank + sr, 'YXZ');
      camera.quaternion.multiply(_q.setFromEuler(_e));
      if (s > 0) {
        _off.set(n1(nt, 5.1), n1(nt, 91.7), 0).multiplyScalar(s * C.shakeOffset).applyQuaternion(camera.quaternion);
        camera.position.add(_off);
      }
    },
    reset() { fov = CAMERA.baseFov; bank = 0; },
  };
  return rig;
}
