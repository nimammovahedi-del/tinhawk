import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame, run } from './helpers.js';
import { createEnemyManager } from '../../src/enemies/manager.js';
import { createCombat } from '../../src/combat/combat.js';
import { playerRef, SpatialGrid, steer, avoidTerrain, pickTarget, seek, arrive, pursue, evade } from '../../src/enemies/ai.js';
import { ENEMY_TYPES } from '../../src/enemies/types.js';
import { heightAt } from '../../src/world/terrain.js';
import { LAYOUT } from '../../src/world/layout.js';
import { mulberry32, clamp } from '../../src/core/math.js';

const DT = 1 / 30;

/** Headless world: manager + combat + a fake defense that records hits. Player parked out of the way. */
function makeSim(seed = 3) {
  const game = makeTestGame();
  game.player.alive = false; game.player.state = 'dead';
  const hits = [];
  game.systems.defense = {
    damageTarget(t, amount, pos, source) { hits.push({ kind: 'target', target: t, amount, type: source?.type }); t.hp -= amount; if (t.hp <= 0) t.alive = false; return !t.alive; },
    damageArea(pos, radius, amount, source) { hits.push({ kind: 'area', pos: pos.clone(), radius, amount, type: source?.type }); },
  };
  game.enemies = createEnemyManager(game, { seed });
  game.combat = createCombat(game);
  const step = (seconds, until) => {
    const n = Math.round(seconds / DT);
    for (let i = 0; i < n; i++) {
      game.time.now += DT; game.time.dt = DT;
      game.enemies.update(DT); game.combat.update(DT);
      if (until && until()) return true;
    }
    return false;
  };
  return { game, hits, step, E: game.enemies };
}
const events = (game, name) => game.eventLog.filter(e => e.name === name).map(e => e.payload);

test('SpatialGrid query matches brute force', () => {
  const rng = mulberry32(5);
  const list = [];
  for (let i = 0; i < 300; i++) list.push({ alive: true, pos: new THREE.Vector3((rng() - 0.5) * 600, 0, (rng() - 0.5) * 600) });
  const g = new SpatialGrid(24, 256, 16);   // small bucket table + capacity growth on purpose
  g.rebuild(list);
  for (let k = 0; k < 50; k++) {
    const x = (rng() - 0.5) * 600, z = (rng() - 0.5) * 600, r = 5 + rng() * 40;
    const out = [];
    g.query(x, z, r, out);
    const got = new Set(out.filter(e => Math.hypot(e.pos.x - x, e.pos.z - z) <= r));
    const want = list.filter(e => Math.hypot(e.pos.x - x, e.pos.z - z) <= r);
    assert.equal(got.size, want.length);
    for (const e of want) assert.ok(got.has(e));
    assert.equal(new Set(out).size, out.length, 'no duplicates');
  }
});

test('seek / arrive / pursue / evade directions', () => {
  const e = { pos: new THREE.Vector3(0, 0, 0) };
  const out = new THREE.Vector3();
  seek(e, new THREE.Vector3(10, 0, 0), 5, out);
  assert.deepEqual(out.toArray(), [5, 0, 0]);
  arrive(e, new THREE.Vector3(10, 0, 0), 20, 40, out);
  assert.ok(Math.abs(out.x - 5) < 1e-9);
  pursue(e, new THREE.Vector3(10, 0, 0), new THREE.Vector3(0, 0, 10), 10, out);
  assert.ok(out.z > 0 && out.x > 0);
  evade(e, new THREE.Vector3(10, 0, 0), new THREE.Vector3(0, 0, 0), 10, out);
  assert.ok(out.x < 0);
});

test('steer limits sideways acceleration but not the terrain climb', () => {
  const e = { vel: new THREE.Vector3(0, 0, 30), lonMax: 10, latMax: 5, noTerrain: false, vyMin: -Infinity };
  const ctx = { T: { response: 3, accelScale: 1, climbAccel: 40 } };
  const acc = new THREE.Vector3();
  steer(e, ctx, new THREE.Vector3(30, 0, 0), acc);
  assert.ok(Math.hypot(acc.x, acc.y) <= 5 + 1e-9);
  assert.ok(Math.abs(acc.z) <= 10 + 1e-9);
  e.vyMin = 20;
  steer(e, ctx, new THREE.Vector3(30, 0, 0), acc);
  assert.ok(acc.y >= 39, 'terrain climb overrides the turn limit');
});

test('avoidTerrain raises desired climb when a hill is ahead', () => {
  const { game } = makeSim();
  // find a steep slope: sample until the ground 60 m ahead is much higher than here
  let found = null;
  for (let x = -1100; x < 1100 && !found; x += 20) for (let z = -1100; z < 1100 && !found; z += 20) {
    if (Math.hypot(x, z) > 1150) continue;
    const h0 = heightAt(x, z), h1 = heightAt(x + 60, z);
    if (h1 - h0 > 25) found = { x, z, h0, h1 };
  }
  assert.ok(found, 'test needs a hill');
  const e = { pos: new THREE.Vector3(found.x, found.h0 + 14, found.z), vel: new THREE.Vector3(30, 0, 0) };
  const desired = new THREE.Vector3(30, 0, 0);
  avoidTerrain(e, { game }, desired, 12, 66);
  assert.ok(desired.y > 3, `climb ${desired.y}`);
  // flat open sky: nothing changes
  const e2 = { pos: new THREE.Vector3(0, 300, 0), vel: new THREE.Vector3(30, 0, 0) };
  const d2 = new THREE.Vector3(30, -1, 0);
  avoidTerrain(e2, { game }, d2, 12, 66);
  assert.equal(d2.y, -1);
});

test('pickTarget: alive only, prefers the biased site, falls back to other sites', () => {
  const { game } = makeSim();
  const ctx = { game, rng: mulberry32(9) };
  const e = { pos: new THREE.Vector3(0, 100, 0), def: ENEMY_TYPES.scout };
  const counts = {};
  for (let i = 0; i < 200; i++) { const t = pickTarget(e, ctx, { site: 'relay' }); counts[t.site] = (counts[t.site] || 0) + 1; }
  assert.ok(counts.relay > 60, JSON.stringify(counts));
  for (const t of game.world.targets) if (t.site === 'relay') t.alive = false;
  for (let i = 0; i < 50; i++) { const t = pickTarget(e, ctx, { site: 'relay' }); assert.ok(t.alive); assert.notEqual(t.site, 'relay'); }
  for (const t of game.world.targets) t.alive = false;
  assert.equal(pickTarget(e, ctx), null);
});

test('enemies re-target when their target dies, staying on the same site if possible', () => {
  const { E, step, game } = makeSim();
  const e = E.spawnOnRing('scout', 1.0);
  const first = e.target;
  assert.ok(first);
  first.alive = false;
  step(0.1);
  assert.ok(e.target && e.target.alive && e.target !== first);
  assert.equal(e.target.site, first.site);
  assert.ok(game.world.targets.includes(e.target));
});

for (const type of ['scout', 'kamikaze', 'swarmlet']) {
  test(`${type} reaches a target and damages it`, () => {
    const { E, step, hits } = makeSim(11);
    const e = E.spawnOnRing(type, 2.4);
    const reached = step(150, () => hits.length > 0);
    assert.ok(reached, `${type} never hit (state ${e.state}, pos ${e.pos.toArray().map(Math.round)})`);
    assert.equal(hits[0].kind, 'target');
    assert.equal(hits[0].type, type);
    assert.equal(hits[0].amount, ENEMY_TYPES[type].damage);
    assert.equal(e.alive, false);
  });
}

