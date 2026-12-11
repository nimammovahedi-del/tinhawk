// Game audio: everything synthesized with Web Audio. See synth.js for the one-shots.
//   const audio = createAudio(game);  audio.unlock() from a user gesture;  audio.update(dt) every frame.
// Never throws when AudioContext is missing/suspended or game.player / game.enemies are undefined.
import * as THREE from 'three';
import { registerTuning } from '../config.js';
import { SOUND_BY_ID, makeSpatialChain, noiseSource } from './synth.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const VOICES = 4;
const NEAR_RANGE = 170;
// base buzz pitch (Hz) per enemy type: bombers low, swarmlets high
const BUZZ = { bomber: 62, carrier: 42, carrierPod: 55, splitter: 85, kamikaze: 150, scout: 175, swarmlet: 260 };
// minimum seconds between two plays of the same sound (stops event storms stacking up)
const GAP = { explosion: 0.05, split: 0.08, ram: 0.05, ramKill: 0.05, ramBoostKill: 0.05, diveWail: 0.25, targetDamaged: 0.12, scoreAdd: 0.04, scoreAddCombo8: 0.04, playerDamaged: 0.08 };
const ALWAYS = new Set(['ui:start', 'ui:resume', 'ui:restart', 'game:over', 'player:select', 'player:launch']);

const _v = new THREE.Vector3();
const _lp = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _sp = { gain: 1, pan: 0, cutoff: 18000, dist: 0 };

