// Signal: quality from distance to the relay mast, terrain line of sight and play-area bounds.
import * as THREE from 'three';
import { registerTuning } from '../config.js';
import { clamp01, damp, smoothstep } from '../core/math.js';
import { LAYOUT } from '../world/layout.js';
import { heightAt, segmentHitsTerrain } from '../world/terrain.js';

const T = registerTuning('signal', {
  baseRange: 1500,         // m
  destroyedRangeMult: 0.45,
  fullFraction: 0.55,      // full quality inside this fraction of range
  losBlockedFactor: 0.3,   // quality multiplier when terrain blocks the mast
  losInterval: 0.3,        // s between line-of-sight tests
  losClearance: 2,         // m
  losSmooth: 4,            // 1/s smoothing of the LOS factor
  outsideFalloff: 180,     // m beyond playRadius over which signal fades to 0
  fallLambda: 3,           // 1/s smoothing when quality drops
  riseLambda: 1.5,         // 1/s smoothing when quality rises
  rangeLambda: 1.2,        // 1/s smoothing of range when the mast dies
  weakBelow: 0.35,
  restoredAbove: 0.5,
  graceTime: 3,            // s at zero before the drone is lost
}, {
  baseRange: { min: 300, max: 4000, step: 50 },
  destroyedRangeMult: { min: 0.1, max: 1, step: 0.01 },
  fullFraction: { min: 0.1, max: 1, step: 0.01 },
  losBlockedFactor: { min: 0, max: 1, step: 0.01 },
  losInterval: { min: 0.05, max: 2, step: 0.05 },
  losClearance: { min: 0, max: 20, step: 0.5 },
  losSmooth: { min: 0.5, max: 20, step: 0.5 },
  outsideFalloff: { min: 20, max: 600, step: 10 },
  fallLambda: { min: 0.5, max: 20, step: 0.5 },
  riseLambda: { min: 0.5, max: 20, step: 0.5 },
  rangeLambda: { min: 0.1, max: 10, step: 0.1 },
  weakBelow: { min: 0.05, max: 0.9, step: 0.01 },
  restoredAbove: { min: 0.1, max: 1, step: 0.01 },
  graceTime: { min: 0.5, max: 15, step: 0.1 },
});

const _top = new THREE.Vector3();

export function createSignal(game) {
  let mast = null;
  let mastList = null;
  let losTimer = 0;
  let losTarget = 1;
  let los = 1;
  let weak = false, lost = false, lostFired = false;
  let snap = true;

  const signal = { quality: 1, range: T.baseRange, lostFor: 0, losBlocked: false, update, reset, mastTop: _top };

  game.events.on('player:launch', () => { snap = true; signal.lostFor = 0; lost = lostFired = false; });

  function findMast() {
    const list = game.world && game.world.targets;
    if (list !== mastList || !mast) {
      mastList = list || null;
      mast = list ? list.find(t => t.id === 'relay-mast') || null : null;
    }
    return mast;
  }

  function mastTop() {
    const m = findMast();
    if (m) return _top.set(m.pos.x, m.pos.y + m.height, m.pos.z);
    const R = LAYOUT.sites.relay;
    return _top.set(R.x, heightAt(R.x, R.z) + 62, R.z);
  }

  function update(dt) {
    const p = game.player;
    if (!p) return;
    if (game.state && game.state !== 'playing') return;
    if (p.state !== 'flying') { signal.lostFor = 0; return; }

    const m = findMast();
    const rangeTarget = T.baseRange * (m && !m.alive ? T.destroyedRangeMult : 1);
    signal.range = snap ? rangeTarget : damp(signal.range, rangeTarget, T.rangeLambda, dt);
    const R = signal.range;

    const top = mastTop();
    const d = top.distanceTo(p.pos);
    const qDist = 1 - smoothstep(R * T.fullFraction, R, d);

    losTimer -= dt;
    if (losTimer <= 0 || snap) {
      losTimer = T.losInterval;
      signal.losBlocked = segmentHitsTerrain(top, p.pos, T.losClearance, 12) >= 0;
      losTarget = signal.losBlocked ? T.losBlockedFactor : 1;
    }
    los = snap ? losTarget : damp(los, losTarget, T.losSmooth, dt);

    const r = Math.hypot(p.pos.x, p.pos.z);
    const qBounds = 1 - clamp01((r - LAYOUT.playRadius) / T.outsideFalloff);

    const target = clamp01(qDist * los * qBounds);
    if (snap) { signal.quality = target; snap = false; }
    else signal.quality = damp(signal.quality, target, target < signal.quality ? T.fallLambda : T.riseLambda, dt);
    if (signal.quality < 0.005 && target === 0) signal.quality = 0;
    if (signal.quality > 0.999 && target === 1) signal.quality = 1;
    const q = signal.quality;
    p.signal = q;

    if (!weak && q < T.weakBelow) { weak = true; game.events.emit('signal:weak', { quality: q }); }
    else if (weak && q > T.restoredAbove) { weak = false; game.events.emit('signal:restored', { quality: q }); }

    if (q <= 0) {
      if (!lost) { lost = true; game.events.emit('signal:lost', { quality: 0 }); }
      signal.lostFor += dt;
      if (!lostFired && signal.lostFor >= T.graceTime) { lostFired = true; p.destroy('signal'); }
    } else {
      lost = false; lostFired = false; signal.lostFor = 0;
    }
  }

  function reset() {
    signal.quality = 1; signal.range = T.baseRange; signal.lostFor = 0; signal.losBlocked = false;
    losTimer = 0; losTarget = 1; los = 1; weak = lost = lostFired = false; snap = true;
    mast = null; mastList = null;
    if (game.player) game.player.signal = 1;
  }

  return signal;
}
