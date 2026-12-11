// Battery: drains while flying, recharges slightly on ram kills, refills on launch.
import { registerTuning } from '../config.js';
import { clamp01 } from '../core/math.js';

const T = registerTuning('battery', {
  baseDrain: 0.0020,       // fraction/s even when hovering
  throttleDrain: 0.0045,   // extra fraction/s at full throttle (half throttle lasts ~235 s, full throttle ~155 s)
  defaultThrottle: 0.5,    // used when the player exposes no flight.throttle
  boostMult: 2.2,           // total drain multiplier while boosting
  killRecharge: 0.05,      // fraction gained per player kill
  lowLevel: 0.25,
  criticalLevel: 0.10,
}, {
  baseDrain: { min: 0, max: 0.05, step: 0.0001 },
  throttleDrain: { min: 0, max: 0.05, step: 0.0001 },
  defaultThrottle: { min: 0, max: 1, step: 0.05 },
  boostMult: { min: 1, max: 10, step: 0.1 },
  killRecharge: { min: 0, max: 0.3, step: 0.005 },
  lowLevel: { min: 0.05, max: 0.9, step: 0.01 },
  criticalLevel: { min: 0.01, max: 0.5, step: 0.01 },
});

export function createBattery(game) {
  let lowFired = false, critFired = false, depleted = false;

  const battery = { update, reset, level: 1, drainRate: 0 };

  function setLevel(v) {
    battery.level = clamp01(v);
    if (game.player) game.player.battery = battery.level;
  }

  function refill() {
    lowFired = critFired = depleted = false;
    setLevel(1);
  }

  game.events.on('player:launch', refill);
  game.events.on('enemy:killed', ev => {
    if (!ev || !ev.byPlayer) return;
    const p = game.player;
    if (!p || p.state !== 'flying') return;
    if (p.battery !== undefined) battery.level = p.battery;
    setLevel(battery.level + T.killRecharge);
  });

  function update(dt) {
    const p = game.player;
    if (!p) return;
    if (game.state && game.state !== 'playing') return;
    if (p.state !== 'flying') { battery.drainRate = 0; return; }
    if (typeof p.battery === 'number') battery.level = p.battery;
    const thr = p.flight && typeof p.flight.throttle === 'number' ? p.flight.throttle : T.defaultThrottle;
    let rate = T.baseDrain + T.throttleDrain * clamp01(thr);
    if (p.boosting) rate *= T.boostMult;
    battery.drainRate = rate;
    setLevel(battery.level - rate * dt);

    if (!lowFired && battery.level < T.lowLevel) {
      lowFired = true;
      game.events.emit('battery:low', { level: battery.level });
    }
    if (!critFired && battery.level < T.criticalLevel) {
      critFired = true;
      game.events.emit('battery:critical', { level: battery.level });
    }
    if (battery.level <= 0 && !depleted) {
      depleted = true;
      p.destroy('battery');
    }
  }

  function reset() {
    refill();
    battery.drainRate = 0;
  }

  return battery;
}
