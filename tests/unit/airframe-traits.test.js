// Airframes that fly by different RULES (src/player/traits.js): Dart, Gannet, Midge, Drayman. For every mechanic:
// off (the default) changes nothing, on gives its specific effect, and the hangar's apply / reset leaves nothing behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { TUNING } from '../../src/config.js';
import { makeTestGame, addWorldApi } from './helpers.js';
import { createFlight } from '../../src/player/flight.js';
import { createPlayer, PLAYER_RADIUS } from '../../src/player/player.js';
import { createBattery } from '../../src/systems/battery.js';
import { createEnemyManager } from '../../src/enemies/manager.js';
import { createCombat } from '../../src/combat/combat.js';
import { ENEMY_TYPES } from '../../src/enemies/types.js';
import { surfaceAt } from '../../src/world/terrain.js';
import { TRAITS, DEFAULT_TRAITS, setTraits, resetTraits, limpFactor } from '../../src/player/traits.js';
import { createHangar, AIRFRAMES } from '../../src/systems/hangar.js';

const NEW = ['sprint', 'wing', 'micro', 'hex'];
const af = id => AIRFRAMES.find(a => a.id === id);
const snapshot = () => JSON.parse(JSON.stringify(TUNING));
const dt = 1 / 120, env = { power: 0.93 };
const mkFlight = (y = 300, vel) => { const f = createFlight({ heightAt: () => -5000 }); f.reset({ pos: new THREE.Vector3(0, y, 0), yaw: 0, pitch: 0, vel }); return f; };
const fly = (f, secs, c) => { for (let i = 0; i < secs / dt; i++) f.step(dt, typeof c === 'function' ? c(i * dt, f) : c, env); return f; };
/** A long scripted flight (cruise, turn, boost, dive, stop) as one number list: bitwise comparable. */
function trajectory() {
  const f = mkFlight(250, new THREE.Vector3(0, 0, -10)), out = [];
  fly(f, 12, (t, fl) => { const c = t < 3 ? { forward: 1 } : t < 5 ? { forward: 1, lookYaw: -0.03 } : t < 7 ? { forward: 1, boost: true } : t < 9 ? { forward: 1, lookPitch: fl.pitch > -0.6 ? -0.02 : 0 } : t < 10 ? { forward: -1 } : { vertical: 1 }; if (Math.round(t / dt) % 30 === 0) out.push(fl.pos.x, fl.pos.y, fl.pos.z, fl.vel.x, fl.vel.y, fl.vel.z, fl.drainMul, fl.limp); return c; });
  return out;
}
function withAirframe(id, fn, game = { settings: {}, events: { emit() {} } }) {
  const h = createHangar(game, { unlockAll: true, save() {} });
  h.select(id); h.apply(game);
  try { return fn(h, game); } finally { h.reset(game); }
}

// ---------------------------------------------------------------- off by default, nothing left behind
test('traits are all off by default; the four original airframes set none', () => {
  assert.deepEqual({ ...TRAITS }, { ...DEFAULT_TRAITS });
  for (const id of ['standard', 'light', 'heavy', 'endurance']) withAirframe(id, () => assert.deepEqual({ ...TRAITS }, { ...DEFAULT_TRAITS }, id));
  for (const id of NEW) assert.ok(af(id).traits && Object.keys(af(id).traits).every(k => k in DEFAULT_TRAITS), id + ' only known traits');
  setTraits({ bogus: 3, signature: 2 }); assert.equal(TRAITS.bogus, undefined); assert.equal(TRAITS.signature, 2); resetTraits();
  assert.equal(limpFactor(0.1), 1, 'no limp when off');
});

test('apply / reset of each new airframe leaves no tuning, trait, flight or player value behind', () => {
  const before = snapshot(), base = trajectory();
  for (const id of NEW) {
    const game = makeTestGame(); game.settings = {};
    const pl = game.player;
    withAirframe(id, h => {
      assert.equal(h.active, id);
      assert.notDeepEqual({ ...TRAITS }, { ...DEFAULT_TRAITS }, id + ' sets traits');
      assert.deepEqual({ ...h.traits }, { ...TRAITS }); assert.ok(Object.isFrozen(h.traits), 'read-only view');
      pl.maxHull = TUNING.player.maxHull; pl.hull = pl.maxHull * 0.5; pl.radius = PLAYER_RADIUS * TRAITS.signature;  // as deploy would
      assert.notDeepEqual(trajectory(), base, id + ' flies differently');
    }, game);
    assert.deepEqual({ ...TRAITS }, { ...DEFAULT_TRAITS }, id + ' traits reset');
    assert.deepEqual(snapshot(), before, id + ' tuning reset');
    assert.deepEqual(trajectory(), base, id + ': the standard flies bit for bit as before afterwards');
    assert.equal(pl.maxHull, 100, id + ' maxHull back to the tuning'); assert.ok(pl.hull <= 100);
    assert.equal(pl.radius, PLAYER_RADIUS, id + ' radius back');
  }
});

