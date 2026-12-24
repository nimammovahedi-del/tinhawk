// Models of the eight player airframes (hangar turntable, thumbnails, and the outside camera views). Original designs,
// built from the shape helpers in core/geo.js and one shared set of fittings, so every airframe carries the same motors,
// three-blade props, camera, battery, antennas and tail lamps at its own size.
//   buildDroneModel(id, look) -> THREE.Group; group.userData.props = [{ obj, dir }] spin about their Y axis;
//   group.userData.dispose() frees its geometries and materials.
//   Warden    standard 5-inch quad: X arms, top battery, camera between two side plates
//   Wisp      small racer: narrow stack, thin long arms, low battery, light prop guards
//   Anvil     heavy rammer: wide armoured body, thick arms, a bumper cage around the nose, four ducts
//   Tern      long-range: long arms, a big battery, wing stubs, a GPS mast and tall antennas
//   Dart      sprint interceptor: a bullet body, four motors round the tail, three fins
//   Gannet    tailsitter flying wing: swept wing, twin pullers, tip fins that are its landing legs
//   Midge     ducted micro: a tiny frame in four ducts under a canopy
//   Drayman   heavy hexacopter: six arms and a hoop ram frame with a front bar
// Built in centimetres with the nose toward +Z, then turned and scaled: the group is in metres, nose toward -Z, +Y up.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loft, wing, wingBand, tube, lathe, ring, cbox, blade, finish, mirrored, put } from '../core/geo.js';

const CM = 0.01, HP = Math.PI / 2;

/** Count the triangles of everything under `root` (indexed or not). */
export function countTriangles(root) {
  let n = 0;
  root.traverse(o => {
    if (!o.isMesh || !o.geometry) return;
    const g = o.geometry;
    n += (g.index ? g.index.count : g.attributes.position.count) / 3;
  });
  return Math.round(n);
}

