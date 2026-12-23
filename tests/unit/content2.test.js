// Content round 2 enemies: decoy, tether pair, runner (enemy builder).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame } from './helpers.js';
import { createEnemyManager } from '../../src/enemies/manager.js';
import { createCombat } from '../../src/combat/combat.js';
import { ENEMY_TYPES, SPAWNABLE_TYPES, CONTENT2_TYPES } from '../../src/enemies/types.js';
import { playerRef, decoySpeed, segSegDist } from '../../src/enemies/ai.js';
import { heightAt } from '../../src/world/terrain.js';
import { LAYOUT } from '../../src/world/layout.js';

const DT = 1 / 30;

function makeSim(seed = 3) {
  const game = makeTestGame();
  game.player.alive = false; game.player.state = 'dead';
  const hits = [];
  game.systems.defense = {
    damageTarget(t, amount, pos, source) { hits.push({ t, amount, source }); return false; },
    damageArea(pos, radius, amount, source) { hits.push({ area: true, amount, source }); },
  };
  game.enemies = createEnemyManager(game, { seed });
  game.combat = createCombat(game);
  const P = game.player;
  /** seconds of simulation; the player flies straight at P.vel when alive; before(i) runs first each step */
  const step = (seconds, before) => {
    const n = Math.round(seconds / DT);
    for (let i = 0; i < n; i++) {
      game.time.now += DT; game.time.dt = DT;
      if (before && before(i) === false) return;
      P.prevPos.copy(P.pos);
      if (P.alive) P.pos.addScaledVector(P.vel, DT);
      game.enemies.update(DT); game.combat.update(DT);
    }
  };
  return { game, E: game.enemies, P, hits, step };
}
const events = (game, name) => game.eventLog.filter(e => e.name === name).map(e => e.payload);
const fly = (P, pos, vel) => { P.alive = true; P.state = 'flying'; P.hull = 100; P.pos.copy(pos); P.prevPos.copy(pos); P.vel.copy(vel); };
const agl = e => e.pos.y - Math.max(heightAt(e.pos.x, e.pos.z), -11);

test('content2 types: data, spawnable, models under 6000 triangles with distinct beacons', async () => {
  for (const id of CONTENT2_TYPES) {
    const d = ENEMY_TYPES[id];
    for (const k of ['role', 'hint', 'label', 'threat', 'size', 'radius', 'visual', 'score', 'contactAsp', 'brain']) assert.ok(d[k] !== undefined, `${id}.${k}`);
    assert.ok(SPAWNABLE_TYPES.includes(id));
  }
  const M = await import('../../src/enemies/models.js');
  for (const id of CONTENT2_TYPES) {
    assert.ok(M.MODEL_TYPES.includes(id));
    let tris = 0;
    M.createEnemyMesh(id).traverse(o => { if (o.isMesh) tris += o.geometry.attributes.position.count / 3; });
    assert.ok(tris > 500 && tris < 6000, `${id} ${tris} triangles`);
    assert.ok(M.createWreckMesh(id).isMesh);
  }
  // the decoy wears the bomber's colour and wingtip pair but a different rhythm; the runner's beacon is under it
  assert.equal(M.BEACONS.decoy.a, M.BEACONS.bomber.a);
  assert.equal(M.BEACONS.decoy.pair, M.BEACONS.bomber.pair);
  assert.notEqual(M.BEACONS.decoy.pattern, M.BEACONS.bomber.pattern);
  assert.equal(M.BEACONS.runner.under, true);
  const colours = new Set(Object.entries(M.BEACONS).filter(([k]) => k !== 'decoy' && k !== 'carrierPod').map(([, b]) => b.a));
  assert.ok(!colours.has(M.BEACONS.tether.a) || M.BEACONS.tether.pattern === 'alt');
  const link = M.createTetherLink();
  assert.ok(link.isMesh && typeof link.userData.tick === 'function');
  // decoy slower than a bomber at every skill
  const E = makeSim().E;
  const d0 = E.spawn('decoy', new THREE.Vector3(800, 150, 0), { skill: 0 }), d1 = E.spawn('decoy', new THREE.Vector3(820, 150, 0), { skill: 1 });
  assert.ok(decoySpeed(d0) < decoySpeed(d1) && decoySpeed(d1) < ENEMY_TYPES.bomber.speed);
});

test('decoy: bomber-like run with a decoy-flagged telegraph, dry passes, no site damage, leaves quietly', () => {
  const { game, E, hits, step } = makeSim();
  const d = E.spawn('decoy', new THREE.Vector3(-260 + 500, heightAt(240, 120) + 115, 120), { site: 'village' });
  step(150);
  const tel = events(game, 'enemy:telegraph').filter(p => p.type === 'bombrun');
  assert.ok(tel.length >= 1 && tel.every(p => p.decoy === true && p.enemy === d));
  assert.ok(events(game, 'decoy:pass').length >= 1);
  assert.equal(hits.length, 0, 'a decoy never damages a site');
  assert.equal(events(game, 'bomb:drop').length, 0);
  step(220);
  assert.equal(d.alive, false, 'gone after run.life');
  assert.equal(events(game, 'enemy:escaped').length, 0, 'no escape event (no mission penalty)');
  assert.equal(events(game, 'enemy:killed').length, 0, 'despawned silently');
});

