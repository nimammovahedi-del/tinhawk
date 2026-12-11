// Challenge cards: eleven short runs (2 to 3 minutes) with one rule each, flown by the mission director like
// any mission (kind: 'challenge'). Each card: id c1..c11, `rule` (the one rule, a line), a compact briefing,
// objectives, a rating part (rateTime), `stat(M, success)` (the headline of a run for the card's best result)
// and medal lines (medalPoints, read off honest-pilot runs). The rule is enforced by the card itself: polled in
// update (boost, altitude, hull) or from director events in `on` (ram, player:landed, enemy:lockon).
// Campaign API: game.campaign.challenges() lists them (see campaign.js); start one with startMission(id).
import * as THREE from 'three';
import { CHALLENGES, registerMissions, above, notKill } from './missions.js';
import { heightAt, WATER_LEVEL } from '../world/terrain.js';
import { LAYOUT } from '../world/layout.js';

const clamp01 = x => Math.max(0, Math.min(1, x));
const mmss = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
/** Ground (or water) clearance of the player. */
const agl = p => p.pos.y - Math.max(heightAt(p.pos.x, p.pos.z), WATER_LEVEL);
const flying = M => { const p = M.player; return !!p && p.alive !== false && p.state === 'flying'; };
/** Time part of the rating: full marks at `fast` seconds of flight, nothing at `slow`. */
const quick = (fast, slow, label = 'Time', tip = 'Finish faster: go straight for the next target and carry your speed.') =>
  M => ({ label, frac: clamp01(1 - (M.flightTime - fast) / (slow - fast)), tip });
/** Every card: one airframe, launch from the ground, short limit, the rule breaks the card at once. */
const BASE = { kind: 'challenge', sites: [], airframes: 1, grace: 2, skill: 0.4, elite: false, straggle: false, escalate: false, adaptive: { min: 1, max: 1, groups: false } };
const VILLAGE = LAYOUT.sites.village;
const breakRule = (M, why) => { if (M.vars.broken) return; M.vars.broken = true; M.fail('rule', why); };

// ===================================================================== c1 Clean Sweep
const c1 = {
  ...BASE, id: 'c1', index: 1, name: 'Clean Sweep', tagline: 'Six tough scouts, one pass each',
  rule: 'Every ram must kill: one that leaves it flying ends it',
  conditions: 'clear', pads: ['pad-a'], limit: 170, par: { time: 150 },
  briefing: ['Six reinforced scouts, two hits of armour each, come at the village in pairs. Only a boosted ram takes one down in a single pass.',
    'A ram that leaves a drone flying ends the card. Line up, build speed, and only touch them when you mean it.'],
  rules: { win: 'down all six scouts', lose: ['a ram that does not kill', 'the airframe is lost'], length: '2 to 3 minutes' },
  objectives: [{ id: 'kills', text: 'Down 6 scouts, one pass each', kind: 'primary', total: 6 }, { id: 'fast', text: 'Finish inside 1:40', kind: 'bonus' }],
  rateTime: quick(70, 160),
  stat: M => `${M.killed('sweep')} down in ${mmss(M.flightTime)}`,
  tips: { rule: 'Hold boost all the way through the hit: an unboosted ram only scratches them.', airframes: 'Ram from behind and pull up after the hit.', time: 'Meet each pair on the way in, not over the houses.' },
  prelaunch(M) { M.say('Needle, Clean Sweep. Six tough scouts. Every ram has to kill.'); },
  on: {
    ram(M, p) { if (p?.enemy?.tag === 'sweep' && !p.killed) breakRule(M, 'That ram left it flying. Every ram had to kill.'); },
    'ram:deflect'(M) { breakRule(M, 'Bounced off. Every ram had to kill.'); },
    'enemy:killed'(M, p) { if (p.enemy?.tag === 'sweep' && !notKill(p)) M.progress('kills', M.killed('sweep'), 6); },
  },
  phases: [{ id: 'sweep', name: 'Sweep',
    enter(M) {
      for (let i = 0; i < 3; i++) M.spawn({ type: 'scout', count: 2, sector: ['N', 'E', 'W'][i], target: 'village', tag: 'sweep', delay: 4 + i * 30, interval: 2, alt: [40, 70], fixed: true,
        onSpawn(M2, e) { e.hp = e.maxHp = 2; if (e.def) e.def = { ...e.def, evadeChance: 0.2 }; } });
      M.say('First pair from the north. Boost into them.', 'warn');
    },
    done: M => M.isDone('kills') }],
  finalize(M, ok) { if (ok && M.flightTime <= 100) M.done('fast'); },
  medalPoints: [3700, 4300],
};

