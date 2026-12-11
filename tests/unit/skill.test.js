import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame, run } from './helpers.js';
import { createSkill, SKILL, segCross } from '../../src/systems/skill.js';
import { LAYOUT } from '../../src/world/layout.js';
import { GORGE, gorgeFloorAt } from '../../src/world/terrain.js';

function setup() {
  const game = makeTestGame();
  const p = game.player, f = p.flight;
  Object.assign(f, { aglHint: 50, gLoad: 1, boostCharge: 0.5, boostLocked: false });
  const skill = createSkill(game);
  let comboExt = 0;
  game.systems.score = { extendCombo: s => { comboExt += s; } };
  game.systems.skill = skill;
  const bonuses = () => game.eventLog.filter(e => e.name === 'skill:bonus').map(e => e.payload);
  return { game, p, f, skill, bonuses, combo: () => comboExt };
}
/** Fly the stand-in player in a straight line: pos += vel * dt, prevPos follows. */
function fly(s, seconds, each) {
  run(s.game, seconds, [dt => { s.p.prevPos.copy(s.p.pos); s.p.pos.addScaledVector(s.p.vel, dt); s.f.speed = s.p.vel.length(); each?.(dt); s.skill.update(dt); }]);
}

test('low pass: under 4 m AGL at 30+ m/s for 2 s pays once and refills boost; slower or higher does not', () => {
  const s = setup();
  s.p.pos.set(-300, 30, 300); s.p.vel.set(35, 0, 0); s.f.aglHint = 3;
  fly(s, 1.9);
  assert.equal(s.bonuses().length, 0, 'not yet');
  fly(s, 0.2);
  const b = s.bonuses();
  assert.equal(b.length, 1); assert.equal(b[0].kind, 'lowpass');
  assert.ok(b[0].points > 0 && b[0].label && b[0].pos instanceof THREE.Vector3);
  assert.ok(Math.abs(s.f.boostCharge - (0.5 + SKILL.boostRefill)) < 1e-9 && b[0].reward.boost >= 0.15 && b[0].reward.boost <= 0.25);
  fly(s, 3);
  assert.equal(s.bonuses().length, 1, 'one per pass');
  const slow = setup(); slow.p.pos.set(-300, 30, 300); slow.p.vel.set(25, 0, 0); slow.f.aglHint = 3; fly(slow, 3);
  const high = setup(); high.p.pos.set(-300, 30, 300); high.p.vel.set(35, 0, 0); high.f.aglHint = 6; fly(high, 3);
  assert.equal(slow.bonuses().length + high.bonuses().length, 0);
  assert.equal(s.skill.stats.lowpass, 1); assert.ok(s.skill.stats.points > 0);
});

test('cooldown: the same kind in the same place does not pay again within 7 s', () => {
  const s = setup();
  s.p.pos.set(-300, 30, 300); s.p.vel.set(31, 0, 0);
  const lowFor = (agl, t) => { s.f.aglHint = agl; fly(s, t); };
  lowFor(3, 2.1); lowFor(10, 0.2); s.p.pos.set(-300, 30, 300); lowFor(3, 2.1);
  assert.equal(s.bonuses().length, 1, 'same place, on cooldown');
  lowFor(10, 0.2); s.p.pos.set(-300, 30, 300); s.game.time.now += 0; fly(s, 0);
  s.p.state = 'landed'; run(s.game, SKILL.cooldown, [dt => s.skill.update(dt)]); s.p.state = 'flying';   // wait out the cooldown
  s.p.pos.set(-300, 30, 300); lowFor(3, 2.1);
  assert.equal(s.bonuses().length, 2);
});

test('under the bridge: crossing the deck line below the deck between the abutments', () => {
  const B = LAYOUT.bridge, ax = B.axis[0], az = B.axis[1];
  const across = new THREE.Vector3(-az, 0, ax);
  const s = setup();
  s.p.pos.set(B.x, B.deckY - 3, B.z).addScaledVector(across, -20); s.p.vel.copy(across).multiplyScalar(30);
  fly(s, 1.5);
  assert.deepEqual(s.bonuses().map(b => b.kind), ['underbridge']);
  const over = setup();
  over.p.pos.set(B.x, B.deckY + 4, B.z).addScaledVector(across, -20); over.p.vel.copy(across).multiplyScalar(30);
  fly(over, 1.5);
  assert.equal(over.bonuses().length, 0, 'over the deck does not count');
  const past = setup();
  past.p.pos.set(B.x + ax * (B.length / 2 + 30), B.deckY - 3, B.z + az * (B.length / 2 + 30)).addScaledVector(across, -20); past.p.vel.copy(across).multiplyScalar(30);
  fly(past, 1.5);
  assert.equal(past.bonuses().length, 0, 'beyond the abutments does not count');
});

