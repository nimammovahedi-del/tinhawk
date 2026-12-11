// One-shot synthesis for Tinhawk. Every sound is a function (ctx, dest, t, opts) -> duration
// in seconds. They only touch the context passed in, so they run on a live AudioContext and on an
// OfflineAudioContext (dev/audio.html renders each one to check level and NaN). No audio files.

//
// CUE FAMILIES (each one has its own register, waveform and rhythm, so no two warnings sound alike):
//   cue              register     waveform / timbre            rhythm
//   lockOn           2 kHz        pure sine pips               3 quick pips (0.09 s apart)
//   batteryLow       440 Hz       square, low-passed           2 slow beeps (0.5 s apart)
//   batteryCritical  330 Hz       square, low-passed           fast triple, repeated twice (0.1 s apart)
//   underAttack      520-740 Hz   sawtooth two-tone klaxon     alternating tones, one 0.8 s block
//   klaxon           600 Hz       square+saw pair              3 long pulses (0.46 s apart)
//   signalWeak       3 kHz hiss   filtered noise               one slow swell (peak at 0.45 s)
//   signalLost       4 kHz->400   noise, falling sweep         hard start, fades, then a dropout click
//   signalRestored   1->3.5 kHz   noise, rising sweep         swell, then one sine pip at 2.4 kHz
//   objectiveDone    1.5-2.6 kHz  bright bell (3 sines)        3 rising notes (G6 C7 E7), long ring
//   gateChime        2-3.5 kHz    triangle pips                2 short pips a major third apart
//   missionPhase     200-260 Hz   low brass (saw, LP 1.2 kHz)  2 notes, step up
//   scramble         330-494 Hz   sawtooth, LP 1.1 kHz         2 x (rising pair)
//   comms*           0.5-1.3 kHz  voice-band chirps by kind    squelch plus a 3 to 10 chirp train
//   enemyEscaped     1.2 kHz->250 pitched doppler whoosh       swell then long fade
// enemy cues (positioned, sfx bus) for content round 2:
//   chaffFwump       0.2-8 kHz    noise puff + foil ticks + hiss  soft puff, scattered crinkles, 4 static chops (0.45 s)
//   tetherSnap       0.3-3 kHz    HP crack + falling square zap   one instant snap (cut: + 9-tick crackle tail, 100 Hz buzz)
//   tetherCharge     420->2.3 kHz two detuned triangles (beating) one continuous rising whine for `seconds`, click at the end
//   linkTink         2.9-12 kHz   glassy inharmonic sines + thud  tink, thud 0.035 s later (ramDeflect is 560 Hz metal)
//   runnerSpoolDown  1.1k->300 Hz saw + falling noise whoosh      one 0.75 s fall
//   runnerAttack     160->1 kHz   saw + rising noise rush         one 0.3 s rise, hard stop

const MIN = 0.0001;

// ---------- helpers ----------

const noiseCache = new WeakMap();
/**
 * Noise buffer, cached per context, kind and length. kind: 'white' | 'brown'. secs defaults to 2 (one-shot bursts);
 * the continuous layers ask for 7 to 12 s so the loop is not audible. Brown noise is made seamless by removing the
 * end-to-start drift, so the loop point has no step.
 */
export function noiseBuffer(ctx, kind = 'white', secs = 2) {
  let c = noiseCache.get(ctx);
  if (!c) { c = {}; noiseCache.set(ctx, c); }
  const key = kind + secs;
  if (c[key]) return c[key];
  const len = Math.floor(ctx.sampleRate * secs);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let s = (kind === 'brown' ? 777 : 12345) + Math.floor(secs * 1000), last = 0;
  for (let i = 0; i < len; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const w = s / 2147483648 - 1;
    if (kind === 'brown') { last = (last + 0.02 * w) / 1.02; d[i] = last * 6; } else d[i] = w;
  }
  if (kind === 'brown') {
    const drift = d[len - 1] - d[0];
    let mean = 0;
    for (let i = 0; i < len; i++) { d[i] -= drift * i / len; mean += d[i]; }
    mean /= len;
    for (let i = 0; i < len; i++) d[i] -= mean;
  }
  c[key] = buf;
  return buf;
}

export function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

let noiseOffset = 0;
export function noiseSource(ctx, kind = 'white', loop = true, secs = 2) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx, kind, secs);
  src.loop = loop;
  noiseOffset = (noiseOffset + 0.37) % Math.max(0.5, secs - 0.5);
  return { src, offset: noiseOffset };
}

function env(g, t, a, peak, hold, d) {
  const p = g.gain;
  const pk = Math.max(peak, MIN * 2);
  p.setValueAtTime(MIN, t);
  p.exponentialRampToValueAtTime(pk, t + a);
  if (hold > 0) p.setValueAtTime(pk, t + a + hold);
  p.exponentialRampToValueAtTime(MIN, t + a + hold + d);
  return t + a + hold + d;
}

function makeFilter(ctx, f, t, dur) {
  const b = ctx.createBiquadFilter();
  b.type = f.type || 'lowpass';
  b.Q.value = f.q ?? 1;
  b.frequency.setValueAtTime(f.f0, t);
  if (f.f1 && f.f1 !== f.f0) b.frequency.exponentialRampToValueAtTime(f.f1, t + (f.dur || dur));
  return b;
}

/** Enveloped oscillator with optional pitch sweep and filter. Returns end time. */
export function voice(ctx, dest, t, o) {
  const { type = 'sine', f0 = 440, a = 0.003, hold = 0, d = 0.2, peak = 0.3, detune = 0, filter } = o;
  const f1 = o.f1 ?? f0, dur = o.dur ?? (a + hold + d);
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(f1, t + dur);
  if (detune) osc.detune.value = detune;
  const g = ctx.createGain();
  const end = env(g, t, a, peak, hold, d);
  if (filter) { const b = makeFilter(ctx, filter, t, dur); osc.connect(b); b.connect(g); } else osc.connect(g);
  g.connect(dest);
  osc.start(t);
  osc.stop(end + 0.02);
  return end;
}

/** Enveloped filtered noise. Returns end time. */
export function noiseBurst(ctx, dest, t, o) {
  const { kind = 'white', a = 0.003, hold = 0, d = 0.2, peak = 0.3, filter } = o;
  const { src, offset } = noiseSource(ctx, kind, true);
  const g = ctx.createGain();
  const end = env(g, t, a, peak, hold, d);
  if (filter) { const b = makeFilter(ctx, filter, t, o.dur ?? (a + hold + d)); src.connect(b); b.connect(g); } else src.connect(g);
  g.connect(dest);
  src.start(t, offset);
  src.stop(end + 0.02);
  return end;
}

/** Spatial input chain (low-pass -> pan -> gain -> dest). Returns the node to feed. */
export function makeSpatialChain(ctx, dest, { gain = 1, pan = 0, cutoff = 18000 } = {}) {
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = Math.min(Math.max(cutoff, 200), ctx.sampleRate * 0.45);
  lp.Q.value = 0.5;
  const g = ctx.createGain();
  g.gain.value = gain;
  lp.connect(g);
  if (ctx.createStereoPanner) {
    const p = ctx.createStereoPanner();
    p.pan.value = Math.min(Math.max(pan, -1), 1);
    g.connect(p); p.connect(dest);
  } else g.connect(dest);
  return lp;
}

// ---------- combat ----------

export function ram(ctx, dest, t, { killed = false, boosted = false } = {}) {
  const s = (killed ? 1 : 0.7) * (boosted ? 1.2 : 1);
  let end = 0;
  end = Math.max(end, voice(ctx, dest, t, { f0: 170, f1: 70, dur: 0.12, a: 0.002, d: 0.15, peak: 0.5 * s }));
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.002, d: 0.2, peak: 0.4 * s, filter: { type: 'bandpass', f0: 2200, f1: 350, q: 1.1, dur: 0.2 } }));
  end = Math.max(end, noiseBurst(ctx, dest, t + 0.02, { kind: 'brown', a: 0.004, d: 0.3, peak: 0.35 * s, filter: { type: 'lowpass', f0: 1200, f1: 150, q: 0.7, dur: 0.3 } }));
  const ring = killed ? 0.07 : 0.045;
  [1240, 1873, 2641].forEach((f, i) => {
    end = Math.max(end, voice(ctx, dest, t + 0.005, { type: 'sine', f0: f * (boosted ? 1.12 : 1), a: 0.002, d: 0.35 + i * 0.12, peak: ring * s }));
  });
  if (killed) end = Math.max(end, voice(ctx, dest, t + 0.07, { f0: 80, f1: 52, dur: 0.15, d: 0.2, peak: 0.28 * s }));
  return end - t;
}

export function bump(ctx, dest, t) {
  let end = voice(ctx, dest, t, { f0: 95, f1: 42, dur: 0.18, a: 0.003, d: 0.22, peak: 0.6 });
  end = Math.max(end, noiseBurst(ctx, dest, t, { kind: 'brown', a: 0.003, d: 0.14, peak: 0.3, filter: { type: 'lowpass', f0: 500, f1: 150, dur: 0.14 } }));
  return end - t;
}

export function explosion(ctx, dest, t, { size = 1, heavy = false } = {}) {
  const r = rng(Math.floor(size * 1000) + (heavy ? 7 : 3));
  let end = 0;
  end = Math.max(end, voice(ctx, dest, t, { f0: 80, f1: 52, dur: 0.15, a: 0.004, d: 0.12 + 0.05 * size, peak: 0.34 }));
  if (heavy) end = Math.max(end, voice(ctx, dest, t + 0.03, { f0: 70, f1: 48, dur: 0.2, a: 0.01, d: 0.3, peak: 0.3 }));
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.004, d: 1.0 * size, peak: 0.5, filter: { type: 'lowpass', f0: 3000, f1: 350, q: 0.7, dur: 1.0 * size } }));
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.002, d: 0.35 * size, peak: 0.2, filter: { type: 'highpass', f0: 2500, q: 0.5 } }));
  const pops = Math.round(5 * size);
  for (let i = 0; i < pops; i++) {
    end = Math.max(end, noiseBurst(ctx, dest, t + 0.08 + r() * 0.6 * size, { a: 0.002, d: 0.04 + r() * 0.04, peak: 0.1 + r() * 0.08, filter: { type: 'bandpass', f0: 1200 + r() * 3000, q: 1.5 } }));
  }
  return end - t;
}

