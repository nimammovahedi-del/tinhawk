import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTestGame, run } from './helpers.js';
import { createBattery } from '../../src/systems/battery.js';
import { PHYS } from '../../src/player/flight.js';
import { TUNING } from '../../src/config.js';

function setup(throttle = 0.5) {
  const game = makeTestGame();
  game.player.flight.throttle = throttle;
  const battery = createBattery(game);
  battery.capacityScale = 2400 / TUNING.battery.capacityMah;   // the stand-in timings below were written for a 2400 mAh pack
  game.systems.battery = battery;
  return { game, battery, p: game.player };
}
const count = (game, n) => game.eventLog.filter(e => e.name === n).length;

test('cruising drains a full battery in about 235 s', () => {
  const { game, battery, p } = setup(0.5);
  run(game, 235, [battery]);
  assert.ok(p.battery < 0.03 && p.battery >= 0, `battery ${p.battery}`);
  assert.ok(Math.abs(1 - p.battery - 1) < 0.03);
});

test('hovering drains slower than full throttle; boost drains faster', () => {
  const a = setup(0), b = setup(1), c = setup(1);
  c.p.boosting = true;
  for (const s of [a, b, c]) run(s.game, 10, [s.battery]);
  assert.ok(a.p.battery > b.p.battery);
  assert.ok(b.p.battery > c.p.battery);
  assert.ok((1 - c.p.battery) / (1 - b.p.battery) > 1.4);
});

test('only drains while the motors run (stand-in players: flying or launching)', () => {
  const { game, battery, p } = setup();
  for (const st of ['idle', 'selecting', 'ready', 'landed', 'dead']) {
    p.state = st; run(game, 5, [battery]);
    assert.equal(p.battery, 1, st);
  }
  p.state = 'flying'; run(game, 5, [battery]);
  assert.ok(p.battery < 1);
});
test('does not drain when the game is paused', () => {
  const { game, battery, p } = setup();
  game.state = 'paused'; run(game, 5, [battery]);
  assert.equal(p.battery, 1);
});

test('battery:low once at 25% and battery:critical once at 10%', () => {
  const { game, battery, p } = setup();
  run(game, 320, [battery]);
  assert.equal(count(game, 'battery:low'), 1);
  assert.equal(count(game, 'battery:critical'), 1);
  const low = game.eventLog.find(e => e.name === 'battery:low');
  const crit = game.eventLog.find(e => e.name === 'battery:critical');
  assert.ok(low.payload.level < 0.25 && low.payload.level > 0.2);
  assert.ok(crit.payload.level < 0.10 && crit.payload.level > 0.05);
  assert.ok(game.eventLog.indexOf(low) < game.eventLog.indexOf(crit));
  assert.equal(p.battery, 0);
});

test('empty battery destroys the player once with cause battery', () => {
  const { game, battery, p } = setup();
  run(game, 320, [battery]);
  assert.equal(p.alive, false);
  assert.deepEqual(p.log.filter(l => l[0] === 'destroy'), [['destroy', 'battery']]);
});

test('an empty battery is fatal: a refused destroy (launch window) is retried until the drone is down, then never again', () => {
  const { game, battery, p } = setup();
  let refuse = 0;
  p.destroy = function (c) { this.log.push(['destroy', c]); if (refuse++ >= 30) this.alive = false; };   // refused 30 times (launching)
  run(game, 320, [battery]);
  const n = p.log.filter(l => l[0] === 'destroy').length;
  assert.equal(n, 31, `destroy attempts ${n}`);
  assert.equal(p.alive, false);
});

test('player kills recharge, other kills do not, capped at 1', () => {
  const { game, battery, p } = setup();
  run(game, 30, [battery]);
  const b0 = p.battery;
  game.events.emit('enemy:killed', { enemy: {}, cause: 'ram', pos: null, byPlayer: false });
  assert.equal(p.battery, b0);
  game.events.emit('enemy:killed', { enemy: {}, cause: 'ram', pos: null, byPlayer: true });
  assert.ok(p.battery > b0);
  for (let i = 0; i < 50; i++) game.events.emit('enemy:killed', { enemy: {}, cause: 'ram', byPlayer: true });
  assert.equal(p.battery, 1);
});

test('a fresh drone on the pad (player:ready) refills and re-arms warnings', () => {
  const { game, battery, p } = setup();
  run(game, 220, [battery]);
  assert.equal(count(game, 'battery:low'), 1);
  p.deploy(); game.events.emit('player:ready', { pad: {}, index: 0 });
  assert.equal(p.battery, 1);
  run(game, 220, [battery]);
  assert.equal(count(game, 'battery:low'), 2);
  assert.equal(count(game, 'battery:critical'), 2);
});

/** A stand-in with the real flight fields (armed, thrustAccel, airspeed). */
function armedSetup(thrust, airspeed = 0) {
  const s = setup(); s.battery.capacityScale = 1;
  Object.assign(s.p.flight, { armed: true, thrustAccel: thrust * PHYS.thrustToWeight * PHYS.gravity, airspeed });
  return s;
}