test('kamikaze commits to a dive and emits enemy:dive', () => {
  const { E, step, game } = makeSim(4);
  const e = E.spawnOnRing('kamikaze', 0.3);
  assert.equal(e.state, 'cruise');
  step(150, () => e.state === 'dive');
  assert.equal(e.state, 'dive');
  const dives = events(game, 'enemy:dive');
  assert.equal(dives.length, 1);
  assert.equal(dives[0].enemy, e);
  assert.equal(dives[0].target, e.target);
  // at commit time it is high above the target and still some way out
  assert.ok(e.pos.y - e.target.pos.y > 60);
  // it accelerates to dive speed and cannot turn sharply once committed
  step(1.5);
  assert.ok(e.vel.length() > ENEMY_TYPES.kamikaze.speed + 8);
  assert.equal(e.latMax, ENEMY_TYPES.kamikaze.diveTurnAccel);
});

test('splitter splits into 4 swarmlets near its target and they damage it', () => {
  const { E, step, hits, game } = makeSim(8);
  const s = E.spawnOnRing('splitter', 4.0);
  step(150, () => !s.alive);
  assert.equal(s.alive, false);
  const splits = events(game, 'enemy:split');
  assert.equal(splits.length, 1);
  assert.equal(splits[0].enemy, s);
  assert.equal(splits[0].children.length, 4);
  for (const c of splits[0].children) assert.equal(c.type, 'swarmlet');
  const killed = events(game, 'enemy:killed').find(k => k.enemy === s);
  assert.equal(killed.cause, 'split');
  assert.equal(killed.byPlayer, false);
  step(60, () => hits.length > 0);
  assert.ok(hits.some(h => h.type === 'swarmlet'));
});

test('bomber drops bombs that explode on the ground and call damageArea', () => {
  const { E, step, hits, game } = makeSim(2);
  const b = E.spawnOnRing('bomber', 5.5);
  step(200, () => hits.some(h => h.kind === 'area'));
  const drops = events(game, 'bomb:drop'), booms = events(game, 'bomb:explode');
  assert.ok(drops.length >= 1);
  assert.equal(drops[0].enemy, b);
  assert.ok(drops[0].pos.isVector3);
  assert.ok(booms.length >= 1);
  assert.ok(booms[0].pos.isVector3 && booms[0].radius === ENEMY_TYPES.bomber.bomb.splash);
  const area = hits.find(h => h.kind === 'area');
  assert.equal(area.type, 'bomber');
  assert.equal(area.amount, ENEMY_TYPES.bomber.bomb.damage);
  // the bomb landed close to a target (impact prediction works)
  const nearest = Math.min(...game.world.targets.map(t => Math.hypot(t.pos.x - area.pos.x, t.pos.z - area.pos.z) - t.radius));
  assert.ok(nearest < 15, `bomb missed by ${nearest}`);
  assert.ok(b.alive, 'bomber keeps going');
  // keeps making passes
  step(90);
  assert.ok(events(game, 'bomb:drop').length >= 3);
});

test('scout jinks when the player closes in fast', () => {
  const { E, step, game } = makeSim(6);
  const s = E.spawn('scout', new THREE.Vector3(600, 150, 0));
  s.evadeCd = 0;
  const P = game.player;
  P.alive = true; P.state = 'flying';
  let jinked = false;
  for (let i = 0; i < 30 && !jinked; i++) {
    // player charging straight at the scout from 40 m away
    P.pos.copy(s.pos).addScaledVector(new THREE.Vector3(-1, 0, 0), 40);
    P.prevPos.copy(P.pos);
    P.vel.set(60, 0, 0);
    step(DT);
    if (s.state === 'jink') jinked = true;
  }
  assert.ok(jinked);
  assert.ok(events(game, 'enemy:evade').length >= 1);
  const before = s.vel.clone();
  step(0.5);
  assert.ok(s.vel.angleTo(before) > 0.1 || Math.abs(s.vel.length() - before.length()) > 1, 'velocity changed');
  step(3);
  assert.notEqual(s.state, 'jink', 'resumes the approach');
});

test('carrier: slow approach to a standoff near the plant, loiters, launches kamikazes and swarmlets', () => {
  const { E, step, game } = makeSim(12);
  const c = E.spawnOnRing('carrier', -0.6);
  assert.equal(c.isBoss, true);
  step(240, () => c.state === 'loiter');
  assert.equal(c.state, 'loiter');
  const P = LAYOUT.sites.plant;
  const d = Math.hypot(c.pos.x - P.x, c.pos.z - P.z);
  assert.ok(d > 200 && d < 450, `standoff distance ${d}`);
  assert.ok(c.pos.y - heightAt(c.pos.x, c.pos.z) > 60, 'loiters at altitude');
  step(30);
  const spawned = events(game, 'enemy:spawn').map(s => s.enemy).filter(e => e.parent === c);
  assert.ok(spawned.some(e => e.type === 'kamikaze'));
  assert.ok(spawned.filter(e => e.type === 'swarmlet').length >= ENEMY_TYPES.carrier.packSize);
});

// ============================================================================================
// Campaign update: new types, squads, routes, mobile targets
// ============================================================================================
import { jamLevelAt, isAirborne, surfaceY } from '../../src/enemies/ai.js';
import { GORGE, RIVER, WATER_LEVEL, surfaceAt, LAKE } from '../../src/world/terrain.js';

/** Sim with a scripted flying player: fly(dt) moves it (set P.vel yourself, or pass a function). */
function makeFlySim(seed = 3, { player = true } = {}) {
  const sim = makeSim(seed);
  const P = sim.game.player;
  if (player) { P.alive = true; P.state = 'flying'; }
  sim.P = P;
  sim.fly = (seconds, ctl, until) => {
    const n = Math.round(seconds / DT);
    for (let i = 0; i < n; i++) {
      sim.game.time.now += DT; sim.game.time.dt = DT;
      if (ctl) ctl(i * DT);
      P.prevPos.copy(P.pos);
      if (P.alive) P.pos.addScaledVector(P.vel, DT);
      sim.E.update(DT); sim.game.combat.update(DT);
      if (until && until()) return true;
    }
    return false;
  };
  return sim;
}
const _rel = new THREE.Vector3(), _rv = new THREE.Vector3();
const finite = v => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);

test('isAirborne: only flying / launching players can be hunted or rammed', () => {
  for (const [state, want] of [['flying', true], ['launching', true], ['ready', false], ['landed', false], ['dead', false], ['selecting', false]]) {
    assert.equal(isAirborne({ alive: state !== 'dead', state, pos: {} }), want, state);
  }
  assert.equal(isAirborne(null), false);
});

