// Honest test pilot (tests only): flies the REAL player and flight model through the controls object, the
// way a person does, with a human reaction delay, a limited aim rate and aim noise. Derived from the game's
// autopilot (src/player/autopilot.js) and the round-2 judge's policy knobs (test-output/judge-r2-missions).
// Policy knobs (game.__policy): skill (aim-rate multiplier), react (s between target decisions, and how
// stale the target position it aims at is), aimNoise (chance of a 9 m aim error per 2 s), pick, boost, ...
//
// Behaviour: on the pad it arms (throttle low), waits for the spin-up and lifts off along the rail. In the
// air it rams the most urgent enemy (leading it, boosting when lined up), otherwise follows the mission
// markers (gates, waypoints, objectives), otherwise loiters. It looks ahead along its path for terrain,
// water banks, buildings and world.obstacles and climbs over them. When the battery or the hull runs low it
// flies to the nearest active pad, slows to a hover, sinks onto it and pits until recharged and repaired.
// Tipped over: holds ARM to turtle back. Out of airframes: does nothing.
import * as THREE from 'three';
import { clamp, wrapAngle } from '../src/core/math.js';
import { FLIGHT } from '../src/player/flight.js';

const AIM_RATE_FAST = 2.0;   // rad/s above 20 m/s
const LOOK_T = [0.4, 0.8, 1.3, 2.0, 3.0], OB_T = [0.6, 1.2, 2];
const _lead = new THREE.Vector3(), _d = new THREE.Vector3(), _q = [];

