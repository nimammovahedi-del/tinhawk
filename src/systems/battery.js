// Battery: a lithium pack drained by the real power the motors use.
//
//   amps     = idle + (full - idle) * thrust^1.5 + air * (airspeed / 40)^3     (thrust = fraction of max static)
//   mAh used integrates amps; level = 1 - used / capacity
//   voltage  = open-circuit cell voltage(level) - amps * cellR * (1 + age * (1 - level))   (loaded, per cell)
//   power    = clamp((voltage / 4.2)^2 / powerRef, powerFloor, 1)   -> env.power: a sagging pack feels mushy
//   sag      = 1 - power
// Drains only while the motors are armed. Recharges while the drone is landed on an active pad (a pit stop),
// faster after a butter landing (player.pitMult). A fresh drone (player:ready) gets a full pack.
//
// Keeps the old interface: game.player.battery (0..1), battery.level, battery.drainRate (fraction / s),
// battery:low / battery:critical once per pack, destroy('battery') when empty.
import { registerTuning, TUNING } from '../config.js';
import { clamp, clamp01 } from '../core/math.js';

const T = registerTuning('battery', {
  capacityMah: 2700,       // pack capacity (x capacityScale)
  cells: 6,
  idleAmps: 1.5,           // armed, motors idling
  fullAmps: 100,           // full static thrust
  airAmps: 22,             // extra at 40 m/s airspeed (aerodynamic power, grows with v^3)
  defaultThrottle: 0.5,    // used when the player exposes no flight thrust
  cellR: 0.0036,           // ohm-equivalent per cell: 110 A sags about 0.4 V on a fresh pack
  sagAge: 0.8,             // internal resistance grows as the pack empties
  powerRef: 0.95,          // (V / 4.2)^2 that counts as full rated thrust: a hard punch on a fresh pack sags a little
  powerFloor: 0.6,
  killRecharge: 0.05,      // fraction gained per player kill
  pitTime: 10,             // s from empty to full on a pad (30% to full: 7 s; 4.7 s after a butter landing)
  lowLevel: 0.25,
  criticalLevel: 0.10,
}, {
  capacityMah: { min: 300, max: 8000, step: 50 }, cells: { min: 1, max: 12, step: 1 },
  idleAmps: { min: 0, max: 10, step: 0.1 }, fullAmps: { min: 10, max: 300, step: 1 }, airAmps: { min: 0, max: 100, step: 0.5 },
  defaultThrottle: { min: 0, max: 1, step: 0.05 }, cellR: { min: 0, max: 0.02, step: 0.0001 }, sagAge: { min: 0, max: 3, step: 0.05 },
  powerRef: { min: 0.5, max: 1, step: 0.01 }, powerFloor: { min: 0.2, max: 1, step: 0.01 },
  killRecharge: { min: 0, max: 0.3, step: 0.005 }, pitTime: { min: 1, max: 60, step: 0.5 },
  lowLevel: { min: 0.05, max: 0.9, step: 0.01 }, criticalLevel: { min: 0.01, max: 0.5, step: 0.01 },
});

/** Open-circuit cell voltage for a charge level 0..1 (a LiPo-like curve with a plateau). */
export function cellOCV(level) {
  const L = clamp01(level);
  const pts = [[0, 3.3], [0.05, 3.5], [0.1, 3.6], [0.2, 3.7], [0.5, 3.8], [0.8, 3.97], [1, 4.2]];
  for (let i = 1; i < pts.length; i++) {
    if (L <= pts[i][0]) { const [a, va] = pts[i - 1], [b, vb] = pts[i]; return va + (vb - va) * (L - a) / (b - a); }
  }
  return 4.2;
}

