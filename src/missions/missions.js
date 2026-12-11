// The campaign: eight scripted missions plus the endless Long Watch. Data plus small script hooks run by
// the mission director (director.js); the script API (`M`) is documented there. Every mission starts on
// the ground at its launch pad: the director prepends a prelaunch phase that ends at takeoff + `grace`.
//
// Mission fields: id, index, name, tagline, briefing[], rules { win, lose[], length }, conditions,
// pads (launch pad first; forward pads get a repeater), sites (can lose the mission; siteFail overrides
// limits), watch (extra site bars), airframes, batteryScale, repeaters, par { time }, medals { bronze,
// silver, gold } (rating thresholds, derived below), objectives[], grace, skill (enemy skill base),
// adaptive { min, max } (spawn budget bounds, within 0.6x to 1.4x), hotLaunch { groups, text, window },
// siteDamage (scale on damage to defended targets), limit / limitWarn / limitText, tips { reason: sentence },
// rateTime(M) -> { label, frac, tip } (a player-driven rating part in place of time), elite / straggle: false,
// reinforce, events[], phases[], prelaunch(M), setup(M), update(M, dt), finalize(M, success), on {}, outro.
// Phases: { id, name, enter(M), update(M, dt), done(M) | until: trigger, exit(M), on {}, spawns[], comms[] }.
import * as THREE from 'three';
import { heightAt, lakeField, WATER_LEVEL } from '../world/terrain.js';
import { LAYOUT, MAP } from '../world/layout.js';
import { ENEMY_TYPES } from '../enemies/types.js';

export const CONTROL = 'HEARTH';      // the calm ground controller
export const PILOT = 'NEEDLE';        // the player's callsign
/** Rating weights (medals are judged on the rating, not the kill score). */
export const RATING = { primary: 1000, bonus: 800, sites: 1500, time: 1000, airframes: 1200, skill: 1200 };

const DIRS = { N: 'the north', NE: 'the north-east', E: 'the east', SE: 'the south-east', S: 'the south', SW: 'the south-west', W: 'the west', NW: 'the north-west' };
export const dirName = d => DIRS[d] || 'the hills';
export const v = (x, y, z) => new THREE.Vector3(x, y, z);
export const above = (x, z, h) => v(x, heightAt(x, z) + h, z);
/**
 * Armour lesson before Storm Front: one slow heavy crosses south of Relay Hill and leaves again. It attacks
 * nothing; it is optional (a bonus) and marked DIVE ON IT. It only drops to a ram above about 150 km/h, so
 * the pilot learns to climb and dive (or boost) here, where a miss costs nothing.
 */
function teachHeavy(M) {
  const route = M.safeRoute([above(950, 660, 50), above(350, 620, 45), above(-250, 600, 45), above(-950, 560, 50)], { name: 'teach-heavy', radius: 3.6, alt: 'given', maxShift: 40 });
  M.spawn({ type: 'heavy', count: 1, route, tag: 'teach', delay: 20, skill: 0.2, fixed: true,
    onSpawn(M2, e) {
      e.hp = e.maxHp = 1; e.__end = route[route.length - 1];
      if (e.def) e.def = { ...e.def, speed: 11 };
      M2.marker('teach', 'threat', e.pos, 'DIVE ON IT: 151 KM/H', { follow: e });
      M2.say('Slow heavy crossing south of the hill. Optional. Armour: climb, dive on it at 150.', 'info');
    } });
  M.vars.teachLive = true;
}
function teachHeavyUpdate(M) {
  if (!M.vars.teachLive) return;
  const e = M.tagged('teach')[0];
  if (!e) return;
  e.__age = (e.__age || 0) + (M.game.time?.dt || 0);
  if (e.routeDone || e.__age > 150 || Math.hypot(e.pos.x - e.__end.x, e.pos.z - e.__end.z) < 40) {
    M.vars.teachLive = false; M.unmark('teach'); M.game.enemies?.kill?.(e, 'despawn');
    if (M.isOpen('dive')) M.failObjective('dive');
  }
}
export const aliveOf = (M, site) => M.targets(site).filter(t => t.alive);
export const pickAlive = site => M => { const l = aliveOf(M, site); return l.length ? M.pick(l) : null; };
/** How many of a tag are out of the fight (killed, crashed, impacted, escaped or despawned). */
export const removed = (M, tag) => M.spawned(tag) - M.alive(tag);
/** enemy:killed payloads that are not kills: it reached its target (impact) or left the valley (escape). */
export const notKill = p => p.cause === 'impact' || p.cause === 'escape' || p.cause === 'despawn';
const lightningNear = (M, r = 260) => { const p = M.player.pos; const a = M.rng() * Math.PI * 2, d = 30 + M.rng() * r; return above(p.x + Math.cos(a) * d, p.z + Math.sin(a) * d, 0); };
/**
 * Storm lightning, telegraphed: a STRIKE marker and a priority radio call 2 s ahead of every bolt. A drone
 * flying high in the open (45 m+ over the ground, 70 m+ over the lake, nothing taller within 60 m) near the bolt takes 20 damage
 * and a second of static on the feed; low over the ground, in a trench or beside a mast it is safe.
 */
export function strike(M, r) {
  const at = lightningNear(M, r);
  const id = `bolt${M.vars.bolts = (M.vars.bolts || 0) + 1}`;
  M.marker(id, 'threat', v(at.x, at.y + 60, at.z), 'STRIKE', { radius: 80 });
  // every bolt is called, ahead of the queue: the first with the full line, then short
  if (!M.vars.boltSaid) { M.vars.boltSaid = true; (M.sayNow || M.say)(M.pick(BOLT_LINES), 'warn'); } else (M.sayNow || M.say)('Lightning!', 'warn');
  M.event('lightning-warning', { pos: at.clone(), seconds: 2 });
  M.after(2, M2 => {
    M2.unmark(id);
    M2.lightning(at);
    const p = M2.player;
    if (p && p.alive !== false && p.state === 'flying') {
      const ground = heightAt(p.pos.x, p.pos.z), agl = p.pos.y - Math.max(ground, WATER_LEVEL);
      const near = Math.hypot(p.pos.x - at.x, p.pos.z - at.z) < 110;
      const sheltered = agl < (ground < WATER_LEVEL ? 70 : 45);     // over the lake there is room to climb for a dive
      if (near && !sheltered && !tallNear(M2, p.pos, 60)) {
        p.damage?.(20, 'lightning');
        M2.game.systems?.signal?.interfere?.(1.2);
        M2.event('lightning-hit', {});
        M2.say('You took that bolt! Get down low, it is safer by the ground.', 'bad');
      }
    }
    const list = M2.game.enemies?.list || [];
    // a bolt can take a light drone, never an armoured one (it would steal the pilot's dive and his kill)
    for (const e of list) if (e.alive && !e.isBoss && !e.def?.attached && !e.def?.armorSpeed && Math.hypot(e.pos.x - at.x, e.pos.z - at.z) < 70) { M2.game.enemies.kill?.(e, 'crash'); M2.say('Bolt took one of theirs. Lucky.', 'good'); break; }
  });
}
const BOLT_LINES = ['Strike building near you. Get low!', 'Static on the strike meter. Lightning, two seconds!', 'Bolt coming, stay off the high ground!'];
/** Something taller than the drone (mast, tower, house roof) within r metres: it takes the bolt instead. */
function tallNear(M, pos, r) {
  for (const t of M.game.world?.targets || []) {
    if (!t.alive || !t.pos) continue;
    if (Math.hypot(t.pos.x - pos.x, t.pos.z - pos.z) < r && (t.pos.y || 0) + (t.height || 0) > pos.y) return true;
  }
  return false;
}
export function polyLen(pts) { let s = 0; for (let i = 1; i < pts.length; i++) s += pts[i].distanceTo(pts[i - 1]); return s; }
/** First part of a route up to `len` metres. */
export function truncate(pts, len) {
  const out = [pts[0].clone()]; let s = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = pts[i].distanceTo(pts[i - 1]);
    if (s + d >= len) { out.push(pts[i - 1].clone().lerp(pts[i], (len - s) / d)); return out; }
    s += d; out.push(pts[i].clone());
  }
  return out;
}
/** Route restricted to the play area (stops before it leaves). */
export function inside(pts, margin = 80) { const out = []; for (const p of pts) { if (Math.hypot(p.x, p.z) > LAYOUT.playRadius - margin) { if (out.length > 1) break; continue; } out.push(p.clone()); } return out; }
/** Ground-hugging route through 2D control points (resampled, height above ground). */
export function hugRoute(ctrl, h, step = 40) {
  const out = [];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const [ax, az] = ctrl[i], [bx, bz] = ctrl[i + 1], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
    for (let k = 0; k < n; k++) { const x = ax + (bx - ax) * k / n, z = az + (bz - az) * k / n; out.push(above(x, z, h)); }
  }
  const [x, z] = ctrl[ctrl.length - 1]; out.push(above(x, z, h));
  return out;
}

// ===================================================================== 1. First Light
/**
 * The tutorial course threads the valley: the village square, a long leg out to the west fields, under the
 * footbridge and up the river trench, over the weir, back down the trench, and a last ring lined up with the
 * gap under Brindle Bridge. Positions come from the world's river route and landmarks (fallbacks otherwise).
 */
