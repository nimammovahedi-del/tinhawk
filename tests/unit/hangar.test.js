// Hangar: airframe multipliers go on at mission start and come off after, the standard airframe changes nothing,
// selection is validated, the unlock rule follows the first mission, and the card numbers match the flight model.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { TUNING } from '../../src/config.js';
import { createFlight, FLIGHT, PHYS } from '../../src/player/flight.js';
import '../../src/player/player.js';
import '../../src/systems/battery.js';
import '../../src/combat/combat.js';
import { createHangar, AIRFRAMES, DEFAULT_AIRFRAME, UNLOCK_ALL_FOR_TESTING, validAirframe, airframeStats, compareAirframes, BASE_REF } from '../../src/systems/hangar.js';
import { UNLOCK_ALL_FOR_TESTING as SWITCH } from '../../src/core/testing.js';
import '../../src/missions/pack2.js';
import '../../src/missions/challenges.js';
import { createCampaign } from '../../src/missions/campaign.js';

const snapshot = () => JSON.parse(JSON.stringify(TUNING));
const fakeCampaign = done => ({ list: () => [{ id: 'm1', done }, { id: 'm2', done: false }] });
const makeGame = (over = {}) => ({ settings: {}, events: { emit() {} }, campaign: fakeCampaign(false), ...over });

function diff(a, b) {
  const out = {};
  for (const s in a) for (const k in a[s]) if (!Object.is(a[s][k], b[s]?.[k])) out[s + '.' + k] = [a[s][k], b[s][k]];
  return out;
}

test('every airframe is distinct, named, described and only touches numeric tuning values that exist', () => {
  assert.equal(AIRFRAMES.length, 8);
  assert.equal(AIRFRAMES[0].id, DEFAULT_AIRFRAME);
  assert.deepEqual(AIRFRAMES[0].mods, {}, 'the standard airframe has no multipliers');
  const names = new Set(AIRFRAMES.map(a => a.name));
  assert.equal(names.size, 8);
  for (const a of AIRFRAMES) {
    assert.ok(a.name && a.name.length <= 10 && a.description.length > 20 && a.description.length < 150, a.id);
    for (const path in a.mods) {
      const [s, k] = path.split('.');
      assert.equal(typeof TUNING[s]?.[k], 'number', `${a.id}: ${path} is a tuning value`);
      assert.ok(a.mods[path] > 0.3 && a.mods[path] < 3 && a.mods[path] !== 1, `${a.id}: ${path} is a sane multiplier`);
    }
  }
});

test('the standard airframe changes no tuning value at all', () => {
  const before = snapshot();
  const g = makeGame();
  const h = createHangar(g, { unlockAll: true });
  assert.equal(h.selected, 'standard');
  h.apply(g);
  assert.equal(h.active, 'standard');
  assert.deepEqual(diff(before, snapshot()), {});
  assert.deepEqual(snapshot(), before);
  h.reset(g);
  assert.deepEqual(snapshot(), before);
  assert.equal(h.active, null);
});

test('each other airframe changes exactly its listed values, and reset restores them all', () => {
  const before = snapshot();
  for (const a of AIRFRAMES.slice(1)) {
    const g = makeGame();
    const h = createHangar(g, { unlockAll: true, save() {} });
    assert.ok(h.select(a.id));
    h.apply(g);
    const d = diff(before, snapshot());
    assert.deepEqual(Object.keys(d).sort(), Object.keys(a.mods).sort(), `${a.id} touches exactly its list`);
    for (const path in a.mods) {
      const [s, k] = path.split('.');
      assert.ok(Math.abs(TUNING[s][k] - before[s][k] * a.mods[path]) < 1e-9, `${a.id}: ${path}`);
    }
    h.apply(g);                                       // a second start never stacks the multipliers
    for (const path in a.mods) { const [s, k] = path.split('.'); assert.ok(Math.abs(TUNING[s][k] - before[s][k] * a.mods[path]) < 1e-9, `${a.id}: ${path} not stacked`); }
    h.reset(g);
    assert.deepEqual(snapshot(), before, `${a.id}: reset restores every value`);
  }
  // switching airframes between missions leaves nothing of the previous one
  const g = makeGame(); const h = createHangar(g, { unlockAll: true, save() {} });
  h.select('heavy'); h.apply(g); h.select('light'); h.apply(g);
  assert.deepEqual(Object.keys(diff(before, snapshot())).sort(), Object.keys(AIRFRAMES.find(a => a.id === 'light').mods).sort());
  h.reset(g); h.reset(g);
  assert.deepEqual(snapshot(), before);
});

