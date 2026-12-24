// Keyboard + mouse (pointer lock) + gamepad input, producing one `controls` object per frame.
//
// Structure: `createInputCore(opts)` is pure (no DOM) and holds all mapping logic, so it is unit
// tested in Node by feeding it keyDown/keyUp/mouseMove/setGamepad calls. `createInput(domElement, opts)`
// wires the DOM and navigator.getGamepads() to a core.
//
// Options (input.setOptions(game.settings) on start and on 'settings:changed'; the player module also
// pushes them every frame if input.setOptions exists):
//   flightMode 'angle' | 'acro', rigidCam (angle with a rigid camera uses the rate layout too),
//   sensitivity (mouse multiplier), invertY, expo (gamepad stick expo 0..1),
//   throttleMode 'trigger' (RT = throttle 0..1, default) | 'stick' (left stick Y, centre = hover)
//
// Layouts
//   angle (default): W/S throttle / brake, A/D strafe, Space/C climb / descend, mouse aims, arrows = aim rates.
//                    Gamepad: left stick move, right stick aim, RT throttle (full = boost), LT brake, A/B climb.
//   rate (acro, rigid angle): W/S (and Space/C) raise / lower the collective, A/D roll, arrows yaw / pitch,
//                    mouse rotates the frame (acro) or sets yaw and pitch tilt (rigid).
//                    Gamepad (mode 2): RT throttle (or left stick Y), left stick X yaw, right stick roll / pitch
//                    (stick forward = nose down), X or RB boost.
//
// controls (see docs/ARCHITECTURE.md and docs/CAMPAIGN.md):
//   forward, strafe, vertical, yawRate, pitchRate, rollRate   -1..1
//   throttle                 0..1 absolute collective from a gamepad, or -1 when none (keyboard)
//   lookYaw, lookPitch       radians this frame from the mouse (right / nose-up are +)
//   boost                    held
//   padSelect                0 or 1..3 on the frame pressed
//   selfDestruct             true once after holding R / gamepad Y for selfDestructHold seconds
//   pause, debug, confirm, arm, modeToggle    edge-triggered
//   viewCycle                edge: next camera view (V, gamepad d-pad down, touch CAM)
//   device                   'keyboard' | 'gamepad' | 'touch' (last used)
// Extensions: selfDestructProgress (0..1 while holding), armHeld (arm key held: turtle flip), lockLost.
//
// Radios and non-standard gamepads: settings.padMap = { roll, pitch, yaw, throttle: { axis, invert },
//   deadzone, throttleCentered } maps raw axes (after invert: roll + = right, pitch + = stick forward,
//   yaw + = right, throttle -1 = low .. +1 = full; throttleCentered = a spring-centred throttle stick).
//   null / absent = the standard gamepad mapping. input.padAxes() gives the raw axes of the active pad,
//   input.detectAxis(cb) calls cb({ axis, delta }) once for the axis moved furthest (> 0.5) since the call
//   ("move the stick" assignment); it returns a cancel function.
//   With a padMap: rate layout = roll / pitch / yaw rates and absolute throttle; angle layout = pitch stick
//   aims up / down (stick forward = nose down), roll stick (or yaw when roll is centred) aims left / right,
//   throttle 0..1 drives forward (low = hold position), climb / descend on buttons (A / B or LB).
// Touch (phones, tablets): ui/touch.js draws two thumb sticks and buttons and calls core.setTouch(state) every
//   frame (null when the overlay is off). state = { lx, ly, rx, ry (-1..1, up and right are +), throttle (0..1, the
//   rate layout's left stick, which stays where it is left), dx, dy (drag-to-aim
//   pixels since the last frame, consumed here), aimSpeed (drag multiplier), boostPush (left stick pushed past its
//   ring), up, down, boost, arm, pause, cam, selfDestruct, pad (0..3), fresh (set when the overlay appears) }.
//   Angle layout mirrors the gamepad: left stick moves, right stick aims, CLIMB / DESCEND buttons (CLIMB also arms).
//   Rate layout is mode 2: left stick throttle (Y) and yaw (X), right stick roll and pitch (forward = nose down).
//   controls.device is 'touch' while the overlay is in use.
// input.requireRelease(): Space / Enter / E (pad A, BACK, RS, START) held now count as up until released
//   (called at mission start and resume so a key held from a menu cannot arm or lift off).
import { registerTuning, TUNING } from '../config.js';
import { clamp } from './math.js';