function m1Course(M) {
  const river = M.path(M.route('river'));                 // north -> south along the centreline
  const at = (s, h) => { const p = river.sample(Math.max(0, Math.min(river.length, s)), new THREE.Vector3()); p.y = WATER_LEVEL + h; return p; };
  const down = s => river.heading(s), up = s => river.heading(s) + Math.PI;
  const sBridge = river.project(M.landmark('bridge'));
  const fb = M.landmark('footbridge'), weir = M.landmark('weir');
  const sFoot = fb ? river.project(fb) : sBridge + 250;
  const sWeir = weir ? river.project(weir) : Math.max(0, sBridge - 320);
  const village = M.landmark('village');
  const yawTo = (a, b) => Math.atan2(b.x - a.x, b.z - a.z);
  const g = [];
  // first ring over open ground beside the chapel: the nearest spot (45-90 m out) whose fly-through line
  // misses every house, tree and the chapel itself; well above the spire if nothing is clear
  const pad = M.player?.pos || v(village.x + 200, 0, village.z);
  let first = null;
  for (let r = 45; r <= 90 && !first; r += 15) {
    for (let k = 0; k < 16 && !first; k++) {
      const a = k * Math.PI / 8, x = village.x + Math.sin(a) * r, z = village.z + Math.cos(a) * r;
      const p = v(x, Math.max(heightAt(x, z), WATER_LEVEL) + 28, z), yaw = yawTo(pad, p);
      if (!M.gateHits(p, yaw).length) first = { p, yaw };
    }
  }
  if (first) g.push({ label: 'VILLAGE SQUARE', pos: first.p, yaw: first.yaw, radius: 10 });
  else g.push({ label: 'OVER THE CHAPEL', pos: v(village.x, village.y + 60, village.z), radius: 13 });
  g.push({ label: 'WEST FIELDS', pos: above(-470, -10, 18), radius: 13 });
  // a tall footbridge gets a ring just downstream, sized to the gap under its deck; a low one is
  // threaded over the top (a ring sitting on the deck line)
  const gap = fb ? fb.y - WATER_LEVEL : 29;
  if (gap >= 18) g.push({ label: 'UNDER THE FOOTBRIDGE', pos: at(sFoot + 30, Math.min(12, gap / 2)), yaw: up(sFoot + 30), radius: Math.min(10, gap / 2 - 1.5) });
  else g.push({ label: 'OVER THE FOOTBRIDGE', pos: at(sFoot, gap + 9), yaw: up(sFoot), radius: 8 });
  g.push({ label: 'OVER THE WEIR', pos: at(sWeir, 11), yaw: up(sWeir), radius: 10 });
  g.push({ label: 'TRENCH', pos: at((sWeir + sBridge) / 2, 8), yaw: down((sWeir + sBridge) / 2), radius: 9 });
  g.push({ label: 'BRIDGE GAP', pos: at(sBridge - 70, 6), yaw: down(sBridge - 70), radius: 8 });
  for (let i = 0; i < g.length; i++) if (g[i].yaw == null) g[i].yaw = yawTo(i ? g[i - 1].pos : M.player.pos, g[i].pos);
  return g;
}
const M1_GATES = 6;
const mission1Labels = ['village square', 'west fields', 'footbridge', 'weir', 'trench', 'bridge gap'];
const M1_SAY = {
  1: 'That is one. Long run west to ring two: hold boost (Shift) and pass it above 140 km/h.',
  2: 'Good. East to the river now: footbridge ring, then follow the trench north.',
  3: 'Footbridge done. Stay low in the trench, the walls are close.',
  4: 'Over the weir. Turn around and come back down the trench.',
  5: 'Last ring is lined up with the gap under the bridge. Hold your line straight through.',
};
/** First-mission scouts: slower and far less jumpy than the type default (a per-scout copy of its type data). */
// tutorial scouts: slow and rarely jink (a tail catch at cruise is a ram by the scout type's own rule)
export function gentleScout(M, e) { if (e.def) e.def = { ...e.def, speed: 20, evadeSpeed: 25, evadeChance: 0.15, evadeCooldown: 8, weaveAmp: 0.2 }; }
const m1 = {
  id: 'm1', index: 1, name: 'First Light', tagline: 'Pre-flight, a gate run, first contact',
  conditions: 'dawn', pads: ['pad-a'], sites: ['village'], siteFail: { village: 0.2 }, airframes: 6, grace: 2,
  skill: 0.1, adaptive: { min: 0.9, max: 1.0, groups: false },
  escalate: false,           // the tutorial keeps its own gentle drip of scouts
  par: { time: 240 },
  limit: 720, limitWarn: 120,   // a generous 12 minutes, its clock shown for the last two
  // the ring course against a par of 64 s (full marks), nothing at 104 s (honest pilots fly it in 66 to 83 s):
  // the medal has to be flown for
  rateTime: M => ({ label: 'Course', frac: M.vars.courseT == null ? 0 : Math.max(0, Math.min(1, 1 - (M.vars.courseT - 64) / 40)), tip: 'Fly the rings faster: carry speed through each one and line up the next before you reach it.' }),
  tips: {
    time: 'Scouts jink when you are close and slow: line up from further out, keep your speed and ram straight through.',
    airframes: 'Keep above the trees between rings and slow down before the trench: the walls are close.',
    site: 'Meet the scouts before they reach the houses; they come in low from the marked side.',
    objective: 'After the scouts, land slowly and level on PAD A to finish.',
  },
  rules: { win: 'fly the six-ring course, ram the four scouts, land on PAD A', lose: ['all six airframes lost', 'Brindle Hollow below 20%'], length: '3 to 5 minutes' },
  briefing: [
    'Dawn over Brindle Hollow. Your interceptor sits cold on PAD A at the edge of the village.',
    'Arm the motors, bring the throttle up and lift off. The practice course is six rings in order: over the village square, out to the west fields, the footbridge, up the river trench and over the weir, then back down the trench to a ring lined up with the gap under Brindle Bridge. Then meet the scout flight probing the valley at first light.',
    'Rams win fights: speed is your weapon, a slow bump only hurts you. When the sky is clear, bring the drone home and land it on PAD A.',
  ],
  objectives: [
    { id: 'gates', text: 'Fly the ring course in order', kind: 'primary', total: M1_GATES },
    { id: 'scouts', text: 'Ram the scout flight', kind: 'primary', total: 4 },
    { id: 'land', text: 'Land back on PAD A', kind: 'primary' },
    { id: 'boost', text: 'Boost through ring 2 (140 km/h)', kind: 'bonus' },
    { id: 'bridge', text: 'Fly under Brindle Bridge', kind: 'bonus' },
    { id: 'untouched', text: 'Keep every house standing', kind: 'bonus' },
  ],
  outro: 'Wheels down, Needle. Nice first shift.',
  prelaunch(M) {
    M.say('Needle, Hearth. Morning. You are on PAD A, motors cold.');
    M.say('Arm when ready, then lift off. The prompt on your goggles has the keys.');
  },
  setup(M) { M.axis('scouts', ['N', 'NW', 'W', 'SW', 'NE']); M.axis('scouts2', ['E', 'SE', 'S', 'NE']); },
  on: {
    'player:armed': M => { if (!M.vars.armed) { M.vars.armed = true; if (M.player?.state === 'flying') return; M.say('Motors spinning. Up you go, smooth.', 'good'); } },
    takeoff: M => M.say('Clean lift. Gates are up over the fields, follow the rings.', 'good'),
    underbridge: M => { if (M.isOpen('bridge')) { M.done('bridge'); M.say('Under the bridge! Show-off. I like it.', 'good'); } },
    'player:destroyed': M => M.say('Lost that one. Spare airframe on the pad, go again.', 'warn'),
  },
  phases: [
    { id: 'course', name: 'Gate course', straggle: false,
      enter(M) {
        m1Course(M).forEach((g, i) => M.gate(`gate${i + 1}`, g.pos, { radius: g.radius, yaw: g.yaw, label: `${i + 1} ${g.label}`, index: i, ordered: true }));
        M.plan.course = M.vars.course = mission1Labels;
        M.say('Six rings, in order. The lit one is next. Fly through the middle.');
      },
      on: {
        gate(M) {
          const n = (M.vars.gates = (M.vars.gates || 0) + 1);
          M.progress('gates', n, M1_GATES);
          if (n === M1_GATES) M.vars.courseT = M.phaseTime;
          const say = M1_SAY[n];
          if (say) M.say(say);
          // the boost beat: ring two at the end of the long west run, passed above 39 m/s (140 km/h)
          if (n === 2) {
            const sp = M.player?.flight?.speed ?? 0;
            if (sp >= 39) { M.done('boost'); M.say(`${Math.round(sp * 3.6)} km/h through the ring. That is boost: it is what wins rams.`, 'good'); }
            else { M.failObjective('boost'); M.say(`${Math.round(sp * 3.6)} km/h. Next time hold Shift on the straight: boost is your speed for rams.`, 'info'); }
          }
          // two light set pieces: a scout pair slipping past high after ring two, a puff of wind off the weir
          if (n === 2) {
            M.spawn({ type: 'scout', count: 2, sector: 'scouts2', target: 'relay', tag: 'stray', delay: 6, interval: 2, alt: [90, 120], fixed: true, mark: 'STRAY', onSpawn: gentleScout });
            M.after(9, M2 => M2.say('Two strays crossing high. Rings first, or take them if you are quick.'));
            M.after(60, M2 => M2.despawn('stray'));
          }
          if (n === 3) M.after(4, M2 => { M2.gust(5, 1.35); M2.say('Wind spilling off the weir. Expect a shove.', 'warn'); });
        },
        'enemy:killed'(M, p) {
          if (p.enemy?.tag === 'stray' && !notKill(p) && !M.vars.straySaid) { M.vars.straySaid = true; M.say('Took a stray on the way. Greedy. Good.', 'good'); }
          if (p.enemy?.tag === 'scout' && !notKill(p)) M.progress('scouts', M.killed('scout'), 4);
        },
      },
      update(M) {
        // lost on the course: from 150 s a hint every 60 s with range and bearing to the lit ring; from 240 s the
        // first two scouts come anyway (the rings still have to be flown, and they count toward the four)
        if (M.phaseTime > 150 && M.phaseTime - (M.vars.hintT ?? -99) >= 60) {
          M.vars.hintT = M.phaseTime;
          const g = M.markers.find(m => m.kind === 'gate'), p = M.player?.pos;
          if (g && p) {
            const dx = g.pos.x - p.x, dz = g.pos.z - p.z, d = Math.hypot(dx, dz);
            const dir = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(((Math.atan2(dx, -dz) * 180 / Math.PI + 360) % 360) / 45) % 8];
            M.say(`Lit ring is ${Math.round(d / 10) * 10} m ${dir} of you, Needle. Take your time.`);
          } else M.say('Gate markers are on your screen, Needle. Take your time.');
        }
        if (M.phaseTime > 240 && !M.vars.earlyScouts) {
          M.vars.earlyScouts = true;
          M.say(`Two scouts low from ${dirName(M.plan.axes.scouts)}. Take them when you can, rings after.`, 'warn');
          M.spawn({ type: 'scout', count: 2, sector: 'scouts', target: 'village', tag: 'scout', delay: 3, interval: 2, alt: [40, 70], fixed: true, mark: 'SCOUT', onSpawn: gentleScout });
        }
      },
      done: M => M.isDone('gates'),
    },
    { id: 'contact', name: 'First contact', straggle: false,
      enter(M) {
        M.say(`Contact. Two scouts low from ${dirName(M.plan.axes.scouts)}, heading for the village.`, 'warn');
        M.say('Point the nose at them and keep your speed up. Ram, do not nudge.');
        M.spawn({ type: 'scout', count: 2, sector: 'scouts', target: 'village', tag: 'scout', delay: 3, interval: 2, alt: [40, 70], fixed: true, mark: 'SCOUT', onSpawn: gentleScout });
      },
      on: {
        'enemy:killed'(M, p) {
          if (p.enemy?.tag !== 'scout' || notKill(p)) return;
          const n = M.killed('scout');
          M.progress('scouts', n, 4);
          if (n === 1) M.say('Splash one. That is the job.', 'good');
          if (n === 2) M.say(`Two more on the way, from ${dirName(M.plan.axes.scouts2)} this time.`);
        },
      },
      update(M) {
        // never more than two scouts in the air, six in all (more only if every one of those was lost
        // without a kill, so the objective can always be finished)
        const k = M.killed('scout'), up = M.alive('scout') + M.pending('scout');
        const cap = M.spawned('scout') < 6 || up === 0;
        if (k < 4 && up < Math.min(2, 4 - k) && cap && M.phaseTime > 8) {
          M.spawn({ type: 'scout', count: 1, sector: k >= 2 ? 'scouts2' : 'scouts', target: 'village', tag: 'scout', delay: 5, alt: [40, 70], fixed: true, mark: 'SCOUT', onSpawn: gentleScout });
        }
      },
      done: M => M.killed('scout') >= 4,
    },
    { id: 'recover', name: 'Recover',
      enter(M) {
        const pad = M.pad('pad-a');
        if (pad) M.marker('land', 'land', pad.pos, 'PAD A', { radius: 8 });
        M.say('Sky is clear. Bring her home: slow and level over PAD A, then set her down.');
      },
      on: { 'player:landed': (M, p) => { if (!p?.pad || p.pad.id === 'pad-a' || !M.pad('pad-a')) M.done('land'); } },
      done: M => M.isDone('land'),
    },
  ],
  finalize(M, ok) { const s = M.site('village'); if (ok && s && s.alive === s.total) M.done('untouched'); },
};

// ===================================================================== 2. Crosswind
const m2 = {
  id: 'm2', index: 2, name: 'Crosswind', tagline: 'Two sites, a gale, and the wind keeps turning',
  conditions: 'windy', pads: ['pad-d', 'pad-a'], sites: ['farms', 'village'], siteFail: { farms: 0.22, village: 0.45 }, airframes: 6, grace: 6, skill: 0.3,
  siteDamage: 0.45,
  // teaching beat: the first time the battery drops below 40 %, how to recharge
  update(M) {
    const p = M.player;
    if (!M.vars.batSaid && p && p.state === 'flying' && (p.battery ?? 1) < 0.4) {
      M.vars.batSaid = true;
      M.say('Battery under forty, Needle. Set down on a pad to recharge: hold C over it to land.', 'warn');
    }
  },
  // player-driven, not a clock: raids broken (at least one of each raid downed) out of four
  rateTime: M => ({ label: 'Raids broken', frac: Math.min(1, (M.vars.brokeN || 0) / 4), tip: 'Break every raid: down at least one drone from each before it reaches the farms.' }),
  par: { time: 400 },
  limit: 540,
  tips: {
    'site:farms': 'Hollin Farm is far west: when Hearth calls a raid for the farm, go there at once and boost on the way.',
    'site:village': 'When the wind backs round, fly to the named site before the raid arrives: meet it on the wind side.',
    airframes: 'Gust fronts shove you sideways: keep 30 m over the ground while one is blowing.',
  },
  rules: { win: 'ride out four raids and break at least two of them (hit or down a drone from each)', lose: ['three raids get through untouched', 'Hollin Farm below 22%', 'Brindle Hollow below 45%', 'all six airframes lost'], length: '4 to 7 minutes' },
  briefing: [
    'A gale is coming over the western ridge and the raiders are riding it. You launch from FARM STRIP, beside Hollin Farm, a long way west of Brindle Hollow.',
    'Two sites, eight hundred metres apart, and you cannot sit on both. Each raid comes in on the wind; when the wind backs round, the next raid comes from the new side and goes for the other site. Hearth calls every shift. Reposition early.',
    'Gust fronts roll through without warning and shove you off your line. A spotter may circle the ridge: while it is up, the raids come thicker.',
  ],
  objectives: [
    { id: 'raids', text: 'Break at least two raids', kind: 'primary', total: 2 },
    { id: 'hold', text: 'Keep farm and village standing', kind: 'primary' },
    { id: 'barns', text: 'Lose no barn at Hollin Farm', kind: 'bonus' },
    { id: 'gust', text: 'Ram 3 drones inside a gust front', kind: 'bonus', total: 3 },
  ],
  outro: 'Raids broken. Hollin Farm will see morning.',
  setup(M) {
    // the gale veers twice: each raid has its own side of the valley and its own site
    const first = M.choose('firstSite', ['farms', 'village']);
    M.vars.sites = [first, first === 'farms' ? 'village' : 'farms', M.pick(['farms', 'village']), 'both'];
    M.axis('w1', ['W', 'NW', 'SW']); M.axis('w2', ['N', 'NE']); M.axis('w3', ['S', 'SW', 'SE']); M.axis('w4', ['W', 'NW', 'N']);
    M.vars.spotterAt = M.choose('spotterAt', [[-1050, -380], [-1080, 260], [-980, -620]]);
  },
  prelaunch(M) { M.say('Needle, Hearth. Wind is from the west and building. Lift when ready.'); },
  events: [
    { id: 'gustfront', at: [35, 65], repeat: [50, 75], max: 5,
      run(M) { M.gust(14, 1.75); M.say('Gust front coming through. Hold your line.', 'warn'); } },
  ],
  on: {
    'enemy:killed'(M, p) {
      if (!p.byPlayer) return;
      if (M.active.gustfront > 0 && M.isOpen('gust')) M.progress('gust', (M.vars.gk = (M.vars.gk || 0) + 1), 3);
      if (p.enemy?.tag === 'spotter') M.say('Spotter down. They are flying blind now.', 'good');
    },
    'target:destroyed'(M, p) { if (p.target?.kind === 'barn') { M.failObjective('barns'); M.say(`${p.target.name} is down.`, 'bad'); } },
    'site:critical': (M, p) => M.say(p.site === 'farms' ? 'Hollin Farm is burning. Get back west.' : 'Brindle Hollow is hurting.', 'bad'),
  },
  phases: [
    raid(1, 'Raid one', M => [
      { type: 'scout', count: 4, interval: 1.5 },
      { type: 'kamikaze', count: 2, delay: 12, interval: 3 },
    ], M => { const [x, z] = M.vars.spotterAt; M.spawn({ type: 'jammer', count: 1, pos: above(x, z, 120), anchor: above(x, z, 0), target: 'farms', tag: 'spotter', delay: 20, skill: 0.2, fixed: true, mark: 'SPOTTER', onSpawn: slowJammer }); }),
    windShift(2),
    raid(2, 'Raid two', M => [
      { type: 'scout', count: 3, interval: 1.5 },
      { type: 'kamikaze', count: 3, delay: 6, interval: 4 },
      { type: 'splitter', count: 1, delay: 16 },
    ]),
    windShift(3),
    raid(3, 'Raid three', M => [
      { type: 'bomber', count: 1 },
      { type: 'scout', count: 3, delay: 4, interval: 1.5 },
      { type: 'kamikaze', count: 3, delay: 14, interval: 3 },
    ]),
    windShift(4),
    raid(4, 'Raid four', M => [
      { type: 'scout', count: 4, interval: 1, site: 'farms' },
      { type: 'kamikaze', count: 4, delay: 5, interval: 3, site: 'village' },
      { type: 'bomber', count: 1, delay: 10, site: 'farms' },
      { type: 'swarmlet', count: 6, delay: 20, spread: 30, site: 'village' },
    ]),
  ],
  finalize(M, ok) { if (!ok) return; M.done('hold'); if (M.isOpen('barns')) M.done('barns'); },
};
const RAIDS_NEED = 2;
const SITE_SAY = { farms: 'Hollin Farm', village: 'Brindle Hollow', both: 'both sites' };
function raid(n, name, groups, extra) {
  return {
    id: `raid${n}`, name, intensity: n === 4 ? 0.15 : 0,
    enter(M) {
      const site = M.vars.sites[n - 1], axis = `w${n}`, spot = M.alive('spotter') > 0;
      if (n === 1) M.world?.setWindDir?.(windFrom(M.plan.axes.w1), 2);
      M.say(`${name} from ${dirName(M.plan.axes[axis])}, going for ${SITE_SAY[site]}.${spot ? ' The spotter is guiding them.' : ''}`, 'warn');
      for (const g of groups(M)) M.spawn({ ...g, sector: axis, target: g.site || (site === 'both' ? 'village' : site), tag: `r${n}` });
      if (spot && n > 1) M.spawn({ type: 'kamikaze', count: 2, sector: axis, target: site === 'both' ? 'farms' : site, tag: `r${n}`, delay: 22, interval: 2 });
      const mk = site === 'both' ? null : M.landmark(site === 'farms' ? 'farms' : 'village') || farmsPos();
      if (mk) M.marker('defend', 'objective', mk, `DEFEND ${SITE_SAY[site].toUpperCase()}`, { radius: 90 });
      extra?.(M);
    },
    // the raid is over when its own tag (split swarmlets included) is cleared, or after 100 s (130 s for the
    // first, which a pilot still climbing off the pad meets late); it counts as broken if the pilot downed or
    // hit at least one of it (an armoured bomber that survives a ram still breaks up). Two of four are needed.
    done: M => M.cleared(`r${n}`) || M.phaseTime > (n === 1 ? 130 : 100),
    exit(M) {
      M.unmark('defend');
      const broke = M.killed(`r${n}`) >= 1 || M.tagged(`r${n}`).some(e => e.maxHp && e.hp < e.maxHp);
      if (broke) M.vars.brokeN = (M.vars.brokeN || 0) + 1;
      M.progress('raids', Math.min(RAIDS_NEED, M.vars.brokeN || 0), RAIDS_NEED);
      if (!broke && 4 - n < RAIDS_NEED - (M.vars.brokeN || 0)) { M.failObjective('raids'); M.fail('raids', 'Too many raids got through untouched.'); return; }
      M.say(!broke ? `${name} got through untouched.` : n < 4 ? `${name} broken.` : 'That was the last of them.', broke ? 'good' : 'bad');
    },
  };
}
const farmsPos = () => above(LAYOUT.sites.farms.x, LAYOUT.sites.farms.z, 0);
const COMPASS = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
/** World wind angle for a wind coming FROM compass sector `axis` (raids spawn upwind at (sin b, -cos b); the world wind blows toward (sin a, cos a)). */
const windFrom = axis => -(COMPASS[axis] ?? 270) * Math.PI / 180;
function windShift(n) {
  return {
    id: `shift${n}`, name: 'Wind shift', until: { time: 9 },
    enter(M) {
      const axis = M.plan.axes[`w${n}`];
      M.world?.setWindDir?.(windFrom(axis), 8);
      M.event('windshift', { axis, site: M.vars.sites[n - 1] });
      M.say(`Wind is backing round. Next raid comes from ${dirName(axis)}, for ${SITE_SAY[M.vars.sites[n - 1]]}. Move now.`, 'warn');
    },
  };
}