test('selection is validated: unknown ids fall back to the standard, select() refuses bad ids', () => {
  assert.equal(validAirframe('heavy'), 'heavy');
  for (const bad of ['nope', '', null, undefined, 42, {}, '__proto__', 'constructor', 'HEAVY']) assert.equal(validAirframe(bad), 'standard', String(bad));
  const g = makeGame({ settings: { airframe: 'warp-drive' } });
  const h = createHangar(g, { unlockAll: true, save() {} });
  assert.equal(g.settings.airframe, 'standard', 'a bad saved id is replaced on load');
  assert.equal(h.selected, 'standard');
  assert.equal(h.select('nope'), false);
  assert.equal(h.selected, 'standard');
  let saved = null;
  const h2 = createHangar(makeGame({ settings: { airframe: 'endurance' } }), { unlockAll: true, save: id => { saved = id; } });
  assert.equal(h2.selected, 'endurance', 'a good saved id is kept');
  assert.ok(h2.select('light'));
  assert.equal(saved, 'light');
  assert.equal(h2.selected, 'light');
  // without a save hook the choice goes to main.js as a setting
  const sent = []; const g3 = makeGame({ events: { emit: (n, p) => sent.push([n, p]) } });
  createHangar(g3, { unlockAll: true }).select('heavy');
  assert.deepEqual(sent, [['ui:setting', { key: 'airframe', value: 'heavy' }]]);
  assert.equal(g3.settings.airframe, 'heavy');
});

test('unlock rule: the switch opens everything; with it off the others need the first mission completed', () => {
  assert.equal(UNLOCK_ALL_FOR_TESTING, true, 'testing switch is on for now (flip to false to apply the rule)');
  const on = createHangar(makeGame(), { unlockAll: true });
  for (const a of AIRFRAMES) assert.ok(on.isUnlocked(a.id), a.id);
  assert.equal(on.isUnlocked('nope'), false);

  const g = makeGame({ settings: { airframe: 'heavy' } });
  const off = createHangar(g, { unlockAll: false, save() {} });
  assert.ok(off.isUnlocked('standard'));
  for (const a of AIRFRAMES.slice(1)) assert.equal(off.isUnlocked(a.id), false, a.id + ' locked before mission 1');
  assert.equal(off.selected, 'standard', 'a saved but locked airframe flies as the standard');
  assert.equal(off.select('light'), false);
  const before = snapshot(); off.apply(g); assert.deepEqual(snapshot(), before, 'locked choice applies nothing'); off.reset(g);
  assert.ok(off.list().every(a => a.unlocked === (a.id === 'standard')));

  g.campaign = fakeCampaign(true);                    // mission 1 completed
  for (const a of AIRFRAMES) assert.ok(off.isUnlocked(a.id), a.id + ' open after mission 1');
  assert.equal(off.selected, 'heavy', 'the saved choice is honoured once unlocked');
  assert.ok(off.select('endurance'));

  // ?hangar=locked overrides the switch, ?hangar=open opens everything
  const q = v => ({ get: k => (k === 'hangar' ? v : null) });
  assert.equal(createHangar(makeGame(), { query: q('locked') }).isUnlocked('light'), false);
  assert.equal(createHangar(makeGame(), { query: q('open') }).isUnlocked('light'), true);
  assert.equal(createHangar(makeGame(), { query: q(null) }).isUnlocked('light'), UNLOCK_ALL_FOR_TESTING);
});

test('stats are relative to the standard: the standard is all ones, trade-offs point the right way', () => {
  const s = id => Object.fromEntries(airframeStats(id).map(r => [r.key, r.rel]));
  const std = s('standard');
  for (const k in std) assert.equal(std[k], 1, k);
  const L = s('light'), H = s('heavy'), E = s('endurance');
  assert.ok(L.speed > 1 && L.boost > 1 && L.hull < 1 && L.battery < 1 && L.agility > 1);
  assert.ok(H.hull > 1 && H.ram > 1 && H.armour > 1 && H.speed < 1 && H.agility < 1 && H.battery < 1);
  assert.ok(E.battery > 1 && E.pit > 1 && E.speed < 1 && E.hull === 1);
  for (const id of ['standard', 'light', 'heavy', 'endurance']) for (const r of airframeStats(id)) assert.ok(r.label && r.text && Number.isFinite(r.rel), id + ' ' + r.key);
});

