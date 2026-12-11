// Low-poly models of the four airframes (hangar turntable and thumbnails). Original designs, flat-shaded like the
// enemy drones, each well under 1500 triangles. Units: metres, nose toward -Z, thrust axis +Y.
//   buildDroneModel(id, look) -> THREE.Group; group.userData.props = [{ obj, dir }] spin about their Y axis;
//   group.userData.dispose() frees its geometries and materials.
//   Warden    standard 5-inch quad: X arms, top battery, camera in a front cage
//   Wisp      small racer: narrow stack, thin long arms, low battery, light prop guards
//   Anvil     heavy rammer: wide body, thick arms, a bumper cage around the nose, ducted guards
//   Tern      long-range: long arms, a big battery, small wing stubs and a tall antenna
import * as THREE from 'three';

const SPEC = {
  standard: { body: [0.13, 0.035, 0.17], arm: 0.17, armW: 0.022, armT: 0.012, prop: 0.064, motor: 0.017, batt: [0.05, 0.035, 0.09], guard: 0, cage: false, wings: false, mast: 0.05 },
  light: { body: [0.085, 0.026, 0.13], arm: 0.15, armW: 0.012, armT: 0.008, prop: 0.055, motor: 0.014, batt: [0.04, 0.024, 0.07], guard: 0.004, cage: false, wings: false, mast: 0.035 },
  heavy: { body: [0.17, 0.05, 0.2], arm: 0.17, armW: 0.036, armT: 0.02, prop: 0.068, motor: 0.022, batt: [0.06, 0.04, 0.1], guard: 0.011, cage: true, wings: false, mast: 0.04 },
  endurance: { body: [0.12, 0.035, 0.19], arm: 0.22, armW: 0.02, armT: 0.012, prop: 0.075, motor: 0.018, batt: [0.075, 0.05, 0.14], guard: 0.005, cage: false, wings: true, mast: 0.09 },
};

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

