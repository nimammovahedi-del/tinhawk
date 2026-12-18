// Camera views the pilot can pick from (V on the keyboard, d-pad down on a gamepad, the CAM button on touch,
// or Settings > Camera view). The FPV goggle view is the camera rig in camera.js; this module drives the others:
//   chase      close third person, just behind and above the drone, horizon kept level
//   far        high chase: further back and higher, for seeing the raid around you
//   cine       cinematic: a fixed spot ahead of the drone that pans and zooms to follow it, cutting to a new
//              spot when the drone gets far, goes out of sight behind terrain, or the shot runs long
//   top        top-down: high above the drone, looking down, the drone's heading up the screen
// The flight model never sees which view is on: controls and handling are exactly the same in every view.
// Pure maths where it can be (nextView, chaseOffset, pickCineSpot, lineOfSight) so Node tests can check it.
import * as THREE from 'three';
import { registerTuning } from '../config.js';

export const VIEWS = [
  { id: 'fpv', name: 'FPV', label: 'FPV goggles' },
  { id: 'chase', name: 'CHASE', label: 'Chase' },
  { id: 'far', name: 'HIGH CHASE', label: 'High chase' },
  { id: 'cine', name: 'CINEMATIC', label: 'Cinematic' },
  { id: 'top', name: 'TOP-DOWN', label: 'Top-down' },
];
export const VIEW_IDS = VIEWS.map(v => v.id);
export const viewName = id => (VIEWS.find(v => v.id === id) || VIEWS[0]).name;

/** How much larger than life the drone model is drawn in a view (it is hidden in FPV). */
export function modelScaleFor(id) {
  return id === 'far' ? VIEW.farScale : id === 'top' ? VIEW.topScale : id === 'cine' ? VIEW.cineScale : VIEW.modelScale;
}

/** The next (dir 1) or previous (dir -1) view after `id`; an unknown id starts from FPV. */
export function nextView(id, dir = 1) {
  const i = Math.max(0, VIEW_IDS.indexOf(id));
  return VIEW_IDS[(i + (dir < 0 ? -1 : 1) + VIEW_IDS.length) % VIEW_IDS.length];
}

export const VIEW = registerTuning('views', {
  modelScale: 1.6,     // the drone model is drawn this much larger than life in the outside views, so it reads on screen
  farScale: 2.4, topScale: 5, cineScale: 2,   // ... and larger again in the views that see it from further away
  chaseDist: 2.1, chaseHeight: 0.6, chaseFov: 74, chaseLook: 6,
  farDist: 6.5, farHeight: 2.6, farFov: 66, farLook: 14,
  chasePitch: 0.35,    // share of the drone's pitch the chase camera follows (dives and climbs)
  chaseBank: 0.12,     // share of the bank the chase camera leans with
  headingRate: 6,      // 1/s: how fast the chase camera swings round behind a turn
  offsetRate: 9,       // 1/s: smoothing of the chase offset (drone-relative, so it never falls behind at speed)
  speedLag: 0.018,     // s of velocity the chase camera trails by (a sense of speed)
  speedFov: 10,        // extra degrees at boost speed (chase views)
  topHeight: 26, topSpeedHeight: 0.3, topFov: 60,
  cineMinDist: 18, cineMaxDist: 95, cineShot: 7, cineFrame: 5,   // cineFrame: metres of scene across the frame around the drone
  clearance: 0.7,      // metres the camera stays above the ground
}, {
  modelScale: { min: 1, max: 4, step: 0.1 }, chaseDist: { min: 0.8, max: 8, step: 0.1 }, chaseHeight: { min: 0, max: 4, step: 0.05 },
  chaseFov: { min: 40, max: 110, step: 1 }, farDist: { min: 3, max: 30, step: 0.5 }, farHeight: { min: 0, max: 15, step: 0.1 },
  farFov: { min: 40, max: 110, step: 1 }, chasePitch: { min: 0, max: 1, step: 0.05 }, chaseBank: { min: 0, max: 1, step: 0.01 },
  headingRate: { min: 0.5, max: 30, step: 0.5 }, offsetRate: { min: 1, max: 40, step: 0.5 }, speedLag: { min: 0, max: 0.1, step: 0.002 },
  topHeight: { min: 15, max: 150, step: 1 }, topFov: { min: 30, max: 100, step: 1 }, cineShot: { min: 2, max: 20, step: 0.5 },
});

const TAU = Math.PI * 2;
const wrap = a => a - TAU * Math.round(a / TAU);
const k = (rate, dt) => 1 - Math.exp(-rate * dt);

