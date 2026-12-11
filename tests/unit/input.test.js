import test from 'node:test';
import assert from 'node:assert/strict';
import { createInputCore, radialDeadzone, INPUT, PAD, GAME_KEYS, setInputSuppressed, isInputSuppressed } from '../../src/core/input.js';

const dt = 1 / 60;
const padState = (axes = [0, 0, 0, 0], pressed = {}) => {
  const buttons = new Array(17).fill(0);
  for (const k in pressed) buttons[PAD[k]] = pressed[k];
  return { axes, buttons };
};

test('keyboard maps to axes', () => {
  const c = createInputCore();
  c.keyDown('KeyW'); c.keyDown('KeyD'); c.keyDown('Space'); c.keyDown('ArrowLeft'); c.keyDown('ArrowUp'); c.keyDown('ShiftLeft');
  const k = c.update(dt);
  assert.equal(k.forward, 1); assert.equal(k.strafe, 1); assert.equal(k.vertical, 1);
  assert.equal(k.yawRate, -1); assert.equal(k.pitchRate, 1); assert.equal(k.boost, true);
  assert.equal(k.device, 'keyboard');
  c.keyDown('KeyS'); c.keyDown('KeyC');
  const k2 = c.update(dt);
  assert.equal(k2.forward, 0, 'W+S cancel'); assert.equal(k2.vertical, 0);
  c.keyUp('KeyW'); c.keyUp('Space');
  const k3 = c.update(dt);
  assert.equal(k3.forward, -1); assert.equal(k3.vertical, -1);
});

test('edge-triggered buttons fire exactly once per press', () => {
  const c = createInputCore();
  c.keyDown('Escape');
  assert.equal(c.update(dt).pause, true);
  c.keyDown('Escape', true);            // auto-repeat
  c.keyDown('Escape');                  // duplicate keydown while held
  assert.equal(c.update(dt).pause, false);
  c.keyUp('Escape');
  assert.equal(c.update(dt).pause, false);
  // press + release between two updates still fires once
  c.keyDown('Backquote'); c.keyUp('Backquote');
  assert.equal(c.update(dt).debug, true);
  assert.equal(c.update(dt).debug, false);
  c.keyDown('Digit2');
  assert.equal(c.update(dt).padSelect, 2);
  assert.equal(c.update(dt).padSelect, 0);
  c.keyDown('Enter');
  assert.equal(c.update(dt).confirm, true);
  assert.equal(c.update(dt).confirm, false);
});

test('mouse look uses sensitivity and invert-Y', () => {
  const c = createInputCore();
  c.mouseMove(100, 50);
  const k = c.update(dt);
  assert.ok(Math.abs(k.lookYaw - 100 * INPUT.mouseSensitivity) < 1e-12, 'right is +');
  assert.ok(Math.abs(k.lookPitch + 50 * INPUT.mouseSensitivity) < 1e-12, 'mouse down = nose down');
  assert.equal(c.update(dt).lookYaw, 0, 'deltas are consumed');
  INPUT.invertY = true;
  c.mouseMove(0, 50);
  assert.ok(c.update(dt).lookPitch > 0);
  INPUT.invertY = false;
});

test('self destruct fires once after holding 0.8 s', () => {
  const c = createInputCore();
  c.keyDown('KeyR');
  let fired = 0, firstAt = -1;
  for (let i = 0; i < 120; i++) { if (c.update(dt).selfDestruct) { fired++; if (firstAt < 0) firstAt = i * dt; } }
  assert.equal(fired, 1);
  assert.ok(Math.abs(firstAt - INPUT.selfDestructHold) < 2 * dt, `fired at ${firstAt}`);
  c.keyUp('KeyR');
  assert.equal(c.update(dt).selfDestructProgress, 0);
  // short tap does nothing
  c.keyDown('KeyR'); for (let i = 0; i < 20; i++) assert.equal(c.update(dt).selfDestruct, false);
});

test('radial deadzone rescales', () => {
  assert.deepEqual(radialDeadzone(0.1, 0.05, 0.15), [0, 0]);
  const [x, y] = radialDeadzone(1, 0, 0.15);
  assert.ok(Math.abs(x - 1) < 1e-9 && y === 0);
  const [x2] = radialDeadzone(0.575, 0, 0.15);
  assert.ok(Math.abs(x2 - 0.5) < 1e-9);
});