// ===================================================================== c2 Easy on the Stick
const c2 = {
  ...BASE, id: 'c2', index: 2, name: 'Easy on the Stick', tagline: 'Six raiders, no boost',
  rule: 'No boost at all: touch it and the card ends',
  conditions: 'day', pads: ['pad-b'], sites: ['plant'], siteFail: { plant: 0.6 }, limit: 180, par: { time: 150 },
  briefing: ['Four scouts and two dive drones go for Kessler: down four of them. Boost is locked out: the first time you use it, the card ends.',
    'Cruise speed is enough for a scout from behind. Dive drones need you there before they dive: meet them high and early.'],
  rules: { win: 'down four of the six raiders', lose: ['using boost', 'three raiders get through', 'Kessler below 60%', 'the airframe is lost'], length: '2 to 3 minutes' },
  objectives: [{ id: 'kills', text: 'Down 4 raiders without boost', kind: 'primary', total: 4 }, { id: 'clean', text: 'Kessler untouched', kind: 'bonus' }],
  rateTime: quick(60, 170),
  stat: M => `${M.vars.k || 0} down in ${mmss(M.flightTime)}`,
  tips: { rule: 'Keep your thumb off boost: climb for speed and come down on them instead.', 'site:plant': 'Meet the dive drones high, before they tip over into the dive.', airframes: 'No boost means no escape: keep height.' },
  prelaunch(M) { M.say('Needle, boost is off limits on this one. Cruise and dive only.'); },
  update(M) { if (flying(M) && M.player.boosting) breakRule(M, 'Boost used. This card was flown without it.'); },
  on: {
    'enemy:killed'(M, p) {
      if (p.enemy?.tag !== 'r') return;
      if (!notKill(p) && p.byPlayer !== false) M.progress('kills', M.vars.k = (M.vars.k || 0) + 1, 4);
      else if (6 - (M.vars.lost = (M.vars.lost || 0) + 1) < 4) breakRule(M, 'Three raiders got through. Four had to fall to you.');
    },
    'target:damaged'(M) { if (M.isOpen('clean')) M.failObjective('clean'); },
  },
  phases: [{ id: 'raid', name: 'Raid',
    enter(M) {
      M.spawn({ type: 'scout', count: 2, sector: 'N', target: 'plant', tag: 'r', delay: 3, interval: 2, alt: [40, 70], fixed: true });
      M.spawn({ type: 'kamikaze', count: 1, sector: 'E', target: 'plant', tag: 'r', delay: 25, fixed: true });
      M.spawn({ type: 'scout', count: 2, sector: 'S', target: 'plant', tag: 'r', delay: 45, interval: 2, alt: [40, 70], fixed: true });
      M.spawn({ type: 'kamikaze', count: 1, sector: 'W', target: 'plant', tag: 'r', delay: 65, fixed: true });
    },
    done: M => M.isDone('kills') }],
  finalize(M, ok) { if (ok && M.isOpen('clean')) M.done('clean'); },
  medalPoints: [4900, 5600],
};

// ===================================================================== c3 Wheels Up
const c3 = {
  ...BASE, id: 'c3', index: 3, name: 'Wheels Up', tagline: 'Two and a half minutes, no pad',
  rule: 'No landing: set down anywhere and the card ends',
  conditions: 'windy', pads: ['pad-c'], limit: 180, par: { time: 150 },
  batteryScale: 0.75,
  briefing: ['A half pack and a steady stream of scouts and swarmlets over Relay Hill. You cannot land: every kill tops the battery up a little, so fight to stay airborne.',
    'Hold out for two and a half minutes and down at least five.'],
  rules: { win: 'stay airborne for 2:30 and down 5', lose: ['landing anywhere', 'the airframe is lost'], length: '2 to 3 minutes' },
  objectives: [{ id: 'hold', text: 'Stay airborne for 2:30', kind: 'primary' }, { id: 'kills', text: 'Down 5 drones', kind: 'primary', total: 5 }, { id: 'more', text: 'Down 10 drones', kind: 'bonus', total: 10 }],
  rateTime: M => ({ label: 'Kills', frac: clamp01((M.killed() - 5) / 7), tip: 'Down more of them: every kill is battery as well as points.' }),
  stat: M => `${M.killed()} down, ${Math.round((M.game.systems?.battery?.level ?? 0) * 100)}% left`,
  tips: { rule: 'Never touch down: a kill gives back battery, so keep hunting instead of resting.', airframes: 'An empty battery is a lost airframe: fly level and efficient between kills.', objective: 'Five kills are part of the job: chase the swarmlets, they come in bunches.' },
  prelaunch(M) { M.say('Needle, half a pack and no pads. Every kill buys you a little charge.'); },
  on: {
    takeoff(M) { M.vars.up = true; },
    'player:landed'(M) { if (M.vars.up) breakRule(M, 'Wheels down. This card was flown without landing.'); },
    'enemy:killed'(M, p) { if (!notKill(p) && p.byPlayer !== false) { M.progress('kills', M.killed(), 5); M.progress('more', M.killed(), 10); } },
  },
  phases: [{ id: 'stream', name: 'Stream',
    enter(M) {
      M.timer('AIRBORNE', 150, { warn: 20, onExpire: M2 => { M2.done('hold'); if (!M2.isDone('kills')) M2.fail('objective', 'Airborne all the way, but fewer than five down.'); } });
      for (let i = 0; i < 6; i++) M.spawn({ type: i % 2 ? 'swarmlet' : 'scout', count: i % 2 ? 4 : 2, sector: ['N', 'E', 'S', 'W', 'NE', 'SW'][i], target: 'relay', tag: 's', delay: 5 + i * 22, interval: 1, spread: 30, alt: [40, 80], fixed: true });
    },
    done: M => M.isDone('hold') && M.isDone('kills') }],
  medalPoints: [3900, 4700],
};