test('thread the gap: between two solid obstacles close together, not around them', () => {
  const s = setup();
  const obs = [{ x: 0, z: 0, r: 1, y0: 0, y1: 20, soft: false }, { x: 10, z: 0, r: 1, y0: 0, y1: 20, soft: false }];
  s.game.world.obstacles = { query: (x, z, range, out) => { out.length = 0; for (const o of obs) if (Math.hypot(o.x - x, o.z - z) < range + o.r) out.push(o); return out; } };
  s.p.pos.set(5, 8, 20); s.p.vel.set(0, 0, -25);
  fly(s, 1.5);
  assert.deepEqual(s.bonuses().map(b => b.kind), ['threadgap']);
  const t = setup();
  t.game.world.obstacles = s.game.world.obstacles;
  t.p.pos.set(-6, 8, 20); t.p.vel.set(0, 0, -25);          // outside the pair
  fly(t, 1.5);
  assert.equal(t.bonuses().length, 0);
  assert.ok(segCross(0, -1, 0, 1, -1, 0, 1, 0) && !segCross(0, 1, 0, 2, -1, 0, 1, 0));
});

test('gorge run: 850 m down the gorge without throttling back', () => {
  const s = setup();
  // follow the gorge centreline at 40 m/s, 20 m above its floor
  let i = 0, u = 0;
  const pt = d => { while (i < GORGE.length - 2 && GORGE[i + 1][2] < d) i++; const a = GORGE[i], b = GORGE[i + 1]; u = (d - a[2]) / (b[2] - a[2]); return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]; };
  let d = 10;
  const [x0, z0] = pt(d); s.p.pos.set(x0, gorgeFloorAt(d) + 20, z0);
  run(s.game, 25, [dt => {
    s.p.prevPos.copy(s.p.pos); d += 40 * dt;
    const [x, z] = pt(d); s.p.vel.set((x - s.p.pos.x) / dt, 0, (z - s.p.pos.z) / dt); s.p.pos.set(x, gorgeFloorAt(d) + 20, z); s.f.speed = 40;
    s.skill.update(dt);
  }]);
  assert.ok(s.bonuses().some(b => b.kind === 'gorgerun'), JSON.stringify(s.bonuses().map(b => b.kind)));
});

test('gorge run: scraping a wall (damage) restarts the run', () => {
  const s = setup();
  // follow the gorge centreline at 40 m/s, 20 m above its floor
  let i = 0, u = 0;
  const pt = d => { while (i < GORGE.length - 2 && GORGE[i + 1][2] < d) i++; const a = GORGE[i], b = GORGE[i + 1]; u = (d - a[2]) / (b[2] - a[2]); return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]; };
  let d = 10;
  const [x0, z0] = pt(d); s.p.pos.set(x0, gorgeFloorAt(d) + 20, z0);
  run(s.game, 25, [dt => {
    s.p.prevPos.copy(s.p.pos); d += 40 * dt;
    const [x, z] = pt(d); s.p.vel.set((x - s.p.pos.x) / dt, 0, (z - s.p.pos.z) / dt); s.p.pos.set(x, gorgeFloorAt(d) + 20, z); s.f.speed = 40;
    s.skill.update(dt);
    if (Math.floor(s.game.time.now / 8) !== Math.floor((s.game.time.now - dt) / 8)) s.game.events.emit('player:damaged', { amount: 3, cause: 'terrain' });
  }]);
  assert.ok(!s.bonuses().some(b => b.kind === 'gorgerun'));
});