export function createAudio(game) {
  const T = registerTuning('audio',
    { master: 0.8, engine: 0.6, wind: 0.6, sfx: 0.9, alarms: 0.7, static: 0.6 },
    {
      master: { min: 0, max: 1.5, step: 0.01 }, engine: { min: 0, max: 1.5, step: 0.01 }, wind: { min: 0, max: 1.5, step: 0.01 },
      sfx: { min: 0, max: 1.5, step: 0.01 }, alarms: { min: 0, max: 1.5, step: 0.01 }, static: { min: 0, max: 1.5, step: 0.01 },
    });

  let ctx = null, built = false, muted = false, userVol = 1;
  let layersOn = false, wasBoosting = false;
  let lastCrackle = 0, crackleIn = 0.2, critTimer = 0, lastTick = -1, lastAlarm = -99;
  const N = {};                       // graph nodes
  const voices = [];                  // presence voices
  const near = new Array(VOICES).fill(null), nearD = new Array(VOICES).fill(0);
  const lastPlayed = Object.create(null);
  const cache = new Map();            // AudioParam -> last value (skip redundant automation)
  const unsub = [];

  // ---------- graph ----------

  function gain(v = 1) { const g = ctx.createGain(); g.gain.value = v; return g; }
  function filt(type, f, q = 1) { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; }
  function loopNoise(kind) { const { src, offset } = noiseSource(ctx, kind, true); src.start(0, offset); return src; }
  function osc(type, f, detune = 0) { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = detune; o.start(); return o; }

  function build() {
    N.master = gain(0);
    N.comp = ctx.createDynamicsCompressor();
    N.comp.threshold.value = -9; N.comp.knee.value = 8; N.comp.ratio.value = 14; N.comp.attack.value = 0.003; N.comp.release.value = 0.15;
    N.master.connect(N.comp); N.comp.connect(ctx.destination);
    for (const k of ['sfx', 'alarm', 'static']) { N[k] = gain(0); N[k].connect(N.master); }
    // continuous layers share a ducking filter + gain (hit-stop punch)
    N.duckF = filt('lowpass', 20000, 0.5); N.duckG = gain(1);
    N.duckF.connect(N.duckG); N.duckG.connect(N.master);
    N.engine = gain(0); N.wind = gain(0);
    N.engine.connect(N.duckF); N.wind.connect(N.duckF);

    // motor: detuned saw/square voices -> band-pass -> flutter -> gain
    N.engBP = filt('bandpass', 800, 1.4); N.engFlutter = gain(0.85); N.engGain = gain(0);
    N.engOsc = [['sawtooth', 1, -9, 0.5], ['sawtooth', 1, 8, 0.5], ['square', 0.5, -3, 0.3], ['sawtooth', 2, 14, 0.18]].map(([type, ratio, det, lvl]) => {
      const o = osc(type, 100, det); const m = gain(lvl); o.connect(m); m.connect(N.engBP); return { o, ratio };
    });
    N.engBP.connect(N.engFlutter); N.engFlutter.connect(N.engGain); N.engGain.connect(N.engine);
    N.lfo = osc('sine', 30); const lg = gain(0.15); N.lfo.connect(lg); lg.connect(N.engFlutter.gain);

    // wind
    N.windSrc = loopNoise('brown'); N.windF = filt('lowpass', 400, 0.7); N.windGain = gain(0);
    N.windSrc.connect(N.windF); N.windF.connect(N.windGain); N.windGain.connect(N.wind);
    // boost roar
    N.boostSrc = loopNoise('white'); N.boostBP = filt('bandpass', 900, 0.8); N.boostGain = gain(0);
    N.boostSub = osc('sawtooth', 70); const bl = filt('lowpass', 320, 1);
    N.boostSrc.connect(N.boostBP); N.boostBP.connect(N.boostGain); N.boostSub.connect(bl); bl.connect(N.boostGain);
    N.boostGain.connect(N.wind);
    // radio static
    N.statSrc = loopNoise('white'); N.statHP = filt('highpass', 1500, 0.5); N.statBP = filt('bandpass', 3500, 0.35); N.statGain = gain(0);
    N.statSrc.connect(N.statHP); N.statHP.connect(N.statBP); N.statBP.connect(N.statGain); N.statGain.connect(N.static);

    // presence voices
    N.pres = gain(1); N.pres.connect(N.engine);
    for (let i = 0; i < VOICES; i++) {
      const a = osc('sawtooth', 100), b = osc('square', 100, 7);
      const mb = gain(0.5); b.connect(mb);
      const bp = filt('bandpass', 400, 2.5), lp = filt('lowpass', 6000, 0.5), g = gain(0);
      a.connect(bp); mb.connect(bp); bp.connect(lp); lp.connect(g);
      let pan = null;
      if (ctx.createStereoPanner) { pan = ctx.createStereoPanner(); g.connect(pan); pan.connect(N.pres); } else g.connect(N.pres);
      voices.push({ a, b, bp, lp, g, pan, enemy: null });
    }
    N.sfx.gain.value = T.sfx; N.alarm.gain.value = T.alarms; N.static.gain.value = 1;
    built = true;
    applyMaster();
  }

  // ---------- param helpers ----------

  function set(p, v, tc = 0.05) {
    const last = cache.get(p);
    if (last !== undefined && Math.abs(last - v) <= 0.002 * Math.abs(v) + 1e-5) return;
    cache.set(p, v);
    p.setTargetAtTime(v, ctx.currentTime, tc);
  }

  function applyMaster() {
    if (!built) return;
    set(N.master.gain, muted ? 0 : userVol * T.master, 0.03);
  }

  // ---------- spatial ----------

  function listener() {
    const cam = game.camera, pl = game.player;
    if (cam && cam.position) _lp.copy(cam.position); else if (pl && pl.pos) _lp.copy(pl.pos); else _lp.set(0, 0, 0);
    const q = (cam && cam.quaternion) || (pl && pl.flight && pl.flight.quat);
    if (q) _q.copy(q).invert(); else _q.identity();
  }

  /** Fills _sp for a world position (listener() must have been called). */
  function spatial(pos) {
    _v.copy(pos).sub(_lp);
    const d = _v.length();
    _v.applyQuaternion(_q);          // camera space: +X is right
    const pan = d > 0.001 ? clamp((_v.x / d) * 1.3 * (d / (d + 4)), -1, 1) : 0;
    _sp.dist = d; _sp.pan = pan;
    _sp.gain = clamp(1 / (1 + d / 30), 0.0, 1);
    _sp.cutoff = clamp(16000 / (1 + d / 35), 450, 16000);
    return _sp;
  }

  // ---------- one-shots ----------

  function busNode(name) { return name === 'alarm' ? N.alarm : N.sfx; }

  function canPlay(id) {
    const gap = GAP[id] ?? 0.02, now = ctx.currentTime;
    if (now - (lastPlayed[id] ?? -99) < gap) return false;
    lastPlayed[id] = now; return true;
  }

  function play(id, extra) {
    if (!built) return;
    const s = SOUND_BY_ID[id];
    if (!s || !canPlay(id)) return;
    try { s.fn(ctx, busNode(s.bus), ctx.currentTime + 0.005, extra ? { ...s.opts, ...extra } : s.opts); } catch (e) { /* never break the game */ }
  }

  function playAt(id, pos, extra) {
    if (!built) return;
    if (!pos) return play(id, extra);
    const s = SOUND_BY_ID[id];
    if (!s || !canPlay(id)) return;
    try {
      listener();
      const sp = spatial(pos);
      if (sp.gain < 0.012) return;
      const input = makeSpatialChain(ctx, busNode(s.bus), sp);
      s.fn(ctx, input, ctx.currentTime + 0.005, extra ? { ...s.opts, ...extra } : s.opts);
    } catch (e) { /* ignore */ }
  }

  // ---------- events ----------

  function on(name, fn) {
    const ev = game.events;
    if (!ev || !ev.on) return;
    unsub.push(ev.on(name, (p) => {
      if (!built) return;
      if (!ALWAYS.has(name) && game.state !== 'playing') return;
      try { fn(p || {}); } catch (e) { /* ignore */ }
    }));
  }

  function tickFor(sec) {
    const n = Math.ceil(sec - 1e-6);
    if (n >= 1 && n <= 3 && n !== lastTick) { lastTick = n; play('tick'); } else if (n > 3 || n < 1) lastTick = -1;
  }

  function wire() {
    on('ram', p => playAt('ram' + (p.killed ? (p.boosted ? 'BoostKill' : 'Kill') : ''), p.pos, p.boosted && !p.killed ? { boosted: true } : undefined));
    on('bump', p => playAt('bump', p.pos));
    on('enemy:killed', p => { if (p.cause !== 'despawn' && p.cause !== 'split') playAt('explosion', p.pos || (p.enemy && p.enemy.pos)); });
    on('bomb:explode', p => playAt('bombExplode', p.pos));
    on('bomb:drop', p => playAt('bombDrop', p.pos));
    on('enemy:dive', p => playAt('diveWail', p.enemy && p.enemy.pos));
    on('enemy:split', p => playAt('split', p.enemy && p.enemy.pos));
    on('target:damaged', p => {
      playAt('targetDamaged', p.pos);
      if (ctx.currentTime - lastAlarm > 7) { lastAlarm = ctx.currentTime; play('underAttack'); }
    });
    on('target:destroyed', p => playAt('targetDestroyed', p.pos));
    on('site:critical', () => play('klaxon'));
    on('player:damaged', () => play('playerDamaged'));
    on('player:destroyed', () => play('playerDestroyed'));
    on('player:launch', () => play('launch'));
    on('player:select', () => play('select'));
    on('signal:weak', () => play('signalWeak'));
    on('signal:lost', () => play('signalLost'));
    on('battery:low', () => play('batteryLow'));
    on('battery:critical', () => { critTimer = 3.5; play('batteryCritical'); });
    on('wave:countdown', p => { if (p.seconds != null) tickFor(p.seconds); });
    on('wave:start', p => play(p.boss ? 'waveStartBoss' : 'waveStart'));
    on('wave:clear', () => play('waveClear'));
    on('score:add', p => play((p.combo || 1) >= 8 ? 'scoreAddCombo8' : 'scoreAdd', { combo: p.combo || 1 }));
    on('game:over', () => play('gameOver'));
    on('ui:start', () => play('uiStart'));
    on('ui:resume', () => play('uiClick'));
    on('ui:restart', () => play('uiStart'));
  }

  // ---------- per-frame continuous layers ----------

  function silenceLayers() {
    set(N.engGain.gain, 0, 0.03); set(N.windGain.gain, 0, 0.05); set(N.boostGain.gain, 0, 0.05); set(N.statGain.gain, 0, 0.05);
    for (const v of voices) { set(v.g.gain, 0, 0.03); v.enemy = null; }
    layersOn = false;
  }

  function updatePlayerLayers(dt, pl) {
    const alive = !!(pl && pl.alive);
    if (!alive) { silenceLayers(); layersOn = true; wasBoosting = false; return; }
    const fl = pl.flight || {};
    const th = clamp(fl.throttle ?? 0.3, 0, 1);
    const sp = clamp((pl.speed ?? 0) / 60, 0, 1.6);
    const boost = pl.boosting ? 1 : 0;
    const base = 68 + th * 85 + sp * 65 + boost * 35;
    for (const e of N.engOsc) set(e.o.frequency, base * e.ratio, 0.06);
    set(N.engBP.frequency, 450 + th * 900 + sp * 900 + boost * 500, 0.06);
    set(N.engBP.Q, 1.2 + th * 1.2, 0.1);
    set(N.lfo.frequency, 22 + th * 30 + sp * 20, 0.1);
    set(N.engGain.gain, (0.2 + th * 0.28 + sp * 0.12) * T.engine * 0.9, 0.06);
    const s15 = Math.pow(clamp(sp, 0, 1.3), 1.4);
    set(N.windGain.gain, s15 * 0.7 * T.wind, 0.1);
    set(N.windF.frequency, 250 + sp * 3600, 0.1);
    set(N.boostGain.gain, boost * 0.32 * T.wind, boost ? 0.08 : 0.2);
    set(N.boostBP.frequency, 700 + sp * 900, 0.1);
    if (boost && !wasBoosting) play('boostEngage');
    wasBoosting = !!boost;

    // radio static, crackles below signal 0.5
    const sig = clamp(pl.signal ?? 1, 0, 1);
    const lvl = Math.pow(clamp((0.6 - sig) / 0.6, 0, 1), 1.5);
    set(N.statGain.gain, lvl * 0.4 * T.static, 0.05);
    if (sig < 0.5) {
      crackleIn -= dt;
      if (crackleIn <= 0) {
        const sev = (0.5 - sig) / 0.5;
        crackleIn = (0.04 + Math.random() * 0.35) / (1 + sev * 6);
        N.statBP.frequency.setValueAtTime(1500 + Math.random() * 5000, ctx.currentTime);
        N.statGain.gain.setTargetAtTime((lvl * 0.4 + 0.18 + 0.3 * sev * Math.random()) * T.static, ctx.currentTime, 0.002);
        cache.delete(N.statGain.gain);
      }
    }
    // battery critical repeat
    if ((pl.battery ?? 1) < 0.1) {
      critTimer -= dt;
      if (critTimer <= 0) { critTimer = 3.5; play('batteryCritical'); }
    } else critTimer = 0.4;
  }

  function updatePresence(pl) {
    const list = game.enemies && game.enemies.list;
    const alive = !!(pl && pl.alive);
    let n = 0;
    if (alive && list && list.length) {
      listener();
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        if (!e || !e.alive || !e.pos) continue;
        const d = e.pos.distanceToSquared(_lp);
        if (d > NEAR_RANGE * NEAR_RANGE) continue;
        // insertion into the nearest-4 list
        let k = n < VOICES ? n : VOICES - 1;
        if (n >= VOICES && d >= nearD[k]) continue;
        if (n < VOICES) n++;
        while (k > 0 && nearD[k - 1] > d) { near[k] = near[k - 1]; nearD[k] = nearD[k - 1]; k--; }
        near[k] = e; nearD[k] = d;
      }
    }
    // keep voices whose enemy is still chosen, hand free voices to the rest
    for (const v of voices) {
      let keep = false;
      for (let i = 0; i < n; i++) if (near[i] === v.enemy) { keep = true; break; }
      if (!keep) v.enemy = null;
    }
    for (let i = 0; i < n; i++) {
      let has = false;
      for (const v of voices) if (v.enemy === near[i]) { has = true; break; }
      if (has) continue;
      for (const v of voices) if (!v.enemy) { v.enemy = near[i]; cache.delete(v.a.frequency); break; }
    }
    for (const v of voices) {
      const e = v.enemy;
      if (!e) { set(v.g.gain, 0, 0.06); continue; }
      const sp = spatial(e.pos);
      // doppler from radial relative velocity (exaggerated speed of sound so it is audible)
      let ratio = 1;
      if (e.vel && sp.dist > 0.5) {
        const pv = pl.vel;
        _v.copy(e.pos).sub(_lp).multiplyScalar(1 / sp.dist);
        const vr = (e.vel.x - (pv ? pv.x : 0)) * _v.x + (e.vel.y - (pv ? pv.y : 0)) * _v.y + (e.vel.z - (pv ? pv.z : 0)) * _v.z;
        ratio = clamp(160 / (160 + vr), 0.8, 1.25);
      }
      const f = (BUZZ[e.type] ?? 120) * ratio;
      set(v.a.frequency, f, 0.08); set(v.b.frequency, f * 1.005, 0.08);
      set(v.bp.frequency, f * 4.5, 0.1);
      set(v.lp.frequency, clamp(7000 / (1 + sp.dist / 40), 500, 7000), 0.1);
      if (v.pan) set(v.pan.pan, sp.pan, 0.06);
      set(v.g.gain, 0.17 * Math.pow(1 / (1 + sp.dist / 22), 1.4) * (e.type === 'bomber' || e.type === 'carrier' ? 1.3 : 1), 0.08);
    }
  }

  function update(dt) {
    if (!built) return;
    try {
      applyMaster();
      set(N.sfx.gain, T.sfx, 0.05); set(N.alarm.gain, T.alarms, 0.05); set(N.static.gain, 1, 0.05);
      if (ctx.state !== 'running') return;
      if (game.state !== 'playing') { if (layersOn) silenceLayers(); return; }
      layersOn = true;
      const hit = game.time && game.time.scale < 0.98;
      set(N.duckG.gain, hit ? 0.45 : 1, hit ? 0.01 : 0.12);
      set(N.duckF.frequency, hit ? 800 : 20000, hit ? 0.01 : 0.1);
      const pl = game.player;
      updatePlayerLayers(dt || 0.016, pl);
      updatePresence(pl);
      const w = game.systems && game.systems.waves;
      if (w && w.state === 'countdown' && typeof w.countdown === 'number') tickFor(w.countdown);
    } catch (e) { /* audio must never break the frame */ }
  }

  // ---------- public ----------

  function unlock() {
    try {
      if (!ctx) {
        const AC = typeof globalThis !== 'undefined' && (globalThis.AudioContext || globalThis.webkitAudioContext);
        if (!AC) return false;
        ctx = new AC({ latencyHint: 'interactive' });
        build();
        wire();
      }
      if (ctx.state === 'suspended') { const r = ctx.resume(); if (r && r.catch) r.catch(() => {}); }
      return true;
    } catch (e) {
      built = false; return false;
    }
  }

  const api = {
    unlock, update,
    setVolume(v) { userVol = clamp(+v || 0, 0, 1.5); applyMaster(); },
    toggleMute() { muted = !muted; applyMaster(); return muted; },
    /** Play a named one-shot directly (menus, audition page): see SOUNDS in synth.js */
    play(id, extra) { play(id, extra); },
    dispose() { unsub.forEach(f => f && f()); unsub.length = 0; try { ctx && ctx.close(); } catch (e) { /* ignore */ } built = false; },
    get muted() { return muted; },
    get ctx() { return ctx; },
  };
  return api;
}
