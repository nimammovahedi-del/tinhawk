// Signal: link quality from the relay mast and any extra repeaters (missions add them at forward posts),
// terrain line of sight, play-area bounds and enemy jamming.
//
//   signal.quality 0..1, signal.range (mast range), signal.lostFor, signal.losBlocked
//   signal.addSource(pos, range, { name, height, los }) -> source   extra repeater (pos is copied). Repeaters are
//                                                      not line-of-sight tested unless los: true (they sit high on masts)
//   signal.removeSource(source), signal.clearSources()  (reset() clears them too)
//   signal.sources                                     extra sources [{ pos, range, name, los }]
//   signal.jammed 0..1                                 from enemies with def.jam (or e.jam) = { radius, strength }
//   signal.jammers                                     number of jammers currently affecting the link
//   events: signal:weak / signal:restored / signal:lost { quality }, signal:jammed { level }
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
  graceTime: 8,            // s at zero before the drone is lost (time to climb back into the link)
  jamMax: 0.92,            // jamming never removes more than this fraction of the link
  jamLambda: 2.5,          // 1/s smoothing of the jam level
  jamEventStep: 0.25,      // signal:jammed fires when the level crosses a multiple of this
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
  jamMax: { min: 0, max: 1, step: 0.01 },
  jamLambda: { min: 0.2, max: 20, step: 0.1 },
  jamEventStep: { min: 0.05, max: 1, step: 0.05 },
});

const _top = new THREE.Vector3();

/** Jamming of one jammer at distance d: full strength inside 45% of the radius, fading to 0 at the radius. */
export function jamAt(d, jam) {
  if (!jam || !(jam.radius > 0)) return 0;
  return clamp01(jam.strength ?? 0.6) * (1 - smoothstep(jam.radius * 0.45, jam.radius, d));
}

