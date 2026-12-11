// Ambient life in the valley: traffic on the main roads (with headlights at night), tractors working
// the fields, flocks of birds, chimney smoke, windsocks and flags that follow world.windAt, and the
// power station's searchlights sweeping at night. All instanced; nothing here is a target.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../core/math.js';
import { heightAt, LAKE, GORGE } from './terrain.js';
import { MAP } from './layout.js';
import { createPuffs, createBeamMaterial } from './puffs.js';
import { createPower } from './power.js';
import { FIELD, fieldX, fieldZ, fieldU, fieldV, lineAt } from './plan.js';

const HALF_PI = Math.PI / 2;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
const _w = new THREE.Vector3(), _v = new THREE.Vector3(), _c = new THREE.Color();

function painted(parts) {   // [[geometry, hex, x, y, z, rx, ry, rz], ...] -> one vertex-coloured geometry
  const list = [];
  for (const [g0, hex, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0] of parts) {
    const g = g0.index ? g0.toNonIndexed() : g0, c = new THREE.Color(hex), n = g.attributes.position.count, col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    if (!g.attributes.normal) g.computeVertexNormals();
    _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz, 'XYZ')), _s.set(1, 1, 1)); g.applyMatrix4(_m);
    list.push(g);
  }
  return mergeGeometries(list, false);
}
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const wheel = r => { const g = new THREE.CylinderGeometry(r, r, 0.26, 7); g.rotateX(HALF_PI); return g; };

/** A path along a polyline [[x, z], ...] with cumulative lengths. */
function polyPath(pts) {
  const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, cum, len: cum[cum.length - 1] };
}
/** point + tangent at distance s: writes out = [x, z, dx, dz]; uses a cursor hint for speed */
function sample(path, s, out, hint) {
  const { pts, cum } = path; let i = hint.i;
  if (i >= cum.length - 1 || cum[i] > s) i = 0;
  while (i < cum.length - 2 && cum[i + 1] < s) i++;
  hint.i = i;
  const a = pts[i], b = pts[i + 1], L = Math.max(1e-6, cum[i + 1] - cum[i]), u = Math.min(1, Math.max(0, (s - cum[i]) / L));
  out[0] = a[0] + (b[0] - a[0]) * u; out[1] = a[1] + (b[1] - a[1]) * u; out[2] = (b[0] - a[0]) / L; out[3] = (b[1] - a[1]) / L;
  return out;
}

