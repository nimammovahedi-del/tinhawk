// Mission pack 2 (m9..m14): six more missions on the same valley, each with one idea of its own. Same
// definition format and script API as the campaign (missions.js, director.js); registered into PACK2. Opens
// once Static (M4) is completed (campaign.js), every mission of the pack at once.
//   m9  Lamplight      night convoy on the west road, no convoy marker: the headlights are the guide
//   m10 Span           Brindle Bridge under bomber runs; the gap under the deck is a skill route
//   m11 Dark Relay     the relay is down: no radar and no threat markers until three repeaters are restored
//   m12 Two Fronts     two carriers for two sites at once: pick one, strip it, then the other
//   m13 Gauntlet       time trial: gorge, the river under the bridge and round the lake, scouts as chicanes
//   m14 Duel           three hunters of rising skill, one at a time, over the lake
import * as THREE from 'three';
import { heightAt, WATER_LEVEL } from '../world/terrain.js';
import { LAYOUT } from '../world/layout.js';
import {
  PACK2, registerMissions, v, above, notKill, pickAlive, polyLen, gentleScout, HARMLESS,
  HALT_LINES, GO_LINES, PUSH_LINES, escortNear, convoyAt,
} from './missions.js';

const SITE_NAME = { village: 'Brindle Hollow', plant: 'Kessler', relay: 'Relay Hill', bridge: 'Brindle Bridge' };
const kmh = ms => Math.round(ms * 3.6);
const yawTo = (a, b) => Math.atan2(b.x - a.x, b.z - a.z);
/** A ring at p, lifted in 4 m steps (up to 40 m) until its fly-through line is clear of buildings and terrain. */
function clearRing(M, p, yaw) {
  const q = p.clone();
  for (let k = 0; k < 10 && M.gateHits(q, yaw).length; k++) q.y += 4;
  return q;
}

