// Shape helpers for the drone models (src/enemies/models.js and src/player/droneModels.js): lofted hulls, wings with a
// real airfoil section, tapered tubes between two points, turned (lathed) parts, blades, and chamfered boxes.
// Every helper returns a plain non-indexed BufferGeometry with position and normal only, wound outward, smooth over
// curves and sharp over real edges. Pure geometry: no browser globals, so Node tests can import it.
import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

const CREASE = 0.62;      // rad: edges sharper than this stay hard
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _q = new THREE.Quaternion(), _Y = new THREE.Vector3(0, 1, 0);

/** Triangles from a flat number list, wound so that the closed shape's volume is positive, with creased normals. */
export function solid(pos, crease = CREASE) {
  let vol = 0;
  for (let i = 0; i < pos.length; i += 9) {
    _a.set(pos[i], pos[i + 1], pos[i + 2]); _b.set(pos[i + 3], pos[i + 4], pos[i + 5]); _c.set(pos[i + 6], pos[i + 7], pos[i + 8]);
    vol += _a.dot(_b.cross(_c));
  }
  if (vol < 0) for (let i = 0; i < pos.length; i += 9) for (let k = 0; k < 3; k++) { const t = pos[i + 3 + k]; pos[i + 3 + k] = pos[i + 6 + k]; pos[i + 6 + k] = t; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  return finish(g, crease);
}
/** Any three.js geometry as a non-indexed position + normal one. crease 0 = faceted. */
export function finish(geo, crease = CREASE) {
  let g = geo.index ? geo.toNonIndexed() : geo;
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  if (crease > 0) g = toCreasedNormals(g, crease); else g.computeVertexNormals();
  return g;
}
/** The mirror image across the X = 0 plane (winding corrected). */
export function mirrored(geo) {
  const g = geo.clone();
  for (const name of ['position', 'normal']) {
    const a = g.attributes[name].array;
    for (let i = 0; i < a.length; i += 9) {
      a[i] = -a[i]; a[i + 3] = -a[i + 3]; a[i + 6] = -a[i + 6];
      for (let k = 0; k < 3; k++) { const t = a[i + 3 + k]; a[i + 3 + k] = a[i + 6 + k]; a[i + 6 + k] = t; }
    }
  }
  return g;
}

/** Skin a list of rings (each the same number of [x, y, z] points) and close both ends. */
function skin(rings, crease) {
  const pos = [], tri = (p, q, r) => pos.push(...p, ...q, ...r), n = rings[0].length;
  for (let i = 0; i < rings.length - 1; i++) for (let k = 0; k < n; k++) {
    const a = rings[i][k], b = rings[i][(k + 1) % n], c = rings[i + 1][k], d = rings[i + 1][(k + 1) % n];
    tri(a, c, b); tri(b, c, d);
  }
  for (const [ring, flip] of [[rings[0], false], [rings[rings.length - 1], true]]) {
    const m = [0, 0, 0];
    for (const p of ring) for (let k = 0; k < 3; k++) m[k] += p[k] / n;
    for (let k = 0; k < n; k++) { const p = ring[k], q = ring[(k + 1) % n]; if (flip) tri(m, q, p); else tri(m, p, q); }
  }
  // drop the slivers where a ring closes to a point
  const out = [];
  for (let i = 0; i < pos.length; i += 9) {
    _a.set(pos[i + 3] - pos[i], pos[i + 4] - pos[i + 1], pos[i + 5] - pos[i + 2]); _b.set(pos[i + 6] - pos[i], pos[i + 7] - pos[i + 1], pos[i + 8] - pos[i + 2]);
    if (_a.cross(_b).lengthSq() > 1e-16) for (let k = 0; k < 9; k++) out.push(pos[i + k]);
  }
  return solid(out, crease);
}

/**
 * A hull along Z from cross-sections [z, width, height, y = 0, n = 2]: n is the superellipse exponent of the section
 * (2 = oval, 4 = rounded box, 1.4 = nearly a diamond). `seg` points round each section.
 */
export function loft(sections, seg = 12, crease = CREASE) {
  return skin(sections.map(([z, w, h, y = 0, n = 2]) => {
    const ring = [];
    for (let k = 0; k < seg; k++) {
      const t = (k + 0.5) / seg * Math.PI * 2, c = Math.cos(t), s = Math.sin(t), e = 2 / n;
      ring.push([Math.sign(c) * Math.pow(Math.abs(c), e) * w / 2, y + Math.sign(s) * Math.pow(Math.abs(s), e) * h / 2, z]);
    }
    return ring;
  }), crease);
}

// airfoil section: [distance from the leading edge 0..1, height -1..1]
const FOIL = [[1, 0.04], [0.68, 0.6], [0.34, 1], [0.1, 0.72], [0, 0], [0.1, -0.42], [0.36, -0.6], [0.7, -0.32], [1, -0.04]];
/**
 * A wing (one side) from stations [x, y, zLeading, chord, thickness], root first: the chord runs back (-Z) from the
 * leading edge. For an upright fin pass `up: true`: the stations' x and y swap roles as the section's thickness axis.
 */
export function wing(stations, { up = false, crease = CREASE } = {}) {
  return skin(stations.map(([x, y, z, chord, t]) => FOIL.map(([u, v]) => (up ? [x + v * t / 2, y, z - u * chord] : [x, y + v * t / 2, z - u * chord]))), crease);
}

/**
 * A painted band round a wing or fin built from the same `stations`, between the fractions u0 and u1 of the way from its
 * first station to its last (by span): it follows the surface `lift` metres proud of it, so the two never flicker.
 */
export function wingBand(stations, u0, u1, { up = false, lift = 0.006 } = {}) {
  const ax = up ? 1 : 0, lo = stations[0][ax], hi = stations[stations.length - 1][ax];
  const at = u => {
    const s = lo + (hi - lo) * u;
    let i = 0; while (i < stations.length - 2 && (s - stations[i + 1][ax]) * Math.sign(hi - lo) > 0) i++;
    const a = stations[i], b = stations[i + 1], k = (s - a[ax]) / ((b[ax] - a[ax]) || 1), m = a.map((v, j) => v + (b[j] - v) * k);
    return [m[0], m[1], m[2] + lift, m[3] + lift * 2, m[4] + lift * 2.6];
  };
  const mids = stations.map(q => (q[ax] - lo) / ((hi - lo) || 1)).filter(u => u > u0 + 1e-3 && u < u1 - 1e-3);
  return wing([u0, ...mids, u1].map(at), { up });
}

/** A tapered tube (or, with n = 4, a bar) from p to q: radii r0 at p, r1 at q; `flat` squashes it vertically. */
export function tube(p, q, r0, r1 = r0, n = 6, flat = 1) {
  _a.set(...p); _b.set(...q); _c.subVectors(_b, _a);
  const len = _c.length(), g = new THREE.CylinderGeometry(r1, r0, len, n, 1);
  if (n === 4) g.rotateY(Math.PI / 4);
  // lay it along Z first so that `flat` always squashes the vertical, then turn it to the direction
  g.rotateX(Math.PI / 2); if (flat !== 1) g.scale(1, flat, 1);
  const m = new THREE.Matrix4(), z = _c.clone().normalize(), up = Math.abs(z.y) > 0.98 ? new THREE.Vector3(1, 0, 0) : _Y;
  const x = new THREE.Vector3().crossVectors(up, z).normalize(), y = new THREE.Vector3().crossVectors(z, x);
  m.makeBasis(x, y, z).setPosition(_a.add(_b).multiplyScalar(0.5));
  g.applyMatrix4(m);
  return finish(g, n <= 4 ? 0 : CREASE);
}

/** A turned part from [radius, height] points bottom to top, its axis along 'y' (default) or 'z' (height = +Z). */
export function lathe(points, seg = 12, axis = 'y', crease = CREASE) {
  const rings = points.map(([r, h]) => {
    const ring = [];
    for (let k = 0; k < seg; k++) { const t = k / seg * Math.PI * 2; ring.push(axis === 'z' ? [Math.cos(t) * r, Math.sin(t) * r, h] : [Math.cos(t) * r, h, Math.sin(t) * r]); }
    return ring;
  });
  return skin(rings, crease);
}
/** A hollow turned part (duct, cowl, ring): a closed [radius, height] profile swept round the axis. */
export function ring(profile, seg = 20, axis = 'y', crease = CREASE) {
  const pos = [], n = profile.length;
  const at = (k, i) => { const t = k / seg * Math.PI * 2, [r, h] = profile[i % n]; return axis === 'z' ? [Math.cos(t) * r, Math.sin(t) * r, h] : [Math.cos(t) * r, h, Math.sin(t) * r]; };
  for (let k = 0; k < seg; k++) for (let i = 0; i < n; i++) { const a = at(k, i), b = at(k + 1, i), c = at(k, i + 1), d = at(k + 1, i + 1); pos.push(...a, ...c, ...b, ...b, ...c, ...d); }
  return solid(pos, crease);
}

/** Box with chamfered edges (chamfer c, default 14 % of the smallest side). */
export function cbox(w, h, d, c = Math.min(w, h, d) * 0.14) {
  const x = w / 2, y = h / 2, z = d / 2;
  const sec = (zz, k) => [[x - k, y - c - k], [x - c - k, y - k], [-x + c + k, y - k], [-x + k, y - c - k], [-x + k, -y + c + k], [-x + c + k, -y + k], [x - c - k, -y + k], [x - k, -y + c + k]].map(([a, b]) => [a, b, zz]);
  return skin([sec(-z, c * 0.8), sec(-z + c, 0), sec(z - c, 0), sec(z, c * 0.8)], 0);
}
/** Plain box as a hard-edged part. */
export const box = (w, h, d) => finish(new THREE.BoxGeometry(w, h, d), 0);

/**
 * One propeller blade from the hub out along +X: tapered, twisted (pitch falls off toward the tip), with a rounded tip.
 * r = length, chord = widest chord, dir = +1 / -1 for the direction it turns.
 */
export function blade(r, chord, dir = 1, thick = chord * 0.12) {
  const st = [[0.08, 0.45, 0.62], [0.3, 1, 0.48], [0.62, 0.86, 0.32], [0.9, 0.58, 0.22], [1, 0.22, 0.18]];
  return skin(st.map(([u, c, tw]) => {
    const w = chord * c / 2, a = tw * dir, t = thick * (1 - 0.55 * u) / 2, cs = Math.cos(a), sn = Math.sin(a), x = u * r;
    return [[w, 0], [0, t], [-w, 0], [0, -t]].map(([z, y]) => [x, y * cs + z * sn, z * cs - y * sn]);
  }), 0.9);
}

/** Move, turn and scale a part; returns the same geometry. */
export function put(g, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, s = 1) {
  if (s !== 1) g.scale(s, s, s);
  if (rx || ry || rz) { _q.setFromEuler(new THREE.Euler(rx, ry, rz)); g.applyQuaternion(_q); }
  if (x || y || z) g.translate(x, y, z);
  return g;
}