/** Chase camera offset from the drone (world metres) for a heading (yaw, 0 = looking -Z) and a pitch. */
export function chaseOffset(yaw, pitch, dist, height, out = { x: 0, y: 0, z: 0 }) {
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  // behind along the (pitched) heading, then up
  out.x = -fx * cp * dist; out.z = -fz * cp * dist; out.y = -sp * dist + height;
  return out;
}

/** Does the straight line a -> b stay above the ground (heightAt), with a margin? Samples along the line. */
export function lineOfSight(heightAt, a, b, margin = 0.5, n = 10) {
  if (!heightAt) return true;
  for (let i = 1; i < n; i++) {
    const t = i / n, x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t, z = a.z + (b.z - a.z) * t;
    const h = heightAt(x, z);
    if (Number.isFinite(h) && y < h + margin) return false;
  }
  return true;
}

/** A cinematic camera spot ahead of and beside a drone at pos moving with vel (heading yaw when slow).
 *  rnd() in 0..1 picks the side, distance and height; the spot is kept above the ground and in sight. */
export function pickCineSpot(pos, vel, yaw, heightAt, rnd = Math.random, C = VIEW) {
  const sp = Math.hypot(vel.x, vel.z);
  let hx, hz;
  if (sp > 3) { hx = vel.x / sp; hz = vel.z / sp; } else { hx = -Math.sin(yaw); hz = -Math.cos(yaw); }
  const best = { x: pos.x + 10, y: pos.y + 3, z: pos.z, score: -1 };
  for (let tries = 0; tries < 6; tries++) {
    const side = rnd() < 0.5 ? -1 : 1;
    const ahead = sp > 3 ? Math.min(C.cineMaxDist * 0.6, 14 + sp * (1.6 + rnd() * 1.4)) : 3 + rnd() * 4;
    const across = (sp > 3 ? 9 : 7) + rnd() * 14;
    const x = pos.x + hx * ahead - hz * across * side, z = pos.z + hz * ahead + hx * across * side;
    const g = heightAt ? heightAt(x, z) : 0, ground = Number.isFinite(g) ? g : 0;
    const y = Math.max(ground + 1.2 + rnd() * 3, pos.y + (rnd() * 10 - 3));
    const spot = { x, y, z };
    const ok = lineOfSight(heightAt, spot, pos, 0.4);
    const score = (ok ? 2 : 0) + rnd() * 0.5;
    if (score > best.score) { best.x = x; best.y = y; best.z = z; best.score = score; }
    if (ok) break;
  }
  return { x: best.x, y: best.y, z: best.z, clear: best.score >= 2 };
}

const _look = new THREE.Vector3(), _up = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _ax = new THREE.Vector3(0, 0, 1), _e = new THREE.Euler();

