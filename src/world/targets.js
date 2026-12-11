// Defended structures ("targets"). Pure data generation (deterministic), no meshes.
// world/props.js builds the visuals from these; systems/defense.js owns hp changes.
import * as THREE from 'three';
import { mulberry32 } from '../core/math.js';
import { LAYOUT, MAP } from './layout.js';
import { heightAt } from './terrain.js';

/**
 * @typedef {Object} Target
 * @property {string} id            unique, e.g. "house-12", "plant-tower-1"
 * @property {'village'|'plant'|'relay'} site
 * @property {string} kind          house | church | watertower | coolingtower | hall | block | stack | tank | substation | mast | hut
 * @property {string} name          display name
 * @property {THREE.Vector3} pos    centre of the footprint at ground level
 * @property {number} radius        horizontal bounding radius (m)
 * @property {number} height        height above pos.y (m)
 * @property {number} hp
 * @property {number} maxHp
 * @property {boolean} alive
 * @property {number} weight        how attractive it is to enemy AI (relative)
 * @property {Object} dims          shape parameters for the mesh builder
 */

function make(id, site, kind, name, x, z, radius, height, hp, weight, dims = {}) {
  return { id, site, kind, name, pos: new THREE.Vector3(x, heightAt(x, z), z), radius, height, hp, maxHp: hp, alive: true, weight, dims };
}

/** Build the full list of targets. Deterministic for a given seed. */
export function createTargets(seed = 20261) {
  if (MAP.targets) return MAP.targets(make, mulberry32(MAP.seeds?.targets ?? seed), heightAt);     // a map with its own sites
  const rng = mulberry32(seed);
  const out = [];
  const V = LAYOUT.sites.village, P = LAYOUT.sites.plant, R = LAYOUT.sites.relay;

  // ---- village ----
  out.push(make('church', 'village', 'church', 'Chapel', V.x, V.z, 16, 34, 140, 2.2, { rotY: 0.35 }));
  out.push(make('watertower', 'village', 'watertower', 'Water tower', V.x - 78, V.z - 44, 8, 29, 70, 1.4, {}));
  const houses = [{ x: V.x, z: V.z, r: 22 }, { x: V.x - 78, z: V.z - 44, r: 14 }];
  let n = 0;
  for (let tries = 0; tries < 900 && n < 38; tries++) {
    const a = rng() * Math.PI * 2, r = 22 + Math.pow(rng(), 0.8) * (V.radius - 26);
    const x = V.x + Math.cos(a) * r * 1.12, z = V.z + Math.sin(a) * r * 0.86;
    if (houses.some(h => Math.hypot(h.x - x, h.z - z) < h.r + 9)) continue;
    houses.push({ x, z, r: 9 });
    const w = 9 + rng() * 6, d = 8 + rng() * 3, h = 5.5 + rng() * 3.5, roofH = 3.6 + rng() * 1.8;
    const rotY = 0.35 + Math.floor(rng() * 2) * Math.PI / 2 + (rng() - 0.5) * 0.25;
    n++;
    out.push(make(`house-${n}`, 'village', 'house', `House ${n}`, x, z, Math.hypot(w, d) / 2, h + roofH, 40, 1,
      { w, d, h, roofH, rotY, wall: Math.floor(rng() * 4), roof: Math.floor(rng() * 4) }));
  }

  // ---- power plant (local coords rotated by P.rot) ----
  const c = Math.cos(P.rot), s = Math.sin(P.rot);
  const L = (lx, lz) => [P.x + lx * c + lz * s, P.z - lx * s + lz * c];
  const plant = (id, kind, name, lx, lz, radius, height, hp, weight, dims) => {
    const [x, z] = L(lx, lz);
    out.push(make(id, 'plant', kind, name, x, z, radius, height, hp, weight, { rotY: P.rot, ...dims }));
  };
  plant('plant-tower-1', 'coolingtower', 'Cooling tower 1', -45, -30, 30, 96, 420, 3, {});
  plant('plant-tower-2', 'coolingtower', 'Cooling tower 2', 40, -42, 30, 96, 420, 3, {});
  plant('plant-hall', 'hall', 'Turbine hall', 0, 40, 40, 24, 320, 3, { w: 74, h: 24, d: 30 });
  plant('plant-block', 'block', 'Boiler house', 52, 42, 15, 34, 220, 2, { w: 22, h: 34, d: 20 });
  plant('plant-stack-1', 'stack', 'Stack 1', -56, 42, 4, 78, 130, 1.2, {});
  plant('plant-stack-2', 'stack', 'Stack 2', -70, 42, 4, 78, 130, 1.2, {});
  for (let k = 0; k < 3; k++) plant(`plant-tank-${k + 1}`, 'tank', `Fuel tank ${k + 1}`, 74 + (k % 2) * 4, -6 + k * 21, 9, 11, 110, 1.5, {});
  plant('plant-substation', 'substation', 'Substation', -15, 95, 28, 9, 240, 2.5, { w: 52, h: 9, d: 24 });

  // ---- relay hill ----
  out.push(make('relay-mast', 'relay', 'mast', 'Relay mast', R.x, R.z, 6, 62, 180, 2.5, {}));
  out.push(make('relay-hut', 'relay', 'hut', 'Relay hut', R.x - 16, R.z + 6, 6, 5, 60, 0.6, { w: 8, h: 5, d: 6, rotY: 0.2 }));

  return out;
}

