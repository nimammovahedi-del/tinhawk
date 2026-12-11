// Enemy and bomb meshes. Nose points toward +Z, +Y up, port (left) side is +X.
//
// Every type is built once (cached) into three shared geometries:
//   body   lit hull, one material; vertex colour r = panel mask, g = shade, b = bare metal
//   lights unlit nav lights / sensor eyes / engine glow; per-vertex kind + phase drive blinking in the shader
//   rotors blur discs that spin in the shader (no per-frame CPU work)
// so an enemy costs a Group with three meshes (three draw calls) whatever its detail, and swarms stay cheap.
// mesh.userData.lights lists the light points (local space) so fx can draw glow halos that read at night
// and at distance; mesh.userData.smoke lists points where damage smoke should come out.
// No browser globals at module level: this file is imported by Node tests through the enemy manager.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ENEMY_TYPES } from './types.js';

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
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.0, flatShading: true });
  m.onBeforeCompile = sh => {
    sh.uniforms.uBody = U.uBody; sh.uniforms.uPanel = U.uPanel; sh.uniforms.uTintK = U.uTintK; sh.uniforms.uDay = U.uDay;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aTint; varying vec3 vTint, vObjP, vObjN;')
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvObjN = objectNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTint = aTint; vObjP = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uBody, uPanel; uniform float uTintK, uDay; varying vec3 vTint, vObjP, vObjN;')
      .replace('#include <color_fragment>', `
        // per-type hull colour over the theme colour; panels a lighter shade of it; bare metal stays grey
        vec3 hull = mix(uBody * 1.25, vTint, uTintK);
        vec3 pan = mix(uPanel * 1.45, vTint * 1.45 + 0.03, uTintK * 0.85);
        vec3 base = mix(mix(hull, pan, vColor.r), vec3(0.2, 0.2, 0.19), vColor.b) * vColor.g;
        // panel lines and slightly mismatched plates, in object space, faded out with distance
        vec3 pp = vObjP * 2.4, an = abs(normalize(vObjN)), gq = 0.5 - abs(fract(pp) - 0.5);
        float ln = max(max((1.0 - smoothstep(0.0, 0.045, gq.x)) * (1.0 - an.x), (1.0 - smoothstep(0.0, 0.045, gq.y)) * (1.0 - an.y)), (1.0 - smoothstep(0.0, 0.045, gq.z)) * (1.0 - an.z));
        float fd = 1.0 - smoothstep(25.0, 70.0, length(vViewPosition));
        vec3 cell = floor(pp); float hv = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        base *= (1.0 - 0.45 * ln * fd * (1.0 - vColor.b)) * (0.93 + 0.14 * hv * fd);
        diffuseColor.rgb = base;`)
      // sky rim so dark hulls keep a readable outline against terrain, plus a small flat lift by day
      // (art-director review: near-black hulls vanished against ground at 150 m by day)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += vec3(0.2, 0.21, 0.23) * pow(1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0), 2.0) + vec3(0.025) * uDay;');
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
      vec2 rd = vRuv.xy - 0.5; float rr = length(rd) * 2.0;
      float ra = atan(rd.y, rd.x) + uTime * vRuv.z;
      float blades = pow(abs(cos(ra)), 18.0) * smoothstep(0.12, 0.85, rr);
      float disc = 0.38 + 0.5 * smoothstep(0.72, 0.96, rr);
      float a = (disc + blades * 1.3) * smoothstep(0.1, 0.2, rr) * (1.0 - smoothstep(0.95, 1.0, rr));
      diffuseColor.rgb = uRotor * (0.8 + 0.4 * blades);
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

// ---------------------------------------------------------------- geometry builder
const RED = '#ff2a1a', GREEN = '#36ff5a', WHITE = '#fff6e8', AMBER = '#ffa23a', CYAN = '#8fd8ff';
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
// surface styles: [panel, shade, metal]
const S = { B: [0, 1, 0], P: [1, 1, 0], D: [0, 0.55, 0], DP: [1, 0.6, 0], M: [0, 1, 1], DM: [0, 0.6, 1] };

function prep(geo, x, y, z, rx, ry, rz, sx, sy, sz) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
  _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s.set(sx, sy ?? sx, sz ?? sx));
  g.applyMatrix4(_m);
  return g;
}
function fill(g, name, size, values) {
  const n = g.attributes.position.count, a = new Float32Array(n * size);
  for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) a[i * size + k] = values[k];
  g.setAttribute(name, new THREE.BufferAttribute(a, size));
}

