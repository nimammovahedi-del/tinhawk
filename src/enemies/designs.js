// Shapes of the enemy drones and the bomb (materials, beacons and meshes: models.js). Nose toward +Z, +Y up, port side +X.
//
// Each design is a function that fills a Builder with parts and returns the merged model. One family look, so that
// thirteen makers' worth of silhouettes still read as one side:
//   hull      lofted or chamfered composite, matt, with staggered panel seams (style 'B'), lighter hatches ('P')
//   structure dark carbon tubes and trays ('C', 'D'), bare metal for motors, rails and armour edges ('M', 'DM')
//   motor     one turned bell on a clamp, the same at every size (Builder.motor)
//   eye       a dark glass ball in a metal collar with the theme's red glow inside (Builder.eye)
//   lamps     red to port, green to starboard, always seated in a housing on the airframe (Builder.nav)
//   paint     only where it means something: hazard bands on warheads, pale tail bars on the ones that fly in numbers
// All designs are fictional; several borrow the layout of a real class of drone (named in their comment).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ENEMY_TYPES } from './types.js';
import { loft, wing, wingBand, tube, lathe, ring, cbox, box, finish, mirrored } from '../core/geo.js';

const RED = '#ff2a1a', GREEN = '#36ff5a', WHITE = '#fff6e8', AMBER = '#ffa23a', CYAN = '#8fd8ff';
/** Paint colours for markings (weathered: nothing on these drones is clean). */
const PAINT = { hazard: '#b07a1e', pale: '#8f9490', red: '#7d2a1e', black: '#15171a' };
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
const HP = Math.PI / 2;

// surface styles: color = [panel (2 = painted), shade, metal], surf = [panel seams per metre, roughness, gloss]
const S = {
  B: [[0, 1, 0], [1, 0.62, 0]], P: [[1, 1, 0], [1, 0.55, 0.05]], D: [[0, 0.5, 0], [0, 0.8, 0]], DP: [[1, 0.6, 0], [0, 0.7, 0]],
  M: [[0, 1, 1], [0, 0.34, 0.35]], DM: [[0, 0.55, 1], [0, 0.42, 0.25]], C: [[0, 0.42, 0], [0, 0.42, 0.3]], G: [[0, 0.1, 1], [0, 0.08, 1]],
  B0: [[0, 1, 0], [0, 0.62, 0]], P0: [[1, 1, 0], [0, 0.55, 0.05]],      // as B and P without seams (small or curved parts)
};

function fill(g, name, size, values) {
  const n = g.attributes.position.count, a = new Float32Array(n * size);
  for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) a[i * size + k] = values[k];
  g.setAttribute(name, new THREE.BufferAttribute(a, size));
}
/** Fill the hull tint of a merged model (painted parts keep their own colour). */
export function tintGeometry(g, hex) {
  _c.set(hex);
  const t = g.attributes.aTint.array, c = g.attributes.color.array;
  for (let i = 0; i < t.length; i += 3) if (c[i] < 1.5) { t[i] = _c.r; t[i + 1] = _c.g; t[i + 2] = _c.b; }
}

class Builder {
  constructor(seams = 1) { this.seams = seams; this.bodyParts = []; this.lightParts = []; this.rotorParts = []; this.lights = []; this.smoke = []; this.extra = []; }
  _place(geo, x, y, z, rx, ry, rz, sx, sy, sz) {
    const g = geo.clone();
    _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s.set(sx, sy, sz));
    return g.applyMatrix4(_m);
  }
  _body(g, style) {
    const paint = PAINT[style], st = S[style] || S.B;
    fill(g, 'color', 3, paint ? [2, 1, 0] : st[0]);
    fill(g, 'aSurf', 3, paint ? [0, 0.6, 0.05] : [st[1][0] * this.seams, st[1][1], st[1][2]]);
    if (paint) _c.set(paint); else _c.setRGB(0, 0, 0);
    fill(g, 'aTint', 3, [_c.r, _c.g, _c.b]);
    this.bodyParts.push(g);
  }
  /** Hull part. style: a key of S, or of PAINT. */
  add(geo, style = 'B', x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
    this._body(this._place(geo, x, y, z, rx, ry, rz, sx, sy, sz), style);
    return this;
  }
  /** The part and its mirror image across the centre line. */
  pair(geo, style, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
    const g = this._place(geo, x, y, z, rx, ry, rz, sx, sy, sz), h = mirrored(g);
    this._body(g, style); this._body(h, style);
    return this;
  }
  /** Tapered tube between two points (see core/geo.js tube). */
  strut(p, q, r0, r1 = r0, style = 'C', n = 6, flat = 1) { this._body(tube(p, q, r0, r1, n, flat), style); return this; }
  struts(p, q, r0, r1 = r0, style = 'C', n = 6, flat = 1) {
    const g = tube(p, q, r0, r1, n, flat), h = mirrored(g);
    this._body(g, style); this._body(h, style); return this;
  }
  /** Emissive light. kind: 0 theme glow, 1 steady, 2 strobe, 3 engine, 4 pulse. halo: world size of the fx halo (0 = none). */
  light(geo, color, kind, phase, x, y, z, halo = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
    const g = this._place(geo, x, y, z, rx, ry, rz, sx, sy, sz);
    g.deleteAttribute('normal');
    _c.set(color);
    fill(g, 'color', 3, [_c.r, _c.g, _c.b]);
    fill(g, 'aLight', 2, [kind, phase]);
    this.lightParts.push(g);
    if (halo > 0) this.lights.push({ x, y, z, r: _c.r, g: _c.g, b: _c.b, kind, phase, size: halo });
    return this;
  }
  /** Rotor blur disc of radius r. axis 'y' = lifting rotor, 'z' = pusher / tractor prop; tilt = [rx, rz] off that axis. */
  rotor(r, x, y, z, spin = 1, axis = 'y', seg = 20, tilt = [0, 0]) {
    const g = new THREE.CircleGeometry(r, seg).toNonIndexed();
    if (axis === 'y') g.rotateX(-HP);
    if (tilt[0]) g.rotateX(tilt[0]); if (tilt[1]) g.rotateZ(tilt[1]);
    g.translate(x, y, z);
    const uv = g.attributes.uv, n = uv.count, a = new Float32Array(n * 3);
    const w = spin * (8.5 + ((x * 7.1 + z * 3.3) % 1.7));
    for (let i = 0; i < n; i++) { a[i * 3] = uv.getX(i); a[i * 3 + 1] = uv.getY(i); a[i * 3 + 2] = w; }
    g.deleteAttribute('uv'); g.deleteAttribute('normal');
    g.setAttribute('aRuv', new THREE.BufferAttribute(a, 3));
    this.rotorParts.push(g);
    return this;
  }
  smokeAt(x, y, z) { this.smoke.push(new THREE.Vector3(x, y, z)); return this; }

  // ---- the shared fittings
  /** Motor standing on (x, y, z): clamp, turned bell, prop hub; radius r. The disc sits at the returned height. */
  motor(x, y, z, r, seg = 10) {
    this.add(lathe([[r * 0.95, -r * 0.55], [r * 1.18, -r * 0.4], [r * 1.18, r * 0.1], [r * 0.8, r * 0.16]], seg), 'D', x, y, z);
    this.add(lathe([[r * 0.8, r * 0.14], [r, r * 0.32], [r, r * 1.0], [r * 0.72, r * 1.28], [r * 0.24, r * 1.32]], seg), 'M', x, y, z);
    this.add(lathe([[r * 0.26, r * 1.2], [r * 0.26, r * 1.75], [r * 0.06, r * 2.0]], 6), 'DM', x, y, z);
    return y + r * 1.62;
  }
  /** Arm from the hull point `from` out to (x, y, z) with a motor and rotor at the tip. */
  arm(from, x, y, z, rotorR, spin, { w = 0.1, mr = 0.17, style = 'C', flat = 0.8, n = 6, seg = 10 } = {}) {
    this.strut(from, [x, y - mr * 0.25, z], w, w * 0.72, style, n, flat);
    const h = this.motor(x, y, z, mr, seg);
    this.rotor(rotorR, x, h, z, spin);
    return this;
  }
  /** Sensor ball of radius r looking along +Z (pitched down by `down` rad), its red core lit by the theme glow. */
  eye(x, y, z, r, down = 0.25, halo = r * 2.2, color = RED, kind = 0) {
    const cy = Math.cos(down), sy = -Math.sin(down);
    this.add(SPHERE, 'G', x, y, z, 0, 0, 0, r);
    this.add(ring([[r * 0.98, -r * 0.1], [r * 1.16, -r * 0.1], [r * 1.12, r * 0.3], [r * 0.9, r * 0.3]], 12, 'z'), 'DM', x, y, z, down, 0, 0);
    this.light(DISC, color, kind, 0, x, y + sy * r * 0.93, z + cy * r * 0.93, halo, down, 0, 0, r * 0.52);
    return this;
  }
  /** Navigation lamp seated on a surface: a small housing with the lens standing out of it. */
  nav(x, y, z, color, s = 0.08, halo = 0.45, kind = 1, phase = 0) {
    this.add(NACELLE, 'D', x, y, z, 0, 0, 0, s * 1.25);
    this.light(DOT, color, kind, phase, x, y + s * 0.35, z + s * 0.35, halo, 0, 0, 0, s);
    return this;
  }
  /** Red to port (+X), green to starboard. */
  navs(x, y, z, s = 0.08, halo = 0.45) { return this.nav(x, y, z, RED, s, halo).nav(-x, y, z, GREEN, s, halo); }

  build(targetR = null) {
    const body = mergeGeometries(this.bodyParts, false);
    const light = this.lightParts.length ? mergeGeometries(this.lightParts, false) : null;
    const rotor = this.rotorParts.length ? mergeGeometries(this.rotorParts, false) : null;
    const all = [body, light, rotor].filter(Boolean);
    const reach = () => { let r = 0; for (const g of all) { const p = g.attributes.position; for (let i = 0; i < p.count; i++) r = Math.max(r, Math.hypot(p.getX(i), p.getY(i), p.getZ(i))); } return r; };
    // fit the whole model into a sphere of targetR (about the origin, which is the collision centre)
    const r = reach(), k = targetR && r > 0 ? targetR / r : 1;
    for (const g of all) { if (k !== 1) g.scale(k, k, k); g.computeBoundingSphere(); }
    for (const l of this.lights) { l.x *= k; l.y *= k; l.z *= k; l.size *= k; }
    for (const s of this.smoke) s.multiplyScalar(k);
    return { body, light, rotor, lights: this.lights, smoke: this.smoke.length ? this.smoke : [new THREE.Vector3()], radius: r * k, scale: k, extra: this.extra };
  }
}

