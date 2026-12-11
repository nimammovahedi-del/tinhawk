import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPower } from '../../src/world/power.js';

const bus = () => { const h = []; return { on: (n, f) => { h.push([n, f]); return () => {}; }, emit: (n, p) => h.filter(x => x[0] === n).forEach(x => x[1](p)) }; };

test('power: powercut darkens, powerrestored flickers back, missing fields are tolerated', () => {
  const events = bus(), p = createPower({ events });
  p.update(0.1); assert.equal(p.state.level, 1);
  events.emit('mission:event', { id: 'powercut', lights: false, searchlights: false });
  p.update(0.1); assert.equal(p.state.level, 0); assert.equal(p.state.searchLevel, 0);
  events.emit('mission:event', { id: 'powerrestored' });
  let seenLow = false; for (let i = 0; i < 40; i++) { p.update(0.02); if (p.state.level < 1) seenLow = true; }
  assert.ok(seenLow, 'flickers on restore');
  for (let i = 0; i < 60; i++) p.update(0.05);
  assert.equal(p.state.level, 1); assert.equal(p.state.searchLevel, 1);
  events.emit('mission:event', { data: { id: 'powercut' } }); p.update(0.1); assert.equal(p.state.level, 0);
  events.emit('mission:event', null); events.emit('mission:event', { id: 'gate' }); p.update(0.1); assert.equal(p.state.level, 0);
  assert.doesNotThrow(() => createPower({}).update(0.1));
});
