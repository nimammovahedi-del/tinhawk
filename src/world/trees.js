// Trees and bushes. Near the camera every tree is a detailed model (lumpy multi-lobe crowns with
// branches and soft normals, ragged drooping conifer tiers, several variants per species); beyond
// that the same trees are drawn as very low meshes in big spatial chunks. The two overlap in a
// band where a screen-space dither cross-fades them, so the swap never pops.
//   createTrees(game, theme, plan, mat, foliage) -> { group, update(dt), dispose(), counts }
//   foliage: { uniforms, make(mode) } from scenery.js (mode 0 plain, 1 near, 2 far)
// Item layout (plan.veg): [x, y, z, scale, rotY, rand]
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../core/math.js';

// ---------- geometry helpers ----------
const _c = new THREE.Color(), _v = new THREE.Vector3(), _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _s = new THREE.Vector3(1, 1, 1);
/** non-indexed copy with a colour attribute (shade(x, y, z) multiplies the colour) and moved by pos/rot */
function part(geo, color, shade, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  _m4.compose(_v.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s.set(1, 1, 1)); g.applyMatrix4(_m4);
  if (!g.attributes.normal) g.computeVertexNormals();
  const p = g.attributes.position, n = p.count, col = new Float32Array(n * 3); _c.set(color);
  for (let i = 0; i < n; i++) { const k = shade ? shade(p.getX(i), p.getY(i), p.getZ(i)) : 1; col[i * 3] = _c.r * k; col[i * 3 + 1] = _c.g * k; col[i * 3 + 2] = _c.b * k; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') g.deleteAttribute(k);
  return g;
}
const merge = list => { const g = mergeGeometries(list, false); g.computeBoundingSphere(); return g; };
/** smooth position-based wobble, identical for the duplicated vertices of a non-indexed solid (no cracks) */
const wob = (x, y, z, s) => 0.5 * Math.sin(x * 2.7 + s) + 0.3 * Math.sin(y * 3.9 + s * 1.7) + 0.25 * Math.sin(z * 4.6 + s * 2.3) + 0.15 * Math.sin((x + z) * 7.3 + y * 5.1 + s);
function lump(r, detail, seed, amp, sx = 1, sy = 0.86, sz = 1) {
  const g = new THREE.IcosahedronGeometry(r, detail), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const hj = Math.sin(Math.round(x * 9 / r) * 12.99 + Math.round(y * 9 / r) * 78.23 + Math.round(z * 9 / r) * 37.71 + seed) * 43758.55;
    const k = 1 + wob(x / r, y / r, z / r, seed) * amp + (hj - Math.floor(hj) - 0.5) * 0.22;   // smooth lobing plus a ragged leafy jitter
    p.setXYZ(i, x * k * sx, y * k * sy, z * k * sz);
  }
  return g;
}
/** soft crown normals: away from the crown centre, mixed with the facet normal and a little noise */
function softNormals(g, cx, cy, cz, yMin, facet = 0.3) {
  const p = g.attributes.position, n = g.attributes.normal;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i); if (y < yMin) continue;
    const x = p.getX(i) - cx, yy = (y - cy) * 1.15 + 0.6, z = p.getZ(i) - cz, l = Math.hypot(x, yy, z) || 1;
    const w = wob(p.getX(i) * 0.9, y * 0.9, p.getZ(i) * 0.9, 7) * 0.22;
    _v.set(x / l + w, yy / l + w * 0.5, z / l - w).multiplyScalar(1 - facet).addScaledVector(_v.clone().set(n.getX(i), n.getY(i), n.getZ(i)), facet).normalize();
    n.setXYZ(i, _v.x, _v.y, _v.z);
  }
}
const bar = (a, b, r0, r1, seg = 5) => {          // a tapered cylinder from a to b ([x, y, z])
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], len = Math.hypot(dx, dy, dz);
  const g = new THREE.CylinderGeometry(r1, r0, len, seg, 1, true); g.translate(0, len / 2, 0);
  _q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
  g.applyQuaternion(_q); g.translate(a[0], a[1], a[2]);
  return g;
};

