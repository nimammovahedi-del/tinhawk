import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTestGame, run } from './helpers.js';
import { createBattery } from '../../src/systems/battery.js';

function setup(throttle = 0.5) {
  const game = makeTestGame();
  game.player.flight.throttle = throttle;
  const battery = createBattery(game);
  game.systems.battery = battery;
  return { game, battery, p: game.player };
}
const count = (game, n) => game.eventLog.filter(e => e.name === n).length;

test('cruising drains a full battery in about 150 s', () => {
  const { game, battery, p } = setup(0.5);
  run(game, 150, [battery]);
  assert.ok(p.battery < 0.03 && p.battery >= 0, `battery ${p.battery}`);
  assert.ok(Math.abs(1 - p.battery - 1) < 0.03);
});

test('hovering drains slower than full throttle; boost drains much faster', () => {
  const a = setup(0), b = setup(1), c = setup(1);
  c.p.boosting = true;
  for (const s of [a, b, c]) run(s.game, 10, [s.battery]);
  assert.ok(a.p.battery > b.p.battery);
  assert.ok(b.p.battery > c.p.battery);
  assert.ok((1 - c.p.battery) / (1 - b.p.battery) > 2.5);
});

test('only drains while flying', () => {
  const { game, battery, p } = setup();
  for (const st of ['idle', 'selecting', 'launching', 'dead']) {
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
  run(game, 200, [battery]);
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
  run(game, 200, [battery]);
  assert.equal(p.alive, false);
  assert.deepEqual(p.log.filter(l => l[0] === 'destroy'), [['destroy', 'battery']]);
});

test('empty battery destroy is not repeated while still flying', () => {
  const { game, battery, p } = setup();
  p.destroy = function (c) { this.log.push(['destroy', c]); }; // does not change state
  run(game, 200, [battery]);
  assert.equal(p.log.filter(l => l[0] === 'destroy').length, 1);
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

test('launch refills and re-arms warnings', () => {
  const { game, battery, p } = setup();
  run(game, 140, [battery]);
  assert.equal(count(game, 'battery:low'), 1);
  p.deploy(); game.events.emit('player:launch', { pad: {}, index: 0 });
  assert.equal(p.battery, 1);
  run(game, 140, [battery]);
  assert.equal(count(game, 'battery:low'), 2);
  assert.equal(count(game, 'battery:critical'), 2);
});

test('reset refills and update without a player is safe', () => {
  const { game, battery, p } = setup();
  run(game, 50, [battery]);
  battery.reset();
  assert.equal(p.battery, 1);
  game.player = undefined;
  assert.doesNotThrow(() => run(game, 1, [battery]));
});