const SPHERE = finish(new THREE.IcosahedronGeometry(1, 2), 1.2);
const DOT = finish(new THREE.IcosahedronGeometry(1, 1), 1.2);
const DISC = finish(new THREE.CylinderGeometry(1, 1, 0.12, 12).rotateX(HP));
const NACELLE = loft([[-1.6, 0.3, 0.3], [-0.5, 1.5, 1.2], [0.5, 1.7, 1.4], [1.1, 1, 0.8]], 8);
const cyl = (rt, rb, h, n = 10) => finish(new THREE.CylinderGeometry(rt, rb, h, n));
const torus = (R, t, rs = 6, ts = 20) => finish(new THREE.TorusGeometry(R, t, rs, ts), 1.2);

// Visual radii matched to the collision radius each type was drawn for: a new collision radius in types.js
// scales the model with it.
const FIT = { scout: [2.2, 1.6], kamikaze: [2.55, 2.0], bomber: [3.4, 3.2], splitter: [2.9, 2.8], swarmlet: [1.2, 1.0], carrierPod: [2.8, 2.6],
  jammer: [3.2, 2.4], hunter: [2.5, 1.8], courier: [2.6, 1.8], heavy: [4.2, 3.0], decoy: [3.3, 2.8], tether: [2.4, 1.9], runner: [2.5, 1.8],
  delta: [2.9, 2.3], screamer: [2.8, 2.0], lance: [2.7, 1.9], spotter: [3.3, 2.1], longbow: [4.8, 3.2], arrow: [1.5, 1.2] };
function fitRadius(type) {
  const f = FIT[type]; if (!f) return null;
  const r = ENEMY_TYPES[type]?.radius;
  return r ? f[0] * r / f[1] : f[0];
}
/** The swarmlet's hull: also what a splitter carries on its rim. */
const SWARM_BODY = loft([[-0.42, 0.2, 0.14, 0, 3], [-0.25, 0.42, 0.24, 0, 3], [0.12, 0.46, 0.26, 0, 2.6], [0.36, 0.26, 0.16], [0.46, 0.08, 0.06]], 12);

