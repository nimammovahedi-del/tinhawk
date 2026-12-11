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

/** broadleaf: a visible trunk (about a quarter of the height), limbs, and a crown of 4-7 overlapping
 *  lumps at different heights inside an upright ellipsoid (crown height = ratio x width) */
function broadleaf(wood, seed, { lobes, R, ratio = 1.05, trunkF = 0.27, spread = 1, detail = 2, bush = false }) {
  const rng = mulberry32(seed), list = [];
  const ch = 2 * R * ratio, trunkTop = bush ? 0.1 : ch * trunkF / (1 - trunkF), lean = (rng() - 0.5) * 0.5, leanZ = (rng() - 0.5) * 0.4;
  const cy0 = trunkTop + ch * 0.5, top = [lean, trunkTop + ch * 0.18, leanZ];
  if (!bush) list.push(part(bar([0, -0.4, 0], top, 0.26 + R * 0.06, 0.16 + R * 0.03, 7), wood, (x, y) => 1.6 + 0.4 * Math.min(1, y / cy0)));
  const centres = [[lean, cy0 - ch * 0.04, leanZ, R * 0.74], [lean + (rng() - 0.5) * R * 0.5, cy0 + ch * 0.27, leanZ + (rng() - 0.5) * R * 0.4, R * (0.5 + rng() * 0.1)]];
  for (let k = 2; k < lobes; k++) {
    const a = k / (lobes - 2) * Math.PI * 2 + rng() * 1.1, hy = (rng() * 2 - 1) * 0.36, ring = Math.sqrt(Math.max(0.15, 1 - (hy / 0.5) ** 2));
    const d = R * (0.5 + rng() * 0.38) * spread * ring, r = R * (0.36 + rng() * 0.22);
    centres.push([lean + Math.cos(a) * d, cy0 + hy * ch, leanZ + Math.sin(a) * d, r]);
  }
  if (!bush) centres.forEach(([x, y, z, r], i) => { if (i > 1 && i < 6) list.push(part(bar(top, [x * 0.75 + lean * 0.25, y - r * 0.4, z * 0.75 + leanZ * 0.25], 0.1 + R * 0.025, 0.05, 4), wood, () => 1.7)); });
  const yLo = Math.min(...centres.map(c => c[1] - c[3])), yHi = Math.max(...centres.map(c => c[1] + c[3]));
  const crown = [];
  centres.forEach(([x, y, z, r], k) => {
    const g = lump(r, k < 2 ? detail : Math.max(1, detail - 1), seed * 13 + k * 7, 0.34, 1, 0.94, 1);
    const tint = 0.9 + rng() * 0.2;
    crown.push(part(g, '#ffffff', (px, py, pz) => {
      const up = Math.min(1, Math.max(0, (py + y - yLo) / (yHi - yLo))), out = Math.min(1, Math.hypot(px + x - lean, pz + z - leanZ) / (R * 1.2));
      return tint * (0.34 + 0.7 * Math.pow(up, 0.75)) * (0.72 + 0.36 * out);
    }, x, y, z, 0, rng() * 6, 0));
  });
  const cards = [];
  // broken edge up close: small tilted leaf-clump cards scattered over the lump surfaces (near mesh only)
  if (detail >= 2 || bush) {
    centres.forEach(([x, y, z, r], k) => {
      const nC = bush ? 5 : (k < 2 ? 22 : 12);
      for (let c = 0; c < nC; c++) {
        let dx = rng() * 2 - 1, dy = rng() * 1.6 - 0.45, dz = rng() * 2 - 1; const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
        const sz = r * (0.3 + rng() * 0.18), g = new THREE.CircleGeometry(sz * 0.5, 5);
        g.rotateZ(rng() * 6.28); g.rotateX(-Math.asin(Math.max(-1, Math.min(1, dy))) + (rng() - 0.5) * 0.9); g.rotateY(Math.atan2(dx, dz));
        const up = Math.min(1, Math.max(0, (y + dy * r - yLo) / (yHi - yLo))), sh = (0.5 + 0.7 * Math.pow(up, 0.7)) * (0.95 + rng() * 0.2);
        cards.push(part(g, '#ffffff', () => sh * (0.9 + rng() * 0.22), x + dx * r * (1.06 + rng() * 0.2), y + dy * r * (1.04 + rng() * 0.14), z + dz * r * (1.06 + rng() * 0.2)));
      }
    });
  }
  const cg = merge(cards.length ? [...crown, ...cards] : crown); softNormals(cg, lean, cy0, leanZ, -1e9, 0.35);
  list.push(cg);
  return merge(list);
}