class Builder {
  constructor() { this.bodyParts = []; this.lightParts = []; this.rotorParts = []; this.lights = []; this.smoke = []; this.extra = []; }
  /** Hull part. style: key of S. */
  add(geo, style = 'B', x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
    const g = prep(geo, x, y, z, rx, ry, rz, sx, sy, sz);
    if (g.attributes.uv) g.deleteAttribute('uv');
    fill(g, 'color', 3, S[style] || S.B);
    this.bodyParts.push(g);
    return this;
  }
  /** Mirrored pair across X. */
  pair(geo, style, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
    this.add(geo, style, x, y, z, rx, ry, rz, sx, sy, sz);
    return this.add(geo, style, -x, y, z, rx, -ry, -rz, sx, sy, sz);
  }
  /** Emissive light. kind: 0 theme glow, 1 steady, 2 strobe, 3 engine, 4 pulse. halo: world size of the fx halo (0 = none). */
  light(geo, color, kind, phase, x, y, z, halo = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
    const g = prep(geo, x, y, z, rx, ry, rz, sx, sy, sz);
    if (g.attributes.uv) g.deleteAttribute('uv');
    _c.set(color);
    fill(g, 'color', 3, [_c.r, _c.g, _c.b]);
    fill(g, 'aLight', 2, [kind, phase]);
    this.lightParts.push(g);
    if (halo > 0) this.lights.push({ x, y, z, r: _c.r, g: _c.g, b: _c.b, kind, phase, size: halo });
    return this;
  }
  /** Rotor blur disc of radius r. axis 'y' = lifting rotor, 'z' = pusher / tractor prop. */
  rotor(r, x, y, z, spin = 1, axis = 'y', seg = 18) {
    const g = prep(new THREE.CircleGeometry(r, seg), x, y, z, axis === 'y' ? -Math.PI / 2 : 0, 0, 0, 1);
    const uv = g.attributes.uv, n = uv.count, a = new Float32Array(n * 3);
    const w = spin * (8.5 + ((x * 7.1 + z * 3.3) % 1.7));
    for (let i = 0; i < n; i++) { a[i * 3] = uv.getX(i); a[i * 3 + 1] = uv.getY(i); a[i * 3 + 2] = w; }
    g.deleteAttribute('uv');
    g.setAttribute('aRuv', new THREE.BufferAttribute(a, 3));
    this.rotorParts.push(g);
    return this;
  }
  smokeAt(x, y, z) { this.smoke.push(new THREE.Vector3(x, y, z)); return this; }
  build(targetR = null) {
    const body = mergeGeometries(this.bodyParts, false);
    const light = this.lightParts.length ? mergeGeometries(this.lightParts, false) : null;
    const rotor = this.rotorParts.length ? mergeGeometries(this.rotorParts, false) : null;
    const all = [body, light, rotor].filter(Boolean);
    // fit the whole model into a sphere of targetR (about the origin, which is the collision centre)
    let k = 1;
    if (targetR) {
      let r = 0;
      for (const g of all) { const p = g.attributes.position; for (let i = 0; i < p.count; i++) r = Math.max(r, Math.hypot(p.getX(i), p.getY(i), p.getZ(i))); }
      k = r > 0 ? targetR / r : 1;
    }
    for (const g of all) { if (k !== 1) g.scale(k, k, k); g.computeBoundingSphere(); }
    body.computeVertexNormals();
    for (const l of this.lights) { l.x *= k; l.y *= k; l.z *= k; l.size *= k; }
    for (const s of this.smoke) s.multiplyScalar(k);
    let radius = 0;
    for (const g of all) { const p = g.attributes.position; for (let i = 0; i < p.count; i++) radius = Math.max(radius, Math.hypot(p.getX(i), p.getY(i), p.getZ(i))); }
    return { body, light, rotor, lights: this.lights, smoke: this.smoke.length ? this.smoke : [new THREE.Vector3()], radius, scale: k, extra: this.extra };
  }
}

const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
/** Box with chamfered edges (chamfer c, default 12% of the smallest side). */
function cbox(w, h, d, c = Math.min(w, h, d) * 0.12) {
  const sh = new THREE.Shape(), x = w / 2 - c, y = h / 2 - c;
  sh.moveTo(-x, -y); sh.lineTo(x, -y); sh.lineTo(x, y); sh.lineTo(-x, y); sh.closePath();
  const g = new THREE.ExtrudeGeometry(sh, { depth: Math.max(0.001, d - 2 * c), bevelEnabled: true, bevelThickness: c, bevelSize: c, bevelSegments: 1, curveSegments: 1 });
  g.translate(0, 0, -(d - 2 * c) / 2);
  return g;
}
const cyl = (rt, rb, h, n = 8) => new THREE.CylinderGeometry(rt, rb, h, n);
const ico = (r, d = 0) => new THREE.IcosahedronGeometry(r, d);
const cone = (r, h, n = 6) => new THREE.ConeGeometry(r, h, n);
const torus = (R, t, rs = 5, ts = 16) => new THREE.TorusGeometry(R, t, rs, ts);
const HP = Math.PI / 2;
const lamp = (r = 0.12) => ico(r, 0);

/** Arm from the centre to (x, z), with a motor, hub and rotor disc at the tip. */
function arm(b, x, z, y, rotorR, spin, w = 0.16, motorR = 0.17) {
  const len = Math.hypot(x, z), a = Math.atan2(x, z);
  b.add(box(w, w * 0.8, len), 'B', x / 2, y, z / 2, 0, a, 0);
  b.add(cyl(motorR, motorR * 1.1, motorR * 1.6, 8), 'M', x, y + motorR * 0.7, z);
  b.add(cyl(motorR * 0.35, motorR * 0.35, 0.12, 6), 'DM', x, y + motorR * 1.6, z);
  b.rotor(rotorR, x, y + motorR * 1.65, z, spin);
}

// Visual radii of the original models, matched to the collision radius each type had then.
// A new collision radius in types.js scales the model with it.
const FIT = { scout: [2.2, 1.6], kamikaze: [2.55, 2.0], bomber: [3.4, 3.2], splitter: [2.9, 2.8], swarmlet: [1.2, 1.0], carrierPod: [2.8, 2.6],
  jammer: [3.2, 2.4], hunter: [2.5, 1.8], courier: [2.6, 1.8], heavy: [4.2, 3.0], decoy: [3.3, 2.8], tether: [2.4, 1.9], runner: [2.5, 1.8] };
function fitRadius(type) {
  const f = FIT[type]; if (!f) return null;
  const r = ENEMY_TYPES[type]?.radius;
  return r ? f[0] * r / f[1] : f[0];
}

