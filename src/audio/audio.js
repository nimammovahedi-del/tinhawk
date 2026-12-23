// Game audio: everything synthesized with Web Audio. See synth.js for the one-shots.
//   const audio = createAudio(game);  audio.unlock() from a user gesture;  audio.update(dt) every frame.
// Never throws when AudioContext is missing/suspended or game.player / game.enemies / game.world are undefined.
//
// Layers (continuous, driven from update): quadcopter motor (spool, idle, thrust, g strain, prop wash, ground
// proximity, boost), airspeed rush, weather (wind bed + gusts + howl, rain), radio static / jamming, hunter
// lock tone, mission intensity bed, recharge hum, nearby enemy voices (per type).
// One-shots come from synth.js through events. Everything passes a ducking stage, a compressor and a soft
// clipper so the sum can never exceed 0.95.
//
// Fields read (all optional, `?.` and defaults): player.{alive,state,flight,vel,pos,speed,boosting,signal,battery},
// flight.{armed,grounded,thrust,throttle,gLoad,airspeed,aglHint}, world.{weather,windAt,heightAt},
// mission.{intensity,state}, systems.signal.jammed, enemies.list.
import * as THREE from 'three';
import { registerTuning } from '../config.js';
import { LAYOUT } from '../world/layout.js';
import { SOUND_BY_ID, makeSpatialChain, noiseSource } from './synth.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const VOICES = 5;
const NEAR_RANGE = 190;
const MAX_SHOTS = 22;          // simultaneous one-shots (priority sounds may use a few more)
const MAX_SHOTS_PRIORITY = 30;
const SPEED_OF_SOUND = 340;

// enemy voice recipes. f: base pitch Hz, a/b: oscillator types, ratio: b/a pitch ratio, bp: band-pass multiple of f,
// q: band-pass Q, lvl: loudness factor, fm: [rate Hz, depth as a fraction of f], am: [rate Hz, depth 0..1]
// dop: exaggerated speed of sound for the doppler ratio, clamped to [dmin, dmax]. nz / nbp / nq: noise layer level, band-pass
// centre as a multiple of f (follows the doppler), Q. chop: [rate Hz, rattle depth, noise depth] square-wave chopper (rattle, gravel).
const V_DEFAULT = { f: 120, a: 'sawtooth', b: 'square', ratio: 1.005, bp: 4.5, q: 2.5, lvl: 1, fm: [6, 0], am: [6, 0], lp: 7000, bl: 0.5, rise: 0, rattle: 1500, rl: 0,
  dop: 160, dmin: 0.8, dmax: 1.25, nz: 0, nbp: 10, nq: 1, chop: [20, 0, 0] };
const VOICE = {
  // bomber: slow drone with a 0.7 Hz swell; carrier: two-rotor beat; pod: soft triangle; splitter: 18 Hz chatter
  bomber: { f: 62, lvl: 1.3, am: [0.7, 0.6], rattle: 1300, rl: 0.3 }, carrier: { f: 42, lvl: 1.3, b: 'sawtooth', ratio: 1.03, rattle: 1650, rl: 0.3 },
  carrierPod: { f: 55, a: 'triangle', b: 'sawtooth', ratio: 1.002, bp: 20, q: 3, lp: 3500, lvl: 3, rattle: 1700, rl: 0.3 }, splitter: { f: 85, am: [18, 0.6], bp: 14, q: 3, lvl: 3, rattle: 1400, rl: 0.25 },
  // fast FM scream whose pitch climbs as it closes on you
  kamikaze: { f: 230, ratio: 1.5, bp: 7.5, q: 4, lvl: 1.1, fm: [9, 0.11], lp: 8500, rise: 0.55 }, scout: { f: 175, bp: 7.5, q: 4, lvl: 3 }, swarmlet: { f: 260, bp: 7, q: 4, lvl: 2.2 },
  // interference warble: dissonant pair, slow FM wobble, hollow
  jammer: { f: 210, a: 'square', b: 'square', ratio: 1.414, bp: 3, q: 1.6, lvl: 0.95, fm: [6.5, 0.12], am: [11, 0.35], lp: 5000 },
  // aggressive whine: bright, narrow, pitch rises with its speed
  hunter: { f: 320, a: 'sawtooth', b: 'sawtooth', ratio: 1.007, bp: 3, q: 3.6, lvl: 1.1, fm: [3, 0.015], lp: 9000 },
  // fast high whistle
  courier: { f: 1250, a: 'sine', b: 'triangle', ratio: 2.003, bp: 1.2, q: 5, lvl: 0.7, fm: [8, 0.012], lp: 9000 },
  // deep throb
  heavy: { f: 46, a: 'sawtooth', b: 'square', ratio: 2.01, bl: 1, bp: 15, q: 1.4, lvl: 1.6, fm: [29, 0.025], am: [5.2, 0.75], lp: 3500 },
  // cheap bomber imitation: the bomber's swell, a semitone sharp, buzzy squares beating at 1.5 Hz, too loud, a narrow tinny band
  // and a chopped high rattle (27 Hz) with a little tin hiss
  decoy: { f: 66, a: 'square', b: 'sawtooth', ratio: 1.022, bp: 7, q: 3.5, lvl: 1.9, am: [0.9, 0.6], lp: 5000, rattle: 2300, rl: 0.22, chop: [27, 0.2, 0.05], nz: 0.06, nbp: 40, nq: 4 },
  // low two-tone hum: two square tones (odd harmonics, electric) whose beat (set per frame from e.linkDist) speeds up as the
  // pair stretches; band-passed at the 3rd to 5th harmonic so small speakers carry it
  tether: { f: 70, a: 'square', b: 'square', ratio: 1.02, bl: 1, bp: 4, q: 1.4, lvl: 1.0, lp: 1500 },
  // the survivor: a strained whine that keeps rising (see FRANTIC_RISE)
  tetherFrantic: { f: 240, a: 'sawtooth', b: 'sawtooth', ratio: 1.006, bp: 3, q: 4, lvl: 1.2, fm: [7, 0.02], lp: 8000 },
  // fast low turbine-fan whoosh: wide band, blade flutter, strong doppler, gravel / spray noise layer chopped at 37 Hz
  runner: { f: 95, a: 'sawtooth', b: 'sawtooth', ratio: 1.5, bl: 0.6, bp: 6, q: 1.1, lvl: 1.1, fm: [41, 0.03], lp: 7000, dop: 70, dmin: 0.6, dmax: 1.6, nz: 0.5, nbp: 14, nq: 0.8, chop: [37, 0, 0.2] },
  // --- content round 3: the long-range wave
  // delta: a small two-stroke pusher, the flat moped buzz heard from far off (34 Hz firing chop over a reedy saw)
  delta: { f: 98, a: 'sawtooth', b: 'square', ratio: 0.501, bl: 0.8, bp: 6, q: 1.6, lvl: 1.9, fm: [5.5, 0.012], am: [34, 0.45], lp: 4200, rattle: 1250, rl: 0.18, dop: 120, dmin: 0.75, dmax: 1.35 },
  // screamer: a small jet, a thin compressor whistle over broadband roar, strong doppler
  screamer: { f: 640, a: 'sawtooth', b: 'triangle', ratio: 2.01, bl: 0.5, bp: 2.2, q: 2.2, lvl: 0.9, fm: [13, 0.008], lp: 9000, rise: 0.25, dop: 90, dmin: 0.6, dmax: 1.6, nz: 0.9, nbp: 2.4, nq: 0.6 },
  // lance: a quiet electric whirr with a slow circling swell
  lance: { f: 205, a: 'triangle', b: 'sawtooth', ratio: 1.5, bp: 5, q: 3, lvl: 1.6, fm: [2.2, 0.02], am: [1.1, 0.35], lp: 7000, rise: 0.4 },
  // spotter: a soft model-plane drone, far and even
  spotter: { f: 124, a: 'triangle', b: 'square', ratio: 1.008, bl: 0.4, bp: 5, q: 2, lvl: 2.2, am: [0.5, 0.25], lp: 3600 },
  // longbow: a low, even turboprop
  longbow: { f: 58, a: 'sawtooth', b: 'sawtooth', ratio: 1.5, bp: 9, q: 1.6, lvl: 1.5, fm: [18, 0.01], am: [18, 0.25], lp: 4500, nz: 0.2, nbp: 12, nq: 0.8 },
  // arrow: air over small fins, almost no tone
  arrow: { f: 330, a: 'sine', b: 'triangle', ratio: 1.02, bp: 2, q: 1.5, lvl: 0.7, lp: 7000, rise: 0.5, dop: 90, dmin: 0.6, dmax: 1.6, nz: 1.0, nbp: 3.5, nq: 0.7 },
};
const FRANTIC_RISE = 3;          // s for the frantic tether whine to climb its full 60 percent
const TETHER_BREAK = 34;         // m: link span at which the beat rate tops out (types.js tether.link.breakAt)

