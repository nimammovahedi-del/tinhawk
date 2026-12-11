import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame } from './helpers.js';
import { createEnemyManager } from '../../src/enemies/manager.js';
import { createCombat, COMBAT_TUNING } from '../../src/combat/combat.js';
import { ENEMY_TYPES } from '../../src/enemies/types.js';
import { heightAt } from '../../src/world/terrain.js';
import { TUNING_META } from '../../src/config.js';

const DT = 1 / 30;

function makeSim({ defense = true } = {}) {
  const game = makeTestGame();
  const hits = [];
  if (defense) game.systems.defense = {
    damageTarget(t, amount, pos, source) { hits.push({ t, amount, pos: pos.clone(), source }); return false; },
    damageArea() {},
  };
  game.enemies = createEnemyManager(game, { seed: 4 });
  game.combat = createCombat(game);
  const P = game.player;
  // a player that flies in a straight line at its velocity (no flight model in tests)
  const step = (n = 1, before) => {
    for (let i = 0; i < n; i++) {
      game.time.now += DT; game.time.dt = DT;
      if (before) before();
      P.prevPos.copy(P.pos);
      if (P.alive) P.pos.addScaledVector(P.vel, DT);
      game.enemies.update(DT);
      game.combat.update(DT);
    }
  };
  return { game, E: game.enemies, C: game.combat, P, hits, step };
}
const events = (game, name) => game.eventLog.filter(e => e.name === name).map(e => e.payload);

/** Park an enemy in front of the player and freeze it (velocity v, AI still runs but we override). */
function hoverEnemy(E, type, pos, vel = new THREE.Vector3()) {
  const e = E.spawn(type, pos, { vel });
  e.def = { ...e.def, speed: vel.length(), accel: 0, turnAccel: 0 };   // freeze steering for the test
  return e;
}

test('tuning is registered with meta', () => {
  assert.equal(COMBAT_TUNING.ramMinSpeed, 20);
  assert.equal(createCombat(makeTestGame()).ramMinSpeed, COMBAT_TUNING.ramMinSpeed);
  assert.ok(TUNING_META.combat.ramMinSpeed.max > 16);
});

test('fast pass rams and kills a scout with the documented events', () => {
  const { game, E, P, step } = makeSim();
  P.pos.set(0, 150, 0); P.vel.set(0, 0, -40);
  const e = hoverEnemy(E, 'scout', new THREE.Vector3(0, 150, -20));
  step(30);
  assert.equal(e.alive, false);
  const r = events(game, 'ram');
  assert.equal(r.length, 1);
  for (const k of ['enemy', 'pos', 'speed', 'damage', 'killed', 'boosted']) assert.ok(k in r[0], k);
  assert.equal(r[0].enemy, e); assert.equal(r[0].killed, true); assert.equal(r[0].boosted, false); assert.equal(r[0].damage, 1);
  assert.ok(r[0].speed >= 38);
  const k = events(game, 'enemy:killed')[0];
  assert.equal(k.cause, 'ram'); assert.equal(k.byPlayer, true);
  const hs = events(game, 'fx:hitstop');
  assert.equal(hs.length, 1);
  assert.equal(hs[0].duration, COMBAT_TUNING.hitstopKill);
  assert.ok(events(game, 'fx:shake').length >= 1);
  assert.ok(P.hull >= 100 - ENEMY_TYPES.scout.ramHull - 1e-9 && P.hull < 100, 'small hull cost');
  assert.ok(P.vel.length() > 34, 'keeps most of its speed');
});

test('slow contact is a bump: no kill, bigger hull cost, knocked apart', () => {
  const { game, E, P, step } = makeSim();
  P.pos.set(0, 150, 0); P.vel.set(0, 0, -8);
  const e = hoverEnemy(E, 'scout', new THREE.Vector3(0, 150, -4));
  step(20);
  assert.equal(e.alive, true);
  const b = events(game, 'bump');
  assert.equal(b.length, 1);
  for (const k of ['enemy', 'pos', 'speed']) assert.ok(k in b[0], k);
  assert.ok(b[0].speed < COMBAT_TUNING.ramMinSpeed);
  assert.equal(events(game, 'ram').length, 0);
  assert.equal(P.hull, 100 - COMBAT_TUNING.bumpHull);
  assert.ok(P.vel.z > -8, 'player pushed back');
});

test('tail chase: player at cruise speed rams a scout from behind even with low closing speed', () => {
  const { game, E, P, step } = makeSim();
  P.pos.set(0, 150, 0); P.vel.set(0, 0, -38);
  const e = hoverEnemy(E, 'scout', new THREE.Vector3(0, 150, -6), new THREE.Vector3(0, 0, -30));
  step(30);
  assert.equal(e.alive, false);
  const r = events(game, 'ram');
  assert.equal(r.length, 1);
  assert.ok(r[0].speed < COMBAT_TUNING.ramMinSpeed, 'payload speed is the closing speed');
  assert.equal(events(game, 'bump').length, 0);
});

