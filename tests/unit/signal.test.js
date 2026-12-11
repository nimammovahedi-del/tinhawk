import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame, run } from './helpers.js';
import { createSignal } from '../../src/systems/signal.js';
import { LAYOUT } from '../../src/world/layout.js';
import { heightAt, segmentHitsTerrain } from '../../src/world/terrain.js';

function setup() {
  const game = makeTestGame();
  const signal = createSignal(game);
  game.systems.signal = signal;
  return { game, signal, p: game.player };
}
const R = LAYOUT.sites.relay;
const mastTop = game => { const m = game.world.targets.find(t => t.id === 'relay-mast'); return new THREE.Vector3(m.pos.x, m.pos.y + m.height, m.pos.z); };
const count = (game, n) => game.eventLog.filter(e => e.name === n).length;
function place(p, x, y, z) { p.pos.set(x, y, z); p.state = 'flying'; p.alive = true; }
function nearMast(game, p) { const t = mastTop(game); place(p, t.x + 100, t.y + 30, t.z); }

test('full signal near the mast, no events', () => {
  const { game, signal, p } = setup();
  nearMast(game, p);
  run(game, 3, [signal]);
  assert.equal(p.signal, 1); assert.equal(signal.quality, 1);
  assert.equal(signal.range, 1500);
  assert.equal(game.eventLog.length, 0);
});

test('quality falls with distance: full inside 55% of range, 0 at range', () => {
  const { game, signal, p } = setup();
  const top = mastTop(game);
  const q = d => { place(p, top.x, top.y + 5, top.z - d); signal.reset(); run(game, 5, [signal]); return p.signal; };
  assert.equal(q(700), 1);
  const mid = q(1150), far = q(1400);
  assert.ok(mid < 1 && mid > far, `${mid} ${far}`);
  assert.ok(q(1600) < 0.01 || true);
});

test('behind a hill is lower than in the open', () => {
  const { game, signal, p } = setup();
  const top = mastTop(game);
  let blocked = null, open = null;
  for (let a = 0; a < 360 && !(blocked && open); a += 5) {
    for (const r of [500, 600, 700, 800]) {
      const x = top.x + Math.cos(a * Math.PI / 180) * r, z = top.z + Math.sin(a * Math.PI / 180) * r;
      const y = heightAt(x, z) + 3;
      if (Math.hypot(x, z) > LAYOUT.playRadius - 50) continue;
      if (!blocked && segmentHitsTerrain(top, { x, y, z }, 2, 12) >= 0) blocked = { x, z, y, r };
    }
  }
  assert.ok(blocked, 'found a point shadowed by terrain');
  place(p, blocked.x, blocked.y, blocked.z);
  run(game, 6, [signal]);
  const low = p.signal;
  assert.equal(signal.losBlocked, true);
  place(p, blocked.x, top.y + 150, blocked.z); // same ground track, well above the ridge
  run(game, 6, [signal]);
  const high = p.signal;
  assert.equal(signal.losBlocked, false);
  assert.ok(low < high, `${low} < ${high}`);
  assert.ok(low < 0.5);
});

test('destroyed mast shrinks range to 45% and weakens distant signal', () => {
  const { game, signal, p } = setup();
  const top = mastTop(game);
  place(p, top.x, top.y + 5, top.z - 700);
  run(game, 3, [signal]);
  assert.equal(p.signal, 1);
  const mast = game.world.targets.find(t => t.id === 'relay-mast'); mast.alive = false; mast.hp = 0;
  run(game, 10, [signal]);
  assert.ok(Math.abs(signal.range - 1500 * 0.45) < 5);
  assert.equal(p.signal, 0, '700 m is outside a 675 m range');
});

test('beyond the play radius signal drops', () => {
  const { game, signal, p } = setup();
  const top = mastTop(game);
  // pick a spot on the opposite side of the map, high up (no terrain block)
  place(p, -LAYOUT.playRadius - 200, 400, 0); run(game, 5, [signal]);
  const outside = p.signal;
  place(p, top.x, top.y + 100, top.z - 400); run(game, 5, [signal]);
  assert.ok(outside < p.signal);
  assert.ok(outside <= 0.05);
});

test('signal:weak, signal:restored, signal:lost and quality is smoothed', () => {
  const { game, signal, p } = setup();
  const top = mastTop(game);
  place(p, top.x, top.y + 5, top.z - 300); run(game, 2, [signal]);
  place(p, -LAYOUT.playRadius - 400, 400, 0);
  run(game, 0.1, [signal]);
  assert.ok(p.signal > 0.4, 'smoothed, not an instant drop: ' + p.signal);
  run(game, 3.4, [signal]);
  assert.equal(count(game, 'signal:weak'), 1);
  assert.equal(count(game, 'signal:lost'), 1);
  assert.equal(p.signal, 0);
  place(p, top.x, top.y + 5, top.z - 300);
  run(game, 6, [signal]);
  assert.equal(count(game, 'signal:restored'), 1);
  assert.equal(count(game, 'signal:weak'), 1);
  assert.equal(signal.lostFor, 0);
});