test('gamepad standard mapping', () => {
  const c = createInputCore();
  c.setGamepad(padState([0, -1, 1, 0], { A: 1 }));
  let k = c.update(dt);
  assert.equal(k.device, 'gamepad');
  assert.ok(Math.abs(k.forward - 1) < 1e-9, 'left stick up = forward');
  assert.equal(k.yawRate, 1, 'right stick right = yaw right');
  assert.equal(k.vertical, 1, 'A climbs');
  assert.equal(k.confirm, true);
  assert.equal(c.update(dt).confirm, false, 'A edge only once');
  c.setGamepad(padState([0.6, 0, 0, -1]));
  k = c.update(dt);
  assert.ok(k.strafe > 0.4 && k.strafe < 0.6, `strafe ${k.strafe}`);
  assert.equal(k.pitchRate, 1, 'right stick up = nose up');
  c.setGamepad(padState([0, 0, 0.5, 0]));
  k = c.update(dt);
  assert.ok(k.yawRate > 0 && k.yawRate < 0.42, 'expo softens the centre of the steering stick');
  // triggers: RT throttles (flooring it is not boost), LT brakes; boost is X or RB
  c.setGamepad(padState([0, 0, 0, 0], { RT: 0.5 }));
  k = c.update(dt); assert.ok(k.forward > 0.4 && k.forward < 0.5); assert.equal(k.boost, false);
  c.setGamepad(padState([0, 0, 0, 0], { RT: 1 }));
  k = c.update(dt); assert.equal(k.forward, 1); assert.equal(k.boost, false, 'full RT is not boost');
  c.setGamepad(padState([0, 0, 0, 0], { RB: 1 }));
  k = c.update(dt); assert.equal(k.boost, true, 'RB boosts'); assert.equal(k.vertical, 0, 'RB no longer climbs');
  c.setGamepad(padState([0, 0, 0, 0], { LT: 1 }));
  assert.equal(c.update(dt).forward, -1);
  c.setGamepad(padState([0, 0, 0, 0], { X: 1, LB: 1 }));
  k = c.update(dt); assert.equal(k.boost, true); assert.equal(k.vertical, -1);
  // d-pad pad select, start = pause, edges once
  c.setGamepad(padState([0, 0, 0, 0], { RIGHT: 1, START: 1 }));
  k = c.update(dt); assert.equal(k.padSelect, 3); assert.equal(k.pause, true);
  k = c.update(dt); assert.equal(k.padSelect, 0); assert.equal(k.pause, false);
  // small stick noise stays inside the dead zone and does not steal the device
  c.setGamepad(padState([0.05, 0.05, 0.03, -0.04]));
  c.keyDown('KeyW');
  k = c.update(dt);
  assert.equal(k.device, 'keyboard'); assert.equal(k.forward, 1); assert.equal(k.yawRate, 0);
  // Y hold = self destruct
  c.keyUp('KeyW');
  c.setGamepad(padState([0, 0, 0, 0], { Y: 1 }));
  let fired = 0; for (let i = 0; i < 70; i++) if (c.update(dt).selfDestruct) fired++;
  assert.equal(fired, 1);
});

test('releaseAll (window blur) clears held keys and pending deltas', () => {
  const c = createInputCore();
  c.keyDown('KeyW'); c.keyDown('ShiftLeft'); c.mouseMove(30, 0); c.keyDown('KeyP');
  c.releaseAll();
  const k = c.update(dt);
  assert.equal(k.forward, 0); assert.equal(k.boost, false); assert.equal(k.lookYaw, 0); assert.equal(k.pause, false);
  // a held gamepad button at blur time must not fire an edge afterwards
  c.setGamepad(padState([0, 0, 0, 0], { START: 1 }));
  c.releaseAll();
  assert.equal(c.update(dt).pause, false);
});

test('suppression flag', () => {
  assert.equal(isInputSuppressed(), false);
  setInputSuppressed('x', true); assert.equal(isInputSuppressed(), true);
  setInputSuppressed('x', false); assert.equal(isInputSuppressed(), false);
});

// ---------------------------------------------------------------- flight modes, arming, throttle (piloting)
import { stickThrottle, hoverStick } from '../../src/core/input.js';

test('arm (E) and mode toggle (M) are edges; arm is also reported as held', () => {
  const c = createInputCore();
  c.keyDown('KeyE');
  let k = c.update(dt); assert.equal(k.arm, true); assert.equal(k.armHeld, true);
  k = c.update(dt); assert.equal(k.arm, false); assert.equal(k.armHeld, true, 'held for the turtle flip');
  c.keyUp('KeyE'); assert.equal(c.update(dt).armHeld, false);
  c.keyDown('KeyM'); assert.equal(c.update(dt).modeToggle, true); assert.equal(c.update(dt).modeToggle, false);
  // gamepad: BACK arms, LS toggles the mode
  c.setGamepad(padState([0, 0, 0, 0], { BACK: 1, LS: 1 }));
  k = c.update(dt); assert.equal(k.arm, true); assert.equal(k.modeToggle, true);
  assert.equal(c.update(dt).arm, false);
});

test('options: sensitivity and invert from settings; rate layout in acro or with a rigid camera', () => {
  const c = createInputCore({ sensitivity: 2, invertY: true });
  c.mouseMove(10, 10);
  const k = c.update(dt);
  assert.ok(Math.abs(k.lookYaw - 20 * INPUT.mouseSensitivity) < 1e-12);
  assert.ok(k.lookPitch > 0, 'inverted');
  assert.equal(c.layout, 'angle');
  c.setOptions({ flightMode: 'acro' }); assert.equal(c.layout, 'rate');
  c.setOptions({ flightMode: 'angle', rigidCam: true }); assert.equal(c.layout, 'rate');
  // rate layout: A/D roll instead of strafe, throttle untouched on keyboard (-1 = keyboard throttle)
  c.keyDown('KeyD');
  const r = c.update(dt);
  assert.ok(r.rollRate > 0 && r.rollRate <= 0.5, `ramped roll ${r.rollRate}`); assert.equal(r.strafe, 0); assert.equal(r.throttle, -1);
});