test('reported defect: after the menus the player keeps no airframe hull (Drayman 200 -> 100)', () => {
  const s = playerSetup();
  const h = createHangar(s.game, { unlockAll: true, save() {} });
  h.select('hex'); h.apply(s.game); s.player.beginRun();
  assert.equal(s.player.maxHull, 200); assert.equal(s.player.hull, 200);
  assert.ok(Math.abs(s.player.radius - PLAYER_RADIUS * 1.5) < 1e-9);
  h.reset(s.game);
  assert.equal(s.player.maxHull, 100); assert.equal(s.player.hull, 100); assert.equal(s.player.radius, PLAYER_RADIUS);
});

// ---------------------------------------------------------------- Dart
test('Dart: fastest by far, climbs at 40 m/s; a sprint frame is clumsy only when slow', () => {
  withAirframe('sprint', () => {
    const f = fly(mkFlight(60), 6, (t) => (t < 1 ? {} : { vertical: 1 }));
    assert.ok(f.vel.y > 35, 'climb ' + f.vel.y.toFixed(1));
  });
  // low-speed authority: the same flight at 12 m/s with the trait on and off (same tuning)
  const slowTurn = () => { const f = mkFlight(300, new THREE.Vector3(0, 0, -12)); let h0 = Math.atan2(-f.vel.x, -f.vel.z); fly(f, 1, { forward: 0.3, lookYaw: -0.03 }); return Math.abs(Math.atan2(-f.vel.x, -f.vel.z) - h0); };
  const slowStop = () => { const f = mkFlight(300, new THREE.Vector3(0, 0, -14)); let t = 0; while (Math.hypot(f.vel.x, f.vel.z) > 1 && t < 20) { f.step(dt, {}, env); t += dt; } return t; };
  const off = [slowTurn(), slowStop()];
  setTraits(af('sprint').traits); const on = [slowTurn(), slowStop()]; resetTraits();
  assert.ok(on[0] < off[0] * 0.75, `turns wider when slow: ${on[0].toFixed(2)} vs ${off[0].toFixed(2)} rad`);
  assert.ok(on[1] > off[1] * 1.5, `slower to stop: ${on[1].toFixed(2)} vs ${off[1].toFixed(2)} s`);
  // at speed the trait does nothing
  const fast = () => { const f = mkFlight(300, new THREE.Vector3(0, 0, -30)); fly(f, 2, { forward: 1, lookYaw: -0.01 }); return [f.pos.x, f.pos.z, f.vel.x]; };
  const a = fast(); setTraits(af('sprint').traits); const b = fast(); resetTraits();
  assert.deepEqual(a, b, 'identical above 60 km/h');
});