export function bombExplode(ctx, dest, t) { return explosion(ctx, dest, t, { size: 1.6, heavy: true }); }

export function bombDrop(ctx, dest, t) {
  let end = voice(ctx, dest, t, { f0: 2300, f1: 650, dur: 1.15, a: 0.06, hold: 0.9, d: 0.2, peak: 0.16 });
  end = Math.max(end, voice(ctx, dest, t, { f0: 2310, f1: 655, dur: 1.15, a: 0.06, hold: 0.9, d: 0.2, peak: 0.08, detune: 9 }));
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.08, hold: 0.9, d: 0.2, peak: 0.07, filter: { type: 'bandpass', f0: 3200, f1: 1100, q: 6, dur: 1.15 } }));
  return end - t;
}

export function diveWail(ctx, dest, t) {
  const dur = 1.6;
  const osc = ctx.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(240, t);
  osc.frequency.exponentialRampToValueAtTime(900, t + dur);
  const lfo = ctx.createOscillator(); lfo.frequency.value = 6.5;
  const lfoG = ctx.createGain(); lfoG.gain.value = 22;
  lfo.connect(lfoG); lfoG.connect(osc.frequency);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 3;
  lp.frequency.setValueAtTime(900, t); lp.frequency.exponentialRampToValueAtTime(2800, t + dur);
  const g = ctx.createGain();
  const end = env(g, t, 0.12, 0.2, 1.2, 0.25);
  osc.connect(lp); lp.connect(g); g.connect(dest);
  osc.start(t); lfo.start(t); osc.stop(end + 0.02); lfo.stop(end + 0.02);
  return end - t;
}

export function split(ctx, dest, t) {
  let end = 0;
  for (let i = 0; i < 4; i++) {
    const tt = t + i * 0.05;
    end = Math.max(end, voice(ctx, dest, tt, { f0: 520 + i * 130, f1: 140, dur: 0.09, a: 0.002, d: 0.1, peak: 0.28 }));
    end = Math.max(end, noiseBurst(ctx, dest, tt, { a: 0.002, d: 0.05, peak: 0.16, filter: { type: 'bandpass', f0: 1800 + i * 400, q: 1.2 } }));
  }
  return end - t;
}

// ---------- sites ----------

export function targetDamaged(ctx, dest, t) {
  let end = voice(ctx, dest, t, { f0: 115, f1: 48, dur: 0.25, a: 0.003, d: 0.3, peak: 0.45 });
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.004, d: 0.28, peak: 0.28, filter: { type: 'bandpass', f0: 900, f1: 280, q: 0.9, dur: 0.28 } }));
  end = Math.max(end, voice(ctx, dest, t + 0.01, { f0: 780, a: 0.003, d: 0.6, peak: 0.05 }));
  return end - t;
}

export function targetDestroyed(ctx, dest, t) {
  const r = rng(99);
  let end = noiseBurst(ctx, dest, t, { kind: 'brown', a: 0.05, d: 2.1, peak: 0.55, filter: { type: 'lowpass', f0: 700, f1: 110, q: 0.8, dur: 2.2 } });
  end = Math.max(end, voice(ctx, dest, t, { f0: 70, f1: 26, dur: 2, a: 0.04, d: 2, peak: 0.5 }));
  for (let i = 0; i < 9; i++) {
    end = Math.max(end, noiseBurst(ctx, dest, t + 0.3 + r() * 1.6, { a: 0.003, d: 0.06 + r() * 0.1, peak: 0.1 + r() * 0.08, filter: { type: 'bandpass', f0: 300 + r() * 1500, q: 1 } }));
  }
  return end - t;
}

export function klaxon(ctx, dest, t) {
  let end = 0;
  for (let i = 0; i < 3; i++) {
    const tt = t + i * 0.46;
    [600, 603].forEach((f, k) => {
      end = Math.max(end, voice(ctx, dest, tt, { type: k ? 'sawtooth' : 'square', f0: f, f1: 520, dur: 0.32, a: 0.01, hold: 0.26, d: 0.05, peak: 0.12, filter: { type: 'lowpass', f0: 2200, q: 1 } }));
    });
  }
  return end - t;
}

export function underAttack(ctx, dest, t) {
  // two-tone klaxon: alternating 740 / 520 Hz saws, one continuous block
  let end = 0;
  [880, 620, 880, 620, 880, 620].forEach((f, i) => { end = Math.max(end, voice(ctx, dest, t + i * 0.2, { type: 'square', f0: f, a: 0.01, hold: 0.17, d: 0.02, peak: 0.2, filter: { type: 'lowpass', f0: 2600, q: 0.8 } })); });
  return end - t;
}

// ---------- player ----------

export function playerDamaged(ctx, dest, t) {
  const r = rng(5);
  let end = voice(ctx, dest, t, { f0: 190, f1: 80, dur: 0.15, a: 0.003, d: 0.15, peak: 0.25 });
  for (let i = 0; i < 8; i++) {
    end = Math.max(end, noiseBurst(ctx, dest, t + r() * 0.35, { a: 0.001, d: 0.02 + r() * 0.03, peak: 0.12 + r() * 0.16, filter: { type: 'highpass', f0: 1200 + r() * 2000, q: 0.7 } }));
  }
  return end - t;
}

export function playerDestroyed(ctx, dest, t) {
  // static burst, then a hard cut to silence
  const { src, offset } = noiseSource(ctx, 'white', true);
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 3200; bp.Q.value = 0.4;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.5, t);
  g.gain.setValueAtTime(0.5, t + 0.38);
  g.gain.linearRampToValueAtTime(0, t + 0.4);
  src.connect(bp); bp.connect(g); g.connect(dest);
  src.start(t, offset); src.stop(t + 0.45);
  voice(ctx, dest, t, { f0: 900, f1: 60, dur: 0.38, a: 0.005, hold: 0.0, d: 0.05, peak: 0.18 });
  return 0.5;
}

export function launch(ctx, dest, t) {
  let end = voice(ctx, dest, t, { type: 'sawtooth', f0: 60, f1: 520, dur: 1.2, a: 0.2, hold: 0.9, d: 0.6, peak: 0.22, filter: { type: 'lowpass', f0: 500, f1: 3500, q: 1.5, dur: 1.2 } });
  end = Math.max(end, voice(ctx, dest, t, { type: 'square', f0: 30, f1: 260, dur: 1.2, a: 0.2, hold: 0.9, d: 0.6, peak: 0.1, filter: { type: 'lowpass', f0: 400, q: 1 } }));
  end = Math.max(end, noiseBurst(ctx, dest, t + 0.8, { a: 0.5, d: 0.7, peak: 0.3, filter: { type: 'bandpass', f0: 300, f1: 3500, q: 0.8, dur: 1.2 } }));
  end = Math.max(end, voice(ctx, dest, t + 1.0, { f0: 110, f1: 38, dur: 0.3, a: 0.003, d: 0.35, peak: 0.45 }));
  return end - t;
}

export function select(ctx, dest, t) {
  let end = voice(ctx, dest, t, { f0: 660, a: 0.006, d: 0.25, peak: 0.16 });
  end = Math.max(end, voice(ctx, dest, t + 0.02, { f0: 990, a: 0.006, d: 0.2, peak: 0.08 }));
  return end - t;
}

export function boostEngage(ctx, dest, t) {
  let end = noiseBurst(ctx, dest, t, { a: 0.07, d: 0.55, peak: 0.35, filter: { type: 'bandpass', f0: 400, f1: 2600, q: 0.9, dur: 0.5 } });
  end = Math.max(end, voice(ctx, dest, t, { type: 'sawtooth', f0: 70, f1: 220, dur: 0.4, a: 0.05, d: 0.4, peak: 0.18, filter: { type: 'lowpass', f0: 600, q: 1 } }));
  return end - t;
}

// ---------- signal / battery ----------

export function signalWeak(ctx, dest, t) {
  // one long, slow filtered-hiss swell (about 1.5 s)
  return noiseBurst(ctx, dest, t, { a: 0.9, hold: 0.05, d: 0.55, peak: 0.16, filter: { type: 'bandpass', f0: 3000, q: 1 } }) - t;
}

export function signalLost(ctx, dest, t) {
  // falling noise sweep that stutters out in three shrinking bursts, then a dropout click
  let end = 0;
  [[0.2, 0.2, 4000, 1800], [0.55, 0.1, 1400, 800], [0.8, 0.05, 700, 400]].forEach(([dl, len, fa, fb]) => {
    end = Math.max(end, noiseBurst(ctx, dest, t + dl, { a: 0.004, hold: len, d: 0.03, peak: 0.3, filter: { type: 'bandpass', f0: fa, f1: fb, q: 1.2, dur: len + 0.03 } }));
  });
  end = Math.max(end, voice(ctx, dest, t + 0.2, { type: 'sine', f0: 1400, f1: 300, dur: 0.22, a: 0.004, hold: 0.2, d: 0.03, peak: 0.45 }));
  end = Math.max(end, noiseBurst(ctx, dest, t + 1.0, { a: 0.001, d: 0.012, peak: 0.35, filter: { type: 'highpass', f0: 1500 } }));
  return end - t;
}

