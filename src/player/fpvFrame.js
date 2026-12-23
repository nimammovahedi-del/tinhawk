// The airframe's own parts as seen from its FPV camera: prop tips, guards, ducts, cages, ram bars, the Dart's
// nose cone, the Gannet's wing and pullers. Small low-poly 3D pieces hung on the camera, lit by the scene.
//
//   const frame = createFpvFrame(camera);   // adds its group to the camera
//   frame.setAirframe(id, look);            // rebuild for an airframe (hangar id and look colours)
//   frame.setMode('full' | 'minimal' | 'off')   // Settings > Frame in view (minimal: props and ducts only)
//   frame.update(dt, { visible, armed, spool, trauma, rattle })
//
// Placement: every piece is laid out in screen fractions (x: -1 left .. 1 right, y: -1 bottom .. 1 top), then put
// at depth D in front of the lens and sized from the live FOV and aspect, so the pieces sit in the same corners
// on any screen (wide monitor or phone) and whatever the speed widening does to the FOV.
//   'anchor' pieces (props, motors, ducts) are built in units of the frame half-height and keep their shape;
//   (motors, three-blade props and duct bands are the ones of the outside model, droneModels.js);
//   'screen' pieces (cages, bars, the wing, the nose rim) are built in screen fractions and stretch with the aspect.
// Drawing: the pieces are drawn last, after the depth buffer is cleared, so terrain on the pad or a wall at the
// nose never cuts through the drone's own frame (it is always nearer than anything outside it).
import * as THREE from 'three';
import { blade, lathe, put } from '../core/geo.js';

export const FRAME_MODES = ['full', 'minimal', 'off'];
const D = 1.2;              // metres in front of the lens (beyond the camera's near plane at any FOV)
const ORDER = 2000;
const LIGHT_K = 0.42;      // share of the scene light the frame parts take (see mat())         // render order: after everything in the scene

/** Spec of the pieces each airframe shows (pure data; Node tests read it). */
export const FRAME_SPECS = {
  // Warden: front props in the top corners, motors and arm stubs, the top plate's edge at the top
  standard: {
    props: [{ x: 0.84, y: 0.9, r: 0.42, tilt: 1.15, arm: 0.06 }],
    pieces: [{ type: 'standoffs', x: 0.36 }],
  },
  // Wisp: smaller props a little wider, thin arms, light prop guards
  light: {
    props: [{ x: 0.88, y: 0.92, r: 0.36, tilt: 1.15, arm: 0.035, guard: 0.025 }],
    pieces: [],
  },
  // Anvil: through the bumper cage, thick ducted guards
  heavy: {
    props: [{ x: 0.92, y: 0.97, r: 0.4, tilt: 1.15, arm: 0.09, duct: 0.3, guard: 0.055, blades: 4 }],
    pieces: [{ type: 'cage' }],
  },
  // Tern: long arms, so only small prop tips at the far edges
  endurance: {
    props: [{ x: 0.98, y: 0.98, r: 0.3, tilt: 1.15, arm: 0.03, guard: 0.02, blades: 2 }],
    pieces: [],
  },
  // Dart: no props in view (they are at the tail); the nose cone rings the picture
  sprint: { props: [], pieces: [{ type: 'rim' }] },
  // Gannet: wing edges and the two puller props in the bottom corners
  wing: {
    props: [{ x: 0.6, y: -0.86, r: 0.3, axis: 'z', nacelle: true }],
    pieces: [{ type: 'wing' }],
  },
  // Midge: big duct rims curving into the top corners
  micro: {
    props: [{ x: 0.95, y: 1.0, r: 0.5, tilt: 0.5, arm: 0, duct: 0.42, guard: 0.05 }],
    pieces: [],
  },
  // Drayman: the front ram bar along the bottom, the hoop over the top, two front props
  hex: {
    props: [{ x: 0.74, y: 1.0, r: 0.36, tilt: 1.15, arm: 0.07 }],
    pieces: [{ type: 'rambar' }, { type: 'hoop' }],
  },
};

export function frameSpec(id) { return FRAME_SPECS[id] || FRAME_SPECS.standard; }

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _d = new THREE.Vector3(), _y = new THREE.Vector3(0, 1, 0);

