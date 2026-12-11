// Renders the height field from terrain.js with the same triangulation heightAt() uses.
// Colour comes from three layers: vertex colours (grass / rock / snow by height and slope), the big
// painted ground map (fields, roads, yards... alpha-blended on top) and, on detailed themes, a tiling
// noise texture that breaks up flat areas when flying low.
import * as THREE from 'three';
import { hash2, smoothstep } from '../core/math.js';
import { LAYOUT } from './layout.js';
import { heights, GRID_N, GRID_V, WATER_LEVEL } from './terrain.js';
import { MACRO_EXT } from './groundMap.js';

/**
 * @param theme   active theme
 * @param mat     material factory (createMaterials)
 * @param tex     optional { macro, detail: { noise, normal } }
 */
export function buildTerrainMesh(theme, mat, tex = {}) {
  const HALF = LAYOUT.worldHalf, CELL = LAYOUT.cell;
  const cg0 = new THREE.Color(theme.grass[0]), cg1 = new THREE.Color(theme.grass[1]), cr = new THREE.Color(theme.rock), cs = new THREE.Color(theme.snow);
  const c = new THREE.Color();
  const colorAt = (x, y, z, slope) => {
    const j = (hash2(x | 0, z | 0) - 0.5);
    c.copy(cg0).lerp(cg1, smoothstep(3, 70, y + j * 16));
    c.lerp(cr, Math.max(smoothstep(120, 210, y + j * 30), smoothstep(0.55, 0.9, slope)));
    c.lerp(cs, smoothstep(300, 380, y + j * 40) * (1 - smoothstep(0.7, 1.1, slope) * 0.6));
    const k = 1 + (hash2((x * 3) | 0, (z * 3) | 0) - 0.5) * 0.07;
    c.multiplyScalar(k);
    return c;
  };
  const vx = i => -HALF + i * CELL, hAt = (i, j) => heights[j * GRID_V + i];
  const UVS = 1 / 9;    // detail normal map tiles every 9 m
  let geo;
  if (theme.flat) {
    // non-indexed: one flat colour per triangle
    const tris = GRID_N * GRID_N * 2, pos = new Float32Array(tris * 9), col = new Float32Array(tris * 9);
    let o = 0;
    const tri = (i0, j0, i1, j1, i2, j2) => {
      const x0 = vx(i0), z0 = vx(j0), y0 = hAt(i0, j0), x1 = vx(i1), z1 = vx(j1), y1 = hAt(i1, j1), x2 = vx(i2), z2 = vx(j2), y2 = hAt(i2, j2);
      const slope = (Math.max(y0, y1, y2) - Math.min(y0, y1, y2)) / CELL;
      colorAt((x0 + x1 + x2) / 3, (y0 + y1 + y2) / 3, (z0 + z1 + z2) / 3, slope);
      pos[o] = x0; pos[o + 1] = y0; pos[o + 2] = z0; pos[o + 3] = x1; pos[o + 4] = y1; pos[o + 5] = z1; pos[o + 6] = x2; pos[o + 7] = y2; pos[o + 8] = z2;
      for (let k = 0; k < 9; k += 3) { col[o + k] = c.r; col[o + k + 1] = c.g; col[o + k + 2] = c.b; }
      o += 9;
    };
    for (let j = 0; j < GRID_N; j++) for (let i = 0; i < GRID_N; i++) { tri(i, j, i, j + 1, i + 1, j); tri(i + 1, j, i, j + 1, i + 1, j + 1); }
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  } else {
    const pos = new Float32Array(GRID_V * GRID_V * 3), col = new Float32Array(GRID_V * GRID_V * 3), uv = new Float32Array(GRID_V * GRID_V * 2), idx = new Uint32Array(GRID_N * GRID_N * 6);
    for (let j = 0; j < GRID_V; j++) for (let i = 0; i < GRID_V; i++) {
      const n = j * GRID_V + i, o = n * 3, y = hAt(i, j);
      const slope = Math.max(Math.abs(hAt(Math.min(i + 1, GRID_N), j) - y), Math.abs(hAt(i, Math.min(j + 1, GRID_N)) - y)) / CELL;
      pos[o] = vx(i); pos[o + 1] = y; pos[o + 2] = vx(j);
      uv[n * 2] = vx(i) * UVS; uv[n * 2 + 1] = vx(j) * UVS;
      colorAt(vx(i), y, vx(j), slope); col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b;
    }
    let o = 0;
    for (let j = 0; j < GRID_N; j++) for (let i = 0; i < GRID_N; i++) {
      const a = j * GRID_V + i, b = a + 1, d = a + GRID_V, e = d + 1;
      idx[o++] = a; idx[o++] = d; idx[o++] = b; idx[o++] = b; idx[o++] = d; idx[o++] = e;
    }
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const material = mat('#ffffff', { vc: true, plain: true }).clone();
  const amt = theme.detail || 0;
  if (tex.detail && amt > 0 && !theme.flat && !theme.toon) {
    material.normalMap = tex.detail.normal;
    material.normalScale = new THREE.Vector2(0.55 * amt, 0.55 * amt);
  }
  if (tex.macro) {
    material.userData.cloud = { value: new THREE.Vector3(0, 0, 0) };
    material.onBeforeCompile = sh => {
      sh.uniforms.gMacro = { value: tex.macro };
      sh.uniforms.gDetail = { value: tex.detail ? tex.detail.noise : null };
      sh.uniforms.gAmt = { value: tex.detail ? amt : 0 };
      sh.uniforms.gCloud = material.userData.cloud;      // drifting cloud shadows: offset xz, strength
      sh.uniforms.gRock = { value: new THREE.Color(theme.rock) };
      sh.uniforms.gWet = { value: WATER_LEVEL };
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 gWPos; varying vec3 gWN;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n  gWPos = (modelMatrix * vec4(transformed, 1.0)).xyz; gWN = normalize(mat3(modelMatrix) * objectNormal);');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D gMacro; uniform sampler2D gDetail; uniform float gAmt; uniform vec3 gCloud; uniform vec3 gRock; uniform float gWet; varying vec3 gWPos; varying vec3 gWN;')
        .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec2 gUv = gWPos.xz / ${(MACRO_EXT * 2).toFixed(1)} + 0.5;
          vec4 gM = texture2D(gMacro, gUv);
          gM *= step(0.0, gUv.x) * step(gUv.x, 1.0) * step(0.0, gUv.y) * step(gUv.y, 1.0);
          diffuseColor.rgb = diffuseColor.rgb * (1.0 - gM.a) + gM.rgb;
          if (gAmt > 0.0) {
            float gDist = length(gWPos - cameraPosition);
            vec3 gF = texture2D(gDetail, gWPos.xz * 0.083).rgb;
            vec3 gMid = texture2D(gDetail, gWPos.xz * 0.0137).rgb;
            vec3 gL = texture2D(gDetail, gWPos.xz * 0.0023).rgb;
            float gN = (gF.r - 0.5) * 1.25 * (1.0 - smoothstep(50.0, 380.0, gDist)) + (gMid.g - 0.5) * 1.0 + (gL.b - 0.5) * 0.9;
            diffuseColor.rgb *= 1.0 + gN * gAmt;
            float gDry = clamp((gL.g - 0.45) * 3.0, 0.0, 1.0) * 0.4 * gAmt * (1.0 - gM.a * 0.7);
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.14, 1.03, 0.82), gDry);
            // stone on steep ground: triplanar grain, strata bands and dark joints (gorge walls, massif, rim)
            vec3 gNa = abs(normalize(gWN));
            float gRk = smoothstep(0.2, 0.4, 1.0 - gNa.y);
            if (gRk > 0.0) {
              vec2 gPu = gNa.x > gNa.z ? gWPos.zy : gWPos.xy;
              vec3 gT1 = texture2D(gDetail, gPu * 0.045).rgb, gT2 = texture2D(gDetail, gPu * 0.012 + 0.37).rgb;
              float gStr = sin(gWPos.y * 0.85 + (gT2.g - 0.5) * 10.0 + (gT1.b - 0.5) * 3.0);
              float gJoint = smoothstep(0.86, 0.99, abs(sin(gPu.x * 0.21 + (gT2.r - 0.5) * 7.0)));
              vec3 gRc = gRock * (0.66 + 0.62 * gT1.r + 0.3 * (gT2.b - 0.5)) * (0.86 + 0.2 * gStr) * (1.0 - 0.35 * gJoint);
              gRc = mix(gRc, gRc * vec3(1.08, 1.0, 0.86), clamp((gT2.g - 0.5) * 2.5, 0.0, 1.0));     // iron staining
              diffuseColor.rgb = mix(diffuseColor.rgb, gRc, gRk * (1.0 - gM.a * 0.6));
            }
            // drifting cloud shadows (moved by scenery.update with the wind)
            { float cA = texture2D(gDetail, (gWPos.xz + gCloud.xy) * 0.0009).g, cB = texture2D(gDetail, (gWPos.xz + gCloud.xy * 0.8) * 0.0021 + 0.31).b;
              diffuseColor.rgb *= 1.0 - gCloud.z * smoothstep(0.48, 0.62, cA * 0.7 + cB * 0.3); }
            // a damp dark band just above the waterline
            float gW = gWPos.y - gWet;
            diffuseColor.rgb *= 1.0 - 0.32 * (1.0 - smoothstep(0.0, 0.9, gW)) * step(-0.5, gW);
          }
        }`);
    };
    material.customProgramCacheKey = () => 'terrain-macro-2';
  }
  const mesh = new THREE.Mesh(geo, material);
  mesh.name = 'terrain';
  mesh.matrixAutoUpdate = false;
  return mesh;
}
