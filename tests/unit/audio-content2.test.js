// Audio for the content-round-2 enemies (decoy, tether pair, runner): one-shot cues, event wiring, enemy voices.
// Node has no Web Audio, so this runs everything on a strict fake AudioContext that throws where the real one would
// (non-finite values, exponential ramps to 0, bad times, connecting to a non-node) and records what was scheduled.
// It checks structure and wiring; levels and timbre are checked by ear / offline render on dev/audio.html.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createEvents } from '../../src/core/events.js';
import { createAudio } from '../../src/audio/audio.js';
import { SOUND_BY_ID, CONTENT2_SOUNDS } from '../../src/audio/synth.js';

// ---------- strict fake Web Audio ----------

const finite = (v, what) => { if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError(`${what}: non-finite ${v}`); };

class FakeParam {
  constructor(v = 0) { this._v = v; this.last = v; this.events = 0; }
  get value() { return this._v; }
  set value(v) { finite(v, 'param.value'); this._v = v; this.last = v; }
  setValueAtTime(v, t) { finite(v, 'setValueAtTime value'); finite(t, 'setValueAtTime time'); if (t < 0) throw new RangeError('negative time'); this.last = v; this.events++; return this; }
  linearRampToValueAtTime(v, t) { finite(v, 'linearRamp value'); finite(t, 'linearRamp time'); this.last = v; this.events++; return this; }
  exponentialRampToValueAtTime(v, t) {
    finite(v, 'expRamp value'); finite(t, 'expRamp time');
    if (v === 0) throw new RangeError('exponentialRamp to 0');
    this.last = v; this.events++; return this;
  }
  setTargetAtTime(v, t, tc) { finite(v, 'setTarget value'); finite(t, 'setTarget time'); finite(tc, 'setTarget tc'); if (tc < 0) throw new RangeError('tc < 0'); this.last = v; this.events++; return this; }
  cancelScheduledValues(t) { finite(t, 'cancel time'); return this; }
}

class FakeNode {
  constructor(ctx) { this.ctx = ctx; this.outs = []; }
  connect(target) {
    if (!(target instanceof FakeNode) && !(target instanceof FakeParam)) throw new TypeError('connect: not a node or param');
    this.outs.push(target); return target;
  }
  disconnect() { this.outs.length = 0; }
}

class FakeSource extends FakeNode {
  constructor(ctx) { super(ctx); this.started = null; this.stopped = null; ctx.sources.push(this); }
  start(t = 0, offset = 0) { finite(t, 'start'); finite(offset, 'start offset'); if (this.started !== null) throw new Error('started twice'); this.started = t; }
  stop(t = 0) { finite(t, 'stop'); this.stopped = t; }
}

class FakeOsc extends FakeSource {
  constructor(ctx) { super(ctx); this.frequency = new FakeParam(440); this.detune = new FakeParam(0); this.typeHistory = []; this._type = 'sine'; }
  get type() { return this._type; }
  set type(t) { if (!['sine', 'square', 'sawtooth', 'triangle'].includes(t)) throw new TypeError('bad osc type ' + t); this._type = t; this.typeHistory.push(t); }
}

class FakeBufferSource extends FakeSource {
  constructor(ctx) { super(ctx); this.playbackRate = new FakeParam(1); this.buffer = null; this.loop = false; }
}

class FakeContext {
  constructor() {
    this.sampleRate = 8000;   // small buffers: the noise generator still runs over every sample
    this.currentTime = 0;
    this.state = 'running';
    this.sources = [];
    this.oscs = [];
    this.destination = new FakeNode(this);
  }
  createGain() { const n = new FakeNode(this); n.gain = new FakeParam(1); return n; }
  createBiquadFilter() { const n = new FakeNode(this); n.frequency = new FakeParam(350); n.Q = new FakeParam(1); n.gain = new FakeParam(0); n.type = 'lowpass'; return n; }
  createOscillator() { const o = new FakeOsc(this); this.oscs.push(o); return o; }
  createBufferSource() { return new FakeBufferSource(this); }
  createBuffer(ch, len, sr) {
    finite(len, 'buffer length'); if (len <= 0) throw new RangeError('buffer length');
    const data = Array.from({ length: ch }, () => new Float32Array(len));
    return { numberOfChannels: ch, length: len, sampleRate: sr, getChannelData: c => data[c] };
  }
  createStereoPanner() { const n = new FakeNode(this); n.pan = new FakeParam(0); return n; }
  createDynamicsCompressor() { const n = new FakeNode(this); for (const k of ['threshold', 'knee', 'ratio', 'attack', 'release']) n[k] = new FakeParam(0); return n; }
  createWaveShaper() { const n = new FakeNode(this); n.curve = null; return n; }
  resume() { return Promise.resolve(); }
  close() { return Promise.resolve(); }
}