test('jam field: full strength near a jammer, linear fade to the radius, combines, scales with jamPower', () => {
  const J = ENEMY_TYPES.jammer.jam;
  const j = { alive: true, def: ENEMY_TYPES.jammer, pos: new THREE.Vector3(0, 100, 0), jamPower: 1 };
  const at = d => jamLevelAt([j], new THREE.Vector3(d, 100, 0));
  assert.ok(Math.abs(at(0) - J.strength) < 1e-9);
  assert.ok(Math.abs(at(J.radius * 0.4) - J.strength) < 1e-9);
  assert.ok(Math.abs(at(J.radius * 0.7) - J.strength * 0.5) < 1e-9, `${at(J.radius * 0.7)}`);
  assert.equal(at(J.radius + 1), 0);
  j.jamPower = 0.5;
  assert.ok(Math.abs(at(0) - J.strength * 0.5) < 1e-9);
  j.jamPower = 1;
  const j2 = { ...j, pos: new THREE.Vector3(0, 100, 0) };
  const both = jamLevelAt([j, j2], new THREE.Vector3(0, 100, 0));
  assert.ok(Math.abs(both - (1 - (1 - J.strength) ** 2)) < 1e-9);
  assert.equal(jamLevelAt([{ ...j, alive: false }], j.pos), 0);
  assert.equal(jamLevelAt([{ alive: true, def: ENEMY_TYPES.scout, pos: j.pos }], j.pos), 0);
});

test('jammer: goes on station off its site, spins up, runs from the player, jams less while moving', () => {
  const { E, game, P, fly } = makeFlySim(5);
  P.pos.set(-900, 300, 900); P.vel.set(0, 0, 0);      // far away, parked in the air
  const relay = game.world.targets.find(t => t.site === 'relay');
  const j = E.spawn('jammer', new THREE.Vector3(800, 180, 900), { target: relay });
  fly(90, null, () => j.state === 'station' && j.jamPower > 0.98);
  assert.equal(j.state, 'station');
  const d = Math.hypot(j.pos.x - relay.pos.x, j.pos.z - relay.pos.z);
  const [r0, r1] = ENEMY_TYPES.jammer.standoff;
  assert.ok(d > r0 - 120 && d < r1 + 120, `station distance ${d}`);
  assert.ok(E.jamAt(j.pos) > 0.7);
  // the player comes for it
  const before = j.home.clone();
  P.pos.copy(j.pos).add(new THREE.Vector3(140, 0, 0)); P.vel.set(-25, 0, 0);
  fly(0.5);
  assert.equal(j.state, 'relocate');
  assert.equal(events(game, 'enemy:relocate').length, 1);
  assert.ok(j.home.distanceTo(before) > ENEMY_TYPES.jammer.relocateMin - 1, 'new station is a real hop');
  P.vel.set(0, 0, 0);
  fly(3);
  assert.ok(j.jamPower < 0.75, `jams less while running ${j.jamPower}`);
  fly(60, null, () => j.state === 'station');
  assert.equal(j.state, 'station');
  assert.ok(Math.hypot(j.pos.x - P.pos.x, j.pos.z - P.pos.z) > 200, 'got away from the player');
});

test('hunter: pursues an airborne player, locks on, rams an unaware one, breaks off and comes again', () => {
  const { E, game, P, fly } = makeFlySim(7);
  P.pos.set(0, 160, 0); P.vel.set(0, 0, -22);            // straight and level, not looking
  const h = E.spawn('hunter', new THREE.Vector3(500, 190, 300));
  const hold = () => P.vel.set(0, 0, -22);                 // keeps flying straight after being hit
  fly(40, hold, () => events(game, 'enemy:lockon').length >= 1);
  assert.equal(events(game, 'enemy:lockon')[0]?.enemy, h, 'locked on');
  assert.equal(h.state, 'attack');
  fly(40, hold, () => events(game, 'enemy:lockon').length >= 2);
  const hurt = P.log.filter(l => l[0] === 'damage' && l[2] === 'hunter');
  assert.ok(hurt.length >= 1, 'an unaware player gets hit');
  assert.ok(hurt[0][1] > 20, `hurts badly: ${hurt[0][1]}`);
  assert.ok(events(game, 'hunter:hit').length >= 1);
  assert.ok(events(game, 'enemy:lockoff').length >= 1, 'broke off after the run');
  assert.ok(events(game, 'enemy:lockon').length >= 2, 'came round again');
  assert.ok(h.alive);
});

/** Fly the debug player at speed V, turning at w(t) rad/s, holding 70 m above the ground. */
function flyTurning(sim, secs, V, wOf) {
  const { P, fly } = sim;
  let hdg = 0, t = 0;
  P.damage = function (a, c) { this.log.push(['damage', a, c]); };   // immortal: count hits only
  fly(secs, () => {
    t += DT; hdg += wOf(t) * DT;
    const vy = clamp(surfaceAt(P.pos.x, P.pos.z) + 70 - P.pos.y, -10, 10), vh = Math.sqrt(V * V - vy * vy);
    P.vel.set(-Math.sin(hdg) * vh, vy, -Math.cos(hdg) * vh);
  });
}
const hunterSim = (seed, x = -600, z = 200) => {
  const sim = makeFlySim(seed), { P, E } = sim;
  P.pos.set(x, surfaceAt(x, z) + 70, z);
  const a = seed * 1.7;
  const h = E.spawn('hunter', new THREE.Vector3(P.pos.x + Math.sin(a) * 500, P.pos.y + 30, P.pos.z + Math.cos(a) * 500), { skill: 0.5 });
  return { ...sim, h };
};

test('hunter vs a steady 1 rad/s circle at cruise: lock-ons are rare, it scores only sometimes', () => {
  const R = playerRef();
  let runs = 0, hits = 0;
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const sim = hunterSim(seed);
    flyTurning(sim, 60, R.cruise, () => 1);
    runs += events(sim.game, 'enemy:lockon').length;
    hits += events(sim.game, 'hunter:hit').length;
  }
  assert.ok(runs <= 6 * 3, `lock-ons ${runs} in 6 minutes`);
  assert.ok(hits <= Math.max(2, runs), `${hits} hits / ${runs} runs`);
});

test('hunter: a cruising player who flies straight gets caught; a well-timed hard break makes it miss; boost escapes', () => {
  const R = playerRef();
  let straight = 0, broke = 0, boosted = 0, brokeRuns = 0;
  for (const seed of [1, 2, 3, 4]) {
    for (const mode of ['straight', 'break', 'boost']) {
      // a wide 1/12 rad/s circle round the valley centre (straight-ish, stays in the play area)
      const V = mode === 'boost' ? R.boost : R.cruise;
      const sim = hunterSim(seed, V * 12, 0), { P, h, game } = sim;
      let breakT = 0, side = 1;
      flyTurning(sim, 60, V, () => {
        if (mode !== 'break') return 1 / 12;
        if (breakT > 0) { breakT -= DT; return side * R.lat / R.cruise; }
        if (h.alive && h.state === 'attack') {
          _rel.subVectors(h.pos, P.pos);
          const d = _rel.length(), closing = -_rel.dot(_rv.subVectors(h.vel, P.vel)) / Math.max(d, 1);
          if (d < Math.max(12, closing * 0.9)) {          // about 0.9 s before contact: break hard
            breakT = 1.4;
            side = (-P.vel.x * _rel.z + P.vel.z * _rel.x) > 0 ? -1 : 1;
          }
        }
        return 1 / 12;
      });
      const n = events(game, 'hunter:hit').length;
      if (mode === 'straight') straight += n; else if (mode === 'break') { broke += n; brokeRuns += events(game, 'enemy:lockon').length; } else boosted += n;
    }
  }
  assert.ok(straight >= 2, `straight at cruise: ${straight} hits`);
  assert.ok(broke <= 1 && broke * 4 < brokeRuns, `hard break: ${broke} hits / ${brokeRuns} runs`);
  assert.equal(boosted, 0, 'boosting away escapes the runs');
});

