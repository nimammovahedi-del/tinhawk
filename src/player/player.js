// Player drone lifecycle: pad selection, launch, flying, loss and redeploy. Wraps the flight model.
import * as THREE from 'three';
import { registerTuning } from '../config.js';
import { smoothstep, lerp } from '../core/math.js';

const T = registerTuning('player', {
  maxHull: 100,
  crashSpeed: 15,        // m/s into the ground that destroys the drone
  scrapeSpeed: 5,        // below this a ground touch is free
  scrapeDamage: 2.2,     // hull per m/s above scrapeSpeed
  deadTime: 1.4,         // seconds of static before the pad menu
  selectTime: 7,         // seconds before a pad is chosen automatically
  firstSelectTime: 12,
  launchTime: 0.9,       // seconds of invulnerable launch
  launchSpeed: 30,
  launchPitchDeg: 32,
  minAuthority: 0.25,    // steering authority at zero signal
  windEffect: 0.2,       // how much of the weather wind pushes the drone
}, {
  maxHull: { min: 20, max: 300, step: 5 }, crashSpeed: { min: 4, max: 40, step: 0.5 }, scrapeSpeed: { min: 0, max: 20, step: 0.5 }, scrapeDamage: { min: 0, max: 10, step: 0.1 },
  deadTime: { min: 0.2, max: 4, step: 0.1 }, selectTime: { min: 1, max: 20, step: 0.5 }, firstSelectTime: { min: 1, max: 30, step: 0.5 }, launchTime: { min: 0.2, max: 3, step: 0.05 },
  launchSpeed: { min: 5, max: 60, step: 1 }, launchPitchDeg: { min: 0, max: 80, step: 1 }, minAuthority: { min: 0, max: 1, step: 0.01 }, windEffect: { min: 0, max: 1, step: 0.01 },
});

const _assist = new THREE.Vector3(), _wind = new THREE.Vector3(), _v = new THREE.Vector3();
const env = { assist: _assist, authority: 1, wind: _wind };

export function createPlayer(game, flight) {
  const player = {
    flight, pos: flight.pos, vel: flight.vel, prevPos: flight.pos.clone(), radius: 0.9,
    state: 'idle', alive: false,
    hull: T.maxHull, maxHull: T.maxHull, battery: 1, signal: 1, boost: 1, boosting: false, speed: 0,
    selectTimer: 0, selectTimeout: T.selectTime, lastPad: 0, lastCause: '', deadT: 0, launchT: 0, deployed: 0,
  };
  const emit = (n, p) => game.events.emit(n, p);

  player.damage = (amount, cause) => {
    if (player.state !== 'flying' || !(amount > 0)) return;
    player.hull = Math.max(0, player.hull - amount);
    emit('player:damaged', { amount, hull: player.hull, cause });
    if (player.hull <= 0) player.destroy(cause);
  };

  player.destroy = cause => {
    if (!player.alive) return;
    if (player.state === 'launching' && cause !== 'self') return;
    player.alive = false; player.state = 'dead'; player.deadT = T.deadTime; player.lastCause = cause;
    player.boosting = false; player.speed = 0;
    emit('player:destroyed', { cause, pos: player.pos.clone() });
    flight.vel.set(0, 0, 0);
  };

  player.select = (first = false) => {
    player.state = 'selecting'; player.alive = false;
    player.selectTimeout = first ? T.firstSelectTime : T.selectTime;
    player.selectTimer = player.selectTimeout;
    emit('player:select', {});
  };

  player.deploy = index => {
    const pads = game.world.pads;
    const i = Math.max(0, Math.min(pads.length - 1, index | 0)), pad = pads[i];
    const pitch = T.launchPitchDeg * Math.PI / 180;
    _v.set(-Math.sin(pad.yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(pad.yaw) * Math.cos(pitch)).multiplyScalar(T.launchSpeed);
    flight.reset({ pos: new THREE.Vector3(pad.pos.x, pad.pos.y + 2.4, pad.pos.z), yaw: pad.yaw, pitch: pitch * 0.5, vel: _v });
    if (flight.boostCharge != null) flight.boostCharge = 1;
    player.prevPos.copy(flight.pos);
    player.maxHull = T.maxHull; player.hull = T.maxHull;
    player.state = 'launching'; player.alive = true; player.launchT = T.launchTime; player.lastPad = i; player.deployed++;
    emit('player:launch', { pad, index: i });
  };

  /** Pad closest to the most urgent threat (enemy nearest its target); falls back to the last pad. */
  function autoPad() {
    const list = game.enemies?.list; let best = null, bestD = Infinity;
    if (list) for (const e of list) {
      if (!e.target || !e.target.alive) continue;
      const d = e.pos.distanceTo(e.target.pos);
      if (d < bestD) { bestD = d; best = e; }
    }
    if (!best) return player.lastPad;
    let pi = 0, pd = Infinity;
    game.world.pads.forEach((p, i) => { const d = p.pos.distanceTo(best.target.pos); if (d < pd) { pd = d; pi = i; } });
    return pi;
  }

  player.beginRun = () => {
    player.hull = T.maxHull; player.battery = 1; player.signal = 1; player.deployed = 0; player.lastCause = ''; player.lastPad = 0;
    player.select(true);
  };
  player.idle = () => { player.state = 'idle'; player.alive = false; };

  player.update = (dt, controls) => {
    player.prevPos.copy(flight.pos);
    switch (player.state) {
      case 'launching':
      case 'flying': {
        const combat = game.combat;
        if (combat?.getAimAssist && player.state === 'flying') combat.getAimAssist(_assist); else _assist.set(0, 0, 0);
        env.authority = lerp(T.minAuthority, 1, smoothstep(0, 0.45, player.signal));
        const w = game.world.wind; if (w) _wind.copy(w).multiplyScalar(T.windEffect); else _wind.set(0, 0, 0);
        flight.step(dt, controls, env);
        player.speed = flight.speed; player.boost = flight.boostCharge; player.boosting = flight.boosting;
        if (player.state === 'launching') { player.launchT -= dt; if (player.launchT <= 0) player.state = 'flying'; break; }
        const gh = flight.groundHit;
        if (gh) {
          if (gh.speed >= T.crashSpeed) { player.destroy('terrain'); break; }
          if (gh.speed > T.scrapeSpeed) { player.damage((gh.speed - T.scrapeSpeed) * T.scrapeDamage, 'terrain'); emit('fx:shake', { amount: 0.3 }); }
        }
        if (controls.selfDestruct && player.alive) player.destroy('self');
        break;
      }
      case 'dead':
        player.deadT -= dt;
        if (player.deadT <= 0 && game.state === 'playing') player.select(false);
        break;
      case 'selecting':
        player.selectTimer -= dt;
        if (controls.padSelect >= 1 && controls.padSelect <= game.world.pads.length) player.deploy(controls.padSelect - 1);
        else if (controls.confirm) player.deploy(autoPad());
        else if (player.selectTimer <= 0) player.deploy(autoPad());
        break;
      default: break;
    }
  };

  return player;
}
