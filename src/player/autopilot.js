// A simple autopilot that flies the player drone: picks the most urgent enemy, leads it and rams.
// Used by the headless bot test (?bot=1) and as an attract/demo mode. It writes into the same
// `controls` object the input module produces, so it exercises the real flight model.
import * as THREE from 'three';
import { clamp, wrapAngle } from '../core/math.js';

const _lead = new THREE.Vector3(), _d = new THREE.Vector3();

export function createAutopilot(game) {
  const ap = { enabled: false, target: null, skill: 1 };

  function pick() {
    const list = game.enemies?.list, p = game.player; let best = null, bestS = Infinity;
    if (!list) return null;
    const podsAlive = list.some(e => e.type === 'carrierPod' || e.type === 'pod');
    for (const e of list) {
      if (!e.alive) continue;
      if (e.isBoss && podsAlive && (e.type === 'carrier')) continue;      // core is immune until pods die
      const dp = e.pos.distanceTo(p.pos), dt = e.target && e.target.alive ? e.pos.distanceTo(e.target.pos) : 900;
      const s = dp + dt * 1.2 + (ap.target === e ? -120 : 0);
      if (s < bestS) { bestS = s; best = e; }
    }
    return best;
  }

  ap.apply = (controls, dt) => {
    if (!ap.enabled) return controls;
    const p = game.player, f = p.flight;
    controls.forward = 0; controls.strafe = 0; controls.vertical = 0; controls.yawRate = 0; controls.pitchRate = 0;
    controls.lookYaw = 0; controls.lookPitch = 0; controls.boost = false;
    if (p.state === 'selecting') { controls.confirm = p.selectTimer < p.selectTimeout - 0.6; return controls; }
    if (p.state !== 'flying' && p.state !== 'launching') return controls;

    ap.target = pick();
    let aimDist = 0;
    if (ap.target) {
      const e = ap.target, dist = e.pos.distanceTo(p.pos), tl = clamp(dist / Math.max(p.speed, 34), 0, 2.5);
      _lead.copy(e.pos).addScaledVector(e.vel, tl);
      aimDist = dist;
    } else {
      // loiter over the valley
      const a = (game.time.now * 0.12) % (Math.PI * 2);
      _lead.set(Math.cos(a) * 320, 150, Math.sin(a) * 320 + 80);
      aimDist = 999;
    }
    _d.subVectors(_lead, p.pos);
    const len = _d.length() || 1;
    let wantYaw = Math.atan2(-_d.x, -_d.z), wantPitch = Math.asin(clamp(_d.y / len, -1, 1));
    // do not fly into the ground
    const agl = p.pos.y - game.world.heightAt(p.pos.x, p.pos.z);
    const ahead = game.world.heightAt(p.pos.x + f.forward.x * 60, p.pos.z + f.forward.z * 60);
    if (agl < 22 || p.pos.y - ahead < 18) wantPitch = Math.max(wantPitch, 0.35);
    // do not fly into buildings: if a structure sits on the path ahead and we are below its roof, climb over it
    const look = Math.max(60, p.speed * 1.6);
    for (const t of game.world.targets) {
      if (!t.alive) continue;
      const rx = t.pos.x - p.pos.x, rz = t.pos.z - p.pos.z, along = rx * f.forward.x + rz * f.forward.z;
      if (along < -t.radius || along > look + t.radius) continue;
      const side = Math.abs(rx * f.forward.z - rz * f.forward.x);
      if (side < t.radius + 9 && p.pos.y < t.pos.y + t.height + 12) { wantPitch = Math.max(wantPitch, 0.55); if (along < 40) wantYaw += 0.9; break; }
    }
    const ey = wrapAngle(wantYaw - (f.aimYaw ?? f.yaw)), ep = wantPitch - (f.aimPitch ?? f.pitch);
    const rate = 3.4 * ap.skill;
    controls.lookYaw = -clamp(ey * 6 * dt, -rate * dt, rate * dt);
    controls.lookPitch = clamp(ep * 6 * dt, -rate * dt, rate * dt);
    const err = Math.hypot(ey, ep);
    controls.forward = err > 1.6 ? 0.3 : 1;
    controls.boost = !!ap.target && err < 0.3 && aimDist > 25 && (f.boostCharge > 0.25 || f.boosting);
    return controls;
  };
  return ap;
}