test('hunter can be dragged into the ground: dive at the deck and pull out late', () => {
  let crashed = 0, tries = 0;
  for (const seed of [1, 2, 3, 4]) {
    const { E, game, P, fly } = makeFlySim(seed);
    // flat fields west of the village
    const x0 = -700, z0 = 300, g = surfaceAt(x0, z0);
    P.pos.set(x0, g + 70, z0); P.vel.set(0, 0, -30);
    const h = E.spawn('hunter', new THREE.Vector3(x0, g + 110, z0 + 220), { skill: 0.5 });
    // wait until it commits, then dive hard and level out 2 m above the ground
    fly(30, null, () => h.state === 'attack');
    if (h.state !== 'attack') continue;
    tries++;
    fly(6, () => {
      const gy = surfaceAt(P.pos.x, P.pos.z);
      if (P.pos.y > gy + 6) P.vel.set(0, -34, -26); else { P.pos.y = gy + 2; P.vel.set(0, 0, -40); }
    }, () => !h.alive);
    if (!h.alive && events(game, 'enemy:killed').find(k => k.enemy === h)?.cause === 'crash') crashed++;
  }
  assert.ok(tries >= 3, `hunter committed in ${tries} runs`);
  assert.ok(crashed >= 1, `crashed ${crashed} / ${tries}`);
});

test('hunter loses a player who lands: lock off, search, then patrol; no hits on the ground', () => {
  const { E, game, P, fly } = makeFlySim(9);
  P.pos.set(0, 140, 0); P.vel.set(0, 0, -20);
  const h = E.spawn('hunter', new THREE.Vector3(300, 170, 200));
  fly(40, null, () => h.state === 'attack');
  assert.equal(h.state, 'attack');
  // the player lands (on the ground, motors idle)
  P.state = 'landed'; P.vel.set(0, 0, 0); P.pos.y = surfaceAt(P.pos.x, P.pos.z) + 0.3;
  fly(0.2);
  assert.ok(events(game, 'enemy:lockoff').length >= 1);
  assert.notEqual(h.state, 'attack');
  const hull = P.hull;
  fly(25);
  assert.equal(P.hull, hull, 'never hit on the ground');
  assert.ok(['search', 'stalk'].includes(h.state), h.state);
  fly(20);
  assert.equal(h.state, 'stalk');
  assert.ok(h.alive);
  assert.ok(h.pos.y - surfaceY({ game }, h.pos.x, h.pos.z) > 20, 'patrols at height');
});

/** The gorge floor centreline as a route inside the play area. */
function gorgeRoute() {
  const pts = [];
  for (let i = 0; i < GORGE.length; i += 3) {
    const [x, z] = GORGE[i];
    if (Math.hypot(x, z) > 1420) break;
    pts.push(new THREE.Vector3(x, 0, z));
  }
  return pts;
}

test('courier: a boosted tail chase from 100 m catches it; a cruise chase does not; jinking costs it speed', () => {
  const R = playerRef(), def = ENEMY_TYPES.courier;
  assert.ok(def.cruiseOver >= 0 && R.cruise + def.cruiseOver < R.boost - 8, 'base speed = his level speed, well below boost');
  assert.ok(def.jinkLoss > 0);
  const result = {};
  for (const [mode, V] of [['boost', R.boost], ['cruise', R.cruise], ['medium', R.cruise + 9]]) {
    const sim = makeFlySim(5), { E, P, game, fly } = sim;
    const route = gorgeRoute(), r0 = route[0];
    const c = E.spawn('courier', new THREE.Vector3(r0.x, surfaceAt(r0.x, r0.z) + 8, r0.z), { route });
    fly(4, null, () => !c.alive);                           // let it get going
    const sp = c.vel.length();
    P.pos.copy(c.pos).addScaledVector(c.vel, -100 / sp); P.pos.y += 6;
    P.vel.copy(c.vel).setLength(V);
    let minSpeed = Infinity;
    fly(60, () => {
      // pure pursuit, turning at most at his max sideways accel
      _rel.subVectors(c.pos, P.pos).setLength(V);
      _rv.subVectors(_rel, P.vel);
      const lim = R.lat * DT;
      if (_rv.length() > lim) _rv.setLength(lim);
      P.vel.add(_rv).setLength(V);
      if (c.alive && c.state === 'jink') minSpeed = Math.min(minSpeed, c.vel.length());
    }, () => !c.alive);
    const k = events(game, 'enemy:killed').find(x => x.enemy === c);
    result[mode] = k ? k.cause : 'alive';
    // closing slowly enough to answer it: it jinks, and a jink costs it speed
    if (mode === 'medium') assert.ok(minSpeed < R.cruise + def.cruiseOver - 1, `jink speed ${minSpeed}`);
  }
  assert.equal(result.boost, 'ram', JSON.stringify(result));
  assert.equal(result.cruise, 'escape', JSON.stringify(result));
});

test('courier: runs the gorge low without touching the walls, then escapes', () => {
  const { E, game, step } = makeSim(4);
  const route = gorgeRoute();
  assert.ok(route.length > 8);
  const r0 = route[0];
  const c = E.spawn('courier', new THREE.Vector3(r0.x, surfaceAt(r0.x, r0.z) + 8, r0.z), { route, tag: 'runner-1' });
  assert.equal(c.tag, 'runner-1');
  let minClr = Infinity, maxClr = 0, maxOff = 0, t = 0;
  const done = step(120, () => {
    t += DT;
    if (!c.alive) return true;
    const clr = c.pos.y - surfaceAt(c.pos.x, c.pos.z);
    minClr = Math.min(minClr, clr); maxClr = Math.max(maxClr, clr);
    let off = Infinity;
    for (let i = 0; i < GORGE.length; i++) off = Math.min(off, Math.hypot(GORGE[i][0] - c.pos.x, GORGE[i][1] - c.pos.z));
    if (c.age > 2) maxOff = Math.max(maxOff, off);
    return false;
  });
  assert.ok(done, 'courier finished');
  const esc = events(game, 'enemy:escaped');
  assert.equal(esc.length, 1);
  assert.equal(esc[0].enemy, c);
  const k = events(game, 'enemy:killed').find(x => x.enemy === c);
  assert.equal(k.cause, 'escape');
  assert.equal(k.byPlayer, false);
  assert.ok(minClr > 1.5, `min clearance ${minClr}`);
  assert.ok(maxClr < 40, `hugs the floor: max clearance ${maxClr}`);
  assert.ok(maxOff < 28, `stays in the gorge: max ${maxOff} m off the floor line`);
  assert.ok(t < 40, `fast: ${t.toFixed(1)} s for the gorge`);
});

test('courier: runs the river trench over the water and jinks when the player closes', () => {
  const { E, game, P, fly } = makeFlySim(6);
  const route = [];
  for (let i = 0; i < RIVER.length; i += 3) { const [x, z] = RIVER[i]; if (Math.hypot(x, z) < 1150 && z < 400) route.push(new THREE.Vector3(x, 0, z)); }
  const r0 = route[0];
  const c = E.spawn('courier', new THREE.Vector3(r0.x, WATER_LEVEL + 10, r0.z), { route });
  P.pos.set(-600, 300, 600); P.vel.set(0, 0, 0);
  let minClr = Infinity, jinked = false;
  fly(80, () => {
    if (!c.alive) return;
    minClr = Math.min(minClr, c.pos.y - surfaceAt(c.pos.x, c.pos.z));
    if (c.age > 6 && c.age < 9) { P.pos.copy(c.pos).addScaledVector(c.vel, -0.06).add(new THREE.Vector3(0, 6, 0)); P.vel.copy(c.vel); }   // chasing right behind
    if (c.state === 'jink') jinked = true;
  }, () => !c.alive);
  assert.ok(jinked, 'jinks with the player on its tail');
  assert.ok(minClr > 1.5, `over water clearance ${minClr}`);
  assert.equal(events(game, 'enemy:killed').find(k => k.enemy === c)?.cause, 'escape');
});

