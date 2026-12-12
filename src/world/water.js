// River ("the Cut") and Lake Marrow water surfaces: one shader for both, flat at WATER_LEVEL.
// The look is made for the analog feed: a sky-tinted sheen that breaks up into moving ripples, flow
// streaks that run downstream along the river, dark reflections of the trench banks, foam at the
// weir, the bridge piers and along the shore, a sun glint by day, and it goes dark and still at night.
import * as THREE from 'three';
import { RIVER, LAKE, WATER_LEVEL, riverHalfAt, lakeField, heightAt } from './terrain.js';
import { lineAt, lakeEdge } from './plan.js';
import { createPower } from './power.js';
import { MAP } from './layout.js';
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
uniform float uTime, uNight, uGlint, uFlash, uRain, uFlashK;
uniform vec3 uTop, uHor, uFogC, uDeep, uShallow, uSun, uSunDir, uFoam, uBank, uMoonDir;
uniform vec4 uPiers;
uniform vec2 uWind;
uniform vec4 uWeir;            // xy: crest centre, zw: flow direction at the crest
uniform vec4 uLamp[4];         // xyz: lamp position, w: intensity (0 = off)
uniform vec3 uLampCol;
varying vec3 vW; varying vec3 vFlow; varying vec2 vEdge;
#include <fog_pars_fragment>
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }
float ripple(vec2 p) { return vn(p) * 0.55 + vn(p * 2.3 + 7.1) * 0.3 + vn(p * 5.1 + 3.7) * 0.15; }
float layer(vec2 p, vec2 drift) { return ripple(p * 0.16 - drift); }
// gradient of a ripple field by finite differences
vec2 grad(vec2 p, float e) { float c = ripple(p); return vec2(ripple(p + vec2(e, 0.0)) - c, ripple(p + vec2(0.0, e)) - c) / e; }
// rain: expanding rings in a jittered grid; returns the ring's outward slope
vec2 rainRings(vec2 p, float t) {
  vec2 acc = vec2(0.0);
  for (int k = 0; k < 2; k++) {
    vec2 q = p * (k == 0 ? 0.9 : 1.35) + float(k) * 3.7;
    vec2 id = floor(q), f = fract(q) - 0.5;
    float h = h21(id), life = fract(t * (0.7 + h * 0.5) + h * 9.1);
    vec2 o = (vec2(h21(id + 1.3), h21(id + 2.7)) - 0.5) * 0.5;
    vec2 d = f - o; float r = length(d), R = life * 0.45;
    float ring = (1.0 - smoothstep(0.0, 0.045, abs(r - R))) * (1.0 - life) * step(h21(id + 5.0), uRain * 0.9 + 0.05);
    acc += (r > 1e-3 ? d / r : vec2(0.0)) * ring;
  }
  return acc;
}
void main() {
  vec2 p = vW.xz, fl = vFlow.xy; float sp = length(fl);
  vec2 fd = sp > 0.01 ? fl / sp : vec2(0.0, 1.0);
  float dist = length(cameraPosition - vW);
  float fine = 1.0 - smoothstep(35.0, 140.0, dist);          // small ripples fade before they alias
  // flow-map: two phases of advected noise cross-faded so it never stretches forever
  float ph = uTime * 0.12, f0 = fract(ph), f1 = fract(ph + 0.5), wgt = abs(f0 - 0.5) * 2.0;
  vec2 adv0 = fd * f0 * sp * 1.4, adv1 = fd * f1 * sp * 1.4;
  float e = 0.6;
  float a0 = layer(p, adv0), a1 = layer(p + 13.7, adv1);
  float bx0 = layer(p + vec2(e, 0.0), adv0), bx1 = layer(p + vec2(e, 0.0) + 13.7, adv1);
  float bz0 = layer(p + vec2(0.0, e), adv0), bz1 = layer(p + vec2(0.0, e) + 13.7, adv1);
  float hgt = mix(a0, a1, wgt), dx = mix(bx0, bx1, wgt) - hgt, dz = mix(bz0, bz1, wgt) - hgt;
  // wind ripples at two scales, running downwind (metre-scale wavelets give the height cue a pilot needs at 1-5 m)
  float ws = length(uWind); vec2 wd = ws > 0.01 ? uWind / ws : vec2(1.0, 0.0);
  vec2 g1 = grad(p * 0.45 - wd * uTime * (0.25 + ws * 0.05), 0.25) * 0.45;
  vec2 g2 = grad(p * 1.6 - wd * uTime * (0.9 + ws * 0.12) + 5.3, 0.25) * 1.6 * fine;
  float chop = 0.08 + 0.05 * min(ws, 12.0);
  float shore = -vEdge.x;                                   // metres out from the shore
  // the glassy lip above the weir: the surface goes smooth just before it pours over
  float wa = dot(p - uWeir.xy, uWeir.zw), wc = abs(dot(p - uWeir.xy, vec2(-uWeir.w, uWeir.z)));
  float glass = (1.0 - smoothstep(-14.0, -2.0, wa) * 0.0) * smoothstep(-16.0, -5.0, wa) * (1.0 - smoothstep(-1.0, 0.5, wa)) * step(wc, 40.0);
  float amp = (0.55 + 0.45 * sp) * (1.0 - glass * 0.9);
  vec2 slope = vec2(dx, dz) * amp + (g1 * 0.6 + g2 * 0.4) * chop * (1.0 - glass * 0.9);
  if (uRain > 0.01) slope += rainRings(p, uTime) * 0.9 * uRain * fine;
  // open sea (flow.z < 0): long swell rolling in from the south-west, brighter crests, breaking lines near the shore
  float swellCrest = 0.0;
  if (vFlow.z < -0.8) {
    vec2 sd = normalize(vec2(-0.45, -0.89));
    float ph = dot(p, sd) * 0.055 + uTime * 0.75 + vn(p * 0.0035) * 7.0 + vn(p * 0.0011 + 4.0) * 16.0;
    // a second, shorter swell from another angle and patchy amplitude, so far out it never reads as stripes
    vec2 sd2 = normalize(vec2(-0.85, -0.53));
    float ph2 = dot(p, sd2) * 0.083 + uTime * 0.95 + vn(p * 0.005 + 9.0) * 6.0;
    float patchy = 0.35 + 0.65 * smoothstep(0.25, 0.75, vn(p * 0.0022 + 2.0));
    float damp = (0.35 + 0.65 * smoothstep(0.0, 80.0, shore)) * patchy;
    slope += (sd * cos(ph) * 0.07 + sd2 * cos(ph2) * 0.04) * damp;
    swellCrest = smoothstep(0.94, 1.0, sin(ph)) * (0.06 + 0.5 * (1.0 - smoothstep(10.0, 90.0, shore))) * patchy;
  }
  vec3 n = normalize(vec3(-slope.x, 1.0, -slope.y));
  vec3 V = normalize(cameraPosition - vW);
  float ndv = max(dot(n, V), 0.0);
  float fres = 0.04 + 0.96 * pow(1.0 - ndv, 5.0);
  vec3 R = reflect(-V, n); R.y = abs(R.y);
  vec3 sky = mix(mix(uFogC, uHor, 0.5), uTop, smoothstep(0.0, 0.55, R.y));
  // banks and treelines mirror as dark bands: the reflected ray, heading for the nearest shore, meets a bank
  // ~12 m tall; how far out that band reaches depends on how low the ray runs (works for river and lake)
  vec2 J0 = dFdx(p), J1 = dFdy(p); float s0 = dFdx(shore), s1 = dFdy(shore);
  float det = J0.x * J1.y - J0.y * J1.x;
  vec2 gw = abs(det) > 1e-6 ? vec2(J1.y * s0 - J0.y * s1, -J1.x * s0 + J0.x * s1) / det : vec2(0.0);
  float gl = length(gw); vec2 toShore = gl > 1e-4 ? -gw / gl : -fd;
  vec2 Rh = normalize(R.xz + 1e-5);
  float heads = smoothstep(-0.3, 0.6, dot(toShore, Rh));
  float reach = 12.0 * sqrt(max(1.0 - R.y * R.y, 0.0)) / max(R.y, 0.03);
  float bank = (1.0 - smoothstep(reach * 0.35, reach, shore)) * heads;
  bank *= 0.75 + 0.25 * vn(vec2(dot(p, vec2(-toShore.y, toShore.x)) * 0.12, 0.0));   // ragged treeline
  sky = mix(sky, uBank, clamp(bank, 0.0, 0.92));
  vec3 body = mix(uShallow, uDeep, smoothstep(0.0, 14.0, shore));
  float nk = 1.0 - 0.8 * uNight;                             // at night the water stays darker than the sky
  vec3 col = mix(body, sky * nk, clamp((fres * 0.55 + 0.06 + glass * 0.25) * nk, 0.0, 1.0));
  // sun (by day) or moon (at night) glitter: a broad streak plus sparkles on the fine ripples
  vec3 L = normalize(mix(uSunDir, uMoonDir, uNight));
  float rl = max(dot(R, L), 0.0);
  float glit = (pow(rl, 260.0) * 2.0 * (0.4 + 1.2 * fine) + pow(rl, 18.0) * 0.14) * mix(1.0, 0.22, uNight) * nk * (1.0 - uRain * uNight * 0.9);
  vec3 lc = mix(uSun * (1.0 - uNight * 0.85), vec3(0.55, 0.62, 0.8) * 0.7, uNight);
  col += lc * glit * uGlint * (1.0 - bank * 0.8);
  // at night the surface keeps a faint sky sheen so the pilot can see where it is
  col += vec3(0.018, 0.024, 0.034) * uNight * (0.3 + fres * 1.6) * (1.0 - bank * 0.7);
  // lamps: orange glints and streaks from the nearest lights on the bank
  for (int k = 0; k < 4; k++) {
    vec4 lp = uLamp[k]; if (lp.w <= 0.0) continue;
    vec3 Ld = lp.xyz - vW; float d2 = dot(Ld, Ld); Ld *= inversesqrt(d2);
    float sl = pow(max(dot(R, Ld), 0.0), 60.0);
    col += uLampCol * lp.w * sl * 900.0 / (d2 + 400.0);
  }
  // foam: a shoreline lip, flow streaks, the weir and the bridge piers
  float streak = smoothstep(0.66, 0.86, layer(p * 2.6 + 4.0, mix(adv0, adv1, wgt) * 2.0));
  float foam = (1.0 - smoothstep(0.0, 1.6, shore)) * smoothstep(0.45, 0.8, vn(p * 0.6 + uTime * 0.2)) * 0.45;
  foam += (1.0 - smoothstep(0.0, 0.45, abs(shore - 0.35))) * (0.35 + 0.4 * vn(p * 2.0 + uTime * 0.3));
  foam += streak * sp * 0.08 * vFlow.z * smoothstep(3.0, 10.0, shore);
  foam += vEdge.y * smoothstep(0.3, 0.75, vn(p * 0.7 - fd * uTime * 2.2));
  foam += swellCrest * smoothstep(0.4, 0.75, vn(p * 0.3 + uTime * 0.1)) * 0.6;
  for (int k = 0; k < 2; k++) {
    vec2 pd = p - (k == 0 ? uPiers.xy : uPiers.zw);
    float al = dot(pd, fd), ac = abs(dot(pd, vec2(-fd.y, fd.x)));
    float wake = (1.0 - smoothstep(2.0, 4.5 + max(al, 0.0) * 0.12, ac)) * (1.0 - smoothstep(-4.0, 40.0, al)) * step(-5.0, al);
    foam += wake * smoothstep(0.35, 0.8, vn(p * 0.8 - fd * uTime * 1.6)) * 0.9;
  }
  col = mix(col, uFoam, clamp(clamp(foam, 0.0, 1.0) * 0.42 + vEdge.y * 0.3 * smoothstep(0.2, 0.6, vn(p * 1.7 - fd * uTime * 3.0)), 0.0, 0.85));
  col += vec3(0.62, 0.68, 0.85) * uFlash * 0.25 * uFlashK;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

/** @returns { group, update(dt, mood, time), dispose(), material } */
export function createWater(game, theme, plan) {
  const group = new THREE.Group(); group.name = 'water';
  const deep = theme.neon ? '#140c2e' : theme.toon ? '#2f7fd0' : theme.flat ? '#245a78' : '#0d1714';
  const shallow = theme.neon ? '#2a1c50' : theme.toon ? '#56b4ee' : theme.flat ? '#3f7f92' : '#26301f';
  const bank = theme.neon ? '#0a0618' : theme.toon ? '#2c6a3a' : theme.flat ? '#24402c' : '#1a2016';
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
    uTime: { value: 0 }, uNight: { value: 0 }, uGlint: { value: theme.toon ? 0.4 : 1 }, uFlash: { value: 0 },
    uTop: { value: new THREE.Color('#8a9098') }, uHor: { value: new THREE.Color('#b0b2ae') }, uFogC: { value: new THREE.Color('#aaa') },
    uDeep: { value: new THREE.Color(deep) }, uShallow: { value: new THREE.Color(shallow) }, uSun: { value: new THREE.Color('#fff') }, uSunDir: { value: new THREE.Vector3(0.3, 0.7, -0.4) },
    uFoam: { value: new THREE.Color(theme.neon ? '#6a5a9a' : '#c9cbc4') }, uPiers: { value: new THREE.Vector4(1e5, 1e5, 1e5, 1e5) },
    uBank: { value: new THREE.Color(bank) }, uMoonDir: { value: new THREE.Vector3(-0.35, 0.42, -0.84).normalize() },
    uRain: { value: 0 }, uWind: { value: new THREE.Vector2(1, 0.3) }, uFlashK: { value: 1 },
    uWeir: { value: new THREE.Vector4(1e5, 1e5, 0, 1) }, uLampCol: { value: new THREE.Color(theme.neon ? '#ff4fd8' : '#ffb35a') },
    uLamp: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
  }]);
  const bankBase = uniforms.uBank.value.clone();
  { const w = plan?.water?.weir; if (w) uniforms.uWeir.value.set(w.x, w.z, w.dx, w.dz); }
  if (plan?.bridge) { const pr = plan.bridge.piers; uniforms.uPiers.value.set(pr[0][0], pr[0][1], pr[1][0], pr[1][1]); }
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: vert, fragmentShader: frag, fog: true });
  material.extensions = { derivatives: true };
  const foamBase = uniforms.uFoam.value.clone(), deepBase = uniforms.uDeep.value.clone(), shallowBase = uniforms.uShallow.value.clone();

  const seaIn = MAP.water?.sea ? MAP.features?.inlandAt : null;
  // ---------- river ribbon ----------
  {
    const pos = [], flow = [], edge = [], idx = [], COLS = 18, L = RIVER[RIVER.length - 1][2], weir = plan?.water?.weir;
    let rows = 0;
    for (let s = 0; s <= L + 0.01; s += 5) {
      const [x, z, dx, dz] = lineAt(RIVER, s);
      if (Math.hypot(x, z) > 1290) continue;
      if (seaIn && seaIn(x, z) < -6) break;              // the creek has reached the open sea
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
  if (MAP.water?.lake !== false) {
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

  // ---------- open sea (coast map): one big plane, finest near the coast, out to the horizon ----------
  if (MAP.water?.sea) {
    const F = MAP.features;
    const E = MAP.water.sea.extent || 9000, N = 150, pos = [], flow = [], edge = [], idx = [], ys = WATER_LEVEL - 0.02;
    const at = u => E * u * (0.12 + 0.88 * u * u);
    const land = new Uint8Array((N + 1) * (N + 1));
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
      const x = at(i / N * 2 - 1), z = at(j / N * 2 - 1), e = seaIn ? Math.max(-600, seaIn(x, z)) : -600;
      // surf: a foam band along the shore and round the breakwater (aEdge.y), fading out over ~25 m
      const md = F?.moleDist ? Math.min(F.moleDist(x, z) - F.MOLE_HALF - 3, Math.hypot(x - F.MOLE[3][0], z - F.MOLE[3][1]) - F.MOLE_HEAD - 3) : 1e9;
      const dShore = Math.min(-e, Math.max(0, md)), inBasin = F?.basinSd && F.basinSd(x, z) < 0;
      pos.push(x, ys, z); flow.push(0, 0, inBasin ? -0.6 : -1); edge.push(e, inBasin ? 0 : 0.5 * Math.exp(-Math.max(0, dShore) / 8));
      land[j * (N + 1) + i] = Math.abs(x) < 2150 && Math.abs(z) < 2150 && heightAt(x, z) > WATER_LEVEL + 3 ? 1 : 0;
    }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const a = j * (N + 1) + i, b = a + 1, c = a + N + 1, d = c + 1;
      if (land[a] && land[b] && land[c] && land[d]) continue;           // hidden under dry land
      idx.push(a, c, b, b, c, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 3));
    g.setAttribute('aEdge', new THREE.Float32BufferAttribute(edge, 2));
    g.setIndex(idx); g.computeBoundingSphere();
    const m = new THREE.Mesh(g, material); m.name = 'sea'; m.userData.noShadow = true;
    group.add(m);
  }

  // ---------- weir: white water pouring down the face, churning foam below, read crest from the landmark ----------
  const weirU = { uTime: uniforms.uTime, uCrest: { value: WATER_LEVEL + 1.6 }, uNight: uniforms.uNight, uFoam: uniforms.uFoam, uFogC: uniforms.uFogC,
    fogColor: uniforms.fogColor, fogNear: uniforms.fogNear, fogFar: uniforms.fogFar, fogDensity: uniforms.fogDensity };
  let weirMesh = null;
  {
    const w = plan?.water?.weir;
    if (w) {
      const pos = [], uv = [], idx = [], COLS = 24, hw = riverHalfAt(w.s) + 3;
      // rows: t 0 = crest lip, 1 = foot of the face, 1..3 = churn field downstream (t 3 = 26 m below)
      const rowsT = [0, 0.35, 0.7, 1, 1.25, 1.6, 2.0, 2.5, 3];
      const along = t => (t <= 1 ? -0.6 + t * 3.2 : 2.6 + (t - 1) * 11.5);
      rowsT.forEach((t, r) => {
        const [x, z, dx, dz] = lineAt(RIVER, w.s + along(t));
        for (let c = 0; c <= COLS; c++) {
          const o = (c / COLS * 2 - 1) * hw;
          pos.push(x - dz * o, WATER_LEVEL, z + dx * o);
          uv.push(o, t);
        }
        if (r > 0) { const a = (r - 1) * (COLS + 1), b = r * (COLS + 1); for (let c = 0; c < COLS; c++) idx.push(a + c, a + c + 1, b + c, a + c + 1, b + c + 1, b + c); }
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aUv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx); g.computeBoundingSphere();
      const wm = new THREE.ShaderMaterial({
        uniforms: weirU, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: true,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
        vertexShader: `attribute vec2 aUv; uniform float uCrest; varying vec2 vUv; varying float vHalf;
          #include <fog_pars_vertex>
          void main(){ vUv = aUv; vec3 p = position;
            // the face drops from the crest in a curve (rolls over, then falls), the churn field sits on the water
            float t = clamp(aUv.y, 0.0, 1.0); p.y = aUv.y <= 1.0 ? mix(uCrest + 0.05, ${(WATER_LEVEL + 0.06).toFixed(2)}, t * t * (1.6 - 0.6 * t)) : ${(WATER_LEVEL + 0.06).toFixed(2)};
            vHalf = ${hw.toFixed(2)};
            vec4 mvPosition = viewMatrix * modelMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mvPosition;
            #include <fog_vertex>
          }`,
        fragmentShader: `uniform float uTime, uNight; uniform vec3 uFoam; varying vec2 vUv; varying float vHalf;
          #include <fog_pars_fragment>
          float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }
          void main(){
            float x = vUv.x, t = vUv.y, edge = 1.0 - smoothstep(vHalf - 4.0, vHalf, abs(x));
            vec3 white = mix(vec3(0.92, 0.94, 0.93), uFoam, 0.35) * (1.0 - uNight * 0.72);
            float a;
            if (t <= 1.0) {
              // pouring face: streaks racing down, a glassy dark lip at the very top
              float st = vn(vec2(x * 1.6, t * 3.0 - uTime * 4.5)) * 0.6 + vn(vec2(x * 4.1, t * 6.0 - uTime * 7.0)) * 0.4;
              a = smoothstep(0.08, 0.3, t) * (0.55 + 0.45 * smoothstep(0.35, 0.75, st));
              white *= 0.85 + 0.3 * st;
            } else {
              // churn: boils that drift downstream and break up
              float u = t - 1.0;
              float b = vn(vec2(x * 0.45, u * 2.2 - uTime * 0.55)) * 0.6 + vn(vec2(x * 1.3 + 3.1, u * 6.0 - uTime * 1.2)) * 0.4;
              a = smoothstep(0.42 + u * 0.12, 0.72 + u * 0.08, b) * (1.0 - smoothstep(0.6, 2.0, u)) * 0.75 + (1.0 - smoothstep(0.0, 0.45, u)) * 0.5;
            }
            gl_FragColor = vec4(white, clamp(a * edge, 0.0, 0.95));
            #include <fog_fragment>
          }`,
      });
      weirMesh = new THREE.Mesh(g, wm); weirMesh.name = 'weir-foam'; weirMesh.renderOrder = 2; weirMesh.userData.noShadow = true;
      group.add(weirMesh);
    }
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
    if (MAP.water?.lake !== false) { // lake: march out from the centre to the smooth shore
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
  const lampList = (plan?.lamps || []).filter(l => !theme.toon), _lp = [0, 0, 0, 0], _ld = [1e9, 1e9, 1e9, 1e9];
  let lampT = 0;
  const power = createPower(game);
  function update(dt, mood, time) {
    uniforms.uTime.value = time;
    if (!mood) return;
    const W = game.world;
    power.update(dt);
    { const lm = W?.landmarks?.weir; if (lm) { const c = lm.crestY ?? lm.crest ?? lm.top ?? (lm.pos ? lm.pos.y + 1.6 : null); if (Number.isFinite(c)) weirU.uCrest.value = c; } }
    uniforms.uRain.value = W?.weather?.rain || 0;
    { const w = W?.wind, wv = mood.windVec; if (w && w.lengthSq() > 0.01) uniforms.uWind.value.set(w.x, w.z); else if (wv) uniforms.uWind.value.set(wv.x, wv.z); }
    uniforms.uFlashK.value = game.tuning?.post?.flashScale ?? 1;
    uniforms.uBank.value.copy(bankBase).multiplyScalar(1 - (mood.night || 0) * 0.8);
    // the four lamps nearest the camera light the water at night (re-picked twice a second)
    lampT -= dt;
    if (lampT <= 0 && lampList.length) {
      lampT = 0.5;
      const cam = game.camera?.position, on = (mood.night || 0) > 0.3;
      for (let k = 0; k < 4; k++) { _ld[k] = 1e9; _lp[k] = -1; }
      if (cam && on) for (let i = 0; i < lampList.length; i++) {
        const l = lampList[i], d = (l.x - cam.x) ** 2 + (l.z - cam.z) ** 2;
        if (d > 260 * 260) continue;
        for (let k = 0; k < 4; k++) if (d < _ld[k]) { for (let j = 3; j > k; j--) { _ld[j] = _ld[j - 1]; _lp[j] = _lp[j - 1]; } _ld[k] = d; _lp[k] = i; break; }
      }
      for (let k = 0; k < 4; k++) {
        const l = _lp[k] >= 0 ? lampList[_lp[k]] : null, u = uniforms.uLamp.value[k];
        if (l) u.set(l.x, l.y + l.h, l.z, (l.flood ? 2.2 * power.state.level : power.state.valley) * (mood.night || 0)); else u.w = 0;
      }
    }
    const nt = mood.night || 0;
    uniforms.uNight.value = nt;
    uniforms.uTop.value.copy(mood.mid).lerp(mood.top, 0.4);
    uniforms.uHor.value.copy(mood.hor);
    uniforms.uFogC.value.copy(mood.fog);
    uniforms.uSun.value.copy(mood.sun).multiplyScalar(mood.sunDisc ?? 1);
    uniforms.uSunDir.value.copy(mood.sunDir);
    night0.copy(mood.fog).multiplyScalar(0.12);
    uniforms.uDeep.value.copy(deepBase).lerp(night0, nt * 0.7).multiplyScalar(1 - nt * 0.5);
    uniforms.uShallow.value.copy(shallowBase).lerp(night0, nt * 0.6).multiplyScalar(1 - nt * 0.5);
    uniforms.uFlash.value = game.world?.sky?.flashLevel || 0;
    uniforms.uFoam.value.copy(foamBase).lerp(night0, nt * 0.8).multiplyScalar(1 - nt * 0.5);
  }
  function dispose() { power.dispose(); group.traverse(o => o.geometry?.dispose()); material.dispose(); weirMesh?.material.dispose(); skirtMat.dispose(); group.removeFromParent(); }
  return { group, update, dispose, material, uniforms };
}