/** Render one registry cue on a fresh fake context. Returns its duration and the latest scheduled stop. */
function renderCue(id, opts) {
  const ctx = new FakeContext();
  const s = SOUND_BY_ID[id];
  const t = 0.5;
  const dur = s.fn(ctx, ctx.destination, t, opts === undefined ? s.opts : opts);
  let lastStop = 0, sources = 0;
  for (const src of ctx.sources) { if (src.started === null) continue; sources++; lastStop = Math.max(lastStop, src.stopped ?? Infinity); }
  return { dur, lastStop, t, sources };
}

// ---------- one-shot cues ----------

test('content2 cues are registered on the sfx bus', () => {
  assert.equal(CONTENT2_SOUNDS.length, 7);
  for (const id of CONTENT2_SOUNDS) {
    const s = SOUND_BY_ID[id];
    assert.ok(s, `${id} registered`);
    assert.equal(typeof s.fn, 'function');
    assert.equal(s.bus, 'sfx', `${id} on the sfx bus (ducked with the other enemy sounds)`);
  }
});

test('each content2 cue returns a finite positive duration and stops every source it starts', () => {
  for (const id of CONTENT2_SOUNDS) {
    const r = renderCue(id);
    assert.ok(Number.isFinite(r.dur) && r.dur > 0, `${id}: duration ${r.dur}`);
    assert.ok(r.dur < 4, `${id}: duration ${r.dur} is a short cue`);
    assert.ok(r.sources > 0, `${id}: starts something`);
    assert.ok(r.lastStop <= r.t + r.dur + 0.05, `${id}: every source stops by the returned duration (${r.lastStop} vs ${r.t + r.dur})`);
    assert.ok(r.sources <= 24, `${id}: ${r.sources} sources is a modest one-shot`);
  }
});

test('content2 cues tolerate missing and junk options', () => {
  const junk = [undefined, {}, { seconds: NaN, strength: 'loud', cut: 'yes' }, { seconds: -4, strength: Infinity }, { seconds: 1e9, strength: -1 }];
  for (const id of CONTENT2_SOUNDS) {
    for (const o of junk) {
      const ctx = new FakeContext();
      const dur = SOUND_BY_ID[id].fn(ctx, ctx.destination, 0.1, o);
      assert.ok(Number.isFinite(dur) && dur > 0 && dur < 4, `${id} with ${JSON.stringify(o)}: ${dur}`);
    }
  }
});

test('the cut snap is longer than the stretch snap, and the relink charge lasts the telegraph time', () => {
  const stretch = renderCue('tetherSnap').dur, cut = renderCue('tetherSnapCut').dur;
  assert.ok(cut > stretch * 2, `cut ${cut} vs stretch ${stretch}`);
  const ctx = new FakeContext();
  const d1 = SOUND_BY_ID.tetherCharge.fn(ctx, ctx.destination, 0, { seconds: 1.2 });
  const d2 = SOUND_BY_ID.tetherCharge.fn(ctx, ctx.destination, 0, { seconds: 2.4 });
  assert.ok(d1 >= 1.2 && d1 < 1.4, `charge 1.2 s -> ${d1}`);
  assert.ok(d2 > d1 + 1, `charge follows seconds: ${d2}`);
});

// ---------- engine: event wiring ----------

function makeGame(extra = {}) {
  const events = createEvents();
  const registered = new Set();
  const on = events.on.bind(events);
  events.on = (name, fn) => { registered.add(name); return on(name, fn); };
  return {
    events, registered, state: 'playing', time: { now: 0, dt: 1 / 60, real: 0, scale: 1 },
    camera: new THREE.PerspectiveCamera(), enemies: { list: [] }, systems: { signal: { jammed: 0 } },
    mission: { state: 'active', intensity: 0 },
    player: {
      alive: true, state: 'flying', pos: new THREE.Vector3(0, 0, 0), vel: new THREE.Vector3(), speed: 0, signal: 1, battery: 1,
      flight: { throttle: 0.5, thrust: 0.5, armed: true, grounded: false, gLoad: 1, airspeed: 0, aglHint: 40, quat: new THREE.Quaternion() },
    },
    ...extra,
  };
}

function engine(extra) {
  const ctx = new FakeContext();
  const game = makeGame(extra);
  const errors = [];
  const audio = createAudio(game, { context: ctx, offline: true, onError: e => errors.push(e) });
  assert.equal(audio.unlock(), true);
  return { ctx, game, audio, errors };
}

