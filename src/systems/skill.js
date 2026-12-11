// Piloting skill bonuses. Watches the flight and emits `skill:bonus { kind, points, label, pos, reward }`.
// The score module adds the points; this module never touches the score itself. Skill pays in resources too:
//   lowpass / underbridge / threadgap / gorgerun   refill the boost meter (boostRefill)
//   diveram / headon / highg / boostram            extend the combo (score.extendCombo?.(s) if it exists,
//                                                  and `reward.combo` in the payload for the score module)
//   butter                                         a faster pit stop (player.pitMult, set by the player)
// Firm thresholds and a cooldown per kind and place stop farming.
//
// Kinds: lowpass, underbridge, threadgap, gorgerun, diveram, headon, boostram, highg, butter, chain.
// skill.stats = { counts per kind..., points, bonuses, bestChain } for the current run.
import * as THREE from 'three';
import { registerTuning, TUNING } from '../config.js';
import { DEG } from '../core/math.js';
import { LAYOUT } from '../world/layout.js';
import { GORGE, gorgeDist, gorgeFloorAt } from '../world/terrain.js';

export const SKILL = registerTuning('skill', {
  cooldown: 7,             // s per kind and place
  placeCell: 160,          // m, size of a "place" for the cooldown
  lowpassAgl: 4, lowpassTime: 2, lowpassSpeed: 30, lowpassPoints: 150,
  underbridgePoints: 300,
  threadGap: 12,           // m max gap between two solid things to count as threading it
  threadSpeed: 15, threadPoints: 200,
  gorgeLength: 850,        // m of the gorge to run
  gorgeWidth: 70,          // m from the floor centreline you may stray
  gorgeHeight: 90,         // m above the floor (below the rims)
  gorgeSpeed: 25,          // m/s you must keep (short dips under gorgeGrace are forgiven)
  gorgeGrace: 1.0,
  gorgePoints: 800,
  diveAngleDeg: 35, diveSpeed: 45, divePoints: 200,
  headonDot: -0.7, headonEnemySpeed: 8, headonPoints: 150,
  boostramPoints: 80,
  highgAcroG: 6, highgAcroTime: 0.5,      // acro: 6 g held half a second
  highgAngleG: 4.2, highgAngleTime: 0.6,  // angle (assisted): 4.2 g held 0.6 s (a saturated angle-mode turn peaks near 4.6 g)
  highgAngleSpeed: 45, highgAngleTurnDeg: 120,   // ... and at 45 m/s or more, or with 120 deg of heading change while loaded
  highgWindow: 2.5, highgPoints: 150,
  butterPoints: 100,
  chainWindow: 5, chainMin: 3, chainPoints: 60, chainMaxMult: 5,   // chain pays chainPoints x min(n - 2, chainMaxMult)
  repeatDecay: 0.6,        // each repeat of a place bonus in a run pays this much of the last (and refills less boost)
  repeatFloor: 0.1,
  takeoffQuiet: 5,         // s after takeoff with no low pass / thread the gap (the climb-out is not a trick)
  acroMult: 1.5,           // every bonus pays more in acro
  homecomingMult: 3,       // a butter landing when the mission asks you to land
  boostRefill: 0.2,        // boost meter fraction for the flying bonuses
  comboExtend: 2,          // s the ram bonuses add to the combo timer
}, {
  cooldown: { min: 0, max: 30, step: 0.5 }, placeCell: { min: 20, max: 1000, step: 10 },
  lowpassAgl: { min: 1, max: 20, step: 0.5 }, lowpassTime: { min: 0.2, max: 10, step: 0.1 }, lowpassSpeed: { min: 5, max: 80, step: 1 }, lowpassPoints: { min: 0, max: 2000, step: 10 },
  underbridgePoints: { min: 0, max: 3000, step: 10 },
  threadGap: { min: 2, max: 40, step: 0.5 }, threadSpeed: { min: 0, max: 60, step: 1 }, threadPoints: { min: 0, max: 2000, step: 10 },
  gorgeLength: { min: 100, max: 2000, step: 10 }, gorgeWidth: { min: 10, max: 200, step: 1 }, gorgeHeight: { min: 10, max: 300, step: 5 },
  gorgeSpeed: { min: 0, max: 60, step: 1 }, gorgeGrace: { min: 0, max: 5, step: 0.1 }, gorgePoints: { min: 0, max: 5000, step: 50 },
  diveAngleDeg: { min: 5, max: 85, step: 1 }, diveSpeed: { min: 10, max: 90, step: 1 }, divePoints: { min: 0, max: 2000, step: 10 },
  headonDot: { min: -1, max: 0, step: 0.05 }, headonEnemySpeed: { min: 0, max: 40, step: 1 }, headonPoints: { min: 0, max: 2000, step: 10 },
  boostramPoints: { min: 0, max: 2000, step: 10 },
  highgAcroG: { min: 1.5, max: 8, step: 0.1 }, highgAcroTime: { min: 0.1, max: 3, step: 0.05 }, highgAngleG: { min: 1.5, max: 8, step: 0.1 }, highgAngleTime: { min: 0.1, max: 3, step: 0.05 }, highgAngleSpeed: { min: 0, max: 100, step: 1 }, highgAngleTurnDeg: { min: 0, max: 360, step: 5 }, highgWindow: { min: 0, max: 10, step: 0.1 }, highgPoints: { min: 0, max: 2000, step: 10 },
  butterPoints: { min: 0, max: 2000, step: 10 },
  chainWindow: { min: 1, max: 30, step: 0.5 }, chainMin: { min: 2, max: 10, step: 1 }, chainPoints: { min: 0, max: 1000, step: 10 }, chainMaxMult: { min: 1, max: 20, step: 1 },
  repeatDecay: { min: 0, max: 1, step: 0.05 }, repeatFloor: { min: 0, max: 1, step: 0.01 }, takeoffQuiet: { min: 0, max: 20, step: 0.5 },
  acroMult: { min: 1, max: 4, step: 0.05 }, homecomingMult: { min: 1, max: 10, step: 0.5 },
  boostRefill: { min: 0, max: 1, step: 0.01 }, comboExtend: { min: 0, max: 10, step: 0.1 },
});