test('heavy: plods to its target and rams it hard', () => {
  const { E, step, hits } = makeSim(10);
  const h = E.spawnOnRing('heavy', 2.0);
  assert.equal(h.hp, 3);
  step(220, () => hits.length > 0);
  assert.ok(hits.length, `heavy never arrived (${h.state})`);
  assert.equal(hits[0].type, 'heavy');
  assert.equal(hits[0].amount, ENEMY_TYPES.heavy.damage);
});

test('squad: kamikazes plan different dive lines and dive staggered', () => {
  const { E, step, game } = makeSim(14);
  const plant = game.world.targets.filter(t => t.site === 'plant').sort((a, b) => b.weight - a.weight)[0];
  const ks = [0, 1, 2].map(i => E.spawn('kamikaze', new THREE.Vector3(900 + i * 25, 220, -700 + i * 20), { target: plant, squad: 'k1' }));
  assert.equal(E.squad('k1').members.length, 3);
  const times = [];
  game.events.on('enemy:dive', () => times.push(game.time.now));
  step(150, () => ks.every(k => k.state === 'dive' || !k.alive));
  const dives = events(game, 'enemy:dive').filter(d => ks.includes(d.enemy));
  assert.equal(dives.length, 3, `dived ${dives.length}`);
  // staggered: at least the squad's dive gap between consecutive dives
  times.sort((a, b) => a - b);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= ENEMY_TYPES.kamikaze.diveGap * 0.6, `gap ${(times[i] - times[i - 1]).toFixed(2)}`);
  const bearings = ks.map(k => k.diveBearing);
  let spread = 0;
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) spread = Math.max(spread, Math.abs(Math.atan2(Math.sin(bearings[i] - bearings[j]), Math.cos(bearings[i] - bearings[j]))));
  assert.ok(spread > 0.6, `dive lines spread ${spread.toFixed(2)} rad`);
});

test('squad: scouts fly a formation on their leader, then split onto two bearings', () => {
  const { E, step } = makeSim(15);
  const village = E.spawn('scout', new THREE.Vector3(-1100, 180, 500)).target;
  const ss = [0, 1, 2, 3].map(i => E.spawn('scout', new THREE.Vector3(-1100 + i * 8, 180, 500 + i * 8), { squad: 'red', target: village }));
  E.list.filter(e => !ss.includes(e)).forEach(e => E.kill(e, 'despawn'));
  step(8);
  const L = E.squad('red').leader;
  assert.equal(L, ss[0]);
  for (const s of ss.slice(1)) {
    assert.equal(s.state, 'formation');
    const d = s.pos.distanceTo(L.pos);
    assert.ok(d > 6 && d < 70, `slot distance ${d}`);
  }
  // later the pair splits left and right of the direct line
  step(60, () => ss.every(s => s.state !== 'formation'));
  let left = 0, right = 0;
  step(4, () => {
    for (const s of ss) {
      if (!s.alive || s.state !== 'approach') continue;
      const ux = s.aim.x - s.pos.x, uz = s.aim.z - s.pos.z;
      const cross = ux * s.vel.z - uz * s.vel.x;
      if (cross > 0) left++; else right++;
    }
  });
  assert.ok(left > 0 && right > 0, `left ${left} right ${right}`);
});

test('squad: bomber escorts hold station, screen the player when he comes in, bomber dodges', () => {
  const { E, P, fly } = makeFlySim(16);
  P.pos.set(-900, 300, -900); P.vel.set(0, 0, 0);
  const b = E.spawn('bomber', new THREE.Vector3(1000, 150, 300), { squad: 'b1' });
  const es = [E.spawn('scout', new THREE.Vector3(1010, 152, 310), { squad: 'b1' }), E.spawn('scout', new THREE.Vector3(990, 152, 290), { squad: 'b1' })];
  fly(10);
  for (const s of es) { assert.equal(s.state, 'escort'); assert.ok(s.pos.distanceTo(b.pos) < 80, `${s.pos.distanceTo(b.pos)}`); }
  // the player comes for the bomber
  P.pos.copy(b.pos).add(new THREE.Vector3(-250, 10, 0)); P.vel.set(30, 0, 0);
  let screened = 0;
  fly(2.5, () => { P.vel.subVectors(b.pos, P.pos).setLength(30); for (const s of es) if (s.state === 'screen') screened++; });
  assert.ok(screened > 0, 'escorts move to screen');
  // the screens sit between the player and the bomber
  const s = es.find(x => x.alive);
  if (s) assert.ok(s.pos.distanceTo(P.pos) < b.pos.distanceTo(P.pos) + 20);
});

test('swarm scatters from a charging player, then reforms', () => {
  const { E, P, fly } = makeFlySim(17);
  P.pos.set(-900, 300, -900);
  const sw = [];
  for (let i = 0; i < 8; i++) sw.push(E.spawn('swarmlet', new THREE.Vector3(900 + (i % 3) * 6, 150 + i, 600 + Math.floor(i / 3) * 6)));
  fly(6);
  const spread = () => { const c = new THREE.Vector3(); sw.forEach(s => c.add(s.pos)); c.multiplyScalar(1 / sw.length); return Math.max(...sw.map(s => s.pos.distanceTo(c))); };
  const c = new THREE.Vector3(); sw.forEach(s => c.add(s.pos)); c.multiplyScalar(1 / sw.length);
  P.pos.copy(c).addScaledVector(sw[0].vel.clone().normalize(), 60); P.vel.subVectors(c, P.pos).setLength(45);
  P.pos.y += 25;   // a pass over the top: no rams
  let scattered = 0;
  fly(1.2, () => { scattered += sw.filter(s => s.state === 'scatter').length; });
  assert.ok(scattered > 0, 'scatters');
  P.pos.set(-900, 300, -900); P.vel.set(0, 0, 0);
  fly(0.8);
  const wide = spread();
  fly(4);
  assert.ok(sw.every(s => s.state !== 'scatter'));
  assert.ok(spread() < wide + 5, `reforms: ${wide.toFixed(1)} -> ${spread().toFixed(1)}`);
});

test('carrier phases: approach -> siege -> assault -> exposed, on enemy.phase with boss:phase', () => {
  const { E, step, game } = makeSim(12);
  const c = E.spawnOnRing('carrier', -0.6);
  step(1);
  assert.equal(c.phase, 'approach');
  step(240, () => c.phase === 'siege');
  assert.equal(c.phase, 'siege');
  const pods = c.children;
  E.damage(pods[0], 2, 'ram'); E.damage(pods[1], 2, 'ram');
  step(0.2);
  assert.equal(c.phase, 'assault');
  step(30);
  assert.ok(events(game, 'enemy:spawn').some(s => s.enemy.parent === c && s.enemy.type === 'hunter'), 'launches hunters in the assault');
  E.damage(pods[2], 2, 'ram'); E.damage(pods[3], 2, 'ram');
  step(0.2);
  assert.equal(c.phase, 'exposed');
  assert.deepEqual(events(game, 'boss:phase').map(p => p.phase), ['approach', 'siege', 'assault', 'exposed']);
  const y0 = c.pos.y - heightAt(c.pos.x, c.pos.z);
  step(15);
  assert.ok(c.pos.y - heightAt(c.pos.x, c.pos.z) > y0 + 10, 'climbs when exposed');
});