const NEW_EVENTS = ['decoy:chaff', 'tether:break', 'tether:frantic', 'enemy:telegraph', 'enemy:immune', 'bump', 'ram', 'enemy:killed'];

test('the engine builds on the fake context and listens to every content2 event', () => {
  const { game, errors } = engine();
  for (const n of NEW_EVENTS) assert.ok(game.registered.has(n), `listens to ${n}`);
  assert.deepEqual(errors, []);
});

test('content2 handlers tolerate empty, partial and junk payloads', () => {
  const { ctx, game, audio, errors } = engine();
  const junk = [undefined, null, {}, { enemy: {} }, { enemy: null, partner: null }, { pos: null }, { enemy: { pos: {} } },
    { enemy: { pos: new THREE.Vector3(1, 2, 3) }, partner: { pos: 'x' } }, { type: 'tether-relink', time: NaN }, { type: 'tether-relink', time: -1 },
    { type: 'runner-slow' }, { type: 'runner-attack', enemy: 5 }, { reason: 'link' }, { immune: true, shield: 'link' }, { chaff: true },
    { static: 'lots', time: 'soon', radius: null }, { cause: 'cut' }, { cause: 'ram', enemy: { type: 'decoy' } }, { mystery: { deep: [1, 2] } }];
  for (const n of NEW_EVENTS) for (const p of junk) { ctx.currentTime += 1; game.events.emit(n, p); }
  for (let i = 0; i < 10; i++) audio.update(1 / 60);
  assert.deepEqual(errors.map(e => String(e && e.stack || e)), []);
});

test('content2 events play their cues; the decoy ram plays chaff, never the crunch or a blast', () => {
  const { ctx, game, audio, errors } = engine();
  const at = () => new THREE.Vector3(0, 0, -10);
  const played = () => audio.stats().played;
  const step = () => { ctx.currentTime += 1.5; };
  const emit = (n, p) => { step(); game.events.emit(n, p); };

  const decoy = { type: 'decoy', alive: true, pos: at(), def: { chaff: { static: 0.55 } } };
  emit('ram', { enemy: decoy, pos: at(), killed: true, boosted: true, chaff: true });
  game.events.emit('decoy:chaff', { enemy: decoy, pos: at(), static: 0.55, time: 0.45, radius: 14 });   // same frame as the ram
  game.events.emit('enemy:killed', { enemy: decoy, cause: 'ram', pos: at(), byPlayer: true });
  assert.equal(played().chaffFwump, 1, 'one chaff fwump for ram + decoy:chaff in the same frame');
  assert.equal(played().ramBoostKill, undefined, 'no ram crunch for chaff');
  assert.equal(played().explosion, undefined, 'no explosion for a chaff burst');
  emit('decoy:chaff', { pos: at() });
  assert.equal(played().chaffFwump, 2);

  emit('tether:break', { enemy: { pos: at() }, partner: { pos: new THREE.Vector3(20, 0, -10) }, cause: 'stretch', time: 6 });
  emit('tether:break', { enemy: { pos: at() }, partner: { pos: new THREE.Vector3(20, 0, -10) }, cause: 'cut', time: 9 });
  assert.equal(played().tetherSnap, 1); assert.equal(played().tetherSnapCut, 1);

  emit('enemy:telegraph', { type: 'tether-relink', enemy: { pos: at() }, time: 1.2 });
  assert.equal(played().tetherCharge, 1);

  emit('enemy:immune', { enemy: { pos: at() }, cause: 'ram', reason: 'link' });
  game.events.emit('bump', { enemy: { pos: at() }, pos: at(), immune: true, shield: 'link' });
  assert.equal(played().linkTink, 1, 'immune + bump from one contact: one tink');
  assert.equal(played().ramDeflect, undefined, 'link shield is glass, not armour');
  assert.equal(played().bump, undefined, 'the tink carries its own thud');
  emit('enemy:immune', { enemy: { pos: at() }, cause: 'ram', reason: 'pods' });
  assert.equal(played().ramDeflect, 1, 'carrier pods still deflect');

  emit('enemy:telegraph', { type: 'runner-slow', enemy: { pos: at() }, reason: 'bridge', time: 2.5 });
  emit('enemy:telegraph', { type: 'runner-attack', enemy: { pos: at() }, time: 2 });
  assert.equal(played().runnerSpoolDown, 1); assert.equal(played().runnerAttack, 1);

  // ordinary rams are unchanged
  emit('ram', { pos: at(), killed: true });
  assert.equal(played().ramKill, 1);
  assert.deepEqual(errors, []);
});

// ---------- engine: enemy voices ----------

