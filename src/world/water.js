// River ("the Cut") and Lake Marrow water surfaces: one shader for both, flat at WATER_LEVEL.
// The look is made for the analog feed: a sky-tinted sheen that breaks up into moving ripples, flow
// streaks that run downstream along the river, dark reflections of the trench banks, foam at the
// weir, the bridge piers and along the shore, a sun glint by day, and it goes dark and still at night.
import * as THREE from 'three';
import { RIVER, LAKE, WATER_LEVEL, riverHalfAt, lakeField, heightAt } from './terrain.js';
import { lineAt, lakeEdge } from './plan.js';
/** height of the pool above the weir over WATER_LEVEL at river distance s */
export const poolAt = (s, weir) => (weir && s <= weir.s - 1 ? 1.6 * smoothstep(weir.s - 650, weir.s - 420, s) : 0);
function smoothstep(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

const vert = `
attribute vec3 aFlow;      // xy: flow direction * speed (m/s), z: 1 in the river ribbon, 0 in the lake
attribute vec2 aEdge;      // x: signed distance to the shore (negative = out in the water), y: weir foam 0..1
varying vec3 vW; varying vec3 vFlow; varying vec2 vEdge;
#include <fog_pars_vertex>
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vW = wp.xyz; vFlow = aFlow; vEdge = aEdge;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const frag = `
uniform float uTime, uNight, uGlint, uFlash;
uniform vec3 uTop, uHor, uFogC, uDeep, uShallow, uSun, uSunDir, uFoam;
uniform vec4 uPiers;
varying vec3 vW; varying vec3 vFlow; varying vec2 vEdge;
#include <fog_pars_fragment>
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }
float ripple(vec2 p) { return vn(p) * 0.55 + vn(p * 2.3 + 7.1) * 0.3 + vn(p * 5.1 + 3.7) * 0.15; }
float layer(vec2 p, vec2 drift) {
  // the ripples are stretched along the flow so the river reads as running water
  return ripple(p * vec2(0.16, 0.16) - drift) ;
}
void main() {
  vec2 p = vW.xz, fl = vFlow.xy; float sp = length(fl);
  vec2 fd = sp > 0.01 ? fl / sp : vec2(0.0, 1.0);
  vec2 q = p;
  // flow-map technique: two phases of advected noise cross-faded so it never stretches forever
  float ph = uTime * 0.12, f0 = fract(ph), f1 = fract(ph + 0.5), wgt = abs(f0 - 0.5) * 2.0;
  vec2 adv0 = fd * f0 * sp * 1.4, adv1 = fd * f1 * sp * 1.4;
  float e = 0.6;
  float a0 = layer(q, adv0), a1 = layer(q + 13.7, adv1);
  float bx0 = layer(q + vec2(e, 0.0), adv0), bx1 = layer(q + vec2(e, 0.0) + 13.7, adv1);
  float bz0 = layer(q + vec2(0.0, e), adv0), bz1 = layer(q + vec2(0.0, e) + 13.7, adv1);
  float hgt = mix(a0, a1, wgt), dx = mix(bx0, bx1, wgt) - hgt, dz = mix(bz0, bz1, wgt) - hgt;
  // wind chop that drifts across both river and lake
  vec2 cp = p * 0.55 + vec2(uTime * 0.6, uTime * 0.25);
  float c0 = ripple(cp), cdx = ripple(cp + vec2(0.3, 0.0)) - c0, cdz = ripple(cp + vec2(0.0, 0.3)) - c0;
  float shore = -vEdge.x;                                   // metres out from the shore
  float amp = 0.55 + 0.45 * sp;
  vec3 n = normalize(vec3(-(dx * amp + cdx * 0.35), 1.0, -(dz * amp + cdz * 0.35)));
  vec3 V = normalize(cameraPosition - vW);
  float ndv = max(dot(n, V), 0.0);
  float fres = 0.05 + 0.95 * pow(1.0 - ndv, 4.0);
  vec3 R = reflect(-V, n);
  vec3 sky = mix(mix(uFogC, uHor, 0.5), uTop, smoothstep(0.0, 0.55, R.y));
  // the trench banks reflect dark at grazing angles along the river
  float bankRefl = vFlow.z * (1.0 - smoothstep(4.0, 26.0, shore)) * smoothstep(0.02, 0.35, 1.0 - abs(R.y));
  sky *= 1.0 - 0.55 * bankRefl;
  vec3 body = mix(uShallow, uDeep, smoothstep(0.0, 16.0, shore));
  vec3 col = mix(body, sky * 0.82, clamp(fres * 0.8 + 0.06, 0.0, 1.0));
  // sun glint
  float g = pow(max(dot(R, uSunDir), 0.0), 120.0) * 2.2 + pow(max(dot(R, uSunDir), 0.0), 14.0) * 0.12;
  col += uSun * g * uGlint * (1.0 - uNight * 0.85);
  // foam: shore lines, flow streaks, the weir and the bridge piers
  float streak = smoothstep(0.66, 0.86, layer(q * 2.6 + 4.0, mix(adv0, adv1, wgt) * 2.0));
  float foam = (1.0 - smoothstep(0.0, 1.6, shore)) * smoothstep(0.45, 0.8, vn(p * 0.6 + uTime * 0.2)) * 0.45;
  foam += streak * sp * 0.08 * vFlow.z * smoothstep(3.0, 10.0, shore);
  foam += vEdge.y * smoothstep(0.3, 0.75, vn(q * 0.7 - fd * uTime * 2.2));
  for (int k = 0; k < 2; k++) {
    vec2 pd = p - (k == 0 ? uPiers.xy : uPiers.zw);
    float al = dot(pd, fd), ac = abs(dot(pd, vec2(-fd.y, fd.x)));
    float wake = (1.0 - smoothstep(2.0, 4.5 + max(al, 0.0) * 0.12, ac)) * (1.0 - smoothstep(-4.0, 40.0, al)) * step(-5.0, al);
    foam += wake * smoothstep(0.35, 0.8, vn(q * 0.8 - fd * uTime * 1.6)) * 0.9;
  }
  col = mix(col, uFoam, clamp(clamp(foam, 0.0, 1.0) * 0.42 + vEdge.y * 0.3 * smoothstep(0.2, 0.6, vn(q * 1.7 - fd * uTime * 3.0)), 0.0, 0.85));
  col += vec3(0.62, 0.68, 0.85) * uFlash * 0.25;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

/** @returns { group, update(dt, mood, time), dispose(), material } */
export function createWater(game, theme, plan) {
  const group = new THREE.Group(); group.name = 'water';
  const deep = theme.neon ? '#140c2e' : theme.toon ? '#2f7fd0' : theme.flat ? '#245a78' : '#1b2622';
  const shallow = theme.neon ? '#2a1c50' : theme.toon ? '#56b4ee' : theme.flat ? '#3f7f92' : '#3a4436';
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
    uTime: { value: 0 }, uNight: { value: 0 }, uGlint: { value: theme.toon ? 0.4 : 1 }, uFlash: { value: 0 },
    uTop: { value: new THREE.Color('#8a9098') }, uHor: { value: new THREE.Color('#b0b2ae') }, uFogC: { value: new THREE.Color('#aaa') },
    uDeep: { value: new THREE.Color(deep) }, uShallow: { value: new THREE.Color(shallow) }, uSun: { value: new THREE.Color('#fff') }, uSunDir: { value: new THREE.Vector3(0.3, 0.7, -0.4) },
    uFoam: { value: new THREE.Color(theme.neon ? '#6a5a9a' : '#c9cbc4') }, uPiers: { value: new THREE.Vector4(1e5, 1e5, 1e5, 1e5) },
  }]);
  if (plan?.bridge) { const pr = plan.bridge.piers; uniforms.uPiers.value.set(pr[0][0], pr[0][1], pr[1][0], pr[1][1]); }
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: vert, fragmentShader: frag, fog: true });
  const foamBase = uniforms.uFoam.value.clone(), deepBase = uniforms.uDeep.value.clone(), shallowBase = uniforms.uShallow.value.clone();

  // ---------- river ribbon ----------
  {
    const pos = [], flow = [], edge = [], idx = [], COLS = 18, L = RIVER[RIVER.length - 1][2], weir = plan?.water?.weir;
    let rows = 0;
    for (let s = 0; s <= L + 0.01; s += 5) {
      const [x, z, dx, dz] = lineAt(RIVER, s);
      if (Math.hypot(x, z) > 1290) continue;
      const hw = riverHalfAt(s), W = hw + 22, inLake = lakeField(x, z) < 0.92;
      // the pool above the weir stands 1.6 m higher, just over the crest
      const pool = poolAt(s, weir);
      const speed = 1.6 + 1.1 * (34 / hw - 1) * 2.0;     // faster in the narrow reaches
      for (let c = 0; c <= COLS; c++) {
        const o = (c / COLS * 2 - 1) * W, px = x - dz * o, pz = z + dx * o;
        pos.push(px, WATER_LEVEL + pool, pz);
        const k = Math.max(0, 1 - Math.pow(Math.abs(o) / (hw + 4), 2)) * (inLake ? 0.15 : 1);
        flow.push(dx * speed * (0.35 + 0.65 * k), dz * speed * (0.35 + 0.65 * k), inLake ? 0 : 1);
        const le = lakeEdge(px, pz);
        let foamW = 0;
        if (weir) { const ds = s - weir.s; foamW = ds < -2 ? 0 : ds < 16 ? 1 : Math.exp(-(ds - 16) / 9); }
        edge.push(Math.min(Math.abs(o) - hw - 3, le), foamW);
      }
      if (rows > 0) { const a = (rows - 1) * (COLS + 1), b = rows * (COLS + 1); for (let c = 0; c < COLS; c++) idx.push(a + c, a + c + 1, b + c, a + c + 1, b + c + 1, b + c); }
      rows++;
      if (inLake && lakeField(x, z) < 0.6) break;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 3));
    g.setAttribute('aEdge', new THREE.Float32BufferAttribute(edge, 2));
    g.setIndex(idx); g.computeBoundingSphere();
    const m = new THREE.Mesh(g, material); m.name = 'river'; m.userData.noShadow = true; m.renderOrder = 1;
    group.add(m);
  }
  // ---------- lake ----------
  {
    const pos = [], flow = [], edge = [], idx = [], RINGS = 22, SEG = 72;
    const mouth = RIVER[RIVER.length - 1], md = lineAt(RIVER, mouth[2] - 1);
    for (let r = 0; r <= RINGS; r++) for (let k = 0; k < SEG; k++) {
      const a = k / SEG * Math.PI * 2, t = r / RINGS * 1.5, wob = 1 + 0.13 * Math.sin(a * 3 + 0.7) + 0.07 * Math.sin(a * 5 + 2.1);
      const x = LAKE.x + Math.cos(a) * LAKE.rx * wob * t, z = LAKE.z + Math.sin(a) * LAKE.rz * wob * t;
      pos.push(x, WATER_LEVEL - 0.002, z);
      const dm = Math.hypot(x - mouth[0], z - mouth[1]), k2 = Math.exp(-dm / 60);
      flow.push(md[2] * 1.2 * k2, md[3] * 1.2 * k2, 0);
      edge.push(lakeEdge(x, z), 0);
    }
    for (let r = 0; r < RINGS; r++) for (let k = 0; k < SEG; k++) {
      const a = r * SEG + k, b = r * SEG + (k + 1) % SEG, c = a + SEG, d = b + SEG;
      idx.push(a, b, c, b, d, c);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 3));
    g.setAttribute('aEdge', new THREE.Float32BufferAttribute(edge, 2));
    g.setIndex(idx); g.computeBoundingSphere();
    const m = new THREE.Mesh(g, material); m.name = 'lake'; m.userData.noShadow = true;
    group.add(m);
  }

  // ---------- shore skirt: a gravel ribbon along the analytic waterline (hides the 20 m terrain sawtooth) ----------
  const skirtMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: !!theme.flat, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  {
    const pos = [], col = [], idx = [], wet = new THREE.Color(theme.rock).lerp(new THREE.Color('#2a2620'), 0.45), dry = new THREE.Color(theme.rock).lerp(new THREE.Color(theme.fields ? theme.fields[2] : '#b8a878'), 0.3), tmp = new THREE.Color();
    const OFF = [-6, -3.5, -1.5, 0, 1.5, 3.5, 6, 9];
    const strip = (rows) => {    // rows: [[cx, cz, nx, nz, waterY], ...] (n points outward)
      const base = pos.length / 3, C = OFF.length;
      rows.forEach(([cx, cz, nx, nz, wy], r) => {
        OFF.forEach((o, c) => {
          const x = cx + nx * o, z = cz + nz * o, y = Math.max(wy + 0.07, heightAt(x, z) + 0.12);
          pos.push(x, y, z);
          const n = 0.85 + 0.3 * (Math.sin(x * 1.7 + z * 2.3) * 0.5 + 0.5);
          tmp.copy(wet).lerp(dry, Math.min(1, Math.max(0, (y - wy) / 1.6))).multiplyScalar(n); col.push(tmp.r, tmp.g, tmp.b);
        });
        if (r > 0) for (let c = 0; c < C - 1; c++) { const a = base + (r - 1) * C + c, b = base + r * C + c; idx.push(a, b, a + 1, a + 1, b, b + 1); }
      });
    };
    const L = RIVER[RIVER.length - 1][2], weir = plan?.water?.weir;
    for (const side of [-1, 1]) {
      const rows = [];
      for (let s = 0; s <= L; s += 2.5) {
        const [x, z, dx, dz] = lineAt(RIVER, s);
        if (Math.hypot(x, z) > 1290 || lakeField(x, z) < 1.05) continue;
        const hw = riverHalfAt(s), nx = -dz * side, nz = dx * side;
        rows.push([x + nx * hw, z + nz * hw, nx, nz, WATER_LEVEL + poolAt(s, weir)]);
      }
      strip(rows);
    }
    { // lake: march out from the centre to the smooth shore
      const rows = [], SEG = 360;
      for (let k = 0; k <= SEG; k++) {
        const a = k / SEG * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a);
        let lo = 0.2, hi = 2.2; for (let i = 0; i < 22; i++) { const m = (lo + hi) / 2; if (lakeEdge(LAKE.x + c * LAKE.rx * m, LAKE.z + sn * LAKE.rz * m) < 0) lo = m; else hi = m; }
        const ex = LAKE.x + c * LAKE.rx * lo, ez = LAKE.z + sn * LAKE.rz * lo, nx = c * LAKE.rz, nz = sn * LAKE.rx, l = Math.hypot(nx, nz);
        rows.push([ex, ez, nx / l, nz / l, WATER_LEVEL]);
      }
      strip(rows);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx); g.computeVertexNormals(); g.computeBoundingSphere();
    // the river's two sides wind opposite ways: make every face point up
    { const p = g.attributes.position, ix = g.index.array; for (let i = 0; i < ix.length; i += 3) { const a = ix[i], b = ix[i + 1], c = ix[i + 2]; const ux = p.getX(b) - p.getX(a), uz = p.getZ(b) - p.getZ(a), vx = p.getX(c) - p.getX(a), vz = p.getZ(c) - p.getZ(a); if (uz * vx - ux * vz < 0) { ix[i + 1] = c; ix[i + 2] = b; } } g.computeVertexNormals(); }
    const m = new THREE.Mesh(g, skirtMat); m.name = 'shore-skirt'; m.userData.noShadow = true; m.receiveShadow = true;
    group.add(m);
  }

  const night0 = new THREE.Color();
  function update(dt, mood, time) {
    uniforms.uTime.value = time;
    if (!mood) return;
    const nt = mood.night || 0;
    uniforms.uNight.value = nt;
    uniforms.uTop.value.copy(mood.mid).lerp(mood.top, 0.4);
    uniforms.uHor.value.copy(mood.hor);
    uniforms.uFogC.value.copy(mood.fog);
    uniforms.uSun.value.copy(mood.sun).multiplyScalar(mood.sunDisc ?? 1);
    uniforms.uSunDir.value.copy(mood.sunDir);
    night0.copy(mood.fog).multiplyScalar(0.12);
    uniforms.uDeep.value.copy(deepBase).lerp(night0, nt * 0.7);
    uniforms.uShallow.value.copy(shallowBase).lerp(night0, nt * 0.6);
    uniforms.uFlash.value = game.world?.sky?.flashLevel || 0;
    uniforms.uFoam.value.copy(foamBase).lerp(night0, nt * 0.8);
  }
  function dispose() { group.traverse(o => o.geometry?.dispose()); material.dispose(); skirtMat.dispose(); group.removeFromParent(); }
  return { group, update, dispose, material, uniforms };
}
