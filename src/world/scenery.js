// Everything that fills the valley but is not a defended target: forests, hedgerows, fences, rocks,
// hay bales, farms, hamlets, power-station yard clutter, vehicles, street lamps, ponds, pylons and
// wind turbines. Positions come from the shared ground plan (plan.js) so they line up with the
// painted ground map. None of it has collision or health.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32, hash2 } from '../core/math.js';
import { heightAt } from './terrain.js';
import { createWater } from './water.js';
import { createLife } from './life.js';
import { createPower } from './power.js';

const HALF_PI = Math.PI / 2;

// ---------- small geometry toolkit ----------
function paint(geo, color, shadeFn) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const pos = g.attributes.position, n = pos.count, col = new Float32Array(n * 3), c = new THREE.Color(color);
  for (let i = 0; i < n; i++) { const k = shadeFn ? shadeFn(pos.getX(i), pos.getY(i), pos.getZ(i)) : 1; col[i * 3] = c.r * k; col[i * 3 + 1] = c.g * k; col[i * 3 + 2] = c.b * k; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
/** Collects painted primitives and merges them into one vertex-coloured geometry. */
class Builder {
  constructor() { this.list = []; }
  add(geo, color, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, shadeFn = null) {
    const g = paint(geo, color, shadeFn);
    _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s.set(1, 1, 1));
    g.applyMatrix4(_m);
    this.list.push(g);
    return this;
  }
  /** add a geometry already expressed in a local frame, then move that frame to world (pos + Y rotation) */
  place(sub, x, y, z, rotY) {
    _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(0, rotY, 0)), _s.set(1, 1, 1));
    for (const g of sub.list) { g.applyMatrix4(_m); this.list.push(g); }
  }
  get empty() { return this.list.length === 0; }
  build(flat) {
    const g = mergeGeometries(this.list, false);
    if (flat) g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const cyl = (rt, rb, h, n = 10, open = false) => new THREE.CylinderGeometry(rt, rb, h, n, 1, open);
/** Gable roof prism: ridge along X, eaves at y = 0, ridge at y = h. */
function gable(w, h, d) {
  const x = w / 2, z = d / 2;
  const v = [
    -x, 0, z, x, 0, z, x, h, 0, -x, 0, z, x, h, 0, -x, h, 0,      // front slope
    x, 0, -z, -x, 0, -z, -x, h, 0, x, 0, -z, -x, h, 0, x, h, 0,   // back slope
    -x, 0, -z, -x, 0, z, -x, h, 0,                                // gable ends
    x, 0, z, x, 0, -z, x, h, 0,
    -x, 0, -z, x, 0, -z, x, 0, z, -x, 0, -z, x, 0, z, -x, 0, z,   // underside
  ];
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.computeVertexNormals();
  return g;
}
const aoY = (h, lo = 0.72) => (x, y) => lo + (1 - lo) * Math.min(1, Math.max(0, y / h + 0.5));   // darker towards the bottom of a centred primitive

export function createScenery(game, theme, mat, plan) {
  const group = new THREE.Group(); group.name = 'scenery';
  const flat = !!theme.flat;
  const C = h => new THREE.Color(h);
  const mixHex = (a, b, t) => '#' + C(a).lerp(C(b), t).getHexString();
  const vcMat = mat('#ffffff', { vc: true });                     // structures (gets wall grunge on detailed themes)
  const plainMat = mat('#ffffff', { vc: true, plain: true });      // vegetation and small props
  const owned = [];
  const culled = [];           // instanced chunks that are hidden when beyond the fog
  const wood = mixHex(theme.rock, theme.roofs[0], 0.35), darkMetal = mixHex(theme.metal, '#101214', 0.45);

  // ---------- instancing in spatial chunks ----------
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0), P3 = new THREE.Vector3(), S3 = new THREE.Vector3(), COL = new THREE.Color();
  // foliage: shared material for trees, bushes, willows, reeds and hedges with a wind sway (world
  // space, grows with height above the instance base) and a leaf-clump noise in the colour
  const foliageU = { uTime: { value: 0 }, uWind: { value: new THREE.Vector2(2, 0.6) } };
  const foliageMat = mat('#ffffff', { vc: true, plain: true, foliage: 1 });
  foliageMat.onBeforeCompile = sh => {
    sh.uniforms.uTime = foliageU.uTime; sh.uniforms.uWind = foliageU.uWind;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime; uniform vec2 uWind; varying vec3 vFW; varying float vFY;')
      .replace('#include <project_vertex>', `vec4 mvPosition = vec4( transformed, 1.0 );
      vec3 fIp = vec3(0.0);
      #ifdef USE_INSTANCING
        mvPosition = instanceMatrix * mvPosition; fIp = instanceMatrix[3].xyz;
      #endif
      float fH = max(mvPosition.y - fIp.y - 1.2, 0.0), fW = length(uWind);
      float fPh = uTime * (1.3 + fW * 0.08) + fIp.x * 0.071 + fIp.z * 0.053;
      vec2 fS = uWind * (0.55 + 0.45 * sin(fPh)) + vec2(sin(fPh * 2.3 + mvPosition.y), cos(fPh * 1.7)) * fW * 0.18;
      mvPosition.xz += fS * fH * fH * 0.0016;
      vFW = mvPosition.xyz; vFY = position.y;
      mvPosition = modelViewMatrix * mvPosition;
      gl_Position = projectionMatrix * mvPosition;`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vFW; varying float vFY;\nfloat fHash(vec3 p) { return fract(sin(dot(p, vec3(12.99, 78.23, 37.71))) * 43758.55); }\nfloat fNoise(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(mix(fHash(i), fHash(i + vec3(1,0,0)), f.x), mix(fHash(i + vec3(0,1,0)), fHash(i + vec3(1,1,0)), f.x), f.y), mix(mix(fHash(i + vec3(0,0,1)), fHash(i + vec3(1,0,1)), f.x), mix(fHash(i + vec3(0,1,1)), fHash(i + vec3(1,1,1)), f.x), f.y), f.z); }')
      .replace('#include <color_fragment>', '#include <color_fragment>\n  { float n = fNoise(vFW * 1.35) * 0.6 + fNoise(vFW * 3.1) * 0.4; float leafy = step(2.2, vFY); diffuseColor.rgb *= mix(1.0, 0.72 + 0.5 * n, leafy * ' + (theme.toon ? '0.5' : '1.0') + '); }');
  };
  foliageMat.customProgramCacheKey = () => 'foliage-1';
  const lods = [];             // chunks that swap to a cheap geometry far away
  function chunked(name, geo, material, items, place, CH = 640, lo = null, noShadow = false) {
    const buckets = new Map();
    for (const it of items) { const key = Math.floor(it[0] / CH) + ',' + Math.floor(it[2] / CH); let l = buckets.get(key); if (!l) buckets.set(key, l = []); l.push(it); }
    for (const list of buckets.values()) {
      const im = new THREE.InstancedMesh(geo, material, list.length);
      list.forEach((it, i) => { COL.setRGB(1, 1, 1); place(it, i); im.setMatrixAt(i, M); im.setColorAt(i, COL); });
      im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere(); im.name = name; im.matrixAutoUpdate = false; if (noShadow) im.userData.noShadow = true;
      group.add(im); culled.push(im);
      if (lo) { im.userData.hi = geo; im.userData.lo = lo; lods.push(im); }
    }
  }

  // ---------- trees ----------
  {
    const tierShade = (y0, h) => (x, y) => 0.62 + 0.5 * Math.min(1, Math.max(0, (y + h / 2) / h));
    const b = new Builder();
    b.add(cyl(0.3, 0.48, 2.6, 5, true), wood, 0, 1.3, 0, 0, 0, 0, () => 2.2);   // brightened: instance tint (foliage colour) multiplies the trunk too
    b.add(new THREE.ConeGeometry(3.3, 6.2, 7, 1, false), '#ffffff', 0, 5.0, 0, 0, 0, 0, tierShade(0, 6.2));
    b.add(new THREE.ConeGeometry(2.5, 5.4, 7, 1, true), '#ffffff', 0, 8.0, 0, 0, 0.45, 0, tierShade(0, 5.4));
    b.add(new THREE.ConeGeometry(1.6, 4.6, 7, 1, true), '#ffffff', 0, 10.9, 0, 0, 0.9, 0, tierShade(0, 4.6));
    const conifer = b.build(false);
    const lump = (r, detail, seed, amp) => {
      const g = new THREE.IcosahedronGeometry(r, detail), p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const k = 1 + (hash2(Math.round(x * 31 + seed) + Math.round(z * 17), Math.round(y * 23 + seed)) - 0.5) * amp;
        p.setXYZ(i, x * k, y * k * 0.84, z * k);
      }
      return g;
    };
    const canopyShade = r => (x, y) => 0.6 + 0.48 * Math.min(1, Math.max(0, (y + r) / (2 * r)));
    const b2 = new Builder();
    b2.add(cyl(0.3, 0.52, 3.6, 6, true), wood, 0, 1.8, 0, 0, 0, 0, () => 2.2);
    b2.add(lump(3.3, 1, 3, 0.3), '#ffffff', 0, 6.5, 0, 0, 0, 0, canopyShade(3.0));
    b2.add(lump(2.5, 1, 9, 0.3), '#ffffff', 2.1, 5.3, 0.8, 0, 1, 0, canopyShade(2.3));
    b2.add(lump(2.3, 1, 17, 0.3), '#ffffff', -1.8, 5.5, -1.3, 0, 2, 0, canopyShade(2.1));
    const broad = b2.build(false);
    {   // soft, rounded canopy shading: normals point away from the middle of the crown
      const p = broad.attributes.position, n = broad.attributes.normal;
      for (let i = 0; i < p.count; i++) if (p.getY(i) > 3.7) {
        const x = p.getX(i), y = p.getY(i) - 5.2, z = p.getZ(i), l = Math.hypot(x, y + 1.2, z) || 1;
        n.setXYZ(i, x / l, (y + 1.2) / l, z / l);
      }
    }
    // two more broadleaf shapes: a tall columnar poplar and a low, wide spreading crown
    const b4 = new Builder();
    b4.add(cyl(0.25, 0.42, 4.2, 6, true), wood, 0, 2.1, 0, 0, 0, 0, () => 2.2);
    { const g = lump(1.9, 1, 23, 0.3); g.scale(1, 2.7, 1); b4.add(g, '#ffffff', 0, 8.4, 0, 0, 0, 0, (x, y) => 0.6 + 0.48 * Math.min(1, Math.max(0, (y + 4.6) / 9.6))); }
    const poplar = b4.build(false);
    const b5 = new Builder();
    b5.add(cyl(0.35, 0.6, 3.0, 6, true), wood, 0, 1.5, 0, 0, 0, 0, () => 2.2);
    b5.add(cyl(0.18, 0.28, 3.0, 5, true), wood, 1.0, 3.6, 0, 0, 0, -0.6, () => 2.2);
    for (const [r, x, y, z, sd] of [[3.0, 2.4, 5.0, 0.4, 31], [3.2, -1.6, 5.2, -0.6, 37], [2.6, 0.2, 6.4, 1.8, 41], [2.4, 0.4, 5.6, -2.4, 43]]) { const g = lump(r, 1, sd, 0.32); g.scale(1, 0.78, 1); b5.add(g, '#ffffff', x, y, z, 0, sd, 0, canopyShade(r * 0.8)); }
    const wide = b5.build(false);
    // far-field versions: a few dozen triangles each
    const loB = new Builder(); loB.add(cyl(0.3, 0.5, 3.6, 4, true), wood, 0, 1.8, 0, 0, 0, 0, () => 2.2); loB.add(paint(new THREE.IcosahedronGeometry(3.6, 0), '#ffffff', canopyShade(3.2)), '#ffffff', 0.2, 6.0, -0.2); const broadLo = loB.build(false);
    const loC = new Builder(); loC.add(cyl(0.3, 0.48, 2.6, 4, true), wood, 0, 1.3, 0, 0, 0, 0, () => 2.2); loC.add(new THREE.ConeGeometry(3.1, 11, 5, 1, false), '#ffffff', 0, 7.4, 0, 0, 0, 0, tierShade(0, 11)); const coniferLo = loC.build(false);
    const loP = new Builder(); loP.add(cyl(0.25, 0.42, 4.2, 4, true), wood, 0, 2.1, 0, 0, 0, 0, () => 2.2); { const g = new THREE.IcosahedronGeometry(1.9, 0); g.scale(1, 2.7, 1); loP.add(g, '#ffffff', 0, 8.4, 0, 0, 0, 0, () => 0.85); } const poplarLo = loP.build(false);
    const bush = paint(lump(1.25, 0, 5, 0.3), '#ffffff', canopyShade(1.1)); bush.translate(0, 0.7, 0); if (flat) bush.computeVertexNormals();
    const treeCols = theme.tree.map(C), leaf = theme.tree.map(t => C(t).lerp(C(theme.grass[0]), 0.42)), autumn = C(theme.fields[2]).lerp(C(theme.roofs[2 % theme.roofs.length]), 0.35);
    const tint = (pal, it, withAutumn) => {
      COL.copy(pal[Math.floor(it[5] * 97) % pal.length]).multiplyScalar(0.92 + it[5] * 0.45);
      if (withAutumn && (it[5] * 1000) % 1 < 0.1) COL.lerp(autumn, 0.55);
    };
    const tree = pal => (it, i) => {
      Q.setFromAxisAngle(UP, it[4]); S3.set(it[3], it[3] * (0.9 + (i % 5) * 0.06), it[3]); P3.set(it[0], it[1] - 0.35, it[2]); M.compose(P3, Q, S3);
      tint(pal, it, pal === leaf);
    };
    chunked('conifers', conifer, foliageMat, plan.veg.conifers, tree(treeCols), 640, coniferLo);
    const bl = plan.veg.broadleaf, shapeOf = it => (it[5] * 7.31) % 1;
    chunked('broadleaf', broad, foliageMat, bl.filter(it => shapeOf(it) >= 0.32), tree(leaf), 640, broadLo);
    chunked('poplars', poplar, foliageMat, bl.filter(it => shapeOf(it) < 0.14), tree(leaf), 640, poplarLo);
    chunked('wide-trees', wide, foliageMat, bl.filter(it => shapeOf(it) >= 0.14 && shapeOf(it) < 0.32), tree(leaf), 640, broadLo);
    chunked('bushes', bush, foliageMat, plan.veg.bushes, (it, i) => {
      Q.setFromAxisAngle(UP, it[4]); S3.set(it[3] * 1.2, it[3], it[3] * 1.2); P3.set(it[0], it[1] - 0.15, it[2]); M.compose(P3, Q, S3); tint(leaf, it, true);
    });
    // hedges: unit box along X scaled to [length, height, 1.5]
    const hg = paint(new THREE.BoxGeometry(1, 1, 1.5, 4, 1, 1), '#ffffff', (x, y) => 0.66 + 0.4 * (y + 0.5)); hg.translate(0, 0.5, 0);
    { const p = hg.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) > 0.9) p.setY(i, 1 + (hash2(Math.round(p.getX(i) * 40), 3) - 0.5) * 0.3); hg.computeVertexNormals(); }
    const hedgeCol = C(theme.tree[1 % theme.tree.length]).lerp(C(theme.grass[1]), 0.25);
    chunked('hedges', hg, foliageMat, plan.veg.hedges, (it, i) => {
      Q.setFromAxisAngle(UP, it[3]); S3.set(it[4], it[5], 1); P3.set(it[0], it[1] - 0.1, it[2]); M.compose(P3, Q, S3); COL.copy(hedgeCol).multiplyScalar(0.85 + (i % 7) * 0.05);
    });
    // fences: 3.2 m panels
    const fb = new Builder();
    fb.add(box(3.2, 0.09, 0.05), wood, 0, 0.5, 0); fb.add(box(3.2, 0.09, 0.05), wood, 0, 0.95, 0); fb.add(box(0.11, 1.2, 0.11), wood, -1.6, 0.6, 0);
    const fenceGeo = fb.build(flat), panels = [];
    for (const f of plan.veg.fences) {
      const n = Math.max(1, Math.round(f[4] / 3.2)), cs = Math.cos(f[3]), sn = Math.sin(f[3]);
      for (let k = 0; k < n; k++) { const o = (k + 0.5 - n / 2) * 3.2, x = f[0] + cs * o, z = f[2] - sn * o; panels.push([x, heightAt(x, z), z, f[3]]); }
    }
    chunked('fences', fenceGeo, plainMat, panels, it => { Q.setFromAxisAngle(UP, it[3]); S3.set(1, 1, 1); P3.set(it[0], it[1], it[2]); M.compose(P3, Q, S3); COL.setRGB(1, 1, 1); }, 1280, null, true);
    // rocks
    const rock = paint(lump(1, 0, 13, 0.5), theme.rock, (x, y) => 0.75 + 0.3 * (y + 1) / 2); rock.computeVertexNormals();
    chunked('rocks', rock, plainMat, plan.veg.rocks, (it, i) => {
      Q.setFromAxisAngle(UP, it[4]); S3.set(it[3] * (1 + (i % 3) * 0.3), it[3] * 0.7, it[3]); P3.set(it[0], it[1] + it[3] * 0.1, it[2]); M.compose(P3, Q, S3); COL.setScalar(0.8 + it[5] * 0.35);
    }, 1280, null, true);
    // rock outcrops on the gorge walls and the massif: angular slabs, tilted into the slope
    {
      const g = new THREE.IcosahedronGeometry(1, 1), p = g.attributes.position;
      for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), k = 1 + (hash2(Math.round(x * 7 + 20), Math.round(y * 7 + z * 5 + 20)) - 0.5) * 0.45 - Math.max(0, y - 0.55) * 0.5; p.setXYZ(i, x * k * 1.25, y * k * 1.0, z * k * 1.05); }
      const og = paint(g, '#ffffff', (x, y) => 0.7 + 0.4 * (y + 1) / 2); og.computeVertexNormals();
      const tintR = C(theme.rock), tintB = C(theme.rock).lerp(C(theme.fields[2]), 0.35), E = new THREE.Euler();
      chunked('outcrops', og, plainMat, plan.veg.outcrops, (it, i) => {
        Q.setFromEuler(E.set(it[6] * (i % 2 ? 1 : -1), it[4], it[6] * 0.6)); S3.set(it[3], it[3] * (0.55 + (i % 3) * 0.18), it[3]); P3.set(it[0], it[1] - it[3] * 0.45, it[2]); M.compose(P3, Q, S3);
        COL.copy(tintR).lerp(tintB, it[5] * 0.6).multiplyScalar(0.78 + it[5] * 0.4);
      });
    }
    // willows: a drooping, bushy crown low on the riverbanks
    {
      const b3 = new Builder();
      b3.add(cyl(0.35, 0.6, 3.2, 6, true), wood, 0, 1.6, 0, 0.1, 0, 0.05, () => 2.0);
      const crown = (r, x, y, z, seed) => {
        const g = lump(r, 1, seed, 0.35), p = g.attributes.position;
        for (let i = 0; i < p.count; i++) { const yy = p.getY(i); if (yy < 0) p.setY(i, yy * 1.9); const k = 1 + Math.max(0, -yy) * 0.12; p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); }
        b3.add(g, '#ffffff', x, y, z, 0, seed, 0, canopyShade(r * 1.4));
      };
      crown(3.4, 0, 5.6, 0, 3); crown(2.6, 2.2, 4.8, 1.2, 7); crown(2.5, -2.0, 4.9, -1.0, 11);
      const willow = b3.build(false);
      const wCol = theme.tree.map(t => C(t).lerp(C(theme.fields[1]), 0.45).lerp(C('#a8a878'), 0.12));
      chunked('willows', willow, foliageMat, plan.veg.willows, (it, i) => {
        Q.setFromAxisAngle(UP, it[4]); S3.set(it[3] * 1.15, it[3], it[3] * 1.15); P3.set(it[0], it[1] - 0.3, it[2]); M.compose(P3, Q, S3); tint(wCol, it, false);
      });
    }
    // reed beds at the waterline: clumps of thin blades
    {
      const rb = new Builder(), rr = mulberry32(31);
      for (let k = 0; k < 9; k++) { const a = rr() * 6.28, d = rr() * 0.9, h = 1.4 + rr() * 1.1; rb.add(new THREE.ConeGeometry(0.07, h, 3, 1, true), '#ffffff', Math.cos(a) * d, h / 2, Math.sin(a) * d, (rr() - 0.5) * 0.3, 0, (rr() - 0.5) * 0.3, (x, y) => 0.55 + 0.6 * (y / h + 0.5)); }
      for (let k = 0; k < 3; k++) { const a = rr() * 6.28, d = rr() * 0.6; rb.add(new THREE.CylinderGeometry(0.09, 0.09, 0.4, 4), '#ffffff', Math.cos(a) * d, 2.2 + rr() * 0.4, Math.sin(a) * d, 0, 0, 0, () => 0.55); }
      const reeds = rb.build(false), reedCol = [C(theme.fields[0]).lerp(C(theme.tree[0]), 0.45), C(theme.fields[1]).lerp(C(theme.tree[1 % theme.tree.length]), 0.3), C(theme.fields[2]).lerp(C(theme.fields[0]), 0.5)];
      chunked('reeds', reeds, foliageMat, plan.veg.reeds, (it, i) => {
        Q.setFromAxisAngle(UP, it[4]); S3.set(it[3] * 1.6, it[3], it[3] * 1.6); P3.set(it[0], it[1] - 0.1, it[2]); M.compose(P3, Q, S3); COL.copy(reedCol[i % 3]).multiplyScalar(0.85 + it[5] * 0.35);
      }, 1280, null, true);
    }
    // round hay bales lying on their side
    const bg = paint(cyl(0.8, 0.8, 1.35, 10), mixHex(theme.fields[0], theme.fields[2], 0.4), (x, y, z) => 0.8 + 0.25 * (z + 0.8) / 1.6); bg.rotateZ(HALF_PI); bg.translate(0, 0.8, 0); if (flat) bg.computeVertexNormals();
    chunked('bales', bg, plainMat, plan.veg.bales, it => { Q.setFromAxisAngle(UP, it[3]); S3.set(1, 1, 1); P3.set(it[0], it[1], it[2]); M.compose(P3, Q, S3); COL.setRGB(1, 1, 1); }, 1280, null, true);
  }

  // ---------- farm, hamlet and plant structures ----------
  const winLit = new THREE.MeshBasicMaterial({ color: '#27323e', toneMapped: false }); owned.push(winLit);
  const lampMat = new THREE.MeshBasicMaterial({ color: '#5a5e62', toneMapped: false }); owned.push(lampMat);
  const plantLampMat = new THREE.MeshBasicMaterial({ color: '#5a5e62', toneMapped: false }); owned.push(plantLampMat);
  const power = createPower(game);
  const passLampMat = new THREE.MeshBasicMaterial({ color: '#ffb347', toneMapped: false }); owned.push(passLampMat);
  const winDay = C('#232c36'), winNight = C(theme.window), lampDay = C('#6a6e72'), lampNight = C(theme.neon ? '#bff6ff' : '#ffe9bf');
  {
    const body = new Builder(), glass = new Builder();
    const tints = ['#7d5a44', '#3f5a6e', '#6e6a5c', '#8a3a32', '#4a5e4a'].map(c => mixHex(c, theme.metal, theme.toon ? 0.1 : 0.45));
    const wallOf = i => theme.walls[i % theme.walls.length], roofOf = i => theme.roofs[i % theme.roofs.length];
    const house = (d, s, g, r2) => {
      const { w, d: dd, h, roofH } = d, wall = wallOf(d.wall || 0), roof = roofOf(d.roof || 0);
      s.add(box(w, h, dd), wall, 0, h / 2, 0, 0, 0, 0, aoY(h, 0.7));
      s.add(box(w + 0.16, 0.5, dd + 0.16), mixHex(wall, theme.rock, 0.6), 0, 0.25, 0);
      s.add(gable(w + 1.0, roofH, dd + 1.2), roof, 0, h - 0.1, 0);
      if (r2() < 0.7) s.add(box(0.9, 2.0, 0.9), mixHex(roof, theme.rock, 0.5), w * 0.24, h + roofH * 0.75, 0.6);
      for (const sd of [-1, 1]) {
        const nwin = Math.max(2, Math.round(w / 4));
        for (let k = 0; k < nwin; k++) { const x = (k + 0.5) / nwin * w - w / 2; if (sd > 0 && k === Math.floor(nwin / 2)) continue; g.add(new THREE.PlaneGeometry(1.1, 1.3), '#ffffff', x, h * 0.56, sd * (dd / 2 + 0.05), 0, sd > 0 ? 0 : Math.PI, 0); }
      }
      s.add(box(1.05, 2.0, 0.12), mixHex(roof, '#1a1a1a', 0.4), (Math.floor(Math.max(2, Math.round(w / 4)) / 2) + 0.5) / Math.max(2, Math.round(w / 4)) * w - w / 2, 1.0, dd / 2 + 0.03);
      g.add(new THREE.PlaneGeometry(0.9, 1.0), '#ffffff', w / 2 + 0.05, h + roofH * 0.3, 0, 0, HALF_PI, 0);
    };
    const kinds = {
      cottage: house, farmhouse: house,
      barn(d, s) {
        const { w, d: dd, h, roofH } = d, wall = mixHex(wood, theme.accent, 0.35), roof = mixHex(theme.metal, roofOf(d.roof || 0), 0.4);
        s.add(box(w, h, dd), wall, 0, h / 2, 0, 0, 0, 0, aoY(h, 0.66));
        s.add(gable(w + 1.2, roofH, dd + 1.6), roof, 0, h - 0.1, 0);
        s.add(box(4.2, 4.4, 0.14), mixHex(wall, '#141414', 0.55), -w * 0.18, 2.2, dd / 2 + 0.04);
        s.add(box(w * 0.5, 0.25, 5.2), roof, w * 0.2, 3.3, dd / 2 + 2.5, 0.16, 0, 0);       // lean-to
        for (const x of [w * 0.02, w * 0.42]) s.add(box(0.25, 3.0, 0.25), wood, x, 1.5, dd / 2 + 4.9);
      },
      shed(d, s) {
        const { w, d: dd, h } = d;
        s.add(box(w, h, dd), mixHex(wood, theme.walls[1], 0.3), 0, h / 2, 0, 0, 0, 0, aoY(h, 0.7));
        s.add(box(w + 0.6, 0.16, dd + 0.8), mixHex(theme.metal, theme.rock, 0.4), 0, h + 0.22, 0, 0.13, 0, 0);
        s.add(box(w * 0.4, h * 0.72, 0.1), mixHex(wood, '#121212', 0.55), -w * 0.1, h * 0.36, dd / 2 + 0.03);
      },
      workshop(d, s, g) {
        const { w, d: dd, h } = d;
        s.add(box(w, h, dd), theme.concrete, 0, h / 2, 0, 0, 0, 0, aoY(h, 0.72));
        s.add(box(w + 0.5, 0.35, dd + 0.5), theme.metal, 0, h + 0.17, 0);
        s.add(box(w * 0.34, h * 0.74, 0.12), darkMetal, -w * 0.2, h * 0.37, dd / 2 + 0.04);
        g.add(new THREE.PlaneGeometry(w * 0.2, 0.9), '#ffffff', w * 0.22, h * 0.62, dd / 2 + 0.06);
        s.add(box(1.2, 0.8, 1.2), theme.metal, w * 0.25, h + 0.75, -dd * 0.2);
      },
      gatehouse(d, s, g) {
        const { w, d: dd, h } = d;
        s.add(box(w, h, dd), theme.white, 0, h / 2, 0, 0, 0, 0, aoY(h, 0.75));
        s.add(box(w + 1.4, 0.25, dd + 1.4), theme.metal, 0, h + 0.12, 0);
        for (const sd of [-1, 1]) g.add(new THREE.PlaneGeometry(w * 0.62, 1.1), '#ffffff', 0, h * 0.62, sd * (dd / 2 + 0.05), 0, sd > 0 ? 0 : Math.PI, 0);
        s.add(box(0.14, 0.14, 7), theme.accent, -w / 2 - 0.6, 1.1, 3.6);      // barrier arm
        s.add(box(0.3, 1.1, 0.3), theme.metal, -w / 2 - 0.6, 0.55, 0.3);
      },
      silo(d, s) {
        const n = flat ? 8 : 14;
        s.add(cyl(d.r, d.r, d.h, n), mixHex(theme.metal, theme.white, 0.45), 0, d.h / 2, 0, 0, 0, 0, aoY(d.h, 0.74));
        s.add(new THREE.ConeGeometry(d.r * 1.04, d.r * 0.7, n), theme.metal, 0, d.h + d.r * 0.35, 0);
        s.add(box(0.5, d.h, 0.12), darkMetal, 0, d.h / 2, d.r + 0.05);
        for (let k = 1; k < 4; k++) s.add(cyl(d.r * 1.015, d.r * 1.015, 0.16, n, true), darkMetal, 0, d.h * k / 4, 0);
      },
      pile(d, s) {
        const g = new THREE.ConeGeometry(d.r, d.h, 9, 2), p = g.attributes.position;
        for (let i = 0; i < p.count; i++) { const k = 1 + (hash2(Math.round(p.getX(i) * 9), Math.round(p.getZ(i) * 9)) - 0.5) * 0.3; p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); }
        g.computeVertexNormals();
        s.add(g, d.tone ? mixHex(theme.rock, theme.road, 0.5) : '#17181a', 0, d.h / 2, 0, 0, 0, 0, aoY(d.h, 0.8));
      },
      conveyor(d, s) {
        const rise = d.h1 - d.h0, len = Math.hypot(d.len, rise), a = Math.atan2(rise, d.len);
        s.add(box(len, 1.5, 2.2), theme.metal, 0, (d.h0 + d.h1) / 2, 0, 0, 0, a, aoY(1.5, 0.8));
        s.add(box(len, 0.3, 2.5), theme.accent, 0, (d.h0 + d.h1) / 2 + 0.95, 0, 0, 0, a);
        for (const t of [0.25, 0.5, 0.75]) { const hh = d.h0 + rise * t; s.add(box(0.4, hh, 0.4), darkMetal, (t - 0.5) * d.len, hh / 2, 0.8); s.add(box(0.4, hh, 0.4), darkMetal, (t - 0.5) * d.len, hh / 2, -0.8); }
      },
      container(d, s) {
        const col = tints[d.tint % tints.length], y = 1.3 + (d.lift || 0);
        s.add(box(6.06, 2.59, 2.44), col, 0, y, 0, 0, 0, 0, aoY(2.59, 0.8));
        for (let k = 0; k < 9; k++) s.add(box(0.1, 2.4, 2.5), mixHex(col, '#000000', 0.22), -2.7 + k * 0.675, y, 0);
      },
      baleStack(d, s) {
        const col = mixHex(theme.fields[0], theme.fields[2], 0.4);
        for (let k = 0; k < d.n; k++) for (let r = 0; r < 2 - (k % 2); r++) { const g = cyl(0.8, 0.8, 1.35, 9); g.rotateX(HALF_PI); s.add(g, col, k * 1.7 - d.n * 0.85, 0.8 + r * 1.5, r * 0.3, 0, 0, 0, (x, y) => 0.8 + 0.2 * (y + 0.8) / 1.6); }
      },
      wall(d, s) {        // dry-stone yard wall with a coping
        const col = mixHex(theme.rock, theme.walls[0], 0.3);
        s.add(box(d.len, d.h, 0.55), col, 0, d.h / 2, 0, 0, 0, 0, aoY(d.h, 0.7));
        s.add(box(d.len + 0.1, 0.16, 0.7), mixHex(col, '#000', 0.2), 0, d.h + 0.08, 0);
        s.add(box(0.7, d.h + 0.4, 0.7), mixHex(col, theme.white, 0.2), d.len / 2 - 0.35, (d.h + 0.4) / 2, 0);
      },
      washline(d, s, g, r2) {
        for (const x of [-d.len / 2, d.len / 2]) s.add(box(0.08, 2.2, 0.08), wood, x, 1.1, 0);
        s.add(box(d.len, 0.02, 0.02), '#cfcfc8', 0, 2.05, 0);
        const cloth = [theme.white, theme.accent, mixHex(theme.metal, '#3a5a8a', 0.5), mixHex(theme.fields[2], theme.white, 0.5)];
        for (let k = 0; k < 5; k++) { const w = 0.5 + r2() * 0.5, h = 0.5 + r2() * 0.5; s.add(box(w, h, 0.02), cloth[k % 4], -d.len / 2 + 0.8 + k * (d.len - 1.6) / 4, 2.05 - h / 2, 0); }
      },
      // ---- forward sites ----
      hangar(d, s, g) {      // arched shed, axis along local z, open end at +z
        const r = d.w / 2, sy = d.h / r, L = d.len, n = flat ? 8 : 16, skin = mixHex(theme.metal, theme.tree[0], 0.35);
        const arch = new THREE.CylinderGeometry(r, r, L, n, 1, true, -HALF_PI, Math.PI); arch.rotateX(-HALF_PI); arch.scale(1, sy, 1);
        s.add(arch, skin, 0, 0, 0, 0, 0, 0, (x, y) => 0.7 + 0.35 * y / d.h);
        const back = new THREE.CircleGeometry(r, n, 0, Math.PI); back.scale(1, sy, 1); back.rotateY(Math.PI);
        s.add(back, mixHex(skin, '#000000', 0.15), 0, 0, -L / 2);
        const dark = new THREE.CircleGeometry(r - 0.3, n, 0, Math.PI); dark.scale(1, sy, 1);
        s.add(dark, '#121312', 0, 0, L / 2 - 1.2);
        for (let k = 0; k <= 5; k++) { const t = new THREE.TorusGeometry(r + 0.06, 0.1, 3, n, Math.PI); t.scale(1, sy, 1); s.add(t, darkMetal, 0, 0, -L / 2 + k * L / 5); }
        s.add(box(d.w + 0.6, 0.3, 1.2), theme.concrete, 0, 0.15, L / 2 + 0.6);
        g.add(new THREE.PlaneGeometry(1.6, 0.5), '#ffffff', 0, d.h - 1.2, L / 2 + 0.05);
        // a covered drone on a trestle inside the mouth
        s.add(box(2.6, 0.9, 1.4), theme.white, 0.5, 1.2, L / 2 - 3.5); s.add(box(3.4, 0.08, 0.3), darkMetal, 0.5, 1.7, L / 2 - 3.5);
      },
      hut(d, s, g) {
        const { w, d: dd, h } = d;
        s.add(box(w, h, dd), mixHex(theme.walls[1], theme.tree[0], 0.35), 0, h / 2 + 0.3, 0, 0, 0, 0, aoY(h, 0.72));
        s.add(box(w + 0.5, 0.2, dd + 0.5), darkMetal, 0, h + 0.4, 0, 0.05, 0, 0);
        for (const y of [0.15]) for (const x of [-w / 2 + 0.4, w / 2 - 0.4]) s.add(box(0.4, 0.6, dd), theme.concrete, x, y, 0);
        s.add(box(0.9, 1.9, 0.08), darkMetal, -w * 0.3, 1.25, dd / 2 + 0.04);
        g.add(new THREE.PlaneGeometry(1.2, 0.8), '#ffffff', w * 0.2, 1.8, dd / 2 + 0.05);
        s.add(box(0.5, 0.35, 0.35), theme.white, w / 2 + 0.25, 1.6, 0);
      },
      tank(d, s) {
        const g2 = cyl(d.r, d.r, d.len, flat ? 8 : 14); g2.rotateZ(HALF_PI);
        s.add(g2, mixHex(theme.white, theme.metal, 0.4), 0, d.r + 0.6, 0, 0, 0, 0, (x, y) => 0.75 + 0.3 * (y - 0.6) / (2 * d.r));
        for (const x of [-d.len * 0.3, d.len * 0.3]) s.add(box(0.5, 0.9, d.r * 1.8), theme.concrete, x, 0.45, 0);
        s.add(box(d.len * 0.9, 0.12, 0.12), theme.accent, 0, d.r * 1.6 + 0.6, 0);
      },
      crates(d, s, g, r2) {
        const cc = [mixHex(theme.tree[1 % theme.tree.length], theme.metal, 0.3), mixHex(wood, theme.fields[2], 0.4), mixHex(theme.metal, theme.tree[0], 0.5)];
        for (let k = 0; k < d.n; k++) { const sz = 0.9 + r2() * 0.6, x = (k % 3) * 1.6 - 1.6, z = Math.floor(k / 3) * 1.6, up = k >= 3 && r2() < 0.5; s.add(box(sz * 1.3, sz, sz), cc[k % 3], x, sz / 2 + (up ? 1.0 : 0), z, 0, (r2() - 0.5) * 0.4, 0, aoY(sz, 0.75)); }
        for (let k = 0; k < 2; k++) s.add(cyl(0.3, 0.3, 0.9, 8), k ? theme.accent : darkMetal, 2.6 + k * 0.7, 0.45, -1.2);
      },
      netting(d, s) {
        const { w, d: dd, h } = d, net = mixHex(theme.tree[0], theme.fields[3], 0.4);
        for (const [x, z] of [[-w / 2, -dd / 2], [w / 2, -dd / 2], [w / 2, dd / 2], [-w / 2, dd / 2], [0, 0]]) s.add(cyl(0.06, 0.08, x || z ? h : h + 0.6, 4), wood, x, (x || z ? h : h + 0.6) / 2, z);
        const pg = new THREE.PlaneGeometry(w + 1.4, dd + 1.4, 8, 6); pg.rotateX(-HALF_PI);
        const p = pg.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), e = Math.max(Math.abs(x) / (w / 2 + 0.7), Math.abs(z) / (dd / 2 + 0.7)); p.setY(i, -0.9 * e * e + 0.6 * (1 - e) + (hash2(Math.round(x * 3), Math.round(z * 3)) - 0.5) * 0.35); }
        const top = pg.clone(), bot = pg.clone(); bot.rotateX(Math.PI); bot.scale(1, -1, 1);
        s.add(top, net, 0, h, 0, 0, 0, 0, () => 0.9); s.add(pg.clone().rotateZ(Math.PI).scale(-1, 1, 1), mixHex(net, '#000000', 0.4), 0, h - 0.05, 0);
        // a few patches of drone kit under it
        s.add(box(1.6, 0.6, 1.0), theme.metal, -w * 0.2, 0.3, 0); s.add(box(1.0, 0.9, 0.8), mixHex(theme.metal, theme.tree[0], 0.4), w * 0.25, 0.45, dd * 0.15);
      },
      tent(d, s) {
        const { w, d: dd, h } = d, can = mixHex(theme.tree[1 % theme.tree.length], theme.fields[0], 0.35);
        s.add(gable(dd, h, w), can, 0, 0.05, 0, 0, HALF_PI, 0, (x, y) => 0.72 + 0.3 * y / h);
        s.add(box(0.06, 0.06, dd + 0.8), darkMetal, 0, h + 0.05, 0);
        for (const z of [-dd / 2 - 0.3, dd / 2 + 0.3]) s.add(box(0.07, h + 0.2, 0.07), darkMetal, 0, (h + 0.2) / 2, z);
        const P = new THREE.BufferGeometry(); P.setAttribute('position', new THREE.Float32BufferAttribute([-w * 0.25, 0.05, dd / 2 + 0.02, w * 0.25, 0.05, dd / 2 + 0.02, 0, h * 0.8, dd / 2 + 0.02], 3)); P.computeVertexNormals();
        s.add(P, '#141512', 0, 0, 0);
      },
      radioMast(d, s) {
        const H = d.h, c = mixHex(theme.metal, theme.white, 0.3);
        for (let k = 0; k < 3; k++) { const a = k / 3 * Math.PI * 2; beam(s, [Math.cos(a) * 0.45, 0, Math.sin(a) * 0.45], [Math.cos(a) * 0.2, H, Math.sin(a) * 0.2], 0.06, c); }
        for (let y = 1.5; y < H; y += 1.6) for (let k = 0; k < 3; k++) { const a0 = k / 3 * 6.283, a1 = (k + 1) / 3 * 6.283, r = 0.45 - 0.25 * y / H; beam(s, [Math.cos(a0) * r, y, Math.sin(a0) * r], [Math.cos(a1) * r, y + 0.8, Math.sin(a1) * r], 0.025, c); }
        for (let k = 0; k < 4; k++) s.add(box(0.35, 1.6, 0.12), theme.white, Math.cos(k * HALF_PI) * 0.5, H - 3, Math.sin(k * HALF_PI) * 0.5, 0, -k * HALF_PI, 0);
        s.add(cyl(0.02, 0.04, 3.2, 4), darkMetal, 0, H + 1.6, 0);
        for (let k = 0; k < 3; k++) { const a = k / 3 * 6.283 + 0.5, gx = Math.cos(a) * H * 0.6, gz = Math.sin(a) * H * 0.6; beam(s, [0, H * 0.85, 0], [gx, -0.2, gz], 0.018, darkMetal); s.add(box(0.6, 0.5, 0.6), theme.concrete, gx, 0, gz); }
        s.add(box(1.4, 1.0, 1.0), theme.metal, 1.2, 0.5, 0.6);
      },
      generator(d, s) {
        s.add(box(2.6, 1.5, 1.3), mixHex(theme.tree[0], theme.metal, 0.4), 0, 0.85, 0, 0, 0, 0, aoY(1.5, 0.75));
        s.add(cyl(0.09, 0.09, 1.0, 6), darkMetal, 0.9, 2.0, 0.3); s.add(box(2.8, 0.2, 1.5), darkMetal, 0, 0.1, 0);
        s.add(box(0.12, 0.8, 1.0), '#1a1a1a', -1.32, 0.9, 0);
      },
      sandbags(d, s, g, r2) {
        const col = mixHex(theme.fields[0], theme.rock, 0.4), n = Math.round(d.r * d.arc / 0.95);
        for (let row = 0; row < 3; row++) for (let k = 0; k < n; k++) {
          const a = (k + (row % 2) * 0.5) / n * d.arc - d.arc / 2, x = Math.sin(a) * d.r, z = d.r - Math.cos(a) * d.r;
          s.add(box(0.95, 0.38, 0.55), col, x, 0.2 + row * 0.36, z, 0, -a + (r2() - 0.5) * 0.1, 0, (xx, y) => 0.75 + 0.3 * (y + 0.19) / 0.38);
        }
      },
      boathouse(d, s, g) {
        const { w, d: dd, h } = d, fy = d.floorY - d.y, wall = mixHex(wood, theme.walls[3 % theme.walls.length], 0.35);
        for (const x of [-w / 2 + 0.4, 0, w / 2 - 0.4]) for (const z of [-dd / 2 + 0.4, dd / 2 - 0.4]) s.add(box(0.35, fy + 6, 0.35), darkMetal, x, fy - 3, z);
        s.add(box(w, 0.3, dd), wood, 0, fy, 0);
        s.add(box(w, h, dd), wall, 0, fy + h / 2 + 0.15, 0, 0, 0, 0, aoY(h, 0.7));
        s.add(gable(w + 0.8, 2.4, dd + 0.8), mixHex(theme.roofs[1 % theme.roofs.length], theme.metal, 0.3), 0, fy + h + 0.1, 0);
        s.add(box(w * 0.7, h * 0.8, 0.12), '#141414', 0, fy + h * 0.42, dd / 2 + 0.05);
        g.add(new THREE.PlaneGeometry(1.0, 0.8), '#ffffff', -w / 2 - 0.05, fy + h * 0.6, 0, 0, -HALF_PI, 0);
      },
      boat(d, s) {
        const L = d.len, hull = mixHex(theme.white, theme.roofs[2 % theme.roofs.length], 0.35);
        const fy = d.float ? WATER - d.y - 0.15 : 1.05;
        const hg = new THREE.CylinderGeometry(0.85, 0.55, L, 6, 1); hg.rotateZ(HALF_PI); hg.scale(1, 0.55, 1);
        s.add(hg, hull, 0, fy + 0.25, 0, 0, 0, 0, (x, y) => 0.7 + 0.35 * (y - fy) / 0.6);
        s.add(new THREE.ConeGeometry(0.62, 1.2, 6).rotateZ(-HALF_PI).scale(1, 0.55, 1), hull, L / 2 + 0.55, fy + 0.27, 0);
        s.add(box(L * 0.8, 0.06, 1.1), wood, 0, fy + 0.52, 0);
        s.add(box(0.3, 0.1, 1.2), wood, -L * 0.1, fy + 0.6, 0);
        if (!d.float) { s.add(box(L, 0.15, 0.15), darkMetal, 0, 0.6, 0.6); s.add(box(L, 0.15, 0.15), darkMetal, 0, 0.6, -0.6); for (const sd of [-1, 1]) { const w = cyl(0.35, 0.35, 0.22, 7); w.rotateX(HALF_PI); s.add(w, '#141414', -0.4, 0.35, sd * 0.85); } s.add(box(1.6, 0.1, 0.1), darkMetal, L / 2 + 0.8, 0.5, 0); }
      },
      beaconMast(d, s) {
        const H = d.h, stripe = [theme.accent, theme.white];
        if (d.lattice) {
          for (let k = 0; k < 4; k++) { const a = k * HALF_PI + Math.PI / 4; beam(s, [Math.cos(a) * 1.4, -0.5, Math.sin(a) * 1.4], [Math.cos(a) * 0.5, H, Math.sin(a) * 0.5], 0.09, stripe[0]); }
          for (let y = 1; y < H; y += 2.2) for (let k = 0; k < 4; k++) { const a0 = k * HALF_PI + Math.PI / 4, a1 = a0 + HALF_PI, r0 = 1.4 - 0.9 * y / H, r1 = 1.4 - 0.9 * (y + 2.2) / H; beam(s, [Math.cos(a0) * r0, y, Math.sin(a0) * r0], [Math.cos(a1) * r1, y + 2.2, Math.sin(a1) * r1], 0.04, (Math.floor(y / 4.4) % 2) ? theme.white : theme.accent); }
          s.add(box(1.6, 0.25, 1.6), darkMetal, 0, H, 0); s.add(box(3.4, 1.2, 3.4), theme.concrete, 0, -0.1, 0);
        } else {
          const n = Math.ceil(H / 2);
          for (let k = 0; k < n; k++) s.add(cyl(0.16, 0.18, 2, 6), stripe[k % 2], 0, 1 + k * 2, 0);
          s.add(box(1.2, 0.6, 1.2), theme.concrete, 0, 0.1, 0);
        }
        s.add(cyl(0.3, 0.3, 0.2, 8), darkMetal, 0, H + 0.1, 0);
      },
      sign(d, s) {
        for (const x of [-1.1, 1.1]) s.add(box(0.12, 2.4, 0.12), darkMetal, x, 1.2, 0);
        s.add(box(2.8, 1.2, 0.08), theme.white, 0, 2.0, 0.07);
        for (let k = 0; k < 3; k++) { const g = box(0.28, 1.1, 0.03); s.add(g, theme.accent, -0.8 + k * 0.8, 2.0, 0.12, 0, 0, 0.55); }
      },
      post(d, s) { s.add(box(0.18, d.h, 0.18), theme.white, 0, d.h / 2, 0); s.add(box(0.2, 0.4, 0.2), theme.accent, 0, d.h - 0.5, 0); },
      lightTower(d, s) {
        s.add(cyl(0.22, 0.35, d.h, 6), darkMetal, 0, d.h / 2, 0); s.add(box(2.4, 0.2, 2.4), darkMetal, 0, d.h, 0);
        for (const [x, z] of [[-1.1, -1.1], [1.1, -1.1], [1.1, 1.1], [-1.1, 1.1]]) s.add(box(0.05, 1.0, 0.05), darkMetal, x, d.h + 0.5, z);
        s.add(box(1.0, 1.2, 1.0), theme.concrete, 0, 0.3, 0);
      },
    };
    const WATER = plan.water ? plan.water.level : -11;
    /** a bar from point a to point b ([x, y, z] in the builder's frame) */
    function beam(s, a, b, r, color) {
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], len = Math.hypot(dx, dy, dz); if (len < 1e-4) return;
      const g = paint(cyl(r, r, len, 4, true), color);
      _q.setFromUnitVectors(_p.set(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
      _m.compose(_p.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), _q, _s.set(1, 1, 1)); g.applyMatrix4(_m); s.list.push(g);
    }
    // ---- structures laid out in world coordinates ----
    const lightGlow = new Builder();      // always-on amber lamps (pass gate, jetty)
    for (const d of plan.decor) {
      if (d.kind === 'jetty') {
        const y = d.deckY, c = Math.cos(d.rotY), sn = Math.sin(d.rotY), W = (l, t) => [d.x + l * c + t * sn, d.z - l * sn + t * c];
        for (let l = 0; l <= d.len; l += 0.7) { const [x, z] = W(l, 0); body.add(box(0.62, 0.1, d.w), mixHex(wood, theme.rock, 0.25), x, y, z, 0, d.rotY, 0, () => 0.85 + hash2(l * 10 | 0, 3) * 0.3); }
        for (let l = 0; l <= d.len; l += 4) for (const t of [-d.w / 2, d.w / 2]) { const [x, z] = W(l, t), g = Math.min(heightAt(x, z), y - 1); body.add(cyl(0.16, 0.18, y - g + 1.4, 6), darkMetal, x, (y + g) / 2 + 0.4, z); }
        const [ex, ez] = W(d.len - 0.4, 0); body.add(box(0.5, 1.2, d.w + 0.6), mixHex(wood, '#000', 0.3), ex, y + 0.6, ez, 0, d.rotY, 0);
        lightGlow.add(box(0.25, 0.25, 0.25), '#ffffff', ex, y + 1.4, ez);
      } else if (d.kind === 'slipway') {
        const [ax, az] = d.a, [bx, bz] = d.b, L = Math.hypot(bx - ax, bz - az), n = Math.ceil(L / 2.5), ry = Math.atan2(-(bz - az), bx - ax);
        for (let k = 0; k < n; k++) {
          const t0 = k / n, t1 = (k + 1) / n, x0 = ax + (bx - ax) * t0, z0 = az + (bz - az) * t0, x1 = ax + (bx - ax) * t1, z1 = az + (bz - az) * t1;
          const y0 = Math.max(heightAt(x0, z0), WATER - 1.5) + 0.12, y1 = Math.max(heightAt(x1, z1), WATER - 1.5) + 0.12, sl = Math.atan2(y1 - y0, L / n);
          body.add(box(L / n + 0.15, 0.5, d.w), mixHex(theme.concrete, theme.road, 0.4), (x0 + x1) / 2, (y0 + y1) / 2 - 0.2, (z0 + z1) / 2, 0, ry, sl);
        }
      } else if (d.kind === 'footbridge') {
        const [ax, az] = d.a, [bx, bz] = d.b, L = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / L, uz = (bz - az) / L, nx = -uz, nz = ux, y = d.deckY;
        const ya = d.ya ?? y, yb = d.yb ?? y, deckAt = t => ya + (yb - ya) * t - Math.sin(t * Math.PI) * 0.8, n = Math.ceil(L / 3);
        for (let k = 0; k < n; k++) { const t0 = k / n, t1 = (k + 1) / n; const p0 = [ax + ux * L * t0, deckAt(t0), az + uz * L * t0], p1 = [ax + ux * L * t1, deckAt(t1), az + uz * L * t1]; body.add(box(L / n + 0.1, 0.2, d.w), mixHex(wood, theme.metal, 0.3), (p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2, 0, Math.atan2(-uz, ux), Math.atan2(p1[1] - p0[1], L / n)); }
        for (const sd of [-1, 1]) {
          const ox = nx * (d.w / 2 + 0.1) * sd, oz = nz * (d.w / 2 + 0.1) * sd;
          for (const e of [0, 1]) { const ex = (e ? bx : ax) + ox, ez = (e ? bz : az) + oz; beam(body, [ex, heightAt(ex, ez) - 0.5, ez], [ex, (e ? yb : ya) + 5.5, ez], 0.18, darkMetal); }
          for (let k = 0; k < 24; k++) {        // main cable (catenary) and hangers
            const t0 = k / 24, t1 = (k + 1) / 24, cy = t => ya + (yb - ya) * t + 5.4 - Math.sin(t * Math.PI) * 4.6;
            beam(body, [ax + ux * L * t0 + ox, cy(t0), az + uz * L * t0 + oz], [ax + ux * L * t1 + ox, cy(t1), az + uz * L * t1 + oz], 0.05, darkMetal);
            beam(body, [ax + ux * L * t0 + ox, cy(t0), az + uz * L * t0 + oz], [ax + ux * L * t0 + ox, deckAt(t0) + 0.05, az + uz * L * t0 + oz], 0.02, darkMetal);
            beam(body, [ax + ux * L * t0 + ox, deckAt(t0) + 1.05, az + uz * L * t0 + oz], [ax + ux * L * t1 + ox, deckAt(t1) + 1.05, az + uz * L * t1 + oz], 0.03, darkMetal);
          }
        }
      } else if (d.kind === 'gateSpan') {
        const [ax, az] = d.a, [bx, bz] = d.b, N = 30;
        const P = t => [ax + (bx - ax) * t, d.ya + (d.yb - d.ya) * t - Math.sin(t * Math.PI) * d.sag, az + (bz - az) * t];
        for (let k = 0; k < N; k++) { beam(body, P(k / N), P((k + 1) / N), 0.06, darkMetal); }
        for (let k = 1; k < 12; k++) { const p = P(k / 12); lightGlow.add(new THREE.IcosahedronGeometry(0.32, 0), '#ffffff', p[0], p[1] - 0.6, p[2]); beam(body, p, [p[0], p[1] - 0.5, p[2]], 0.02, darkMetal); if (k % 2) { const tri = new THREE.ConeGeometry(0.5, 1.4, 3); tri.rotateX(Math.PI); body.add(tri, k % 4 === 1 ? theme.accent : theme.white, p[0], p[1] - 1.4, p[2], 0, 0, 0); } }
      }
    }
    if (!lightGlow.empty) { const lm = new THREE.Mesh(lightGlow.build(false), passLampMat); lm.name = 'pass-lamps'; group.add(lm); }
    for (const d of plan.decor) {
      const fn = kinds[d.kind]; if (!fn) continue;
      const s = new Builder(), g = new Builder(), r2 = mulberry32(Math.floor(Math.abs(d.x * 13 + d.z * 7)) + 1);
      fn(d, s, g, r2);
      body.place(s, d.x, d.y - 0.15, d.z, d.rotY); glass.place(g, d.x, d.y - 0.15, d.z, d.rotY);
    }
    // vehicles
    const paintCols = ['#8a8f94', '#b9b6ae', '#3c4650', '#6e2f2a', '#2f4a3a', '#c4c0b2'].map(c => mixHex(c, theme.metal, theme.toon ? 0 : 0.25));
    const glassCol = '#1b2228', tyre = '#141414';
    const wheels = (s, xs, zHalf, r = 0.36) => { for (const x of xs) for (const sd of [-1, 1]) { const g = cyl(r, r, 0.26, 7); g.rotateX(HALF_PI); s.add(g, tyre, x, r, sd * zHalf); } };
    for (const v of plan.vehicles) {
      const s = new Builder(), col = paintCols[v.tint % paintCols.length];
      if (v.type === 'car') {
        s.add(box(4.2, 0.72, 1.74), col, 0, 0.76, 0, 0, 0, 0, aoY(0.72, 0.8));
        s.add(box(2.25, 0.62, 1.56), glassCol, -0.25, 1.4, 0); s.add(box(2.05, 0.08, 1.5), col, -0.25, 1.74, 0);
        wheels(s, [-1.35, 1.35], 0.82);
      } else if (v.type === 'truck') {
        s.add(box(5.6, 2.5, 2.4), mixHex(col, theme.white, 0.4), -1.3, 2.05, 0, 0, 0, 0, aoY(2.5, 0.82));
        s.add(box(1.9, 2.0, 2.3), col, 2.75, 1.65, 0); s.add(box(0.1, 0.8, 2.0), glassCol, 3.72, 2.05, 0);
        s.add(box(7.6, 0.3, 2.2), darkMetal, -0.3, 0.75, 0); wheels(s, [-3.2, -2.0, 2.6], 1.05, 0.5);
      } else if (v.type === 'tractor') {
        s.add(box(2.6, 0.9, 1.1), mixHex('#4a6a3a', theme.metal, 0.3), 0.6, 1.3, 0); s.add(box(1.4, 1.4, 1.3), glassCol, -0.7, 2.1, 0); s.add(box(1.5, 0.1, 1.4), mixHex('#4a6a3a', theme.metal, 0.3), -0.7, 2.85, 0);
        wheels(s, [-0.8], 0.95, 0.85); wheels(s, [1.5], 0.8, 0.5);
      } else {
        s.add(box(4.4, 0.9, 2.0), mixHex(wood, theme.metal, 0.4), 0, 1.05, 0); s.add(box(1.6, 0.1, 0.1), darkMetal, 3.0, 0.8, 0); wheels(s, [-0.4], 1.0, 0.45);
      }
      body.place(s, v.x, v.y, v.z, v.rotY);
    }
    // pipe racks
    for (const pr of plan.pipes) {
      const dx = pr.b[0] - pr.a[0], dz = pr.b[1] - pr.a[1], len = Math.hypot(dx, dz), ry = -Math.atan2(dz, dx), s = new Builder();
      const cx = (pr.a[0] + pr.b[0]) / 2, cz = (pr.a[1] + pr.b[1]) / 2, y = heightAt(cx, cz);
      for (let k = 0; k < pr.n; k++) { const g = cyl(0.28, 0.28, len, 6, true); g.rotateZ(HALF_PI); s.add(g, k % 2 ? theme.white : theme.metal, 0, pr.h + 0.3, (k - (pr.n - 1) / 2) * 0.75); }
      const posts = Math.max(2, Math.round(len / 9));
      for (let k = 0; k <= posts; k++) { const x = (k / posts - 0.5) * (len - 0.6); s.add(box(0.25, pr.h, 0.25), darkMetal, x, pr.h / 2, -pr.n * 0.4); s.add(box(0.25, pr.h, 0.25), darkMetal, x, pr.h / 2, pr.n * 0.4); s.add(box(0.2, 0.2, pr.n * 0.8 + 0.4), darkMetal, x, pr.h, 0); }
      body.place(s, cx, y, cz, ry);
    }
    // lamp posts and flood masts
    const heads = new Builder(), headsP = new Builder(), pools = [];
    // lamps inside the plant perimeter go dark on a mission power cut
    const pbb = [1e9, 1e9, -1e9, -1e9];
    for (const f of plan.fenceRuns || []) for (const p of [f.a, f.b]) { pbb[0] = Math.min(pbb[0], p[0]); pbb[1] = Math.min(pbb[1], p[1]); pbb[2] = Math.max(pbb[2], p[0]); pbb[3] = Math.max(pbb[3], p[1]); }
    const atPlant = (x, z) => x > pbb[0] - 40 && x < pbb[2] + 40 && z > pbb[1] - 40 && z < pbb[3] + 40;
    for (const l of plan.lamps) {
      const s = new Builder(), hd = new Builder();
      if (l.flood) {
        s.add(cyl(0.22, 0.4, l.h, 6), darkMetal, 0, l.h / 2, 0); s.add(box(3.2, 0.25, 0.4), darkMetal, 0, l.h, 0);
        for (const x of [-1.2, 0, 1.2]) hd.add(box(0.8, 0.5, 0.3), '#ffffff', x, l.h - 0.45, 0.2);
      } else {
        s.add(cyl(0.09, 0.14, l.h, 5), darkMetal, 0, l.h / 2, 0); s.add(box(1.5, 0.1, 0.12), darkMetal, 0.7, l.h, 0);
        hd.add(box(0.7, 0.14, 0.3), '#ffffff', 1.2, l.h - 0.1, 0);
      }
      const ry = l.face ?? hash2(Math.round(l.x), Math.round(l.z)) * 6.28;
      l.plant = atPlant(l.x, l.z);
      body.place(s, l.x, l.y, l.z, ry); (l.plant ? headsP : heads).place(hd, l.x, l.y, l.z, ry);
      pools.push(l);
    }
    // plant perimeter fence: posts in the body, translucent mesh panels
    const mesh = [];
    for (const f of plan.fenceRuns) {
      const dx = f.b[0] - f.a[0], dz = f.b[1] - f.a[1], len = Math.hypot(dx, dz), n = Math.max(1, Math.round(len / 4));
      for (let k = 0; k <= n; k++) { const x = f.a[0] + dx * k / n, z = f.a[1] + dz * k / n; body.add(box(0.1, f.h + 0.3, 0.1), darkMetal, x, heightAt(x, z) + f.h / 2, z); }
      const y0 = heightAt(f.a[0], f.a[1]), y1 = heightAt(f.b[0], f.b[1]);
      mesh.push(f.a[0], y0, f.a[1], f.b[0], y1, f.b[1], f.b[0], y1 + f.h, f.b[1], f.a[0], y0, f.a[1], f.b[0], y1 + f.h, f.b[1], f.a[0], y0 + f.h, f.a[1]);
    }
    if (mesh.length) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(mesh, 3)); g.computeVertexNormals();
      const fm = new THREE.MeshBasicMaterial({ color: mixHex(theme.metal, '#202428', 0.4), transparent: true, opacity: 0.34, side: THREE.DoubleSide, depthWrite: false }); owned.push(fm);
      const m = new THREE.Mesh(g, fm); m.name = 'chainfence'; group.add(m);
    }
    const bm = new THREE.Mesh(body.build(flat), vcMat); bm.name = 'structures'; group.add(bm);
    if (!glass.empty) { const gm = new THREE.Mesh(glass.build(false), winLit); gm.name = 'decor-windows'; group.add(gm); }
    if (!heads.empty) { const hm = new THREE.Mesh(heads.build(false), lampMat); hm.name = 'lamp-heads'; group.add(hm); }
    if (!headsP.empty) { const hm = new THREE.Mesh(headsP.build(false), plantLampMat); hm.name = 'lamp-heads-plant'; group.add(hm); }
    // light pools under the lamps (additive, only visible towards night)
    for (const plant of [false, true]) {
      const list = [];
      for (const l of pools) {
        if (!!l.plant !== plant) continue;
        const r = l.flood ? 26 : 9, g = new THREE.CircleGeometry(r, 14); g.rotateX(-HALF_PI);
        const p = paint(g, '#ffffff', (x, y, z) => Math.max(0, 1 - Math.hypot(x, z) / r) ** 1.6);
        p.translate(l.x, l.y + 0.25, l.z); list.push(p);
      }
      const pm = new THREE.MeshBasicMaterial({ color: lampNight, vertexColors: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      owned.push(pm);
      if (!list.length) { pm.dispose(); continue; }
      const m = new THREE.Mesh(mergeGeometries(list, false), pm); m.name = plant ? 'light-pools-plant' : 'light-pools'; m.renderOrder = 2; group.add(m);
      group.userData[plant ? 'poolMatP' : 'poolMat'] = pm;
    }
  }

  // ---------- ponds ----------
  const waterMat = new THREE.MeshStandardMaterial({ color: '#39454c', roughness: 0.22, metalness: 0.0, flatShading: false }); owned.push(waterMat);
  const waterDeep = C(theme.neon ? '#2a1c50' : theme.toon ? '#3a8ad8' : theme.flat ? '#2f6a8c' : '#1c2a32');
  for (const p of plan.ponds) {
    const g = new THREE.CircleGeometry(1, 28); g.rotateX(-HALF_PI);
    const m = new THREE.Mesh(g, waterMat); m.userData.noShadow = true; m.scale.set(p.rx, 1, p.rz); m.rotation.y = p.rot; m.position.set(p.x, heightAt(p.x, p.z) + 0.22, p.z); m.name = 'water'; group.add(m);
  }

  // ---------- the river and the lake ----------
  const water = createWater(game, theme, plan); group.add(water.group);
  {
    const wb = new Builder(), WL = plan.water.level, shingle = mixHex(theme.rock, theme.white, 0.3), concrete = mixHex(theme.concrete, theme.rock, 0.3);
    // gravel bars: low shingle banks on the inside of the bends
    for (const g0 of plan.water.bars) {
      const g = new THREE.SphereGeometry(1, 14, 5, 0, Math.PI * 2, 0, Math.PI / 2), p = g.attributes.position;
      for (let i = 0; i < p.count; i++) { const k = 1 + (hash2(Math.round(p.getX(i) * 20), Math.round(p.getZ(i) * 20)) - 0.5) * 0.25; p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); }
      g.scale(g0.len / 2, 0.85, g0.w / 2);
      wb.add(g, shingle, g0.x, WL - 0.55, g0.z, 0, g0.rotY, 0, (x, y) => 0.7 + 0.45 * Math.min(1, (y + 0.1) / 0.8));
      for (let k = 0; k < 7; k++) { const a = hash2(k, g0.len * 10 | 0) * 6.28, r = hash2(k + 9, 3) * 0.7; const rk = new THREE.IcosahedronGeometry(0.4 + hash2(k, 7) * 0.6, 0); wb.add(rk, theme.rock, g0.x + Math.cos(a) * r * g0.len / 2, WL + 0.1, g0.z + Math.sin(a) * r * g0.w / 2, k, k * 2, 0); }
      // a stranded log
      const lg = cyl(0.3, 0.25, 6, 6); lg.rotateZ(HALF_PI); wb.add(lg, wood, g0.x + 2, WL + 0.4, g0.z - 1, 0, g0.rotY + 0.6, 0.05);
    }
    // the weir: a stepped concrete sill across the Cut with wing walls into the banks
    { const w = plan.water.weir;
      // a 1.5 m step: crest above the raised upstream pool, a sloped glacis into white water below,
      // wing walls standing clear of the banks, a crest walkway with railings and a gauge hut
      const fr = new Builder(), c = Math.cos(w.rotY), sn = Math.sin(w.rotY), W = (lx, lz) => [w.x + lx * c + lz * sn, w.z - lx * sn + lz * c];
      const crest = 1.5, light = mixHex(theme.concrete, theme.white, 0.25), stain = mixHex(concrete, '#0c0f0c', 0.45);
      fr.add(box(w.half * 2, 6.5, 3), concrete, 0, crest - 3.25, 0, 0, 0, 0, aoY(6.5, 0.55));
      fr.add(box(w.half * 2, 0.25, 3.2), light, 0, crest + 0.12, 0);
      const gl = Math.hypot(6, crest + 0.7); fr.add(box(w.half * 2, 0.6, gl), stain, 0, (crest - 0.7) / 2 - 0.3, 1.5 + 3, Math.atan2(crest + 0.7, 6), 0, 0);
      for (let k = -6; k <= 6; k++) fr.add(box(0.9, 0.5, 0.9), mixHex(concrete, '#000', 0.3), k * w.half / 7, -0.55, 9, 0, k * 0.7, 0);   // energy dissipators
      for (const sd of [-1, 1]) {
        const lx = sd * (w.half - 7), [wx, wz] = W(lx, 0), top = Math.max(heightAt(wx, wz), heightAt(...W(lx, 10))) - WL + 1.6, h = top + 4;
        fr.add(box(1.6, h, 16), concrete, lx, top - h / 2, 2, 0, 0, 0, aoY(h, 0.6));
        fr.add(box(1.9, 0.3, 16.3), light, lx, top + 0.15, 2);
      }
      for (let k = -10; k <= 10; k++) fr.add(box(0.1, 1.05, 0.1), darkMetal, k * (w.half - 7) / 10, crest + 0.75, -1.2);
      fr.add(box(w.half * 2 - 14, 0.08, 0.08), darkMetal, 0, crest + 1.25, -1.2); fr.add(box(w.half * 2 - 14, 0.06, 0.06), darkMetal, 0, crest + 0.75, -1.2);
      for (let k = 0; k < 8; k++) fr.add(box(0.25, 0.5, 0.08), k % 2 ? theme.white : theme.accent, -w.half * 0.35, -1.6 + k * 0.5, -6);   // gauge board in the pool
      wb.place(fr, w.x, WL, w.z, w.rotY);
      { const [hx, hz] = W(w.half + 3, -4), hy = heightAt(hx, hz), hut = new Builder();
        hut.add(box(3.2, 2.6, 2.6), mixHex(theme.concrete, theme.walls[0], 0.3), 0, 1.3, 0, 0, 0, 0, aoY(2.6, 0.7));
        hut.add(box(3.7, 0.25, 3.1), darkMetal, 0, 2.72, 0); hut.add(box(0.9, 1.9, 0.06), darkMetal, 0.6, 0.95, 1.32); hut.add(box(0.7, 0.6, 0.06), '#1d242b', -0.8, 1.6, 1.32);
        hut.add(cyl(0.04, 0.05, 3.2, 4), darkMetal, -1.2, 4.2, -0.8);
        wb.place(hut, hx, hy, hz, w.rotY + Math.PI); }
    }
    const wm = new THREE.Mesh(wb.build(flat), vcMat); wm.name = 'river-works'; group.add(wm);
  }

  // ---------- warning beacons (blinking, red and amber) ----------
  const beaconRed = new THREE.MeshBasicMaterial({ color: '#ff2a1a', toneMapped: false }), beaconAmber = new THREE.MeshBasicMaterial({ color: '#ffaa30', toneMapped: false });
  owned.push(beaconRed, beaconAmber);
  {
    const br = new Builder(), ba = new Builder();
    for (const bc of plan.beacons) { const r = bc.kind === 'runway' ? 0.35 : bc.kind === 'marker' ? 0.3 : 0.75; (bc.amber ? ba : br).add(new THREE.IcosahedronGeometry(r, 0), '#ffffff', bc.x, bc.y, bc.z); if (bc.kind === 'marker') ba.add(box(0.25, 0.25, 0.25), '#ffffff', bc.x, bc.y + 0.1, bc.z); }
    if (!br.empty) { const m = new THREE.Mesh(br.build(false), beaconRed); m.name = 'beacons-red'; group.add(m); }
    if (!ba.empty) { const m = new THREE.Mesh(ba.build(false), beaconAmber); m.name = 'beacons-amber'; group.add(m); }
  }

  // ---------- pylons and power lines ----------
  {
    const b = new Builder(), linePts = [];
    for (const run of plan.power) {
      const ry = run.ry, tops = [], n = run.towers.length - 1;
      for (const [x, y, z] of run.towers) {
        for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {     // four splayed legs
          const g = cyl(0.16, 0.22, 33, 4); b.add(g, theme.metal, x + sx * 1.6, y + 16.2, z + sz * 1.6, sz * 0.085, 0, -sx * 0.085);
        }
        for (const hy of [6, 12, 18, 24]) { const w = 5.6 - hy * 0.17; b.add(box(w, 0.14, 0.14), theme.metal, x, y + hy, z, 0, ry, 0); b.add(box(0.14, 0.14, w), theme.metal, x, y + hy, z, 0, ry, 0); }
        b.add(box(17, 0.5, 0.5), theme.metal, x, y + 30, z, 0, ry, 0);
        b.add(box(11, 0.5, 0.5), theme.metal, x, y + 24, z, 0, ry, 0);
        b.add(box(4.4, 0.8, 4.4), theme.concrete, x, y + 0.1, z, 0, ry, 0);
        tops.push([x, y + 30, z]);
      }
      const ox = Math.cos(ry) * 8, oz = -Math.sin(ry) * 8;
      for (let k = 0; k < n; k++) for (const s of [-1, 1]) for (let i = 0; i < 8; i++) {
        const p = t => { const a = tops[k], c = tops[k + 1]; return [a[0] + (c[0] - a[0]) * t + ox * s, a[1] + (c[1] - a[1]) * t - Math.sin(t * Math.PI) * 6, a[2] + (c[2] - a[2]) * t + oz * s]; };
        linePts.push(...p(i / 8), ...p((i + 1) / 8));
      }
    }
    const pm = new THREE.Mesh(b.build(flat), plainMat); pm.name = 'pylons'; group.add(pm);
    const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(linePts, 3));
    const lm = new THREE.LineBasicMaterial({ color: theme.neon ? '#0e0a1e' : '#30343a', transparent: true, opacity: 0.75 }); owned.push(lm);
    group.add(new THREE.LineSegments(lg, lm));
  }

  // ---------- wind turbines ----------
  const rotors = [];
  {
    const tb = new Builder(), HT = 78;
    for (const t of plan.turbines) {
      const s = new Builder();
      s.add(cyl(1.1, 2.3, HT, flat ? 8 : 14), theme.white, 0, HT / 2, 0, 0, 0, 0, aoY(HT, 0.8));
      s.add(box(3.2, 3, 8.5), theme.white, 0, HT + 1.2, 0.8);
      tb.place(s, t.x, t.y - 1, t.z, t.yaw);
      const rb = new Builder();
      for (let k = 0; k < 3; k++) { const g = new THREE.BoxGeometry(1.9, 36, 0.5); g.translate(0, 19, 0); const p = g.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) > 30) p.setX(i, p.getX(i) * 0.3); rb.add(g, theme.white, 0, 0, 0, 0, 0, k * 2.094); }
      { const hub = new THREE.SphereGeometry(1.6, 8, 6); rb.add(hub, theme.white); }
      const rm = new THREE.Mesh(rb.build(flat), plainMat);
      const pivot = new THREE.Group(); pivot.position.set(t.x, t.y - 1 + HT + 1.2, t.z); pivot.rotation.y = t.yaw;
      rm.position.z = -4.2; rm.rotation.z = t.phase; pivot.add(rm); group.add(pivot);
      rotors.push(rm);
    }
    if (!tb.empty) { const m = new THREE.Mesh(tb.build(flat), plainMat); m.name = 'turbine-towers'; group.add(m); }
  }

  // ---------- ambient life ----------
  const life = createLife(game, theme, plan, mat); group.add(life.group);

  // ---------- per-frame ----------
  const sphere = new THREE.Sphere();
  function update(dt, mood, time) {
    const night = mood ? mood.night : 0, wind = mood ? mood.wind : 3;
    winLit.color.copy(winDay).lerp(winNight, night);
    lampMat.color.copy(lampDay).lerp(lampNight, Math.min(1, night * 1.6));
    if (group.userData.poolMat) { group.userData.poolMat.opacity = Math.min(1, night * 1.4) * 0.11; group.userData.poolMat.visible = night > 0.02; }
    power.update(dt); { const pw = power.state.level;
      plantLampMat.color.copy(lampMat.color).lerp(lampDay, 1 - pw).multiplyScalar(0.55 + 0.45 * pw);
      const pp = group.userData.poolMatP; if (pp) { pp.opacity = Math.min(1, night * 1.4) * 0.11 * pw; pp.visible = night > 0.02 && pw > 0.01; } }
    if (mood) waterMat.color.copy(mood.fog).multiplyScalar(0.3).lerp(waterDeep, 0.6);
    for (const r of rotors) r.rotation.z += dt * (0.25 + wind * 0.09);
    water.update(dt, mood, time); life.update(dt, mood, time);
    { const t = time || 0, on = (t % 1.6) < 0.45, k = 0.35 + 0.65 * Math.max(night, 0.25); beaconRed.color.setRGB(on ? 1.6 * k : 0.12, on ? 0.18 * k : 0.02, on ? 0.1 * k : 0.01); const on2 = ((t + 0.8) % 1.2) < 0.5; beaconAmber.color.setRGB(on2 ? 1.5 * k : 0.15, on2 ? 0.75 * k : 0.08, on2 ? 0.2 * k : 0.02); passLampMat.color.setRGB(1.0 + night, 0.6 + night * 0.6, 0.2 + night * 0.2); }
    // hide instanced chunks that are entirely inside the fog
    const cam = game.camera, far = game.scene && game.scene.fog ? game.scene.fog.far * 1.02 : 1e9;
    if (cam) for (const im of culled) { const d = cam.position.distanceTo(im.boundingSphere.center) - im.boundingSphere.radius; im.visible = d < far; if (im.userData.lo) im.geometry = d > 380 ? im.userData.lo : im.userData.hi; }
    foliageU.uTime.value = time || 0;
    { const cl = game.world?.terrain?.material?.userData?.cloud; if (cl) { const wx = foliageU.uWind.value.x, wz = foliageU.uWind.value.y; cl.value.x -= wx * dt * 1.6; cl.value.y -= wz * dt * 1.6; cl.value.z = theme.detail ? 0.2 * (1 - (mood ? mood.night : 0)) : 0; } }
    { const wv = mood && mood.windVec, gw = game.world && game.world.wind; const wx = gw && gw.lengthSq() > 0 ? gw.x : wv ? wv.x : 2, wz = gw && gw.lengthSq() > 0 ? gw.z : wv ? wv.z : 0.6; foliageU.uWind.value.set(wx, wz); }
  }

  function dispose() {
    power.dispose();
    water.dispose(); life.dispose();
    for (const im of lods) { im.userData.lo.dispose(); im.userData.hi.dispose(); }
    group.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    owned.forEach(m => m.dispose());
    group.removeFromParent();
  }

  return { group, update, dispose, water, life };
}
