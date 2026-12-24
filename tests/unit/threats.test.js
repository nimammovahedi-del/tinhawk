// The Enemy drones page (src/ui/threats.js): every enemy type is there once, with numbers that can be shown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THREATS, threatName, threatStats, threatSize, threatSeen } from '../../src/ui/threats.js';
import { MODEL_TYPES, BEACONS } from '../../src/enemies/models.js';

test('every enemy type has one entry, with its own beacon colour', () => {
  assert.deepEqual(THREATS.map(t => t.id).sort(), [...MODEL_TYPES].sort());
  for (const t of THREATS) {
    assert.ok(threatName(t) && t.role && t.does && t.beat && t.light[1], t.id);
    assert.equal(t.light[0], BEACONS[t.id].a, t.id + ' light');
  }
});
test('the numbers read cleanly and the bars stay in range', () => {
  for (const t of THREATS) {
    const s = threatStats(t);
    assert.equal(s.length, 5);
    for (const x of s) { assert.ok(x.rel >= 0 && x.rel <= 1, t.id + ' ' + x.label); assert.ok(!/NaN|undefined/.test(x.text), t.id + ' ' + x.label); }
    assert.ok(threatSize(t) > 0);
  }
  const of = id => THREATS.find(t => t.id === id);
  assert.equal(threatStats(of('longbow'))[3].label, 'Damage per bomb');
  assert.equal(threatSeen(of('delta')), 'Long Watch from wave 3');
  assert.equal(threatSeen(of('courier')), 'Missions and challenges');
});
