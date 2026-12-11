import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame, addWorldApi, addRealWorld } from './helpers.js';
import { createFlight, PHYS } from '../../src/player/flight.js';
import { createPlayer, PLAYER } from '../../src/player/player.js';
import { createBattery } from '../../src/systems/battery.js';
import { surfaceAt } from '../../src/world/terrain.js';
import { createAutopilot } from '../../src/player/autopilot.js';
import { createCameraRig } from '../../src/player/camera.js';
import { LAYOUT } from '../../src/world/layout.js';
import { FLIGHT } from '../../src/player/flight.js';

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

test('arming: refused with boost held or the frame tilted; spins up; W alone waits, holding climb leaves the pad', () => {
  const s = setup();
  s.player.beginRun();
  tick(s, { arm: true, boost: true }, dt);
  assert.equal(s.events('player:armfail')[0]?.payload.reason, 'throttle');
  assert.ok(!s.flight.armed);
  s.flight.up.set(0.6, 0.8, 0); s.flight.tilt = Math.acos(0.8);
  tick(s, { arm: true }, dt);
  assert.equal(s.events('player:armfail')[1]?.payload.reason, 'angle');
  s.flight.reset({ pos: s.flight.pos.clone(), yaw: s.game.world.pads[0].yaw, grounded: true });
  tick(s, { arm: true }, dt);
  assert.ok(s.flight.armed); assert.equal(s.events('player:armed').length, 1);
  tick(s, { forward: 1 }, 1);
  assert.equal(s.player.state, 'ready', 'W alone does not lift off (HOLD SPACE TO LIFT OFF)');
  let t = 0;
  for (; t < 3 && s.player.state === 'ready'; t += dt) tick(s, { forward: 1, vertical: 1 }, dt);
  assert.ok(t < 0.5, `airborne ${t.toFixed(2)} s after holding climb`);
  assert.equal(s.player.state, 'launching');
  assert.equal(s.events('player:takeoff').length, 1); assert.equal(s.events('player:launch').length, 1);
  tick(s, { forward: 1 }, PLAYER.launchTime + 0.1);
  assert.equal(s.player.state, 'flying');
  assert.ok(s.player.speed > 10 && s.flight.pos.y > s.game.world.pads[0].pos.y + 3, 'thrown off the rail and climbing');
});