/** broadleaf: trunk, a few branches and a crown of overlapping lumpy lobes */
function broadleaf(wood, seed, { lobes, H, R, flatten = 0.86, tall = 1, spread = 1, detail = 2 }) {
  const rng = mulberry32(seed), list = [];
  const trunkTop = H * 0.34, lean = (rng() - 0.5) * 0.3;
  const top = [lean, trunkTop, (rng() - 0.5) * 0.25];
  list.push(part(bar([0, -0.4, 0], top, 0.3 + R * 0.07, 0.22 + R * 0.04, 8), wood, (x, y) => 1.7 + 0.5 * Math.min(1, y / H)));
  const centres = [];
  for (let k = 0; k < lobes; k++) {
    const a = k / lobes * Math.PI * 2 + rng() * 0.9, d = k === 0 ? 0 : R * (0.55 + rng() * 0.45) * spread;
    const y = trunkTop + R * (k === 0 ? 1.0 : 0.45 + rng() * 1.0) * tall;
    const r = R * (k === 0 ? 0.7 : 0.4 + rng() * 0.22);
    centres.push([Math.cos(a) * d, y, Math.sin(a) * d, r]);
  }
  // limbs: from the trunk top out to each outer lobe, plus a leader up the middle
  centres.forEach(([x, y, z, r], i) => { if (i < 6) list.push(part(bar(top, [x * 0.8, y - r * 0.35, z * 0.8], i ? 0.16 + R * 0.02 : 0.2 + R * 0.03, 0.06, 5), wood, () => 1.8)); });
  const yLo = Math.min(...centres.map(c => c[1] - c[3] * flatten)), yHi = Math.max(...centres.map(c => c[1] + c[3] * flatten));
  const cy = (yLo + yHi) / 2;
  const crown = [];
  centres.forEach(([x, y, z, r], k) => {
    const g = lump(r, k < 3 ? detail : Math.max(1, detail - 1), seed * 13 + k * 7, 0.38, 1, flatten, 1);
    const tint = 0.92 + rng() * 0.16;
    crown.push(part(g, '#ffffff', (px, py, pz) => {
      const up = Math.min(1, Math.max(0, (py + y - yLo) / (yHi - yLo))), out = Math.min(1, Math.hypot(px + x, pz + z) / (R * 1.3));
      return tint * (0.36 + 0.66 * Math.pow(up, 0.8)) * (0.74 + 0.34 * out);
    }, x, y, z, 0, rng() * 6, 0));
  });
  const cg = merge(crown); softNormals(cg, 0, cy, 0, -1e9, 0.25);
  list.push(cg);
  return merge(list);
}

/** conifer: a visible trunk and ragged, drooping tiers with closed undersides */
function conifer(wood, seed, { tiers, H, R, narrow = 1 }) {
  const rng = mulberry32(seed), list = [], SEG = 12, base = H * 0.14;
  list.push(part(bar([0, -0.4, 0], [0, H * 0.75, 0], 0.32 * R / 3, 0.1, 7), wood, (x, y) => 1.9 + 0.3 * Math.min(1, y / H)));
  for (let t = 0; t < tiers; t++) {
    const f = t / (tiers - 1), y = base + f * (H - base) * 0.86, r = (R * Math.pow(1 - f * 0.86, 0.95) + 0.25) * narrow, h = (H - base) / tiers * 1.9;
    const g = new THREE.ConeGeometry(r, h, SEG, 1, true), p = g.attributes.position, rot = rng() * 6.28;
    const rag = []; for (let i = 0; i <= SEG; i++) rag.push(0.78 + rng() * 0.42); rag[SEG] = rag[0];
    for (let i = 0; i < p.count; i++) {
      if (p.getY(i) > 0) continue;
      const a = Math.atan2(p.getZ(i), p.getX(i)), si = Math.round(((a / (Math.PI * 2)) + 1) % 1 * SEG) % SEG, k = rag[si];
      p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); p.setY(i, p.getY(i) - r * 0.22 * k);   // droop at the tips
    }
    g.computeVertexNormals();
    const shade = (px, py) => (0.46 + 0.42 * Math.min(1, Math.max(0, (py - (y - h / 2)) / h))) * (0.82 + 0.3 * f);
    list.push(part(g, '#ffffff', shade, 0, y + h / 2, 0, 0, rot, 0));
    // underside: a shallow inverted cone from the rim back to the trunk, dark
    const u = new THREE.ConeGeometry(r * 0.92, h * 0.35, SEG, 1, true); u.rotateX(Math.PI);
    const up = u.attributes.position; for (let i = 0; i < up.count; i++) { if (up.getY(i) > 0) { const a = Math.atan2(up.getZ(i), up.getX(i)), si = Math.round(((a / (Math.PI * 2)) + 1) % 1 * SEG) % SEG, k = rag[si]; up.setX(i, up.getX(i) * k); up.setZ(i, up.getZ(i) * k); } }
    u.computeVertexNormals();
    list.push(part(u, '#ffffff', () => 0.34, 0, y + h * 0.5 - r * 0.2 - h * 0.15, 0, 0, rot, 0));
  }
  // soften: normals of the tier surfaces lean outward from the axis
  const g = merge(list), p = g.attributes.position, n = g.attributes.normal;
  for (let i = 0; i < p.count; i++) { if (p.getY(i) < base) continue; const x = p.getX(i), z = p.getZ(i), l = Math.hypot(x, z) || 1; _v.set(n.getX(i) + x / l * 0.5, n.getY(i) + 0.15, n.getZ(i) + z / l * 0.5).normalize(); n.setXYZ(i, _v.x, _v.y, _v.z); }
  return g;
}

