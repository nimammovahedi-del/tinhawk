import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeTestGame, run } from './helpers.js';
import { createDefense } from '../../src/systems/defense.js';
import { TUNING } from '../../src/config.js';
import { heightAt } from '../../src/world/terrain.js';

function setup() {
  const game = makeTestGame();
  const defense = createDefense(game);
  game.systems.defense = defense;
  return { game, defense };
}
const names = game => game.eventLog.map(e => e.name);
const byId = (game, id) => game.world.targets.find(t => t.id === id);
function killSite(game, defense, site, fraction) {
  const list = game.world.targets.filter(t => t.site === site);
  const total = list.reduce((a, t) => a + t.maxHp, 0);
  let dead = 0;
  for (const t of list) {
    if (dead / total >= fraction) break;
    defense.damageTarget(t, t.hp, t.pos, 'test');
    dead += t.maxHp;
  }
}

test('initial integrity is 1 for every site with counts', () => {
  const { game, defense } = setup();
  for (const id of ['village', 'plant', 'relay']) {
    assert.equal(defense.integrity(id), 1);
    assert.equal(defense.sites[id].underAttack, false);
    assert.ok(defense.sites[id].total > 0);
    assert.equal(defense.sites[id].alive, defense.sites[id].total);
  }
  assert.equal(defense.sites.relay.total, 2);
  assert.equal(game.eventLog.length, 0);
});

test('damageTarget reduces hp, emits target:damaged and clamps', () => {
  const { game, defense } = setup();
  const t = byId(game, 'house-1');
  const pos = new THREE.Vector3(1, 2, 3);
  const destroyed = defense.damageTarget(t, 15, pos, 'bomb');
  assert.equal(destroyed, false);
  assert.equal(t.hp, 25);
  const ev = game.eventLog.find(e => e.name === 'target:damaged').payload;
  assert.equal(ev.amount, 15); assert.equal(ev.target, t); assert.equal(ev.source, 'bomb'); assert.equal(ev.pos, pos);
  assert.ok(defense.integrity('village') < 1);
});

test('destroying a target sets alive=false, clamps hp at 0 and emits once', () => {
  const { game, defense } = setup();
  const t = byId(game, 'house-2');
  assert.equal(defense.damageTarget(t, 9999, t.pos, 'x'), true);
  assert.equal(t.hp, 0); assert.equal(t.alive, false);
  assert.equal(game.eventLog.find(e => e.name === 'target:damaged').payload.amount, 40);
  assert.equal(names(game).filter(n => n === 'target:destroyed').length, 1);
  // further damage ignored
  assert.equal(defense.damageTarget(t, 10, t.pos, 'x'), false);
  assert.equal(names(game).filter(n => n === 'target:damaged').length, 1);
  assert.equal(defense.sites.village.alive, defense.sites.village.total - 1);
});

test('ignores zero/negative damage and damage when not playing', () => {
  const { game, defense } = setup();
  const t = byId(game, 'house-3');
  assert.equal(defense.damageTarget(t, 0, t.pos), false);
  assert.equal(defense.damageTarget(t, -5, t.pos), false);
  game.state = 'paused';
  assert.equal(defense.damageTarget(t, 20, t.pos), false);
  defense.damageArea(t.pos, 100, 100, 's');
  game.state = 'gameover';
  defense.damageTarget(t, 20, t.pos);
  assert.equal(t.hp, 40);
  assert.equal(game.eventLog.length, 0);
});

test('underAttack stays true for 4 s after the last hit', () => {
  const { game, defense } = setup();
  const t = byId(game, 'house-1');
  defense.damageTarget(t, 1, t.pos);
  assert.equal(defense.sites.village.underAttack, true);
  assert.equal(defense.sites.plant.underAttack, false);
  run(game, 3.5, [defense]);
  assert.equal(defense.sites.village.underAttack, true);
  defense.damageTarget(t, 1, t.pos); // refresh
  run(game, 3.5, [defense]);
  assert.equal(defense.sites.village.underAttack, true);
  run(game, 1, [defense]);
  assert.equal(defense.sites.village.underAttack, false);
  assert.equal(defense.underAttack, false);
});

test('site:critical fires once per site below 50%', () => {
  const { game, defense } = setup();
  defense.damageTarget(byId(game, 'relay-hut'), 1000, null);
  assert.equal(names(game).filter(n => n === 'site:critical').length, 0);
  const mast = byId(game, 'relay-mast');
  defense.damageTarget(mast, 1000, mast.pos);
  const crit = game.eventLog.filter(e => e.name === 'site:critical');
  assert.equal(crit.length, 1);
  assert.deepEqual(crit[0].payload, { site: 'relay' });
  assert.equal(names(game).filter(n => n === 'site:critical').length, 1);
  assert.equal(names(game).includes('game:over'), false, 'relay never ends the run');
});

test('plant below threshold emits game:over exactly once with reason plant', () => {
  const { game, defense } = setup();
  const T = TUNING.defense;
  for (const t of game.world.targets.filter(t => t.site === 'plant')) {
    defense.damageTarget(t, t.hp, t.pos, 'bomb');
    if (defense.integrity('plant') < T.failIntegrity) break;
  }
  const overs = game.eventLog.filter(e => e.name === 'game:over');
  assert.equal(overs.length, 1);
  assert.equal(overs[0].payload.reason, 'plant');
  assert.ok(defense.integrity('plant') < T.failIntegrity);
  // keep wrecking: still once
  game.state = 'playing';
  for (const t of game.world.targets) defense.damageTarget(t, 1e6, t.pos);
  assert.equal(names(game).filter(n => n === 'game:over').length, 1);
});

