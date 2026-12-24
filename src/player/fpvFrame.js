// The airframe's own parts as seen from its FPV camera: props, guards, ducts, cage, ram bar, nose, wing.
// They are cut from the outside model itself (droneModels.js), so what the pilot sees is the drone in the hangar.
//
//   const frame = createFpvFrame(camera);   // adds its group to the camera
//   frame.setAirframe(id, look);            // rebuild for an airframe (hangar id and look colours)
//   frame.setMode('full' | 'minimal' | 'off')   // Settings > Frame in view (minimal: props and their guards only)
//   frame.update(dt, { visible, armed, spool, trauma, rattle })
//
// Placement: each airframe lists one or more shots. A shot is a region of the model and an eye point it is seen from
// (centimetres in the model's own axes: y up, z toward the nose); see FRAME_SPECS. The shots are framed at
// BASE_FOV and 16:9, then stretched with the live FOV and aspect, so the parts keep their place at the picture's
// edge on any screen and whatever the speed widening does to the FOV.
// One rule for all eight: the parts stay at the edge, and the middle of the picture (CLEAR) is always free.
// Drawing: the pieces are drawn last, after the depth buffer is cleared, so terrain on the pad or a wall at the
// nose never cuts through the drone's own frame (it is always nearer than anything outside it).
import * as THREE from 'three';
import { buildDroneModel } from './droneModels.js';

export const FRAME_MODES = ['full', 'minimal', 'off'];
export const BASE_FOV = 82, BASE_ASPECT = 16 / 9;
/** The part of the picture no frame part may enter, in screen fractions (0 centre .. 1 edge). */
export const CLEAR = { x: 0.45, y: 0.55 };
const SCALE = 15;         // the model is drawn this much larger, which leaves its picture unchanged but clears the near plane
const ORDER = 2000;       // render order: after everything in the scene
const LIGHT_K = 0.6;      // share of the scene light the frame parts take (see mat())
const TAN = Math.tan(BASE_FOV * Math.PI / 360);

/**
 * Which part of the model each airframe's camera sees, and from where (pure data; Node tests read it).
 *   eye     [y, z] of the eye point       part    (x, y, z) => keep this piece of the model
 *   tag     only the parts the model builds under this name (default: the untagged ones)
 *   spread  [x, y] cm the two sides (and top and bottom) are moved apart, which puts them at the picture's edge;
 *           hinge: nothing nearer the centre line than this moves
 *   twin    draw one side and its mirror image, so both corners match exactly
 *   lean    [degrees, z] tips the tops of the parts toward the eye about z, so a motor shows its side, not only its base
 */
export const FRAME_SPECS = {
  // Warden, Wisp, Tern: the front props, motors and arms in the top corners
  standard: { shots: [{ twin: true, eye: [-12.4, -5], spread: [11, 0], lean: [20, 12], part: (x, y, z) => z > 3 && Math.abs(x) > 3.4 }] },
  light: { shots: [{ twin: true, eye: [-13, -6], spread: [13, 0], lean: [20, 10.6], part: (x, y, z) => z > 3 && Math.abs(x) > 2.2 }] },
  endurance: { shots: [{ twin: true, eye: [-15.7, -4], spread: [15, 0], lean: [20, 15.6], part: (x, y, z) => z > 6 && Math.abs(x) > 4 }] },
  // Anvil: the ducts in the top corners, inside the bumper cage
  heavy: { shots: [{ twin: true, eye: [-13, -5], spread: [14, 0], part: (x, y, z) => z > 3 && Math.abs(x) > 5.4 }, { tag: 'cage', eye: [-0.8, 1.4], spread: [15.9, 9], part: () => true }] },
  // Dart: the camera blister looks out along the nose cone (the props are at the tail)
  sprint: { shots: [{ eye: [13, 2], part: (x, y, z) => z > -8 }] },
  // Gannet: from over the pod, the leading edges and the two pullers in the bottom corners
  wing: { shots: [{ eye: [14.6, -10], spread: [5.5, 0], hinge: 4, part: (x, y, z) => z > -9 }] },
  // Midge: the big duct rims in the top corners
  micro: { shots: [{ twin: true, eye: [-7, -3.6], spread: [7.4, 0], part: (x, y, z) => z > 0 }] },
  // Drayman: the two front props in the top corners, the ram bar and the hoop behind it along the bottom
  hex: { shots: [{ twin: true, eye: [-14, 0], spread: [13.5, 0], lean: [12, 18.2], part: (x, y, z) => z > 8 && Math.abs(x) > 4 }, { tag: 'bar', eye: [26.4, 1], spread: [42, 0], part: () => true }, { tag: 'hoop', eye: [23.4, 1], spread: [12, 0], part: (x, y, z) => z > 12 }] },
};

