// On-screen touch controls for phones and tablets: two floating thumb sticks and a few buttons, drawn as DOM over
// the feed while a mission runs. It feeds core/input.js through input.setTouch(state) (see the header there).
//
// Layout (landscape):
//   left thumb   floating stick anywhere on the left half. Angle: move (forward / strafe). Acro: throttle (Y, stays
//                where it is left, like a radio's throttle stick) and yaw (X).
//   right thumb  angle: drag anywhere on the right half to aim, like a mouse (settings.touchAim 'drag', default), or a
//                floating aim stick ('stick'). Acro: always a stick, roll and pitch.
//                The left stick pushed out past its ring (angle) boosts, so the aiming thumb never has to leave.
//   right edge   CLIMB (tap arms, hold lifts off), DESC, BOOST and ARM (tap arms / disarms, hold flips a turtled drone).
//   edges        pause, CAM (next camera view), OBJ (objectives on / off) and SPARE (hold: self-destruct and take a
//                spare airframe).
//   launch pads  PAD buttons appear while picking where to deploy.
// Settings: touchControls auto | on | off, touchAim drag | stick, touchAimSpeed (drag multiplier), touchSize (scale
// of every control), touchHaptics (short vibrations on presses, hits and kills where the phone supports it).
// The overlay is on when settings.touchControls is 'on', or 'auto' on a touch screen (a coarse pointer, or the first
// touch seen). It requests fullscreen and a landscape lock when a mission starts, where the browser allows it, and
// asks for landscape when the phone is held upright.

const CSS = `
.tc-root { position: fixed; inset: 0; z-index: 20; pointer-events: none; display: none; user-select: none; -webkit-user-select: none;
  -webkit-touch-callout: none; touch-action: none; font-family: Consolas, "Courier New", monospace; font-weight: 700; color: #f4f4f4; }
.tc-root.tc-on { display: block; }
.tc-base.tc-boost { border-color: #ffd24a; box-shadow: 0 0 0 3px rgba(255,210,74,.45), 0 0 0 1px rgba(0,0,0,.6) inset; }
.tc-base.tc-boost .tc-knob { background: #ffd24a; }
.tc-base.tc-drag::before, .tc-base.tc-drag::after { display: none; }
.tc-base.tc-drag .tc-knob { width: 26%; height: 26%; margin: -13% 0 0 -13%; background: rgba(255,255,255,.55); }
.tc-base.tc-drag { border-style: dashed; }
.tc-zone { position: absolute; top: 22%; bottom: 0; pointer-events: auto; touch-action: none; }
.tc-zone.tc-l { left: 0; width: 46%; }
.tc-zone.tc-r { right: 0; width: 54%; }
.tc-base { position: absolute; width: var(--d); height: var(--d); margin: calc(var(--d) / -2) 0 0 calc(var(--d) / -2); border-radius: 50%;
  border: 2px solid rgba(255,255,255,.45); background: rgba(0,0,0,.22); box-shadow: 0 0 0 1px rgba(0,0,0,.6) inset; opacity: .55; transition: opacity .15s; }
.tc-base.tc-live { opacity: 1; transition: none; }
.tc-base::before, .tc-base::after { content: ""; position: absolute; left: 50%; top: 50%; background: rgba(255,255,255,.3); }
.tc-base::before { width: 2px; height: 70%; margin: -35% 0 0 -1px; }
.tc-base::after { height: 2px; width: 70%; margin: -1px 0 0 -35%; }
.tc-knob { position: absolute; left: 50%; top: 50%; width: 42%; height: 42%; margin: -21% 0 0 -21%; border-radius: 50%;
  background: rgba(255,255,255,.82); border: 2px solid #000; box-sizing: border-box; z-index: 1; }
.tc-cap.tc-learned { opacity: 0; transition: opacity 1.2s; }
.tc-cap { position: absolute; left: 0; right: 0; top: calc(100% + 6px); text-align: center; font-size: 11px; letter-spacing: .14em;
  text-shadow: 0 0 3px #000, 0 1px 2px #000; opacity: .8; white-space: nowrap; }
.tc-thr { position: absolute; right: -16px; top: 8%; bottom: 8%; width: 6px; border: 1px solid rgba(255,255,255,.6); background: rgba(0,0,0,.4); }
.tc-thr i { position: absolute; left: 0; right: 0; bottom: 0; background: #f4f4f4; }
.tc-btn { position: absolute; pointer-events: auto; touch-action: none; box-sizing: border-box; width: var(--s); height: var(--s);
  display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; line-height: 1.05; font-size: calc(12px * var(--k, 1)); letter-spacing: .08em;
  border: 2px solid rgba(255,255,255,.75); background: rgba(0,0,0,.42); border-radius: 50%; text-shadow: 0 1px 2px #000;
  box-shadow: 0 0 0 1px rgba(0,0,0,.7); }
.tc-btn.tc-sq { border-radius: 10px; }
.tc-btn.tc-down { background: #f4f4f4; color: #000; text-shadow: none; }
.tc-btn.tc-hot { border-color: #ff5a4a; }
.tc-btn small { display: block; font-size: 9px; opacity: .8; letter-spacing: .1em; }
.tc-pads { position: absolute; left: 0; right: 0; bottom: calc(14px + env(safe-area-inset-bottom)); display: none; justify-content: center; gap: 12px; pointer-events: none; }
.tc-pads.tc-on { display: flex; }
.tc-pads .tc-btn { position: relative; --s: auto; width: auto; height: 56px; min-width: 120px; padding: 0 14px; border-radius: 10px; font-size: 13px; }
.tc-turn { position: fixed; inset: 0; z-index: 40; display: none; align-items: center; justify-content: center; flex-direction: column; gap: 16px;
  background: rgba(6,8,12,.92); color: #f4f4f4; font: 700 16px/1.4 Consolas, "Courier New", monospace; letter-spacing: .14em; text-align: center; padding: 24px; }
.tc-turn.tc-on { display: flex; }
.tc-turn b { display: block; width: 46px; height: 76px; border: 3px solid #f4f4f4; border-radius: 8px; animation: tc-rot 1.8s ease-in-out infinite; }
@keyframes tc-rot { 0%, 25% { transform: rotate(0); } 60%, 100% { transform: rotate(-90deg); } }
`;

