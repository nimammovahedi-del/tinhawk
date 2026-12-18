// Player drone lifecycle: pad selection, ground start (arm, spin-up, liftoff), flying, landing and pit
// stops, tip-overs (turtle), loss and redeploy. Wraps the flight model. See docs/CAMPAIGN.md "Piloting".
//
// States: 'idle' | 'selecting' | 'ready' (on the pad, motors off or arming) | 'launching' (first second after
// a pad liftoff, invulnerable) | 'flying' | 'landed' (on the ground, idle / disarmed) | 'flipped' (tipped
// over: hold ARM to turtle back over) | 'dead'. `alive` is true in ready, launching, flying, landed, flipped.
import * as THREE from 'three';
import { registerTuning, TUNING } from '../config.js';
import { smoothstep, lerp, clamp01, DEG } from '../core/math.js';
import { FLIGHT } from './flight.js';
import { CAMERA } from './camera.js';
import { TRAITS, limpFactor } from './traits.js';

export const PLAYER_RADIUS = 0.9;   // m, the standard airframe's collision sphere (x the airframe trait 'signature')

const T = registerTuning('player', {
  maxHull: 100,
  crashSpeed: 13,        // m/s into the ground that destroys the drone outright
  scrapeSpeed: 5,        // below this a fast skim along the ground costs only a little
  scrapeDamage: 2.2,     // hull per m/s above scrapeSpeed
  skimDamage: 0.5,       // hull per m/s of horizontal speed above tipSpeed when the frame scrapes along
  deadTime: 1.4,         // seconds of static before the pad menu
  selectTime: 7,         // seconds before a pad is chosen automatically
  firstSelectTime: 12,
  launchTime: 1.0,       // seconds of invulnerable launch after a pad liftoff
  minAuthority: 0.25,    // steering authority at zero signal
  windScale: 0.7,        // share of world.windAt that moves the drone
  // pads
  padTop: 0.8,           // pad slab top above the pad origin
  padRadius: 8,
  railTop: 1.79,         // launch rail top above the pad origin (the drone starts on it)
  railRadius: 1.1,
  railKick: 14,          // m/s the rail adds to a forward liftoff in angle mode
  railPitchDeg: 18,
  // arming
  armMaxTiltDeg: 25,
  armMaxThrottle: 0.12,
  armMinBattery: 0.03,   // pre-arm check: refuse to arm on an empty pack (reason 'battery', HUD 'BATT')
  // map edge: a soft wall pushes back toward the valley, then a hard stop
  boundarySoft: 2000,    // m from the map centre
  boundaryHard: 2150,
  boundaryPush: 25,      // m/s^2 push back at the hard limit (grows from 0 at the soft wall)
  // touchdown
  butterSink: 1.5, butterSpeed: 2, butterTiltDeg: 15,
  bounceSink: 3.5, bounceHullMin: 5, bounceHullMax: 15,
  hardSink: 6, hardHullMax: 40,
  tipSpeed: 4, tipTiltDeg: 30,
  autoDisarm: 1,         // s after a settled landing
  turtleHold: 1.2,       // s holding ARM to flip back over
  flippedTime: 9,        // s on its back before it counts as a loss
  // pit stop
  repairTime: 6.7,       // s from 0 to full hull on a pad (about 15 hull per second)
  butterPit: 1.5,        // pit stop speed multiplier after a butter landing
  launchHintDelay: 1.5,  // s of W held while armed on the pad before the HOLD SPACE hint
  // obstacles
  obstacleCrash: 14,     // m/s into a hard obstacle that destroys the drone
  obstacleScrape: 4,
  obstacleDamage: 2.5,   // hull per m/s above obstacleScrape
  softHull: 5,           // canopy hit
  softSlow: 0.72,        // speed kept through a canopy
}, {
  maxHull: { min: 20, max: 300, step: 5 }, crashSpeed: { min: 4, max: 40, step: 0.5 }, scrapeSpeed: { min: 0, max: 20, step: 0.5 }, scrapeDamage: { min: 0, max: 10, step: 0.1 },
  skimDamage: { min: 0, max: 5, step: 0.05 }, deadTime: { min: 0.2, max: 4, step: 0.1 }, selectTime: { min: 1, max: 20, step: 0.5 }, firstSelectTime: { min: 1, max: 30, step: 0.5 },
  launchTime: { min: 0.2, max: 3, step: 0.05 }, minAuthority: { min: 0, max: 1, step: 0.01 }, windScale: { min: 0, max: 2, step: 0.05 },
  padTop: { min: 0, max: 3, step: 0.05 }, padRadius: { min: 1, max: 20, step: 0.5 }, railTop: { min: 0, max: 4, step: 0.01 }, railRadius: { min: 0.2, max: 5, step: 0.1 },
  railKick: { min: 0, max: 40, step: 0.5 }, railPitchDeg: { min: 0, max: 60, step: 1 },
  armMaxTiltDeg: { min: 5, max: 90, step: 1 }, armMaxThrottle: { min: 0, max: 0.5, step: 0.01 }, armMinBattery: { min: 0, max: 0.5, step: 0.01 },
  boundarySoft: { min: 500, max: 2200, step: 10 }, boundaryHard: { min: 500, max: 2200, step: 10 }, boundaryPush: { min: 0, max: 100, step: 1 },
  butterSink: { min: 0.1, max: 5, step: 0.1 }, butterSpeed: { min: 0.1, max: 8, step: 0.1 }, butterTiltDeg: { min: 1, max: 45, step: 1 },
  bounceSink: { min: 0.5, max: 10, step: 0.1 }, bounceHullMin: { min: 0, max: 50, step: 1 }, bounceHullMax: { min: 0, max: 80, step: 1 },
  hardSink: { min: 1, max: 15, step: 0.1 }, hardHullMax: { min: 0, max: 100, step: 1 }, tipSpeed: { min: 0.5, max: 20, step: 0.1 }, tipTiltDeg: { min: 5, max: 90, step: 1 },
  autoDisarm: { min: 0.1, max: 10, step: 0.1 }, turtleHold: { min: 0.2, max: 5, step: 0.1 }, flippedTime: { min: 1, max: 30, step: 0.5 },
  repairTime: { min: 1, max: 60, step: 0.1 }, butterPit: { min: 1, max: 3, step: 0.05 }, launchHintDelay: { min: 0.2, max: 10, step: 0.1 },
  obstacleCrash: { min: 2, max: 40, step: 0.5 }, obstacleScrape: { min: 0, max: 20, step: 0.5 }, obstacleDamage: { min: 0, max: 10, step: 0.1 },
  softHull: { min: 0, max: 50, step: 0.5 }, softSlow: { min: 0.1, max: 1, step: 0.01 },
});
export const PLAYER = T;

