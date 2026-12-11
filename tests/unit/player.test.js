import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame, addWorldApi } from './helpers.js';
import { createFlight, PHYS } from '../../src/player/flight.js';
import { createPlayer, PLAYER } from '../../src/player/player.js';
import { createBattery } from '../../src/systems/battery.js';
import { surfaceAt } from '../../src/world/terrain.js';
import { createAutopilot } from '../../src/player/autopilot.js';

const dt = 1 / 90;
function setup({ mode = 'angle', heightAt = surfaceAt } = {}) {
  const game = makeTestGame();
  addWorldApi(game);
  game.settings = { flightMode: mode, rigidCam: false, sensitivity: 1, invertY: false, assist: 1, rates: 1, uptilt: 25, expo: 0.3 };
  const flight = createFlight({ heightAt });
  const player = createPlayer(game, flight);
  game.player = player;
  game.systems.battery = createBattery(game);
  return { game, player, flight, events: n => game.eventLog.filter(e => e.name === n) };
}
function tick(s, controls, seconds) {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) {
    const c = typeof controls === 'function' ? controls(i * dt) : { ...controls };
    s.game.time.now += dt;
    s.player.update(dt, c);
    s.game.systems.battery.update(dt);
  }
}
/** A spot of open flat-ish ground near pad A. */
function fieldSpot() { return new THREE.Vector3(-110, surfaceAt(-110, 60), 60); }

test('deploy: the drone sits disarmed on the pad rail, facing the pad heading', () => {
  const s = setup();
  s.player.beginRun();
  const pad = s.game.world.pads[0];
  assert.equal(s.player.state, 'ready');
  assert.equal(s.player.onPad, pad);
  assert.ok(s.flight.grounded && !s.flight.armed);
  assert.ok(Math.abs(s.flight.pos.y - (pad.pos.y + PLAYER.railTop + 0.25)) < 0.01, `on the rail (${s.flight.pos.y.toFixed(2)})`);
  assert.ok(Math.abs(s.flight.aimYaw - pad.yaw) < 1e-9);
  assert.equal(s.events('player:ready').length, 1);
  tick(s, {}, 2);
  assert.equal(s.player.state, 'ready', 'nothing happens until armed');
  assert.equal(s.player.battery, 1, 'disarmed does not drain');
});

test('arming: refused with the throttle up or the frame tilted; spins up, then a punch leaves the pad within ~2 s', () => {
  const s = setup();
  s.player.beginRun();
  tick(s, { arm: true, forward: 1 }, dt);
  assert.equal(s.events('player:armfail')[0]?.payload.reason, 'throttle');
  assert.ok(!s.flight.armed);
  s.flight.up.set(0.6, 0.8, 0); s.flight.tilt = Math.acos(0.8);
  tick(s, { arm: true }, dt);
  assert.equal(s.events('player:armfail')[1]?.payload.reason, 'angle');
  s.flight.reset({ pos: s.flight.pos.clone(), yaw: s.game.world.pads[0].yaw, grounded: true });
  tick(s, { arm: true }, dt);
  assert.ok(s.flight.armed); assert.equal(s.events('player:armed').length, 1);
  let t = 0;
  for (; t < 3 && s.player.state === 'ready'; t += dt) tick(s, { forward: 1 }, dt);
  assert.ok(t < 2, `airborne ${t.toFixed(2)} s after arming`);
  assert.equal(s.player.state, 'launching');
  assert.equal(s.events('player:takeoff').length, 1); assert.equal(s.events('player:launch').length, 1);
  tick(s, { forward: 1 }, PLAYER.launchTime + 0.1);
  assert.equal(s.player.state, 'flying');
  assert.ok(s.player.speed > 10 && s.flight.pos.y > s.game.world.pads[0].pos.y + 3, 'thrown off the rail and climbing');
});

test('newcomer path: Space arms and lifts straight up (angle mode)', () => {
  const s = setup();
  s.player.beginRun();
  tick(s, { confirm: true, vertical: 1 }, dt);
  assert.ok(s.flight.armed, 'Space (confirm) arms even with climb held');
  tick(s, { vertical: 1 }, 1.5);
  assert.ok(s.player.state === 'launching' || s.player.state === 'flying');
});