/** conifer: a visible trunk and 5-7 overlapping tiers, each a ring of 7-9 drooping bough lobes whose
 *  ragged lower edge curls down and out, then back in to the trunk (no flat undersides). Tiers are
 *  rotated against each other and drift slightly off-axis; inside dark, tips light. */
function conifer(wood, seed, { tiers, H, R, narrow = 1, seg = 14 }) {
  const rng = mulberry32(seed), list = [], SEG = seg, base = H * 0.16;
  list.push(part(bar([0, -0.4, 0], [0, H * 0.8, 0], 0.3 * R / 3, 0.08, 7), wood, (x, y) => 1.8 + 0.3 * Math.min(1, y / H)));
  let ox = 0, oz = 0; const lx = (rng() - 0.5) * 0.06, lz = (rng() - 0.5) * 0.06;
  for (let t = 0; t < tiers; t++) {
    const f = t / (tiers - 1), y = base + f * (H - base) * 0.82, r = (R * Math.pow(1 - f * 0.9, 1.05) + 0.25) * narrow, h = (H - base) / tiers * 2.3;   // tiers overlap by about half
    ox += lx * h; oz += lz * h;
    const lobes = 7 + Math.floor(rng() * 3), ph = rng() * 6.28, rag = [], rr = [], ll = []; for (let l = 0; l < 9; l++) ll.push(0.6 + rng() * 0.7);   // unequal bough lengths
    for (let i = 0; i < 27; i++) rr.push(0.7 + rng() * 0.45); for (let i = 0; i < SEG; i++) rag.push(rr[Math.floor(i * 27 / SEG)]);   // same draws at any segment count (near and mid match)
    // profile (radius fraction, height): crown point, mid bough, drooping tip, curled-under edge, back to the trunk
    const prof = [[0.04, h * 0.55], [0.55, h * 0.02], [0.92, -h * 0.3], [1.0, -h * 0.22]];   // undersides hidden by the overlap
    const pos = [], col = [], idx = [];
    for (let i = 0; i < SEG; i++) {
      const a = i / SEG * Math.PI * 2, lp = (a + ph) / (Math.PI * 2) * lobes, li = ((Math.round(lp) % lobes) + lobes) % lobes, lob = Math.pow(Math.abs(Math.cos(lp * Math.PI)), 0.7), k = (0.55 + 0.45 * lob * ll[li]) * rag[i] * 1.05;
      for (let j = 0; j < prof.length; j++) {
        const [pr, py] = prof[j], rr = r * pr * (j ? k : 1), droop = j >= 2 ? -h * 0.12 * lob * rag[i] : 0;
        pos.push(Math.cos(a) * rr, py + droop, Math.sin(a) * rr);
        const sh = j === 0 ? 0.62 : j === 1 ? 0.8 : j === 2 ? 1.0 + 0.25 * lob : j === 3 ? 1.15 + 0.3 * lob * rag[i] : 0.35;
        const c = sh * (0.84 + 0.26 * f); col.push(c, c, c);
      }
    }
    const P = prof.length;
    for (let i = 0; i < SEG; i++) { const i2 = (i + 1) % SEG; for (let j = 0; j < P - 1; j++) { const a = i * P + j, b = i2 * P + j; idx.push(a, b, a + 1, b, b + 1, a + 1); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
    g.computeVertexNormals();
    const ng = g.toNonIndexed(); g.dispose();
    // colours: part() would overwrite, so set them directly
    const cn = new THREE.BufferGeometry(); cn.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); cn.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); cn.setIndex(idx);
    const cc = cn.toNonIndexed().attributes.color; ng.setAttribute('color', cc);
    ng.rotateY(rng() * 6.28); ng.translate(ox + (rng() - 0.5) * 0.15, y + h * 0.3, oz + (rng() - 0.5) * 0.15);
    list.push(ng);
  }
  { const sp = new THREE.ConeGeometry(0.22 * narrow, H * 0.16, 6, 1, true); list.push(part(sp, '#ffffff', (x, yy) => 0.7 + 0.25 * (yy / (H * 0.1)), ox, H * 0.93, oz)); }   // narrow spire leader
  for (const g of list) for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') g.deleteAttribute(k);
  const g = merge(list), p = g.attributes.position, n = g.attributes.normal;
  // soften: bough normals lean outward from the axis
  for (let i = 0; i < p.count; i++) { if (p.getY(i) < base) continue; const x = p.getX(i), z = p.getZ(i), l = Math.hypot(x, z) || 1; _v.set(n.getX(i) + x / l * 0.6, n.getY(i) + 0.2, n.getZ(i) + z / l * 0.6).normalize(); n.setXYZ(i, _v.x, _v.y, _v.z); }
  return g;
}

