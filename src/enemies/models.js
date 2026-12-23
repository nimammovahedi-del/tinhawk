// Enemy and bomb meshes. Nose points toward +Z, +Y up, port (left) side is +X.
//
// Every type is built once (cached) into three shared geometries:
//   body   lit hull, one material; vertex colour r = panel mask (2 = painted band in the type's own colour), g = shade, b = bare metal
//   lights unlit nav lights / sensor eyes / engine glow; per-vertex kind + phase drive blinking in the shader
//   rotors blur discs that spin in the shader (no per-frame CPU work)
// so an enemy costs a Group with three meshes (three draw calls) whatever its detail, and swarms stay cheap.
// mesh.userData.lights lists the light points (local space) so fx can draw glow halos that read at night
// and at distance; mesh.userData.smoke lists points where damage smoke should come out.
// No browser globals at module level: this file is imported by Node tests through the enemy manager.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ENEMY_TYPES } from './types.js';
import { DESIGNS, tintGeometry } from './designs.js';

// ---------------------------------------------------------------- shared uniforms and materials
const U = {
  uTime: { value: 0 },
  uBody: { value: new THREE.Color('#2b2f3a') },
  uPanel: { value: new THREE.Color('#4a5060') },
  uGlow: { value: new THREE.Color('#ff4433') },
  uRotor: { value: new THREE.Color('#2b2f3a') },
  uRotorOp: { value: 0.4 },
  uTintK: { value: 0.62 },     // how far each type's own hull colour overrides the theme's enemy colour
  uDay: { value: 1 },          // 1 - night (the manager writes it from the sky mood): flat hull lift by day
};
/** 0 = day, 1 = night. The manager calls this each frame from game.world.sky.mood.night. */
export function setEnemyNight(n) { U.uDay.value = 1 - Math.min(1, Math.max(0, n || 0)); }