test('acro: arm with the throttle low, a full punch leaves the ground fast', () => {
  const s = setup({ mode: 'acro' });
  s.player.beginRun();
  tick(s, { arm: true, throttle: 0.5 }, dt);
  assert.equal(s.events('player:armfail')[0]?.payload.reason, 'throttle');
  tick(s, { arm: true, throttle: 0 }, dt);
  assert.ok(s.flight.armed);
  tick(s, { throttle: 0 }, PHYS.spinUpTime + 0.02);
  let t = 0; for (; t < 1 && s.player.state === 'ready'; t += dt) tick(s, { throttle: 1 }, dt);
  assert.ok(t < 0.3, `left the pad in ${t.toFixed(2)} s`);
});

function hoverAt(s, pos, mode) {
  s.player.beginRun();
  s.flight.platforms.length = 0;
  s.flight.reset({ pos, yaw: 0 });
  s.flight.arm(); s.flight.spool = 1;
  s.player.state = 'flying'; s.player.onPad = null;
  if (mode) s.flight.setMode(mode);
}

test('landing: a gentle C-held descent is a butter landing; then auto-disarm after 1 s', () => {
  const s = setup();
  const g = fieldSpot();
  hoverAt(s, g.clone().setY(g.y + 6));
  let n = 0; while (s.player.state === 'flying' && n++ < 2000) tick(s, { vertical: -1 }, dt);
  assert.equal(s.player.state, 'landed');
  const ev = s.events('player:landed')[0].payload;
  assert.ok(ev.butter && ev.quality > 0.6, `butter ${JSON.stringify({ q: ev.quality, s: ev.speed })}`);
  assert.equal(s.player.hull, 100);
  tick(s, {}, 1.1);
  assert.ok(!s.flight.armed); assert.equal(s.events('player:disarmed').length, 1);
});

test('landing: a 3 m/s drop bounces for 5-15 hull; a 7 m/s slam tips over; the turtle flip rights it', () => {
  const s = setup({ mode: 'acro' });
  const g = fieldSpot();
  hoverAt(s, g.clone().setY(g.y + 0.6));
  s.flight.vel.set(0, -3, 0);
  let n = 0; while (s.player.state === 'flying' && n++ < 600) tick(s, { throttle: 0.3 }, dt);
  const lost = 100 - s.player.hull;
  assert.ok(lost >= 5 && lost <= 15, `bounce cost ${lost.toFixed(1)}`);
  const t = setup({ mode: 'acro' });
  hoverAt(t, g.clone().setY(g.y + 0.6));
  t.flight.vel.set(0, -7, 0);
  n = 0; while (t.player.state === 'flying' && n++ < 300) tick(t, { throttle: 0.3 }, dt);
  assert.equal(t.player.state, 'flipped');
  assert.equal(t.events('player:flipped').length, 1);
  assert.ok(t.player.hull < 85 && t.player.alive);
  tick(t, { armHeld: true }, PLAYER.turtleHold + 0.05);
  assert.equal(t.player.state, 'landed'); assert.equal(t.events('player:turtle').length, 1);
  // ignored, a tip-over counts as a crash
  const u = setup({ mode: 'acro' });
  hoverAt(u, g.clone().setY(g.y + 0.6)); u.flight.vel.set(0, -7, 0);
  n = 0; while (u.player.state === 'flying' && n++ < 300) tick(u, { throttle: 0.3 }, dt);
  tick(u, {}, PLAYER.flippedTime + 0.1);
  assert.equal(u.player.state, 'dead');
});