/** very low far-field versions, same silhouette and average colour, about 30 triangles */
function farBroad(wood, R, ratio, trunkF = 0.27, spread = 1) {
  const ch = 2 * R * ratio, tt = ch * trunkF / (1 - trunkF), cy = tt + ch * 0.5;
  // rounded crowns with a flattened underside: octahedra read as dark diamonds and inverted triangles on a far hill
  const dome = (g, k) => { const q = g.attributes.position; for (let i = 0; i < q.count; i++) if (q.getY(i) < 0) q.setY(i, q.getY(i) * k); g.computeVertexNormals(); return g; };
  const a = dome(new THREE.IcosahedronGeometry(1, 0), 0.45); a.rotateY(0.4); a.scale(R * 1.02 * spread, ch * 0.5, R * 1.02 * spread);
  const b = dome(new THREE.IcosahedronGeometry(1, 0), 0.5); b.scale(R * 0.62, ch * 0.32, R * 0.58);
  const tr = new THREE.PlaneGeometry(0.5, tt + 0.6); tr.translate(0, (tt + 0.6) / 2 - 0.4, 0);
  const sh = (x, y) => 0.68 + 0.2 * Math.max(-1, Math.min(1, y / (ch * 0.4)));
  return merge([part(tr, wood, () => 1.6), part(a, '#ffffff', sh, 0, cy - ch * 0.04, 0), part(b, '#ffffff', (x, y) => 0.78, R * 0.25, cy + ch * 0.22, 0)]);
}
function farCone(wood, R, H) {
  // one tapered irregular cone (no stacked discs), slightly flared and ragged at the foot
  const c = new THREE.CylinderGeometry(0.05, R * 0.95, H * 0.86, 5, 1, true), p = c.attributes.position;
  for (let i = 0; i < p.count; i++) { const y = p.getY(i), a = Math.atan2(p.getZ(i), p.getX(i)), k = 1 + 0.12 * Math.sin(a * 3 + y * 1.7) + (y < -H * 0.3 ? 0.08 : 0); p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); if (y < -H * 0.42) p.setY(i, y - 0.4 * Math.abs(Math.sin(a * 4))); }
  c.computeVertexNormals();
  return merge([part(new THREE.CylinderGeometry(0.12, 0.25, H * 0.2, 3, 1, true), wood, () => 1.9, 0, H * 0.1 - 0.4, 0),
    part(c, '#ffffff', (x, y) => 0.5 + 0.28 * Math.min(1, Math.max(0, y / (H * 0.86) + 0.5)), 0, H * 0.14 + H * 0.43, 0)]);
}