test('one slow contact cannot chain bumps (per-enemy cooldown)', () => {
  const { game, E, P, step } = makeSim();
  P.pos.set(0, 150, 0); P.vel.set(0, 0, -3);
  hoverEnemy(E, 'bomber', new THREE.Vector3(0, 150, -5));
  step(Math.round(0.45 / DT), () => P.vel.set(0, 0, -3));   // keep pushing into it
  assert.equal(events(game, 'bump').length, 1);
});

test('ram threshold: just above ramMinSpeed rams, just below bumps', () => {
  for (const [speed, expect] of [[COMBAT_TUNING.ramMinSpeed + 0.5, 'ram'], [COMBAT_TUNING.ramMinSpeed - 0.5, 'bump']]) {
    const { game, E, P, step } = makeSim();
    P.pos.set(0, 150, 0); P.vel.set(0, 0, -speed);
    hoverEnemy(E, 'swarmlet', new THREE.Vector3(0, 150, -6));
    step(15);
    assert.equal(events(game, expect).length, 1, `${speed} m/s -> ${expect}`);
  }
});

test('boosted ram deals 2 and kills a bomber outright, with a longer hit-stop', () => {
  const { game, E, P, step } = makeSim();
  P.pos.set(0, 150, 0); P.vel.set(0, 0, -60); P.boosting = true;
  const e = hoverEnemy(E, 'bomber', new THREE.Vector3(0, 150, -30));
  step(30);
  assert.equal(e.alive, false);
  const r = events(game, 'ram')[0];
  assert.equal(r.boosted, true); assert.equal(r.damage, 2); assert.equal(r.killed, true);
  assert.equal(events(game, 'fx:hitstop')[0].duration, COMBAT_TUNING.hitstopBoost);
  assert.ok(COMBAT_TUNING.hitstopBoost > COMBAT_TUNING.hitstopKill);
});

test('a non-lethal ram on a 2-hp enemy hits exactly once and deflects the player', () => {
  const { game, E, P, step } = makeSim();
  P.pos.set(0, 150, 0); P.vel.set(0, 0, -40);
  const e = hoverEnemy(E, 'bomber', new THREE.Vector3(0.5, 150, -20));
  step(45);
  assert.equal(e.alive, true);
  assert.equal(e.hp, 1);
  assert.equal(events(game, 'ram').length, 1, 'no second hit on the following frames');
  assert.equal(events(game, 'ram')[0].killed, false);
  assert.equal(events(game, 'fx:hitstop')[0].duration, COMBAT_TUNING.hitstopRam);
  assert.ok(P.vel.z > -40, 'deflected / slowed');
});

test('no tunnelling: 62 m/s boost through a swarmlet coming the other way at dt 1/30', () => {
  const { game, E, P, step } = makeSim();
  P.pos.set(0, 150, 0); P.vel.set(62, 0, 0); P.boosting = true;
  // put the swarmlet so that sampled positions straddle it
  const e = hoverEnemy(E, 'swarmlet', new THREE.Vector3(30.2, 151.4, 0), new THREE.Vector3(-24, 0, 0));
  step(20);
  assert.equal(e.alive, false);
  assert.equal(events(game, 'ram').length, 1);
});

test('shielded carrier core deflects without damage', () => {
  const { game, E, P, step } = makeSim();
  const c = E.spawn('carrier', new THREE.Vector3(0, 200, -40), { vel: new THREE.Vector3() });
  c.def = { ...c.def, speed: 0, accel: 0, turnAccel: 0, launchDelay: 1e9 };
  P.pos.set(0, 200, 0); P.vel.set(0, 0, -40);
  step(40);
  assert.equal(c.alive, true);
  assert.equal(c.hp, ENEMY_TYPES.carrier.hp);
  const b = events(game, 'bump').find(x => x.enemy === c);
  assert.ok(b && b.immune === true);
});

test('enemy reaching a target calls defense.damageTarget and dies by impact', () => {
  const { game, E, hits, step, P } = makeSim();
  P.alive = false; P.state = 'dead';
  const t = game.world.targets.find(x => x.id === 'church');
  const e = E.spawn('kamikaze', new THREE.Vector3(t.pos.x, t.pos.y + 20, t.pos.z + 3), { vel: new THREE.Vector3(0, -30, 0), target: t });
  step(10);
  assert.equal(e.alive, false);
  assert.ok(hits.length >= 1);
  assert.equal(hits[0].t, t);
  assert.equal(hits[0].amount, ENEMY_TYPES.kamikaze.damage);
  assert.equal(hits[0].source, e);
  assert.equal(events(game, 'enemy:killed')[0].cause, 'impact');
  assert.equal(events(game, 'enemy:killed')[0].byPlayer, false);
});