export const INPUT = registerTuning('input', {
  mouseSensitivity: 0.0022,   // radians per pixel (times game.settings.sensitivity)
  invertY: false,
  stickDeadzone: 0.14,        // radial dead zone for both sticks
  triggerDeadzone: 0.06,
  stickExpo: 0.3,             // 0 = linear, 1 = cubic (game.settings.expo overrides)
  throttleDeadband: 0.05,     // stick-centre throttle: dead band around hover
  keyRampRate: 6,             // rate layout: a digital key moves the stick this much per second
  keyHalf: 0.5,               // ... toward this deflection first
  keyFullAfter: 0.4,          // s held before it goes to full deflection
  touchAimRad: 0.0055,        // drag-to-aim on a touch screen: radians per CSS pixel of thumb travel (times touchAimSpeed)
  refFovDeg: 82,              // mouse sensitivity is as set at this field of view, scaled by tan(fov / 2)
  selfDestructHold: 0.8,      // s
}, {
  mouseSensitivity: { min: 0.0003, max: 0.008, step: 0.0001 },
  stickDeadzone: { min: 0, max: 0.4, step: 0.01 },
  triggerDeadzone: { min: 0, max: 0.4, step: 0.01 },
  stickExpo: { min: 0, max: 1, step: 0.05 },
  throttleDeadband: { min: 0, max: 0.2, step: 0.005 },
  keyRampRate: { min: 1, max: 60, step: 0.5 }, keyHalf: { min: 0.1, max: 1, step: 0.05 }, keyFullAfter: { min: 0, max: 2, step: 0.05 },
  refFovDeg: { min: 40, max: 130, step: 1 }, touchAimRad: { min: 0.001, max: 0.02, step: 0.0005 },
  selfDestructHold: { min: 0.2, max: 3, step: 0.05 },
});

// Standard gamepad mapping indices
export const PAD = {
  A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, LS: 10, RS: 11,
  UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15,
};

const KEY = {
  forward: ['KeyW'], back: ['KeyS'], left: ['KeyA'], right: ['KeyD'],
  up: ['Space'], down: ['KeyC', 'KeyQ'],          // never Ctrl: Ctrl+W closes the tab
  yawL: ['ArrowLeft'], yawR: ['ArrowRight'], pitchU: ['ArrowUp'], pitchD: ['ArrowDown'],
  boost: ['ShiftLeft', 'ShiftRight'],
  pad1: ['Digit1', 'Numpad1'], pad2: ['Digit2', 'Numpad2'], pad3: ['Digit3', 'Numpad3'],
  selfDestruct: ['KeyR'],
  arm: ['KeyE', 'Enter', 'NumpadEnter'], modeToggle: ['KeyM'], camera: ['KeyV'],
  pause: ['Escape', 'KeyP'], debug: ['F1', 'Backquote'], confirm: ['Enter', 'NumpadEnter', 'Space'],
};
// ---- key rebinding (keyboard only; gamepad buttons stay fixed)
// settings.keys = { action: code | [codes] } overrides these actions; anything else is dropped on load.
/** Actions the player may rebind, in the order the controls page lists them. */
export const REBINDABLE = ['forward', 'back', 'left', 'right', 'up', 'down', 'yawL', 'yawR', 'pitchU', 'pitchD',
  'boost', 'arm', 'selfDestruct', 'modeToggle', 'camera', 'pad1', 'pad2', 'pad3'];
/** Keys that can never be bound: menus, pause, the HUD (Tab, N mute), the browser (Ctrl+W and friends). */
export const RESERVED_KEYS = new Set(['Escape', 'KeyP', 'Tab', 'KeyN', 'F1', 'Backquote', 'Enter', 'NumpadEnter',
  'ControlLeft', 'ControlRight', 'MetaLeft', 'MetaRight', 'AltLeft', 'AltRight', 'ContextMenu', 'CapsLock', 'F5', 'F11', 'F12']);