function materials(look) {
  const accent = new THREE.Color(look.guard || '#b9c0c8'), rotor = new THREE.Color(look.rotor || '#101216');
  const std = (color, roughness, metalness = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
  return {
    carbon: std('#343a42', 0.48, 0.15), plate: std('#646c76', 0.5, 0.15), dark: std('#1d2126', 0.75),
    metal: std('#a9b0b8', 0.32, 0.55), copper: std('#b0703a', 0.4, 0.5),
    batt: std(accent.clone().multiplyScalar(0.5).lerp(new THREE.Color('#2a2e34'), 0.45), 0.7), label: std('#c9cdd2', 0.7),
    accent: std(accent, 0.42, 0.08), prop: std(rotor.clone().lerp(accent, 0.22), 0.35, 0, { side: THREE.DoubleSide }),
    lens: std('#0b0d10', 0.08, 0.8, { emissive: '#16324a', emissiveIntensity: 0.6 }),
    lamp: std('#5a0d08', 0.5, 0, { emissive: '#ff3320', emissiveIntensity: 1.4 }),
  };
}

/** Collects parts per material (one mesh each when built) and the spinning props. Mirrored pairs: `pair`. */
class Kit {
  constructor(split = false) { this.parts = {}; this.props = []; this.tag = ''; this.split = split; }
  /** With `split`, parts added inside fn become meshes of their own ('accent:cage'), so the first-person view can pick them out. */
  tagged(tag, fn) { this.tag = this.split ? tag : ''; fn(); this.tag = ''; return this; }
  add(geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) { (this.parts[this.tag ? mat + ':' + this.tag : mat] ||= []).push(put(geo, x, y, z, rx, ry, rz)); return this; }
  pair(geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) { put(geo, x, y, z, rx, ry, rz); return this.add(mirrored(geo), mat).add(geo, mat); }

  /** A flat plate of thickness t cut to the plan `pts` ([x, z], listed for one side or whole), its top at y. */
  slab(pts, t, y, mat = 'carbon', mirror = true) {
    const all = mirror ? [...pts, ...pts.slice().reverse().map(([x, z]) => [-x, z])] : pts;
    const s = new THREE.Shape(all.map(([x, z]) => new THREE.Vector2(x, -z)));
    const g = new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: false });
    g.rotateX(-HP);
    return this.add(finish(g, 0.5), mat, 0, y - t, 0);
  }
  /** Motor on a pad at (x, y, z): base, windings, turned bell, shaft and the accent prop nut; returns the prop's height. */
  motor(x, y, z, r, axis = 'y') {
    const rx = axis === 'z' ? HP : 0, off = h => axis === 'z' ? [x, y, z + h] : [x, y + h, z];
    this.add(lathe([[r * 0.8, 0], [r, r * 0.1], [r, r * 0.34], [r * 0.7, r * 0.42]], 14), 'dark', x, y, z, rx);
    this.add(lathe([[r * 0.78, r * 0.36], [r * 0.78, r * 0.66]], 10), 'copper', x, y, z, rx);
    this.add(lathe([[r * 0.96, r * 0.56], [r * 1.02, r * 0.62], [r * 1.02, r * 1.2], [r * 0.8, r * 1.44], [r * 0.3, r * 1.5]], 14), 'metal', x, y, z, rx);
    this.add(lathe([[r * 0.34, r * 1.46], [r * 0.34, r * 2.0], [r * 0.16, r * 2.2]], 6), 'accent', x, y, z, rx);
    return off(r * 1.72);
  }
  /** A spinning prop: hub and `n` twisted blades of radius r. axis 'y' lifts, 'z' pulls along the nose. */
  prop(x, y, z, r, dir, { n = 3, chord = 0.24, axis = 'y', turn = 0 } = {}) {
    const g = [lathe([[r * 0.09, -r * 0.045], [r * 0.09, r * 0.045]], 8)];
    for (let i = 0; i < n; i++) g.push(put(blade(r, r * chord, dir), 0, 0, 0, 0, i / n * Math.PI * 2));
    this.props.push({ geo: mergeGeometries(g), x, y, z, r, dir, axis, turn });
    return this;
  }
  motorProp(x, y, z, mr, r, dir, opts) { const h = this.motor(x, y, z, mr, opts?.axis); return this.prop(...h, r, dir, opts); }
  /** FPV camera between two side plates: s = half its width; pitched up by `tilt`. */
  camera(y, z, s, { tilt = 0.4, plates = true, x = 0 } = {}) {
    const at = (g, d, mat) => this.add(put(g, 0, 0, d), mat, x, y, z, -tilt);
    at(cbox(s * 1.9, s * 1.9, s * 1.5, s * 0.25), 0, 'dark');
    at(lathe([[s * 0.72, s * 0.7], [s * 0.72, s * 1.3], [s * 0.86, s * 1.36], [s * 0.86, s * 1.72], [s * 0.7, s * 1.76]], 14, 'z'), 0, 'carbon');
    at(lathe([[s * 0.7, s * 1.74], [s * 0.5, s * 1.9], [s * 0.05, s * 1.98]], 12, 'z'), 0, 'lens');
    if (plates) for (const k of [-1, 1]) {
      const p = [[-s * 1.5, -s * 1.7], [s * 0.7, -s * 1.7], [s * 1.7, -s * 0.2], [s * 1.7, s * 0.7], [s * 0.5, s * 1.8], [-s * 1.5, s * 1.8]];
      const g = new THREE.ExtrudeGeometry(new THREE.Shape(p.map(([a, b]) => new THREE.Vector2(a, b))), { depth: s * 0.24, bevelEnabled: false });
      this.add(finish(g.rotateY(-HP), 0.4), 'accent', x + k * s * 1.24 + s * 0.12, y, z);
    }
    return this;
  }
  /** Battery resting on y: shrink-wrapped pack, label, two straps, and its lead out of the back. */
  battery(y, z, w, h, l, { straps = 2, lead = true } = {}) {
    this.add(cbox(w, h, l, Math.min(w, h) * 0.13), 'batt', 0, y + h / 2, z);
    this.add(cbox(w * 0.7, 0.08, l * 0.3, 0.02), 'label', 0, y + h + 0.02, z);
    for (let i = 0; i < straps; i++) this.add(cbox(w + 0.36, h + 0.3, 1.0, 0.12), 'accent', 0, y + h / 2, z + (straps === 1 ? 0 : (i ? -1 : 1) * l * 0.3));
    if (lead) {
      const zb = z - l / 2;
      this.pair(tube([0.3, y + h * 0.62, zb + 0.1], [0.42, y + h * 0.3, zb - 1.1], 0.17, 0.17, 5), 'dark');
      this.add(cbox(1.5, 0.75, 1.1, 0.15), 'copper', 0, y + h * 0.22, zb - 1.25);
    }
    return this;
  }
  /** Video antenna: a short coax to a round cap, leaning back. */
  stubAntenna(x, y, z, h, lean = 0.45) {
    const p = [x, y + h * Math.cos(lean), z - h * Math.sin(lean)];
    this.add(tube([x, y, z], p, 0.16, 0.13, 6), 'dark');
    return this.add(lathe([[0.2, -0.3], [0.78, -0.12], [0.86, 0.22], [0.55, 0.52], [0.05, 0.6]], 12), 'accent', p[0], p[1], p[2], -lean);
  }
  /** A pair of control-link whips in a V. */
  whips(x, y, z, h, spread = 0.5) { return this.pair(tube([x, y, z], [x + Math.sin(spread) * h, y + Math.cos(spread) * h * 0.9, z - h * 0.35], 0.14, 0.09, 5), 'dark'); }
  /** GPS puck on a short mast. */
  gps(x, y, z, h, r = 1.1) {
    if (h > 0) this.add(tube([x, y, z], [x, y + h, z], 0.22, 0.22, 6), 'carbon');
    this.add(lathe([[r * 0.8, 0], [r, 0.12], [r, 0.42], [r * 0.7, 0.62], [0.05, 0.68]], 14), 'plate', x, y + h, z);
    return this.add(lathe([[r * 0.34, 0.6], [r * 0.3, 0.74]], 8), 'accent', x, y + h, z);
  }
  /** Tail lamps: two short light bars in a dark holder, seen from behind. */
  lamps(x, y, z, w = 1.3) { this.pair(cbox(w + 0.4, 0.8, 0.5, 0.1), 'dark', x, y, z); return this.pair(cbox(w, 0.4, 0.3, 0.05), 'lamp', x, y, z - 0.2); }
  /** The electronics stack on its four standoffs between y0 and y1. */
  stack(y0, y1, z, w = 3.2) {
    for (const k of [0.3, 0.68]) this.add(cbox(w, 0.24, w, 0.05), 'plate', 0, y0 + (y1 - y0) * k, z);
    this.add(cbox(w * 0.45, 0.4, w * 0.45, 0.06), 'dark', 0, y0 + (y1 - y0) * 0.45, z);
    return this.posts(w * 0.42, y0, y1, [z - w * 0.42, z + w * 0.42], 0.2, 'metal');
  }
  posts(x, y0, y1, zs, r = 0.3, mat = 'accent') { for (const z of zs) this.pair(tube([x, y0, z], [x, y1, z], r, r, 6), mat); return this; }

  /** A round guard at prop height on three struts, or a full duct with a flared lip. */
  guard(x, y, z, r, t) {
    this.add(ring([[r, -t], [r + t * 1.6, -t * 0.5], [r + t * 1.6, t * 0.7], [r, t]], 28), 'accent', x, y, z);
  }
  duct(x, y, z, r, h, t = 0.3, seg = 28) {
    this.add(ring([[r, -h * 0.62], [r + t, -h * 0.62], [r + t, h * 0.2], [r + t * 2.6, h * 0.34], [r + t * 1.9, h * 0.44], [r + t * 0.5, h * 0.34]], seg), 'accent', x, y, z);
    this.add(ring([[r + t * 0.6, -h * 0.34], [r + t * 1.5, -h * 0.34], [r + t * 1.5, -h * 0.2], [r + t * 0.6, -h * 0.2]], seg), 'dark', x, y, z);
  }

  build(mats) {
    const root = new THREE.Group(), geos = [], turn = new THREE.Matrix4().makeRotationY(Math.PI).scale(new THREE.Vector3(CM, CM, CM));
    const mesh = (geo, mat, parent) => { geos.push(geo); const m = new THREE.Mesh(geo, mats[mat.split(':')[0]]); m.name = mat; parent.add(m); return m; };
    for (const k in this.parts) mesh(mergeGeometries(this.parts[k]).applyMatrix4(turn), k, root);
    const props = this.props.map(p => {
      const holder = new THREE.Group(), spin = new THREE.Group();
      holder.position.set(-p.x * CM, p.y * CM, -p.z * CM);
      if (p.axis === 'z') holder.rotation.x = -HP;
      spin.rotation.y = p.turn; holder.add(spin); root.add(holder);
      mesh(p.geo.scale(CM, CM, CM), 'prop', spin);
      return { obj: spin, dir: p.dir, r: p.r, axis: p.axis, at: [p.x, p.y, p.z] };
    });
    root.userData.props = props;
    root.userData.dispose = () => { for (const g of geos) g.dispose(); for (const k in mats) mats[k].dispose(); };
    return root;
  }
}