// ===================================================================== c4 Low Road
/** Eight rings down the river trench, 8 to 14 m over the water. */
function lowCourse(M) {
  const river = M.path(M.route('river')), L = river.length;
  const sB = river.project(M.landmark('bridge'));
  const s0 = Math.max(80, sB - 1500), step = (sB - 120 - s0) / 7;
  const out = [];
  for (let i = 0; i < 8; i++) {
    const s = s0 + step * i, p = river.sample(Math.min(L, s), new THREE.Vector3());
    let h = 10 + (i % 3) * 2;
    p.y = Math.max(WATER_LEVEL, heightAt(p.x, p.z)) + h;
    const yaw = river.heading(s);
    if (M.gateHits(p, yaw).length) { p.y += 6; }
    out.push({ pos: p, yaw });
  }
  return out;
}
const LOW = 30;            // m over the ground or water: above it the clock runs double
const c4 = {
  ...BASE, id: 'c4', index: 4, name: 'Low Road', tagline: 'Eight rings down the trench, low',
  rule: 'Stay under 30 m: every second higher costs two',
  conditions: 'dawn', pads: ['pad-a'], limit: 180, par: { time: 90 },
  briefing: ['Eight rings down the river trench toward Brindle Bridge, all at water level. Fly them in order.',
    'Above 30 m over the ground or water every second counts double on your time. Stay in the trench.'],
  rules: { win: 'fly the eight rings in order', lose: ['3:00 runs out', 'the airframe is lost'], length: '2 to 3 minutes' },
  objectives: [{ id: 'rings', text: 'Fly 8 rings in order', kind: 'primary', total: 8 }, { id: 'low', text: 'Never above 30 m', kind: 'bonus' }],
  rateTime: M => ({ label: 'Course time', frac: M.vars.courseT == null ? 0 : clamp01(1 - (M.vars.courseT - 28) / 32), tip: 'Carry speed low through each ring and line up the next one early.' }),
  stat: M => (M.vars.courseT == null ? `${M.vars.rings || 0}/8 rings` : `${mmss(M.vars.courseT)} (+${Math.round(M.vars.penalty || 0)} s high)`),
  tips: { time: 'Ring after ring: the lit one is next. Stay low and fly straight through the middle.', airframes: 'Slow down before the bends: the trench walls are close.' },
  prelaunch(M) { M.say('Needle, Low Road. Eight rings in the trench. Over 30 m the clock runs double.'); },
  update(M, dt) {
    if (!flying(M) || M.vars.courseT != null || !M.vars.started) return;
    if (agl(M.player) > LOW) {
      M.vars.penalty = (M.vars.penalty || 0) + dt;
      if (M.isOpen('low')) M.failObjective('low');
      if (M.flightTime - (M.vars.highSaid ?? -99) > 12) { M.vars.highSaid = M.flightTime; M.say('Too high, Needle. The clock runs double up there.', 'warn'); }
    }
  },
  phases: [{ id: 'course', name: 'Course',
    enter(M) {
      lowCourse(M).forEach((g, i) => M.gate(`low${i + 1}`, g.pos, { radius: 11, yaw: g.yaw, label: `${i + 1}`, index: i, ordered: true }));
      M.say('Rings are up in the trench. Lit one first.');
    },
    on: { gate(M) {
      const n = M.vars.rings = (M.vars.rings || 0) + 1;
      if (n === 1) { M.vars.started = true; M.vars.t0 = M.phaseTime; }
      M.progress('rings', n, 8);
      if (n === 8) { M.vars.courseT = M.phaseTime - M.vars.t0 + (M.vars.penalty || 0); M.say(`Course ${mmss(M.vars.courseT)}.`, 'good'); }
    } },
    done: M => M.isDone('rings') }],
  finalize(M, ok) { if (ok && M.isOpen('low')) M.done('low'); },
  medalPoints: [3800, 3950],
};