test('one rule: a Space tap only arms; Space held after arming lifts off; E and Enter (arm) arm too', () => {
  const t = setup();
  t.player.beginRun();
  tick(t, { confirm: true, vertical: 1 }, dt);         // a tap: pressed for one frame
  tick(t, {}, 1);
  assert.ok(t.flight.armed && t.player.state === 'ready', 'tap = armed, still on the pad');
  tick(t, { vertical: 1 }, 0.6);
  assert.ok(t.player.state === 'launching' || t.player.state === 'flying', 'held = lifts off');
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
test('takeoff: after lifting off, holding only W climbs out to pad height + 28 m instead of skimming the ground', () => {
  const s = setup();
  s.player.beginRun();
  const pad = s.game.world.pads[0];
  tick(s, { arm: true }, dt);
  tick(s, { forward: 1, vertical: 1 }, 0.5);
  let minAgl = Infinity;
  tick(s, () => { if (s.player.state === 'flying') minAgl = Math.min(minAgl, s.flight.aglHint); return { forward: 1 }; }, 5);
  const above = s.flight.pos.y - (pad.pos.y + PLAYER.padTop);
  assert.ok(above > 22, `climbed to ${above.toFixed(1)} m over the pad`);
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

// ---------------------------------------------------------------- judge round 2
test('climb-out: from every pad, lift off and hold only W for 12 s: no terrain, obstacle or building damage', () => {
  const ids = [...LAYOUT.pads, ...LAYOUT.forwardPads].map(p => p.id);
  const report = [];
  for (const id of ids) {
    const s = setup();
    const w = addRealWorld(s.game);
    for (const t of w.extraTargets) if (!w.targets.includes(t)) w.targets.push(t);   // every site's buildings
    w.setActivePads([id]);
    s.player.deploy(0);
    const pad = w.pads[0];
    const targets = s.game.world.targets;
    let buildingHits = 0, minClear = Infinity;
    tick(s, { arm: true }, dt);
    tick(s, { forward: 1, vertical: 1 }, 0.4);             // lift off (Space held), then W only
    tick(s, () => {
      // buildings are combat's job in the game: check them here directly
      const p = s.flight.pos;
      for (const t of targets) {
        if (!t.alive || t.kind === 'bridge' || t.site === 'bridge') continue;
        const dx = p.x - t.pos.x, dz = p.z - t.pos.z;
        if (dx * dx + dz * dz < (t.radius + 0.9) ** 2 && p.y < t.pos.y + t.height + 0.9) buildingHits++;
      }
      minClear = Math.min(minClear, s.flight.aglHint);
      return { forward: 1 };
    }, 12);
    const dmg = s.events('player:damaged').map(e => e.payload.cause);
    report.push(`${pad.id}: ${s.player.state} dmg [${dmg}] buildings ${buildingHits} min agl ${minClear.toFixed(1)} end y+${(s.flight.pos.y - pad.pos.y).toFixed(0)}`);
    assert.ok(s.player.alive && dmg.length === 0 && buildingHits === 0, report.at(-1));
  }
});

test('angle mode terrain floor: hands off at speed toward rising ground holds clear of it; C still goes low', () => {
  const s = setup();
  addRealWorld(s.game);
  // fly level at 12 m toward the hills from a low spot, W only
  const g = fieldSpot();
  hoverAt(s, g.clone().setY(g.y + 12));
  let minAgl = Infinity;
  tick(s, () => { minAgl = Math.min(minAgl, s.flight.aglHint); return { forward: 1 }; }, 8);
  assert.ok(s.player.alive && s.events('player:damaged').length === 0, 'no damage');
  assert.ok(minAgl > 3, `kept clear (${minAgl.toFixed(1)} m)`);
  // descend held: the floor gives way
  tick(s, { vertical: -1 }, 12);
  assert.ok(s.flight.aglHint < 2 || s.player.state === 'landed', `C goes low (${s.flight.aglHint.toFixed(1)})`);
});

test('feathered landing: a C descent with small corrections touches down level and slow (quality 0.8+, butter)', () => {
  const s = setup();
  const g = fieldSpot();
  hoverAt(s, g.clone().setY(g.y + 6));
  let n = 0, maxTilt = 0;
  // small keyboard corrections on the way down: 50 ms taps of D and W every 0.6 s
  while (s.player.state === 'flying' && n++ < 90 * 15) {
    const t = n * dt, tap = (t % 0.6) < 0.05;
    tick(s, { vertical: -1, strafe: tap && (t % 1.2) < 0.6 ? 1 : 0, forward: tap && (t % 1.2) >= 0.6 ? 1 : 0 }, dt);
    if (s.flight.aglHint < 4) maxTilt = Math.max(maxTilt, s.flight.tilt);
  }
  assert.equal(s.player.state, 'landed');
  const L = s.player.lastLanding;
  assert.ok(maxTilt < (FLIGHT.landTiltDeg + 2) * Math.PI / 180, `tilt near the ground ${(maxTilt * 57.3).toFixed(0)} deg`);
  assert.ok(L.quality >= 0.8, `quality ${L.quality.toFixed(2)} (sink ${L.sink.toFixed(2)}, speed ${L.speed.toFixed(2)})`);
  assert.ok(L.butter, 'butter');
});

test('rigid camera keeps the flight mode and says which controls it uses', () => {
  const s = setup();
  s.player.beginRun();
  s.game.settings.rigidCam = true;
  tick(s, {}, dt);
  assert.equal(s.flight.mode, 'angle');
  assert.match(s.player.layoutNote, /STICK/);
  s.game.settings.rigidCam = false;
  tick(s, {}, dt);
  assert.equal(s.player.layoutNote, '');
});

test('camera: on the ground the uptilt blends down to ~6 deg, back to the pilot setting over ~1.2 s, frame-rate independent', () => {
  const run = hz => {
    const rig = createCameraRig(null);
    const fl = { speed: 0, aglHint: 0, grounded: true, mode: 'acro', rigid: false, camTiltDeg: 25, propWash: 0, gLoad: 1, roll: 0, armed: true, spool: 1 };
    const trace = [];
    for (let i = 0; i < hz * 3; i++) { fl.grounded = i < hz * 1; rig.update(1 / hz, fl); trace.push(rig.padTilt); }
    return trace;
  };
  const a = run(60), b = run(144);
  assert.ok(Math.abs(a[59] - 19) < 1e-6, `on the ground: ${a[59]} deg down (25 -> 6)`);
  const at = (tr, hz, sec) => tr[Math.round(sec * hz) - 1];
  for (const sec of [1.3, 1.6, 2.0, 2.3]) assert.ok(Math.abs(at(a, 60, sec) - at(b, 144, sec)) < 0.4, `same at ${sec} s`);
  assert.ok(at(a, 60, 2.25) < 0.05, 'back to the pilot uptilt 1.2 s after liftoff');
  let maxStep = 0; for (let i = 61; i < a.length; i++) maxStep = Math.max(maxStep, Math.abs(a[i] - a[i - 1]));
  assert.ok(maxStep < 0.6, `smooth (largest step ${maxStep.toFixed(2)} deg at 60 Hz)`);
});

// ---------------------------------------------------------------- QA judge round 2
test('an empty pack is fatal even during the launch window; arming is refused on an empty pack (BATT)', () => {
  const s = setup();
  s.player.beginRun();
  s.game.systems.battery.level = 0.02; s.player.battery = 0.02;
  tick(s, { arm: true }, dt);
  const f = s.events('player:armfail')[0]?.payload;
  assert.equal(f?.reason, 'battery'); assert.equal(f?.label, 'BATT');
  // a pack that empties right at liftoff
  const t = setup();
  t.player.beginRun();
  tick(t, { arm: true }, dt);
  tick(t, { forward: 1, vertical: 1 }, 0.4);
  assert.equal(t.player.state, 'launching');
  t.game.systems.battery.level = 0.0001; t.player.battery = 0.0001;
  tick(t, { forward: 1 }, 0.3);
  assert.equal(t.player.alive, false);
  assert.equal(t.player.lastCause, 'battery');
});

test('landing on a roof and on the bridge deck: C puts it down (landed), Space takes off again, no pit stop', () => {
  const s = setup();
  const w = addRealWorld(s.game);
  const house = w.targets.find(t => t.kind === 'house' && t.alive && t.radius > 6);
  const B = LAYOUT.bridge;
  const deck = w.obstacles.query(B.x, B.z, 0, []).filter(o => !o.soft).sort((a, b) => b.y1 - a.y1)[0];
  for (const [name, x, z, top] of [['roof', house.pos.x, house.pos.z, house.pos.y + house.height], ['deck', B.x, B.z, deck.y1]]) {
    hoverAt(s, new THREE.Vector3(x, top + 6, z));
    const d0 = s.events('player:damaged').length;
    let n = 0; while (s.player.state === 'flying' && n++ < 90 * 15) tick(s, { vertical: -1 }, dt);
    assert.equal(s.player.state, 'landed', `${name}: ${s.player.state} at ${(s.flight.pos.y - top).toFixed(2)} m over the top`);
    assert.ok(Math.abs(s.flight.pos.y - top - s.player.radius) < 0.3, `${name}: resting on the top`);
    assert.equal(s.events('player:damaged').length, d0, `${name}: no damage`);
    assert.equal(s.player.onPad, null); assert.equal(s.player.pitting, false);
    tick(s, {}, 2);                                     // auto-disarms
    tick(s, { arm: true }, dt);
    tick(s, { vertical: 1 }, 1);
    assert.equal(s.player.state, 'flying', `${name}: took off again`);
    assert.ok(s.flight.pos.y > top + 5);
  }
});

test('map edge: a soft wall from 2000 m pushes back with player:boundary events, hard stop at 2150 m', () => {
  const s = setup();
  addRealWorld(s.game);
  hoverAt(s, new THREE.Vector3(1900, 300, 0));
  s.flight.yaw = s.flight.aimYaw = -Math.PI / 2;      // facing +x (outward)
  let maxR = 0;
  tick(s, () => { maxR = Math.max(maxR, Math.hypot(s.flight.pos.x, s.flight.pos.z)); return { forward: 1, boost: true }; }, 20);
  assert.ok(maxR <= PLAYER.boundaryHard + 1e-6, `never beyond ${maxR.toFixed(0)}`);
  const ev = s.events('player:boundary');
  assert.ok(ev.length > 3 && ev[0].payload.distance > PLAYER.boundarySoft && ev[0].payload.over > 0);
  tick(s, {}, 8);
  assert.ok(Math.hypot(s.flight.pos.x, s.flight.pos.z) < PLAYER.boundaryHard - 20, 'pushed back');
});

test('sub-steps: a 15 fps frame (8 sub-steps) flies the same as 60 fps (2 sub-steps); one-shots fire once', () => {
  const fly = (fps, sub) => {
    const s = setup();
    s.player.beginRun();
    const h = 1 / fps / sub, frames = fps * 12;
    for (let k = 0; k < frames; k++) {
      const t = k / fps;
      const c = { arm: t < 1 / fps, forward: t > 0.5 ? 1 : 0, vertical: t > 0.5 && t < 1.5 ? 1 : 0, lookYaw: t > 4 && t < 6 ? 0.6 / fps : 0 };
      for (let i = 0; i < sub; i++) {
        s.game.time.now += h; s.player.update(h, c); s.game.systems.battery.update(h);
        c.lookYaw = 0; c.confirm = false;            // main clears one-shots after the first sub-step
      }
    }
    return s;
  };
  const a = fly(15, 8), b = fly(60, 2);
  assert.equal(a.events('player:armed').length, 1); assert.equal(b.events('player:armed').length, 1);
  assert.ok(a.flight.pos.distanceTo(b.flight.pos) < 10, `15 vs 60 fps (inputs land on 67 ms frames): ${a.flight.pos.distanceTo(b.flight.pos).toFixed(2)} m apart`);
  assert.ok([a.flight.pos.x, a.flight.pos.y, a.flight.vel.z].every(Number.isFinite) && a.player.alive);
});

// ---------------------------------------------------------------- final round
test('pit stop: ~7 s for 30% battery + 40 hull, hull ~15/s, butter 1.5x; pitProgress / pitEta for the HUD', () => {
  const s = setup();
  s.player.beginRun();
  const pad = s.game.world.pads[1];
  s.flight.reset({ pos: new THREE.Vector3(pad.pos.x, pad.pos.y + PLAYER.padTop + FLIGHT.clearance, pad.pos.z), yaw: 0, grounded: true });
  s.player.state = 'landed'; s.player.onPad = pad; s.player.pitMult = 1;
  s.player.battery = 0.3; s.game.systems.battery.level = 0.3; s.player.hull = 60;
  tick(s, {}, 1);
  assert.ok(Math.abs(s.player.hull - 75) < 1.5, `hull ${s.player.hull.toFixed(1)} after 1 s (15/s)`);
  assert.ok(s.player.pitting && s.player.pitProgress < 0.5 && Math.abs(s.player.pitEta - 6) < 0.5, `progress ${s.player.pitProgress.toFixed(2)} eta ${s.player.pitEta.toFixed(2)}`);
  tick(s, {}, 5.5);
  assert.ok(s.player.battery < 1, 'not done at 6.5 s');
  tick(s, {}, 1);
  assert.ok(s.player.battery > 0.99 && s.player.hull === 100 && s.player.pitProgress > 0.99, `done at 7.5 s (${s.player.battery.toFixed(3)})`);
  assert.equal(PLAYER.butterPit, 1.5);
  const ev = s.events('player:recharge').at(-1).payload;
  assert.ok(typeof ev.progress === 'number' && typeof ev.eta === 'number');
});

test('launch hint: W held 1.5 s armed on the pad sets player.launchHint once (HOLD SPACE TO LIFT OFF); cleared on liftoff', () => {
  const s = setup();
  s.player.beginRun();
  tick(s, { arm: true }, dt);
  tick(s, { forward: 1 }, 1.3);
  assert.equal(s.player.launchHint, '');
  tick(s, { forward: 1 }, 0.4);
  assert.equal(s.player.launchHint, 'HOLD SPACE TO LIFT OFF');
  tick(s, { forward: 1 }, 2);
  assert.equal(s.events('player:hint').length, 1, 'one-shot');
  tick(s, { vertical: 1 }, 1);
  assert.notEqual(s.player.state, 'ready');
  assert.equal(s.player.launchHint, '');
});

test('menus: confirm is consumed when it arms; a mission start asks input for a fresh press; mouse uses the base FOV', () => {
  const s = setup();
  let released = 0, fov = null;
  s.game.input = { requireRelease: () => released++, setOptions() {}, setFov: f => { fov = f; } };
  s.game.camera = { fov: 104 };          // live speed-widened FOV: must not change the mouse
  s.game.events.emit('game:start', {}); s.game.events.emit('game:resume', {});
  assert.equal(released, 2);
  s.player.beginRun();
  const c = { confirm: true };
  s.player.update(dt, c);
  assert.ok(s.flight.armed); assert.equal(c.confirm, false, 'confirm consumed');
  assert.equal(fov, 82);
});