export function createFpvFrame(camera) {
  const root = new THREE.Group();
  root.name = 'fpv-frame';
  // clears the depth buffer just before the frame pieces are drawn (it sorts first among them)
  const clearer = new THREE.Mesh(new THREE.PlaneGeometry(0.001, 0.001), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, colorWrite: false, depthWrite: false, depthTest: false }));
  clearer.position.set(0, 0, -D); clearer.renderOrder = ORDER - 1; clearer.frustumCulled = false;
  clearer.onBeforeRender = r => r.clearDepth();
  root.add(clearer);
  const body = new THREE.Group(); root.add(body);
  if (camera) camera.add(root);

  let discMat = null, geos = [], mats = [], anchors = [], screens = [], spinners = [], discs = [], mode = 'full', id = '', t = 0;
  const api = { group: root, id: '', mode, pieces: 0 };

  function mat(color, opts = {}) {
    // the world's lights are bright (tuned for terrain seen from far off): the frame's own parts, close and mostly
    // seen from underneath, take a share of them so dark carbon reads dark and coloured guards keep their colour
    const { glow = 0.06, unlit = false, ...rest } = opts;
    const c = new THREE.Color(color);
    const m = unlit
      ? new THREE.MeshBasicMaterial({ color: c, fog: false, transparent: true, opacity: 1, depthWrite: true, depthTest: true, ...rest })
      : new THREE.MeshLambertMaterial({ color: c.clone().multiplyScalar(LIGHT_K), flatShading: true, fog: false, transparent: true, opacity: 1, depthWrite: true, depthTest: true, ...rest });
    if (!unlit) m.emissive = c.clone().multiplyScalar(glow);
    mats.push(m); return m;
  }
  function mesh(geo, m, parent) {
    geos.push(geo);
    const o = new THREE.Mesh(geo, m);
    o.renderOrder = ORDER + (m.opacity < 1 ? 2 : 1); o.frustumCulled = false; o.castShadow = false; o.receiveShadow = false;
    parent.add(o); return o;
  }
  /** A box from point a to point b (local coordinates), `w` thick. */
  function bar(parent, m, a, b, w, h = w) {
    _a.set(...a); _b.set(...b); _d.subVectors(_b, _a);
    const len = _d.length();
    const o = mesh(new THREE.BoxGeometry(w, len, h), m, parent);
    o.position.addVectors(_a, _b).multiplyScalar(0.5);
    o.quaternion.setFromUnitVectors(_y, _d.normalize());
    return o;
  }

  function clear() {
    for (const g of geos) g.dispose(); for (const m of mats) m.dispose();
    geos = []; mats = []; anchors = []; screens = []; spinners = []; discs = [];
    body.clear();
  }

  function build(airframeId, look = {}) {
    clear();
    id = airframeId; api.id = id;
    const spec = frameSpec(id);
    const accent = look.guard || '#9aa2ab', rotor = look.rotor || '#101216';
    const M = {
      frame: mat('#262a30'), plate: mat('#3c424a'), motor: mat('#6c737b'), dark: mat('#121417'), copper: mat('#7a4c26'), accent: mat(accent, { glow: 0.12 }),
      blade: mat(new THREE.Color(rotor).lerp(new THREE.Color(accent), 0.2), { opacity: 0.75, side: THREE.DoubleSide, depthWrite: false }),
      disc: mat(rotor, { opacity: 0.3, side: THREE.DoubleSide, depthWrite: false, glow: 0.05 }),
      tips: mat(new THREE.Color(rotor).lerp(new THREE.Color(accent), 0.35), { opacity: 0.5, side: THREE.DoubleSide, depthWrite: false, glow: 0.05 }),
      wing: mat('#b4bbc3'),
    };
    discMat = M.disc;
    for (const p of spec.props) for (const side of [-1, 1]) {
      const g = new THREE.Group(); body.add(g);
      anchors.push({ obj: g, x: side * p.x, y: p.y, kind: 'prop' });
      const holder = new THREE.Group(); g.add(holder);
      if (p.axis === 'z') {
        // a puller on the wing's leading edge: the disc faces the camera, the nacelle runs back toward it
        holder.rotation.x = Math.PI / 2;
        const nac = mesh(new THREE.CylinderGeometry(0.075, 0.1, 0.6, 8), M.motor, g); nac.rotation.x = Math.PI / 2; nac.position.set(0, 0, 0.32);
        mesh(new THREE.ConeGeometry(0.07, 0.12, 8), M.accent, g).rotation.x = -Math.PI / 2;
      } else {
        holder.rotation.set(p.tilt || 0, 0, -side * 0.12);
        // motor bell under the prop and the arm back toward the body (behind the lens, inward)
        for (const [pts, m] of [
          [[[0.062, -0.17], [0.082, -0.16], [0.082, -0.125], [0.06, -0.115]], M.dark], [[[0.064, -0.12], [0.064, -0.09]], M.copper],
          [[[0.08, -0.1], [0.085, -0.09], [0.085, -0.035], [0.064, -0.012], [0.024, -0.008]], M.motor], [[[0.028, -0.01], [0.028, 0.03], [0.012, 0.045]], M.accent]]) mesh(lathe(pts, 14), m, holder);
        // (the arm hangs on the untilted anchor: it runs back past the lens and out of the picture's edge)
        if (p.arm) bar(g, M.frame, [0, -0.12, 0.05], [side * 0.3, 0.05, 1.0], p.arm * 1.4, p.arm);
      }
      const spin = new THREE.Group(); holder.add(spin);
      const disc = mesh(new THREE.CircleGeometry(p.r, 28), M.disc, holder); disc.rotation.x = -Math.PI / 2; disc.position.y = 0.01;
      const tips = mesh(new THREE.RingGeometry(p.r * 0.86, p.r, 28), M.tips, holder); tips.rotation.x = -Math.PI / 2; tips.position.y = 0.012;
      discs.push(tips);
      const n = p.blades || 3;
      for (let i = 0; i < n; i++) mesh(put(blade(p.r * 0.97, p.r * 0.22, side), 0, 0, 0, 0, i / n * Math.PI * 2), M.blade, spin);
      spin.rotation.y = side * 0.7;
      spinners.push({ obj: spin, dir: side, axis: 'y' }); discs.push(disc);
      if (p.guard) {
        const ring = mesh(new THREE.TorusGeometry(p.r * 1.06, p.guard, 5, 30), M.accent, holder); ring.rotation.x = Math.PI / 2;
      }
      if (p.duct) {
        const duct = mesh(new THREE.CylinderGeometry(p.r * 1.06, p.r * 1.02, p.r * p.duct, 30, 1, true), mat(accent, { side: THREE.DoubleSide, glow: 0.16 }), holder);
        duct.position.y = -p.r * p.duct * 0.25;
        const lip = mesh(new THREE.TorusGeometry(p.r * 1.06, Math.max(0.025, p.guard || 0), 5, 30), M.accent, holder); lip.rotation.x = Math.PI / 2; lip.position.y = -p.r * p.duct * 0.75;
        const band = mesh(new THREE.CylinderGeometry(p.r * 1.075, p.r * 1.07, p.r * p.duct * 0.16, 30, 1, true), mat('#121417', { side: THREE.DoubleSide }), holder); band.position.y = -p.r * p.duct * 0.3;
      }
    }
    for (const pc of spec.pieces) {
      const g = new THREE.Group(); body.add(g);
      screens.push({ obj: g, kind: 'struct' });
      if (pc.type === 'standoffs') {
        // the camera cage: two standoffs and the top plate's edge just peeking in at the top
        for (const k of [-1, 1]) bar(g, M.frame, [k * pc.x, 0.9, 0], [k * pc.x * 1.05, 1.2, 0.2], 0.03, 0.03);
        bar(g, M.plate, [-pc.x * 1.3, 1.02, 0.1], [pc.x * 1.3, 1.02, 0.1], 0.03, 0.08);
      } else if (pc.type === 'cage') {
        // Anvil's bumper cage: a thick top bar, two side bars down the edges and corner braces
        const w = 0.06;
        bar(g, M.accent, [-0.78, 0.9, 0], [0.78, 0.9, 0], w, w);
        for (const k of [-1, 1]) {
          bar(g, M.accent, [k * 0.78, 0.9, 0], [k * 1.06, 0.18, 0.05], w * 0.9, w);
          bar(g, M.accent, [k * 0.78, 0.9, 0], [k * 1.1, 1.12, 0.1], w * 0.8, w);
          bar(g, M.frame, [k * 0.4, 0.9, 0], [k * 0.48, 1.15, 0.25], 0.05, 0.05);
        }
      } else if (pc.type === 'rim') {
        // Dart's nose cone around the lens: a dark rim that rings the picture, an accent band on its inner edge
        const dark = mat('#08090b', { unlit: true });
        const ring = mesh(new THREE.RingGeometry(1.24, 2.6, 56, 1), dark, g); ring.position.z = 0.02;
        const band = mesh(new THREE.RingGeometry(1.2, 1.25, 56, 1), mat(accent, { glow: 0.05 }), g); band.position.z = 0.0;
        const inner = mesh(new THREE.RingGeometry(1.1, 1.2, 56, 1), mat('#08090b', { unlit: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide }), g);
        inner.position.z = -0.01;
      } else if (pc.type === 'wing') {
        // Gannet's swept wing: the leading edges run out and back from the pod, into the bottom corners
        for (const k of [-1, 1]) {
          const s = new THREE.Shape();
          s.moveTo(k * 0.2, -1.25); s.lineTo(k * 0.3, -1.06); s.lineTo(k * 1.3, -0.58); s.lineTo(k * 1.3, -1.3); s.lineTo(k * 0.2, -1.3); s.closePath();
          const wg = mesh(new THREE.ShapeGeometry(s), M.wing, g); wg.material.side = THREE.DoubleSide;
          bar(g, M.plate, [k * 0.3, -1.06, 0.01], [k * 1.3, -0.58, 0.01], 0.035, 0.03);   // leading edge
          bar(g, M.accent, [k * 1.12, -0.66, 0.02], [k * 1.2, -1.3, 0.02], 0.05, 0.03);    // the tip fin (a landing leg)
        }
        const pod = mesh(new THREE.BoxGeometry(0.36, 0.2, 0.2), M.frame, g); pod.position.set(0, -1.18, 0.05);
      } else if (pc.type === 'rambar') {
        // Drayman's front ram bar along the bottom, on two posts
        bar(g, M.accent, [-1.25, -0.9, 0], [1.25, -0.9, 0], 0.075, 0.07);
        bar(g, M.dark, [-1.18, -0.9, -0.03], [1.18, -0.9, -0.03], 0.045, 0.03);      // its rubber face
        bar(g, M.accent, [-1.25, -0.84, 0.02], [1.25, -0.84, 0.02], 0.025, 0.03);
        for (const k of [-1, 1]) bar(g, M.frame, [k * 0.55, -0.9, 0], [k * 0.5, -1.35, 0.2], 0.06, 0.06);
      } else if (pc.type === 'hoop') {
        // the ram hoop arcing over the top of the picture
        const n = 12, pts = [];
        for (let i = 0; i <= n; i++) { const x = -1.25 + 2.5 * i / n; pts.push([x, 0.98 - 0.3 * x * x, 0.05 + 0.08 * x * x]); }
        for (let i = 0; i < n; i++) bar(g, M.accent, pts[i], pts[i + 1], 0.045, 0.045);
      }
    }
    api.pieces = anchors.length + screens.length;
    applyMode();
  }

  function applyMode() {
    for (const a of anchors) a.obj.visible = mode !== 'off';
    for (const s of screens) s.obj.visible = mode === 'full';
  }

  api.setAirframe = (airframeId, look) => { if (airframeId !== id) build(airframeId, look); else if (look) build(airframeId, look); };
  api.setMode = m => { mode = FRAME_MODES.includes(m) ? m : 'full'; api.mode = mode; applyMode(); };

  /** Size and place the pieces for the camera's live FOV and aspect; spin the props. */
  api.update = (dt, { visible = true, armed = true, spool = 1, trauma = 0, rattle = 0.3 } = {}) => {
    root.visible = visible && mode !== 'off' && body.children.length > 0;
    if (!root.visible || !camera) return;
    t += dt;
    const halfH = Math.tan(camera.fov * Math.PI / 360) * D, halfW = halfH * camera.aspect;
    // on a narrow (portrait) screen the props shrink with the width, so the two sides never meet in the middle
    const as = halfH * Math.min(1, Math.max(0.45, camera.aspect / 1.6));
    for (const a of anchors) { a.obj.position.set(a.x * halfW, a.y * halfH, -D); a.obj.scale.setScalar(as); }
    for (const s of screens) { s.obj.position.set(0, 0, -D); s.obj.scale.set(halfW, halfH, halfH); }
    // spinning props: a slow stroboscopic turn (what a camera shutter catches), blurred disc while armed
    const on = armed ? Math.min(1, 0.25 + spool) : 0;
    for (const s of spinners) s.obj.rotation.y += s.dir * dt * 7.5 * on;
    const flick = 0.85 + 0.15 * Math.sin(t * 91);
    for (const d of discs) { d.visible = on > 0.05; d.material.opacity = (d.material === discMat ? 0.42 : 0.62) * flick * on; }
    // a hard knock jolts the frame in view (a loose cage rattles more)
    const k = trauma * trauma * rattle;
    body.position.set(Math.sin(t * 61) * k * 0.03 * halfH, Math.sin(t * 47 + 1) * k * 0.04 * halfH, 0);
    body.rotation.z = Math.sin(t * 39 + 2) * k * 0.02;
  };
  api.dispose = () => { clear(); clearer.geometry.dispose(); clearer.material.dispose(); root.removeFromParent(); };
  return api;
}