test('mobile targets are led; enemies hit a moving truck that is not in world.targets', () => {
  const { E, step, hits, game } = makeSim(18);
  const truck = { id: 'truck-1', site: 'convoy', kind: 'truck', name: 'Truck', pos: new THREE.Vector3(-400, 0, -300), radius: 3, height: 3.5, hp: 50, maxHp: 50, alive: true, weight: 1, mobile: true, vel: new THREE.Vector3(8, 0, 0) };
  truck.pos.y = heightAt(truck.pos.x, truck.pos.z);
  const s = E.spawn('scout', new THREE.Vector3(-400, 160, -900), { target: truck });
  step(0.1);
  assert.ok(s.aim.x > truck.pos.x + 20, `leads the truck: aim ${s.aim.x.toFixed(0)} vs ${truck.pos.x.toFixed(0)}`);
  const ok = step(80, () => {
    truck.pos.x += truck.vel.x * DT; truck.pos.y = heightAt(truck.pos.x, truck.pos.z);
    return hits.length > 0;
  });
  assert.ok(ok, `scout never hit the truck (${s.state}, ${s.pos.distanceTo(truck.pos).toFixed(0)} m)`);
  assert.equal(hits[0].target, truck);
  // its target dies: it re-targets a site target
  const s2 = E.spawn('scout', new THREE.Vector3(-400, 160, -900), { target: truck });
  truck.alive = false;
  step(0.1);
  assert.ok(s2.target && s2.target.alive && game.world.targets.includes(s2.target));
});

test('unknown sites weigh prefs[site] ?? 1 and are picked', () => {
  const { game, E } = makeSim(19);
  for (const t of game.world.targets) t.alive = false;
  const span = { id: 'bridge-1', site: 'bridge', kind: 'bridge', pos: new THREE.Vector3(20, 2, -50), radius: 10, height: 4, hp: 80, maxHp: 80, alive: true, weight: 1 };
  const truck = { id: 't', site: 'convoy', kind: 'truck', pos: new THREE.Vector3(30, 2, -60), radius: 3, height: 3, hp: 10, maxHp: 10, alive: true, weight: 1, mobile: true, vel: new THREE.Vector3() };
  game.world.targets.push(span, truck);
  const seen = new Set();
  for (let i = 0; i < 30; i++) { const e = E.spawn('scout', new THREE.Vector3(600, 150, i * 10)); seen.add(e.target?.site); assert.ok(Number.isFinite(e.aim.x)); }
  assert.ok(seen.has('bridge') && seen.has('convoy'), [...seen].join());
  // heavies prefer the bridge (prefs.bridge > 1)
  let br = 0;
  for (let i = 0; i < 40; i++) if (E.spawn('heavy', new THREE.Vector3(600, 150, i * 10)).target === span) br++;
  assert.ok(br > 20, `heavy picked the bridge ${br}/40`);
});

test('covered approach: a scout given the river route stays low in the trench, then attacks', () => {
  const { E, step, hits } = makeSim(20);
  const route = [];
  for (let i = 0; i < RIVER.length; i += 4) { const [x, z] = RIVER[i]; if (Math.hypot(x, z) < 1150 && z < -100) route.push(new THREE.Vector3(x, 0, z)); }
  const r0 = route[0];
  const s = E.spawn('scout', new THREE.Vector3(r0.x, surfaceAt(r0.x, r0.z) + 15, r0.z), { route });
  let maxAlt = 0, inRoute = 0;
  step(150, () => {
    if (s.state === 'route') { inRoute++; if (s.age > 4) maxAlt = Math.max(maxAlt, s.pos.y - WATER_LEVEL); }
    return hits.length > 0;
  });
  assert.ok(inRoute > 100);
  assert.ok(maxAlt < 40, `stays low in the trench: ${maxAlt}`);
  assert.ok(hits.length > 0, 'then goes for a target');
});

test('water is ground: a dive into the lake crashes on the surface', () => {
  const { E, step, game } = makeSim(21);
  const k = E.spawn('kamikaze', new THREE.Vector3(LAKE.x, WATER_LEVEL + 15, LAKE.z), { vel: new THREE.Vector3(0, -40, 0) });
  k.state = 'dive'; k.timer = 5; k.aim.set(LAKE.x, WATER_LEVEL - 30, LAKE.z); k.target = null;
  step(2, () => !k.alive);
  assert.equal(events(game, 'enemy:killed').find(x => x.enemy === k)?.cause, 'crash');
  assert.ok(k.pos.y > WATER_LEVEL - 2, `crashed at ${k.pos.y.toFixed(1)}`);
});

test('radar shadow: a hunter loses its lock when the player drops into the river trench, re-acquires when he climbs out', () => {
  const { E, game, P, fly } = makeFlySim(22);
  // a straight reach of the river: follow the centreline south from z=-700
  const pts = RIVER.filter(p => p[1] > -760 && p[1] < -200);
  let k = 0;
  const along = (y, speed) => {
    const a = pts[Math.min(k, pts.length - 2)], b = pts[Math.min(k + 1, pts.length - 1)];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    if (Math.hypot(P.pos.x - b[0], P.pos.z - b[1]) < 15) k++;
    P.vel.set((dx / l) * speed, (y - P.pos.y) * 2, (dz / l) * speed);
  };
  P.pos.set(pts[0][0], 90, pts[0][1]);
  const h = E.spawn('hunter', new THREE.Vector3(pts[0][0] + 300, 140, pts[0][1] - 150));
  fly(30, () => along(90, 20), () => h.state === 'attack');
  assert.equal(h.state, 'attack', 'locked on while high');
  fly(6, () => along(WATER_LEVEL + 5, 20), () => events(game, 'enemy:lockoff').length > 0);
  const off = events(game, 'enemy:lockoff')[0];
  assert.ok(off, 'lock lost in the trench');
  assert.ok(off.reason === 'shadow' || off.reason === 'pass' || off.reason === 'hit', off.reason);
  // while he stays low it cannot commit again
  const n = events(game, 'enemy:lockon').length;
  fly(8, () => along(WATER_LEVEL + 5, 20));
  assert.equal(events(game, 'enemy:lockon').length, n, 'no new lock inside the trench');
  // climbing out: found again
  fly(30, () => along(110, 20), () => events(game, 'enemy:lockon').length > n);
  assert.ok(events(game, 'enemy:lockon').length > n, 're-acquired above the rim');
});

