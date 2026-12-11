// Near-field ground clutter that follows the camera: grass tufts, tall weeds and a few flowers on
// grass and verges, crop plants in rows on cropped fields, reeds at the waterline and pebbles on
// gravel, tracks and banks. Two draw calls. Every instance has a fixed world position on a lattice
// that repeats every L metres; the vertex shader wraps it into the square around the camera, reads
// the terrain height (same triangulation as heightAt), the ground class map and the painted ground
// colour, picks what grows there, and shrinks it into the ground towards the edge (no pop).
//   createClutter(game, theme, plan, groundTex) -> { group, update(dt, mood, time), dispose() } | null
import * as THREE from 'three';
import { mulberry32 } from '../core/math.js';
import { heights, GRID_N, GRID_V, WATER_LEVEL, heightAt } from './terrain.js';
import { LAYOUT } from './layout.js';
import { MACRO_EXT } from './groundMap.js';
import { FIELD } from './plan.js';

const L = 124, R = 60;

function tuftGeometry() {
  // five bent blades (two triangles each) fanned around the base; y runs 0..1, colour dark base to pale tip
  const pos = [], col = [], nrm = [], rng = mulberry32(5);
  for (let b = 0; b < 5; b++) {
    const a = b / 5 * Math.PI * 2 + rng() * 0.6, lean = 0.45 + rng() * 0.4, w = 0.09 + rng() * 0.05, h = 0.6 + rng() * 0.4;
    const dx = Math.cos(a), dz = Math.sin(a), px = -dz * w, pz = dx * w, ox = dx * 0.05, oz = dz * 0.05;
    const mid = [ox + dx * lean * 0.35, h * 0.55, oz + dz * lean * 0.35], tip = [ox + dx * lean, h, oz + dz * lean];
    const v = [[ox - px, 0, oz - pz], [ox + px, 0, oz + pz], [mid[0] - px * 0.6, mid[1], mid[2] - pz * 0.6], [mid[0] + px * 0.6, mid[1], mid[2] + pz * 0.6], tip];
    for (const [i, j, k] of [[0, 1, 3], [0, 3, 2], [2, 3, 4]]) for (const q of [i, j, k]) { pos.push(...v[q]); const y = v[q][1]; col.push(0.88 + 0.3 * y, 0.88 + 0.3 * y, 0.88 + 0.3 * y); nrm.push(dx * 0.35, 0.94, dz * 0.35); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  return g;
}
function pebbleGeometry() {
  const g = new THREE.OctahedronGeometry(1, 0); g.scale(1, 0.55, 0.8); g.translate(0, 0.15, 0);
  const n = g.attributes.position.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const y = g.attributes.position.getY(i); const k = 0.7 + 0.35 * Math.max(0, y); col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = k; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.computeVertexNormals();
  return g;
}

export function createClutter(game, theme, plan, groundTex) {
  const classMap = groundTex?.userData?.classMap;
  if (!classMap || theme.flat || theme.toon || !theme.detail) return null;
  const group = new THREE.Group(); group.name = 'clutter';
  const hTex = new THREE.DataTexture(heights instanceof Float32Array ? heights : new Float32Array(heights), GRID_V, GRID_V, THREE.RedFormat, THREE.FloatType);
  hTex.minFilter = hTex.magFilter = THREE.NearestFilter; hTex.generateMipmaps = false; hTex.needsUpdate = true;
  const U = {
    uCam: { value: new THREE.Vector3() }, uL: { value: L }, uR: { value: R }, uHalf: { value: LAYOUT.worldHalf }, uCell: { value: LAYOUT.cell }, uN: { value: GRID_N },
    uWL: { value: WATER_LEVEL }, uExt: { value: MACRO_EXT }, uFieldCS: { value: new THREE.Vector2(FIELD.c, FIELD.s) },
    uH: { value: hTex }, uClass: { value: classMap }, uMacro: { value: groundTex }, uGrass: { value: new THREE.Color(theme.grass[0]).lerp(new THREE.Color(theme.grass[1]), 0.3) },
    uTime: { value: 0 }, uWind: { value: new THREE.Vector2(2, 0.5) }, uNight: { value: 0 },
  };
  const owned = [hTex];

  function make(geo, count, mode) {
    const rng = mulberry32(mode ? 77 : 41), off = new Float32Array(count * 4), side = Math.ceil(Math.sqrt(count)), cell = L / side;
    // jittered lattice, then shuffled so any prefix (low quality draws half) is an even spread
    const idx = []; for (let i = 0; i < side * side; i++) idx.push(i);
    for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
    for (let n = 0; n < count; n++) { const i = idx[n], gx = i % side, gz = Math.floor(i / side); off[n * 4] = (gx + rng()) * cell; off[n * 4 + 1] = (gz + rng()) * cell; off[n * 4 + 2] = rng(); off[n * 4 + 3] = rng(); }
    const ig = new THREE.InstancedBufferGeometry(); ig.index = geo.index;
    for (const k in geo.attributes) ig.setAttribute(k, geo.attributes[k]);
    ig.setAttribute('aOff', new THREE.InstancedBufferAttribute(off, 4)); ig.instanceCount = count;
    const m = new THREE.MeshLambertMaterial({ vertexColors: true, side: mode ? THREE.FrontSide : THREE.DoubleSide });
    m.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>
        attribute vec4 aOff;
        uniform vec3 uCam; uniform float uL, uR, uHalf, uCell, uN, uWL, uExt, uTime, uNight; uniform vec2 uFieldCS, uWind; uniform vec3 uGrass;
        uniform highp sampler2D uH; uniform sampler2D uClass; uniform sampler2D uMacro;
        varying vec3 vTint;
        float vh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(vh(i), vh(i + vec2(1, 0)), f.x), mix(vh(i + vec2(0, 1)), vh(i + vec2(1, 1)), f.x), f.y); }
        float cH(ivec2 ij) { return texelFetch(uH, clamp(ij, ivec2(0), ivec2(int(uN))), 0).r; }`)
        .replace('#include <begin_vertex>', `
        vec2 cxz = uCam.xz, wxz = cxz + mod(aOff.xy - cxz, uL) - 0.5 * uL;
        float r1 = aOff.z, r2 = aOff.w, dist = length(wxz - cxz);
        vec2 cuv = wxz / (2.0 * uExt) + 0.5;
        vec4 cls = textureLod(uClass, cuv, 0.0), gm = textureLod(uMacro, cuv, 0.0);
        // crops sit on their rows: snap across the row direction
        float fb = cls.b, dir1 = ((fb > 0.35 && fb < 0.56) || fb > 0.82) ? 1.0 : 0.0;
        vec2 rowN = dir1 > 0.5 ? uFieldCS : vec2(-uFieldCS.y, uFieldCS.x);
        if (fb > 0.56 && ${mode ? 'false' : 'true'}) { float fc = dot(wxz, rowN); wxz += rowN * (floor(fc / 0.75 + 0.5) * 0.75 - fc); }
        float fx = clamp((wxz.x + uHalf) / uCell, 0.0, uN - 0.001), fz = clamp((wxz.y + uHalf) / uCell, 0.0, uN - 0.001);
        ivec2 ij = ivec2(floor(fx), floor(fz)); float u = fract(fx), v = fract(fz);
        float h00 = cH(ij), h10 = cH(ij + ivec2(1, 0)), h01 = cH(ij + ivec2(0, 1)), h11 = cH(ij + ivec2(1, 1));
        float gy = (u + v <= 1.0) ? h00 + (h10 - h00) * u + (h01 - h00) * v : h11 + (h01 - h11) * (1.0 - u) + (h10 - h11) * (1.0 - v);
        float slope = max(max(abs(h10 - h00), abs(h01 - h00)), abs(h11 - h00)) / uCell;
        float above = gy - uWL, wAs = smoothstep(0.3, 0.7, cls.r), gv = cls.g;
        vec3 ground = uGrass * (1.0 - gm.a) + gm.rgb;
        float fade = 1.0 - smoothstep(uR * 0.7, uR, dist);
        vec3 sc = vec3(0.0); vec3 tint = ground; float flower = 0.0;
        ${mode === 0 ? `
        if (above < -0.25 || wAs > 0.35 || gv > 0.86 || slope > 1.1) { }
        else if (above < 0.8) { if (r1 < 0.6) { sc = vec3(0.45, 1.5 + r2 * 0.9, 0.45); tint = vec3(0.42, 0.44, 0.26); } }                 // reeds at the waterline
        else if (gv > 0.3) { if (r1 < 0.07) { sc = vec3(0.35, 0.3 + r2 * 0.25, 0.35); tint = ground * vec3(0.95, 1.08, 0.8) * 1.1; } }    // weeds in gravel and tracks
        else if (fb > 0.56) { sc = vec3(0.5, 0.32 + r2 * 0.18, 0.5); tint = mix(ground, vec3(0.2, 0.34, 0.1), 0.55); }                     // crop rows
        else if (fb > 0.15) { if (r1 < 0.03) { sc = vec3(0.3, 0.25, 0.3); tint = ground * 1.2; } }                                        // bare soil
        else {                                                                                                                                 // grass and verges
          float bank = 1.0 - smoothstep(2.0, 4.5, above);
          // clumped: a low-frequency density mask gives bare and thick patches; meadows (large patches)
          // carry seed heads and flowers, grazed ground only short tufts
          // drifts 10-30 m across: about 40% of the ground bare, a thin fringe, dense cores
          float dens = vnoise(wxz * 0.055) * 0.75 + vnoise(wxz * 0.16 + 17.0) * 0.25;
          float keep = dens < 0.48 ? 0.0 : dens < 0.58 ? 0.18 : 1.0;
          float meadow = smoothstep(0.52, 0.66, vnoise(wxz * 0.007 + 3.0)) * (1.0 - bank);
          float dry = smoothstep(30.0, 70.0, gy) * 0.6 + (1.0 - keep) * 0.3;
          vec3 tc = mix(vec3(0.98, 1.12, 0.86), vec3(1.16, 1.08, 0.72), dry);
          float shp = fract(r2 * 7.31);
          if (r1 < (0.95 - bank * 0.25) * keep - (keep > 0.5 ? 0.25 * meadow : 0.0)) {
            // mostly broad low clumps (wider than tall), some medium, a few taller; heights vary 2x
            sc = shp < 0.6 ? vec3(0.8 + r2 * 0.5, 0.18 + r2 * 0.18, 0.8 + r2 * 0.45) : shp < 0.88 ? vec3(0.55, 0.3 + r2 * 0.3, 0.55) : vec3(0.4, 0.45 + r2 * 0.35, 0.4);
            tint = ground * tc * (0.95 + 0.2 * fract(r2 * 3.7));             // within ~15% of the ground beneath
          }
          else if (keep > 0.5 && meadow > 0.2 && fract(r2 * 13.1) < 0.6 * meadow) { sc = vec3(0.55, 0.7 + r2 * 0.5, 0.55); tint = ground * vec3(1.35, 1.25, 0.8) * 1.15; }   // seed heads
          else if (keep > 0.5 && meadow > 0.2) { sc = vec3(0.28, 0.3 + r2 * 0.2, 0.28); tint = ground * 1.1; flower = 1.0 + floor(r2 * 3.0); }
          if (bank > 0.5) tint = mix(tint, vec3(0.42, 0.4, 0.28), 0.4);
        }` : `
        float loose = smoothstep(0.3, 0.45, gv) * (1.0 - smoothstep(0.86, 0.95, gv)) * (1.0 - wAs);
        float bankP = (1.0 - smoothstep(1.0, 4.0, above)) * step(-0.3, above);
        float p = max(loose * 0.9, bankP * 0.7) + 0.04;
        if (r1 < p && slope < 1.4 && above > -0.3) { float s = 0.06 + r2 * r2 * 0.22 * (1.0 + bankP); sc = vec3(s * (0.8 + r1), s, s * (1.2 - r1 * 0.4)); tint = mix(ground, vec3(0.34, 0.33, 0.31), 0.4) * (0.7 + 0.45 * fract(r2 * 7.3)); }`}
        sc *= fade;
        float ca = cos(r2 * 6.2832 + r1 * 3.0), sa = sin(r2 * 6.2832 + r1 * 3.0);
        vec3 lp = position * sc; lp = vec3(ca * lp.x - sa * lp.z, lp.y, sa * lp.x + ca * lp.z);
        ${mode === 0 ? 'float bend = lp.y * lp.y; float ph = uTime * 2.1 + wxz.x * 0.21 + wxz.y * 0.17; lp.xz += (uWind * (0.6 + 0.4 * sin(ph)) * 0.035 + vec2(sin(ph * 1.7), cos(ph * 1.3)) * 0.02) * bend;' : ''}
        vec3 transformed = vec3(wxz.x, gy - 0.04, wxz.y) + lp;
        vTint = tint * (1.0 - uNight * 0.2);
        ${mode === 0 ? 'if (flower > 0.5 && position.y > 0.8) vTint = flower < 1.5 ? vec3(0.85, 0.82, 0.7) : flower < 2.5 ? vec3(0.8, 0.66, 0.16) : vec3(0.5, 0.36, 0.62);' : ''}`)
;
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vTint;').replace('#include <color_fragment>', '#include <color_fragment>\n  diffuseColor.rgb *= vTint;');
      sh.vertexShader = sh.vertexShader
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n  objectNormal = normalize(objectNormal + vec3(0.0, 0.6, 0.0));');
    };
    m.customProgramCacheKey = () => 'clutter-3-' + mode;
    const mesh = new THREE.Mesh(ig, m); mesh.frustumCulled = false; mesh.name = mode ? 'clutter-pebbles' : 'clutter-grass';
    mesh.userData.noShadow = true; mesh.userData.full = count; mesh.receiveShadow = true;
    owned.push(m, ig);
    group.add(mesh);
    return mesh;
  }
  const tuft = tuftGeometry(), peb = pebbleGeometry(); owned.push(tuft, peb);
  const grass = make(tuft, 7400, 0), pebbles = make(peb, 4200, 1);

  function update(dt, mood, time) {
    const cam = game.camera; if (!cam) return;
    U.uCam.value.copy(cam.position);
    U.uTime.value = time || 0;
    U.uNight.value = mood ? mood.night : 0;
    const gw = game.world && game.world.wind, wv = mood && mood.windVec;
    if (gw && gw.lengthSq() > 0) U.uWind.value.set(gw.x, gw.z); else if (wv) U.uWind.value.set(wv.x, wv.z);
    const low = game.settings?.quality === 'low', k = low ? 0.5 : 1;
    grass.geometry.instanceCount = Math.floor(grass.userData.full * k); pebbles.geometry.instanceCount = Math.floor(pebbles.userData.full * k);
    // high above the ground the clutter is invisible: skip it
    const show = cam.position.y - Math.max(WATER_LEVEL, heightAt(cam.position.x, cam.position.z)) < 120;
    group.visible = show;
  }
  function dispose() { owned.forEach(o => o.dispose()); group.removeFromParent(); }
  return { group, update, dispose };
}