// ===================================================================== c5 Runner
const c5 = {
  ...BASE, id: 'c5', index: 5, name: 'Runner', tagline: 'One courier, one chance',
  rule: 'Catch the courier before it leaves the valley',
  conditions: 'day', pads: ['pad-e'], limit: 160, par: { time: 90 },
  briefing: ['A courier comes out of Kestrel Gap and runs the river for the lake. It hugs the ground and jinks when you close in.',
    'Cut it off: meet it head-on or across a bend, then boost into it. If it reaches the end of its run, the card is over.'],
  rules: { win: 'ram the courier', lose: ['the courier gets away', 'the airframe is lost'], length: 'about 2 minutes' },
  objectives: [{ id: 'catch', text: 'Ram the courier', kind: 'primary' }, { id: 'early', text: 'Catch it inside 25 s', kind: 'bonus' }],
  rateTime: M => ({ label: 'Catch time', frac: M.vars.caughtAt == null ? 0 : clamp01(1 - (M.vars.caughtAt - (M.vars.spawnT ?? 0) - 15) / 60), tip: 'Get ahead of it: fly to where the route is going, not where the courier is.' }),
  stat: (M, ok) => (ok ? `caught at ${mmss(M.vars.caughtAt ?? M.flightTime)}` : 'it got away'),
  tips: { escaped: 'Do not tail it: cut a bend and meet it head-on, boosting into the hit.', airframes: 'It hugs the ground: pull up just after the hit.' },
  prelaunch(M) { M.say('Needle, courier inbound down the gorge. One chance.'); },
  on: {
    'enemy:killed'(M, p) {
      if (p.enemy?.tag !== 'runner') return;
      if (notKill(p)) { M.failObjective('catch'); M.fail('escaped', 'The courier got away.'); return; }
      M.vars.caughtAt = M.flightTime; M.done('catch');
      if (M.isOpen('early') && M.flightTime - (M.vars.spawnT ?? 0) <= 25) M.done('early');
    },
    'enemy:escaped'(M, p) { if (p.enemy?.tag === 'runner') { M.failObjective('catch'); M.fail('escaped', 'The courier got away.'); } },
  },
  update(M) { if (M.vars.spawnT != null && M.isOpen('early') && M.flightTime - M.vars.spawnT > 25) M.failObjective('early'); },
  phases: [{ id: 'run', name: 'Run',
    enter(M) {
      const gorge = M.route('gorge') || [], river = M.route('river') || [];
      let pts = gorge.length > 2 ? gorge.slice().reverse() : river.slice();
      pts = pts.map(p => above(p.x, p.z, 14));
      const route = M.safeRoute(pts, { name: 'runner', radius: 2, alt: 'given', maxShift: 30 });
            M.spawn({ type: 'courier', count: 1, route, tag: 'runner', delay: 8, skill: 0.25, fixed: true,
        onSpawn(M2, e) { M2.vars.courier = e; M2.vars.spawnT = M2.flightTime; if (e.def?.cruiseOver != null) e.def = { ...e.def, cruiseOver: e.def.cruiseOver - 12 }; M2.marker('runner', 'objective', e.pos, 'COURIER', { follow: e }); } });
      M.say('Courier is in the gorge. Get ahead of it.', 'warn');
    },
    done: M => M.isDone('catch') }],
  medalPoints: [3200, 3900],
};

// ===================================================================== c6 Matador
const DODGES = 3;
const c6 = {
  ...BASE, id: 'c6', index: 6, name: 'Matador', tagline: 'Let the hunter miss, three times',
  rule: 'Make the hunter miss three times without a scratch',
  conditions: 'clear', pads: ['pad-f'], limit: 170, par: { time: 120 },
  briefing: ['A hunter over Lake Marrow, set to chase and not to die: it cannot be brought down, and touching it costs hull. It locks on, then commits to a run at you.',
    'When it commits, break hard across its line or drop behind cover. Three clean misses win the card; one hit ends it.'],
  rules: { win: 'three committed hunter runs miss you', lose: ['the hunter hits you', 'the airframe is lost'], length: '2 to 3 minutes' },
  objectives: [{ id: 'dodge', text: 'Make it miss 3 times', kind: 'primary', total: DODGES }, { id: 'quick', text: 'Done inside 1:30', kind: 'bonus' }],
  rateTime: quick(50, 160),
  stat: M => `${M.vars.dodges || 0} misses in ${mmss(M.flightTime)}`,
  tips: { rule: 'Do not run straight: when it locks on, turn hard across its path just before it reaches you.', airframes: 'Break sideways, not down: the lake is close.' },
  prelaunch(M) { M.say('Needle, a hunter is waiting over the lake. It cannot be rammed. Make it miss.'); },
  update(M, dt) {
    const p = M.player, V = M.vars;
    if (!p || !flying(M)) return;
    if (V.hull == null) V.hull = p.hull;
    if (V.run) {
      if (p.hull < V.hull - 0.01) { breakRule(M, 'It caught you. Three clean misses were needed.'); return; }
      V.run.t += dt;
      const e = V.run.e, d = e?.alive ? e.pos.distanceTo(p.pos) : 999;
      V.run.close = Math.min(V.run.close, d);
      // a miss: it came within 40 m and is now opening again, or 7 s passed since it committed
      if ((V.run.close < 40 && d > V.run.close + 25) || V.run.t > 7) {
        V.run = null; V.dodges = (V.dodges || 0) + 1;
        M.progress('dodge', V.dodges, DODGES);
        M.say(V.dodges < DODGES ? `Miss ${V.dodges}. It is turning for another run.` : 'Three misses. Ole.', 'good');
      }
    }
    V.hull = p.hull;
  },
  on: {
    'enemy:lockon'(M, p) { if (p?.enemy?.tag === 'bull' && !M.vars.run) { M.vars.run = { e: p.enemy, t: 0, close: 999 }; M.sayNow('It is committing. Break!', 'warn'); } },
    'player:destroyed'(M, p) { if (p?.cause === 'hunter') breakRule(M, 'It caught you. Three clean misses were needed.'); },
  },
  phases: [{ id: 'duel', name: 'Duel',
    enter(M) {
      M.spawn({ type: 'hunter', count: 1, sector: 'SE', tag: 'bull', delay: 6, skill: 0.6, alt: [50, 80], fixed: true,
        // it cannot be brought down here (99 hits) and touching it costs hull: the card is about the miss
        onSpawn(M2, e) { e.invulnerable = true; e.hp = e.maxHp = 99; } });
      M.marker('arena', 'waypoint', above(215, 795, 60), 'ARENA', { radius: 150, keep: true });
    },
    done: M => M.isDone('dodge') }],
  finalize(M, ok) { if (ok && M.flightTime <= 90) M.done('quick'); M.despawn('bull'); },
  medalPoints: [3700, 4300],
};