export function createBattery(game) {
  let lowFired = false, critFired = false, depleted = false;

  const battery = {
    update, reset, level: 1, drainRate: 0,
    capacityScale: 1,
    voltage: 4.2, amps: 0, mah: 0, sag: 0, power: 1, charging: false,
    get capacity() { return T.capacityMah * Math.max(0.05, battery.capacityScale); },
  };

  function setLevel(v) {
    battery.level = clamp01(v);
    battery.mah = (1 - battery.level) * battery.capacity;
    if (game.player) game.player.battery = battery.level;
  }
  function refill() {
    lowFired = critFired = depleted = false;
    battery.amps = 0;
    setLevel(1);
    electrics(0);
  }
  function electrics(amps) {
    const r = T.cellR * (1 + T.sagAge * (1 - battery.level));
    battery.voltage = Math.max(2.8, cellOCV(battery.level) - amps * r);
    const v = battery.voltage / 4.2;
    battery.power = clamp((v * v) / T.powerRef, T.powerFloor, 1);
    battery.sag = 1 - battery.power;
  }

  game.events.on('player:ready', refill);
  game.events.on('enemy:killed', ev => {
    if (!ev || !ev.byPlayer) return;
    const p = game.player;
    if (!p || !(p.state === 'flying' || p.state === 'launching')) return;
    if (p.battery !== undefined) battery.level = p.battery;
    setLevel(battery.level + T.killRecharge);
  });

  function update(dt) {
    const p = game.player;
    if (!p) return;
    if (game.state && game.state !== 'playing') return;
    if (typeof p.battery === 'number') battery.level = p.battery;
    const f = p.flight;
    const airborne = p.state === 'flying' || p.state === 'launching';
    const armed = f && typeof f.armed === 'boolean' ? f.armed && p.alive !== false && p.state !== 'dead' : airborne;

    // pit stop: landed on an active pad
    battery.charging = p.state === 'landed' && !!p.onPad && battery.level < 1;
    if (battery.charging) {
      const k = (p.pitMult || 1) / Math.max(0.5, T.pitTime);
      setLevel(battery.level + k * dt);
      if (battery.level > T.lowLevel + 0.05) lowFired = false;
      if (battery.level > T.criticalLevel + 0.05) critFired = false;
      depleted = false;
    }

    if (!armed) { battery.drainRate = 0; battery.amps = 0; electrics(0); return; }

    // motor current from the real thrust
    const P = TUNING.physics || {};
    let thr;
    if (f && typeof f.thrustAccel === 'number') thr = Math.max(0, f.thrustAccel / ((P.thrustToWeight ?? 5) * (P.gravity ?? 9.81)));
    else thr = f && typeof f.throttle === 'number' ? clamp01(f.throttle) : T.defaultThrottle;
    const air = f && typeof f.airspeed === 'number' ? f.airspeed : (f?.speed ?? p.speed ?? 0);
    let amps = T.idleAmps + (T.fullAmps - T.idleAmps) * Math.pow(thr, 1.5) + T.airAmps * Math.pow(air / 40, 3);
    if (p.boosting && !(f && typeof f.thrustAccel === 'number')) amps *= 1.6;   // stand-ins without a thrust model
    if (f && typeof f.drainMul === 'number' && f.drainMul !== 1) amps *= f.drainMul;   // airframe trait: a flying wing glides (or wallows)
    battery.amps = amps;
    const usedFrac = (amps * dt / 3.6) / battery.capacity;
    battery.drainRate = usedFrac / dt;
    if (!battery.charging) setLevel(battery.level - usedFrac);
    electrics(amps);

    if (!lowFired && battery.level < T.lowLevel) {
      lowFired = true;
      game.events.emit('battery:low', { level: battery.level });
    }
    if (!critFired && battery.level < T.criticalLevel) {
      critFired = true;
      game.events.emit('battery:critical', { level: battery.level });
    }
    if (battery.level <= 0 && !depleted) {
      // latch only once the drone is actually down (retried every frame until it is)
      p.destroy('battery');
      if (!p.alive) depleted = true;
    }
  }

  function reset() {
    battery.capacityScale = 1;
    refill();
    battery.drainRate = 0;
  }

  return battery;
}