const DEFAULT_KEYS = Object.freeze(Object.fromEntries(Object.entries(KEY).map(([k, v]) => [k, Object.freeze(v.slice())])));
const CODE_RE = /^[A-Za-z][A-Za-z0-9]{0,23}$/;
/** settings.keys cleaned: only rebindable actions, only plausible non-reserved code strings, no empty lists. */
export function validKeys(k) {
  const out = {};
  if (!k || typeof k !== 'object' || Array.isArray(k)) return out;
  for (const a of REBINDABLE) {
    if (!Object.prototype.hasOwnProperty.call(k, a)) continue;
    const list = (Array.isArray(k[a]) ? k[a] : [k[a]]).filter(c => typeof c === 'string' && CODE_RE.test(c) && (!RESERVED_KEYS.has(c) || DEFAULT_KEYS[a].includes(c))); // a reserved key only where it is a default (Enter arms)
    if (list.length) out[a] = [...new Set(list)].slice(0, 3);
  }
  return out;
}
const RELEASE_KEYS = [];
/** Key codes the game uses (the DOM layer calls preventDefault on these); follows rebinding. */
export const GAME_KEYS = new Set();
let keysVersion = 0;
/** Apply a (validated) binding map over the defaults, for every input core. Returns the cleaned map. */
export function applyKeys(k) {
  const v = validKeys(k);
  for (const a of Object.keys(DEFAULT_KEYS)) KEY[a] = (v[a] || DEFAULT_KEYS[a]).slice();
  // a key moved to one action leaves any default action that still had it (no double meaning)
  for (const a of Object.keys(v)) for (const c of v[a]) for (const b of REBINDABLE) if (b !== a && !v[b]) KEY[b] = KEY[b].filter(x => x !== c);
  RELEASE_KEYS.length = 0; for (const c of new Set([...KEY.up, ...KEY.arm, ...KEY.confirm])) RELEASE_KEYS.push(c);
  GAME_KEYS.clear(); for (const c of Object.values(KEY).flat()) GAME_KEYS.add(c);
  keysVersion++;
  return v;
}
/** The live key codes of an action (a copy), and a counter that changes whenever bindings change. */
export const keysOf = action => (KEY[action] || []).slice();
export const defaultKeysOf = action => (DEFAULT_KEYS[action] || []).slice();
export const getKeysVersion = () => keysVersion;
/** Short on-screen name of a key code: KeyW -> W, Digit1 -> 1, ArrowUp -> Up, ShiftLeft -> Shift. */
export function keyLabel(code) {
  if (typeof code !== 'string') return '?';
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1];
  if ((m = /^Digit(\d)$/.exec(code))) return m[1];
  if ((m = /^Numpad(\d)$/.exec(code))) return 'Num ' + m[1];
  if (code === 'NumpadEnter') return 'Num Enter';
  if ((m = /^Arrow(\w+)$/.exec(code))) return m[1];
  if ((m = /^(Shift|Control|Alt|Meta)(Left|Right)$/.exec(code))) return m[1] === 'Control' ? 'Ctrl' : m[1];
  const named = { Space: 'Space', Backspace: 'Bksp', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\', BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=' };
  return named[code] || code;
}
applyKeys(null);
const RELEASE_BUTTONS = [PAD.A, PAD.BACK, PAD.RS, PAD.START];
// GAME_KEYS (declared with the rebinding code above) is kept in step with the live bindings by applyKeys().

/** Radial dead zone with rescale: returns [x, y] in -1..1. */
export function radialDeadzone(x, y, dz) {
  const m = Math.hypot(x, y);
  if (m <= dz || m === 0) return [0, 0];
  const k = Math.min(1, (m - dz) / (1 - dz)) / m;
  return [x * k, y * k];
}
/** Blend between linear and cubic response, keeps sign. */
export const expo = (v, e) => v * (1 - e) + v * v * v * e;
const trig = (v, dz) => (v <= dz ? 0 : Math.min(1, (v - dz) / (1 - dz)));

/** Throttle stick position that holds a hover (mirrors flight.hoverThrottle, read from the tuning). */
export function hoverStick() {
  const P = TUNING.physics || {};
  return Math.pow(1 / Math.max(1.01, P.thrustToWeight ?? 5), 1 / Math.max(0.2, P.throttleExpo ?? 1.45));
}
/** Left stick Y (-1 down .. 1 up) to throttle 0..1 with the centre at hover and a dead band around it. */
export function stickThrottle(y, hover = hoverStick(), band = INPUT.throttleDeadband) {
  const a = Math.abs(y);
  if (a <= band) return hover;
  const k = (a - band) / (1 - band);
  return y > 0 ? hover + (1 - hover) * k : hover * (1 - k);
}

/** A padMap from settings, or null when absent / unusable (falls back to the standard mapping). */
function validPadMap(m) {
  if (!m || typeof m !== 'object') return null;
  const ok = a => !a || (Number.isInteger(a.axis) && a.axis >= 0);
  if (!ok(m.roll) || !ok(m.pitch) || !ok(m.yaw) || !ok(m.throttle)) return null;
  if (!m.roll && !m.pitch && !m.yaw && !m.throttle) return null;
  return m;
}

export function emptyControls() {
  return {
    forward: 0, strafe: 0, vertical: 0, yawRate: 0, pitchRate: 0, rollRate: 0, throttle: -1, lookYaw: 0, lookPitch: 0,
    boost: false, padSelect: 0, selfDestruct: false, selfDestructProgress: 0,
    pause: false, debug: false, confirm: false, arm: false, armHeld: false, modeToggle: false, viewCycle: false, lockLost: false, device: 'keyboard',
  };
}