/** Battery family: low and slow. Low = a soft falling two-tone, critical = slow 2 Hz pulses of a low square. */
export function batteryLow(ctx, dest, t) {
  let end = 0;
  for (let i = 0; i < 2; i++) end = Math.max(end, voice(ctx, dest, t + i * 0.7, { type: 'square', f0: 440, a: 0.01, hold: 0.22, d: 0.06, peak: 0.16, filter: { type: 'lowpass', f0: 1000, q: 0.8 } }));
  return end - t;
}

export function batteryCritical(ctx, dest, t) {
  // fast triples of a low square, twice
  let end = 0;
  for (let k = 0; k < 2; k++) for (let i = 0; i < 3; i++) end = Math.max(end, voice(ctx, dest, t + k * 0.55 + i * 0.1, { type: 'square', f0: 330, a: 0.004, hold: 0.04, d: 0.015, peak: 0.28, filter: { type: 'lowpass', f0: 1100, q: 0.8 } }));
  return end - t;
}

// ---------- waves / score / UI ----------

export function tick(ctx, dest, t) { return voice(ctx, dest, t, { f0: 1000, a: 0.003, hold: 0.02, d: 0.05, peak: 0.22 }) - t; }

export function waveStart(ctx, dest, t, { boss = false } = {}) {
  let end = 0;
  if (boss) {
    [55, 58, 82.4].forEach((f, i) => {
      end = Math.max(end, voice(ctx, dest, t, { type: 'sawtooth', f0: f, f1: f * 0.94, dur: 2, a: 0.15, hold: 0.8, d: 1.2, peak: 0.16 - i * 0.02, filter: { type: 'lowpass', f0: 500, f1: 220, q: 1.2, dur: 2 } }));
    });
    end = Math.max(end, voice(ctx, dest, t + 0.05, { f0: 70, f1: 30, dur: 0.6, a: 0.01, d: 1.4, peak: 0.4 }));
    end = Math.max(end, voice(ctx, dest, t + 0.9, { f0: 70, f1: 30, dur: 0.6, a: 0.01, d: 1.2, peak: 0.3 }));
  } else {
    [220, 330, 440].forEach((f, i) => {
      end = Math.max(end, voice(ctx, dest, t + i * 0.05, { type: 'sawtooth', f0: f, a: 0.01, hold: 0.15, d: 0.5, peak: 0.1, detune: i * 4, filter: { type: 'lowpass', f0: 1200, f1: 3000, q: 1, dur: 0.3 } }));
    });
    end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.1, d: 0.4, peak: 0.1, filter: { type: 'bandpass', f0: 500, f1: 3000, q: 0.8, dur: 0.4 } }));
  }
  return end - t;
}

export function waveClear(ctx, dest, t) {
  let end = 0;
  [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
    end = Math.max(end, voice(ctx, dest, t + i * 0.09, { f0: f, a: 0.004, d: 0.6, peak: 0.16 }));
    end = Math.max(end, voice(ctx, dest, t + i * 0.09, { type: 'triangle', f0: f * 2, a: 0.004, d: 0.4, peak: 0.05 }));
  });
  return end - t;
}

export function scoreAdd(ctx, dest, t, { combo = 1 } = {}) {
  const semis = Math.min(Math.max((combo - 1) * 2, 0), 16);
  const f = 520 * Math.pow(2, semis / 12);
  let end = voice(ctx, dest, t, { type: 'triangle', f0: f, f1: f * 1.5, dur: 0.07, a: 0.003, d: 0.1, peak: 0.2 });
  end = Math.max(end, voice(ctx, dest, t, { f0: f * 2, a: 0.003, d: 0.08, peak: 0.05 }));
  return end - t;
}

export function gameOver(ctx, dest, t) {
  let end = 0;
  [440, 370, 294, 220].forEach((f, i) => {
    end = Math.max(end, voice(ctx, dest, t + i * 0.38, { type: 'sawtooth', f0: f, f1: f * 0.97, dur: 0.4, a: 0.01, hold: 0.25, d: 0.15, peak: 0.16, filter: { type: 'lowpass', f0: 1400, q: 1 } }));
  });
  end = Math.max(end, voice(ctx, dest, t + 1.5, { f0: 110, f1: 45, dur: 1.2, a: 0.02, d: 1.3, peak: 0.4 }));
  return end - t;
}

export function uiStart(ctx, dest, t) {
  let end = voice(ctx, dest, t, { f0: 440, f1: 880, dur: 0.12, a: 0.004, d: 0.18, peak: 0.2 });
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.001, d: 0.02, peak: 0.1, filter: { type: 'highpass', f0: 3000 } }));
  return end - t;
}

export function uiClick(ctx, dest, t) {
  let end = voice(ctx, dest, t, { f0: 1300, f1: 900, dur: 0.03, a: 0.002, d: 0.05, peak: 0.18 });
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.001, d: 0.015, peak: 0.06, filter: { type: 'highpass', f0: 4000 } }));
  return end - t;
}

// ---------- campaign: ground, flight events ----------

const cl = (v, a, b) => (v < a ? a : v > b ? b : v);

/** Arming: four short rising beeps (generic ESC-style start-up, not a melody). */
export function armBeeps(ctx, dest, t) {
  let end = 0;
  [660, 740, 830, 990, 1100, 1320].forEach((f, i) => {
    const tt = t + i * 0.16;
    end = Math.max(end, voice(ctx, dest, tt, { type: 'triangle', f0: f, a: 0.006, hold: 0.06, d: 0.05, peak: 0.16 }));
    end = Math.max(end, voice(ctx, dest, tt, { type: 'sine', f0: f * 2, a: 0.006, hold: 0.04, d: 0.04, peak: 0.04 }));
  });
  end = Math.max(end, noiseBurst(ctx, dest, t + 0.98, { a: 0.002, d: 0.03, peak: 0.05, filter: { type: 'bandpass', f0: 2500, q: 1 } }));
  return end - t;
}

/** Lift-off: rotor surge, a puff of downwash, a soft latch click. */
export function takeoff(ctx, dest, t) {
  let end = noiseBurst(ctx, dest, t, { a: 0.14, d: 0.9, peak: 0.16, filter: { type: 'bandpass', f0: 350, f1: 1400, q: 0.7, dur: 0.9 } });
  end = Math.max(end, noiseBurst(ctx, dest, t, { kind: 'brown', a: 0.1, d: 1.0, peak: 0.3, filter: { type: 'lowpass', f0: 520, f1: 190, q: 0.7, dur: 1 } }));
  end = Math.max(end, voice(ctx, dest, t + 0.02, { f0: 95, f1: 55, dur: 0.4, a: 0.02, d: 0.4, peak: 0.2 }));
  end = Math.max(end, noiseBurst(ctx, dest, t + 0.02, { a: 0.001, d: 0.02, peak: 0.1, filter: { type: 'bandpass', f0: 1800, q: 1.5 } }));
  return end - t;
}

/** Touch-down. speed m/s, quality 0..1: gentle = soft taps and a small chime, hard = thump and crunch. */
export function landed(ctx, dest, t, { speed = 2, quality = 0.6 } = {}) {
  const s = cl(speed / 6, 0.15, 1.6), hard = 1 - cl(quality, 0, 1);
  let end = voice(ctx, dest, t, { f0: 130, f1: 46, dur: 0.14, a: 0.002, d: 0.22, peak: Math.min(0.42, 0.1 + 0.2 * s + 0.15 * hard) });
  end = Math.max(end, noiseBurst(ctx, dest, t, { kind: 'brown', a: 0.003, d: 0.25 + 0.4 * s, peak: 0.1 + 0.14 * s, filter: { type: 'lowpass', f0: 650, f1: 200, q: 0.7, dur: 0.4 } }));
  for (let i = 0; i < 2; i++) end = Math.max(end, noiseBurst(ctx, dest, t + 0.03 + i * 0.08, { a: 0.001, d: 0.025, peak: 0.07 + 0.1 * s, filter: { type: 'bandpass', f0: 1500 + i * 400, q: 1.6 } }));
  if (quality > 0.75) {
    end = Math.max(end, voice(ctx, dest, t + 0.22, { f0: 1175, a: 0.004, d: 0.7, peak: 0.06 }));
    end = Math.max(end, voice(ctx, dest, t + 0.32, { f0: 1568, a: 0.004, d: 0.8, peak: 0.05 }));
  }
  if (hard > 0.6) {
    end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.002, d: 0.22, peak: 0.18, filter: { type: 'highpass', f0: 900, q: 0.6 } }));
    for (let i = 0; i < 4; i++) end = Math.max(end, noiseBurst(ctx, dest, t + 0.1 + i * 0.07, { a: 0.001, d: 0.03, peak: 0.12, filter: { type: 'bandpass', f0: 700 + i * 350, q: 2 } }));
  }
  return end - t;
}

// ---------- missions ----------

export function missionStart(ctx, dest, t) {
  let end = 0;
  [110, 165, 220].forEach((f, i) => {
    end = Math.max(end, voice(ctx, dest, t, { type: 'sawtooth', f0: f, f1: f * 1.25, dur: 1.3, a: 0.3, hold: 0.5, d: 0.9, peak: 0.07 - i * 0.01, detune: i * 5, filter: { type: 'lowpass', f0: 300, f1: 1500, q: 0.8, dur: 1.3 } }));
  });
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.7, d: 0.5, peak: 0.09, filter: { type: 'bandpass', f0: 200, f1: 3000, q: 0.8, dur: 1.2 } }));
  end = Math.max(end, voice(ctx, dest, t + 1.05, { type: 'triangle', f0: 880, a: 0.004, d: 0.5, peak: 0.12 }));
  end = Math.max(end, voice(ctx, dest, t + 1.2, { type: 'triangle', f0: 1320, a: 0.004, d: 0.7, peak: 0.1 }));
  return end - t;
}

