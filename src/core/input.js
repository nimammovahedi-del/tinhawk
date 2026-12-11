// Keyboard + mouse (pointer lock) + gamepad input, producing one `controls` object per frame.
//
// Structure: `createInputCore()` is pure (no DOM) and holds all mapping logic, so it is unit
// tested in Node by feeding it keyDown/keyUp/mouseMove/setGamepad calls. `createInput(domElement)`
// wires the DOM and navigator.getGamepads() to a core.
//
// controls (see docs/ARCHITECTURE.md):
//   forward, strafe, vertical, yawRate, pitchRate   -1..1
//   lookYaw, lookPitch       radians this frame from the mouse (right / nose-up are +)
//   boost                    held
//   padSelect                0 or 1..3 on the frame pressed
//   selfDestruct             true once after holding R / gamepad Y for selfDestructHold seconds
//   pause, debug, confirm    edge-triggered
//   device                   'keyboard' | 'gamepad' (last used)
// Extensions: selfDestructProgress (0..1 while holding), lockLost (edge: pointer lock was lost).
import { registerTuning } from '../config.js';
import { clamp } from './math.js';

export const INPUT = registerTuning('input', {
  mouseSensitivity: 0.0022,   // radians per pixel
  invertY: false,
  stickDeadzone: 0.14,        // radial dead zone for both sticks
  triggerDeadzone: 0.06,
  stickExpo: 0.45,            // 0 = linear, 1 = cubic on the right (steering) stick
  boostTriggerThreshold: 0.92, // RT beyond this = boost
  selfDestructHold: 0.8,      // s
}, {
  mouseSensitivity: { min: 0.0003, max: 0.008, step: 0.0001 },
  stickDeadzone: { min: 0, max: 0.4, step: 0.01 },
  triggerDeadzone: { min: 0, max: 0.4, step: 0.01 },
  stickExpo: { min: 0, max: 1, step: 0.05 },
  boostTriggerThreshold: { min: 0.5, max: 1, step: 0.01 },
  selfDestructHold: { min: 0.2, max: 3, step: 0.05 },
});

// Standard gamepad mapping indices
export const PAD = {
  A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9,
  UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15,
};

const KEY = {
  forward: ['KeyW'], back: ['KeyS'], left: ['KeyA'], right: ['KeyD'],
  up: ['Space'], down: ['ControlLeft', 'ControlRight', 'KeyC'],
  yawL: ['ArrowLeft'], yawR: ['ArrowRight'], pitchU: ['ArrowUp'], pitchD: ['ArrowDown'],
  boost: ['ShiftLeft', 'ShiftRight'],
  pad1: ['Digit1', 'Numpad1'], pad2: ['Digit2', 'Numpad2'], pad3: ['Digit3', 'Numpad3'],
  selfDestruct: ['KeyR'],
  pause: ['Escape', 'KeyP'], debug: ['F1', 'Backquote'], confirm: ['Enter', 'NumpadEnter', 'Space'],
};
/** Key codes the game uses (the DOM layer calls preventDefault on these). */
export const GAME_KEYS = new Set(Object.values(KEY).flat());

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

export function emptyControls() {
  return {
    forward: 0, strafe: 0, vertical: 0, yawRate: 0, pitchRate: 0, lookYaw: 0, lookPitch: 0,
    boost: false, padSelect: 0, selfDestruct: false, selfDestructProgress: 0,
    pause: false, debug: false, confirm: false, lockLost: false, device: 'keyboard',
  };
}