// ===================================================================== 3. Iron Road
const TRUCKS = 5;
const m3 = {
  id: 'm3', index: 3, name: 'Iron Road', tagline: 'Escort the convoy over Brindle Bridge',
  conditions: 'day', pads: ['pad-d', 'pad-a'], sites: ['bridge'], watch: ['convoy'], airframes: 5, grace: 0, skill: 0.4,
  elite: false,            // no ELITE hunter: it would drag the escort away from the trucks
  siteDamage: 0.7,
  par: { time: 400 },
  limit: 540,
  // the convoy's timing is fixed: rate how much of it got home, not the clock
  rateTime: M => ({ label: 'Convoy', frac: (M.vars.trucks || []).reduce((a, t) => a + (t.alive && t.progress >= 0.999 ? 0.6 + 0.4 * (t.hp / (t.maxHp || 1)) : 0), 0) / TRUCKS, tip: 'Bring more trucks home, and in better shape: kill dive drones before they reach the road.' }),
  tips: {
    bridge: 'When the bombers turn for the bridge, be at the bridge first: take the bombers before their run, the scouts can wait.',
    'site:bridge': 'When the bombers turn for the bridge, be at the bridge first: take the bombers before their run, the scouts can wait.',
    convoy: 'Stay over the lead truck and kill whatever dives at the road; the hunters can be outrun.',
    time: 'The convoy only pushes on through trouble with you within 400 m of the lead truck: stay close.',
    objective: 'Escorting means fighting: down at least two of the drones that come for the road.',
  },
  objectiveText: { raiders: 'The trucks got in, but the escort never fought.' },
  rules: { win: 'three of the five trucks reach the plant gate inside the 8:00 delivery window (downing two raiders is a bonus)', lose: ['three trucks destroyed', 'a span of Brindle Bridge drops before the convoy has crossed', 'the delivery window runs out', 'all five airframes lost'], length: '6 to 8 minutes' },
  hotLaunch: { groups: [{ type: 'scout', count: 2, sector: 'north', target: pickAlive('convoy'), tag: 'hot', interval: 2, alt: [40, 70] }], text: 'Scouts already inbound on the trucks. Scramble!', window: 45 },
  briefing: [
    'Five supply trucks are bringing transformer parts to Kessler Station. Their road runs in from the west past FARM STRIP, over Brindle Bridge and in at the plant gate.',
    'This is a hot launch: scouts are already inbound as you arm. The trucks stop dead when hostiles come within 150 m and roll again once the road has been clear for six seconds. They only push on through trouble with you overhead. They will not move without you within a kilometre, and escorting means fighting: two raiders downed is a bonus, and every one you down buys the trucks a push. Kessler needs the parts inside eight minutes.',
    'Bombers will go for the bridge: if one span drops before the convoy is across, the road is cut and the job is over.',
    'Expect a pair of hunters. They are after you, not the trucks. Out-turn them, or lead them into the ground.',
  ],
  objectives: [
    { id: 'escort', text: 'Bring 3 trucks to the plant gate', kind: 'primary' },
    { id: 'bridgeok', text: 'Keep the bridge up till across', kind: 'primary' },
    { id: 'raiders', text: 'Down 2 raiders', kind: 'bonus', total: 2 },
    { id: 'halts', text: 'No convoy halt longer than 10 s', kind: 'bonus' },
    { id: 'hunters', text: 'Down the hunter pair', kind: 'bonus', total: 2 },
  ],
  outro: 'Convoy is inside the gate. Kessler says thank you.',
  setup(M) {
    M.axis('north', ['N', 'NW', 'NE']);
    M.axis('bridge', ['N', 'NE', 'E', 'S']);
    // the road end at the west rim has cars parked on it: the column forms up 60 m further in
    const road = M.route('convoy'), cut = Math.max(0, road.findIndex((p, i) => i > 0 && polyLen(road.slice(0, i + 1)) > 60));
    const path = M.path(M.safeRoute(road.slice(cut), { name: 'convoy', radius: 1.3, alt: 'road', height: 2, maxShift: 2.5, skip: ['bridgeDeck', 'bridgePier', 'abutment', 'bridgeRail'] }));
    M.vars.path = path;
    M.vars.bridgeS = path.project(M.landmark('bridge'));
    M.vars.trucks = []; M.vars.movers = [];
    for (let i = 0; i < TRUCKS; i++) {
      const s = Math.max(0, 100 - i * 22);
      const pos = path.sample(s, new THREE.Vector3());
      const kind = i === 2 ? 'tanker' : 'truck';
      const t = M.actor(kind, { pos, yaw: path.heading(s), hp: 100, name: kind === 'tanker' ? `Tanker ${i + 1}` : `Truck ${i + 1}`, site: 'convoy', radius: 4.5, height: 4, defended: true, weight: 2.2 });
      M.vars.trucks.push(t);
      M.vars.movers.push(M.follow(t, path, { start: s, speed: 0 }));
    }
    M.marker('convoy', 'friendly', M.vars.trucks[0].pos, 'CONVOY', { follow: M.vars.trucks[0], offsetY: 6, keep: true });
  },
  prelaunch(M) { M.say('Needle, Hearth. Convoy is on the west road and they have company already. Get up there.', 'warn'); },
  events: [
    { id: 'hunters', at: [60, 110],
      run(M) { M.spawn({ type: 'hunter', count: 2, sector: M.pick(['E', 'S', 'N']), tag: 'hunter', interval: 4, alt: [60, 100], skill: 0.45, fixed: true }); M.event('reinforcements', { type: 'hunter', count: 2 }); M.say('Two hunters inbound. They want you, not the trucks. Turn tight, use the ground.', 'warn'); } },
  ],
  reinforce: { group: { type: 'kamikaze', count: 2, sector: 'north', target: pickAlive('convoy'), tag: 'extra' }, text: 'More dive drones for the trucks.', minAdapt: 0.4, cooldown: 70, max: 2 },
  on: {
    takeoff: M => {
      M.vars.rolling = true; M.say('Convoy rolling. Keep them breathing.');
      M.timer('DELIVERY', 480, { warn: 60, onExpire: M2 => M2.fail('time', 'The delivery window closed. The parts did not arrive.') });
    },
    'enemy:killed'(M, p) {
      if (p.enemy?.tag === 'hunter' && !notKill(p)) M.progress('hunters', M.killed('hunter'), 2);
      // an escort fights: two drones downed by the pilot (any type) are part of the job
      if (!notKill(p) && p.byPlayer !== false) M.vars.downed = (M.vars.downed || 0) + 1;
      if (!notKill(p) && p.byPlayer !== false && M.isOpen('raiders')) { M.progress('raiders', M.vars.downed, 2); if (M.vars.downed >= 2) M.done('raiders'); }
    },
    'target:destroyed'(M, p) {
      if (p.target?.site === 'convoy') {
        const left = M.vars.trucks.filter(t => t.alive).length;
        if (left < 3) M.fail('convoy', 'Three trucks lost. The delivery is off.');
        else M.say(`Lost ${p.target.name}. ${left} still rolling, we need three.`, 'bad');
      }
      if (p.target?.site === 'bridge' && !M.vars.crossed) M.fail('bridge', `${p.target.name} is down and the road is cut. The convoy cannot cross.`);
    },
  },
  update(M, dt) {
    const V = M.vars;
    if (!V.rolling) return;
    // the convoy halts while hostiles are within 150 m of a truck, rolls 6 s after the last one, and pushes
    // through after 25 s only with the interceptor overhead (within 400 m of the lead truck): an absent
    // pilot leaves it parked under the drones until the delivery window closes
    const en = M.game.enemies?.list || [];
    let threat = false;
    for (const t of V.trucks) {
      if (!t.alive || t.progress >= 0.999) continue;
      // threats are drones after the trucks: hunters (after the pilot), idle loiterers and bombers heading home
      // after their run do not stop the column
      for (const e of en) if (e.alive && !e.def?.attached && e.type !== 'hunter' && !HARMLESS.has(e.state) && Math.abs(e.pos.x - t.pos.x) < 150 && Math.abs(e.pos.z - t.pos.z) < 150 && e.pos.distanceTo(t.pos) < 150) { threat = true; break; }
      if (threat) break;
    }
    if (threat) V.clearFor = 0; else V.clearFor = (V.clearFor || 0) + dt;
    if (V.halted) {
      V.haltFor += dt;
      if (V.haltFor > 10 && M.isOpen('halts')) M.failObjective('halts');
      if (V.clearFor >= 6) { V.halted = false; M.say(M.pick(GO_LINES)); }
      // pushes through with the escort overhead: once for free, again each time the escort has downed a drone since
      else if (V.haltFor > 25 && escortNear(M, 400) && (!V.pushed || (V.downed || 0) > V.pushedAt)) { V.pushed = true; V.pushedAt = V.downed || 0; V.halted = false; V.pushing = 8; M.say(M.pick(PUSH_LINES), 'warn'); }
      else if (V.haltFor > 25 && !V.askedFor) { V.askedFor = true; M.say('Convoy will not move without cover. Get over the lead truck.', 'warn'); }
    } else if (threat && !(V.pushing > 0)) { V.halted = true; V.haltFor = 0; V.askedFor = false; M.say(M.pick(HALT_LINES), 'warn'); M.event('convoy-halt', {}); }
    if (V.pushing > 0) V.pushing -= dt;
    // no escort, no convoy: with the interceptor more than 1 km from the lead truck for 15 s it waits for cover
    V.noCover = escortNear(M, 1000) ? 0 : (V.noCover || 0) + dt;
    if (V.noCover > 15 && !V.waitSaid) { V.waitSaid = true; M.say('Convoy is holding for cover. Get over the lead truck.', 'warn'); }
    if (V.noCover <= 15) V.waitSaid = false;
    for (const m of V.movers) { m.speed = 5.5; m.stopped = V.halted || V.noCover > 15; }
    const arrived = V.trucks.filter(t => t.alive && t.progress >= 0.999).length;
    const lead = Math.max(0, ...V.trucks.filter(t => t.alive).map(t => t.progress || 0));
    M.progress('escort', arrived >= 1 ? arrived / 3 : lead * 0.3);
    if (!V.crossed && convoyTail(M) >= V.bridgeS + 70) {
      V.crossed = true;
      const s = M.sites.find(x => x.id === 'bridge'); if (s) s.lose = false;    // no longer decides the mission, still rated
      M.done('bridgeok');
      M.say('Every truck is over the river.', 'good');
    }
  },
  phases: [
    { id: 'road', name: 'West road', escalate: false,
      enter(M) {
        M.spawn({ type: 'scout', count: 3, sector: 'north', target: pickAlive('convoy'), tag: 'w1', delay: 35, interval: 2 });
        M.spawn({ type: 'kamikaze', count: 2, sector: 'north', target: pickAlive('convoy'), tag: 'w1', delay: 70, interval: 3 });
      },
      done: M => convoyAt(M) >= M.vars.bridgeS - 280,
    },
    { id: 'bridge', name: 'Brindle Bridge', intensity: 0.1, escalate: false,
      enter(M) {
        M.say(`Bombers turning for the bridge from ${dirName(M.plan.axes.bridge)}. If a span drops, the road is cut.`, 'warn');
        M.spawn({ type: 'bomber', count: 3, sector: 'bridge', target: 'bridge', tag: 'w2', interval: 7, fixed: true });
        M.spawn({ type: 'bomber', count: 1, sector: 'bridge', target: 'bridge', tag: 'w2', delay: 40, fixed: true });
        M.spawn({ type: 'kamikaze', count: 2, sector: 'bridge', target: 'bridge', tag: 'w2', delay: 15, interval: 3 });
        M.spawn({ type: 'scout', count: 2, sector: 'north', target: pickAlive('convoy'), tag: 'w2', delay: 8, interval: 2 });
      },
      done: M => !!M.vars.crossed,
    },
    { id: 'run', name: 'Last mile',
      enter(M) {
        M.say('Last stretch to the gate.', 'good');
        M.spawn({ type: 'swarmlet', count: 6, sector: 'E', target: pickAlive('convoy'), tag: 'w3', delay: 4, spread: 30 });
        M.spawn({ type: 'scout', count: 2, sector: 'SE', target: pickAlive('convoy'), tag: 'w3', delay: 10, interval: 2 });
      },
      done: M => M.vars.trucks.every(t => !t.alive || t.progress >= 0.999),
    },
  ],
  finalize(M, ok) {
    if (!ok) return;
    M.done('escort');
    if (M.isOpen('halts')) M.done('halts');
  },
};
export const HARMLESS = new Set(['loiter', 'egress', 'leave']);
export const HALT_LINES = ['Convoy holding, hostiles near the trucks.', 'Trucks are stopping. Drones over the road.', 'Column halted. Clear them off the road.'];
export const GO_LINES = ['Road is clear, convoy moving.', 'Trucks rolling again.', 'Clear. Column is moving.'];
export const PUSH_LINES = ['With you overhead the convoy pushes on.', 'Lead driver says go. Cover them through.', 'Convoy pushing through under your cover.'];
export const escortNear = (M, r) => { const p = M.player, lead = M.vars.trucks.find(t => t.alive && t.progress < 0.999); return !!(p && lead && p.alive !== false && (p.state === 'flying' || p.state === 'launching') && p.pos.distanceTo(lead.pos) < r); };
export const convoyAt = M => Math.max(0, ...M.vars.trucks.filter(t => t.alive).map(t => (t.progress || 0) * M.vars.path.length));
export const convoyTail = M => { const a = M.vars.trucks.filter(t => t.alive); return a.length ? Math.min(...a.map(t => (t.progress || 0) * M.vars.path.length)) : 0; };