/** True when this looks like a phone or tablet: a coarse primary pointer, or touch with no fine pointer at all. */
export function isTouchDevice() {
  try {
    if (matchMedia('(pointer: coarse)').matches) return true;
    return (navigator.maxTouchPoints || 0) > 0 && !matchMedia('(any-pointer: fine)').matches;
  } catch { return false; }
}

/** Pure stick maths: thumb offset (px) from the base centre -> -1..1 per axis (up is +), clamped to the ring. */
export function stickValue(dx, dy, radius, dead = 0.08) {
  const m = Math.hypot(dx, dy);
  if (!(radius > 0) || m === 0) return [0, 0, 0, 0];
  const k = Math.min(1, m / radius);
  const ux = dx / m, uy = dy / m;
  const v = k <= dead ? 0 : (k - dead) / (1 - dead);
  return [ux * v, -uy * v, ux * k * radius, uy * k * radius];   // value x, value y, knob x, knob y (px)
}

export function createTouchControls(game) {
  const state = { lx: 0, ly: 0, rx: 0, ry: 0, throttle: 0, up: false, down: false, boost: false, arm: false, pause: false, cam: false, selfDestruct: false, pad: 0, fresh: false, dx: 0, dy: 0, aimSpeed: 1, boostPush: false };
  const api = { enabled: false, visible: false, objOpen: false, state, refresh };
  if (typeof document === 'undefined') return api;

  const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
  const root = document.createElement('div'); root.className = 'tc-root'; document.body.appendChild(root);
  const turn = document.createElement('div'); turn.className = 'tc-turn';
  turn.innerHTML = '<b></b><span>TURN YOUR PHONE SIDEWAYS<br>TO FLY</span>';
  document.body.appendChild(turn);

  const el = (cls, html, parent = root) => { const d = document.createElement('div'); d.className = cls; if (html) d.innerHTML = html; parent.appendChild(d); return d; };
  const zoneL = el('tc-zone tc-l'), zoneR = el('tc-zone tc-r');
  const mkStick = (zone, cap) => {
    const base = el('tc-base', '', zone); const knob = el('tc-knob', '', base); const c = el('tc-cap', cap, base);
    return { zone, base, knob, cap: c, uses: 0, id: null, cx: 0, cy: 0, restX: 0, restY: 0 };
  };
  const L = mkStick(zoneL, 'MOVE'), R = mkStick(zoneR, 'AIM');
  const thr = el('tc-thr', '<i></i>', L.base); const thrBar = thr.firstChild;

  const buttons = {};
  function mkBtn(key, label, pos, opts = {}) {
    const b = el('tc-btn' + (opts.sq ? ' tc-sq' : ''), label);
    for (const [k, v] of Object.entries(pos)) b.style.setProperty(k.replace(/[A-Z]/g, m => '-' + m.toLowerCase()), v);
    b.dataset.key = key;
    const ids = new Set();
    const down = e => {
      e.preventDefault(); e.stopPropagation();
      try { b.setPointerCapture(e.pointerId); } catch { /* old browsers */ }
      ids.add(e.pointerId); press(key, true, opts); b.classList.add('tc-down'); buzz(8);
      kick();
    };
    const up = e => { if (!ids.delete(e.pointerId)) return; if (!ids.size) { press(key, false, opts); b.classList.remove('tc-down'); } };
    b.addEventListener('pointerdown', down);
    b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
    b.addEventListener('contextmenu', e => e.preventDefault());
    buttons[key] = { el: b, ids, opts };
    return b;
  }
  function press(key, on, opts) {
    if (opts.toggle) { if (on) opts.toggle(); return; }
    if (key.startsWith('pad')) { state.pad = on ? Number(key.slice(3)) : 0; return; }
    state[key] = on;
  }
  // right-hand column (sizes in px, kept inside the iPhone notch / home bar safe areas)
  const sa = (side, px) => `calc(${px}px * var(--k, 1) + env(safe-area-inset-${side}))`;
  const sz = px => `calc(${px}px * var(--k, 1))`;
  mkBtn('down', 'DESC', { '--s': sz(66), right: sa('right', 14), bottom: sa('bottom', 14) });
  mkBtn('up', 'CLIMB', { '--s': sz(78), right: sa('right', 8), bottom: sa('bottom', 92) });
  mkBtn('boost', 'BOOST', { '--s': sz(62), right: sa('right', 96), bottom: sa('bottom', 150) });
  mkBtn('arm', 'ARM', { '--s': sz(52), right: sa('right', 104), bottom: sa('bottom', 222) });
  mkBtn('pause', 'II', { '--s': sz(44), right: sa('right', 14), top: '150px' }, { sq: true });   // top set in layout(), under the HUD scope
  mkBtn('cam', 'CAM', { '--s': sz(44), left: sa('left', 64), top: '36%' }, { sq: true });
  mkBtn('obj', 'OBJ', { '--s': sz(44), left: sa('left', 12), top: '36%' }, { sq: true, toggle: () => { api.objOpen = !api.objOpen; } });
  mkBtn('selfDestruct', 'SPARE<small>HOLD</small>', { '--s': sz(48), left: sa('left', 12), top: `calc(36% + ${sz(54)})` }, { sq: true });
  buttons.selfDestruct.el.classList.add('tc-hot');
  const pads = el('tc-pads');
  for (let i = 1; i <= 3; i++) { const b = mkBtn('pad' + i, 'PAD ' + i, {}); pads.appendChild(b); }

  // ---- sticks: the base jumps to where the thumb lands; it rests at a default spot when idle
  let radius = 60;
  function layout() {
    const W = innerWidth, H = innerHeight;
    const k = sizeK();
    root.style.setProperty('--k', String(k));
    radius = Math.round(Math.max(40, Math.min(86, Math.min(W, H) * 0.16 * k)));
    const d = radius * 2;
    for (const s of [L, R]) s.base.style.setProperty('--d', d + 'px');
    const zl = zoneL.getBoundingClientRect(), zr = zoneR.getBoundingClientRect();
    L.restX = Math.max(radius + 24, W * 0.13); L.restY = zl.height - radius - 30;
    R.restX = Math.max(radius + 20, zr.width - 150 - radius); R.restY = zl.height - radius - 30;
    for (const s of [L, R]) if (s.id === null) placeBase(s, s.restX, s.restY);
    // pause sits just under the HUD's scope (hud.js: scope centre 120u + R, R = 54u, u as the HUD sizes it on touch)
    const hs = Number(game.settings && game.settings.hudScale) || 1;
    const uH = Math.min(2.4, Math.max(0.62, Math.min(H / 720, W / 1100))) * hs;
    buttons.pause.el.style.top = `calc(${Math.round(228 * uH + 10)}px + env(safe-area-inset-top))`;
    restKnobs();
  }
  /** Keep the whole ring on screen: a thumb that lands near an edge still gets full travel. */
  function clampBase(s, x, y) {
    const z = s.zone.getBoundingClientRect(), m = radius + 4;
    return [Math.min(Math.max(x, m), Math.max(m, z.width - m)), Math.min(Math.max(y, m), Math.max(m, z.height - m))];
  }
  function placeBase(s, x, y) { s.cx = x; s.cy = y; s.base.style.left = x + 'px'; s.base.style.top = y + 'px'; }
  function knob(s, x, y) { s.knob.style.transform = `translate(${x}px, ${y}px)`; }
  const rateLayout = () => { const st = game.settings || {}; return st.flightMode === 'acro' || !!st.rigidCam; };
  const dragAim = () => !rateLayout() && ((game.settings && game.settings.touchAim) || 'drag') !== 'stick';
  function sizeK() {
    const v = Number(game.settings && game.settings.touchSize), k = v >= 0.6 && v <= 1.6 ? v : 1;
    return Math.min(k, Math.max(0.85, innerHeight / 360));    // a short phone cannot fit Large without buttons overlapping
  }
  let dragX = 0, dragY = 0;
  const PUSH = 1.3;                       // left stick pulled this far past its ring (x radius), mostly forward: boost
  function restKnobs() {
    if (L.id === null) knob(L, 0, rateLayout() ? (1 - 2 * state.throttle) * radius : 0);
    if (R.id === null) knob(R, 0, 0);
    thrBar.style.height = Math.round(state.throttle * 100) + '%';
  }
  function stickMove(s, x, y) {
    const rate = rateLayout(), isL = s === L;
    if (isL && rate) {
      // throttle: absolute (the knob height is the throttle), yaw springs back
      const t = Math.max(0, Math.min(1, 0.5 - (y - s.cy) / (2 * radius)));
      state.throttle = t;
      const [vx, , kx] = stickValue(x - s.cx, 0, radius);
      state.lx = vx; state.ly = 0;
      knob(s, kx, (1 - 2 * t) * radius);
      thrBar.style.height = Math.round(t * 100) + '%';
      return;
    }
    if (!isL && dragAim()) {
      // drag-to-aim: the thumb's travel since the last event turns the aim; the ring just marks where it is
      state.dx += x - dragX; state.dy += y - dragY; dragX = x; dragY = y;
      const ox = x - s.cx, oy = y - s.cy, m = Math.hypot(ox, oy), lim = radius * 0.8;
      knob(s, m > lim ? ox * lim / m : ox, m > lim ? oy * lim / m : oy);
      if (m > radius * 1.6) placeBase(s, ...clampBase(s, x - ox * radius / m, y - oy * radius / m));   // the ring follows a long swipe
      return;
    }
    const [vx, vy, kx, ky] = stickValue(x - s.cx, y - s.cy, radius);
    if (isL) {
      state.lx = vx; state.ly = vy;
      const far = Math.hypot(x - s.cx, y - s.cy) / radius;
      const push = !rate && far >= PUSH && vy > 0.6;
      if (push !== state.boostPush) { state.boostPush = push; s.base.classList.toggle('tc-boost', push); if (push) buzz(12); }
    } else { state.rx = vx; state.ry = vy; }
    knob(s, kx, ky);
  }
  function stickDown(s, e) {
    if (s.id !== null) return;
    e.preventDefault();
    try { s.zone.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    s.id = e.pointerId;
    const z = s.zone.getBoundingClientRect();
    let x = e.clientX - z.left, y = e.clientY - z.top;
    // acro throttle: put the base where the knob already shows the current throttle, so a touch never jumps it
    if (s === L && rateLayout()) placeBase(s, clampBase(s, x, y)[0], y - (1 - 2 * state.throttle) * radius);
    else if (s === R && dragAim()) { dragX = x; dragY = y; placeBase(s, x, y); }
    else placeBase(s, ...clampBase(s, x, y));
    s.base.classList.add('tc-live');
    if (++s.uses >= 3) s.cap.classList.add('tc-learned');      // the caption has done its job once the stick is in use
    stickMove(s, x, y);
    kick();
  }
  function stickMoveEv(s, e) {
    if (s.id !== e.pointerId) return;
    const z = s.zone.getBoundingClientRect();
    stickMove(s, e.clientX - z.left, e.clientY - z.top);
  }
  function stickUp(s, e) {
    if (s.id !== e.pointerId) return;
    s.id = null; s.base.classList.remove('tc-live');
    if (s === L) { state.lx = 0; state.ly = 0; state.boostPush = false; s.base.classList.remove('tc-boost'); } else { state.rx = 0; state.ry = 0; }
    placeBase(s, s.restX, s.restY); restKnobs();
  }
  for (const s of [L, R]) {
    s.zone.addEventListener('pointerdown', e => stickDown(s, e));
    s.zone.addEventListener('pointermove', e => stickMoveEv(s, e));
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) s.zone.addEventListener(t, e => stickUp(s, e));
  }
  root.addEventListener('contextmenu', e => e.preventDefault());

  function releaseAll() {
    for (const s of [L, R]) if (s.id !== null) stickUp(s, { pointerId: s.id });
    for (const k of Object.keys(buttons)) { const b = buttons[k]; b.ids.clear(); b.el.classList.remove('tc-down'); if (!b.opts.toggle) press(k, false, b.opts); }
    state.lx = state.ly = state.rx = state.ry = 0; state.pad = 0; state.dx = state.dy = 0; state.boostPush = false;
  }

  // ---- fullscreen and landscape (a user gesture is needed: called from the tap that starts a mission)
  function goFullscreen() {
    if (!api.enabled || game.bot) return;
    if (navigator.userActivation && !navigator.userActivation.isActive) return;   // only from a tap (a ?mission= link starts without one)
    const d = document, de = d.documentElement;
    try {
      if (!d.fullscreenElement && de.requestFullscreen && d.fullscreenEnabled !== false) {
        const p = de.requestFullscreen({ navigationUI: 'hide' });
        if (p && p.then) p.then(lockLandscape, () => {}); else lockLandscape();
      } else lockLandscape();
    } catch { /* not allowed here */ }
  }
  function lockLandscape() { try { const o = screen.orientation; if (o && o.lock) o.lock('landscape').catch(() => {}); } catch { /* ignore */ } }

  // ---- on / off and per-frame visibility
  let wantSeen = false;
  function decide() {
    const mode = (game.settings && game.settings.touchControls) || 'auto';
    const on = mode === 'on' || (mode === 'auto' && (isTouchDevice() || wantSeen));
    if (on === api.enabled) return;
    api.enabled = on;
    document.documentElement.classList.toggle('tc-touch', on);
    if (on) api.objOpen = false;            // small screen: objectives on the OBJ button, the feed stays clear
    if (!on) { releaseAll(); game.input && game.input.setTouch && game.input.setTouch(null); }
    else if (game.input && game.input.setTouch) game.input.setTouch(state);
    refresh();
  }
  function refresh() {
    const vis = api.enabled && game.state === 'playing' && !game.bot && !game.hideHud;
    if (vis !== api.visible) {
      api.visible = vis;
      root.classList.toggle('tc-on', vis);
      if (vis) { state.fresh = true; layout(); } else releaseAll();
    }
    const portrait = vis && innerHeight > innerWidth * 1.05;
    // held upright mid-mission: pause (the pause menu works upright too), so nothing flies on unattended
    if (portrait && game.pause && game.player && game.player.state !== 'selecting' && game.player.state !== 'ready') { game.pause(); return; }
    turn.classList.toggle('tc-on', portrait);
    if (!vis) return;
    const rate = rateLayout();
    const drag = dragAim();
    setText(L.cap, rate ? 'THROTTLE / YAW' : 'MOVE  -  PUSH OUT: BOOST');
    setText(R.cap, rate ? 'ROLL / PITCH' : drag ? 'DRAG TO AIM' : 'AIM');
    R.base.classList.toggle('tc-drag', drag);
    { const v = Number(game.settings && game.settings.touchAimSpeed); state.aimSpeed = v > 0 ? v : 1; }
    if (sizeK() !== lastK) { lastK = sizeK(); layout(); }
    // ARM: in angle mode CLIMB already arms, so ARM only shows where it is needed (on the ground, turtled)
    const pst = game.player && game.player.state;
    const armVis = rate || pst === 'ready' || pst === 'landed' || pst === 'flipped';
    buttons.arm.el.style.display = armVis ? '' : 'none';
    if (!armVis && buttons.arm.ids.size) { buttons.arm.ids.clear(); press('arm', false, {}); buttons.arm.el.classList.remove('tc-down'); }
    thr.style.display = rate ? '' : 'none';
    const pl = game.player, selecting = !!pl && pl.state === 'selecting';
    const nPads = (game.world && game.world.pads && game.world.pads.length) || 0;
    pads.classList.toggle('tc-on', selecting && nPads > 1);
    for (let i = 1; i <= 3; i++) {
      const b = buttons['pad' + i].el, p = game.world && game.world.pads && game.world.pads[i - 1];
      b.style.display = selecting && i <= nPads ? '' : 'none';
      if (p) { const t = 'PAD ' + i + '<small>' + String(p.name || '').toUpperCase().replace(/[<>&]/g, '') + '</small>'; if (b.innerHTML !== t) b.innerHTML = t; }
    }
    buttons.obj.el.classList.toggle('tc-down', api.objOpen);
    if (!rate && L.id === null) restKnobs();
  }
  let lastK = 1;
  function setText(e, t) { if (e.textContent !== t) e.textContent = t; }
  // short vibrations (Android; iPhones have no web vibration): presses, hits taken, kills
  function buzz(p) { if (!api.visible || (game.settings && game.settings.touchHaptics === false)) return; try { navigator.vibrate && navigator.vibrate(p); } catch { /* ignore */ } }
  /** Screen rectangles (CSS px) the controls cover, for the HUD to keep its labels and arrows clear of. */
  let rectCache = [], rectAt = -1;
  api.rects = () => {
    const now = performance.now();
    if (now - rectAt > 300) {
      rectAt = now; rectCache = [];
      for (const k of Object.keys(buttons)) { const b = buttons[k].el; if (b.offsetParent && !k.startsWith('pad')) { const r = b.getBoundingClientRect(); rectCache.push([r.left - 6, r.top - 6, r.width + 12, r.height + 12]); } }
    }
    return rectCache;
  };
  let raf = 0;
  function tick() { raf = 0; refresh(); if (api.visible || turn.classList.contains('tc-on')) kick(); }
  function kick() { if (!raf) raf = requestAnimationFrame(tick); }

  addEventListener('touchstart', () => { if (!wantSeen) { wantSeen = true; decide(); } }, { capture: true, passive: true });
  addEventListener('resize', () => { if (api.visible) layout(); refresh(); });
  addEventListener('blur', releaseAll);
  const E = game.events;
  if (E) {
    E.on('game:start', () => { goFullscreen(); refresh(); kick(); });
    E.on('game:resume', () => { goFullscreen(); refresh(); kick(); });
    E.on('game:pause', () => refresh());
    E.on('player:damaged', () => buzz(35));
    E.on('enemy:killed', p => { if (p && p.byPlayer) buzz([18, 40, 30]); });
    E.on('settings:changed', p => { if (!p || p.key === 'touchControls') decide(); if (!p || p.key === 'flightMode' || p.key === 'rigidCam') { state.throttle = 0; restKnobs(); } refresh(); });
  }
  api.releaseAll = releaseAll;
  api.decide = decide;
  decide();
  setInterval(refresh, 250);              // state changes that fire no event (game over, debrief, menus)
  return api;
}