/** Drives `camera` for the outside views. update() returns false for 'fpv' (the FPV rig owns the camera then). */
export function createViews(camera, { heightAt } = {}) {
  let heading = 0, pitchS = 0, bank = 0, fov = 70, last = '', t = 0, shotT = 0;
  const off = new THREE.Vector3(), cine = { x: 0, y: 0, z: 0, set: false };
  const camQ = new THREE.Quaternion();
  const ground = (x, z) => { const h = heightAt ? heightAt(x, z) : 0; return Number.isFinite(h) ? h : 0; };
  function setFov(v) { if (Math.abs(camera.fov - v) > 1e-3) { camera.fov = v; camera.updateProjectionMatrix(); } }
  function flightHeading(f) {
    const fw = f.forward;
    if (fw && Math.hypot(fw.x, fw.z) > 0.2) return Math.atan2(-fw.x, -fw.z);
    return typeof f.yaw === 'number' ? f.yaw : heading;
  }
  const api = {
    view: 'fpv',
    reset() { last = ''; cine.set = false; },
    /** opts: { view, shake 0..1, boostSpeed, rnd } */
    update(dt, f, opts = {}) {
      const view = VIEW_IDS.includes(opts.view) ? opts.view : 'fpv';
      api.view = view;
      if (view === 'fpv') { last = view; return false; }
      const C = VIEW, fresh = view !== last;
      last = view; t += dt;
      const pos = f.pos, vel = f.vel || { x: 0, y: 0, z: 0 };
      const hd = flightHeading(f);
      if (fresh) { heading = hd; pitchS = 0; bank = 0; cine.set = false; }
      heading += wrap(hd - heading) * k(C.headingRate, dt);
      heading = wrap(heading);
      const spd = Math.min(1, (f.speed || 0) / (opts.boostSpeed || 60));
      const trauma = Math.min(1, opts.shake || 0), s = trauma * trauma;

      if (view === 'chase' || view === 'far') {
        const far = view === 'far';
        const dist = far ? C.farDist : C.chaseDist, h = far ? C.farHeight : C.chaseHeight;
        const wantPitch = f.grounded ? 0 : Math.max(-1.1, Math.min(1.1, (f.pitch || 0) * C.chasePitch));
        pitchS += (wantPitch - pitchS) * k(4, dt);
        const o = chaseOffset(heading, pitchS, dist, h);
        _look.set(o.x - vel.x * C.speedLag, o.y - vel.y * C.speedLag, o.z - vel.z * C.speedLag);
        if (fresh) off.copy(_look); else off.lerp(_look, k(C.offsetRate, dt));
        camera.position.copy(pos).add(off);
        const g = ground(camera.position.x, camera.position.z) + C.clearance;
        if (camera.position.y < g) camera.position.y = g;
        const la = far ? C.farLook : C.chaseLook;
        _look.set(pos.x - Math.sin(heading) * la, pos.y + (far ? 0 : 0.15) + Math.sin(pitchS) * la * 0.5, pos.z - Math.cos(heading) * la);
        // look between the drone and a point ahead of it, so the drone sits in the lower middle of the frame
        _look.lerp(pos, far ? 0.55 : 0.35);
        camera.up.set(0, 1, 0);
        camera.lookAt(_look);
        bank += ((f.grounded ? 0 : (f.roll || 0)) * C.chaseBank - bank) * k(5, dt);
        if (Math.abs(bank) > 1e-4) camera.quaternion.multiply(_q.setFromAxisAngle(_ax, -bank));
        const target = (far ? C.farFov : C.chaseFov) + C.speedFov * spd + (f.boosting ? 4 : 0);
        fov = fresh ? target : fov + (target - fov) * k(4, dt);
        setFov(fov);
      } else if (view === 'top') {
        const H = C.topHeight + C.topSpeedHeight * (f.speed || 0);
        const fx = -Math.sin(heading), fz = -Math.cos(heading);
        _look.set(pos.x + fx * H * 0.12, pos.y, pos.z + fz * H * 0.12);       // the drone a little below centre
        const ty = Math.max(pos.y + H, ground(pos.x, pos.z) + H * 0.5);
        _up.set(pos.x - fx * H * 0.05, ty, pos.z - fz * H * 0.05);
        if (fresh) camera.position.copy(_up); else camera.position.lerp(_up, k(8, dt));
        camera.up.set(fx, 0, fz);                                               // the heading points up the screen
        camera.lookAt(_look);
        fov = C.topFov; setFov(fov);
      } else if (view === 'cine') {
        shotT += dt;
        const d = cine.set ? Math.hypot(cine.x - pos.x, cine.y - pos.y, cine.z - pos.z) : 1e9;
        let cut = !cine.set || d > C.cineMaxDist || shotT > C.cineShot + (f.speed > 5 ? 0 : 6);
        if (!cut && d > C.cineMinDist * 1.5) {
          // passed by and heading away: cut ahead again
          const hx = vel.x, hz = vel.z, dx = pos.x - cine.x, dz = pos.z - cine.z;
          if (Math.hypot(hx, hz) > 5 && hx * dx + hz * dz > 0 && d > C.cineMinDist * 2.2) cut = true;
        }
        if (!cut && (t * 4 | 0) !== ((t - dt) * 4 | 0) && !lineOfSight(heightAt, cine, pos, 0.2)) cut = true;
        if (cut) {
          const s2 = pickCineSpot(pos, vel, hd, heightAt, opts.rnd || Math.random, C);
          cine.x = s2.x; cine.y = s2.y; cine.z = s2.z; cine.set = true; shotT = 0;
          camera.position.set(cine.x, cine.y, cine.z);
          camera.up.set(0, 1, 0); camera.lookAt(pos); camQ.copy(camera.quaternion);
        }
        camera.position.set(cine.x, cine.y, cine.z);
        camera.up.set(0, 1, 0);
        camera.lookAt(pos);
        _q2.copy(camera.quaternion);
        camQ.slerp(_q2, k(cut ? 1e3 : 7, dt));                                // a camera operator's slight lag
        camera.quaternion.copy(camQ);
        const dist = Math.max(1, Math.hypot(cine.x - pos.x, cine.y - pos.y, cine.z - pos.z));
        const target = Math.max(14, Math.min(70, 2 * Math.atan(C.cineFrame / dist) * 180 / Math.PI));
        fov = cut ? target : fov + (target - fov) * k(2.5, dt);
        setFov(fov);
      }
      if (s > 0.001 && view !== 'top') {
        const a = s * 0.012 * (view === 'cine' ? 0.5 : 1);
        _q.setFromEuler(_e.set(Math.sin(t * 37.1) * a, Math.sin(t * 29.3 + 1) * a, Math.sin(t * 23.7 + 2) * a * 2));
        camera.quaternion.multiply(_q);
      }
      return true;
    },
  };
  return api;
}