function combatSim() {
  const game = makeTestGame();
  game.systems.defense = { damageTarget() { return false; }, damageArea() {} };
  game.enemies = createEnemyManager(game, { seed: 4 });
  game.combat = createCombat(game);
  const P = game.player, D = 1 / 60;
  const step = n => { for (let i = 0; i < n; i++) { game.time.now += D; game.time.dt = D; P.prevPos.copy(P.pos); if (P.alive) P.pos.addScaledVector(P.vel, D); game.enemies.update(D); game.combat.update(D); } };
  const park = (type, pos) => { const e = game.enemies.spawn(type, pos, { vel: new THREE.Vector3() }); e.def = { ...e.def, speed: 0, accel: 0, turnAccel: 0 }; return e; };
  const ev = n => game.eventLog.filter(e => e.name === n).map(e => e.payload);
  return { game, P, step, park, ev };
}
function ramArmour(speed, traits, armorScale = 2.5, vy = 0) {
  const keep = TUNING.combat.armorScale; TUNING.combat.armorScale = armorScale;
  setTraits(traits);
  try {
    const s = combatSim();
    s.P.pos.set(0, 150, 0); s.P.vel.set(0, vy, -speed);
    const e = s.park('heavy', new THREE.Vector3(0, 150 + vy * 0.5 * (40 / speed) * 2, -40));
    e.pos.y = 150 + vy * (40 / speed); e.prevPos.copy(e.pos);
    s.step(90);
    return { deflects: s.ev('ram:deflect').length, rams: s.ev('ram').length, hp: e.hp, alive: e.alive, hull: s.P.hull };
  } finally { TUNING.combat.armorScale = keep; resetTraits(); }
}
test('Dart: at its boost speed any armour breaks; slower it follows the normal rule', () => {
  const T = af('sprint').traits;
  assert.ok(ramArmour(82, {}).deflects > 0, 'off: 82 m/s into armour that needs 105 deflects');
  const on = ramArmour(82, T);
  assert.equal(on.deflects, 0); assert.ok(on.rams > 0 && on.hp < ENEMY_TYPES.heavy.hp, 'on: it breaks');
  assert.ok(ramArmour(62, T).deflects > 0, 'below armourBreak the rule still applies');
});
test('Dart: the faster the ram, the less hull it costs', () => {
  const cost = (speed, traits) => { setTraits(traits); try { const s = combatSim(); s.P.pos.set(0, 120, 0); s.P.vel.set(0, 0, -speed); s.park('scout', new THREE.Vector3(0, 120, -40)); s.step(60); return 100 - s.P.hull; } finally { resetTraits(); } };
  const T = af('sprint').traits, def = ENEMY_TYPES.scout.ramHull;
  assert.ok(Math.abs(cost(85, {}) - def) < 1e-9, 'off: full ram hull');
  assert.ok(Math.abs(cost(85, T) - def * T.ramHullFalloff.min) < 1e-9, 'on, flat out: x min');
  assert.ok(Math.abs(cost(35, T) - cost(35, {})) < 1e-9, 'on, slow: as the standard');
});

// ---------------------------------------------------------------- Gannet
test('Gannet: glides above its transition speed, wallows when slow in the air, not on take-off', () => {
  withAirframe('wing', () => {
    const W = TRAITS.wing;
    const cruise = fly(mkFlight(300, new THREE.Vector3(0, 0, -30)), 6, { forward: 1 });
    assert.ok(cruise.airspeed > W.transition * 1.3 && Math.abs(cruise.drainMul - W.glideDrain) < 1e-9, 'glide ' + cruise.drainMul);
    const hover = fly(mkFlight(300), 3, {});
    assert.ok(hover.wallow > 0.99 && Math.abs(hover.drainMul - W.wallowDrain) < 1e-9, 'wallow drain');
    const tMax = TUNING.physics.thrustToWeight * TUNING.physics.gravity * 0.93;
    const climb = fly(mkFlight(300), 2, { vertical: 1 });
    assert.ok(climb.thrustAccel <= tMax * W.wallowThrust + 1e-6, 'thrust capped while wallowing');
    const low = fly(mkFlight(300 + 0), 0.1, {}); low.pos.y = 0; // the hover near the ground
    const nearGround = createFlight({ heightAt: () => 0 }); nearGround.reset({ pos: new THREE.Vector3(0, 4, 0) }); fly(nearGround, 1, {});
    assert.equal(nearGround.wallow, 0, 'a hover close to the ground (take-off, landing) is fine');
    const out = createFlight({ heightAt: () => 0 }); out.reset({ pos: new THREE.Vector3(0, 30, 0) }); out.startClimbOut(new THREE.Vector3(0, 0, 0)); fly(out, 0.5, { forward: 1 });
    assert.equal(out.wallow, 0, 'the pad climb-out is exempt');
  });
  // the battery reads the factor
  const game = makeTestGame(); const f = mkFlight(300); game.player.flight = f; game.player.state = 'flying';
  f.armed = true; f.thrustAccel = 9.81; f.airspeed = 30;
  const b = createBattery(game); b.update(0.1); const a1 = b.amps;
  f.drainMul = 0.3; b.update(0.1); assert.ok(Math.abs(b.amps - a1 * 0.3) < 1e-9);
});
test('Gannet: dives trade height for far more speed than its level top speed', () => {
  const dive = () => { const f = mkFlight(440); fly(f, 10, { forward: 1 }); const level = f.vel.length(); let v = 0; fly(f, 12, (t, fl) => { v = Math.max(v, fl.vel.length()); return { forward: 1, lookPitch: fl.pitch > -0.8 ? -0.02 : 0 }; }); return { level, v }; };
  const s = dive(), g = withAirframe('wing', dive);
  assert.ok(g.v / g.level > 1.7 && g.v > s.v * 1.35, `dive ${(g.v * 3.6).toFixed(0)} km/h from level ${(g.level * 3.6).toFixed(0)}; standard ${(s.v * 3.6).toFixed(0)}`);
});
test('Gannet: a dive ram hits harder and cracks armour at less speed', () => {
  const T = af('wing').traits;
  // armour that needs 42 m/s; a 36 m/s ram sinking at 20 m/s
  const v = 36, vy = -20, sp = Math.sqrt(v * v - vy * vy);
  const shot = traits => { setTraits(traits); try { const s = combatSim(); s.P.pos.set(0, 150, 0); s.P.vel.set(0, vy, -sp); const e = s.park('heavy', new THREE.Vector3(0, 150 + vy * 1.5, -sp * 1.5)); s.step(120); return { deflects: s.ev('ram:deflect').length, hp: e.hp }; } finally { resetTraits(); } };
  assert.ok(shot({}).deflects > 0, 'off: deflects');
  const on = shot(T); assert.equal(on.deflects, 0); assert.ok(on.hp <= ENEMY_TYPES.heavy.hp - 2, 'on: breaks and deals 2');
});