// ===================================================================== 9. Lamplight
// The M3 convoy logic at night with four trucks and no CONVOY marker: Hearth calls the column's position
// and the headlights do the rest. Threats switch the column to a halt (lights low) like M3.
const TRUCKS9 = 4;
function lampLead(M) { return (M.vars.trucks || []).find(t => t.alive && t.progress < 0.999) || null; }
const m9 = {
  id: 'm9', index: 9, pack: 2, name: 'Lamplight', tagline: 'Night convoy on the west road, by headlight',
  conditions: 'night', pads: ['pad-d', 'pad-a'], sites: [], watch: ['convoy'], airframes: 5, grace: 0, skill: 0.45,
  elite: false, siteDamage: 0.7,
  escortSite: 'convoy',          // no marker: a pilot finds the column by its lights (the test pilot reads this)
  par: { time: 420 }, limit: 600,
  rateTime: M => ({ label: 'Convoy', frac: (M.vars.trucks || []).reduce((a, t) => a + (t.alive && t.progress >= 0.999 ? 0.6 + 0.4 * (t.hp / (t.maxHp || 1)) : 0), 0) / TRUCKS9, tip: 'Bring more trucks home: stay over the headlights and take the dive drones before they reach the road.' }),
  medalPoints: [3900, 4100],          // from the 6-seed honest-pilot matrix (round: content pack)
  tips: {
    convoy: 'Keep the headlights under you: the column halts for anything near it, so meet the drones out ahead.',
    time: 'The trucks only push through trouble with you overhead: stay within 400 m of the lead lights.',
    airframes: 'At night the ground comes up fast: cruise at 60 m over the road and dive only onto what you can see.',
  },
  rules: { win: 'three of the four trucks reach the plant gate inside 9:00', lose: ['two trucks destroyed', 'the delivery window runs out', 'all five airframes lost'], length: '6 to 9 minutes' },
  briefing: [
    'A night run: four trucks with spares for Kessler leave the west rim with their lights on. There is no convoy marker tonight. Their headlights are your guide, and Hearth will call where the column is.',
    'The trucks stop for any drone within 150 m and roll again once the road is clear. They only push through trouble with you overhead. Expect dive drones from the dark, a hunter that wants you, and bombers looking for the lights near the bridge.',
  ],
  objectives: [
    { id: 'escort', text: 'Bring 3 trucks to the plant gate', kind: 'primary' },
    { id: 'hunter', text: 'Down the night hunter', kind: 'bonus' },
    { id: 'halts', text: 'No halt longer than 10 s', kind: 'bonus' },
    { id: 'intact', text: 'Every truck home', kind: 'bonus' },
  ],
  outro: 'Lights are inside the gate. That was flying by feel, Needle.',
  setup(M) {
    M.axis('north', ['N', 'NW', 'NE']); M.axis('east', ['E', 'SE', 'NE']);
    const road = M.route('convoy'), cut = Math.max(0, road.findIndex((p, i) => i > 0 && polyLen(road.slice(0, i + 1)) > 60));
    const path = M.path(M.safeRoute(road.slice(cut), { name: 'convoy9', radius: 1.3, alt: 'road', height: 2, maxShift: 2.5, skip: ['bridgeDeck', 'bridgePier', 'abutment', 'bridgeRail'] }));
    M.vars.path = path; M.vars.bridgeS = path.project(M.landmark('bridge'));
    M.vars.trucks = []; M.vars.movers = [];
    const hp = M.assist ? 110 : 70;          // night trucks are soft-skinned (assist: tougher)
    for (let i = 0; i < TRUCKS9; i++) {
      const s = Math.max(0, 80 - i * 22), pos = path.sample(s, new THREE.Vector3());
      const kind = i === 1 ? 'tanker' : 'truck';
      const t = M.actor(kind, { pos, yaw: path.heading(s), hp, name: kind === 'tanker' ? 'Tanker' : `Truck ${i + 1}`, site: 'convoy', radius: 4.5, height: 4, defended: true, weight: 2.2, lights: true });
      M.vars.trucks.push(t); M.vars.movers.push(M.follow(t, path, { start: s, speed: 0 }));
    }
  },
  prelaunch(M) { M.say('Needle, Hearth. Column is lit up on the west road. No marker tonight: follow the lights.'); },
  on: {
    takeoff: M => {
      if (M.vars.rolling) return;
      M.vars.rolling = true; M.say('Convoy rolling. Their lights are the only thing on that road.');
      M.timer('DELIVERY', 540, { warn: 60, onExpire: M2 => M2.fail('time', 'The delivery window closed. The spares did not arrive.') });
    },
    'enemy:killed'(M, p) {
      if (p.enemy?.tag === 'hunter' && !notKill(p)) M.done('hunter');
      if (!notKill(p) && p.byPlayer !== false) M.vars.downed = (M.vars.downed || 0) + 1;
    },
    'target:destroyed'(M, p) {
      if (p.target?.site !== 'convoy') return;
      if (M.isOpen('intact')) M.failObjective('intact');
      const left = M.vars.trucks.filter(t => t.alive).length;
      if (left < 3) M.fail('convoy', 'Two trucks lost on the west road. The delivery is off.');
      else M.say(`Lost the ${p.target.name.toLowerCase()}. ${left} sets of lights left, we need three.`, 'bad');
    },
  },
  update(M, dt) {
    const V = M.vars;
    if (!V.rolling) return;
    const en = M.game.enemies?.list || [];
    let threat = false;
    for (const t of V.trucks) {
      if (!t.alive || t.progress >= 0.999) continue;
      for (const e of en) if (e.alive && !e.def?.attached && e.type !== 'hunter' && !HARMLESS.has(e.state) && Math.abs(e.pos.x - t.pos.x) < 150 && Math.abs(e.pos.z - t.pos.z) < 150 && e.pos.distanceTo(t.pos) < 150) { threat = true; break; }
      if (threat) break;
    }
    V.clearFor = threat ? 0 : (V.clearFor || 0) + dt;
    if (V.halted) {
      V.haltFor += dt;
      if (V.haltFor > 10 && M.isOpen('halts')) M.failObjective('halts');
      if (V.clearFor >= 6) { V.halted = false; M.say(M.pick(GO_LINES)); }
      else if (V.haltFor > 25 && escortNear(M, 400) && (!V.pushed || (V.downed || 0) > V.pushedAt)) { V.pushed = true; V.pushedAt = V.downed || 0; V.halted = false; V.pushing = 8; M.say(M.pick(PUSH_LINES), 'warn'); }
    } else if (threat && !(V.pushing > 0)) { V.halted = true; V.haltFor = 0; M.say(M.pick(HALT_LINES), 'warn'); M.event('convoy-halt', {}); }
    if (V.pushing > 0) V.pushing -= dt;
    V.noCover = escortNear(M, 1000) ? 0 : (V.noCover || 0) + dt;
    for (const m of V.movers) { m.speed = 5.5; m.stopped = V.halted || V.noCover > 15; }
    // where is the column: a call every 50 s (no marker tonight)
    V.callT = (V.callT ?? 20) - dt;
    if (V.callT <= 0) {
      V.callT = 50;
      const lead = lampLead(M), b = M.landmark('bridge');
      if (lead && b) {
        const d = Math.round(Math.hypot(lead.pos.x - b.x, lead.pos.z - b.z) / 50) * 50, past = convoyAt(M) > V.bridgeS;
        M.say(past ? `Lights are over the river, ${d} m short of the plant road.` : `Lights are ${d} m west of the bridge, on the road.`);
      }
    }
    const arrived = V.trucks.filter(t => t.alive && t.progress >= 0.999).length;
    const lead = Math.max(0, ...V.trucks.filter(t => t.alive).map(t => t.progress || 0));
    M.progress('escort', arrived >= 1 ? arrived / 3 : lead * 0.3);
  },
  phases: [
    { id: 'fields', name: 'West road', escalate: false,
      enter(M) {
        M.spawn({ type: 'scout', count: 3, sector: 'north', target: pickAlive('convoy'), tag: 'a', delay: 30, interval: 2 });
        M.spawn({ type: 'kamikaze', count: 3, sector: 'north', target: pickAlive('convoy'), tag: 'a', delay: 65, interval: 4 });
        M.spawn({ type: 'kamikaze', count: 2, sector: 'east', target: pickAlive('convoy'), tag: 'a', delay: 135, interval: 4 });
        M.spawn({ type: 'scout', count: 2, sector: 'east', target: pickAlive('convoy'), tag: 'a', delay: 160, interval: 2 });
        M.spawn({ type: 'hunter', count: 1, sector: 'east', tag: 'hunter', delay: 90, alt: [60, 90], skill: 0.5, fixed: true });
        M.after(92, M2 => M2.say('Hunter in the dark, it is after you. Turn tight and keep low.', 'warn'));
      },
      done: M => convoyAt(M) >= M.vars.bridgeS - 260,
    },
    { id: 'bridge', name: 'The bridge', intensity: 0.1, escalate: false,
      enter(M) {
        M.say('Bombers have seen the lights. Two of them, for the column at the bridge.', 'warn');
        M.spawn({ type: 'bomber', count: 2, sector: 'east', target: pickAlive('convoy'), tag: 'b', interval: 8, fixed: true });
        M.spawn({ type: 'kamikaze', count: 3, sector: 'north', target: pickAlive('convoy'), tag: 'b', delay: 20, interval: 3 });
      },
      done: M => convoyAt(M) >= M.vars.bridgeS + 120,
    },
    { id: 'gate', name: 'Plant road',
      enter(M) {
        M.say('Last stretch. Swarm coming off the hills for the lights.', 'warn');
        M.spawn({ type: 'swarmlet', count: 6, sector: 'E', target: pickAlive('convoy'), tag: 'c', delay: 6, spread: 30 });
        M.spawn({ type: 'scout', count: 2, sector: 'SE', target: pickAlive('convoy'), tag: 'c', delay: 14, interval: 2 });
      },
      done: M => M.vars.trucks.every(t => !t.alive || t.progress >= 0.999),
    },
  ],
  finalize(M, ok) { if (!ok) return; M.done('escort'); if (M.isOpen('halts')) M.done('halts'); if (M.isOpen('intact') && M.vars.trucks.every(t => t.alive)) M.done('intact'); },
};