export function createLife(game, theme, plan, mat) {
  const group = new THREE.Group(); group.name = 'life';
  const owned = [], rng = mulberry32(8080);
  const vcMat = mat('#ffffff', { vc: true, plain: true });
  const C = h => new THREE.Color(h), mixHex = (a, b, t) => '#' + C(a).lerp(C(b), t).getHexString();
  const darkMetal = mixHex(theme.metal, '#101214', 0.45), glass = '#1b2228';
  const lightsMat = new THREE.MeshBasicMaterial({ color: '#444', toneMapped: false, vertexColors: true }); owned.push(lightsMat);
  const power = createPower(game);
  const beamMat = createBeamMaterial(theme.neon ? '#bff6ff' : '#fff0d0', 120, 0.07);
  owned.push(beamMat);

  // ---------- vehicles: cars, vans and lorries on the main roads, tractors in the fields ----------
  const carGeo = painted([[box(4.2, 0.72, 1.74), '#ffffff', 0, 0.76, 0], [box(2.25, 0.62, 1.56), glass, -0.25, 1.4, 0], [box(2.05, 0.08, 1.5), '#ffffff', -0.25, 1.74, 0],
    ...[-1.35, 1.35].flatMap(x => [-0.82, 0.82].map(z => [wheel(0.36), '#141414', x, 0.36, z]))]);
  const lorryGeo = painted([[box(5.6, 2.5, 2.4), '#ffffff', -1.3, 2.05, 0], [box(1.9, 2.0, 2.3), '#ffffff', 2.75, 1.65, 0], [box(0.1, 0.8, 2.0), glass, 3.72, 2.05, 0], [box(7.6, 0.3, 2.2), darkMetal, -0.3, 0.75, 0],
    ...[-3.2, -2.0, 2.6].flatMap(x => [-1.05, 1.05].map(z => [wheel(0.5), '#141414', x, 0.5, z]))]);
  const tractorGeo = painted([[box(2.6, 0.9, 1.1), mixHex('#4a6a3a', theme.metal, 0.3), 0.6, 1.3, 0], [box(1.4, 1.4, 1.3), glass, -0.7, 2.1, 0], [box(1.5, 0.1, 1.4), mixHex('#4a6a3a', theme.metal, 0.3), -0.7, 2.85, 0],
    ...[-0.95, 0.95].map(z => [wheel(0.85), '#141414', -0.8, 0.85, z]), ...[-0.8, 0.8].map(z => [wheel(0.5), '#141414', 1.5, 0.5, z]), [box(1.2, 0.5, 3.2), darkMetal, -2.6, 0.5, 0]]);
  // lights: two head lamps (warm white) and two tail lamps (red), modelled for a 4.2 m car; scaled for lorries
  const lampGeo = painted([[box(0.08, 0.16, 0.36), '#fff4dc', 2.11, 0.8, 0.6], [box(0.08, 0.16, 0.36), '#fff4dc', 2.11, 0.8, -0.6], [box(0.08, 0.14, 0.3), '#ff2a1a', -2.11, 0.86, 0.66], [box(0.08, 0.14, 0.3), '#ff2a1a', -2.11, 0.86, -0.66]]);
  const poolGeo = (() => { const g = new THREE.CircleGeometry(1, 12); g.rotateX(-HALF_PI); g.scale(9, 1, 4); g.translate(10, 0.3, 0); const n = g.attributes.position.count, col = new Float32Array(n * 3); for (let i = 0; i < n; i++) { const x = (g.attributes.position.getX(i) - 10) / 9, z = g.attributes.position.getZ(i) / 4, k = Math.max(0, 1 - Math.hypot(x, z)) ** 1.5; col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = k; } g.setAttribute('color', new THREE.BufferAttribute(col, 3)); return g; })();
  const poolMat = new THREE.MeshBasicMaterial({ color: '#fff0d0', vertexColors: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2 });
  owned.push(poolMat);
  const paints = ['#8a8f94', '#b9b6ae', '#3c4650', '#6e2f2a', '#2f4a3a', '#c4c0b2', '#5a5446'].map(c => C(mixHex(c, theme.metal, theme.toon ? 0 : 0.25)));

  const movers = [];   // { kind: 'car'|'lorry'|'tractor', path, s, dir, speed, off, hint, x, y, z, yaw }
  const roadsBy = name => plan.roads.find(r => r.name === name);
  for (const [name, n] of [['main', 9], ['east', 5], ['lakeside', 2], ['relay', 1], ['farmstrip', 1]]) {
    const r = roadsBy(name); if (!r) continue;
    const path = polyPath(r.pts);
    for (let k = 0; k < n; k++) movers.push({ kind: rng() < 0.25 ? 'lorry' : 'car', path, s: rng() * path.len, dir: rng() < 0.5 ? 1 : -1, speed: 9 + rng() * 7, off: r.width * 0.25, hint: { i: 0 }, tint: Math.floor(rng() * paints.length), x: 0, y: 0, z: 0, yaw: 0, wait: 0 });
  }
  // tractors: back and forth across a field next to a farm
  for (const f of plan.farms.slice(0, 5)) {
    const iu = Math.floor(fieldU(f.x, f.z) / FIELD.U) + (rng() < 0.5 ? 1 : -1), iv = Math.floor(fieldV(f.x, f.z) / FIELD.V);
    const u0 = iu * FIELD.U + 8, u1 = (iu + 1) * FIELD.U - 8, pts = [];
    for (let v = iv * FIELD.V + 8, k = 0; v < (iv + 1) * FIELD.V - 8; v += 7, k++) { const a = [fieldX(k % 2 ? u1 : u0, v), fieldZ(k % 2 ? u1 : u0, v)], b = [fieldX(k % 2 ? u0 : u1, v), fieldZ(k % 2 ? u0 : u1, v)]; pts.push(a, b); }
    const cx = fieldX((u0 + u1) / 2, (iv + 0.5) * FIELD.V), cz = fieldZ((u0 + u1) / 2, (iv + 0.5) * FIELD.V);
    if (plan.fieldness(cx, cz) < 0.7 || pts.length < 4) continue;
    const path = polyPath(pts);
    movers.push({ kind: 'tractor', path, s: rng() * path.len, dir: 1, speed: 2.6, off: 0, hint: { i: 0 }, tint: 0, x: 0, y: 0, z: 0, yaw: 0, wait: 0, loop: true });
  }
  // boats under way on slow loops (maps with open water: plan.boatLoops); white hull, wheelhouse, a wake streak
  const boatGeo = painted([[box(9, 1.3, 3), '#ffffff', 0, 0.4, 0], [new THREE.ConeGeometry(1.5, 2.6, 6).rotateZ(-HALF_PI), '#ffffff', 5.8, 0.45, 0],
    [box(3, 2, 2.2), mixHex(theme.white, theme.metal, 0.3), 0.8, 2, 0], [box(3.1, 0.6, 2.3), glass, 0.8, 2.5, 0], [box(0.15, 3, 0.15), '#202020', -0.5, 3.8, 0],
    [box(7, 0.05, 2.4), mixHex(theme.white, '#a8c0c8', 0.3), -7.5, -0.05, 0], [box(5, 0.05, 4.6), mixHex(theme.white, '#a8c0c8', 0.5), -13, -0.08, 0]]);
  for (const pts of plan.boatLoops || []) { const path = polyPath(pts); for (let k = 0; k < (path.len > 1500 ? 2 : 1); k++) movers.push({ kind: 'boat', path, s: rng() * path.len, dir: 1, speed: 3.5 + rng() * 2, off: 0, hint: { i: 0 }, tint: Math.floor(rng() * 6), x: 0, y: 0, z: 0, yaw: 0, wait: 0, loop: true, boat: true }); }
  const kinds = { car: carGeo, lorry: lorryGeo, tractor: tractorGeo, boat: boatGeo }, inst = {};
  for (const k of Object.keys(kinds)) {
    const list = movers.filter(m => m.kind === k); if (!list.length) continue;
    const im = new THREE.InstancedMesh(kinds[k], vcMat, list.length); im.frustumCulled = false; im.name = 'traffic-' + k;
    list.forEach((m, i) => { m.inst = im; m.idx = i; im.setColorAt(i, k === 'tractor' ? _c.setRGB(1, 1, 1) : _c.copy(paints[m.tint]).multiplyScalar(k === 'lorry' ? 1.4 : 1)); });
    im.castShadow = true; im.receiveShadow = true; group.add(im); inst[k] = im;
  }
  const road = movers.filter(m => m.kind !== 'tractor' && !m.boat);
  const lamps = new THREE.InstancedMesh(lampGeo, lightsMat, Math.max(1, road.length)); lamps.frustumCulled = false; lamps.name = 'traffic-lights'; group.add(lamps);
  const pools = new THREE.InstancedMesh(poolGeo, poolMat, Math.max(1, road.length)); pools.frustumCulled = false; pools.name = 'traffic-pools'; pools.userData.noShadow = true; group.add(pools);

  // ---------- birds: a few flocks wheeling over the lake, the fields and the gorge ----------
  const birdGeo = (() => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.35, -0.9, 0.25, -0.1, 0, 0, -0.25, 0, 0, 0.35, 0, 0, -0.25, 0.9, 0.25, -0.1], 3)); g.computeVertexNormals(); return g; })();
  const birdMat = new THREE.MeshBasicMaterial({ color: theme.neon ? '#0a0818' : '#202224', side: THREE.DoubleSide }); owned.push(birdMat);
  const [gx, gz] = lineAt(GORGE, 420);
  const flocks = (MAP.flocks || [[LAKE.x, LAKE.z, 30, 90], [-420, -260, 45, 120], [gx, gz, 95, 70], [-120, 520, 38, 80]]).map(([x, z, y, r], i) => ({ x, z, y: heightAt(x, z) + y, r, n: 12 + i * 2, ph: rng() * 6, sp: 0.18 + rng() * 0.1 }));
  const nBirds = flocks.reduce((a, f) => a + f.n, 0);
  const birds = new THREE.InstancedMesh(birdGeo, birdMat, nBirds); birds.frustumCulled = false; birds.name = 'birds'; birds.userData.noShadow = true; group.add(birds);
  const birdOff = []; for (let i = 0; i < nBirds; i++) birdOff.push([(rng() - 0.5) * 22, (rng() - 0.5) * 8, (rng() - 0.5) * 22, rng() * 6.28, 0.8 + rng() * 0.5]);

  // ---------- chimney smoke ----------
  const chim = plan.chimneys.slice(0, 60), PUFF = 6;
  const smoke = createPuffs(Math.max(1, chim.length * PUFF), { color: theme.neon ? '#6a5a8a' : '#9a9894', opacity: 0.3, name: 'chimney-smoke' }); group.add(smoke.mesh);

  // ---------- windsocks and flags ----------
  const poleB = [];
  for (const w of plan.windsocks) poleB.push([new THREE.CylinderGeometry(0.06, 0.09, w.h, 6), darkMetal, w.x, w.y + w.h / 2, w.z]);
  for (const f of plan.flags) poleB.push([new THREE.CylinderGeometry(0.05, 0.08, f.h, 6), mixHex(theme.white, theme.metal, 0.3), f.x, f.y + f.h / 2, f.z]);
  for (const s of plan.searchlights) poleB.push([new THREE.CylinderGeometry(0.5, 0.5, 0.8, 8), darkMetal, s.x, s.y + s.h + 0.6, s.z]);
  if (poleB.length) { const pm = new THREE.Mesh(painted(poleB), vcMat); pm.name = 'poles'; pm.castShadow = true; group.add(pm); }
  const sockGeo = (() => {   // a striped cone along +x from the pivot
    const parts = [];
    for (let k = 0; k < 4; k++) { const g = new THREE.CylinderGeometry(0.36 - k * 0.06, 0.42 - k * 0.06, 0.62, 8, 1, true); g.rotateZ(-HALF_PI); parts.push([g, k % 2 ? theme.white : (theme.neon ? '#ff2a8a' : '#d86a2a'), 0.35 + k * 0.62, 0, 0]); }
    return painted(parts);
  })();
  const socks = new THREE.InstancedMesh(sockGeo, mat('#ffffff', { vc: true, plain: true, side: THREE.DoubleSide }), Math.max(1, plan.windsocks.length)); socks.frustumCulled = false; socks.name = 'windsocks'; group.add(socks);
  const flagGeo = (() => { const g = new THREE.PlaneGeometry(2.4, 1.4, 6, 1); g.translate(1.2, -0.7, 0); return g; })();
  const flagMat = new THREE.MeshStandardMaterial({ color: '#ffffff', side: THREE.DoubleSide, roughness: 0.9 }); owned.push(flagMat);
  const flagPal = [theme.accent, theme.white, theme.tree[1 % theme.tree.length], mixHex(theme.metal, '#2a4a7a', 0.5)].map(C);
  const flags = new THREE.InstancedMesh(flagGeo, flagMat, Math.max(1, plan.flags.length)); flags.frustumCulled = false; flags.name = 'flags';
  plan.flags.forEach((f, i) => flags.setColorAt(i, flagPal[f.tint % flagPal.length])); group.add(flags);

  // ---------- searchlights at the plant (night) ----------
  const beamGeo = (() => { const g = new THREE.ConeGeometry(8, 120, 20, 6, true); g.translate(0, -60, 0); g.rotateX(-HALF_PI); return g; })();   // apex at origin, opening along +z
  const beams = plan.searchlights.map((s, i) => { const m = new THREE.Mesh(beamGeo, beamMat); m.position.set(s.x, s.y + s.h + 1.2, s.z); m.userData.noShadow = true; m.renderOrder = 3; m.visible = false; group.add(m); return { m, ph: i * 1.7, s }; });

  // ---------- update ----------
  const out = [0, 0, 0, 0], world = () => game.world;
  let tt = 0;
  function update(dt, mood, time) {
    tt += dt;
    const night = mood ? mood.night : 0, W = world();
    // traffic
    let li = 0;
    for (const m of movers) {
      if (m.loop) { m.s = (m.s + m.speed * dt) % m.path.len; }
      else {
        m.s += m.speed * m.dir * dt;
        if (m.s > m.path.len - 4 || m.s < 4) { m.dir = -m.dir; m.s = Math.min(m.path.len - 4, Math.max(4, m.s)); }
      }
      sample(m.path, m.s, out, m.hint);
      const dx = out[2] * (m.loop ? 1 : m.dir), dz = out[3] * (m.loop ? 1 : m.dir);
      const x = out[0] - dz * m.off, z = out[1] + dx * m.off;
      let y = m.boat ? (plan.water?.level ?? 0) + Math.sin(time * 1.1 + m.idx) * 0.12 : plan.roadY(x, z);
      // a destroyed bridge span: turn back before the gap
      if (y > heightAt(x, z) + 0.5 && W?.extraTargets) {
        for (const t of W.extraTargets) if (t.kind === 'bridge' && !t.alive && Math.hypot(t.pos.x - x - dx * 10, t.pos.z - z - dz * 10) < 26) { m.dir = -m.dir; break; }
      }
      m.x = x; m.y = y; m.z = z; m.yaw = Math.atan2(-dz, dx);
      _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(0, m.yaw, 0, 'YXZ')), _s.set(1, 1, 1));
      m.inst.setMatrixAt(m.idx, _m);
      if (m.kind !== 'tractor' && !m.boat) {
        const k = m.kind === 'lorry' ? 1.8 : 1;
        _m.compose(_p.set(x, y + (k > 1 ? 0.4 : 0), z), _q, _s.set(k, k > 1 ? 1.3 : 1, k > 1 ? 1.3 : 1)); lamps.setMatrixAt(li, _m);
        // headlight pools fade out (shrink) with distance from the camera: gone by 160 m
        const cam = game.camera, pf = cam ? 1 - Math.min(1, Math.max(0, (Math.hypot(cam.position.x - x, cam.position.z - z) - 90) / 70)) : 1;
        _m.compose(_p.set(x, y, z), _q, _s.set(pf, 1, pf)); pools.setMatrixAt(li, _m); li++;
      }
    }
    for (const k in inst) inst[k].instanceMatrix.needsUpdate = true;
    lamps.instanceMatrix.needsUpdate = true; pools.instanceMatrix.needsUpdate = true;
    const lit = Math.min(1, night * 1.3 + (W?.weather?.rain || 0) * 0.5);
    lightsMat.color.setScalar(0.35 + lit * 1.4);
    const poolLit = Math.min(1, Math.max(0, (night - 0.4) / 0.3));          // only once it is properly dark
    poolMat.opacity = poolLit * 0.2; pools.visible = poolLit > 0.02;
    // birds
    let bi = 0;
    for (const f of flocks) {
      const a = f.ph + tt * f.sp, cx = f.x + Math.cos(a) * f.r, cz = f.z + Math.sin(a * 1.3) * f.r * 0.6, cy = f.y + Math.sin(a * 0.7) * 6;
      const hd = Math.atan2(-(Math.cos(a * 1.3) * 1.3 * f.r * 0.6), -Math.sin(a) * f.r);
      for (let k = 0; k < f.n; k++, bi++) {
        const o = birdOff[bi], fl = Math.sin(tt * 9 * o[4] + o[3]);
        _m.compose(_p.set(cx + o[0] + Math.sin(tt * 0.7 + o[3]) * 3, cy + o[1], cz + o[2]), _q.setFromEuler(_e.set(0, hd + Math.PI / 2, 0, 'YXZ')), _s.set(1.1, fl * 1.1, 1.1));
        birds.setMatrixAt(bi, _m);
      }
    }
    birds.instanceMatrix.needsUpdate = true;
    // chimney smoke drifts with the wind
    let si = 0;
    if (W?.windAt) {
      for (const c of chim) {
        _v.set(c[0], c[1], c[2]); W.windAt(_v, _w);
        for (let k = 0; k < PUFF; k++, si++) {
          const life = (tt * 0.16 + k / PUFF + Math.abs(c[0] * 0.013 % 1)) % 1;
          smoke.set(si, c[0] + _w.x * life * 7, c[1] + 0.4 + life * 10, c[2] + _w.z * life * 7, 0.9 + life * 3.4, Math.min(1, life * 6) * (1 - life));
        }
      }
      smoke.commit(si);
      smoke.light(mood, 0.35, 0.75);
      smoke.uniforms.uOpacity.value = 0.3 * (1 - (W.weather?.rain || 0) * 0.5);
      // windsocks fill and swing with the local wind; flags stream from their poles
      plan.windsocks.forEach((w, i) => {
        _v.set(w.x, w.y + w.h, w.z); W.windAt(_v, _w);
        const sp = Math.hypot(_w.x, _w.z), yaw = Math.atan2(-_w.z, _w.x), droop = -Math.max(0.05, 1.1 - sp * 0.12) + Math.sin(tt * 3 + i) * 0.05;
        _m.compose(_p.set(w.x, w.y + w.h - 0.2, w.z), _q.setFromEuler(_e.set(0, yaw + Math.sin(tt * 1.7 + i) * 0.12, droop, 'YXZ')), _s.set(1, 1, 1)); socks.setMatrixAt(i, _m);
      });
      socks.instanceMatrix.needsUpdate = true;
      plan.flags.forEach((f, i) => {
        _v.set(f.x, f.y + f.h, f.z); W.windAt(_v, _w);
        const sp = Math.hypot(_w.x, _w.z), yaw = Math.atan2(-_w.z, _w.x) + Math.sin(tt * 4 + i * 2) * 0.15 * Math.min(1, sp / 6);
        _m.compose(_p.set(f.x, f.y + f.h - 0.1, f.z), _q.setFromEuler(_e.set(0, yaw, -Math.max(0, 1.2 - sp * 0.2), 'YXZ')), _s.set(1, 1, 1)); flags.setMatrixAt(i, _m);
      });
      flags.instanceMatrix.needsUpdate = true;
    }
    // searchlights sweep at night
    power.update(dt);
    const on = night > 0.5 && power.state.searchLevel > 0.01;
    beamMat.uniforms.uOpacity.value = (0.07 + (W?.weather?.rain || 0) * 0.06) * power.state.searchLevel;
    for (const b of beams) {
      b.m.visible = on;
      if (!on) continue;
      const a = Math.sin(tt * 0.23 + b.ph) * 1.6 + b.ph * 2, el = 0.38 + Math.sin(tt * 0.17 + b.ph * 3) * 0.18;
      b.m.rotation.set(0, 0, 0); b.m.rotation.order = 'YXZ'; b.m.rotation.y = a; b.m.rotation.x = -el;
    }
  }

  function dispose() { power.dispose(); smoke.dispose(); group.traverse(o => { if (o.geometry) o.geometry.dispose(); }); owned.forEach(m => m.dispose()); group.removeFromParent(); }
  return { group, update, dispose, movers };
}