// ===================================================================== 4. Static
// emitter spots: all within 900 m of the relay mast and inside the play area, so every one can be reached
const JAM_SPOTS = [[-620, 520], [520, 260], [-420, -250], [380, 900], [-760, 250], [760, -60], [-120, 980], [230, -380]];
const JAM_HOME = [LAYOUT.sites.relay.x, LAYOUT.sites.relay.z];
const m4 = {
  id: 'm4', index: 4, name: 'Static', tagline: 'Hunt the jammers in the rain',
  conditions: 'rain', pads: ['pad-c', 'pad-a'], sites: ['relay'], airframes: 5, grace: 6, skill: 0.4,
  siteDamage: 0.45,
  par: { time: 330 },
  // player-driven: each emitter run down quickly once it lit up (the reboot is a fixed 90 s and not rated)
  rateTime: M => ({ label: 'Emitter hunt', frac: (M.vars.hunt || []).reduce((a, x) => a + x, 0) / Math.max(1, M.vars.jamTotal || 5), tip: 'Run each emitter down sooner: fly straight at the centre of its circle as soon as it appears.' }),
  limit: 480,
  tips: {
    'site:relay': 'Swarm packs hit the hill about once a minute: between emitters, sweep the hill once, then go back to the hunt.',
    relay: 'Swarm packs hit the hill about once a minute: between emitters, sweep the hill once, then go back to the hunt.',
    time: 'Fly straight at the centre of each emitter circle: it tightens every few seconds and is 30 m wide after 90 s.',
  },
  rules: { win: 'silence every jammer, hold Relay Hill while the link reboots, clear the hill', lose: ['the relay mast is destroyed', 'all five airframes lost'], length: '4 to 6 minutes' },
  briefing: [
    'Rain over the valley and the control link is full of noise. Jammer drones are loitering at stand-off range eating your link: the closer you get to one, the worse it gets.',
    'Hearth takes direction-finding fixes on each emitter. The first fix is a wide circle; every few seconds it tightens. Run them down. They move when you close in, but never far from the hill.',
    'Meanwhile a swarm hits Relay Hill about once a minute. When the last emitter is down the relay needs 90 seconds to reboot the link, and they will throw everything at it. If the mast goes, the mission goes with it.',
  ],
  objectives: [
    { id: 'jammers', text: 'Silence the jammers', kind: 'primary', total: 4 },
    { id: 'relay', text: 'Keep the relay mast up', kind: 'primary' },
    { id: 'reboot', text: 'Hold the hill while it reboots', kind: 'primary' },
    { id: 'link', text: 'Never lose the link', kind: 'bonus' },
    { id: 'swarm', text: 'Down 10 swarmlets', kind: 'bonus', total: 10 },
    { id: 'dive', text: 'Dive-kill the slow heavy', kind: 'bonus' },
  ],
  outro: 'Link is clean. Hearth reads you five by five.',
  setup(M) { M.vars.jamTotal = 4; M.vars.spots = M.shuffle(JAM_SPOTS).slice(0, 5); M.plan.spots = M.vars.spots; M.axis('swarm', ['N', 'E', 'S', 'W', 'SE', 'SW']); M.axis('swarm2', ['NE', 'NW', 'SE', 'SW']); },
  prelaunch(M) { M.say('Needle, Hearth. You will hear the noise on the link as soon as you lift. Go find it.'); },
  reinforce: { group: { type: 'swarmlet', count: 6, sector: 'swarm2', target: 'relay', tag: 'sw', spread: 30 }, text: 'More swarm on the hill.', minAdapt: 0.35, cooldown: 60, max: 2 },
  events: [
    { id: 'jamming', at: [70, 110], phases: ['sweep', 'surge'],
      run(M) {
        const [x, z] = M.vars.spots[4];
        M.spawn({ type: 'jammer', count: 1, pos: above(x, z, 80), tag: 'jammer', skill: 0.5, onSpawn: dfMark });
        M.event('jamming', { extra: true });
        M.vars.extraJam = true; M.vars.jamTotal = 5;
        M.progress('jammers', M.killed('jammer'), 5);
        M.say(`Another emitter just lit up. ${5 - Math.min(4, M.killed('jammer'))} on the list now.`, 'warn');
      } },
    // the swarm clock: a pack of swarmlets on the hill about once a minute (55 s, six at most) until the link is back
    { id: 'swarmclock', at: [50, 55], repeat: [55, 55], max: 6, phases: ['sweep', 'surge'],
      run(M, d) { M.spawn({ type: 'swarmlet', count: 3, sector: d.count % 2 ? 'swarm' : 'swarm2', target: 'relay', tag: 'sw', spread: 30 }); if (d.count === 1) M.say('Swarm on the hill. They will keep coming every minute or so.', 'warn'); } },
  ],
  on: {
    'enemy:killed'(M, p) {
      if (p.enemy?.tag === 'jammer') jamProgress(M, p.enemy);
      if (p.enemy?.type === 'swarmlet' && !notKill(p) && p.byPlayer !== false) M.progress('swarm', (M.vars.swk = (M.vars.swk || 0) + 1), 10);
      if (p.enemy?.tag === 'teach' && !notKill(p) && p.byPlayer !== false) { M.vars.teachLive = false; M.unmark('teach'); M.done('dive'); M.say('That is how armour comes down: speed from height. You will need it.', 'good'); }
    },
    'ram:deflect': (M, p) => { if (p.enemy?.tag === 'teach' && !M.vars.teachBounce) { M.vars.teachBounce = true; M.say(`Bounced at ${Math.round((p.speed || 0) * 3.6)}. Needs 150 km/h: climb 40 m and dive on it.`, 'warn'); } },
    'signal:lost': M => { if (M.isOpen('link')) { M.failObjective('link'); M.say('Lost you for a second there. Shake it off.', 'warn'); } },
    'target:destroyed': (M, p) => { if (p.target?.id === 'relay-mast') M.fail('relay', 'The relay mast is down. We are deaf and blind.'); },
  },
  update(M, dt) { dfUpdate(M, dt); teachHeavyUpdate(M); },
  phases: [
    { id: 'sweep', name: 'Sweep',
      enter(M) {
        M.say('Two emitters out there. Bearings coming as the fixes firm up.', 'warn');
        for (let i = 0; i < 2; i++) { const [x, z] = M.vars.spots[i]; M.spawn({ type: 'jammer', count: 1, pos: above(x, z, 75), tag: 'jammer', delay: i * 3, skill: 0.4, onSpawn: dfMark }); }
      },
      done: M => removed(M, 'jammer') >= 2,
    },
    { id: 'surge', name: 'Surge', intensity: 0.1,
      enter(M) {
        M.say('Two more emitters up, and the swarm is thickening on the hill.', 'warn');
        for (let i = 2; i < 4; i++) { const [x, z] = M.vars.spots[i]; M.spawn({ type: 'jammer', count: 1, pos: above(x, z, 85), tag: 'jammer', delay: (i - 2) * 6, skill: 0.55, onSpawn: dfMark }); }
        M.spawn({ type: 'splitter', count: 1, sector: 'swarm', target: 'relay', tag: 'sp', delay: 15 });
        teachHeavy(M);
        M.spawn({ type: 'scout', count: 3, sector: 'swarm', target: 'relay', tag: 'sc', delay: 45, interval: 2 });
      },
      done: M => M.alive('jammer') === 0 && M.pending('jammer') === 0 && removed(M, 'jammer') >= M.vars.jamTotal,
    },
    { id: 'reboot', name: 'Link reboot', intensity: 0.15, escalate: false,
      enter(M) {
        M.say('Emitters are quiet. The relay needs 90 seconds to reboot the link. Hold the hill.', 'warn');
        M.timer('LINK REBOOT', 90, { warn: 20 });
        M.marker('hill', 'objective', M.landmark('relay'), 'DEFEND RELAY', { radius: 80 });
        M.spawn({ type: 'swarmlet', count: 4, sector: 'swarm', target: 'relay', tag: 'rb', delay: 8, spread: 30 });
        M.spawn({ type: 'kamikaze', count: 2, sector: 'swarm2', target: 'relay', tag: 'rb', delay: 28, interval: 4 });
        M.spawn({ type: 'swarmlet', count: 4, sector: 'swarm2', target: 'relay', tag: 'rb', delay: 52, spread: 30 });
        M.spawn({ type: 'kamikaze', count: 2, sector: 'swarm', target: 'relay', tag: 'rb', delay: 72, interval: 3 });
      },
      until: { time: 90 },
      exit(M) { M.unmark('hill'); M.done('reboot'); M.say('Link is back up. Now clear the hill.', 'good'); },
    },
    { id: 'mop', name: 'Mop up', escalate: false, until: { any: [{ cleared: true }, { time: 90 }] }, enter(M) { M.say('Clean up whatever is left on the hill.', 'good'); } },
  ],
  finalize(M, ok) { if (!ok) return; if (M.isOpen('link')) M.done('link'); M.done('relay'); },
};
/** Emitters the pilot has to hunt (M4, M8): one clean ram silences one. */
function dfMark(M, e) { slowJammer(M, e); e.hp = e.maxHp = 1; M.marker(`jam${e.id}`, 'threat', e.pos, 'EMITTER ±240m', { radius: 240 }); }
/**
 * Mission jammers flee at 24 m/s, not the type's 31: a clean ram needs 12 m/s of closing speed, so a fleeing
 * emitter can be run down at cruise (and faster with boost). A per-jammer copy of its type data.
 */
function slowJammer(M, e) { if (e.def && e.def.fleeSpeed > 24) e.def = { ...e.def, fleeSpeed: 24 }; }
function jamProgress(M, e) {
  M.unmark(`jam${e.id}`);
  // M4's rating: how fast each emitter was run down once it lit up (40 s full marks, 140 s nothing)
  if (e && !e.__hunted) { e.__hunted = true; (M.vars.hunt ||= []).push(Math.max(0, Math.min(1, 1 - ((e.age || 0) - 40) / 100))); }
  const total = M.vars.jamTotal || 2;
  const n = Math.min(total, M.killed('jammer'));
  M.progress('jammers', n, total);
  if (M.vars.jamSaid === n) return;           // one line per emitter
  M.vars.jamSaid = n;
  M.say(n >= total ? 'That is the last emitter.' : `Emitter down. ${total - n} to go.`, 'good');
}
/** Direction finding: every 3 s each emitter's circle tightens; emitters are kept within reach of the hill. */
function dfUpdate(M, dt) {
  M.vars.df = (M.vars.df || 0) - dt;
  for (const e of M.tagged('jammer')) {
    const dx = e.pos.x - JAM_HOME[0], dz = e.pos.z - JAM_HOME[1], d = Math.hypot(dx, dz), r = Math.hypot(e.pos.x, e.pos.z);
    if (d > 900) { e.pos.x = JAM_HOME[0] + dx * 900 / d; e.pos.z = JAM_HOME[1] + dz * 900 / d; }
    if (r > LAYOUT.playRadius - 100) { const k = (LAYOUT.playRadius - 100) / r; e.pos.x *= k; e.pos.z *= k; }
  }
  if (M.vars.df > 0) return;
  M.vars.df = 3;
  for (const e of M.tagged('jammer')) {
    e.__fix = (e.__fix || 0) + 1;
    // the circle tightens slowly (it starts again when the emitter relocates) but is 30 m after 90 s, always
    const err = (e.age || 0) > 90 ? 30 : Math.max(30, 240 - 12 * e.__fix);
    const m = M.markers.find(k => k.id === `jam${e.id}`);
    if (!m) continue;
    const a = M.rng() * Math.PI * 2, d = err * 0.6 * M.rng();
    m.pos.set(e.pos.x + Math.cos(a) * d, e.pos.y, e.pos.z + Math.sin(a) * d);
    m.radius = err;
    m.label = err <= 30 ? 'EMITTER' : `EMITTER ±${Math.round(err)}m`;
  }
}