test('gamepad acro: RT is throttle 0..1 by default; stick-centre mode puts hover at the centre with a dead band', () => {
  const c = createInputCore({ flightMode: 'acro' });
  c.setGamepad(padState([0, 0, 0.5, -0.5], { RT: 0.5 }));
  let k = c.update(dt);
  assert.ok(k.throttle > 0.45 && k.throttle < 0.5, `RT throttle ${k.throttle}`);
  assert.ok(k.rollRate > 0 && k.pitchRate < 0, 'right stick: roll right, stick forward pitches nose down');
  c.setOptions({ throttleMode: 'stick' });
  c.setGamepad(padState([0, 0.03, 0, 0])); k = c.update(dt);
  assert.ok(Math.abs(k.throttle - hoverStick()) < 1e-9, 'centre = hover');
  c.setGamepad(padState([0, -1, 0, 0])); assert.equal(c.update(dt).throttle, 1);
  c.setGamepad(padState([0, 1, 0, 0])); assert.equal(c.update(dt).throttle, 0);
  assert.ok(stickThrottle(0.5, 0.33, 0.05) > 0.33 && stickThrottle(-0.5, 0.33, 0.05) < 0.33);
  // expo setting softens the centre
  const soft = createInputCore({ flightMode: 'acro', expo: 0.6 }), lin = createInputCore({ flightMode: 'acro', expo: 0 });
  soft.setGamepad(padState([0, 0, 0.5, 0])); lin.setGamepad(padState([0, 0, 0.5, 0]));
  assert.ok(soft.update(dt).rollRate < lin.update(dt).rollRate);
});

test('no Ctrl bindings (Ctrl+W closes the tab); C and Q descend; Enter arms', () => {
  for (const code of ['ControlLeft', 'ControlRight', 'MetaLeft', 'AltLeft']) assert.ok(!GAME_KEYS.has(code), code);
  const c = createInputCore();
  c.keyDown('ControlLeft'); assert.equal(c.update(dt).vertical, 0);
  c.keyUp('ControlLeft'); c.keyDown('KeyQ'); assert.equal(c.update(dt).vertical, -1);
  c.keyUp('KeyQ'); c.keyDown('Enter'); const k = c.update(dt); assert.equal(k.arm, true); assert.equal(k.confirm, true);
});

test('rate layout: digital keys ramp like a stick (half first, full after 0.4 s); a 100 ms tap is gentle', () => {
  const c = createInputCore({ flightMode: 'acro' });
  c.keyDown('KeyD');
  const seq = []; for (let i = 0; i < 40; i++) seq.push(c.update(dt).rollRate);
  assert.ok(seq[0] > 0 && seq[0] < 0.15, 'starts small');
  assert.ok(Math.abs(seq[12] - INPUT.keyHalf) < 1e-9, 'half deflection after ~0.1 s');
  assert.ok(seq[20] <= INPUT.keyHalf + 1e-9, 'stays at half until 0.4 s');
  assert.ok(Math.abs(seq[39] - 1) < 1e-9, 'full deflection when held');
  c.keyUp('KeyD'); assert.equal(c.update(dt).rollRate, 0, 'release centres');
  // a 100 ms tap moves the nose a little, not 67 degrees
  const tap = createInputCore({ flightMode: 'acro' });
  let ang = 0; tap.keyDown('ArrowRight');
  for (let i = 0; i < 6; i++) ang += Math.abs(tap.update(dt).yawRate) * 7 * dt;     // 7 rad/s full yaw
  assert.ok(ang * 57.3 < 20, `tap turns ${(ang * 57.3).toFixed(1)} deg`);
  // the angle layout keeps instant keys (they steer an aim, not a rate)
  const a = createInputCore(); a.keyDown('KeyD'); assert.equal(a.update(dt).strafe, 1);
});

test('mouse sensitivity scales with the field of view; a vanished gamepad reports lockLost once', () => {
  const c = createInputCore();
  c.setFov(INPUT.refFovDeg); c.mouseMove(100, 0); const base = c.update(dt).lookYaw;
  c.setFov(115); c.mouseMove(100, 0); const wide = c.update(dt).lookYaw;
  const want = Math.tan(115 * Math.PI / 360) / Math.tan(INPUT.refFovDeg * Math.PI / 360);
  assert.ok(Math.abs(wide / base - want) < 1e-9, `${wide / base} vs ${want}`);
  c.setGamepad(padState([0, -1, 0, 0])); assert.equal(c.update(dt).device, 'gamepad');
  c.setGamepad(null); assert.equal(c.update(dt).lockLost, true);
  assert.equal(c.update(dt).lockLost, false);
});