test('decoy: any contact bursts it into chaff, no hull cost, no slow-down', () => {
  const { game, E, P, step } = makeSim();
  fly(P, new THREE.Vector3(0, 150, 0), new THREE.Vector3(0, 0, -15));   // even a slow touch
  E.spawn('decoy', new THREE.Vector3(0, 150, -12), { vel: new THREE.Vector3(0, 0, 0.1) });
  step(1.5);
  const c = events(game, 'decoy:chaff');
  assert.equal(c.length, 1);
  assert.ok(c[0].static > 0 && c[0].time > 0);
  assert.equal(P.hull, 100);
  assert.ok(P.vel.z < -14.9, 'kept his speed');
  const k = events(game, 'enemy:killed');
  assert.equal(k.length, 1); assert.equal(k[0].byPlayer, true); assert.equal(k[0].enemy.def.decoy, true);
  assert.equal(events(game, 'ram')[0].chaff, true);
});

test('tether: one spawn makes a linked pair; a ram on a linked drone bounces for shieldHull', () => {
  const { game, E, P, step } = makeSim();
  const a = E.spawn('tether', new THREE.Vector3(600, heightAt(600, 0) + 50, 0), { skill: 0.5 });
  const b = a.partner;
  assert.ok(b && b.partner === a && a.tetherLead && !b.tetherLead);
  assert.equal(E.list.length, 2);
  assert.ok(a.linked && b.linked && E.isShielded(a) && E.isShielded(b));
  assert.ok(Math.abs(a.pos.distanceTo(b.pos) - ENEMY_TYPES.tether.link.span) < 1);
  assert.equal(events(game, 'tether:link').length, 1);
  // ram the wing head-on at 45 m/s
  step(0.1);
  const to = new THREE.Vector3().subVectors(b.pos, a.pos).normalize();
  fly(P, b.pos.clone().addScaledVector(b.vel, 0.6).addScaledVector(b.vel.clone().normalize(), 25), b.vel.clone().normalize().multiplyScalar(-45));
  step(1.2);
  assert.ok(a.alive && b.alive, 'shielded: no kill');
  const imm = events(game, 'enemy:immune');
  assert.ok(imm.length >= 1 && imm[0].reason === 'link');
  assert.ok(events(game, 'bump').some(p => p.immune && p.shield === 'link'));
  assert.equal(P.hull, 100 - ENEMY_TYPES.tether.link.shieldHull);
  assert.ok(to);
});

test('tether: the pair stretches the link (telegraphed), it drops, warns, and comes back', () => {
  const { game, E, step } = makeSim(5);
  const a = E.spawn('tether', new THREE.Vector3(900, heightAt(900, 300) + 50, 300), { skill: 0 });
  step(30);
  const tel = events(game, 'enemy:telegraph');
  const st = tel.find(p => p.type === 'tether-stretch');
  assert.ok(st && st.time > 0.3, 'stretch telegraph');
  const br = events(game, 'tether:break');
  assert.ok(br.length >= 1 && br[0].cause === 'stretch');
  assert.ok(Math.abs(br[0].time - ENEMY_TYPES.tether.link.down[0]) < 1e-6, 'skill 0 link-down time');
  assert.ok(tel.some(p => p.type === 'tether-relink'));
  assert.ok(events(game, 'tether:link').length >= 2, 'relinked');
  assert.ok(a.alive);
});

test('tether: flying through the link cuts it (reel, longer down), then a ram kills and the other goes frantic', () => {
  const { game, E, P, step } = makeSim(7);
  const a = E.spawn('tether', new THREE.Vector3(600, heightAt(600, 0) + 50, 0), { skill: 0.5 });
  const b = a.partner;
  step(0.2);
  // through the middle of the beam, crossing it vertically from above
  const mid = a.pos.clone().add(b.pos).multiplyScalar(0.5);
  fly(P, mid.clone().add(new THREE.Vector3(0, 12, 0)), new THREE.Vector3(0, -40, 0).addScaledVector(a.vel, 1));
  step(0.6);
  const br = events(game, 'tether:break');
  assert.equal(br.length, 1); assert.equal(br[0].cause, 'cut');
  const L = ENEMY_TYPES.tether.link;
  assert.ok(Math.abs(br[0].time - (L.down[0] + L.down[1]) / 2 * L.cutDownMul) < 1e-6);
  assert.ok(!a.linked && !b.linked && !E.isShielded(a));
  step(0.2);
  assert.equal(a.state, 'reel'); assert.equal(b.state, 'reel');
  assert.ok(a.vel.length() < ENEMY_TYPES.tether.speed);
  // ram the lead while it is open
  fly(P, a.pos.clone().add(new THREE.Vector3(0, 0, 30)), new THREE.Vector3(0, 0, -45));
  P.pos.addScaledVector(a.vel, 0.6);
  step(1.5);
  assert.equal(a.alive, false);
  const fr = events(game, 'tether:frantic');
  assert.equal(fr.length, 1); assert.equal(fr[0].enemy, b);
  assert.ok(b.frantic && b.partner === null);
  P.alive = false; P.state = 'dead';
  step(3);
  assert.ok(b.vel.length() > ENEMY_TYPES.tether.speed + 6, `frantic speed ${b.vel.length().toFixed(1)}`);
});