/** Voice oscillators are the ones whose waveform was changed after creation (updatePresence sets the recipe's types). */
const retyped = (ctx, type) => ctx.oscs.filter(o => o.typeHistory.length >= 2 && o.type === type);

test('content2 enemy voices run without errors and pick their recipes', () => {
  const { ctx, game, audio, errors } = engine();
  const mk = (type, x) => ({ type, alive: true, pos: new THREE.Vector3(x, 0, -20), vel: new THREE.Vector3(), linkDist: 16, linked: true });
  game.enemies.list = [mk('decoy', -10), mk('tether', 0), mk('runner', 10)];
  for (let i = 0; i < 20; i++) { ctx.currentTime += 1 / 60; audio.update(1 / 60); }
  assert.deepEqual(errors, []);
  assert.equal(retyped(ctx, 'square').length, 3, 'decoy: buzzy square voice (1) + tether: two-tone square hum (2)');
  assert.ok(retyped(ctx, 'sawtooth').length >= 2, 'runner: saw fan');
  // junk fields on the enemies never break the frame
  game.enemies.list = [{ type: 'tether', alive: true, pos: new THREE.Vector3(0, 0, -5), vel: new THREE.Vector3(NaN, 0, 0), linkDist: 'far', frantic: 1 },
    { type: 'runner', alive: true, pos: new THREE.Vector3(3, 0, -5) }, { type: 'decoy', alive: true, pos: new THREE.Vector3(-3, 0, -5), vel: null }];
  for (let i = 0; i < 10; i++) { ctx.currentTime += 1 / 60; audio.update(1 / 60); }
  assert.deepEqual(errors, []);
});

test('tether hum beats faster as the pair stretches; the survivor jumps to a rising whine', () => {
  const { ctx, game, audio, errors } = engine();
  const e = { type: 'tether', alive: true, pos: new THREE.Vector3(0, 0, -20), vel: new THREE.Vector3(), linkDist: 11, linked: true };
  game.enemies.list = [e];
  const run = n => { for (let i = 0; i < n; i++) { ctx.currentTime += 1 / 60; audio.update(1 / 60); } };
  const beat = () => { const sq = retyped(ctx, 'square'); assert.equal(sq.length, 2); const [a, b] = sq; return Math.abs(a.frequency.last - b.frequency.last); };
  run(5);
  const near = beat();
  e.linkDist = 40; run(5);
  const far = beat();
  assert.ok(near > 1 && near < 6, `close pair beats slowly: ${near.toFixed(2)} Hz`);
  assert.ok(far > near * 2, `stretched pair beats faster: ${far.toFixed(2)} Hz vs ${near.toFixed(2)} Hz`);

  e.frantic = true;
  game.events.emit('tether:frantic', { enemy: e, lost: {}, cause: 'ram' });
  run(2);
  const saws = retyped(ctx, 'sawtooth');
  assert.equal(saws.length, 2, 'frantic voice switches to saws');
  const f0 = Math.min(...saws.map(o => o.frequency.last));
  assert.ok(f0 > 200, `pitch jumps up: ${f0}`);
  run(200);   // a bit over 3 s
  const f1 = Math.min(...saws.map(o => o.frequency.last));
  assert.ok(f1 > f0 * 1.3, `and keeps rising: ${f0.toFixed(0)} -> ${f1.toFixed(0)}`);
  assert.deepEqual(errors, []);
});

test('runner doppler is stronger than the default voice', () => {
  const pitchOf = (type, vx) => {
    const { ctx, game, audio } = engine();
    // enemy 20 m to the right, moving straight at / away from the listener along x
    game.enemies.list = [{ type, alive: true, pos: new THREE.Vector3(20, 0, 0), vel: new THREE.Vector3(vx, 0, 0) }];
    for (let i = 0; i < 4; i++) { ctx.currentTime += 1 / 60; audio.update(1 / 60); }
    const saws = retyped(ctx, 'sawtooth');
    return saws.length ? Math.min(...saws.map(o => o.frequency.last)) : ctx.oscs.filter(o => o.typeHistory.length >= 2)[0].frequency.last;
  };
  const rIn = pitchOf('runner', -38), rOut = pitchOf('runner', 38);
  const sIn = pitchOf('scout', -38), sOut = pitchOf('scout', 38);
  assert.ok(rIn / rOut > 2, `runner in/out ratio ${(rIn / rOut).toFixed(2)}`);
  assert.ok(rIn / rOut > (sIn / sOut) * 1.3, `runner ${(rIn / rOut).toFixed(2)} vs scout ${(sIn / sOut).toFixed(2)}`);
});