// ===================================================================== c7 Pack Hunter
const PACK = 16, NEED = 10;
const c7 = {
  ...BASE, id: 'c7', index: 7, name: 'Pack Hunter', tagline: 'Ten swarmlets from one pack',
  rule: 'Down ten swarmlets from one pack of sixteen',
  conditions: 'haze', pads: ['pad-a'], sites: ['plant'], siteFail: { plant: 0.4 }, limit: 150, par: { time: 90 },
  briefing: ['One pack of sixteen swarmlets crosses the west fields and the village for Kessler. They are fragile and stay bunched.',
    'Ten of them have to fall to you. Every one that reaches the plant is one you cannot get back: seven through and the card is lost.'],
  rules: { win: 'down ten of the pack', lose: ['seven swarmlets reach Kessler', 'the airframe is lost'], length: 'about 2 minutes' },
  objectives: [{ id: 'ten', text: 'Down 10 of the pack', kind: 'primary', total: NEED }, { id: 'all', text: 'Down fourteen or more', kind: 'bonus' }],
  rateTime: quick(35, 120),
  stat: M => `${M.killed('pack')}/${PACK} in ${mmss(M.flightTime)}`,
  tips: { rule: 'Meet the pack far out and turn tight inside it: every pass can take two or three.', 'site:plant': 'Be over the fields before the pack is: they are quick once they turn in.', airframes: 'They are low: keep 10 m over the ground in the turns.' },
  prelaunch(M) { M.say('Needle, a swarm pack is forming in the west. Twelve of them.'); },
  on: {
    'enemy:killed'(M, p) {
      if (p.enemy?.tag !== 'pack') return;
      if (notKill(p) || p.byPlayer === false) {
        const lost = M.vars.lost = (M.vars.lost || 0) + 1;
        if (PACK - lost < 14 && M.isOpen('all')) M.failObjective('all');
        if (PACK - lost < NEED) breakRule(M, 'Too many got through. Ten had to fall to you.');
        else M.say(PACK - lost > NEED ? `One got through. ${PACK - NEED - lost} more and it is over.` : 'One got through. Not one more.', 'bad');
        return;
      }
      M.progress('ten', M.killed('pack'), NEED);
      if (M.killed('pack') >= 14) M.done('all');
    },
  },
  phases: [{ id: 'pack', name: 'Pack',
    enter(M) {
      M.spawn({ type: 'swarmlet', count: PACK, sector: 'W', target: 'plant', tag: 'pack', delay: 10, spread: 30, alt: [30, 50], fixed: true,
        onSpawn(M2, e) { if (e.def) e.def = { ...e.def, speed: (e.def.speed ?? 30) * 0.8 }; } });
      M.marker('west', 'waypoint', above(-500, 60, 40), 'PACK', { radius: 120 });
    },
    update(M) { if (M.spawned('pack') > 0) M.unmark('west'); },
    done: M => M.isDone('ten') && M.alive('pack') === 0 && M.pending('pack') === 0 }],
  medalPoints: [4900, 5600],
};

// ===================================================================== c8 Dead Stick
const CUT_AT = 90;           // m over the ground: the pack fails above this, over the cut marker
const c8 = {
  ...BASE, id: 'c8', index: 8, name: 'Dead Stick', tagline: 'Battery gone at altitude: get it down',
  rule: 'Battery fails high over the fields: land it on a pad',
  conditions: 'dusk', pads: ['pad-d'], limit: 170, par: { time: 100 },
  briefing: ['Climb out to the marker over the west fields. Above it, at 90 m, the pack will drop to a few percent and the motors sag.',
    'Get it down on FARM STRIP before the last of the charge goes. Use the height: trade it for distance, keep the throttle soft, and land level.'],
  rules: { win: 'land on FARM STRIP after the battery fails', lose: ['the battery runs flat in the air', 'the airframe is lost'], length: 'about 2 minutes' },
  objectives: [{ id: 'climb', text: 'Climb to the marker, 90 m', kind: 'primary' }, { id: 'land', text: 'Land on FARM STRIP', kind: 'primary' }, { id: 'spare', text: 'Land with 2 % left', kind: 'bonus' }],
  rateTime: M => ({ label: 'Charge left', frac: M.vars.leftAt == null ? 0 : clamp01(M.vars.leftAt / 0.04), tip: 'Glide more and use less throttle: come down in a long straight line onto the pad.' }),
  stat: (M, ok) => (ok ? `down with ${((M.vars.leftAt || 0) * 100).toFixed(1)}% left` : 'did not make it'),
  tips: { airframes: 'Do not climb or turn hard after the cut: point at the pad, let it sink and flare just before the deck.', battery: 'Do not climb or turn hard after the cut: point at the pad, let it sink and flare just before the deck.' },
  prelaunch(M) { M.say('Needle, Dead Stick. Climb out to the marker. The pack will fail up there.'); },
  update(M) {
    const V = M.vars, p = M.player;
    if (!p || !flying(M)) return;
    if (!V.cut && V.spot && Math.hypot(p.pos.x - V.spot.x, p.pos.z - V.spot.z) < 90 && agl(p) > CUT_AT - 15) {
      V.cut = true; M.done('climb'); M.unmark('cut');
      const b = M.game.systems?.battery;
      const left = 0.06;
      if (b) { b.level = left; b.mah = (1 - left) * b.capacity; }
      p.battery = left;
      M.sayNow('Pack failure! Few percent left. Get it on FARM STRIP.', 'bad');
      const pad = M.pad('pad-d'); if (pad) M.marker('strip', 'land', pad.pos, 'FARM STRIP');
    }
  },
  on: {
    'player:landed'(M, p) {
      if (!M.vars.cut) return;
      if (p?.pad?.id && p.pad.id !== 'pad-d') { M.fail('rule', 'Down safe, but not on FARM STRIP.'); return; }
      M.vars.leftAt = M.game.systems?.battery?.level ?? M.player.battery ?? 0;
      M.done('land'); if (M.vars.leftAt >= 0.02) M.done('spare'); else M.failObjective('spare');
    },
    'player:destroyed'(M) { if (M.vars.cut) M.fail('battery', 'It came down short of the strip.'); },
  },
  phases: [{ id: 'climb', name: 'Climb out',
    enter(M) {
      const pad = M.pad('pad-d') || { pos: new THREE.Vector3(-660, 0, -150) };
      // 520 m east of the strip, toward the village: a long straight glide back
      M.vars.spot = new THREE.Vector3(pad.pos.x + 520, 0, pad.pos.z + 120);
      M.marker('cut', 'waypoint', above(M.vars.spot.x, M.vars.spot.z, CUT_AT + 5), `CLIMB ${CUT_AT} M`, { radius: 60 });
    },
    done: M => M.isDone('land') }],
  medalPoints: [3500, 4300],
};

