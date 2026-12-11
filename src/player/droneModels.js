// Low-poly models of the four airframes (hangar turntable and thumbnails). Original designs, flat-shaded like the
// enemy drones, each well under 1500 triangles. Units: metres, nose toward -Z, thrust axis +Y.
//   buildDroneModel(id, look) -> THREE.Group; group.userData.props = [{ obj, dir }] spin about their Y axis;
//   group.userData.dispose() frees its geometries and materials.
//   Warden    standard 5-inch quad: X arms, top battery, camera in a front cage
//   Wisp      small racer: narrow stack, thin long arms, low battery, light prop guards
//   Anvil     heavy rammer: wide body, thick arms, a bumper cage around the nose, ducted guards
//   Tern      long-range: long arms, a big battery, small wing stubs and a tall antenna
//   Dart      sprint interceptor: a bullet body, four motors round the tail, three fins
//   Gannet    tailsitter flying wing: swept wing, twin pullers, tip fins that are its landing legs
//   Midge     ducted micro: a tiny frame in four ducts
//   Drayman   heavy hexacopter: six arms and a hoop ram frame with a front bar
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
    frame: new THREE.MeshStandardMaterial({ color: '#4a5058', roughness: 0.6, metalness: 0.1, flatShading: true }),
    plate: new THREE.MeshStandardMaterial({ color: '#6c747e', roughness: 0.5, metalness: 0.15, flatShading: true }),
    motor: new THREE.MeshStandardMaterial({ color: '#a2aab2', roughness: 0.35, metalness: 0.5, flatShading: true }),
    batt: new THREE.MeshStandardMaterial({ color: accent.clone().multiplyScalar(0.55).lerp(new THREE.Color('#2a2e34'), 0.35), roughness: 0.7, flatShading: true }),
    accent: new THREE.MeshStandardMaterial({ color: accent, roughness: 0.45, metalness: 0.1, flatShading: true }),
    prop: new THREE.MeshStandardMaterial({ color: new THREE.Color(look.rotor || '#101216').lerp(accent, 0.25), roughness: 0.5, flatShading: true, side: THREE.DoubleSide }),
    lens: new THREE.MeshStandardMaterial({ color: '#0b0d10', roughness: 0.15, metalness: 0.8, emissive: '#16324a', emissiveIntensity: 0.6 }),
  };
  mats.accentDS = mats.accent.clone(); mats.accentDS.side = THREE.DoubleSide;
  const geos = [];
  const G = g => { geos.push(g); return g; };
  const root = new THREE.Group();
  const add = (geo, mat, x = 0, y = 0, z = 0, parent = root) => { const m = new THREE.Mesh(G(geo), mat); m.position.set(x, y, z); parent.add(m); return m; };
  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  if (BUILDERS[id]) {
    const props = [];
    BUILDERS[id]({ add, box, mats, G, root, props });
    root.userData.props = props;
    root.userData.dispose = () => { for (const g of geos) g.dispose(); for (const k in mats) mats[k].dispose(); };
    return root;
  }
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