// ===================================================================== 5. Night Shift
const m5 = {
  id: 'm5', index: 5, name: 'Night Shift', tagline: 'Keep the lights on at Kessler until dawn',
  conditions: 'night', pads: ['pad-b', 'pad-a'], sites: ['plant'], siteFail: { plant: 0.35 }, airframes: 5, grace: 0, skill: 0.45,
  batteryScale: 0.6,
  siteDamage: 0.55,
  elite: false,            // no ELITE hunter: the night is about the plant, not a duel
  par: { time: 420 },
  limit: 540,
  escalate: false,           // the night is fixed-length: the DAWN clock, not escalation, sets the pace
  rateTime: M => ({ label: 'Plant uptime', frac: 1 - (M.vars.darkT || 0) / 120, tip: 'Keep the plant lit: guard the substation in the midnight push, and restart fast if it goes dark.' }),
  tips: {
    'site:plant': 'Take the bombers first and meet them out past the fence; pit on PAD B, not PAD A, to stay close.',
    bombers: 'Bombers leave after their run: catch each one on its way in, before it reaches the plant.',
    objective: 'A dark plant cooks itself: when the substation goes, land on PAD B and hold for four seconds at once.',
    dark: 'A dark plant cooks itself: when the substation goes, land on PAD B and hold for four seconds at once.',
    airframes: 'The packs are cold: watch the battery and set down gently on a pad before it runs flat.',
  },
  rules: { win: 'hold Kessler Station until first light (6 minutes) with no more than two bombers getting away', lose: ['Kessler below 35%', 'a third bomber escapes', 'all five airframes lost'], length: '6 to 7 minutes' },
  // the first minute is quiet: one teaching contact in the dark, lit by the searchlights
  hotLaunch: { groups: [{ type: 'scout', count: 1, sector: 'a', target: 'plant', tag: 'hot', alt: [40, 60], mark: 'CONTACT', onSpawn: gentleScout }], text: 'One contact on the fence line. The searchlights will pick it out. Scramble!', window: 40 },
  briefing: [
    'Night over Kessler Station. Bomber runs are expected until first light: hold the plant for six minutes. Six bombers are expected; if three of them get away, Kessler is finished. This is a hot launch: one contact is already on the fence. The big push comes around midnight, the middle of the shift.',
    'Your packs are cold-soaked and the battery will not last the shift. Set down gently on a pad to recharge; every second on the pad is a second the plant is alone.',
    'If the substation is hit, the plant blacks out: lights and searchlights die and the plant starts to cook. Only you can restart it: land on PAD B and hold there for four seconds. A dark plant will not last until dawn, and it must be lit when the sun comes up.',
  ],
  objectives: [
    { id: 'dawn', text: 'Hold Kessler until first light', kind: 'primary' },
    { id: 'leak', text: 'Let no more than 2 bombers escape', kind: 'primary' },
    { id: 'restart', text: 'Restart: hold on PAD B for 4 s', kind: 'primary', hidden: true },
    { id: 'bombers', text: 'Down every bomber', kind: 'bonus', total: 6 },
    { id: 'lights', text: 'The plant never goes dark', kind: 'bonus' },
  ],
  outro: 'Sun is up. Kessler is still humming. Go get some sleep.',
  setup(M) { M.axis('a', ['N', 'NE', 'E']); M.axis('b', ['S', 'SE', 'W', 'NW']); M.axis('c', ['E', 'SE', 'N']); },
  prelaunch(M) { M.say('Needle, Hearth. Long night ahead. Watch your battery.', 'warn'); },
  events: [
    { id: 'reinforcements', at: [150, 210], phases: ['shift'],
      run(M) { M.spawn({ type: 'hunter', count: 1, sector: 'b', tag: 'hunter', skill: 0.5, alt: [60, 90] }); M.event('reinforcements', { type: 'hunter' }); M.say('Hunter in the dark. It is looking for you, listen for the lock tone.', 'warn'); } },
  ],
  reinforce: { group: { type: 'kamikaze', count: 2, sector: 'c', target: 'plant', tag: 'extra' }, text: 'They are throwing more dive drones at the towers.', minAdapt: 0.4, cooldown: 60, max: 2 },
  on: {
    'enemy:killed'(M, p) { if (p.enemy?.tag === 'bomber' && !notKill(p)) M.progress('bombers', M.killed('bomber'), 6); },
    'enemy:escaped'(M, p) {
      if (p.enemy?.tag !== 'bomber') return;
      const n = M.vars.bomberOut = (M.vars.bomberOut || 0) + 1;
      M.failObjective('bombers');
      if (n >= 3) M.fail('bombers', 'Three bombers got away. Kessler cannot take another night like this.');
      else M.say(n === 1 ? 'A bomber turned for home with empty racks. One more and we are at the limit.' : 'Second bomber away. One more and Kessler is finished.', 'bad');
    },
    'target:damaged'(M, p) { if (p.target?.id === 'plant-substation' && !M.vars.dark) blackout(M); },
    'battery:low': M => { if (!M.vars.batWarn) { M.vars.batWarn = true; M.say('Battery is sagging. Set down on a pad and top up.', 'warn'); } },
  },
  update(M, dt) {
    if (!M.vars.dark) return;
    M.vars.darkT = (M.vars.darkT || 0) + dt;
    // blacked out: the plant overheats (about 8 hp a second across its buildings, so a dark plant falls
    // below its limit in about three minutes) until the pilot restarts it from PAD B
    M.vars.heat = (M.vars.heat || 0) + dt;
    if (M.vars.heat >= 1) {
      M.vars.heat = 0;
      const hot = M.targets('plant').filter(t => t.alive && t.id !== 'plant-substation');
      // the mission's siteDamage softens attacks, not the overheat: undo it here (assist still applies)
      const def = M.game.systems?.defense, scale = (def?.damageScale || 1) / (M.game.mission?.assist ? 0.75 : 1);
      if (hot.length) def?.damageTarget?.(M.pick(hot), 8 / (scale || 1), null, 'overheat');
      if (!M.vars.heatSaid && M.integrity('plant') < 0.6) { M.vars.heatSaid = true; M.say('Kessler is cooking, Needle. PAD B, now!', 'bad'); }
    }
    M.vars.padHold = M.onPad('pad-b') ? (M.vars.padHold || 0) + dt : 0;
    M.progress('restart', Math.min(1, (M.vars.padHold || 0) / 4));
    if (M.vars.padHold >= 4) {
      M.vars.dark = false; M.vars.padHold = 0;
      M.done('restart'); M.unmark('restart');
      M.setActive('powercut', 0);
      M.event('powerrestored', { site: 'plant', searchlights: M.landmarkData('searchlights')?.list || [], lights: true });
      M.say('Breakers in, she is spinning up. Lights back on. Go!', 'good');
      M.vars.restarts = (M.vars.restarts || 0) + 1;
    }
  },
  phases: [
    // beats: a quiet first minute, building raids, the midnight push on the substation (the peak), a lull to
    // restart and pit, then a last push before dawn with the DAWN clock called
    { id: 'shift', name: 'Night shift',
      enter(M) {
        M.timer('DAWN', 360, { warn: 60, onExpire: M => { M.vars.dawn = true; } });
      },
      spawns: [
        { type: 'bomber', count: 1, sector: 'a', target: 'plant', tag: 'bomber', at: 60 },
        { type: 'scout', count: 2, sector: 'a', target: 'plant', tag: 's', at: 64, interval: 1.5 },
        { type: 'kamikaze', count: 3, sector: 'b', target: 'plant', tag: 'k', at: 95, interval: 4 },
        { type: 'bomber', count: 1, sector: 'b', target: 'plant', tag: 'bomber', at: 120 },
        { type: 'splitter', count: 1, sector: 'a', target: 'plant', tag: 'sp', at: 140 },
        // midnight: the push on the substation
        { type: 'bomber', count: 2, sector: 'c', target: substation, tag: 'bomber', at: 165, interval: 8, fixed: true },
        { type: 'kamikaze', count: 3, sector: 'b', target: substation, tag: 'k', at: 175, interval: 3 },
        { type: 'swarmlet', count: 6, sector: 'c', target: 'plant', tag: 'sw', at: 192, spread: 30 },
        // last push before dawn
        { type: 'bomber', count: 1, sector: 'a', target: 'plant', tag: 'bomber', at: 285 },
        { type: 'scout', count: 4, sector: 'b', target: 'plant', tag: 's', at: 290, interval: 1 },
        { type: 'kamikaze', count: 3, sector: 'c', target: 'plant', tag: 'k', at: 300, interval: 3 },
        { type: 'bomber', count: 1, sector: 'b', target: 'plant', tag: 'bomber', at: 318 },
      ],
      comms: [
        { at: 20, text: 'Quiet for now. Fly the fence, learn the dark.' },
        { at: 56, text: `First bomber coming in. Meet it out past the fence.`, kind: 'warn' },
        { at: 160, text: 'Midnight. They are going for the substation, everything they have.', kind: 'warn' },
        { at: 215, text: 'They are pulling back to regroup. Pit now if you need it.', kind: 'good' },
        { at: 282, text: 'Here comes the last push. Hold on until dawn.', kind: 'warn' },
        { at: 300, text: 'Sixty seconds to dawn.', kind: 'warn' },
      ],
      done: M => !!M.vars.dawn,
    },
    { id: 'dawn', name: 'First light', escalate: false,
      enter(M) {
        M.condition('dawn', 40);
        M.say(M.vars.dark ? 'First light, and Kessler is dark! Restart her from PAD B before it is too late.' : 'First light on the ridge. Finish whatever is still in the air.', M.vars.dark ? 'bad' : 'good');
      },
      update(M) { if (M.vars.dark && M.phaseTime > 75) { M.failObjective('restart'); M.fail('dark', 'Kessler was still dark at dawn. The plant is lost.'); } },
      done: M => !M.vars.dark && (M.cleared() || M.phaseTime > 60),
    },
  ],
  finalize(M, ok) {
    if (!ok) return;
    if (M.killed('bomber') < 6) M.failObjective('bombers');      // escaped bombers are not kills
    M.done('dawn'); M.done('leak');
    if (!M.vars.everDark) M.done('lights');
  },
};
/** Spawn target: the substation while it stands, else any building at the plant. */
function substation(M) { return M.targets('plant').find(t => t.id === 'plant-substation' && t.alive) || pickAlive('plant')(M); }
function blackout(M) {
  M.vars.dark = true; M.vars.everDark = true;
  M.failObjective('lights');
  // a second blackout needs a second restart: the objective opens again
  const ro = M.objective('restart');
  if (ro && ro.state === 'done') { ro.state = 'active'; ro.progress = 0; }
  M.activate('restart');
  M.setActive('powercut', 99999);
  const sl = M.landmarkData('searchlights');
  M.event('powercut', { site: 'plant', restartPad: 'pad-b', searchlights: sl?.list || [], lights: false });
  const pad = M.pad('pad-b');
  if (pad) M.marker('restart', 'land', pad.pos, 'RESTART: LAND', { radius: 8 });
  M.say('Substation hit, Kessler is dark and the towers are cooking. Land on PAD B to restart her.', 'bad');
}

// ===================================================================== 6. Kestrel Gap
const COURIER_SPEED = () => ENEMY_TYPES.courier?.speed ?? 36;
const GOAL_IN_GORGE = 700;
const RUNNERS = 4, STOP = 2, LET_THROUGH = 2;
/** Courier speed over its base (the player's level top speed), per runner: the first is caught at cruise
 * (it runs 16 under cruise; a tail catch is a kill); each later runner is 2 m/s faster, so the last
 * wants boost on the straights and good lines in the bends (the type slows 10 % in tight bends). */
const COURIER_OVER = [-16, -14, -12, -10];   // honest-pilot measured (reaction delay, aim noise); the enemies builder's ideal probe caught -8..+2
/** A runner's nominal speed: the type's base (read from the type data) shifted by its COURIER_OVER. */
const runnerSpeed = n => Math.max(20, COURIER_SPEED() - (ENEMY_TYPES.courier?.cruiseOver ?? 0) + (COURIER_OVER[n - 1] ?? 0));
const m6 = {
  id: 'm6', index: 6, name: 'Kestrel Gap', tagline: 'Run down the couriers before they get away',
  conditions: 'dusk', pads: ['pad-e', 'pad-b'], sites: [], airframes: 5, grace: 4, skill: 0.5,
  elite: false,            // no ELITE hunter: it would pull the pilot off the runner
  // the runners set the pace: rate the margin at each catch (seconds the runner still had to go)
  rateTime: M => ({ label: 'Margin', frac: (M.vars.margins || []).reduce((a, x) => a + Math.min(1, x / 25), 0) / STOP, tip: 'Catch each runner earlier: be at the start of its route when it commits, then cut the corners.' }),
  tips: {
    escaped: 'Fly to the called route during the ten-second call, not after: meet the runner head-on or cut a bend, and boost on the straights.',
    airframes: 'Couriers fly low: come down on them from above and pull out early, the ground is close.',
  },
  repeaters: [{ pos: { x: 620, y: 150, z: -700 }, range: 900, name: 'Gap rim repeater' }, { pos: { x: 60, y: 30, z: -700 }, range: 900, name: 'Cut repeater' }, { pos: { x: 300, y: 20, z: 450 }, range: 800, name: 'Lake repeater' }],
  par: { time: 330 },
  limit: 420,
  rules: { win: 'stop two of the four runners', lose: ['three runners reach their goal line', 'all five airframes lost'], length: '4 to 6 minutes' },
  briefing: [
    'Dusk at KESTREL POST, the hilltop camp above the gorge. Four courier drones are going to try to carry something out of the valley, one after another.',
    'Each runner takes one of four ways out: up Kestrel Gap to the lit pass gate 700 m into the gorge, down the river trench under Brindle Bridge to a goal line just short of the footbridge (its deck sits too low to fly under), over the western hills, or along the lakeside road to the south-east rim. Hearth calls each route twenty seconds before the runner commits: use that time to get there.',
    'Couriers stay low, and each runner is faster than the last: the first is an easy catch at cruise, the last needs boost on the straights and clean lines. Stop two of the four: a third runner through and it is over. Repeaters on the gorge rim, the Cut and the lake keep your link alive down low.',
  ],
  objectives: [
    { id: 'runners', text: 'Stop two of the four runners', kind: 'primary', total: STOP },
    { id: 'escape', text: 'Let no more than 2 runners through', kind: 'primary' },
    { id: 'early', text: 'Catch the gorge runner early', kind: 'bonus' },
    { id: 'escorts', text: 'Down the escorts', kind: 'bonus', total: 6 },
  ],
  outro: 'Runners stopped. Whatever they carried stays in the valley.',
  setup(M) {
    const order = M.shuffle(['gorge', 'river', 'hills', 'lakeside']);
    M.plan.order = order;
    // gorge: in from a seeded side, then up the gap to the pass gate (the world's two lit masts at 700 m)
    const gorge = M.route('gorge');
    const gp = M.path(gorge), pass = M.landmarkData('passGate');
    const goalS = pass ? gp.project(pass.pos) : GOAL_IN_GORGE;
    const gorgeIn = truncate(gorge, Math.min(gp.length, goalS + 15));
    const startG = M.choose('gorgeStart', [[-650, -300], [-150, 520], [-820, 260]]);
    const mouth = gorgeIn[0];
    const lead = hugRoute([startG, [mouth.x, mouth.z]], 26);
    lead.pop();
    // river: down the trench along the centreline, under the footbridge and Brindle Bridge, to the lake
    let river = inside(M.route('river'), 90);
    // couriers hold 6 to 9 m over the water: if the footbridge deck is lower than that, the run ends at a
    // goal line 70 m short of it (under Brindle Bridge, never into the footbridge)
    const fb = M.landmarkData('footbridge');
    M.vars.riverGoal = 'lake';
    if (fb && fb.pos.y - WATER_LEVEL < 9 + 2.5 + 1.5) {
      const rp = M.path(river), sF = rp.project(fb.pos);
      if (sF > 400) { river = truncate(river, sF - 70); M.vars.riverGoal = 'footbridge'; }
    }
    M.plan.riverGoal = M.vars.riverGoal;
    const riverStart = M.choose('riverStart', [0, 4, 8]);
    const hills = hugRoute(M.choose('hillsWay', [
      [[-250, 1000], [-700, 640], [-1000, 200], [-1020, -300], [-820, -820]],
      [[-820, -820], [-1020, -300], [-1000, 200], [-700, 640], [-250, 1000]],
    ]), 30);
    const lk = M.route('lakeside');
    const lakeside = lk && lk.length > 2 ? [...lk.map(p => v(p.x, p.y + 8, p.z)), ...hugRoute([[lk.at(-1).x, lk.at(-1).z], [780, 860]], 20).slice(1)] : hugRoute([[370, -290], [520, 200], [520, 600], [780, 860]], 20);
    const raw = { gorge: [...lead, ...gorgeIn], river: river.slice(Math.min(riverStart, Math.max(0, river.length - 10))), hills, lakeside };
    // couriers fly 6 to 9 m over the surface and do not avoid scenery: route them clear of trunks, masts and buildings
    M.vars.routes = Object.fromEntries(Object.entries(raw).map(([k, r]) => [k, M.safeRoute(r, { name: `courier-${k}`, radius: 2.5, alt: 'surface', height: 7.5, maxShift: 30 })]));
    M.plan.routeLengths = Object.fromEntries(Object.entries(M.vars.routes).map(([k, r]) => [k, Math.round(polyLen(r))]));
    M.vars.gorgeLead = polyLen(lead);
    M.vars.order = order;
    M.vars.caught = 0; M.vars.escaped = 0; M.vars.run = 0;
  },
  prelaunch(M) { M.say('Needle, Hearth. Four runners before dark. Get up, I will call each route as it lines up.'); },
  on: {
    'enemy:killed'(M, p) {
      const t = p.enemy?.tag;
      if (t === 'esc' && !notKill(p)) M.progress('escorts', M.killed('esc'), 6);
      if (t === 'courier') courierGone(M, p.enemy, p.cause === 'escape' || !!p.enemy.__escaped);
    },
    'enemy:escaped'(M, p) { if (p.enemy?.tag === 'courier' && !p.enemy.__done) courierGone(M, p.enemy, true); },
  },
  update(M, dt) { courierClock(M, dt); },
  phases: [1, 2, 3, 4].flatMap(n => [
    { id: `call${n}`, name: `Runner ${n}: lining up`, until: { time: 20 },
      enter(M) {
        const which = M.vars.order[n - 1], route = M.vars.routes[which];
        M.vars.run = n;
        M.marker('start', 'waypoint', route[0], 'RUNNER START').next = true;     // where to be when it commits
        const goal = route[route.length - 1];
        M.marker('goal', 'waypoint', which === 'gorge' && M.landmarkData('passGate') ? M.landmarkData('passGate').pos : goal, which === 'gorge' ? 'PASS GATE' : 'GOAL LINE', { radius: 25 });
        placeGoal(M, which, route);
        M.timer('COMMITS', 20, { warn: 10 });
        M.say(ROUTE_CALL[which](n, M), 'warn');
      } },
    { id: `run${n}`, name: `Runner ${n}`, intensity: 0.2,
      enter(M) { M.unmark('start'); launchCourier(M, M.vars.order[n - 1], n); },
      done: M => M.vars.done === n,
      exit(M) { M.unmark('goal'); clearGoal(M); },
    },
    ...(n < RUNNERS ? [{ id: `gap${n}`, name: 'Regroup', until: { time: 24 },
      enter(M) { if (M.vars.caught >= STOP) { M.say('Two down, the job is done. The rest are for the record.'); } else M.say(n === 2 ? 'Halfway. Climb, check your pack, and watch the next call.' : 'Reset. Climb, and watch the next call.'); } }] : []),
  ]),
  finalize(M, ok) { if (!ok) return; M.done('escape'); },
};
const ROUTE_CALL = {
  gorge: n => `Runner ${n} lining up for Kestrel Gap. Commits in twenty. Goal: the lit pass gate.`,
  river: (n, M) => (M.vars.riverGoal === 'lake' ? `Runner ${n} is going down the river trench to the lake. Twenty seconds.` : `Runner ${n}: river trench, under Brindle Bridge to the footbridge line. Twenty seconds.`),
  hills: n => `Runner ${n} is going low over the western hills. Twenty seconds. Long way out.`,
  lakeside: n => `Runner ${n} is on the lakeside road for the south-east rim. Twenty seconds.`,
};
function placeGoal(M, which, route) {
  M.vars.beacons = [];
  if (which === 'gorge' && M.landmarkData('passGate')) return;     // the world's lit pass-gate masts are the goal line
  const g = route[route.length - 1], p = route[route.length - 2] || route[0];
  const h = Math.atan2(g.x - p.x, g.z - p.z), cx = Math.cos(h), sz = Math.sin(h);
  for (const s of [-1, 1]) {
    const at = v(g.x + cx * 22 * s, heightAt(g.x + cx * 22 * s, g.z - sz * 22 * s), g.z - sz * 22 * s);
    let a = null; try { a = M.world?.actors?.spawn?.('beacon', { pos: at, label: 'GOAL' }) || null; } catch { a = null; }
    if (a) M.vars.beacons.push(a);
  }
}
function clearGoal(M) { for (const a of M.vars.beacons || []) M.world?.actors?.remove?.(a); M.vars.beacons = []; }
function launchCourier(M, which, n) {
  const route = M.vars.routes[which];
  const path = M.path(route);
  M.vars.path = path; M.vars.which = which; M.vars.callT = M.flightTime; M.vars.launched = n;
  M.spawn({ type: 'courier', count: 1, route, tag: 'courier', skill: 0.2 + 0.15 * (n - 1), fixed: true,
    onSpawn(M, e) {
      e.__path = path; e.__s = 0; e.__n = n; M.vars.courier = e;
      // teaching curve: the first runner is slow enough to catch at cruise, each later one faster (the
      // last at full courier speed, which takes a boost or a dive). A per-courier copy of its type data.
      const over = COURIER_OVER[n - 1];
      if (e.def && over != null && e.def.cruiseOver != null) e.def = { ...e.def, cruiseOver: e.def.cruiseOver + over - (M.assist ? 4 : 0) };
      if (M.assist && e.def) e.def = { ...e.def, speed: (e.def.speed ?? 36) * 0.85 };   // reduced threat: slower runners
      if (e.stand) M.drive(e, path, runnerSpeed(n));
      M.marker('courier', 'objective', e.pos, 'COURIER', { follow: e });
    } });
  const esc = [[['scout', 1]], [['scout', 2]], [['scout', 1], ['hunter', 1]], [['hunter', 1], ['scout', 1]]][n - 1];
  for (const [type, count] of esc) M.spawn({ type, count, pos: route[Math.min(2, route.length - 1)], tag: 'esc', delay: 1.5, interval: 1.5, skill: 0.5, fixed: true, alt: [20, 40] });
  M.vars.cspeed = runnerSpeed(n);
  M.timer('ESCAPE', Math.round(path.length / M.vars.cspeed), { warn: 15 });
  M.say(`Runner ${n} is off.`, 'warn');
}
function courierGone(M, e, escaped) {
  if (!e || e.__done) return;
  e.__done = true;
  M.vars.done = e.__n;
  M.unmark('courier'); M.clearTimer();
  if (escaped) {
    M.vars.escaped++;
    M.event('courier-escaped', { route: M.vars.which });
    if (M.vars.escaped > LET_THROUGH) { M.failObjective('escape'); M.fail('escaped', 'A third runner is through. We lost it.'); return; }
    M.say(M.vars.escaped >= LET_THROUGH ? 'That one is through. We cannot let another go.' : 'That one is through. One more is all we can give them.', 'bad');
    if (RUNNERS - e.__n < STOP - M.vars.caught) { M.failObjective('runners'); M.fail('escaped', 'Not enough runners left to stop. It is over.'); }
    return;
  }
  M.vars.caught++;
  (M.vars.margins ||= []).push(Math.max(0, (e.__path ? e.__path.length - (e.__s || 0) : 0) / (M.vars.cspeed || COURIER_SPEED())));
  M.progress('runners', M.vars.caught, STOP);
  if (M.vars.which === 'gorge' && e.__s - M.vars.gorgeLead < 400) M.done('early');
  M.say(['Runner down! Good hunting.', 'Second runner down. That is the job.', 'Third runner down. Clean work.', 'All four. Outstanding.'][M.vars.caught - 1] || 'Runner down.', 'good');
}
// ESCAPE clock from real progress, and the goal-line check (also for real couriers that ignore the route end)
function courierClock(M) {
  const V = M.vars;
  if (V.launched && V.done !== V.launched && V.courier && !V.courier.alive && !V.courier.__done && M.pending('courier') === 0) courierGone(M, V.courier, true);
  for (const e of M.tagged('courier')) {
    const path = e.__path;
    if (!path) continue;
    const d = M.driveOf(e);
    e.__s = d ? d.s : path.project(e.pos, e.__s);
    const left = path.length - e.__s;
    const tm = M.clock;
    if (tm && tm.label === 'ESCAPE') { tm.seconds = Math.max(0, left / (M.vars.cspeed || COURIER_SPEED())); tm.warn = tm.seconds <= 15; }
    if (left < 20) { e.__escaped = true; M.game.events.emit('enemy:escaped', { enemy: e }); M.game.enemies?.kill?.(e, 'despawn'); }
  }
}