// ===================================================================== c9 Cut the Link
/** A point `d` m from the village on bearing b (rad, clockwise from north), `h` m above the ground. */
const fromVillage = (b, d, h) => above(VILLAGE.x + Math.sin(b) * d, VILLAGE.z - Math.cos(b) * d, h);
/** The pair still open in V.pairs that holds e (lead or wing), or null. */
const pairOf = (V, e) => (V.pairs || []).find(q => q.a === e || q.b === e) || null;
const c9 = {
  ...BASE, id: 'c9', index: 9, name: 'Cut the Link', tagline: 'Two tether pairs, cut first',
  rule: 'Fly through each link before you down either drone',
  conditions: 'clear', pads: ['pad-b'], sites: ['village'], siteFail: { village: 0.5 }, limit: 170, par: { time: 120 },
  briefing: ['Two tether pairs come for Brindle Hollow, one after the other. While the beam between them is up, both are shielded and a ram only bounces.',
    'Fly straight through the beam to cut it, then ram both before it comes back. Down one before you cut its link and the card ends.'],
  rules: { win: 'down all four tether drones', lose: ['a kill before you cut that pair', 'Brindle Hollow below 50%', 'the airframe is lost'], length: '2 to 3 minutes' },
  objectives: [{ id: 'kills', text: 'Down 4 tether drones', kind: 'primary', total: 4 }, { id: 'quick', text: 'Both pairs cut and down by 1:50', kind: 'bonus' }],
  rateTime: quick(60, 160),
  stat: M => `${M.vars.k || 0} down, ${M.vars.cuts || 0} cut, ${mmss(M.flightTime)}`,
  tips: { rule: 'Aim between the two drones, not at either: the beam is cut when you pass through its middle.', 'site:village': 'The survivor of a pair bolts for the village: ram the second drone straight after the first.', airframes: 'Ramming a linked drone costs hull: cut the beam first.', time: 'Meet each pair on its way in and cut it on the first pass.' },
  prelaunch(M) { M.say('Needle, Cut the Link. Two tether pairs. Cut each beam before you ram.'); },
  update(M) {
    const V = M.vars;
    if (!V.pairs) return;
    for (const q of V.pairs) {
      if (q.cut) continue;
      // a fly-through drops the link with both drones reeling (reelUntil set); a stretch drop does not
      if ((q.a?.reelUntil ?? -1) > 0 || (q.b?.reelUntil ?? -1) > 0) {
        q.cut = true; V.cuts = (V.cuts || 0) + 1;
        M.sayNow('Link cut! Ram them both before it comes back.', 'good');
      }
    }
  },
  on: {
    'enemy:killed'(M, p) {
      const V = M.vars, q = pairOf(V, p.enemy);
      if (!q) return;
      if (notKill(p)) { if (p.cause !== 'despawn') breakRule(M, 'A tether drone got through to the village.'); return; }
      if (!q.cut) { breakRule(M, 'Downed before you cut its link. The beam had to go first.'); return; }
      q.down = (q.down || 0) + 1;
      M.progress('kills', V.k = (V.k || 0) + 1, 4);
      if (q.down === 1) M.say('One down. The other is bolting for the village!', 'warn');
    },
    'enemy:escaped'(M, p) { if (pairOf(M.vars, p.enemy)) breakRule(M, 'A tether drone got away.'); },
  },
  phases: [
    { id: 'pairA', name: 'First pair',
      enter(M) { c9spawn(M, 0, 0); M.say('First pair from the north. Fly through the beam.', 'warn'); },
      done: M => (M.vars.pairs?.[0]?.down || 0) >= 2 },
    { id: 'pairB', name: 'Second pair',
      enter(M) { c9spawn(M, 1, 6); M.say('Second pair, from the east. Same again.', 'warn'); },
      done: M => (M.vars.pairs?.[1]?.down || 0) >= 2 },
  ],
  finalize(M, ok) {
    if (ok && M.flightTime <= 110) M.done('quick'); else if (M.isOpen('quick')) M.failObjective('quick');
    // the wing is not one of the director's tracked spawns: tidy it away with the run
    for (const q of M.vars.pairs || []) if (q.b?.alive) M.game.enemies?.kill?.(q.b, 'despawn');
  },
  medalPoints: [4300, 5300],
};
function c9spawn(M, i, delay) {
  const V = M.vars; V.pairs = V.pairs || [];
  const b = [0.15, Math.PI * 0.55][i] + (M.rng() - 0.5) * 0.4;
  M.spawn({ type: 'tether', count: 1, pos: fromVillage(b, 760, 46), target: 'village', tag: `t${i}`, delay, fixed: true,
    onSpawn(M2, e) {
      V.pairs[i] = { a: e, b: e.partner || null, cut: false, down: 0 };
      if (e.partner) e.partner.tag = `t${i}`;
      M2.marker(`tl${i}`, 'objective', e.pos, 'TETHER', { follow: e });
    } });
}