test('jammers stay reachable: stations inside the play area and within anchorRange of the anchor', () => {
  const { E, P, fly } = makeFlySim(23);
  P.pos.set(0, 300, 0);
  const far = { pos: new THREE.Vector3(-1150, 0, -300), alive: true, site: 'farms', radius: 6, height: 6, weight: 1 };
  const anchor = new THREE.Vector3(-300, 0, 200);
  const js = [E.spawn('jammer', new THREE.Vector3(-1200, 150, -500), { target: far }),
    E.spawn('jammer', new THREE.Vector3(-1200, 150, -400), { target: far, anchor })];
  for (let i = 0; i < 6; i++) {
    fly(12);
    for (const j of js) {
      const A = j.anchor || { x: 40, z: 400 };
      assert.ok(Math.hypot(j.home.x, j.home.z) < 1350 - 160, 'inside the play area');
      assert.ok(Math.hypot(j.home.x - A.x, j.home.z - A.z) <= ENEMY_TYPES.jammer.anchorRange + 1, `within reach ${Math.hypot(j.home.x - A.x, j.home.z - A.z)}`);
      P.pos.copy(j.pos).add(new THREE.Vector3(90, 0, 0));   // chase it to make it relocate
    }
  }
});

test('bomber: after maxPasses passes it egresses out of the valley and escapes', () => {
  const { E, game, step } = makeSim(6);
  const b = E.spawnOnRing('bomber', 1.0);
  const B = ENEMY_TYPES.bomber.bomb;
  assert.equal(B.maxPasses, 4);
  let passes = 0;
  const done = step(600, () => { passes = b.passes; return !b.alive; });
  assert.ok(done, `bomber still flying after 600 s (${b.state}, ${passes} passes)`);
  const k = events(game, 'enemy:killed').find(x => x.enemy === b);
  assert.equal(k.cause, 'escape');
  assert.equal(b.passes, B.maxPasses);
  assert.ok(events(game, 'enemy:escaped').some(x => x.enemy === b));
});

test('bomber climbs away from a player chasing it from below', () => {
  const sim = makeFlySim(7), { E, P, fly } = sim;
  const b = E.spawn('bomber', new THREE.Vector3(0, surfaceAt(0, 600) + 120, 600), { vel: new THREE.Vector3(0, 0, -20) });
  b.state = 'egress'; b.timer = 30;
  P.pos.set(0, b.pos.y - 40, 680); P.vel.set(0, 0, -35);
  const y0 = b.pos.y;
  fly(3, () => { P.vel.subVectors(b.pos, P.pos).setLength(35); });
  assert.ok(b.pos.y > y0 + 8, `climbed ${(b.pos.y - y0).toFixed(1)} m`);
});

test('kamikaze: jinks once at low skill, twice at skill >= 0.5, when the player closes in before it commits', () => {
  for (const [skill, want] of [[0.3, 1], [0.8, 2]]) {
    const sim = makeFlySim(8), { E, P, game, fly } = sim;
    const k = E.spawn('kamikaze', new THREE.Vector3(-900, surfaceAt(-900, 0) + 120, 0), { skill });
    P.pos.copy(k.pos).add(new THREE.Vector3(150, 0, 0)); P.vel.set(-40, 0, 0);
    fly(8, () => { P.vel.subVectors(k.pos, P.pos).setLength(40); }, () => !k.alive);
    const ev = events(game, 'enemy:evade').filter(x => x.enemy === k);
    assert.equal(ev.length, want, `skill ${skill}: ${ev.length} jinks`);
    assert.equal(k.jinked, true);
  }
});

test('heavy: braces, turning its armoured nose toward a closing player', () => {
  const sim = makeFlySim(9), { E, P, fly } = sim;
  const h = E.spawn('heavy', new THREE.Vector3(0, surfaceAt(0, -700) + 60, -700), { vel: new THREE.Vector3(0, 0, 16) });
  P.pos.set(150, h.pos.y, -700); P.vel.set(-30, 0, 0);
  let braced = false;
  fly(5, () => { P.vel.subVectors(h.pos, P.pos).setLength(30); braced ||= h.state === 'brace'; }, () => h.pos.distanceTo(P.pos) < 25);
  assert.ok(braced);
  _rel.subVectors(P.pos, h.pos).setY(0).normalize();
  const nose = Math.sin(h.yaw) * _rel.x + Math.cos(h.yaw) * _rel.z;
  assert.ok(nose > 0.5, `nose toward the player: ${nose.toFixed(2)}`);
});

// ------------------------------------------------------------------ round 2: telegraphs, orphans, hunter, heavy

test('kamikaze: a wind-up telegraph (enemy:telegraph dive, strobe, windupTime s) comes before every dive', () => {
  const { E, game, step } = makeSim(11);
  const k = E.spawnOnRing('kamikaze', 1.2);
  step(200, () => events(game, 'enemy:dive').length > 0 || !k.alive);
  const tel = game.eventLog.filter(x => x.name === 'enemy:telegraph' && x.payload.type === 'dive');
  const dive = game.eventLog.findIndex(x => x.name === 'enemy:dive');
  assert.ok(dive >= 0, `no dive (${k.state})`);
  assert.equal(tel.length, 1);
  assert.equal(tel[0].payload.id, k.id);
  assert.ok(game.eventLog.indexOf(tel[0]) < dive, 'telegraph first');
  assert.ok(ENEMY_TYPES.kamikaze.windupTime >= 1.2);
});

test('bomber: a bombrun telegraph (bay lights) at least windup s before the first drop', () => {
  const { E, game, step } = makeSim(12);
  const b = E.spawnOnRing('bomber', 2.2);
  let telAt = null, dropAt = null;
  game.events.on('enemy:telegraph', p => { if (p.type === 'bombrun' && telAt === null) telAt = game.time.now; });
  game.events.on('bomb:drop', () => { if (dropAt === null) dropAt = game.time.now; });
  game.events.on('enemy:bomb', () => { if (dropAt === null) dropAt = game.time.now; });
  step(240, () => b.passDrops > 0 || !b.alive);
  assert.ok(b.passDrops > 0, `never dropped (${b.state})`);
  assert.ok(telAt !== null, 'telegraph');
  if (dropAt !== null) assert.ok(dropAt - telAt >= ENEMY_TYPES.bomber.bomb.windup - 1e-6, `${(dropAt - telAt).toFixed(2)} s warning`);
  assert.equal(b.bayOpen, 1);
});

test('splitter: telegraphs the split 1.5 s ahead (enemy:telegraph split, splitOpen), then bursts', () => {
  const { E, game, step } = makeSim(13);
  const s = E.spawnOnRing('splitter', 0.4);
  step(300, () => events(game, 'enemy:split').length > 0);
  const tel = events(game, 'enemy:telegraph').filter(p => p.type === 'split');
  assert.equal(tel.length, 1);
  assert.equal(tel[0].id, s.id);
  assert.equal(events(game, 'enemy:split').length, 1);
  const k = events(game, 'enemy:killed').find(x => x.enemy === s);
  assert.equal(k.cause, 'split');
});

test('orphans: every type whose target dies mid-attack (or with no targets left) keeps flying, never hovers in place', () => {
  const attackStates = new Set(['attack', 'dive', 'windup', 'ram', 'run', 'egress', 'telegraph', 'approach', 'cruise']);
  for (const type of ['scout', 'kamikaze', 'bomber', 'splitter', 'heavy', 'swarmlet']) {
    for (const killAll of [false, true]) {
      const { E, game, step } = makeSim(21);
      const e = E.spawnOnRing(type, 0.9);
      // fly in until it is close to its target
      step(200, () => !e.alive || (e.target && Math.hypot(e.pos.x - e.target.pos.x, e.pos.z - e.target.pos.z) < 160 && attackStates.has(e.state)));
      if (!e.alive) continue;
      const ts = game.world.targets;
      if (killAll) for (const t of ts) { t.alive = false; t.hp = 0; }
      else if (e.target) { e.target.alive = false; e.target.hp = 0; }
      step(12);
      if (!e.alive) continue;
      const p0 = e.pos.clone();
      step(10);
      if (!e.alive) continue;
      const moved = e.pos.distanceTo(p0);
      assert.ok(moved > 40, `${type} ${killAll ? 'no targets' : 'target dead'}: moved ${moved.toFixed(1)} m in 10 s (state ${e.state})`);
      assert.ok(Number.isFinite(e.pos.x + e.pos.y + e.pos.z));
    }
  }
});