// ---------------------------------------------------------------- Midge
function playerSetup() {
  const game = makeTestGame(); addWorldApi(game);
  game.settings = { flightMode: 'angle', rigidCam: false, sensitivity: 1, invertY: false, assist: 1, rates: 1, uptilt: 25, expo: 0.3 };
  const flight = createFlight({ heightAt: surfaceAt });
  const player = createPlayer(game, flight); game.player = player;
  game.systems.battery = createBattery(game);
  const D = 1 / 90;
  const tick = (c, secs) => { for (let i = 0; i < Math.round(secs / D); i++) { game.time.now += D; player.update(D, typeof c === 'function' ? c() : { ...c }); game.systems.battery.update(D); } };
  const hoverAt = pos => { player.beginRun(); flight.platforms.length = 0; flight.reset({ pos, yaw: 0 }); flight.arm(); flight.spool = 1; player.state = 'flying'; player.onPad = null; };
  return { game, player, flight, tick, hoverAt, ev: n => game.eventLog.filter(e => e.name === n) };
}
const field = () => new THREE.Vector3(-110, surfaceAt(-110, 60), 60);
test('Midge: walls and ground at low and medium speed bounce it off for 1 hull; fast is still a crash', () => {
  const wall = (speed, traits) => {
    setTraits(traits);
    try {
      const s = playerSetup(), g = field();
      s.hoverAt(g.clone().setY(g.y + 20)); s.flight.vel.set(0, 0, -speed);
      let once = true;
      s.game.world.obstacles = { hit: () => (once ? (once = false, { obstacle: {}, point: s.player.prevPos.clone(), normal: new THREE.Vector3(0, 0, 1), soft: false }) : null) };
      s.tick({ forward: 1 }, 1 / 90);
      return { alive: s.player.alive, hull: s.player.hull, vz: s.flight.vel.z };
    } finally { resetTraits(); }
  };
  const T = af('micro').traits;
  const off = wall(12, {}); assert.ok(off.alive && off.hull <= 80, 'off: 12 m/s costs a lot ' + off.hull);
  assert.equal(wall(16, {}).alive, false, 'off: 16 m/s is a crash');
  const on = wall(16, T); assert.ok(on.alive && on.hull === 100 - T.bounce.hull && on.vz > 0, `on: bounced, ${on.hull} hull, vz ${on.vz.toFixed(1)}`);
  assert.equal(wall(30, T).alive, false, 'on: 30 m/s into a wall is still a crash');
  // the ground: a hard 9 m/s drop flips and hurts the standard, bounces the Midge
  const drop = traits => { setTraits(traits); try { const s = playerSetup(), g = field(); s.hoverAt(g.clone().setY(g.y + 0.6)); s.flight.setMode('acro'); s.flight.vel.set(0, -9, -4); s.tick({ throttle: 0.3 }, 0.1); return { state: s.player.state, hull: s.player.hull, bounces: s.ev('player:bounce').length }; } finally { resetTraits(); } };
  const d0 = drop({}), d1 = drop(T);
  assert.ok(d0.hull < 90, 'off: a hard landing ' + JSON.stringify(d0));
  assert.ok(d0.state === 'flipped', 'off: tipped over');
  assert.ok(d1.state !== 'flipped' && d1.state !== 'dead' && d1.hull >= 99 && d1.bounces >= 1, 'on: bounced ' + JSON.stringify(d1));
});
test('Midge: a small target (signature), never breaks armour, one ram never deals more than 1', () => {
  const s = playerSetup(); const h = createHangar(s.game, { unlockAll: true, save() {} });
  h.select('micro'); h.apply(s.game); s.player.beginRun();
  assert.equal(h.traits.signature, 0.6); assert.ok(Math.abs(s.player.radius - 0.54) < 1e-9);
  assert.equal(s.player.maxHull, 50); assert.ok(Math.abs(TUNING.player.windScale - 1.4) < 1e-9, 'wind pushes it twice as much');
  h.reset(s.game);
  const T = af('micro').traits;
  assert.ok(ramArmour(80, T, 1).deflects > 0, 'flat out into armour: deflect');
  // a boosted ram on a 2 hp bomber: the standard kills, the Midge needs two
  const boosted = traits => { setTraits(traits); try { const c = combatSim(); c.P.pos.set(0, 120, 0); c.P.vel.set(0, 0, -50); c.P.boosting = true; const e = c.park('bomber', new THREE.Vector3(0, 120, -40)); c.step(60); return e.hp; } finally { resetTraits(); } };
  assert.ok(boosted({}) <= 0); assert.equal(boosted(T), 1);
  // the sphere enemies hit: a scout passing 2.2 m to the side hits the standard, misses the Midge
  const pass = (traits, radius) => { setTraits(traits); try { const c = combatSim(); c.P.radius = radius; c.P.pos.set(0, 120, 0); c.P.vel.set(0, 0, -40); c.park('swarmlet', new THREE.Vector3(2.2, 120, -40)); c.step(60); return c.ev('ram').length + c.ev('bump').length; } finally { resetTraits(); } };
  assert.equal(pass({}, PLAYER_RADIUS), 1); assert.equal(pass(T, PLAYER_RADIUS * T.signature), 0);
});

