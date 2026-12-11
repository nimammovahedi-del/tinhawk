// The campaign: eight scripted missions plus the endless Long Watch. Data plus small script hooks run by
// the mission director (director.js); the script API (`M`) is documented there. Every mission starts on
// the ground at its launch pad: the director prepends a prelaunch phase that ends at takeoff + `grace`.
//
// Mission fields: id, index, name, tagline, briefing[], conditions, pads (launch pad first), sites (can
// lose the mission; siteFail overrides limits), watch (extra site bars for the HUD), airframes,
// batteryScale, repeaters, par { time, score }, medals { bronze, silver, gold }, objectives[], grace,
// skill (enemy skill base), adaptive { min, max } (count scale bounds), reinforce, events[], phases[],
// prelaunch(M), setup(M), update(M, dt), finalize(M, success), on { eventName(M, payload) }, outro.
// Phases: { id, name, enter(M), update(M, dt), done(M) | until: trigger, exit(M), on {}, spawns[], comms[] }.
import * as THREE from 'three';
import { heightAt } from '../world/terrain.js';
import { ENEMY_TYPES } from '../enemies/types.js';

export const CONTROL = 'HEARTH';      // the calm ground controller
export const PILOT = 'NEEDLE';        // the player's callsign

const DIRS = { N: 'the north', NE: 'the north-east', E: 'the east', SE: 'the south-east', S: 'the south', SW: 'the south-west', W: 'the west', NW: 'the north-west' };
const dirName = d => DIRS[d] || 'the hills';
const v = (x, y, z) => new THREE.Vector3(x, y, z);
const above = (x, z, h) => v(x, heightAt(x, z) + h, z);
/** Targets of a site still standing, picked by the director's rng. */
const aliveOf = (M, site) => M.targets(site).filter(t => t.alive);
const pickAlive = site => M => { const l = aliveOf(M, site); return l.length ? M.pick(l) : null; };
/** How many of a tag are out of the fight (killed, crashed, impacted, escaped or despawned). */
const removed = (M, tag) => M.spawned(tag) - M.alive(tag);
const lightningNear = (M, r = 260) => { const p = M.player.pos; const a = M.rng() * Math.PI * 2, d = 60 + M.rng() * r; return above(p.x + Math.cos(a) * d, p.z + Math.sin(a) * d, 0); };
function strike(M, r) {
  const at = lightningNear(M, r);
  M.lightning(at);
  // a bolt close to a drone fries it
  const list = M.game.enemies?.list || [];
  for (const e of list) if (e.alive && !e.isBoss && Math.hypot(e.pos.x - at.x, e.pos.z - at.z) < 70) { M.game.enemies.kill?.(e, 'crash'); M.say('Bolt took one of theirs. Lucky.', 'good'); break; }
}
function powercut(M, seconds = 45) {
  if (M.vars.powercut) return;
  M.vars.powercut = true;
  M.setActive('powercut', seconds);
  M.event('powercut', { seconds });
  M.say('Substation hit, the grid is down. Pads on backup power.', 'warn');
}