export function createAutopilot(game) {
  const P = Object.assign({ react: 0.25, skill: 1, pick: 'urgent', boost: true, markers: true, attack: true, camp: null, campR: 0, aimNoise: 0, pitAt: 0.22, cruise: 1, crashEvery: 0, sit: 0, takeoff: true, prio: null, rngSeed: 1 }, game.__policy || {});
  let rs = P.rngSeed * 7919 + 13; const rnd = () => { rs = (rs * 1103515245 + 12345) & 0x7fffffff; return rs / 0x7fffffff; };
  const ap = { enabled: false, target: null, skill: P.skill, mode: 'idle', pad: null, goal: null, P };
  let diveT = 0, diving = false, settingUp = false, climbT = 0, landSeen = 0, closingNow = 99, reactT = 0, armWait = 0, pitWait = 0, flightT = 0, nextCrash = P.crashEvery || Infinity, crashing = 0, sat = false, noiseT = 0;
  const noise = new THREE.Vector3(), _q2 = new THREE.Vector3();

  // ---- perception: what a person can see. Sight range from the weather (world.weather.vis, rain) and night
  // (lit drones still read at 70 %); under heavy jamming the feed only shows contacts close in; a new contact
  // takes a moment to register (re-acquire delay); anything the HUD marks (mission markers) is always known.
  const seenAt = new WeakMap();
  function sightRange() {
    const wx = game.world?.weather || {}, id = wx.id || game.mission?.def?.conditions || 'day';
    let r = 1100 * (wx.vis ?? 1) * (1 - 0.3 * (wx.rain || 0));
    if (id === 'night' || id === 'stormnight') r *= 0.7; else if (id === 'dusk') r *= 0.85;
    return r;
  }
  // The HUD radar shows every contact (pinned at its rim beyond 800 m) and is not cut by jamming, so a contact
  // out of sight is still known; it only takes longer to pick out (find it on the radar, turn, spot it).
  // Under heavy jamming the video breaks up: only close contacts can be worked.
  function visible(e, dp, range, jammed) {
    if (P.perception === false) return true;
    let marked = false; const ms = game.mission?.markers;
    if (ms) for (let i = 0; i < ms.length; i++) if (ms[i] && ms[i].follow === e) { marked = true; break; }
    if (!marked && jammed && dp >= 250) { seenAt.delete(e); return false; }
    // radar down (mission.active.radarDown): nothing is known beyond eyesight
    if (!marked && game.mission?.active?.radarDown && dp >= range) { seenAt.delete(e); return false; }
    const now = game.time.now;
    if (!seenAt.has(e)) seenAt.set(e, now);
    return now - seenAt.get(e) >= (marked ? 0 : (dp < range ? 0.6 : 1.8) + P.react);
  }
  // Long Watch only: a hunter comes to you, so a pilot defending the sites does not chase one across the
  // valley while raiders are inbound (probe: average and strong spent 25-35 % of a run on hunter chases with no
  // kill). The weak pilot ('nearest') still chases whatever is closest.
  function endlessBias(e, dp) {
    // a person watches the link quality: a raider out where the feed dies (beyond ~90 % of the relay's range,
    // or behind the hill from it) is left for when it comes back in. Coast probe: 9-18 of the strong pilot's
    // losses a run were signal losses chasing raiders over the north-east moor, 1500+ m from Corran Head.
    if (outOfLink(e.pos)) return Infinity;
    if (P.pick === 'nearest' || !e.def?.huntsPlayer || dp < 150) return 0;
    return 700;
  }
  function outOfLink(q) {
    const s = game.systems?.signal, top = s?.mastTop;
    if (!s || !top || !(s.range > 0)) return false;
    const reach = s.range * 0.88;
    if (Math.hypot(q.x - top.x, q.z - top.z) <= reach) return false;
    for (const r of s.sources || []) if (r.alive !== false && Math.hypot(q.x - r.pos.x, q.z - r.pos.z) <= r.range * 0.88) return false;
    return true;
  }
  // decoys give themselves away up close (fast blink, no bomb bay): after one pass within 120 m, leave them
  const passedDecoy = new WeakSet();
  function notePasses() {
    const list = game.enemies?.list, p = game.player.pos; if (!list) return;
    for (const e of list) if (e.alive && e.def?.decoy && !passedDecoy.has(e) && Math.abs(e.pos.x - p.x) < 120 && Math.abs(e.pos.z - p.z) < 120 && e.pos.distanceTo(p) < 120) passedDecoy.add(e);
  }
  // a runner outpaces a tail chase: take it only head-on (coming at us, inside 400 m) or while it is slowed
  function runnerChance(e, p) {
    const sp = e.vel ? Math.hypot(e.vel.x, e.vel.z) : 0;
    if (sp < 24) return true;
    const dx = p.pos.x - e.pos.x, dz = p.pos.z - e.pos.z, d = Math.hypot(dx, dz) || 1;
    return d < 400 && (e.vel.x * dx + e.vel.z * dz) / (sp * d) > 0.6;
  }
  function pick() {
    notePasses();
    const list = game.enemies?.list, p = game.player; let best = null, bestS = Infinity;
    if (!list || !P.attack) return null;
    if (game.mission?.def?.timeTrial) return null;         // a time trial: the rings, not the chicanes
    const range = sightRange(), jammed = (game.systems?.signal?.jammed || 0) > 0.5;
    const podsAlive = list.some(e => (e.type === 'carrierPod' || e.type === 'pod') && e.alive);
    // a pilot who listens to the radio works the mission's marked objective (and the pods on it) first
    let objE = null; const ms = game.mission?.markers;
    let escorting = false; if (ms) for (let i = 0; i < ms.length; i++) if (ms[i]?.kind === 'friendly' && ms[i].follow?.alive) { escorting = true; break; }
    if (P.listen !== false && ms) for (let i = 0; i < ms.length; i++) if (ms[i]?.kind === 'objective' && ms[i].follow?.alive) { objE = ms[i].follow; break; }
    for (const e of list) {
      if (!e.alive || e.invulnerable) continue;
      if (e.isBoss && podsAlive && e.type === 'carrier') continue;      // core is immune until pods die
      if (e.def?.link && e.linked) continue;                             // tether: wait for the link to drop
      if (e.def?.decoy && passedDecoy.has(e)) continue;                  // a decoy once seen up close is ignored
      if (e.def?.brain === 'runner' && (!P.smart || !runnerChance(e, p))) continue;            // runner: only head-on or where it slows
      if (e.def?.immuneWhilePods && e.podsAlive > 0) continue;
      if (P.camp && Math.hypot(e.pos.x - P.camp.x, e.pos.z - P.camp.z) > P.campR) continue;
      const dp = e.pos.distanceTo(p.pos), dt = e.target && e.target.alive ? e.pos.distanceTo(e.target.pos) : 900;
      if (!visible(e, dp, range, jammed)) continue;
      const armour = e.def?.armorSpeed && !P.diveSetup ? (p.flight.boostCharge > 0.5 && P.boost ? 0 : 400) : 0;   // a smart pilot sets up a dive instead
      let s;
      if (P.pick === 'nearest') s = dp;
      else if (P.pick === 'priority') s = dp + dt * (escorting ? 1.4 : 0.8) + armour - (P.prio?.[e.type] || 0) * 250 + (ap.target === e ? -150 : 0) - (escorting && dt < 150 ? 450 : 0);   // escorting: anything on the column first, swarm packs too
      else s = dp + dt * 1.2 + armour + (ap.target === e ? -120 : 0);
      if (objE && P.pick !== 'nearest' && (e === objE || e.parent === objE)) s -= 300;
      if (e.tag === 'teach' && !P.smart) s += 600;     // the radio calls it optional: only a confident pilot goes for it
      if (game.mode === 'endless') s += endlessBias(e, dp);
      if (s < bestS) { bestS = s; best = e; }
    }
    return best;
  }
  function nearestPad() {
    const pads = game.world.pads || [], p = game.player.pos; let best = null, bd = Infinity;
    for (const pad of pads) { const d = Math.hypot(pad.pos.x - p.x, pad.pos.z - p.z); if (d < bd) { bd = d; best = pad; } }
    return best;
  }
  /**
   * The mission marker to fly to: the one flagged next, else gates (nearest, favouring ones ahead of the
   * flight path), then waypoints and objectives, then a landing; an escort (friendly) is overwatched last.
   */
  // an escort with no marker (night convoy): the pilot overwatches the lead lights he can see
  const escortMark = { kind: 'friendly', pos: new THREE.Vector3(), follow: null, label: 'LIGHTS' };
  function escortGoal() {
    const site = game.mission?.def?.escortSite;
    if (!site) return null;
    let lead = null;
    for (const t of game.world?.targets || []) if (t.site === site && t.alive && (t.progress ?? 0) < 0.999 && (!lead || (t.progress ?? 0) > (lead.progress ?? 0))) lead = t;
    if (!lead) return null;
    escortMark.pos.copy(lead.pos); escortMark.follow = lead;
    return escortMark;
  }
  function markerGoal() {
    if (!P.markers) return null;
    const ms = game.mission?.markers;
    if (!ms || !ms.length) return escortGoal();
    const p = game.player.pos, v = game.player.flight.vel, sp = v.length();
    let best = null, bd = Infinity;
    for (const m of ms) {
      if (!m || !m.pos) continue;
      if (!P.attack && (m.kind === 'threat' || m.enemy || m.follow)) continue;   // a non-attacker does not chase marked enemies
      if (m.next === true) return m;
      const pri = m.kind === 'gate' ? 0 : m.kind === 'waypoint' ? 60 : m.kind === 'threat' ? 80 : m.kind === 'objective' ? 150 : m.kind === 'land' ? 300 : m.kind === 'friendly' ? 600 : 400;
      _d.subVectors(m.pos, p);
      const dist = _d.length();
      const behind = sp > 5 && dist > 1 ? 1 - _d.dot(v) / (dist * sp) : 0;       // 0 ahead .. 2 behind
      const d = dist * (1 + 0.35 * behind) + pri;
      if (d < bd) { bd = d; best = m; }
    }
    if (!best || best.kind === 'friendly') return escortGoal() || best;
    return best;
  }
  const surf = (x, z) => (game.world.surfaceAt || game.world.heightAt)(x, z);

  function zero(c) {
    c.forward = 0; c.strafe = 0; c.vertical = 0; c.yawRate = 0; c.pitchRate = 0; c.rollRate = 0; c.throttle = -1;
    c.lookYaw = 0; c.lookPitch = 0; c.boost = false; c.arm = false; c.armHeld = false; c.modeToggle = false;
  }

  ap.apply = (controls, dt) => {
    if (!ap.enabled) return controls;
    const c = controls, p = game.player, f = p.flight;
    zero(c);
    if (f.mode !== 'angle' || f.rigid) { if (game.settings) { game.settings.flightMode = 'angle'; game.settings.rigidCam = false; } f.setRigid?.(false); f.setMode?.('angle'); }
    switch (p.state) {
      case 'selecting': c.confirm = p.selectTimer < p.selectTimeout - 0.6; return c;
      case 'flipped': c.armHeld = true; return c;
      case 'ready':
      case 'landed': return ground(c, dt);
      case 'launching':
      case 'flying': return fly(c, dt);
      default: return c;
    }
  };

  function ground(c, dt) {
    const p = game.player, f = p.flight;
    // pit stop: wait until charged and repaired
    if (p.state === 'landed' && p.onPad && (p.battery < 0.97 || p.hull < p.maxHull * 0.95)) { ap.mode = 'pit'; pitWait += dt; if (pitWait < 30) return c; }
    if (!P.takeoff) return c;
    // asked to hold on this pad (restart, recovery): sit still until the marker goes
    if (p.state === 'landed' && p.onPad && game.mission?.markers?.some(m => m.kind === 'land' && Math.hypot(m.pos.x - p.pos.x, m.pos.z - p.pos.z) < 12)) { ap.mode = 'hold'; return c; }
    if (P.sit && flightT > P.sit) { ap.mode = 'sit'; return c; }
    pitWait = 0; ap.mode = 'takeoff';
    if (!f.armed) { armWait += dt; if (armWait > 0.25) { c.arm = true; armWait = 0; } return c; }
    if ((f.spool ?? 1) < 1) return c;
    // lift off: straight up off a field, along the rail off a pad
    c.vertical = 1;
    if (p.state === 'ready') c.forward = 1;
    return c;
  }

  function fly(c, dt) {
    const p = game.player, f = p.flight, pos = p.pos, w = game.world;
    flightT += dt;
    if (flightT > nextCrash) { nextCrash += P.crashEvery; crashing = 2.5; }
    if (crashing > 0) { crashing -= dt; c.lookPitch = -2.5 * dt; c.forward = 1; c.vertical = -1; c.boost = true; return c; }
    const lowBattery = p.battery < P.pitAt || p.hull < 30 || (P.sit && flightT > P.sit);
    if (P.sit && flightT > P.sit && w.pads?.length) { ap.pad = w.pads[0]; ap.mode = 'land'; return land(c, dt); }
    closingNow = 99; diving = false; settingUp = false;
    let landing = false, aimDist = 999, attacking = false, cruise = 1, gate = false;

    if (lowBattery && w.pads?.length) {
      ap.pad = ap.mode === 'land' && ap.pad && w.pads.includes(ap.pad) ? ap.pad : nearestPad();
      ap.mode = 'land'; landing = true; ap.target = null;
    } else {
      reactT -= dt;
      if (reactT <= 0 || !ap.target?.alive) { reactT = P.react; ap.target = pick(); }
      // the radio asks for a landing (M1 recovery, M5 restart): a person drops the fight and goes, after a
      // few seconds to take it in (longer for a weaker pilot)
      const lm = P.markers ? game.mission?.markers?.find(m => m.kind === 'land') : null;
      if (lm) { landSeen = landSeen || game.time.now; if (game.time.now - landSeen > (P.skill < 0.7 ? 15 : 5)) ap.target = null; } else landSeen = 0;
      // a course to fly: keep flying it unless an enemy is close (a scout chase can last a minute)
      const mg = markerGoal();
      if (ap.target && mg?.kind === 'gate' && ap.target.pos.distanceTo(p.pos) > 180 && !ap.target.isBoss) ap.target = null;
      if (ap.target) ap.mode = 'attack';
      else {
        ap.goal = markerGoal();
        ap.mode = ap.goal ? 'marker' : 'loiter';
        // the mission asks for a landing: put it down on that pad
        if (ap.goal?.kind === 'land') { padGoal.pos.copy(ap.goal.pos); ap.pad = padGoal; ap.mode = 'land'; landing = true; }
      }
    }

    let wantPitchMin = -1.2;
    if (landing) return land(c, dt);
    if (ap.mode === 'attack') {
      // lead by the closing time (relative speed along the line of sight)
      const e = ap.target, dist = e.pos.distanceTo(pos);
      _d.subVectors(e.pos, pos).divideScalar(Math.max(dist, 1e-3));
      const closing = f.vel.dot(_d) - e.vel.dot(_d);
      closingNow = closing;
      const tl = clamp(dist / Math.max(closing, 15), 0, 2.5);
      // what a person sees is ~react s old: aim from the stale position
      _lead.copy(e.pos).addScaledVector(e.vel, (P.skill < 0.7 ? tl * 0.3 : tl) - P.react);
      if (P.aimNoise) { noiseT -= dt; if (noiseT <= 0) { noiseT = 2; noise.set(rnd() - 0.5, (rnd() - 0.5) * 0.5, rnd() - 0.5).setLength(rnd() < P.aimNoise ? 9 : 0); } _lead.add(noise); }
      aimDist = dist; attacking = true;
      // ACE tactics: cut a route runner off ahead on its known path and meet it head-on
      if (P.smart && e.__path && dist > 140) {
        const path = e.__path, s0 = e.__s || 0, ve = Math.max(20, e.vel.length());
        for (let s = s0 + 120; s < path.length; s += 40) {
          path.sample(s, _q2); const tMe = _q2.distanceTo(pos) / 44 + 2, tIt = (s - s0) / ve;
          if (tMe < tIt) { _lead.copy(_q2); _lead.y += 4; break; }
        }
        attacking = dist < 400;
      }
      // ACE tactics: armour: get 40 m above its path first, then dive in on boost; stuck on its tail at
      // a crawl (bumping, no kill) a person pulls up and away and comes round for another dive
      // Armour (smart pilots): set up behind and above it, then commit to a boosted dive along its track so
      // the hit lands on the thin rear/top at full speed; after a pass (or a bounce) pull up and set up again.
      if (P.diveSetup && e.def?.armorSpeed) {
        const evl = Math.hypot(e.vel.x, e.vel.z) || 1, ex = e.vel.x / evl, ez = e.vel.z / evl;
        const behind = -((pos.x - e.pos.x) * ex + (pos.z - e.pos.z) * ez), above = pos.y - e.pos.y;
        if (diveT > 0) diveT -= dt;
        if (climbT > 0) { climbT -= dt; _lead.set(e.pos.x - ex * 110, e.pos.y + 55, e.pos.z - ez * 110); attacking = false; }
        else if (diveT > 0 || (above > 20 && behind > 15 && dist < 160)) {
          if (diveT <= 0) diveT = 5;
          diving = true;
          _lead.copy(e.pos).addScaledVector(e.vel, 0.4);   // from behind along its track: aim at it, steep
          if (dist < 12 || diveT <= 0.05) { diveT = 0; climbT = 3; }
        } else { _lead.set(e.pos.x - ex * 110, e.pos.y + 55, e.pos.z - ez * 110); attacking = false; settingUp = true; aimDist = _lead.distanceTo(pos); }
      } else if (P.smart && e.def?.armorSpeed) {
        // simple armour tactic: stuck on its tail at a crawl, pull up and come round; far out, get above its line
        if (dist < 30 && closing < 10 && climbT <= 0) climbT = 4;
        if (climbT > 0) { climbT -= dt; _lead.copy(e.pos).addScaledVector(e.vel, 4); _lead.y += 60; attacking = false; }
        else if (dist > 110 && pos.y < e.pos.y + 30) _lead.y += 45;
      }
      // caution (a person's): a target low among buildings is not followed below the rooftops plus a margin;
      // hold above the roofs and come down on it once it is out over open ground
      // (Long Watch: the smart pilot too, since the raiders there all end low among the plant's buildings)
      if ((P.caution || (P.smart && game.mode === 'endless')) && !e.isBoss) {
        let roof = -Infinity;
        for (const t of w.targets || []) {
          if (!t.alive || !t.height || Math.abs(t.pos.x - e.pos.x) > 45 || Math.abs(t.pos.z - e.pos.z) > 45) continue;
          roof = Math.max(roof, t.pos.y + t.height);
        }
        if (roof > -Infinity && _lead.y < roof + 10) { _lead.y = roof + 12; if (pos.y < roof + 14) attacking = false; }
      }
    } else if (ap.mode === 'marker') {
      const m = ap.goal;
      _lead.copy(m.pos);
      aimDist = m.pos.distanceTo(pos);
      if (m.kind === 'gate') {
        gate = true;
        // a ring around a tower or spire: aim for the clear part of the ring above it
        const r = m.radius || 10;
        for (const t of game.world.targets || []) {
          if (!t.alive || Math.hypot(t.pos.x - m.pos.x, t.pos.z - m.pos.z) > r + (t.radius || 0)) continue;
          const top = t.pos.y + (t.height || 0) + 4;
          if (top > _lead.y - r * 0.8 && top < m.pos.y + r * 0.85) _lead.y = Math.max(_lead.y, (top + m.pos.y + r * 0.85) / 2);
        }
        // through the middle at a speed that can still turn onto it (radius ~ v^2 / 4 g)
        if (aimDist < 220) cruise = 0.72;
      } else if (m.kind === 'friendly' || m.kind === 'objective') {
        // overwatch: circle above it
        const a = game.time.now * 0.35;
        _lead.x += Math.cos(a) * 70; _lead.z += Math.sin(a) * 70;
        _lead.y = Math.max(_lead.y, surf(_lead.x, _lead.z)) + 40;
        cruise = 0.8;
      } else {
        _lead.y = Math.max(_lead.y, surf(m.pos.x, m.pos.z) + 25);
        if (aimDist < 60) cruise = 0.7;
      }
    } else if (P.camp) {
      const a = (game.time.now * 0.3) % (Math.PI * 2);
      _lead.set(P.camp.x + Math.cos(a) * 60, surf(P.camp.x, P.camp.z) + 45, P.camp.z + Math.sin(a) * 60);
    } else {
      const a = (game.time.now * 0.12) % (Math.PI * 2);
      _lead.set(Math.cos(a) * 320, 150, Math.sin(a) * 320 + 80);
    }
    _d.subVectors(_lead, pos);
    const len = _d.length() || 1;
    let wantYaw = Math.atan2(-_d.x, -_d.z), wantPitch = Math.asin(clamp(_d.y / len, -1, 1));

    // ---- look ahead for terrain (and the river banks): climb early enough
    const sp = Math.max(f.speed, 10);
    // the margin grows with the sink rate: prompt dives cover 20 m in under a second
    // (only in a steep dive: a gentle descent onto a low target must not set off a pull-up)
    const margin = ((attacking && aimDist < 80) || (gate && aimDist < 120) ? 4 : 12) + Math.max(0, -f.vel.y - 10) * 0.9;
    for (const t of LOOK_T) {
      const fx = pos.x + (f.vel.x * 0.6 + f.forward.x * sp * 0.4) * t, fz = pos.z + (f.vel.z * 0.6 + f.forward.z * sp * 0.4) * t;
      const need = surf(fx, fz) + margin + sp * 0.08;
      const yAt = pos.y + f.vel.y * t * 0.5;
      if (yAt < need) wantPitchMin = Math.max(wantPitchMin, Math.atan2(need - pos.y + 4, sp * t));
    }
    const agl = f.aglHint ?? (pos.y - surf(pos.x, pos.z));
    if (agl < 6) wantPitchMin = Math.max(wantPitchMin, 0.35);
    // ---- buildings and obstacles ahead: climb over them
    const look = Math.max(60, p.speed * 2);
    for (const t of w.targets || []) {
      if (!t.alive || t.kind === 'bridge' || t.site === 'bridge') continue;     // the bridge shape lives in world.obstacles
      if (gate && Math.hypot(t.pos.x - ap.goal.pos.x, t.pos.z - ap.goal.pos.z) < (ap.goal.radius || 10) + t.radius) continue;   // the ring's own tower: aimed over above
      const rx = t.pos.x - pos.x, rz = t.pos.z - pos.z, along = rx * f.forward.x + rz * f.forward.z;
      if (along < -t.radius || along > look + t.radius) continue;
      const side = Math.abs(rx * f.forward.z - rz * f.forward.x);
      if (side < t.radius + 9 && pos.y < t.pos.y + t.height + 10) { wantPitchMin = Math.max(wantPitchMin, Math.atan2(t.pos.y + t.height + 12 - pos.y, Math.max(8, along))); }
    }
    const ob = w.obstacles;
    if (ob?.query) {
      for (const k of OB_T) {
        const qx = pos.x + f.vel.x * k, qz = pos.z + f.vel.z * k;
        const list = ob.query(qx, qz, 14, _q);
        for (let i = 0; i < list.length; i++) {
          const o = list[i];
          if ((o.y1 ?? 0) + 6 < pos.y) continue;
          const dd = Math.max(6, Math.hypot(o.x - pos.x, o.z - pos.z));
          wantPitchMin = Math.max(wantPitchMin, Math.atan2((o.y1 ?? pos.y) + 8 - pos.y, dd));
        }
      }
    }
    // ---- ceiling
    if (pos.y > (w.layout?.ceiling ?? 420) - 20) wantPitch = Math.min(wantPitch, -0.1);
    wantPitch = clamp(Math.max(wantPitch, Math.min(wantPitchMin, 1.2)), -1.2, 1.2);

    steer(c, dt, wantYaw, wantPitch);
    const err = Math.hypot(wrapAngle(wantYaw - (f.aimYaw ?? f.yaw)), wantPitch - (f.aimPitch ?? f.pitch));
    c.forward = (err > 1.6 ? 0.4 : 1) * cruise * P.cruise;
    // close in but off the path: the turn circle (radius ~ v^2 / a) is too wide to reach it, so brake
    // to tighten the turn, then punch through
    const hs = Math.hypot(f.vel.x, f.vel.z);
    const hx = _lead.x - pos.x, hz = _lead.z - pos.z, hd = Math.hypot(hx, hz) || 1e-3, dy = _lead.y - pos.y;
    const armd = !!ap.target?.def?.armorSpeed;
    if ((attacking || gate) && hs > 5 && !(P.smart && attacking && (armd || aimDist < 60)) && !(P.brute && attacking)) {
      // horizontal turn geometry only: height is handled by the climb / descend command below
      const offPath = Math.acos(clamp((hx * f.vel.x + hz * f.vel.z) / (hd * hs), -1, 1));
      const radius = hs * hs / 40;
      if (hd < radius * 2.5 + 20) {
        if (offPath > 0.9 && hs > 16) c.forward = -1;
        else if (offPath > 0.45 && hs > 24) c.forward = 0.25;
      }
    }
    // close to a target or gate well above or below: climb / descend to its height as well as aiming
    if ((attacking || gate) && hd < 260 && Math.abs(dy) > 3 && Math.abs(dy) > hd * 0.1) {
      c.vertical = clamp(dy * 0.15, -1, 1);
      if (dy < 0 && (wantPitchMin > -0.2 || agl < 15)) c.vertical = Math.max(c.vertical, 0);   // never descend into terrain
      if (diving && dy < 0 && agl > 15) c.vertical = -1;   // angle mode: the descend command carries the dive down onto it
    }
    // boost when lined up on a target (not in the last few metres unless it is armoured)
    const armour = ap.target?.def?.armorSpeed;
    // (a person also boosts to close the last metres on something running at their own speed)
    c.boost = attacking && err < 0.3 && aimDist < 400 && (f.boostCharge > 0.25 || f.boosting) && (aimDist > 25 || !!armour || closingNow < 8);
    // long legs between markers: boost when lined up and there is time to slow down before the next one
    if (ap.mode === 'marker' && aimDist > 220 && err < 0.45 && (f.boostCharge > 0.45 || f.boosting)) c.boost = true;
    if (P.smart && attacking && armd && aimDist < 160 && err < 0.6) { c.forward = 1; c.boost = true; }
    if (diving) { c.forward = 1; c.boost = f.boostCharge > 0.05 || f.boosting; }
    if (settingUp) c.boost = aimDist > 300 && f.boostCharge > 0.8;      // save the boost for the dive
    if (P.brute && attacking) { c.forward = 1; c.boost = aimDist < 250; }
    if (P.boost === false) c.boost = false;
    if (P.boost === 'armour') c.boost = c.boost && !!armour;
    return c;
  }

  function steer(c, dt, wantYaw, wantPitch) {
    const f = game.player.flight;
    const ey = wrapAngle(wantYaw - (f.aimYaw ?? f.yaw)), ep = wantPitch - (f.aimPitch ?? f.pitch);
    // aim rate: brisk when slow, capped at speed so the aim does not run far ahead of what the path can
    // follow (the flight model also keeps the nose within ~40 deg of the path above 25 m/s)
    const sp = f.speed ?? 0, rate = (sp > 20 ? AIM_RATE_FAST : sp > 8 ? AIM_RATE_FAST + (20 - sp) / 12 * (3.2 - AIM_RATE_FAST) : 3.2) * ap.skill;
    c.lookYaw = -clamp(ey * 6 * dt, -rate * dt, rate * dt);
    c.lookPitch = clamp(ep * 6 * dt, -rate * dt, rate * dt);
  }

  // landing: fly toward the pad, slowing on a braking curve and sinking as it closes, then settle over
  // the pad centre and let the landing assist put it down. Velocity is steered in the drone's own frame
  // (forward / strafe), with the error fed back so wind does not push it off the pad.
  const _vd = new THREE.Vector3();
  const padGoal = { pos: new THREE.Vector3() };
  let corrX = 0, corrZ = 0;
  function land(c, dt) {
    const p = game.player, f = p.flight, pos = p.pos, pad = ap.pad;
    if (!pad) return c;
    const dx = pad.pos.x - pos.x, dz = pad.pos.z - pos.z, d = Math.hypot(dx, dz) || 1e-3;
    const padY = pad.pos.y + 1;
    const T = FLIGHT;
    // braking curve: arrive at walking pace
    const want = Math.min(T.cruiseSpeed, Math.sqrt(2 * 3.2 * Math.max(0, d - 1.5)));
    _vd.set(dx / d * want, 0, dz / d * want);
    // integral-ish correction against wind drift (only when slow and close)
    const kI = d < 40 ? 0.8 : 0;
    corrX = clamp(corrX + (_vd.x - f.vel.x) * kI * dt, -6, 6); corrZ = clamp(corrZ + (_vd.z - f.vel.z) * kI * dt, -6, 6);
    if (d >= 40) { corrX *= 0.9; corrZ *= 0.9; }
    const vx = _vd.x + (_vd.x - f.vel.x) * 0.6 + corrX, vz = _vd.z + (_vd.z - f.vel.z) * 0.6 + corrZ;
    // face the pad while far, hold the heading when close
    if (d > 20) steer(c, dt, Math.atan2(-dx, -dz), 0);
    else steer(c, dt, f.aimYaw ?? f.yaw, 0);
    const yaw = f.yaw, hx = -Math.sin(yaw), hz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const along = vx * hx + vz * hz, side = vx * rx + vz * rz;
    c.forward = along >= 0 ? clamp(along / T.cruiseSpeed, 0, 1) : clamp(along / T.reverseSpeed, -1, 0);
    c.strafe = clamp(side / T.strafeSpeed, -1, 1);
    // height: glide down as it closes, stay clear of the ground on the way
    const hs = Math.hypot(f.vel.x, f.vel.z);
    if (d < 3.5 && hs < 2.5) { c.vertical = -1; return c; }
    const targetY = Math.max(padY + clamp(d * 0.25, 6, 60), surf(pos.x, pos.z) + 12);
    c.vertical = clamp((targetY - pos.y) * 0.25, -1, 1);
    return c;
  }

  return ap;
}