export function createTrees(game, theme, plan, foliage, opts = {}) {
  const group = new THREE.Group(); group.name = 'trees';
  const C = h => new THREE.Color(h);
  const wood = '#' + C(theme.rock).lerp(C(theme.roofs[0]), 0.35).getHexString();
  const flat = !!theme.flat;
  const det = flat || theme.toon ? 1 : 2;
  // species and variants: hi geometry, far geometry key
  const V = {
    con0: { hi: conifer(wood, 3, { tiers: 9, H: 13, R: 3.2 }), mid: conifer(wood, 3, { tiers: 9, H: 13, R: 3.2, seg: 8 }), far: 'cone' },
    con1: { hi: conifer(wood, 7, { tiers: 8, H: 10.5, R: 2.8, narrow: 1.0 }), mid: conifer(wood, 7, { tiers: 8, H: 10.5, R: 2.8, narrow: 1.0, seg: 8 }), far: 'cone' },
    con2: { hi: conifer(wood, 11, { tiers: 11, H: 16, R: 3.8, narrow: 0.95 }), mid: conifer(wood, 11, { tiers: 11, H: 16, R: 3.8, narrow: 0.95, seg: 8 }), far: 'cone' },
    bush0: { hi: broadleaf(wood, 21, { lobes: 3, R: 1.15, ratio: 0.8, spread: 1.1, detail: 1, bush: true }), far: 'bush' },
    bush1: { hi: broadleaf(wood, 23, { lobes: 3, R: 1.0, ratio: 0.9, detail: 1, bush: true }), far: 'bush' },
  };
  // broadleaf species: the same seed builds the near (detail 2 core lumps) and mid-ring (all detail 1) meshes
  for (const [k, seed, o, far] of [['brd0', 5, { lobes: 6, R: 3.3, ratio: 1.0 }, 'round'], ['brd1', 9, { lobes: 6, R: 2.6, ratio: 1.32, trunkF: 0.24 }, 'oval'],
    ['pop', 13, { lobes: 5, R: 1.7, ratio: 2.4, trunkF: 0.15, spread: 0.6 }, 'pop'], ['wide', 17, { lobes: 7, R: 3.9, ratio: 0.8, trunkF: 0.33, spread: 1.25 }, 'wide']])
    V[k] = { hi: broadleaf(wood, seed, { ...o, detail: det }), mid: det > 1 ? broadleaf(wood, seed, { ...o, detail: 1 }) : null, far };
  const FAR = {
    cone: farCone(wood, 3.1, 13), round: farBroad(wood, 3.3, 1.0), oval: farBroad(wood, 2.6, 1.32, 0.24), pop: farBroad(wood, 1.7, 2.4, 0.15, 0.6), wide: farBroad(wood, 3.9, 0.8, 0.33, 1.25),
    bush: (() => { const c = new THREE.OctahedronGeometry(1.3, 0); c.scale(1.25, 0.8, 1.25); return merge([part(c, '#ffffff', (x, y) => 0.62 + 0.18 * y, 0, 0.75, 0)]); })(),
  };
  for (const k in V) if (flat) V[k].hi.computeVertexNormals();

  // palettes and per-instance tint
  const treeCols = theme.tree.map(C), leaf = theme.tree.map(t => C(t).lerp(C(theme.grass[0]), 0.42)), autumn = C(theme.fields[2]).lerp(C(theme.roofs[2 % theme.roofs.length]), 0.35);
  const COL = new THREE.Color(), M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P3 = new THREE.Vector3(), S3 = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  const yellow = C(theme.grass[0]).lerp(C('#b8b44a'), 0.45), deep = C(theme.tree[0]).multiplyScalar(0.7);
  const tint = (pal, it, withAutumn) => {
    COL.copy(pal[Math.floor(it[5] * 97) % pal.length]).multiplyScalar(0.9 + it[5] * 0.42);
    const g = (it[5] * 371.3) % 1; if (withAutumn) COL.lerp(g < 0.5 ? deep : yellow, Math.abs(g - 0.5) * 0.9);   // yellow-green to deep green
    if (withAutumn && (it[5] * 1000) % 1 < 0.1) COL.lerp(autumn, 0.6);
  };
  const TILT = new THREE.Quaternion(), AX = new THREE.Vector3();
  // records per variant: positions and packed matrices / colours
  const rec = {}; for (const k in V) rec[k] = { pos: [], mat: [], col: [] };
  const add = (key, it, i, pal, autumnOk, sxz = 1, sy = 1, dy = -0.35) => {
    const v = (it[5] * 53.7 + i * 0.618) % 1, s = it[3] * (autumnOk && dy < 0 ? 0.72 + v * 0.62 : 1);   // strong per-instance scale
    Q.setFromAxisAngle(UP, it[4]); AX.set(Math.cos(it[4] * 3.1), 0, Math.sin(it[4] * 3.1)); TILT.setFromAxisAngle(AX, (v - 0.5) * 0.14); Q.premultiply(TILT);   // lean
    S3.set(s * sxz, s * sy * (0.88 + (i % 5) * 0.06), s * sxz); P3.set(it[0], it[1] + dy, it[2]); M.compose(P3, Q, S3);
    tint(pal, it, autumnOk); const r = rec[key]; r.pos.push(it[0], it[2]); r.mat.push(...M.elements); r.col.push(COL.r, COL.g, COL.b);
  };
  plan.veg.conifers.forEach((it, i) => add(['con0', 'con1', 'con2'][Math.floor(it[5] * 13.7) % 3], it, i, treeCols, false, 0.9 + ((it[5] * 41.3) % 1) * 0.25, 0.8 + ((it[5] * 91.3) % 1) * 0.5));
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
    const mk = (cap, name, shadow, geo = V[k].hi) => {
      const im = new THREE.InstancedMesh(geo, nearMat, cap); im.count = 0; im.frustumCulled = false; im.name = name;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.setColorAt(0, COL.setRGB(1, 1, 1)); im.instanceColor.setUsage(THREE.DynamicDrawUsage);
      if (!shadow) im.userData.noShadow = true; group.add(im); return im;
    };
    const bush = k.startsWith('bush');
    near[k] = { a: mk(Math.min(r.n, bush ? 1600 : 900), 'trees-near-' + k, !bush), b: bush ? null : mk(Math.min(r.n, 2000), 'trees-mid-' + k, false, V[k].mid || V[k].hi) };
  }
  // far: one chunked set per far shape (variants of a species share it)
  const farList = [], FCH = 640;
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
    const R0 = low ? 110 : (opts.r0 || 190), R1 = low ? 150 : (opts.r1 || 245);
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