// ===================================================================== 10. Span
// Four bomber runs at Brindle Bridge from changing sides. The gap under the deck is the skill route: a pass
// under the bridge refills boost (skill system) and is a bonus three times over.
const SPAN_WAVES = [
  [['bomber', 2, 7]],
  [['bomber', 2, 6], ['kamikaze', 2, 3]],
  [['bomber', 3, 5], ['scout', 2, 2]],
  [['bomber', 2, 5], ['kamikaze', 3, 3], ['bomber', 1, 0]],
];
const SECTOR_DEG = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
const SPAN_BOMBERS = SPAN_WAVES.reduce((a, w) => a + w.filter(g => g[0] === 'bomber').reduce((b, g) => b + g[1], 0), 0);
function slowBomber(M, e) { if (M.assist && e.def) e.def = { ...e.def, speed: (e.def.speed ?? 14) * 0.85 }; }
const m10 = {
  id: 'm10', index: 10, pack: 2, name: 'Span', tagline: 'Brindle Bridge under bomber runs',
  conditions: 'day', pads: ['pad-a', 'pad-b'], sites: ['bridge'], siteFail: { bridge: 0.45 }, airframes: 5, grace: 4, skill: 0.45,
  siteDamage: 0.8, par: { time: 300 }, limit: 480,
  rateTime: M => ({ label: 'Bombers stopped', frac: Math.min(1, M.killed('bomber') / SPAN_BOMBERS), tip: 'Meet each bomber on its approach, before it lines up on the deck: they come from a new side every run.' }),
  medalPoints: [4750, 4900],          // from the 6-seed honest-pilot matrix (round: content pack)
  tips: {
    bridge: 'Each run comes from a new side: as soon as Hearth calls the bearing, fly out along it and meet the bombers.',
    'site:bridge': 'Each run comes from a new side: as soon as Hearth calls the bearing, fly out along it and meet the bombers.',
    airframes: 'The gap under the deck is twelve metres: line up from 200 m out along the river, level, then go.',
  },
  rules: { win: 'break four bomber runs with the bridge above 45%', lose: ['Brindle Bridge below 45%', 'all five airframes lost'], length: '4 to 6 minutes' },
  briefing: [
    'Brindle Bridge carries the only road over the river, and the raiders want it down. Four bomber runs are coming, each from a new side, with dive drones and scouts mixed in from the second run.',
    'The gap under the deck is your fast lane between the two banks: fly under it along the river and the boost meter refills. Three passes under it is a bonus. Meet bombers on their approach: once one lines up on the deck, it is too late.',
  ],
  objectives: [
    { id: 'runs', text: 'Break four bomber runs', kind: 'primary', total: 4 },
    { id: 'hold', text: 'Keep the bridge above 45%', kind: 'primary' },
    { id: 'under', text: 'Fly under the bridge 3 times', kind: 'bonus', total: 3 },
    { id: 'bombers', text: `Down all ${SPAN_BOMBERS} bombers`, kind: 'bonus', total: SPAN_BOMBERS },
    { id: 'nodecoy', text: 'Leave every decoy alone', kind: 'bonus' },
  ],
  outro: 'The span is standing. Traffic can cross in the morning.',
  setup(M) { M.vars.sides = M.shuffle(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']).slice(0, 4); M.plan.sides = M.vars.sides; },
  prelaunch(M) { M.say('Needle, Hearth. Bombers are forming up for Brindle Bridge. Four runs. Get airborne.'); },
  on: {
    underbridge: M => { M.vars.under = (M.vars.under || 0) + 1; M.progress('under', M.vars.under, 3); if (M.vars.under === 1) M.say('Under the deck! That is your fast lane.', 'good'); },
    'enemy:killed'(M, p) {
      if (p.enemy?.type === 'bomber' && !notKill(p)) M.progress('bombers', M.killed('bomber'), SPAN_BOMBERS);
      if (p.enemy?.def?.decoy && !notKill(p) && p.byPlayer !== false && M.isOpen('nodecoy')) { M.failObjective('nodecoy'); M.say('That was a decoy. The real ones carry the bombs.', 'info'); }
    },
    'target:destroyed': (M, p) => { if (p.target?.site === 'bridge') M.say(`${p.target.name} is down! The next span has to hold.`, 'bad'); },
  },
  phases: SPAN_WAVES.map((w, i) => ({
    id: `run${i + 1}`, name: `Run ${i + 1}`, escalate: false, intensity: 0.1 * i,
    enter(M) {
      const side = M.vars.sides[i];
      M.say(`Run ${i + 1} of 4 from ${({ N: 'the north', NE: 'the north-east', E: 'the east', SE: 'the south-east', S: 'the south', SW: 'the south-west', W: 'the west', NW: 'the north-west' })[side]}. Meet them out there.`, 'warn');
      w.forEach(([type, count, interval], k) => M.spawn({ type, count, sector: side, target: 'bridge', tag: `r${i}`, delay: 6 + k * 10, interval, fixed: type === 'bomber', onSpawn: type === 'bomber' ? slowBomber : undefined }));
      // from run 3: a decoy per bomber, from a bearing 60-120 degrees off, faking a run (never hurts the bridge)
      if (i >= 2) {
        const nb = w.filter(g => g[0] === 'bomber').reduce((a, g) => a + g[1], 0), base = SECTOR_DEG[side];
        for (let k = 0; k < nb; k++) M.spawn({ type: 'decoy', count: 1, sector: (base + M.pick([-1, 1]) * M.range(60, 120) + 360) % 360, target: 'bridge', tag: 'decoy', delay: 2 + k * 5, alt: [108, 122], skill: Math.min(1, 0.2 * i), fixed: true });
        if (i === 2) M.after(8, M2 => M2.say('Some of those are decoys: they blink fast and carry nothing. Leave them.', 'info'));
      }
    },
    done: M => M.cleared(`r${i}`) && M.phaseTime > 15,
    exit(M) { M.progress('runs', i + 1, 4); if (i < 3) M.say(i === 2 ? 'Three runs broken. One more.' : `Run ${i + 1} broken. Next one forming.`, 'good'); },
  })),
  finalize(M, ok) { M.despawn('decoy'); if (!ok) return; M.done('runs'); M.done('hold'); if (M.isOpen('nodecoy')) M.done('nodecoy'); },
};

// ===================================================================== 11. Dark Relay
/** A raid on whichever site the pilot is furthest from, from beyond it (no radar: he has to come and look). */
function blindRaid(M, type, count, quiet) {
  if (!M.active.radarDown) return;
  const p = M.player?.pos || v(0, 0, 0);
  const far = ['village', 'plant'].map(id => [id, Math.hypot(LAYOUT.sites[id].x - p.x, LAYOUT.sites[id].z - p.z)]).sort((a, b) => b[1] - a[1])[0][0];
  const s = LAYOUT.sites[far], b = Math.atan2(s.x - p.x, -(s.z - p.z)) * 180 / Math.PI;
  M.spawn({ type, count, sector: (b + 360) % 360, target: far, tag: 'blind', interval: type === 'bomber' ? 6 : 3, fixed: type === 'bomber' });
  if (!quiet) M.say(`Something big over ${SITE_NAME[far]}, from the far side. No radar: go and look.`, 'warn');
}
// The relay is down: no radar (mission.active.radarDown, the HUD hides its radar and threat markers) and no
// threat markers from the director. Raids on the village and the plant are found by eye. Landing on three
// forward pads for four seconds restores a repeater each; with all three up the radar is back for the last raid.
const REPEATERS = [['pad-d', 'FARM STRIP'], ['pad-e', 'KESTREL POST'], ['pad-f', 'LAKESIDE']];
const m11 = {
  id: 'm11', index: 11, pack: 2, name: 'Dark Relay', tagline: 'No radar until the repeaters are back',
  conditions: 'haze', pads: ['pad-a', 'pad-d', 'pad-e', 'pad-f'], sites: ['village', 'plant'], siteFail: { village: 0.5, plant: 0.5 }, airframes: 5, grace: 4, skill: 0.45,
  siteDamage: 0.95, par: { time: 360 }, limit: 600,
  rateTime: M => ({ label: 'Restore time', frac: M.vars.restoredT == null ? 0 : Math.max(0, Math.min(1, 1 - (M.vars.restoredT - 150) / 200)), tip: 'Restore the repeaters faster: fly pad to pad on the shortest loop and land straight in.' }),
  medalPoints: [6600, 6680],          // from the 6-seed honest-pilot matrix (round: content pack)
  tips: {
    site: 'Between repeaters, look for drones over the roofs: no radar means you have to fly past the sites to see them.',
    'site:village': 'Between repeaters, sweep over Brindle Hollow: no radar means you have to fly past to see the raids.',
    'site:plant': 'Between repeaters, sweep over Kessler: no radar means you have to fly past to see the raids.',
    time: 'Three landings restore the radar: plan the loop FARM STRIP, KESTREL POST, LAKESIDE and do not linger.',
    airframes: 'The haze hides the ground: keep 50 m up between pads and land slow and level.',
  },
  rules: { win: 'restore three repeaters by landing at them, then break the last raid', lose: ['Brindle Hollow or Kessler below 50%', 'all five airframes lost'], length: '6 to 9 minutes' },
  briefing: [
    'Relay Hill took a hit in the night and the valley radar is dead. No radar, no threat markers: you find raiders by eye and by their lights in the haze.',
    'Three forward repeaters can carry the picture: FARM STRIP, KESTREL POST and LAKESIDE. Land on each pad and hold four seconds to bring it up. Raids will hit Brindle Hollow and Kessler while you do it. With all three up the radar comes back, just in time for the last raid.',
  ],
  objectives: [
    { id: 'repeaters', text: 'Restore 3 repeaters', kind: 'primary', total: 3 },
    { id: 'last', text: 'Break the last raid', kind: 'primary' },
    { id: 'blind', text: 'Down 6 drones without radar', kind: 'bonus', total: 6 },
    { id: 'sites', text: 'Both sites above 70%', kind: 'bonus' },
  ],
  outro: 'Picture is back across the valley. You did that blind, Needle.',
  setup(M) { M.axis('raidA', ['N', 'NW', 'W']); M.axis('raidB', ['E', 'SE', 'NE']); M.vars.up = {}; },
  prelaunch(M) {
    M.setActive('radarDown', 3600); M.event('radar-down', {});
    M.say('Needle, Hearth. Radar is dead. Three repeater pads to restore. Eyes out.', 'warn');
  },
  on: {
    takeoff: M => { if (!M.vars.padsShown) { M.vars.padsShown = true; for (const [id, name] of REPEATERS) { const p = M.pad(id); if (p) M.marker(`rep-${id}`, 'land', p.pos, `REPEATER: ${name}`, { radius: 10 }); } } },
    'enemy:killed'(M, p) { if (!notKill(p) && p.byPlayer !== false && M.active.radarDown) { M.vars.blind = (M.vars.blind || 0) + 1; M.progress('blind', M.vars.blind, 6); } },
    'site:critical': (M, p) => M.say(`${SITE_NAME[p.site] || p.site} is in trouble. Fly over and look.`, 'bad'),
  },
  update(M, dt) {
    const V = M.vars, need = M.assist ? 2 : 4;
    for (const [id, name] of REPEATERS) {
      if (V.up[id]) continue;
      V[`hold-${id}`] = M.onPad(id) ? (V[`hold-${id}`] || 0) + dt : 0;
      if (V[`hold-${id}`] < need) continue;
      V.up[id] = true; M.unmark(`rep-${id}`);
      const pad = M.pad(id); if (pad) M.signalSource(pad.pos, 950, `${name} repeater`);
      const n = Object.keys(V.up).length; M.progress('repeaters', n, 3);
      if (n < 3) M.say(`${name} repeater is up. ${3 - n} to go. Lift off.`, 'good');
      else { V.restoredT = M.flightTime; M.setActive('radarDown', 0); M.event('radar-up', {}); M.say('All three up. Radar is back. Last raid inbound, you can see it now.', 'good'); }
    }
  },
  phases: [
    { id: 'dark', name: 'Blind', escalate: false,
      enter(M) {
        M.spawn({ type: 'scout', count: 3, sector: 'raidA', target: 'village', tag: 'd1', delay: 40, interval: 3 });
        M.spawn({ type: 'kamikaze', count: 2, sector: 'raidB', target: 'plant', tag: 'd1', delay: 80, interval: 4 });
        M.spawn({ type: 'scout', count: 2, sector: 'raidB', target: 'plant', tag: 'd2', delay: 140, interval: 3 });
        M.spawn({ type: 'kamikaze', count: 2, sector: 'raidA', target: 'village', tag: 'd2', delay: 190, interval: 4 });
        M.spawn({ type: 'bomber', count: 1, sector: 'raidB', target: 'plant', tag: 'd2', delay: 240, fixed: true });
        M.spawn({ type: 'kamikaze', count: 3, sector: 'raidA', target: 'village', tag: 'd3', delay: 115, interval: 3 });
        // the heavy blind raids: bombers in pairs, staggered, from the side the pilot is not on
        M.after(30, M2 => blindRaid(M2, 'bomber', 1));
        M.after(70, M2 => blindRaid(M2, 'bomber', 2));
        M.after(110, M2 => blindRaid(M2, 'bomber', 2));
        M.after(150, M2 => blindRaid(M2, 'bomber', 2));
        M.after(230, M2 => blindRaid(M2, 'kamikaze', 4));
        M.spawn({ type: 'scout', count: 3, sector: 'raidB', target: 'plant', tag: 'd3', delay: 210, interval: 2 });
        M.spawn({ type: 'kamikaze', count: 2, sector: 'raidB', target: 'plant', tag: 'd3', delay: 280, interval: 3 });
        M.after(45, M2 => { if (M2.active.radarDown) M2.say(`Spotters on the hill saw lights from ${M2.plan.axes.raidA === 'W' ? 'the west' : 'the north'}, going for the village.`); });
        M.after(85, M2 => { if (M2.active.radarDown) M2.say('Dive drones on the plant, from the east. Look over Kessler.', 'warn'); });
      },
      done: M => !M.active.radarDown,
    },
    { id: 'last', name: 'Last raid', intensity: 0.2,
      enter(M) {
        M.spawn({ type: 'bomber', count: 2, sector: 'raidA', target: 'village', tag: 'last', delay: 10, interval: 6, fixed: true });
        M.spawn({ type: 'kamikaze', count: 3, sector: 'raidB', target: 'plant', tag: 'last', delay: 18, interval: 3 });
        M.spawn({ type: 'swarmlet', count: 6, sector: 'raidB', target: 'plant', tag: 'last', delay: 30, spread: 30 });
      },
      done: M => M.cleared('last') && M.phaseTime > 20,
      exit(M) { M.done('last'); },
    },
  ],
  finalize(M, ok) { if (!ok) return; M.done('last'); if (['village', 'plant'].every(s => M.integrity(s) >= 0.7)) M.done('sites'); },
};

// ===================================================================== 12. Two Fronts
// Two carriers, one for Brindle Hollow and one for Kessler, launched 40 s apart from opposite sides. Each one
// is driven at walking pace to a hold over its site and bombards from there. Nobody can be in both places:
// strip one before it parks, then race the other. Core hits and stripped pods silence a carrier for 15 s.
const CAR12 = { hp: 3, pod: 1, speed: 6.5, bomb: 8, dmg: 15, dmgB: 12 };
function carrierPath(M, site, bearing) {
  const s = LAYOUT.sites[site], R0 = 1350, b = bearing * Math.PI / 180;
  const sx = s.x + Math.sin(b) * R0, sz = s.z - Math.cos(b) * R0;
  const clampIn = (x, z) => { const d = Math.hypot(x, z), lim = LAYOUT.playRadius - 120; return d > lim ? [x * lim / d, z * lim / d] : [x, z]; };
  const [ax, az] = clampIn(sx, sz);
  return [above(ax, az, 130), above((ax + s.x) / 2, (az + s.z) / 2, 125), above(s.x + Math.sin(b) * 60, s.z - Math.cos(b) * 60, 115)];
}
function launchCarrier(M, key, site, bearing) {
  const pts = carrierPath(M, site, bearing);
  M.spawn({ type: 'carrier', count: 1, pos: pts[0], tag: key, fixed: true,
    onSpawn(M2, e) {
      e.hp = e.maxHp = CAR12.hp; e.__site = site; e.__key = key;
      for (const pod of e.children || []) pod.hp = pod.maxHp = CAR12.pod;
      const d = e.def || {};
      // light on the way in (a pack every 56 s); it starts launching dive drones too once it parks (see arrive)
      e.__launch = { launchKamikazeEvery: (d.launchKamikazeEvery || 9) * 4, launchPackEvery: (d.launchPackEvery || 14) * 4 };
      e.def = { ...d, launchKamikazeEvery: 1e6, launchPackEvery: (d.launchPackEvery || 14) * 4, packSize: 3, launchHunterEvery: Infinity, maxHunters: 0 };
      e.kTimer = 1e6; e.pTimer = 25;
      M2.vars[key] = e; M2.vars[`${key}Hp`] = e.hp;
      M2.drive(e, pts, CAR12.speed * (M2.assist ? 0.8 : 1));
      M2.marker(key, 'objective', e.pos, site === 'village' ? 'CARRIER: VILLAGE' : 'CARRIER: PLANT', { follow: e });
    } });
}
const m12 = {
  id: 'm12', index: 12, pack: 2, name: 'Two Fronts', tagline: 'Two carriers, two sites, one interceptor',
  conditions: 'windy', pads: ['pad-b', 'pad-a', 'pad-c'], sites: ['village', 'plant'], siteFail: { village: 0.25, plant: 0.25 }, airframes: 6, grace: 0, skill: 0.5,
  elite: false, siteDamage: 0.6, par: { time: 420 }, limit: 720,
  rateTime: M => ({ label: 'Sites held', frac: (M.integrity('village') + M.integrity('plant')) / 2, tip: 'Strip the first carrier before it parks, then race the second: every bomb it drops is site you lose.' }),
  medalPoints: [5900, 6800],          // from the 6-seed honest-pilot matrix (round: content pack)
  tips: {
    site: 'Pick the carrier that parks first, strip its pods on the way in, then turn for the other one.',
    'site:village': 'Pick the carrier that parks first, strip its pods on the way in, then turn for the other one.',
    'site:plant': 'Pick the carrier that parks first, strip its pods on the way in, then turn for the other one.',
    airframes: 'Carriers launch dive drones at their site, not at you: hunters are the danger. Pit on PAD C between carriers.',
  },
  rules: { win: 'beat both carriers: strip every pod (it turns for home) or kill the core', lose: ['Brindle Hollow or Kessler below 25%', 'all six airframes lost'], length: '7 to 10 minutes' },
  briefing: [
    'Two carriers are coming at once, one for Brindle Hollow, one for Kessler, from opposite sides of the valley. Once a carrier parks over its site it bombards it.',
    'You cannot cover both. Pick one and ram its pods off: a carrier with no pods turns for home. Hit the open core three times for the kill bonus, then turn for the other. Every hit on a parked carrier stops its bombs for fifteen seconds. Hearth will tell you which one parks first.',
  ],
  objectives: [
    { id: 'both', text: 'Beat both carriers', kind: 'primary', total: 2 },
    { id: 'cores', text: 'Kill a carrier core', kind: 'bonus' },
    { id: 'first', text: 'Down one before it parks', kind: 'bonus' },
    { id: 'sites', text: 'Both sites above 70%', kind: 'bonus' },
    { id: 'noloss', text: 'Lose no airframe', kind: 'bonus' },
  ],
  outro: 'Both carriers are in the fields. Two fronts, one pilot.',
  setup(M) { M.vars.bA = M.range(280, 340); M.vars.bB = M.range(60, 130); M.plan.bearings = [Math.round(M.vars.bA), Math.round(M.vars.bB)]; },
  prelaunch(M) { M.say('Needle, Hearth. Two carriers in the valley soon, two sites. You will have to choose.', 'warn'); },
  on: {
    takeoff: M => {
      if (M.vars.launched) return;
      M.vars.launched = true;
      M.after(15, M2 => { launchCarrier(M2, 'cA', 'village', M2.vars.bA); M2.say('First carrier from the west, for the village. It parks in about three minutes.', 'warn'); });
      M.after(95, M2 => { launchCarrier(M2, 'cB', 'plant', M2.vars.bB); M2.say('Second carrier from the east, for Kessler. Pick your fight.', 'warn'); });
      M.after(100, M2 => M2.spawn({ type: 'hunter', count: 1, sector: 'N', tag: 'h', alt: [70, 100], skill: 0.5, fixed: true }));
      M.after(160, M2 => M2.spawn({ type: 'scout', count: 3, sector: 'S', target: 'village', tag: 's', interval: 3 }));
    },
    'player:destroyed': M => { if (M.isOpen('noloss')) M.failObjective('noloss'); },
    'enemy:killed'(M, p) {
      const e = p.enemy;
      if (e?.type === 'carrier' && (e.tag === 'cA' || e.tag === 'cB') && !notKill(p) && !e.__retreat) {
        M.unmark(e.tag);
        const n = (M.vars.downC = (M.vars.downC || 0) + 1);
        M.progress('both', n, 2);
        if (!e.__parked && M.isOpen('first')) M.done('first');
        M.done('cores');
        M.say(n === 1 ? `Carrier down over ${SITE_NAME[e.__site]}! Now the other one.` : 'Second carrier is down!', 'good');
      }
      if (e?.type === 'carrierPod' && (e.parent?.tag === 'cA' || e.parent?.tag === 'cB')) {
        const c = e.parent;
        if (c.__parked) M.vars[`${c.tag}Bomb`] = Math.max(M.vars[`${c.tag}Bomb`] || 0, 15);
        // every pod stripped: it has nothing left to fight with and turns for home (driven off counts as beaten)
        if (c.alive && !c.__retreat && !(c.children || []).some(k => k !== e && k.alive && k.type === 'carrierPod')) {
          c.__retreat = true; M.unmark(c.tag);
          const n = (M.vars.downC = (M.vars.downC || 0) + 1); M.progress('both', n, 2);
          M.say(`Pods are gone and that carrier is turning for home. ${n === 1 ? 'Now the other one!' : 'Both beaten!'}`, 'good');
          M.after(20, M2 => { if (c.alive) M2.game.enemies?.kill?.(c, 'despawn'); });
        }
      }
    },
    arrive(M, e) {
      if (!e || (e.tag !== 'cA' && e.tag !== 'cB')) return;
      e.__parked = true; M.vars[`${e.tag}Hold`] = e.pos.clone(); M.vars[`${e.tag}Bomb`] = 8;
      if (e.__launch) { e.def = { ...e.def, ...e.__launch }; e.kTimer = 6; e.pTimer = 12; }
      M.say(`Carrier is parked over ${SITE_NAME[e.__site]} and bombing. Pods first, then the core.`, 'bad');
    },
    'site:critical': (M, p) => M.say(`${SITE_NAME[p.site] || p.site} is in trouble.`, 'bad'),
  },
  update(M, dt) {
    for (const key of ['cA', 'cB']) {
      const c = M.vars[key];
      if (!c || !c.alive || !c.__parked || c.__retreat) continue;
      c.pos.copy(M.vars[`${key}Hold`]); c.vel?.set?.(0, 0, 0);
      if (c.hp < M.vars[`${key}Hp`]) M.vars[`${key}Bomb`] = Math.max(M.vars[`${key}Bomb`] || 0, 15);
      M.vars[`${key}Hp`] = c.hp;
      M.vars[`${key}Bomb`] -= dt;
      if (M.vars[`${key}Bomb`] <= 0) {
        M.vars[`${key}Bomb`] = CAR12.bomb * (M.assist ? 1.7 : 1);
        const list = M.targets(c.__site).filter(t => t.alive);
        if (list.length) { const t = M.pick(list); M.game.systems?.defense?.damageArea?.(v(t.pos.x, t.pos.y + 4, t.pos.z), 22, key === 'cB' ? CAR12.dmgB : CAR12.dmg, 'carrier'); M.event('carrier-bomb', { site: c.__site }); }
      }
    }
  },
  phases: [
    { id: 'fronts', name: 'Two fronts', escalate: false,
      done: M => (M.vars.downC || 0) >= 2 },
  ],
  finalize(M, ok) { if (!ok) return; M.done('both'); if (['village', 'plant'].every(s => M.integrity(s) >= 0.7)) M.done('sites'); if (M.isOpen('noloss') && M.losses === 0) M.done('noloss'); },
};

// ===================================================================== 13. Gauntlet (time trial)
// The one mission rated on time: fourteen rings from KESTREL POST down the gorge, along the river trench and
// under Brindle Bridge, round Lake Marrow and home to LAKESIDE. Gentle scouts shuttle across three legs as
// moving chicanes: a bump costs hull and the clean bonus. The clock starts at the first ring.
function gauntletCourse(M) {
  const g = [];
  const gorge = (M.route('gorge') || []).slice(), pad = M.pad('pad-e')?.pos || v(440, 0, -640);
  if (gorge.length > 3) {
    if (gorge[0].distanceTo(pad) > gorge[gorge.length - 1].distanceTo(pad)) gorge.reverse();
    const path = M.path(gorge), L = path.length;
    for (let k = 1; k <= 4; k++) {
      const s = L * (0.12 + 0.22 * (k - 1)), p = path.sample(s, new THREE.Vector3());
      p.y = Math.max(heightAt(p.x, p.z), WATER_LEVEL) + 34;            // above the trees on the gorge floor
      g.push({ label: `GORGE ${k}`, pos: p, yaw: path.heading(s) });
    }
  }
  const river = M.path(M.route('river'));
  const at = (s, h) => { const p = river.sample(Math.max(0, Math.min(river.length, s)), new THREE.Vector3()); p.y = WATER_LEVEL + h; return p; };
  const sB = river.project(M.landmark('bridge'));
  g.push({ label: 'TRENCH', pos: at(sB - 320, 10), yaw: river.heading(sB - 320) });
  g.push({ label: 'TRENCH 2', pos: at(sB - 150, 8), yaw: river.heading(sB - 150) });
  g.push({ label: 'UNDER THE BRIDGE', pos: at(sB - 40, 6), yaw: river.heading(sB - 40), radius: 8 });
  // short of the footbridge (about 250 m downstream): its deck sits across the trench
  const fb = M.landmark('footbridge'), sF = fb ? river.project(fb) : sB + 250;
  const sD = Math.min(sB + 130, sF - 70);
  g.push({ label: 'DOWNSTREAM', pos: at(sD, 9), yaw: river.heading(sD) });
  const lake = M.landmark('lake') || v(420, WATER_LEVEL, 820);
  for (let k = 0; k < 4; k++) {
    const a = -Math.PI / 2 + k * Math.PI / 2.4, r = 230;
    const x = lake.x + Math.cos(a) * r, z = lake.z + Math.sin(a) * r;
    g.push({ label: `LAKE ${k + 1}`, pos: v(x, Math.max(heightAt(x, z), WATER_LEVEL) + (heightAt(x, z) > WATER_LEVEL ? 30 : 16), z) });
  }
  const home = M.pad('pad-f')?.pos || v(510, 0, 610);
  g.push({ label: 'FINISH', pos: v(home.x - 60, Math.max(heightAt(home.x - 60, home.z + 40), WATER_LEVEL) + 20, home.z + 40) });
  for (let i = 0; i < g.length; i++) {
    if (g[i].yaw == null) g[i].yaw = yawTo(i ? g[i - 1].pos : pad, g[i].pos);
    g[i].pos = clearRing(M, g[i].pos, g[i].yaw);
    g[i].radius = g[i].radius || 11;
  }
  return g;
}
const GAUNTLET_PAR = 140, GAUNTLET_SPAN = 60;     // full marks at 2:20, nothing at 3:20
const m13 = {
  id: 'm13', index: 13, pack: 2, name: 'Gauntlet', tagline: 'Time trial: gorge, bridge, lake',
  conditions: 'dawn', pads: ['pad-e', 'pad-f'], sites: [], airframes: 3, grace: 0, skill: 0.2,
  elite: false, straggle: false, escalate: false, adaptive: { min: 1, max: 1, groups: false },
  timeTrial: true,               // rated on the clock; the scouts are obstacles, not targets
  timeWeight: 4,                 // the clock part is worth 4000 of the rating: time is the medal
  par: { time: 240 }, limit: 420, limitWarn: 90,
  // time is the rating here: full marks at the par, nothing 110 s later; crashes and bumps add seconds
  rateTime: M => ({ label: 'Course time', frac: M.vars.courseT == null ? 0 : Math.max(0, Math.min(1, 1 - (M.vars.courseT - GAUNTLET_PAR) / GAUNTLET_SPAN)), tip: 'Carry speed: boost on the lake legs, line up the next ring early, and take the bridge gap level.' }),
  // (the full-marks clock is 2:20; the honest test pilots fly it in 2:40 to 2:56)
  stat: M => (M.vars.courseT == null ? null : `${Math.floor(M.vars.courseT / 60)}:${String(Math.round(M.vars.courseT % 60)).padStart(2, '0')}`),
  medalPoints: [4600, 5200],          // from the 6-seed honest-pilot matrix (round: content pack)
  tips: {
    time: 'Fly the rings in order; the lit one is next. Boost on the straights and let the trench walls guide you.',
    airframes: 'The gorge walls and the bridge piers do not move: slow a little into the gorge and take the gap level.',
  },
  rules: { win: 'fly all the rings in order', lose: ['all three airframes lost'], length: '3 to 5 minutes' },
  briefing: [
    'A time trial, the only mission rated on the clock. Rings from KESTREL POST down the gorge, along the river trench and under Brindle Bridge, round Lake Marrow and home to LAKESIDE. The clock starts at the first ring.',
    'Scouts shuttle across three of the legs as moving chicanes. Ram one and it costs you hull and the clean bonus; a crash costs five seconds and a relaunch. Boost on the long legs.',
  ],
  objectives: [
    { id: 'course', text: 'Fly every ring in order', kind: 'primary', total: 13 },
    { id: 'clean', text: 'No bump and no crash', kind: 'bonus' },
    { id: 'gold', text: 'Finish under 2:35', kind: 'bonus' },
  ],
  outro: 'Clock stopped. Nice lines, Needle.',
  prelaunch(M) { M.say('Needle, Hearth. Course is set, clock starts at the first ring. Fly it clean.'); },
  setup(M) { M.vars.pen = 0; },
  on: {
    'player:destroyed': M => { M.vars.pen += 5; if (M.isOpen('clean')) M.failObjective('clean'); M.say('Crash. Five seconds on the clock. Relaunch and pick it up.', 'warn'); },
    ram: (M, p) => { if (p?.enemy?.tag === 'chicane' && M.isOpen('clean')) { M.failObjective('clean'); M.say('Bumped a chicane. Clean bonus gone, keep flying.', 'info'); } },
  },
  phases: [
    { id: 'course', name: 'Course', straggle: false,
      enter(M) {
        const g = gauntletCourse(M);
        M.vars.total = g.length;
        const o = M.objective('course'); if (o) { o.total = g.length; o.text = `Fly all ${g.length} rings in order`; }
        g.forEach((r, i) => M.gate(`g${i + 1}`, r.pos, { radius: r.radius, yaw: r.yaw, label: `${i + 1} ${r.label}`, index: i, ordered: true }));
        M.plan.course = g.map(r => r.label);
        // three chicanes: a scout shuttling across the leg into rings 3, 7 and 10 (not on reduced threat)
        if (!M.assist) for (const k of [2, 6, 9]) {
          const r = g[k]; if (!r) continue;
          const sx = Math.cos(r.yaw) * 35, sz = -Math.sin(r.yaw) * 35, c = r.pos;
          const a = v(c.x - sx, c.y, c.z - sz), b = v(c.x + sx, c.y, c.z + sz), back = c.clone().addScaledVector(v(Math.sin(r.yaw), 0, Math.cos(r.yaw)), -45);
          a.add(back).sub(c); b.add(back).sub(c);
          const shuttle = []; for (let n = 0; n < 40; n++) shuttle.push(n % 2 ? b.clone() : a.clone());
          M.spawn({ type: 'scout', count: 1, pos: a, tag: 'chicane', fixed: true, onSpawn(M2, e) { gentleScout(M2, e); M2.drive(e, shuttle, 9); } });
        }
      },
      on: {
        gate(M) {
          const n = (M.vars.rings = (M.vars.rings || 0) + 1);
          if (n === 1) { M.vars.t0 = M.flightTime; M.say('Clock running!', 'good'); }
          M.progress('course', n, M.vars.total);
          if (n === M.vars.total) {
            M.vars.courseT = M.flightTime - M.vars.t0 + M.vars.pen;
            if (M.vars.courseT < 155) M.done('gold'); else M.failObjective('gold');
            M.say(`Finish! ${Math.floor(M.vars.courseT / 60)}:${String(Math.round(M.vars.courseT % 60)).padStart(2, '0')} on the clock.`, 'good');
          } else if (n === 5) M.say('Out of the gorge. Trench next, then the gap under the bridge.');
          else if (n === 9) M.say('Lake legs. Boost.');
        },
      },
      done: M => M.vars.courseT != null,
    },
  ],
  finalize(M, ok) { if (!ok) return; M.despawn('chicane'); if (M.isOpen('clean')) M.done('clean'); },
};

// ===================================================================== 14. Duel
// Three hunters, one at a time, in open air over Lake Marrow: a ladder of rising skill. Nothing else in the
// sky. The arena is 900 m around the lake centre (a warning when the pilot strays out of it).
const DUEL = [{ skill: 0.3, name: 'the novice' }, { skill: 0.5, name: 'the regular' }, { skill: 0.75, name: 'the ace' }];
const m14 = {
  id: 'm14', index: 14, pack: 2, name: 'Duel', tagline: 'Three hunters, one at a time, over the lake',
  conditions: 'clear', pads: ['pad-f', 'pad-c'], sites: [], airframes: 4, grace: 4, skill: 0.5,
  elite: false, straggle: false, escalate: false, adaptive: { min: 1, max: 1, groups: false },
  par: { time: 240 }, limit: 600,
  rateTime: M => ({ label: 'Duel', frac: (M.vars.roundT || []).reduce((a, t) => a + Math.max(0, Math.min(1, 1 - (t - 25) / 80)), 0) / 3, tip: 'Shorter rounds: make the hunter overshoot in a tight turn, then ram it while it climbs back.' }),
  stat: M => `${(M.vars.roundT || []).length}/3 down`,
  medalPoints: [4700, 4900],          // from the 6-seed honest-pilot matrix (round: content pack)
  tips: {
    airframes: 'A hunter commits in a straight line: break hard sideways as it closes, then ram it from behind as it overshoots.',
    arena: 'Stay over the lake: the duel is in the open air, within 900 m of the lake centre.',
  },
  rules: { win: 'down three hunters, one after another', lose: ['all four airframes lost'], length: '3 to 8 minutes' },
  briefing: [
    'Open air over Lake Marrow, nothing but you and a hunter. Three of them, one at a time, each sharper than the last: the novice, the regular and the ace.',
    'A hunter commits to a straight run when it locks on. Break hard sideways as it closes and it overshoots; ram it while it climbs back round. Stay over the lake: the arena is open water, with room to turn.',
  ],
  objectives: [
    { id: 'ladder', text: 'Down three hunters', kind: 'primary', total: 3 },
    { id: 'noloss', text: 'Lose no airframe', kind: 'bonus' },
    { id: 'ace', text: 'Down the ace inside 60 s', kind: 'bonus' },
    { id: 'tether', text: 'Down the tether pair', kind: 'bonus', total: 2 },
  ],
  outro: 'Three for three. The lake is yours.',
  prelaunch(M) { M.say('Needle, Hearth. The arena is the lake. One at a time. Take off when ready.'); },
  setup(M) { M.vars.round = 0; M.vars.roundT = []; },
  on: {
    takeoff: M => { if (!M.vars.round) { M.marker('arena', 'waypoint', lakeCentre(M), 'ARENA', { radius: 900 }); M.after(6, M2 => duelRound(M2)); M.vars.round = -1; } },
    'player:destroyed': M => { if (M.isOpen('noloss')) M.failObjective('noloss'); },
    'enemy:killed'(M, p) {
      if (p.enemy?.tag === 'teth' && !notKill(p)) { M.vars.teth = (M.vars.teth || 0) + 1; M.progress('tether', M.vars.teth, 2); }
      if (p.enemy?.tag !== 'duel' || notKill(p)) return;
      const i = M.vars.round - 1, t = M.flightTime - M.vars.roundStart;
      M.vars.roundT.push(t); M.progress('ladder', i + 1, 3);
      if (i === 2) { if (t <= 60) M.done('ace'); else M.failObjective('ace'); return; }
      M.say(`${DUEL[i].name[4].toUpperCase()}${DUEL[i].name.slice(5)} is down in ${Math.round(t)} s. Next one in fifteen.`, 'good');
      if (i === 1) {
        // an intermission: a tether pair crosses the lake. Optional: cut the link, then take both.
        const c = lakeCentre(M);
        M.spawn({ type: 'tether', count: 1, pos: v(c.x - 450, WATER_LEVEL + 45, c.z), target: 'relay', tag: 'teth', skill: 0.4, fixed: true,
          onSpawn(M2, e) { if (e.partner) { e.partner.tag = 'teth'; M2.vars.tethWing = e.partner; } } });
        M.say('Tether pair crossing the lake. Optional: wait for the link to drop, then ram.', 'info');
      }
      M.after(15, M2 => duelRound(M2));
    },
  },
  update(M, dt) {
    const p = M.player, c = lakeCentre(M);
    if (!p || p.state !== 'flying' || M.vars.round < 1) { M.vars.out = 0; return; }
    const out = Math.hypot(p.pos.x - c.x, p.pos.z - c.z) > 900;
    M.vars.out = out ? (M.vars.out || 0) + dt : 0;
    if (out && M.vars.out > 4 && !M.vars.outSaid) { M.vars.outSaid = true; M.say('Out of the arena! Back over the lake.', 'warn'); }
    if (!out) M.vars.outSaid = false;
  },
  phases: [
    { id: 'duel', name: 'Duel', straggle: false, done: M => (M.vars.roundT || []).length >= 3 },
  ],
  finalize(M, ok) { M.despawn('teth'); if (M.vars.tethWing?.alive) M.game.enemies?.kill?.(M.vars.tethWing, 'despawn'); if (!ok) return; M.done('ladder'); if (M.isOpen('noloss') && M.losses === 0) M.done('noloss'); },
};
function lakeCentre(M) { const l = M.landmark('lake'); return l ? v(l.x, WATER_LEVEL, l.z) : v(420, WATER_LEVEL, 820); }
function duelRound(M) {
  const i = M.vars.round = (M.vars.round > 0 ? M.vars.round : 0) + 1;
  if (i > 3) return;
  const d = DUEL[i - 1], c = lakeCentre(M), a = M.range(0, Math.PI * 2);
  M.vars.roundStart = M.flightTime;
  M.spawn({ type: 'hunter', count: 1, pos: v(c.x + Math.cos(a) * 500, WATER_LEVEL + 90, c.z + Math.sin(a) * 500), tag: 'duel', fixed: true, skill: d.skill,
    // reduced threat: the same hunter, 15 % slower (a slower hunter overshoots less, so skill stays)
    onSpawn(M2, e) { if (M2.assist && e.def) e.def = { ...e.def, speed: (e.def.speed ?? 30) * 0.85 }; M2.marker('duel', 'threat', e.pos, d.name.slice(4).toUpperCase(), { follow: e }); } });
  M.say(i === 1 ? 'Round one: the novice. Make it miss, then take it.' : i === 2 ? 'Round two: the regular. It turns tighter.' : 'Round three: the ace. It reads you. Good luck.', 'warn');
}

registerMissions(PACK2, [m9, m10, m11, m12, m13, m14]);
