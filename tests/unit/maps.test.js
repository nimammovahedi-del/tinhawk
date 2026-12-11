// Map registry and the coast map's data. The active map is chosen once at module load, so the coast's built
// world (terrain grid, targets, plan) is checked in a child process started with TINHAWK_MAP=coast.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { listMaps, getMap, hasMap, DEFAULT_MAP, ACTIVE_MAP_ID, missionMap, missionFitsActiveMap, mapUrl } from '../../src/world/maps/index.js';
import { MAP, LAYOUT } from '../../src/world/layout.js';
import { ENDLESS, MISSIONS } from '../../src/missions/missions.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('registry lists the valley (default) and the coast', () => {
  const maps = listMaps();
  assert.deepEqual(maps.map(m => m.id), ['valley', 'coast']);
  assert.equal(DEFAULT_MAP, 'valley');
  assert.equal(maps.filter(m => m.default).length, 1);
  for (const m of maps) {
    assert.ok(m.name && m.description, m.id + ' has a name and a description');
    assert.deepEqual(m.sites.map(s => s.id).sort(), ['plant', 'relay', 'village'], m.id + ' has the three defended roles');
    assert.ok(m.pads.length >= 3, m.id + ' has home pads');
    assert.ok(getMap(m.id) && hasMap(m.id));
  }
  assert.equal(getMap('nowhere'), null);
  assert.equal(hasMap('nowhere'), false);
});

test('the unit tests run on the valley, unchanged', () => {
  assert.equal(ACTIVE_MAP_ID, 'valley');
  assert.equal(MAP.id, 'valley');
  assert.equal(LAYOUT.sites.village.name, 'Brindle Hollow');
});

test('missions default to the valley, Long Watch plays on any map', () => {
  assert.equal(missionMap(MISSIONS[0]), 'valley');
  assert.equal(missionMap({}), 'valley');
  assert.equal(missionMap(ENDLESS), null);
  assert.ok(missionFitsActiveMap(ENDLESS));
  assert.ok(missionFitsActiveMap(MISSIONS[0]));
  assert.equal(missionFitsActiveMap({ map: 'coast' }), false);
});

test('mapUrl keeps other parameters and drops ?map for the default map', () => {
  assert.equal(mapUrl('coast', 'endless', 'http://x/index.html?theme=A&mission=m1'), 'index.html?theme=A&mission=endless&map=coast');
  assert.equal(mapUrl('valley', null, 'http://x/index.html?map=coast&mission=m1'), 'index.html');
});

test('coast map: sites, pads, routes and structures are sound', () => {
  const script = `
    import { LAYOUT, MAP } from './src/world/layout.js';
    import { heightAt, WATER_LEVEL, inBounds } from './src/world/terrain.js';
    import { createTargets, createExtraTargets, createPads } from './src/world/targets.js';
    import { createPlan } from './src/world/plan.js';
    const targets = createTargets(), pads = createPads(), plan = createPlan(targets, pads);
    const out = { map: MAP.id, water: WATER_LEVEL, sites: {}, pads: [], targets: [], routes: {}, extra: createExtraTargets().length, nan: 0 };
    for (const [id, s] of Object.entries(LAYOUT.sites)) out.sites[id] = { x: s.x, z: s.z, r: s.radius, y: heightAt(s.x, s.z), extra: !!s.extra, name: s.name };
    for (const p of pads) { const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw); let clear = Infinity; for (let a = 6; a <= 60; a += 3) clear = Math.min(clear, p.pos.y + 3 + a * 0.2 - heightAt(p.x + fx * a, p.z + fz * a)); out.pads.push({ id: p.id, y: p.pos.y, slope: Math.abs(heightAt(p.x + 6, p.z) - heightAt(p.x - 6, p.z)) + Math.abs(heightAt(p.x, p.z + 6) - heightAt(p.x, p.z - 6)), clear, r: Math.hypot(p.x, p.z) }); }
    for (const t of targets) out.targets.push({ site: t.site, kind: t.kind, y: t.pos.y, ground: heightAt(t.pos.x, t.pos.z) });
    for (const [k, pts] of Object.entries({ ...plan.routeData, ...plan.routeData.extra })) if (Array.isArray(pts)) out.routes[k] = pts.map(p => [p[0], p[1]]);
    const num = v => { if (typeof v === 'number' && !Number.isFinite(v)) out.nan++; else if (Array.isArray(v)) v.forEach(num); else if (v && typeof v === 'object') Object.values(v).forEach(num); };
    num(plan.decor.map(d => [d.x, d.y, d.z, d.rotY])); num(Object.values(plan.veg)); num(plan.vehicles.map(v => [v.x, v.y, v.z])); num(plan.roads.map(r => r.pts));
    out.kinds = [...new Set(plan.decor.map(d => d.kind))];
    out.playRadius = LAYOUT.playRadius; out.inBounds = Object.values(out.routes).every(r => r.every(([x, z]) => Math.abs(x) < LAYOUT.worldHalf - 50 && Math.abs(z) < LAYOUT.worldHalf - 50) && r.some(([x, z]) => inBounds(x, z)));
    console.log(JSON.stringify(out));`;
  const res = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, env: { ...process.env, TINHAWK_MAP: 'coast' }, encoding: 'utf8' }).trim().split('\n').pop());
  assert.equal(res.map, 'coast');
  // the three defended sites are on dry ground and do not overlap
  const S = Object.entries(res.sites).filter(([, s]) => !s.extra);
  for (const [id, s] of S) assert.ok(s.y > res.water + 2, `${id} (${s.name}) stands above the sea (${s.y.toFixed(1)} m)`);
  for (let i = 0; i < S.length; i++) for (let j = i + 1; j < S.length; j++) {
    const [a, A] = S[i], [b, B] = S[j];
    assert.ok(Math.hypot(A.x - B.x, A.z - B.z) > A.r + B.r, `${a} and ${b} do not overlap`);
  }
  // every target sits on dry ground
  for (const t of res.targets) if (t.kind !== 'bridge') assert.ok(t.ground > res.water + 0.5, `${t.site} ${t.kind} on dry ground (${t.ground.toFixed(1)})`);
  // pads: above water, level, inside the play area, a clear climb-out
  assert.equal(res.pads.length, 6);
  for (const p of res.pads) {
    assert.ok(p.y > res.water + 1.5, `${p.id} above the water (${p.y.toFixed(1)})`);
    assert.ok(p.slope < 1.5, `${p.id} is level (${p.slope.toFixed(2)})`);
    assert.ok(p.r < res.playRadius - 100, `${p.id} inside the play area`);
    assert.ok(p.clear > 0, `${p.id} climb-out clears the ground (${p.clear.toFixed(1)})`);
  }
  // routes inside the world, the named ones present
  assert.ok(res.inBounds, 'all routes on the terrain and through the play area');
  for (const k of ['convoy', 'gorge', 'river', 'east', 'sea', 'headland']) assert.ok(res.routes[k]?.length > 3, `route ${k}`);
  // the harbour kit is there, no NaN anywhere in the plan
  for (const k of ['crane', 'freighter', 'trawler', 'quayWall', 'container', 'seaArch']) assert.ok(res.kinds.includes(k), `decor ${k}`);
  assert.ok(res.targets.some(t => t.kind === 'lighthouse'), 'the lighthouse is a target');
  assert.equal(res.extra, 3, 'three bridge spans');
  assert.equal(res.nan, 0, 'no NaN in the plan');
});