// ---------------------------------------------------------------- designs (all fictional)
const BUILDERS = {
  // light X-frame quad: low pod body, camera ball under the nose, twin whip antennas
  scout() {
    const b = new Builder();
    b.add(cbox(0.8, 0.3, 1.5), 'B', 0, 0, 0.05);
    b.add(cbox(0.62, 0.22, 0.9), 'P', 0, 0.25, -0.1);                      // battery
    b.add(cone(0.42, 0.55, 4), 'B', 0, 0, 0.98, HP, Math.PI / 4, 0, 1, 1, 0.55);
    b.add(ico(0.19, 1), 'DM', 0, -0.2, 0.72);                             // camera ball
    b.add(box(0.5, 0.06, 0.5), 'D', 0, -0.17, 0.0);
    b.pair(box(0.035, 0.035, 0.75), 'D', 0.22, 0.42, -0.7, -0.75, 0, 0);    // antennas
    b.pair(box(0.05, 0.42, 0.05), 'D', 0.32, -0.3, 0.3, 0, 0, 0.25);       // legs
    b.pair(box(0.05, 0.42, 0.05), 'D', 0.32, -0.3, -0.35, 0, 0, 0.25);
    for (const [x, z, s] of [[1.15, 1.0, 1], [-1.15, 1.0, -1], [1.15, -1.0, -1], [-1.15, -1.0, 1]]) arm(b, x, z, 0.02, 0.72, s);
    b.light(lamp(0.09), RED, 0, 0, 0, -0.2, 0.92, 0.35);            // sensor eye (theme glow)
    b.light(lamp(0.08), RED, 1, 0, 1.17, -0.08, 1.02, 0.45);
    b.light(lamp(0.08), GREEN, 1, 0, -1.17, -0.08, 1.02, 0.45);
    b.light(lamp(0.07), WHITE, 2, Math.random(), 0, 0.3, -0.62, 0.7);
    b.smokeAt(0, 0.1, -0.2).smokeAt(1.1, 0.1, -1).smokeAt(-1.1, 0.1, 1);
    return b.build(fitRadius('scout'));
  },
  // delta-wing loitering munition with a pusher prop
  kamikaze() {
    const b = new Builder();
    const sh = new THREE.Shape();
    sh.moveTo(0, 1.9); sh.lineTo(2.7, -1.25); sh.lineTo(2.55, -1.55); sh.lineTo(0.5, -1.15); sh.lineTo(0, -1.4); sh.lineTo(-0.5, -1.15); sh.lineTo(-2.55, -1.55); sh.lineTo(-2.7, -1.25); sh.closePath();
    const wing = new THREE.ExtrudeGeometry(sh, { depth: 0.12, bevelEnabled: false }); wing.translate(0, 0, -0.06);
    b.add(wing, 'B', 0, 0, 0, HP, 0, 0);
    b.add(cyl(0.36, 0.42, 3.4, 8), 'P', 0, 0.12, 0.1, HP, 0, 0);            // fuselage
    b.add(cone(0.36, 1.1, 8), 'B', 0, 0.12, 2.35, HP, 0, 0);                // warhead
    b.add(cyl(0.38, 0.38, 0.18, 8), 'DP', 0, 0.12, 1.65, HP, 0, 0);         // warhead band
    b.add(cyl(0.3, 0.42, 0.5, 8), 'DM', 0, 0.12, -1.75, HP, 0, 0);          // engine
    b.pair(box(0.06, 0.75, 0.85), 'B', 2.55, 0.28, -1.3, 0, 0, -0.12);       // tip fins
    b.pair(box(0.7, 0.05, 0.32), 'B', 0.45, 0.14, 1.45, 0, 0.2, 0);          // canards
    b.add(box(0.06, 0.55, 0.7), 'B', 0, 0.55, -1.1);                       // dorsal fin
    b.rotor(0.78, 0, 0.12, -2.08, 1, 'z');
    b.light(lamp(0.11), RED, 0, 0, 0, 0.12, 2.92, 0.5);                    // seeker
    b.light(cyl(0.2, 0.2, 0.06, 8), AMBER, 3, 0.3, 0, 0.12, -2.0, 0.9, HP, 0, 0);
    b.light(lamp(0.08), RED, 1, 0, 2.62, 0.02, -1.35, 0.45);
    b.light(lamp(0.08), GREEN, 1, 0, -2.62, 0.02, -1.35, 0.45);
    b.light(lamp(0.06), WHITE, 2, Math.random(), 0, 0.85, -1.4, 0.6);
    b.smokeAt(0, 0.12, -1.7).smokeAt(0.8, 0.05, -0.6);
    return b.build(fitRadius('kamikaze'));
  },
  // hex heavy-lifter with two bomb racks and skids
  bomber() {
    const b = new Builder();
    b.add(cbox(1.7, 0.75, 3.0), 'B', 0, 0, 0);
    b.add(cbox(1.3, 0.4, 2.2), 'P', 0, 0.55, -0.2);
    b.add(cone(0.95, 0.9, 4), 'B', 0, 0, 1.9, HP, Math.PI / 4, 0, 1, 1, 0.45);
    b.add(box(1.25, 0.12, 2.4), 'D', 0, -0.44, 0);
    for (const x of [-0.42, 0.42]) {                                       // racks with three bombs each
      b.add(box(0.12, 0.12, 2.3), 'DM', x, -0.58, 0);
      for (const z of [-0.75, 0, 0.75]) { b.add(cyl(0.17, 0.17, 0.62, 6), 'P', x, -0.82, z, HP, 0, 0); b.add(cone(0.17, 0.2, 6), 'P', x, -0.82, z + 0.4, HP, 0, 0); }
    }
    b.pair(box(0.1, 0.9, 0.1), 'D', 0.95, -0.75, 0.9, 0, 0, 0.3);             // skid struts
    b.pair(box(0.1, 0.9, 0.1), 'D', 0.95, -0.75, -0.9, 0, 0, 0.3);
    b.pair(box(0.12, 0.1, 2.8), 'D', 1.18, -1.18, 0);
    for (let k = 0; k < 6; k++) {
      const a = (k + 0.5) / 6 * Math.PI * 2, x = Math.sin(a) * 2.75, z = Math.cos(a) * 2.75;
      arm(b, x, z, 0.15, 1.15, k % 2 ? 1 : -1, 0.22, 0.24);
      b.add(cyl(0.2, 0.2, 0.3, 8), 'M', x, -0.18, z);                     // coaxial lower motor
    }
    b.light(box(1.0, 0.07, 0.07), RED, 0, 0, 0, -0.52, 1.25, 0);             // bay strip
    b.light(lamp(0.16), RED, 0, 0.5, 0, 0.05, 2.25, 0.6);                    // nose eye
    b.light(lamp(0.12), RED, 1, 0, 2.38, 0.2, 1.38, 0.6);
    b.light(lamp(0.12), GREEN, 1, 0, -2.38, 0.2, 1.38, 0.6);
    b.light(lamp(0.1), RED, 2, Math.random(), 0, 0.82, -0.6, 1.1);            // beacon
    b.light(lamp(0.1), WHITE, 2, Math.random(), 0, -0.55, -1.4, 0.9);
    b.smokeAt(0, 0.3, 0).smokeAt(2.4, 0.2, 1.4).smokeAt(-2.4, 0.2, -1.4);
    return b.build(fitRadius('bomber'));
  },
  // saucer core carrying four clamped swarmlets
  splitter() {
    const b = new Builder();
    b.add(ico(1.6, 1), 'B', 0, 0, 0, 0, 0, 0, 1, 0.52, 1.1);
    b.add(ico(0.9, 1), 'P', 0, 0.55, -0.1, 0, 0, 0, 1, 0.5, 1.1);
    b.add(torus(1.75, 0.14, 4, 20), 'DM', 0, 0, 0, HP, 0, 0);
    b.add(cyl(0.5, 0.25, 0.4, 8), 'D', 0, -0.85, 0);
    for (let k = 0; k < 4; k++) {
      const a = k * HP + Math.PI / 4, x = Math.sin(a) * 2.05, z = Math.cos(a) * 2.05;
      b.add(box(0.55, 0.25, 0.75), 'P', x, 0.05, z, 0, a, 0);
      b.add(box(0.12, 0.12, 0.5), 'DM', x * 0.8, 0.02, z * 0.8, 0, a, 0);   // clamp
      b.rotor(0.6, x, 0.32, z, k % 2 ? 1 : -1, 'y', 14);
      b.light(lamp(0.1), RED, 0, k * 0.25, x * 1.14, 0.05, z * 1.14, 0.35);
    }
    b.light(torus(1.62, 0.05, 3, 24), RED, 0, 0, 0, 0.18, 0, 0, HP, 0, 0);    // seam ring
    b.light(lamp(0.2), RED, 0, 0, 0, 0, 1.72, 0.7);
    b.light(lamp(0.1), WHITE, 2, Math.random(), 0, 0.85, 0, 0.8);
    b.light(cyl(0.3, 0.3, 0.05, 8), RED, 4, 0, 0, -1.06, 0, 0.6);
    b.smokeAt(0, 0.4, 0).smokeAt(1.2, 0, 0);
    return b.build(fitRadius('splitter'));
  },
  // tiny Y-frame tricopter
  swarmlet() {
    const b = new Builder();
    b.add(cyl(0.36, 0.3, 0.26, 3), 'B', 0, 0, 0.05, 0, Math.PI, 0);
    b.add(box(0.26, 0.14, 0.45), 'P', 0, 0.17, -0.05);
    for (const a of [Math.PI / 3, -Math.PI / 3, Math.PI]) arm(b, Math.sin(a) * 0.95, Math.cos(a) * 0.95, 0, 0.55, a > 0 ? 1 : -1, 0.1, 0.11);
    b.light(lamp(0.1), RED, 0, 0, 0, 0, 0.45, 0.4);
    b.light(lamp(0.06), RED, 1, 0, 0, 0.14, -0.95, 0.3);
    return b.build(fitRadius('swarmlet'));
  },
  // the boss: long lifting hull, pylon wings out to the engine pods (separate enemies), launch bay
  carrier() {
    const b = new Builder();
    const P = ENEMY_TYPES.carrier?.podOffsets || [[12.5, -0.6, 6], [-12.5, -0.6, 6], [12.5, -0.6, -6], [-12.5, -0.6, -6]];
    b.add(ico(6, 2), 'B', 0, 0, 0, 0, 0, 0, 1.2, 0.55, 2.45);                // hull
    b.add(ico(4, 1), 'P', 0, 2.1, -1.5, 0, 0, 0, 0.9, 0.45, 2.1);            // dorsal spine
    b.add(box(1.0, 1.2, 18), 'DP', 0, 3.4, -2.5);                          // ridge
    b.add(cbox(5.2, 1.4, 15), 'D', 0, -3.0, 0.5);                           // launch bay
    b.add(box(4.2, 0.5, 4), 'B', 0, 0.8, 13.0, -0.25, 0, 0);                 // brow
    b.add(cone(2.3, 4.5, 8), 'B', 0, -0.2, 15.6, HP, 0, 0, 1, 1, 0.55);       // nose
    for (const [x, y, z] of P) {                                           // pylons to the pod points
      const len = Math.abs(x) - 4;
      b.add(box(len, 0.55, 3.2), 'B', Math.sign(x) * (4 + len / 2), y, z, 0, 0, 0);
      b.add(box(len * 0.9, 0.2, 0.8), 'DP', Math.sign(x) * (4 + len / 2), y + 0.38, z - 1.1);
      b.add(box(1.4, 1.6, 2.4), 'DM', x * 0.93, y, z);                     // mounting saddle
    }
    for (const x of [-2.6, 2.6]) {                                         // tail
      b.add(box(0.45, 5.2, 5.5), 'P', x, 4.0, -12.5, 0, 0, x > 0 ? -0.32 : 0.32);
      b.add(cyl(1.0, 1.25, 3.2, 8), 'DM', x * 1.2, -0.4, -14.6, HP, 0, 0);    // aft engines
      b.light(cyl(0.85, 0.85, 0.1, 10), AMBER, 3, x, x * 1.2, -0.4, -16.25, 3.2, HP, 0, 0);
      b.smokeAt(x * 1.2, -0.4, -15);
    }
    b.add(box(10, 0.35, 3.4), 'B', 0, 1.6, -13.4);
    for (let i = 0; i < 7; i++) b.pair(box(0.5, 0.35, 1.4), 'DP', 6.4, -0.6, -9 + i * 3);   // hull panels
    b.pair(box(0.08, 3.2, 0.08), 'DM', 1.2, 5.2, 2, 0, 0, 0.1);              // masts
    b.light(box(3.8, 0.25, 12.5), RED, 0, 0, 0, -3.72, 0.5, 4);               // bay glow
    b.light(box(5.0, 0.35, 0.4), RED, 0, 0, 0, 0.7, 14.9, 2.5, -0.25, 0, 0);   // eye bar
    for (let i = 0; i < 6; i++) b.pair(lamp(0.22), AMBER, 1, 0, 7.15, -0.3, -10 + i * 4, 1.2);  // running lights
    for (const [x, y, z] of P) b.light(lamp(0.3), x > 0 ? RED : GREEN, 1, 0, x * 0.93, y + 1, z, 2.2);
    b.light(lamp(0.35), RED, 2, 0.1, 0, 4.3, -2, 3.5);
    b.light(lamp(0.35), RED, 2, 0.6, 0, -3.8, -6, 3.5);
    b.light(lamp(0.3), WHITE, 2, 0.35, 0, 6.4, -12.5, 3.0);
    b.pair(lamp(0.25), WHITE, 2, 0.8, 2.1, 6.6, 1.9, 2.2);
    b.smokeAt(0, 2, 0).smokeAt(5, 0, 6).smokeAt(-5, 0, -6);
    return b.build(null);
  },
  // ducted engine pod hung under a carrier pylon
  carrierPod() {
    const b = new Builder();
    b.add(torus(1.75, 0.32, 6, 18), 'B', 0, 0, 0, HP, 0, 0);
    b.add(cyl(2.05, 2.05, 0.7, 18), 'P', 0, -0.05, 0);
    b.add(cyl(0.4, 0.5, 1.4, 8), 'DM', 0, -0.2, 0);
    for (let k = 0; k < 4; k++) b.add(box(3.4, 0.12, 0.2), 'D', 0, 0.1, 0, 0, k * Math.PI / 4 + Math.PI / 8, 0);
    b.add(cyl(0.7, 0.4, 1.2, 8), 'B', 0, -1.2, 0);
    b.rotor(1.62, 0, 0.32, 0, 1, 'y', 24);
    b.light(torus(2.12, 0.07, 3, 26), RED, 4, 0, 0, -0.05, 0, 0, HP, 0, 0);    // weak point cue
    b.light(lamp(0.35), RED, 0, 0, 0, -1.85, 0, 1.4);
    b.smokeAt(0, 0, 0);
    return b.build(fitRadius('carrierPod'));
  },
  // stand-off jammer: hex hub on outriggers, antenna arrays, spinning emitter bar on top
  jammer() {
    const b = new Builder();
    b.add(cyl(0.95, 1.05, 0.55, 6), 'B', 0, 0, 0);
    b.add(cyl(0.7, 0.95, 0.3, 6), 'P', 0, 0.42, 0);
    b.add(cyl(0.9, 0.2, 0.7, 6), 'D', 0, -0.62, 0);                         // ventral dish housing
    b.add(cone(0.85, 0.35, 10), 'DP', 0, -1.1, 0, Math.PI, 0, 0);            // dish
    b.add(box(0.08, 1.7, 0.08), 'DM', 0, 1.35, 0);                         // mast
    for (const [y, w] of [[1.3, 1.5], [1.75, 1.1], [2.15, 0.7]]) b.add(box(w, 0.05, 0.05), 'DM', 0, y, 0);
    for (const [x, z] of [[0.7, 0.5], [-0.7, 0.5], [0, -0.85]]) b.add(box(0.05, 0.9, 0.05), 'DM', x, -0.95, z, 0.15, 0, 0);
    for (const [x, z, s] of [[1.9, 1.5, 1], [-1.9, 1.5, -1], [1.9, -1.5, -1], [-1.9, -1.5, 1]]) {
      arm(b, x, z, 0.05, 0.95, s, 0.15, 0.18);
      b.add(box(0.05, 0.6, 0.05), 'D', x, -0.3, z);
    }
    b.light(lamp(0.14), CYAN, 4, 0, 0, 2.3, 0, 1.4);                          // emitter tip
    b.light(torus(0.99, 0.045, 3, 24), CYAN, 4, 0.25, 0, 0.28, 0, 0, HP, 0, 0);  // emitter ring round the hub
    b.light(lamp(0.1), CYAN, 4, 0.5, 0, -1.25, 0, 0.9);
    b.light(lamp(0.12), RED, 0, 0, 0, 0.05, 1.05, 0.45);
    b.light(lamp(0.09), RED, 1, 0, 1.92, 0.1, 1.55, 0.5);
    b.light(lamp(0.09), GREEN, 1, 0, -1.92, 0.1, 1.55, 0.5);
    b.light(lamp(0.08), WHITE, 2, Math.random(), 0, 0.6, -0.9, 0.7);
    b.smokeAt(0, 0.4, 0).smokeAt(1.9, 0.1, -1.5);
    // spinning emitter bar: a separate small mesh so it can rotate (one extra draw call, few jammers)
    const bar = new Builder();
    bar.add(box(2.2, 0.12, 0.28), 'P', 0, 0, 0); bar.add(box(0.2, 0.3, 0.2), 'DM', 0, -0.1, 0);
    bar.add(box(0.06, 0.4, 0.4), 'DM', 1.05, 0, 0); bar.add(box(0.06, 0.4, 0.4), 'DM', -1.05, 0, 0);
    const m = b.build(fitRadius('jammer'));
    const bm = bar.build(null);
    bm.body.scale(m.scale, m.scale, m.scale); bm.body.computeBoundingSphere();
    m.extra.push({ geo: bm.body, y: 1.0 * m.scale, spin: 2.2 });
    return m;
  },
  // player hunter: long dart body, forward-swept H-frame, red visor, pusher prop for dash
  hunter() {
    const b = new Builder();
    b.add(cbox(0.55, 0.38, 2.9), 'B', 0, 0, 0.1);
    b.light(box(0.03, 0.05, 2.2), RED, 1, 0, 0.285, 0.02, 0.2);                // red flank stripes (no halo)
    b.light(box(0.03, 0.05, 2.2), RED, 1, 0, -0.285, 0.02, 0.2);
    b.add(cone(0.38, 1.3, 4), 'B', 0, 0, 2.15, HP, Math.PI / 4, 0, 1, 1, 0.7);
    b.add(cbox(0.42, 0.25, 1.6), 'P', 0, 0.28, -0.2);
    b.add(box(0.05, 0.75, 1.2), 'B', 0, 0.6, -0.9, -0.2, 0, 0);              // dorsal blade
    b.pair(box(0.05, 0.45, 0.8), 'B', 0.3, -0.3, -1.0, 0.25, 0, 0.35);       // ventral blades
    b.pair(box(1.5, 0.12, 0.16), 'B', 0.8, 0, 1.05, 0, -0.45, 0);            // forward-swept front arms
    b.pair(box(1.5, 0.12, 0.16), 'B', 0.75, 0, -0.75, 0, 0.35, 0);
    for (const [x, z, s] of [[1.45, 1.45, 1], [-1.45, 1.45, -1], [1.35, -1.25, -1], [-1.35, -1.25, 1]]) {
      b.add(cyl(0.15, 0.17, 0.26, 8), 'M', x, 0.12, z);
      b.rotor(0.62, x, 0.27, z, s);
    }
    b.add(cyl(0.22, 0.28, 0.4, 8), 'DM', 0, 0, -1.55, HP, 0, 0);
    b.rotor(0.55, 0, 0, -1.8, 1, 'z');
    b.light(box(0.5, 0.08, 0.06), RED, 0, 0, 0, 0.1, 1.55, 0.7, 0, 0, 0);     // visor
    b.light(lamp(0.07), RED, 0, 0.3, 0.18, 0.05, 1.7, 0);
    b.light(lamp(0.07), RED, 0, 0.6, -0.18, 0.05, 1.7, 0);
    b.light(cyl(0.15, 0.15, 0.05, 8), AMBER, 3, 0.7, 0, 0, -1.77, 0.6, HP, 0, 0);
    b.light(lamp(0.07), RED, 1, 0, 1.5, 0.12, 1.5, 0.4);
    b.light(lamp(0.07), GREEN, 1, 0, -1.5, 0.12, 1.5, 0.4);
    b.light(lamp(0.06), WHITE, 2, Math.random(), 0, 1.0, -1.2, 0.6);
    b.smokeAt(0, 0.1, -1.3).smokeAt(1.4, 0.1, 1.4);
    return b.build(fitRadius('hunter'));
  },
  // fast runner: slim body, high swept wing, V-tail, ducted pusher fan, belly cargo pod
  courier() {
    const b = new Builder();
    b.add(cyl(0.3, 0.34, 3.4, 8), 'B', 0, 0, 0.2, HP, 0, 0);
    b.add(cone(0.3, 1.0, 8), 'B', 0, 0, 2.4, HP, 0, 0);
    b.add(cone(0.34, 0.8, 8), 'B', 0, 0, -1.9, -HP, 0, 0);
    b.add(cbox(0.5, 0.36, 1.5), 'P', 0, -0.38, 0.4);                       // cargo pod
    const sh = new THREE.Shape();
    sh.moveTo(0, 0.55); sh.lineTo(2.9, -0.45); sh.lineTo(2.9, -0.85); sh.lineTo(0, -0.55); sh.lineTo(-2.9, -0.85); sh.lineTo(-2.9, -0.45); sh.closePath();
    const wing = new THREE.ExtrudeGeometry(sh, { depth: 0.08, bevelEnabled: false }); wing.translate(0, 0, -0.04);
    b.add(wing, 'B', 0, 0.27, 0.35, HP, 0, 0);
    b.pair(box(0.06, 0.25, 0.4), 'D', 2.85, 0.38, -0.3);                     // tip plates
    b.pair(box(0.05, 0.9, 0.8), 'P', 0.35, 0.45, -1.85, 0.3, 0, -0.6);       // V-tail
    b.add(torus(0.58, 0.1, 5, 16), 'B', 0, 0.05, -2.45);                   // fan duct
    b.add(box(0.06, 1.1, 0.06), 'D', 0, 0.05, -2.45);
    b.rotor(0.52, 0, 0.05, -2.45, 1, 'z', 16);
    b.light(cyl(0.2, 0.2, 0.04, 8), AMBER, 3, 0.2, 0, 0.05, -2.38, 0.9, HP, 0, 0);
    b.light(lamp(0.08), RED, 0, 0, 0, 0, 2.88, 0.4);
    b.light(lamp(0.07), RED, 1, 0, 2.9, 0.3, -0.55, 0.45);
    b.light(lamp(0.07), GREEN, 1, 0, -2.9, 0.3, -0.55, 0.45);
    b.light(lamp(0.06), WHITE, 2, Math.random(), 0, 0.85, -2.05, 0.6);
    b.smokeAt(0, 0, -1.9).smokeAt(1.2, 0.27, 0);
    return b.build(fitRadius('courier'));
  },
  // armoured raider: a wide slab hull with layered plate armour on the nose and flanks and a ram plough.
  // The armour faces forward: the two front rotors sit in armoured shrouds, the rear motors and the
  // battery packs are bare (the place to hit it from).
  heavy() {
    const b = new Builder();
    b.add(cbox(2.7, 1.35, 3.8), 'B', 0, 0, 0);                              // hull
    b.add(cbox(2.0, 0.55, 2.4), 'P', 0, 0.9, -0.35);                        // upper deck
    // nose armour: glacis, front slab and chin plate, stacked with gaps
    b.add(cbox(2.8, 0.26, 1.4), 'P', 0, 0.78, 1.75, -0.5, 0, 0);
    b.add(cbox(3.0, 1.2, 0.3), 'P', 0, 0.05, 2.15, 0.22, 0, 0);
    b.add(cbox(2.6, 0.26, 1.1), 'P', 0, -0.72, 1.85, 0.55, 0, 0);
    b.add(cone(1.45, 1.6, 4), 'DM', 0, -0.05, 2.95, HP, Math.PI / 4, 0, 1, 1, 0.55);  // ram plough (bare steel)
    b.pair(cbox(0.22, 0.9, 0.22), 'DM', 1.05, 0.05, 2.6);                     // plough rams
    // flank armour: three separate plates per side, angled out
    for (const z of [1.15, 0.0, -1.15]) b.pair(cbox(0.3, 1.25, 1.05), 'P', 1.52, 0.02, z, 0, 0, -0.14);
    b.add(cbox(2.2, 0.3, 3.2), 'D', 0, -0.8, -0.1);                           // belly
    // front rotors: armoured shrouds with a cowl plate ahead of each
    for (const [x, s] of [[2.55, 1], [-2.55, -1]]) {
      b.add(cbox(1.2, 0.4, 0.55), 'B', x * 0.62, 0.15, 1.45, 0, 0, 0);
      b.add(torus(1.0, 0.24, 4, 16), 'P', x, 0.28, 1.6, HP, 0, 0);
      b.add(cbox(1.9, 0.75, 0.24), 'P', x, 0.2, 2.65, 0.15, 0, 0);
      b.add(cyl(0.24, 0.27, 0.45, 8), 'M', x, 0.28, 1.6);
      b.rotor(0.88, x, 0.42, 1.6, s);
    }
    // rear rotors: bare motors on open struts, exposed battery packs between them
    for (const [x, s] of [[2.45, -1], [-2.45, 1]]) {
      b.add(box(1.5, 0.16, 0.2), 'DM', x * 0.6, 0.2, -1.75, 0, 0, 0);
      b.add(cyl(0.28, 0.3, 0.55, 8), 'M', x, 0.3, -1.8);
      b.add(cyl(0.1, 0.1, 0.2, 6), 'DM', x, 0.66, -1.8);
      b.rotor(0.95, x, 0.7, -1.8, s);
    }
    b.pair(cbox(0.55, 0.45, 0.9), 'M', 0.45, 0.15, -2.15);                   // exposed packs
    b.pair(box(0.26, 0.07, 0.05), 'D', 0.4, 0.38, 2.31);
    b.light(box(0.36, 0.06, 0.05), RED, 0, 0, 0.42, 0.42, 2.33, 0.55);        // slit eyes in the front slab
    b.light(box(0.36, 0.06, 0.05), RED, 0, 0.3, -0.42, 0.42, 2.33, 0.55);
    b.light(lamp(0.11), RED, 1, 0, 3.4, 0.3, 1.6, 0.65);
    b.light(lamp(0.11), GREEN, 1, 0, -3.4, 0.3, 1.6, 0.65);
    b.light(lamp(0.11), RED, 2, 0.2, 0, 1.22, -0.9, 1.0);
    b.light(box(1.2, 0.09, 0.09), AMBER, 3, 0.4, 0, -0.1, -1.93, 0.7);
    b.smokeAt(0, 0.6, -0.5).smokeAt(2.2, 0.3, -1.8).smokeAt(-2.2, 0.3, -1.8);
    return b.build(fitRadius('heavy'));
  },
  // decoy: a bomber's hexacopter outline and wingtip beacons on a cheap thin frame. No bomb racks or
  // belly box (the payload silhouette is missing), a loudspeaker horn on the back, bare tube arms.
  decoy() {
    const b = new Builder();
    b.add(cbox(0.8, 0.5, 2.6), 'B', 0, 0, 0);                               // thin spine
    b.add(cone(0.42, 0.8, 4), 'B', 0, 0, 1.65, HP, Math.PI / 4, 0, 1, 1, 0.55);
    b.add(cyl(0.18, 0.62, 0.9, 8), 'P', 0, 0.55, -0.7, -HP + 0.35, 0, 0);    // horn
    b.add(cyl(0.2, 0.2, 0.4, 6), 'DM', 0, 0.38, -0.25);
    b.pair(box(0.06, 0.6, 0.06), 'D', 0.32, -0.45, 0.6, 0, 0, 0.2);          // spindly legs
    b.pair(box(0.06, 0.6, 0.06), 'D', 0.32, -0.45, -0.6, 0, 0, 0.2);
    for (let k = 0; k < 6; k++) {
      const a = (k + 0.5) / 6 * Math.PI * 2, x = Math.sin(a) * 2.7, z = Math.cos(a) * 2.7;
      const len = Math.hypot(x, z), ang = Math.atan2(x, z);
      b.add(cyl(0.07, 0.07, len, 5), 'DM', x / 2, 0.1, z / 2, HP, ang, 0);  // tube arm
      b.add(cyl(0.17, 0.19, 0.28, 6), 'M', x, 0.2, z);
      b.rotor(1.05, x, 0.36, z, k % 2 ? 1 : -1, 'y', 14);
    }
    b.light(lamp(0.12), RED, 0, 0.5, 0, 0.05, 1.95, 0.5);                    // nose eye
    b.light(lamp(0.1), RED, 1, 0, 2.34, 0.2, 1.35, 0.5);
    b.light(lamp(0.1), GREEN, 1, 0, -2.34, 0.2, 1.35, 0.5);
    b.light(cyl(0.3, 0.3, 0.04, 8), AMBER, 4, 0.3, 0, 0.82, -1.05, 0.4, -HP + 0.35, 0, 0);   // horn mouth
    b.smokeAt(0, 0.3, 0).smokeAt(2.3, 0.2, 1.3);
    return b.build(fitRadius('decoy'));
  },
  // tether drone: a ring-hull tricopter with a tall emitter mast (the link's anchor) and a cyan coil
  tether() {
    const b = new Builder();
    b.add(torus(0.95, 0.2, 4, 12), 'P', 0, 0, 0, HP, 0, 0);                   // ring hull
    b.add(cyl(0.45, 0.55, 0.6, 8), 'B', 0, 0, 0);                            // core pod
    b.pair(box(0.08, 0.08, 0.9), 'D', 0.32, 0, 0.45, 0, 0.6, 0);              // spokes
    b.add(box(0.08, 0.08, 0.9), 'D', 0, 0, -0.5);
    b.add(cyl(0.07, 0.09, 1.3, 6), 'DM', 0, 0.95, 0);                         // mast
    b.add(cyl(0.3, 0.3, 0.08, 8), 'DM', 0, 1.62, 0);                          // top plate
    for (const [a, s] of [[0, 1], [2.094, -1], [4.189, 1]]) {
      const x = Math.sin(a) * 1.75, z = Math.cos(a) * 1.75;
      arm(b, x, z, 0.05, 0.62, s, 0.12, 0.15);
    }
    b.light(torus(0.22, 0.07, 3, 8), CYAN, 4, 0, 0, 1.3, 0, 0.7, HP, 0, 0);  // coil
    b.light(torus(0.22, 0.07, 3, 8), CYAN, 4, 0.5, 0, 1.05, 0, 0, HP, 0, 0);
    b.light(box(0.5, 0.06, 0.05), CYAN, 1, 0, 0, 0.05, 0.55, 0.3);            // sensor slit
    b.smokeAt(0, 0.3, 0).smokeAt(1.2, 0.1, 0.8);
    return b.build(fitRadius('tether'));
  },
  // runner: a flat wedge dart for skimming the ground. Dark camouflaged top (hard to see from above),
  // twin ducted fans at the back, stub wings, chin skids; lights only on the belly and the fans.
  runner() {
    const b = new Builder();
    b.add(cbox(1.0, 0.32, 3.2), 'B', 0, 0, -0.1);                            // flat body
    b.add(cone(0.55, 1.3, 4), 'B', 0, -0.02, 2.1, HP, Math.PI / 4, 0, 1, 1, 0.32);   // wedge nose
    b.add(cbox(0.55, 0.16, 1.5), 'D', 0, 0.22, -0.4);                         // spine
    const sh = new THREE.Shape();
    sh.moveTo(0, 0.6); sh.lineTo(1.6, -0.35); sh.lineTo(1.6, -0.7); sh.lineTo(0, -0.5); sh.lineTo(-1.6, -0.7); sh.lineTo(-1.6, -0.35); sh.closePath();
    const wing = new THREE.ExtrudeGeometry(sh, { depth: 0.06, bevelEnabled: false }); wing.translate(0, 0, -0.03);
    b.add(wing, 'D', 0, -0.05, -0.2, HP, 0, 0);
    b.pair(box(0.05, 0.3, 0.5), 'D', 1.58, 0.1, -0.75);                        // wing fences
    for (const x of [0.62, -0.62]) {
      b.add(torus(0.42, 0.08, 4, 12), 'B', x, 0.05, -1.75);                   // fan ducts
      b.rotor(0.38, x, 0.05, -1.75, x > 0 ? 1 : -1, 'z', 12);
      b.light(cyl(0.16, 0.16, 0.04, 8), AMBER, 3, x > 0 ? 0.2 : 0.7, x, 0.05, -1.7, 0.5, HP, 0, 0);
    }
    b.pair(box(0.05, 0.05, 1.6), 'DM', 0.35, -0.24, 0.3);                     // skids
    b.light(box(0.7, 0.05, 0.08), RED, 0, 0, 0, -0.17, 1.6, 0.3);             // chin sensor (belly side)
    b.light(lamp(0.07), RED, 1, 0, 1.6, -0.1, -0.5, 0.35);
    b.light(lamp(0.07), GREEN, 1, 0, -1.6, -0.1, -0.5, 0.35);
    b.smokeAt(0, 0.1, -1.0).smokeAt(0.6, 0.05, -1.7);
    return b.build(fitRadius('runner'));
  },
  bomb() {
    const b = new Builder();
    b.add(cyl(0.38, 0.38, 1.3, 8), 'B', 0, 0, 0, HP, 0, 0);
    b.add(cone(0.38, 0.6, 8), 'B', 0, 0, 0.95, HP, 0, 0);
    b.add(cyl(0.3, 0.38, 0.3, 8), 'P', 0, 0, -0.78, HP, 0, 0);
    b.add(box(1.0, 0.05, 0.45), 'P', 0, 0, -0.85); b.add(box(0.05, 1.0, 0.45), 'P', 0, 0, -0.85);
    b.light(lamp(0.14), RED, 4, 0, 0, 0, 1.25, 0.6);
    return b.build(1.7);
  },
};
const ALIASES = { pod: 'carrierPod', carrier_pod: 'carrierPod', boss: 'carrier', mothership: 'carrier', swarm: 'swarmlet', raider: 'heavy', lure: 'decoy', pair: 'tether' };
const cache = new Map();
// per-type hull colours (generic, fictional): mixed over the theme colour by uTintK
const TINT = { scout: '#353b46', kamikaze: '#4b3a2e', bomber: '#454a2c', splitter: '#3a3446', swarmlet: '#2a2b2e', carrier: '#30363c', carrierPod: '#30363c',
  jammer: '#5c6268', hunter: '#141417', courier: '#8a7a56', heavy: '#3b4247', bomb: '#454a2c',
  decoy: '#4d5230', tether: '#2c3a44', runner: '#3a3f2c' };
function tint(m, key) {
  _c.set(TINT[key] || '#333333');
  const t = [_c.r, _c.g, _c.b];
  fill(m.body, 'aTint', 3, t);
  for (const x of m.extra) fill(x.geo, 'aTint', 3, t);
  return m;
}

function getModel(typeId) {
  const key = BUILDERS[typeId] ? typeId : (ALIASES[typeId] || 'scout');
  if (!cache.has(key)) cache.set(key, tint(BUILDERS[key](), key));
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
  const top = model.radius * 0.55, base = (B.size ?? 1) * Math.max(0.5, model.radius * 0.35);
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
    const a = new THREE.PlaneGeometry(1, 1); a.translate(0, 0.5, 0); a.rotateX(HP);   // XZ ribbon, z 0..1
    const b = a.clone(); b.rotateZ(HP);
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
export const MODEL_TYPES = ['scout', 'kamikaze', 'bomber', 'splitter', 'swarmlet', 'carrier', 'carrierPod', 'jammer', 'hunter', 'courier', 'heavy', 'decoy', 'tether', 'runner'];