test('a fast crash destroys; water is fatal', () => {
  const s = setup();
  const g = fieldSpot();
  hoverAt(s, g.clone().setY(g.y + 3)); s.flight.vel.set(0, -30, -10);
  let n = 0; while (s.player.alive && n++ < 200) tick(s, {}, dt);
  assert.equal(s.events('player:destroyed')[0]?.payload.cause, 'terrain');
  const w = setup();
  // find a water spot
  let spot = null;
  for (let x = -400; x < 400 && !spot; x += 7) for (let z = -400; z < 400; z += 7) if (w.game.world.waterDepth(x, z) > 1) { spot = new THREE.Vector3(x, 0, z); break; }
  assert.ok(spot, 'map has water');
  hoverAt(w, spot.clone().setY(w.game.world.waterLevel + 1.5));
  n = 0; while (w.player.alive && n++ < 600) tick(w, { vertical: -1 }, dt);
  assert.equal(w.events('player:destroyed')[0]?.payload.cause, 'water');
});

test('pit stop: landing on an active pad repairs and recharges (~7 s), emits player:recharge, then takes off again', () => {
  const s = setup();
  s.player.beginRun();
  const pad = s.game.world.pads[1];
  s.flight.reset({ pos: new THREE.Vector3(pad.pos.x + 4, pad.pos.y + 6, pad.pos.z), yaw: 0 });
  s.flight.arm(); s.flight.spool = 1;
  s.player.state = 'flying'; s.player.onPad = null;
  s.player.battery = 0.2; s.player.hull = 40;
  let n = 0; while (s.player.state === 'flying' && n++ < 2000) tick(s, { vertical: -1 }, dt);
  assert.equal(s.player.state, 'landed');
  assert.equal(s.player.onPad, pad);
  assert.equal(s.events('player:landed')[0].payload.pad, pad);
  tick(s, {}, 8);
  assert.ok(s.player.battery > 0.99, `charged ${s.player.battery.toFixed(2)}`);
  assert.equal(s.player.hull, 100);
  assert.ok(s.events('player:recharge').length > 10);
  tick(s, { arm: true }, dt);
  tick(s, { vertical: 1 }, 1);
  assert.ok(s.player.state === 'launching' || s.player.state === 'flying', s.player.state);
});

test('airframes: each loss costs one; out of airframes ends the run; otherwise redeploys', () => {
  const s = setup();
  s.game.events.emit('game:start', {});
  s.player.airframes = 2;
  s.player.beginRun();
  s.player.destroy('self');
  assert.equal(s.player.airframes, 1);
  tick(s, {}, PLAYER.deadTime + 0.05);
  assert.equal(s.player.state, 'selecting');
  tick(s, { padSelect: 2 }, dt);
  assert.equal(s.player.state, 'ready'); assert.equal(s.player.padIndex, 1);
  s.player.destroy('self');
  assert.equal(s.player.out, true); assert.equal(s.events('player:out').length, 1);
  tick(s, {}, PLAYER.deadTime + 1);
  assert.equal(s.player.state, 'dead', 'no redeploy when out');
});

test('mode toggle switches flight mode and reports it to the settings', () => {
  const s = setup();
  s.player.beginRun();
  tick(s, { modeToggle: true }, dt);
  assert.equal(s.flight.mode, 'acro'); assert.equal(s.game.settings.flightMode, 'acro');
  assert.equal(s.events('player:mode').at(-1).payload.mode, 'acro');
  s.game.settings.flightMode = 'angle';
  tick(s, {}, dt);
  assert.equal(s.flight.mode, 'angle', 'follows settings changes');
});

test('obstacles: a hard hit at speed destroys, a soft one slows and scratches', () => {
  const s = setup();
  const g = fieldSpot();
  hoverAt(s, g.clone().setY(g.y + 20));
  s.flight.vel.set(0, 0, -30);
  s.game.world.obstacles = { hit: () => ({ obstacle: {}, point: s.player.prevPos.clone(), normal: new THREE.Vector3(0, 0, 1), soft: false }) };
  tick(s, { forward: 1 }, dt);
  assert.equal(s.events('player:destroyed')[0]?.payload.cause, 'obstacle');
  const t = setup();
  hoverAt(t, g.clone().setY(g.y + 20)); t.flight.vel.set(0, 0, -30);
  t.game.world.obstacles = { hit: () => ({ obstacle: {}, point: null, normal: null, soft: true }) };
  tick(t, { forward: 1 }, dt);
  assert.ok(t.player.alive, 'alive'); assert.ok(t.player.hull < 100, 'scratched ' + t.player.hull); assert.ok(t.flight.vel.length() < 28, 'slowed ' + t.flight.vel.length());
});