export function buildDroneModel(id, look = {}) {
  const s = SPEC[id] || SPEC.standard;
  const accent = new THREE.Color(look.guard || '#b9c0c8');
  const mats = {
    frame: new THREE.MeshStandardMaterial({ color: '#25282d', roughness: 0.6, metalness: 0.15, flatShading: true }),
    plate: new THREE.MeshStandardMaterial({ color: '#3b4048', roughness: 0.5, metalness: 0.2, flatShading: true }),
    motor: new THREE.MeshStandardMaterial({ color: '#6d747c', roughness: 0.35, metalness: 0.6, flatShading: true }),
    batt: new THREE.MeshStandardMaterial({ color: accent.clone().multiplyScalar(0.55).lerp(new THREE.Color('#2a2e34'), 0.35), roughness: 0.7, flatShading: true }),
    accent: new THREE.MeshStandardMaterial({ color: accent, roughness: 0.45, metalness: 0.1, flatShading: true }),
    prop: new THREE.MeshStandardMaterial({ color: new THREE.Color(look.rotor || '#101216').lerp(accent, 0.25), roughness: 0.5, flatShading: true, side: THREE.DoubleSide }),
    lens: new THREE.MeshStandardMaterial({ color: '#0b0d10', roughness: 0.15, metalness: 0.8, emissive: '#16324a', emissiveIntensity: 0.6 }),
  };
  const geos = [];
  const G = g => { geos.push(g); return g; };
  const root = new THREE.Group();
  const add = (geo, mat, x = 0, y = 0, z = 0, parent = root) => { const m = new THREE.Mesh(G(geo), mat); m.position.set(x, y, z); parent.add(m); return m; };
  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  const [bw, bh, bl] = s.body;

  // body: bottom plate, stack, top plate, battery and strap, camera with lens
  add(box(bw, 0.006, bl), mats.plate, 0, -bh / 2, 0);
  add(box(bw * 0.7, bh * 0.8, bl * 0.75), mats.frame, 0, 0, 0);
  add(box(bw * 0.92, 0.005, bl * 0.85), mats.plate, 0, bh / 2, 0);
  const [tw, th, tl] = s.batt;
  add(box(tw, th, tl), mats.batt, 0, bh / 2 + th / 2 + 0.003, 0.01);
  add(box(tw + 0.006, th + 0.004, 0.012), mats.accent, 0, bh / 2 + th / 2 + 0.003, 0.01);
  const cam = add(box(bw * 0.32, bh * 0.75, 0.03), mats.frame, 0, 0.004, -bl / 2 + 0.008);
  cam.rotation.x = -0.35;
  const lens = add(new THREE.CylinderGeometry(bw * 0.09, bw * 0.11, 0.016, 8), mats.lens, 0, 0.006, -bl / 2 - 0.012);
  lens.rotation.x = Math.PI / 2 - 0.35;
  // antenna mast at the back
  const mast = add(new THREE.CylinderGeometry(0.0025, 0.0025, s.mast, 4), mats.accent, 0, bh / 2 + s.mast / 2, bl / 2 - 0.01);
  mast.rotation.x = -0.3;
  add(new THREE.SphereGeometry(0.006, 6, 4), mats.accent, 0, bh / 2 + s.mast * 0.95, bl / 2 - 0.01 + Math.sin(0.3) * s.mast * 0.5);

  // arms, motors, props and guards in an X
  const props = [];
  [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz], i) => {
    const ang = Math.atan2(sz, sx), L = s.arm;
    const mx = Math.cos(ang) * L, mz = Math.sin(ang) * L;
    const arm = add(box(L, s.armT, s.armW), mats.frame, mx / 2, -bh / 2 + s.armT / 2, mz / 2);
    arm.rotation.y = -ang;
    if (s.cage) { const brace = add(box(L * 0.8, s.armT * 0.6, s.armW * 0.45), mats.accent, mx * 0.45, -bh / 2 + s.armT * 1.3, mz * 0.45); brace.rotation.y = -ang; }
    const my = -bh / 2 + s.armT;
    add(new THREE.CylinderGeometry(s.motor, s.motor * 1.05, s.motor * 1.2, 8), mats.motor, mx, my + s.motor * 0.6, mz);
    add(new THREE.CylinderGeometry(s.motor * 0.55, s.motor * 0.55, s.motor * 0.3, 8), mats.accent, mx, my + s.motor * 1.35, mz);
    // two-blade prop, slightly twisted blades
    const p = new THREE.Group(); p.position.set(mx, my + s.motor * 1.6, mz); root.add(p);
    for (const k of [-1, 1]) {
      const blade = add(box(s.prop, 0.0025, s.prop * 0.17), mats.prop, k * s.prop / 2, 0, 0, p);
      blade.rotation.x = k * 0.22;
    }
    p.rotation.y = i * 0.9;
    props.push({ obj: p, dir: i === 0 || i === 3 ? 1 : -1 });
    // prop guard ring (accent colour, as in first person)
    if (s.guard) {
      const ring = add(new THREE.TorusGeometry(s.prop * 1.08, s.guard, 4, 14), mats.accent, mx, my + s.motor * 1.6, mz);
      ring.rotation.x = Math.PI / 2;
    }
  });

  // Anvil: bumper cage around the nose
  if (s.cage) {
    const zf = -bl / 2 - 0.05, yb = 0.0, w = bw * 1.25, t = 0.012;
    add(box(w, t, t), mats.accent, 0, yb + 0.03, zf);
    add(box(w, t, t), mats.accent, 0, yb - 0.03, zf);
    for (const k of [-1, 1]) {
      add(box(t, 0.072, t), mats.accent, k * w / 2, yb, zf);
      const side = add(box(t, t, 0.07), mats.accent, k * w / 2, yb + 0.03, zf + 0.035);
      side.rotation.y = 0;
      add(box(t, t, 0.07), mats.accent, k * w / 2, yb - 0.03, zf + 0.035);
    }
    add(box(t * 0.8, 0.06, t * 0.8), mats.frame, 0, yb, zf - 0.004);
  }
  // Tern: wing stubs either side of the battery
  if (s.wings) {
    for (const k of [-1, 1]) {
      const wing = add(box(0.11, 0.005, 0.05), mats.accent, k * (bw / 2 + 0.05), bh / 2 - 0.002, 0.025);
      wing.rotation.z = k * -0.12; wing.rotation.y = k * 0.18;
      add(box(0.005, 0.022, 0.04), mats.plate, k * (bw / 2 + 0.105), bh / 2 + 0.006, 0.03);
    }
  }

  root.userData.props = props;
  root.userData.dispose = () => { for (const g of geos) g.dispose(); for (const k in mats) mats[k].dispose(); };
  return root;
}