test('power model: armed idle about 1.5 A, full thrust about 100 A; full throttle lasts 70-90 s, cruise 3-5 min', () => {
  const idle = armedSetup(0.045); run(idle.game, 1, [idle.battery]);
  assert.ok(idle.battery.amps > 1.5 && idle.battery.amps < 4, `idle ${idle.battery.amps.toFixed(1)} A`);
  idle.p.state = 'ready'; run(idle.game, 1, [idle.battery]);
  assert.ok(idle.p.battery < 1, 'armed on the pad drains (slowly)');
  const full = armedSetup(1, 45);
  let t = 0; while (full.p.alive && t < 200) { run(full.game, 1, [full.battery]); t++; }
  assert.ok(t >= 70 && t <= 90, `full throttle empties in ${t} s`);
  const cruise = armedSetup(0.27, 38);
  run(cruise.game, 1, [cruise.battery]);
  const life = 1 / cruise.battery.drainRate;
  assert.ok(life > 180 && life < 320, `cruise life ${life.toFixed(0)} s`);
  const dis = setup(); dis.p.flight.armed = false; dis.p.flight.thrustAccel = 0; run(dis.game, 5, [dis.battery]);
  assert.equal(dis.p.battery, 1, 'disarmed does not drain');
});

test('voltage sags on a punch, more on an empty pack; power follows (V/4.2)^2 with a floor', () => {
  const s = armedSetup(0.2); run(s.game, 0.5, [s.battery]);
  const vHover = s.battery.voltage;
  s.p.flight.thrustAccel = PHYS.thrustToWeight * PHYS.gravity; run(s.game, 0.1, [s.battery]);
  const sag = vHover - s.battery.voltage;
  assert.ok(sag > 0.25 && sag < 0.5, `punch sag ${sag.toFixed(2)} V`);
  assert.ok(s.battery.amps > 95 && s.battery.amps < 115, `${s.battery.amps.toFixed(0)} A`);
  assert.ok(Math.abs(s.battery.mah - (1 - s.battery.level) * battery_cap(s)) < 1e-6);
  const fresh = s.battery.power;
  s.p.battery = 0.12; run(s.game, 0.1, [s.battery]);
  assert.ok(s.battery.power < fresh - 0.1, `low pack is weaker (${s.battery.power.toFixed(2)} < ${fresh.toFixed(2)})`);
  assert.ok(s.battery.power >= 0.6 && Math.abs(s.battery.sag - (1 - s.battery.power)) < 1e-9);
  const v = s.battery.voltage / 4.2;
  assert.ok(s.battery.power === 0.6 || Math.abs(s.battery.power - Math.min(1, v * v / TUNING.battery.powerRef)) < 1e-6);
});
const battery_cap = s => s.battery.capacity;

test('pit stop: an active pad recharges 30% to full in about 7 s (empty to full 10 s), 1.5x faster after a butter landing', () => {
  const s = armedSetup(0); s.p.flight.armed = false;
  s.p.battery = 0.3; s.p.state = 'landed'; s.p.onPad = true;
  run(s.game, 3.5, [s.battery]);
  assert.ok(Math.abs(s.p.battery - 0.65) < 0.02, `halfway in 3.5 s (${s.p.battery.toFixed(2)})`);
  assert.ok(s.battery.charging);
  run(s.game, 3.4, [s.battery]); assert.ok(s.p.battery < 1, 'not full before about 7 s');
  run(s.game, 0.3, [s.battery]); assert.equal(s.p.battery, 1);
  const b = armedSetup(0); b.p.flight.armed = false; b.p.battery = 0.3; b.p.state = 'landed'; b.p.onPad = true; b.p.pitMult = 1.5;
  run(b.game, 4.8, [b.battery]); assert.equal(b.p.battery, 1, 'butter: 30% to full in about 4.7 s');
  const off = armedSetup(0); off.p.flight.armed = false; off.p.battery = 0.5; off.p.state = 'landed'; off.p.onPad = false;
  run(off.game, 3, [off.battery]); assert.equal(off.p.battery, 0.5, 'a field landing does not charge');
});

test('capacityScale stretches the pack; reset restores it', () => {
  const a = armedSetup(1, 40), b = armedSetup(1, 40);
  b.battery.capacityScale = 2; b.battery.reset(); b.battery.capacityScale = 2;
  run(a.game, 10, [a.battery]); run(b.game, 10, [b.battery]);
  assert.ok(Math.abs((1 - a.p.battery) / (1 - b.p.battery) - 2) < 0.05);
  b.battery.reset(); assert.equal(b.battery.capacityScale, 1);
});

test('reset refills and update without a player is safe', () => {
  const { game, battery, p } = setup();
  run(game, 50, [battery]);
  battery.reset();
  assert.equal(p.battery, 1);
  game.player = undefined;
  assert.doesNotThrow(() => run(game, 1, [battery]));
});