test('village below threshold emits game:over with reason village', () => {
  const { game, defense } = setup();
  killSite(game, defense, 'village', 0.7);
  const overs = game.eventLog.filter(e => e.name === 'game:over');
  assert.equal(overs.length, 1);
  assert.equal(overs[0].payload.reason, 'village');
  assert.ok(overs[0].payload.stats);
});

test('game:over threshold is tunable and exact (not fired at or above it)', () => {
  const { game, defense } = setup();
  const T = TUNING.defense;
  const old = T.failIntegrity;
  T.failIntegrity = 0.8;
  try {
    const hall = byId(game, 'plant-hall');
    defense.damageTarget(hall, hall.hp, hall.pos); // ~15% lost
    assert.equal(names(game).includes('game:over'), false);
    const t1 = byId(game, 'plant-tower-1');
    defense.damageTarget(t1, t1.hp, t1.pos);
    assert.equal(names(game).includes('game:over'), true);
  } finally { T.failIntegrity = old; }
});

test('damageArea applies linear falloff and skips targets out of range', () => {
  const { game, defense } = setup();
  const tank = byId(game, 'plant-tank-1');
  const p = tank.pos.clone(); p.y += 2;
  // radius 9, so centre on the tank footprint edge + distance
  p.x += tank.radius + 10; // 10 m from the edge
  const hits = defense.damageArea(p, 40, 100, 'bomb');
  assert.ok(hits >= 1);
  const lost = tank.maxHp - tank.hp;
  assert.ok(Math.abs(lost - 100 * (1 - 10 / 40)) < 0.5, `lost ${lost}`);
  // far away target untouched
  assert.equal(byId(game, 'relay-mast').hp, 180);
  // zero distance gets the full amount
  const house = byId(game, 'house-4');
  defense.damageArea(new THREE.Vector3(house.pos.x, house.pos.y + 1, house.pos.z), 20, 30, 'b');
  assert.equal(house.hp, 10);
});

test('damageArea can destroy several targets and ignores dead ones', () => {
  const { game, defense } = setup();
  const a = byId(game, 'plant-stack-1'), b = byId(game, 'plant-stack-2');
  const mid = a.pos.clone().add(b.pos).multiplyScalar(0.5); mid.y += 5;
  defense.damageArea(mid, 60, 1000, 'big');
  assert.equal(a.alive, false); assert.equal(b.alive, false);
  const before = game.eventLog.length;
  defense.damageArea(mid, 60, 1000, 'big');
  const again = game.eventLog.slice(before).filter(e => e.name === 'target:destroyed' && (e.payload.target === a || e.payload.target === b));
  assert.equal(again.length, 0);
});

test('reset restores everything and re-arms critical and game over', () => {
  const { game, defense } = setup();
  killSite(game, defense, 'plant', 1);
  assert.ok(names(game).includes('game:over'));
  defense.reset();
  for (const id of ['village', 'plant', 'relay']) assert.equal(defense.integrity(id), 1);
  assert.ok(game.world.targets.every(t => t.alive && t.hp === t.maxHp));
  assert.equal(defense.underAttack, false);
  game.eventLog.length = 0;
  killSite(game, defense, 'plant', 1);
  assert.equal(names(game).filter(n => n === 'game:over').length, 1);
  assert.equal(names(game).filter(n => n === 'site:critical').length, 1);
});

// ---------------------------------------------------------------- campaign update
test('campaign mode: defense never emits game:over, the director decides', () => {
  const { game, defense } = setup();
  game.mode = 'campaign';
  killSite(game, defense, 'plant', 1);
  killSite(game, defense, 'village', 1);
  assert.equal(names(game).includes('game:over'), false);
  assert.ok(names(game).includes('site:critical'));
  assert.ok(defense.integrity('plant') < 0.35);
});

test('dynamic sites: any site id in world.targets appears in defense.sites; addTarget / removeTarget', () => {
  const { game, defense } = setup();
  const truck = { id: 'truck-1', site: 'convoy', kind: 'truck', name: 'Truck 1', pos: new THREE.Vector3(0, 0, 0), radius: 4, height: 4, hp: 100, maxHp: 100, alive: true, weight: 1, mobile: true, vel: new THREE.Vector3() };
  defense.addTarget(truck);
  assert.ok(game.world.targets.includes(truck));
  assert.equal(defense.sites.convoy.total, 1);
  assert.ok(defense.siteIds.includes('convoy'));
  defense.damageTarget(truck, 40, truck.pos);
  assert.equal(defense.integrity('convoy'), 0.6);
  assert.equal(defense.sites.convoy.underAttack, true);
  // mobile targets are hit where they are now
  truck.pos.set(500, heightAt(500, 500), 500);
  defense.damageArea(new THREE.Vector3(500, truck.pos.y + 1, 500), 10, 30, 'bomb');
  assert.equal(truck.hp, 30);
  defense.removeTarget(truck);
  assert.ok(!game.world.targets.includes(truck));
  assert.equal(defense.sites.convoy.total, 0);
  defense.reset();
  assert.equal(defense.sites.convoy, undefined, 'stale mission sites dropped on reset');
  assert.ok(defense.sites.village && defense.sites.plant && defense.sites.relay);
  // an extra site enabled by the world (bridge / farms) is picked up by refresh
  game.world.targets.push({ id: 'b', site: 'bridge', pos: new THREE.Vector3(), radius: 5, height: 5, hp: 10, maxHp: 10, alive: true });
  defense.refresh();
  assert.equal(defense.sites.bridge.total, 1);
  assert.equal(defense.integrity('nowhere'), 1);
});
