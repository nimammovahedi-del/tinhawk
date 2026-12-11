// Enemy and bomb meshes. One merged geometry per type (cached), three shared materials,
// so each enemy costs a single Mesh with at most 3 draw groups. Nose points toward +Z.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Shared materials: 0 = body, 1 = glow/accent, 2 = rotor disc, 3 = secondary body (lighter panels)
export const ENEMY_MATERIALS = {
  body: new THREE.MeshStandardMaterial({ color: '#2b2f3a', roughness: 0.85, metalness: 0.1, flatShading: true }),
  glow: new THREE.MeshBasicMaterial({ color: '#ff4433', toneMapped: false }),
  rotor: new THREE.MeshBasicMaterial({ color: '#2b2f3a', transparent: true, opacity: 0.34, side: THREE.DoubleSide, depthWrite: false }),
  panel: new THREE.MeshStandardMaterial({ color: '#4a5060', roughness: 0.8, metalness: 0.15, flatShading: true }),
};
const MATS = [ENEMY_MATERIALS.body, ENEMY_MATERIALS.glow, ENEMY_MATERIALS.rotor, ENEMY_MATERIALS.panel];

/** Re-colour all enemies for an art theme: { enemy, enemyPanel, enemyLight, enemyRotor }. */
export function setEnemyTheme(t = {}) {
  if (t.enemy) ENEMY_MATERIALS.body.color.set(t.enemy);
  if (t.enemyPanel) ENEMY_MATERIALS.panel.color.set(t.enemyPanel);
  if (t.enemyLight) ENEMY_MATERIALS.glow.color.set(t.enemyLight);
  ENEMY_MATERIALS.rotor.color.set(t.enemyRotor || t.enemy || '#2b2f3a');
  if (t.enemyRotorOpacity != null) ENEMY_MATERIALS.rotor.opacity = t.enemyRotorOpacity;
}