export function missionPhase(ctx, dest, t) {
  // low brass two-note (no bell): a step up, dark and short
  let end = voice(ctx, dest, t, { type: 'sawtooth', f0: 196, a: 0.03, hold: 0.15, d: 0.1, peak: 0.15, filter: { type: 'lowpass', f0: 1200, q: 0.8 } });
  end = Math.max(end, voice(ctx, dest, t + 0.45, { type: 'sawtooth', f0: 262, a: 0.03, hold: 0.3, d: 0.25, peak: 0.15, filter: { type: 'lowpass', f0: 1200, q: 0.8 } }));
  end = Math.max(end, voice(ctx, dest, t, { f0: 98, f1: 70, dur: 0.4, a: 0.01, d: 0.5, peak: 0.16 }));
  return end - t;
}

/** Objective done: a bell (three sines with a long ring), clearly not the arming arpeggio. */
export function objectiveDone(ctx, dest, t) {
  // bright bell: three rising notes (G6 C7 E7) with an inharmonic ring, energy at 1.5 to 4 kHz where storm beds are weakest
  let end = 0;
  [[1568, 0], [2093, 0.09], [2637, 0.18]].forEach(([f, dl]) => {
    end = Math.max(end, voice(ctx, dest, t + dl, { f0: f, a: 0.002, d: 0.7, peak: 0.38 }));
    end = Math.max(end, voice(ctx, dest, t + dl, { f0: f * 2.41, a: 0.002, d: 0.35, peak: 0.07 }));
  });
  return end - t;
}

export function objectiveFailed(ctx, dest, t) {
  let end = 0;
  [311, 233].forEach((f, i) => {
    end = Math.max(end, voice(ctx, dest, t + i * 0.2, { type: 'sawtooth', f0: f, f1: f * 0.93, dur: 0.3, a: 0.01, hold: 0.12, d: 0.2, peak: 0.13, filter: { type: 'lowpass', f0: 900, q: 1 } }));
  });
  end = Math.max(end, voice(ctx, dest, t, { f0: 90, f1: 40, dur: 0.3, a: 0.004, d: 0.4, peak: 0.28 }));
  return end - t;
}

export function missionComplete(ctx, dest, t) {
  let end = 0;
  const notes = [392, 494, 587, 784];
  notes.forEach((f, i) => {
    end = Math.max(end, voice(ctx, dest, t + i * 0.14, { type: 'triangle', f0: f, a: 0.004, d: 1.0, peak: 0.13 }));
    end = Math.max(end, voice(ctx, dest, t + i * 0.14, { f0: f * 2, a: 0.004, d: 0.7, peak: 0.04 }));
  });
  notes.forEach((f, i) => {
    end = Math.max(end, voice(ctx, dest, t + 0.7, { type: 'sawtooth', f0: f * 0.5, a: 0.15, hold: 0.7, d: 1.4, peak: 0.045, detune: i * 6 - 9, filter: { type: 'lowpass', f0: 900, q: 0.7 } }));
  });
  end = Math.max(end, voice(ctx, dest, t + 0.7, { f0: 1568, a: 0.004, d: 1.6, peak: 0.05 }));
  end = Math.max(end, voice(ctx, dest, t, { f0: 98, f1: 49, dur: 0.5, a: 0.01, d: 0.8, peak: 0.25 }));
  return end - t;
}

export function missionFailed(ctx, dest, t) {
  let end = 0;
  [220, 185, 165, 110].forEach((f, i) => {
    end = Math.max(end, voice(ctx, dest, t + i * 0.4, { type: 'sawtooth', f0: f, f1: f * 0.96, dur: 0.5, a: 0.02, hold: 0.3, d: 0.3, peak: 0.12, filter: { type: 'lowpass', f0: 900, f1: 500, q: 1, dur: 0.6 } }));
  });
  end = Math.max(end, voice(ctx, dest, t + 1.1, { f0: 80, f1: 28, dur: 1.5, a: 0.01, d: 1.8, peak: 0.4 }));
  end = Math.max(end, noiseBurst(ctx, dest, t + 1.1, { kind: 'brown', a: 0.01, d: 1.6, peak: 0.25, filter: { type: 'lowpass', f0: 600, f1: 90, q: 0.7, dur: 1.6 } }));
  return end - t;
}

/** Skill bonus sparkle: a short pentatonic run, longer and louder for bigger point values. */
export function skillSparkle(ctx, dest, t, { points = 100 } = {}) {
  const n = Math.min(8, 3 + Math.floor(points / 150));
  const p = 0.05 + Math.min(points, 800) / 800 * 0.09;
  const steps = [0, 2, 4, 7, 9, 12, 14, 16];
  let end = 0;
  for (let i = 0; i < n; i++) {
    const f = 1046 * Math.pow(2, steps[i] / 12);
    end = Math.max(end, voice(ctx, dest, t + i * 0.045, { type: i % 2 ? 'sine' : 'triangle', f0: f, a: 0.002, d: 0.22 + i * 0.03, peak: p * (1 - i * 0.04) }));
  }
  return end - t;
}

// ---------- radio ----------

/**
 * Radio line: squelch open, a pattern of short voice-like blips, squelch tail. No speech.
 * kind: info (even, mid), warn (fast alternating, buzzy), good (rising, bright), bad (falling, low, buzzy).
 * seed varies the pattern per sender / line, len (characters) sets how many blips.
 */
export function commsChirp(ctx, dest, t, { kind = 'info', seed = 1, len = 24 } = {}) {
  const r = rng(Math.floor(seed) * 7919 + 13);
  const n = cl(Math.round(len / 8), 3, 10);
  // formant band per kind: info 1300-2200, good 2000-3000 (brighter), warn 900-1400 with a 25 Hz buzz
  const K = {
    info: { base: 800, wave: 'square', q: 2.5, fa: 1300, fb: 900 },
    warn: { base: 640, wave: 'sawtooth', q: 3, fa: 900, fb: 500 },
    good: { base: 960, wave: 'sine', q: 2, fa: 2600, fb: 1000 },
    bad: { base: 560, wave: 'sawtooth', q: 3, fa: 1100, fb: 900 },
  }[kind] || { base: 800, wave: 'square', q: 2.5, fa: 1300, fb: 900 };
  const pent = [-3, 0, 2, 4, 7];
  let end = noiseBurst(ctx, dest, t, { a: 0.002, d: 0.08, peak: kind === 'good' ? 0.07 : 0.2, filter: { type: 'bandpass', f0: 2600, f1: 1800, q: 0.9, dur: 0.08 } });
  let tt = t + 0.09;
  if (kind === 'warn') {   // double squelch lead-in
    end = Math.max(end, noiseBurst(ctx, dest, t + 0.11, { a: 0.002, d: 0.06, peak: 0.2, filter: { type: 'bandpass', f0: 2200, f1: 1500, q: 0.9, dur: 0.06 } }));
    tt = t + 0.2;
  }
  const start = tt;
  const count = kind === 'warn' ? Math.max(n, 4) : n;
  for (let i = 0; i < count; i++) {
    const dur = kind === 'good' ? 0.075 : kind === 'bad' ? 0.11 + r() * 0.03 : (kind === 'warn' ? 0.04 : 0.045) + r() * 0.035;
    let semis;
    if (kind === 'warn') semis = i % 2 ? 4 : -2;
    else if (kind === 'good') semis = pent[i % pent.length] + Math.floor(i / 2) * 2;
    else if (kind === 'bad') semis = pent[Math.floor(r() * 3)] - i * 1.4;
    else semis = pent[Math.floor(r() * pent.length)];
    const f = K.base * Math.pow(2, semis / 12);
    const form = K.fa + r() * K.fb;   // vowel-ish formant per blip
    const o = { type: K.wave, f0: f, f1: f * (0.97 + r() * 0.06), dur, a: 0.006, hold: dur * 0.5, d: dur * 0.6, peak: kind === 'good' ? 0.26 : 0.2 };
    if (kind !== 'good') o.filter = { type: 'bandpass', f0: form, q: K.q };   // good stays a clean sine (a clear, bright pip train)
    end = Math.max(end, voice(ctx, dest, tt, o));
    if (kind === 'warn') end = Math.max(end, voice(ctx, dest, tt, { ...o, f0: f + 25, f1: (f + 25) * (o.f1 / f), peak: 0.16 }));   // 25 Hz beat = buzz
    tt += kind === 'good' ? dur + 0.03 : kind === 'bad' ? dur + 0.09 : dur * 1.1 + 0.02 + r() * 0.025;
  }
  if (kind === 'warn') {
    end = Math.max(end, voice(ctx, dest, tt, { type: 'square', f0: 900, a: 0.004, hold: 0.06, d: 0.04, peak: 0.1, filter: { type: 'bandpass', f0: 1200, q: 2 } }));
    tt += 0.12;
  }
  if (kind === 'bad') {
    end = Math.max(end, voice(ctx, dest, tt, { type: 'sawtooth', f0: 150, f1: 90, dur: 0.18, a: 0.01, hold: 0.08, d: 0.12, peak: 0.1, filter: { type: 'lowpass', f0: 700, q: 1 } }));
    tt += 0.15;
  }
  end = Math.max(end, noiseBurst(ctx, dest, start, { a: 0.02, hold: Math.max(0.05, tt - start - 0.06), d: 0.04, peak: 0.025, filter: { type: 'highpass', f0: 1500, q: 0.5 } }));
  end = Math.max(end, noiseBurst(ctx, dest, tt, { a: 0.002, d: 0.07, peak: 0.14, filter: { type: 'bandpass', f0: 2200, f1: 1400, q: 0.9, dur: 0.07 } }));
  return end - t;
}

// ---------- weather ----------

/**
 * Thunder. distance (m) decides the character: close = a sharp crack then a rolling boom,
 * far = only a long low rumble. The caller delays it by distance / 340.
 */
