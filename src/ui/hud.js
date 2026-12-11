// In-game HUD: one full-window 2D canvas drawn from live `game` state.
// Contract: docs/ARCHITECTURE.md. All colours / fonts / weights come from game.theme.hud.
// No three.js import: projection is done with the camera's matrices directly (zero allocation).
import { LAYOUT } from '../world/layout.js';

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
  on('player:launch', () => { lastCause = ''; });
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

    // terrain proximity / bounds
    const pl = game.player;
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
    stk(H.accent, Math.max(1.5, lwu() * 0.9)); plain();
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
    const a = 0.85 * (1 - smooth(500, 1300, d) * 0.6);
    ctx.globalAlpha = a;
    const s = clamp(2600 / d, 5, 12) * u;
    bracketPath(x, y, s, diamondStyle());
    stk(H.enemy, Math.max(1.2, lwu() * 0.7));
    ctx.globalAlpha = 1; plain();
  }

  function drawBracket(e, i, locked, pp) {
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
      text(p.text, x, y, p.combo > 1 ? H.accent : H.col, 'center', Math.round(fs * 1.35 * pop));
      if (p.sub) text(p.combo > 1 ? p.sub + ' x' + p.combo : p.sub, x, y + 17 * u, H.col, 'center', Math.round(fs * 0.8));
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

  const api = {
    update, draw, resize, toast, canvas, visible: true, wasHidden: false,
    destroy() { for (const o of offs) o && o(); window.removeEventListener('resize', resize); canvas.remove(); },
  };
  return api;
}