// ===================================================================== c10 Spot the Decoy
const RAIDS = 3, DECOYS = [1, 2, 2];
const c10 = {
  ...BASE, id: 'c10', index: 10, name: 'Spot the Decoy', tagline: 'Three bombers, five fakes',
  rule: 'Down each bomber before you touch any of its decoys',
  conditions: 'day', pads: ['pad-c'], sites: ['village'], siteFail: { village: 0.5 }, limit: 175, par: { time: 140 },
  briefing: ['Three bombers come for Brindle Hollow, one at a time, and each brings decoys dressed just like it from another side of the sky.',
    'A decoy blinks faster, is slower and has no bomb bay. Down the real bomber first: pop a decoy while its bomber still flies and the card ends.'],
  rules: { win: 'down all three bombers', lose: ['a decoy popped before its bomber', 'a bomber gets away', 'Brindle Hollow below 50%', 'the airframe is lost'], length: '2 to 3 minutes' },
  objectives: [{ id: 'bombers', text: 'Down 3 real bombers', kind: 'primary', total: RAIDS }, { id: 'clean', text: 'Brindle Hollow untouched', kind: 'bonus' }],
  rateTime: quick(80, 170),
  stat: M => `${M.vars.k || 0} bombers, ${M.vars.chaff || 0} decoys, ${mmss(M.flightTime)}`,
  tips: { rule: 'Read the beacons before you commit: a quick, short blink and a slow, thin drone is a decoy. Leave it.', 'site:village': 'The real bomber is the one you do not see first: look away from the obvious one.', escaped: 'Bombers take two hits: boost into them, or dive on them from above.', airframes: 'Come at a bomber from above and behind, then pull up after the hit.' },
  prelaunch(M) { M.say('Needle, Spot the Decoy. Real bomber first, every time.'); },
  on: {
    'enemy:killed'(M, p) {
      const V = M.vars, tag = p.enemy?.tag;
      if (typeof tag !== 'string' || !/^[bd]\d$/.test(tag)) return;
      const i = +tag[1];
      if (tag[0] === 'b') {
        if (notKill(p)) { if (p.cause !== 'despawn') { M.failObjective('bombers'); M.fail('escaped', 'A bomber got away.'); } return; }
        V.down = V.down || []; V.down[i] = true;
        M.progress('bombers', V.k = (V.k || 0) + 1, RAIDS);
        if (V.k < RAIDS) M.say('Bomber down. Its decoys are fair game now.', 'good');
        return;
      }
      if (notKill(p)) return;
      if (!V.down?.[i]) { breakRule(M, 'That was a decoy, and its bomber was still flying.'); return; }
      V.chaff = (V.chaff || 0) + 1;
    },
    'enemy:escaped'(M, p) { if (/^b\d$/.test(p.enemy?.tag || '')) { M.failObjective('bombers'); M.fail('escaped', 'A bomber got away.'); } },
    'target:damaged'(M) { if (M.isOpen('clean')) M.failObjective('clean'); },
  },
  phases: Array.from({ length: RAIDS }, (_, i) => ({ id: `raid${i}`, name: `Raid ${i + 1}`,
    enter(M) { c10raid(M, i); },
    done: M => !!M.vars.down?.[i] })),
  finalize(M, ok) { if (ok && M.isOpen('clean')) M.done('clean'); },
  medalPoints: [4700, 5400],
};
function c10raid(M, i) {
  // the decoys show first, from 60 to 120 degrees off the bomber's bearing: the bait is the obvious one
  const b = M.rng() * Math.PI * 2, delay = i ? 6 : 3;
  for (let d = 0; d < DECOYS[i]; d++) {
    const off = (Math.PI / 3 + M.rng() * Math.PI / 3) * (d % 2 ? -1 : 1);
    M.spawn({ type: 'decoy', count: 1, pos: fromVillage(b + off, 680, 115), target: 'village', tag: `d${i}`, delay: delay + d, fixed: true });
  }
  M.spawn({ type: 'bomber', count: 1, pos: fromVillage(b, 720, 115), target: 'village', tag: `b${i}`, delay: delay + 4, fixed: true });
  M.say(i ? 'Next raid inbound. More than one contact.' : 'Two bomber contacts. One is a fake.', 'warn');
}

