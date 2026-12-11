// Player feel effects: rotor wash kicking up dust and grass near the ground, spray and a rooster tail
// when skimming water, a dust ring on takeoff and landing, speed streaks at boost speed.
// Reads game.player (pos, vel, speed, boosting, state, alive) and game.player.flight (thrust, grounded,
// aglHint, armed: all optional). No allocations per frame.
import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { SHAPE } from './particles.js';
import { DECAL } from './decals.js';

const _v = new THREE.Vector3(), _f = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3(), _c = new THREE.Color();
const rnd = (a = 1) => (Math.random() - 0.5) * 2 * a;

export function createPlayerFx(game, fx, { smoke, fine, glow, decals, dust }) {
  const low = () => game.settings?.quality === 'low';
  const world = () => game.world;
  const surf = (x, z) => world()?.surfaceAt ? world().surfaceAt(x, z) : (world()?.heightAt ? world().heightAt(x, z) : 0);
  const wet = (x, z) => { const w = world(); return !!(w?.waterDepth && w.waterDepth(x, z) > 0.2); };
  const dustCol = new THREE.Color(), grassCol = new THREE.Color(), sprayCol = new THREE.Color('#dfe4e4'), streakCol = new THREE.Color();
  function theme() {
    const th = game.theme || {};
    dustCol.set(th.road || '#a89a80').lerp(_c.set(th.fields?.[0] || '#9d9267'), 0.35);
    grassCol.set(th.grass?.[0] || '#6c7552');
    streakCol.set('#e8ecf0');
  }
  theme();

  let washAcc = 0, trailAcc = 0, streakAcc = 0, lastRing = -10;

  function groundRing(pos, size, n, strength = 1) {
    const g = surf(pos.x, pos.z), water = wet(pos.x, pos.z);
    if (low()) n = Math.ceil(n * 0.5);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 6.283 + rnd(0.2), sp = (6 + Math.random() * 6) * strength;
      const j = smoke.spawn(pos.x + Math.cos(a) * 0.8, g + 0.3, pos.z + Math.sin(a) * 0.8, Math.cos(a) * sp, 0.4 + Math.random() * 0.8, Math.sin(a) * sp,
        1.4 + Math.random() * 1.2, size * 0.25, size * (0.7 + Math.random() * 0.5), SHAPE.SMOKE);
      const col = water ? sprayCol : dustCol;
      smoke.color(j, col, col, water ? 0.4 : 0.5, 0); smoke.motion(j, 2.2, -0.15, 0.6);
    }
    // grass clippings / grit
    for (let i = 0; i < n * 0.8; i++) {
      const a = Math.random() * 6.283, sp = (4 + Math.random() * 7) * strength;
      const j = fine.spawn(pos.x + rnd(1.5), g + 0.2, pos.z + rnd(1.5), Math.cos(a) * sp, 1.5 + Math.random() * 3, Math.sin(a) * sp, 0.8 + Math.random() * 0.8, 0.07 + Math.random() * 0.06, 0.07, water ? SHAPE.DOT : SHAPE.LEAF);
      const col = water ? sprayCol : (Math.random() < 0.6 ? grassCol : dustCol);
      fine.color(j, col, col, 1, 0.8); fine.motion(j, 1.2, 7, 0.3); fine.vrot[j] = rnd(12); fine.floor[j] = g + 0.02; fine.fadeIn[j] = 0;
    }
    if (water) { decals.add(DECAL.RIPPLE, pos.x, world()?.waterLevel ?? g, pos.z, 3, 1.6, 4); decals.add(DECAL.FOAM, pos.x, world()?.waterLevel ?? g, pos.z, 4, 3, 1.4); }
  }

  const subs = [];
  const on = (n, f) => subs.push(game.events.on(n, f));
  const takeoff = p => {
    if (fx.clock - lastRing < 0.5) return; lastRing = fx.clock;
    const pos = game.player?.pos || p?.pad?.pos; if (!pos) return;
    groundRing(pos, 3.2, 22, 1.2);
  };
  on('player:takeoff', takeoff);
  on('player:launch', takeoff);
  on('player:landed', p => {
    const pos = game.player?.pos || p?.pad?.pos; if (!pos) return;
    const s = clamp((p?.speed ?? 2) / 4, 0.4, 2);
    groundRing(pos, 2.4 * s, Math.round(10 + 8 * s), s);
    if ((p?.quality ?? 1) < 0.4) { fx.trauma = Math.min(1, fx.trauma + 0.35); fx.feed.glitch = Math.max(fx.feed.glitch, 0.4); }
  });
  on('player:armed', () => { const pos = game.player?.pos; if (pos) groundRing(pos, 1.6, 8, 0.4); });
  on('theme:changed', theme);

  return {
    reset() { washAcc = trailAcc = streakAcc = 0; },
    update(dtReal, dt) {
      const pl = game.player, cam = game.camera;
      if (!pl?.alive || !pl.pos || !cam || dt <= 0 || game.freeCam) return;
      const fl = pl.flight || {}, pos = pl.pos, vel = pl.vel, speed = pl.speed ?? (vel ? vel.length() : 0);
      const g = surf(pos.x, pos.z), agl = fl.aglHint ?? (pos.y - g), water = wet(pos.x, pos.z);
      const thrust = fl.thrust ?? (pl.state === 'flying' || pl.state === 'launching' ? 0.55 : 0);
      const armed = fl.armed ?? (pl.state !== 'ready');

      // rotor wash: a disc of dust or spray under the drone, stronger the lower and harder it pushes
      const WASH = 8;
      if (armed && agl < WASH && thrust > 0.05) {
        const k = thrust * (1 - agl / WASH);
        washAcc += dt * k * (low() ? 30 : 70);
        while (washAcc >= 1) {
          washAcc -= 1;
          const a = Math.random() * 6.283, r = 0.6 + Math.random() * 1.6, sp = 4 + 7 * k;
          const x = pos.x + Math.cos(a) * r, z = pos.z + Math.sin(a) * r;
          if (water) {
            const j = fine.spawn(x, g + 0.15, z, Math.cos(a) * sp + vel.x * 0.3, 0.8 + Math.random() * 1.5, Math.sin(a) * sp + vel.z * 0.3, 0.9 + Math.random() * 0.6, 0.25, 1.4 + Math.random(), SHAPE.SMOKE);
            fine.color(j, sprayCol, sprayCol, 0.35, 0); fine.motion(j, 2.4, -0.2, 0.5);
            if (Math.random() < 0.3) decals.add(DECAL.RIPPLE, x, world()?.waterLevel ?? g, z, 1 + Math.random(), 1.1, 3);
          } else {
            const j = fine.spawn(x, g + 0.2, z, Math.cos(a) * sp + vel.x * 0.3, 0.3 + Math.random() * 0.8, Math.sin(a) * sp + vel.z * 0.3, 1 + Math.random() * 0.8, 0.3, 1.6 + Math.random() * 1.2, SHAPE.SMOKE);
            fine.color(j, dustCol, dustCol, 0.3 * k + 0.1, 0); fine.motion(j, 2.4, -0.1, 0.5);
            if (Math.random() < 0.35) {
              const q = fine.spawn(x, g + 0.1, z, Math.cos(a) * sp * 0.8, 1 + Math.random() * 2.5, Math.sin(a) * sp * 0.8, 0.6 + Math.random() * 0.5, 0.07, 0.07, SHAPE.LEAF);
              fine.color(q, grassCol, grassCol, 1, 0.8); fine.motion(q, 1.5, 6, 0.3); fine.vrot[q] = rnd(14); fine.floor[q] = g + 0.02; fine.fadeIn[q] = 0;
            }
          }
        }
      }

      // low fast pass: a dust trail on the ground, or a rooster tail of spray over water
      if (speed > 16 && agl < 7 && vel) {
        const k = clamp((speed - 16) / 30, 0, 1) * (1 - agl / 7);
        trailAcc += dt * k * (low() ? 40 : 90);
        _f.copy(vel); _f.y = 0; const hs = _f.length(); if (hs > 0.1) _f.multiplyScalar(1 / hs); else _f.set(0, 0, -1);
        _r.set(-_f.z, 0, _f.x);
        let alt = 0;
        while (trailAcc >= 1) {
          trailAcc -= 1;
          // every other puff is thrown up 2-6 m AHEAD and off to the side, under the lens, so it whips past
          // the camera from the pilot's seat; the rest form the trail behind
          let x, z;
          if ((alt++ & 1) === 0) { const side = (Math.random() < 0.5 ? -1 : 1) * (1.5 + Math.random() * 2.5), ah = 2 + Math.random() * 4 + speed * 0.1;
            x = pos.x + _f.x * ah + _r.x * side; z = pos.z + _f.z * ah + _r.z * side; }
          else { x = pos.x - vel.x * 0.06 + rnd(0.8); z = pos.z - vel.z * 0.06 + rnd(0.8); }
          if (water) {
            const wl = world()?.waterLevel ?? g;
            for (let d = 0; d < 2; d++) {
              const j = fine.spawn(x, wl + 0.1, z, vel.x * 0.45 + rnd(2), 3 + Math.random() * 6 * k, vel.z * 0.45 + rnd(2), 0.7 + Math.random() * 0.6, 0.1 + Math.random() * 0.06, 0.06, SHAPE.STREAK);
              fine.color(j, sprayCol, sprayCol, 0.95, 0.3); fine.motion(j, 0.6, 9.8, 0); fine.stretch[j] = 0.06; fine.floor[j] = wl - 0.3; fine.fadeIn[j] = 0;
            }
            if (Math.random() < 0.5) { const m = smoke.spawn(x, wl + 0.6, z, vel.x * 0.25, 1.5, vel.z * 0.25, 1.2, 0.8, 3, SHAPE.SMOKE); smoke.color(m, sprayCol, sprayCol, 0.4, 0); smoke.motion(m, 1.5, -0.3, 0.8); }
            if (Math.random() < 0.15) decals.add(DECAL.FOAM, x, wl, z, 2 + Math.random() * 2, 2.5, 1.6);
          } else {
            const j = smoke.spawn(x, g + 0.4, z, vel.x * 0.25 + rnd(1.5), 0.8 + Math.random() * 1.2, vel.z * 0.25 + rnd(1.5), 1.6 + Math.random() * 1.2, 0.8, 2.6 + Math.random() * 1.5, SHAPE.SMOKE);
            smoke.color(j, dustCol, dustCol, 0.4 * k + 0.12, 0); smoke.motion(j, 1.6, -0.15, 0.8);
            if (Math.random() < 0.5) {   // grit kicked up with it
              const q = fine.spawn(x, g + 0.2, z, vel.x * 0.3 + rnd(2), 2 + Math.random() * 3, vel.z * 0.3 + rnd(2), 0.6 + Math.random() * 0.5, 0.07, 0.06, SHAPE.CHUNK);
              fine.color(q, dustCol, grassCol, 1, 0.8); fine.motion(q, 0.8, 9, 0); fine.floor[q] = g + 0.02; fine.fadeIn[q] = 0;
            }
          }
        }
      }

      // speed streaks: motes of air hanging in space that the lens tears past at boost speed
      const sk = clamp((speed - 34) / 26, 0, 1) * (pl.boosting ? 1 : 0.45);
      if (sk > 0 && vel) {
        streakAcc += dt * sk * (low() ? 50 : 130);
        _f.copy(vel).normalize();
        _u.set(0, 1, 0); _r.crossVectors(_f, _u); if (_r.lengthSq() < 0.01) _r.set(1, 0, 0); _r.normalize(); _u.crossVectors(_r, _f);
        while (streakAcc >= 1) {
          streakAcc -= 1;
          const a = Math.random() * 6.283, rad = 1.6 + Math.random() * 6, ahead = 12 + Math.random() * 34;
          _v.copy(pos).addScaledVector(_f, ahead).addScaledVector(_r, Math.cos(a) * rad).addScaledVector(_u, Math.sin(a) * rad * 0.75);
          if (_v.y < surf(_v.x, _v.z) + 0.3) continue;
          const sz = 0.03 + Math.random() * 0.02;
          const j = glow.spawn(_v.x, _v.y, _v.z, 0, 0, 0, 0.9, sz, sz, SHAPE.STREAK);
          glow.color(j, streakCol, streakCol, 0.5 * sk, 0.5 * sk); glow.motion(j, 0, 0, 0); glow.stretch[j] = 0.08; glow.fadeIn[j] = 0.15;
        }
      }
    },
    dispose() { subs.forEach(u => u()); },
  };
}