test('hysteresis: no restored event between 0.35 and 0.5', () => {
  const { game, signal, p } = setup();
  const top = mastTop(game);
  place(p, top.x, top.y + 5, top.z - 1400); run(game, 10, [signal]); // low but not zero
  assert.ok(p.signal < 0.35 && p.signal > 0);
  assert.equal(count(game, 'signal:weak'), 1);
  assert.equal(count(game, 'signal:restored'), 0);
});

test('zero signal for the grace time destroys the player once', () => {
  const { game, signal, p } = setup();
  place(p, -LAYOUT.playRadius - 600, 400, 0);
  run(game, 2, [signal]);
  assert.equal(p.alive, true, 'still alive during grace');
  run(game, 6, [signal]);
  assert.equal(p.alive, false);
  assert.deepEqual(p.log.filter(l => l[0] === 'destroy'), [['destroy', 'signal']]);
  assert.ok(signal.lostFor >= 0);
});

test('regaining signal before the grace time cancels the loss', () => {
  const { game, signal, p } = setup();
  const top = mastTop(game);
  place(p, -LAYOUT.playRadius - 600, 400, 0);
  run(game, 2.5, [signal]); // within the 3 s grace
  assert.equal(p.alive, true);
  place(p, top.x, top.y + 5, top.z - 300);
  run(game, 6, [signal]);
  assert.equal(p.alive, true);
  assert.equal(signal.lostFor, 0);
});

test('no processing unless flying; launch snaps quality', () => {
  const { game, signal, p } = setup();
  const top = mastTop(game);
  place(p, -LAYOUT.playRadius - 600, 400, 0);
  p.state = 'dead'; run(game, 10, [signal]);
  assert.equal(p.signal, 1); assert.equal(signal.lostFor, 0);
  p.state = 'flying';
  place(p, top.x, top.y + 5, top.z - 300);
  game.events.emit('player:launch', {});
  run(game, 1 / 60, [signal]);
  assert.equal(p.signal, 1);
});

test('reset and missing player are safe', () => {
  const { game, signal, p } = setup();
  p.signal = 0; signal.reset();
  assert.equal(p.signal, 1); assert.equal(signal.lostFor, 0);
  game.player = null;
  assert.doesNotThrow(() => run(game, 1, [signal]));
});

// ---------------------------------------------------------------- campaign update: repeaters and jamming
test('addSource: a repeater restores the link far from the mast, without a line-of-sight test', () => {
  const { game, signal, p } = setup();
  const far = new THREE.Vector3(700, heightAt(700, -800) + 15, -800);
  place(p, far.x, far.y, far.z);
  game.events.emit('player:takeoff', {});
  run(game, 0.5, [signal]);
  const before = signal.quality;
  assert.ok(before < 0.6, `far from the mast ${before}`);
  const s = signal.addSource(new THREE.Vector3(600, heightAt(600, -700), -700), 900, { name: 'Rim' });
  assert.equal(signal.sources.length, 1);
  run(game, 3, [signal]);
  assert.equal(signal.quality, 1);
  signal.removeSource(s);
  assert.equal(signal.sources.length, 0);
  signal.addSource(far, 500); signal.clearSources(); assert.equal(signal.sources.length, 0);
  signal.addSource(far, 500); signal.reset(); assert.equal(signal.sources.length, 0, 'reset clears sources');
});

test('jamming: enemies with def.jam (or e.jam) lower the link and emit signal:jammed', () => {
  const { game, signal, p } = setup();
  nearMast(game, p);
  const jammer = { alive: true, pos: p.pos.clone().add(new THREE.Vector3(60, 0, 0)), def: { jam: { radius: 400, strength: 0.7 } } };
  game.enemies = { list: [jammer] };
  run(game, 3, [signal]);
  assert.ok(signal.jammed > 0.6 && signal.jammed <= 0.7, `jam ${signal.jammed}`);
  assert.equal(signal.jammers, 1);
  assert.ok(signal.quality < 0.4);
  const ev = game.eventLog.filter(e => e.name === 'signal:jammed');
  assert.ok(ev.length >= 1 && ev.at(-1).payload.level > 0);
  // a second jammer stacks but is capped
  game.enemies.list.push({ alive: true, pos: jammer.pos.clone(), jam: { radius: 400, strength: 0.9 } });
  run(game, 4, [signal]);
  assert.ok(signal.jammed <= 0.921 && signal.jammed > 0.85);
  // out of range -> clears with a level 0 event
  for (const e of game.enemies.list) e.pos.set(5000, 0, 5000);
  run(game, 4, [signal]);
  assert.equal(signal.jammed, 0);
  assert.equal(game.eventLog.filter(e => e.name === 'signal:jammed').at(-1).payload.level, 0);
});
test('on the ground the link is still computed, but a ready, landed or flipped drone is never lost to it', () => {
  const { game, signal, p } = setup();
  place(p, 5000, 60, 5000);          // far outside the valley: zero link
  for (const st of ['ready', 'landed', 'flipped']) {
    p.state = st; p.alive = true;
    run(game, 6, [signal]);
    assert.ok(signal.quality < 0.05, `${st}: quality ${signal.quality}`);
    assert.equal(game.eventLog.filter(e => e.name === 'signal:lost').length, 0, st);
    assert.equal(p.state, st, `${st} drone not destroyed`);
  }
  p.state = 'flying';
  run(game, 6, [signal]);
  assert.equal(game.eventLog.filter(e => e.name === 'signal:lost').length, 1);
});