test('segSegDist: crossing and parallel segments', () => {
  const v = (x, y, z) => new THREE.Vector3(x, y, z);
  const r = segSegDist(v(0, 5, 0), v(0, -5, 0), v(-8, 0, 1), v(8, 0, 1));
  assert.ok(Math.abs(r.d - 1) < 1e-9 && Math.abs(r.t - 0.5) < 1e-9);
  assert.ok(Math.abs(segSegDist(v(0, 0, 0), v(10, 0, 0), v(0, 3, 0), v(10, 3, 0)).d - 3) < 1e-9);
});

test('runner: low and fast to its target, slow sections telegraphed then honoured, moderate damage', () => {
  const { game, E, hits, step } = makeSim(2);
  const ang = 2 * 1.7;
  const x = Math.sin(ang) * 1100, z = Math.cos(ang) * 1100;
  const r = E.spawn('runner', new THREE.Vector3(x, heightAt(x, z) + 9, z), { skill: 0.5 });
  const fast = playerRef().cruise + ENEMY_TYPES.runner.straightOver;
  let low = 0, n = 0, top = 0, slowSeen = false;
  const slows = [];
  game.events.on('enemy:telegraph', p => { if (p.type === 'runner-slow') slows.push({ at: game.time.now, time: p.time }); });
  step(60, () => {
    if (!r.alive) return false;
    if (r.state === 'attack' || r.age < 3) return;
    n++; const h = agl(r); if (h > 4 && h < 15) low++;
    top = Math.max(top, r.vel.length());
    if (r.state === 'slow') slowSeen = true;
  });
  assert.ok(low / n > 0.85, `low ${(low / n).toFixed(2)}`);
  assert.ok(top > fast - 1.5 && top < fast + 1, `top ${top.toFixed(1)}`);
  assert.ok(slows.length >= 1 && slowSeen, 'at least one slow section');
  assert.equal(r.alive, false);
  const h = hits.filter(q => q.source === r);
  assert.equal(h.length, 1); assert.equal(h[0].amount, ENEMY_TYPES.runner.damage);
});

test('runner: along a route it slows at the bridge (reason bridge, telegraphed ahead)', () => {
  const { game, E, step } = makeSim(1);
  const route = [[100, -700], [40, -300], [20, -50], [0, 200], [-200, 150]].map(([x, z]) => new THREE.Vector3(x, 0, z));
  const r = E.spawn('runner', new THREE.Vector3(100, heightAt(100, -700) + 9, -700), { route, skill: 0.5 });
  let minNear = Infinity;
  const B = LAYOUT.bridge;
  step(40, () => {
    if (!r.alive) return false;
    const d = Math.hypot(r.pos.x - B.x, r.pos.z - B.z);
    if (d < 25) minNear = Math.min(minNear, r.vel.length());
  });
  assert.ok(events(game, 'enemy:telegraph').some(p => p.type === 'runner-slow' && p.reason === 'bridge' && p.time > 1));
  assert.ok(minNear < ENEMY_TYPES.runner.bridgeSpeed + 3, `speed at the bridge ${minNear.toFixed(1)}`);
});

test('runner: a steep dive from above makes a skilled runner duck sideways', () => {
  let ducked = 0;
  for (let s = 1; s <= 4; s++) {
    const { game, E, P, step } = makeSim(s);
    const r = E.spawn('runner', new THREE.Vector3(700, heightAt(700, 0) + 9, 0), { skill: 1 });
    step(2);
    // 50 m above it and a bit ahead, diving at it at 45 m/s
    const tgt = r.pos.clone().addScaledVector(r.vel, 1.1);
    const from = tgt.clone().add(new THREE.Vector3(0, 45, 0)).addScaledVector(r.vel.clone().normalize(), 12);
    fly(P, from, tgt.clone().sub(from).setLength(45));
    step(1.2);
    if (events(game, 'enemy:evade').some(p => p.kind === 'duck' && p.enemy === r)) ducked++;
  }
  assert.ok(ducked >= 2, `ducked ${ducked}/4`);
});