/** DOM-free input state machine. */
export function createInputCore(opts = {}) {
  const held = new Set();      // key codes currently down
  const pressed = new Set();   // key codes pressed since the last update (edge, once per press)
  let mdx = 0, mdy = 0;
  let pad = null;              // { axes: number[], buttons: number[] (0..1) } or null
  let padPrev = [];
  let device = 'keyboard';
  let holdTime = 0, holdFired = false;
  let lockLost = false, padPrevThr = null;
  let touch = null;            // the touch overlay's state (see setTouch) or null
  const touchPrev = { up: false, arm: false, pause: false, cam: false, pad: 0 };
  const controls = emptyControls();
  const o = { flightMode: 'angle', rigidCam: false, sensitivity: 1, invertY: null, expo: null, throttleMode: 'trigger', fov: 0, padMap: null };
  let detect = null;           // { cb, base: number[] } while waiting for an axis to move
  const axesOut = [];
  // rate layout: digital keys ramp like a stick (roll, pitch, yaw)
  const ramp = { roll: 0, pitch: 0, yaw: 0, tRoll: 0, tPitch: 0, tYaw: 0 };
  function rampKey(axis, tKey, dir, dt) {
    if (!dir) { ramp[tKey] = 0; ramp[axis] = 0; return 0; }
    if (Math.sign(ramp[axis]) !== dir && ramp[axis] !== 0) { ramp[axis] = 0; ramp[tKey] = 0; }
    ramp[tKey] += dt;
    const target = dir * (ramp[tKey] >= INPUT.keyFullAfter ? 1 : INPUT.keyHalf);
    const step = INPUT.keyRampRate * dt;
    ramp[axis] += clamp(target - ramp[axis], -step, step);
    return ramp[axis];
  }

  // keys / buttons that must be released once before they count again (requireRelease)
  const blocked = new Set();
  const padBlk = [];
  const btF = [];
  const any = (codes) => codes.some(c => held.has(c) && !blocked.has(c));
  const anyEdge = (codes) => codes.some(c => pressed.has(c) && !blocked.has(c));

  const core = {
    controls,
    options: o,
    /** Accepts game.settings (or any subset): flightMode, rigidCam, sensitivity, invertY, expo, throttleMode. */
    setOptions(s = {}) {
      if (!s) return;
      if (s.flightMode !== undefined) o.flightMode = s.flightMode === 'acro' ? 'acro' : 'angle';
      if (s.rigidCam !== undefined) o.rigidCam = !!s.rigidCam;
      if (typeof s.sensitivity === 'number' && s.sensitivity > 0) o.sensitivity = s.sensitivity;
      if (s.invertY !== undefined) o.invertY = !!s.invertY;
      if (typeof s.expo === 'number') o.expo = clamp(s.expo, 0, 1);
      if (s.throttleMode !== undefined) o.throttleMode = s.throttleMode === 'stick' ? 'stick' : 'trigger';
      if (s.padMap !== undefined) o.padMap = validPadMap(s.padMap);
      if (s.keys !== undefined) applyKeys(s.keys);   // keyboard bindings (validated; unknown actions dropped)
    },
    /** Current camera field of view (degrees): mouse sensitivity scales with tan(fov / 2). */
    setFov(fov) { if (typeof fov === 'number' && fov > 1) o.fov = fov; },
    /** 'angle' (aim layout) or 'rate' (acro / rigid angle stick layout). */
    get layout() { return o.flightMode === 'acro' || o.rigidCam ? 'rate' : 'angle'; },
    keyDown(code, repeat = false) {
      device = 'keyboard';
      if (held.has(code) || repeat) return;   // auto-repeat never re-fires edges
      held.add(code); pressed.add(code);
    },
    keyUp(code) { held.delete(code); blocked.delete(code); },
    /** Climb, arm and confirm keys (Space, Enter, E; pad A, BACK, RS, START) held right now are ignored until
     *  released once: a key still down from a menu (briefing, pause) must not arm or lift off the drone. */
    requireRelease() {
      for (const k of RELEASE_KEYS) if (held.has(k)) { blocked.add(k); pressed.delete(k); }
      const bt = pad?.buttons || [];
      for (const i of RELEASE_BUTTONS) if ((bt[i] || 0) > 0.5) padBlk[i] = true;
    },
    mouseMove(dx, dy) { mdx += dx; mdy += dy; device = 'keyboard'; },
    mouseButton() { device = 'keyboard'; },
    /** snapshot: { axes: [lx, ly, rx, ry], buttons: [value 0..1 per index] } or null when disconnected */
    setGamepad(snapshot) {
      // the active gamepad went away mid-flight: report it like a lost pointer lock (main pauses)
      if (pad && !snapshot && device === 'gamepad') { lockLost = true; device = 'keyboard'; }
      pad = snapshot;
    },
    pointerLockLost() { lockLost = true; },
    /** Touch overlay state for this frame (see the header), or null when the overlay is off. */
    setTouch(state) {
      if (!state && touch && device === 'touch') device = 'keyboard';
      touch = state || null;
    },
    /** Raw axes of the active pad (a reused array; empty when none). */
    padAxes() { const a = pad?.axes || []; axesOut.length = a.length; for (let i = 0; i < a.length; i++) axesOut[i] = a[i] || 0; return axesOut; },
    /** Calls cb({ axis, delta }) once, for the axis moved furthest (> 0.5) from where it was at this call. */
    detectAxis(cb) {
      const base = Array.from(pad?.axes || [], v => v || 0);
      const d = { cb, base };
      detect = d;
      return () => { if (detect === d) detect = null; };
    },
    /** Release everything (window blur, focus loss). */
    releaseAll() {
      held.clear(); pressed.clear(); blocked.clear(); padBlk.length = 0; mdx = mdy = 0; holdTime = 0; holdFired = false;
      padPrev = pad ? pad.buttons.map(v => v > 0.5) : [];
    },
    isHeld: code => held.has(code),

    update(dt) {
      const T = INPUT;
      const c = controls;
      const rate = core.layout === 'rate';
      const invert = o.invertY ?? T.invertY;
      const ex = o.expo ?? T.stickExpo;
      // ---- keyboard
      let forward = (any(KEY.forward) ? 1 : 0) - (any(KEY.back) ? 1 : 0);
      let side = (any(KEY.right) ? 1 : 0) - (any(KEY.left) ? 1 : 0);
      let strafe = rate ? 0 : side, rollRate = rate ? rampKey('roll', 'tRoll', side, dt) : 0;
      let vertical = (any(KEY.up) ? 1 : 0) - (any(KEY.down) ? 1 : 0);
      let yawRate = (any(KEY.yawR) ? 1 : 0) - (any(KEY.yawL) ? 1 : 0);
      let pitchRate = (any(KEY.pitchU) ? 1 : 0) - (any(KEY.pitchD) ? 1 : 0);
      if (rate) { yawRate = rampKey('yaw', 'tYaw', yawRate, dt); pitchRate = rampKey('pitch', 'tPitch', pitchRate, dt); }
      let throttle = -1;
      let boost = any(KEY.boost);
      let padSelect = anyEdge(KEY.pad1) ? 1 : anyEdge(KEY.pad2) ? 2 : anyEdge(KEY.pad3) ? 3 : 0;
      let pause = anyEdge(KEY.pause), debug = anyEdge(KEY.debug), confirm = anyEdge(KEY.confirm);
      let arm = anyEdge(KEY.arm), armHeld = any(KEY.arm), modeToggle = anyEdge(KEY.modeToggle), viewCycle = anyEdge(KEY.camera);
      let sdHeld = any(KEY.selfDestruct);

      // ---- mouse (already gated on pointer lock by the DOM layer)
      const fovK = o.fov > 1 ? Math.tan(o.fov * Math.PI / 360) / Math.tan(T.refFovDeg * Math.PI / 360) : 1;
      const sens = T.mouseSensitivity * o.sensitivity * fovK;
      c.lookYaw = mdx * sens;
      c.lookPitch = mdy * sens * (invert ? 1 : -1);
      mdx = mdy = 0;

      // ---- axis detection ("move the stick")
      if (detect && pad) {
        const a = pad.axes || [];
        let best = -1, bd = 0.5;
        for (let i = 0; i < a.length; i++) { const dv = (a[i] || 0) - (detect.base[i] ?? 0); if (Math.abs(dv) > bd) { bd = Math.abs(dv); best = i; } if (detect.base[i] === undefined) detect.base[i] = a[i] || 0; }
        if (best >= 0) { const d = detect; detect = null; d.cb({ axis: best, delta: (a[best] || 0) - (d.base[best] ?? 0) }); }
      }
      // ---- gamepad (buttons held through requireRelease read as up until released)
      if (pad) {
        const raw = pad.buttons || [];
        btF.length = raw.length;
        for (let k = 0; k < raw.length; k++) { if (padBlk[k] && !((raw[k] || 0) > 0.5)) padBlk[k] = false; btF[k] = padBlk[k] ? 0 : raw[k] || 0; }
      }
      const M = o.padMap;
      if (pad && M) {
        // radio / custom mapping
        const ax = pad.axes || [], bt = btF;
        const get = m => (m && Number.isInteger(m.axis) ? clamp((ax[m.axis] || 0) * (m.invert ? -1 : 1), -1, 1) : 0);
        const dz = typeof M.deadzone === 'number' ? M.deadzone : T.stickDeadzone * 0.5;
        const dead = v => (Math.abs(v) <= dz ? 0 : Math.sign(v) * (Math.abs(v) - dz) / (1 - dz));
        const r = expo(dead(get(M.roll)), ex), pch = expo(dead(get(M.pitch)), ex), y = expo(dead(get(M.yaw)), ex);
        const thrRaw = M.throttle ? get(M.throttle) : -1;
        // a radio is live when it first appears and whenever its throttle or a stick moves
        const active = padPrevThr === null || r || pch || y || (M.throttle && Math.abs(thrRaw - padPrevThr) > 0.02) || bt.some(v => v > 0.5);
        padPrevThr = thrRaw;
        if (active) device = 'gamepad';
        if (device === 'gamepad') {
          if (rate) {
            throttle = M.throttle ? (M.throttleCentered ? stickThrottle(thrRaw) : clamp((thrRaw + 1) / 2, 0, 1)) : throttle;
            rollRate = r || rollRate; yawRate = y || yawRate;
            pitchRate = (invert ? pch : -pch) || pitchRate;        // stick forward = nose down
          } else {
            // angle (aim) layout on a radio: the right stick aims like a mouse (pitch stick = aim pitch rate,
            // stick forward = nose down; roll stick = aim yaw rate, or the yaw stick when roll is centred),
            // the throttle stick is the forward drive (low = stop / hold, high = full; a centred throttle
            // below centre brakes / backs up). Climb and descend stay on buttons or switches: A climb,
            // B / LB descend (the drone holds its height on its own)
            pitchRate = (invert ? pch : -pch) || pitchRate;
            yawRate = (Math.abs(r) >= Math.abs(y) ? r : y) || yawRate;
            if (M.throttle) {
              const drive = M.throttleCentered ? (Math.abs(thrRaw) > 0.1 ? (thrRaw - Math.sign(thrRaw) * 0.1) / 0.9 : 0) : Math.max(0, ((thrRaw + 1) / 2 - 0.05) / 0.95);
              forward = drive || forward;
            }
            const pv = ((bt[PAD.A] || 0) > 0.5 ? 1 : 0) - ((bt[PAD.B] || 0) > 0.5 || (bt[PAD.LB] || 0) > 0.5 ? 1 : 0);
            vertical = pv || vertical;
          }
        }
        const on = i => (bt[i] || 0) > 0.5, edge = i => on(i) && !padPrev[i];
        boost = boost || on(PAD.X) || on(PAD.RB);
        pause = pause || edge(PAD.START);
        arm = arm || edge(PAD.BACK) || edge(PAD.RS);
        armHeld = armHeld || on(PAD.BACK) || on(PAD.RS);
        padPrev.length = bt.length; for (let k = 0; k < bt.length; k++) padPrev[k] = bt[k] > 0.5;
      } else if (pad) {
        const ax = pad.axes || [], bt = btF;
        const b = i => bt[i] || 0, on = i => b(i) > 0.5, edge = i => on(i) && !padPrev[i];
        const [lx, ly] = radialDeadzone(ax[0] || 0, ax[1] || 0, T.stickDeadzone);
        let [rx, ry] = radialDeadzone(ax[2] || 0, ax[3] || 0, T.stickDeadzone);
        rx = expo(rx, ex); ry = expo(ry, ex);
        const rt = trig(b(PAD.RT), T.triggerDeadzone), lt = trig(b(PAD.LT), T.triggerDeadzone);
        const active = lx || ly || rx || ry || rt || lt || bt.some(v => v > 0.5);
        if (active) device = 'gamepad';
        const pick = (k, g) => (Math.abs(g) > Math.abs(k) ? g : k);
        if (rate) {
          // mode 2 sticks: throttle (RT or left Y), yaw left X, roll / pitch on the right stick
          if (o.throttleMode === 'stick') throttle = stickThrottle(-(ax[1] || 0));
          else throttle = rt;
          if (!active && device !== 'gamepad') throttle = -1;
          yawRate = pick(yawRate, expo(lx, ex));
          rollRate = pick(rollRate, rx);
          pitchRate = pick(pitchRate, invert ? -ry : ry);        // stick forward (ry < 0) = nose down
          boost = boost || on(PAD.X) || on(PAD.RB);
        } else {
          forward = pick(forward, clamp(-ly + rt - lt, -1, 1));
          strafe = pick(strafe, lx);
          const pv = (on(PAD.A) ? 1 : 0) - (on(PAD.B) || on(PAD.LB) ? 1 : 0);
          vertical = pick(vertical, pv);
          yawRate = pick(yawRate, rx);
          pitchRate = pick(pitchRate, invert ? ry : -ry);        // stick up = nose up unless inverted
          boost = boost || on(PAD.X) || on(PAD.RB);                // never the throttle trigger
        }
        if (!padSelect) padSelect = edge(PAD.LEFT) ? 1 : edge(PAD.UP) ? 2 : edge(PAD.RIGHT) ? 3 : 0;
        pause = pause || edge(PAD.START);
        confirm = confirm || edge(PAD.A);
        arm = arm || edge(PAD.BACK) || edge(PAD.RS);
        armHeld = armHeld || on(PAD.BACK) || on(PAD.RS);
        modeToggle = modeToggle || edge(PAD.LS);
        viewCycle = viewCycle || edge(PAD.DOWN);
        sdHeld = sdHeld || on(PAD.Y);
        padPrev.length = bt.length; for (let k = 0; k < bt.length; k++) padPrev[k] = bt[k] > 0.5;
      } else padPrev.length = 0;
      if (!pad || !M) padPrevThr = null;

      // ---- touch overlay (phones): the sticks take over while a thumb is on them
      if (touch) {
        const t = touch;
        const on = v => !!v, edge = k => on(t[k]) && !touchPrev[k];
        const tl = Math.hypot(t.lx || 0, t.ly || 0) > 0.02, tr = Math.hypot(t.rx || 0, t.ry || 0) > 0.02;
        const tdx = Number.isFinite(t.dx) ? t.dx : 0, tdy = Number.isFinite(t.dy) ? t.dy : 0;
        t.dx = 0; t.dy = 0;                                          // drag deltas are consumed once
        if (tdx || tdy || tl || tr || t.up || t.down || t.boost || t.arm || t.pause || t.cam || t.selfDestruct || t.pad || t.fresh) device = 'touch';
        t.fresh = false;                                             // the overlay just appeared: prompts switch to touch
        if (device === 'touch') {
          const pick = (k, g) => (Math.abs(g) > Math.abs(k) ? g : k);
          const lx = clamp(t.lx || 0, -1, 1), ly = clamp(t.ly || 0, -1, 1);
          const rx = expo(clamp(t.rx || 0, -1, 1), ex), ry = expo(clamp(t.ry || 0, -1, 1), ex);
          if (rate) {
            throttle = clamp(typeof t.throttle === 'number' ? t.throttle : 0, 0, 1);
            yawRate = pick(yawRate, expo(lx, ex));
            rollRate = pick(rollRate, rx);
            pitchRate = pick(pitchRate, invert ? ry : -ry);          // stick forward = nose down
          } else {
            forward = pick(forward, ly);
            strafe = pick(strafe, lx);
            yawRate = pick(yawRate, rx);
            pitchRate = pick(pitchRate, invert ? -ry : ry);          // stick up = nose up unless inverted
          }
          // drag-to-aim (angle layout): thumb travel turns the aim like a mouse, scaled with the field of view
          if (!rate && (tdx || tdy)) {
            const k = T.touchAimRad * (t.aimSpeed > 0 ? t.aimSpeed : 1) * fovK;
            c.lookYaw += tdx * k;
            c.lookPitch += tdy * k * (invert ? 1 : -1);
          }
          const tv = (on(t.up) ? 1 : 0) - (on(t.down) ? 1 : 0);
          vertical = pick(vertical, tv);
          boost = boost || on(t.boost) || (!rate && on(t.boostPush));   // left stick pushed out past its ring
          confirm = confirm || edge('up');
          arm = arm || edge('arm');
          armHeld = armHeld || on(t.arm);
          pause = pause || edge('pause');
          viewCycle = viewCycle || edge('cam');
          sdHeld = sdHeld || on(t.selfDestruct);
          if (!padSelect && t.pad && t.pad !== touchPrev.pad) padSelect = t.pad | 0;
        }
        touchPrev.up = on(t.up); touchPrev.arm = on(t.arm); touchPrev.pause = on(t.pause); touchPrev.cam = on(t.cam); touchPrev.pad = t.pad | 0;
      } else { touchPrev.up = touchPrev.arm = touchPrev.pause = touchPrev.cam = false; touchPrev.pad = 0; }

      // ---- self destruct: hold, fires once per hold
      if (sdHeld) {
        holdTime += dt;
        if (!holdFired && holdTime >= T.selfDestructHold) { holdFired = true; c.selfDestruct = true; }
        else c.selfDestruct = false;
      } else { holdTime = 0; holdFired = false; c.selfDestruct = false; }
      c.selfDestructProgress = holdFired ? 1 : Math.min(1, holdTime / T.selfDestructHold);

      c.forward = forward; c.strafe = strafe; c.vertical = vertical;
      c.yawRate = yawRate; c.pitchRate = pitchRate; c.rollRate = rollRate; c.throttle = throttle; c.boost = boost;
      c.padSelect = padSelect; c.pause = pause; c.debug = debug; c.confirm = confirm;
      c.arm = arm; c.armHeld = armHeld; c.modeToggle = modeToggle; c.viewCycle = viewCycle;
      c.lockLost = lockLost; lockLost = false;
      c.device = device;
      pressed.clear();
      return c;
    },
  };
  core.setOptions(opts);
  return core;
}