// ===================================================================== 1. First Light
const M1_GATES = [[-75, -95, 16], [-240, -150, 22], [-430, -15, 18], [-345, 230, 20], [-135, 205, 15]];
const m1 = {
  id: 'm1', index: 1, name: 'First Light', tagline: 'Pre-flight, a gate run, first contact',
  conditions: 'dawn', pads: ['pad-a'], sites: ['village'], siteFail: { village: 0.2 }, airframes: 6, grace: 2,
  skill: 0.1, adaptive: { min: 0.9, max: 1.0 },
  par: { time: 240, score: 4200 }, medals: { bronze: 2500, silver: 4200, gold: 5800 },
  briefing: [
    'Dawn over Brindle Hollow. Your interceptor sits cold on PAD A at the edge of the village.',
    'Arm the motors, bring the throttle up and lift off. Fly the five practice gates over the fields to get a feel for the airframe, then meet the scout flight that has been probing the valley at first light.',
    'Rams win fights: speed is your weapon, a slow bump only hurts you. When the sky is clear, bring the drone home and land it on PAD A.',
  ],
  objectives: [
    { id: 'gates', text: 'Lift off and fly the gate course', kind: 'primary', total: 5 },
    { id: 'scouts', text: 'Ram the scout flight', kind: 'primary', total: 4 },
    { id: 'land', text: 'Land back on PAD A', kind: 'primary' },
    { id: 'bridge', text: 'Fly under Brindle Bridge', kind: 'bonus' },
    { id: 'untouched', text: 'Keep every house standing', kind: 'bonus' },
  ],
  outro: 'Wheels down, Needle. Nice first shift.',
  prelaunch(M) {
    M.say('Needle, Hearth. Morning. You are on PAD A, motors cold.');
    M.say('Arm when ready, then throttle up and lift off.');
  },
  setup(M) { M.axis('scouts', ['N', 'NW', 'W', 'SW', 'NE']); },
  on: {
    'player:armed': M => { if (!M.vars.armed) { M.vars.armed = true; M.say('Motors spinning. Throttle up, smooth.', 'good'); } },
    takeoff: M => M.say('Clean lift. Gates are up over the fields, follow the rings.', 'good'),
    underbridge: M => { if (M.isOpen('bridge')) { M.done('bridge'); M.say('Under the bridge! Show-off. I like it.', 'good'); } },
    'player:destroyed': M => M.say('Lost that one. Spare airframe on the pad, go again.', 'warn'),
  },
  phases: [
    { id: 'course', name: 'Gate course',
      enter(M) {
        M1_GATES.forEach(([x, z, h], i) => M.gate(`gate${i + 1}`, above(x, z, h), { radius: 13, label: `GATE ${i + 1}`, index: i }));
        M.say('Five gates, any order. Fly through the middle.');
      },
      on: {
        gate(M) {
          const n = (M.vars.gates = (M.vars.gates || 0) + 1);
          M.progress('gates', n, 5);
          if (n === 1) M.say('That is one. The bridge is just east of it, the gap under the deck is real.');
          else if (n === 4) M.say('One more.');
        },
      },
      update(M) { if (M.phaseTime > 150 && !M.vars.hint) { M.vars.hint = true; M.say('Gate markers are on your screen, Needle. Take your time.'); } },
      done: M => M.isDone('gates'),
    },
    { id: 'contact', name: 'First contact',
      enter(M) {
        const d = M.plan.axes.scouts;
        M.say(`Contact. Two scouts low from ${dirName(d)}, heading for the village.`, 'warn');
        M.say('Point the nose at them and keep your speed up. Ram, do not nudge.');
        M.spawn({ type: 'scout', count: 2, sector: 'scouts', target: 'village', tag: 'scout', delay: 3, interval: 2, alt: [40, 70], fixed: true, mark: 'SCOUT' });
        M.spawn({ type: 'scout', count: 2, sector: 'scouts', target: 'village', tag: 'scout', delay: 32, interval: 3, alt: [40, 70], fixed: true });
      },
      on: {
        'enemy:killed'(M, p) {
          if (p.enemy?.tag !== 'scout' || p.cause === 'impact') return;
          const n = M.killed('scout');
          M.progress('scouts', n, 4);
          if (n === 1) M.say('Splash one. That is the job.', 'good');
          if (n === 2) M.say('Two more on the way, same direction.');
        },
      },
      update(M) {
        // gentle: scouts that got through are replaced so the objective can always be finished
        if (M.cleared('scout') && M.killed('scout') < 4) {
          M.spawn({ type: 'scout', count: 4 - M.killed('scout'), sector: 'scouts', target: 'village', tag: 'scout', delay: 4, interval: 3, alt: [40, 70], fixed: true });
          M.say('Another pair coming in. Same drill.');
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
  finalize(M, ok) { if (ok && M.site('village') && M.site('village').alive === M.site('village').total) M.done('untouched'); },
};

// ===================================================================== 2. Crosswind
const m2 = {
  id: 'm2', index: 2, name: 'Crosswind', tagline: 'Hold the western farms in a gale',
  conditions: 'windy', pads: ['pad-d', 'pad-a'], sites: ['village'], siteFail: { village: 0.5 }, airframes: 5, grace: 6, skill: 0.3,
  par: { time: 300, score: 7500 }, medals: { bronze: 4000, silver: 7500, gold: 10000 },
  briefing: [
    'A gale is coming over the western ridge and the raiders are riding it. You launch from FARM STRIP, out in the west fields.',
    'Three raids will come across the farms toward Brindle Hollow. Hearth will call the axis of each raid as it forms; they change from run to run. Gust fronts roll through without warning: they will shove you off your line and toss the light drones about.',
    'A spotter drone may circle the ridge calling the raids in. While it is up, the raids come thicker. Hunting it is optional and far from home.',
  ],
  objectives: [
    { id: 'raids', text: 'Break the raids', kind: 'primary', total: 3 },
    { id: 'hold', text: 'Keep Brindle Hollow above half', kind: 'primary' },
    { id: 'spotter', text: 'Down the spotter on the ridge', kind: 'bonus' },
    { id: 'gust', text: 'Ram 3 drones inside a gust front', kind: 'bonus', total: 3 },
  ],
  outro: 'Raids broken. The farms will see morning.',
  setup(M) {
    M.axis('main', ['W', 'NW', 'SW']);
    M.axis('flank', ['N', 'S', 'NE']);
    M.vars.spotterAt = M.choose('spotterAt', [[-1050, -380], [-1080, 260], [-980, -620]]);
  },
  prelaunch(M) { M.say('Needle, Hearth. Wind is thirty knots from the west and building. Lift when ready.'); },
  events: [
    { id: 'gustfront', at: [35, 65], repeat: [50, 75], max: 4,
      run(M) { M.gust(14, 1.75); M.say('Gust front coming through. Hold your line.', 'warn'); } },
  ],
  on: {
    'enemy:killed'(M, p) {
      if (!p.byPlayer) return;
      if (M.game.mission.active.gustfront > 0 && M.isOpen('gust')) M.progress('gust', (M.vars.gk = (M.vars.gk || 0) + 1), 3);
      if (p.enemy?.tag === 'spotter') { M.done('spotter'); M.say('Spotter down. They are flying blind now.', 'good'); }
    },
    'site:critical': M => M.say('Brindle Hollow is hurting. Get between them and the houses.', 'bad'),
  },
  phases: [
    { id: 'raid1', name: 'Raid one',
      enter(M) {
        M.say(`First raid forming over ${dirName(M.plan.axes.main)}. Scouts, dive drones behind them.`, 'warn');
        M.spawn({ type: 'scout', count: 4, sector: 'main', target: 'village', tag: 'r1', interval: 1.5 });
        M.spawn({ type: 'kamikaze', count: 2, sector: 'main', target: 'village', tag: 'r1', delay: 12, interval: 3 });
        const [x, z] = M.vars.spotterAt;
        M.spawn({ type: 'jammer', count: 1, pos: above(x, z, 120), tag: 'spotter', delay: 20, skill: 0.2 });
      },
      update(M) { if (!M.vars.spotterCall && M.spawned('spotter')) { M.vars.spotterCall = true; M.say('Something is circling the west ridge and talking to them. Spotter.'); const e = M.tagged('spotter')[0]; if (e) M.marker('spotter', 'threat', e.pos, 'SPOTTER', { follow: e }); } },
      done: M => M.cleared('r1'),
      exit(M) { M.progress('raids', 1, 3); M.say('Raid one broken.', 'good'); },
    },
    { id: 'lull1', name: 'Regroup', until: { time: 9 }, enter(M) { M.say(`Next one is forming. Watch ${dirName(M.plan.axes.flank)} this time.`); } },
    { id: 'raid2', name: 'Raid two',
      enter(M) {
        const spot = M.alive('spotter') > 0;
        M.say(spot ? 'Raid two, two axes. The spotter is lining them up tighter.' : 'Raid two, two axes.', 'warn');
        M.spawn({ type: 'scout', count: 3, sector: 'flank', target: 'village', tag: 'r2', interval: 1.5 });
        M.spawn({ type: 'kamikaze', count: 3, sector: 'main', target: 'village', tag: 'r2', delay: 6, interval: 4 });
        M.spawn({ type: 'splitter', count: 1, sector: 'main', target: 'village', tag: 'r2', delay: 16 });
        if (spot) M.spawn({ type: 'kamikaze', count: 2, sector: 'flank', target: 'village', tag: 'r2', delay: 22, interval: 2 });
      },
      done: M => M.cleared('r2'),
      exit(M) { M.progress('raids', 2, 3); M.say('Raid two is done. One more, the big one.', 'good'); },
    },
    { id: 'lull2', name: 'Regroup', until: { time: 8 } },
    { id: 'raid3', name: 'Raid three', intensity: 0.1,
      enter(M) {
        const spot = M.alive('spotter') > 0;
        M.say('Here it comes. Everything on both axes, and a heavy lifter.', 'warn');
        M.spawn({ type: 'scout', count: 4, sector: 'main', target: 'village', tag: 'r3', interval: 1 });
        M.spawn({ type: 'kamikaze', count: 4, sector: 'flank', target: 'village', tag: 'r3', delay: 5, interval: 3 });
        M.spawn({ type: 'bomber', count: 1, sector: 'main', target: 'village', tag: 'r3', delay: 10 });
        M.spawn({ type: 'swarmlet', count: 6, sector: 'flank', target: 'village', tag: 'r3', delay: 20, spread: 30 });
        if (spot) M.spawn({ type: 'kamikaze', count: 2, sector: 'main', target: 'village', tag: 'r3', delay: 28, interval: 2 });
      },
      done: M => M.cleared('r3'),
      exit(M) { M.progress('raids', 3, 3); },
    },
  ],
  finalize(M, ok) { if (ok && M.integrity('village') >= 0.5) M.done('hold'); },
};

// ===================================================================== 3. Iron Road
const m3 = {
  id: 'm3', index: 3, name: 'Iron Road', tagline: 'Escort the convoy over Brindle Bridge',
  conditions: 'day', pads: ['pad-d', 'pad-a'], sites: ['bridge'], watch: ['convoy'], airframes: 5, grace: 5, skill: 0.4,
  par: { time: 330, score: 7000 }, medals: { bronze: 4000, silver: 7000, gold: 9500 },
  briefing: [
    'Three supply trucks are bringing transformer parts to Kessler Station. Their road runs in from the west, past FARM STRIP, over Brindle Bridge and in at the plant gate.',
    'The trucks stop dead when hostiles get close and only roll again when the road is clear, so clearing the air is how you move them. Lose two trucks and the delivery is off. Bombers will go for the bridge: if a second span drops, the road is cut.',
    'Expect a pair of hunters. They are not after the trucks, they are after you. Out-turn them, or lead them into the ground.',
  ],
  objectives: [
    { id: 'escort', text: 'Bring the convoy to the plant gate', kind: 'primary' },
    { id: 'bridgeok', text: 'Keep Brindle Bridge standing', kind: 'primary' },
    { id: 'alltrucks', text: 'All three trucks arrive', kind: 'bonus' },
    { id: 'hunters', text: 'Down the hunter pair', kind: 'bonus', total: 2 },
  ],
  outro: 'Convoy is inside the gate. Kessler says thank you.',
  setup(M) {
    M.axis('north', ['N', 'NW', 'NE']);
    M.axis('bridge', ['N', 'NE', 'E', 'S']);
    const route = M.route('convoy');
    const path = M.path(route);
    M.vars.path = path;
    M.vars.bridgeS = path.project(M.landmark('bridge'));
    M.vars.trucks = [];
    for (let i = 0; i < 3; i++) {
      const s = 50 - i * 24;
      const pos = path.sample(Math.max(0, s), new THREE.Vector3());
      const t = M.actor('truck', { pos, yaw: path.heading(s), hp: 150, name: `Truck ${i + 1}`, site: 'convoy', radius: 4.5, height: 4, defended: true, weight: 2.2 });
      M.follow(t, path, { start: Math.max(0, s), speed: 0, id: `truck${i}` });
      M.vars.trucks.push(t);
    }
    M.vars.movers = [];
    M.marker('convoy', 'friendly', M.vars.trucks[0].pos, 'CONVOY', { follow: M.vars.trucks[0], offsetY: 6, keep: true });
  },
  prelaunch(M) { M.say('Needle, Hearth. Convoy is idling on the west road waiting on you. Lift and they roll.'); },
  events: [
    { id: 'hunters', at: [40, 80],
      run(M) { M.spawn({ type: 'hunter', count: 2, sector: M.pick(['E', 'S', 'N']), tag: 'hunter', interval: 4, alt: [60, 100], skill: 0.45, fixed: true }); M.event('reinforcements', { type: 'hunter', count: 2 }); M.say('Two hunters inbound. They want you, not the trucks. Turn tight, use the ground.', 'warn'); } },
  ],
  reinforce: { group: { type: 'kamikaze', count: 2, sector: 'north', target: pickAlive('convoy'), tag: 'extra' }, text: 'More dive drones for the trucks.', minAdapt: 0.4, cooldown: 70, max: 2 },
  on: {
    'enemy:killed'(M, p) { if (p.enemy?.tag === 'hunter' && p.cause !== 'impact') M.progress('hunters', M.killed('hunter'), 2); },
    'target:destroyed'(M, p) {
      if (p.target?.site === 'convoy') {
        M.failObjective('alltrucks');
        const left = M.vars.trucks.filter(t => t.alive).length;
        if (left < 2) M.fail('convoy', 'Convoy is gone. Delivery is off.');
        else M.say(`Lost ${p.target.name}. ${left} still rolling.`, 'bad');
      }
      if (p.target?.site === 'bridge') M.say(`${p.target.name} is down! One more and the road is cut.`, 'bad');
    },
  },
  update(M, dt) {
    // the convoy halts while hostiles are near any truck, rolls again after the road has been clear a moment
    const en = M.game.enemies?.list || [];
    let threat = false;
    for (const t of M.vars.trucks) {
      if (!t.alive) continue;
      for (const e of en) if (e.alive && !e.def?.attached && Math.abs(e.pos.x - t.pos.x) < 170 && Math.abs(e.pos.z - t.pos.z) < 170 && e.pos.distanceTo(t.pos) < 170) { threat = true; break; }
      if (threat) break;
    }
    const V = M.vars;
    if (!V.rolling) return;
    if (threat) { V.clearFor = 0; if (!V.halted) { V.halted = true; M.say('Convoy holding, hostiles near the trucks.', 'warn'); } }
    else if (V.halted) { V.clearFor = (V.clearFor || 0) + dt; if (V.clearFor > 3) { V.halted = false; M.say('Road is clear, convoy moving.'); } }
    for (const m of M.game.mission.__movers || []) m.stopped = V.halted;
    setConvoy(M, V.halted ? 0 : 9);
    const lead = Math.max(...V.trucks.filter(t => t.alive).map(t => t.progress || 0), 0);
    M.progress('escort', lead);
  },
  phases: [
    { id: 'roll', name: 'West road',
      enter(M) {
        M.vars.rolling = true; setConvoy(M, 9);
        M.say('Convoy rolling. Three trucks, west road, over the bridge, in at Kessler. Keep them breathing.');
        M.spawn({ type: 'scout', count: 3, sector: 'north', target: pickAlive('convoy'), tag: 'w1', delay: 14, interval: 2 });
        M.spawn({ type: 'kamikaze', count: 2, sector: 'north', target: pickAlive('convoy'), tag: 'w1', delay: 40, interval: 3 });
      },
      done: M => convoyAt(M) >= M.vars.bridgeS - 260,
    },
    { id: 'bridge', name: 'Brindle Bridge', intensity: 0.1,
      enter(M) {
        M.say(`Bombers turning for the bridge from ${dirName(M.plan.axes.bridge)}. If a second span drops, the road is cut.`, 'warn');
        M.spawn({ type: 'bomber', count: 2, sector: 'bridge', target: 'bridge', tag: 'w2', interval: 6, fixed: true });
        M.spawn({ type: 'kamikaze', count: 2, sector: 'bridge', target: 'bridge', tag: 'w2', delay: 15, interval: 3 });
        M.spawn({ type: 'scout', count: 2, sector: 'north', target: pickAlive('convoy'), tag: 'w2', delay: 8, interval: 2 });
      },
      done: M => convoyTail(M) >= M.vars.bridgeS + 80,
    },
    { id: 'run', name: 'Last mile',
      enter(M) {
        M.say('All across the river. Last stretch to the gate.', 'good');
        M.spawn({ type: 'swarmlet', count: 6, sector: 'E', target: pickAlive('convoy'), tag: 'w3', delay: 4, spread: 30 });
        M.spawn({ type: 'scout', count: 2, sector: 'SE', target: pickAlive('convoy'), tag: 'w3', delay: 10, interval: 2 });
      },
      done: M => M.vars.trucks.every(t => !t.alive || t.progress >= 0.999),
    },
  ],
  finalize(M, ok) {
    if (!ok) return;
    if (M.vars.trucks.every(t => t.alive)) M.done('alltrucks');
    if (M.integrity('bridge') >= 0.4) M.done('bridgeok');
  },
};
function setConvoy(M, speed) { for (const m of M.vars.movers.length ? M.vars.movers : (M.vars.movers = findMovers(M))) { m.speed = speed; m.stopped = speed === 0; } }
function findMovers(M) { return (M.vars.trucks || []).map(t => M.game.mission.__moverOf?.(t)).filter(Boolean); }
const convoyAt = M => Math.max(0, ...M.vars.trucks.filter(t => t.alive).map(t => (t.progress || 0) * M.vars.path.length));
const convoyTail = M => Math.min(...M.vars.trucks.filter(t => t.alive).map(t => (t.progress || 0) * M.vars.path.length));

// ===================================================================== 4. Static
const JAM_SPOTS = [[-620, 520], [520, 260], [-480, -360], [380, 900], [-900, 120], [760, -60], [-120, 980], [140, -620]];
const m4 = {
  id: 'm4', index: 4, name: 'Static', tagline: 'Hunt the jammers in the rain',
  conditions: 'rain', pads: ['pad-c', 'pad-a'], sites: ['relay'], airframes: 5, grace: 6, skill: 0.4,
  par: { time: 300, score: 6500 }, medals: { bronze: 3500, silver: 6500, gold: 9000 },
  briefing: [
    'Rain over the valley and the control link is full of noise. Jammer drones are loitering out at stand-off range, eating your link. The closer you get to one, the worse it gets.',
    'Hearth will take direction-finding fixes on each emitter. The first fix is rough; every few seconds the circle on your screen tightens. Run them down. They move when you close in.',
    'Meanwhile swarms are pressing Relay Hill. If the mast goes, your range goes with it.',
  ],
  objectives: [
    { id: 'jammers', text: 'Silence the jammers', kind: 'primary', total: 4 },
    { id: 'relay', text: 'Keep the relay mast up', kind: 'primary' },
    { id: 'link', text: 'Never lose the link', kind: 'bonus' },
    { id: 'swarm', text: 'Down 14 swarmlets', kind: 'bonus', total: 14 },
  ],
  outro: 'Link is clean. Hearth reads you five by five.',
  setup(M) { M.vars.spots = M.shuffle(JAM_SPOTS).slice(0, 5); M.plan.spots = M.vars.spots; M.axis('swarm', ['N', 'E', 'S', 'W', 'SE', 'SW']); M.axis('swarm2', ['NE', 'NW', 'SE', 'SW']); },
  prelaunch(M) { M.say('Needle, Hearth. You will hear the noise on the link as soon as you lift. Go find it.'); },
  reinforce: { group: { type: 'swarmlet', count: 6, sector: 'swarm2', target: 'relay', tag: 'sw', spread: 30 }, text: 'More swarm on the hill.', minAdapt: 0.35, cooldown: 60, max: 2 },
  events: [
    { id: 'jamming', at: [70, 110], phases: ['sweep', 'surge'],
      run(M) {
        const [x, z] = M.vars.spots[4];
        M.spawn({ type: 'jammer', count: 1, pos: above(x, z, 80), tag: 'jammer', skill: 0.5, onSpawn: dfMark });
        M.event('jamming', { extra: true });
        M.vars.extraJam = true;
        M.say('Another emitter just lit up. That makes one more on the list.', 'warn');
      } },
  ],
  on: {
    'enemy:killed'(M, p) {
      const t = p.enemy?.tag;
      if (t === 'jammer') jamProgress(M);
      if (t === 'sw' && p.cause !== 'impact') M.progress('swarm', M.killed('sw'), 14);
      if (p.enemy?.type === 'swarmlet' && t !== 'sw' && p.byPlayer) M.progress('swarm', (M.vars.swk = (M.vars.swk || 0) + 1) + M.killed('sw'), 14);
    },
    'signal:lost': M => { if (M.isOpen('link')) { M.failObjective('link'); M.say('Lost you for a second there. Shake it off.', 'warn'); } },
    'target:destroyed': (M, p) => { if (p.target?.id === 'relay-mast') M.fail('relay', 'The relay mast is down. We are deaf and blind.'); },
  },
  update(M, dt) {
    // direction-finding: every few seconds each emitter's circle tightens around its true position
    M.vars.df = (M.vars.df || 0) - dt;
    if (M.vars.df > 0) return;
    M.vars.df = 3;
    for (const e of M.tagged('jammer')) {
      e.__fix = (e.__fix || 0) + 1;
      const err = Math.max(30, 240 - 40 * e.__fix);
      const m = M.game.mission.markers.find(k => k.id === `jam${e.id}`);
      if (!m) continue;
      const a = M.rng() * Math.PI * 2, d = err * 0.6 * M.rng();
      m.pos.set(e.pos.x + Math.cos(a) * d, e.pos.y, e.pos.z + Math.sin(a) * d);
      m.radius = err;
      m.label = err <= 30 ? 'EMITTER' : `EMITTER ±${Math.round(err)}m`;
    }
  },
  phases: [
    { id: 'sweep', name: 'Sweep',
      enter(M) {
        M.say('Two emitters out there. I will feed you bearings as the fixes come in.', 'warn');
        for (let i = 0; i < 2; i++) { const [x, z] = M.vars.spots[i]; M.spawn({ type: 'jammer', count: 1, pos: above(x, z, 75), tag: 'jammer', delay: i * 3, skill: 0.4, onSpawn: dfMark }); }
        M.spawn({ type: 'swarmlet', count: 6, sector: 'swarm', target: 'relay', tag: 'sw', delay: 20, spread: 30 });
        M.spawn({ type: 'swarmlet', count: 6, sector: 'swarm2', target: 'relay', tag: 'sw', delay: 65, spread: 30 });
      },
      done: M => removed(M, 'jammer') >= 2,
    },
    { id: 'surge', name: 'Surge', intensity: 0.1,
      enter(M) {
        M.say('Two more emitters up, and the swarm is thickening on the hill.', 'warn');
        for (let i = 2; i < 4; i++) { const [x, z] = M.vars.spots[i]; M.spawn({ type: 'jammer', count: 1, pos: above(x, z, 85), tag: 'jammer', delay: (i - 2) * 6, skill: 0.55, onSpawn: dfMark }); }
        M.spawn({ type: 'splitter', count: 2, sector: 'swarm', target: 'relay', tag: 'sp', delay: 10, interval: 5 });
        M.spawn({ type: 'swarmlet', count: 8, sector: 'swarm2', target: 'relay', tag: 'sw', delay: 30, spread: 35 });
        M.spawn({ type: 'scout', count: 3, sector: 'swarm', target: 'relay', tag: 'sc', delay: 45, interval: 2 });
      },
      done: M => removed(M, 'jammer') >= 4 + (M.vars.extraJam ? 1 : 0) && M.pending('jammer') === 0,
    },
    { id: 'mop', name: 'Mop up', until: { any: [{ cleared: true }, { time: 40 }] }, enter(M) { M.say('Emitters are quiet. Clean up whatever is left on the hill.', 'good'); } },
  ],
  finalize(M, ok) { if (ok && M.isOpen('link')) M.done('link'); if (ok) M.done('relay'); },
};
function dfMark(M, e) { M.marker(`jam${e.id}`, 'threat', e.pos, 'EMITTER ±240m', { radius: 240 }); }
function jamProgress(M) {
  const total = 4 + (M.vars.extraJam ? 1 : 0);
  M.progress('jammers', Math.min(4, removed(M, 'jammer')), 4);
  for (const e of M.tagged('jammer')) void e;
  M.game.mission.markers.slice().forEach(m => { if (m.id.startsWith('jam') && !M.tagged('jammer').some(e => `jam${e.id}` === m.id)) M.unmark(m.id); });
  const n = removed(M, 'jammer');
  M.say(n >= total ? 'That is the last emitter.' : `Emitter down. ${total - n} to go.`, 'good');
}

// ===================================================================== 5. Night Shift
const m5 = {
  id: 'm5', index: 5, name: 'Night Shift', tagline: 'Defend the power station until dawn',
  conditions: 'night', pads: ['pad-b', 'pad-a'], sites: ['plant'], siteFail: { plant: 0.45 }, airframes: 4, grace: 8, skill: 0.45,
  batteryScale: 0.55,
  par: { time: 330, score: 8500 }, medals: { bronze: 5000, silver: 8500, gold: 11500 },
  briefing: [
    'Night over Kessler Station. Bomber runs are expected until first light: you hold the plant until dawn, about four and a half minutes.',
    'Your packs are cold-soaked and the battery will not last the shift. PAD B is lit: set down gently and the drone recharges while you sit. Every second on the pad is a second the plant is alone.',
    'If the substation is hit the grid drops: the plant goes dark and you fly by nav lights alone until the backup kicks in.',
  ],
  objectives: [
    { id: 'dawn', text: 'Hold Kessler Station until first light', kind: 'primary' },
    { id: 'bombers', text: 'Down every bomber', kind: 'primary', total: 5 },
    { id: 'substation', text: 'Keep the substation alive', kind: 'bonus' },
    { id: 'pitstop', text: 'Land on a pad to recharge mid-shift', kind: 'bonus' },
  ],
  outro: 'Sun is up. Kessler is still humming. Go get some sleep.',
  setup(M) { M.axis('a', ['N', 'NE', 'E']); M.axis('b', ['S', 'SE', 'W', 'NW']); M.axis('c', ['E', 'SE', 'N']); },
  prelaunch(M) { M.say('Needle, Hearth. Long night ahead. Watch your battery, PAD B is lit for you.'); },
  events: [
    { id: 'reinforcements', at: [120, 170], phases: ['shift'],
      run(M) { M.spawn({ type: 'hunter', count: 1, sector: 'b', tag: 'hunter', skill: 0.5, alt: [60, 90] }); M.event('reinforcements', { type: 'hunter' }); M.say('Hunter in the dark, it is looking for you. Listen for the lock tone.', 'warn'); } },
  ],
  reinforce: { group: { type: 'kamikaze', count: 2, sector: 'c', target: 'plant', tag: 'extra' }, text: 'They are throwing more dive drones at the towers.', minAdapt: 0.4, cooldown: 60, max: 2, phases: ['shift'] },
  on: {
    'enemy:killed'(M, p) { if (p.enemy?.tag === 'bomber' && p.cause !== 'impact') M.progress('bombers', M.killed('bomber'), 5); },
    'target:damaged'(M, p) { if (p.target?.id === 'plant-substation') powercut(M, 45); },
    'target:destroyed'(M, p) { if (p.target?.id === 'plant-substation') M.failObjective('substation'); },
    'battery:low': M => { if (!M.vars.batWarn) { M.vars.batWarn = true; M.say('Battery is sagging. Set down on a pad and top up.', 'warn'); } },
    'player:landed': M => { if (M.flightTime > 20 && M.isOpen('pitstop')) { M.done('pitstop'); M.say('Good pit stop. Charging.', 'good'); } },
    'player:recharge': M => { if (M.flightTime > 20 && M.isOpen('pitstop')) M.done('pitstop'); },
    expire: (M, k) => { if (k === 'powercut') { M.event('powerrestored', {}); M.say('Backup generator is up. Lights back on.', 'good'); } },
  },
  phases: [
    { id: 'shift', name: 'Night shift',
      enter(M) {
        M.timer('DAWN', 270, { warn: 30, onExpire: M => { M.vars.dawn = true; } });
        M.say(`First contacts from ${dirName(M.plan.axes.a)}. Bomber escort.`, 'warn');
      },
      spawns: [
        { type: 'scout', count: 3, sector: 'a', target: 'plant', tag: 's', at: 4, interval: 1.5 },
        { type: 'bomber', count: 1, sector: 'a', target: 'plant', tag: 'bomber', at: 22 },
        { type: 'scout', count: 2, sector: 'a', target: 'plant', tag: 's', at: 24, interval: 1.5 },
        { type: 'kamikaze', count: 3, sector: 'b', target: 'plant', tag: 'k', at: 60, interval: 4 },
        { type: 'bomber', count: 1, sector: 'b', target: 'plant', tag: 'bomber', at: 88 },
        { type: 'splitter', count: 2, sector: 'a', target: 'plant', tag: 'sp', at: 112, interval: 6 },
        { type: 'bomber', count: 2, sector: 'c', target: 'plant', tag: 'bomber', at: 142, interval: 9, fixed: true },
        { type: 'kamikaze', count: 4, sector: 'b', target: 'plant', tag: 'k', at: 175, interval: 3 },
        { type: 'swarmlet', count: 6, sector: 'c', target: 'plant', tag: 'sw', at: 185, spread: 30 },
        { type: 'bomber', count: 1, sector: 'a', target: 'plant', tag: 'bomber', at: 212 },
        { type: 'scout', count: 4, sector: 'b', target: 'plant', tag: 's', at: 238, interval: 1 },
        { type: 'kamikaze', count: 2, sector: 'c', target: 'plant', tag: 'k', at: 245, interval: 3 },
      ],
      comms: [
        { at: 85, text: 'Bomber coming around from the other side.' },
        { at: 140, text: 'Two bombers stacked up. Halfway to dawn.', kind: 'warn' },
        { at: 210, text: 'Last bomber of the night, by the look of it.' },
      ],
      done: M => !!M.vars.dawn,
    },
    { id: 'dawn', name: 'First light',
      enter(M) { M.condition('dawn', 40); M.say('First light on the ridge. Finish whatever is still in the air.', 'good'); },
      until: { any: [{ cleared: true }, { time: 60 }] },
    },
  ],
  finalize(M, ok) {
    if (!ok) return;
    M.done('dawn');
    const sub = M.targets('plant').find(t => t.id === 'plant-substation');
    if (!sub || sub.alive) M.done('substation');
  },
};

// ===================================================================== 6. Kestrel Gap
const COURIER_SPEED = () => ENEMY_TYPES.courier?.speed ?? 38;
const m6 = {
  id: 'm6', index: 6, name: 'Kestrel Gap', tagline: 'Run down the couriers before they clear the pass',
  conditions: 'dusk', pads: ['pad-e', 'pad-b'], sites: [], airframes: 4, grace: 4, skill: 0.5,
  repeaters: [{ pad: 'pad-e', range: 1100, name: 'Kestrel Post repeater' }],
  par: { time: 200, score: 3800 }, medals: { bronze: 2000, silver: 3800, gold: 5200 },
  briefing: [
    'Dusk at KESTREL POST, the hilltop camp above the gorge. A courier drone is carrying something out of the valley tonight, and there will be a second one behind it.',
    'Couriers are very fast and stay low. One will run for Kestrel Gap, the winding gorge behind you; the other will take the river trench north, under Brindle Bridge. Which goes first, and from where, Hearth will only know when they move.',
    'Nothing to defend tonight: if a courier clears the play area, the mission is lost. The repeater on the post keeps your link alive deep in the gorge.',
  ],
  objectives: [
    { id: 'courier1', text: 'Stop the first courier', kind: 'primary' },
    { id: 'courier2', text: 'Stop the second runner', kind: 'primary', hidden: true },
    { id: 'escorts', text: 'Down the escorts', kind: 'bonus', total: 5 },
    { id: 'quick', text: 'Catch a runner inside 40 s of the call', kind: 'bonus' },
  ],
  outro: 'Both runners down. Whatever they carried stays in the valley.',
  setup(M) {
    const order = M.choose('order', [['gorge', 'river'], ['river', 'gorge']]);
    const gorge = M.route('gorge'), river = M.route('river');
    // gorge runners come up from somewhere in the valley first, then follow the gorge floor out
    const startG = M.choose('gorgeStart', [[-700, -250], [-150, 650], [-850, 300]]);
    const mouth = gorge[0];
    const lead = [];
    const n = 8;
    for (let i = 0; i < n; i++) { const k = i / n, x = startG[0] + (mouth.x - startG[0]) * k, z = startG[1] + (mouth.z - startG[1]) * k; lead.push(above(x, z, 28)); }
    const gorgeRoute = [...lead, ...gorge];
    // river runners start on the lake or in the southern reach
    const rs = M.choose('riverStart', [0, 3, 6]);
    const riverRoute = river.slice(rs);
    M.vars.routes = { gorge: gorgeRoute, river: riverRoute };
    M.vars.order = order;
    M.vars.callAt = M.range(6, 14);
  },
  prelaunch(M) { M.say('Needle, Hearth. Something fast is stirring down the valley. Get airborne and sit high over the post.'); },
  on: {
    'enemy:killed'(M, p) {
      const t = p.enemy?.tag;
      if (t === 'esc' && p.cause !== 'impact') M.progress('escorts', M.killed('esc'), 5);
      if (t === 'c1' || t === 'c2') courierGone(M, p.enemy, p.cause === 'escape' || p.enemy.__escaped);
    },
    'enemy:escaped'(M, p) { const t = p.enemy?.tag; if ((t === 'c1' || t === 'c2') && !p.enemy.__done) courierGone(M, p.enemy, true); },
  },
  update(M, dt) { driveStandIns(M, dt); },
  phases: [
    { id: 'watch', name: 'Watch', done: M => M.phaseTime >= M.vars.callAt },
    { id: 'run1', name: 'First runner', intensity: 0.15,
      enter(M) { launchCourier(M, 'c1', M.vars.order[0]); },
      done: M => M.vars.c1done,
    },
    { id: 'gap', name: 'Regroup', until: { time: 10 },
      enter(M) { M.activate('courier2'); M.say('Stay sharp. The second one is moving.'); M.condition('night', 60); M.event('nightfall', {}); } },
    { id: 'run2', name: 'Second runner', intensity: 0.2,
      enter(M) { launchCourier(M, 'c2', M.vars.order[1]); },
      done: M => M.vars.c2done,
    },
  ],
};
function launchCourier(M, tag, which) {
  const route = M.vars.routes[which];
  const path = M.path(route);
  M.vars[`${tag}path`] = path;
  M.vars[`${tag}call`] = M.flightTime;
  const speed = COURIER_SPEED();
  M.spawn({ type: 'courier', count: 1, route, tag, skill: 0.55, fixed: true,
    onSpawn(M, e) { e.__path = path; e.__s = 0; M.marker(tag, 'objective', e.pos, 'COURIER', { follow: e }); } });
  const n = tag === 'c1' ? 2 : 3;
  M.spawn({ type: tag === 'c1' ? 'scout' : 'hunter', count: n === 2 ? 2 : 1, pos: route[Math.min(3, route.length - 1)], tag: 'esc', delay: 2, interval: 1.5, skill: 0.5, fixed: true });
  if (n === 3) M.spawn({ type: 'scout', count: 2, pos: route[Math.min(3, route.length - 1)], tag: 'esc', delay: 3, interval: 1.5, fixed: true });
  M.timer('ESCAPE', Math.round(path.length / speed), { warn: 15 });
  if (which === 'gorge') M.say('Courier is off, low and fast, heading for Kestrel Gap. If it clears the pass it is gone.', 'warn');
  else M.say('Runner is in the river trench going north, under the bridge. Catch it in the Cut.', 'warn');
}
function courierGone(M, e, escaped) {
  if (!e || e.__done) return;
  e.__done = true;
  const tag = e.tag, id = tag === 'c1' ? 'courier1' : 'courier2';
  M.vars[`${tag}done`] = true;
  M.unmark(tag); M.clearTimer();
  if (escaped) { M.failObjective(id); M.fail('escaped', 'Courier cleared the area. It is gone.'); return; }
  M.done(id);
  if (M.flightTime - (M.vars[`${tag}call`] || 0) <= 40) M.done('quick');
  M.say(tag === 'c1' ? 'Courier down! Good hunting.' : 'That is the second runner. Clean work.', 'good');
}
// keep stand-in couriers on their route, and update the ESCAPE clock from real progress
function driveStandIns(M, dt) {
  for (const tag of ['c1', 'c2']) {
    for (const e of M.tagged(tag)) {
      const path = e.__path;
      if (!path) continue;
      if (e.stand) {
        e.__s += COURIER_SPEED() * dt;
        path.sample(Math.min(e.__s, path.length), e.pos);
        e.prevPos?.copy?.(e.pos);
        const h = path.heading(Math.min(e.__s, path.length - 1));
        e.vel?.set?.(Math.sin(h) * COURIER_SPEED(), 0, Math.cos(h) * COURIER_SPEED());
      } else e.__s = path.project(e.pos, e.__s);
      const left = path.length - e.__s;
      const tm = M.game.mission.timer;
      if (tm) { tm.seconds = Math.max(0, left / COURIER_SPEED()); tm.warn = tm.seconds <= 15; }
      if (left < 25) { e.__escaped = true; M.game.events.emit('enemy:escaped', { enemy: e }); M.game.enemies?.kill?.(e, 'despawn'); }
    }
  }
}

// ===================================================================== 7. Storm Front
const m7 = {
  id: 'm7', index: 7, name: 'Storm Front', tagline: 'Armoured raiders ride in on the storm',
  conditions: 'storm', pads: ['pad-f', 'pad-c'], sites: ['relay', 'bridge'], airframes: 3, grace: 6, skill: 0.55,
  par: { time: 330, score: 7000 }, medals: { bronze: 4000, silver: 7000, gold: 9500 },
  briefing: [
    'A storm line is crossing the valley and armoured raiders are coming in under it. You launch from LAKESIDE.',
    'Heavies shrug off a soft hit: a ram only breaks them above about 150 km/h closing speed. Dive on them or boost in. Anything slower bounces you off and costs hull.',
    'Three airframes, no more. The gusts are savage and lightning is striking the valley floor. They want Relay Hill and Brindle Bridge.',
  ],
  objectives: [
    { id: 'heavies', text: 'Stop the armoured raiders', kind: 'primary', total: 6 },
    { id: 'hold', text: 'Keep Relay Hill and the bridge standing', kind: 'primary' },
    { id: 'clean', text: 'No deflected rams', kind: 'bonus' },
    { id: 'quick', text: 'Break the last pair inside 60 s', kind: 'bonus' },
  ],
  outro: 'Storm is moving east and so are they. Good flying, Needle.',
  setup(M) { M.axis('a', ['N', 'NE', 'W']); M.axis('b', ['E', 'SE', 'S', 'NW']); },
  prelaunch(M) { M.say('Needle, Hearth. It is ugly out there. Three airframes. Make them count.'); },
  events: [
    { id: 'lightning-strike', at: [12, 25], repeat: [14, 30], max: 12, run(M) { strike(M, 300); } },
    { id: 'gustfront', at: [50, 80], repeat: [60, 90], max: 3, run(M) { M.gust(16, 1.5); M.say('Squall coming through!', 'warn'); } },
  ],
  on: {
    'ram:deflect': M => { if (M.isOpen('clean')) M.failObjective('clean'); if (!M.vars.deflectSaid) { M.vars.deflectSaid = true; M.say('Too slow, it shrugged that off. Dive into it.', 'warn'); } },
    'enemy:killed'(M, p) { if (p.enemy?.tag === 'heavy') { M.progress('heavies', removed(M, 'heavy'), 6); if (p.byPlayer) M.say('Heavy is down.', 'good'); } },
    'site:critical': (M, p) => M.say(p.site === 'bridge' ? 'Bridge is buckling!' : 'Relay Hill is taking a beating.', 'bad'),
  },
  phases: [
    { id: 'front', name: 'The front',
      enter(M) {
        M.say(`Two heavies from ${dirName(M.plan.axes.a)}, going for the hill. Speed, Needle.`, 'warn');
        M.spawn({ type: 'heavy', count: 2, sector: 'a', target: 'relay', tag: 'heavy', interval: 6, fixed: true });
        M.spawn({ type: 'scout', count: 3, sector: 'a', target: 'relay', tag: 'sc', delay: 4, interval: 2 });
      },
      done: M => removed(M, 'heavy') >= 2,
    },
    { id: 'squall', name: 'Squall line', intensity: 0.1,
      enter(M) {
        M.gust(20, 1.6);
        M.say(`Squall line, and two more heavies from ${dirName(M.plan.axes.b)} for the bridge.`, 'warn');
        M.spawn({ type: 'heavy', count: 2, sector: 'b', target: 'bridge', tag: 'heavy', delay: 4, interval: 8, fixed: true });
        M.spawn({ type: 'kamikaze', count: 3, sector: 'b', target: 'bridge', tag: 'k', delay: 12, interval: 3 });
      },
      done: M => removed(M, 'heavy') >= 4,
    },
    { id: 'eye', name: 'Last pair', intensity: 0.15,
      enter(M) {
        M.vars.eyeAt = M.flightTime;
        M.say('Last two heavies, and they brought hunters. Hill and bridge both.', 'warn');
        M.spawn({ type: 'heavy', count: 1, sector: 'a', target: 'relay', tag: 'heavy', delay: 3 });
        M.spawn({ type: 'heavy', count: 1, sector: 'b', target: 'bridge', tag: 'heavy', delay: 6 });
        M.spawn({ type: 'hunter', count: 2, sector: 'b', tag: 'hunter', delay: 10, interval: 4, alt: [60, 100], fixed: true });
      },
      done: M => removed(M, 'heavy') >= 6 && M.pending('heavy') === 0,
      exit(M) { if (M.flightTime - M.vars.eyeAt <= 60) M.done('quick'); },
    },
  ],
  finalize(M, ok) { if (!ok) return; M.done('hold'); if (M.isOpen('clean')) M.done('clean'); },
};

// ===================================================================== 8. Carrier Down
const m8 = {
  id: 'm8', index: 8, name: 'Carrier Down', tagline: 'Everything they have left',
  conditions: 'stormnight', pads: ['pad-a', 'pad-b', 'pad-c'], sites: ['village', 'plant', 'relay'], airframes: 5, grace: 8, skill: 0.6,
  par: { time: 420, score: 12000 }, medals: { bronze: 7000, silver: 12000, gold: 16000 },
  briefing: [
    'A storm night, and everything they have left is coming at once. All three pads are yours.',
    'First a jammer screen to blind the valley. Then the assault on all three sites. Then the carrier itself: strip its four engine pods, then ram the core.',
    'Hold the village, the plant and the hill through all of it. Five airframes.',
  ],
  objectives: [
    { id: 'jammers', text: 'Silence the jammer screen', kind: 'primary', total: 2 },
    { id: 'hold', text: 'Hold all three sites', kind: 'primary' },
    { id: 'carrier', text: 'Bring down the carrier', kind: 'primary', hidden: true },
    { id: 'pods', text: 'Strip the carrier pods inside 75 s', kind: 'bonus' },
    { id: 'allsites', text: 'Every site above 70%', kind: 'bonus' },
  ],
  outro: 'Carrier is down. The valley is quiet. Bring her home, Needle.',
  setup(M) {
    M.axis('a', ['N', 'NE', 'E']); M.axis('b', ['S', 'SW', 'W']); M.axis('c', ['NW', 'SE', 'E', 'W']); M.axis('boss', ['N', 'NE', 'NW', 'E']);
    M.vars.spots = M.shuffle(JAM_SPOTS).slice(0, 2); M.plan.spots = M.vars.spots;
  },
  prelaunch(M) { M.say('Needle, Hearth. This is the big one. Lift when ready.'); },
  events: [
    { id: 'lightning-strike', at: [20, 40], repeat: [20, 40], max: 10, run(M) { strike(M, 350); } },
    { id: 'gustfront', at: [90, 140], repeat: [90, 120], max: 2, run(M) { M.gust(14, 1.5); M.say('Gust front!', 'warn'); } },
  ],
  reinforce: { group: M => ({ type: 'hunter', count: 2, sector: M.pick(['N', 'S', 'E', 'W']), tag: 'rh', alt: [70, 110], interval: 3 }), text: 'Hunter pair, coming for you.', minAdapt: 0.35, cooldown: 80, max: 2 },
  on: {
    'enemy:killed'(M, p) { if (p.enemy?.tag === 'jammer') { M.progress('jammers', Math.min(2, removed(M, 'jammer')), 2); M.unmark(`jam${p.enemy.id}`); } },
    'target:damaged'(M, p) { if (p.target?.id === 'plant-substation') powercut(M, 40); },
    'boss:exposed': M => { M.say('Pods are gone. The core is open. Hit it!', 'good'); if (M.vars.bossAt != null && M.flightTime - M.vars.bossAt <= 75) M.done('pods'); else M.failObjective('pods'); },
    'site:critical': (M, p) => M.say(`${({ village: 'Brindle Hollow', plant: 'Kessler', relay: 'Relay Hill' })[p.site] || p.site} is in trouble.`, 'bad'),
  },
  phases: [
    { id: 'screen', name: 'The screen',
      enter(M) {
        M.say('Jammers first. Two of them, blinding the whole valley. Fixes coming.', 'warn');
        M.vars.spots.forEach(([x, z], i) => M.spawn({ type: 'jammer', count: 1, pos: above(x, z, 85), tag: 'jammer', delay: i * 4, skill: 0.6, onSpawn: dfMark }));
        M.spawn({ type: 'scout', count: 4, sector: 'a', target: 'village', tag: 'sc', delay: 8, interval: 2 });
        M.spawn({ type: 'hunter', count: 1, sector: 'c', tag: 'h', delay: 25, alt: [70, 100] });
      },
      update: dfUpdate,
      done: M => removed(M, 'jammer') >= 2,
    },
    { id: 'assault', name: 'Assault', intensity: 0.15,
      enter(M) {
        M.timer('HOLD', 100, { warn: 20, onExpire: M => { M.vars.held = true; } });
        M.say('Here comes the assault. All three sites. Hold for a hundred seconds.', 'warn');
        M.spawn({ type: 'bomber', count: 2, sector: 'a', target: 'plant', tag: 'as', interval: 6 });
        M.spawn({ type: 'kamikaze', count: 4, sector: 'b', target: 'village', tag: 'as', delay: 8, interval: 3 });
        M.spawn({ type: 'splitter', count: 2, sector: 'c', target: 'relay', tag: 'as', delay: 20, interval: 6 });
        M.spawn({ type: 'heavy', count: 2, sector: 'a', target: 'plant', tag: 'as', delay: 40, interval: 8 });
        M.spawn({ type: 'swarmlet', count: 8, sector: 'b', target: 'village', tag: 'as', delay: 60, spread: 35 });
      },
      done: M => (M.vars.held && M.alive() <= 4) || M.phaseTime > 150,
    },
    { id: 'carrier', name: 'Carrier', intensity: 0.25,
      enter(M) {
        M.activate('carrier');
        M.vars.bossAt = M.flightTime;
        M.say(`There she is. Carrier from ${dirName(M.plan.axes.boss)}. Pods first, then the core.`, 'warn');
        M.spawn({ type: 'carrier', count: 1, sector: 'boss', tag: 'carrier', fixed: true, onSpawn: (M, e) => M.marker('carrier', 'objective', e.pos, 'CARRIER', { follow: e }) });
        M.spawn({ type: 'hunter', count: 2, sector: 'boss', tag: 'h', delay: 15, interval: 4, alt: [70, 110] });
        M.spawn({ type: 'kamikaze', count: 3, sector: 'b', target: 'plant', tag: 'k', delay: 30, interval: 3 });
      },
      on: { 'enemy:killed': (M, p) => { if (p.enemy?.tag === 'carrier') { M.done('carrier'); M.say('Carrier is going down!', 'good'); } } },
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
function dfUpdate(M, dt) { m4.update(M, dt); }

export const MISSIONS = [m1, m2, m3, m4, m5, m6, m7, m8];

export const ENDLESS = {
  id: 'endless', index: 0, name: 'Long Watch', tagline: 'Endless waves over the whole valley',
  conditions: 'day', pads: ['pad-a', 'pad-b', 'pad-c'], sites: ['village', 'plant', 'relay'], airframes: Infinity, grace: 0,
  briefing: ['Hold the valley for as long as you can. Waves grow and loop; from wave six the armoured raiders, hunters and jammers join in. The run ends when the village or the power station falls.'],
  objectives: [{ id: 'watch', text: 'Hold the valley', kind: 'primary' }],
  siteFail: { village: null, plant: null, relay: null },
  phases: [{ id: 'watch', name: 'Long Watch' }],
  on: {
    'wave:start': (M, p) => M.say(p?.boss ? `Wave ${p.index}: ${p.name}. Carrier inbound.` : `Wave ${p.index}: ${p.name}.`, p?.boss ? 'warn' : 'info'),
    'wave:clear': (M, p) => M.say(`Wave ${p.index} clear. Breathe.`, 'good'),
  },
};

export function missionById(id) { return id === 'endless' ? ENDLESS : MISSIONS.find(m => m.id === id) || null; }
