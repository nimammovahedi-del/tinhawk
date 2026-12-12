// Signal coverage of the active map: relay mast (range 1500) plus the map's permanent repeaters (plan.signalSources).
// Usage: TINHAWK_MAP=coast node tools/signal-coverage.mjs   (no line-of-sight, flight at 40 m over the ground)
import { LAYOUT } from '../src/world/layout.js';
import { heightAt } from '../src/world/terrain.js';
import { createTargets, createPads } from '../src/world/targets.js';
import { createPlan } from '../src/world/plan.js';
const targets = createTargets(), plan = createPlan(targets, createPads());
const mast = targets.find(t => t.id === 'relay-mast'), R = LAYOUT.sites.relay;
const src = [{ x: mast ? mast.pos.x : R.x, y: mast ? mast.pos.y + mast.height : heightAt(R.x, R.z) + 62, z: mast ? mast.pos.z : R.z, range: 1500, name: 'relay mast' }];
for (const s of plan.signalSources || []) src.push({ ...s, y: s.y + (s.height ?? 14) });
const ss = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
let n = 0, weak = 0, full = 0, worst = [1, 0, 0]; const weakPts = [];
for (let x = -1350; x <= 1350; x += 25) for (let z = -1350; z <= 1350; z += 25) {
  if (Math.hypot(x, z) > LAYOUT.playRadius) continue; n++;
  const y = Math.max(heightAt(x, z), 0) + 40; let q = 0;
  for (const s of src) q = Math.max(q, 1 - ss(s.range * 0.55, s.range, Math.hypot(x - s.x, y - s.y, z - s.z)));
  if (q < 0.35) { weak++; if (weakPts.length < 8) weakPts.push([x, z, +q.toFixed(2)]); } if (q > 0.95) full++; if (q < worst[0]) worst = [+q.toFixed(3), x, z];
}
console.log(JSON.stringify({ sources: src.map(s => ({ name: s.name, x: Math.round(s.x), z: Math.round(s.z), range: s.range })), samples: n, weakPct: +(100 * weak / n).toFixed(1), fullPct: +(100 * full / n).toFixed(1), worst, weakPts }));
