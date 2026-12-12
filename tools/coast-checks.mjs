// Flyability checks on the coast map (run with TINHAWK_MAP=coast): the sea-arch passage, the gap under Sallow
// Creek Bridge, and the convoy / east / river routes at runner height against the static obstacles and terrain.
import { LAYOUT, MAP } from '../src/world/layout.js';
import { heightAt } from '../src/world/terrain.js';
import { createTargets, createExtraTargets, createPads } from '../src/world/targets.js';
import { createPlan } from '../src/world/plan.js';
import { createObstacles } from '../src/world/obstacles.js';
const targets = createTargets(), extra = createExtraTargets(), pads = createPads(), plan = createPlan(targets, pads);
const game = { world: { targets, allTargets: [...targets, ...extra] } };
const obs = createObstacles(game, plan);
const list = obs.list || obs.all || obs.items || []; if (!list.length) throw new Error('no obstacle list: ' + Object.keys(obs));
const hits = (x, y, z, pad = 0.9) => { const out = []; for (const o of list) if (Math.abs(o.x - x) < o.r + pad && Math.abs(o.z - z) < o.r + pad && Math.hypot(o.x - x, o.z - z) < o.r + pad && y > o.y0 - pad && y < o.y1 + pad) out.push(o.kind); if (heightAt(x, z) > y - pad) out.push('terrain'); return out; };
const F = MAP.features, A = F.ARCH, [ax, az] = A.a, [bx, bz] = A.b, L = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / L, uz = (bz - az) / L, mx = (ax + bx) / 2, mz = (az + bz) / 2;
// arch: for each u, the clear height band along the whole passage (v -45..45)
const arch = [];
for (let u = -16; u <= 16; u += 2) { let lo = 99, hi = -99; for (let y = 1; y <= 26; y += 1) { let clear = true; for (let v = -45; v <= 45; v += 1.5) if (hits(mx + ux * u + uz * v, y, mz + uz * u - ux * v, 0).length) { clear = false; break; } if (clear) { lo = Math.min(lo, y); hi = Math.max(hi, y); } } arch.push([u, lo === 99 ? null : lo, hi === -99 ? null : hi]); }
// bridge: clear box under the middle span along the creek (z 225..275), x 690..734
const B = LAYOUT.bridge, br = [];
for (let x = B.x - 26; x <= B.x + 26; x += 2) { let hi = -99, lo = 99; for (let y = 1; y <= 12; y += 0.5) { let clear = true; for (let z = B.z - 30; z <= B.z + 30; z += 1.5) if (hits(x, y, z, 0).length) { clear = false; break; } if (clear) { lo = Math.min(lo, y); hi = Math.max(hi, y); } } br.push([x, lo === 99 ? null : lo, hi === -99 ? null : hi]); }
// routes at runner height (surface + 9 along convoy and east, the route's own y on the river)
const rd = plan.routeData, bad = {};
const walk = (name, pts, yOf) => { bad[name] = []; for (let i = 1; i < pts.length; i++) { const [x0, z0] = pts[i - 1], [x1, z1] = pts[i], n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 2); for (let k = 0; k < n; k++) { const t = k / n, x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t; if (Math.hypot(x, z) > LAYOUT.playRadius) continue; const y = yOf(x, z, pts[i - 1], pts[i], t); const h = hits(x, y, z, 0.6).filter(k => k !== 'bridgeDeck' && k !== 'bridgePier' || true); if (h.length) bad[name].push([Math.round(x), Math.round(y), Math.round(z), [...new Set(h)].join('+')]); } } };
const surf = (x, z) => Math.max(heightAt(x, z), 0);
walk('convoy', rd.convoy, (x, z) => plan.roadY(x, z) + 9);
walk('east', rd.east, (x, z) => plan.roadY(x, z) + 9);
walk('river', rd.river, (x, z, a, b, t) => a[2] + (b[2] - a[2]) * t);
const bridgeHits = Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, v.filter(p => Math.abs(p[2] - B.z) < 30 && Math.abs(p[0] - B.x) < 90)]));
console.log(JSON.stringify({ arch, bridge: br, routeHits: Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, v.length])), samples: Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, v.slice(0, 6)])), bridgeHits }, null, 0));