// ===================================================================== 7. Storm Front
/** Raider approach for wave i: from the south-east rim, low across Lake Marrow (about 30 m over the water:
 * low for a heavy, with room under it to pull out of a dive), then up to Relay Hill. */
function lakeRoute(M, i) {
  const b = M.vars.bearings[i] * Math.PI / 180, R0 = LAYOUT.spawnRadius - 40;
  const sx = Math.sin(b) * R0, sz = -Math.cos(b) * R0;
  const j = () => M.range(-30, 30);
  return [above(sx, sz, 45), v(420 + j(), WATER_LEVEL + 32, 840 + j()), v(215 + j(), WATER_LEVEL + 28, 795 + j()), v(70 + j(), WATER_LEVEL + 32, 730 + j()), above(40, 560, 35)];
}
function lakeWave(M, i, n, o = {}) {
  let pts = lakeRoute(M, i);
  // a low runner: skims the water at 9 m, an easy dive from 40 m above
  if (o.low) pts = pts.map((p, k) => (k > 0 && k < pts.length - 1 ? v(p.x, WATER_LEVEL + 9, p.z) : p));
  const route = M.safeRoute(pts, { name: `heavy-${i}${o.low ? 'low' : ''}`, radius: 3.6, alt: 'given', maxShift: 30 });
  M.spawn({ type: 'heavy', count: n, route, target: 'relay', tag: 'heavy', delay: o.delay ?? 3, interval: 7, skill: o.skill ?? Math.min(0.9, 0.4 + 0.1 * i), fixed: true,
    // storm raiders are lighter than the type's 3 hits: one clean dive (the armour still bounces a level ram)
    // and they labour into the storm at 13 m/s (type 16): longer over the water, more chances to dive
    // reduced threat: 15 % slower again and a ram needs 80 % of the armour speed (per-heavy copy of its type data)
    onSpawn(M2, e) { e.__end = route[route.length - 1]; e.hp = e.maxHp = o.hp ?? 1; if (e.def) e.def = { ...e.def, speed: Math.min(e.def.speed ?? 16, 13) * (M2.assist ? 0.85 : 1), ...(M2.assist && e.def.armorSpeed ? { armorSpeed: e.def.armorSpeed * 0.8 } : {}) }; o.onSpawn?.(M2, e); } });
  M.marker('lake', 'waypoint', route[2], 'INTERCEPT OVER THE LAKE', { radius: 120 });
  M.plan[`route${i}`] = route.map(p => [Math.round(p.x), Math.round(p.z)]);
  return route;
}
const HEAVIES = 9, LEAK = 3, LEAK_ASSIST = 5;
const leakMax = M => (M.assist ? LEAK_ASSIST : LEAK);
const LAKE_NEAR = { x: 70, z: 730 };   // the relay-side shore of the lake routes (their fourth point)
const LEAK_DAMAGE = 10;      // hp off the relay mast (about 4 % of Relay Hill) for each heavy that gets through
/**
 * Leak rule: a heavy that reaches the end of its lake route has got through. It fires one salvo at the
 * mast (a fixed, modest hit), pulls out over the hills (enemy:escaped, then gone) and counts toward LEAK.
 */
function heavyLeaks(M) {
  for (const e of M.tagged('heavy')) {
    if (!e.__end || e.__out) continue;
    const hill = LAYOUT.sites.relay;
    if (!(e.routeDone || Math.hypot(e.pos.x - e.__end.x, e.pos.z - e.__end.z) < 40 || Math.hypot(e.pos.x - hill.x, e.pos.z - hill.z) < 175)) continue;
    e.__out = true;
    const mast = M.targets('relay').find(t => t.alive && t.kind === 'mast') || M.targets('relay').find(t => t.alive);
    if (mast) M.game.systems?.defense?.damageTarget?.(mast, LEAK_DAMAGE, null, 'heavy');
    M.game.events.emit('enemy:escaped', { enemy: e });
    if (e.alive) M.game.enemies?.kill?.(e, 'escape');
  }
}
const m7 = {
  id: 'm7', index: 7, name: 'Storm Front', tagline: 'Armoured raiders come in low over the lake',
  conditions: 'storm', pads: ['pad-f', 'pad-c'], sites: ['relay'], airframes: 5, grace: 6, skill: 0.55,
  siteDamage: 0.4,
  medalFrac: { bronze: 0.45, silver: 0.6, gold: 0.74 },   // its three bonuses (all nine, all in the lake, no bounce) are hard
  par: { time: 240 },
  // player-driven, not a clock: the waves come on their own schedule, so rate the heavies stopped
  rateTime: M => ({ label: 'Heavies stopped', frac: Math.min(1, M.killed('heavy') / HEAVIES), tip: 'Stop more heavies: be over the lake, high, before each wave arrives, and dive on them one at a time.' }),
  limit: 370,
  rules: { win: 'ride out five waves of armoured raiders with no more than three of them getting through', lose: ['a fourth heavy gets through', 'the relay mast is destroyed', 'all five airframes lost'], length: '3 to 5 minutes' },
  briefing: [
    'A storm line is crossing from the south-east and armoured raiders are coming in under it, low across Lake Marrow, for Relay Hill. You launch from LAKESIDE on the shore: meet them over the water, before they climb to the hill.',
    'Heavies shrug off a soft hit: a ram only counts above about 150 km/h of your own speed, so climb above them and dive on them. Their rear and top are thinner: from behind or above, about 100 km/h does it. One clean hit brings one down. Anything slower bounces you off and costs hull.',
    'One heavy first, alone, to get your eye in. Then three waves of two, a lull in the eye of the storm, and the last wave. Lightning is called two seconds ahead: stay low when it comes, a drone high in the open takes the bolt.',
  ],
  objectives: [
    { id: 'leak', text: 'Let no more than 3 heavies through', kind: 'primary' },
    { id: 'hold', text: 'Keep the relay mast up', kind: 'primary' },
    { id: 'heavies', text: 'Down all nine heavies', kind: 'bonus', total: HEAVIES },
    { id: 'lake', text: 'Every heavy falls in the lake', kind: 'bonus' },
    { id: 'clean', text: 'No deflected rams', kind: 'bonus' },
  ],
  outro: 'Storm is moving north and so are they. Good flying, Needle.',
  setup(M) { if (M.assist) { const o = M.objective('leak'); if (o) o.text = `Let no more than ${LEAK_ASSIST} heavies through`; }
    M.vars.bearings = [0, 1, 2, 3].map(() => M.range(105, 165)); M.plan.bearings = M.vars.bearings.map(Math.round); M.axis('high', ['E', 'S', 'SE']); },
  update: heavyLeaks,
  tips: {
    heavies: 'Never ram a heavy level: climb for the dive between strikes, then dive on it from behind.',
    relay: 'Heavies that reach the hill hit the mast: catch them over the water, and take the dive drones on the hill.',
    'site:relay': 'Heavies that reach the hill hit the mast: catch them over the water, and take the dive drones on the hill.',
    airframes: 'Stay low when a strike is called, and pull out of each dive by 15 m over the water.',
  },
  prelaunch(M) { M.say('Needle, Hearth. It is ugly out there. Five airframes. Make them count.'); },
  events: [
    { id: 'lightning-strike', at: [12, 25], repeat: [14, 30], max: 20, run(M) { strike(M, 300); } },
    { id: 'gustfront', at: [50, 80], repeat: [60, 90], max: 4, run(M) { M.gust(12, 1.3); M.say('Squall coming through!', 'warn'); } },
  ],
  on: {
    'enemy:escaped': (M, p) => {
      if (p.enemy?.tag !== 'heavy') return;
      const n = M.vars.through = (M.vars.through || 0) + 1;
      M.failObjective('lake'); M.failObjective('heavies');
      const max = leakMax(M);
      if (n > max) { M.failObjective('leak'); M.fail('heavies', `A ${['fourth', 'fifth', 'sixth', 'seventh'][n - 4] || 'last'} heavy got through. Relay Hill cannot hold.`); return; }
      M.say(n === max ? `That is ${n} through. Not one more.` : n === max - 1 ? `${n} heavies through. One more is all we can take.` : n === 1 ? 'A heavy got through and pulled out over the hills.' : `${n} heavies through. We can take ${max - n} more.`, 'bad');
    },
    'ram:deflect': M => { if (M.isOpen('clean')) M.failObjective('clean'); if (!M.vars.deflectSaid) { M.vars.deflectSaid = true; M.say('Too slow, it shrugged that off. Dive into it.', 'warn'); } },
    'enemy:killed'(M, p) {
      if (p.enemy?.tag !== 'heavy') return;
      M.progress('heavies', M.killed('heavy'), HEAVIES);
      if (p.byPlayer || p.cause === 'ram') {
        // the bonus is about not letting them reach the relay side: anything downed over the water or before
        // the near shore (the far rim where they form up included) counts
        const relay = M.targets('relay')[0]?.pos, q = p.enemy.pos;
        const shoreD = relay ? Math.hypot(LAKE_NEAR.x - relay.x, LAKE_NEAR.z - relay.z) : 0;
        const over = lakeField(q.x, q.z) < 1.6 || !relay || Math.hypot(q.x - relay.x, q.z - relay.z) > shoreD;
        if (!over && M.isOpen('lake')) M.failObjective('lake');
        M.say(over ? 'Heavy down in the lake.' : 'Heavy is down. Over land, but down.', 'good');
      }
    },
    'target:destroyed': (M, p) => { if (p.target?.id === 'relay-mast') M.fail('relay', 'Relay mast is down. That is the mission.'); },
    'site:critical': M => M.say('Relay Hill is taking a beating.', 'bad'),
  },
  phases: [
    // teaching beat: one slow heavy on its own, marked, with the speed it takes called out
    { id: 'first', name: 'First heavy',
      enter(M) {
        lakeWave(M, 0, 1, { skill: 0.2, hp: 1, onSpawn: (M2, e) => M2.marker('teach', 'objective', e.pos, 'DIVE ON IT: 151 KM/H', { follow: e }) });
        M.say('One heavy on the lake. Climb above it, then dive on it. A level ram bounces off.', 'warn');
        M.say('Dive on it from behind: the back and the top are thinner. 151 km/h does it.');
      },
      done: M => removed(M, 'heavy') >= 1,
      exit(M) { M.unmark('teach'); },
    },
    { id: 'front', name: 'The front',
      enter(M) {
        // second teaching beat: the first of the pair skims the water, an easy dive, called on the radio
        lakeWave(M, 0, 1, { low: true, hp: 1, onSpawn: (M2, e) => M2.marker('low', 'objective', e.pos, 'LOW: DIVE ON IT', { follow: e }) });
        lakeWave(M, 1, 1, { delay: 12 });
        M.spawn({ type: 'scout', count: 2, sector: 'high', target: 'relay', tag: 'sc', delay: 20, interval: 2 });
        M.say('Two heavies on the lake. The first is skimming the water: get above it and dive on it.', 'warn');
      },
      exit(M) { M.unmark('low'); },
      done: M => removed(M, 'heavy') >= 3,
    },
    { id: 'lull1', name: 'Regroup', until: { time: 15 }, enter(M) { M.unmark('lake'); M.say('Next pair is forming on the far shore. Climb for the dive between strikes.'); } },
    { id: 'squall', name: 'Squall line', intensity: 0.1,
      enter(M) {
        M.gust(14, 1.3);
        lakeWave(M, 1, 2);
        M.spawn({ type: 'kamikaze', count: 2, sector: 'high', target: 'relay', tag: 'k', delay: 25, interval: 4, mark: 'DIVER' });
        M.say('Squall line, two more heavies across the lake, dive drones above.', 'warn');
      },
      done: M => removed(M, 'heavy') >= 5,
    },
    { id: 'lull2', name: 'Regroup', until: { time: 15 }, enter(M) { M.unmark('lake'); M.say('Halfway. Check your hull, PAD C is there if you need it.'); } },
    { id: 'breakers', name: 'Breakers', intensity: 0.1,
      enter(M) {
        lakeWave(M, 2, 2);
        M.spawn({ type: 'hunter', count: 1, sector: 'high', tag: 'hunter', delay: 15, alt: [60, 100] });
        M.say('Third pair on the water, and a hunter looking for you.', 'warn');
      },
      done: M => removed(M, 'heavy') >= 7,
    },
    // the eye of the storm: a dead calm, the wind drops, and the last wave forms up while it lasts
    { id: 'eye', name: 'Eye of the storm', until: { time: 30 }, escalate: false,
      enter(M) {
        M.unmark('lake');
        M.world?.setWindDir?.(M.rng() * Math.PI * 2, 6);
        M.say('Wind is dropping, we are in the eye. Pit if you need to. The back wall is coming.');
        M.say('Last wave forming on the far shore. Two heavies with an escort.', 'warn');
      } },
    { id: 'backwall', name: 'Back wall', intensity: 0.2,
      enter(M) {
        M.gust(16, 1.4);
        lakeWave(M, 3, 2);
        M.spawn({ type: 'kamikaze', count: 2, sector: 'high', target: 'relay', tag: 'k', delay: 10, interval: 4, mark: 'DIVER' });
        M.spawn({ type: 'hunter', count: 2, sector: 'high', tag: 'hunter', delay: 16, interval: 4, alt: [60, 100], fixed: true });
        M.say('Back wall of the storm, here it comes. Two heavies, dive drones and a hunter pair.', 'warn');
      },
      done: M => removed(M, 'heavy') >= HEAVIES && M.pending('heavy') === 0,
    },
  ],
  finalize(M, ok) { if (!ok) return; if (M.killed('heavy') < HEAVIES) M.failObjective('heavies'); M.done('leak'); M.done('hold'); if (M.isOpen('clean')) M.done('clean'); if (M.isOpen('lake')) M.done('lake'); },
};