const _assist = new THREE.Vector3(), _wind = new THREE.Vector3(), _v = new THREE.Vector3(), _p = new THREE.Vector3();
const env = { assist: _assist, authority: 1, wind: _wind, power: 1, launch: false };
const NO_CONTROLS = {};

export function createPlayer(game, flight) {
  const player = {
    flight, pos: flight.pos, vel: flight.vel, prevPos: flight.pos.clone(), radius: 0.9,
    state: 'idle', alive: false,
    hull: T.maxHull, maxHull: T.maxHull, battery: 1, signal: 1, boost: 1, boosting: false, speed: 0,
    selectTimer: 0, selectTimeout: T.selectTime, lastPad: 0, lastCause: '', deadT: 0, launchT: 0, deployed: 0,
    airframes: Infinity, out: false,
    onPad: null, padIndex: -1, pitMult: 1, pitting: false,
    landedT: 0, flippedT: 0, turtleT: 0, lastLanding: null,
    touch: null,             // { sink, speed, tilt } of the first contact of a touchdown
    layoutNote: '',          // non-empty when a camera choice brings its own control layout (HUD shows it)
    launchHint: '',          // 'HOLD SPACE TO LIFT OFF' (gamepad: 'HOLD A TO LIFT OFF') after W is held 1.5 s armed on the pad
    pitProgress: 1,          // 0..1 service done on a pad (the lower of battery and hull fractions)
    pitEta: 0,               // s until fully serviced at the current rate
  };
  const emit = (n, p) => game.events.emit(n, p);
  let softCd = 0, pitTick = 0, onRail = false, wHeldT = 0, hintShown = false;
  // a key held through a menu (briefing, pause) must be released once before it arms or climbs
  game.events.on('game:start', () => game.input?.requireRelease?.());
  game.events.on('game:resume', () => game.input?.requireRelease?.());
  // the top of whatever a drone at height refY would hit at x, z: terrain, obstacles (not ones it passes
  // under, like a bridge deck above it) and buildings. Used by the flight model's climb-out and its
  // terrain-ahead altitude floor.
  const _gq = [];
  // landable tops: hard obstacles (bridge deck, flat structures) and buildings directly under x, z that
  // are below refY. Returned as the height the frame centre rests at, so the collision sphere (radius)
  // sits on the top instead of bumping it (so the drone can land on a roof or the deck and take off again).
  const _gs = [];
  flight.solidTop = (x, z, refY) => {
    const w = game.world;
    let h = -Infinity;
    const ob = w.obstacles;
    if (ob?.query) {
      const l = ob.query(x, z, 0, _gs);
      for (let i = 0; i < l.length; i++) { const o = l[i]; if (!o.soft && o.y1 <= refY && o.y1 > h) h = o.y1; }
    }
    const tg = w.targets;
    if (tg) for (let i = 0; i < tg.length; i++) {
      const t = tg[i];
      if (!t.alive || t.kind === 'bridge' || t.site === 'bridge' || !(t.height > 0)) continue;
      const dx = x - t.pos.x, dz = z - t.pos.z;
      if (dx * dx + dz * dz <= t.radius * t.radius) { const top = t.pos.y + t.height; if (top <= refY && top > h) h = top; }
    }
    return h + player.radius - FLIGHT.clearance + 0.05;
  };
  flight.groundTop = (x, z, refY) => {
    const w = game.world;
    let h = (w.surfaceAt || w.heightAt)(x, z);
    const ob = w.obstacles;
    if (ob?.query) {
      const l = ob.query(x, z, 10, _gq);
      for (let i = 0; i < l.length; i++) { const o = l[i]; if (o.y1 > h && o.y0 < refY + 2) h = o.y1; }
    }
    const tg = w.targets;
    if (tg) for (let i = 0; i < tg.length; i++) {
      const t = tg[i];
      if (!t.alive || t.kind === 'bridge' || t.site === 'bridge') continue;
      const dx = x - t.pos.x, dz = z - t.pos.z, r = (t.radius || 0) + 10;
      if (dx * dx + dz * dz < r * r) { const top = t.pos.y + (t.height || 0); if (top > h) h = top; }
    }
    return h;
  };

  // airframes: Infinity unless the mission director sets them (after game:start, before beginRun)
  game.events.on('game:start', () => { player.airframes = Infinity; player.out = false; });

  // ------------------------------------------------------------------ settings
  let sMode, sRigid, sRates, sUptilt, sSig, sFov, sPadMap;
  function syncSettings() {
    const s = game.settings;
    if (!s) return;
    if (s.flightMode !== sMode) {
      sMode = s.flightMode;
      const m = sMode === 'acro' ? 'acro' : 'angle';
      if (flight.mode !== m) { flight.setMode(m); emit('player:mode', { mode: m }); }
    }
    if (s.rigidCam !== sRigid) { sRigid = s.rigidCam; flight.setRigid?.(!!s.rigidCam); }
    if (s.rates !== sRates) { sRates = s.rates; flight.ratesScale = typeof s.rates === 'number' ? s.rates : 1; }
    flight.acroMouseRoll = !!s.acroMouseRoll;
    if (s.uptilt !== sUptilt) { sUptilt = s.uptilt; flight.camTiltDeg = typeof s.uptilt === 'number' ? s.uptilt : null; }
    const sig = `${s.flightMode}|${s.rigidCam}|${s.sensitivity}|${s.invertY}|${s.expo}|${s.throttleMode}`;
    if (sig !== sSig || s.padMap !== sPadMap) { sSig = sig; sPadMap = s.padMap; game.input?.setOptions?.(s); }
    // the rigid camera is a camera choice; in angle mode it flies on the stick (rate) layout: say so
    player.layoutNote = flight.mode === 'angle' && flight.rigid ? 'RIGID CAMERA: STICK CONTROLS (W/S THROTTLE, A/D ROLL, ARROWS PITCH + YAW)' : '';
    // mouse sensitivity follows the pilot's base field of view (not the live speed / boost widening)
    const fov = typeof s.fov === 'number' && s.fov > 1 ? s.fov : CAMERA.baseFov;
    if (typeof fov === 'number' && fov !== sFov) { sFov = fov; game.input?.setFov?.(fov); }
  }
  player.setMode = mode => {
    const m = mode === 'acro' ? 'acro' : 'angle';
    if (game.settings) {
      emit('ui:setting', { key: 'flightMode', value: m });      // main persists it and emits settings:changed
      game.settings.flightMode = m;
    }
    sMode = m;
    flight.setMode(m);
    game.input?.setOptions?.(game.settings || { flightMode: m });
    emit('player:mode', { mode: m });
  };

  // ------------------------------------------------------------------ pads
  function platformsFrom() {
    const pads = game.world.allPads || game.world.pads || [];
    const P = flight.platforms;
    P.length = 0;
    for (const p of pads) {
      P.push({ x: p.pos.x, z: p.pos.z, r: T.padRadius, y: p.pos.y + T.padTop });
      P.push({ x: p.pos.x, z: p.pos.z, r: T.railRadius, y: p.pos.y + T.railTop });
    }
  }
  /** Active pad (world.pads) the drone is sitting on, or null. */
  function padAt(pos) {
    const pads = game.world.pads || [];
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i], dx = pos.x - p.pos.x, dz = pos.z - p.pos.z;
      if (dx * dx + dz * dz <= T.padRadius * T.padRadius && pos.y < p.pos.y + T.railTop + 3) { player.padIndex = i; return p; }
    }
    player.padIndex = -1;
    return null;
  }
  // in the water: over water AND down at its surface (not on the bridge deck or a boathouse roof above it)
  const inWater = pos => (game.world.waterDepth ? game.world.waterDepth(pos.x, pos.z) > 0.05 && pos.y < (game.world.waterLevel ?? -11) + 1.5 : false);

  // ------------------------------------------------------------------ damage
  player.damage = (amount, cause) => {
    if (!(amount > 0)) return;
    if (!(player.state === 'flying' || player.state === 'landed' || player.state === 'ready' || player.state === 'flipped')) return;
    player.hull = Math.max(0, player.hull - amount);
    emit('player:damaged', { amount, hull: player.hull, cause });
    if (player.hull <= 0) player.destroy(cause);
  };

  player.destroy = cause => {
    if (!player.alive) return;
    if (player.state === 'launching' && cause !== 'self' && cause !== 'water' && cause !== 'battery') return;
    player.alive = false; player.state = 'dead'; player.deadT = T.deadTime; player.lastCause = cause;
    player.boosting = false; player.speed = 0; player.onPad = null; player.pitting = false;
    emit('player:destroyed', { cause, pos: player.pos.clone() });
    flight.vel.set(0, 0, 0);
    flight.disarm?.();
    if (Number.isFinite(player.airframes)) {
      player.airframes = Math.max(0, player.airframes - 1);
      if (player.airframes <= 0) { player.out = true; emit('player:out', {}); }
    }
  };

  player.select = (first = false) => {
    player.state = 'selecting'; player.alive = false;
    player.selectTimeout = first ? T.firstSelectTime : T.selectTime;
    player.selectTimer = player.selectTimeout;
    emit('player:select', {});
  };

  /** Put a fresh drone on the ground at world.pads[index], on its launch rail, disarmed. */
  player.deploy = index => {
    const pads = game.world.pads;
    const i = Math.max(0, Math.min(pads.length - 1, index | 0)), pad = pads[i];
    platformsFrom();
    _p.set(pad.pos.x, pad.pos.y + T.railTop + 0.25, pad.pos.z);
    flight.reset({ pos: _p, yaw: pad.yaw, pitch: -0.05, grounded: true });
    _p.y = flight.floorAt(_p.x, _p.z) + 0.25; flight.pos.y = _p.y;   // the flight model's own gear height applies
    player.prevPos.copy(flight.pos);
    player.maxHull = T.maxHull; player.hull = T.maxHull;
    player.radius = PLAYER_RADIUS * TRAITS.signature; player.limp = 1;
    player.state = 'ready'; player.alive = true; player.lastPad = i; player.deployed++;
    player.onPad = pad; player.padIndex = i; player.pitMult = 1; player.touch = null; player.landedT = 0;
    player.flippedT = 0; player.turtleT = 0; onRail = true;
    emit('player:ready', { pad, index: i });
  };

  /** Pad closest to the most urgent threat (enemy nearest its target); falls back to the last pad. */
  function autoPad() {
    const list = game.enemies?.list; let best = null, bestD = Infinity;
    if (list) for (const e of list) {
      if (!e.target || !e.target.alive) continue;
      const d = e.pos.distanceTo(e.target.pos);
      if (d < bestD) { bestD = d; best = e; }
    }
    if (!best) return Math.min(player.lastPad, game.world.pads.length - 1);
    let pi = 0, pd = Infinity;
    game.world.pads.forEach((p, i) => { const d = p.pos.distanceTo(best.target.pos); if (d < pd) { pd = d; pi = i; } });
    return pi;
  }

  player.beginRun = ({ select = false } = {}) => {
    player.hull = T.maxHull; player.battery = 1; player.signal = 1; player.deployed = 0; player.lastCause = ''; player.lastPad = 0;
    player.out = false;
    if (select && game.world.pads.length > 1) player.select(true);
    else player.deploy(0);
  };
  player.idle = () => { player.state = 'idle'; player.alive = false; player.onPad = null; flight.disarm?.(); };

  // ------------------------------------------------------------------ helpers
  function throttleUp(c) {
    if (flight.mode === 'angle' && !flight.rigid) return !!c.boost;       // W does not lift off (Space does)
    const t = typeof c.throttle === 'number' && c.throttle >= 0 ? c.throttle : flight.collective;
    return t > T.armMaxThrottle;
  }
  function tryArm(c) {
    if (flight.armed) return;
    if (throttleUp(c)) { emit('player:armfail', { reason: 'throttle' }); return; }
    if (flight.tilt > T.armMaxTiltDeg * DEG) { emit('player:armfail', { reason: 'angle' }); return; }
    if (player.battery < T.armMinBattery) { emit('player:armfail', { reason: 'battery', label: 'BATT' }); return; }
    flight.arm();
    player.landedT = 0;
    emit('player:armed', {});
  }
  function liftoff(c) {
    player.launchHint = ''; hintShown = false; wHeldT = 0;
    const fromPad = player.onPad;
    const idx = player.padIndex;
    if (player.state === 'ready' && onRail && flight.mode === 'angle' && !flight.rigid && ((c.forward || 0) > 0.3 || c.boost)) {
      // the launch rail throws the drone along the pad heading
      const pad = player.onPad, pitch = T.railPitchDeg * DEG;
      if (pad) {
        _v.set(-Math.sin(pad.yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(pad.yaw) * Math.cos(pitch)).multiplyScalar(T.railKick);
        flight.applyImpulse(_v);
      }
    }
    onRail = false;
    player.touch = null; player.pitting = false;
    if (fromPad) {
      player.state = 'launching'; player.launchT = T.launchTime;
      // climb-out: the altitude hold takes it clear of the pad, the terrain and the buildings ahead
      if (flight.startClimbOut) { _p.copy(fromPad.pos); _p.y += T.padTop; flight.startClimbOut(_p); }
    } else player.state = 'flying';
    player.onPad = null;
    emit('player:takeoff', { pad: fromPad });
    emit('player:launch', { pad: fromPad, index: idx });
  }
  function landed() {
    const t = player.touch || { sink: 0, speed: 0, tilt: 0 };
    const pad = padAt(flight.pos);
    const butter = t.sink < T.butterSink && t.speed < T.butterSpeed && t.tilt < T.butterTiltDeg * DEG;
    // gentle on small errors, harsh on big ones: a feathered C landing with small corrections scores 0.8+
    const quality = clamp01(1 - (t.sink / T.bounceSink) ** 1.5) * clamp01(1 - (t.speed / (T.tipSpeed * 1.5)) ** 2) * clamp01(1 - (t.tilt / (T.tipTiltDeg * DEG)) ** 2);
    player.state = 'landed'; player.onPad = pad; player.landedT = 0;
    player.pitMult = butter ? T.butterPit : 1;
    player.lastLanding = { sink: t.sink, speed: t.speed, quality, butter, pad };
    emit('player:landed', { pad, speed: t.sink, quality, butter, pos: flight.pos });
    if (inWater(flight.pos)) player.destroy('water');
  }
  function flip(cause) {
    player.state = 'flipped'; player.flippedT = 0; player.turtleT = 0;
    flight.disarm(); flight.vel.set(0, 0, 0);
    emit('player:flipped', { cause });
    emit('fx:shake', { amount: 0.5 });
  }

  // ------------------------------------------------------------------ touchdowns, scrapes, obstacles
  function contact(dt) {
    const gh = flight.groundHit;
    if (!gh) { if (flight.aglHint > 1.5) player.touch = null; return; }
    if (inWater(flight.pos)) { player.destroy('water'); return; }
    if (player.state === 'launching') return;
    const sink = gh.speed, hs = Math.hypot(flight.vel.x, flight.vel.z), tilt = flight.tilt;
    if (TRAITS.bounce && bounceOff(sink, hs, gh.normal, 'terrain')) return;
    if (!player.touch) {
      player.touch = { sink, speed: hs, tilt };
      if (sink >= T.crashSpeed) { player.destroy('terrain'); return; }
      if (sink > T.hardSink || (hs > T.tipSpeed && tilt > T.tipTiltDeg * DEG && sink > T.butterSink)) {
        player.damage(lerp(T.bounceHullMax, T.hardHullMax, smoothstep(T.hardSink, T.crashSpeed, sink)), 'terrain');
        if (player.alive) flip('landing');
        return;
      }
      if (sink > T.butterSink && hs < T.tipSpeed * 2) {
        const k = smoothstep(T.butterSink, T.bounceSink, sink);
        player.damage(sink > T.bounceSink ? lerp(T.bounceHullMax, T.hardHullMax, smoothstep(T.bounceSink, T.hardSink, sink)) : lerp(T.bounceHullMin, T.bounceHullMax, k), 'terrain');
        emit('fx:shake', { amount: 0.15 + 0.3 * k });
      }
    }
    // a fast skim along the ground: scraping costs hull (and the friction bleeds speed)
    if (hs > T.tipSpeed * 2) {
      if (sink > T.scrapeSpeed) { player.damage((sink - T.scrapeSpeed) * T.scrapeDamage, 'terrain'); emit('fx:shake', { amount: 0.3 }); }
      player.damage((hs - T.tipSpeed * 2) * T.skimDamage * dt, 'terrain');
    }
  }
  // airframe trait 'bounce' (ducted micro): a contact slower than bounce.maxSpeed (into the surface, or a fast skim)
  // springs it off the surface for bounce.hull damage instead of a crash, a tip-over or scrape damage.
  // Gentle touches (a landing) are left to the normal rules. Returns true when it bounced.
  let bounceCd = 0;
  function bounceOff(into, along, n, cause) {
    const B = TRAITS.bounce;
    if (into >= B.maxSpeed || (into < T.butterSink * 1.6 && along < T.tipSpeed * 2)) return false;
    if (n) flight.vel.addScaledVector(n, Math.max(0, -flight.vel.dot(n)) * 1.6 + 2);
    flight.grounded = false;
    if (bounceCd <= 0) { bounceCd = 0.3; if (B.hull > 0 && player.state !== 'launching') player.damage(B.hull, cause); emit('fx:shake', { amount: 0.2 }); emit('player:bounce', { speed: into, cause }); }
    player.touch = null;
    return true;
  }

  function obstacles() {
    const ob = game.world.obstacles;
    if (!ob?.hit) return;
    const h = ob.hit(player.prevPos, flight.pos, player.radius);
    if (!h) return;
    const n = h.normal;
    if (h.soft) {
      if (softCd <= 0) {
        softCd = 0.45;
        flight.vel.multiplyScalar(T.softSlow);
        if (player.state !== 'launching') player.damage(T.softHull + flight.speed * 0.08, 'obstacle');
        emit('fx:shake', { amount: 0.25 });
      }
      return;
    }
    const vn = n ? -flight.vel.dot(n) : flight.speed;
    if (TRAITS.bounce && vn < TRAITS.bounce.maxSpeed) {
      if (h.point) flight.pos.copy(h.point); else flight.pos.copy(player.prevPos);
      if (n) flight.pos.addScaledVector(n, 0.05);
      if (!n) flight.vel.multiplyScalar(-0.5);
      else if (vn <= 0 || !bounceOff(Math.max(vn, T.butterSink * 1.7), 0, n, 'obstacle')) flight.vel.addScaledVector(n, Math.max(0, vn) * 1.6);
      return;
    }
    if (vn >= T.obstacleCrash && player.state !== 'launching') { emit('fx:shake', { amount: 1 }); player.destroy('obstacle'); return; }
    if (h.point) flight.pos.copy(h.point); else flight.pos.copy(player.prevPos);
    if (n) { flight.pos.addScaledVector(n, 0.05); if (vn > 0) flight.vel.addScaledVector(n, vn * 1.3); }
    else flight.vel.multiplyScalar(-0.3);
    if (vn > T.obstacleScrape && player.state !== 'launching') player.damage((vn - T.obstacleScrape) * T.obstacleDamage, 'obstacle');
    emit('fx:shake', { amount: Math.min(0.8, 0.15 + vn * 0.04) });
  }

  function stepFlight(dt, c, assist) {
    const combat = game.combat;
    if (assist && combat?.getAimAssist && flight.mode === 'angle' && !flight.rigid) {
      combat.getAimAssist(_assist);
      const a = game.settings?.assist; if (typeof a === 'number') _assist.multiplyScalar(a);
    } else _assist.set(0, 0, 0);
    env.authority = lerp(T.minAuthority, 1, smoothstep(0, 0.45, player.signal));
    const w = game.world;
    if (w.windAt) w.windAt(flight.pos, _wind).multiplyScalar(T.windScale);
    else if (w.wind) _wind.copy(w.wind).multiplyScalar(T.windScale);
    else _wind.set(0, 0, 0);
    const bat = game.systems?.battery;
    env.power = typeof bat?.power === 'number' ? bat.power : (typeof bat?.sag === 'number' ? 1 - bat.sag : 1);
    env.launch = player.state === 'launching';
    if (TRAITS.limp) {   // airframe trait: motors lost in steps as the hull drops (top speed and agility)
      const k = limpFactor(player.maxHull > 0 ? player.hull / player.maxHull : 1);
      if (k !== player.limp) emit('player:limp', { factor: k, from: player.limp });
      player.limp = k;
    } else player.limp = 1;
    flight.limp = player.limp;
    if (bounceCd > 0) bounceCd -= dt;
    flight.step(dt, c, env);
    player.speed = flight.speed; player.boost = flight.boostCharge; player.boosting = flight.boosting;
  }

  // ------------------------------------------------------------------ update
  player.update = (dt, controls) => {
    const c = controls || NO_CONTROLS;
    player.prevPos.copy(flight.pos);
    syncSettings();
    if (c.modeToggle) { c.modeToggle = false; if (player.alive) player.setMode(flight.mode === 'angle' ? 'acro' : 'angle'); }
    // angle mode: Space / Enter / A also arm (one press to fly). Acro and rigid: arming is its own
    // switch (E, Enter, BACK), never the throttle key, as on a real quad
    const angleLayout = flight.mode === 'angle' && !flight.rigid;
    const armReq = !!(c.arm || (angleLayout && c.confirm));
    if (softCd > 0) softCd -= dt;

    switch (player.state) {
      case 'ready':
      case 'landed': {
        if (armReq) {
          const viaConfirm = c.confirm === true;
          c.arm = false; c.confirm = false;              // consumed on the frame it is used
          if (!flight.armed) tryArm(c);
          else if (flight.grounded && controlsIdle(c) && !viaConfirm) { flight.disarm(); emit('player:disarmed', {}); }
        }
        // W alone never lifts off: after 1.5 s of W held armed on the pad, say what does (once per arming)
        if (flight.armed && flight.grounded && angleLayout && (c.forward || 0) > 0.5 && !((c.vertical || 0) > 0)) {
          wHeldT += dt;
          if (wHeldT >= T.launchHintDelay && !hintShown) {
            hintShown = true;
            player.launchHint = c.device === 'gamepad' ? 'HOLD A TO LIFT OFF' : c.device === 'touch' ? 'HOLD CLIMB TO LIFT OFF' : 'HOLD SPACE TO LIFT OFF';
            emit('player:hint', { text: player.launchHint });
          }
        } else wHeldT = 0;
        if (!flight.armed) { hintShown = false; player.launchHint = ''; }
        stepFlight(dt, c, false);
        if (!flight.grounded) { liftoff(c); break; }
        if (inWater(flight.pos)) { player.destroy('water'); break; }
        player.onPad = padAt(flight.pos);
        if (player.state === 'landed') {
          // auto-disarm a second after a settled landing with the throttle down
          if (flight.armed && controlsIdle(c)) { player.landedT += dt; if (player.landedT >= T.autoDisarm) { flight.disarm(); emit('player:disarmed', { auto: true }); } }
          else player.landedT = 0;
          pitStop(dt);
        }
        if (c.selfDestruct) player.destroy('self');
        break;
      }
      case 'launching':
      case 'flying': {
        stepFlight(dt, c, player.state === 'flying');
        boundary(dt);
        obstacles();
        if (!player.alive) break;
        contact(dt);
        if (!player.alive) break;
        if (player.state === 'launching') { player.launchT -= dt; if (player.launchT <= 0) player.state = 'flying'; }
        if (player.state === 'flying' && flight.grounded) landed();
        if (c.selfDestruct && player.alive) player.destroy('self');
        break;
      }
      case 'flipped': {
        stepFlight(dt, NO_CONTROLS, false);
        player.flippedT += dt;
        if (c.armHeld || c.arm) {
          c.arm = false;
          player.turtleT += dt;
          if (player.turtleT >= T.turtleHold) {
            player.state = 'landed'; player.landedT = 0; player.touch = null; player.onPad = padAt(flight.pos); player.pitMult = 1;
            emit('player:turtle', {});
          }
        } else player.turtleT = Math.max(0, player.turtleT - dt * 2);
        if (player.state === 'flipped' && player.flippedT >= T.flippedTime) player.destroy('terrain');
        if (c.selfDestruct && player.alive) player.destroy('self');
        break;
      }
      case 'dead':
        player.deadT -= dt;
        if (player.deadT <= 0 && game.state === 'playing' && !player.out) {
          if (game.world.pads.length > 1) player.select(false); else player.deploy(0);
        }
        break;
      case 'selecting':
        player.selectTimer -= dt;
        if (c.padSelect >= 1 && c.padSelect <= game.world.pads.length) player.deploy(c.padSelect - 1);
        else if (c.confirm) { c.confirm = false; player.deploy(autoPad()); }
        else if (player.selectTimer <= 0) player.deploy(autoPad());
        break;
      default: break;
    }
  };

  // map edge: from boundarySoft a growing push back toward the centre (HUD: TURN BACK), hard stop at boundaryHard
  let boundaryT = 0;
  function boundary(dt) {
    const p = flight.pos, r = Math.hypot(p.x, p.z);
    if (r <= T.boundarySoft) { if (boundaryT > 0) { boundaryT = 0; emit('player:boundary', { distance: r, over: 0, inside: true }); } return; }
    const nx = p.x / r, nz = p.z / r, over = r - T.boundarySoft, k = Math.min(1, over / Math.max(1, T.boundaryHard - T.boundarySoft));
    const a = T.boundaryPush * k;
    flight.vel.x -= nx * a * dt; flight.vel.z -= nz * a * dt;
    if (r > T.boundaryHard) {
      p.x = nx * T.boundaryHard; p.z = nz * T.boundaryHard;
      const out = flight.vel.x * nx + flight.vel.z * nz;
      if (out > 0) { flight.vel.x -= nx * out; flight.vel.z -= nz * out; }
    }
    boundaryT -= dt;
    if (boundaryT <= 0) { boundaryT = 0.5; emit('player:boundary', { distance: r, over, limit: T.boundaryHard }); }
  }

  function controlsIdle(c) {
    if (flight.mode === 'angle' && !flight.rigid) return !((c.forward || 0) > 0.05 || (c.vertical || 0) > 0.05 || c.boost);
    return flight.collective <= T.armMaxThrottle;
  }

  function pitStop(dt) {
    const pad = player.onPad;
    player.pitting = !!pad && (player.hull < player.maxHull || player.battery < 1);
    if (!pad) return;
    if (player.hull < player.maxHull) player.hull = Math.min(player.maxHull, player.hull + player.maxHull / T.repairTime * player.pitMult * dt);
    const hf = player.maxHull > 0 ? player.hull / player.maxHull : 1, bf = clamp01(player.battery);
    player.pitProgress = Math.min(hf, bf);
    const pitTime = TUNING.battery?.pitTime ?? 10, m = Math.max(0.1, player.pitMult || 1);
    player.pitEta = Math.max((1 - bf) * pitTime, (1 - hf) * T.repairTime) / m;
    if (player.pitting) {
      pitTick -= dt;
      if (pitTick <= 0) { pitTick = 0.25; emit('player:recharge', { battery: player.battery, hull: player.hull, pad, progress: player.pitProgress, eta: player.pitEta }); }
    }
  }

  return player;
}