export function thunder(ctx, dest, t, { distance = 900, seed = 3 } = {}) {
  const r = rng(Math.floor(seed * 977) + 5);
  const n = cl(1 - (distance - 120) / 1900, 0, 1);   // 1 = very close, 0 = far
  const amp = 0.4 + 0.6 * n;
  let end = 0;
  const lead = n > 0.45 ? 0.05 : 0;
  if (n > 0.45) {
    end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.001, d: 0.1, peak: 0.28 * n, filter: { type: 'highpass', f0: 1800, q: 0.6 } }));
    end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.002, d: 0.35, peak: 0.3 * n, filter: { type: 'bandpass', f0: 2200, f1: 300, q: 0.8, dur: 0.35 } }));
  }
  const cnt = 3 + Math.round(n * 3), len = 2.2 + (1 - n) * 2.6;
  for (let i = 0; i < cnt; i++) {
    const tt = t + lead + i * (len / cnt) * (0.6 + r() * 0.7);
    const cut = (160 + 700 * n) * (1 - 0.1 * i);
    const peak = amp * (0.42 / (1 + i * 0.45)) * (0.7 + r() * 0.5);
    end = Math.max(end, noiseBurst(ctx, dest, tt, { kind: 'brown', a: 0.08 + 0.25 * (1 - n) + r() * 0.1, d: 0.9 + r() * 1.3 + (1 - n) * 0.8, peak, filter: { type: 'lowpass', f0: cut, f1: cut * 0.4, q: 0.7, dur: 1.5 } }));
  }
  end = Math.max(end, voice(ctx, dest, t + lead, { f0: 52, f1: 30, dur: 2, a: 0.1 + 0.4 * (1 - n), d: 1.8, peak: 0.22 * amp }));
  // mid rumble band (250 to 500 Hz) so small speakers carry far thunder
  end = Math.max(end, noiseBurst(ctx, dest, t + lead, { kind: 'brown', a: 0.25 + 0.4 * (1 - n), hold: 0.4, d: 2.4 + (1 - n) * 1.5, peak: 0.3 * amp, filter: { type: 'bandpass', f0: 420, f1: 260, q: 0.9, dur: 3 } }));
  return end - t;
}

/** Instant electrical tick in the radio and the video feed when lightning strikes within sight. */
export function lightningTick(ctx, dest, t) {
  let end = noiseBurst(ctx, dest, t, { a: 0.001, d: 0.035, peak: 0.16, filter: { type: 'highpass', f0: 3000, q: 0.6 } });
  end = Math.max(end, noiseBurst(ctx, dest, t + 0.05, { a: 0.001, d: 0.02, peak: 0.1, filter: { type: 'bandpass', f0: 4200, q: 1 } }));
  return end - t;
}

// ---------- enemies ----------

export function lockOn(ctx, dest, t) {
  let end = 0;
  for (let i = 0; i < 6; i++) end = Math.max(end, voice(ctx, dest, t + i * 0.11, { type: 'sine', f0: 2000, a: 0.003, hold: 0.04, d: 0.03, peak: 0.24 }));
  return end - t;
}

/** Armour deflecting a too-slow ram: metallic inharmonic partials plus a low thud. */
export function ramDeflect(ctx, dest, t, { power = 1 } = {}) {
  const p = cl(power, 0.5, 1.4);
  let end = 0;
  [[1, 0.2, 0.7], [2.76, 0.12, 0.45], [5.4, 0.07, 0.3], [8.93, 0.04, 0.2]].forEach(([m, pk, d]) => {
    end = Math.max(end, voice(ctx, dest, t, { f0: 560 * m, a: 0.001, d, peak: pk * p }));
  });
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.001, d: 0.03, peak: 0.2, filter: { type: 'bandpass', f0: 3500, q: 1.2 } }));
  end = Math.max(end, voice(ctx, dest, t, { f0: 150, f1: 70, dur: 0.15, a: 0.002, d: 0.2, peak: 0.3 * p }));
  return end - t;
}

export function enemyEscaped(ctx, dest, t) {
  // a fading doppler whoosh sliding away
  let end = noiseBurst(ctx, dest, t, { a: 0.4, d: 1.1, peak: 0.12, filter: { type: 'bandpass', f0: 1200, f1: 250, q: 3, dur: 1.6 } });
  end = Math.max(end, voice(ctx, dest, t, { type: 'triangle', f0: 700, f1: 160, dur: 1.6, a: 0.4, d: 1.1, peak: 0.13 }));
  return end - t;
}

/** Power cut: the grid and the video link dropping out. */
export function powerDown(ctx, dest, t) {
  let end = voice(ctx, dest, t, { type: 'sawtooth', f0: 420, f1: 35, dur: 1.4, a: 0.005, hold: 0.9, d: 0.5, peak: 0.2, filter: { type: 'lowpass', f0: 1200, f1: 100, q: 1, dur: 1.4 } });
  end = Math.max(end, voice(ctx, dest, t + 0.05, { f0: 70, f1: 28, dur: 0.6, a: 0.005, d: 0.8, peak: 0.35 }));
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.003, d: 0.15, peak: 0.12, filter: { type: 'highpass', f0: 2500 } }));
  return end - t;
}

/** Soft chime when a landed drone reaches a full battery. */
export function rechargeDone(ctx, dest, t) {
  let end = 0;
  [880, 1175].forEach((f, i) => { end = Math.max(end, voice(ctx, dest, t + i * 0.12, { f0: f, a: 0.004, d: 0.6, peak: 0.08 })); });
  return end - t;
}

// ---------- round 2: moments that had no sound ----------

/** Gate passed: a short chime that rises with the gate index (0..7). */
export function gateChime(ctx, dest, t, { index = 0 } = {}) {
  // two short pips a major third apart, 2 to 3.2 kHz
  const f = 2000 * Math.pow(2, Math.min(Math.max(index, 0), 9) / 24);
  let end = voice(ctx, dest, t, { type: 'triangle', f0: f, a: 0.002, hold: 0.04, d: 0.08, peak: 0.4 });
  end = Math.max(end, voice(ctx, dest, t + 0.35, { type: 'triangle', f0: f * 1.26, a: 0.002, hold: 0.04, d: 0.09, peak: 0.4 }));
  return end - t;
}

/** Power restored: a rising sweep and a relay click. */
export function powerUp(ctx, dest, t) {
  let end = voice(ctx, dest, t, { type: 'sawtooth', f0: 60, f1: 520, dur: 0.9, a: 0.05, hold: 0.5, d: 0.3, peak: 0.12, filter: { type: 'lowpass', f0: 300, f1: 2400, q: 1, dur: 0.9 } });
  end = Math.max(end, noiseBurst(ctx, dest, t + 0.85, { a: 0.001, d: 0.025, peak: 0.12, filter: { type: 'bandpass', f0: 1800, q: 1.5 } }));
  end = Math.max(end, voice(ctx, dest, t + 0.9, { type: 'triangle', f0: 880, a: 0.004, d: 0.35, peak: 0.1 }));
  return end - t;
}

/** Scramble: a rising two-note horn, twice. */
export function scramble(ctx, dest, t) {
  // five quick rising stabs, 0.25 s apart
  let end = 0;
  for (let i = 0; i < 5; i++) end = Math.max(end, voice(ctx, dest, t + i * 0.25, { type: 'sawtooth', f0: 330, f1: 494, dur: 0.12, a: 0.01, hold: 0.1, d: 0.05, peak: 0.17, filter: { type: 'lowpass', f0: 1100, q: 1 } }));
  return end - t;
}

/** Night falls: a slow dark swell and a single low tone. */
export function nightfall(ctx, dest, t) {
  let end = voice(ctx, dest, t, { type: 'sawtooth', f0: 98, f1: 73, dur: 2, a: 0.8, hold: 0.6, d: 1.2, peak: 0.07, filter: { type: 'lowpass', f0: 500, f1: 220, q: 0.8, dur: 2.5 } });
  end = Math.max(end, voice(ctx, dest, t + 0.2, { type: 'sine', f0: 49, a: 0.5, hold: 0.8, d: 1.2, peak: 0.12 }));
  return end - t;
}

/** Arming refused: a short flat buzz. */
export function armFail(ctx, dest, t) {
  let end = 0;
  for (let i = 0; i < 2; i++) end = Math.max(end, voice(ctx, dest, t + i * 0.16, { type: 'square', f0: 180, a: 0.004, hold: 0.09, d: 0.03, peak: 0.12, filter: { type: 'lowpass', f0: 900, q: 0.8 } }));
  return end - t;
}

/** Last airframe gone: the feed dies with a falling whine and a thud. */
export function playerOut(ctx, dest, t) {
  let end = voice(ctx, dest, t, { type: 'sawtooth', f0: 600, f1: 70, dur: 1.2, a: 0.01, hold: 0.7, d: 0.5, peak: 0.12, filter: { type: 'lowpass', f0: 1800, f1: 200, q: 1, dur: 1.2 } });
  end = Math.max(end, voice(ctx, dest, t + 0.3, { f0: 80, f1: 30, dur: 0.8, a: 0.01, d: 1.0, peak: 0.3 }));
  return end - t;
}

/** Drone flipped over: a clattering tumble. */
export function flipped(ctx, dest, t) {
  const r = rng(77);
  let end = voice(ctx, dest, t, { f0: 140, f1: 55, dur: 0.2, a: 0.003, d: 0.25, peak: 0.3 });
  for (let i = 0; i < 6; i++) end = Math.max(end, noiseBurst(ctx, dest, t + 0.05 + i * 0.07 + r() * 0.03, { a: 0.001, d: 0.04, peak: 0.1 + r() * 0.08, filter: { type: 'bandpass', f0: 500 + r() * 2000, q: 2 } }));
  return end - t;
}