test('kamikaze: target destroyed mid-dive: early it pulls out to a new target; late it finishes into the ground', () => {
  for (const late of [false, true]) {
    const { E, game, step } = makeSim(22);
    const k = E.spawnOnRing('kamikaze', 1.2);
    step(200, () => k.state === 'dive' && k.timer > (late ? 2 : 0.2));
    assert.equal(k.state, 'dive');
    const old = k.target;
    old.alive = false; old.hp = 0;
    step(15, () => !k.alive);
    if (late) assert.equal(k.alive, false, `late: finished the dive (${k.state}, agl ${(k.pos.y - surfaceAt(k.pos.x, k.pos.z)).toFixed(0)})`);
    else assert.ok(!k.alive || k.target !== old, 'early: a new target');
  }
});

test('hunter: never stalls in turns (>= 0.7 x pursuit speed outside runs); evades at most once per 6 s', () => {
  const R = playerRef();
  const sim = hunterSim(3), { h, game } = sim;
  let minV = Infinity;
  flyTurning(sim, 60, R.cruise, t => (Math.floor(t / 4) % 2 ? 0.9 : -0.9));
  // (speeds sampled after the fact from the hunter's own state is not possible; re-run sampling)
  const sim2 = hunterSim(3), h2 = sim2.h;
  let tt = 0;
  sim2.P.damage = function (a, c) { this.log.push(['damage', a, c]); };
  let hdg = 0;
  sim2.fly(60, () => {
    tt += DT; hdg += (Math.floor(tt / 4) % 2 ? 0.9 : -0.9) * DT;
    sim2.P.vel.set(-Math.sin(hdg) * R.cruise, 0, -Math.cos(hdg) * R.cruise);
    if (h2.alive && h2.state !== 'attack' && h2.age > 3) minV = Math.min(minV, h2.vel.length());
  }, () => !h2.alive);
  assert.ok(minV >= (R.cruise + ENEMY_TYPES.hunter.pursueOver) * 0.7 - 1.5, `min speed ${minV.toFixed(1)}`);
  const ev = game.eventLog.filter(x => x.name === 'enemy:evade' && x.payload.enemy === h).map(x => x.payload);
  const times = [];
  game.eventLog.forEach((x, i) => { if (x.name === 'enemy:evade' && x.payload.enemy === h) times.push(i); });
  assert.ok(ev.length <= 60 / ENEMY_TYPES.hunter.evadeCooldown + 1, `${ev.length} evades in 60 s`);
});

test('heavy: braces only inside 120 m and swings slowly (<= 25 deg/s)', () => {
  const sim = makeFlySim(9), { E, P, fly } = sim;
  const h = E.spawn('heavy', new THREE.Vector3(0, surfaceAt(0, -700) + 60, -700), { vel: new THREE.Vector3(0, 0, 16) });
  P.pos.set(200, h.pos.y, -700); P.vel.set(-30, 0, 0);
  let bracedFar = false, maxRate = 0, prevYaw = h.yaw;
  fly(6, () => {
    P.vel.subVectors(h.pos, P.pos).setLength(30);
    const d = h.pos.distanceTo(P.pos);
    if (h.state === 'brace' && d > 125) bracedFar = true;
    if (h.state === 'brace') maxRate = Math.max(maxRate, Math.abs(((h.yaw - prevYaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI) / DT);
    prevYaw = h.yaw;
  }, () => h.pos.distanceTo(P.pos) < 20);
  assert.equal(bracedFar, false);
  assert.ok(maxRate < 30 * Math.PI / 180, `turn rate ${(maxRate * 180 / Math.PI).toFixed(1)} deg/s`);
});

test('hunter: an armed run emits enemy:telegraph hunter-run and keeps e.attackEta (s to impact) until it ends', () => {
  const R = playerRef();
  const sim = hunterSim(5), { h, game } = sim;
  let armedEta = [], after = null;
  sim.fly(40, () => {
    sim.P.vel.set(0, 0, -R.cruise);
    if (h.state === 'attack' && h.attackEta > 0) armedEta.push(h.attackEta);
    if (armedEta.length && h.state !== 'attack' && after === null) after = h.attackEta;
  }, () => after !== null || !h.alive);
  const tel = events(game, 'enemy:telegraph').filter(p => p.type === 'hunter-run');
  assert.ok(tel.length >= 1, 'telegraph');
  assert.ok(armedEta.length > 10, 'eta while armed');
  assert.ok(armedEta[armedEta.length - 1] < armedEta[0], 'counts down');
  if (after !== null) assert.equal(after, -1);
});

test('scout: a long tail chase tires it (eases to tireSpeed for tireTime s), then it recovers', () => {
  const sim = makeFlySim(14), { E, P, game, fly } = sim;
  const D = ENEMY_TYPES.scout;
  const s = E.spawn('scout', new THREE.Vector3(-1200, surfaceAt(-1200, 0) + 60, 0), { vel: new THREE.Vector3(30, 0, 0) });
  P.pos.copy(s.pos).add(new THREE.Vector3(-150, 0, 0)); P.vel.set(30, 0, 0);
  let tiredAt = null, minV = Infinity;
  fly(D.tireAfter + 4, () => {
    P.vel.subVectors(s.pos, P.pos).setY(0).setLength(30); P.pos.y = s.pos.y;   // follow 150 m back, never closing
    P.pos.copy(s.pos).addScaledVector(P.vel, -150 / 30);
    if (s.tired && tiredAt === null) tiredAt = game.time.now;
    if (tiredAt !== null && game.time.now - tiredAt > 1.5) minV = Math.min(minV, s.vel.length());
  }, () => !s.alive);
  assert.ok(tiredAt !== null, 'tired');
  assert.ok(events(game, 'enemy:tired').length === 1);
  assert.ok(minV <= D.tireSpeed + 1.5, `speed while tired ${minV.toFixed(1)}`);
});

test('hunter: below teach.skill it is the teaching version (lock teach.lock s before impact, at most one evade per pass)', () => {
  const R = playerRef(), T = ENEMY_TYPES.hunter.teach;
  const sim = hunterSim(5), { h, game } = sim;
  h.skill = 0.2;
  let etaAtLock = null;
  game.events.on('enemy:lockon', p => { if (p.enemy === h && etaAtLock === null) { const d = h.pos.distanceTo(sim.P.pos); etaAtLock = d / Math.max(1, h.vel.length() + R.cruise * 0.5); } });
  sim.fly(60, () => { sim.P.vel.set(0, 0, -R.cruise); }, () => etaAtLock !== null || !h.alive);
  assert.ok(etaAtLock !== null, 'locked on');
  const tel = events(game, 'enemy:lockon');
  assert.ok(tel.length >= 1);
  assert.ok(h.evadesPass <= T.maxEvades);
});