/** Four corners of an X: calls fn(x, z, dir, i) with the diagonal pairs turning the same way. */
function corners(L, fn, stretch = 1) {
  [[-1, 1], [1, 1], [-1, -1], [1, -1]].forEach(([sx, sz], i) => fn(sx * L * Math.SQRT1_2, sz * L * Math.SQRT1_2 * stretch, i === 0 || i === 3 ? 1 : -1, i));
}
/** Flat arm from near the centre out to a motor pad at (x, z), `w` wide at the root, top at y. */
function flatArm(k, x, z, y, t, w, pad, mat = 'carbon') {
  const L = Math.hypot(x, z), a = Math.atan2(x, z), pts = [[w * 0.62, 0.5], [w * 0.5, L * 0.35], [w * 0.36, L - pad * 1.7]];
  for (let i = 0; i <= 6; i++) { const u = -0.35 + i / 6 * (Math.PI / 2 + 0.35); pts.push([Math.cos(u) * pad, L + Math.sin(u) * pad]); }
  pts[pts.length - 1][0] = 0.01;
  const s = new THREE.Shape([...pts, ...pts.slice().reverse().map(([px, pz]) => [-px, pz])].map(([px, pz]) => new THREE.Vector2(px, -pz)));
  k.add(finish(new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: false }).rotateX(-HP), 0.5), mat, 0, y - t, 0, 0, a);
}