/** Video link back: two quick rising pips. */
export function signalRestored(ctx, dest, t) {
  // rising noise sweep in three stepped bursts, then a click-in pip
  let end = 0;
  [1000, 1800, 3000].forEach((f, k) => { end = Math.max(end, noiseBurst(ctx, dest, t + k * 0.2, { a: 0.005, hold: 0.08, d: 0.05, peak: 0.4, filter: { type: 'bandpass', f0: f, q: 1.5 } })); });
  end = Math.max(end, voice(ctx, dest, t + 0.62, { type: 'sine', f0: 2400, a: 0.003, hold: 0.08, d: 0.1, peak: 0.4 }));
  return end - t;
}

/** Objective became active: a quiet tick. */
export function objectiveTick(ctx, dest, t) {
  return voice(ctx, dest, t, { type: 'triangle', f0: 1320, a: 0.002, hold: 0.01, d: 0.09, peak: 0.07 }) - t;
}

/** Non-lethal hit on an enemy: a metallic ping and a dull knock. */
export function enemyHit(ctx, dest, t) {
  let end = voice(ctx, dest, t, { f0: 1480, a: 0.001, d: 0.22, peak: 0.12 });
  end = Math.max(end, voice(ctx, dest, t, { f0: 3900, a: 0.001, d: 0.1, peak: 0.05 }));
  end = Math.max(end, voice(ctx, dest, t, { f0: 160, f1: 80, dur: 0.1, a: 0.002, d: 0.14, peak: 0.25 }));
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.001, d: 0.03, peak: 0.14, filter: { type: 'bandpass', f0: 2800, q: 1.2 } }));
  return end - t;
}

/** A hunter's ram connected with the player: hard crunch and a static burst. */
export function hunterHit(ctx, dest, t) {
  let end = voice(ctx, dest, t, { f0: 120, f1: 40, dur: 0.25, a: 0.002, d: 0.4, peak: 0.45 });
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.001, d: 0.3, peak: 0.3, filter: { type: 'bandpass', f0: 1400, f1: 350, q: 0.7, dur: 0.3 } }));
  end = Math.max(end, noiseBurst(ctx, dest, t + 0.03, { a: 0.002, hold: 0.12, d: 0.15, peak: 0.12, filter: { type: 'highpass', f0: 3500 } }));
  return end - t;
}

/** Boss phase change: a low horn rising a step, with a hit. */
export function bossPhase(ctx, dest, t) {
  let end = 0;
  [55, 58, 82.4].forEach((f, i) => { end = Math.max(end, voice(ctx, dest, t, { type: 'sawtooth', f0: f, f1: f * 1.26, dur: 1.2, a: 0.1, hold: 0.8, d: 0.8, peak: 0.12 - i * 0.02, filter: { type: 'lowpass', f0: 300, f1: 700, q: 1.2, dur: 1.2 } })); });
  end = Math.max(end, voice(ctx, dest, t, { f0: 70, f1: 30, dur: 0.5, a: 0.01, d: 1.0, peak: 0.35 }));
  return end - t;
}

/** An enemy repositions: a quick air-slip whoosh. */
export function relocate(ctx, dest, t) {
  return noiseBurst(ctx, dest, t, { a: 0.05, d: 0.25, peak: 0.4, filter: { type: 'bandpass', f0: 600, f1: 2400, q: 1.2, dur: 0.3 } }) - t;
}

// ---------- round 3 ----------

/** Carrier core opens: a bright rising sting with a bell on top. */
export function bossExposed(ctx, dest, t) {
  let end = voice(ctx, dest, t, { type: 'triangle', f0: 500, f1: 1900, dur: 0.5, a: 0.01, hold: 0.3, d: 0.15, peak: 0.14 });
  end = Math.max(end, voice(ctx, dest, t, { type: 'sawtooth', f0: 250, f1: 950, dur: 0.5, a: 0.02, hold: 0.3, d: 0.15, peak: 0.05, filter: { type: 'lowpass', f0: 2500, q: 1 } }));
  [1568, 2093, 2637].forEach((f, i) => { end = Math.max(end, voice(ctx, dest, t + 0.5 + i * 0.07, { f0: f, a: 0.003, d: 0.7, peak: 0.09 - i * 0.02 })); });
  return end - t;
}

/** Incoming shell: a falling whistle, then a heavy thump at the site. */
export function incoming(ctx, dest, t) {
  let end = voice(ctx, dest, t, { f0: 2400, f1: 700, dur: 1.2, a: 0.1, hold: 0.95, d: 0.1, peak: 0.12 });
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.1, hold: 0.95, d: 0.1, peak: 0.05, filter: { type: 'bandpass', f0: 3000, f1: 1000, q: 6, dur: 1.2 } }));
  end = Math.max(end, voice(ctx, dest, t + 1.25, { f0: 95, f1: 32, dur: 0.5, a: 0.004, d: 0.9, peak: 0.45 }));
  end = Math.max(end, noiseBurst(ctx, dest, t + 1.25, { kind: 'brown', a: 0.004, d: 0.8, peak: 0.35, filter: { type: 'lowpass', f0: 800, f1: 120, q: 0.7, dur: 0.8 } }));
  return end - t;
}

export function convoyHalt(ctx, dest, t) {
  let end = 0;
  [330, 247].forEach((f, i) => { end = Math.max(end, voice(ctx, dest, t + i * 0.18, { type: 'triangle', f0: f, a: 0.01, hold: 0.1, d: 0.15, peak: 0.12 })); });
  return end - t;
}

/** Motors disarmed: a falling spool blip. */
export function playerDisarmed(ctx, dest, t) {
  let end = voice(ctx, dest, t, { type: 'triangle', f0: 700, f1: 140, dur: 0.4, a: 0.005, hold: 0.1, d: 0.15, peak: 0.13 });
  end = Math.max(end, voice(ctx, dest, t, { type: 'sine', f0: 1400, f1: 280, dur: 0.4, a: 0.005, d: 0.3, peak: 0.04 }));
  return end - t;
}

// ---------- night life (kept abstract and quiet) ----------

/** A cricket-like group of filtered-noise ticks. */
export function cricket(ctx, dest, t, { seed = 1 } = {}) {
  const r = rng(Math.floor(seed * 1000) + 3);
  const n = 3 + Math.floor(r() * 3), f = 3800 + r() * 900;
  let end = 0;
  for (let i = 0; i < n; i++) end = Math.max(end, noiseBurst(ctx, dest, t + i * 0.032, { a: 0.001, d: 0.014, peak: 0.7, filter: { type: 'bandpass', f0: f, q: 14 } }));
  return end - t;
}

/** A far-off owl-like call: two soft falling hoots. */
export function owlCall(ctx, dest, t) {
  let end = 0;
  [[0, 440, 395, 0.4], [0.55, 400, 330, 0.55]].forEach(([dl, a, b, d]) => {
    end = Math.max(end, voice(ctx, dest, t + dl, { f0: a, f1: b, dur: 0.4, a: 0.08, hold: 0.1, d, peak: 0.1, filter: { type: 'lowpass', f0: 900, q: 0.7 } }));
  });
  return end - t;
}

/** A far-off dog-like double call, abstracted to two short low saw barks. */
export function farBark(ctx, dest, t) {
  let end = 0;
  [0, 0.32].forEach(dl => {
    end = Math.max(end, voice(ctx, dest, t + dl, { type: 'sawtooth', f0: 230, f1: 130, dur: 0.16, a: 0.012, hold: 0.04, d: 0.1, peak: 0.12, filter: { type: 'bandpass', f0: 700, q: 1.2 } }));
  });
  return end - t;
}

// ---------- round 4: danger telegraphs ----------

/** Lightning charge-up: a 2 s rising static crackle (denser and brighter as it builds) over a rising hum. */
export function chargeCrackle(ctx, dest, t, { seconds = 2 } = {}) {
  const r = rng(4242);
  const secs = cl(seconds, 0.5, 4);
  let end = voice(ctx, dest, t, { type: 'sine', f0: 180, f1: 1100, dur: secs, a: secs * 0.5, hold: secs * 0.4, d: 0.1, peak: 0.06 });
  let x = 0;
  while (x < secs) {
    const k = x / secs;
    end = Math.max(end, noiseBurst(ctx, dest, t + x, { a: 0.001, d: 0.012 + r() * 0.02, peak: 0.05 + 0.18 * k * (0.5 + r() * 0.5), filter: { type: 'highpass', f0: 2500 + 3000 * k, q: 0.6 } }));
    x += (0.16 - 0.14 * k) * (0.4 + r() * 1.2);
  }
  return end - t;
}

/** Bomber starts its run: a short descending whistle. */
export function bombrunWhistle(ctx, dest, t) {
  return voice(ctx, dest, t, { f0: 1900, f1: 800, dur: 0.7, a: 0.05, hold: 0.45, d: 0.15, peak: 0.12 }) - t;
}

/** Splitter about to open: a rising double chirp. */
export function splitChirp(ctx, dest, t) {
  let end = 0;
  for (let i = 0; i < 2; i++) end = Math.max(end, voice(ctx, dest, t + i * 0.14, { type: 'triangle', f0: 600, f1: 1800, dur: 0.12, a: 0.004, hold: 0.06, d: 0.04, peak: 0.13 }));
  return end - t;
}

/** Out of bounds: n quick pips (the caller picks n from how far over the limit you are). */
export function boundaryBeep(ctx, dest, t, { n = 1 } = {}) {
  const k = cl(Math.round(n), 1, 6), gap = 0.46 / k;
  let end = 0;
  for (let i = 0; i < k; i++) end = Math.max(end, voice(ctx, dest, t + i * gap, { type: 'triangle', f0: 760, a: 0.003, hold: 0.025, d: 0.03, peak: 0.16 }));
  return end - t;
}

