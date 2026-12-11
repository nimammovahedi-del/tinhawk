// Autopilot: flies the player drone through the real controls (angle mode) and the real physics.
// Used by the headless bot test (?bot=1) and as an attract / demo mode. It writes into the same `controls`
// object the input module produces.
//
// Behaviour: on the pad it arms (throttle low), waits for the spin-up and lifts off along the rail. In the
// air it rams the most urgent enemy (leading it, boosting when lined up), otherwise follows the mission
// markers (gates, waypoints, objectives), otherwise loiters. It looks ahead along its path for terrain,
// water banks, buildings and world.obstacles and climbs over them. When the battery or the hull runs low it
// flies to the nearest active pad, slows to a hover, sinks onto it and pits until recharged and repaired.
// Tipped over: holds ARM to turtle back. Out of airframes: does nothing.
import * as THREE from 'three';
import { clamp, wrapAngle } from '../core/math.js';
import { FLIGHT } from './flight.js';

const LOOK_T = [0.4, 0.8, 1.3, 2.0, 3.0], OB_T = [0.6, 1.2, 2];
const _lead = new THREE.Vector3(), _d = new THREE.Vector3(), _q = [];

export function createAutopilot(game) {
  const ap = { enabled: false, target: null, skill: 1, mode: 'idle', pad: null, goal: null };
  let armWait = 0, pitWait = 0;

  function pick() {
    const list = game.enemies?.list, p = game.player; let best = null, bestS = Infinity;
    if (!list) return null;
    const podsAlive = list.some(e => (e.type === 'carrierPod' || e.type === 'pod') && e.alive);
    for (const e of list) {
      if (!e.alive) continue;
      if (e.isBoss && podsAlive && e.type === 'carrier') continue;      // core is immune until pods die
      if (e.def?.immuneWhilePods && e.podsAlive > 0) continue;
      const dp = e.pos.distanceTo(p.pos), dt = e.target && e.target.alive ? e.pos.distanceTo(e.target.pos) : 900;
      // armoured raiders only fall to a fast ram: prefer others unless we have boost
      const armour = e.def?.armorSpeed ? (p.flight.boostCharge > 0.5 ? 0 : 400) : 0;
      const s = dp + dt * 1.2 + armour + (ap.target === e ? -120 : 0);
      if (s < bestS) { bestS = s; best = e; }
    }
    return best;
  }
  function nearestPad() {
    const pads = game.world.pads || [], p = game.player.pos; let best = null, bd = Infinity;
    for (const pad of pads) { const d = Math.hypot(pad.pos.x - p.x, pad.pos.z - p.z); if (d < bd) { bd = d; best = pad; } }
    return best;
  }
  function markerGoal() {
    const ms = game.mission?.markers;
    if (!ms || !ms.length) return null;
    const p = game.player.pos; let best = null, bd = Infinity;
    for (const m of ms) {
      if (!m || !m.pos) continue;
      const pri = m.kind === 'gate' ? 0 : m.kind === 'waypoint' ? 50 : m.kind === 'objective' ? 150 : m.kind === 'land' ? 100 : 400;
      if (m.kind === 'friendly') continue;
      const d = m.pos.distanceTo(p) + pri;
      if (d < bd) { bd = d; best = m; }
    }
    return best;
  }
  const surf = (x, z) => (game.world.surfaceAt || game.world.heightAt)(x, z);

  function zero(c) {
    c.forward = 0; c.strafe = 0; c.vertical = 0; c.yawRate = 0; c.pitchRate = 0; c.rollRate = 0; c.throttle = -1;
    c.lookYaw = 0; c.lookPitch = 0; c.boost = false; c.arm = false; c.armHeld = false; c.modeToggle = false;
  }

  ap.apply = (controls, dt) => {
    if (!ap.enabled) return controls;
    const c = controls, p = game.player, f = p.flight;
    zero(c);
    if (f.mode !== 'angle' || f.rigid) { if (game.settings) { game.settings.flightMode = 'angle'; game.settings.rigidCam = false; } f.setRigid?.(false); f.setMode?.('angle'); }
    switch (p.state) {
      case 'selecting': c.confirm = p.selectTimer < p.selectTimeout - 0.6; return c;
      case 'flipped': c.armHeld = true; return c;
      case 'ready':
      case 'landed': return ground(c, dt);
      case 'launching':
      case 'flying': return fly(c, dt);
      default: return c;
    }
  };

  function ground(c, dt) {
    const p = game.player, f = p.flight;
    // pit stop: wait until charged and repaired
    if (p.state === 'landed' && p.onPad && (p.battery < 0.97 || p.hull < p.maxHull * 0.95)) { ap.mode = 'pit'; pitWait += dt; if (pitWait < 30) return c; }
    pitWait = 0; ap.mode = 'takeoff';
    if (!f.armed) { armWait += dt; if (armWait > 0.25) { c.arm = true; armWait = 0; } return c; }
    if ((f.spool ?? 1) < 1) return c;
    // lift off: straight up off a field, along the rail off a pad
    c.vertical = 1;
    if (p.state === 'ready') c.forward = 1;
    return c;
  }

  function fly(c, dt) {
    const p = game.player, f = p.flight, pos = p.pos, w = game.world;
    const lowBattery = p.battery < 0.22 || p.hull < 30;
    let landing = false, aimDist = 999, attacking = false, cruise = 1;

    if (lowBattery && w.pads?.length) {
      ap.pad = ap.mode === 'land' && ap.pad && w.pads.includes(ap.pad) ? ap.pad : nearestPad();
      ap.mode = 'land'; landing = true; ap.target = null;
    } else {
      ap.target = pick();
      if (ap.target) ap.mode = 'attack'; else { ap.goal = markerGoal(); ap.mode = ap.goal ? 'marker' : 'loiter'; }
    }

    let wantPitchMin = -1.2;
    if (landing) return land(c, dt);
    if (ap.mode === 'attack') {
      // lead by the closing time (relative speed along the line of sight)
      const e = ap.target, dist = e.pos.distanceTo(pos);
      _d.subVectors(e.pos, pos).divideScalar(Math.max(dist, 1e-3));
      const closing = f.vel.dot(_d) - e.vel.dot(_d);
      const tl = clamp(dist / Math.max(closing, 15), 0, 2.5);
      _lead.copy(e.pos).addScaledVector(e.vel, tl);
      aimDist = dist; attacking = true;
    } else if (ap.mode === 'marker') {
      const m = ap.goal;
      _lead.copy(m.pos);
      if (m.kind !== 'gate') _lead.y = Math.max(_lead.y, surf(m.pos.x, m.pos.z) + 25);
      aimDist = m.pos.distanceTo(pos);
      if (aimDist < 60) cruise = 0.7;
    } else {
      const a = (game.time.now * 0.12) % (Math.PI * 2);
      _lead.set(Math.cos(a) * 320, 150, Math.sin(a) * 320 + 80);
    }
    _d.subVectors(_lead, pos);
    const len = _d.length() || 1;
    let wantYaw = Math.atan2(-_d.x, -_d.z), wantPitch = Math.asin(clamp(_d.y / len, -1, 1));

    // ---- look ahead for terrain (and the river banks): climb early enough
    const sp = Math.max(f.speed, 10);
    const margin = attacking && aimDist < 80 ? 5 : 12;
    for (const t of LOOK_T) {
      const fx = pos.x + (f.vel.x * 0.6 + f.forward.x * sp * 0.4) * t, fz = pos.z + (f.vel.z * 0.6 + f.forward.z * sp * 0.4) * t;
      const need = surf(fx, fz) + margin + sp * 0.08;
      const yAt = pos.y + f.vel.y * t * 0.5;
      if (yAt < need) wantPitchMin = Math.max(wantPitchMin, Math.atan2(need - pos.y + 4, sp * t));
    }
    const agl = f.aglHint ?? (pos.y - surf(pos.x, pos.z));
    if (agl < 6) wantPitchMin = Math.max(wantPitchMin, 0.35);
    // ---- buildings and obstacles ahead: climb over them
    const look = Math.max(60, p.speed * 2);
    for (const t of w.targets || []) {
      if (!t.alive || t.kind === 'bridge' || t.site === 'bridge') continue;     // the bridge shape lives in world.obstacles
      const rx = t.pos.x - pos.x, rz = t.pos.z - pos.z, along = rx * f.forward.x + rz * f.forward.z;
      if (along < -t.radius || along > look + t.radius) continue;
      const side = Math.abs(rx * f.forward.z - rz * f.forward.x);
      if (side < t.radius + 9 && pos.y < t.pos.y + t.height + 10) { wantPitchMin = Math.max(wantPitchMin, Math.atan2(t.pos.y + t.height + 12 - pos.y, Math.max(8, along))); }
    }
    const ob = w.obstacles;
    if (ob?.query) {
      for (const k of OB_T) {
        const qx = pos.x + f.vel.x * k, qz = pos.z + f.vel.z * k;
        const list = ob.query(qx, qz, 14, _q);
        for (let i = 0; i < list.length; i++) {
          const o = list[i];
          if ((o.y1 ?? 0) + 6 < pos.y) continue;
          const dd = Math.max(6, Math.hypot(o.x - pos.x, o.z - pos.z));
          wantPitchMin = Math.max(wantPitchMin, Math.atan2((o.y1 ?? pos.y) + 8 - pos.y, dd));
        }
      }
    }
    // ---- ceiling
    if (pos.y > (w.layout?.ceiling ?? 420) - 20) wantPitch = Math.min(wantPitch, -0.1);
    wantPitch = clamp(Math.max(wantPitch, Math.min(wantPitchMin, 1.2)), -1.2, 1.2);

    steer(c, dt, wantYaw, wantPitch);
    const err = Math.hypot(wrapAngle(wantYaw - (f.aimYaw ?? f.yaw)), wantPitch - (f.aimPitch ?? f.pitch));
    c.forward = (err > 1.6 ? 0.4 : 1) * cruise;
    // close in but off the nose: brake to tighten the turn (radius ~ v^2 / a), then punch through
    if (attacking && aimDist < 140) {
      const offPath = f.speed > 5 ? Math.acos(clamp(_d.copy(_lead).sub(pos).normalize().dot(f.vel) / f.speed, -1, 1)) : 0;
      if (offPath > 0.9 && f.speed > 22) c.forward = -1;
      else if (offPath > 0.5 && f.speed > 30) c.forward = 0.3;
    }
    // boost when lined up on a target, or for armour, or to catch a runner
    const armour = ap.target?.def?.armorSpeed;
    c.boost = attacking && err < 0.3 && aimDist < 400 && (f.boostCharge > 0.25 || f.boosting) && (aimDist > 25 || !!armour);
    return c;
  }

  function steer(c, dt, wantYaw, wantPitch) {
    const f = game.player.flight;
    const ey = wrapAngle(wantYaw - (f.aimYaw ?? f.yaw)), ep = wantPitch - (f.aimPitch ?? f.pitch);
    const rate = 3.4 * ap.skill;
    c.lookYaw = -clamp(ey * 6 * dt, -rate * dt, rate * dt);
    c.lookPitch = clamp(ep * 6 * dt, -rate * dt, rate * dt);
  }

  // landing: fly toward the pad, slowing on a braking curve and sinking as it closes, then settle over
  // the pad centre and let the landing assist put it down. Velocity is steered in the drone's own frame
  // (forward / strafe), with the error fed back so wind does not push it off the pad.
  const _vd = new THREE.Vector3();
  let corrX = 0, corrZ = 0;
  function land(c, dt) {
    const p = game.player, f = p.flight, pos = p.pos, pad = ap.pad;
    if (!pad) return c;
    const dx = pad.pos.x - pos.x, dz = pad.pos.z - pos.z, d = Math.hypot(dx, dz) || 1e-3;
    const padY = pad.pos.y + 1;
    const T = FLIGHT;
    // braking curve: arrive at walking pace
    const want = Math.min(T.cruiseSpeed, Math.sqrt(2 * 3.2 * Math.max(0, d - 1.5)));
    _vd.set(dx / d * want, 0, dz / d * want);
    // integral-ish correction against wind drift (only when slow and close)
    const kI = d < 40 ? 0.8 : 0;
    corrX = clamp(corrX + (_vd.x - f.vel.x) * kI * dt, -6, 6); corrZ = clamp(corrZ + (_vd.z - f.vel.z) * kI * dt, -6, 6);
    if (d >= 40) { corrX *= 0.9; corrZ *= 0.9; }
    const vx = _vd.x + (_vd.x - f.vel.x) * 0.6 + corrX, vz = _vd.z + (_vd.z - f.vel.z) * 0.6 + corrZ;
    // face the pad while far, hold the heading when close
    if (d > 20) steer(c, dt, Math.atan2(-dx, -dz), 0);
    else steer(c, dt, f.aimYaw ?? f.yaw, 0);
    const yaw = f.yaw, hx = -Math.sin(yaw), hz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const along = vx * hx + vz * hz, side = vx * rx + vz * rz;
    c.forward = along >= 0 ? clamp(along / T.cruiseSpeed, 0, 1) : clamp(along / T.reverseSpeed, -1, 0);
    c.strafe = clamp(side / T.strafeSpeed, -1, 1);
    // height: glide down as it closes, stay clear of the ground on the way
    const hs = Math.hypot(f.vel.x, f.vel.z);
    if (d < 3.5 && hs < 2.5) { c.vertical = -1; return c; }
    const targetY = Math.max(padY + clamp(d * 0.25, 6, 60), surf(pos.x, pos.z) + 12);
    c.vertical = clamp((targetY - pos.y) * 0.25, -1, 1);
    return c;
  }

  return ap;
}