// ===================================================================== 8. Carrier Down
/**
 * The finale in three acts, each with its own threat, around a carrier that cannot be hurt until the act
 * before it has played out:
 *   screen  jammers blind the valley, scouts and a hunter on the sites
 *   gorge   the carrier comes down Kestrel Gap with a shield over its pods; hunters and couriers screen it
 *           (a courier that gets through spots for the bombardment), and the first assault hits the sites
 *   river   on the bridge approach the shield fails: strip the pods while heavies and bombers press in;
 *           the core stays closed until that escort is cleared
 *   siege   parked over a site, it bombards; dive-drone waves (up to 3) every 40 s until the core (five hits) is down
 */
const CARRIER_HP = 5, POD_HP = 1, CARRIER_SPEED = 6, CARRIER_SLOW = 4, SHIELD_OFF = 450;
const m8 = {
  id: 'm8', index: 8, name: 'Carrier Down', tagline: 'The carrier comes through the gap',
  conditions: 'stormnight', pads: ['pad-a', 'pad-b', 'pad-c'], sites: ['village', 'plant', 'relay'], airframes: 6, grace: 0, skill: 0.6,
  siteDamage: 0.6,
  par: { time: 480 },
  // player-driven: what is left of the three sites when the carrier falls
  rateTime: M => ({ label: 'Sites held', frac: ['village', 'plant', 'relay'].reduce((a, k) => a + Math.max(0, Math.min(1, M.integrity(k))), 0) / 3, tip: 'Keep the sites whole: take the bombers and dive drones before they reach the village and the plant.' }),
  limit: 820,
  limitText: 'The carrier ground the valley down. We could not stop it in time.',
  tips: {
    'site:plant': 'Once it parks, the carrier bombs its site every few seconds: strip the pods on the bridge approach so it dies before it parks.',
    'site:village': 'Once it parks, the carrier bombs its site every few seconds: strip the pods on the bridge approach so it dies before it parks.',
    'site:relay': 'Swarm packs go for the hill: sweep them between carrier passes.',
    carrier: 'The core only opens after the pods and the bridge escort are down: pods first, then the heavies and bombers, then ram the core.',
    airframes: 'Hunters come for you all night: turn hard and lead them into the ground, and pit when the hull is low.',
  },
  rules: { win: 'bring down the carrier', lose: ['Brindle Hollow or Kessler below 35%', 'the relay below 30%', 'all six airframes lost'], length: '7 to 10 minutes' },
  hotLaunch: { groups: [{ type: 'scout', count: 3, sector: 'S', target: 'village', tag: 'hot', interval: 1.5, alt: [50, 80] }], text: 'Scouts on the village already. Scramble!', window: 45 },
  briefing: [
    'A storm night, and everything they have left is coming. Their carrier is crossing the north-east massif: it will come down Kestrel Gap, follow the river over Brindle Bridge and settle over the village or the plant. Hot launch: scouts are already inbound.',
    'Jammers fly ahead of it to blind the valley. In the gorge its engine pods sit under a shield that nothing gets through: hunt its hunters and its couriers, and hold the sites. On the bridge approach the shield fails. Strip the four pods, then ram the core: five hits. Parked over a site, it bombards it until it dies.',
    'Hold the village, the plant and the hill through all of it. Six airframes. Lightning is called two seconds ahead: stay low when it comes.',
  ],
  objectives: [
    { id: 'carrier', text: 'Bring down the carrier', kind: 'primary' },
    { id: 'hold', text: 'Hold all three sites', kind: 'primary' },
    { id: 'jammers', text: 'Silence the jammer screen', kind: 'bonus', total: 2 },
    { id: 'pods', text: 'Strip pods before it crosses', kind: 'bonus' },
    { id: 'allsites', text: 'Every site above 70%', kind: 'bonus' },
  ],
  outro: 'Carrier is down. The valley is quiet. Bring her home, Needle.',
  setup(M) {
    M.axis('a', ['N', 'NE', 'E']); M.axis('b', ['S', 'SW', 'W']); M.axis('c', ['NW', 'SE', 'E', 'W']);
    M.vars.spots = M.shuffle([[230, -380], [-420, -250], [760, -60], [520, 260]]).slice(0, 2); M.plan.spots = M.vars.spots;
    const end = M.choose('carrierEnd', ['village', 'plant']);
    M.vars.end = end;
    // route: down the gorge from inside the play area, to the river, south over the bridge, to the site
    const gorge = inside(M.route('gorge'), 120).reverse().map(p => v(p.x, Math.max(p.y + 70, heightAt(p.x, p.z) + 90), p.z));
    const river = M.route('river');
    const near = (pts, x, z) => pts.reduce((b, p) => (Math.hypot(p.x - x, p.z - z) < Math.hypot(b.x - x, b.z - z) ? p : b), pts[0]);
    const r0 = river.indexOf(near(river, 36, -330)), r1 = river.indexOf(near(river, 30, 40));
    const leg = (r0 <= r1 ? river.slice(r0, r1 + 1) : river.slice(r1, r0 + 1).reverse()).map(p => v(p.x, 95, p.z));
    const S = LAYOUT.sites[end];
    const fin = hugRoute([[leg[leg.length - 1].x, leg[leg.length - 1].z], [S.x + (end === 'plant' ? -60 : 70), S.z + (end === 'plant' ? 40 : -50)]], 100, 60);
    M.vars.carrierRoute = M.safeRoute([...gorge, ...leg, ...fin], { name: 'carrier', radius: 10, alt: 'given', maxShift: 40 });
    M.vars.bridgeS = M.path(M.vars.carrierRoute).project(M.landmark('bridge'));
    // spotter couriers: the carrier's own route, low over the surface, ending short of its target site
    const low = [...gorge, ...leg, ...fin].map(p => v(p.x, 0, p.z));
    M.vars.runnerRoute = M.safeRoute(truncate(low, Math.max(200, polyLen(low) - 120)), { name: 'm8-runner', radius: 2.5, alt: 'surface', height: 7.5, maxShift: 30 });
  },
  prelaunch(M) { M.say('Needle, Hearth. This is the big one.', 'warn'); },
  events: [
    { id: 'lightning-strike', at: [20, 40], repeat: [20, 40], max: 20, run(M) { strike(M, 300); } },
    { id: 'gustfront', at: [90, 140], repeat: [100, 140], max: 4, run(M) { M.gust(14, 1.5); M.say('Gust front!', 'warn'); } },
  ],
  reinforce: { group: M => ({ type: 'hunter', count: 1, sector: M.pick(['N', 'S', 'E', 'W']), tag: 'rh', alt: [70, 110] }), text: 'Another hunter, coming for you.', minAdapt: 0.4, cooldown: 90, max: 1 },
  on: {
    'enemy:killed'(M, p) {
      if (p.enemy?.tag === 'jammer') jamProgress(M, p.enemy);
      if (p.enemy?.tag === 'carrier' && p.cause !== 'escape' && p.cause !== 'despawn') { M.done('carrier'); M.say('Carrier is going down!', 'good'); }
      if (p.enemy?.type === 'carrierPod' && p.enemy.parent === M.vars.carrier && !notKill(p)) {
        const left = Math.max(0, M.vars.carrier.podsAlive - (p.enemy.__counted ? 0 : 1));
        if (M.vars.parked) { M.vars.bomb = Math.max(M.vars.bomb || 0, 20); M.vars.lastHit = M.phaseTime; }    // stripping a pod knocks the guns out for 20 s
        if (left > 0) M.say(M.vars.parked ? `Pod down, guns quiet. ${left} to go.` : `Pod down. ${left} to go.`, 'good');
      }
    },
    'enemy:escaped'(M, p) {
      if (p.enemy?.tag !== 'runner') return;
      M.vars.spotted = (M.vars.spotted || 0) + 1;
      M.say('A courier got through. They have the range now: the bombardment will be heavier.', 'bad');
    },
    'enemy:immune'(M, p) {
      if ((p.enemy === M.vars.carrier || p.enemy?.parent === M.vars.carrier) && M.flightTime - (M.vars.immuneSaid ?? -99) > 15) {
        M.vars.immuneSaid = M.flightTime;
        M.say(M.vars.shield ? 'It is shielded in the gorge. Nothing gets through yet. Work its escort.' : 'Pods first, the core is closed while they turn.', 'warn');
      }
    },
    'target:damaged'(M, p) { if (p.target?.id === 'plant-substation' && !M.vars.cut) { M.vars.cut = true; M.setActive('powercut', 40); M.event('powercut', { seconds: 40 }); M.say('Substation hit. Kessler is dark for a while.', 'warn'); } },
    'boss:exposed': M => {
      if (M.vars.carrier?.podsAlive > 0) return;
      M.say('Pods are gone. The core is open. Five hits. Hit it!', 'good');
      if (M.isOpen('pods')) { if (!M.vars.overBridge) M.done('pods'); else M.failObjective('pods'); }
    },
    'site:critical': (M, p) => M.say(`${({ village: 'Brindle Hollow', plant: 'Kessler', relay: 'Relay Hill' })[p.site] || p.site} is in trouble.`, 'bad'),
    arrive(M, e) {
      if (e?.tag !== 'carrier') return;
      M.vars.parked = true;
      M.vars.hold = e.pos.clone();
      M.say(`Carrier is parked over ${M.vars.end === 'plant' ? 'Kessler' : 'Brindle Hollow'} and it is bombarding. Kill it!`, 'bad');
      M.say('Every hit on the core stops its bombardment for fifteen seconds.', 'warn');
      M.vars.bomb = 9;                  // the first bomb after a 9 s settle; the rate ramps up from there
      M.vars.lastHit = 0; M.vars.diagT = 20;
      // parked, it stops sending hunters: the siege is the pilot against the carrier and its dive drones
      if (e.def) e.def = { ...e.def, launchHunterEvery: Infinity, maxHunters: 0 };
      M.event('bombardment', { site: M.vars.end });
    },
  },
  update(M, dt) {
    const c = M.vars.carrier;
    // a carrier that left the fight without being killed (escaped or despawned) ends the mission: the core phase never waits forever
    if (c && !c.alive && M.isOpen('carrier')) { M.failObjective('carrier'); M.fail('carrier', 'The carrier pulled out of the valley. It got away.'); return; }
    if (!c || !c.alive) return;
    const d = M.driveOf(c);
    if (M.vars.shield) shieldCarrier(c, true);
    if (d && M.vars.shield && d.s >= M.vars.bridgeS - SHIELD_OFF) {
      M.vars.shield = false; shieldCarrier(c, false);
      d.speed = CARRIER_SLOW;          // out of the gorge it labours: time to strip the pods before the bridge
      M.event('shield-down', {});
      M.say('Shield is down on the bridge approach! Strip the pods before it crosses.', 'good');
    }
    if (M.vars.coreGate && M.cleared('as2') && M.phaseTime > 5) {
      M.vars.coreGate = false;
      c.podsAlive = Math.max(0, c.podsAlive - 1);
      if (c.podsAlive === 0) M.game.events.emit('boss:exposed', { enemy: c });
      else M.say('Escort is down. Core shield is off once the pods go.', 'good');
    } else if (M.vars.coreGate && c.podsAlive === 1 && !M.vars.gateSaid && (c.children || []).every(k => !k.alive)) {
      M.vars.gateSaid = true;
      M.say('Pods are gone but the core is still shielded. Clear its escort!', 'warn');
    }
    // the bonus is the four real pods before the bridge (the escort is a separate gate for the core)
    if (M.isOpen('pods') && !M.vars.overBridge && (c.children || []).filter(k => k.def?.attached).length >= 1 && (c.children || []).every(k => !k.def?.attached || !k.alive)) M.done('pods');
    if (d && !M.vars.overBridge && d.s >= M.vars.bridgeS) { M.vars.overBridge = true; if (M.isOpen('pods')) M.failObjective('pods'); M.say('Carrier is over the bridge.', 'warn'); }
    if (M.vars.parked) {
      c.pos.copy(M.vars.hold); c.vel?.set?.(0, 0, 0);
      // each core hit staggers it: no bombardment for 15 s after a hit (the radio says so)
      if (M.vars.coreHp != null && c.hp < M.vars.coreHp) { M.vars.lastHit = M.phaseTime; M.vars.bomb = Math.max(M.vars.bomb || 0, 15); if (!M.vars.staggerSaid) { M.vars.staggerSaid = true; M.say('That staggered it. Bombs stopped, keep hitting!', 'good'); } }
      M.vars.coreHp = c.hp;
      siegeDiagnosis(M, c, dt);
      M.vars.bomb = (M.vars.bomb || 0) - dt;
      if (M.vars.bomb <= 0) {
        // ramps from one bomb every 9 s to one every 5 s (4 s if couriers spotted for it); a struggling pilot
        // (low adaptation) gets 1.5x the gap between bombs, a reduced-threat retry 2x
        M.vars.bombs = (M.vars.bombs || 0) + 1;
        const slow = M.assist ? 2 : M.adapt < -0.1 ? 1.5 : 1;
        M.vars.bomb = slow * Math.max(4, Math.max(5, 9 - M.vars.bombs * 0.5) - (M.vars.spotted || 0));
        const list = aliveOf(M, M.vars.end);
        if (list.length) { const t = M.pick(list); M.game.systems?.defense?.damageArea?.(v(t.pos.x, t.pos.y + 4, t.pos.z), 22, 26, 'carrier'); M.event('carrier-bomb', { site: M.vars.end }); }
      }
    }
  },
  phases: [
    { id: 'screen', name: 'The screen',
      enter(M) {
        M.say('Jammers first. Two of them, out ahead of the carrier. Fixes coming.', 'warn');
        M.vars.spots.forEach(([x, z], i) => M.spawn({ type: 'jammer', count: 1, pos: above(x, z, 85), tag: 'jammer', delay: 6 + i * 4, skill: 0.6, onSpawn: dfMark }));
        M.spawn({ type: 'scout', count: 4, sector: 'a', target: 'plant', tag: 'sc', delay: 30, interval: 2 });
        M.spawn({ type: 'hunter', count: 1, sector: 'c', tag: 'h', delay: 45, alt: [70, 100] });
      },
      update: dfUpdate,
      done: M => (removed(M, 'jammer') >= 2 && M.phaseTime > 80) || M.phaseTime > 140,
    },
    { id: 'gap', name: 'Kestrel Gap', intensity: 0.15, escalateAfter: 170,
      enter(M) {
        // jammers left over from the screen are driven off: the finale is never fought in static
        const left = M.tagged('jammer');
        if (left.length) {
          for (const e of left) { M.unmark(`jam${e.id}`); M.game.enemies?.kill?.(e, 'despawn'); }
          if (M.isOpen('jammers')) M.failObjective('jammers');
          M.say('Counter-battery from the hill has the jammers. They are pulling out.', 'good');
        }
        M.say('Carrier is in Kestrel Gap, shielded. Take its screen apart and hold the sites.', 'warn');
        M.vars.shield = true;
        M.spawn({ type: 'carrier', count: 1, pos: M.vars.carrierRoute[0], tag: 'carrier', fixed: true,
          onSpawn(M, e) {
            M.vars.carrier = e;
            e.hp = e.maxHp = CARRIER_HP;
            for (const pod of e.children || []) { pod.hp = pod.maxHp = POD_HP; }
            shieldCarrier(e, true);
            M.drive(e, M.vars.carrierRoute, CARRIER_SPEED);
            M.marker('carrier', 'objective', e.pos, 'CARRIER', { follow: e });
          } });
        // its screen: hunters for the pilot, couriers running for the sites to spot for the bombardment
        M.spawn({ type: 'hunter', count: 1, sector: 'a', tag: 'h', delay: 12, alt: [70, 110], fixed: true });
        const runner = M.vars.runnerRoute;
        if (runner) for (let i = 0; i < 2; i++) M.spawn({ type: 'courier', count: 1, route: runner, tag: 'runner', delay: 40 + i * 45, skill: 0.4, fixed: true, onSpawn: (M2, e) => { if (e.def?.cruiseOver != null) e.def = { ...e.def, cruiseOver: -4 }; M2.marker(`run${e.id}`, 'threat', e.pos, 'SPOTTER', { follow: e }); } });
        M.spawn({ type: 'kamikaze', count: 3, sector: 'b', target: 'village', tag: 'as', delay: 50, interval: 3 });
        M.spawn({ type: 'splitter', count: 1, sector: 'c', target: 'relay', tag: 'as', delay: 90 });
        M.spawn({ type: 'scout', count: 3, sector: 'a', target: 'plant', tag: 'as', delay: 120, interval: 2 });
      },
      comms: [{ at: 40, text: 'Courier coming down the gorge ahead of it. It spots for the guns: take it out.', kind: 'warn' }],
      done: M => !M.vars.carrier?.alive || !M.vars.shield,
    },
    { id: 'river', name: 'Over the bridge', intensity: 0.2,
      enter(M) {
        M.say(`Heavies and bombers on the bridge with it. Then it is going for ${M.vars.end === 'plant' ? 'Kessler' : 'the village'}.`, 'warn');
        M.say('The core stays shielded while that escort flies. Pods, then the escort, then the core.');
        const c = M.vars.carrier;
        if (c?.alive) { c.podsAlive += 1; M.vars.coreGate = true; }
        M.spawn({ type: 'heavy', count: 2, sector: 'a', target: M.vars.end, tag: 'as2', delay: 4, interval: 8, fixed: true });
        M.spawn({ type: 'bomber', count: 1, sector: 'a', target: M.vars.end === 'plant' ? 'village' : 'plant', tag: 'as2', delay: 12, fixed: true });
        M.spawn({ type: 'swarmlet', count: 4, sector: 'b', target: 'relay', tag: 'as2', delay: 30, spread: 35 });
      },
      done: M => !M.vars.carrier?.alive || !!M.vars.parked,
    },
    { id: 'core', name: 'Siege', intensity: 0.3, escalate: false,
      enter(M) {
        if (M.vars.carrier?.alive && !M.assist && M.adapt > 0.1) M.spawn({ type: 'hunter', count: 1, sector: 'a', tag: 'h2', delay: 5, alt: [70, 110], fixed: true });
      },
      update(M, dt) {
        if (!M.vars.carrier?.alive) return;
        M.vars.wave = (M.vars.wave ?? 20) - dt;
        if (M.vars.wave <= 0) {
          M.vars.wave = M.assist ? 60 : 40;           // reduced threat: a wave a minute, two drones at most
          M.vars.waves = (M.vars.waves || 0) + 1;
          M.spawn({ type: 'kamikaze', count: Math.min(M.assist ? 2 : 3, 1 + M.vars.waves), sector: M.pick(['a', 'b', 'c']), target: M.vars.end, tag: 'siege', interval: 2, fixed: true });
          if (M.vars.waves === 1) M.say(`Dive drones coming off it in waves. Every ${M.assist ? 'minute' : 'forty seconds'}.`, 'warn');
        }
      },
      done: M => M.isDone('carrier'),
    },
  ],
  finalize(M, ok) {
    if (!ok) return;
    M.done('hold');
    if (['village', 'plant', 'relay'].every(s => M.integrity(s) >= 0.7)) M.done('allsites');
    if (M.isOpen('pods')) M.failObjective('pods');
  },
};
/**
 * Mid-siege, every 20 s without progress, Hearth says exactly what is wrong: pods still turning (they keep the
 * core shut), or the core open and not being hit, and how long the site has at this rate.
 */