/** An elite hunter joins: a low, dark stinger. */
export function eliteSting(ctx, dest, t) {
  let end = voice(ctx, dest, t, { type: 'sawtooth', f0: 98, f1: 73, dur: 1, a: 0.04, hold: 0.5, d: 0.5, peak: 0.12, filter: { type: 'lowpass', f0: 600, f1: 250, q: 1, dur: 1 } });
  end = Math.max(end, voice(ctx, dest, t, { f0: 73, f1: 36, dur: 0.7, a: 0.01, d: 0.9, peak: 0.28 }));
  end = Math.max(end, voice(ctx, dest, t + 0.35, { type: 'square', f0: 147, a: 0.01, hold: 0.1, d: 0.15, peak: 0.07, filter: { type: 'lowpass', f0: 700, q: 1 } }));
  return end - t;
}

/** Lightning hit the drone: an instant crack and a burst of static over the damage sound. */
export function lightningHit(ctx, dest, t) {
  let end = noiseBurst(ctx, dest, t, { a: 0.001, d: 0.12, peak: 0.4, filter: { type: 'highpass', f0: 1500, q: 0.6 } });
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.002, hold: 0.15, d: 0.35, peak: 0.2, filter: { type: 'bandpass', f0: 3500, q: 0.4 } }));
  end = Math.max(end, voice(ctx, dest, t, { f0: 110, f1: 40, dur: 0.2, a: 0.002, d: 0.35, peak: 0.35 }));
  return end - t;
}

/** Hunter breaks off to strafe: a short descending engine snarl. */
export function raidSnarl(ctx, dest, t) {
  let end = voice(ctx, dest, t, { type: 'sawtooth', f0: 520, f1: 150, dur: 0.6, a: 0.02, hold: 0.25, d: 0.3, peak: 0.16, filter: { type: 'lowpass', f0: 2500, f1: 500, q: 2, dur: 0.6 } });
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.02, hold: 0.2, d: 0.3, peak: 0.08, filter: { type: 'bandpass', f0: 1500, f1: 400, q: 1.2, dur: 0.55 } }));
  return end - t;
}

/** Armour deflected twice in a row: a dull double clank (lower and softer than ramDeflect). */
export function heavyClank(ctx, dest, t) {
  let end = 0;
  [0, 0.14].forEach(dl => {
    end = Math.max(end, voice(ctx, dest, t + dl, { type: 'square', f0: 210, f1: 150, dur: 0.12, a: 0.001, d: 0.12, peak: 0.2, filter: { type: 'lowpass', f0: 900, q: 1 } }));
    end = Math.max(end, noiseBurst(ctx, dest, t + dl, { a: 0.001, d: 0.04, peak: 0.12, filter: { type: 'bandpass', f0: 900, q: 1 } }));
  });
  return end - t;
}

// ---------- content round 2: decoy, tether pair, runner ----------

/**
 * Decoy burst into chaff: a papery foil "fwump" (soft noise puff, no tone, no metal ring), a scatter of tiny foil
 * crinkles, and a short stutter of radio static. strength 0..1 (the decoy's chaff.static) scales the static.
 */
export function chaffFwump(ctx, dest, t, { strength = 0.55 } = {}) {
  const r = rng(31), st = cl(Number.isFinite(strength) ? strength : 0.55, 0.2, 1);
  // the puff: low brown-noise body plus a papery mid band, both with a soft (not percussive) attack
  let end = noiseBurst(ctx, dest, t, { kind: 'brown', a: 0.018, d: 0.26, peak: 0.46, filter: { type: 'lowpass', f0: 900, f1: 240, q: 0.7, dur: 0.26 } });
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.012, d: 0.17, peak: 0.22, filter: { type: 'bandpass', f0: 650, f1: 1900, q: 0.8, dur: 0.17 } }));
  // foil crinkle: tiny high ticks, denser at first
  for (let i = 0; i < 8; i++) {
    const tt = t + 0.02 + Math.pow(i / 8, 1.6) * 0.42 + r() * 0.02;
    end = Math.max(end, noiseBurst(ctx, dest, tt, { a: 0.001, d: 0.008 + r() * 0.014, peak: (0.14 - i * 0.011) * (0.7 + r() * 0.3), filter: { type: 'bandpass', f0: 3800 + r() * 4200, q: 3 } }));
  }
  // radio static: four chopped bursts of wide band hiss in the feed
  let x = 0.06;
  for (let i = 0; i < 4; i++) {
    const len = 0.02 + r() * 0.03;
    end = Math.max(end, noiseBurst(ctx, dest, t + x, { a: 0.002, hold: len, d: 0.015, peak: 0.2 * st * (1 - i * 0.15), filter: { type: 'bandpass', f0: 2600 + r() * 1400, q: 0.45 } }));
    x += len + 0.025 + r() * 0.03;
  }
  return end - t;
}

/** Tether link snaps. cut (the player flew through it): louder, with a crackling discharge and a falling mains-like buzz. */
export function tetherSnap(ctx, dest, t, { cut = false } = {}) {
  const k = cut ? 1.35 : 1;
  let end = noiseBurst(ctx, dest, t, { a: 0.0005, d: 0.03, peak: 0.3 * k, filter: { type: 'highpass', f0: 2000, q: 0.7 } });
  end = Math.max(end, voice(ctx, dest, t, { type: 'square', f0: 3200, f1: 300, dur: 0.05, a: 0.001, d: 0.06, peak: 0.13 * k, filter: { type: 'bandpass', f0: 2000, q: 1 } }));
  end = Math.max(end, voice(ctx, dest, t, { f0: 180, f1: 70, dur: 0.08, a: 0.002, d: 0.1, peak: 0.18 * k }));
  if (cut) {
    const r = rng(57);
    let x = 0.04;
    for (let i = 0; i < 9; i++) {
      end = Math.max(end, noiseBurst(ctx, dest, t + x, { a: 0.0008, d: 0.01 + r() * 0.015, peak: (0.16 - i * 0.014) * (0.6 + r() * 0.4), filter: { type: 'highpass', f0: 2500 + r() * 3500, q: 0.8 } }));
      x += 0.025 + i * 0.012 + r() * 0.02;
    }
    end = Math.max(end, voice(ctx, dest, t + 0.02, { type: 'sawtooth', f0: 100, f1: 55, dur: 0.4, a: 0.005, hold: 0.12, d: 0.28, peak: 0.08, filter: { type: 'lowpass', f0: 900, q: 1 } }));
  }
  return end - t;
}

/** Tether relink coming: a rising charge whine over `seconds` (two detuned triangles, the beat speeds up), a click at the end. */
export function tetherCharge(ctx, dest, t, { seconds = 1.2 } = {}) {
  const s = cl(Number.isFinite(seconds) ? seconds : 1.2, 0.3, 3);
  let end = voice(ctx, dest, t, { type: 'triangle', f0: 420, f1: 2300, dur: s, a: s * 0.7, hold: s * 0.25, d: 0.05, peak: 0.08 });
  end = Math.max(end, voice(ctx, dest, t, { type: 'triangle', f0: 425, f1: 2370, dur: s, a: s * 0.7, hold: s * 0.25, d: 0.05, peak: 0.07 }));
  end = Math.max(end, voice(ctx, dest, t, { type: 'sine', f0: 840, f1: 4600, dur: s, a: s * 0.8, hold: s * 0.15, d: 0.05, peak: 0.025 }));
  end = Math.max(end, noiseBurst(ctx, dest, t + s, { a: 0.001, d: 0.02, peak: 0.1, filter: { type: 'bandpass', f0: 3000, q: 1.5 } }));
  return end - t;
}

/** Ram on a linked tether drone: a glassy "tink" (high inharmonic sines, no metal clang), then a soft thud. */
export function linkTink(ctx, dest, t) {
  let end = 0;
  [[1, 0.16, 0.35], [2.32, 0.07, 0.2], [4.25, 0.04, 0.12]].forEach(([m, pk, d]) => {
    end = Math.max(end, voice(ctx, dest, t, { f0: 2900 * m, a: 0.0008, d, peak: pk }));
  });
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.0005, d: 0.006, peak: 0.1, filter: { type: 'highpass', f0: 6000 } }));
  end = Math.max(end, voice(ctx, dest, t + 0.035, { f0: 130, f1: 55, dur: 0.12, a: 0.003, d: 0.16, peak: 0.3 }));
  end = Math.max(end, noiseBurst(ctx, dest, t + 0.035, { kind: 'brown', a: 0.003, d: 0.1, peak: 0.12, filter: { type: 'lowpass', f0: 400, q: 0.7 } }));
  return end - t;
}

/** Runner slowing for a bend or the bridge: the fan whine spools down with a falling whoosh. */
export function runnerSpoolDown(ctx, dest, t) {
  let end = voice(ctx, dest, t, { type: 'sawtooth', f0: 1100, f1: 300, dur: 0.75, a: 0.01, hold: 0.45, d: 0.3, peak: 0.13, filter: { type: 'lowpass', f0: 3000, f1: 600, q: 2, dur: 0.75 } });
  end = Math.max(end, voice(ctx, dest, t, { type: 'triangle', f0: 1650, f1: 450, dur: 0.75, a: 0.01, hold: 0.4, d: 0.3, peak: 0.05 }));
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.01, hold: 0.4, d: 0.35, peak: 0.12, filter: { type: 'bandpass', f0: 2600, f1: 500, q: 1.2, dur: 0.75 } }));
  return end - t;
}

/** Runner commits to its attack: one sharp, fast pitch rise with a rising rush, hard stop. */
export function runnerAttack(ctx, dest, t) {
  let end = voice(ctx, dest, t, { type: 'sawtooth', f0: 160, f1: 1000, dur: 0.28, a: 0.005, hold: 0.22, d: 0.06, peak: 0.16, filter: { type: 'lowpass', f0: 800, f1: 5000, q: 3, dur: 0.28 } });
  end = Math.max(end, noiseBurst(ctx, dest, t, { a: 0.005, hold: 0.22, d: 0.06, peak: 0.12, filter: { type: 'bandpass', f0: 600, f1: 3500, q: 1.5, dur: 0.28 } }));
  return end - t;
}