// ---- input suppression (debug panel / UI overlays) ------------------------------------------
// While any source is active, keyboard and mouse events are ignored by every createInput()
// (held keys are released so nothing sticks).
const suppressors = new Set();
const suppressListeners = new Set();
export function setInputSuppressed(source, on) {
  if (on) suppressors.add(source); else suppressors.delete(source);
  for (const fn of suppressListeners) fn(suppressors.size > 0);
}
export const isInputSuppressed = () => suppressors.size > 0;

/** Browser input. domElement receives pointer lock (usually the canvas). opts: see setOptions. */
export function createInput(domElement, opts = {}) {
  const core = createInputCore(opts);
  const doc = typeof document !== 'undefined' ? document : null;
  const win = typeof window !== 'undefined' ? window : null;
  let locked = false;

  const isTyping = (e) => {
    const t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  };
  const onKeyDown = (e) => {
    if (isInputSuppressed() || isTyping(e)) return;
    if (GAME_KEYS.has(e.code)) e.preventDefault();
    core.keyDown(e.code, e.repeat);
  };
  const onKeyUp = (e) => { core.keyUp(e.code); };
  // a tap also fires compatibility mouse events: those must not flip the device back to the keyboard
  let lastTouch = -1e9;
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const fromTouch = () => now() - lastTouch < 1500;
  const onTouch = () => { lastTouch = now(); };
  const onMouseMove = (e) => {
    if (!locked || isInputSuppressed() || fromTouch()) return;
    core.mouseMove(e.movementX || 0, e.movementY || 0);
  };
  const onMouseDown = () => { if (!isInputSuppressed() && !fromTouch()) core.mouseButton(); };
  const onBlur = () => core.releaseAll();
  const onVisibility = () => { if (doc && doc.hidden) core.releaseAll(); };
  const onLockChange = () => {
    const was = locked;
    locked = !!doc && doc.pointerLockElement === domElement;
    input.hasPointerLock = locked;
    if (was && !locked) { core.pointerLockLost(); core.releaseAll(); }
  };
  const onSuppress = (on) => { if (on) core.releaseAll(); };

  const input = {
    core,
    controls: core.controls,
    hasPointerLock: false,
    setOptions(s) { core.setOptions(s); },
    setFov(fov) { core.setFov(fov); },
    /** Touch overlay state (ui/touch.js), or null when it is off. */
    setTouch(state) { core.setTouch(state); },
    get options() { return core.options; },
    isHeld: code => core.isHeld(code),
    padAxes: () => core.padAxes(),
    detectAxis: cb => core.detectAxis(cb),
    update(dt) {
      core.setGamepad(readGamepad());
      return core.update(dt);
    },
    requestPointerLock() {
      if (!domElement || !domElement.requestPointerLock || locked) return;
      try {
        const p = domElement.requestPointerLock({ unadjustedMovement: true });
        if (p && p.catch) p.catch(() => { try { const p2 = domElement.requestPointerLock(); if (p2 && p2.catch) p2.catch(() => {}); } catch { /* ignore */ } });
      } catch { try { domElement.requestPointerLock(); } catch { /* ignore */ } }
    },
    exitPointerLock() { if (doc && locked) doc.exitPointerLock(); },
    releaseAll() { core.releaseAll(); },
    requireRelease() { core.requireRelease(); },
    dispose() {
      if (!win) return;
      win.removeEventListener('keydown', onKeyDown); win.removeEventListener('keyup', onKeyUp);
      win.removeEventListener('mousemove', onMouseMove); win.removeEventListener('mousedown', onMouseDown);
      win.removeEventListener('blur', onBlur); win.removeEventListener('touchstart', onTouch, true);
      doc.removeEventListener('visibilitychange', onVisibility);
      doc.removeEventListener('pointerlockchange', onLockChange);
      suppressListeners.delete(onSuppress);
    },
  };

  const snap = { axes: [], buttons: [] };
  function readGamepad() {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return null;
    let pads;
    try { pads = navigator.getGamepads(); } catch { return null; }
    if (!pads) return null;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (!p || !p.connected) continue;
      const bt = snap.buttons; bt.length = p.buttons.length;
      for (let k = 0; k < p.buttons.length; k++) { const b = p.buttons[k]; bt[k] = typeof b === 'object' ? b.value || (b.pressed ? 1 : 0) : b; }
      snap.axes = p.axes;
      return snap;
    }
    return null;
  }

  if (win && doc) {
    win.addEventListener('keydown', onKeyDown);
    win.addEventListener('keyup', onKeyUp);
    win.addEventListener('mousemove', onMouseMove);
    win.addEventListener('mousedown', onMouseDown);
    win.addEventListener('blur', onBlur);
    win.addEventListener('touchstart', onTouch, { capture: true, passive: true });
    doc.addEventListener('visibilitychange', onVisibility);
    doc.addEventListener('pointerlockchange', onLockChange);
    suppressListeners.add(onSuppress);
  }
  return input;
}