function siegeDiagnosis(M, c, dt) {
  M.vars.diagT = (M.vars.diagT ?? 20) - dt;
  if (M.vars.diagT > 0) return;
  M.vars.diagT = 20;
  if (M.phaseTime - (M.vars.lastHit || 0) < 15) return;           // progress in the last 15 s: let him work
  const pods = (c.children || []).filter(k => k.alive && k.def?.attached).length;
  const site = M.vars.end === 'plant' ? 'Kessler' : 'the village', left = Math.round(M.integrity(M.vars.end) * 100);
  if (pods > 0) M.say(`${pods} pod${pods > 1 ? 's' : ''} still on it and they keep the core shut. Ram the pods first.`, 'warn');
  else M.say(`Core is open and nobody is hitting it. Ram the core, any speed. ${site} at ${left} percent.`, 'warn');
}
/** Shield on the carrier and its pods (the manager already refuses damage while a carrier has live pods). */
function shieldCarrier(c, on) {
  c.invulnerable = on;
  // the carrier launches nothing while it threads the gorge; once the shield drops it launches at a
  // much slower cadence than its type default (the mission brings its own waves, and the pods are the job):
  // dive drones 3x, packs 3x, hunters 4x the interval. A per-carrier type copy.
  if (on && c.def.launchDelay !== Infinity) { c.__def = c.__def || c.def; c.def = { ...c.__def, launchDelay: Infinity }; }
  if (!on && c.def.launchDelay === Infinity) {
    const d = c.__def || c.def;
    c.def = { ...d, launchDelay: (c.age || 0) + 15, launchKamikazeEvery: (d.launchKamikazeEvery || 9) * 3, launchPackEvery: (d.launchPackEvery || 14) * 3, packSize: Math.min(4, d.packSize || 4), launchHunterEvery: (d.launchHunterEvery || 18) * 4 };
  }
  for (const pod of c.children || []) {
    if (!pod.alive) continue;
    // shielded pods glance a ram off without costing the drone hull (the shield is a wall, not a trap)
    if (on) { if (!pod.def.immuneWhilePods) { pod.__def = pod.def; pod.def = { ...pod.def, immuneWhilePods: true, ramHull: 0 }; } pod.podsAlive = 1; pod.invulnerable = true; }
    else { if (pod.__def) { pod.def = pod.__def; pod.__def = null; } pod.podsAlive = 0; pod.invulnerable = false; }
  }
}

export const MISSIONS = [m1, m2, m3, m4, m5, m6, m7, m8];
/** [silver, gold] rating lines per mission (see the medal loop below). */
const MEDAL_POINTS = { m1: [7250, 7500], m2: [6200, 6550], m3: [7100, 7400], m4: [6550, 7700], m5: [6050, 7400], m6: [5100, 5200], m7: [4900, 5250], m8: [6250, 7550] };

// medals come from the mission rating (objectives, sites, time, airframes, skill), as fractions of its maximum
for (const m of MISSIONS) prepareMission(m);
/** Rating maximum, medal lines and the rules line of a mission definition (campaign, pack 2 and challenges). */
export function prepareMission(m) {
  if (m.__prepared) return m;
  m.__prepared = true;
  m.par = m.par || {};
  // hidden primaries (M5's restart) only exist when things go wrong: they are not part of the maximum
  const prim = m.objectives.filter(o => o.kind === 'primary' && !o.hidden).length, bonus = m.objectives.filter(o => o.kind === 'bonus').length;
  const max = prim * RATING.primary + bonus * RATING.bonus + (m.sites.length ? RATING.sites : 0) + RATING.time * (m.timeWeight || 1) + RATING.airframes + RATING.skill;
  const r = x => Math.round(max * x / 50) * 50;
  const mf = m.medalFrac || {};       // a mission with very hard bonuses may lower its bars (M7)
  m.medals = { bronze: r(mf.bronze ?? 0.5), silver: r(mf.silver ?? 0.66), gold: r(mf.gold ?? 0.78) };   // round 2: gold within reach of a strong honest run
  // round 3: lines read off the 6-seed honest-pilot matrix. Bronze is finishing (the director gives any win at
  // least bronze); silver sits above the best weak-pilot win; gold is the strong pilot's good runs only
  const mp = m.medalPoints || MEDAL_POINTS[m.id];
  if (mp) m.medals = { bronze: Math.min(r(0.45), mp[0] - 500), silver: mp[0], gold: mp[1] };
  m.par.score = m.medals.silver;
  m.ratingMax = max;
  // every mission has a hard limit (escalation makes it rare): it is part of the stated rules
  if (m.rules && m.limit) { const mm = Math.floor(m.limit / 60), ss = m.limit % 60; m.rules.lose = [...m.rules.lose, `the job is not done after ${mm}:${String(ss).padStart(2, '0')} of flying`]; }
  if (m.rules) m.briefing = [...m.briefing, `Win: ${m.rules.win}. Lose: ${m.rules.lose.join('; ')}. Length: ${m.rules.length}.`];
  return m;
}

// ---- more content: mission pack 2 (m9..m14) and the challenge cards register here (pack2.js, challenges.js;
// the director imports both). MISSIONS stays the eight-mission campaign.
export const PACK2 = [];
export const CHALLENGES = [];
/** The Coast pack (k1..k6, map: 'coast'), registered by coast.js. */
export const COAST = [];
/** Add definitions to a list (PACK2 or CHALLENGES); each is prepared (rating max, medal lines) once. */
export function registerMissions(list, defs) { for (const d of defs) if (!list.includes(d)) list.push(prepareMission(d)); return list; }

// Long Watch runs on whichever map is loaded: its texts take the names from that map (fixed for the page)
const LW_AREA = MAP?.id && MAP.id !== 'valley' ? `the ${String(MAP.name || 'map').split(' ').pop().toLowerCase()}` : 'the valley';
const LW_VILLAGE = LAYOUT.sites.village?.name || 'the village', LW_PLANT = LAYOUT.sites.plant?.name || 'the plant';
const LW_PLANT_SHORT = MAP?.id && MAP.id !== 'valley' ? 'the terminal' : 'the power station';
export const ENDLESS = {
  id: 'endless', index: 0, name: 'Long Watch', tagline: `Endless waves over the whole ${LW_AREA.slice(4)}`,
  conditions: 'day', pads: ['pad-a', 'pad-b', 'pad-c'], sites: ['village', 'plant', 'relay'], airframes: Infinity, grace: 0,
  map: null,     // any map: Long Watch plays on whichever map is loaded, in that map's default weather (missions default to map: 'valley')
  rules: { win: 'none: survive as long as you can', lose: [`${LW_VILLAGE} or ${LW_PLANT} below 35%`], length: 'endless' },
  briefing: [
    `Hold ${LW_AREA} for as long as you can. Each raid stays over ${LW_AREA} for about a minute: every raider you down is damage the sites never take, and crews repair more after a wave you fought hard.`,
    `From wave six hunters come for you, not the sites, with armoured raiders and jammers. Every ten waves the loop turns harder: night, then a gale, then a storm. The run ends when ${LW_VILLAGE} or ${LW_PLANT_SHORT} falls.`,
  ],
  objectives: [{ id: 'watch', text: `Hold ${LW_AREA}`, kind: 'primary' }],
  siteFail: { village: null, plant: null, relay: null },
  phases: [{ id: 'watch', name: 'Long Watch' }],
  on: {
    'wave:start': (M, p) => {
      const w = M.game.systems?.waves, mods = w?.mods;
      if (p.index > 1 && (p.index - 1) % 10 === 0 && mods?.name) M.say(`Loop ${w.loop}: ${mods.name}.${mods.jam ? ' A jammer rides with every wave.' : ''}${mods.elite ? ' Elite hunters.' : ''}`, 'warn');
      M.say(p?.boss ? `Wave ${p.index}: ${p.name}. Carrier inbound.` : `Wave ${p.index}: ${p.name}. Stop the raiders before they reach the sites.`, p?.boss ? 'warn' : 'info');
    },
    'wave:clear': (M, p) => M.say(`Wave ${p.index} clear. Breathe.`, 'good'),
    'wave:milestone': (M, p) => M.say(`${p.index} waves held, ${p.kills} down. Crews patch what you protect: kills mean repairs.`, 'good'),
    // a downed carrier is a big repair (waves.js carrierRepair); a stripped pod silences its bays for a while
    'enemy:killed': (M, p) => {
      if (!p?.byPlayer) return;
      if (p.enemy?.type === 'carrier') M.say(`Carrier down! Crews are out on every roof: big repairs across ${LW_AREA}.`, 'good');
      else if (p.enemy?.type === 'carrierPod' && p.enemy.parent?.alive) M.say('Pod stripped. Its launch bays are quiet for a moment.', 'good');
    },
  },
};

export function missionById(id) { return id === 'endless' ? ENDLESS : MISSIONS.find(m => m.id === id) || PACK2.find(m => m.id === id) || CHALLENGES.find(m => m.id === id) || COAST.find(m => m.id === id) || null; }
