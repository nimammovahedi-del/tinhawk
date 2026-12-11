import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame } from './helpers.js';
import { createEnemyManager } from '../../src/enemies/manager.js';
import { createCombat, COMBAT_TUNING } from '../../src/combat/combat.js';
import { playerRef } from '../../src/enemies/ai.js';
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
  // bump hull scales with the closing speed (8 m/s here), capped at bumpHull
  const want = Math.min(COMBAT_TUNING.bumpHull, COMBAT_TUNING.bumpBase + COMBAT_TUNING.bumpPer20 * b[0].speed / 20);
  assert.ok(Math.abs(P.hull - (100 - want)) < 1e-6, `hull ${P.hull} want ${100 - want}`);
  assert.ok(want < COMBAT_TUNING.bumpHull, 'a slow fumble costs less than a full bump');
  assert.ok(P.vel.z > -8, 'player pushed back');
});

test('tail chase: closing >= ramMinClosing rams a scout from behind; a slower nudge is a small bump, no kill', () => {
  {
    const { game, E, P, step } = makeSim();
    P.pos.set(0, 150, 0); P.vel.set(0, 0, -38);
    const e = hoverEnemy(E, 'scout', new THREE.Vector3(0, 150, -6), new THREE.Vector3(0, 0, -24));   // closing 14
    step(30);
    assert.equal(e.alive, false);
    const r = events(game, 'ram');
    assert.equal(r.length, 1);
    assert.ok(r[0].speed < COMBAT_TUNING.ramMinSpeed && r[0].speed >= COMBAT_TUNING.ramMinClosing, 'payload speed is the closing speed');
    assert.equal(events(game, 'bump').length, 0);
  }
  {
    const { game, E, P, step } = makeSim();
    P.pos.set(0, 150, 0); P.vel.set(0, 0, -38);
    // below the type's minimum closing (scout ramMinClosing 4, others COMBAT_TUNING.ramMinClosing)
    const e = hoverEnemy(E, 'scout', new THREE.Vector3(0, 150, -6), new THREE.Vector3(0, 0, -35));   // closing 3
    step(30);
    assert.equal(e.alive, true, 'a nudge never kills');
    assert.equal(events(game, 'ram').length, 0);
    assert.equal(events(game, 'bump').length, 1);
    const dmg = P.log.find(l => l[0] === 'damage');
    assert.ok(Math.abs(dmg[1] - Math.min(COMBAT_TUNING.nudgeHull, COMBAT_TUNING.bumpBase + COMBAT_TUNING.bumpPer20 * 3 / 20)) < 0.3, `nudge hull ${dmg[1]}`);
  }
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

// ============================================================================================
// Campaign update: armour, hunters, grounded player
// ============================================================================================

test('heavy: a ram below armorSpeed (player speed) deflects with ram:deflect; a fast boosted ram kills', () => {
  {
    const { game, E, P, step } = makeSim();
    P.pos.set(0, 150, 0); P.vel.set(0, 0, -35);
    const e = hoverEnemy(E, 'heavy', new THREE.Vector3(0, 150, -20));
    step(20);
    assert.equal(e.alive, true);
    assert.equal(e.hp, ENEMY_TYPES.heavy.hp, 'no damage');
    const d = events(game, 'ram:deflect');
    assert.equal(d.length, 1);
    assert.equal(d[0].enemy, e);
    assert.ok(Math.abs(d[0].speed - 35) < 1.5, `measured player speed ${d[0].speed}`);
    assert.equal(d[0].need, ENEMY_TYPES.heavy.armorSpeed);
    assert.equal(events(game, 'ram').length, 0);
    assert.ok(P.log.some(l => l[0] === 'damage' && l[2] === 'armor'));
    assert.ok(P.vel.z > -10, 'bounced');
  }
  {
    // head-on at cruise: the heavy's own speed does not help the player
    const { game, E, P, step } = makeSim();
    P.pos.set(0, 150, 0); P.vel.set(0, 0, -38);
    hoverEnemy(E, 'heavy', new THREE.Vector3(0, 150, -40), new THREE.Vector3(0, 0, 16));
    step(20);
    assert.equal(events(game, 'ram:deflect').length, 1, 'closing 54 m/s, own speed 38: still deflected');
  }
  {
    // hp 3: a boosted ram does 2, so it takes two good passes
    const { game, E, P, step } = makeSim();
    P.pos.set(0, 150, 0); P.vel.set(0, 0, -50); P.boosting = true;
    const e = hoverEnemy(E, 'heavy', new THREE.Vector3(0, 150, -25));
    step(20);
    assert.equal(ENEMY_TYPES.heavy.hp, 3);
    assert.equal(e.alive, true);
    assert.equal(e.hp, 1);
    assert.equal(events(game, 'ram:deflect').length, 0);
    assert.equal(events(game, 'ram')[0].killed, false);
    const dmg = events(game, 'enemy:damaged');
    assert.equal(dmg.length, 1);
    assert.equal(dmg[0].hp, 1); assert.equal(dmg[0].enemy, e);
    P.pos.set(0, 150, e.pos.z + 25); P.vel.set(0, 0, -50); e.noHitUntil = 0;
    step(20);
    assert.equal(e.alive, false, 'second pass kills');
  }
});

test('heavy armour: a glancing hit inside the 50 degree cone counts the total speed, outside only the normal part', () => {
  // 44 m/s at 30 degrees off the contact line: inside the cone, total speed 44 >= 42 = a ram
  {
    const { game, E, P, step } = makeSim();
    const a = 30 * Math.PI / 180;
    P.pos.set(-Math.sin(a) * 20, 150, 20 * Math.cos(a)); P.vel.set(Math.sin(a) * 44, 0, -Math.cos(a) * 44); P.boosting = true;
    const e = hoverEnemy(E, 'heavy', new THREE.Vector3(0, 150, 0));
    step(20);
    assert.equal(events(game, 'ram:deflect').length, 0, 'inside the cone');
    assert.ok(e.hp < 3);
  }
  // 44 m/s skimming past at 70 degrees: outside the cone, only ~15 m/s along the normal = deflect
  {
    const { game, E, P, step } = makeSim();
    const R = 0.9 + COMBAT_TUNING.hitBonus + ENEMY_TYPES.heavy.radius;
    P.pos.set(-30, 150, R * 0.88); P.vel.set(44, 0, 0);       // contact ~62 degrees off his flight line
    hoverEnemy(E, 'heavy', new THREE.Vector3(0, 150, 0));
    step(20);
    const d = events(game, 'ram:deflect');
    assert.equal(d.length, 1, 'outside the cone');
    assert.ok(d[0].speed < 42 && d[0].speed > 0, `normal speed ${d[0].speed}`);
  }
});

test('heavy armour: rear and top are weak spots (weakSpot x armorSpeed), and repeat deflects cost hull once per second', () => {
  // from behind at 34 m/s: 34 >= 42 x 0.75 = a ram
  {
    const { game, E, P, step } = makeSim();
    P.pos.set(0, 150, -20); P.vel.set(0, 0, 34);
    const e = hoverEnemy(E, 'heavy', new THREE.Vector3(0, 150, 0));    // yaw 0: nose to +Z
    step(20);
    assert.equal(events(game, 'ram:deflect').length, 0, 'rear hit at 34');
    assert.ok(e.hp < 3);
  }
  // from above at 34
  {
    const { game, E, P, step } = makeSim();
    P.pos.set(0, 170, 0); P.vel.set(0, -34, 0);
    const e = hoverEnemy(E, 'heavy', new THREE.Vector3(0, 150, 0));
    step(20);
    assert.equal(events(game, 'ram:deflect').length, 0, 'top hit at 34');
    assert.ok(e.hp < 3);
  }
  // nose at 34: deflected, payload says it was not a weak spot
  {
    const { game, E, P, step } = makeSim();
    P.pos.set(0, 150, 20); P.vel.set(0, 0, -34);
    const e = hoverEnemy(E, 'heavy', new THREE.Vector3(0, 150, 0));
    step(15);
    const d = events(game, 'ram:deflect');
    assert.equal(d.length, 1); assert.equal(d[0].weak, false); assert.equal(d[0].need, 42);
    assert.equal(P.log.filter(l => l[0] === 'damage' && l[2] === 'armor')[0][1], ENEMY_TYPES.heavy.deflectHull);
    assert.equal(ENEMY_TYPES.heavy.deflectHull, 8);
    // straight back in within the second: bounced again, no extra hull or event
    P.pos.set(0, 150, e.pos.z + 6); P.vel.set(0, 0, -34); e.noHitUntil = 0;
    step(10);
    assert.equal(events(game, 'ram:deflect').length, 1);
    assert.equal(P.log.filter(l => l[0] === 'damage' && l[2] === 'armor').length, 1);
  }
});

test('a (nearly) parked player is no rammer: a fast scout into him is a bump, 1 damage each way', () => {
  const { game, E, P, step } = makeSim();
  P.pos.set(0, 150, 0); P.vel.set(0, 0, 0);
  const e = hoverEnemy(E, 'scout', new THREE.Vector3(0, 150, -20), new THREE.Vector3(0, 0, 30));
  step(20);
  assert.equal(events(game, 'ram').length, 0);
  assert.equal(events(game, 'bump').length, 1);
  assert.ok(P.log.some(l => l[0] === 'damage' && l[2] === 'bump'));
  const k = events(game, 'enemy:killed')[0] || events(game, 'enemy:damaged')[0];
  assert.ok(k && k.enemy === e, 'the scout took a hit');
});

/** A hunter parked with a heading, its steering frozen. */
function parkHunter(E, pos, vel) {
  const e = hoverEnemy(E, 'hunter', pos, vel);
  const s = vel.length() || 1, R = playerRef();
  // speeds are relative to the player: pin pursuit and run speed to its current speed
  e.def = { ...e.def, attackSpeed: s, attackAccel: 0, attackTurnFrac: 0, pursueOver: s - R.cruise, farOver: 0, attackUnderBoost: R.boost - s, attackTime: 99 };
  return e;
}

test('hunter rule: a fast player hitting its flank or rear kills it', () => {
  // crossing in front (meets the player's path), and flying away just ahead of him
  for (const [hp, hv] of [[new THREE.Vector3(-14.3, 150, -30), new THREE.Vector3(20, 0, 0)], [new THREE.Vector3(0, 150, -4.5), new THREE.Vector3(0, 0, -28)]]) {
    const { game, E, P, step } = makeSim();
    P.pos.set(0, 150, 0); P.vel.set(0, 0, -42);
    const e = parkHunter(E, hp, hv);
    step(40);
    assert.equal(e.alive, false, `hunter vel ${hv.toArray()}`);
    assert.equal(events(game, 'hunter:hit').length, 0);
    assert.equal(events(game, 'enemy:killed')[0].cause, 'ram');
  }
});

test('hunter rule: nose-on into a slow or fleeing player hurts badly (cause hunter) and it breaks off', () => {
  const { game, E, P, step } = makeSim();
  P.pos.set(0, 150, 0); P.vel.set(0, 0, -8);                 // slow, flying away from it
  const e = parkHunter(E, new THREE.Vector3(0, 150, 20), new THREE.Vector3(0, 0, -50));
  e.state = 'attack'; e.lockedOn = true;
  step(20);
  assert.equal(e.alive, true);
  const hit = events(game, 'hunter:hit');
  assert.equal(hit.length, 1);
  assert.ok(hit[0].damage > 30);
  const dmg = P.log.find(l => l[0] === 'damage');
  assert.equal(dmg[2], 'hunter');
  assert.ok(dmg[1] > 30);
  assert.equal(events(game, 'enemy:lockoff').length, 1, 'breaks off');
  assert.equal(events(game, 'ram').length, 0);
});

test('hunter rule: nose to nose is a trade (it dies, the player takes about half its hit), cruise or boost', () => {
  for (const [spd, boost] of [[42, false], [58, true]]) {
    const { game, E, P, step } = makeSim();
    P.pos.set(0, 150, 0); P.vel.set(0, 0, -spd); P.boosting = boost;
    const e = parkHunter(E, new THREE.Vector3(0, 150, -40), new THREE.Vector3(0, 0, 50));
    e.state = 'attack'; e.lockedOn = true; e.lockAt = game.time.now - 5;     // an armed, announced run
    step(20);
    assert.equal(e.alive, false, `${spd}: the hunter dies`);
    const hit = events(game, 'hunter:hit');
    assert.equal(hit.length, 1); assert.equal(hit[0].trade, true);
    const dmg = P.log.find(l => l[0] === 'damage' && l[2] === 'hunter');
    assert.ok(dmg, 'player hurt too');
    const full = ENEMY_TYPES.hunter.hitDamage;
    assert.ok(dmg[1] > full * 0.4 && dmg[1] < full * 0.6, `trade damage ${dmg[1]} (hit ${full})`);
    assert.equal(events(game, 'enemy:killed')[0].cause, 'ram');
  }
});

test('a player on the ground (ready / landed) is not rammable, not hit, not blasted', () => {
  for (const state of ['ready', 'landed']) {
    const { game, E, P, step } = makeSim();
    P.state = state; P.pos.set(0, 150, 0); P.vel.set(0, 0, -40);
    parkHunter(E, new THREE.Vector3(0, 150, 20), new THREE.Vector3(0, 0, -50));
    hoverEnemy(E, 'scout', new THREE.Vector3(0, 150, -20));
    step(20);
    assert.equal(events(game, 'ram').length + events(game, 'bump').length + events(game, 'hunter:hit').length, 0, state);
    game.events.emit('bomb:explode', { pos: P.pos.clone(), radius: 18 });
    assert.equal(P.hull, 100, state);
  }
});

test('a hunter that crashes into the ground while locked on emits enemy:lockoff', () => {
  const { game, E, P } = makeSim();
  P.alive = false; P.state = 'dead';
  const x = 600, z = 600, g = heightAt(x, z);
  const h = E.spawn('hunter', new THREE.Vector3(x, g + 3, z), { vel: new THREE.Vector3(0, -30, 0) });
  h.lockedOn = true;
  E.kill(h, 'crash');
  assert.equal(events(game, 'enemy:lockoff').length, 1);
});

test('enemies impact targets of any site, including enabled extra sites added after start', () => {
  const { game, E, hits, step, P } = makeSim();
  P.alive = false; P.state = 'dead';
  step(1);                                           // site cache built
  const span = { id: 'span-x', site: 'bridge', kind: 'bridge', pos: new THREE.Vector3(500, heightAt(500, 500), 500), radius: 8, height: 6, hp: 50, maxHp: 50, alive: true, weight: 1 };
  game.world.targets.push(span);
  const e = E.spawn('kamikaze', new THREE.Vector3(500, span.pos.y + span.height + 3, 503), { vel: new THREE.Vector3(0, -30, 0), target: span });
  step(10);
  assert.equal(e.alive, false);
  assert.equal(hits[0].t, span);
});

test('flying under Brindle Bridge along the river is no building crash (bridge targets skip the player test)', async () => {
  const { createExtraTargets } = await import('../../src/world/targets.js');
  const { LAYOUT } = await import('../../src/world/layout.js');
  const { game, P, step } = makeSim();
  const spans = createExtraTargets().filter(t => t.site === 'bridge');
  game.world.targets.push(...spans);
  const B = LAYOUT.bridge, c = spans.find(t => t.dims.span === 0);
  const rx = -B.axis[1], rz = B.axis[0];                  // along the river, across the bridge axis
  const y = c.pos.y + 2;                                   // under the deck, inside the old cylinder
  P.pos.set(c.pos.x - rx * 60, y, c.pos.z - rz * 60); P.prevPos.copy(P.pos); P.vel.set(rx * 40, 0, rz * 40);
  step(180);
  assert.ok(Math.hypot(P.pos.x - c.pos.x, P.pos.z - c.pos.z) > 40, 'flew through');
  assert.equal(P.alive, true);
  assert.equal(P.log.filter(l => l[0] === 'damage' || l[0] === 'destroy').length, 0, JSON.stringify(P.log));
  assert.equal(game.combat.stats?.buildingHits ?? 0, 0);
});

test('hunter: no hit without a warning: contact outside an armed run is a 12-hull bump, no hunter death, 1.5 s cooldown', () => {
  for (const setup of ['pursue', 'fresh-lock']) {
    const { game, E, P, step } = makeSim();
    P.pos.set(0, 150, 0); P.vel.set(0, 0, -8);
    const e = parkHunter(E, new THREE.Vector3(0, 150, 20), new THREE.Vector3(0, 0, -50));
    if (setup === 'fresh-lock') { e.state = 'attack'; e.lockedOn = true; e.lockAt = game.time.now; }   // locked this instant
    else e.state = 'pursue';
    step(20);
    assert.equal(e.alive, true, setup);
    assert.equal(events(game, 'hunter:hit').length, 0, setup);
    const b = events(game, 'bump');
    assert.equal(b.length, 1, setup);
    assert.equal(P.log.filter(l => l[0] === 'damage')[0][1], COMBAT_TUNING.hunterBump);
    assert.ok(e.noHitUntil - game.time.now > 1.2, 'contact cooldown');
  }
});

test('hunter: an armed run hitting the player from the side is a hit, never a trade', () => {
  const { game, E, P, step } = makeSim();
  P.pos.set(0, 150, 0); P.vel.set(0, 0, -40);                          // he flies north, fast
  const e = parkHunter(E, new THREE.Vector3(-20, 150, -16), new THREE.Vector3(50, 0, 0));   // it comes in from his left
  e.state = 'attack'; e.lockedOn = true; e.lockAt = game.time.now - 3;
  step(20);
  const hit = events(game, 'hunter:hit');
  assert.equal(hit.length, 1);
  assert.equal(hit[0].trade, false);
  assert.equal(e.alive, true);
});

test('heavy: a rear ram that damages it is one contact per pass (no deflect on the same pass), player pushed clear', () => {
  const { game, E, P, step } = makeSim();
  P.pos.set(0, 150, -20); P.vel.set(0, 0, 40); P.boosting = false;
  const e = hoverEnemy(E, 'heavy', new THREE.Vector3(0, 150, 0));        // yaw 0: nose +Z, he comes from behind
  step(30);
  assert.equal(e.hp, ENEMY_TYPES.heavy.hp - 1);
  assert.equal(events(game, 'ram').length, 1);
  assert.equal(events(game, 'ram:deflect').length, 0, 'no deflect in the same pass');
  assert.equal(P.log.filter(l => l[0] === 'damage' && l[2] === 'armor').length, 0);
});

test('combat.armorCheck is the ram rule: need / have / weak / ok match what a ram then does', () => {
  const { game, E, P, step } = makeSim();
  assert.equal(typeof game.combat.armorCheck, 'function');
  const e = hoverEnemy(E, 'heavy', new THREE.Vector3(0, 150, 0));
  // nose, 35 m/s: not enough
  P.pos.set(0, 150, 30); P.vel.set(0, 0, -35);
  let a = { ...game.combat.armorCheck(e, P) };
  assert.equal(a.weak, false); assert.equal(a.need, 42); assert.ok(Math.abs(a.have - 35) < 1e-6); assert.equal(a.ok, false);
  // from behind, 30 m/s: weak spot, 42 x 0.65 = 27.3, ok
  P.pos.set(0, 150, -30); P.vel.set(0, 0, 30);
  a = { ...game.combat.armorCheck(e, P) };
  assert.equal(a.weak, true); assert.ok(Math.abs(a.need - 42 * ENEMY_TYPES.heavy.weakSpot) < 1e-6); assert.equal(a.ok, true);
  step(40);
  assert.equal(events(game, 'ram:deflect').length, 0);
  assert.equal(e.hp, ENEMY_TYPES.heavy.hp - 1, 'the ram did what armorCheck said');
  // unarmoured type: always ok
  const s = hoverEnemy(E, 'scout', new THREE.Vector3(500, 150, 0));
  assert.equal(game.combat.armorCheck(s, P).ok, true);
});

test('carrier: ramming the shielded core costs no hull, bounces, and emits enemy:immune', () => {
  const { game, E, P, step } = makeSim();
  const c = E.spawn('carrier', new THREE.Vector3(0, 150, -30));
  c.def = { ...c.def, speed: 0.01, accel: 0, turnAccel: 0 };
  c.vel.set(0, 0, 0);
  P.pos.set(0, 150, 0); P.vel.set(0, 0, -40);
  step(40);
  assert.ok(events(game, 'enemy:immune').length >= 1);
  assert.equal(P.log.filter(l => l[0] === 'damage').length, 0, JSON.stringify(P.log));
  assert.ok(P.vel.z > -40, 'bounced');
});

test('hunter: a fast head-on ram outside an armed run kills it under the normal rules', () => {
  const { game, E, P, step } = makeSim();
  P.pos.set(0, 150, 0); P.vel.set(0, 0, -38);
  const e = parkHunter(E, new THREE.Vector3(0, 150, -20), new THREE.Vector3(0, 0, 30));
  e.state = 'pursue';
  step(20);
  assert.equal(e.alive, false);
  assert.equal(events(game, 'hunter:hit').length, 0);
  assert.equal(events(game, 'ram').filter(r => r.killed).length, 1);
});

test('heavy: first deflect costs deflectHull, repeats within 5 s cost 2, the second emits heavy:hint', () => {
  const { game, E, P, step } = makeSim();
  const e = hoverEnemy(E, 'heavy', new THREE.Vector3(0, 150, 0));
  const hulls = [];
  for (let i = 0; i < 3; i++) {
    P.pos.set(0, 150, 20); P.vel.set(0, 0, -34);                   // nose on, below armour speed
    const h0 = P.hull;
    step(110);                                                        // frames (~1.2 s)
    hulls.push(+(h0 - P.hull).toFixed(2));
  }
  assert.equal(events(game, 'ram:deflect').length, 3, JSON.stringify(hulls));
  assert.deepEqual(hulls, [ENEMY_TYPES.heavy.deflectHull, COMBAT_TUNING.deflectRepeatHull, COMBAT_TUNING.deflectRepeatHull]);
  assert.equal(events(game, 'heavy:hint').length, 1);
});