function bodyMaterial(key) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.0 });
  m.onBeforeCompile = sh => {
    sh.uniforms.uBody = U.uBody; sh.uniforms.uPanel = U.uPanel; sh.uniforms.uTintK = U.uTintK; sh.uniforms.uDay = U.uDay;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aTint, aSurf; varying vec3 vTint, vSurf, vObjP, vObjN;')
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvObjN = objectNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTint = aTint; vSurf = aSurf; vObjP = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec3 uBody, uPanel; uniform float uTintK, uDay; varying vec3 vTint, vSurf, vObjP, vObjN;
        float eh1(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
        float evn(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(eh1(i), eh1(i + vec3(1,0,0)), f.x), mix(eh1(i + vec3(0,1,0)), eh1(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(eh1(i + vec3(0,0,1)), eh1(i + vec3(1,0,1)), f.x), mix(eh1(i + vec3(0,1,1)), eh1(i + vec3(1,1,1)), f.x), f.y), f.z); }
        // one family of panel seams across axis c: some stop short (staggered plates), all antialiased
        float seam(float c, float o1, float o2, float w) {
          float k = floor(c + 0.5), d = abs(c - k), aa = max(fwidth(c), 0.004);
          float on = step(0.42, eh1(vec3(k, floor(o1 * 0.55 + k * 0.37), floor(o2 * 0.55))));
          return on * (1.0 - smoothstep(w, w + aa, d)) * min(1.0, w * 2.0 / aa);
        }`)
      .replace('#include <color_fragment>', `
        // per-type hull colour over the theme colour; hatches a lighter shade of it; bare metal stays grey; paint keeps its own
        float isPaint = step(1.5, vColor.r);
        vec3 hull = mix(uBody * 1.25, vTint, uTintK);
        vec3 pan = mix(uPanel * 1.45, vTint * 1.45 + 0.03, uTintK * 0.85);
        vec3 base = mix(mix(hull, pan, min(vColor.r, 1.0)), vec3(0.23, 0.23, 0.225), vColor.b);
        base = mix(base, vTint, isPaint) * vColor.g;
        float fd = 1.0 - smoothstep(22.0, 60.0, length(vViewPosition));
        if (fd > 0.0) {
          vec3 an = abs(normalize(vObjN)), pp = vObjP * 1.55 * vSurf.x;
          float ln = max(max(seam(pp.x, pp.y, pp.z, 0.012) * (1.0 - an.x), seam(pp.y * 0.7 + 0.31, pp.x, pp.z, 0.01) * (1.0 - an.y)), seam(pp.z, pp.x, pp.y, 0.012) * (1.0 - an.z));
          base *= 1.0 - 0.5 * ln * fd * step(0.01, vSurf.x);
          // weathering: broad stains, grime streaked back along the airflow, and worn paint
          float st = evn(vec3(vObjP.xy * 2.6, vObjP.z * 0.7) + 7.0), fine = evn(vObjP * 11.0);
          base *= mix(1.0, 0.8 + 0.34 * st + 0.1 * (fine - 0.5), fd);
          base = mix(base, base * 1.5 + 0.02, isPaint * smoothstep(0.62, 0.8, fine) * fd * 0.4);
        }
        base *= 0.84 + 0.16 * smoothstep(-0.9, 0.4, normalize(vObjN).y);   // the belly sits in its own shade
        diffuseColor.rgb = base;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vSurf.y;')
      // sky rim so dark hulls keep a readable outline against terrain, plus a small flat lift by day
      // (art-director review: near-black hulls vanished against ground at 150 m by day); glass and metal catch more of it
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        { float fr = pow(1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0), 2.0);
          vec3 rf = reflect(-normalize(vViewPosition), normal);
          float sky = smoothstep(-0.1, 0.7, (vec4(rf, 0.0) * viewMatrix).y);
          totalEmissiveRadiance += vec3(0.2, 0.21, 0.23) * fr * (1.0 + 0.6 * vSurf.z) + vec3(0.025) * uDay
            + vec3(0.2, 0.22, 0.25) * sky * vSurf.z * (0.25 + 0.75 * fr) * (0.25 + 0.75 * uDay); }`);
  };
  m.customProgramCacheKey = () => key;
  return m;
}

const lightMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
lightMat.onBeforeCompile = sh => {
  sh.uniforms.uTime = U.uTime; sh.uniforms.uGlow = U.uGlow;
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec2 aLight; varying vec2 vLight;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLight = aLight;');
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform float uTime; uniform vec3 uGlow; varying vec2 vLight;')
    .replace('#include <color_fragment>', `
      vec3 lc = vColor.rgb; float lk = vLight.x;
      if (lk < 0.5) lc = uGlow * (0.85 + 0.15 * sin(uTime * 6.0 + vLight.y * 6.283));
      else if (lk < 1.5) {}
      else if (lk < 2.5) { float ph = fract(uTime * 0.85 + vLight.y); lc *= 0.06 + step(ph, 0.06) * 1.6 + step(abs(ph - 0.16), 0.03) * 1.2; }
      else if (lk < 3.5) { lc *= 0.85 + 0.25 * sin(uTime * 41.0 + vLight.y * 20.0) * sin(uTime * 23.0 + vLight.y); }
      else lc *= 0.3 + 0.7 * (0.5 + 0.5 * sin(uTime * 3.2 + vLight.y * 6.283));
      diffuseColor.rgb = lc;`);
};
lightMat.customProgramCacheKey = () => 'enemyLights';

const rotorMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
rotorMat.onBeforeCompile = sh => {
  sh.uniforms.uTime = U.uTime; sh.uniforms.uRotor = U.uRotor; sh.uniforms.uRotorOp = U.uRotorOp;
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec3 aRuv; varying vec3 vRuv;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRuv = aRuv;');
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform float uTime, uRotorOp; uniform vec3 uRotor; varying vec3 vRuv;')
    .replace('#include <color_fragment>', `
      // a two-blade prop as a camera shutter catches it: each blade a crisp edge with its smear trailing behind,
      // over the thin blurred disc and a brighter tip ring
      vec2 rd = vRuv.xy - 0.5; float rr = length(rd) * 2.0, dir = sign(vRuv.z);
      float ra = (atan(rd.y, rd.x) + uTime * vRuv.z) * dir;
      float lag = fract(ra / 3.14159265);
      float chord = mix(0.1, 0.045, rr) / max(rr, 0.15);
      float blade = smoothstep(0.0, 0.02, lag) * (1.0 - smoothstep(chord, chord + 0.03, lag));
      float smear = exp(-lag * 5.0) * 0.55;
      float hub = smoothstep(0.1, 0.18, rr), rim = 1.0 - smoothstep(0.96, 1.0, rr);
      float disc = 0.24 + 0.4 * smoothstep(0.88, 0.97, rr);
      float a = (disc + max(blade * 2.0, smear)) * hub * rim;
      diffuseColor.rgb = uRotor * (0.75 + 0.5 * blade) + vec3(0.05) * smoothstep(0.88, 0.97, rr);
      diffuseColor.a = clamp(a * uRotorOp * 1.15, 0.0, 1.0);`);
};
rotorMat.customProgramCacheKey = () => 'enemyRotor';

const bodyMat = bodyMaterial('enemyBody');
const wreckMat = new THREE.MeshStandardMaterial({ color: '#1b1816', roughness: 1, metalness: 0, flatShading: true, emissive: '#2a0d02', emissiveIntensity: 0.6 });

/** Shared materials (do not dispose). body / glow / rotor kept as names for older callers. */
export const ENEMY_MATERIALS = { body: bodyMat, glow: lightMat, rotor: rotorMat, panel: bodyMat, lights: lightMat, wreck: wreckMat };

/** Re-colour all enemies for an art theme: { enemy, enemyPanel, enemyLight, enemyRotor, enemyRotorOpacity }. */
export function setEnemyTheme(t = {}) {
  U.uBody.value.set(t.enemy || '#2b2f3a');
  U.uPanel.value.set(t.enemyPanel || t.enemy || '#4a5060');
  U.uGlow.value.set(t.enemyLight || '#ff4433');
  U.uRotor.value.set(t.enemyRotor || t.enemy || '#2b2f3a');
  U.uRotorOp.value = t.enemyRotorOpacity ?? 0.4;
  U.uTintK.value = t.enemyTint ?? 0.62;
  const dark = new THREE.Color(t.enemy || '#2b2f3a');
  wreckMat.color.copy(dark).multiplyScalar(0.6);
}

/** Shader clock for rotors and blinking lights. fx calls this once per frame. */
export function setEnemyTime(t) { U.uTime.value = t; }
export function enemyTime() { return U.uTime.value; }
/** Theme glow colour (for halos of kind-0 lights). */
export function enemyGlowColor() { return U.uGlow.value; }

/**
 * Brightness of a light of `kind` at time t with `phase`, mirroring the shader, so halos blink in step.
 * kinds: 0 theme glow, 1 steady nav, 2 strobe, 3 engine flicker, 4 slow pulse.
 */
export function lightLevel(kind, phase, t) {
  if (kind === 0) return 0.85 + 0.15 * Math.sin(t * 6 + phase * 6.283);
  if (kind === 1) return 1;
  if (kind === 2) { const ph = (t * 0.85 + phase) % 1; return 0.06 + (ph < 0.06 ? 1.6 : 0) + (Math.abs(ph - 0.16) < 0.03 ? 1.2 : 0); }
  if (kind === 3) return 0.85 + 0.25 * Math.sin(t * 41 + phase * 20) * Math.sin(t * 23 + phase);
  return 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(t * 3.2 + phase * 6.283));
}

// ---------------------------------------------------------------- the models (shapes: designs.js)
const ALIASES = { pod: 'carrierPod', carrier_pod: 'carrierPod', boss: 'carrier', mothership: 'carrier', swarm: 'swarmlet', raider: 'heavy', lure: 'decoy', pair: 'tether' };
const cache = new Map();
// per-type hull colours (generic, fictional): mixed over the theme colour by uTintK
const TINT = { scout: '#353b46', kamikaze: '#4b3a2e', bomber: '#454a2c', splitter: '#3a3446', swarmlet: '#2a2b2e', carrier: '#30363c', carrierPod: '#30363c',
  jammer: '#5c6268', hunter: '#141417', courier: '#8a7a56', heavy: '#3b4247', bomb: '#454a2c',
  decoy: '#4d5230', tether: '#2c3a44', runner: '#3a3f2c',
  delta: '#5d6468', screamer: '#1d1f24', lance: '#4a4f42', spotter: '#6d7276', longbow: '#565e66', arrow: '#4c5258' };
function tint(m, key) {
  const c = TINT[key] || '#333333';
  tintGeometry(m.body, c);
  for (const x of m.extra) tintGeometry(x.geo, c);
  return m;
}

function getModel(typeId) {
  const key = DESIGNS[typeId] ? typeId : (ALIASES[typeId] || 'scout');
  if (!cache.has(key)) cache.set(key, tint(DESIGNS[key](), key));
  return cache.get(key);
}

// ---------------------------------------------------------------- running-light beacons (range readability)
// Each type carries a distinct running light: a saturated colour core, a black outline ring and a soft
// outer glow (so it reads against a grey overcast sky as well as at night), pulsing per type.
// Everything here runs from the render path (the body mesh's onBeforeRender, with the real camera
// and canvas size), so it works while the simulation is paused or slowed by hit-stop, for enemies
// spawned by any path:
//   - the beacon core never drops below BEACON_CORE_PX pixels (at 720 p, scaled with the canvas height);
//   - the model is scaled up with distance: a silhouette ramp 1 -> SIL_MAX between SIL_NEAR and SIL_FAR,
//     and at least enough that the hull is HULL_MIN_PX wide, capped at SIL_CAP (collision radius unchanged).
// Telegraphs drive it too: e.strobe (kamikaze wind-up), e.bayOpen (bomber run-in), e.splitOpen
// (splitter about to burst: the body opens, fast strobe).
const BEACON_CORE_PX = 6, HULL_MIN_PX = 6, REF_H = 720;
const SIL_NEAR = 150, SIL_FAR = 500, SIL_MAX = 1.6, SIL_CAP = 2, SCALE_FROM = 80;
const CORE_HDR = 1.8;   // the frame is tone-mapped in the output pass: push the core so it stays saturated
/** Pattern per type: a = core colour, b = alternate colour or null, pair = two wingtip beacons. */
export const BEACONS = {
  scout:      { a: '#ffe000', b: null, pattern: 'steady' },          // yellow (white had no contrast on haze)
  kamikaze:   { a: '#ff0000', b: null, pattern: 'fast', hdr: 1.0 },   // deep red: less push, so tone mapping keeps it red, not orange
  bomber:     { a: '#ff9000', b: null, pattern: 'slow', pair: 1.6 },
  splitter:   { a: '#20ff40', b: null, pattern: 'double' },
  swarmlet:   { a: '#60ff90', b: null, pattern: 'steady', size: 0.7 },   // mint, apart from the scout's yellow
  hunter:     { a: '#ff10d0', b: null, pattern: 'double2' },       // magenta fast double strobe (unique at night)
  courier:    { a: '#1a6bff', b: null, pattern: 'steady' },
  heavy:      { a: '#ff4000', b: null, pattern: 'slowpulse', size: 1.2 },
  jammer:     { a: '#a020ff', b: null, pattern: 'pulse' },
  carrier:    { a: '#ffffff', b: null, pattern: 'slow', size: 0.4 },
  carrierPod: { a: '#ff9000', b: null, pattern: 'steady' },
  // content round 2
  decoy:      { a: '#ff9000', b: null, pattern: 'decoy', pair: 1.6, mimic: true },   // the bomber's colour and pair, quicker shorter blink, keeps it on the run-in
  tether:     { a: '#00e8ff', b: '#ffffff', pattern: 'alt' },    // cyan / white alternating while linked; fast flicker with the link down
  runner:     { a: '#b4ff00', b: null, pattern: 'triple', size: 0.85, under: true },   // lime triple blink on the belly: hidden from above
  // content round 3: the long-range wave
  delta:      { a: '#ff6a00', b: null, pattern: 'double', size: 0.85 },     // orange double blink; a vee of them reads as one group
  screamer:   { a: '#ff0030', b: '#ffb000', pattern: 'alt', size: 0.9 },    // red / amber alternating
  lance:      { a: '#ff30a0', b: null, pattern: 'slowpulse', size: 0.9 },   // pink slow pulse
  spotter:    { a: '#30a0ff', b: '#ffffff', pattern: 'alt', size: 0.9 },    // blue / white alternating
  longbow:    { a: '#ff9000', b: '#ff0000', pattern: 'alt' },               // orange / red
  arrow:      { a: '#ff3000', b: null, pattern: 'fast', size: 0.7 },
};
// brightness 0..1 of the core; the "off" level stays visible (a dark dot in its black ring by day)
function wave(pattern, t) {
  switch (pattern) {
    case 'fast': return (t * 4) % 1 < 0.35 ? 1 : 0.3;                       // fast strobe, 4 Hz
    case 'slow': return (t * 0.8) % 1 < 0.45 ? 1 : 0.35;                    // slow blink
    case 'double': { const p = (t * 0.8) % 1; return p < 0.09 || (p > 0.18 && p < 0.27) ? 1 : 0.35; }
    case 'alt': return 1;                                                     // colour alternates instead
    case 'double2': { const p = (t * 1.4) % 1; return p < 0.08 || (p > 0.16 && p < 0.24) ? 1 : 0.3; }
    case 'slowpulse': return 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * Math.PI));   // 0.5 Hz
    case 'pulse': return 0.4 + 0.6 * (0.5 + 0.5 * Math.sin(t * 2 * Math.PI));     // 1 Hz
    case 'decoy': return (t * 1.25) % 1 < 0.2 ? 1 : 0.35;                  // 1.25 Hz, 20% on (bomber: 0.8 Hz, 45% on)
    case 'triple': { const p = (t * 0.7) % 1; return p < 0.06 || (p > 0.12 && p < 0.18) || (p > 0.24 && p < 0.3) ? 1 : 0.3; }
    default: return 1;
  }
}
// texture radius (0 centre .. 1 edge): core < coreR, black ring to ringR, soft glow to the edge.
// Night: sprite = 2x core diameter, at the minimum size (12 px) the ring is 1 px wide, glow 0.67..1.
// Day: a tighter glow (about 40% less glow relative to the core), ring still about 1 px.
const TEX = { night: { coreR: 0.5, ringR: 0.67, tex: null }, day: { coreR: 0.6, ringR: 0.8, tex: null } };
function beaconTexture(kind = 'night') {
  const K = TEX[kind];
  if (K.tex) return K.tex;
  const CORE_R = K.coreR, RING_R = K.ringR;
  const N = 48, data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const dx = (x + 0.5) / N * 2 - 1, dy = (y + 0.5) / N * 2 - 1, r = Math.sqrt(dx * dx + dy * dy);
    let v = 0, a = 0;
    if (r < CORE_R) { v = 255; a = 1; }
    else if (r < RING_R) { v = 0; a = 1; }
    else if (r < 1) { v = 255; a = 0.4 * (1 - (r - RING_R) / (1 - RING_R)) ** 2; }
    const i = (y * N + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = Math.round(a * 255);
  }
  const tx = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tx.magFilter = THREE.LinearFilter; tx.minFilter = THREE.LinearFilter;
  tx.needsUpdate = true;
  K.tex = tx;
  return tx;
}
const _red = new THREE.Color('#ff1a0a'), _amber = new THREE.Color('#ff9000'), _green = new THREE.Color('#20ff40');
/** Adds beacon sprites to group g and hooks the render-time update on the body mesh. Returns tick(dt, e). */
function addBeacons(g, typeId, model, body) {
  const B = BEACONS[typeId];
  if (!B) return null;
  // clear of the hull, and of a mast on the centre line (jammer, tether)
  let top = model.radius * 0.55;
  const P = body.geometry.attributes.position, near = model.radius * 0.2;
  for (let i = 0; i < P.count; i++) if (Math.abs(P.getX(i)) < near && Math.abs(P.getZ(i)) < near) top = Math.max(top, P.getY(i));
  const base = (B.size ?? 1) * Math.max(0.5, model.radius * 0.35);
  const hullW = model.radius * 1.2;   // conservative visible width (the bounding radius includes rotors / fins)
  const sprites = [];
  const offs = B.pair ? [-B.pair * model.radius * 0.45, B.pair * model.radius * 0.45] : [0];
  for (const ox of offs) {
    const mat = new THREE.SpriteMaterial({ map: beaconTexture(), color: B.a, transparent: true, depthWrite: false, depthTest: true, toneMapped: false, fog: false });
    const sp = new THREE.Sprite(mat);
    sp.position.set(ox, top, 0); sp.name = 'beacon'; sp.renderOrder = 3;
    g.add(sp); sprites.push(sp);
  }
  const ca = new THREE.Color(B.a), cb = B.b ? new THREE.Color(B.b) : null;
  const phase = Math.random();
  let lastE = null;
  // render path: the opaque body draws before the transparent sprites, so scaling the group here and
  // refreshing its matrices still applies to this frame's draw of the body, lights, rotors and beacons
  body.onBeforeRender = (renderer, scene, camera) => {
    if (!camera.isPerspectiveCamera) return;
    const H = renderer.domElement?.height || REF_H, res = H / REF_H;
    const d = camera.position.distanceTo(g.position);
    const pxPerM = H / (2 * Math.max(d, 1) * Math.tan(camera.fov * Math.PI / 360));
    // silhouette: ramp 1 -> SIL_MAX over 150..500 m, and at least HULL_MIN_PX of hull from SCALE_FROM m on
    let k = d > SIL_NEAR ? 1 + (SIL_MAX - 1) * Math.min(1, (d - SIL_NEAR) / (SIL_FAR - SIL_NEAR)) : 1;
    if (d > SCALE_FROM) k = Math.max(k, Math.min(SIL_CAP, (HULL_MIN_PX * res) / (hullW * pxPerM)));
    if (g.scale.x !== k) { g.scale.setScalar(k); g.updateMatrixWorld(true); }
    g.userData.camDist = d; g.userData.pxPerM = pxPerM;
    // beacon colour and pattern
    const t = U.uTime.value + phase, e = lastE;
    let lv = wave(B.pattern, t), col = ca, size = base;
    if (cb && (t * 1.5) % 1 < 0.5) col = cb;
    if (e) {
      if (e.strobe) { col = _red; lv = (t * 8) % 1 < 0.5 ? 1 : 0.3; size *= 1.6; }
      else if (e.splitOpen > 0) { col = _green; lv = (t * 10) % 1 < 0.5 ? 1 : 0.3; size *= 1 + e.splitOpen; }
      else if (e.bayOpen) { if (!B.mimic) { col = _amber; lv = 1; } size *= 1.3; }   // a decoy keeps its own rhythm (the tell)
      else if (e.frantic) { col = _red; lv = (t * 6) % 1 < 0.5 ? 1 : 0.3; size *= 1.25; }   // tether survivor
      else if (e.def?.link && !e.linked) { col = (t * 5) % 1 < 0.5 ? ca : cb || ca; lv = 1; size *= 1.3; }   // link down: open
    }
    // sprite = 2 x core; core never below BEACON_CORE_PX (scaled with resolution); undo the group scale
    const core = Math.max(size, (BEACON_CORE_PX * res) / pxPerM);
    const K = U.uDay.value > 0.5 ? TEX.day : TEX.night, map = K.tex || beaconTexture(K === TEX.day ? 'day' : 'night');
    const world = core / K.coreR / k;
    for (let i = 0; i < sprites.length; i++) {
      const sp = sprites[i];
      if (sp.material.map !== map) sp.material.map = map;
      sp.scale.set(world, world, 1);
      sp.position.y = B.under ? -(top * 0.6 + world * 0.4) : top + world * 0.4;   // sit above the hull (runner: under the belly, hidden from above)
      sp.material.color.copy(col).multiplyScalar((B.hdr ?? CORE_HDR) * lv);
      sp.material.opacity = 1;
    }
  };
  return (dt, e) => {
    lastE = e || null;
    if (e) body.scale.set(1 + 0.25 * (e.splitOpen || 0), 1 - 0.1 * (e.splitOpen || 0), 1 + 0.25 * (e.splitOpen || 0));
  };
}

const _noop = () => {};
function assemble(model, name) {
  const g = new THREE.Group();
  g.name = name;
  const body = new THREE.Mesh(model.body, bodyMat); body.name = 'body'; body.castShadow = true; g.add(body);
  // strobes get a per-instance phase so a flight of the same type does not blink in sync
  const off = Math.random();
  let lightGeo = model.light;
  if (lightGeo) {
    lightGeo = lightGeo.clone();
    const al = lightGeo.attributes.aLight.array;
    for (let i = 0; i < al.length; i += 2) if (al[i] > 1.5 && al[i] < 2.5) al[i + 1] = (al[i + 1] + off) % 1;
    const l = new THREE.Mesh(lightGeo, lightMat); l.name = 'lights'; g.add(l);
  }
  if (model.rotor) { const r = new THREE.Mesh(model.rotor, rotorMat); r.name = 'rotors'; r.renderOrder = 2; g.add(r); }
  const spinners = [];
  for (const x of model.extra) { const m = new THREE.Mesh(x.geo, bodyMat); m.position.y = x.y; m.userData.spin = x.spin; g.add(m); spinners.push(m); }
  g.userData.lights = model.lights.map(L => (L.kind === 2 ? { ...L, phase: (L.phase + off) % 1 } : L));
  g.userData.smoke = model.smoke;
  g.userData.radius = model.radius;
  g.userData.spin = Math.random() * 10;
  const spin = spinners.length ? (dt) => { for (const s of spinners) s.rotation.y += s.userData.spin * dt; } : _noop;
  const beacons = name.startsWith('enemy:') ? addBeacons(g, name.slice(6), model, body) : null;
  g.userData.tick = beacons ? (dt, e) => { spin(dt); beacons(dt, e); } : spin;
  return g;
}

/** Mesh for an enemy type (a Group). Geometry and materials are shared: do not dispose or mutate them. */
export function createEnemyMesh(typeId) {
  const g = assemble(getModel(typeId), `enemy:${typeId}`);
  g.userData.type = typeId;
  return g;
}

/** Charred, unlit-lights, rotor-less copy of a type's hull for falling wrecks (one draw call). */
export function createWreckMesh(typeId) {
  const m = new THREE.Mesh(getModel(typeId).body, wreckMat);
  m.name = `wreck:${typeId}`;
  return m;
}

export function createBombMesh() {
  const g = assemble(getModel('bomb'), 'bomb');
  return g;
}

// ---------------------------------------------------------------- tether link beam
// Two crossed additive ribbons from z = 0 to z = 1 (scaled to the pair's distance): 4 triangles.
// Bright cyan with a travelling pulse while linked; thins and goes amber as the pair stretches toward
// link.breakAt; hidden while the link is down, flickering back in during the relink warning.
let linkGeo = null;
const LINK_VS = `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const LINK_FS = `uniform float uTime, uOn, uStress; uniform vec3 uCol, uWarn; varying vec2 vUv;
  void main() {
    float across = clamp(1.0 - abs(vUv.x - 0.5) * 2.0, 0.0001, 1.0);
    float core = pow(across, mix(3.0, 9.0, uStress));
    float pulse = 0.65 + 0.35 * sin(vUv.y * 40.0 - uTime * 18.0);
    vec3 c = mix(uCol, uWarn, uStress) * (core * 2.2 + pow(across, 1.5) * 0.4) * pulse;
    gl_FragColor = vec4(c * uOn, 1.0);
  }`;
const _lz = new THREE.Vector3(0, 0, 1), _ld = new THREE.Vector3();
export function createTetherLink() {
  if (!linkGeo) {
    const a = new THREE.PlaneGeometry(1, 1); a.translate(0, 0.5, 0); a.rotateX(Math.PI / 2);   // XZ ribbon, z 0..1
    const b = a.clone(); b.rotateZ(Math.PI / 2);
    linkGeo = mergeGeometries([a, b], false);
  }
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uOn: { value: 1 }, uStress: { value: 0 }, uCol: { value: new THREE.Color('#00e8ff').multiplyScalar(1.4) }, uWarn: { value: new THREE.Color('#ffb000').multiplyScalar(1.4) } },
    vertexShader: LINK_VS, fragmentShader: LINK_FS,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false, fog: false,
  });
  const m = new THREE.Mesh(linkGeo, mat);
  m.name = 'tetherLink'; m.renderOrder = 2; m.frustumCulled = false;
  /** tick(dt, lead, wing, now): place the beam between the pair and show its state. */
  m.userData.tick = (dt, a, b, now) => {
    const L = a.def.link;
    _ld.subVectors(b.pos, a.pos);
    const len = _ld.length();
    let on = 0;
    if (a.linked) on = 1;
    else if (a.linkWarned) on = (now * 14) % 1 < 0.5 ? 0.45 : 0.08;   // coming back
    m.visible = on > 0 && len > 0.5;
    if (!m.visible) return;
    m.position.copy(a.pos);
    m.quaternion.setFromUnitVectors(_lz, _ld.multiplyScalar(1 / len));
    const stress = clamp01((len - L.span) / Math.max(1, L.breakAt - L.span));
    const w = 0.9 * (1 - 0.55 * stress) * Math.max(1, (a.mesh?.scale.x || 1));
    m.scale.set(w, w, len);
    mat.uniforms.uOn.value = a.linked && stress > 0.7 ? on * ((now * 9) % 1 < 0.5 ? 1 : 0.4) : on;
    mat.uniforms.uStress.value = stress;
  };
  m.userData.reset = () => { m.visible = true; };
  return m;
}
const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Visual bounding radius of a type's model (for sanity checks against collision radii). */
export function modelRadius(typeId) { return getModel(typeId).radius; }

/** Light points of a type (local space, shared array): [{ x, y, z, r, g, b, kind, phase, size }]. */
export function modelLights(typeId) { return getModel(typeId).lights; }

/** Every type the builder knows (for sandboxes and turntables). */
export const MODEL_TYPES = ['scout', 'kamikaze', 'bomber', 'splitter', 'swarmlet', 'carrier', 'carrierPod', 'jammer', 'hunter', 'courier', 'heavy', 'decoy', 'tether', 'runner',
  'delta', 'screamer', 'lance', 'spotter', 'longbow', 'arrow'];