test('ram bonuses: dive, head-on, boost, high-g extend the combo; a chain of 3 pays a chain bonus', () => {
  const s = setup();
  const enemy = { vel: new THREE.Vector3(0, 0, 20), pos: new THREE.Vector3() };
  s.p.pos.set(0, 50, 0);
  // dive at 50 m/s, 45 deg down, head-on into an enemy flying at us, boosted, after a 4 g pull
  s.p.vel.set(0, -35.4, -35.4);
  s.f.gLoad = 4.6; fly(s, 1.1, () => s.p.vel.set(0, -35.4, -35.4));
  s.f.gLoad = 1;
  s.game.events.emit('ram', { enemy, pos: new THREE.Vector3(0, 50, 0), speed: 50, damage: 100, killed: true, boosted: true });
  const kinds = s.bonuses().map(b => b.kind);
  for (const k of ['diveram', 'headon', 'boostram', 'highg', 'chain']) assert.ok(kinds.includes(k), `${k} in ${kinds}`);
  assert.ok(s.combo() > 0, 'combo extended');
  assert.ok(s.bonuses().find(b => b.kind === 'diveram').reward.combo > 0);
  assert.equal(s.skill.stats.bestChain, 4);
  // a shallow, slow, unboosted ram from behind pays nothing
  const t = setup();
  t.p.vel.set(0, -5, -25);
  t.game.events.emit('ram', { enemy: { vel: new THREE.Vector3(0, 0, -15), pos: new THREE.Vector3() }, pos: new THREE.Vector3(), speed: 25, damage: 100, killed: true, boosted: false });
  assert.equal(t.bonuses().length, 0);
  // and a ram that did not kill pays nothing
  s.game.events.emit('ram', { enemy, pos: new THREE.Vector3(900, 0, 900), speed: 50, damage: 10, killed: false, boosted: true });
  assert.equal(s.bonuses().filter(b => b.pos.x === 900).length, 0);
});

test('butter landing on a pad pays a bonus; stats reset with reset()', () => {
  const s = setup();
  s.game.events.emit('player:landed', { pad: {}, speed: 0.5, quality: 0.9, butter: true, pos: new THREE.Vector3(1, 2, 3) });
  s.game.events.emit('player:landed', { pad: null, speed: 0.5, quality: 0.9, butter: true, pos: new THREE.Vector3(500, 2, 3) });
  assert.deepEqual(s.bonuses().map(b => b.kind), ['butter']);
  assert.ok(s.bonuses()[0].reward.pit > 1);
  s.skill.reset();
  assert.equal(s.skill.stats.butter, 0); assert.equal(s.skill.stats.points, 0);
  assert.equal(s.skill.cooldowns.size, 0);
});

test('nothing while not flying or paused; never touches the score directly', () => {
  const s = setup();
  s.p.state = 'landed'; s.p.pos.set(-300, 30, 300); s.p.vel.set(40, 0, 0); s.f.aglHint = 1; fly(s, 3);
  s.p.state = 'flying'; s.game.state = 'paused'; fly(s, 3);
  assert.equal(s.bonuses().length, 0);
  assert.equal(s.game.eventLog.filter(e => e.name.startsWith('score')).length, 0);
});

// ---------------------------------------------------------------- anti-farming (judge round 1)
function shuttle(s, n, gap = 7.5) {
  // fly back and forth under the bridge n times, gap seconds apart
  const B = LAYOUT.bridge, ax = B.axis[0], az = B.axis[1];
  const across = new THREE.Vector3(-az, 0, ax);
  for (let i = 0; i < n; i++) {
    const dir = i % 2 ? -1 : 1;
    s.p.pos.set(B.x, B.deckY - 3, B.z).addScaledVector(across, -20 * dir); s.p.vel.copy(across).multiplyScalar(30 * dir);
    fly(s, 1.5);
    s.p.vel.set(0, 0, 0); s.p.pos.set(B.x, 40, B.z).addScaledVector(across, 60); fly(s, gap - 1.5);
  }
}

test('repeats of the same trick decay (60 % each, floor 10 %), boost refill too; a 60 s shuttle is not a jackpot', () => {
  const s = setup();
  shuttle(s, 8);
  const ub = s.bonuses().filter(b => b.kind === 'underbridge');
  assert.equal(ub.length, 8);
  for (let i = 1; i < ub.length; i++) assert.ok(ub[i].points <= ub[i - 1].points, 'never more than the last');
  assert.equal(ub[1].points, Math.round(SKILL.underbridgePoints * 0.6));
  assert.equal(ub.at(-1).points, Math.round(SKILL.underbridgePoints * Math.max(0.1, 0.6 ** 7)));
  assert.ok(ub.at(-1).reward.boost < ub[0].reward.boost * 0.2);
  const total = s.bonuses().reduce((a, b) => a + b.points, 0);
  assert.ok(total < 1000, `60 s of shuttling pays ${total}`);
  assert.equal(s.bonuses().filter(b => b.kind === 'chain').length, 0, 'the same trick never builds a chain');
});