/** Point enemy AI should aim for when attacking a target. */
export function targetAimPoint(t, out = new THREE.Vector3()) {
  return out.set(t.pos.x, t.pos.y + t.height * 0.6, t.pos.z);
}

/**
 * Extra defended structures that only some missions use (site ids outside village / plant / relay).
 * They always exist visually; world.enableSite(id) adds them to world.targets for a run.
 */
export function createExtraTargets() {
  if (MAP.extraTargets) return MAP.extraTargets(make);
  const out = [], B = LAYOUT.bridge;
  // the bridge is three spans; each is a short fat cylinder around the deck so dives and bombs register
  for (let k = -1; k <= 1; k++) {
    const x = B.x + B.axis[0] * k * 44, z = B.z + B.axis[1] * k * 44;
    const t = make(`bridge-${k + 2}`, 'bridge', 'bridge', ['West span', 'Centre span', 'East span'][k + 1], x, z, 23, 7, 260, 2,
      { rotY: B.rotY, span: k, len: 44, width: B.width, deckY: B.deckY, w: 44, h: 1.4, d: B.width });
    t.pos.y = B.deckY - 5;                                   // cylinder runs from under the deck to just above it
    out.push(t);
  }
  // Hollin Farm, the big farm by the west strip (site 'farms'): a spread-out second site for the western mission
  const F = LAYOUT.sites.farms, fr = 0.4, fc = Math.cos(fr), fs = Math.sin(fr);
  const farm = (id, kind, name, lx, lz, radius, height, hp, weight, dims) => {
    const x = F.x + lx * fc + lz * fs, z = F.z - lx * fs + lz * fc;
    out.push(make(id, 'farms', kind, name, x, z, radius, height, hp, weight, { rotY: fr, ...dims }));
  };
  farm('farm-house', 'farmhouse', 'Farmhouse', -34, 18, 9, 10, 70, 1.4, { w: 13, h: 6.5, d: 9, roofH: 3.6 });
  farm('farm-barn-1', 'barn', 'Great barn', 4, -16, 15, 12, 130, 2, { w: 26, h: 7, d: 14, roofH: 5 });
  farm('farm-barn-2', 'barn', 'Cattle barn', 40, 10, 13, 9, 110, 1.6, { w: 22, h: 5.5, d: 12, roofH: 3.6 });
  farm('farm-shed', 'shed', 'Machine shed', 2, 30, 11, 7, 90, 1.2, { w: 18, h: 5, d: 11, roofH: 2 });
  farm('farm-silo-1', 'silo', 'Silo 1', 30, -24, 4, 18, 70, 1, { r: 3.4, h: 16 });
  farm('farm-silo-2', 'silo', 'Silo 2', 38, -22, 4, 18, 70, 1, { r: 3.4, h: 16 });
  return out;
}

/** Launch pads with ground height filled in: the three home pads, then the forward sites. */
export function createPads() {
  return [...LAYOUT.pads, ...LAYOUT.forwardPads].map((p, i) => ({ ...p, forward: i >= LAYOUT.pads.length, pos: new THREE.Vector3(p.x, heightAt(p.x, p.z), p.z) }));
}