test('the speed, boost, turn and flight-time numbers on the cards match the flight and battery models', () => {
  const deep = () => -5000, dt = 1 / 120, env = { power: 0.93 };
  const mk = () => { const f = createFlight({ heightAt: deep }); f.reset({ pos: new THREE.Vector3(0, 300, 0), yaw: 0, pitch: 0 }); return f; };
  function measure() {
    const P = TUNING.physics, B = TUNING.battery; let amps = 0, na = 0;
    let f = mk(); for (let i = 0; i < 20 / dt; i++) { f.step(dt, { forward: 1 }, env); if (i > 10 / dt) { const thr = Math.max(0, f.thrustAccel / (P.thrustToWeight * P.gravity)); amps += (B.idleAmps + (B.fullAmps - B.idleAmps) * thr ** 1.5 + B.airAmps * (f.airspeed / 40) ** 3) * f.drainMul; na++; } }
    const cruise = Math.hypot(f.vel.x, f.vel.z), flightMin = 60 * B.capacityMah / 1000 / (amps / na);
    f = mk(); for (let i = 0; i < 20 / dt; i++) { f.boostCharge = 1; f.step(dt, { forward: 1, boost: true }, env); } const boost = Math.hypot(f.vel.x, f.vel.z);
    f = mk(); for (let i = 0; i < 15 / dt; i++) f.step(dt, { forward: 1 }, env);
    let turned = 0, prev = Math.atan2(-f.vel.x, -f.vel.z), t = 0, vs = 0;
    while (turned < Math.PI && t < 20) {
      f.step(dt, { forward: 1, lookYaw: -0.05 }, env); t += dt;
      const a = Math.atan2(-f.vel.x, -f.vel.z); let d = a - prev; if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI;
      turned += Math.abs(d); prev = a; vs += Math.hypot(f.vel.x, f.vel.z) * dt;
    }
    return { cruise, boost, lateral: (vs / t) * Math.PI / t, flightMin };
  }
  const before = snapshot();
  const base = measure();
  assert.ok(Math.abs(base.flightMin - AIRFRAMES[0].perf.flightMin) / AIRFRAMES[0].perf.flightMin < 0.05, 'standard flight time ' + base.flightMin.toFixed(2));
  for (const a of AIRFRAMES.slice(1)) {
    const g = makeGame(); const h = createHangar(g, { unlockAll: true, save() {} });
    h.select(a.id); h.apply(g);
    const m = measure();
    h.reset(g);
    for (const k of ['cruise', 'boost', 'lateral']) {
      const rel = m[k] / base[k];
      assert.ok(Math.abs(rel - a.perf[k]) < 0.03, `${a.id} ${k}: measured x${rel.toFixed(3)}, card says x${a.perf[k]}`);
    }
    assert.ok(Math.abs(m.flightMin - a.perf.flightMin) / a.perf.flightMin < 0.05, `${a.id} flight time: measured ${m.flightMin.toFixed(2)} min, card says ${a.perf.flightMin}`);
  }
  assert.deepEqual(snapshot(), before);
  assert.equal(FLIGHT.cruiseSpeed, 38); assert.equal(FLIGHT.boostSpeed, 60); assert.equal(PHYS.boostPropSpeed, 125);
});

test('comparison view: every stat row has all eight airframes with real units and a best mark', () => {
  const rows = compareAirframes();
  assert.deepEqual(rows.map(r => r.key), ['speed', 'boost', 'agility', 'radius', 'hull', 'ram', 'armour', 'battery', 'pit', 'special']);
  for (const r of rows) {
    assert.equal(r.cells.length, 8);
    if (r.key === 'special') { assert.ok(r.cells.every(c => !c.best && c.text.length > 4 && c.text.length < 48), 'special texts'); continue; }
    assert.ok(r.cells.some(c => c.best), r.key + ' has a best');
    for (const c of r.cells) assert.ok(/\d|^never$/.test(c.text), r.key + ' ' + c.id + ' ' + c.text);
  }
  const best = k => rows.find(r => r.key === k).cells.filter(c => c.best).map(c => c.id);
  assert.deepEqual(best('speed'), ['sprint']); assert.deepEqual(best('boost'), ['sprint']); assert.deepEqual(best('hull'), ['hex']); assert.deepEqual(best('ram'), ['heavy']);
  assert.deepEqual(best('armour'), ['heavy']); assert.deepEqual(best('battery'), ['wing']); assert.deepEqual(best('pit'), ['endurance']); assert.deepEqual(best('radius'), ['micro']);
  for (const a of AIRFRAMES) assert.ok(a.bestFor && a.bestFor.length < 70, a.id + ' best-for line');
});

test('the armour reference matches the armoured raider', async () => {
  const types = await import('../../src/enemies/types.js');
  const defs = types.ENEMY_TYPES || types.TYPES || types.default || types;
  const heavy = defs.heavy || Object.values(defs).find(d => d && d.armorSpeed);
  assert.equal(heavy.armorSpeed, BASE_REF.armourSpeed);
});

test('one testing switch: hangar and campaign share it; it opens everything without marking progress', () => {
  assert.equal(SWITCH, UNLOCK_ALL_FOR_TESTING);
  const store = new Map(), storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const open = createCampaign({ storage, unlockAll: true });
  assert.ok(open.list(1).every(m => m.unlocked) && open.list(2).every(m => m.unlocked) && open.challenges().every(c => c.unlocked));
  assert.ok(open.packs().every(p => p.unlocked));
  assert.ok(open.list(1).every(m => !m.done) && open.list(2).every(m => !m.done), 'nothing is marked completed');
  assert.ok(open.list(1)[1].ruleLocked && open.list(2)[0].ruleLocked && open.challenges()[0].ruleLocked, 'the real rule is still reported');
  assert.equal(store.size, 0, 'saved progress untouched');
  const real = createCampaign({ storage, unlockAll: false });
  assert.equal(real.isUnlocked('m2'), false); assert.equal(real.packs()[1].unlocked, false); assert.equal(real.challenges()[0].unlocked, false);
  assert.ok(real.isUnlocked('m1'));
});