// ---- tiny geometry builder ----
class Builder {
  constructor() { this.parts = [[], [], [], []]; this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.e = new THREE.Euler(); }
  add(geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    this.m.compose(new THREE.Vector3(x, y, z), this.q.setFromEuler(this.e.set(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));
    g.applyMatrix4(this.m);
    this.parts[mat].push(g);
    return this;
  }
  build(scale = 1) {
    const used = [], mats = [];
    this.parts.forEach((list, i) => { if (list.length) { used.push(mergeGeometries(list, false)); mats.push(MATS[i]); } });
    const geo = mergeGeometries(used, true);
    geo.scale(scale, scale, scale);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return { geo, mats };
  }
}
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const cyl = (rt, rb, h, n = 8) => new THREE.CylinderGeometry(rt, rb, h, n);
const disc = (r, n = 14) => new THREE.CircleGeometry(r, n);
const ico = (r, d = 0) => new THREE.IcosahedronGeometry(r, d);
const cone = (r, h, n = 6) => new THREE.ConeGeometry(r, h, n);
const HALF_PI = Math.PI / 2;

function multirotor(b, arms, reach, rotorR, bodyW, bodyH, bodyL) {
  b.add(box(bodyW, bodyH, bodyL), 0);
  b.add(box(bodyW * 0.7, bodyH * 0.5, bodyL * 0.6), 3, 0, bodyH * 0.6, -bodyL * 0.05);
  for (let k = 0; k < arms; k++) {
    const a = (k + 0.5) / arms * Math.PI * 2, x = Math.sin(a) * reach, z = Math.cos(a) * reach;
    b.add(box(0.22, 0.18, reach), 0, x / 2, 0, z / 2, 0, a, 0);
    b.add(cyl(0.26, 0.3, 0.5, 6), 3, x, 0.2, z);
    b.add(disc(rotorR), 2, x, 0.5, z, -HALF_PI, 0, 0);
  }
}

const BUILDERS = {
  scout() {
    const b = new Builder();
    multirotor(b, 4, 1.9, 1.15, 1.1, 0.42, 2.2);
    b.add(cone(0.5, 1.1, 5), 0, 0, 0, 1.5, HALF_PI, 0, 0);          // nose
    b.add(ico(0.3), 1, 0, -0.08, 1.95);                              // eye
    b.add(box(0.1, 0.7, 0.9), 3, 0, 0.5, -1.0);                      // tail fin
    return b.build(0.72);
  },
  kamikaze() {
    const b = new Builder();
    const sh = new THREE.Shape(); sh.moveTo(0, 2.7); sh.lineTo(2.9, -1.6); sh.lineTo(0.55, -1.1); sh.lineTo(0, -1.5); sh.lineTo(-0.55, -1.1); sh.lineTo(-2.9, -1.6); sh.closePath();
    const wing = new THREE.ExtrudeGeometry(sh, { depth: 0.22, bevelEnabled: false }); wing.translate(0, 0, -0.11);
    b.add(wing, 0, 0, 0, 0, HALF_PI, 0, 0);
    b.add(cone(0.46, 4.4, 6), 3, 0, 0.12, 0.5, HALF_PI, 0, 0);       // fuselage
    b.add(box(0.12, 1.1, 1.1), 0, 0, 0.62, -1.15);                   // fin
    b.add(box(0.1, 0.5, 0.8), 0, 2.6, 0.2, -1.4); b.add(box(0.1, 0.5, 0.8), 0, -2.6, 0.2, -1.4); // winglets
    b.add(ico(0.32), 1, 0, 0.14, 2.7);                               // warhead light
    b.add(cyl(0.3, 0.2, 0.3, 6), 1, 0, 0.12, -1.72, HALF_PI, 0, 0);  // engine glow
    b.add(disc(0.75, 10), 2, 0, 0.12, -1.9, 0, 0, 0);                // pusher prop
    return b.build(0.7);
  },
  bomber() {
    const b = new Builder();
    multirotor(b, 6, 2.9, 1.3, 2.0, 0.8, 3.0);
    b.add(box(1.5, 0.7, 2.2), 3, 0, -0.7, 0);                        // bomb bay
    for (const x of [-0.45, 0.45]) b.add(cyl(0.3, 0.3, 1.5, 6), 0, x, -1.2, 0, HALF_PI, 0, 0);
    b.add(ico(0.36), 1, 0, -0.1, 1.6);
    b.add(box(1.6, 0.12, 0.12), 1, 0, -1.05, 1.1);                   // bay strip light
    for (const x of [-1.1, 1.1]) b.add(box(0.14, 1.3, 0.14), 0, x, -0.9, 0.6, 0.3, 0, 0); // skids
    return b.build(0.78);
  },
  splitter() {
    const b = new Builder();
    b.add(ico(1.7, 1), 0, 0, 0, 0, 0, 0, 0, 1, 0.82, 1.15);          // bulbous core
    b.add(new THREE.TorusGeometry(2.0, 0.16, 5, 16), 3, 0, 0, 0, HALF_PI, 0, 0);
    for (let k = 0; k < 4; k++) {                                     // four clamped swarmlets
      const a = k * HALF_PI + Math.PI / 4, x = Math.sin(a) * 2.0, z = Math.cos(a) * 2.0;
      b.add(box(0.7, 0.3, 0.9), 3, x, 0.05, z, 0, a, 0);
      b.add(ico(0.2), 1, x * 1.18, 0.05, z * 1.18);
      b.add(disc(0.85, 10), 2, x, 0.4, z, -HALF_PI, 0, 0);
    }
    b.add(ico(0.42), 1, 0, -0.1, 1.9);
    b.add(box(0.2, 0.2, 2.6), 1, 0, 1.38, 0);                        // seam light
    return b.build(1.0);
  },
  swarmlet() {
    const b = new Builder();
    multirotor(b, 4, 1.1, 0.75, 0.6, 0.28, 1.0);
    b.add(ico(0.24), 1, 0, 0, 0.6);
    return b.build(0.62);
  },
  carrier() {
    const b = new Builder();
    b.add(ico(6, 1), 0, 0, 0, 0, 0, 0, 0, 1.25, 0.6, 2.6);           // main hull (ellipsoid)
    b.add(ico(4.2, 1), 3, 0, 2.2, -1, 0, 0, 0, 1.0, 0.5, 2.0);       // dorsal
    b.add(box(22, 0.5, 5), 0, 0, -0.6, 6);                            // forward pylon wing
    b.add(box(22, 0.5, 5), 0, 0, -0.6, -6);                           // aft pylon wing
    b.add(box(0.6, 5, 6), 3, 0, 4, -11);                              // tail fin
    b.add(box(9, 0.4, 3.5), 3, 0, 2.6, -12);                          // tailplane
    b.add(box(4.5, 1.2, 14), 3, 0, -3.4, 0);                          // launch bay
    b.add(box(3.6, 0.3, 12), 1, 0, -4.05, 0);                         // bay glow
    b.add(ico(1.1), 1, 0, 0.4, 15.2);                                 // eye
    for (const x of [-3.2, 3.2]) b.add(box(0.25, 0.25, 22), 1, x * 1.9, 0.3, 0);  // side running lights
    return b.build(1.0);
  },
  carrierPod() {
    const b = new Builder();
    b.add(cyl(1.9, 1.9, 1.6, 10), 0, 0, 0, 0);                        // duct
    b.add(cyl(1.3, 1.3, 1.7, 10), 3, 0, 0, 0);
    b.add(disc(1.75, 14), 2, 0, 0.9, 0, -HALF_PI, 0, 0);
    b.add(new THREE.TorusGeometry(1.95, 0.14, 5, 14), 1, 0, 0.5, 0, HALF_PI, 0, 0);  // glow ring = weak point cue
    b.add(ico(0.6), 1, 0, -1.0, 0);
    return b.build(1.25);
  },
  bomb() {
    const b = new Builder();
    b.add(cyl(0.38, 0.38, 1.3, 7), 0, 0, 0, 0, HALF_PI, 0, 0);
    b.add(cone(0.38, 0.6, 7), 0, 0, 0, 0.95, HALF_PI, 0, 0);
    b.add(box(1.0, 0.06, 0.5), 3, 0, 0, -0.75); b.add(box(0.06, 1.0, 0.5), 3, 0, 0, -0.75);
    b.add(ico(0.2), 1, 0, 0, 1.25);
    return b.build(1.3);
  },
};
const ALIASES = { pod: 'carrierPod', carrier_pod: 'carrierPod', boss: 'carrier', mothership: 'carrier', swarm: 'swarmlet' };
const cache = new Map();

function getModel(typeId) {
  const key = BUILDERS[typeId] ? typeId : (ALIASES[typeId] || 'scout');
  if (!cache.has(key)) cache.set(key, BUILDERS[key]());
  return cache.get(key);
}

/** Mesh for an enemy type. Geometry and materials are shared: do not dispose or mutate them. */
export function createEnemyMesh(typeId) {
  const { geo, mats } = getModel(typeId);
  const mesh = new THREE.Mesh(geo, mats);
  mesh.name = `enemy:${typeId}`;
  mesh.userData.spin = Math.random() * 10;
  return mesh;
}

export function createBombMesh() {
  const { geo, mats } = getModel('bomb');
  const mesh = new THREE.Mesh(geo, mats);
  mesh.name = 'bomb';
  return mesh;
}

/** Visual bounding radius of a type's model (for sanity checks against collision radii). */
export function modelRadius(typeId) { return getModel(typeId).geo.boundingSphere.radius; }