export const SKILL_LABELS = {
  lowpass: 'LOW PASS', underbridge: 'UNDER THE BRIDGE', threadgap: 'THREAD THE GAP', gorgerun: 'GORGE RUN',
  diveram: 'DIVE RAM', headon: 'HEAD-ON', boostram: 'BOOST RAM', highg: 'HIGH-G RAM', butter: 'BUTTER LANDING', chain: 'CHAIN',
};
const KINDS = Object.keys(SKILL_LABELS);
const _r = { d: 0, s: 0 };
const _near = [];
const DECAYING = new Set(['underbridge', 'lowpass', 'threadgap', 'gorgerun', 'butter']);
const RAMS = new Set(['diveram', 'headon', 'boostram', 'highg']);
const _d = new THREE.Vector3();

export function createSkill(game) {
  const skill = { update, reset, stats: {}, recent: [], cooldowns: new Map() };
  let time = 0, lowT = 0, lowDone = false, highT = 0, highTurn = 0, highHdg = null, lastHighG = -99, chainLast = -99, chainCount = 0, chainKind = null, takeoffT = -99;
  const repeats = {};      // per kind count this run (decaying place bonuses)
  let gorge = null;      // { s0, sMax, dir, slowT }

  function resetStats() {
    const s = skill.stats;
    for (const k of KINDS) s[k] = 0;
    s.points = 0; s.bonuses = 0; s.bestChain = 0;
  }
  resetStats();

  const placeKey = (kind, pos) => {
    const c = SKILL.placeCell;
    return `${kind}:${Math.floor(pos.x / c)}:${Math.floor(pos.z / c)}`;
  };
  function ready(kind, pos) {
    const key = placeKey(kind, pos), t = skill.cooldowns.get(key);
    return t === undefined || time - t >= SKILL.cooldown;
  }

  /** Emit a bonus (respecting the per kind and place cooldown). Returns true when it fired. */
  function award(kind, points, pos, extra) {
    if (!ready(kind, pos)) return false;
    skill.cooldowns.set(placeKey(kind, pos), time);
    const p = game.player, f = p?.flight;
    const reward = {};
    // repeats of the same trick pay less and less this run
    let k = 1;
    if (DECAYING.has(kind)) { const n = repeats[kind] || 0; k = Math.max(SKILL.repeatFloor, Math.pow(SKILL.repeatDecay, n)); repeats[kind] = n + 1; }
    if (f?.mode === 'acro') k *= SKILL.acroMult;
    points = Math.round(points * k);
    if (kind === 'lowpass' || kind === 'underbridge' || kind === 'threadgap' || kind === 'gorgerun') {
      const refill = SKILL.boostRefill * Math.min(1, k);
      reward.boost = refill;
      if (f && typeof f.boostCharge === 'number') { f.boostCharge = Math.min(1, f.boostCharge + refill); f.boostLocked = false; }
    }
    if (kind === 'diveram' || kind === 'headon' || kind === 'highg' || kind === 'boostram') {
      reward.combo = SKILL.comboExtend;
      game.systems?.score?.extendCombo?.(SKILL.comboExtend);
    }
    if (kind === 'butter') reward.pit = TUNING.player?.butterPit ?? 1.4;
    skill.stats[kind]++; skill.stats.points += points; skill.stats.bonuses++;
    const label = extra?.label || SKILL_LABELS[kind];
    game.events.emit('skill:bonus', { kind, points, label, pos: pos.clone(), reward, ...(extra || {}) });
    if (kind !== 'chain') chain(kind, pos);
    return true;
  }

  // a chain grows with rams and with DIFFERENT tricks in quick succession (the same trick again does not)
  function chain(kind, pos) {
    if (time - chainLast > SKILL.chainWindow) { chainCount = 0; chainKind = null; }
    if (!RAMS.has(kind) && kind === chainKind) return;
    chainLast = time; chainCount++; chainKind = kind;
    skill.stats.bestChain = Math.max(skill.stats.bestChain, chainCount);
    if (chainCount >= SKILL.chainMin) {
      skill.cooldowns.delete(placeKey('chain', pos));
      const mult = Math.min(chainCount - 2, SKILL.chainMaxMult);
      award('chain', SKILL.chainPoints * mult, pos, { label: `CHAIN x${chainCount}`, count: chainCount });
    }
  }

  // ---- rams
  game.events.on('ram', ev => {
    if (!ev || !ev.killed) return;
    const p = game.player; if (!p?.vel) return;
    const pos = ev.pos || p.pos, v = p.vel, sp = v.length();
    // dive: steep and fast
    if (sp >= SKILL.diveSpeed && -v.y / Math.max(sp, 1e-3) >= Math.sin(SKILL.diveAngleDeg * DEG)) award('diveram', SKILL.divePoints, pos);
    // head-on: the enemy was flying at us
    const e = ev.enemy;
    if (e?.vel && sp > 5) {
      const es = e.vel.length();
      if (es >= SKILL.headonEnemySpeed && e.vel.dot(v) / (es * sp) <= SKILL.headonDot) award('headon', SKILL.headonPoints, pos);
    }
    if (ev.boosted) award('boostram', SKILL.boostramPoints, pos);
    if (time - lastHighG <= SKILL.highgWindow) award('highg', SKILL.highgPoints, pos);
  });
  // ---- landings
  game.events.on('player:landed', ev => {
    if (!ev?.butter || !ev.pad) return;
    // the mission asks for a landing (a 'land' marker): a butter landing there is a homecoming
    const home = !!game.mission?.markers?.some?.(m => m.kind === 'land');
    award('butter', SKILL.butterPoints * (home ? SKILL.homecomingMult : 1), ev.pos || game.player.pos, home ? { label: 'HOMECOMING' } : undefined);
  });
  game.events.on('player:takeoff', () => { takeoffT = time; });
  // touching a wall or the ground ends a gorge run
  game.events.on('player:damaged', () => { gorge = null; });

  function update(dt) {
    const p = game.player;
    if (!p) return;
    if (game.state && game.state !== 'playing') return;
    time += dt;
    const f = p.flight;
    if (p.state !== 'flying' || !f) { lowT = 0; highT = 0; highTurn = 0; highHdg = null; gorge = null; return; }
    const pos = p.pos, prev = p.prevPos || pos, speed = f.speed ?? p.speed ?? 0;

    // ---- low pass: fast and a few metres up for a while
    const agl = typeof f.aglHint === 'number' ? f.aglHint : pos.y - (game.world.heightAt?.(pos.x, pos.z) ?? 0);
    const quiet = time - takeoffT < SKILL.takeoffQuiet;
    if (f.groundHit) gorge = null;
    if (!quiet && agl < SKILL.lowpassAgl && speed >= SKILL.lowpassSpeed) {
      lowT += dt;
      if (lowT >= SKILL.lowpassTime && !lowDone) lowDone = award('lowpass', SKILL.lowpassPoints, pos) || true;
    } else { lowT = 0; lowDone = false; }

    // ---- high g: sustained load (pays off on the next ram within highgWindow)
    const acro = f.mode === 'acro';
    // angle mode: any hard mouse hold saturates near 4.6 g, so the load must come with real speed
    // (highgAngleSpeed) or a real turn (highgAngleTurnDeg of heading change while loaded)
    const v = p.vel || f.vel, hdg = v && (v.x * v.x + v.z * v.z) > 1 ? Math.atan2(-v.x, -v.z) : null;
    if ((f.gLoad ?? 1) >= (acro ? SKILL.highgAcroG : SKILL.highgAngleG)) {
      highT += dt;
      if (hdg !== null && highHdg !== null) { let d = hdg - highHdg; d -= 2 * Math.PI * Math.round(d / (2 * Math.PI)); highTurn += Math.abs(d); }
      const earned = acro || speed >= SKILL.highgAngleSpeed || highTurn >= SKILL.highgAngleTurnDeg * Math.PI / 180;
      if (highT >= (acro ? SKILL.highgAcroTime : SKILL.highgAngleTime) && earned) lastHighG = time;
    } else { highT = 0; highTurn = 0; }
    highHdg = hdg;

    // ---- under the bridge: cross the deck line below the deck, between the abutments
    const B = LAYOUT.bridge;
    if (B) {
      const ax = B.axis[0], az = B.axis[1];
      const s0 = (prev.x - B.x) * -az + (prev.z - B.z) * ax, s1 = (pos.x - B.x) * -az + (pos.z - B.z) * ax;   // across the deck
      if ((s0 < 0) !== (s1 < 0) && Math.abs(s1 - s0) < 60) {
        const along = (pos.x - B.x) * ax + (pos.z - B.z) * az;
        if (Math.abs(along) < B.length / 2 - 3 && pos.y < B.deckY - 0.3) award('underbridge', SKILL.underbridgePoints, pos);
      }
    }

    // ---- thread the gap: pass between two solid things close together
    if (!quiet && speed >= SKILL.threadSpeed) threadCheck(prev, pos);

    // ---- gorge run
    gorgeCheck(dt, pos, speed);
  }

  function threadCheck(prev, pos) {
    const n = gatherSolids(pos, SKILL.threadGap + 30);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = _near[i], b = _near[j];
      const dx = b.x - a.x, dz = b.z - a.z, dist = Math.hypot(dx, dz);
      const gap = dist - a.r - b.r;
      if (gap <= 1 || gap > SKILL.threadGap) continue;
      if (pos.y > Math.min(a.y1, b.y1) || pos.y < Math.max(a.y0, b.y0) - 1) continue;
      // did the step cross the segment between the two centres, inside the gap?
      if (segCross(prev.x, prev.z, pos.x, pos.z, a.x, a.z, b.x, b.z)) { award('threadgap', SKILL.threadPoints, pos); return; }
    }
  }
  function gatherSolids(pos, range) {
    let n = 0;
    const ob = game.world.obstacles;
    if (ob?.query) {
      const list = ob.query(pos.x, pos.z, range, skill._q || (skill._q = []));
      for (let i = 0; i < list.length && n < 24; i++) {
        const o = list[i];
        if (o.soft) continue;
        _near[n++] = slot(n - 1, o.x, o.z, o.r, o.y0 ?? -1e9, o.y1 ?? 1e9);
      }
    }
    const tg = game.world.targets || [];
    for (let i = 0; i < tg.length && n < 24; i++) {
      const t = tg[i];
      if (!t.alive || !t.pos || t.kind === 'bridge' || t.site === 'bridge') continue;   // real bridge shape is in obstacles
      const dx = t.pos.x - pos.x, dz = t.pos.z - pos.z, r = t.radius || 0;
      if (dx * dx + dz * dz > (range + r) * (range + r)) continue;
      _near[n++] = slot(n - 1, t.pos.x, t.pos.z, r, t.pos.y, t.pos.y + (t.height || 10));
    }
    return n;
  }
  const slots = [];
  function slot(i, x, z, r, y0, y1) { const s = slots[i] || (slots[i] = {}); s.x = x; s.z = z; s.r = r; s.y0 = y0; s.y1 = y1; return s; }

  function gorgeCheck(dt, pos, speed) {
    // cheap reject: the gorge is in the north-east
    const end = GORGE[GORGE.length - 1], start = GORGE[0];
    if (pos.x < Math.min(start[0], end[0]) - 150 || pos.z > Math.max(start[1], end[1]) + 150) { gorge = null; return; }
    gorgeDist(pos.x, pos.z, _r);
    const inside = _r.d < SKILL.gorgeWidth && pos.y < gorgeFloorAt(_r.s) + SKILL.gorgeHeight;
    if (!inside) { gorge = null; return; }
    if (!gorge) { gorge = { s0: _r.s, s: _r.s, slowT: 0 }; return; }
    gorge.slowT = speed < SKILL.gorgeSpeed ? gorge.slowT + dt : 0;
    if (gorge.slowT > SKILL.gorgeGrace) { gorge.s0 = _r.s; gorge.slowT = 0; }      // throttled back: start over
    gorge.s = _r.s;
    if (Math.abs(gorge.s - gorge.s0) >= SKILL.gorgeLength) {
      award('gorgerun', SKILL.gorgePoints, pos);
      gorge.s0 = _r.s;
    }
  }

  function reset() {
    resetStats();
    skill.cooldowns.clear();
    time = 0; lowT = 0; lowDone = false; highT = 0; highTurn = 0; highHdg = null; lastHighG = -99; chainLast = -99; chainCount = 0; chainKind = null; gorge = null; takeoffT = -99;
    for (const k in repeats) delete repeats[k];
  }

  return skill;
}

/** Do segments p0-p1 and q0-q1 (2D) cross? */
export function segCross(ax, az, bx, bz, cx, cz, dx, dz) {
  const d1 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx);
  const d2 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
  const d3 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const d4 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}