test('enemy-vs-target works without systems (no throw), enemy-vs-terrain is a crash', () => {
  const { game, E, step, P } = makeSim({ defense: false });
  P.alive = false; P.state = 'dead';
  const t = game.world.targets.find(x => x.id === 'church');
  const e = E.spawn('kamikaze', new THREE.Vector3(t.pos.x, t.pos.y + 20, t.pos.z + 3), { vel: new THREE.Vector3(0, -30, 0), target: t });
  step(10);
  assert.equal(e.alive, false);
  // a diving kamikaze into open ground crashes
  const x = 600, z = 600, g = heightAt(x, z);
  const k = E.spawn('kamikaze', new THREE.Vector3(x, g + 10, z), { vel: new THREE.Vector3(0, -45, 0) });
  k.state = 'dive'; k.timer = 5;
  k.aim.set(x, g - 50, z); k.target = null;
  const kills = () => events(game, 'enemy:killed').filter(p => p.enemy === k);
  step(15);
  assert.equal(k.alive, false);
  assert.equal(kills()[0].cause, 'crash');
});

test('player vs building: fast = destroyed, slow = bounce + hull damage', () => {
  {
    const { game, P, step } = makeSim();
    const t = game.world.targets.find(x => x.kind === 'coolingtower');
    P.pos.set(t.pos.x + t.radius + 20, t.pos.y + 40, t.pos.z); P.vel.set(-40, 0, 0);
    step(30);
    assert.equal(P.alive, false);
    assert.deepEqual(P.log.at(-1), ['destroy', 'building']);
  }
  {
    const { game, P, step } = makeSim();
    const t = game.world.targets.find(x => x.kind === 'coolingtower');
    P.pos.set(t.pos.x + t.radius + 3, t.pos.y + 40, t.pos.z); P.vel.set(-10, 0, 0);
    step(15);
    assert.equal(P.alive, true);
    assert.ok(P.hull < 100);
    assert.ok(P.vel.x > 0, 'bounced off');
    assert.ok(P.pos.x > t.pos.x + t.radius, 'outside the wall');
  }
});

test('bomb blast hurts a nearby player', () => {
  const { game, P } = makeSim();
  P.pos.set(100, 50, 100);
  game.events.emit('bomb:explode', { pos: new THREE.Vector3(103, 50, 100), radius: 18 });
  assert.ok(P.hull < 100);
  assert.equal(P.log[0][2], 'blast');
});

test('aim assist curves toward an enemy inside the cone and leads it', () => {
  const { E, C, P } = makeSim();
  P.pos.set(0, 150, 0); P.vel.set(0, 0, -38); P.flight.forward.set(0, 0, -1);
  // 6 degrees off to the right (+X), 40 m ahead
  const a = 6 * Math.PI / 180;
  const e = hoverEnemy(E, 'scout', new THREE.Vector3(Math.sin(a) * 40, 150, -Math.cos(a) * 40));
  const out = C.getAimAssist(new THREE.Vector3());
  assert.equal(C.lock, e);
  assert.ok(out.x > 0.5, `pushes toward +X: ${out.toArray()}`);
  assert.ok(Math.abs(out.dot(new THREE.Vector3(0, 0, -1))) < 1e-6, 'sideways only');
  assert.ok(out.length() <= COMBAT_TUNING.assistMax + 1e-9);
  // leading: an enemy dead ahead moving left should pull toward -X
  e.pos.set(0, 150, -40); e.vel.set(-20, 0, 0);
  C.getAimAssist(out);
  assert.ok(out.x < -0.5);
  // closer = stronger
  e.vel.set(0, 0, 0);
  e.pos.set(Math.sin(a) * 60, 150, -Math.cos(a) * 60);
  const far = C.getAimAssist(new THREE.Vector3()).length();
  e.pos.set(Math.sin(a) * 20, 150, -Math.cos(a) * 20);
  const close = C.getAimAssist(new THREE.Vector3()).length();
  assert.ok(close > far);
});

test('aim assist is zero outside the cone, out of range, or with nothing alive', () => {
  const { E, C, P } = makeSim();
  P.pos.set(0, 150, 0); P.vel.set(0, 0, -38); P.flight.forward.set(0, 0, -1);
  const a = 30 * Math.PI / 180;
  const e = hoverEnemy(E, 'swarmlet', new THREE.Vector3(Math.sin(a) * 40, 150, -Math.cos(a) * 40));
  const out = C.getAimAssist(new THREE.Vector3(1, 1, 1));
  assert.equal(out.length(), 0);
  assert.equal(C.lock, null);
  e.pos.set(0, 150, -(COMBAT_TUNING.assistRange + 20));
  assert.equal(C.getAimAssist(out).length(), 0);
  e.pos.set(0, 150, 40);   // behind
  assert.equal(C.getAimAssist(out).length(), 0);
  E.clear();
  assert.equal(C.getAimAssist(out).length(), 0);
  P.alive = false;
  assert.equal(C.getAimAssist(out).length(), 0);
});