/** DOM-free input state machine. */
export function createInputCore() {
  const held = new Set();      // key codes currently down
  const pressed = new Set();   // key codes pressed since the last update (edge, once per press)
  let mdx = 0, mdy = 0;
  let pad = null;              // { axes: number[], buttons: number[] (0..1) } or null
  let padPrev = [];
  let device = 'keyboard';
  let holdTime = 0, holdFired = false;
  let lockLost = false;
  const controls = emptyControls();

  const any = (codes) => codes.some(c => held.has(c));
  const anyEdge = (codes) => codes.some(c => pressed.has(c));

  const core = {
    controls,
    keyDown(code, repeat = false) {
      device = 'keyboard';
      if (held.has(code) || repeat) return;   // auto-repeat never re-fires edges
      held.add(code); pressed.add(code);
    },
    keyUp(code) { held.delete(code); },
    mouseMove(dx, dy) { mdx += dx; mdy += dy; device = 'keyboard'; },
    mouseButton() { device = 'keyboard'; },
    /** snapshot: { axes: [lx, ly, rx, ry], buttons: [value 0..1 per index] } or null when disconnected */
    setGamepad(snapshot) { pad = snapshot; },
    pointerLockLost() { lockLost = true; },
    /** Release everything (window blur, focus loss). */
    releaseAll() {
      held.clear(); pressed.clear(); mdx = mdy = 0; holdTime = 0; holdFired = false;
      padPrev = pad ? pad.buttons.map(v => v > 0.5) : [];
    },
    isHeld: code => held.has(code),

    update(dt) {
      const T = INPUT;
      const c = controls;
      // ---- keyboard
      let forward = (any(KEY.forward) ? 1 : 0) - (any(KEY.back) ? 1 : 0);
      let strafe = (any(KEY.right) ? 1 : 0) - (any(KEY.left) ? 1 : 0);
      let vertical = (any(KEY.up) ? 1 : 0) - (any(KEY.down) ? 1 : 0);
      let yawRate = (any(KEY.yawR) ? 1 : 0) - (any(KEY.yawL) ? 1 : 0);
      let pitchRate = (any(KEY.pitchU) ? 1 : 0) - (any(KEY.pitchD) ? 1 : 0);
      let boost = any(KEY.boost);
      let padSelect = anyEdge(KEY.pad1) ? 1 : anyEdge(KEY.pad2) ? 2 : anyEdge(KEY.pad3) ? 3 : 0;
      let pause = anyEdge(KEY.pause), debug = anyEdge(KEY.debug), confirm = anyEdge(KEY.confirm);
      let sdHeld = any(KEY.selfDestruct);

      // ---- mouse (already gated on pointer lock by the DOM layer)
      const ySign = T.invertY ? 1 : -1;
      c.lookYaw = mdx * T.mouseSensitivity;
      c.lookPitch = mdy * T.mouseSensitivity * ySign;
      mdx = mdy = 0;

      // ---- gamepad
      if (pad) {
        const ax = pad.axes || [], bt = pad.buttons || [];
        const b = i => bt[i] || 0, on = i => b(i) > 0.5, edge = i => on(i) && !padPrev[i];
        const [lx, ly] = radialDeadzone(ax[0] || 0, ax[1] || 0, T.stickDeadzone);
        let [rx, ry] = radialDeadzone(ax[2] || 0, ax[3] || 0, T.stickDeadzone);
        rx = expo(rx, T.stickExpo); ry = expo(ry, T.stickExpo);
        const rt = trig(b(PAD.RT), T.triggerDeadzone), lt = trig(b(PAD.LT), T.triggerDeadzone);
        const pv = (on(PAD.A) || on(PAD.RB) ? 1 : 0) - (on(PAD.B) || on(PAD.LB) ? 1 : 0);
        const active = lx || ly || rx || ry || rt || lt || bt.some(v => v > 0.5);
        if (active) device = 'gamepad';
        // combine with keyboard: take whichever has the larger magnitude
        const pick = (k, g) => (Math.abs(g) > Math.abs(k) ? g : k);
        forward = pick(forward, clamp(-ly + rt - lt, -1, 1));
        strafe = pick(strafe, lx);
        vertical = pick(vertical, pv);
        yawRate = pick(yawRate, rx);
        pitchRate = pick(pitchRate, T.invertY ? ry : -ry);   // stick up = nose up unless inverted
        boost = boost || on(PAD.X) || b(PAD.RT) >= T.boostTriggerThreshold;
        if (!padSelect) padSelect = edge(PAD.LEFT) ? 1 : edge(PAD.UP) ? 2 : edge(PAD.RIGHT) ? 3 : 0;
        pause = pause || edge(PAD.START);
        confirm = confirm || edge(PAD.A);
        sdHeld = sdHeld || on(PAD.Y);
        padPrev = bt.map(v => v > 0.5);
      } else padPrev = [];

      // ---- self destruct: hold, fires once per hold
      if (sdHeld) {
        holdTime += dt;
        if (!holdFired && holdTime >= T.selfDestructHold) { holdFired = true; c.selfDestruct = true; }
        else c.selfDestruct = false;
      } else { holdTime = 0; holdFired = false; c.selfDestruct = false; }
      c.selfDestructProgress = holdFired ? 1 : Math.min(1, holdTime / T.selfDestructHold);

      c.forward = forward; c.strafe = strafe; c.vertical = vertical;
      c.yawRate = yawRate; c.pitchRate = pitchRate; c.boost = boost;
      c.padSelect = padSelect; c.pause = pause; c.debug = debug; c.confirm = confirm;
      c.lockLost = lockLost; lockLost = false;
      c.device = device;
      pressed.clear();
      return c;
    },
  };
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

/** Browser input. domElement receives pointer lock (usually the canvas). */
export function createInput(domElement) {
  const core = createInputCore();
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
  const onMouseMove = (e) => {
    if (!locked || isInputSuppressed()) return;
    core.mouseMove(e.movementX || 0, e.movementY || 0);
  };
  const onMouseDown = () => { if (!isInputSuppressed()) core.mouseButton(); };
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
    dispose() {
      if (!win) return;
      win.removeEventListener('keydown', onKeyDown); win.removeEventListener('keyup', onKeyUp);
      win.removeEventListener('mousemove', onMouseMove); win.removeEventListener('mousedown', onMouseDown);
      win.removeEventListener('blur', onBlur);
      doc.removeEventListener('visibilitychange', onVisibility);
      doc.removeEventListener('pointerlockchange', onLockChange);
      suppressListeners.delete(onSuppress);
    },
  };

  function readGamepad() {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return null;
    let pads;
    try { pads = navigator.getGamepads(); } catch { return null; }
    for (const p of pads || []) {
      if (p && p.connected) return { axes: p.axes, buttons: p.buttons.map(b => (typeof b === 'object' ? b.value || (b.pressed ? 1 : 0) : b)) };
    }
    return null;
  }

  if (win && doc) {
    win.addEventListener('keydown', onKeyDown);
    win.addEventListener('keyup', onKeyUp);
    win.addEventListener('mousemove', onMouseMove);
    win.addEventListener('mousedown', onMouseDown);
    win.addEventListener('blur', onBlur);
    doc.addEventListener('visibilitychange', onVisibility);
    doc.addEventListener('pointerlockchange', onLockChange);
    suppressListeners.add(onSuppress);
  }
  return input;
}