const DESIGNS = {
  standard(k) {
    k.slab([[0, 8.8], [1.9, 8.8], [2.5, 7.4], [2.5, 4.6], [3.3, 2.6], [3.3, -2.6], [2.5, -4.6], [2.5, -7.6], [1.7, -8.8], [0, -8.8]], 0.5, -1.3, 'plate');
    k.slab([[0, 7.2], [1.7, 7.2], [2.5, 5.6], [2.3, 0], [2.5, -5.8], [1.6, -8.4], [0, -8.4]], 0.3, 2.0);
    k.posts(2.0, -1.4, 1.8, [6.2, 3.6, -3.8, -7.2]).stack(-1.3, 1.7, 0);
    k.add(cbox(2.8, 1.1, 2.6, 0.2), 'dark', 0, -0.4, -5.6);                         // video transmitter
    k.camera(0.35, 7.6, 1.15).battery(2.05, -0.6, 4.0, 3.4, 8.6);
    k.stubAntenna(0, 0.6, -8.6, 5.2).whips(1.2, 0.4, -8.4, 5.4, 0.75).lamps(1.5, -0.3, -9.0, 1.2);
    corners(17, (x, z, dir, i) => {
      flatArm(k, x, z, -0.8, 0.62, 2.5, 1.9);
      k.add(tube([x * 0.3, -0.7, z * 0.3], [x * 0.86, -0.7, z * 0.86], 0.24, 0.2, 5, 0.6), 'dark');              // motor wires along the arm
      k.add(cbox(1.9, 0.5, 3.0, 0.12), 'plate', x * 0.55, -0.6, z * 0.55, 0, Math.atan2(x, z));                  // speed controller
      k.tagged('foot', () => k.add(cbox(1.2, 1.5, 1.2, 0.3), 'accent', x * 1.0, -2.1, z * 1.0));                                        // landing foot
      k.motorProp(x, -0.8, z, 1.65, 7.0, dir, { turn: i * 0.9 });
    });
  },
  light(k) {
    k.slab([[0, 7.0], [1.2, 7.0], [1.7, 5.4], [1.5, 2.2], [2.1, 0.9], [2.1, -0.9], [1.5, -2.2], [1.7, -5.2], [1.0, -6.6], [0, -6.6]], 0.42, -1.0, 'plate');
    k.slab([[0, 5.8], [1.1, 5.8], [1.6, 4.4], [1.3, 0], [1.6, -4.4], [0.9, -6.2], [0, -6.2]], 0.26, 1.35);
    k.posts(1.25, -1.1, 1.2, [4.6, -4.6], 0.26).stack(-1.0, 1.1, 0, 2.5);
    k.camera(0.35, 6.2, 0.9, { tilt: 0.65 }).battery(1.4, -0.4, 3.0, 2.2, 6.4, { straps: 1 });
    k.stubAntenna(0, 0.6, -6.3, 3.4, 0.7).lamps(1.0, -0.2, -6.7, 0.9);
    corners(15, (x, z, dir, i) => {
      flatArm(k, x, z, -0.6, 0.45, 1.35, 1.45);
      k.tagged('foot', () => k.add(cbox(1.1, 1.0, 1.1, 0.25), 'dark', x, -1.5, z));
      k.motorProp(x, -0.6, z, 1.35, 5.4, dir, { turn: i * 0.9 });
      const y = 1.72;
      k.guard(x, y, z, 5.75, 0.24);
      const a = Math.atan2(x, z);
      for (const o of [-0.62, 0.62]) { const c = Math.sin(a + o), s = Math.cos(a + o); k.add(tube([x + c * 1.2, -0.8, z + s * 1.2], [x + c * 5.8, y - 0.1, z + s * 5.8], 0.2, 0.16, 5), 'carbon'); }
    });
  },
  heavy(k) {
    // armoured tub: chamfered hull with a lighter belly pan and cheek plates
    k.add(loft([[-9.6, 7.0, 3.0, 0, 5], [-7.6, 11.4, 4.6, 0, 6], [6.0, 11.4, 4.6, 0, 6], [9.0, 7.6, 3.2, -0.2, 5]], 20, 0.4), 'carbon');
    k.slab([[0, 7.6], [3.6, 7.6], [5.0, 5.4], [5.0, -6.6], [3.6, -8.6], [0, -8.6]], 0.5, 2.7, 'plate');
    k.pair(cbox(0.5, 2.6, 10, 0.2), 'plate', 5.85, 0, -0.8);
    for (const z of [-4.6, -2.8, -1.0, 0.8]) k.pair(cbox(0.4, 1.5, 0.9, 0.1), 'dark', 6.05, 0, z);              // cooling slots
    k.camera(0.6, 9.4, 1.3, { tilt: 0.3 }).battery(2.7, -0.6, 5.6, 4.0, 9.8);
    k.stubAntenna(2.4, 2.4, -8.2, 4.4).stubAntenna(-2.4, 2.4, -8.2, 4.4).lamps(2.4, 0.5, -9.8, 2.0);
    corners(18, (x, z, dir, i) => {
      const a = Math.atan2(x, z);
      k.add(tube([x * 0.3, -0.5, z * 0.3], [x * 0.97, -0.5, z * 0.97], 1.7, 1.25, 4, 0.62), 'carbon');
      k.add(tube([x * 0.38, 0.7, z * 0.38], [x * 0.86, 0.55, z * 0.86], 0.5, 0.4, 6), 'accent');                 // tie bar over the arm
      k.add(lathe([[2.0, -1.4], [2.3, -1.0], [2.3, 0], [1.9, 0.25]], 14), 'plate', x, 0, z);
      k.motorProp(x, 0.2, z, 2.05, 6.5, dir, { n: 4, chord: 0.27, turn: i * 0.9 });
      k.duct(x, 2.4, z, 6.95, 4.2, 0.36);
      for (const o of [0.9, -0.9, Math.PI]) { const c = Math.sin(a + o), s = Math.cos(a + o); k.add(tube([x + c * 1.6, -0.5, z + s * 1.6], [x + c * 7.1, 0.3, z + s * 7.1], 0.42, 0.34, 4, 1.4), 'carbon'); }
    });
    // bumper cage round the nose, on four struts to the tub
    const X = 6.6, Z = 15.4;
    k.tagged('cage', () => {
      for (const y of [2.6, -2.4]) {
        k.add(tube([-X, y, Z], [X, y, Z], 0.62, 0.62, 8), 'accent');
        k.pair(tube([X, y, Z], [4.0, y * 0.55, 7.4], 0.56, 0.5, 8), 'accent');
      }
      k.pair(tube([X, 2.6, Z], [X, -2.4, Z], 0.5, 0.5, 8), 'accent');                                                 // side posts only: nothing stands in front of the lens
      for (const y of [2.6, -2.4]) k.pair(finish(new THREE.SphereGeometry(0.72, 8, 6)), 'accent', X, y, Z);
    });
  },
  endurance(k) {
    // a slim faired fuselage slung under a long pack
    k.add(loft([[-11.5, 1.6, 1.2, 0.4], [-8.5, 4.4, 2.8, 0.1, 3], [-2, 5.6, 3.6, 0, 3.4], [5, 5.4, 3.5, 0, 3.4], [8.8, 3.6, 2.6, 0, 3], [10.2, 2.0, 1.4, 0]], 18), 'plate');
    k.add(loft([[-7.6, 3.6, 0.8, 1.7, 4], [6.6, 4.4, 0.8, 1.7, 4]], 14), 'carbon');
    k.camera(0.4, 9.8, 1.05, { tilt: 0.25, plates: false }).battery(2.0, -0.4, 6.0, 4.2, 14);
    k.add(lathe([[1.15, 0], [1.3, -0.5], [1.05, -1.5], [0.05, -1.9]], 14), 'dark', 0, -1.4, 4.2); k.add(finish(new THREE.SphereGeometry(0.62, 10, 8)), 'lens', 0, -2.7, 4.7);   // belly camera
    const st = [[2.4, 1.0, 1.6, 6.4, 0.75], [9.6, 2.2, -0.2, 4.4, 0.45], [10.8, 3.4, -1.3, 3.0, 0.25]];
    k.pair(wing(st), 'accent').pair(wingBand(st, 0.72, 0.84, { lift: 0.04 }), 'label');                         // wing stubs with raised tips
    k.gps(0, 6.0, -5.6, 1.6, 1.25).stubAntenna(1.5, 1.6, -9.2, 7.6, 0.3).stubAntenna(-1.5, 1.6, -9.2, 7.6, 0.3).lamps(1.1, 0.2, -11.0, 0.9);
    corners(22, (x, z, dir, i) => {
      k.add(tube([x * 0.12, -0.4, z * 0.12], [x * 0.96, -0.4, z * 0.96], 0.78, 0.6, 8), 'carbon');
      k.add(tube([x * 0.2, -0.4, z * 0.2], [x * 0.3, -0.4, z * 0.3], 1.05, 1.0, 8), 'plate');                    // folding joint
      k.add(lathe([[1.3, -0.9], [1.6, -0.6], [1.6, 0], [1.3, 0.2]], 12), 'plate', x, -0.2, z);
      k.tagged('foot', () => k.add(tube([x, -0.8, z], [x * 1.03, -4.2, z * 1.03], 0.3, 0.24, 6), 'carbon'));                             // legs
      k.motorProp(x, 0, z, 1.75, 7.8, dir, { n: 2, chord: 0.2, turn: i * 0.9 });
      k.guard(x, 3.0, z, 8.2, 0.26);
      const a = Math.atan2(x, z);
      for (const o of [-0.5, 0.5]) { const c = Math.sin(a + o), s = Math.cos(a + o); k.add(tube([x + c * 1.4, -0.3, z + s * 1.4], [x + c * 8.3, 2.9, z + s * 8.3], 0.22, 0.17, 5), 'carbon'); }
    });
  },
  sprint(k) {
    const R = 4.2;
    k.add(lathe([[2.2, -17.4], [3.4, -16.2], [R, -12], [R, 6], [R * 0.97, 9.6]], 24, 'z'), 'plate');
    k.add(lathe([[R * 0.97, 9.6], [R * 0.84, 14], [R * 0.6, 18.4], [R * 0.34, 21.6], [0.05, 23.4]], 24, 'z'), 'accent');
    for (const [z0, z1, m] of [[9.3, 9.8, 'dark'], [-4.2, -1.8, 'accent'], [-9.0, -8.6, 'dark']]) k.add(lathe([[R, z0 - 0.1], [R + 0.16, z0], [R + 0.16, z1], [R, z1 + 0.1]], 24, 'z'), m);
    k.tagged('top', () => {
      k.add(loft([[-7.4, 1.2, 0.8, 4.2, 3], [-5.4, 3.4, 2.2, 4.4, 3.4], [5.4, 3.4, 2.2, 4.4, 3.4], [8.2, 1.8, 0.7, 3.7, 3]], 14), 'batt');   // battery saddle
      k.add(cbox(1.7, 0.1, 4, 0.02), 'label', 0, 5.52, 0);
      k.add(loft([[8.4, 2.4, 1.6, 3.4, 2.4], [10.6, 2.9, 2.3, 3.3, 2.4], [12.2, 2.3, 2.0, 3.1, 2.2]], 14), 'carbon');                          // camera blister
      k.add(lathe([[0.86, 0], [0.8, 0.5], [0.5, 0.85], [0.04, 0.96]], 12, 'z'), 'lens', 0, 3.15, 12.1, -0.2);
    });
    k.add(lathe([[1.9, -17.2], [1.7, -17.9], [0.05, -18.0]], 14, 'z'), 'dark'); k.add(lathe([[1.0, -17.9], [0.05, -18.4]], 12, 'z'), 'lamp');
    k.stubAntenna(0, 4.0, -8.6, 3.0, 0.9);
    for (const rz of [0, 2.094, -2.094]) {                                            // three swept fins
      const fin = [[0, 3.6, -8.6, 8.0, 0.55], [0, 8.4, -13.6, 4.2, 0.24]];
      k.add(wing(fin, { up: true }), 'accent', 0, 0, 0, 0, 0, rz).add(wingBand(fin, 0.6, 0.74, { up: true, lift: 0.03 }), 'label', 0, 0, 0, 0, 0, rz);
    }
    for (let i = 0; i < 4; i++) {
      const sx = i % 2 ? 1 : -1, sy = i < 2 ? 1 : -1, x = sx * 9.6, y = sy * 2.3, z = -14.4;
      k.add(tube([sx * 3.0, sy * 1.5, z + 0.6], [x, y, z], 1.15, 0.85, 8, 0.5), 'carbon');
      k.add(lathe([[1.0, -1.0], [1.35, -0.7], [1.35, 0], [1.0, 0.1]], 12), 'plate', x, y, z);
      k.motorProp(x, y, z, 1.3, 5.2, i === 0 || i === 3 ? 1 : -1, { turn: i });
    }
  },
  wing(k) {
    const st = [[0, 0.8, 11, 20, 2.3], [6, 0.8, 8.2, 15, 1.7], [29, 1.0, -4.4, 6.4, 0.7], [30.2, 1.2, -5.6, 4.8, 0.3]];
    k.pair(wing(st), 'plate').pair(wingBand(st, 0.8, 0.88, { lift: 0.05 }), 'accent');
    k.add(loft([[-9.5, 3.2, 1.4, 1.4, 2.6], [-4, 6.4, 3.6, 1.5, 2.8], [5, 6.8, 4.0, 1.4, 2.8], [10, 5.0, 3.2, 1.2, 2.5], [12.4, 2.6, 1.8, 1.1, 2.2]], 20), 'carbon');   // centre pod
    k.add(loft([[-5.6, 2.8, 0.7, 3.3, 3], [-4.4, 4.2, 1.6, 3.4, 3.4], [4.4, 4.2, 1.6, 3.5, 3.4], [6.2, 2.6, 0.7, 3.1, 3]], 14), 'batt');
    k.add(cbox(2.2, 0.1, 4, 0.02), 'label', 0, 4.3, 0).add(cbox(4.5, 1.9, 0.9, 0.2), 'accent', 0, 3.4, -2.6);
    k.camera(1.2, 11.6, 1.0, { tilt: 0.1, plates: false });
    k.gps(0, 2.2, -6.6, 0, 1.1).stubAntenna(1.4, 1.6, -8.0, 4.0, 0.7).stubAntenna(-1.4, 1.6, -8.0, 4.0, 0.7);
    k.pair(cbox(10.5, 0.42, 2.7, 0.12), 'accent', 20, 0.98, -8.15, 0, -0.17);                                      // elevons
    k.pair(tube([13, 1.7, -4.6], [13.4, 1.4, -7.4], 0.14, 0.14, 5), 'metal');
    k.lamps(1.6, 1.2, -9.7, 1.2);
    for (const s of [-1, 1]) {
      const x = s * 14;
      k.add(lathe([[0.4, -6.6], [1.25, -4.2], [1.6, 0], [1.55, 4.0], [1.25, 5.0]], 14, 'z'), 'carbon', x, 0.8, 1.6);   // nacelle
      const h = k.motor(x, 0.8, 6.4, 1.45, 'z');
      k.prop(h[0], h[1], h[2], 7.8, s, { axis: 'z', n: 3, chord: 0.2, turn: s });
      k.add(lathe([[0.9, 0], [0.75, 0.8], [0.05, 1.6]], 10, 'z'), 'accent', x, 0.8, h[2] + 0.2);
    }
    const fin = [[29.6, -6.4, -8.6, 5.0, 0.3], [29.6, -1.5, -4.6, 7.4, 0.55], [29.6, 2.5, -4.8, 7.4, 0.55], [29.6, 7.6, -8.8, 5.0, 0.28]];
    k.pair(wing(fin, { up: true }), 'accent');                                                                     // tip fins: the landing legs
    for (const y of [-6.2, 7.4]) k.pair(cbox(0.7, 1.0, 1.6, 0.2), 'dark', 29.6, y, -13.4);                          // feet
  },
  micro(k) {
    const c = 4.35, r = 3.3;
    k.tagged('body', () => {
      k.slab([[0, 3.4], [1.5, 3.4], [2.1, 1.8], [2.1, -1.8], [1.5, -3.4], [0, -3.4]], 0.3, -0.5, 'plate');
      k.add(cbox(2.5, 0.8, 2.5, 0.12), 'dark', 0, -0.1, -0.2);
      k.add(loft([[-2.2, 1.0, 0.5, 0.6, 3], [-1.4, 2.6, 1.7, 1.0, 3], [1.4, 3.0, 2.3, 1.1, 3], [3.0, 2.5, 2.0, 0.8, 2.6], [3.8, 1.8, 1.4, 0.6, 2.4]], 16), 'accent');     // canopy
      k.camera(0.65, 3.6, 0.62, { tilt: 0.35, plates: false });
      k.add(cbox(1.7, 1.3, 5.6, 0.16), 'batt', 0, -1.35, -0.3).add(cbox(1.9, 1.5, 0.7, 0.1), 'label', 0, -1.35, 0.4);
      k.add(tube([0, 0.7, -2.0], [0, 2.6, -3.2], 0.1, 0.07, 5), 'dark').add(cbox(0.9, 0.3, 0.3, 0.06), 'lamp', 0, 0.2, -3.4);
    });
    corners(c * Math.SQRT2, (x, z, dir, i) => {
      const a = Math.atan2(x, z);
      k.duct(x, 0.5, z, r, 2.5, 0.2, 26);
      for (const o of [0.7, -0.7, Math.PI]) { const s = Math.sin(a + o), q = Math.cos(a + o); k.add(tube([x, -0.55, z], [x + s * r * 1.03, -0.55, z + q * r * 1.03], 0.26, 0.22, 4, 0.7), 'carbon'); }
      k.motorProp(x, -0.45, z, 0.72, r * 0.92, dir, { chord: 0.32, turn: i * 0.9 });
    });
  },
  hex(k) {
    const L = 21, pr = 6.9, RR = L + pr + 2.2, hexPlan = r => Array.from({ length: 6 }, (_, i) => { const a = i * Math.PI / 3; return [Math.sin(a) * r, Math.cos(a) * r]; });
    k.slab(hexPlan(9.4).reverse(), 0.6, -1.4, 'plate', false).slab(hexPlan(8.6).reverse(), 0.5, 2.0, 'plate', false);
    k.add(cbox(8.2, 2.6, 8.6, 0.5), 'dark', 0, 0.2, 0);
    for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3; k.add(tube([Math.sin(a) * 7.6, -1.6, Math.cos(a) * 7.6], [Math.sin(a) * 7.6, 2.0, Math.cos(a) * 7.6], 0.42, 0.42, 6), 'accent'); }
    k.camera(0.4, 10.2, 1.3, { tilt: 0.25 });                                                                     // looks out between the two front arms
    k.pair(cbox(3.3, 4.2, 12, 0.42), 'batt', 1.8, 4.1, 0);                                                          // twin packs under shared straps
    k.pair(cbox(2.2, 0.08, 3.6, 0.02), 'label', 1.8, 6.22, 0);
    for (const z of [-3.6, 3.6]) k.add(cbox(7.5, 4.6, 1.1, 0.2), 'accent', 0, 4.15, z);
    k.gps(0, 2.0, -7.4, 5.2, 1.3).stubAntenna(3.0, 2.0, -6.6, 6.0, 0.3).stubAntenna(-3.0, 2.0, -6.6, 6.0, 0.3).lamps(2.2, 0.3, -8.4, 1.8);
    for (let i = 0; i < 6; i++) {
      const a = i * Math.PI / 3, sx = Math.cos(a), sz = Math.sin(a), x = sx * L, z = sz * L;
      k.add(tube([sx * 5, -0.3, sz * 5], [x, -0.3, z], 1.05, 0.79, 8), 'carbon');
      k.tagged('hoop', () => k.add(tube([x, -0.3, z], [sx * RR, -0.3, sz * RR], 0.79, 0.7, 8), 'carbon'));       // on to the hoop
      k.add(tube([sx * 8.2, -0.3, sz * 8.2], [sx * 10, -0.3, sz * 10], 1.35, 1.3, 8), 'plate');
      k.add(lathe([[1.6, -1.2], [1.95, -0.8], [1.95, 0.3], [1.6, 0.5]], 12), 'plate', x, 0, z);
      k.motorProp(x, 0.4, z, 1.95, pr, i % 2 ? 1 : -1, { turn: i * 0.7 });
      k.tagged('hoop', () => k.add(tube([sx * RR, -1.6, sz * RR], [sx * RR, 4.6, sz * RR], 0.5, 0.42, 6), 'accent'));                        // posts carry the hoops
    }
    const hoop = (y, t) => k.add(ring([[RR - t, y], [RR - t * 0.5, y - t * 0.87], [RR + t * 0.5, y - t * 0.87], [RR + t, y], [RR + t * 0.5, y + t * 0.87], [RR - t * 0.5, y + t * 0.87]], 48), 'accent');
    k.tagged('hoop', () => { hoop(-0.3, 0.95); hoop(4.6, 0.6); });
    // front ram bar with a rubber face, braced to the hoop
    k.tagged('bar', () => k.add(cbox(20, 3.0, 1.6, 0.4), 'accent', 0, 1.4, RR + 1.1).add(cbox(18.6, 1.6, 0.7, 0.2), 'dark', 0, 1.4, RR + 1.95));
    k.tagged('hoop', () => {
      k.pair(tube([8.4, 1.4, RR + 0.6], [11.4, -0.3, RR - 2.4], 0.6, 0.6, 6), 'accent');
      k.pair(cbox(1.0, 5.4, 0.9, 0.2), 'accent', 6.0, 2.1, RR - 0.3);
    });
  },
};

export function buildDroneModel(id, look = {}, { split = false } = {}) {
  const kit = new Kit(split);
  (DESIGNS[id] || DESIGNS.standard)(kit);
  return kit.build(materials(look));
}