export function createSignal(game) {
  let mast = null;
  let mastList = null;
  let losTimer = 0;
  let losTarget = 1;
  let los = 1;
  let weak = false, lost = false, lostFired = false;
  let snap = true;
  let jamBucket = 0;
  const sources = [];

  const signal = {
    quality: 1, range: T.baseRange, lostFor: 0, losBlocked: false, mastTop: _top,
    jammed: 0, jammers: 0, sources, static: 0,
    update, reset, addSource, removeSource, clearSources,
    /** Static on the feed for `seconds` (a lightning hit): quality falls to 8 % of normal, never to a loss. */
    interfere(seconds = 1.2) { signal.static = Math.max(signal.static, seconds); game.events.emit('signal:static', { seconds }); },
  };

  game.events.on('player:launch', () => { snap = true; signal.lostFor = 0; lost = lostFired = false; });
  game.events.on('player:takeoff', () => { snap = true; signal.lostFor = 0; lost = lostFired = false; });

  function addSource(pos, range = 900, o = {}) {
    const s = { pos: new THREE.Vector3(pos.x, pos.y ?? heightAt(pos.x, pos.z), pos.z), range, name: o.name || 'Repeater', height: o.height ?? 12, testLos: !!o.los, los: 1, losTarget: 1, alive: true };
    sources.push(s);
    snap = true;
    return s;
  }
  function removeSource(s) { const i = sources.indexOf(s); if (i >= 0) sources.splice(i, 1); }
  function clearSources() { sources.length = 0; }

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

  const _st = new THREE.Vector3();
  function sourceQuality(s, p, dt, testLos) {
    if (s.alive === false) return 0;
    _st.set(s.pos.x, s.pos.y + s.height, s.pos.z);
    const d = _st.distanceTo(p.pos);
    const q = 1 - smoothstep(s.range * T.fullFraction, s.range, d);
    if (testLos && s.testLos) s.losTarget = segmentHitsTerrain(_st, p.pos, T.losClearance, 12) >= 0 ? T.losBlockedFactor : 1;
    s.los = snap ? s.losTarget : damp(s.los, s.losTarget, T.losSmooth, dt);
    return q * s.los;
  }

  function updateJam(dt) {
    const en = game.enemies, p = game.player;
    let keep = 1, n = 0;
    if (en && en.list && p) {
      for (let i = 0; i < en.list.length; i++) {
        const e = en.list[i];
        if (!e.alive) continue;
        const jam = (e.def && e.def.jam) || e.jam;
        if (!jam) continue;
        const j = jamAt(e.pos.distanceTo(p.pos), jam);
        if (j > 0.01) { n++; keep *= 1 - j; }
      }
    }
    // the enemy manager knows each jammer's live strength (spin-up, weaker while relocating): prefer it
    let level = 1 - keep;
    if (n > 0 && en && typeof en.jamAt === 'function') {
      let live = en.jamAt(p.pos);
      if (!(live >= 0)) live = level;
      // stand-ins (e.jam without def.jam) are not known to the manager: combine them on top
      let extra = 1;
      for (let i = 0; i < en.list.length; i++) { const e = en.list[i]; if (e.alive && e.jam && !(e.def && e.def.jam)) extra *= 1 - jamAt(e.pos.distanceTo(p.pos), e.jam); }
      level = 1 - (1 - live) * extra;
    }
    const target = Math.min(T.jamMax, level);
    signal.jammers = n;
    signal.jammed = damp(signal.jammed, target, T.jamLambda, dt);
    if (signal.jammed < 0.002 && target === 0) signal.jammed = 0;
    const bucket = signal.jammed <= 0.02 ? 0 : Math.ceil(signal.jammed / T.jamEventStep - 1e-6);
    if (bucket !== jamBucket) {
      jamBucket = bucket;
      game.events.emit('signal:jammed', { level: bucket === 0 ? 0 : signal.jammed });
    }
  }

  function update(dt) {
    const p = game.player;
    if (!p) return;
    if (game.state && game.state !== 'playing') return;
    updateJam(dt);
    if (p.state === 'dead' || p.alive === false) { signal.lostFor = 0; return; }
    // the link is computed on the ground too (the OSD shows LQ on the pad), but only a drone in the air
    // ('launching' or 'flying') can be lost to it: never one that is ready, landed or flipped
    const piloting = p.state === 'flying' || p.state === 'launching';

    const m = findMast();
    const rangeTarget = T.baseRange * (m && !m.alive ? T.destroyedRangeMult : 1);
    signal.range = snap ? rangeTarget : damp(signal.range, rangeTarget, T.rangeLambda, dt);
    const R = signal.range;

    const top = mastTop();
    const d = top.distanceTo(p.pos);
    const qDist = 1 - smoothstep(R * T.fullFraction, R, d);

    losTimer -= dt;
    const testLos = losTimer <= 0 || snap;
    if (testLos) {
      losTimer = T.losInterval;
      signal.losBlocked = segmentHitsTerrain(top, p.pos, T.losClearance, 12) >= 0;
      losTarget = signal.losBlocked ? T.losBlockedFactor : 1;
    }
    los = snap ? losTarget : damp(los, losTarget, T.losSmooth, dt);

    let link = qDist * los;
    for (let i = 0; i < sources.length; i++) {
      const q = sourceQuality(sources[i], p, dt, testLos);
      if (q > link) link = q;
    }

    const r = Math.hypot(p.pos.x, p.pos.z);
    const qBounds = 1 - clamp01((r - LAYOUT.playRadius) / T.outsideFalloff);

    // a lightning hit fills the feed with static for a moment: the link drops near (never to) zero
    if (signal.static > 0) signal.static = Math.max(0, signal.static - dt);
    const target = clamp01(link * qBounds * (1 - signal.jammed) * (signal.static > 0 ? 0.08 : 1));
    if (snap) { signal.quality = target; snap = false; }
    else signal.quality = damp(signal.quality, target, target < signal.quality ? T.fallLambda : T.riseLambda, dt);
    if (signal.quality < 0.005 && target === 0) signal.quality = 0;
    if (signal.quality > 0.999 && target === 1) signal.quality = 1;
    const q = signal.quality;
    p.signal = q;

    if (!piloting) { signal.lostFor = 0; lost = lostFired = false; return; }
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
    signal.jammed = 0; signal.jammers = 0; jamBucket = 0; signal.static = 0;
    losTimer = 0; losTarget = 1; los = 1; weak = lost = lostFired = false; snap = true;
    mast = null; mastList = null;
    clearSources();
    if (game.player) game.player.signal = 1;
  }

  return signal;
}