// minimum seconds between two plays of the same sound (stops event storms stacking up)
const GAP = {
  explosion: 0.15, split: 0.08, ram: 0.05, ramKill: 0.05, ramBoostKill: 0.05, diveWail: 1.2, raidSnarl: 0.6, heavyClank: 0.4, boundaryBeep: 0.4, chargeCrackle: 1, eliteSting: 2, lightningHit: 0.3, bombrunWhistle: 0.5, splitChirp: 0.3, targetDamaged: 0.12,
  scoreAdd: 0.04, scoreAddCombo8: 0.04, playerDamaged: 0.08, armBeeps: 1.2, takeoff: 1, landed: 0.5, skillSparkle: 0.1,
  commsChirp: 0.35, ramDeflect: 0.15, lockOn: 0.4, thunder: 0.3, lightningTick: 0.1, missionPhase: 0.5, objectiveDone: 0.2,
  objectiveFailed: 0.2, missionStart: 1, missionComplete: 2, missionFailed: 2, enemyEscaped: 0.4, powerDown: 1,
  rechargeDone: 2, gateChime: 0.2, scramble: 1, armFail: 0.4, enemyHit: 0.08, hunterHit: 0.2, bossPhase: 1, relocate: 0.3,
  objectiveTick: 0.2, signalRestored: 0.5, flipped: 0.5, playerOut: 1, powerUp: 1, nightfall: 2,
  chaffFwump: 0.1, tetherSnap: 0.15, tetherSnapCut: 0.15, tetherCharge: 0.8, linkTink: 0.3, runnerSpoolDown: 0.6, runnerAttack: 0.5,
};
const PRIORITY = new Set(['playerDestroyed', 'missionComplete', 'missionFailed', 'missionStart', 'commsChirp', 'landed', 'armBeeps', 'gameOver', 'klaxon']);
const BED_ROOTS = [220, 174.61, 196, 164.81], BED_CUT = [300, 450, 650, 900];
const BIG = new Set(['bombExplode', 'targetDestroyed', 'ramBoostKill', 'playerDestroyed', 'thunder']);
const ALWAYS = new Set(['ui:start', 'ui:resume', 'ui:restart', 'game:over', 'player:select', 'player:launch', 'mission:start', 'mission:complete', 'mission:failed', 'settings:changed']);

const _v = new THREE.Vector3();
const _lp = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _wv = new THREE.Vector3();
const _sp = { gain: 1, pan: 0, cutoff: 18000, dist: 0 };
const _mid = new THREE.Vector3();

function hash(str) { let h = 7; for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0; return h; }