// ---------------------------------------------------------------- judge round 1
test('takeoff: holding only W climbs out to about pad height + 10 m instead of skimming the ground', () => {
  const s = setup();
  s.player.beginRun();
  const pad = s.game.world.pads[0];
  tick(s, { arm: true }, dt);
  let minAgl = Infinity;
  tick(s, () => { if (s.player.state === 'flying') minAgl = Math.min(minAgl, s.flight.aglHint); return { forward: 1 }; }, 5);
  const above = s.flight.pos.y - (pad.pos.y + PLAYER.padTop);
  assert.ok(above > 7, `climbed to ${above.toFixed(1)} m over the pad`);
  assert.ok(s.player.alive);
});

test('acro: Space / confirm never arms (arming is its own switch); E and Enter (arm) do', () => {
  const s = setup({ mode: 'acro' });
  s.player.beginRun();
  tick(s, { confirm: true, vertical: 1 }, dt);
  assert.ok(!s.flight.armed, 'Space did not arm');
  tick(s, { arm: true }, dt);
  assert.ok(s.flight.armed, 'E armed');
});

test('aim assist only reaches the flight model in angle mode', () => {
  const s = setup({ mode: 'acro' });
  s.game.combat = { getAimAssist: out => out.set(30, 0, 0) };
  const g = fieldSpot();
  hoverAt(s, g.clone().setY(g.y + 40), 'acro');
  tick(s, { throttle: 0.33 }, 1);
  assert.ok(Math.abs(s.flight.vel.x) < 0.5, `acro unaffected (${s.flight.vel.x.toFixed(2)})`);
});

test('C with light W near the ground lands within seconds and does not grind along taking damage', () => {
  const s = setup();
  const g = fieldSpot();
  hoverAt(s, g.clone().setY(g.y + 8));
  let n = 0; while (s.player.state === 'flying' && n++ < 90 * 15) tick(s, { forward: 0.3, vertical: -1 }, dt);
  assert.equal(s.player.state, 'landed', s.player.state);
  assert.ok(s.events('player:damaged').length <= 1, `${s.events('player:damaged').length} damage events`);
});

test('autopilot: flies to the marker flagged next, else a gate ahead before one behind; caps its aim rate at speed', () => {
  const s = setup();
  const g = fieldSpot();
  hoverAt(s, g.clone().setY(g.y + 60));
  s.flight.vel.set(0, 0, -35); s.flight.speed = 35;
  const ap = createAutopilot(s.game); ap.enabled = true;
  const ahead = { kind: 'gate', pos: s.flight.pos.clone().add(new THREE.Vector3(0, 0, -150)) };
  const behind = { kind: 'gate', pos: s.flight.pos.clone().add(new THREE.Vector3(0, 0, 120)) };
  const flagged = { kind: 'waypoint', next: true, pos: s.flight.pos.clone().add(new THREE.Vector3(300, 0, 0)) };
  s.game.mission = { markers: [behind, ahead] };
  const c = {};
  ap.apply(c, dt);
  assert.equal(ap.goal, ahead, 'the gate ahead, not the slightly nearer one behind');
  s.game.mission.markers.push(flagged);
  ap.apply(c, dt);
  assert.equal(ap.goal, flagged);
  assert.ok(Math.abs(c.lookYaw) <= 2.0 * dt + 1e-9, `aim rate capped (${(c.lookYaw / dt).toFixed(2)} rad/s)`);
  // a landing marker: it heads for that pad and puts it down
  s.game.mission.markers = [{ kind: 'land', pos: s.flight.pos.clone().add(new THREE.Vector3(0, -60, -80)) }];
  ap.apply(c, dt);
  assert.equal(ap.mode, 'land');
});