test('chain: only rams or different tricks extend it, 5 s window, payout capped', () => {
  const s = setup();
  const enemy = { vel: new THREE.Vector3(), pos: new THREE.Vector3() };
  s.p.vel.set(0, 0, -30);
  for (let i = 0; i < 12; i++) {
    s.game.events.emit('ram', { enemy, pos: new THREE.Vector3(i * 400, 0, 0), speed: 40, damage: 100, killed: true, boosted: true });
    fly(s, 1);
  }
  const chains = s.bonuses().filter(b => b.kind === 'chain');
  assert.ok(chains.length >= 8);
  assert.ok(Math.max(...chains.map(c => c.points)) <= SKILL.chainPoints * SKILL.chainMaxMult, 'capped');
  const t = setup(); t.p.vel.set(0, 0, -30);
  t.game.events.emit('ram', { enemy, pos: new THREE.Vector3(), speed: 40, damage: 100, killed: true, boosted: true });
  fly(t, SKILL.chainWindow + 0.5);
  t.game.events.emit('ram', { enemy, pos: new THREE.Vector3(900, 0, 0), speed: 40, damage: 100, killed: true, boosted: true });
  assert.equal(t.bonuses().filter(b => b.kind === 'chain').length, 0, 'the window ran out');
});

test('no low pass or thread the gap during the 5 s after takeoff', () => {
  const s = setup();
  s.game.events.emit('player:takeoff', { pad: {} });
  s.p.pos.set(-300, 30, 300); s.p.vel.set(35, 0, 0); s.f.aglHint = 2;
  fly(s, 4.5);
  assert.equal(s.bonuses().length, 0);
  fly(s, 3);
  assert.deepEqual(s.bonuses().map(b => b.kind), ['lowpass']);
});

test('high g pays only for real effort: 6 g in acro; angle: 4.2 g for 0.6 s at 45+ m/s or through a 120 deg turn', () => {
  const ramAfter = (mode, g, secs, speed = 46, turnRate = 0) => {
    const s = setup(); s.f.mode = mode; s.p.vel.set(0, 0, -speed);
    s.f.gLoad = g; fly(s, secs, dt => s.p.vel.applyAxisAngle(new THREE.Vector3(0, 1, 0), turnRate * dt)); s.f.gLoad = 1;
    s.game.events.emit('ram', { enemy: { vel: new THREE.Vector3(), pos: new THREE.Vector3() }, pos: new THREE.Vector3(), speed: 30, damage: 100, killed: true, boosted: false });
    return s.bonuses().some(b => b.kind === 'highg');
  };
  assert.equal(ramAfter('angle', 4.1, 2), false);
  assert.equal(ramAfter('angle', 4.3, 0.5), false);
  assert.equal(ramAfter('angle', 4.3, 0.7), true);
  assert.equal(ramAfter('angle', 4.6, 1.5, 30), false, 'a hard mouse hold at 30 m/s, little turn');
  assert.equal(ramAfter('angle', 4.6, 1.5, 30, 100 * Math.PI / 180), true, '150 deg of turn at 30 m/s');
  assert.equal(ramAfter('angle', 4.6, 1.0, 30, 100 * Math.PI / 180), false, '100 deg of turn is not enough');
  assert.equal(ramAfter('acro', 5, 1), false);
  assert.equal(ramAfter('acro', 6.2, 0.6), true);
});

test('acro pays 1.5x; a butter landing the mission asked for is a homecoming; touching ends a gorge run', () => {
  const a = setup(); a.f.mode = 'acro';
  a.p.pos.set(-300, 30, 300); a.p.vel.set(35, 0, 0); a.f.aglHint = 3; fly(a, 2.2);
  assert.equal(a.bonuses()[0].points, Math.round(SKILL.lowpassPoints * SKILL.acroMult));
  const h = setup();
  h.game.mission = { markers: [{ kind: 'land', pos: new THREE.Vector3() }] };
  h.game.events.emit('player:landed', { pad: {}, butter: true, pos: new THREE.Vector3() });
  assert.equal(h.bonuses()[0].points, SKILL.butterPoints * SKILL.homecomingMult);
  assert.equal(h.bonuses()[0].label, 'HOMECOMING');
});
