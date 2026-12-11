// In-game HUD: one full-window 2D canvas drawn from live `game` state.
// Contract: docs/ARCHITECTURE.md. All colours / fonts / weights come from game.theme.hud.
// No three.js import: projection is done with the camera's matrices directly (zero allocation).
import { LAYOUT } from '../world/layout.js';
import { TUNING } from '../config.js';

const FALLBACK = {
  col: '#ffffff', enemy: '#ff5a4a', accent: '#ffd24a', warn: '#ffb020',
  font: '"Segoe UI", system-ui, sans-serif', weight: 600, lw: 1.5, glow: 0, outline: null, osd: false,
  panel: 'rgba(20,30,40,.35)',
};

const TYPES = {
  scout: { name: 'SCOUT', danger: 1.0, radar: 2.6 },
  kamikaze: { name: 'KAMIKAZE', danger: 1.6, radar: 3.4 },
  bomber: { name: 'BOMBER', danger: 1.4, radar: 4.2 },
  splitter: { name: 'SPLITTER', danger: 1.1, radar: 3.8 },
  swarmlet: { name: 'SWARM', danger: 0.45, radar: 1.8 },
  carrier: { name: 'CARRIER', danger: 1.8, radar: 8 },
  carrierPod: { name: 'POD', danger: 0.8, radar: 3 },
};
const SITE_IDS = ['village', 'plant', 'relay'];
const SITE_SHORT = { village: 'VILLAGE', plant: 'PLANT', relay: 'RELAY' };
const CAUSES = {
  ram: 'Wrecked in a collision', terrain: 'Crashed into terrain', building: 'Crashed into a structure',
  blast: 'Caught in a bomb blast', battery: 'Battery depleted', signal: 'Control signal lost', self: 'Self-destructed',
};

const CAP = 384;          // max enemies processed per frame
const LABELS = 12;        // max labelled brackets
const ARROWS = 6;         // max off-screen arrows
const RADAR_RANGE = 800;  // metres
const FAIL_FRACTION = 0.35;
const POPUPS = 24;
const TOASTS = 6;

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const KINDS = { info: 'col', good: 'good', warn: 'warn', bad: 'enemy' };

// ---- goggle OSD style (themes with hud.osd = true). Kept here so theme.js stays untouched. ----
// White monospace glyphs with a hard black outline; one restrained alert colour for hostile
// markers and critical warnings only.
const OSD_INK = 'rgba(0,0,0,.92)';
const OSD_HOT = '#f04c3c';
const OSD_DIM = 'rgba(244,244,244,.62)';
const OSD_EMPTY = 'rgba(255,255,255,.2)';
const OSD_PACK_MAH = 1300;          // fictional pack size for the consumed-capacity counter
const OSD_CELL_FULL = 4.2, OSD_CELL_EMPTY = 3.3;
const OSD_CARD = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const OSD_SITE = { village: 'VLG', plant: 'PWR', relay: 'RLY' };
const RAD2DEG = 57.29578, DEG2RAD = 0.0174533;
const pad2 = n => (n < 10 ? '0' : '') + n;
const mmss = t => { t = Math.max(0, Math.floor(t)); return pad2(Math.floor(t / 60)) + ':' + pad2(t % 60); };
const hhmmss = t => { t = Math.max(0, Math.floor(t)); return pad2(Math.floor(t / 3600)) + ':' + pad2(Math.floor(t / 60) % 60) + ':' + pad2(t % 60); };