/** very low far-field versions (matched average colour) */
function farRound(wood, R, H, sy = 0.86, sx = 1) {
  const c = new THREE.IcosahedronGeometry(R * 1.05, 0); c.scale(sx, sy, sx);
  // a single trunk quad (two triangles) is enough at this range
  const tr = new THREE.PlaneGeometry(0.45, H * 0.6); tr.translate(0, H * 0.3 - 0.4, 0);
  const g = merge([part(tr, wood, () => 1.6), part(c, '#ffffff', (x, y) => 0.6 + 0.2 * Math.max(-1, Math.min(1, y / R)), 0, H * 0.5 + R * 0.75, 0)]);
  return g;
}
function farCone(wood, R, H) {
  return merge([part(new THREE.CylinderGeometry(0.12, 0.25, H * 0.2, 3, 1, true), wood, () => 1.9, 0, H * 0.1 - 0.4, 0),
    part(new THREE.ConeGeometry(R * 0.92, H * 0.86, 6, 1, false), '#ffffff', (x, y) => 0.56 + 0.3 * Math.min(1, Math.max(0, y / (H * 0.86) + 0.5)), 0, H * 0.14 + H * 0.43, 0)]);
}

export function createTrees(game, theme, plan, foliage, opts = {}) {
  const group = new THREE.Group(); group.name = 'trees';
  const C = h => new THREE.Color(h);
  const wood = '#' + C(theme.rock).lerp(C(theme.roofs[0]), 0.35).getHexString();
  const flat = !!theme.flat;
  const det = flat || theme.toon ? 1 : 2;
  // species and variants: hi geometry, far geometry key
  const V = {
    con0: { hi: conifer(wood, 3, { tiers: 7, H: 13, R: 3.3 }), far: 'cone' },
    con1: { hi: conifer(wood, 7, { tiers: 6, H: 11, R: 3.6, narrow: 1.05 }), far: 'cone' },
    con2: { hi: conifer(wood, 11, { tiers: 8, H: 15, R: 2.7, narrow: 0.9 }), far: 'cone' },
    brd0: { hi: broadleaf(wood, 5, { lobes: 9, H: 9.5, R: 3.4, flatten: 0.9, detail: det }), far: 'round' },
    brd1: { hi: broadleaf(wood, 9, { lobes: 10, H: 9, R: 3.2, flatten: 0.95, tall: 1.15, detail: det }), far: 'round' },
    pop: { hi: broadleaf(wood, 13, { lobes: 7, H: 9, R: 1.8, tall: 2.6, spread: 0.4, detail: det }), far: 'pop' },
    wide: { hi: broadleaf(wood, 17, { lobes: 10, H: 7.5, R: 3.4, flatten: 0.7, spread: 1.5, detail: Math.max(1, det - 1) }), far: 'wide' },
    bush0: { hi: (() => { const g = broadleaf(wood, 21, { lobes: 4, H: 0.2, R: 1.15, flatten: 0.8, spread: 1.1, detail: 1 }); return g; })(), far: 'bush' },
    bush1: { hi: broadleaf(wood, 23, { lobes: 3, H: 0.1, R: 1.0, flatten: 0.9, spread: 1.0, detail: 1 }), far: 'bush' },
  };
  const FAR = {
    cone: farCone(wood, 3.1, 13), round: farRound(wood, 3.4, 9.5), pop: farRound(wood, 1.9, 9, 2.4), wide: farRound(wood, 4.0, 7.5, 0.6, 1.15),
    bush: (() => { const c = new THREE.IcosahedronGeometry(1.25, 0); c.scale(1.2, 0.8, 1.2); return merge([part(c, '#ffffff', (x, y) => 0.62 + 0.18 * y, 0, 0.75, 0)]); })(),
  };
  for (const k in V) if (flat) V[k].hi.computeVertexNormals();

  // palettes and per-instance tint
  const treeCols = theme.tree.map(C), leaf = theme.tree.map(t => C(t).lerp(C(theme.grass[0]), 0.42)), autumn = C(theme.fields[2]).lerp(C(theme.roofs[2 % theme.roofs.length]), 0.35);
  const COL = new THREE.Color(), M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P3 = new THREE.Vector3(), S3 = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  const tint = (pal, it, withAutumn) => { COL.copy(pal[Math.floor(it[5] * 97) % pal.length]).multiplyScalar(0.9 + it[5] * 0.42); if (withAutumn && (it[5] * 1000) % 1 < 0.1) COL.lerp(autumn, 0.55); };
  // records per variant: positions and packed matrices / colours
  const rec = {}; for (const k in V) rec[k] = { pos: [], mat: [], col: [] };
  const add = (key, it, i, pal, autumnOk, sxz = 1, sy = 1, dy = -0.35) => {
    Q.setFromAxisAngle(UP, it[4]); const s = it[3]; S3.set(s * sxz, s * sy * (0.9 + (i % 5) * 0.06), s * sxz); P3.set(it[0], it[1] + dy, it[2]); M.compose(P3, Q, S3);
    tint(pal, it, autumnOk); const r = rec[key]; r.pos.push(it[0], it[2]); r.mat.push(...M.elements); r.col.push(COL.r, COL.g, COL.b);
  };
  plan.veg.conifers.forEach((it, i) => add(['con0', 'con1', 'con2'][Math.floor(it[5] * 13.7) % 3], it, i, treeCols, false));
  const shapeOf = it => (it[5] * 7.31) % 1;
  plan.veg.broadleaf.forEach((it, i) => { const s = shapeOf(it); add(s < 0.14 ? 'pop' : s < 0.32 ? 'wide' : (Math.floor(it[5] * 31) % 2 ? 'brd0' : 'brd1'), it, i, leaf, true); });
  plan.veg.bushes.forEach((it, i) => add(i % 3 ? 'bush0' : 'bush1', it, i, leaf, true, 1.15, 1, 0.05));
  for (const k in rec) { const r = rec[k]; r.n = r.pos.length / 2; r.pos = new Float32Array(r.pos); r.mat = new Float32Array(r.mat); r.col = new Float32Array(r.col); }

  // near meshes (rebuilt as the camera moves) and far chunks (static)
  const nearMat = foliage.make(1), farMat = foliage.make(2), U = foliage.uniforms;
  const CELL = 64, grid = {}; // variant -> Map(cellKey -> [indices])
  const near = {}, owned = [];
  for (const k in V) {
    const r = rec[k]; if (!r.n) continue;
    const g = new Map(); for (let i = 0; i < r.n; i++) { const key = Math.floor(r.pos[i * 2] / CELL) + ',' + Math.floor(r.pos[i * 2 + 1] / CELL); let l = g.get(key); if (!l) g.set(key, l = []); l.push(i); }
    grid[k] = g;
    // two sets: the closest trees cast shadows, the ring beyond them does not (halves the shadow pass)
    const mk = (cap, name, shadow) => {
      const im = new THREE.InstancedMesh(V[k].hi, nearMat, cap); im.count = 0; im.frustumCulled = false; im.name = name;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.setColorAt(0, COL.setRGB(1, 1, 1)); im.instanceColor.setUsage(THREE.DynamicDrawUsage);
      if (!shadow) im.userData.noShadow = true; group.add(im); return im;
    };
    const bush = k.startsWith('bush');
    near[k] = { a: mk(Math.min(r.n, bush ? 1600 : 900), 'trees-near-' + k, !bush), b: bush ? null : mk(Math.min(r.n, 2000), 'trees-mid-' + k, false) };
  }
  // far: one chunked set per far shape (variants of a species share it)
  const farList = [], FCH = 1280;
  const farGroups = {};
  for (const k in V) { const f = V[k].far; (farGroups[f] = farGroups[f] || []).push(k); }
  for (const f in farGroups) {
    const buckets = new Map();
    for (const k of farGroups[f]) { const r = rec[k]; for (let i = 0; i < r.n; i++) { const key = Math.floor(r.pos[i * 2] / FCH) + ',' + Math.floor(r.pos[i * 2 + 1] / FCH); let l = buckets.get(key); if (!l) buckets.set(key, l = []); l.push(k, i); } }
    for (const l of buckets.values()) {
      const n = l.length / 2, im = new THREE.InstancedMesh(FAR[f], farMat, n);
      for (let j = 0; j < n; j++) { const r = rec[l[j * 2]], i = l[j * 2 + 1]; im.instanceMatrix.array.set(r.mat.subarray(i * 16, i * 16 + 16), j * 16); im.setColorAt(j, COL.setRGB(r.col[i * 3], r.col[i * 3 + 1], r.col[i * 3 + 2])); }
      im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true; im.computeBoundingSphere();
      im.name = 'trees-far-' + f; im.matrixAutoUpdate = false; im.userData.noShadow = true; im.userData.small = f === 'bush';
      group.add(im); farList.push(im);
    }
  }

  const last = new THREE.Vector3(1e9, 0, 1e9);
  let lastR = 0;
  function rebuild(cx, cz, R) {
    const reach = R + 40, c0 = Math.floor((cx - reach) / CELL), c1 = Math.floor((cx + reach) / CELL), r0 = Math.floor((cz - reach) / CELL), r1 = Math.floor((cz + reach) / CELL), R2 = reach * reach;
    const SH2 = 140 * 140;
    for (const k in near) {
      const { a, b } = near[k], r = rec[k], g = grid[k], cnt = [0, 0];
      for (let cxi = c0; cxi <= c1; cxi++) for (let czi = r0; czi <= r1; czi++) {
        const l = g.get(cxi + ',' + czi); if (!l) continue;
        for (const i of l) {
          const dx = r.pos[i * 2] - cx, dz = r.pos[i * 2 + 1] - cz, d2 = dx * dx + dz * dz; if (d2 > R2) continue;
          const w = !b || d2 < SH2 ? 0 : 1, im = w ? b : a, n = cnt[w]; if (n >= im.instanceMatrix.count) continue;
          im.instanceMatrix.array.set(r.mat.subarray(i * 16, i * 16 + 16), n * 16); const CA = im.instanceColor.array; CA[n * 3] = r.col[i * 3]; CA[n * 3 + 1] = r.col[i * 3 + 1]; CA[n * 3 + 2] = r.col[i * 3 + 2]; cnt[w]++;
        }
      }
      for (const [im, n] of [[a, cnt[0]], [b, cnt[1]]]) if (im) { im.count = n; im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true; }
    }
  }

  function update() {
    const cam = game.camera; if (!cam) return;
    const low = game.settings?.quality === 'low';
    const R0 = low ? 110 : (opts.r0 || 210), R1 = low ? 150 : (opts.r1 || 270);
    U.uR0.value = R0; U.uR1.value = R1;
    const p = cam.position;
    if (Math.hypot(p.x - last.x, p.z - last.z) > 20 || R1 !== lastR) { rebuild(p.x, p.z, R1); last.copy(p); lastR = R1; }
    const fogFar = game.scene && game.scene.fog ? game.scene.fog.far * 1.02 : 1e9, farCut = low ? Math.min(fogFar, fogFar * 0.5 + 400) : fogFar;
    for (const im of farList) {
      const bs = im.boundingSphere, d = p.distanceTo(bs.center);
      im.visible = d - bs.radius < (im.userData.small ? Math.min(farCut, low ? 200 : 700) : farCut) && d + bs.radius > R0;
    }
  }
  function dispose() {
    for (const k in V) V[k].hi.dispose(); for (const f in FAR) FAR[f].dispose();
    owned.forEach(o => o.dispose());
  }
  const counts = {}; for (const k in rec) counts[k] = rec[k].n;
  return { group, update, dispose, counts };
}