export const DESIGNS = {
  // scout: a light reconnaissance quad. Lofted pod, battery in a dorsal cradle, gimballed camera under the nose
  scout() {
    const b = new Builder();
    b.add(loft([[-0.95, 0.26, 0.16, 0.04], [-0.72, 0.56, 0.34, 0.03, 2.6], [-0.1, 0.8, 0.46, 0, 3], [0.5, 0.72, 0.42, 0, 2.8], [0.92, 0.42, 0.26, -0.03, 2.4], [1.12, 0.12, 0.08, -0.06]], 14), 'B');
    b.add(cbox(0.5, 0.2, 0.92, 0.05), 'P0', 0, 0.28, -0.14);                       // battery
    for (const z of [-0.38, 0.1]) b.add(box(0.54, 0.22, 0.07), 'D', 0, 0.285, z);  // its straps
    b.add(box(0.2, 0.06, 0.16), 'red', 0, 0.36, -0.14);                            // pull tab
    b.add(cbox(0.34, 0.1, 0.5, 0.03), 'D', 0, -0.25, 0.3);                         // gimbal plate
    b.struts([0.2, -0.24, 0.62], [0.2, -0.4, 0.66], 0.035, 0.03, 'DM', 4);
    b.eye(0, -0.42, 0.68, 0.17, 0.3, 0.4);
    b.add(loft([[-0.12, 0.05, 0.05], [0, 0.2, 0.1], [0.16, 0.05, 0.04]], 8), 'G', 0, 0.12, 0.86, 0.35);   // pilot camera
    b.struts([0.18, 0.12, -0.72], [0.3, 0.72, -1.02], 0.022, 0.012, 'D', 5);           // whip antennas
    b.pair(cbox(0.07, 0.05, 0.07, 0.015), 'DM', 0.3, 0.72, -1.02);
    for (const z of [0.36, -0.42]) {                                                // legs with skid feet
      b.struts([0.3, -0.12, z], [0.52, -0.56, z * 1.15], 0.035, 0.026, 'C', 5);
      b.pair(box(0.07, 0.05, 0.22), 'D', 0.525, -0.57, z * 1.15);
    }
    for (const [x, z, s] of [[1.15, 1.0, 1], [-1.15, 1.0, -1], [1.15, -1.0, -1], [-1.15, -1.0, 1]]) b.arm([x * 0.26, 0.02, z * 0.38], x, 0.05, z, 0.72, s, { w: 0.095, mr: 0.16 });
    b.navs(1.15, -0.1, 1.06, 0.07);
    b.nav(0, 0.16, -0.86, WHITE, 0.06, 0.7, 2, Math.random());
    b.smokeAt(0, 0.1, -0.2).smokeAt(1.1, 0.1, -1).smokeAt(-1.1, 0.1, 1);
    return b.build(fitRadius('scout'));
  },
  // kamikaze: a slim dive dart with canards, cropped wings set far back and a cruciform tail (steep divers: Harop class)
  kamikaze() {
    const b = new Builder();
    b.add(loft([[-1.85, 0.44, 0.44, 0.1], [-1.5, 0.62, 0.62, 0.1], [-0.4, 0.7, 0.7, 0.1], [1.1, 0.62, 0.62, 0.1], [1.75, 0.56, 0.56, 0.1]], 14), 'B');
    b.add(lathe([[0.3, 1.72], [0.315, 1.8], [0.315, 1.96], [0.29, 2.0]], 14, 'z'), 'hazard', 0, 0.1, 0);     // warhead band
    b.add(loft([[1.98, 0.56, 0.56, 0.1], [2.35, 0.44, 0.44, 0.1], [2.62, 0.26, 0.26, 0.1]], 14), 'P0');      // warhead
    b.add(loft([[-1.3, 0.1, 0.05, 0.42], [-0.9, 0.34, 0.2, 0.46], [0.5, 0.36, 0.22, 0.44], [1.2, 0.1, 0.05, 0.4]], 8), 'P');   // dorsal spine
    b.pair(wing([[0.2, 0.02, 0.35, 1.75, 0.16], [1.1, 0.05, -0.55, 0.95, 0.1], [2.05, 0.08, -1.2, 0.42, 0.05]]), 'B');         // main wing
    b.pair(wing([[1.14, 0.062, -1.36, 0.16, 0.05], [2.0, 0.08, -1.54, 0.1, 0.035]]), 'DP');                                   // elevons
    b.pair(wing([[0.2, 0.18, 1.5, 0.55, 0.07], [0.95, 0.22, 1.12, 0.24, 0.035]]), 'P0');                                       // canards
    const fin = [[0, 0.38, -0.75, 0.95, 0.09], [0, 1.0, -1.3, 0.42, 0.04]];
    b.add(wing(fin, { up: true }), 'B').add(wingBand(fin, 0.64, 0.82, { up: true }), 'red');                                     // fins
    b.add(wing([[0, -0.18, -0.95, 0.75, 0.08], [0, -0.6, -1.38, 0.36, 0.04]], { up: true }), 'B');
    b.pair(loft([[-1.75, 0.08, 0.08], [-1.5, 0.2, 0.22], [-1.2, 0.18, 0.2], [-1.05, 0.06, 0.06]], 8), 'DM', 0.36, 0.1, 0);       // engine cylinders
    b.add(lathe([[0.2, -1.84], [0.2, -1.98], [0.13, -2.08], [0.1, -2.3], [0.02, -2.4]], 10, 'z'), 'DM', 0, 0.1, 0);              // prop shaft and spinner
    b.rotor(0.74, 0, 0.1, -2.14, 1, 'z', 22);
    b.eye(0, 0.1, 2.62, 0.13, 0, 0.5);
    b.light(ring([[0.16, 0], [0.22, 0], [0.22, 0.05], [0.16, 0.05]], 12, 'z'), AMBER, 3, 0.3, 0, 0.1, -1.92, 0.9);
    b.navs(2.05, 0.09, -1.28, 0.06);
    b.nav(0, 1.02, -1.46, WHITE, 0.045, 0.6, 2, Math.random());
    b.smokeAt(0, 0.12, -1.7).smokeAt(0.8, 0.05, -0.6);
    return b.build(fitRadius('kamikaze'));
  },
  // bomber: a hexacopter freighter with open racks of six bombs between its skids (agricultural heavy-lift class)
  bomber() {
    const b = new Builder();
    b.add(loft([[-1.75, 0.9, 0.42, 0.06, 3], [-1.35, 1.5, 0.74, 0.03, 4], [0.9, 1.6, 0.8, 0, 4], [1.6, 1.24, 0.6, -0.04, 3.4], [2.05, 0.62, 0.32, -0.1, 2.6]], 16), 'B');
    b.pair(cbox(0.52, 0.34, 1.15, 0.07), 'P', 0.32, 0.5, -0.55);                    // twin packs
    b.pair(box(0.56, 0.36, 0.09), 'D', 0.32, 0.5, -0.82); b.pair(box(0.56, 0.36, 0.09), 'D', 0.32, 0.5, -0.28);
    b.add(cbox(0.9, 0.16, 0.7, 0.05), 'P', 0, 0.45, 0.62);                          // avionics hatch
    for (const k of [-1, 0, 1]) b.add(box(0.62, 0.03, 0.05), 'D', 0, 0.54, 0.62 + k * 0.16);
    b.add(lathe([[0.17, 0.5], [0.19, 0.54], [0.15, 0.62], [0.02, 0.64]], 10), 'M', 0, 0, 1.18);   // nav puck
    b.add(cbox(1.2, 0.14, 2.5, 0.04), 'D', 0, -0.46, 0);                            // bay tray
    for (const x of [-0.42, 0.42]) {                                               // racks, three bombs each
      b.add(cbox(0.12, 0.12, 2.35, 0.03), 'DM', x, -0.58, 0);
      for (const z of [-0.78, 0, 0.78]) {
        b.add(loft([[-0.34, 0.1, 0.1], [-0.2, 0.26, 0.26], [0.12, 0.34, 0.34], [0.32, 0.22, 0.22], [0.4, 0.06, 0.06]], 8), 'P0', x, -0.84, z);
        b.add(lathe([[0.165, -0.02], [0.18, 0], [0.18, 0.05], [0.165, 0.07]], 8, 'z'), 'hazard', x, -0.84, z + 0.04);
        b.add(box(0.36, 0.02, 0.12), 'D', x, -0.84, z - 0.3); b.add(box(0.02, 0.36, 0.12), 'D', x, -0.84, z - 0.3);
        b.add(box(0.06, 0.14, 0.2), 'DM', x, -0.67, z);
      }
    }
    for (const z of [0.95, -0.95]) b.struts([0.68, -0.32, z], [1.14, -1.2, z], 0.07, 0.05, 'C', 6);   // skids
    b.struts([1.16, -1.22, -1.5], [1.16, -1.22, 1.35], 0.06, 0.06, 'C', 6); b.struts([1.16, -1.22, 1.35], [1.13, -1.1, 1.62], 0.06, 0.04, 'C', 6);
    for (let k = 0; k < 6; k++) {
      const a = (k + 0.5) / 6 * Math.PI * 2, x = Math.sin(a) * 2.75, z = Math.cos(a) * 2.75, sp = k % 2 ? 1 : -1;
      b.arm([x * 0.24, 0.1, z * (Math.abs(z) > 1 ? 0.42 : 0)], x, 0.2, z, 1.15, sp, { w: 0.13, mr: 0.24, seg: 8 });
      b.add(lathe([[0.02, -0.5], [0.16, -0.46], [0.2, -0.36], [0.2, -0.16], [0.24, -0.1]], 8), 'M', x, 0.2, z);    // lower coaxial motor
      b.add(cbox(0.24, 0.12, 0.34, 0.03), 'P0', x * 0.62, 0.22, z * 0.62, 0, a, 0);                               // speed controller
    }
    b.light(box(1.0, 0.05, 0.05), RED, 0, 0, 0, -0.42, 1.27);                       // bay strip
    b.eye(0, -0.3, 1.86, 0.2, 0.35, 0.6);
    b.navs(2.75, 0.02, 0.3, 0.1, 0.6);
    b.nav(0, 0.42, -1.4, RED, 0.09, 1.1, 2, Math.random());
    b.nav(0, -0.56, -1.3, WHITE, 0.08, 0.9, 2, Math.random());
    b.smokeAt(0, 0.3, 0).smokeAt(2.4, 0.2, 1.4).smokeAt(-2.4, 0.2, -1.4);
    return b.build(fitRadius('bomber'));
  },
  // splitter: a saucer mothership with four real swarmlets clamped round its rim (the same bodies it releases)
  splitter() {
    const b = new Builder();
    b.add(lathe([[0.3, -0.92], [0.75, -0.8], [1.3, -0.42], [1.62, -0.1], [1.66, 0.04], [1.5, 0.2], [1.05, 0.5], [0.5, 0.68], [0.02, 0.72]], 24), 'B');
    b.add(lathe([[0.72, 0.58], [0.74, 0.7], [0.62, 0.82], [0.02, 0.86]], 16), 'P0');            // lid
    for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4 + Math.PI / 8; b.add(cbox(0.26, 0.05, 0.42, 0.015), 'D', Math.sin(a) * 1.12, 0.46, Math.cos(a) * 1.12, 0.42, a, 0, 1); }   // vents
    b.add(ring([[1.58, -0.14], [1.78, -0.12], [1.82, 0.02], [1.74, 0.1], [1.58, 0.12]], 28), 'DM');   // rim rail
    b.add(lathe([[0.2, -1.12], [0.42, -1.08], [0.5, -0.94], [0.34, -0.8]], 12), 'D');
    for (let k = 0; k < 4; k++) {
      const a = k * HP + Math.PI / 4, sn = Math.sin(a), cs = Math.cos(a), R = 2.08, x = sn * R, z = cs * R;
      b.strut([sn * 1.55, 0.02, cs * 1.55], [sn * 1.86, 0.06, cs * 1.86], 0.12, 0.08, 'DM', 4);       // clamp
      const at = (lx, lz) => [x + cs * lx + sn * lz, z - sn * lx + cs * lz];
      b.add(SWARM_BODY, 'P0', x, 0.12, z, 0, a, 0, 0.8);
      for (const t of [Math.PI / 3, -Math.PI / 3, Math.PI]) {
        const [mx, mz] = at(Math.sin(t) * 0.52, Math.cos(t) * 0.52);
        b.strut([x, 0.12, z], [mx, 0.14, mz], 0.05, 0.035, 'C', 4);
        b.add(cyl(0.07, 0.08, 0.14, 7), 'M', mx, 0.2, mz);
        b.rotor(0.36, mx, 0.29, mz, k % 2 ? 1 : -1, 'y', 14);
      }
      b.light(DOT, RED, 0, k * 0.25, ...(([ex, ez]) => [ex, 0.12, ez])(at(0, 0.32)), 0.35, 0, 0, 0, 0.07);
    }
    b.light(ring([[1.5, 0.19], [1.56, 0.19], [1.56, 0.25], [1.5, 0.25]], 32), RED, 0, 0, 0, 0, 0);   // seam that opens
    b.eye(0, -0.36, 1.36, 0.22, 0.2, 0.7);
    b.nav(0, 0.86, 0, WHITE, 0.09, 0.8, 2, Math.random());
    b.light(cyl(0.24, 0.24, 0.05, 12), RED, 4, 0, 0, -1.13, 0, 0.6);
    b.smokeAt(0, 0.4, 0).smokeAt(1.2, 0, 0);
    return b.build(fitRadius('splitter'));
  },
  // swarmlet: a palm-sized tricopter
  swarmlet() {
    const b = new Builder();
    b.add(SWARM_BODY, 'B0', 0, 0, 0.02);
    b.add(cbox(0.24, 0.13, 0.44, 0.03), 'P0', 0, 0.17, -0.06); b.add(box(0.26, 0.14, 0.05), 'D', 0, 0.172, -0.06);
    for (const a of [Math.PI / 3, -Math.PI / 3, Math.PI]) b.arm([Math.sin(a) * 0.18, 0, Math.cos(a) * 0.18], Math.sin(a) * 0.95, 0.04, Math.cos(a) * 0.95, 0.55, a > 0 ? 1 : -1, { w: 0.06, mr: 0.1, n: 5, seg: 8 });
    b.struts([0.12, 0.1, -0.26], [0.2, 0.46, -0.42], 0.014, 0.01, 'D', 4);
    b.eye(0, 0.0, 0.38, 0.1, 0.1, 0.4);
    b.nav(0, -0.04, -0.98, RED, 0.05, 0.3);
    return b.build(fitRadius('swarmlet'));
  },
  // the boss: a long lifting hull with stub wings out to four engine pods (separate enemies) and an open launch bay
  carrier() {
    const b = new Builder(0.42);
    const P = ENEMY_TYPES.carrier?.podOffsets || [[12.5, -0.6, 6], [-12.5, -0.6, 6], [12.5, -0.6, -6], [-12.5, -0.6, -6]];
    const HULL = [[-16.2, 4.2, 1.6, 1.0, 3], [-14.5, 7.4, 3.0, 0.7, 3], [-9, 12.2, 5.2, 0.2, 2.8], [-1, 14.2, 6.3, 0, 2.6], [6, 13.2, 5.9, 0, 2.6], [11, 10.2, 4.6, -0.1, 2.7], [14.6, 6.6, 3.0, -0.4, 2.8], [17.0, 3.0, 1.2, -0.8, 2.6]];
    const at = z => { let i = 0; while (i < HULL.length - 2 && z > HULL[i + 1][0]) i++; const p = HULL[i], q = HULL[i + 1], k = (z - p[0]) / (q[0] - p[0]); return p.map((v, j) => v + (q[j] - v) * k); };
    b.add(loft(HULL, 24), 'B');
    for (const z of [-12.2, -6.1, -0.6, 4.6, 9.4]) {                                // hull frames standing proud of the skin
      const f = at(z), g = at(z + 0.42);
      b.add(loft([f, g].map(([zz, w, h, y, n]) => [zz, w + 0.26, h + 0.26, y, n]), 24), 'DM');
    }
    b.add(loft([[-14.5, 1.2, 0.8, 3.0], [-12, 3.4, 2.0, 3.0, 3], [-3, 4.6, 2.4, 3.0, 3], [4, 3.8, 1.8, 3.0, 3], [8, 1.6, 0.7, 2.7]], 14), 'P');   // dorsal spine
    for (let i = 0; i < 6; i++) b.add(cbox(2.6, 0.22, 0.7, 0.08), 'D', 0, 4.2 - Math.abs(i - 2.2) * 0.04, -8.4 + i * 1.6, 0.18);      // spine vents
    b.pair(loft([[-4.6, 0.6, 0.5], [-3.6, 1.6, 1.5, 0, 3.4], [1.6, 1.9, 1.7, 0, 3.4], [2.4, 1.7, 1.5, 0, 3.4]], 12), 'P', 3.7, 2.7, -4.5);     // intakes
    b.pair(cbox(1.35, 1.15, 0.2, 0.06), 'D', 3.7, 2.7, -2.05);
    // launch bay: a dark well with rails and frames under the belly
    b.pair(cbox(0.7, 1.3, 14.6, 0.2), 'P', 2.75, -3.15, 0.5); b.add(cbox(5.0, 0.7, 14.2, 0.1), 'D', 0, -2.85, 0.5);
    for (let i = 0; i < 6; i++) b.add(cbox(5.0, 0.34, 0.34, 0.08), 'DM', 0, -3.62, -5.8 + i * 2.5);
    b.pair(cbox(0.2, 0.24, 13.6, 0.05), 'M', 1.1, -3.4, 0.5);
    b.add(cbox(6.2, 1.1, 1.2, 0.3), 'P', 0, -3.0, 8.2); b.add(cbox(6.2, 1.1, 1.0, 0.3), 'P', 0, -3.0, -7.2);
    b.add(cbox(6.4, 0.5, 2.6, 0.18), 'P', 0, 1.42, 13.0, 0.36);                     // brow over the eye bar
    b.pair(cbox(1.0, 1.0, 1.6, 0.25), 'DM', 2.9, -0.55, 14.6, 0, 0.5, 0);           // cheek sensors
    for (const [x, y, z] of P) {                                                   // pylons to the pod points
      const s = Math.sign(x), g = wing([[4.6, y + 0.35, z + 2.6, 5.4, 1.35], [8.2, y + 0.15, z + 1.7, 3.8, 0.9], [Math.abs(x) - 2.0, y, z + 1.3, 2.8, 0.62]]);
      b.add(s > 0 ? g : mirrored(g), 'B');
      const saddle = ring([[2.12, -0.5], [2.5, -0.45], [2.56, 0.1], [2.3, 0.42], [2.12, 0.42]], 24);  // collar round the pod
      b.add(saddle, 'DM', x, y, z);
      b.add(cbox(1.5, 0.3, 0.9, 0.08), 'P', x * 0.66, y + 0.72, z + 0.5);
      b.nav(x * 0.76, y + 0.78, z + 1.0, x > 0 ? RED : GREEN, 0.28, 2.2);
    }
    const tail = [[0, 0, 0, 6.4, 0.6], [0, 2.8, -1.6, 5.0, 0.45], [0, 6.2, -3.6, 3.2, 0.22]];                                             // canted tails
    b.pair(wing(tail, { up: true }), 'B', 2.9, 1.2, -9.6, 0, 0, -0.34).pair(wingBand(tail, 0.76, 0.87, { up: true, lift: 0.08 }), 'red', 2.9, 1.2, -9.6, 0, 0, -0.34);
    b.pair(wing([[2.4, 0, 0, 3.4, 0.5], [7.0, 0.5, -1.8, 1.8, 0.2]]), 'B', 0, 1.0, -12.4);                                                      // tailplane
    for (const x of [-2.5, 2.5]) {                                                 // aft engines
      b.add(ring([[0.8, -2.2], [1.02, -2.2], [1.36, -0.4], [1.3, 1.8], [0.9, 1.8]], 18, 'z'), 'DM', x, 0.4, -15.4);
      b.add(lathe([[0.1, -1.6], [0.42, -0.9], [0.5, 0]], 10, 'z'), 'D', x, 0.4, -15.4);
      b.light(ring([[0.5, 0], [0.84, 0], [0.84, 0.1], [0.5, 0.1]], 18, 'z'), AMBER, 3, x, x, 0.4, -16.6, 3.2);
      b.smokeAt(x, 0.4, -15);
    }
    for (let i = 0; i < 6; i++) { const z = -8.4 + i * 2.62, w = at(z)[1] / 2; b.pair(cbox(0.7, 1.15, 1.6, 0.12), 'P', w - 0.16, 0.35, z, 0, Math.atan2(at(z + 0.8)[1] - at(z - 0.8)[1], 3.2), 0.04); }   // flank hatches
    b.struts([1.0, 3.9, 3.4], [1.35, 6.5, 2.4], 0.09, 0.04, 'DM', 5);                                                                        // masts
    b.add(lathe([[0.5, 3.8], [0.9, 4.0], [0.9, 4.25], [0.3, 4.6], [0.02, 4.65]], 14), 'M', 0, -0.2, 5.6);                                       // radar dome
    b.light(box(3.4, 0.2, 12.4), RED, 0, 0, 0, -3.28, 0.5, 4);                        // bay glow
    b.light(box(4.0, 0.26, 1.2), RED, 0, 0, 0, 0.7, 14.8, 2.5, 0.2);                 // eye bar
    for (let i = 0; i < 6; i++) { const z = -9.4 + i * 3.5, x = at(z)[1] / 2 - 0.02; b.nav(x, -0.7, z, AMBER, 0.2, 1.2).nav(-x, -0.7, z, AMBER, 0.2, 1.2); }
    b.nav(0, 4.25, -1.6, RED, 0.3, 3.5, 2, 0.1);
    b.nav(0, -3.75, -7.2, RED, 0.3, 3.5, 2, 0.6);
    b.nav(1.35, 6.5, 2.4, WHITE, 0.2, 2.2, 2, 0.8).nav(-1.35, 6.5, 2.4, WHITE, 0.2, 2.2, 2, 0.8);
    b.nav(0, 1.9, -16.0, WHITE, 0.25, 3.0, 2, 0.35);
    b.smokeAt(0, 2, 0).smokeAt(5, 0, 6).smokeAt(-5, 0, -6);
    return b.build(null);
  },
  // ducted engine pod held in the collar of a carrier pylon: the weak point
  carrierPod() {
    const b = new Builder();
    b.add(ring([[1.66, -0.62], [1.92, -0.66], [2.06, -0.3], [2.08, 0.18], [1.96, 0.42], [1.8, 0.46], [1.66, 0.3]], 28), 'B0');   // cowl
    b.add(ring([[1.98, 0.02], [2.14, 0.04], [2.14, 0.2], [1.98, 0.22]], 28), 'P0');
    for (let k = 0; k < 6; k++) { const a = k * Math.PI / 3; b.strut([Math.sin(a) * 0.4, -0.2, Math.cos(a) * 0.4], [Math.sin(a) * 1.72, -0.3, Math.cos(a) * 1.72], 0.09, 0.07, 'D', 4); }   // stators
    b.add(lathe([[0.2, -1.95], [0.46, -1.75], [0.62, -1.2], [0.56, -0.5], [0.42, 0.12], [0.34, 0.36], [0.12, 0.62], [0.02, 0.64]], 16), 'B0');          // engine core
    b.add(ring([[0.5, -1.0], [0.68, -0.98], [0.68, -0.8], [0.5, -0.78]], 16), 'DM');
    for (let k = 0; k < 4; k++) { const a = k * HP + Math.PI / 4; b.strut([Math.sin(a) * 0.55, -1.2, Math.cos(a) * 0.55], [Math.sin(a) * 1.75, -0.58, Math.cos(a) * 1.75], 0.05, 0.05, 'DM', 5); }
    b.rotor(1.62, 0, 0.3, 0, 1, 'y', 28);
    b.light(ring([[2.04, -0.12], [2.12, -0.12], [2.12, -0.02], [2.04, -0.02]], 32), RED, 4, 0, 0, 0, 0);       // weak point cue
    b.light(DOT, RED, 0, 0, 0, -1.95, 0, 1.4, 0, 0, 0, 0.26);
    b.smokeAt(0, 0, 0);
    return b.build(fitRadius('carrierPod'));
  },
  // jammer: a hex hub on outriggers under an antenna farm, with an emitter bar that turns on top
  jammer() {
    const b = new Builder();
    b.add(lathe([[0.55, -0.42], [0.98, -0.26], [1.06, 0], [1.0, 0.24], [0.74, 0.44], [0.4, 0.56], [0.02, 0.58]], 6, 'y', 0.3), 'B');
    for (let k = 0; k < 6; k++) { const a = k * Math.PI / 3; b.add(cbox(0.5, 0.3, 0.07, 0.02), 'P0', Math.sin(a + Math.PI / 6) * 0.93, 0.0, Math.cos(a + Math.PI / 6) * 0.93, 0, a + Math.PI / 6, 0); }   // emitter panels
    b.add(lathe([[0.02, -0.72], [0.5, -0.66], [0.84, -0.86], [0.9, -0.92], [0.86, -0.96], [0.4, -0.82], [0.2, -1.1], [0.02, -1.12]], 18), 'P0');    // ventral dish and feed
    b.add(cyl(0.2, 0.3, 0.34, 8), 'D', 0, -0.52, 0);
    b.strut([0, 0.5, 0], [0, 2.2, 0], 0.055, 0.03, 'DM', 6);                          // mast with dipoles
    for (const [y, w] of [[1.42, 0.7], [1.72, 0.54], [1.98, 0.38]]) { b.add(cyl(0.022, 0.022, w * 2, 5), 'M', 0, y, 0, 0, 0, HP); b.add(cyl(0.022, 0.022, w * 1.3, 5), 'M', 0, y - 0.1, 0, HP, 0, 0); }
    for (const [x, z] of [[0.62, 0.42], [-0.62, 0.42], [0, -0.72]]) { b.strut([x, -0.3, z], [x * 1.25, -1.12, z * 1.25], 0.025, 0.012, 'D', 5); b.add(DOT, 'M', x * 1.25, -1.13, z * 1.25, 0, 0, 0, 0.045); }
    for (const [x, z, s] of [[1.9, 1.5, 1], [-1.9, 1.5, -1], [1.9, -1.5, -1], [-1.9, -1.5, 1]]) {
      b.arm([x * 0.42, 0, z * 0.42], x, 0.1, z, 0.95, s, { w: 0.1, mr: 0.18 });
      b.strut([x, 0.0, z], [x * 1.02, -0.56, z * 1.02], 0.035, 0.02, 'C', 5); b.add(DOT, 'D', x * 1.02, -0.57, z * 1.02, 0, 0, 0, 0.05);
    }
    b.light(DOT, CYAN, 4, 0, 0, 2.27, 0, 1.4, 0, 0, 0, 0.11);                          // emitter tip
    b.light(ring([[0.99, 0.2], [1.05, 0.2], [1.05, 0.26], [0.99, 0.26]], 6), CYAN, 4, 0.25, 0, 0, 0);
    b.light(DOT, CYAN, 4, 0.5, 0, -1.14, 0, 0.9, 0, 0, 0, 0.08);
    b.eye(0, -0.18, 0.98, 0.14, 0.25, 0.45);
    b.navs(1.9, -0.08, 1.56, 0.075, 0.5);
    b.nav(0, 0.42, -0.72, WHITE, 0.07, 0.7, 2, Math.random());
    b.smokeAt(0, 0.4, 0).smokeAt(1.9, 0.1, -1.5);
    // the emitter bar is a separate small mesh so it can turn (one extra draw call, few jammers)
    const bar = new Builder();
    bar.add(cbox(2.1, 0.14, 0.3, 0.04), 'P0'); bar.add(cyl(0.16, 0.2, 0.26, 10), 'DM', 0, -0.12, 0);
    bar.pair(cbox(0.1, 0.42, 0.44, 0.04), 'DM', 1.05, 0, 0);
    for (const x of [-0.7, -0.35, 0.35, 0.7]) bar.add(box(0.05, 0.18, 0.33), 'D', x, 0, 0);
    const m = b.build(fitRadius('jammer')), bm = bar.build(null);
    bm.body.scale(m.scale, m.scale, m.scale); bm.body.computeBoundingSphere();
    m.extra.push({ geo: bm.body, y: 1.0 * m.scale, spin: 2.2 });
    return m;
  },
  // hunter: a long black dart on a forward-swept X, red visor, a pusher prop for the dash
  hunter() {
    const b = new Builder();
    b.add(loft([[-1.7, 0.3, 0.3, 0, 3], [-1.35, 0.54, 0.42, 0, 3], [0.1, 0.64, 0.46, 0, 2.8], [1.3, 0.56, 0.36, 0, 2.6], [2.1, 0.34, 0.2, -0.03, 2.2], [2.85, 0.05, 0.04, -0.06]], 14), 'B');
    b.add(loft([[-1.2, 0.14, 0.08, 0.24], [-0.8, 0.38, 0.24, 0.26, 3], [0.5, 0.36, 0.2, 0.24, 3], [1.15, 0.08, 0.05, 0.18]], 10), 'P0');          // pack fairing
    b.pair(loft([[-0.9, 0.05, 0.12], [-0.5, 0.18, 0.24, 0, 3], [0.55, 0.16, 0.22, 0, 3], [0.72, 0.12, 0.18, 0, 3]], 8), 'P0', 0.36, -0.03, 0.1);        // cheek intakes
    b.pair(box(0.1, 0.15, 0.04), 'D', 0.36, -0.03, 0.83);
    b.add(wing([[0, 0.2, -0.35, 1.25, 0.09], [0, 1.02, -1.2, 0.5, 0.035]], { up: true }), 'B');                                                 // dorsal blade
    b.pair(wing([[0, 0, -0.55, 0.95, 0.07], [0, -0.62, -1.15, 0.42, 0.03]], { up: true }), 'B', 0.2, -0.1, 0, 0, 0, 0.5);                            // ventral blades
    for (const [x, z, s, zf] of [[1.45, 1.45, 1, 0.72], [-1.45, 1.45, -1, 0.72], [1.35, -1.25, -1, -0.55], [-1.35, -1.25, 1, -0.55]])
      b.arm([Math.sign(x) * 0.22, 0, zf], x, 0.06, z, 0.62, s, { w: 0.13, mr: 0.15, style: 'B0', flat: 0.4 });
    b.add(ring([[0.17, -1.86], [0.25, -1.86], [0.3, -1.62], [0.17, -1.62]], 12, 'z'), 'DM');
    b.add(lathe([[0.12, -1.6], [0.1, -1.95], [0.02, -2.06]], 8, 'z'), 'DM');
    b.rotor(0.55, 0, 0, -1.92, 1, 'z');
    b.pair(box(0.02, 0.045, 1.9), 'red', 0.32, 0.09, 0.1);                           // painted flanks with a lit line in them
    b.light(box(0.025, 0.025, 1.7), RED, 1, 0, 0.322, 0.09, 0.1); b.light(box(0.025, 0.025, 1.7), RED, 1, 0, -0.322, 0.09, 0.1);
    b.add(loft([[1.35, 0.5, 0.12, 0.1], [1.72, 0.4, 0.14, 0.08], [2.05, 0.2, 0.06, 0.05]], 10), 'G');                                           // visor glass
    b.light(box(0.4, 0.05, 0.05), RED, 0, 0, 0, 0.13, 1.76, 0.7, 0.2);
    b.light(ring([[0.11, 0], [0.16, 0], [0.16, 0.05], [0.11, 0.05]], 12, 'z'), AMBER, 3, 0.7, 0, 0, -1.84, 0.6);
    b.navs(1.45, -0.07, 1.5, 0.06, 0.4);
    b.nav(0, 1.02, -1.5, WHITE, 0.045, 0.6, 2, Math.random());
    b.smokeAt(0, 0.1, -1.3).smokeAt(1.4, 0.1, 1.4);
    return b.build(fitRadius('hunter'));
  },
  // courier: a fast cargo glider. Slim body, high swept wing, V-tail, ducted pusher fan, belly pod
  courier() {
    const b = new Builder();
    b.add(loft([[-2.3, 0.2, 0.2, 0.05], [-1.7, 0.44, 0.44, 0.02], [-0.4, 0.62, 0.64], [1.2, 0.6, 0.6], [2.1, 0.42, 0.4, -0.03], [2.7, 0.14, 0.12, -0.08]], 14), 'B');
    b.add(loft([[-0.65, 0.2, 0.12, -0.36], [-0.3, 0.5, 0.36, -0.42, 3.4], [0.95, 0.52, 0.4, -0.42, 3.4], [1.4, 0.18, 0.12, -0.34]], 12), 'P');       // cargo pod
    b.add(ring([[0.31, 0.2], [0.33, 0.2], [0.33, 0.3], [0.31, 0.3]], 14, 'z'), 'pale'); b.add(ring([[0.31, 0.4], [0.33, 0.4], [0.33, 0.46], [0.31, 0.46]], 14, 'z'), 'pale');
    b.pair(wing([[0, 0.3, 1.0, 1.15, 0.17], [1.5, 0.36, 0.42, 0.8, 0.11], [2.8, 0.44, -0.1, 0.42, 0.05], [2.98, 0.62, -0.24, 0.26, 0.03]]), 'B');       // wing with raised tips
    b.pair(wing([[0.5, 0.325, -0.06, 0.16, 0.06], [2.0, 0.392, -0.24, 0.12, 0.045]]), 'DP');                                                      // flaps
    b.pair(wing([[0, 0, 0, 0.75, 0.08], [0, 1.02, -0.4, 0.42, 0.035]], { up: true }), 'P0', 0.14, 0.14, -1.35, 0, 0, -0.68);                        // V-tail
    b.add(ring([[0.5, -0.16], [0.58, -0.18], [0.64, 0], [0.62, 0.2], [0.55, 0.24], [0.5, 0.16]], 22, 'z'), 'B0', 0, 0.05, -2.45);                   // fan duct
    for (let k = 0; k < 3; k++) { const a = k * 2.094 + HP; b.strut([Math.cos(a) * 0.1, 0.05 + Math.sin(a) * 0.1, -2.32], [Math.cos(a) * 0.53, 0.05 + Math.sin(a) * 0.53, -2.38], 0.03, 0.03, 'D', 4); }
    b.rotor(0.5, 0, 0.05, -2.45, 1, 'z', 20);
    b.light(cyl(0.12, 0.12, 0.05, 10), AMBER, 3, 0.2, 0, 0.05, -2.5, 0.9, HP);
    b.eye(0, -0.18, 2.3, 0.12, 0.35, 0.4);
    b.navs(2.98, 0.62, -0.32, 0.055);
    b.nav(0, 0.4, -0.55, WHITE, 0.05, 0.6, 2, Math.random());
    b.smokeAt(0, 0.1, -1.6).smokeAt(1.2, 0.2, 0);
    return b.build(fitRadius('courier'));
  },
  // heavy: an armoured raider. Layered plates and a steel plough in front; the two rear motors and the packs are
  // bare, which is where to hit it
  heavy() {
    const b = new Builder();
    b.add(loft([[-1.95, 1.9, 1.0, 0, 5], [-1.6, 2.5, 1.36, 0, 5], [1.2, 2.6, 1.4, 0, 5], [1.95, 2.3, 1.1, -0.05, 5]], 16), 'B');
    b.add(loft([[-1.5, 1.2, 0.3, 0.8, 4], [-1.1, 1.8, 0.56, 0.84, 4], [0.6, 1.7, 0.52, 0.82, 4], [1.1, 1.2, 0.26, 0.76, 4]], 14), 'P');     // upper deck
    for (const z of [-0.95, -0.62, -0.29]) b.add(cbox(1.1, 0.06, 0.16, 0.02), 'D', 0, 1.12, z);        // louvres
    b.add(cbox(0.7, 0.1, 0.5, 0.03), 'B0', 0, 1.09, 0.32);
    // nose armour: glacis, front slab, chin, stacked with gaps, bolted
    b.add(cbox(2.7, 0.2, 1.3, 0.06), 'P', 0, 0.78, 1.72, 0.5); b.add(cbox(2.9, 1.1, 0.26, 0.08), 'P', 0, 0.02, 2.16, -0.16);
    b.add(cbox(2.5, 0.2, 1.05, 0.06), 'P', 0, -0.7, 1.82, -0.52);
    for (const x of [-1.25, -0.75, 0.75, 1.25]) for (const y of [0.4, -0.36]) b.add(cyl(0.055, 0.055, 0.06, 6), 'M', x, y, 2.3 - y * 0.16, HP);
    b.add(loft([[2.3, 2.2, 0.9, -0.12, 1.5], [2.75, 1.5, 0.62, -0.14, 1.5], [3.7, 0.12, 0.08, -0.2, 1.5]], 8, 0.3), 'DM');                 // ram plough
    b.pair(cbox(0.2, 0.8, 0.5, 0.05), 'DM', 1.02, -0.05, 2.45, 0, 0.35, 0);
    for (const z of [1.12, 0, -1.12]) { b.pair(cbox(0.2, 1.18, 0.98, 0.06), 'P', 1.5, 0, z, 0, 0, 0.13); b.pair(cyl(0.05, 0.05, 0.06, 6), 'M', 1.6, 0.36, z + 0.34, 0, 0, HP); b.pair(cyl(0.05, 0.05, 0.06, 6), 'M', 1.6, 0.36, z - 0.34, 0, 0, HP); }
    b.pair(box(0.03, 0.16, 0.9), 'hazard', 1.66, -0.42, 1.12, 0, 0, 0.13);
    b.add(cbox(2.1, 0.26, 3.2, 0.08), 'D', 0, -0.78, -0.1);
    for (const [x, s] of [[2.55, 1], [-2.55, -1]]) {                               // front rotors: armoured shrouds
      b.strut([Math.sign(x) * 1.2, 0.12, 1.45], [x - Math.sign(x) * 0.85, 0.2, 1.55], 0.3, 0.24, 'B0', 4, 0.6);
      b.add(ring([[0.92, -0.2], [1.12, -0.26], [1.24, -0.04], [1.2, 0.2], [1.04, 0.28], [0.92, 0.16]], 20), 'P', x, 0.28, 1.6);
      b.add(cbox(1.8, 0.66, 0.2, 0.07), 'P', x, 0.2, 2.72, -0.12, Math.sign(x) * 0.12, 0);
      b.strut([x - 0.95, 0.2, 1.6], [x + 0.95, 0.2, 1.6], 0.07, 0.07, 'D', 4);
      b.rotor(0.88, x, b.motor(x, 0.24, 1.6, 0.2), 1.6, s);
    }
    for (const [x, s] of [[2.45, -1], [-2.45, 1]]) {                               // rear rotors: bare motors on open struts
      const k = Math.sign(x);
      b.strut([k * 1.1, 0.3, -1.6], [x, 0.24, -1.8], 0.1, 0.08, 'DM'); b.strut([k * 1.1, -0.2, -1.6], [x, 0.16, -1.8], 0.06, 0.05, 'DM');
      b.rotor(0.95, x, b.motor(x, 0.34, -1.8, 0.27), -1.8, s);
    }
    for (const x of [0.42, -0.42]) { b.add(cbox(0.66, 0.5, 0.86, 0.07), 'M', x, 0.18, -2.2); b.add(box(0.7, 0.54, 0.09), 'D', x, 0.18, -2.02); b.add(box(0.7, 0.54, 0.09), 'D', x, 0.18, -2.42); }   // exposed packs
    b.pair(tube([0.42, 0.46, -2.3], [1.0, 0.52, -1.75], 0.045, 0.045, 5), 'red'); b.pair(tube([0.3, 0.46, -2.3], [0.2, 0.66, -1.6], 0.045, 0.045, 5), 'black');  // cables
    b.add(cbox(1.5, 0.2, 0.12, 0.03), 'D', 0, 0.42, 2.27, -0.16);
    b.light(box(0.36, 0.06, 0.05), RED, 0, 0, 0.42, 0.42, 2.35, 0.55); b.light(box(0.36, 0.06, 0.05), RED, 0, 0.3, -0.42, 0.42, 2.35, 0.55);   // slit eyes
    b.navs(3.45, 0.62, 2.68, 0.1, 0.65);
    b.nav(0, 1.14, -1.2, RED, 0.09, 1.0, 2, 0.2);
    b.light(box(1.1, 0.07, 0.07), AMBER, 3, 0.4, 0, -0.2, -1.97, 0.7);
    b.smokeAt(0, 0.6, -0.5).smokeAt(2.2, 0.3, -1.8).smokeAt(-2.2, 0.3, -1.8);
    return b.build(fitRadius('heavy'));
  },
  // decoy: the bomber's six-rotor outline in thin tube and foil. No racks under it, and a loudspeaker on its back
  decoy() {
    const b = new Builder();
    b.add(loft([[-1.4, 0.3, 0.2, 0, 3], [-1.15, 0.72, 0.42, 0, 4], [0.9, 0.72, 0.42, 0, 4], [1.4, 0.5, 0.3, -0.03, 3], [1.75, 0.12, 0.08, -0.06]], 12), 'B');
    for (const z of [-0.9, -0.3, 0.3, 0.9]) b.add(box(0.75, 0.45, 0.05), 'pale', 0, 0, z);               // tape round the foam
    b.add(ring([[0.14, -0.55], [0.18, -0.55], [0.3, 0.05], [0.6, 0.42], [0.56, 0.46], [0.26, 0.1]], 16), 'P0', 0, 0.62, -0.62, -0.5);   // horn
    b.add(lathe([[0.1, -0.85], [0.24, -0.8], [0.24, -0.55], [0.1, -0.5]], 12), 'DM', 0, 0.62, -0.62, -0.5);
    b.struts([0.14, 0.18, -0.4], [0.1, 0.42, -0.5], 0.03, 0.03, 'DM', 4);
    for (const z of [0.6, -0.6]) b.struts([0.26, -0.16, z], [0.46, -0.78, z * 1.2], 0.03, 0.02, 'C', 5);    // spindly legs
    for (let k = 0; k < 6; k++) {
      const a = (k + 0.5) / 6 * Math.PI * 2, x = Math.sin(a) * 2.7, z = Math.cos(a) * 2.7;
      b.arm([Math.sign(x) * 0.3, 0.08, z * (Math.abs(z) > 1 ? 0.34 : 0)], x, 0.14, z, 1.05, k % 2 ? 1 : -1, { w: 0.055, mr: 0.14, n: 5, seg: 8 });
    }
    b.eye(0, 0.0, 1.62, 0.12, 0.2, 0.5);
    b.navs(2.7, 0.06, 0.2, 0.08, 0.5);
    b.light(cyl(0.22, 0.22, 0.04, 12), AMBER, 4, 0.3, 0, 0.72, -0.68, 0.4, -0.5);     // horn mouth
    b.smokeAt(0, 0.3, 0).smokeAt(2.3, 0.2, 1.3);
    return b.build(fitRadius('decoy'));
  },
  // tether: a ring-hull tricopter with a tall emitter mast (the anchor of its link) and glowing coils
  tether() {
    const b = new Builder();
    b.add(ring([[0.78, -0.12], [0.98, -0.18], [1.12, -0.02], [1.02, 0.16], [0.82, 0.14]], 24), 'P');       // ring hull
    b.add(lathe([[0.2, -0.42], [0.46, -0.3], [0.54, -0.04], [0.48, 0.24], [0.26, 0.42], [0.12, 0.46]], 14), 'B');   // core
    for (let k = 0; k < 6; k++) { const a = k * Math.PI / 3 + Math.PI / 6; b.strut([Math.sin(a) * 0.46, 0, Math.cos(a) * 0.46], [Math.sin(a) * 0.86, 0, Math.cos(a) * 0.86], 0.05, 0.04, 'D', 4); }
    for (let k = 0; k < 3; k++) { const a = k * 2.094 + Math.PI; b.add(cbox(0.34, 0.14, 0.2, 0.03), 'B0', Math.sin(a) * 0.98, 0.18, Math.cos(a) * 0.98, 0, a, 0); }   // cell packs
    b.strut([0, 0.4, 0], [0, 1.6, 0], 0.075, 0.055, 'DM', 8);                         // mast
    b.add(lathe([[0.06, 1.52], [0.26, 1.58], [0.32, 1.66], [0.24, 1.72], [0.04, 1.76]], 14), 'P0');
    for (let k = 0; k < 3; k++) { const a = k * 2.094; b.strut([Math.sin(a) * 0.4, 0.28, Math.cos(a) * 0.4], [Math.sin(a) * 0.08, 1.0, Math.cos(a) * 0.08], 0.022, 0.018, 'C', 4); }  // stays
    for (const [a, s] of [[0, 1], [2.094, -1], [4.189, 1]]) b.arm([Math.sin(a) * 1.0, 0, Math.cos(a) * 1.0], Math.sin(a) * 1.75, 0.05, Math.cos(a) * 1.75, 0.62, s, { w: 0.08, mr: 0.14 });
    for (const [y, ph, h] of [[1.38, 0, 0.7], [1.16, 0.5, 0], [0.94, 0.25, 0]]) { b.light(torus(0.17, 0.045, 5, 14), CYAN, 4, ph, 0, y, 0, h, HP); }  // coils
    b.light(box(0.42, 0.05, 0.05), CYAN, 1, 0, 0, 0.02, 1.1, 0.3);                     // sensor slit
    b.smokeAt(0, 0.3, 0).smokeAt(1.2, 0.1, 0.8);
    return b.build(fitRadius('tether'));
  },
  // runner: a flat faceted wedge for skimming the ground, dark on top, two ducted fans buried in the tail
  runner() {
    const b = new Builder();
    b.add(loft([[-1.75, 1.5, 0.3, 0.04, 3], [-1.2, 1.62, 0.44, 0.03, 2.4], [0.2, 1.15, 0.42, 0, 2.2], [1.5, 0.66, 0.26, -0.05, 2], [2.6, 0.1, 0.05, -0.12]], 10, 0.35), 'B');
    b.add(loft([[-1.3, 0.3, 0.1, 0.22, 3], [-0.9, 0.6, 0.22, 0.22, 3], [0.4, 0.46, 0.2, 0.2, 3], [1.1, 0.12, 0.06, 0.12]], 10), 'P0');         // spine
    b.add(cbox(0.36, 0.05, 0.3, 0.015), 'D', 0, 0.335, -0.5); b.add(cbox(0.36, 0.05, 0.3, 0.015), 'D', 0, 0.33, -0.1);                      // spine vents
    b.pair(wing([[0.4, -0.02, 0.35, 1.35, 0.13], [1.6, -0.04, -0.6, 0.55, 0.05]]), 'B');                                                 // stub wings
    b.pair(wing([[0, 0, 0, 0.62, 0.05], [0, 0.42, -0.26, 0.34, 0.025]], { up: true }), 'P0', 1.58, -0.04, -0.58, 0, 0, -0.18);               // wing fences
    b.pair(loft([[0.3, 0.16, 0.1], [0.42, 0.34, 0.2, 0, 3], [0.9, 0.3, 0.18, 0, 3]], 8), 'P0', 0.52, 0.12, -0.3); b.pair(box(0.24, 0.12, 0.03), 'D', 0.52, 0.12, 0.6);   // intakes
    for (const x of [0.62, -0.62]) {
      b.add(ring([[0.38, -0.2], [0.45, -0.22], [0.5, 0], [0.47, 0.24], [0.4, 0.26], [0.38, 0.1]], 18, 'z'), 'B0', x, 0.05, -1.75);          // fan ducts
      b.strut([x, -0.35, -1.7], [x, 0.44, -1.7], 0.035, 0.035, 'D', 4); b.add(lathe([[0.02, -0.2], [0.1, -0.05], [0.1, 0.2]], 8, 'z'), 'DM', x, 0.05, -1.72);
      b.rotor(0.37, x, 0.05, -1.8, x > 0 ? 1 : -1, 'z', 18);
      b.light(ring([[0.1, 0], [0.16, 0], [0.16, 0.04], [0.1, 0.04]], 12, 'z'), AMBER, 3, x > 0 ? 0.2 : 0.7, x, 0.05, -1.9, 0.5);
    }
    b.struts([0.36, -0.26, -0.7], [0.3, -0.26, 1.1], 0.035, 0.03, 'DM', 5); b.struts([0.36, -0.12, -0.5], [0.36, -0.26, -0.5], 0.025, 0.025, 'DM', 4); b.struts([0.31, -0.1, 0.9], [0.31, -0.26, 0.9], 0.025, 0.025, 'DM', 4);   // skids
    b.light(box(0.5, 0.05, 0.08), RED, 0, 0, 0, -0.17, 1.62, 0.3);                    // chin sensor (belly side)
    b.navs(1.58, -0.1, -0.9, 0.05, 0.35);
    b.smokeAt(0, 0.1, -1.0).smokeAt(0.6, 0.05, -1.7);
    return b.build(fitRadius('runner'));
  },

  // ---------------------------------------------------------------- the long-range wave
  // delta: the one-way attack delta (Shahed class). A cropped delta blended into a fat fuselage, tall fins above and
  // below the wingtips, a flat-four engine and pusher prop at the back, a big warhead in the nose, no camera
  delta() {
    const b = new Builder();
    b.add(loft([[-1.95, 0.3, 0.3, 0.04], [-1.6, 0.62, 0.56, 0.04], [-0.6, 0.86, 0.74, 0.04], [0.8, 0.84, 0.72, 0.03], [1.7, 0.7, 0.62, 0.02]], 16), 'B');
    b.add(lathe([[0.3, 1.55], [0.375, 1.58], [0.362, 1.72], [0.325, 1.88], [0.3, 1.9]], 20, 'z'), 'hazard', 0, 0.02, 0);             // warhead band
    b.add(loft([[1.88, 0.62, 0.58, 0.02], [2.2, 0.5, 0.46, 0.01], [2.46, 0.28, 0.26, 0], [2.56, 0.06, 0.06, 0]], 16), 'black');   // nose cap
    b.pair(wing([[0, 0, 2.05, 3.6, 0.42], [0.55, 0, 1.25, 2.85, 0.32], [2.02, 0, -0.82, 0.92, 0.1]]), 'B');                   // the delta
    b.pair(wing([[0.6, 0.0, -1.44, 0.24, 0.1], [1.9, 0.0, -1.58, 0.2, 0.05]]), 'P0');                                       // elevons
    const fin = [[2.04, -0.42, -1.12, 0.66, 0.045], [2.04, -0.1, -0.74, 1.04, 0.06], [2.04, 0.12, -0.74, 1.04, 0.06], [2.04, 0.86, -1.2, 0.58, 0.04]];
    b.pair(wing(fin, { up: true }), 'P0').pair(wingBand(fin, 0.72, 0.86, { up: true }), 'pale');                                 // tip fins, tail bars
    b.pair(cbox(0.42, 0.02, 0.5, 0.008), 'D', 0.95, 0.12, -0.55, 0, 0, -0.08);                                              // wing hatches
    b.add(lathe([[0.12, 0.38], [0.13, 0.42], [0.1, 0.46], [0.02, 0.47]], 10), 'pale', 0, 0, 0.9);                             // nav antenna
    b.add(lathe([[0.1, 0.38], [0.11, 0.42], [0.02, 0.45]], 10), 'pale', 0, 0, 0.55);
    b.pair(loft([[-0.2, 0.12, 0.14], [-0.14, 0.24, 0.24], [0.14, 0.24, 0.24], [0.2, 0.12, 0.14]], 8), 'DM', 0.42, 0.12, -1.62);    // engine cylinders
    b.pair(cbox(0.03, 0.26, 0.05, 0.01), 'M', 0.36, 0.12, -1.53); b.pair(cbox(0.03, 0.26, 0.05, 0.01), 'M', 0.36, 0.12, -1.7);
    b.struts([0.4, 0.0, -1.62], [0.34, -0.26, -1.9], 0.045, 0.05, 'DM', 6);                                                  // exhausts
    b.add(lathe([[0.17, -1.9], [0.19, -2.02], [0.12, -2.1], [0.1, -2.2], [0.03, -2.34]], 10, 'z'), 'DM', 0, 0.04, 0);
    b.rotor(0.68, 0, 0.04, -2.12, 1, 'z', 22);
    b.light(DOT, AMBER, 3, 0.3, 0.34, -0.27, -1.93, 0.55, 0, 0, 0, 0.05); b.light(DOT, AMBER, 3, 0.7, -0.34, -0.27, -1.93, 0.55, 0, 0, 0, 0.05);
    b.light(ring([[0.3, 0], [0.325, 0], [0.325, 0.03], [0.3, 0.03]], 16, 'z'), RED, 0, 0, 0, 0.02, 1.9, 0.45);                      // arming ring
    b.navs(2.04, 0.02, -0.7, 0.055, 0.4);
    b.smokeAt(0, 0.1, -1.6).smokeAt(1.0, 0.05, -0.8);
    return b.build(fitRadius('delta'));
  },
  // screamer: the delta's jet sister (Shahed-238 class). Slimmer, blacker, a dorsal intake and a turbojet
  screamer() {
    const b = new Builder();
    b.add(loft([[-1.75, 0.46, 0.46, 0.06], [-1.1, 0.62, 0.62, 0.04], [0.4, 0.68, 0.6, 0.02], [1.6, 0.52, 0.46, 0], [2.4, 0.26, 0.22, -0.03], [2.85, 0.04, 0.04, -0.06]], 14), 'B');
    b.pair(wing([[0, 0, 1.9, 3.3, 0.32], [0.45, 0, 0.95, 2.4, 0.24], [1.72, 0.02, -0.98, 0.62, 0.07]]), 'B');
    b.pair(wing([[0.5, 0.0, -1.32, 0.2, 0.07], [1.6, 0.02, -1.5, 0.15, 0.04]]), 'red');                                      // elevons
    b.pair(wing([[0, 0, 0, 0.85, 0.06], [0, 0.78, -0.5, 0.42, 0.03]], { up: true }), 'P0', 0.62, 0.06, -0.85, 0, 0, -0.42);      // canted fins
    b.add(loft([[-1.5, 0.42, 0.36, 0.36], [-0.7, 0.44, 0.42, 0.4, 3], [0.15, 0.4, 0.36, 0.44, 3.4], [0.36, 0.38, 0.32, 0.46, 3.4]], 12), 'P0');   // dorsal intake
    b.add(cbox(0.3, 0.22, 0.04, 0.01), 'black', 0, 0.465, 0.36);
    b.add(ring([[0.17, -2.2], [0.21, -2.2], [0.27, -1.7], [0.2, -1.7]], 16, 'z'), 'DM', 0, 0.06, 0);                               // nozzle
    b.add(lathe([[0.02, -2.12], [0.08, -1.9], [0.08, -1.7]], 10, 'z'), 'D', 0, 0.06, 0);
    b.pair(box(0.012, 0.07, 1.5), 'red', 0.318, 0.05, 0.35, 0, -0.035, 0);
    b.light(ring([[0.08, 0], [0.17, 0], [0.17, 0.04], [0.08, 0.04]], 16, 'z'), WHITE, 3, 0.1, 0, 0.06, -2.05, 1.0);
    b.light(lathe([[0.01, -0.62], [0.06, -0.34], [0.11, -0.08], [0.09, 0]], 10, 'z'), AMBER, 3, 0.4, 0, 0.06, -2.18, 1.9);            // flame
    b.eye(0, -0.17, 2.3, 0.1, 0.3, 0.4);
    b.navs(1.72, 0.04, -1.05, 0.05, 0.4);
    b.smokeAt(0, 0.1, -1.6).smokeAt(0.8, 0.05, -0.7);
    return b.build(fitRadius('screamer'));
  },
  // lance: a loitering munition with two sets of X wings on a tube (Lancet class) and a big glass eye
  lance() {
    const b = new Builder();
    b.add(loft([[-2.0, 0.24, 0.24], [-1.7, 0.4, 0.4], [-0.2, 0.46, 0.46], [1.45, 0.46, 0.46], [1.75, 0.4, 0.4]], 14), 'B');
    b.add(ring([[0.225, 0.62], [0.245, 0.64], [0.245, 0.78], [0.225, 0.8]], 14, 'z'), 'hazard'); b.add(ring([[0.225, 0.9], [0.245, 0.92], [0.245, 1.0], [0.225, 1.02]], 14, 'z'), 'hazard');
    b.add(cbox(0.14, 0.05, 1.3, 0.015), 'P0', 0, 0.235, -0.4);                          // cable duct
    const FORE = [[0.18, 0, 0.62, 0.62, 0.07], [1.62, 0, 0.3, 0.4, 0.035]];
    for (let k = 0; k < 4; k++) {
      const a = Math.PI / 4 + k * HP;
      b.add(wing(FORE), 'P0', 0, 0, 0, 0, 0, a).add(wingBand(FORE, 0.78, 0.9), 'pale', 0, 0, 0, 0, 0, a);          // fore wings
      b.add(wing([[0.16, 0, -1.1, 0.5, 0.06], [1.05, 0, -1.34, 0.3, 0.03]]), 'B0', 0, 0, 0, 0, 0, a);             // aft wings
      b.add(cbox(0.12, 0.09, 0.62, 0.025), 'DM', Math.cos(a) * 0.22, Math.sin(a) * 0.22, 0.33, 0, 0, a);            // root fairings
      b.add(wing([[0.2, 0.0, -1.56, 0.1, 0.035], [1.0, 0.0, -1.62, 0.07, 0.025]]), 'red', 0, 0, 0, 0, 0, a);        // control surfaces
    }
    b.add(lathe([[0.12, -2.0], [0.13, -2.1], [0.07, -2.2], [0.02, -2.34]], 10, 'z'), 'DM');
    b.rotor(0.52, 0, 0, -2.14, 1, 'z', 20);
    b.add(ring([[0.17, 1.7], [0.215, 1.7], [0.215, 1.86], [0.17, 1.9]], 14, 'z'), 'DM');
    b.eye(0, 0, 1.93, 0.19, 0.12, 0.75);
    b.light(ring([[0.09, 0], [0.13, 0], [0.13, 0.04], [0.09, 0.04]], 10, 'z'), AMBER, 3, 0.2, 0, 0, -2.04, 0.5);
    b.nav(Math.SQRT1_2 * 1.62, Math.SQRT1_2 * 1.62, 0.1, RED, 0.05, 0.4).nav(-Math.SQRT1_2 * 1.62, Math.SQRT1_2 * 1.62, 0.1, GREEN, 0.05, 0.4);
    b.smokeAt(0, 0, -1.7).smokeAt(0, 0, 0.4);
    return b.build(fitRadius('lance'));
  },
  // spotter: a small reconnaissance aeroplane (Orlan class). Puller prop, long straight wing with raised tips, a slim
  // tail boom and a stabilised camera ball under the belly
  spotter() {
    const b = new Builder();
    b.add(loft([[-1.0, 0.24, 0.26, 0.02], [-0.6, 0.44, 0.5, 0, 3], [0.7, 0.5, 0.58, 0, 3], [1.35, 0.42, 0.46, 0.02, 2.6], [1.6, 0.3, 0.32, 0.03]], 14), 'P');
    b.strut([0, 0.03, -0.9], [0, 0.1, -2.35], 0.11, 0.055, 'C', 8);                     // boom
    const main = [[0, 0.32, 0.62, 0.72, 0.11], [2.3, 0.36, 0.52, 0.54, 0.065], [2.95, 0.62, 0.34, 0.34, 0.035]], fin = [[0, 0.1, -1.86, 0.56, 0.05], [0, 0.82, -2.14, 0.3, 0.025]];
    b.pair(wing(main), 'B').pair(wingBand(main, 0.55, 0.64), 'pale');                                                          // wing and its bars
    b.pair(wing([[0.5, 0.33, 0.0, 0.12, 0.05], [2.1, 0.355, 0.05, 0.1, 0.04]]), 'DP');
    b.pair(wing([[0, 0.12, -1.98, 0.44, 0.045], [0.82, 0.14, -2.08, 0.3, 0.025]]), 'P0');                                        // tailplane
    b.add(wing(fin, { up: true }), 'P0').add(wingBand(fin, 0.64, 0.84, { up: true }), 'red');
    b.pair(loft([[-0.14, 0.1, 0.12], [-0.08, 0.2, 0.2], [0.1, 0.2, 0.2], [0.16, 0.1, 0.12]], 8), 'DM', 0.26, 0.06, 1.42);            // engine cylinders
    b.struts([0.26, -0.02, 1.38], [0.24, -0.26, 1.08], 0.04, 0.045, 'DM', 6);
    b.add(lathe([[0.14, 1.58], [0.15, 1.7], [0.1, 1.84], [0.02, 1.92]], 10, 'z'), 'DM', 0, 0.03, 0);                               // spinner
    b.rotor(0.62, 0, 0.03, 1.76, 1, 'z', 20);
    b.add(cbox(0.34, 0.05, 0.6, 0.015), 'D', 0, 0.3, -0.2);                             // parachute hatch
    b.struts([0.1, 0.28, -0.62], [0.16, 0.78, -0.86], 0.016, 0.01, 'D', 4);
    b.add(lathe([[0.2, -0.3], [0.24, -0.36], [0.22, -0.42], [0.12, -0.44]], 14), 'DM', 0, 0, 0.45);
    b.eye(0, -0.56, 0.45, 0.24, 0.75, 1.0, AMBER, 4);                                    // the camera
    b.navs(2.95, 0.63, 0.3, 0.05, 0.45);
    b.nav(0, 0.84, -2.3, WHITE, 0.045, 0.7, 2, Math.random());
    b.smokeAt(0, 0.1, 1.2).smokeAt(0, 0.05, -0.8);
    return b.build(fitRadius('spotter'));
  },
  // longbow: a long-endurance strike aircraft (TB2 class). Bulbous nose, long tapered wing, twin booms to an inverted V
  // tail, pusher prop, camera ball, and two glide bombs under the wing
  longbow() {
    const b = new Builder(0.8);
    b.add(loft([[-1.75, 0.42, 0.44, 0.04], [-1.3, 0.8, 0.78, 0.02, 2.4], [0.2, 0.94, 0.88, 0, 2.6], [1.5, 0.86, 0.84, 0.02, 2.4], [2.2, 0.7, 0.72, 0.05, 2.2], [2.7, 0.42, 0.44, 0.05], [2.92, 0.12, 0.14, 0.04]], 16), 'B');
    b.add(loft([[0.9, 0.3, 0.16, 0.4], [1.4, 0.62, 0.42, 0.34], [2.1, 0.54, 0.4, 0.27], [2.5, 0.22, 0.16, 0.2]], 12), 'P0');          // satcom hump
    b.add(cbox(0.34, 0.3, 0.6, 0.07), 'P0', 0, 0.46, -0.95); b.add(cbox(0.24, 0.18, 0.03, 0.008), 'black', 0, 0.47, -0.64);           // engine scoop
    const main = [[0, 0.34, 0.75, 1.15, 0.2], [1.3, 0.37, 0.62, 0.98, 0.15], [4.55, 0.5, 0.18, 0.46, 0.055], [4.78, 0.62, 0.06, 0.28, 0.03]];
    b.pair(wing(main), 'B').pair(wingBand(main, 0.73, 0.79), 'pale');                                                            // wing
    b.pair(wing([[1.45, 0.372, -0.36, 0.17, 0.06], [2.9, 0.43, -0.3, 0.14, 0.045]]), 'DP'); b.pair(wing([[3.05, 0.437, -0.29, 0.13, 0.045], [4.4, 0.493, -0.26, 0.1, 0.03]]), 'D');
    b.struts([1.3, 0.36, 0.5], [1.3, 0.34, -3.0], 0.11, 0.06, 'B0', 8);                 // tail booms
    b.pair(loft([[0.35, 0.18, 0.18], [0.55, 0.26, 0.26], [0.75, 0.05, 0.05]], 8), 'P0', 1.3, 0.36, 0.05);
    b.pair(wing([[1.3, 0.34, -2.5, 0.72, 0.07], [0.66, 0.82, -2.62, 0.62, 0.06], [0.0, 1.32, -2.74, 0.52, 0.05]]), 'P0');               // inverted V tail
    b.pair(wing([[1.2, 0.41, -3.14, 0.1, 0.05], [0.1, 1.24, -3.2, 0.09, 0.04]]), 'red');
    b.add(lathe([[0.17, -1.72], [0.18, -1.84], [0.12, -1.94], [0.1, -2.06], [0.02, -2.22]], 12, 'z'), 'DM', 0, 0.04, 0);
    b.rotor(0.82, 0, 0.04, -1.98, 1, 'z', 24);
    b.struts([0.3, -0.36, -0.6], [0.56, -0.86, -0.72], 0.04, 0.035, 'DM', 5); b.pair(cyl(0.13, 0.13, 0.08, 12), 'D', 0.6, -0.9, -0.72, 0, 0, HP);   // gear
    b.strut([0, -0.34, 1.85], [0, -0.84, 1.95], 0.035, 0.03, 'DM', 5); b.add(cyl(0.1, 0.1, 0.07, 12), 'D', 0, -0.88, 1.95, 0, 0, HP);
    b.add(lathe([[0.26, -0.36], [0.28, -0.44], [0.2, -0.5]], 14), 'DM', 0, 0, 1.15);
    b.eye(0, -0.64, 1.15, 0.27, 0.6, 1.0);
    for (const x of [2.05, -2.05]) {                                               // glide bombs on pylons
      b.add(cbox(0.08, 0.16, 0.6, 0.02), 'DM', x, 0.26, 0.3);
      b.add(loft([[-0.62, 0.12, 0.12], [-0.4, 0.24, 0.24], [0.42, 0.24, 0.24], [0.68, 0.14, 0.14], [0.76, 0.03, 0.03]], 10), 'P0', x, 0.06, 0.3);
      b.add(ring([[0.11, 0.26], [0.134, 0.26], [0.134, 0.38], [0.11, 0.38]], 14, 'z'), 'hazard', x, 0.06, 0.3);
      b.add(box(0.44, 0.02, 0.16), 'D', x, 0.06, -0.24, 0, 0, HP / 2); b.add(box(0.44, 0.02, 0.16), 'D', x, 0.06, -0.24, 0, 0, -HP / 2);
    }
    b.navs(4.78, 0.63, 0.0, 0.07, 0.6);
    b.nav(0, 1.38, -3.0, RED, 0.06, 1.0, 2, 0.2);
    b.nav(0, 0.5, -0.2, WHITE, 0.06, 0.9, 2, 0.7);
    b.light(ring([[0.13, 0], [0.17, 0], [0.17, 0.05], [0.13, 0.05]], 12, 'z'), AMBER, 3, 0.4, 0, 0.04, -1.8, 0.8);
    b.smokeAt(0, 0.1, -1.4).smokeAt(1.3, 0.3, -0.5);
    return b.build(fitRadius('longbow'));
  },
  // arrow: the longbow's glide bomb once it has unfolded its wings
  arrow() {
    const b = new Builder();
    b.add(loft([[-0.95, 0.2, 0.2], [-0.7, 0.36, 0.36], [0.55, 0.36, 0.36], [0.95, 0.24, 0.24], [1.1, 0.08, 0.08]], 12), 'P0');
    b.add(ring([[0.175, 0.34], [0.195, 0.34], [0.195, 0.5], [0.175, 0.5]], 12, 'z'), 'hazard');
    b.pair(wing([[0.05, 0.18, 0.3, 0.3, 0.045], [1.15, 0.2, -0.25, 0.2, 0.025]]), 'B0');
    for (let k = 0; k < 4; k++) b.add(wing([[0.12, 0, -0.5, 0.34, 0.035], [0.5, 0, -0.7, 0.2, 0.02]]), 'D', 0, 0, 0, 0, 0, Math.PI / 4 + k * HP);
    b.eye(0, 0, 1.02, 0.11, 0, 0.5);
    b.light(DOT, RED, 2, Math.random(), 0, 0, -0.98, 0.7, 0, 0, 0, 0.08);
    b.smokeAt(0, 0, -0.9);
    return b.build(fitRadius('arrow'));
  },
  bomb() {
    const b = new Builder();
    b.add(loft([[-0.85, 0.3, 0.3], [-0.5, 0.62, 0.62], [0.2, 0.78, 0.78], [0.7, 0.66, 0.66], [1.05, 0.36, 0.36], [1.2, 0.12, 0.12]], 14), 'P0');
    b.add(ring([[0.37, 0.12], [0.405, 0.14], [0.405, 0.3], [0.37, 0.32]], 14, 'z'), 'hazard');
    for (let k = 0; k < 4; k++) b.add(wing([[0.14, 0, -0.45, 0.6, 0.06], [0.56, 0, -0.7, 0.42, 0.04]]), 'D', 0, 0, 0, 0, 0, Math.PI / 4 + k * HP);
    b.add(ring([[0.52, -1.12], [0.57, -1.12], [0.57, -0.78], [0.52, -0.78]], 16, 'z'), 'D');
    b.light(DOT, RED, 4, 0, 0, 0, 1.22, 0.6, 0, 0, 0, 0.13);
    return b.build(1.7);
  },
};