export function createHud(game) {
  const canvas = document.createElement('canvas');
  canvas.className = 'fpv-hud';
  canvas.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:10;';
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');

  // ---- resolved theme (refreshed every frame, no allocation) ----
  const H = { ...FALLBACK };
  function readTheme() {
    const t = (game.theme && game.theme.hud) || FALLBACK;
    for (const k in FALLBACK) H[k] = t[k] !== undefined ? t[k] : FALLBACK[k];
    if (H.outline === undefined) H.outline = null;
    H.good = t.good || H.col;
  }

  // ---- layout state ----
  let W = 1, Hh = 1, dpr = 1, u = 1, cx = 0, cy = 0, fs = 16;
  let flashRed = null, flashWhite = null;
  let lastFontKey = '', curFont = '';

  // ---- dynamic state ----
  let clock = 0;
  let redFlash = 0, whiteFlash = 0;
  let lastCause = '';
  let nextBoss = false;
  let altitude = 0, pullUp = false, outOfBounds = false;
  // OSD-only readouts (derived here, not stored in game state)
  let flyTime = 0, mah = 0, lastBat = -1, latMs = 20, rssi = -50, latT = 0;
  const banner = { text: '', sub: '', t: 0, dur: 0, boss: false };
  const popups = [];
  for (let i = 0; i < POPUPS; i++) popups.push({ x: 0, y: 0, z: 0, text: '', sub: '', age: 99, combo: 1 });
  let popupHead = 0;
  const toasts = [];
  for (let i = 0; i < TOASTS; i++) toasts.push({ text: '', kind: 'info', age: 99 });
  let toastHead = 0;
  const warns = [];
  for (let i = 0; i < 10; i++) warns.push({ text: '', sub: '', color: '', blink: false });
  let nWarns = 0;
  // enemy scratch
  const eSX = new Float32Array(CAP), eSY = new Float32Array(CAP), eDist = new Float32Array(CAP);
  const eState = new Uint8Array(CAP); // 0 skip, 1 on-screen, 2 off-screen
  const eNear = new Uint8Array(CAP);
  const near = new Int32Array(LABELS);
  const arrowIdx = new Int32Array(ARROWS), arrowScore = new Float32Array(ARROWS);
  const arrowVX = new Float32Array(CAP), arrowVY = new Float32Array(CAP);
  let nNear = 0, nArrows = 0;
  // projection scratch
  let vx = 0, vy = 0, vz = 0, sx = 0, sy = 0, P0 = 1, P5 = 1;
  let M = null;
  let fwdX = 0, fwdZ = -1, hfov = 1.5;

  // ---- events ----
  const offs = [];
  const on = (n, f) => { if (game.events) offs.push(game.events.on(n, f)); };
  on('player:damaged', e => { redFlash = clamp01(Math.max(redFlash, 0.45 + (e && e.amount ? e.amount / 40 : 0))); });
  on('ram', () => { whiteFlash = 0.55; });
  on('player:destroyed', e => { lastCause = (e && e.cause) || ''; });
  on('player:launch', () => { lastCause = ''; flyTime = 0; mah = 0; lastBat = -1; });
  on('wave:countdown', e => { nextBoss = !!(e && e.boss); });
  on('wave:start', e => {
    const boss = !!(e && e.boss);
    setBanner(boss ? 'BOSS WAVE' : 'WAVE ' + (e && e.index != null ? e.index : ''), e && e.name ? String(e.name).toUpperCase() : '', 2.6, boss);
  });
  on('wave:clear', e => {
    let sub = '';
    if (e && e.integrity) {
      const i = e.integrity;
      sub = 'VILLAGE ' + Math.round((i.village || 0) * 100) + '%  PLANT ' + Math.round((i.plant || 0) * 100) + '%  RELAY ' + Math.round((i.relay || 0) * 100) + '%';
    }
    setBanner('WAVE CLEAR', sub, 2.8, false);
  });
  on('score:add', e => {
    if (!e) return;
    const p = popups[popupHead]; popupHead = (popupHead + 1) % POPUPS;
    if (e.pos) { p.x = e.pos.x; p.y = e.pos.y; p.z = e.pos.z; p.has = true; } else p.has = false;
    p.text = '+' + e.points; p.sub = e.label || ''; p.combo = e.combo || 1; p.age = 0;
  });
  on('site:critical', e => {
    const s = e && e.site; const nm = siteName(s);
    toast(nm + ' CRITICAL', 'bad');
  });
  on('ui:toast', e => { if (e) toast(e.text, e.kind); });
  on('game:start', () => {
    for (const p of popups) p.age = 99;
    for (const t of toasts) t.age = 99;
    banner.t = banner.dur = 0; redFlash = whiteFlash = 0; lastCause = '';
  });

  function siteName(id) {
    const s = layoutSites()[id];
    return String((s && s.name) || SITE_SHORT[id] || id || 'SITE').toUpperCase();
  }
  function layoutSites() { return (game.world && game.world.layout && game.world.layout.sites) || LAYOUT.sites; }
  function setBanner(text, sub, dur, boss) { banner.text = text; banner.sub = sub; banner.t = 0; banner.dur = dur; banner.boss = boss; }
  function toast(text, kind) {
    const t = toasts[toastHead]; toastHead = (toastHead + 1) % TOASTS;
    t.text = String(text == null ? '' : text).toUpperCase(); t.kind = kind || 'info'; t.age = 0;
  }

  // ---- sizing ----
  function resize() {
    W = window.innerWidth || 1280; Hh = window.innerHeight || 720;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(Hh * dpr);
    u = clamp(Hh / 720, 0.7, 2.4);
    cx = W / 2; cy = Hh / 2; fs = Math.max(11, Math.round(16 * u));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    flashRed = edgeGradient('255,40,30'); flashWhite = edgeGradient('255,255,255');
    lastFontKey = '';
  }
  function edgeGradient(rgb) {
    const g = ctx.createRadialGradient(cx, cy, Math.min(W, Hh) * 0.28, cx, cy, Math.hypot(cx, cy));
    g.addColorStop(0, 'rgba(' + rgb + ',0)'); g.addColorStop(0.6, 'rgba(' + rgb + ',.28)'); g.addColorStop(1, 'rgba(' + rgb + ',.85)');
    return g;
  }
  if (typeof window !== 'undefined') window.addEventListener('resize', resize);
  resize();

  // ---- drawing primitives ----
  function font(px) {
    const key = H.weight + '|' + H.font;
    if (key !== lastFontKey) { lastFontKey = key; fontCache.clear(); }
    let f = fontCache.get(px);
    if (!f) { f = H.weight + ' ' + px + 'px ' + H.font; fontCache.set(px, f); }
    if (f !== curFont) { curFont = f; ctx.font = f; }
  }
  const fontCache = new Map();

  function setGlow(c) {
    if (H.outline) { ctx.shadowBlur = 0; ctx.shadowOffsetX = ctx.shadowOffsetY = 0; return; }
    if (H.glow) { ctx.shadowColor = c; ctx.shadowBlur = H.glow * Math.sqrt(u); ctx.shadowOffsetX = ctx.shadowOffsetY = 0; }
    else if (H.osd) { ctx.shadowColor = 'rgba(0,0,0,.9)'; ctx.shadowBlur = 0; ctx.shadowOffsetX = ctx.shadowOffsetY = 1.5 * u; }
    else { ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 3 * u; ctx.shadowOffsetX = ctx.shadowOffsetY = 0; }
  }
  function plain() { ctx.shadowBlur = 0; ctx.shadowOffsetX = ctx.shadowOffsetY = 0; }
  const lwu = () => H.lw * (0.6 + 0.4 * u);

  function text(str, x, y, c, align, px) {
    font(px || fs);
    ctx.textAlign = align || 'left';
    if (H.outline) {
      ctx.shadowBlur = 0; ctx.shadowOffsetX = ctx.shadowOffsetY = 0;
      ctx.strokeStyle = H.outline; ctx.lineWidth = Math.max(3, 4.5 * u); ctx.strokeText(str, x, y);
    }
    setGlow(c); ctx.fillStyle = c; ctx.fillText(str, x, y);
  }
  function stk(c, lw) {
    lw = lw || lwu();
    if (H.outline) { plain(); ctx.strokeStyle = H.outline; ctx.lineWidth = lw + 4 * u; ctx.stroke(); }
    setGlow(c); ctx.strokeStyle = c; ctx.lineWidth = lw; ctx.stroke();
  }
  function fil(c) {
    if (H.outline) { plain(); ctx.strokeStyle = H.outline; ctx.lineWidth = 3 * u; ctx.stroke(); }
    setGlow(c); ctx.fillStyle = c; ctx.fill();
  }
  function rect(x, y, w, h, c) { setGlow(c); ctx.fillStyle = c; ctx.fillRect(x, y, w, h); }

  /** Horizontal meter. Non-OSD: outlined box with fill. OSD: segmented blocks. */
  function bar(x, y, w, h, v, c, tick) {
    v = clamp01(v);
    if (H.osd) {
      const N = 12, gap = 2 * u, seg = (w - gap * (N - 1)) / N, filled = Math.ceil(v * N - 1e-6);
      for (let i = 0; i < N; i++) rect(x + i * (seg + gap), y, seg, h, i < filled ? c : 'rgba(255,255,255,.16)');
    } else {
      plain(); ctx.fillStyle = H.panel; ctx.fillRect(x, y, w, h);
      const inset = Math.max(1.5, 2 * u * (H.outline ? 1 : 0.8));
      ctx.beginPath(); ctx.rect(x, y, w, h); stk(H.col, Math.min(lwu(), 2.5 * u));
      if (v > 0.005) rect(x + inset, y + inset, (w - inset * 2) * v, h - inset * 2, c);
    }
    if (tick != null) {
      ctx.beginPath(); const tx = x + w * tick; ctx.moveTo(tx, y - 3 * u); ctx.lineTo(tx, y + h + 3 * u); stk(H.warn, Math.max(1.5, 2 * u));
    }
    plain();
  }

  // ---- projection ----
  function view(x, y, z) {
    vx = M[0] * x + M[4] * y + M[8] * z + M[12];
    vy = M[1] * x + M[5] * y + M[9] * z + M[13];
    vz = M[2] * x + M[6] * y + M[10] * z + M[14];
  }
  function toScreen() { const k = 1 / -vz; sx = (vx * P0 * k * 0.5 + 0.5) * W; sy = (-vy * P5 * k * 0.5 + 0.5) * Hh; }

  // ---- per-frame model update ----
  function update(dt) {
    if (!(dt > 0)) dt = 0;
    clock += dt;
    redFlash = Math.max(0, redFlash - dt * 2.2);
    whiteFlash = Math.max(0, whiteFlash - dt * 4);
    if (banner.dur > 0) { banner.t += dt; if (banner.t >= banner.dur) banner.dur = 0; }
    for (let i = 0; i < POPUPS; i++) popups[i].age += dt;
    for (let i = 0; i < TOASTS; i++) toasts[i].age += dt;

    const pl = game.player;
    // OSD flight timer, consumed capacity, link readouts
    if (pl && (pl.state === 'flying' || pl.state === 'launching')) {
      flyTime += dt;
      const b = pl.battery == null ? 1 : pl.battery;
      if (lastBat >= 0 && b < lastBat) mah += (lastBat - b) * OSD_PACK_MAH;
      lastBat = b;
    }
    latT -= dt;
    if (latT <= 0) {
      latT = 0.3;
      const q = pl && pl.signal != null ? clamp01(pl.signal) : 1, l = 1 - q;
      const jit = 0.5 + 0.5 * Math.sin(clock * 7.3) * Math.cos(clock * 2.9);
      latMs = Math.round(18 + l * l * 120 + jit * (3 + l * 40));
      rssi = Math.round(-42 - l * 58 - jit * 3);
    }

    // terrain proximity / bounds
    pullUp = false; outOfBounds = false; altitude = 0;
    if (pl && pl.pos && game.world && game.world.heightAt && (pl.state === 'flying' || pl.state === 'launching')) {
      const hAt = game.world.heightAt, p = pl.pos, v = pl.vel;
      const ground = hAt(p.x, p.z);
      altitude = p.y - ground;
      const spd = v ? Math.hypot(v.x, v.y, v.z) : 0;
      if (v && spd > 12 && pl.state === 'flying') {
        const ahead = hAt(p.x + v.x * 1.1, p.z + v.z * 1.1);
        const futureAlt = p.y + v.y * 1.1 - ahead;
        pullUp = (altitude < 16 && v.y < 2) || futureAlt < 5 || (v.y < -8 && altitude / -v.y < 1.6);
        const lim = (game.world.layout && game.world.layout.playRadius) || LAYOUT.playRadius;
        outOfBounds = Math.hypot(p.x, p.z) > lim - 40;
      }
    }
  }

  // ---- main draw ----
  function draw() {
    const hidden = !api.visible || game.state === 'menu';
    if (hidden) {
      if (!api.wasHidden) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height); api.wasHidden = true; }
      return;
    }
    api.wasHidden = false;
    if (canvas.width !== Math.round(W * dpr) || (window.innerHeight || 0) !== Hh) resize();
    readTheme();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, Hh);
    ctx.save();
    ctx.textBaseline = 'middle'; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    curFont = ''; // ctx.save/restore resets font

    // camera matrices
    const cam = game.camera;
    M = null;
    if (cam && cam.matrixWorld && cam.matrixWorldInverse && cam.projectionMatrix) {
      cam.updateMatrixWorld();
      cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
      M = cam.matrixWorldInverse.elements;
      P0 = cam.projectionMatrix.elements[0]; P5 = cam.projectionMatrix.elements[5];
      const e = cam.matrixWorld.elements;
      fwdX = -e[8]; fwdZ = -e[10];
      hfov = 2 * Math.atan(1 / P0);
    } else if (game.player && game.player.flight && game.player.flight.forward) {
      fwdX = game.player.flight.forward.x; fwdZ = game.player.flight.forward.z;
    }
    let fl = Math.hypot(fwdX, fwdZ);
    if (fl < 0.05 && M) { const e = cam.matrixWorld.elements; fwdX = e[4]; fwdZ = e[6]; fl = Math.hypot(fwdX, fwdZ); }
    if (fl > 1e-4) { fwdX /= fl; fwdZ /= fl; } else { fwdX = 0; fwdZ = -1; }

    const pl = game.player;
    const pstate = pl ? pl.state : 'flying';
    const piloting = !pl || pstate === 'flying' || pstate === 'launching';
    const sys = game.systems || {};

    if (whiteFlash > 0.01) { ctx.globalAlpha = whiteFlash; ctx.fillStyle = flashWhite; ctx.fillRect(0, 0, W, Hh); ctx.globalAlpha = 1; }
    if (redFlash > 0.01) { ctx.globalAlpha = Math.min(1, redFlash); ctx.fillStyle = flashRed; ctx.fillRect(0, 0, W, Hh); ctx.globalAlpha = 1; }

    if (H.osd) { drawOSD(pl, pstate, piloting, sys); ctx.restore(); return; }

    if (piloting && M) {
      drawEnemies();
      drawFlightPath();
    }
    if (piloting) drawReticle();
    drawScoreBlock(sys);
    drawTopCentre(sys);
    if (piloting) drawGauges(pl);
    drawRadar(pl, sys);
    if (pstate !== 'selecting') { drawPopups(); buildWarnings(pl, sys); drawWarnings(); drawBanner(sys); }
    if (pl && pstate === 'selecting') drawSelect(pl, sys);
    else if (pl && pstate === 'launching') drawLaunching();
    ctx.restore();
  }

  // ---------------------------------------------------------------- reticle
  function drawReticle() {
    const r = 15 * u;
    ctx.beginPath();
    if (H.osd) {
      ctx.moveTo(cx - 14 * u, cy); ctx.lineTo(cx - 5 * u, cy); ctx.moveTo(cx + 5 * u, cy); ctx.lineTo(cx + 14 * u, cy);
      ctx.moveTo(cx, cy - 14 * u); ctx.lineTo(cx, cy - 5 * u); ctx.moveTo(cx, cy + 5 * u); ctx.lineTo(cx, cy + 14 * u);
      stk(H.col, Math.max(2, 2 * u));
    } else {
      ctx.arc(cx, cy, r, 0, 6.2832); stk(H.col);
      ctx.beginPath();
      for (let i = 0; i < 4; i++) { const a = i * 1.5708; ctx.moveTo(cx + Math.cos(a) * (r + 5 * u), cy + Math.sin(a) * (r + 5 * u)); ctx.lineTo(cx + Math.cos(a) * (r + 12 * u), cy + Math.sin(a) * (r + 12 * u)); }
      stk(H.col);
      ctx.beginPath(); ctx.arc(cx, cy, 2 * u, 0, 6.2832); stk(H.accent, 2 * u);
    }
    plain();
  }

  function drawFlightPath() {
    const pl = game.player;
    if (!pl || !pl.vel || pl.state !== 'flying') return;
    const v = pl.vel;
    const spd = Math.hypot(v.x, v.y, v.z);
    if (spd < 4) return;
    // direction only: rotate velocity into view space (w = 0)
    const dx = M[0] * v.x + M[4] * v.y + M[8] * v.z, dy = M[1] * v.x + M[5] * v.y + M[9] * v.z, dz = M[2] * v.x + M[6] * v.y + M[10] * v.z;
    if (dz > -0.01 * spd) return; // moving sideways/backwards relative to view
    const k = 1 / -dz;
    const fx = (dx * P0 * k * 0.5 + 0.5) * W, fy = (-dy * P5 * k * 0.5 + 0.5) * Hh;
    if (Math.hypot(fx - cx, fy - cy) < 9 * u) return;
    if (fx < 0 || fx > W || fy < 0 || fy > Hh) return;
    const r = 7 * u;
    ctx.beginPath(); ctx.arc(fx, fy, r, 0, 6.2832);
    ctx.moveTo(fx - r - 8 * u, fy); ctx.lineTo(fx - r, fy); ctx.moveTo(fx + r, fy); ctx.lineTo(fx + r + 8 * u, fy); ctx.moveTo(fx, fy - r); ctx.lineTo(fx, fy - r - 7 * u);
    if (H.osd) ol(H.col, Math.max(1.3, 1.3 * u)); else stk(H.accent, Math.max(1.5, lwu() * 0.9));
    plain();
  }

  // ---------------------------------------------------------------- enemies
  function typeOf(e) { return TYPES[e.type] || TYPES.scout; }
  function nameOf(e) {
    const t = TYPES[e.type]; if (t) return t.name;
    return String((e.def && e.def.name) || e.type || 'ENEMY').toUpperCase();
  }

  function drawEnemies() {
    const en = game.enemies, list = en && en.list;
    nNear = 0; nArrows = 0;
    if (!list || !list.length) return;
    const pl = game.player, pp = pl && pl.pos;
    const n = Math.min(list.length, CAP);
    const margin = 14 * u;
    for (let i = 0; i < n; i++) {
      const e = list[i];
      eState[i] = 0; eNear[i] = 0;
      if (!e || !e.pos || e.alive === false) continue;
      view(e.pos.x, e.pos.y, e.pos.z);
      const d = Math.sqrt(vx * vx + vy * vy + vz * vz);
      eDist[i] = d;
      const isPod = e.type === 'carrierPod';
      if (vz < -0.5) {
        toScreen();
        if (sx > margin && sx < W - margin && sy > margin && sy < Hh - margin) {
          eSX[i] = sx; eSY[i] = sy; eState[i] = 1;
          if ((!isPod && e.type !== 'swarmlet') || e.isBoss) insertNear(i, e);
          continue;
        }
      }
      eState[i] = 2; arrowVX[i] = vx; arrowVY[i] = vy;
      // danger score for off-screen ranking
      let dt = d;
      if (e.target && e.target.pos) {
        const tp = e.target.pos, dx = e.pos.x - tp.x, dy = e.pos.y - tp.y, dz = e.pos.z - tp.z;
        dt = Math.sqrt(dx * dx + dy * dy + dz * dz);
      }
      const score = typeOf(e).danger * (1 / (1 + dt / 220) + 0.35 / (1 + d / 350)) * (e.isBoss ? 1.5 : 1);
      insertArrow(i, score);
    }
    const lockE = game.combat && game.combat.lock;
    // minor markers for on-screen enemies that are not labelled
    for (let i = 0; i < n; i++) {
      if (eState[i] !== 1 || eNear[i]) continue;
      const e = list[i];
      drawBracketSmall(eSX[i], eSY[i], eDist[i], e === lockE);
    }
    // labelled brackets, farthest first so near ones sit on top
    for (let k = nNear - 1; k >= 0; k--) {
      const i = near[k], e = list[i];
      drawBracket(e, i, e === lockE, pp);
    }
    if (lockE && lockE.alive !== false) {
      const li = list.indexOf(lockE);
      if (li < 0 || li >= CAP || !eNear[li]) { // locked but not already drawn labelled (e.g. beyond label cap)
        if (li >= 0 && li < CAP && eState[li] === 1) drawBracket(lockE, li, true, pp);
      }
    }
    // boss pointer & off-screen arrows
    for (let k = 0; k < nArrows; k++) drawArrow(list[arrowIdx[k]], arrowIdx[k], k);
    plain();
  }

  function insertNear(i, e) {
    const d = eDist[i];
    let p = nNear;
    if (p === LABELS) { if (d >= eDist[near[LABELS - 1]]) return; p = LABELS - 1; eNear[near[LABELS - 1]] = 0; } else nNear++;
    while (p > 0 && eDist[near[p - 1]] > d) { near[p] = near[p - 1]; p--; }
    near[p] = i; eNear[i] = 1;
    // swarmlets only get labels if there is room left (they sort by distance anyway)
  }
  function insertArrow(i, score) {
    let p = nArrows;
    if (p === ARROWS) { if (score <= arrowScore[ARROWS - 1]) return; p = ARROWS - 1; } else nArrows++;
    while (p > 0 && arrowScore[p - 1] < score) { arrowScore[p] = arrowScore[p - 1]; arrowIdx[p] = arrowIdx[p - 1]; p--; }
    arrowScore[p] = score; arrowIdx[p] = i;
  }

  function bracketPath(x, y, s, diamond) {
    ctx.beginPath();
    if (diamond) { ctx.moveTo(x, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s, y); ctx.closePath(); }
    else {
      const q = s * 0.45;
      for (let a = -1; a <= 1; a += 2) for (let b = -1; b <= 1; b += 2) {
        ctx.moveTo(x + a * s, y + b * (s - q)); ctx.lineTo(x + a * s, y + b * s); ctx.lineTo(x + a * (s - q), y + b * s);
      }
    }
  }
  const diamondStyle = () => !H.osd && !H.outline;

  function drawBracketSmall(x, y, d, locked) {
    if (H.osd) { osdBracketSmall(x, y, d); return; }
    const a = 0.85 * (1 - smooth(500, 1300, d) * 0.6);
    ctx.globalAlpha = a;
    const s = clamp(2600 / d, 5, 12) * u;
    bracketPath(x, y, s, diamondStyle());
    stk(H.enemy, Math.max(1.2, lwu() * 0.7));
    ctx.globalAlpha = 1; plain();
  }

  function drawBracket(e, i, locked, pp) {
    if (H.osd) { osdBracket(e, i, locked, pp); return; }
    const x = eSX[i], y = eSY[i], d = eDist[i];
    const boss = e.isBoss && e.type !== 'carrierPod';
    const pod = e.type === 'carrierPod';
    const rad = (e.radius || 1) * P5 / d * Hh * 0.5;
    let s = clamp(rad * 1.7, 11 * u, 30 * u);
    if (boss) s = clamp(rad * 1.2, 26 * u, 80 * u);
    if (locked) s = Math.max(s, 24 * u) * 1.25;
    const fade = locked ? 1 : 1 - smooth(450, 1500, d) * 0.65;
    ctx.globalAlpha = fade;
    const col = H.enemy;
    bracketPath(x, y, s, diamondStyle() || boss);
    if (locked) {
      stk(col, lwu() + 1 * u);
      ctx.beginPath(); ctx.arc(x, y, s + 8 * u, 0, 6.2832); stk(H.accent, lwu());
    } else stk(col, lwu());
    if (boss) { ctx.beginPath(); ctx.arc(x, y, s * 1.25, 0, 6.2832); stk(H.accent, lwu() * 0.8); }
    // label
    const small = fs * (pod ? 0.8 : 0.9);
    const lx = x + s + 7 * u, ly = locked ? y - s * 0.5 : y;
    const nm = boss ? 'CARRIER CORE' : nameOf(e);
    text(nm + ' ' + Math.round(d) + 'm', lx, ly, col, 'left', Math.round(small));
    if (locked) {
      // closing speed along the line of sight
      let closing = 0;
      if (pp && e.vel && game.player.vel) {
        const pv = game.player.vel, ev = e.vel;
        const dx = e.pos.x - pp.x, dy = e.pos.y - pp.y, dz = e.pos.z - pp.z, dl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        closing = -((ev.x - pv.x) * dx + (ev.y - pv.y) * dy + (ev.z - pv.z) * dz) / dl;
      }
      const minSpd = game.combat && game.combat.ramMinSpeed;
      const own = game.player.vel ? Math.hypot(game.player.vel.x, game.player.vel.y, game.player.vel.z) : 0;
      // a ram needs either our own speed or the closing speed above the threshold
      const slow = minSpd != null && closing < minSpd && own < minSpd;
      text('CLOSING ' + Math.max(0, Math.round(closing)) + ' m/s', lx, ly + small * 1.25, slow ? H.warn : H.good, 'left', Math.round(small * 0.95));
      text(H.osd ? '>> RAM <<' : (slow ? 'TOO SLOW' : 'RAM!'), x, y + s + 17 * u + (e.maxHp > 1 ? 9 * u : 0), slow ? H.warn : H.accent, 'center', Math.round(fs * 1.1));
    }
    // hp pips
    if (e.maxHp > 1 && !boss) {
      const pw = 6 * u, gap = 3 * u, tot = e.maxHp * pw + (e.maxHp - 1) * gap, py = y + s + 8 * u;
      for (let k = 0; k < e.maxHp && k < 8; k++) {
        const px = x - tot / 2 + k * (pw + gap);
        if (k < e.hp) rect(px, py, pw, pw, H.enemy); else { ctx.beginPath(); ctx.rect(px, py, pw, pw); stk(H.enemy, 1.2 * u); }
      }
      plain();
    }
    ctx.globalAlpha = 1; plain();
  }

  function drawArrow(e, i, rank) {
    if (H.osd) { osdArrow(e, i, rank); return; }
    let ax = arrowVX[i], ay = -arrowVY[i];
    let l = Math.hypot(ax, ay);
    if (l < 1e-3) { ax = 0; ay = 1; l = 1; } // directly behind: point down
    ax /= l; ay /= l;
    const urg = clamp01(arrowScore[rank] * 1.4);
    const rx = W * 0.3, ry = Hh * 0.3;
    const px = cx + ax * rx, py = cy + ay * ry;
    const ang = Math.atan2(ay * ry, ax * rx);
    const size = (9 + urg * 13) * u * (e.isBoss ? 1.3 : 1);
    ctx.save();
    ctx.translate(px, py); ctx.rotate(ang);
    const pulse = urg > 0.75 ? 0.65 + 0.35 * Math.sin(clock * 12) : 1;
    ctx.globalAlpha = (0.55 + urg * 0.45) * pulse;
    ctx.beginPath(); ctx.moveTo(size, 0); ctx.lineTo(-size * 0.7, -size * 0.75); ctx.lineTo(-size * 0.3, 0); ctx.lineTo(-size * 0.7, size * 0.75); ctx.closePath();
    fil(H.enemy);
    ctx.restore();
    ctx.globalAlpha = (0.6 + urg * 0.4) * pulse;
    if (rank < 3) {
      const tx = px - ax * (size + 14 * u), ty = py - ay * (size + 8 * u);
      text(Math.round(eDist[i]) + 'm', clamp(tx, 30 * u, W - 30 * u), clamp(ty, 20 * u, Hh - 20 * u), H.enemy, 'center', Math.round(fs * 0.8));
    }
    ctx.globalAlpha = 1; plain();
  }

  // ---------------------------------------------------------------- score
  function drawScoreBlock(sys) {
    const sc = sys.score; if (!sc) return;
    const x = 22 * u, y = 26 * u;
    text('SCORE ' + fmt(sc.score || 0), x, y, H.col, 'left', Math.round(fs * 1.25));
    text('KILLS ' + (sc.kills || 0), x, y + 24 * u, H.col, 'left', Math.round(fs * 0.9));
    const combo = sc.combo || 1;
    if (combo > 1) {
      const cy2 = y + 50 * u;
      text('x' + (Number.isInteger(combo) ? combo : combo.toFixed(1)) + ' COMBO', x, cy2, H.accent, 'left', Math.round(fs * 1.1));
      const bw = 110 * u, by = cy2 + 13 * u, v = clamp01(sc.comboTimer == null ? 1 : sc.comboTimer);
      plain(); ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(x, by, bw, 5 * u);
      rect(x, by, bw * v, 5 * u, v < 0.25 && Math.floor(clock * 8) % 2 ? H.enemy : H.accent); plain();
    }
  }
  const fmt = n => { n = Math.round(n); const s = String(n); return n < 1000 ? s : n < 1000000 ? s.slice(0, -3) + ',' + s.slice(-3) : s.slice(0, -6) + ',' + s.slice(-6, -3) + ',' + s.slice(-3); };

  function drawPopups() {
    if (!M) return;
    for (let i = 0; i < POPUPS; i++) {
      const p = popups[i];
      if (p.age > 1.4) continue;
      let x, y;
      if (p.has) {
        view(p.x, p.y, p.z);
        if (vz > -0.5) continue;
        toScreen(); x = sx; y = sy;
      } else { x = cx; y = cy - 80 * u; }
      y -= (p.age * 46 + Math.sqrt(p.age) * 10) * u;
      const a = p.age < 0.15 ? p.age / 0.15 : 1 - smooth(0.7, 1.4, p.age);
      const pop = 1 + Math.max(0, 0.35 - p.age * 1.4);
      ctx.globalAlpha = a;
      const tf = H.osd ? ot : text;
      tf(p.text, x, y, p.combo > 1 ? H.accent : H.col, 'center', Math.round(fs * (H.osd ? 1.1 : 1.35 * pop)));
      if (p.sub) tf(p.combo > 1 ? p.sub + (H.osd ? ' X' : ' x') + p.combo : p.sub, x, y + 17 * u, H.col, 'center', Math.round(fs * (H.osd ? 0.68 : 0.8)));
      ctx.globalAlpha = 1;
    }
    plain();
  }

  // ---------------------------------------------------------------- top centre
  function drawTopCentre(sys) {
    const wv = sys.waves, def = sys.defense;
    let line = '';
    if (wv && wv.index > 0) {
      if (wv.state === 'countdown' && wv.countdown > 0) line = 'NEXT WAVE ' + Math.ceil(wv.countdown) + 's';
      else line = (wv.current && wv.current.boss ? 'BOSS WAVE ' : 'WAVE ') + wv.index + (wv.remaining != null ? '  /  ' + wv.remaining + ' LEFT' : '');
    }
    if (line) text(line, cx, 22 * u, H.col, 'center', Math.round(fs * 1.1));
    if (!def || !def.sites) return;
    const bw = 118 * u, gap = 24 * u, total = bw * 3 + gap * 2, x0 = cx - total / 2, by = 50 * u, bh = 10 * u;
    for (let i = 0; i < 3; i++) {
      const id = SITE_IDS[i], s = def.sites[id]; if (!s) continue;
      const x = x0 + i * (bw + gap), v = clamp01(s.integrity == null ? 1 : s.integrity);
      const flash = s.underAttack && Math.floor(clock * 5) % 2 === 0;
      const c = v < FAIL_FRACTION ? H.enemy : v < 0.6 ? H.warn : H.col;
      text(SITE_SHORT[id], x, 38 * u, flash ? H.enemy : H.col, 'left', Math.round(fs * 0.8));
      text(Math.round(v * 100) + '%', x + bw, 38 * u, flash ? H.enemy : c, 'right', Math.round(fs * 0.8));
      bar(x, by, bw, bh, v, flash ? H.enemy : c, id === 'relay' ? null : FAIL_FRACTION);
    }
    drawBossBar(by + bh + 22 * u);
  }

  function drawBossBar(y) {
    const list = game.enemies && game.enemies.list;
    if (!list) return;
    let boss = null;
    const n = Math.min(list.length, CAP);
    for (let i = 0; i < n; i++) { const e = list[i]; if (e && e.isBoss && e.type !== 'carrierPod' && e.alive !== false) { boss = e; break; } }
    if (!boss) return;
    const w = 340 * u, x = cx - w / 2, h = 12 * u;
    text('CARRIER', x, y - 2 * u, H.enemy, 'left', Math.round(fs * 0.85));
    // pods
    let pods = 0, podsAlive = 0;
    for (let i = 0; i < n; i++) { const e = list[i]; if (e && e.type === 'carrierPod' && (e.parent === boss || !e.parent)) { pods++; if (e.alive !== false && e.hp > 0) podsAlive++; } }
    if (boss.pods && boss.pods.length) { pods = boss.pods.length; podsAlive = 0; for (const p of boss.pods) if (p.hp > 0) podsAlive++; }
    const podTotal = Math.max(pods, boss.podCount || 4);
    const pw = 9 * u, gp = 4 * u;
    for (let k = 0; k < podTotal; k++) {
      const px = x + w - (podTotal - k) * (pw + gp) + gp, py = y - 8 * u;
      if (k < podsAlive) rect(px, py, pw, pw, H.enemy); else { ctx.beginPath(); ctx.rect(px, py, pw, pw); stk(H.enemy, 1.3 * u); }
    }
    if (podTotal) text(podsAlive > 0 ? 'PODS' : 'CORE EXPOSED', x + w - podTotal * (pw + gp) - 4 * u, y - 2 * u, podsAlive > 0 ? H.col : H.accent, 'right', Math.round(fs * 0.75));
    const v = clamp01(boss.hp / (boss.maxHp || 1));
    bar(x, y + 6 * u, w, h, v, podsAlive > 0 ? H.warn : H.enemy);
    plain();
  }

  // ---------------------------------------------------------------- bottom-left gauges
  function drawGauges(pl) {
    if (!pl) return;
    const x = 22 * u, bw = 140 * u, bh = 12 * u, lh = 24 * u, lx = x + 70 * u;
    let y = Hh - 22 * u - lh * 4;
    const blink = Math.floor(clock * 4) % 2 === 0;
    const small = Math.round(fs * 0.88);
    // battery
    const bat = pl.battery == null ? 1 : pl.battery;
    let bc = H.col; if (bat < 0.25) bc = H.warn; if (bat < 0.1) bc = blink ? H.enemy : H.warn;
    text(H.osd ? 'BAT' : 'BATTERY', x, y, bat < 0.25 && blink ? bc : H.col, 'left', small);
    bar(lx, y - bh / 2, bw, bh, bat, bc); text(Math.round(bat * 100) + '%', lx + bw + 8 * u, y, bc, 'left', small);
    y += lh;
    // signal
    const sg = pl.signal == null ? 1 : pl.signal;
    text(H.osd ? 'RSSI' : 'SIGNAL', x, y, H.col, 'left', small);
    const n = sg <= 0.01 ? 0 : Math.max(1, Math.ceil(sg * 5 - 1e-6));
    const sc2 = sg < 0.2 ? (blink ? H.enemy : H.warn) : sg < 0.45 ? H.warn : H.col;
    for (let i = 0; i < 5; i++) {
      const bh2 = (4 + i * 3.2) * u; rect(lx + i * 12 * u, y + 7 * u - bh2, 8 * u, bh2, i < n ? sc2 : 'rgba(128,128,128,.4)');
    }
    plain();
    y += lh;
    // hull
    const hull = pl.maxHull ? pl.hull / pl.maxHull : 1;
    text('HULL', x, y, H.col, 'left', small);
    bar(lx, y - bh / 2, bw, bh, hull, hull < 0.3 ? H.enemy : H.col);
    y += lh;
    // boost
    const bo = pl.boost == null ? 1 : pl.boost;
    text('BOOST', x, y, pl.boosting ? H.accent : H.col, 'left', small);
    bar(lx, y - bh / 2, bw, bh, bo, H.accent);
    y += lh;
    // speed / altitude
    const spd = pl.speed != null ? pl.speed : (pl.vel ? Math.hypot(pl.vel.x, pl.vel.y, pl.vel.z) : 0);
    text(H.osd ? 'SPD ' + Math.round(spd * 3.6) + ' KM/H   ALT ' + Math.round(altitude) + ' M' : Math.round(spd * 3.6) + ' km/h    ALT ' + Math.round(altitude) + ' m', x, y, H.col, 'left', Math.round(fs * 1.0));
    plain();
  }

  // ---------------------------------------------------------------- radar
  function drawRadar(pl, sys) {
    const R = 64 * u, rx = W - R - 26 * u, ry = Hh - R - 26 * u;
    const pp = pl && pl.pos; if (!pp) return;
    const rightX = -fwdZ, rightZ = fwdX;
    // disc
    ctx.beginPath(); ctx.arc(rx, ry, R, 0, 6.2832); plain(); ctx.fillStyle = H.panel; ctx.fill(); stk(H.col);
    // range rings + crosshair
    ctx.beginPath(); ctx.arc(rx, ry, R / 3, 0, 6.2832); ctx.moveTo(rx + R * 2 / 3, ry); ctx.arc(rx, ry, R * 2 / 3, 0, 6.2832);
    ctx.moveTo(rx, ry - R); ctx.lineTo(rx, ry + R); ctx.moveTo(rx - R, ry); ctx.lineTo(rx + R, ry);
    ctx.globalAlpha = 0.35; ctx.strokeStyle = H.col; ctx.lineWidth = Math.max(1, u); plain(); ctx.stroke(); ctx.globalAlpha = 1;
    // fov wedge
    if (M) {
      const hf = hfov / 2; ctx.beginPath(); ctx.moveTo(rx, ry);
      ctx.lineTo(rx - Math.sin(hf) * R, ry - Math.cos(hf) * R); ctx.moveTo(rx, ry); ctx.lineTo(rx + Math.sin(hf) * R, ry - Math.cos(hf) * R);
      ctx.globalAlpha = 0.5; ctx.strokeStyle = H.col; ctx.lineWidth = Math.max(1, u); ctx.stroke(); ctx.globalAlpha = 1;
    }
    // north tick
    text('N', rx - fwdX * (R + 9 * u), ry + fwdZ * (R + 9 * u), H.col, 'center', Math.round(fs * 0.7));
    // pads
    const pads = game.world && game.world.pads;
    if (pads) {
      ctx.beginPath();
      for (let i = 0; i < pads.length; i++) {
        const p = pads[i]; if (!p.pos) continue;
        radarXY(p.pos.x - pp.x, p.pos.z - pp.z, rightX, rightZ, R, 0.92);
        ctx.moveTo(rx + rpx - 3 * u, ry + rpy); ctx.lineTo(rx + rpx + 3 * u, ry + rpy); ctx.moveTo(rx + rpx, ry + rpy - 3 * u); ctx.lineTo(rx + rpx, ry + rpy + 3 * u);
      }
      ctx.globalAlpha = 0.8; stk(H.col, Math.max(1.2, 1.4 * u)); ctx.globalAlpha = 1;
    }
    // sites
    const ls = layoutSites(), ds = sys.defense && sys.defense.sites;
    for (let i = 0; i < 3; i++) {
      const id = SITE_IDS[i], s = ls[id]; if (!s) continue;
      radarXY(s.x - pp.x, s.z - pp.z, rightX, rightZ, R, 0.9);
      const st = ds && ds[id], v = st ? st.integrity : 1;
      const flash = st && st.underAttack && Math.floor(clock * 5) % 2 === 0;
      const c = flash ? H.enemy : v < FAIL_FRACTION ? H.enemy : v < 0.6 ? H.warn : H.col;
      const sz = 4.2 * u;
      ctx.beginPath(); ctx.rect(rx + rpx - sz, ry + rpy - sz, sz * 2, sz * 2); fil(c);
      text(id === 'village' ? 'V' : id === 'plant' ? 'P' : 'R', rx + rpx, ry + rpy + 0.5 * u, H.outline ? H.col : '#101418', 'center', Math.round(fs * 0.62));
    }
    plain();
    // enemies
    const list = game.enemies && game.enemies.list;
    let beyond = 0;
    if (list) {
      const n = Math.min(list.length, CAP);
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < n; i++) {
          const e = list[i]; if (!e || !e.pos || e.alive === false) continue;
          const dx = e.pos.x - pp.x, dz = e.pos.z - pp.z, d2 = dx * dx + dz * dz;
          const out = d2 > RADAR_RANGE * RADAR_RANGE;
          if ((pass === 0) === (e.isBoss || e.type === 'kamikaze' || e.type === 'bomber')) continue;
          if (out) { if (pass === 1) beyond++; if (!(e.isBoss) && e.type === 'swarmlet') continue; }
          radarXY(dx, dz, rightX, rightZ, R, out ? 1.0 : 0.96);
          const t = typeOf(e);
          const c = e.type === 'kamikaze' ? H.warn : H.enemy;
          const sz = t.radar * u * (out ? 0.8 : 1);
          if (out) ctx.globalAlpha = 0.55;
          if (e.isBoss && e.type !== 'carrierPod') {
            ctx.beginPath(); ctx.arc(rx + rpx, ry + rpy, sz, 0, 6.2832); fil(c);
            ctx.beginPath(); ctx.arc(rx + rpx, ry + rpy, sz + 3 * u, 0, 6.2832); stk(c, Math.max(1.2, u));
          } else if (e.type === 'kamikaze') {
            const X = rx + rpx, Y = ry + rpy; ctx.beginPath(); ctx.moveTo(X, Y - sz); ctx.lineTo(X + sz, Y + sz); ctx.lineTo(X - sz, Y + sz); ctx.closePath(); fil(c);
          } else if (e.type === 'bomber' || e.type === 'splitter') {
            ctx.beginPath(); ctx.rect(rx + rpx - sz * 0.8, ry + rpy - sz * 0.8, sz * 1.6, sz * 1.6); fil(c);
          } else {
            ctx.fillStyle = c; plain(); ctx.beginPath(); ctx.arc(rx + rpx, ry + rpy, sz * 0.75, 0, 6.2832); ctx.fill();
          }
          ctx.globalAlpha = 1;
        }
      }
    }
    plain();
    // player triangle
    ctx.beginPath(); ctx.moveTo(rx, ry - 6 * u); ctx.lineTo(rx + 4.5 * u, ry + 5 * u); ctx.lineTo(rx, ry + 2.5 * u); ctx.lineTo(rx - 4.5 * u, ry + 5 * u); ctx.closePath(); fil(H.accent);
    if (beyond > 0) text('+' + beyond + ' OUT OF RANGE', rx, ry + R + 14 * u, H.enemy, 'center', Math.round(fs * 0.68));
    plain();
  }
  let rpx = 0, rpy = 0;
  function radarXY(dx, dz, rightX, rightZ, R, edge) {
    let x = (dx * rightX + dz * rightZ) / RADAR_RANGE * R;
    let y = -(dx * fwdX + dz * fwdZ) / RADAR_RANGE * R;
    const l = Math.hypot(x, y), lim = R * edge;
    if (l > lim) { x *= lim / l; y *= lim / l; }
    rpx = x; rpy = y;
  }

  // ---------------------------------------------------------------- warnings
  function addWarn(text, sub, color, blink) {
    if (nWarns >= warns.length) return;
    const w = warns[nWarns++]; w.text = text; w.sub = sub; w.color = color; w.blink = blink;
  }
  function buildWarnings(pl, sys) {
    nWarns = 0;
    const piloting = pl && (pl.state === 'flying' || pl.state === 'launching');
    if (piloting) {
      const bat = pl.battery == null ? 1 : pl.battery;
      if (bat < 0.1) addWarn('BATTERY CRITICAL', '', H.enemy, true);
      else if (bat < 0.25) addWarn('LOW BATTERY', '', H.warn, false);
      const sg = sys.signal, q = pl.signal == null ? 1 : pl.signal;
      if (sg && sg.lostFor > 0) {
        const lim = sg.lostLimit || sg.maxLost || sg.lostTimeout || 4;
        addWarn('SIGNAL LOST', 'LINK DROPS IN ' + Math.max(0, lim - sg.lostFor).toFixed(1) + 's', H.enemy, true);
      } else if (q < 0.25) addWarn('SIGNAL WEAK', '', H.warn, false);
      if (pullUp) addWarn('PULL UP', '', H.enemy, true);
      if (outOfBounds) addWarn('OUT OF BOUNDS', 'RETURN TO THE VALLEY', H.enemy, true);
    }
    const ds = sys.defense && sys.defense.sites;
    if (ds) for (let i = 0; i < 3; i++) {
      const id = SITE_IDS[i], s = ds[id]; if (!s) continue;
      if (s.underAttack) addWarn(siteName(id) + (s.integrity < 0.5 ? ' CRITICAL' : ' UNDER ATTACK'), '', s.integrity < 0.5 ? H.enemy : H.warn, s.integrity < 0.5);
    }
    // toasts: newest first
    for (let k = 0; k < TOASTS; k++) {
      const t = toasts[(toastHead - 1 - k + TOASTS * 2) % TOASTS];
      if (t.age < 3.2) addWarn(t.text, '', t.kind === 'bad' ? H.enemy : t.kind === 'warn' ? H.warn : t.kind === 'good' ? H.good : H.col, false, t.age);
    }
  }
  function drawWarnings() {
    const blink = Math.floor(clock * 5) % 2 === 0;
    let y = 118 * u + (bossShown() ? 34 * u : 0);
    const max = Math.min(nWarns, 5);
    for (let i = 0; i < max; i++) {
      const w = warns[i];
      if (w.blink && !blink) { y += (w.sub ? 44 : 28) * u; continue; }
      text('! ' + w.text + ' !', cx, y, w.color, 'center', Math.round(fs * 1.2));
      y += 24 * u;
      if (w.sub) { text(w.sub, cx, y - 2 * u, w.color, 'center', Math.round(fs * 0.85)); y += 16 * u; }
      y += 4 * u;
    }
    plain();
  }
  function bossShown() {
    const list = game.enemies && game.enemies.list; if (!list) return false;
    const n = Math.min(list.length, CAP);
    for (let i = 0; i < n; i++) if (list[i] && list[i].isBoss && list[i].type !== 'carrierPod' && list[i].alive !== false) return true;
    return false;
  }

  // ---------------------------------------------------------------- banner
  function drawBanner(sys) {
    if (banner.dur > 0) {
      const t = banner.t, k = t / banner.dur;
      const a = t < 0.2 ? t / 0.2 : 1 - smooth(0.7, 1, k);
      const sc = 1 + Math.max(0, 0.3 - t * 0.9);
      const y = Hh * 0.66;
      ctx.globalAlpha = a;
      const col = banner.boss ? H.enemy : banner.text === 'WAVE CLEAR' ? H.good : H.accent;
      text(banner.text, cx, y, col, 'center', Math.round(fs * 3.4 * sc));
      if (banner.sub && banner.sub !== banner.text) text(banner.sub, cx, y + 40 * u, H.col, 'center', Math.round(fs * 1.05));
      ctx.globalAlpha = 1; plain();
      return;
    }
    const wv = sys.waves;
    if (wv && wv.state === 'countdown' && wv.countdown > 0 && wv.index != null) {
      const y = Hh * 0.66;
      text((nextBoss ? 'BOSS WAVE IN ' : 'WAVE ' + (wv.index + 1) + ' IN ') + Math.ceil(wv.countdown), cx, y, nextBoss ? H.enemy : H.col, 'center', Math.round(fs * 1.6));
      plain();
    }
  }

  // ---------------------------------------------------------------- redeploy
  function nearestSite(p) {
    const ls = layoutSites(); let best = 'village', bd = 1e18;
    for (let i = 0; i < 3; i++) { const s = ls[SITE_IDS[i]]; if (!s) continue; const d = (s.x - p.x) * (s.x - p.x) + (s.z - p.z) * (s.z - p.z); if (d < bd) { bd = d; best = SITE_IDS[i]; } }
    return best;
  }
  function drawSelect(pl, sys) {
    ctx.fillStyle = 'rgba(0,0,0,.42)'; plain(); ctx.fillRect(0, 0, W, Hh);
    const sig = lastCause === 'signal';
    const title = lastCause ? (sig ? 'LINK LOST' : 'DRONE LOST') : 'SELECT LAUNCH PAD';
    const y0 = Hh * 0.2;
    text(title, cx, y0, lastCause ? H.enemy : H.accent, 'center', Math.round(fs * 3));
    if (lastCause) text((CAUSES[lastCause] || lastCause).toUpperCase(), cx, y0 + 38 * u, H.col, 'center', Math.round(fs * 1.1));
    const pads = (game.world && game.world.pads) || [];
    const cw = 200 * u, ch = 128 * u, gap = 22 * u, total = pads.length * cw + (pads.length - 1) * gap, x0 = cx - total / 2, y1 = Hh * 0.36;
    const ds = sys.defense && sys.defense.sites;
    const blink = Math.floor(clock * 5) % 2 === 0;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i], x = x0 + i * (cw + gap);
      const id = p.pos ? nearestSite(p.pos) : 'village', st = ds && ds[id], v = st ? clamp01(st.integrity) : 1;
      const atk = st && st.underAttack;
      plain(); ctx.fillStyle = H.panel; ctx.fillRect(x, y1, cw, ch);
      ctx.beginPath(); ctx.rect(x, y1, cw, ch); stk(atk && blink ? H.enemy : H.col, lwu());
      text(String(i + 1), x + 16 * u, y1 + 26 * u, H.accent, 'left', Math.round(fs * 2));
      text(String(p.name || 'PAD ' + (i + 1)).toUpperCase(), x + 46 * u, y1 + 20 * u, H.col, 'left', Math.round(fs * 1.15));
      text(String(p.label || SITE_SHORT[id]).toUpperCase(), x + 46 * u, y1 + 40 * u, H.col, 'left', Math.round(fs * 0.85));
      text('KEY ' + (i + 1), x + cw - 12 * u, y1 + 24 * u, H.col, 'right', Math.round(fs * 0.8));
      const c = v < FAIL_FRACTION ? H.enemy : v < 0.6 ? H.warn : H.col;
      text(SITE_SHORT[id] + ' ' + Math.round(v * 100) + '%', x + 14 * u, y1 + 76 * u, c, 'left', Math.round(fs * 0.9));
      bar(x + 14 * u, y1 + 90 * u, cw - 28 * u, 10 * u, v, c, FAIL_FRACTION);
      if (atk) text('UNDER ATTACK', x + cw / 2, y1 + 114 * u, blink ? H.enemy : H.warn, 'center', Math.round(fs * 0.8));
    }
    // auto-pick
    const st = pl.selectTimer;
    if (st != null) {
      const by = y1 + ch + 36 * u;
      text('AUTO DEPLOY IN ' + Math.max(0, st).toFixed(1) + 's', cx, by, H.col, 'center', Math.round(fs * 1.1));
      const tw = Math.min(total, 360 * u), maxT = pl.selectTimeout || pl.selectMax || 8;
      bar(cx - tw / 2, by + 16 * u, tw, 8 * u, clamp01(st / maxT), H.accent);
    }
    text('PRESS 1  2  3 TO DEPLOY', cx, y1 + ch + 90 * u, H.col, 'center', Math.round(fs * 0.9));
    plain();
  }
  function drawLaunching() {
    const y = Hh * 0.7, w = 300 * u;
    const a = 0.7 + 0.3 * Math.sin(clock * 14);
    ctx.globalAlpha = a;
    plain(); ctx.fillStyle = H.panel; ctx.fillRect(cx - w / 2, y - 20 * u, w, 40 * u);
    ctx.beginPath(); ctx.rect(cx - w / 2, y - 20 * u, w, 40 * u); stk(H.accent, lwu());
    text(H.osd ? '>> LAUNCHING <<' : 'LAUNCHING', cx, y, H.accent, 'center', Math.round(fs * 1.4));
    ctx.globalAlpha = 1; plain();
  }

  // ================================================================ OSD (goggle feed) draw path
  // Used instead of the drawing above when theme.hud.osd is true. Edges inward, centre kept clear:
  //   top-left: link bars / LQ / RSSI / latency, wave, score       top-right: cell voltage, %, mAh, amps, FRAME
  //   top centre: REC timecode, heading tape, FLY timer, home arrow, boss bar
  //   left / right: speed and altitude tapes          centre: crosshair, horizon + pitch ladder, trackers
  //   bottom-left: site integrity   bottom centre: messages, mode / throttle / boost   bottom-right: scope
  const ow = () => Math.max(1, 0.9 * u);
  function ot(str, x, y, c, align, px) {
    font(px); ctx.textAlign = align || 'left';
    ctx.lineWidth = Math.max(2.6, px * 0.26); ctx.strokeStyle = OSD_INK; ctx.strokeText(str, x, y);
    ctx.fillStyle = c; ctx.fillText(str, x, y);
  }
  function ol(c, lw) {
    plain(); ctx.strokeStyle = OSD_INK; ctx.lineWidth = lw + 2.6 * ow(); ctx.stroke();
    ctx.strokeStyle = c; ctx.lineWidth = lw; ctx.stroke();
  }
  function ofl(c) { plain(); ctx.strokeStyle = OSD_INK; ctx.lineWidth = 2.6 * ow(); ctx.stroke(); ctx.fillStyle = c; ctx.fill(); }
  /** Segmented block bar on a black backing (the usual OSD meter). */
  function oseg(x, y, w, h, v, n, c, tick) {
    v = clamp01(v);
    const gap = Math.max(1, 1.5 * u), sw = (w - gap * (n - 1)) / n, k = Math.ceil(v * n - 1e-6), b = ow() * 1.3;
    plain(); ctx.fillStyle = OSD_INK; ctx.fillRect(x - b, y - b, w + 2 * b, h + 2 * b);
    for (let i = 0; i < n; i++) { ctx.fillStyle = i < k ? c : OSD_EMPTY; ctx.fillRect(x + i * (sw + gap), y, sw, h); }
    if (tick != null) {
      const tx = Math.round(x + w * tick);
      ctx.beginPath(); ctx.moveTo(tx, y - 3.5 * u); ctx.lineTo(tx, y + h + 3.5 * u); ol(H.col, Math.max(1, 1.3 * u));
    }
  }
  /** Inverse-video block: dark text on a light block. */
  function oinv(str, x, y, px, bg, fg) {
    font(px);
    const w = str.length * px * 0.56 + 12 * u, h = px * 1.3, b = ow();
    plain(); ctx.fillStyle = OSD_INK; ctx.fillRect(x - w / 2 - b, y - h / 2 - b, w + 2 * b, h + 2 * b);
    ctx.fillStyle = bg; ctx.fillRect(x - w / 2, y - h / 2, w, h);
    ctx.textAlign = 'center'; ctx.fillStyle = fg; ctx.fillText(str, x, y + px * 0.05);
  }
  const blinkOn = hz => Math.floor(clock * hz * 2) % 2 === 0;

  function drawOSD(pl, pstate, piloting, sys) {
    const flying = !!pl && (pstate === 'flying' || pstate === 'launching');
    const mx = 30 * u, my = 28 * u; // safe-area margins
    if (pstate === 'selecting') { plain(); ctx.fillStyle = 'rgba(0,0,0,.5)'; ctx.fillRect(0, 0, W, Hh); }
    if (piloting && M) { osdAttitude(pl); drawEnemies(); drawFlightPath(); }
    if (piloting) osdCross();
    osdLinkBlock(pl, sys, mx, my, flying);
    osdTopCentre(pl, sys, my, flying, piloting);
    if (flying) { osdBattery(pl, sys, W - mx, my); osdTapes(pl); osdFlightRow(pl, pstate); }
    osdSites(sys, mx, Hh - my);
    osdScope(pl, sys);
    if (pstate !== 'selecting') { drawPopups(); osdWarnings(pl, sys); osdBanner(sys); }
    osdMessages(pstate === 'selecting' ? Hh - 70 * u : Hh - 54 * u);
    if (pl && pstate === 'selecting') osdSelect(pl, sys);
    else if (pl && pstate === 'launching') osdLaunching();
    else if (pl && pstate === 'dead') osdDead();
    plain();
  }

  // ---- centre: crosshair, artificial horizon, pitch ladder
  function osdCross() {
    const a = 4 * u, b = 12 * u;
    ctx.beginPath();
    ctx.moveTo(cx - b, cy); ctx.lineTo(cx - a, cy); ctx.moveTo(cx + a, cy); ctx.lineTo(cx + b, cy);
    ctx.moveTo(cx, cy - b * 0.7); ctx.lineTo(cx, cy - a);
    ol(H.col, Math.max(1.5, 1.6 * u));
    plain(); ctx.fillStyle = H.col; ctx.fillRect(cx - u, cy - u, 2 * u, 2 * u);
  }

  function osdAttitude(pl) {
    // world "up" seen in screen space (x right, y down) and the view pitch, from the camera itself,
    // so the line matches the picture including the camera uptilt and extra bank
    let ux = 0, uy = -1, pitch = 0;
    const cam = game.camera;
    if (M && cam && cam.matrixWorld) { const e = cam.matrixWorld.elements; ux = e[1]; uy = -e[5]; pitch = Math.asin(clamp(-e[9], -1, 1)); }
    else if (pl && pl.flight) { const r = pl.flight.roll || 0; ux = Math.sin(r); uy = -Math.cos(r); pitch = pl.flight.pitch || 0; }
    const n = Math.hypot(ux, uy); if (n < 0.05) return;
    ux /= n; uy /= n;
    const hx = -uy, hy = ux; // along the horizon
    const f = P5 * Hh * 0.5;
    const bx = 190 * u, by = 130 * u, sm = Math.round(fs * 0.62);
    ctx.save();
    ctx.beginPath(); ctx.rect(cx - bx, cy - by, bx * 2, by * 2); ctx.clip();
    for (let k = -4; k <= 4; k++) {
      const rel = pitch - k * 10 * DEG2RAD;
      if (rel > 0.8 || rel < -0.8) continue;
      const off = f * Math.tan(rel), px = cx - ux * off, py = cy - uy * off;
      ctx.beginPath();
      if (k === 0) {
        const g = 24 * u, L = 165 * u;
        ctx.moveTo(px + hx * g, py + hy * g); ctx.lineTo(px + hx * L, py + hy * L);
        ctx.moveTo(px - hx * g, py - hy * g); ctx.lineTo(px - hx * L, py - hy * L);
        ctx.globalAlpha = 0.9; ol(H.col, Math.max(1.3, 1.5 * u));
      } else {
        const g = 34 * u, L = 62 * u, sg = k > 0 ? 1 : -1, tx = -ux * 5 * u * sg, ty = -uy * 5 * u * sg;
        for (let side = -1; side <= 1; side += 2) {
          const ax = px + hx * g * side, ay = py + hy * g * side, ex = px + hx * L * side, ey = py + hy * L * side;
          if (k > 0) { ctx.moveTo(ax, ay); ctx.lineTo(ex, ey); }
          else { // below the horizon: dashed
            const m1 = g + 11 * u, m2 = g + 17 * u;
            ctx.moveTo(ax, ay); ctx.lineTo(px + hx * m1 * side, py + hy * m1 * side);
            ctx.moveTo(px + hx * m2 * side, py + hy * m2 * side); ctx.lineTo(ex, ey);
          }
          ctx.moveTo(ex, ey); ctx.lineTo(ex + tx, ey + ty);
        }
        ctx.globalAlpha = 0.7; ol(H.col, Math.max(1, 1.1 * u));
        const lab = k > 0 ? String(k * 10) : String(-k * 10), lo = L + 11 * u;
        ot(lab, px + hx * lo, py + hy * lo, H.col, 'center', sm);
        ot(lab, px - hx * lo, py - hy * lo, H.col, 'center', sm);
      }
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    curFont = ''; // restore() reset the context font
  }

  // ---- enemy trackers (called from drawEnemies when H.osd)
  function osdBracketSmall(x, y, d) {
    ctx.globalAlpha = 0.9 * (1 - smooth(500, 1300, d) * 0.55);
    const s = clamp(2600 / d, 4, 9) * u;
    bracketPath(x, y, s, false); ol(OSD_HOT, Math.max(1, 1.1 * u));
    ctx.globalAlpha = 1;
  }

  function osdBracket(e, i, locked, pp) {
    const x = eSX[i], y = eSY[i], d = eDist[i];
    const boss = e.isBoss && e.type !== 'carrierPod';
    const rad = (e.radius || 1) * P5 / d * Hh * 0.5;
    let s = clamp(rad * 1.6, 9 * u, 26 * u);
    if (boss) s = clamp(rad * 1.15, 24 * u, 80 * u);
    if (locked) s = Math.max(s, 20 * u) * 1.2;
    ctx.globalAlpha = locked ? 1 : 1 - smooth(450, 1500, d) * 0.5;
    const sm = Math.round(fs * 0.68);
    bracketPath(x, y, s, false);
    ol(locked ? H.col : OSD_HOT, locked ? Math.max(1.6, 2 * u) : Math.max(1.2, 1.4 * u));
    const lx = x + s + 5 * u, ty = y - s + sm * 0.5;
    ot(boss ? 'CARRIER CORE' : nameOf(e), lx, ty, H.col, 'left', sm);
    ot(Math.round(d) + 'M', lx, ty + sm * 1.15, H.col, 'left', sm);
    const pips = e.maxHp > 1 && !boss;
    if (locked) {
      // tracker gate: inner ticks + LOCK tag
      const q = s * 0.38;
      ctx.beginPath();
      ctx.moveTo(x - s, y); ctx.lineTo(x - s + q, y); ctx.moveTo(x + s, y); ctx.lineTo(x + s - q, y);
      ctx.moveTo(x, y - s); ctx.lineTo(x, y - s + q); ctx.moveTo(x, y + s); ctx.lineTo(x, y + s - q);
      ol(H.col, Math.max(1, 1.2 * u));
      ot('LOCK', x - s, y - s - sm * 0.85, H.col, 'left', sm);
      // closing speed along the line of sight (positive = approaching)
      let closing = 0;
      const pv = game.player && game.player.vel;
      if (pp && e.vel && pv) {
        const ev = e.vel, dx = e.pos.x - pp.x, dy = e.pos.y - pp.y, dz = e.pos.z - pp.z, dl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        closing = -((ev.x - pv.x) * dx + (ev.y - pv.y) * dy + (ev.z - pv.z) * dz) / dl;
      }
      const minSpd = game.combat && game.combat.ramMinSpeed;
      const own = pv ? Math.hypot(pv.x, pv.y, pv.z) : 0;
      // ram rule: own speed OR closing speed >= ramMinSpeed, otherwise it is a harmful bump
      const slow = minSpd != null && closing < minSpd && own < minSpd;
      ot('CLS ' + Math.max(0, Math.round(closing)) + 'M/S', lx, ty + sm * 2.3, slow ? OSD_HOT : H.col, 'left', sm);
      const cy2 = y + s + 13 * u + (pips ? 9 * u : 0);
      if (!slow) oinv('RAM', x, cy2, Math.round(fs * 0.9), H.col, '#000');
      else { ctx.globalAlpha = blinkOn(3) ? 1 : 0.4; ot('TOO SLOW <' + Math.round(minSpd) + 'M/S', x, cy2, OSD_HOT, 'center', sm); ctx.globalAlpha = 1; }
    }
    if (pips) {
      const pw = 5 * u, gap = 3 * u, n = Math.min(e.maxHp, 8), tot = n * pw + (n - 1) * gap, py = y + s + 5 * u;
      for (let k = 0; k < n; k++) {
        const px = x - tot / 2 + k * (pw + gap);
        ctx.beginPath(); ctx.rect(px, py, pw, pw);
        if (k < e.hp) ofl(H.col); else ol(H.col, Math.max(1, u));
      }
    }
    ctx.globalAlpha = 1; plain();
  }

  function osdArrow(e, i, rank) {
    let ax = arrowVX[i], ay = -arrowVY[i];
    let l = Math.hypot(ax, ay);
    if (l < 1e-3) { ax = 0; ay = 1; l = 1; }
    ax /= l; ay /= l;
    const urg = clamp01(arrowScore[rank] * 1.4);
    const rx = W * 0.33, ry = Hh * 0.33;
    const px = cx + ax * rx, py = cy + ay * ry;
    const ang = Math.atan2(ay * ry, ax * rx);
    const size = (7 + urg * 7) * u * (e.isBoss ? 1.3 : 1);
    const a = (0.6 + urg * 0.4) * (urg > 0.75 && !blinkOn(3) ? 0.45 : 1);
    ctx.save();
    ctx.translate(px, py); ctx.rotate(ang);
    ctx.globalAlpha = a;
    ctx.beginPath(); ctx.moveTo(-size * 0.55, -size * 0.85); ctx.lineTo(size * 0.45, 0); ctx.lineTo(-size * 0.55, size * 0.85);
    if (urg > 0.5) { ctx.moveTo(-size * 1.15, -size * 0.85); ctx.lineTo(-size * 0.15, 0); ctx.lineTo(-size * 1.15, size * 0.85); }
    ol(OSD_HOT, Math.max(1.6, 2 * u));
    ctx.restore();
    if (rank < 3) {
      ctx.globalAlpha = a;
      const tx = px - ax * (size + 16 * u), ty = py - ay * (size + 10 * u);
      ot(Math.round(eDist[i]) + 'M', clamp(tx, 30 * u, W - 30 * u), clamp(ty, 20 * u, Hh - 20 * u), H.col, 'center', Math.round(fs * 0.68));
      ctx.globalAlpha = 1;
    }
  }

  // ---- top-left: link, mission, score
  function osdLinkBlock(pl, sys, x, y, flying) {
    const px = Math.round(fs * 1.0), sm = Math.round(fs * 0.72);
    if (flying) {
      const q = pl.signal == null ? 1 : clamp01(pl.signal);
      const lost = !!(sys.signal && sys.signal.lostFor > 0);
      const c = lost || q < 0.15 ? OSD_HOT : H.col;
      const n = q <= 0.01 ? 0 : Math.max(1, Math.ceil(q * 5 - 1e-6));
      const bw = 4 * u, gap = 2 * u, base = y + 7 * u, b = ow();
      plain();
      for (let i = 0; i < 5; i++) {
        const h = (4 + i * 2.6) * u, bx = x + i * (bw + gap);
        ctx.fillStyle = OSD_INK; ctx.fillRect(bx - b, base - h - b, bw + 2 * b, h + 2 * b);
        ctx.fillStyle = i < n ? c : OSD_EMPTY; ctx.fillRect(bx, base - h, bw, h);
      }
      ctx.globalAlpha = q < 0.25 && !blinkOn(2) ? 0.35 : 1;
      ot('LQ ' + (lost ? 0 : Math.round(q * 100)), x + 36 * u, y, c, 'left', px);
      ctx.globalAlpha = 1;
      ot('RSSI ' + rssi + 'DBM  LAT ' + latMs + 'MS', x, y + 19 * u, OSD_DIM, 'left', sm);
    }
    // mission
    let yy = y + 50 * u;
    const wv = sys.waves;
    if (wv && wv.index > 0) {
      if (wv.state === 'countdown' && wv.countdown > 0) {
        ot((nextBoss ? 'BOSS IN ' : 'NEXT WAVE ') + Math.ceil(wv.countdown) + 'S', x, yy, nextBoss ? OSD_HOT : H.col, 'left', px);
      } else {
        const bw2 = wv.current && wv.current.boss;
        ot((bw2 ? 'BOSS WAVE ' : 'WAVE ') + pad2(wv.index), x, yy, H.col, 'left', px);
        if (wv.remaining != null) ot('HOSTILES ' + wv.remaining, x, yy + 19 * u, H.col, 'left', sm);
      }
    }
    // score
    const sc = sys.score; if (!sc) return;
    yy = y + 100 * u;
    ot('SCORE ' + fmt(sc.score || 0), x, yy, H.col, 'left', px);
    const combo = sc.combo || 1;
    ot('KILLS ' + (sc.kills || 0) + (combo > 1 ? '  X' + (Number.isInteger(combo) ? combo : combo.toFixed(1)) : ''), x, yy + 19 * u, H.col, 'left', sm);
    if (combo > 1) {
      const v = clamp01(sc.comboTimer == null ? 1 : sc.comboTimer), bw3 = 96 * u, by = yy + 30 * u, b = ow();
      plain(); ctx.fillStyle = OSD_INK; ctx.fillRect(x - b, by - b, bw3 + 2 * b, 3 * u + 2 * b);
      ctx.fillStyle = OSD_EMPTY; ctx.fillRect(x, by, bw3, 3 * u);
      ctx.fillStyle = H.col; ctx.fillRect(x, by, bw3 * v, 3 * u);
    }
  }

  // ---- top centre: REC, heading tape, flight timer, home arrow, boss
  function osdTopCentre(pl, sys, y, flying, piloting) {
    const sm = Math.round(fs * 0.72);
    const sc = sys.score, mt = sc && sc.stats && sc.stats.time != null ? sc.stats.time : clock;
    const recX = cx - 150 * u, recStr = 'REC ' + hhmmss(mt);
    ot(recStr, recX, y, H.col, 'right', sm);
    if (blinkOn(0.75)) { ctx.beginPath(); ctx.arc(recX - recStr.length * sm * 0.56 - 9 * u, y, 4 * u, 0, 6.2832); ofl(H.col); }
    if (flying) ot('FLY ' + mmss(flyTime), cx + 150 * u, y, H.col, 'left', sm);
    if (piloting) osdCompass(y);
    if (flying) osdHome(pl, y + 44 * u);
    osdBoss(y + 70 * u);
  }

  function osdCompass(y) {
    let hdg = Math.atan2(fwdX, -fwdZ) * RAD2DEG; if (hdg < 0) hdg += 360;
    const half = 112 * u, span = 50, ppd = half / span, sm = Math.round(fs * 0.72);
    ctx.beginPath();
    for (let d = Math.ceil((hdg - span) / 10) * 10; d <= hdg + span; d += 10) {
      const x = cx + (d - hdg) * ppd, major = ((d % 30) + 30) % 30 === 0;
      ctx.moveTo(x, y + (major ? 8 : 11) * u); ctx.lineTo(x, y + 15 * u);
    }
    ol(H.col, Math.max(1, 1.2 * u));
    for (let d = Math.ceil((hdg - span) / 45) * 45; d <= hdg + span; d += 45) {
      const x = cx + (d - hdg) * ppd;
      if (Math.abs(x - cx) < 30 * u) continue; // the readout box covers the middle
      ot(OSD_CARD[((Math.round(d / 45) % 8) + 8) % 8], x, y, H.col, 'center', sm);
    }
    // heading readout box with a pointer into the tape
    const h = Math.round(hdg) % 360, hs = h < 10 ? '00' + h : h < 100 ? '0' + h : String(h);
    const bw = 22 * u, bh = 9 * u;
    plain(); ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(cx - bw, y - bh, bw * 2, bh * 2);
    ctx.beginPath(); ctx.rect(cx - bw, y - bh, bw * 2, bh * 2); ctx.moveTo(cx, y + bh); ctx.lineTo(cx, y + 15 * u);
    ol(H.col, Math.max(1, 1.2 * u));
    ot(hs, cx, y + 0.5 * u, H.col, 'center', Math.round(fs * 0.85));
  }

  function osdHome(pl, y) {
    const pads = game.world && game.world.pads, pp = pl && pl.pos;
    if (!pads || !pads.length || !pp) return;
    let best = -1, bd = 1e18;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i].pos; if (!p) continue;
      const d2 = (p.x - pp.x) * (p.x - pp.x) + (p.z - pp.z) * (p.z - pp.z);
      if (d2 < bd) { bd = d2; best = i; }
    }
    if (best < 0) return;
    const p = pads[best].pos;
    const rel = Math.atan2(p.x - pp.x, -(p.z - pp.z)) - Math.atan2(fwdX, -fwdZ);
    const ax = cx - 44 * u, s = 7 * u;
    ctx.save(); ctx.translate(ax, y); ctx.rotate(rel);
    ctx.beginPath(); ctx.moveTo(0, -s * 1.2); ctx.lineTo(s * 0.85, s); ctx.lineTo(0, s * 0.45); ctx.lineTo(-s * 0.85, s); ctx.closePath();
    ofl(H.col);
    ctx.restore();
    ot('HOME ' + Math.round(Math.sqrt(bd)) + 'M', ax + 14 * u, y, H.col, 'left', Math.round(fs * 0.78));
  }

  function osdBoss(y) {
    const list = game.enemies && game.enemies.list; if (!list) return;
    let boss = null;
    const n = Math.min(list.length, CAP);
    for (let i = 0; i < n; i++) { const e = list[i]; if (e && e.isBoss && e.type !== 'carrierPod' && e.alive !== false) { boss = e; break; } }
    if (!boss) return;
    let pods = 0, podsAlive = 0;
    for (let i = 0; i < n; i++) { const e = list[i]; if (e && e.type === 'carrierPod' && (e.parent === boss || !e.parent)) { pods++; if (e.alive !== false && e.hp > 0) podsAlive++; } }
    if (boss.pods && boss.pods.length) { pods = boss.pods.length; podsAlive = 0; for (let k = 0; k < boss.pods.length; k++) if (boss.pods[k].hp > 0) podsAlive++; }
    const podTotal = Math.max(pods, boss.podCount || 4);
    const sm = Math.round(fs * 0.72), w = 250 * u, x = cx - w / 2;
    ot('CARRIER', x, y, OSD_HOT, 'left', sm);
    if (podsAlive > 0) {
      const pw = 7 * u, gp = 4 * u;
      for (let k = 0; k < podTotal; k++) {
        const px = x + w - (podTotal - k) * (pw + gp) + gp;
        ctx.beginPath(); ctx.rect(px, y - pw / 2, pw, pw);
        if (k < podsAlive) ofl(H.col); else ol(H.col, Math.max(1, u));
      }
      ot('PODS', x + w - podTotal * (pw + gp) - 2 * u, y, H.col, 'right', sm);
    } else if (blinkOn(2)) ot('CORE EXPOSED', x + w, y, H.col, 'right', sm);
    oseg(x, y + 10 * u, w, 6 * u, boss.hp / (boss.maxHp || 1), 20, podsAlive > 0 ? H.col : OSD_HOT);
  }

  // ---- top-right: battery and frame
  function osdBattery(pl, sys, xr, y) {
    const bat = pl.battery == null ? 1 : clamp01(pl.battery);
    const crit = bat < 0.1, low = bat < 0.25, on = blinkOn(2);
    const c = crit ? OSD_HOT : H.col;
    const big = Math.round(fs * 1.3), sm = Math.round(fs * 0.72);
    const vs = (OSD_CELL_EMPTY + (OSD_CELL_FULL - OSD_CELL_EMPTY) * bat).toFixed(2) + 'V';
    ctx.globalAlpha = low && !on ? 0.35 : 1; ot(vs, xr, y, c, 'right', big); ctx.globalAlpha = 1;
    const iw = 24 * u, ih = 12 * u, ix = xr - vs.length * big * 0.56 - 10 * u - iw - 3 * u, iy = y - ih / 2;
    ctx.beginPath(); ctx.rect(ix, iy, iw, ih); ctx.rect(ix + iw, iy + ih * 0.3, 3 * u, ih * 0.4);
    ol(c, Math.max(1.2, 1.4 * u));
    plain(); ctx.fillStyle = c; ctx.fillRect(ix + 2.5 * u, iy + 2.5 * u, (iw - 5 * u) * bat, ih - 5 * u);
    const amps = sys.battery && sys.battery.drainRate ? sys.battery.drainRate * OSD_PACK_MAH * 3.6 : 0;
    ot(Math.round(bat * 100) + '%  ' + Math.round(mah) + 'MAH  ' + amps.toFixed(1) + 'A', xr, y + 21 * u, H.col, 'right', sm);
    const hull = pl.maxHull ? clamp01(pl.hull / pl.maxHull) : 1;
    ctx.globalAlpha = hull < 0.3 && !on ? 0.35 : 1; ot('FRAME ' + Math.round(hull * 100) + '%', xr, y + 41 * u, hull < 0.3 ? OSD_HOT : H.col, 'right', Math.round(fs * 0.88)); ctx.globalAlpha = 1;
  }

  // ---- speed (left) and altitude (right) tapes
  function osdTapes(pl) {
    const spd = pl.speed != null ? pl.speed : (pl.vel ? Math.hypot(pl.vel.x, pl.vel.y, pl.vel.z) : 0);
    const off = Math.min(300 * u, W * 0.3);
    osdTape(cx - off, spd * 3.6, 'KM/H', 1);
    osdTape(cx + off, altitude, 'M', -1);
  }
  function osdTape(x, val, unit, side) {
    const half = 62 * u, pp = 1.3 * u, step = 10, major = 50;
    ctx.beginPath();
    for (let v = Math.ceil((val - half / pp) / step) * step; v <= val + half / pp; v += step) {
      const y = cy - (v - val) * pp, len = (((v % major) + major) % major === 0 ? 9 : 4.5) * u;
      ctx.moveTo(x, y); ctx.lineTo(x + side * len, y);
    }
    ctx.moveTo(x, cy - half); ctx.lineTo(x, cy + half);
    ctx.globalAlpha = 0.7; ol(H.col, Math.max(1, 1.1 * u)); ctx.globalAlpha = 1;
    // pointer at the current value
    const t = 7 * u;
    ctx.beginPath(); ctx.moveTo(x - side * 2 * u, cy); ctx.lineTo(x - side * (2 * u + t), cy - t * 0.7); ctx.lineTo(x - side * (2 * u + t), cy + t * 0.7); ctx.closePath();
    ofl(H.col);
    const nx = x - side * (14 * u), al = side > 0 ? 'right' : 'left';
    ot(String(Math.round(val)), nx, cy, H.col, al, Math.round(fs * 1.6));
    ot(unit, nx, cy + 20 * u, H.col, al, Math.round(fs * 0.7));
  }

  // ---- bottom centre: flight mode, throttle, boost
  function osdFlightRow(pl, pstate) {
    const fl = pl.flight;
    const thr = fl && fl.throttle != null ? Math.round(clamp01(fl.throttle) * 100) : -1;
    const bo = Math.round(clamp01(pl.boost == null ? 1 : pl.boost) * 100);
    const mode = pstate === 'launching' ? 'LAUNCH' : pl.boosting ? 'BOOST' : 'ANGL';
    ot(mode + '   THR ' + (thr < 0 ? '--' : thr) + '%   BST ' + bo + '%', cx, Hh - 28 * u, H.col, 'center', Math.round(fs * 0.82));
  }

  // ---- bottom-left: site integrity
  function osdSites(sys, x, yb) {
    const def = sys.defense; if (!def || !def.sites) return;
    const sm = Math.round(fs * 0.78), rowH = 19 * u, cw = sm * 0.56, on = blinkOn(2.5);
    for (let i = 0; i < 3; i++) {
      const id = SITE_IDS[i], s = def.sites[id]; if (!s) continue;
      const y = yb - (2 - i) * rowH, v = clamp01(s.integrity == null ? 1 : s.integrity);
      const fail = id !== 'relay';
      const danger = (fail && v < FAIL_FRACTION + 0.1) || (s.underAttack && v < 0.5);
      const c = danger ? OSD_HOT : H.col;
      if (s.underAttack && on) ot('!', x, y, OSD_HOT, 'left', sm);
      ot(SITE_SHORT[id], x + cw * 1.5, y, c, 'left', sm);
      const bx = x + cw * 10, bw = 84 * u;
      oseg(bx, y - 3.5 * u, bw, 7 * u, v, 10, c, fail ? FAIL_FRACTION : null);
      ot(Math.round(v * 100) + '%', bx + bw + 7 * u, y, c, 'left', sm);
    }
  }

  // ---- bottom-right: minimal scope
  function osdScope(pl, sys) {
    const pp = pl && pl.pos; if (!pp) return;
    const R = 54 * u, rx = W - R - 32 * u, ry = Hh - R - 34 * u, sm = Math.round(fs * 0.62);
    const rightX = -fwdZ, rightZ = fwdX;
    plain(); ctx.beginPath(); ctx.arc(rx, ry, R, 0, 6.2832); ctx.fillStyle = 'rgba(0,0,0,.2)'; ctx.fill();
    ol(H.col, Math.max(1, 1.1 * u));
    ctx.beginPath();
    for (let k = 0; k < 12; k++) {
      const a = k * 0.5236, s = Math.sin(a), c = Math.cos(a), r0 = R - (k % 3 === 0 ? 7 : 3.5) * u;
      ctx.moveTo(rx + s * r0, ry - c * r0); ctx.lineTo(rx + s * R, ry - c * R);
    }
    if (M) {
      const hf = hfov / 2, r1 = R * 0.35;
      ctx.moveTo(rx + Math.sin(hf) * r1, ry - Math.cos(hf) * r1); ctx.lineTo(rx + Math.sin(hf) * R * 0.75, ry - Math.cos(hf) * R * 0.75);
      ctx.moveTo(rx - Math.sin(hf) * r1, ry - Math.cos(hf) * r1); ctx.lineTo(rx - Math.sin(hf) * R * 0.75, ry - Math.cos(hf) * R * 0.75);
    }
    ctx.globalAlpha = 0.6; ol(H.col, Math.max(1, u)); ctx.globalAlpha = 1;
    ot('N', rx - fwdX * (R + 9 * u), ry + fwdZ * (R + 9 * u), H.col, 'center', sm);
    ot(RADAR_RANGE + 'M', rx + R + 4 * u, ry + R + 6 * u, OSD_DIM, 'right', sm);
    // pads
    const pads = game.world && game.world.pads;
    if (pads) {
      ctx.beginPath();
      for (let i = 0; i < pads.length; i++) {
        const p = pads[i]; if (!p.pos) continue;
        radarXY(p.pos.x - pp.x, p.pos.z - pp.z, rightX, rightZ, R, 0.92);
        ctx.moveTo(rx + rpx - 3 * u, ry + rpy); ctx.lineTo(rx + rpx + 3 * u, ry + rpy); ctx.moveTo(rx + rpx, ry + rpy - 3 * u); ctx.lineTo(rx + rpx, ry + rpy + 3 * u);
      }
      ol(H.col, Math.max(1, 1.2 * u));
    }
    // sites
    const ls = layoutSites(), ds = sys.defense && sys.defense.sites, on = blinkOn(2.5);
    for (let i = 0; i < 3; i++) {
      const id = SITE_IDS[i], s = ls[id]; if (!s) continue;
      radarXY(s.x - pp.x, s.z - pp.z, rightX, rightZ, R, 0.86);
      const st = ds && ds[id], v = st ? st.integrity : 1;
      const hot = (id !== 'relay' && v < FAIL_FRACTION + 0.1) || (st && st.underAttack && on);
      ot(id === 'village' ? 'V' : id === 'plant' ? 'P' : 'R', rx + rpx, ry + rpy, hot ? OSD_HOT : H.col, 'center', Math.round(fs * 0.7));
    }
    // enemies
    const list = game.enemies && game.enemies.list;
    let beyond = 0;
    if (list) {
      const n = Math.min(list.length, CAP), b = ow();
      for (let i = 0; i < n; i++) {
        const e = list[i]; if (!e || !e.pos || e.alive === false) continue;
        const dx = e.pos.x - pp.x, dz = e.pos.z - pp.z;
        const out = dx * dx + dz * dz > RADAR_RANGE * RADAR_RANGE;
        if (out) { beyond++; if (!e.isBoss) continue; }
        radarXY(dx, dz, rightX, rightZ, R, 0.96);
        const X = rx + rpx, Y = ry + rpy;
        if (e.isBoss && e.type !== 'carrierPod') {
          ctx.beginPath(); ctx.arc(X, Y, 4.5 * u, 0, 6.2832); ol(OSD_HOT, Math.max(1.2, 1.5 * u));
        } else if (e.type === 'kamikaze') {
          const sz = 3.2 * u; ctx.beginPath(); ctx.moveTo(X, Y - sz); ctx.lineTo(X + sz, Y + sz); ctx.lineTo(X - sz, Y + sz); ctx.closePath(); ofl(OSD_HOT);
        } else {
          const sz = (e.type === 'swarmlet' || e.type === 'carrierPod' ? 1.4 : e.type === 'scout' ? 2 : 2.6) * u;
          plain(); ctx.fillStyle = OSD_INK; ctx.fillRect(X - sz - b, Y - sz - b, sz * 2 + 2 * b, sz * 2 + 2 * b);
          ctx.fillStyle = OSD_HOT; ctx.fillRect(X - sz, Y - sz, sz * 2, sz * 2);
        }
      }
    }
    // own drone
    ctx.beginPath(); ctx.moveTo(rx, ry - 5.5 * u); ctx.lineTo(rx + 4 * u, ry + 4.5 * u); ctx.lineTo(rx, ry + 2.2 * u); ctx.lineTo(rx - 4 * u, ry + 4.5 * u); ctx.closePath(); ofl(H.col);
    if (beyond > 0) ot('+' + beyond, rx - R - 2 * u, ry - R + 2 * u, OSD_HOT, 'left', sm);
  }

  // ---- warnings (centre, below the crosshair), messages, banner
  function osdWarnings(pl, sys) {
    nWarns = 0;
    const piloting = pl && (pl.state === 'flying' || pl.state === 'launching');
    if (piloting) {
      const bat = pl.battery == null ? 1 : pl.battery;
      if (bat < 0.1) addWarn('LAND NOW', 'BATTERY CRITICAL', OSD_HOT, true);
      else if (bat < 0.25) addWarn('LOW BATTERY', '', H.col, false);
      const sg = sys.signal, q = pl.signal == null ? 1 : pl.signal;
      if (sg && sg.lostFor > 0) {
        const lim = (TUNING.signal && TUNING.signal.graceTime) || sg.lostLimit || 3;
        addWarn('RX LOSS', 'FAILSAFE IN ' + Math.max(0, lim - sg.lostFor).toFixed(1) + 'S', OSD_HOT, true);
      } else if (q < 0.25) addWarn('LINK LOW', '', H.col, true);
      if (pullUp) addWarn('PULL UP', '', OSD_HOT, true);
      if (outOfBounds) addWarn('OUT OF RANGE', 'TURN BACK TO THE VALLEY', OSD_HOT, true);
      if (pl.maxHull && pl.hull / pl.maxHull < 0.3) addWarn('FRAME DAMAGE', '', H.col, false);
    }
    const ds = sys.defense && sys.defense.sites;
    if (ds) for (let i = 0; i < 3; i++) {
      const id = SITE_IDS[i], s = ds[id]; if (!s || !s.underAttack) continue;
      const crit = s.integrity < 0.5;
      addWarn(siteName(id) + (crit ? ' CRITICAL' : ' UNDER ATTACK'), '', crit ? OSD_HOT : H.col, crit);
    }
    const on = blinkOn(2.5), px = Math.round(fs * 1.0), sm = Math.round(fs * 0.75);
    let y = cy + 124 * u;
    const max = Math.min(nWarns, 4);
    for (let i = 0; i < max; i++) {
      const w = warns[i];
      ctx.globalAlpha = w.blink && !on ? 0.3 : 1;
      ot(w.text, cx, y, w.color, 'center', px);
      if (w.sub) ot(w.sub, cx, y + 17 * u, w.color, 'center', sm);
      y += (w.sub ? 38 : 21) * u;
    }
    ctx.globalAlpha = 1;
  }

  function osdMessages(yBase) {
    let y = yBase, shown = 0;
    const sm = Math.round(fs * 0.76);
    for (let k = 0; k < TOASTS && shown < 3; k++) {
      const t = toasts[(toastHead - 1 - k + TOASTS * 2) % TOASTS];
      if (t.age >= 3.2) continue;
      ctx.globalAlpha = 1 - smooth(2.7, 3.2, t.age);
      ot(t.text, cx, y, t.kind === 'bad' ? OSD_HOT : H.col, 'center', sm);
      y -= 18 * u; shown++;
    }
    ctx.globalAlpha = 1;
  }

  function osdBanner(sys) {
    const y = Hh * 0.29;
    if (banner.dur > 0) {
      const t = banner.t;
      if (t < 0.45 && Math.floor(t * 12) % 2 === 1) return; // blink in
      ctx.globalAlpha = 1 - smooth(banner.dur - 0.35, banner.dur, t);
      ot(banner.text, cx, y, banner.boss ? OSD_HOT : H.col, 'center', Math.round(fs * 2.1));
      if (banner.sub && banner.sub !== banner.text) ot(banner.sub, cx, y + 28 * u, H.col, 'center', Math.round(fs * 0.85));
      ctx.globalAlpha = 1;
      return;
    }
    const wv = sys.waves;
    if (wv && wv.state === 'countdown' && wv.countdown > 0 && wv.index != null) {
      ot((nextBoss ? 'BOSS WAVE IN ' : 'WAVE ' + pad2(wv.index + 1) + ' IN ') + Math.ceil(wv.countdown) + 'S', cx, y, nextBoss ? OSD_HOT : H.col, 'center', Math.round(fs * 1.3));
    }
  }

  // ---- state screens
  function osdSelect(pl, sys) {
    const sig = lastCause === 'signal';
    const y0 = Hh * 0.2;
    ot(lastCause ? (sig ? 'RX LOSS' : 'DRONE LOST') : 'SELECT LAUNCH PAD', cx, y0, lastCause ? OSD_HOT : H.col, 'center', Math.round(fs * 2.1));
    if (lastCause) ot((CAUSES[lastCause] || lastCause).toUpperCase(), cx, y0 + 30 * u, H.col, 'center', Math.round(fs * 0.85));
    const pads = (game.world && game.world.pads) || [];
    const ds = sys.defense && sys.defense.sites, on = blinkOn(2.5);
    const md = Math.round(fs * 0.95), sm = Math.round(fs * 0.7), x0 = cx - 270 * u, rowH = 32 * u;
    let y = Hh * 0.36;
    if (lastCause) ot('SELECT LAUNCH PAD', x0, y - 6 * u, H.col, 'left', md);
    y += 18 * u;
    ot('KEY', x0, y, OSD_DIM, 'left', sm); ot('PAD', x0 + 50 * u, y, OSD_DIM, 'left', sm);
    ot('COVERS', x0 + 130 * u, y, OSD_DIM, 'left', sm); ot('SITE', x0 + 290 * u, y, OSD_DIM, 'left', sm);
    ctx.beginPath(); ctx.moveTo(x0, y + 10 * u); ctx.lineTo(x0 + 540 * u, y + 10 * u); ctx.globalAlpha = 0.6; ol(H.col, Math.max(1, u)); ctx.globalAlpha = 1;
    y += 10 * u;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i], ry = y + rowH * (i + 0.65);
      const id = p.pos ? nearestSite(p.pos) : 'village', st = ds && ds[id], v = st ? clamp01(st.integrity) : 1;
      const atk = st && st.underAttack, fail = id !== 'relay';
      const c = fail && v < FAIL_FRACTION + 0.1 ? OSD_HOT : H.col;
      ot('[' + (i + 1) + ']', x0, ry, H.col, 'left', md);
      ot(String(p.name || 'PAD ' + (i + 1)).toUpperCase(), x0 + 50 * u, ry, H.col, 'left', md);
      ot(String(p.label || SITE_SHORT[id]).toUpperCase(), x0 + 130 * u, ry, H.col, 'left', md);
      ot(OSD_SITE[id] + ' ' + Math.round(v * 100) + '%', x0 + 290 * u, ry, c, 'left', md);
      oseg(x0 + 390 * u, ry - 4 * u, 90 * u, 8 * u, v, 10, c, fail ? FAIL_FRACTION : null);
      if (atk && on) ot('ATTACK', x0 + 540 * u, ry, OSD_HOT, 'right', sm);
    }
    y += rowH * pads.length + 26 * u;
    const st = pl.selectTimer;
    if (st != null) {
      ot('AUTO DEPLOY ' + Math.max(0, st).toFixed(1) + 'S', cx, y, H.col, 'center', md);
      const maxT = pl.selectTimeout || pl.selectMax || 8, tw = 260 * u;
      oseg(cx - tw / 2, y + 14 * u, tw, 6 * u, st / maxT, 26, H.col);
      y += 46 * u;
    }
    ot('PRESS 1 2 3 TO DEPLOY', cx, y, OSD_DIM, 'center', sm);
  }
  function osdLaunching() {
    if (blinkOn(2)) ot('ARMED', cx, cy - 64 * u, H.col, 'center', Math.round(fs * 1.9));
    ot('LAUNCH', cx, cy - 38 * u, H.col, 'center', Math.round(fs * 0.85));
  }
  function osdDead() {
    const sig = lastCause === 'signal';
    if (blinkOn(1.5)) ot(sig ? 'RX LOSS' : 'DISARMED', cx, cy - 12 * u, OSD_HOT, 'center', Math.round(fs * 2.1));
    if (lastCause) ot((CAUSES[lastCause] || lastCause).toUpperCase(), cx, cy + 20 * u, H.col, 'center', Math.round(fs * 0.85));
  }

  const api = {
    update, draw, resize, toast, canvas, visible: true, wasHidden: false,
    destroy() { for (const o of offs) o && o(); window.removeEventListener('resize', resize); canvas.remove(); },
  };
  return api;
}