// ---------------------------------------------------------------- the rule-breaking airframes (own shapes)
// Each builder gets the shared helpers: add(geo, mat, x, y, z, parent), box, mats, G and the props list.
function propBlades(ctx, parent, r, chord = 0.17) {
  for (const k of [-1, 1]) {
    const blade = ctx.add(ctx.box(r, 0.0025, r * chord), ctx.mats.prop, k * r / 2, 0, 0, parent);
    blade.rotation.x = k * 0.22;
  }
}
/** A spinning two-blade prop at x, y, z; axis 'y' (lift) or 'z' (a pusher / puller along the nose). */
function prop(ctx, x, y, z, r, dir, axis = 'y') {
  const holder = new THREE.Group(); holder.position.set(x, y, z); ctx.root.add(holder);
  if (axis === 'z') holder.rotation.x = Math.PI / 2;
  const p = new THREE.Group(); holder.add(p); propBlades(ctx, p, r);
  p.rotation.y = Math.random() * 3;
  ctx.props.push({ obj: p, dir });
  return holder;
}
const BUILDERS = {
  // Dart: a bullet fuselage with a pointed nose, four motors on short struts round the tail, three small fins
  sprint(ctx) {
    const { add, mats } = ctx;
    const L = 0.3, R = 0.042;
    const body = add(new THREE.CylinderGeometry(R, R * 0.92, L, 10), mats.plate, 0, 0, 0.02); body.rotation.x = Math.PI / 2;
    const nose = add(new THREE.ConeGeometry(R, 0.12, 10), mats.accent, 0, 0, -L / 2 + 0.02 - 0.06); nose.rotation.x = -Math.PI / 2;
    const band = add(new THREE.CylinderGeometry(R * 1.04, R * 1.04, 0.025, 10), mats.accent, 0, 0, 0.06); band.rotation.x = Math.PI / 2;
    const lens = add(new THREE.CylinderGeometry(0.012, 0.014, 0.012, 8), mats.lens, 0, R * 0.55, -L / 2 + 0.01); lens.rotation.x = Math.PI / 2 - 0.5;
    add(ctx.box(0.034, 0.02, 0.1), mats.batt, 0, R + 0.008, 0.03);
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * Math.PI / 2, ux = Math.cos(a), uy = Math.sin(a) * 0.55;
      const zT = L / 2 + 0.01, d = 0.085;
      const strut = add(ctx.box(d, 0.01, 0.022), mats.frame, ux * (R + d / 2), uy * (R + d / 2) * 0.6, zT - 0.02);
      strut.rotation.z = Math.atan2(uy * 0.6, ux);
      const mx = ux * (R + d), my = uy * (R + d) * 0.6;
      add(new THREE.CylinderGeometry(0.014, 0.015, 0.02, 8), mats.motor, mx, my + 0.008, zT - 0.02);
      prop(ctx, mx, my + 0.022, zT - 0.02, 0.05, i % 2 ? 1 : -1);
    }
    for (const [fx, fy, rz] of [[0, 1, 0], [0.87, -0.5, 2.09], [-0.87, -0.5, -2.09]]) {
      const fin = add(ctx.box(0.004, 0.05, 0.07), mats.accent, fx * (R + 0.02), fy * (R + 0.02), L / 2 - 0.02);
      fin.rotation.z = rz;
    }
  },
  // Gannet: a swept flying wing with twin pullers on the leading edge and two fins that are its landing legs
  wing(ctx) {
    const { add, mats } = ctx;
    const shape = new THREE.Shape();
    shape.moveTo(0, -0.11); shape.lineTo(0.3, 0.05); shape.lineTo(0.3, 0.11); shape.lineTo(0.06, 0.07); shape.lineTo(0, 0.09);
    shape.lineTo(-0.06, 0.07); shape.lineTo(-0.3, 0.11); shape.lineTo(-0.3, 0.05); shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.016, bevelEnabled: false });
    const w = add(geo, mats.plate, 0, 0.008, 0); w.rotation.x = Math.PI / 2;           // the plan shape lies flat (+y of the shape = aft)
    add(ctx.box(0.07, 0.035, 0.2), mats.frame, 0, 0.012, 0.0);                          // centre pod
    add(ctx.box(0.05, 0.022, 0.12), mats.batt, 0, 0.034, 0.02);
    const lens = add(new THREE.CylinderGeometry(0.012, 0.014, 0.014, 8), mats.lens, 0, 0.014, -0.105); lens.rotation.x = Math.PI / 2;
    for (const k of [-1, 1]) {
      const nx = k * 0.14;
      const nac = add(new THREE.CylinderGeometry(0.016, 0.014, 0.07, 8), mats.motor, nx, 0.008, -0.04); nac.rotation.x = Math.PI / 2;
      prop(ctx, nx, 0.008, -0.08, 0.075, k, 'z');
      const fin = add(ctx.box(0.006, 0.12, 0.07), mats.accent, k * 0.29, 0.0, 0.08);
      fin.rotation.x = 0.15;
      add(ctx.box(0.12, 0.004, 0.03), mats.accent, k * 0.2, 0.017, 0.085);               // elevon
    }
  },
  // Midge: a tiny frame inside four ducts
  micro(ctx) {
    const { add, mats } = ctx;
    add(ctx.box(0.05, 0.02, 0.06), mats.frame, 0, 0, 0);
    add(ctx.box(0.034, 0.016, 0.04), mats.batt, 0, 0.018, 0.004);
    const lens = add(new THREE.CylinderGeometry(0.008, 0.009, 0.01, 8), mats.lens, 0, 0.006, -0.034); lens.rotation.x = Math.PI / 2 - 0.3;
    const a = 0.055, r = 0.032;
    for (const [sx, sz, i] of [[-1, -1, 0], [1, -1, 1], [-1, 1, 2], [1, 1, 3]]) {
      const x = sx * a * 0.72, z = sz * a * 0.72;
      const duct = add(new THREE.CylinderGeometry(r + 0.004, r + 0.004, 0.022, 14, 1, true), mats.accent, x, 0.002, z);
      duct.material = mats.accentDS;
      add(new THREE.TorusGeometry(r + 0.004, 0.003, 4, 14), mats.accent, x, 0.013, z).rotation.x = Math.PI / 2;
      const brace = add(ctx.box(0.006, 0.006, Math.hypot(x, z) * 2), mats.frame, x / 2, -0.004, z / 2); brace.rotation.y = Math.atan2(x, z);
      add(new THREE.CylinderGeometry(0.008, 0.008, 0.012, 8), mats.motor, x, -0.002, z);
      prop(ctx, x, 0.006, z, r * 0.92, i === 0 || i === 3 ? 1 : -1);
    }
  },
  // Drayman: six arms, six motors and a hoop ram frame with a front bar
  hex(ctx) {
    const { add, mats } = ctx;
    add(new THREE.CylinderGeometry(0.085, 0.085, 0.04, 6), mats.frame, 0, 0, 0);
    add(new THREE.CylinderGeometry(0.075, 0.075, 0.006, 6), mats.plate, 0, 0.023, 0);
    add(ctx.box(0.07, 0.05, 0.12), mats.batt, 0, 0.05, 0.01);
    add(ctx.box(0.076, 0.054, 0.014), mats.accent, 0, 0.05, 0.01);
    const lens = add(new THREE.CylinderGeometry(0.014, 0.016, 0.016, 8), mats.lens, 0, 0.004, -0.09); lens.rotation.x = Math.PI / 2 - 0.3;
    const L = 0.21, pr = 0.07;
    for (let i = 0; i < 6; i++) {
      const ang = i * Math.PI / 3 + Math.PI / 6, x = Math.cos(ang) * L, z = Math.sin(ang) * L;
      const arm = add(ctx.box(L, 0.022, 0.03), mats.frame, x / 2, -0.008, z / 2); arm.rotation.y = -ang;
      add(new THREE.CylinderGeometry(0.02, 0.021, 0.026, 8), mats.motor, x, 0.008, z);
      prop(ctx, x, 0.026, z, pr, i % 2 ? 1 : -1);
    }
    // ram hoop round the whole frame, posts to the arms, and a front bar
    const RR = L + pr + 0.02;
    add(new THREE.TorusGeometry(RR, 0.009, 5, 36), mats.accent, 0, 0.0, 0).rotation.x = Math.PI / 2;
    add(new THREE.TorusGeometry(RR, 0.006, 4, 36), mats.accent, 0, 0.045, 0).rotation.x = Math.PI / 2;
    for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3; add(ctx.box(0.008, 0.05, 0.008), mats.accent, Math.cos(a) * RR, 0.022, Math.sin(a) * RR); }
    add(ctx.box(0.2, 0.026, 0.02), mats.accent, 0, 0.02, -RR - 0.012);
  },
};