// ===================================================================== c11 Roadblock
const BRIDGE_PAST = 8;   // m beyond the bridge deck along the road: past it, the card is lost
const c11 = {
  ...BASE, id: 'c11', index: 11, name: 'Roadblock', tagline: 'Two runners, one bridge',
  rule: 'A runner across the bridge ends the card',
  conditions: 'day', pads: ['pad-d'], sites: ['bridge'], limit: 160, par: { time: 100 },
  briefing: ['Two runners will race the valley road east, round Brindle Hollow, for the bridge, one after the other, low and fast. A runner that crosses the bridge ends the card.',
    'They are quicker than you on the straights. Meet them head-on, or catch them where they brake: the bends and the bridge itself.'],
  rules: { win: 'stop both runners short of the bridge', lose: ['a runner crosses the bridge', 'the airframe is lost'], length: 'about 2 minutes' },
  objectives: [{ id: 'stop', text: 'Stop 2 runners before the bridge', kind: 'primary', total: 2 }, { id: 'early', text: 'Stop both 300 m short', kind: 'bonus' }],
  rateTime: M => ({ label: 'Margin', frac: clamp01((M.vars.margin ?? 0) / 700), tip: 'Meet them further up the road: fly toward them, not after them.' }),
  stat: (M, ok) => (ok ? `both stopped, ${Math.round(M.vars.margin ?? 0)} m short` : `${M.vars.k || 0} of 2 stopped`),
  tips: { rule: 'Do not chase a runner down the road: get ahead of it and meet it head-on.', airframes: 'They run at 6 to 10 m: hit them level and pull up at once.', escaped: 'Do not chase a runner down the road: get ahead of it and meet it head-on.' },
  prelaunch(M) { M.say('Needle, Roadblock. Two runners for the bridge. Nothing crosses.'); },
  update(M) {
    const V = M.vars;
    if (!V.path || !V.runners) return;
    for (const r of V.runners) {
      if (!r?.alive || V.broken) continue;
      r.__s = V.path.project(r.pos, Math.max(0, (r.__s || 0) - 40));
      if (r.__s > V.sB + BRIDGE_PAST) breakRule(M, 'A runner is across the bridge.');
    }
  },
  on: {
    'enemy:killed'(M, p) {
      const V = M.vars;
      if (!/^r\d$/.test(p.enemy?.tag || '')) return;
      if (notKill(p)) { if (p.cause !== 'despawn') breakRule(M, 'A runner reached the bridge.'); return; }
      const s = V.path ? V.path.project(p.enemy.pos) : 0, m = Math.max(0, (V.sB ?? 0) - s);
      V.margin = V.margin == null ? m : Math.min(V.margin, m);
      M.progress('stop', V.k = (V.k || 0) + 1, 2);
      if (m < 300 && M.isOpen('early')) M.failObjective('early');
      M.unmark(p.enemy.tag);
      if (V.k < 2) M.say(`Stopped, ${Math.round(m)} m short. Second runner next.`, 'good');
    },
    'enemy:escaped'(M, p) { if (/^r\d$/.test(p.enemy?.tag || '')) breakRule(M, 'A runner got through.'); },
  },
  phases: [
    { id: 'first', name: 'First runner', enter(M) { c11setup(M); c11runner(M, 0, 6); M.say('First runner on the road. Get out ahead of it.', 'warn'); },
      done: M => (M.vars.k || 0) >= 1 },
    { id: 'second', name: 'Second runner', enter(M) { c11runner(M, 1, 8); },
      done: M => (M.vars.k || 0) >= 2 },
  ],
  finalize(M, ok) { if (ok && M.isOpen('early')) M.done('early'); },
  medalPoints: [4300, 5200],
};
function c11setup(M) {
  const V = M.vars, road = M.route('convoy') || [];
  const bridge = M.landmark('bridge');
  const full = M.path(road);
  const sB = full.project(bridge);
  // the road from its west end to 150 m past the bridge, 9 m up
  const pts = [], tmp = new THREE.Vector3();
  for (let s = 0; s < Math.min(full.length, sB + 150); s += 25) {
    full.sample(s, tmp);
    // the road runs through Brindle Hollow, and a runner at 9 m would clip the roofs: skirt the houses
    const dx = tmp.x - VILLAGE.x, dz = tmp.z - VILLAGE.z, d = Math.hypot(dx, dz), keep = VILLAGE.radius + 40;
    if (d < keep && d > 1) { tmp.x = VILLAGE.x + dx / d * keep; tmp.z = VILLAGE.z + dz / d * keep; }
    pts.push(above(tmp.x, tmp.z, 9));
  }
  const route = pts.length >= 2 ? (M.safeRoute?.(pts, { name: 'roadblock', radius: 2, alt: 'given', maxShift: 20 }) || pts) : road;
  V.route = route; V.path = M.path(route); V.sB = V.path.project(bridge); V.runners = [];
  M.marker('bridge', 'waypoint', above(bridge.x, bridge.z, 14), 'BRIDGE', { radius: 30 });
}
function c11runner(M, i, delay) {
  M.spawn({ type: 'runner', count: 1, route: M.vars.route, target: 'bridge', tag: `r${i}`, delay, fixed: true,
    onSpawn(M2, e) { M2.vars.runners[i] = e; M2.marker(`r${i}`, 'objective', e.pos, 'RUNNER', { follow: e }); if (i) M2.say('Second runner on the road!', 'warn'); } });
}

registerMissions(CHALLENGES, [c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11]);

