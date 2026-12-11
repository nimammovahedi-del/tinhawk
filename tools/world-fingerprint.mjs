// Fingerprint of a generated map, to prove a refactor leaves it unchanged.
//   node tools/world-fingerprint.mjs            (the default map, the valley)
//   TINHAWK_MAP=coast node tools/world-fingerprint.mjs
// Hashes: terrain height samples on a 25 m grid plus the raw height grid, every site / pad / bridge
// value in the layout, every target, the plan (roads, decor, vehicles, vegetation, routes...) and the
// obstacle list, then prints one line per part and a total.
import { createHash } from 'node:crypto';
import { LAYOUT } from '../src/world/layout.js';
import { heightAt, heights } from '../src/world/terrain.js';
import { createTargets, createExtraTargets, createPads } from '../src/world/targets.js';
import { createPlan } from '../src/world/plan.js';
import { publishRoutes } from '../src/world/actors.js';
import { createObstacles } from '../src/world/obstacles.js';

const r = v => typeof v === 'number' ? Math.round(v * 1000) / 1000 : v;
const canon = v => JSON.stringify(v, (k, x) => {
  if (typeof x === 'number') return r(x);
  if (typeof x === 'function') return undefined;
  if (x && x.isVector3) return [r(x.x), r(x.y), r(x.z)];
  return x;
});
const H = s => createHash('sha256').update(s).digest('hex').slice(0, 16);
const parts = {};
// terrain
{ const s = []; for (let x = -2200; x <= 2200; x += 25) for (let z = -2200; z <= 2200; z += 25) s.push(r(heightAt(x, z))); parts.heightSamples = H(s.join(',')); }
parts.heightGrid = H(Buffer.from(heights.buffer));
parts.layout = H(canon(LAYOUT));
const targets = createTargets(), extra = createExtraTargets(), pads = createPads();
parts.targets = H(canon(targets.map(t => ({ ...t }))));
parts.extraTargets = H(canon(extra.map(t => ({ ...t }))));
parts.pads = H(canon(pads));
const all = [...targets, ...extra];
const plan = createPlan(all, pads);
const counts = {};
for (const [k, v] of Object.entries(plan)) if (Array.isArray(v)) counts[k] = v.length;
for (const [k, v] of Object.entries(plan.veg)) counts['veg.' + k] = v.length;
for (const k of ['roads', 'decor', 'vehicles', 'lamps', 'veg', 'power', 'turbines', 'beacons', 'routeData', 'yards', 'steads', 'sites', 'water', 'bridge', 'passGate', 'footbridge', 'farmYard', 'tracks', 'chimneys', 'flags', 'windsocks', 'searchlights', 'fenceRuns', 'pipes', 'ponds'])
  parts['plan.' + k] = H(canon(plan[k]));
const world = {};
publishRoutes(world, plan);
parts.routes = H(canon(world.routes));
parts.landmarks = H(canon(world.landmarks));
const game = { world: { allTargets: all, targets } };
const obs = createObstacles(game, plan);
parts.obstacles = H(canon(obs.list.map(o => [o.kind, o.x, o.z, o.r, o.y0, o.y1, o.soft])));
for (const [k, v] of Object.entries(parts)) console.log(k.padEnd(18), v);
console.log('counts', JSON.stringify({ targets: targets.length, extra: extra.length, pads: pads.length, obstacles: obs.list.length, ...counts }));
console.log('TOTAL'.padEnd(18), H(Object.values(parts).join('|')));
