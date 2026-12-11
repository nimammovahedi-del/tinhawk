import * as THREE from 'three';
import { makeTestGame } from './helpers.js';
import { createEnemyManager } from '../../src/enemies/manager.js';
import { createCombat } from '../../src/combat/combat.js';
const game = makeTestGame(); const DT = 1/30;
game.systems.defense = { damageTarget() {}, damageArea() {} };
game.enemies = createEnemyManager(game, { seed: 7 }); game.combat = createCombat(game);
const P = game.player; P.pos.set(0, 160, 0); P.vel.set(0, 0, -22);
const h = game.enemies.spawn('hunter', new THREE.Vector3(500, 190, 300));
game.events.on('*', (n, p) => { if (/lock|hunter|ram|bump/.test(n)) console.log(game.time.now.toFixed(2), n, p.reason || '', p.speed?.toFixed?.(1) || ''); });
let last = '';
for (let i = 0; i < 30 * 80; i++) {
  game.time.now += DT; P.prevPos.copy(P.pos); P.pos.addScaledVector(P.vel, DT);
  game.enemies.update(DT); game.combat.update(DT);
  if (h.state !== last || i % 30 === 0) { last = h.state; console.log(game.time.now.toFixed(2), h.state, 'd', h.pos.distanceTo(P.pos).toFixed(0), 'v', h.vel.length().toFixed(1), 'dy', (h.pos.y - P.pos.y).toFixed(0)); }
  if (!h.alive) { console.log('dead'); break; }
}