// ---------------------------------------------------------------- Drayman
test('Drayman: one pass sweeps a line of three swarmlets; the standard gets one', () => {
  const sweep = (traits, radius) => {
    setTraits(traits);
    try {
      const c = combatSim(); c.P.radius = radius; c.P.pos.set(0, 120, 0); c.P.vel.set(0, 0, -40);
      const es = [-3.2, 0, 3.2].map(x => c.park('swarmlet', new THREE.Vector3(x, 120, -40)));
      c.step(90);
      return es.filter(e => !e.alive).length;
    } finally { resetTraits(); }
  };
  const T = af('hex').traits;
  assert.equal(sweep({}, PLAYER_RADIUS), 1);
  assert.equal(sweep(T, PLAYER_RADIUS * T.signature), 3);
  const reach = r => (r + TUNING.combat.hitBonus);
  const k = reach(PLAYER_RADIUS * T.signature) * T.ramReach / reach(PLAYER_RADIUS);
  assert.ok(k > 2.3 && k < 2.7, 'ram contact about 2.5x: ' + k.toFixed(2));
});
test('Drayman: below 40 % and 20 % hull it limps (slower, duller) instead of dying', () => {
  const s = playerSetup(); const h = createHangar(s.game, { unlockAll: true, save() {} });
  h.select('hex'); h.apply(s.game);
  try {
    const top = frac => { const g = field(); s.hoverAt(g.clone().setY(g.y + 150)); s.player.hull = s.player.maxHull * frac; s.tick({ forward: 1 }, 10); return Math.hypot(s.flight.vel.x, s.flight.vel.z); };
    const v1 = top(1), v2 = top(0.35), v3 = top(0.15);
    assert.equal(s.player.maxHull, 200);
    assert.ok(Math.abs(v2 / v1 - 0.8) < 0.04 && Math.abs(v3 / v1 - 0.62) < 0.04, `top speed steps ${v1.toFixed(1)} ${v2.toFixed(1)} ${v3.toFixed(1)}`);
    assert.ok(s.ev('player:limp').length >= 2);
    assert.ok(s.player.alive);
  } finally { h.reset(s.game); }
  assert.equal(limpFactor(0.1), 1);
});

test('every airframe has its own hangar model under 9000 triangles in a dozen meshes with spinning props', async () => {
  const { buildDroneModel, countTriangles } = await import('../../src/player/droneModels.js');
  for (const a of AIRFRAMES) {
    const m = buildDroneModel(a.id, a.look), n = countTriangles(m);
    assert.ok(n > 1000 && n < 9000, `${a.id}: ${n} triangles`);
    assert.ok(m.children.length <= 11 + m.userData.props.length, a.id + ' merges its parts per material');
    assert.ok(m.userData.props.length >= 2, a.id + ' props');
    m.userData.dispose();
  }
});