export function frameSpec(id) { return FRAME_SPECS[id] || FRAME_SPECS.standard; }

/** How far a shot moves a point sideways, and up or down (cm). */
function shift({ spread: [sx, sy] = [0, 0], hinge = 0 }, x, y) {
  const k = hinge ? Math.min(1, Math.max(0, (Math.abs(x) - hinge) / 2)) : 1;
  return [Math.sign(x) * sx * k, Math.sign(y) * sy];
}

/** The triangles of a model geometry (metres, nose toward -Z) whose centre `keep(x, y, z)` accepts (cm, nose +Z). */
function cut(geo, shot, keep) {
  const p = geo.attributes.position.array, n = geo.attributes.normal.array, P = [], N = [];
  for (let i = 0; i < p.length; i += 9) {
    const x = -(p[i] + p[i + 3] + p[i + 6]) * 100 / 3, y = (p[i + 1] + p[i + 4] + p[i + 7]) * 100 / 3, z = -(p[i + 2] + p[i + 5] + p[i + 8]) * 100 / 3;
    if (!keep(x, y, z) || (shot.twin && x > 0)) continue;
    const at = P.length;
    for (let k = i; k < i + 9; k += 3) {
      const [dx, dy] = shift(shot, -p[k] * 100, p[k + 1] * 100);
      P.push(p[k] - dx / 100, p[k + 1] + dy / 100, p[k + 2]); N.push(n[k], n[k + 1], n[k + 2]);
    }
    if (shot.twin) for (const k of [0, 6, 3]) { P.push(-P[at + k], P[at + k + 1], P[at + k + 2]); N.push(-N[at + k], N[at + k + 1], N[at + k + 2]); }
  }
  if (!P.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  return g;
}

const _hsl = {}, _grey = new THREE.Color('#a9b0b8');

export function createFpvFrame(camera) {
  const root = new THREE.Group();
  root.name = 'fpv-frame';
  // clears the depth buffer just before the frame pieces are drawn (it sorts first among them)
  const clearer = new THREE.Mesh(new THREE.PlaneGeometry(0.001, 0.001), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, colorWrite: false, depthWrite: false, depthTest: false }));
  clearer.position.set(0, 0, -1.2); clearer.renderOrder = ORDER - 1; clearer.frustumCulled = false;
  clearer.onBeforeRender = r => r.clearDepth();
  root.add(clearer);
  const body = new THREE.Group(); root.add(body);
  if (camera) camera.add(root);

  let geos = [], mats = {}, struct = [], spinners = [], discs = [], mode = 'full', id = '', t = 0;
  const api = { group: root, body, id: '', mode, pieces: 0, props: 0 };

  function mat(src, opts = {}) {
    // the world's lights are bright (tuned for terrain seen from far off): the frame's own parts, close and mostly
    // seen from underneath, take a share of them, and a little of their own colour so the shaded side still reads
    // seen from below against the sky, bare carbon would be a black hole: it is lifted to a dark grey here
    const c = src.color.clone(); if (c.getHSL(_hsl).l < 0.3) c.lerp(_grey, 0.22);
    const m = new THREE.MeshLambertMaterial({ color: c.clone().multiplyScalar(LIGHT_K), fog: false, transparent: true, side: src.side, ...opts });
    m.emissive = src.emissive && src.emissive.getHex() ? src.emissive.clone().multiplyScalar(0.5) : c.multiplyScalar(0.3);
    return m;
  }
  function mesh(geo, m, parent, order = 1) {
    geos.push(geo);
    const o = new THREE.Mesh(geo, m);
    o.renderOrder = ORDER + order; o.frustumCulled = false;
    parent.add(o); return o;
  }
  function clear() {
    for (const g of geos) g.dispose(); for (const k in mats) mats[k].dispose();
    geos = []; mats = {}; struct = []; spinners = []; discs = [];
    body.clear();
  }

  function build(airframeId, look = {}) {
    clear();
    id = airframeId; api.id = id;
    const model = buildDroneModel(id, look, { split: true }), props = model.userData.props;
    // a part belongs to a prop (and stays in 'minimal') when it sits within its guard's reach
    const nearProp = (x, y, z) => props.some(p => (p.axis === 'z' ? Math.hypot(x - p.at[0], y - p.at[1]) : Math.hypot(x - p.at[0], z - p.at[2])) < p.r * (p.axis === 'z' ? 0.4 : 1.35));
    for (const shot of frameSpec(id).shots) {
      const g = new THREE.Group();
      g.scale.setScalar(SCALE); g.position.set(0, -shot.eye[0] * SCALE / 100, shot.eye[1] * SCALE / 100);
      body.add(g);
      if (shot.lean) {                                          // turned about the cross line through [0, lean z]
        const [deg, z] = shot.lean, a = deg * Math.PI / 180, s = SCALE / 100;
        g.rotation.x = a; g.position.y -= z * s * Math.sin(a); g.position.z -= z * s * (1 - Math.cos(a));
      }
      for (const o of model.children) {
        const [name, tag] = o.name.split(':');
        if (!o.isMesh || tag !== shot.tag) continue;
        const m = mats[name] ||= mat(o.material);
        for (const near of [true, false]) {
          const geo = cut(o.geometry, shot, (x, y, z) => shot.part(x, y, z) && nearProp(x, y, z) === near);
          if (geo) { const piece = mesh(geo, m, g); if (!near) struct.push(piece); }
        }
      }
      for (const p of props) {
        if (shot.tag || !shot.part(...p.at)) continue;
        const holder = p.obj.parent.clone(false), spin = new THREE.Group();
        const twin = props.find(q => q.at[0] < 0 && Math.abs(q.at[2] - p.at[2]) < 0.1);
        spin.rotation.y = p.at[0] > 0 && twin ? Math.PI - twin.obj.rotation.y : p.obj.rotation.y;      // the two sides turn as mirror images
        holder.position.x -= shift(shot, p.at[0], 0)[0] / 100; holder.add(spin); g.add(holder);
        const src = p.obj.children[0];
        mesh(src.geometry.clone(), mats.prop ||= mat(src.material, { opacity: 0.85 }), spin, 2);
        mats.disc ||= mat(src.material, { opacity: 0.2, side: THREE.DoubleSide, depthWrite: false });
        const disc = mesh(new THREE.CircleGeometry(p.r / 100, 40), mats.disc, holder, 3); disc.rotation.x = -Math.PI / 2;
        spinners.push({ obj: spin, dir: p.dir }); discs.push(disc);
      }
    }
    model.userData.dispose();
    api.pieces = geos.length; api.props = spinners.length;
    applyMode();
  }

  function applyMode() { for (const o of struct) o.visible = mode === 'full'; }

  api.setAirframe = (airframeId, look) => { if (airframeId !== id || look) build(airframeId, look); };
  api.setMode = m => { mode = FRAME_MODES.includes(m) ? m : 'full'; api.mode = mode; applyMode(); };

  /** Fit the pieces to the camera's live FOV and aspect; spin the props. */
  api.update = (dt, { visible = true, armed = true, spool = 1, trauma = 0, rattle = 0.3 } = {}) => {
    root.visible = visible && mode !== 'off' && body.children.length > 0;
    if (!root.visible || !camera) return;
    t += dt;
    const f = Math.tan(camera.fov * Math.PI / 360) / TAN;
    body.scale.set(f * camera.aspect / BASE_ASPECT, f, 1);
    // spinning props: a slow stroboscopic turn (what a camera shutter catches) over a blurred disc while armed
    const on = armed ? Math.min(1, 0.25 + spool) : 0;
    for (const s of spinners) s.obj.rotation.y += s.dir * dt * 7.5 * on;
    for (const d of discs) d.visible = on > 0.05;
    if (mats.disc) mats.disc.opacity = 0.24 * (0.85 + 0.15 * Math.sin(t * 91)) * on;
    // a hard knock jolts the frame in view (a loose cage rattles more)
    const k = trauma * trauma * rattle;
    body.position.set(Math.sin(t * 61) * k * 0.03, Math.sin(t * 47 + 1) * k * 0.04, 0);
    body.rotation.z = Math.sin(t * 39 + 2) * k * 0.02;
  };
  api.dispose = () => { clear(); clearer.geometry.dispose(); clearer.material.dispose(); root.removeFromParent(); };
  return api;
}