/** Registry used by audio.js, the audition page and the offline self-check. bus: sfx | alarm | radio | sting | static */
export const SOUNDS = [
  { id: 'ram', fn: ram, opts: {}, bus: 'sfx' },
  { id: 'ramKill', fn: ram, opts: { killed: true }, bus: 'sfx' },
  { id: 'ramBoostKill', fn: ram, opts: { killed: true, boosted: true }, bus: 'sfx' },
  { id: 'bump', fn: bump, opts: {}, bus: 'sfx' },
  { id: 'explosion', fn: explosion, opts: {}, bus: 'sfx' },
  { id: 'bombExplode', fn: bombExplode, opts: {}, bus: 'sfx' },
  { id: 'bombDrop', fn: bombDrop, opts: {}, bus: 'sfx' },
  { id: 'diveWail', fn: diveWail, opts: {}, bus: 'sfx' },
  { id: 'split', fn: split, opts: {}, bus: 'sfx' },
  { id: 'targetDamaged', fn: targetDamaged, opts: {}, bus: 'sfx' },
  { id: 'targetDestroyed', fn: targetDestroyed, opts: {}, bus: 'sfx' },
  { id: 'klaxon', fn: klaxon, opts: {}, bus: 'alarm' },
  { id: 'underAttack', fn: underAttack, opts: {}, bus: 'alarm' },
  { id: 'playerDamaged', fn: playerDamaged, opts: {}, bus: 'sfx' },
  { id: 'playerDestroyed', fn: playerDestroyed, opts: {}, bus: 'sfx' },
  { id: 'launch', fn: launch, opts: {}, bus: 'sfx' },
  { id: 'select', fn: select, opts: {}, bus: 'sfx' },
  { id: 'boostEngage', fn: boostEngage, opts: {}, bus: 'sfx' },
  { id: 'signalWeak', fn: signalWeak, opts: {}, bus: 'alarm' },
  { id: 'signalLost', fn: signalLost, opts: {}, bus: 'alarm' },
  { id: 'batteryLow', fn: batteryLow, opts: {}, bus: 'alarm' },
  { id: 'batteryCritical', fn: batteryCritical, opts: {}, bus: 'alarm' },
  { id: 'tick', fn: tick, opts: {}, bus: 'alarm' },
  { id: 'waveStart', fn: waveStart, opts: {}, bus: 'sfx' },
  { id: 'waveStartBoss', fn: waveStart, opts: { boss: true }, bus: 'sfx' },
  { id: 'waveClear', fn: waveClear, opts: {}, bus: 'sfx' },
  { id: 'scoreAdd', fn: scoreAdd, opts: { combo: 1 }, bus: 'sfx' },
  { id: 'scoreAddCombo8', fn: scoreAdd, opts: { combo: 8 }, bus: 'sfx' },
  { id: 'gameOver', fn: gameOver, opts: {}, bus: 'sfx' },
  { id: 'uiStart', fn: uiStart, opts: {}, bus: 'sfx' },
  { id: 'uiClick', fn: uiClick, opts: {}, bus: 'sfx' },
  { id: 'armBeeps', fn: armBeeps, opts: {}, bus: 'sfx' },
  { id: 'takeoff', fn: takeoff, opts: {}, bus: 'sfx' },
  { id: 'landed', fn: landed, opts: {}, bus: 'sfx' },
  { id: 'landedHard', fn: landed, opts: { speed: 7, quality: 0.1 }, bus: 'sfx' },
  { id: 'missionStart', fn: missionStart, opts: {}, bus: 'sting' },
  { id: 'missionPhase', fn: missionPhase, opts: {}, bus: 'sting' },
  { id: 'objectiveDone', fn: objectiveDone, opts: {}, bus: 'sting' },
  { id: 'objectiveFailed', fn: objectiveFailed, opts: {}, bus: 'sting' },
  { id: 'missionComplete', fn: missionComplete, opts: {}, bus: 'sting' },
  { id: 'missionFailed', fn: missionFailed, opts: {}, bus: 'sting' },
  { id: 'skillSparkle', fn: skillSparkle, opts: { points: 100 }, bus: 'sfx' },
  { id: 'skillSparkleBig', fn: skillSparkle, opts: { points: 800 }, bus: 'sfx' },
  { id: 'commsInfo', fn: commsChirp, opts: { kind: 'info', seed: 11, len: 40 }, bus: 'radio' },
  { id: 'commsWarn', fn: commsChirp, opts: { kind: 'warn', seed: 22, len: 40 }, bus: 'radio' },
  { id: 'commsGood', fn: commsChirp, opts: { kind: 'good', seed: 33, len: 40 }, bus: 'radio' },
  { id: 'commsBad', fn: commsChirp, opts: { kind: 'bad', seed: 44, len: 40 }, bus: 'radio' },
  { id: 'thunderClose', fn: thunder, opts: { distance: 250 }, bus: 'sfx' },
  { id: 'thunderMid', fn: thunder, opts: { distance: 900 }, bus: 'sfx' },
  { id: 'thunderFar', fn: thunder, opts: { distance: 2400 }, bus: 'sfx' },
  { id: 'lightningTick', fn: lightningTick, opts: {}, bus: 'static' },
  { id: 'lockOn', fn: lockOn, opts: {}, bus: 'alarm' },
  { id: 'ramDeflect', fn: ramDeflect, opts: {}, bus: 'sfx' },
  { id: 'enemyEscaped', fn: enemyEscaped, opts: {}, bus: 'sting' },
  { id: 'powerDown', fn: powerDown, opts: {}, bus: 'sfx' },
  { id: 'rechargeDone', fn: rechargeDone, opts: {}, bus: 'sfx' },
  { id: 'gateChime', fn: gateChime, opts: { index: 0 }, bus: 'sfx' },
  { id: 'gateChime4', fn: gateChime, opts: { index: 4 }, bus: 'sfx' },
  { id: 'powerUp', fn: powerUp, opts: {}, bus: 'sfx' },
  { id: 'scramble', fn: scramble, opts: {}, bus: 'alarm' },
  { id: 'nightfall', fn: nightfall, opts: {}, bus: 'sting' },
  { id: 'armFail', fn: armFail, opts: {}, bus: 'alarm' },
  { id: 'playerOut', fn: playerOut, opts: {}, bus: 'sting' },
  { id: 'flipped', fn: flipped, opts: {}, bus: 'sfx' },
  { id: 'signalRestored', fn: signalRestored, opts: {}, bus: 'alarm' },
  { id: 'objectiveTick', fn: objectiveTick, opts: {}, bus: 'sfx' },
  { id: 'enemyHit', fn: enemyHit, opts: {}, bus: 'sfx' },
  { id: 'hunterHit', fn: hunterHit, opts: {}, bus: 'sfx' },
  { id: 'bossPhase', fn: bossPhase, opts: {}, bus: 'sting' },
  { id: 'relocate', fn: relocate, opts: {}, bus: 'sfx' },
  { id: 'chargeCrackle', fn: chargeCrackle, opts: { seconds: 2 }, bus: 'sfx' },
  { id: 'bombrunWhistle', fn: bombrunWhistle, opts: {}, bus: 'sfx' },
  { id: 'splitChirp', fn: splitChirp, opts: {}, bus: 'sfx' },
  { id: 'boundaryBeep', fn: boundaryBeep, opts: { n: 2 }, bus: 'alarm' },
  { id: 'eliteSting', fn: eliteSting, opts: {}, bus: 'sting' },
  { id: 'lightningHit', fn: lightningHit, opts: {}, bus: 'sfx' },
  { id: 'raidSnarl', fn: raidSnarl, opts: {}, bus: 'sfx' },
  { id: 'heavyClank', fn: heavyClank, opts: {}, bus: 'sfx' },
  { id: 'bossExposed', fn: bossExposed, opts: {}, bus: 'sting' },
  { id: 'incoming', fn: incoming, opts: {}, bus: 'sfx' },
  { id: 'convoyHalt', fn: convoyHalt, opts: {}, bus: 'sfx' },
  { id: 'playerDisarmed', fn: playerDisarmed, opts: {}, bus: 'sfx' },
  { id: 'cricket', fn: cricket, opts: {}, bus: 'amb' },
  { id: 'owlCall', fn: owlCall, opts: {}, bus: 'amb' },
  { id: 'farBark', fn: farBark, opts: {}, bus: 'amb' },
  { id: 'chaffFwump', fn: chaffFwump, opts: { strength: 0.55 }, bus: 'sfx' },
  { id: 'tetherSnap', fn: tetherSnap, opts: {}, bus: 'sfx' },
  { id: 'tetherSnapCut', fn: tetherSnap, opts: { cut: true }, bus: 'sfx' },
  { id: 'tetherCharge', fn: tetherCharge, opts: { seconds: 1.2 }, bus: 'sfx' },
  { id: 'linkTink', fn: linkTink, opts: {}, bus: 'sfx' },
  { id: 'runnerSpoolDown', fn: runnerSpoolDown, opts: {}, bus: 'sfx' },
  { id: 'runnerAttack', fn: runnerAttack, opts: {}, bus: 'sfx' },
];
/** The content-round-2 one-shots (decoy, tether pair, runner). */
export const CONTENT2_SOUNDS = ['chaffFwump', 'tetherSnap', 'tetherSnapCut', 'tetherCharge', 'linkTink', 'runnerSpoolDown', 'runnerAttack'];
export const SOUND_BY_ID = Object.fromEntries(SOUNDS.map(s => [s.id, s]));