/** options: { context } use this (possibly Offline) AudioContext instead of making one; { offline: true } skip the running-state check. */
export function createAudio(game, options = {}) {
  const T = registerTuning('audio',
    { master: 0.8, engine: 0.6, wind: 0.6, sfx: 0.9, alarms: 0.9, static: 0.6, weather: 0.7, bed: 0.7, radio: 0.8 },
    {
      master: { min: 0, max: 1.5, step: 0.01 }, engine: { min: 0, max: 1.5, step: 0.01 }, wind: { min: 0, max: 1.5, step: 0.01 },
      sfx: { min: 0, max: 1.5, step: 0.01 }, alarms: { min: 0, max: 1.5, step: 0.01 }, static: { min: 0, max: 1.5, step: 0.01 },
      weather: { min: 0, max: 1.5, step: 0.01 }, bed: { min: 0, max: 1.5, step: 0.01 }, radio: { min: 0, max: 1.5, step: 0.01 },
    });

  let ctx = null, built = false, muted = false, userVol = 1;
  const offline = !!options.offline;
  let layersOn = false, wasBoosting = false, wasArmed = false, wasCharged = false;
  let crackleIn = 0.2, critTimer = 0, lastTick = -1, lastAlarm = -99;
  let spool = 0, radioUntil = 0, gustBoost = 0, grainAcc = 0, jamT = 0, jamDip = 1;
  let lockTime = 0, lockNext = 0, lockIdx = 0, lockWas = false, lockSolid = false;
  const bigWin = [];                  // [from, until, ...] explosion / thunder duck windows (audio clock)
  let prevPitch = 0, prevRoll = 0, prevYaw = 0, hasPrev = false, ratePitch = 0, rateRoll = 0, rateYaw = 0, nLen = 0;
  const alarmWin = [], played = Object.create(null);
  let fastUntil = 0, wasPaused = false, huntT = 0, huntTarget = 0, hunt = 0, dropT = 4, nightF = 0, cricketT = 2, owlT = 20, barkT = 40, staticUntil = 0, lastThunderT = -99, lastImmune = -99, nearestBand = 1500, nearest = 1e9, splitP = 0, splitR = 0;
  const NOISE_LEN = [7.3, 9.1, 11.7, 8.3, 10.3];
  const N = {};                       // graph nodes
  const voices = [];                  // presence voices
  const near = new Array(VOICES).fill(null), nearD = new Array(VOICES).fill(0);
  const lastPlayed = Object.create(null);
  const cache = new Map();            // AudioParam -> last value (skip redundant automation)
  const live = [];                    // end times of running one-shots (voice cap)
  let sfxKillUntil = 0, lastGateState = '';   // menu gate: see update()
  const locks = new Set();            // hunters currently locked on
  const franticAt = new WeakMap();    // tether survivor -> audio time it went frantic (its whine rises from there)
  const unsub = [];

  // ---------- graph ----------

  function gain(v = 1) { const g = ctx.createGain(); g.gain.value = v; return g; }
  function filt(type, f, q = 1) { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; }
  /** Looping noise layer: 7 to 12 s buffers (a different length per layer) plus a slow random +-3 percent rate drift so no loop is audible. */
  function loopNoise(kind) {
    const secs = NOISE_LEN[nLen++ % NOISE_LEN.length];
    const { src, offset } = noiseSource(ctx, kind, true, secs);
    src.start(0, offset);
    const d = osc('sine', 0.04 + Math.random() * 0.07), dg = gain(0.03);
    d.connect(dg); dg.connect(src.playbackRate);
    return src;
  }
  function osc(type, f, detune = 0) { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = detune; o.start(); return o; }
  function chain(src, ...nodes) { let n = src; for (const x of nodes) { n.connect(x); n = x; } return n; }

  function softClipCurve() {
    // transparent below 0.8, tanh-rounded above, ceiling 0.95: the last safety net
    const n = 1024, c = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1, a = Math.abs(x);
      c[i] = Math.sign(x) * (a < 0.8 ? a : 0.8 + 0.15 * Math.tanh((a - 0.8) / 0.15));
    }
    return c;
  }

  function build() {
    N.master = gain(0);
    N.comp = ctx.createDynamicsCompressor();
    N.comp.threshold.value = -10; N.comp.knee.value = 6; N.comp.ratio.value = 16; N.comp.attack.value = 0.003; N.comp.release.value = 0.2;
    N.clip = ctx.createWaveShaper(); N.clip.curve = softClipCurve();
    N.master.connect(N.comp); N.comp.connect(N.clip); N.clip.connect(ctx.destination);
    // one-shot buses. sfx is ducked by the radio.
    N.sfxDuck = gain(1); N.sfxDuck.connect(N.master);
    N.sfx = gain(0); N.sfx.connect(N.sfxDuck);
    N.thunderG = gain(1); N.thunderG.connect(N.sfxDuck);   // thunder has its own gate so a pause can mute it
    for (const k of ['alarm', 'static', 'radio', 'sting']) { N[k] = gain(0); N[k].connect(N.master); }
    // continuous layers share a ducking filter + gains (hit-stop punch, jamming dirt, radio / explosion duck)
    N.duckF = filt('lowpass', 20000, 0.5); N.duckG = gain(1); N.layerDuck = gain(1);
    N.duckF.connect(N.duckG); N.duckG.connect(N.layerDuck); N.layerDuck.connect(N.master);
    N.engine = gain(1); N.wind = gain(1); N.weather = gain(1); N.bedBus = gain(1);
    N.engine.connect(N.duckF); N.windHP = filt('highpass', 110, 0.7); N.weatherHP = filt('highpass', 110, 0.7);   // no low-frequency mud from the wind and weather beds
    N.wind.connect(N.windHP); N.windHP.connect(N.duckF); N.weather.connect(N.weatherHP); N.weatherHP.connect(N.duckF); N.bedBus.connect(N.duckF);

    // --- motor: four rotors, each with its own slow pitch drift, -> low-pass -> ground-proximity peak -> flutter -> gain.
    // A 3x partial, a faint 2x and a faint sub, plus a blade-whine band at 4x. Opposite rotor pairs split in pitch with roll / pitch rate.
    N.engLP = filt('lowpass', 2500, 0.6); N.engPeak = filt('peaking', 240, 0.9); N.engPeak.gain.value = 0;
    N.engFlutter = gain(1); N.engGain = gain(0);
    N.whineBP = filt('bandpass', 800, 4); N.whineGain = gain(0);
    const ROT = [[-13, 0.23, 6], [11, 0.31, 9], [-6, 0.41, 12], [8, 0.59, 15]];
    N.rotors = ROT.map(([det, lf, cents]) => {
      const o = osc('sawtooth', 100, det); const m = gain(0.13); o.connect(m); m.connect(N.engLP); m.connect(N.whineBP);
      const l = osc('sine', lf), lg = gain(cents); l.connect(lg); lg.connect(o.detune);
      return { o, m, base: det };
    });
    N.engOsc = N.rotors.map(r => ({ o: r.o, ratio: 1 }));
    for (const [type, ratio, lvl] of [['triangle', 0.5, 0.03], ['sine', 2, 0.05], ['sine', 3, 0.05]]) {
      const o = osc(type, 100); const m = gain(lvl); o.connect(m); m.connect(N.engLP); N.engOsc.push({ o, ratio, m });
    }
    N.whineBP.connect(N.whineGain); N.whineGain.connect(N.engPeak);
    N.engLP.connect(N.engPeak); N.engDip = filt('peaking', 900, 0.8); N.engDip.gain.value = 0; N.engDrop = gain(1);
    N.engPeak.connect(N.engDip); N.engDip.connect(N.engFlutter); N.engFlutter.connect(N.engDrop); N.engDrop.connect(N.engGain); N.engGain.connect(N.engine);
    N.lpWob = osc('sine', 0.53); N.lpWobG = gain(140); N.lpWob.connect(N.lpWobG); N.lpWobG.connect(N.engLP.frequency);
    N.tickLFO = osc('sine', 80); N.tickG = gain(0); N.tickLFO.connect(N.tickG); N.tickG.connect(N.engFlutter.gain);   // damaged blade tick at f0/4
    N.lfo = osc('sine', 7.3); N.lfoG = gain(0.03); N.lfo.connect(N.lfoG); N.lfoG.connect(N.engFlutter.gain);
    // prop air: band noise that grows with thrust
    N.propSrc = loopNoise('white'); N.propBP = filt('bandpass', 1800, 0.7); N.propGain = gain(0);
    chain(N.propSrc, N.propBP, N.propGain); N.propGain.connect(N.engine);
    // strain: a rough, beating edge when g is high (a fifth-ish detuned saw, amplitude-modulated)
    N.roughOsc = osc('sawtooth', 150, 0); N.roughAM = gain(0.5); N.roughGain = gain(0); N.roughLFO = osc('sine', 55); N.roughLG = gain(0.5);
    N.roughOsc.connect(N.roughAM); N.roughLFO.connect(N.roughLG); N.roughLG.connect(N.roughAM.gain);
    N.roughAM.connect(N.roughGain); N.roughGain.connect(N.engLP);
    // prop wash: buffeting low rumble in fast descents
    N.washSrc = loopNoise('brown'); N.washLP = filt('lowpass', 240, 0.8); N.washAM = gain(0.6); N.washGain = gain(0);
    N.washLFO = osc('sine', 11); N.washLG = gain(0.4); N.washLFO.connect(N.washLG); N.washLG.connect(N.washAM.gain);
    chain(N.washSrc, N.washLP, N.washAM, N.washGain); N.washGain.connect(N.engine);
    // ground proximity: rumble band and grass-hiss
    N.gndSrc = loopNoise('brown'); N.gndBP = filt('bandpass', 200, 0.8); N.gndGain = gain(0);
    chain(N.gndSrc, N.gndBP, N.gndGain); N.gndGain.connect(N.engine);
    N.gndHissSrc = loopNoise('white'); N.gndHiss = filt('highpass', 2400, 0.5); N.gndHissGain = gain(0);
    chain(N.gndHissSrc, N.gndHiss, N.gndHissGain); N.gndHissGain.connect(N.wind);

    // --- airspeed rush
    N.windSrc = loopNoise('brown'); N.windF = filt('lowpass', 400, 0.7); N.windGain = gain(0);
    chain(N.windSrc, N.windF, N.windGain); N.windGain.connect(N.wind);
    N.hissSrc = loopNoise('white'); N.hissBP = filt('bandpass', 2600, 0.6); N.hissGain = gain(0);
    chain(N.hissSrc, N.hissBP, N.hissGain); N.hissGain.connect(N.wind);
    // boost roar (+ whine)
    N.boostSrc = loopNoise('white'); N.boostBP = filt('bandpass', 900, 0.8); N.boostGain = gain(0);
    N.boostSub = osc('sawtooth', 110); N.boostSubG = gain(0.5); const bl = filt('lowpass', 320, 1);
    N.boostSrc.connect(N.boostBP); N.boostBP.connect(N.boostGain); N.boostSub.connect(bl); bl.connect(N.boostSubG); N.boostSubG.connect(N.boostGain);
    N.boostGain.connect(N.wind);

    // --- weather: wind bed (swells with gusts), howl, rain
    N.ambSrc = loopNoise('brown'); N.ambLP = filt('lowpass', 250, 0.6); N.ambGain = gain(0);
    chain(N.ambSrc, N.ambLP, N.ambGain);
    N.ambPan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;   // follows the wind direction
    if (N.ambPan) { N.ambGain.connect(N.ambPan); N.ambPan.connect(N.weather); } else N.ambGain.connect(N.weather);
    N.amb = N.weather;
    N.nHumA = osc('sine', 130.8); N.nHumB = osc('sine', 196); N.nHumG = gain(0); N.nHumA.connect(N.nHumG); N.nHumB.connect(N.nHumG); N.nHumG.connect(N.weather);
    N.howlSrc = loopNoise('white'); N.howlBP = filt('bandpass', 560, 7); N.howlGain = gain(0);
    N.howlLFO = osc('sine', 0.23); N.howlLG = gain(70); N.howlLFO.connect(N.howlLG); N.howlLG.connect(N.howlBP.frequency);
    chain(N.howlSrc, N.howlBP, N.howlGain); N.howlGain.connect(N.weather);
    N.rainSrc = loopNoise('white'); N.rainBP = filt('bandpass', 3600, 0.45); N.rainGain = gain(0);
    chain(N.rainSrc, N.rainBP, N.rainGain); N.rainGain.connect(N.weather);
    N.rainLowSrc = loopNoise('brown'); N.rainLP = filt('lowpass', 700, 0.6); N.rainLowGain = gain(0);
    chain(N.rainLowSrc, N.rainLP, N.rainLowGain); N.rainLowGain.connect(N.weather);
    N.grain = gain(1); N.grain.connect(N.weather);   // drop patter bursts

    // --- radio static and jamming
    N.statSrc = loopNoise('white'); N.statHP = filt('highpass', 1500, 0.5); N.statBP = filt('bandpass', 3500, 0.35); N.statGain = gain(0);
    N.statLP = filt('lowpass', 6000, 0.5); N.statNotch = filt('peaking', 1600, 0.8); N.statNotch.gain.value = 0;   // notch opens a hole for the lock tone
    chain(N.statSrc, N.statHP, N.statBP, N.statLP, N.statGain, N.statNotch); N.statNotch.connect(N.static);
    N.jamA = osc('square', 410); N.jamB = osc('sawtooth', 613); N.jamLfoA = osc('sine', 7.3); N.jamLfoB = osc('sine', 11.1);
    N.jamFA = gain(70); N.jamFB = gain(120); N.jamLfoA.connect(N.jamFA); N.jamFA.connect(N.jamA.frequency); N.jamLfoB.connect(N.jamFB); N.jamFB.connect(N.jamB.frequency);
    N.jamBP = filt('bandpass', 1400, 1.1); N.jamGain = gain(0); N.jamMix = gain(0.5);
    N.jamA.connect(N.jamMix); N.jamB.connect(N.jamMix); chain(N.jamMix, N.jamBP, N.jamGain); N.jamGain.connect(N.statNotch);

    // --- hunter lock tone (alarm bus: always audible)
    N.lockOsc = osc('sine', 1480); N.lockOsc2 = osc('triangle', 2960); N.lockMix = gain(0.5); N.lockGain = gain(0);
    N.lockOsc.connect(N.lockMix); N.lockOsc2.connect(N.lockMix); N.lockMix.connect(N.lockGain); N.lockGain.connect(N.alarm);

    // --- mission intensity bed: low pulse + drone, rises with intensity
    N.bedMix = gain(0); N.bedHP = filt('highpass', 70, 0.7); N.bedLP = filt('lowpass', 300, 0.8); N.bedPulse = gain(0.5);
    N.bedSub = osc('sine', 55); N.bedSaw1 = osc('sawtooth', 110, -6); N.bedSaw2 = osc('sawtooth', 110, 8); N.bedFifth = osc('sawtooth', 165, 4);
    N.bedFifthG = gain(0); N.bedPulseLFO = osc('sine', 1.2); N.bedPulseLG = gain(0.5);
    N.bedSaw1.connect(N.bedLP); N.bedSaw2.connect(N.bedLP); N.bedFifth.connect(N.bedFifthG); N.bedFifthG.connect(N.bedLP);
    N.bedSub.connect(N.bedPulse); N.bedLP.connect(N.bedPulse); N.bedPulse.connect(N.bedHP); N.bedHP.connect(N.bedMix);
    N.bedPulseLFO.connect(N.bedPulseLG); N.bedPulseLG.connect(N.bedPulse.gain);
    N.bedMix.connect(N.bedBus);

    // --- recharge hum
    N.humA = osc('sine', 150); N.humB = osc('triangle', 300, 4); N.humLFO = osc('sine', 4.6); N.humLG = gain(0.12); N.humGain = gain(0); N.humAM = gain(0.88);
    N.humA.connect(N.humAM); N.humB.connect(N.humAM); N.humLFO.connect(N.humLG); N.humLG.connect(N.humAM.gain); N.humAM.connect(N.humGain); N.humGain.connect(N.engine);

    // --- enemy voices
    N.pres = gain(1); N.pres.connect(N.engine);
    N.vNoise = loopNoise('white');   // one shared noise source feeds every voice's noise layer (runner gravel, decoy tin)
    for (let i = 0; i < VOICES; i++) {
      const a = osc('sawtooth', 100), b = osc('square', 100, 7);
      const mb = gain(0.5); b.connect(mb);
      const c = osc('square', 1500), mc = gain(0); c.connect(mc);   // rattle partial (bomber, carrier)
      const bp = filt('bandpass', 400, 2.5), lp = filt('lowpass', 6000, 0.5), amG = gain(1), g = gain(0);
      a.connect(bp); mb.connect(bp); bp.connect(lp); mc.connect(lp); lp.connect(amG); amG.connect(g);
      const lfo = osc('sine', 6), fmD = gain(0), lfo2 = osc('sine', 6), amD = gain(0);
      lfo.connect(fmD); fmD.connect(a.frequency); fmD.connect(b.frequency); lfo2.connect(amD); amD.connect(amG.gain);
      // noise layer (silent unless the recipe sets nz) and a square chopper that rattles the rattle partial and the noise
      const nBP = filt('bandpass', 1500, 1), nG = gain(0);
      N.vNoise.connect(nBP); nBP.connect(nG); nG.connect(lp);
      const chop = osc('square', 20), chopR = gain(0), chopN = gain(0);
      chop.connect(chopR); chopR.connect(mc.gain); chop.connect(chopN); chopN.connect(nG.gain);
      let pan = null;
      if (ctx.createStereoPanner) { pan = ctx.createStereoPanner(); g.connect(pan); pan.connect(N.pres); } else g.connect(N.pres);
      voices.push({ a, b, c, mc, mb, bp, lp, amG, g, pan, lfo, lfo2, fmD, amD, nBP, nG, chop, chopR, chopN, enemy: null, type: '' });
    }
    N.sfx.gain.value = T.sfx; N.alarm.gain.value = T.alarms; N.static.gain.value = T.static; N.radio.gain.value = T.radio; N.sting.gain.value = 0.85;
    const sv = game.settings && game.settings.volume;
    if (typeof sv === 'number' && Number.isFinite(sv)) userVol = clamp(sv, 0, 1.5);
    built = true;
    applyMaster();
  }

  // ---------- param helpers ----------

  function set(p, v, tc = 0.05) {
    if (!Number.isFinite(v)) return;   // one bad field must never freeze a layer
    const last = cache.get(p);
    if (last !== undefined && Math.abs(last - v) <= 0.002 * Math.abs(v) + 1e-5) return;
    cache.set(p, v);
    p.setTargetAtTime(v, ctx.currentTime, ctx.currentTime < fastUntil ? Math.min(tc, 0.025) : tc);
  }

  function applyMaster() {
    if (!built) return;
    set(N.master.gain, muted ? 0 : userVol * T.master, 0.03);
  }

  // ---------- spatial ----------

  function listener() {
    const cam = game.camera, pl = game.player;
    // outside camera views: hear the world from the drone (a top-down camera 50 m up would hear nothing), facing the camera's way
    if (game.view && game.view !== 'fpv' && pl && pl.alive && pl.pos) _lp.copy(pl.pos);
    else if (cam && cam.position) _lp.copy(cam.position); else if (pl && pl.pos) _lp.copy(pl.pos); else _lp.set(0, 0, 0);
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

  function busNode(name) { return N[name] || N.sfx; }

  function canPlay(id) {
    const s = SOUND_BY_ID[id];
    const key = s && s.fn && s.fn.name === 'commsChirp' ? 'commsChirp' : s && s.fn && s.fn.name === 'thunder' ? 'thunder' : id;
    const gap = GAP[key] ?? GAP[id] ?? 0.02, now = ctx.currentTime;
    if (now - (lastPlayed[key] ?? -99) < gap) return false;
    // voice cap: drop the newest non-priority sound when too many are running
    let n = 0;
    for (let i = live.length - 1; i >= 0; i--) { if (live[i] <= now) live.splice(i, 1); else n++; }
    if (n >= (PRIORITY.has(id) ? MAX_SHOTS_PRIORITY : MAX_SHOTS)) return false;
    lastPlayed[key] = now;
    return true;
  }

  function count(id) { played[id] = (played[id] || 0) + 1; }
  function trackShot(t0, dur) { if (dur > 0) live.push(t0 + dur); if (live.length > 64) live.shift(); }

  /** Plays a registry sound. extra.delay (s) postpones it. Returns its duration (0 if skipped). */
  function addBig(from, until) { bigWin.push(from, until); if (bigWin.length > 16) bigWin.splice(0, 2); }
  function addAlarm(from, until) { alarmWin.push(from, until); if (alarmWin.length > 16) alarmWin.splice(0, 2); }
  const stingWin = [];
  function addSting(from, until) { stingWin.push(from, until); if (stingWin.length > 8) stingWin.splice(0, 2); }
  function stingActive(now) { for (let i = 0; i < stingWin.length; i += 2) if (stingWin[i] <= now && now < stingWin[i + 1]) return true; return false; }
  function alarmActive(now) { for (let i = 0; i < alarmWin.length; i += 2) if (alarmWin[i] <= now && now < alarmWin[i + 1]) return true; return false; }
  function bigActive(now) { for (let i = 0; i < bigWin.length; i += 2) if (bigWin[i] <= now && now < bigWin[i + 1]) return true; return false; }
  const notRunning = () => !offline && ctx.state !== 'running';

  function play(id, extra) {
    if (!built || notRunning()) return 0;
    const s = SOUND_BY_ID[id];
    if (!s || !canPlay(id)) return 0;
    try {
      const t = ctx.currentTime + 0.005 + (extra && extra.delay || 0);
      const dur = s.fn(ctx, busNode(s.bus), t, extra ? { ...s.opts, ...extra } : s.opts) || 0;
      trackShot(t, dur);
      count(id);
      if (BIG.has(id)) addBig(t, t + 0.9);
      if (s.bus === 'alarm' || s.bus === 'sting' || id.indexOf('gateChime') === 0) addAlarm(t, t + 0.6);
      if (id === 'objectiveDone' || id === 'gateChime' || id === 'signalRestored' || id === 'missionPhase') addSting(t, t + 0.4);
      return dur;
    } catch (e) { return 0; }
  }

  function playAt(id, pos, extra) {
    if (!built || notRunning()) return 0;
    if (!pos) return play(id, extra);
    const s = SOUND_BY_ID[id];
    if (!s || !canPlay(id)) return 0;
    try {
      listener();
      const sp = spatial(pos);
      if (sp.gain < 0.012) return 0;
      const input = makeSpatialChain(ctx, busNode(s.bus), sp);
      const t = ctx.currentTime + 0.005;
      const dur = s.fn(ctx, input, t, extra ? { ...s.opts, ...extra } : s.opts) || 0;
      trackShot(t, dur); count(id);
      if (BIG.has(id) && sp.dist < 120) addBig(t, t + 0.9);
      if (s.bus === 'alarm' || s.bus === 'sting' || id.indexOf('gateChime') === 0) addAlarm(t, t + 0.6);
      if (id === 'objectiveDone' || id === 'gateChime' || id === 'signalRestored' || id === 'missionPhase') addSting(t, t + 0.4);
      return dur;
    } catch (e) { return 0; }
  }

  /** Distant ambience one-shot (night life): quiet, panned, low-passed. */
  function playFar(id, g, pan, extra, cutoff = 5000) {
    const s = SOUND_BY_ID[id];
    if (!built || !s || notRunning() || !canPlay(id)) return;
    try {
      const input = makeSpatialChain(ctx, N.amb, { gain: g, pan, cutoff });
      const t = ctx.currentTime + 0.005;
      trackShot(t, s.fn(ctx, input, t, extra ? { ...s.opts, ...extra } : s.opts) || 0); count(id);
    } catch (e) { /* ignore */ }
  }

  /** Positioned one-shot with a floor on its loudness (warnings that must be heard from far away). */
  function playPan(id, pos, floor, extra) {
    const s = SOUND_BY_ID[id];
    if (!built || !s || notRunning() || !pos) return 0;
    if (!canPlay(id)) return 0;
    try {
      listener();
      const sp = spatial(pos);
      const input = makeSpatialChain(ctx, busNode(s.bus), { gain: Math.max(sp.gain, floor), pan: sp.pan, cutoff: Math.max(sp.cutoff, 5000) });
      const t = ctx.currentTime + 0.005;
      const dur = s.fn(ctx, input, t, extra ? { ...s.opts, ...extra } : s.opts) || 0;
      trackShot(t, dur); count(id);
      return dur;
    } catch (e) { return 0; }
  }

  /** Position of a site given as an id string or object (missions send ids): first matching target. */
  function sitePos(site) {
    if (site && site.pos) return site.pos;
    const id = typeof site === 'string' ? site : site && site.id;
    const L = LAYOUT && LAYOUT.sites && LAYOUT.sites[id];
    if (!L) return null;
    return new THREE.Vector3(L.x, 30, L.z);
  }

  function playRadio(p) {
    const text = String(p.text || ''), from = String(p.from || '');
    const kind = p.kind === 'warn' || p.kind === 'good' || p.kind === 'bad' ? p.kind : 'info';
    const s = SOUND_BY_ID.commsInfo;
    if (!built || notRunning() || !s || !canPlay('commsInfo')) return;
    try {
      const t = ctx.currentTime + 0.005;
      const dur = s.fn(ctx, N.radio, t, { kind, seed: hash(from + '|' + text.slice(0, 12)) % 100000, len: text.length || 24 }) || 0;
      trackShot(t, dur); count('comms');
      radioUntil = Math.max(radioUntil, t + dur + 0.15);
    } catch (e) { /* ignore */ }
  }

  function playThunder(p) {
    if (!built || notRunning()) return;
    const s = SOUND_BY_ID.thunderMid;
    if (!s || !canPlay('thunderMid')) return;
    try {
      listener();
      let dist = p.distance;
      if (!(dist >= 0) && p.pos) dist = _v.copy(p.pos).sub(_lp).length();
      if (!(dist >= 0)) dist = 900;
      const pan = p.pos ? spatial(p.pos).pan * 0.7 : 0;
      const delay = clamp(dist / SPEED_OF_SOUND, 0, 12);
      const gainD = clamp(1.15 - dist / 3500, 0.25, 1);
      const cutoff = clamp(14000 - dist * 4, 2500, 14000);
      const input = makeSpatialChain(ctx, N.thunderG, { gain: gainD, pan, cutoff });
      lastThunderT = ctx.currentTime;
      const t = ctx.currentTime + 0.005 + delay;
      const dur = s.fn(ctx, input, t, { distance: dist, seed: (p.pos ? p.pos.x * 3 + p.pos.z : dist) || 1 }) || 0;
      trackShot(t, dur); count('thunder');
      if (dist <= 1200) addBig(t, t + 0.9);   // only close thunder ducks the mix, and only when it arrives
      if (dist < 2500) play('lightningTick');   // the flash itself: a tick of static in the feed
    } catch (e) { /* ignore */ }
  }

  // ---------- events ----------

  function on(name, fn) {
    const ev = game.events;
    if (!ev || !ev.on) return;
    unsub.push(ev.on(name, (p) => {
      if (!built) return;
      if (!ALWAYS.has(name) && game.state !== 'playing') return;
      try { fn(p || {}); } catch (e) { if (options.onError) options.onError(e); /* a bad payload must never break the game */ }
    }));
  }

  function tickFor(sec) {
    const n = Math.ceil(sec - 1e-6);
    if (n >= 1 && n <= 3 && n !== lastTick) { lastTick = n; play('tick'); } else if (n > 3 || n < 1) lastTick = -1;
  }

  function wire() {
    on('ram', p => {
      // a decoy bursting into chaff: the foil fwump instead of the crunch (decoy:chaff plays it too; the gap keeps it to one)
      if (p.chaff) { playAt('chaffFwump', p.pos || (p.enemy && p.enemy.pos)); return; }
      playAt('ram' + (p.killed ? (p.boosted ? 'BoostKill' : 'Kill') : ''), p.pos, p.boosted && !p.killed ? { boosted: true } : undefined);
    });
    on('bump', p => {
      if (p.immune && p.shield === 'link') { playAt('linkTink', p.pos || (p.enemy && p.enemy.pos)); return; }   // enemy:immune also fires: same id, one play
      playAt('bump', p.pos);
    });
    on('enemy:killed', p => {
      if (p.cause === 'despawn' || p.cause === 'split' || p.cause === 'escape') return;
      if (p.chaff || (p.cause === 'ram' && p.enemy && (p.enemy.type === 'decoy' || (p.enemy.def && p.enemy.def.chaff)))) return;   // chaff, not a blast
      const e = p.enemy, r = e ? (e.radius ?? (e.def && e.def.radius) ?? 1) : 1;
      const size = clamp(0.6 + r * 0.45, 0.7, 1.9);   // scouts pop, carriers boom
      playAt('explosion', p.pos || (e && e.pos), { size, heavy: size > 1.5 || (e && e.type === 'carrier') });
    });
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
    on('battery:critical', () => { critTimer = 1; play('batteryCritical'); });
    on('wave:countdown', p => { if (p.seconds != null) tickFor(p.seconds); });
    on('wave:start', p => play(p.boss ? 'waveStartBoss' : 'waveStart'));
    on('wave:clear', () => play('waveClear'));
    on('score:add', p => play((p.combo || 1) >= 8 ? 'scoreAddCombo8' : 'scoreAdd', { combo: p.combo || 1 }));
    on('game:over', () => play('gameOver'));
    on('ui:start', () => play('uiStart'));
    on('ui:resume', () => play('uiClick'));
    on('ui:restart', () => play('uiStart'));

    // --- campaign
    on('player:armed', () => play('armBeeps'));
    on('player:takeoff', () => play('takeoff'));
    on('player:landed', p => play('landed', { speed: p.speed ?? 2, quality: p.quality ?? 0.6 }));
    on('player:mode', () => play('uiClick'));
    on('mission:start', p => {
      play('missionStart');
      const c = p.mission && p.mission.conditions;
      if (c === 'night' || c === 'stormnight') play('nightfall', { delay: 1.6 });
    });
    on('mission:phase', () => play('missionPhase'));
    on('mission:objective', p => {
      const st = p.objective && p.objective.state;
      if (st === 'done') play('objectiveDone'); else if (st === 'failed') play('objectiveFailed'); else if (st === 'active') play('objectiveTick');
    });
    on('mission:complete', () => play('missionComplete'));
    on('mission:failed', () => play('missionFailed'));
    on('mission:comms', playRadio);
    on('mission:event', p => {
      const id = p.id;
      if (id === 'gustfront') gustBoost = 1;
      else if (id === 'powercut') play('powerDown');
      else if (id === 'reinforcements') play('underAttack');
      else if (id === 'jamming') play('signalWeak');
      else if (id === 'gate') play('gateChime', { index: p.index ?? (p.data && p.data.index) ?? 0 });
      else if (id === 'powerrestored') play('powerUp');
      else if (id === 'scramble') play('scramble');
      else if (id === 'nightfall') play('nightfall');
      else if (id === 'lightning-warning') playPan('chargeCrackle', p.pos, 0.3, { seconds: p.seconds || 2 });
      else if (id === 'lightning-hit') { play('lightningHit'); staticUntil = ctx.currentTime + 0.5; }
      else if (id === 'shield-down') play('bossExposed');
      else if (id === 'elite') play('eliteSting');
      else if (id === 'escalation') play('missionPhase');
      else if (id === 'bombardment' || id === 'carrier-bomb') {
        const at = p.pos || sitePos(p.site) || sitePos(p.target);
        if (at) playAt('incoming', at); else play('incoming');
      } else if (id === 'windshift') gustBoost = 1;
      else if (id === 'convoy-halt') play('convoyHalt');
      else if (id === 'courier-escaped') play('enemyEscaped');
      else if (id === 'lightning-strike' && p.pos && ctx.currentTime - lastThunderT > 1.5) playThunder(p);
    });
    on('signal:static', p => { staticUntil = ctx.currentTime + clamp(p.duration ?? p.seconds ?? p.time ?? 1.5, 0.2, 10); });
    on('boss:exposed', () => play('bossExposed'));
    on('heavy:hint', p => playAt('heavyClank', p.enemy && p.enemy.pos));
    on('enemy:telegraph', p => {
      if (p.type === 'hunter-raid') playAt('raidSnarl', p.enemy && p.enemy.pos);
      const at = p.enemy && p.enemy.pos;
      if (p.type === 'bombrun') playAt('bombrunWhistle', at);
      else if (p.type === 'split') playAt('splitChirp', at);
      else if (p.type === 'dive') playAt('diveWail', at);
      else if (p.type === 'launch') playAt('bombrunWhistle', at);
      else if (p.type === 'tether-relink') playAt('tetherCharge', at, { seconds: clamp(Number.isFinite(p.time) && p.time > 0 ? p.time : 1.2, 0.3, 3) });
      else if (p.type === 'runner-slow') playAt('runnerSpoolDown', at);
      else if (p.type === 'runner-attack') playAt('runnerAttack', at);
    });
    // --- content round 2: decoy, tether pair
    on('decoy:chaff', p => playAt('chaffFwump', p.pos || (p.enemy && p.enemy.pos), { strength: Number.isFinite(p.static) ? p.static : 0.55 }));
    on('tether:break', p => {
      const a = p.enemy && p.enemy.pos, b = p.partner && p.partner.pos;
      const at = a && b && a.isVector3 ? _mid.copy(a).add(b).multiplyScalar(0.5) : (a || b || p.pos);
      playAt(p.cause === 'cut' ? 'tetherSnapCut' : 'tetherSnap', at);
    });
    on('tether:frantic', p => { if (p.enemy && typeof p.enemy === 'object') franticAt.set(p.enemy, ctx.currentTime); });
    on('player:boundary', p => {
      if (p.inside || !(p.over > 0)) return;
      const soft = (p.distance || 0) - p.over, span = Math.max(1, (p.limit || soft + 100) - soft);
      play('boundaryBeep', { n: 1 + Math.round(clamp(p.over / span, 0, 1) * 4) });
    });
    on('enemy:immune', p => {
      if (ctx.currentTime - lastImmune < 0.5) return;
      lastImmune = ctx.currentTime;
      const at = p.enemy && p.enemy.pos || p.pos;
      if (p.reason === 'link' || (p.enemy && p.enemy.def && p.enemy.def.link)) playAt('linkTink', at);   // linked tether: glass, not armour
      else playAt('ramDeflect', at, { power: 0.6 });
    });
    on('player:disarmed', () => play('playerDisarmed'));
    on('player:turtle', () => play('flipped'));
    on('player:armfail', () => play('armFail'));
    on('player:out', () => play('playerOut'));
    on('player:flipped', () => play('flipped'));
    on('signal:restored', () => play('signalRestored'));
    on('enemy:damaged', p => { if (p.killed || (p.enemy && p.enemy.alive === false)) return; playAt('enemyHit', p.pos || (p.enemy && p.enemy.pos)); });
    on('hunter:hit', () => play('hunterHit'));
    on('boss:phase', () => play('bossPhase'));
    on('enemy:relocate', p => playAt('relocate', p.pos || (p.enemy && p.enemy.pos)));
    on('settings:changed', p => { if (p.key === 'volume') api.setVolume(p.value); });
    on('skill:bonus', p => play((p.points || 0) >= 400 ? 'skillSparkleBig' : 'skillSparkle', { points: p.points || 100 }));
    on('weather:lightning', playThunder);
    on('enemy:lockon', p => {
      if (locks.size === 0) lockTime = 0;
      locks.add(p.enemy || p);
      play('lockOn');
    });
    on('enemy:lockoff', p => { locks.delete(p.enemy || p); });
    on('enemy:escaped', () => play('enemyEscaped'));
    on('ram:deflect', p => {
      const power = p.need > 0 ? clamp(0.6 + (p.speed || 0) / p.need * 0.5, 0.6, 1.3) : 1;
      playAt('ramDeflect', p.enemy && p.enemy.pos, { power });
    });
  }

  // ---------- per-frame continuous layers ----------

  const LAYER_GAINS = ['engGain', 'windGain', 'hissGain', 'boostGain', 'statGain', 'propGain', 'roughGain', 'washGain', 'gndGain', 'gndHissGain',
    'ambGain', 'howlGain', 'rainGain', 'rainLowGain', 'jamGain', 'humGain'];

  /** Pause: layers go quiet but spool, armed state and locks are kept, so resuming does not replay arming or spool from zero. */
  function muteLayers() {
    for (const k of LAYER_GAINS) set(N[k].gain, 0, 0.04);
    set(N.bedMix.gain, 0, 0.1); set(N.nHumG.gain, 0, 0.1);
    for (const v of voices) set(v.g.gain, 0, 0.03);
    lockStop();
  }

  function silenceLayers() {
    for (const k of LAYER_GAINS) set(N[k].gain, 0, 0.04);
    set(N.bedMix.gain, 0, 0.3); set(N.nHumG.gain, 0, 0.3);
    for (const v of voices) { set(v.g.gain, 0, 0.03); v.enemy = null; }
    layersOn = false; spool = 0; wasArmed = false; locks.clear(); lockStop(); hasPrev = false;
  }

  function worldBits(pl) {
    const w = game.world;
    const wx = w && w.weather;
    const rain = clamp(wx && wx.rain || 0, 0, 1);
    const gust = clamp(wx && wx.gust || 0, 0, 1);
    let wmag = wx && wx.wind || 0;
    if (w && typeof w.windAt === 'function' && pl && pl.pos) {
      try { const r = w.windAt(pl.pos, _wv); if (r && Number.isFinite(r.x)) wmag = Math.hypot(r.x, r.y ?? 0, r.z); } catch (e) { /* ignore */ }
    }
    return { rain, gust, wmag: Number.isFinite(wmag) ? wmag : 0 };
  }

  const wrapA = a => (a > Math.PI ? a - 2 * Math.PI : a < -Math.PI ? a + 2 * Math.PI : a);
  /** Pitch and roll rates (rad/s), smoothed: flight.rates / angVel if present, else the change of flight.pitch / roll. */
  function angRates(fl, dt) {
    const av = fl.rates || fl.angVel;
    // angle mode reports rates of 0: only trust them when they carry signal (or in acro), else differentiate the attitude
    const mag = av ? Math.abs(av.x || 0) + Math.abs(av.y || 0) + Math.abs(av.z || 0) : 0;
    let pr = 0, rr = 0, yr = 0;
    if (av && Number.isFinite(av.x) && (mag > 1e-3 || fl.mode === 'acro')) { pr = av.x; rr = av.z || 0; yr = av.y || 0; }
    else if (hasPrev && Number.isFinite(fl.pitch) && Number.isFinite(fl.roll) && dt > 1e-4) {
      pr = wrapA(fl.pitch - prevPitch) / dt; rr = wrapA(fl.roll - prevRoll) / dt;
      if (Number.isFinite(fl.yaw)) yr = wrapA(fl.yaw - prevYaw) / dt;
    }
    if (Number.isFinite(fl.pitch) && Number.isFinite(fl.roll)) { prevPitch = fl.pitch; prevRoll = fl.roll; prevYaw = Number.isFinite(fl.yaw) ? fl.yaw : prevYaw; hasPrev = true; } else hasPrev = false;
    const k = 1 - Math.exp(-dt / 0.05);
    ratePitch += (clamp(pr, -12, 12) - ratePitch) * k; rateRoll += (clamp(rr, -12, 12) - rateRoll) * k; rateYaw += (clamp(yr, -12, 12) - rateYaw) * k;
  }

  function lockStop() {
    if (!lockWas) return;
    const t = ctx.currentTime;
    N.lockGain.gain.cancelScheduledValues(t); N.lockGain.gain.setTargetAtTime(0, t, 0.01);
    lockNext = 0; lockWas = false;
  }

  function updatePlayerLayers(dt, pl) {
    const state = pl && pl.state;
    const alive = !!(pl && pl.alive) && state !== 'dead';
    if (!alive) { silenceLayers(); layersOn = true; wasBoosting = false; return; }
    const fl = pl.flight || {};
    const grounded = fl.grounded ?? (state === 'ready' || state === 'landed');
    let armed = fl.armed;
    if (typeof armed !== 'boolean') armed = state !== 'ready';
    const thrustRaw = clamp(fl.thrust ?? fl.throttle ?? 0.35, 0, 1);
    const eff = armed ? Math.max(thrustRaw, grounded ? 0.06 : 0.1) : 0;
    const g = Math.abs(fl.gLoad ?? 1);
    const strain = sstep(1.7, 4.2, g);
    const airspeed = fl.airspeed ?? pl.speed ?? 0;
    const sp = clamp(airspeed / 60, 0, 1.6);
    const vy = (pl.vel && pl.vel.y) || 0;
    const boost = pl.boosting && armed ? 1 : 0;
    let agl = fl.aglHint;
    if (agl === undefined) {
      const w = game.world;
      const gy = w && typeof w.surfaceAt === 'function' ? w.surfaceAt(pl.pos.x, pl.pos.z) : w && typeof w.heightAt === 'function' ? w.heightAt(pl.pos.x, pl.pos.z) : 0;
      agl = pl.pos ? pl.pos.y - (gy || 0) : 50;
    }
    const ground = grounded ? 0.55 : clamp(1 - agl / 9, 0, 1);

    // arming edge (the player:armed event also fires: both are de-duplicated by the gap)
    if (typeof fl.armed === 'boolean' && armed && !wasArmed && layersOn) play('armBeeps');
    wasArmed = armed;

    // spool: spin-up takes about a second, spin-down a bit longer
    const target = armed ? 1 : 0;
    const tc = target > spool ? 0.42 : 0.9;
    spool += (target - spool) * (1 - Math.exp(-dt / tc));
    if (spool < 0.002 && target === 0) spool = 0;
    const sCurve = spool * spool * (3 - 2 * spool);

    // weather first: turbulence (gusts + speed) also shakes the motor a little
    const wb = worldBits(pl);
    gustBoost = Math.max(0, gustBoost - dt * 0.18);
    const gustT = clamp(wb.gust + gustBoost * 0.7, 0, 1.3);
    const turb = clamp(gustT * 0.6 + sp * 0.4, 0, 1);
    huntT -= dt;
    if (huntT <= 0) { huntT = 0.7 + Math.random() * 1.5; huntTarget = Math.random() * 2 - 1; }
    hunt += (huntTarget - hunt) * (1 - Math.exp(-dt / 0.5));
    // pitch / timbre: a 5 inch quad. Idle about 175 Hz, hover about 330, full power about 650; strain pulls the pitch down a little
    const rpm = sCurve * (0.08 + 0.75 * eff + 0.1 * Math.min(sp, 1) + 0.08 * boost + 0.03 * strain + 0.03 * hunt * (0.4 + turb));
    const bsys = game.systems && game.systems.battery;
    const pw = clamp(bsys && Number.isFinite(bsys.power) ? bsys.power : (pl.battery ?? 1), 0, 1);
    const f0 = (110 + rpm * 520) * (1 - 0.04 * strain) * (1 - 0.06 * (1 - pw) * (1 - pw));
    const hf = pl.maxHull > 0 && Number.isFinite(pl.hull) ? clamp(pl.hull / pl.maxHull, 0, 1) : 1;
    const dmg = clamp((0.4 - hf) / 0.4, 0, 1);
    for (const e of N.engOsc) set(e.o.frequency, f0 * e.ratio, 0.05);
    angRates(fl, dt);
    const spc = clamp(ratePitch / 3, -1, 1) * 25, src = clamp(rateRoll / 3, -1, 1) * 25, yw = clamp(rateYaw / 3, -1, 1) * 6;   // cents: up to 50 between rotor pairs, a little for yaw
    splitP = spc; splitR = src;
    const R = N.rotors;
    set(R[0].o.detune, R[0].base + spc + src + yw, 0.05); set(R[1].o.detune, R[1].base + spc - src - yw, 0.05);
    set(R[2].o.detune, R[2].base - spc + src - yw, 0.05); set(R[3].o.detune, R[3].base - spc - src + yw, 0.05);
    set(N.engLP.frequency, 1500 + rpm * 4500 + strain * 600, 0.08);
    set(N.engLP.Q, 0.6 + strain * 1.2, 0.1);
    set(N.whineBP.frequency, Math.min(f0 * 4, 9000), 0.05);
    set(N.whineGain.gain, (0.25 + 0.75 * rpm) * 1.3 * sCurve, 0.1);
    set(N.engPeak.gain, ground * 6, 0.15);
    set(N.engPeak.frequency, 190 + eff * 150, 0.15);
    set(N.lfo.frequency, 5.5 + eff * 5, 0.2);
    set(N.lfoG.gain, 0.03 + strain * 0.25 + turb * 0.06 + dmg * 0.25, 0.1);
    set(N.tickLFO.frequency, f0 / 4, 0.05); set(N.tickG.gain, dmg * 0.25, 0.2);
    set(N.roughOsc.frequency, f0 * 1.482, 0.05);
    set(N.roughLFO.frequency, 38 + strain * 40, 0.1);
    set(N.roughGain.gain, (strain * 0.5 + dmg * 0.7) * sCurve, 0.12);
    dropT -= dt;
    if (dropT <= 0) {
      dropT = 3 + Math.random() * 3;
      if (dmg > 0 && ctx.currentTime > 0) { const tn = ctx.currentTime; N.engDrop.gain.cancelScheduledValues(tn); N.engDrop.gain.setTargetAtTime(0.25, tn, 0.006); N.engDrop.gain.setTargetAtTime(1, tn + 0.12, 0.03); }
    }
    // loudness: audible idle, fuller with thrust, a little more when close to the ground
    const lvl = (0.10 + eff * 0.2 + 0.03 * Math.min(sp, 1)) * 1.58 * (1 + 0.25 * ground) * (1 + 0.05 * hunt * (0.4 + turb)) * sCurve;
    set(N.engGain.gain, lvl * T.engine, 0.06);
    set(N.propBP.frequency, 1300 + eff * 1900, 0.1);
    set(N.propGain.gain, sCurve * (0.01 + eff * eff * 0.07) * T.engine, 0.1);

    // prop wash: descending fast while powered
    const descent = grounded ? 0 : clamp((-vy - 3) / 14, 0, 1) * clamp(0.5 + eff, 0, 1) * sCurve;
    set(N.washGain.gain, descent * 0.55 * T.engine, 0.15);
    set(N.washLP.frequency, 160 + descent * 180, 0.15);
    set(N.washLFO.frequency, 9 + descent * 6, 0.2);

    // low over the ground: closer, boomier, turbulent
    const spn = clamp(sp, 0, 1);
    set(N.gndGain.gain, ground * (0.1 + 0.28 * spn) * (armed ? 1 : 0) * T.engine, 0.15);
    set(N.gndBP.frequency, 160 + spn * 160, 0.2);
    set(N.gndHissGain.gain, grounded ? 0 : ground * spn * 0.08 * T.wind, 0.15);

    // airspeed rush
    const s15 = Math.pow(clamp(sp, 0, 1.3), 1.4);
    set(N.windGain.gain, s15 * 0.45 * T.wind, 0.1);
    set(N.windF.frequency, 250 + sp * 3200, 0.1);
    set(N.hissGain.gain, Math.pow(clamp(sp, 0, 1.3), 2.2) * 0.05 * T.wind, 0.15);
    set(N.hissBP.frequency, 1800 + sp * 2200, 0.15);
    set(N.boostGain.gain, boost * 0.17 * T.wind, boost ? 0.08 : 0.2);
    set(N.boostBP.frequency, 700 + sp * 900, 0.1);
    if (boost && !wasBoosting) play('boostEngage');
    wasBoosting = !!boost;

    // weather
    const ambLvl = Math.pow(clamp(wb.wmag / 18, 0, 1.3), 1.2) * 0.32 + gustT * 0.12 + 0.012;
    // night: a quieter wind bed and a sparse, distant, abstract layer
    const wld = game.world, wid = wld && wld.weather && wld.weather.id, mood = wld && wld.sky && wld.sky.mood && wld.sky.mood.night;
    const nT = Math.max(wid === 'night' || wid === 'stormnight' ? 1 : 0, Number.isFinite(mood) ? clamp(mood, 0, 1) : 0);
    nightF += (nT - nightF) * (1 - Math.exp(-dt / 2));
    set(N.ambGain.gain, ambLvl * (1 - 0.35 * nightF) * T.weather, 0.35);
    if (N.ambPan && wb.wmag > 0.5) { listener(); _v.copy(_wv).applyQuaternion(_q); set(N.ambPan.pan, clamp(_v.x / (wb.wmag + 1e-3) * 0.7, -0.7, 0.7) * clamp(wb.wmag / 6, 0, 1), 0.4); }
    set(N.nHumG.gain, nightF * 0.02 * T.weather, 1);
    if (nightF > 0.3 && dt < 0.1) {
      const calm = 1 - clamp(wb.rain + wb.wmag / 20, 0, 1);
      cricketT -= dt; owlT -= dt; barkT -= dt;
      if (cricketT <= 0) { cricketT = 0.25 + Math.random() * 0.9; if (calm > 0.35) playFar('cricket', 0.5 + 0.4 * Math.random(), Math.random() * 2 - 1, { seed: Math.random() * 100 }, 9500); }
      if (owlT <= 0) { owlT = 25 + Math.random() * 30; if (calm > 0.2) playFar('owlCall', 0.5, Math.random() * 1.4 - 0.7); }
      if (barkT <= 0) { barkT = 40 + Math.random() * 50; if (calm > 0.2) playFar('farBark', 0.45, Math.random() * 1.4 - 0.7); }
    }
    set(N.ambLP.frequency, 170 + wb.wmag * 32 + gustT * 260, 0.4);
    set(N.howlGain.gain, (sstep(7, 24, wb.wmag) * 0.05 + gustT * 0.035) * T.weather, 0.5);
    set(N.howlBP.frequency, 430 + wb.wmag * 14, 0.5);
    const rr = wb.rain;
    set(N.rainGain.gain, Math.pow(rr, 0.85) * 0.1 * (0.85 + 0.3 * Math.min(sp, 1)) * T.weather, 0.4);
    set(N.rainLowGain.gain, Math.pow(rr, 1.1) * 0.16 * T.weather, 0.5);
    set(N.rainBP.frequency, 3000 + rr * 1500, 0.5);
    // individual drops on the airframe / lens
    if (rr > 0.02 && dt < 0.1) {
      grainAcc += dt * rr * 20;
      let n = Math.min(4, Math.floor(grainAcc)); grainAcc -= Math.floor(grainAcc);
      const now = ctx.currentTime;
      while (n-- > 0) {
        const o = { a: 0.001, d: 0.012 + Math.random() * 0.02, peak: (0.02 + Math.random() * 0.045) * T.weather, filter: { type: 'bandpass', f0: 2500 + Math.random() * 4500, q: 1.5 } };
        // inline burst (the shared helper is in synth.js; keep this allocation-light)
        const { src, offset } = noiseSource(ctx, 'white', true);
        const bp = filt('bandpass', o.filter.f0, 1.5), gg = gain(0);
        gg.gain.setValueAtTime(0.0001, now); gg.gain.exponentialRampToValueAtTime(o.peak, now + o.a);
        gg.gain.exponentialRampToValueAtTime(0.0001, now + o.a + o.d);
        chain(src, bp, gg); gg.connect(N.grain);
        src.start(now, offset); src.stop(now + o.a + o.d + 0.02);
      }
    }

    // radio static (weak link) and jamming
    const sig = clamp(pl.signal ?? 1, 0, 1);
    const jam = clamp(game.systems && game.systems.signal && game.systems.signal.jammed || 0, 0, 1);
    const stOn = ctx.currentTime < staticUntil;
    const lvlS = Math.max(Math.pow(clamp((0.6 - sig) / 0.6, 0, 1), 1.5), jam * 0.7, stOn ? 0.7 : 0);
    set(N.statGain.gain, lvlS * 0.18, 0.05);
    const sev = Math.max(clamp((0.5 - sig) / 0.5, 0, 1), jam, stOn ? 0.8 : 0);
    if (sig < 0.5 || jam > 0.15 || stOn) {
      crackleIn -= dt;
      if (crackleIn <= 0) {
        crackleIn = (0.04 + Math.random() * 0.35) / (1 + sev * 6);
        N.statBP.frequency.setValueAtTime(1500 + Math.random() * 4000, ctx.currentTime);
        N.statGain.gain.setTargetAtTime(lvlS * 0.18 + 0.08 + 0.12 * sev * Math.random(), ctx.currentTime, 0.002);
        cache.delete(N.statGain.gain);
      }
    }
    set(N.statNotch.gain, locks.size ? -6 : 0, 0.1);
    set(N.jamGain.gain, Math.pow(jam, 1.3) * 0.07, 0.15);
    set(N.jamBP.frequency, 1100 + jam * 700, 0.2);
    // jamming also dirties the whole mix: random dropouts and a narrower, flickering band
    if (jam > 0.2) {
      jamT -= dt;
      if (jamT <= 0) {
        jamT = (0.05 + Math.random() * 0.3) / (1 + jam * 3);
        jamDip = Math.random() < jam * 0.55 ? 0.35 + 0.4 * Math.random() : 1;
      }
    } else jamDip = 1;

    // battery critical repeat
    if ((pl.battery ?? 1) < 0.1 && state !== 'landed') {
      critTimer -= dt;
      if (critTimer <= 0) { critTimer = 1; play('batteryCritical'); }
    } else critTimer = 0.4;

    // recharge hum while sitting on a pad
    const charging = state === 'landed';
    const bat = clamp(pl.battery ?? 1, 0, 1);
    set(N.humGain.gain, charging ? (bat < 0.995 ? 0.05 : 0.012) * T.engine : 0, 0.3);
    set(N.humA.frequency, 140 + bat * 120, 0.4);
    set(N.humB.frequency, (140 + bat * 120) * 2.003, 0.4);
    set(N.humLFO.frequency, 3 + (1 - bat) * 3, 0.5);
    if (charging && bat >= 0.995 && !wasCharged) play('rechargeDone');
    wasCharged = charging && bat >= 0.995;

    // hunter lock tone: pulses faster the longer it stays on you. Pulses are scheduled ahead on the audio clock (frame-rate independent).
    for (const e of locks) if (e && e.alive === false) locks.delete(e);
    // attack run armed and about to land (eta 0..2.2 s): the tone goes solid, clearly unlike the beeps
    let solid = false;
    const el = game.enemies?.list || [];
    for (let i = 0; i < el.length; i++) { const e = el[i]; if (e && e.alive !== false && e.runArmed && e.attackEta >= 0 && e.attackEta <= 2.2) { solid = true; break; } }
    if (solid) {
      const nowT = ctx.currentTime;
      if (!lockSolid) { lockSolid = true; lockWas = false; N.lockGain.gain.cancelScheduledValues(nowT); N.lockGain.gain.setValueAtTime(0, nowT); N.lockOsc.frequency.cancelScheduledValues(nowT); N.lockOsc2.frequency.cancelScheduledValues(nowT); N.lockOsc.frequency.setValueAtTime(1000, nowT); N.lockOsc2.frequency.setValueAtTime(1006, nowT); N.lockGain.gain.linearRampToValueAtTime(0.24, nowT + 0.03); addAlarm(nowT, nowT + 0.6); }
      else addAlarm(nowT, nowT + 0.3);
      lockTime += dt; lockNext = nowT + 0.01;
    } else if (lockSolid) { lockSolid = false; lockWas = false; lockStop(); }
    if (solid) { /* steady tone held above */ } else if (locks.size) {
      lockTime += dt;
      const nowT = ctx.currentTime;
      if (!lockWas || lockNext < nowT - 0.05) { lockNext = nowT + 0.01; lockWas = true; N.lockGain.gain.cancelScheduledValues(nowT); N.lockGain.gain.setValueAtTime(0, nowT); }
      let guard = 0;
      while (lockNext < nowT + 0.12 && guard++ < 8) {
        const rate = 3 + Math.min(lockTime, 5) * 2.2, per = 1 / rate, tp = lockNext, hi = lockIdx % 2 === 0;
        N.lockOsc.frequency.setValueAtTime(hi ? 1480 : 1250, tp); N.lockOsc2.frequency.setValueAtTime(hi ? 2960 : 2500, tp);
        const gp = N.lockGain.gain;
        gp.setValueAtTime(0, tp); gp.linearRampToValueAtTime(0.2, tp + 0.006);
        gp.setValueAtTime(0.2, tp + per * 0.55); gp.linearRampToValueAtTime(0, tp + per * 0.55 + 0.006);
        lockNext += per; lockIdx++;
      }
    } else lockStop();

    // mission intensity bed
    const m = game.mission;
    const mActive = m && (m.state === 'active' || m.state === 'prelaunch');
    const inten = mActive ? clamp(m.intensity || 0, 0, 1) : 0;
    set(N.bedMix.gain, Math.pow(inten, 1.2) * 0.06 * T.bed, 0.9);
    set(N.bedPulseLFO.frequency, 0.9 + inten * 2.1, 0.5);
    // the root steps with the mission phase (or with intensity when there is no phase): A, F, G, E
    const step = m && m.phase && Number.isFinite(m.phase.index) ? m.phase.index : Math.floor(inten * 2.99);
    const root = BED_ROOTS[((step % 4) + 4) % 4];
    set(N.bedSub.frequency, root / 2, 0.4); set(N.bedSaw1.frequency, root, 0.4); set(N.bedSaw2.frequency, root, 0.4); set(N.bedFifth.frequency, root * 1.5, 0.4);
    set(N.bedLP.frequency, BED_CUT[Math.min(3, Math.floor(inten * 3.99))], 0.5);
    set(N.bedFifthG.gain, inten * inten * 0.5, 0.6);

    // ducking: radio and big explosions pull the layers down, the radio also eases the one-shots
    const now = ctx.currentTime;
    const radioOn = now < radioUntil, bigOn = bigActive(now);
    const alarmOn = alarmActive(now) || locks.size > 0;   // beds step back for every alarm so it is never masked
    const duck = Math.min(radioOn ? 0.55 : 1, bigOn ? 0.5 : 1, alarmOn ? 0.6 : 1, stingActive(now) ? 0.45 : 1);
    set(N.layerDuck.gain, duck, duck < 1 ? 0.03 : 0.35);
    set(N.sfxDuck.gain, radioOn ? 0.7 : 1, radioOn ? 0.03 : 0.3);
    return jamDip;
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
        // insertion into the nearest list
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
      for (const v of voices) if (!v.enemy) { v.enemy = near[i]; cache.delete(v.a.frequency); cache.delete(v.fmD.gain); break; }
    }
    nearest = 1e9;
    for (const v of voices) {
      const e = v.enemy;
      if (!e) { set(v.g.gain, 0, 0.06); continue; }
      // the tether survivor switches to its own recipe; its whine climbs from the moment it went frantic
      const frantic = e.type === 'tether' && !!e.frantic;
      const key = frantic ? 'tetherFrantic' : e.type;
      const R = VOICE[key] ? { ...V_DEFAULT, ...VOICE[key] } : V_DEFAULT;
      if (v.type !== key) {
        v.type = key; v.a.type = R.a; v.b.type = R.b;
        cache.delete(v.fmD.gain); cache.delete(v.amD.gain); cache.delete(v.amG.gain); cache.delete(v.lfo.frequency); cache.delete(v.lfo2.frequency);
      }
      const sp = spatial(e.pos);
      // doppler from radial relative velocity (exaggerated speed of sound so it is audible)
      let ratio = 1, evs = 0, approach = 0;
      if (e.vel && sp.dist > 0.5) {
        const pv = pl.vel;
        _v.copy(e.pos).sub(_lp).multiplyScalar(1 / sp.dist);
        const vr = (e.vel.x - (pv ? pv.x : 0)) * _v.x + (e.vel.y - (pv ? pv.y : 0)) * _v.y + (e.vel.z - (pv ? pv.z : 0)) * _v.z;
        ratio = Number.isFinite(vr) ? clamp(R.dop / Math.max(R.dop + vr, 1), R.dmin, R.dmax) : 1; approach = Number.isFinite(vr) ? clamp(-vr / 60, 0, 1) : 0;
        evs = Math.hypot(e.vel.x, e.vel.y, e.vel.z) || 0;
      }
      let rise = 1, bRatio = R.ratio;
      if (frantic) {
        let t0 = franticAt.get(e);
        if (t0 === undefined) { t0 = ctx.currentTime; franticAt.set(e, t0); }
        rise = 1 + 0.6 * clamp((ctx.currentTime - t0) / FRANTIC_RISE, 0, 1);
      } else if (e.type === 'tether') {
        // beat 1.5 Hz with the pair close, about 14 Hz at the break span (and past it while the link is down)
        const ld = Number.isFinite(e.linkDist) ? e.linkDist : 16;
        bRatio = 1 + (1.5 + 9 * clamp(ld / TETHER_BREAK, 0, 1.4)) / R.f;
      }
      const f = R.f * ratio * rise * (e.type === 'hunter' ? 1 + clamp(evs / 120, 0, 0.4) : 1) * (1 + R.rise * approach);
      set(v.a.frequency, f, 0.08); set(v.b.frequency, f * bRatio, 0.08);
      set(v.nG.gain, R.nz, 0.15); set(v.chopN.gain, R.nz > 0 ? R.chop[2] : 0, 0.15);
      set(v.chopR.gain, R.chop[1], 0.15); set(v.chop.frequency, R.chop[0], 0.2);
      if (R.nz > 0) { set(v.nBP.frequency, Math.min(f * R.nbp, 8000), 0.08); set(v.nBP.Q, R.nq, 0.2); }
      set(v.bp.frequency, Math.min(f * R.bp, 6000), 0.1); set(v.bp.Q, R.q, 0.2);
      set(v.lp.frequency, clamp(R.lp / (1 + sp.dist / 40), 500, R.lp), 0.1);
      set(v.lfo.frequency, R.fm[0], 0.2); set(v.lfo2.frequency, R.am[0], 0.2); set(v.mb.gain, R.bl, 0.2); set(v.c.frequency, R.rattle, 0.1); set(v.mc.gain, R.rl, 0.2);
      set(v.fmD.gain, f * R.fm[1], 0.2);
      set(v.amD.gain, R.am[1] * 0.5, 0.2); set(v.amG.gain, 1 - R.am[1] * 0.5, 0.2);
      if (v.pan) set(v.pan.pan, sp.pan, 0.06);
      const floor = (e.type === 'hunter' || e.type === 'kamikaze' || e.type === 'heavy' || e.type === 'runner' || e.type === 'screamer' || frantic) && sp.dist < 60 ? 1.5 : 1;
      const linkDown = e.type === 'tether' && !frantic && e.linked === false ? 0.6 : 1;   // the hum thins out while the link is down
      if (sp.dist < nearest) { nearest = sp.dist; nearestBand = Math.min(f * R.bp, 6000); }
      set(v.g.gain, 0.5 * R.lvl * floor * linkDown * Math.pow(1 / (1 + sp.dist / 35), 1.2), 0.08);
    }
  }

  function postPresence() { set(N.engDip.frequency, clamp(nearestBand, 400, 3500), 0.1); set(N.engDip.gain, nearest < 60 ? -5 : 0, 0.3); }

  function update(dt) {
    if (!built) return;
    try {
      applyMaster();
      const st = game.state, paused = st === 'paused', inPlay = st === 'playing';
      const after = st === 'debrief' || st === 'gameover';          // the result stings and last radio line may finish
      const gate = inPlay || after;
      // Leaving a run for the menus: one-shots already scheduled (klaxons, bombs, radio) must not play on over the menu.
      if (!gate && !paused && lastGateState !== st) { let end = 0; for (const e of live) if (e > end) end = e; sfxKillUntil = Math.min(end, ctx.currentTime + 8); }
      lastGateState = st;
      const sfxOff = paused || (!gate && ctx.currentTime < sfxKillUntil);
      // A pause silences every bus (resuming lets a long sound carry on); the menus keep only the click bus.
      set(N.sfx.gain, sfxOff ? 0 : T.sfx, 0.03); set(N.alarm.gain, gate ? T.alarms : 0, 0.03); set(N.static.gain, gate ? T.static : 0, 0.03);
      set(N.radio.gain, gate ? T.radio : 0, 0.03); set(N.thunderG.gain, inPlay ? 1 : 0, 0.03);
      if (!offline && ctx.state !== 'running') return;
      if (game.state !== 'playing') { if (paused) { muteLayers(); wasPaused = true; } else if (layersOn) silenceLayers(); return; }
      if (wasPaused) { wasPaused = false; fastUntil = ctx.currentTime + 0.4; }   // snap back quickly after a pause
      layersOn = true;
      const hit = game.time && game.time.scale < 0.98;
      const pl = game.player;
      const dip = updatePlayerLayers(dt || 0.016, pl);
      set(N.duckG.gain, (hit ? 0.45 : 1) * (dip || 1), hit || dip < 1 ? 0.01 : 0.12);
      set(N.duckF.frequency, hit ? 800 : (game.systems && game.systems.signal && game.systems.signal.jammed > 0.3 ? 9000 - game.systems.signal.jammed * 5000 : 20000), hit ? 0.01 : 0.1);
      updatePresence(pl); postPresence();
      const w = game.systems && game.systems.waves;
      if (w && w.state === 'countdown' && typeof w.countdown === 'number') tickFor(w.countdown);
    } catch (e) { if (options.onError) options.onError(e); /* audio must never break the frame */ }
  }

  // ---------- public ----------

  function unlock() {
    try {
      if (!ctx) {
        if (options.context) ctx = options.context;
        else {
          const AC = typeof globalThis !== 'undefined' && (globalThis.AudioContext || globalThis.webkitAudioContext);
          if (!AC) return false;
          ctx = new AC({ latencyHint: 'interactive' });
        }
        build();
        wire();
      }
      if (!offline && ctx.state === 'suspended') { const r = ctx.resume(); if (r && r.catch) r.catch(() => {}); }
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
    /** Radio line as if from mission:comms (audition page) */
    radio(p) { playRadio(p || {}); },
    dispose() { unsub.forEach(f => f && f()); unsub.length = 0; try { ctx && !offline && ctx.close(); } catch (e) { /* ignore */ } built = false; },
    stats() { return { spool, shots: live.length, locks: locks.size, splitPitch: splitP, splitRoll: splitR, hunt, played }; },
    get muted() { return muted; },
    get volume() { return userVol; },
    get ctx() { return ctx; },
  };
  return api;
}
