// Renders the height field from terrain.js with the same triangulation heightAt() uses.
// Colour comes from three layers: vertex colours (grass / rock / snow by height and slope), the big
// painted ground map (fields, roads, yards... alpha-blended on top) and, on detailed themes, a tiling
// noise texture that breaks up flat areas when flying low.
import * as THREE from 'three';
import { hash2, smoothstep } from '../core/math.js';
import { LAYOUT } from './layout.js';
import { heights, GRID_N, GRID_V, WATER_LEVEL } from './terrain.js';
import { MACRO_EXT } from './groundMap.js';
import { FIELD } from './plan.js';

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
    material.userData.nearK = { value: 1 };        // 0.6 on low quality
    material.onBeforeCompile = sh => {
      sh.uniforms.gMacro = { value: tex.macro };
      sh.uniforms.gDetail = { value: tex.detail ? tex.detail.noise : null };
      sh.uniforms.gAmt = { value: tex.detail ? amt : 0 };
      sh.uniforms.gCloud = material.userData.cloud;      // drifting cloud shadows: offset xz, strength
      sh.uniforms.gRock = { value: new THREE.Color(theme.rock) };
      sh.uniforms.gWet = { value: WATER_LEVEL };
      sh.uniforms.gClass = { value: tex.macro.userData?.classMap || null };
      sh.uniforms.gHasClass = { value: tex.macro.userData?.classMap && tex.detail ? 1 : 0 };
      sh.uniforms.gFieldCS = { value: new THREE.Vector2(FIELD.c, FIELD.s) };
      sh.uniforms.gNearK = material.userData.nearK;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 gWPos; varying vec3 gWN;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n  gWPos = (modelMatrix * vec4(transformed, 1.0)).xyz; gWN = normalize(mat3(modelMatrix) * objectNormal);');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D gMacro; uniform sampler2D gDetail; uniform float gAmt; uniform vec3 gCloud; uniform vec3 gRock; uniform float gWet; varying vec3 gWPos; varying vec3 gWN;\nuniform sampler2D gClass; uniform float gHasClass; uniform vec2 gFieldCS; uniform float gNearK;')
        .replace('#include <color_fragment>', `#include <color_fragment>
        float gH = 0.0, gHk = 0.0;     // close-range relief (bumps the normal below)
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
            // ---- open hill variation (unpainted grass only): bracken drifts, pale dry crests, exposed soil
            //      scars on steeper faces and sheep tracks contouring the slopes
            {
              vec4 gCo = texture2D(gClass, gUv);
              float gOpen = mix(1.0 - gM.a, 1.0 - smoothstep(0.08, 0.25, max(gCo.r, max(gCo.g, gCo.b))), gHasClass) * (1.0 - gRk) * step(1.5, gWPos.y - ${WATER_LEVEL.toFixed(2)}), gS = 1.0 - normalize(gWN).y;
              if (gOpen > 0.01) {
                float gBrN = gL.r * 0.45 + gMid.b * 0.55 + (texture2D(gDetail, gWPos.xz * 0.006 + 0.61).g - 0.5) * 0.5;
                float gBr = smoothstep(0.56, 0.62, gBrN + gF.g * 0.12 * (1.0 - smoothstep(40.0, 160.0, gDist))) * smoothstep(0.0, 0.04, gS + 0.02);
                diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.95, 0.5, 0.28) * (0.8 + 0.3 * gF.r), gBr * 0.9 * gOpen);   // rust-brown bracken, well darker than grass
                float gCrest = smoothstep(12.0, 50.0, gWPos.y) * (1.0 - smoothstep(0.04, 0.14, gS)) * smoothstep(0.4, 0.6, gL.g + 0.2);
                diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.18, 1.1, 0.8), gCrest * 0.5 * gOpen);
                float gScar = smoothstep(0.09, 0.17, gS) * smoothstep(0.6, 0.72, gMid.r + (gF.g - 0.5) * 0.3 * (1.0 - smoothstep(60.0, 200.0, gDist)));
                diffuseColor.rgb = mix(diffuseColor.rgb, gRock * vec3(0.86, 0.74, 0.6) * (0.8 + 0.4 * gF.b), gScar * 0.75 * gOpen);
                float gTr = abs(fract(gWPos.y * 0.33 + (gMid.r - 0.5) * 1.4) - 0.5);
                float gTrack = (1.0 - smoothstep(0.012, 0.035, gTr)) * smoothstep(0.05, 0.1, gS) * (1.0 - smoothstep(0.32, 0.45, gS)) * smoothstep(0.45, 0.6, gL.g + gMid.g * 0.4) * (1.0 - smoothstep(120.0, 320.0, gDist));
                diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.1, 0.95, 0.75), gTrack * 0.6 * gOpen);
              }
            }
            // ---- close-range detail (about 1.5 m tiling) chosen per ground class; full inside 40 m, gone by 140 m
            float gNear = (1.0 - smoothstep(40.0, 140.0 * gNearK, gDist)) * gHasClass;
            // a 60 m macro variation that breaks up any tiling
            { vec2 gq = mat2(0.8, -0.6, 0.6, 0.8) * gWPos.xz; diffuseColor.rgb *= 1.0 + (texture2D(gDetail, gq * 0.0166 + 0.13).b - 0.5) * 0.32 * gAmt; }
            if (gNear > 0.001) {
              vec4 gC = texture2D(gClass, gUv);
              vec2 p = gWPos.xz;
              float n1 = texture2D(gDetail, p * 0.667).r, n2 = texture2D(gDetail, p * 2.13 + 0.31).r, n3 = texture2D(gDetail, p * 0.21 + 0.7).g;
              float flatG = smoothstep(0.82, 0.95, normalize(gWN).y);
              float wAs = smoothstep(0.3, 0.7, gC.r);
              float wCob = smoothstep(0.9, 0.98, gC.g), wGrv = smoothstep(0.62, 0.74, gC.g) * (1.0 - wCob), wDirt = smoothstep(0.35, 0.48, gC.g) * (1.0 - smoothstep(0.6, 0.72, gC.g));
              float wF = smoothstep(0.12, 0.2, gC.b) * (1.0 - wAs);
              float gw = gWPos.y - gWet, wBank = (1.0 - smoothstep(2.5, 5.5, gw)) * step(-0.6, gw) * (1.0 - wAs);
              float wGr = clamp(1.0 - wAs - wCob - wGrv - wDirt - wF - wBank, 0.0, 1.0) * flatG;
              vec3 m = vec3(1.0); float h = 0.0;
              // grass: blade-scale streaks and dry or lush tufts
              float bl = texture2D(gDetail, vec2(p.x * 4.3, p.y * 1.3) + 0.17).r * 0.5 + texture2D(gDetail, vec2(p.x * 1.2, p.y * 4.1) + 0.53).r * 0.5;
              vec3 mGr = vec3(0.74 + 0.5 * bl) * mix(vec3(1.0), vec3(1.12, 1.06, 0.78), smoothstep(0.45, 0.7, n3)) * (0.9 + 0.2 * n1);
              m = mix(m, mGr, wGr); h += wGr * (bl * 0.7 + n2 * 0.3);
              // asphalt: fine grain, pale aggregate, tar seams
              float agg = smoothstep(0.66, 0.74, n2);
              vec3 mAs = vec3(0.86 + 0.18 * n1) * (1.0 + agg * 0.28) * (1.0 - 0.25 * smoothstep(0.62, 0.66, n3) * (1.0 - smoothstep(0.66, 0.7, n3)));
              m = mix(m, mAs, wAs); h += wAs * (n2 * 0.25 + agg * 0.2);
              // cobbles: offset rows of rounded setts
              vec2 cq = p / 0.3; cq.x += floor(cq.y) * 0.5; vec2 cf = fract(cq) - 0.5; float cid = fract(sin(dot(floor(cq), vec2(12.9, 78.2))) * 43758.5);
              float settAA = 1.0 - smoothstep(0.35, 0.9, max(fwidth(p.x), fwidth(p.y)) / 0.3);
              float sett = mix(0.62, 1.0 - smoothstep(0.3, 0.47, length(cf * vec2(1.0, 1.2))), settAA);
              m = mix(m, vec3(0.55 + 0.5 * sett * (0.75 + 0.5 * cid)) * (0.9 + 0.2 * n1), wCob); h += wCob * sett;
              // gravel: pebbles of mixed tone
              float peb = smoothstep(0.52, 0.6, n2), pebT = texture2D(gDetail, p * 3.3 + 0.9).g;
              vec3 mGv = vec3(0.72 + 0.45 * peb * (0.6 + 0.8 * pebT)) * mix(vec3(1.0), vec3(1.06, 1.0, 0.9), n1);
              m = mix(m, mGv, wGrv); h += wGrv * peb;
              // packed dirt track
              m = mix(m, vec3(0.8 + 0.3 * n1) * (0.92 + 0.16 * n2), wDirt); h += wDirt * (n1 * 0.6 + n2 * 0.4);
              // fields: furrows along the parcel's row direction, clods on the ridges
              float fb = gC.b, dir1 = (fb > 0.35 && fb < 0.56) || fb > 0.82 ? 1.0 : 0.0, crop = step(0.56, fb);
              float fc = dir1 > 0.5 ? dot(p, vec2(gFieldCS.x, gFieldCS.y)) : dot(p, vec2(-gFieldCS.y, gFieldCS.x));
              float rowAA = 1.0 - smoothstep(0.9, 2.2, fwidth(fc * 8.38));   // rows thinner than a pixel fade to their average instead of shimmering
              float ridge = mix(0.5, 0.5 + 0.5 * sin(fc * 8.38 + (n1 - 0.5) * 1.6), rowAA), clod = smoothstep(0.55, 0.7, n2);
              vec3 mF = vec3(0.7 + 0.32 * ridge + 0.14 * clod) * mix(vec3(1.0), vec3(0.92, 1.04, 0.86), crop * (1.0 - ridge));
              m = mix(m, mF, wF); h += wF * (ridge * 0.9 + clod * 0.3);
              // banks: rippled sand above the water, dark smooth mud at the waterline
              float rip = 0.5 + 0.5 * sin(dot(p, vec2(0.83, 0.55)) * 5.1 + n1 * 4.0), mud = 1.0 - smoothstep(0.3, 1.4, gw);
              vec3 mB = mix(vec3(0.86 + 0.18 * rip + 0.12 * peb), vec3(0.62 + 0.1 * n1), mud);
              m = mix(m, mB, wBank); h += wBank * mix(rip * 0.4 + peb * 0.5, 0.1, mud);
              diffuseColor.rgb *= mix(vec3(1.0), m, gNear * min(1.0, gAmt * 1.4));
              gH = h; gHk = gNear * (0.22 + 0.25 * wCob + 0.2 * wF + 0.1 * wGrv);
            }
            // drifting cloud shadows (moved by scenery.update with the wind)
            { float cA = texture2D(gDetail, (gWPos.xz + gCloud.xy) * 0.0009).g, cB = texture2D(gDetail, (gWPos.xz + gCloud.xy * 0.8) * 0.0021 + 0.31).b;
              diffuseColor.rgb *= 1.0 - gCloud.z * smoothstep(0.48, 0.62, cA * 0.7 + cB * 0.3); }
            // a damp dark band just above the waterline
            float gW = gWPos.y - gWet;
            diffuseColor.rgb *= 1.0 - 0.32 * (1.0 - smoothstep(0.0, 0.9, gW)) * step(-0.5, gW);
          }
        }`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {   // bump the shading normal with the close-range relief (perturbNormalArb with a procedural height)
          vec3 gSx = dFdx(-vViewPosition), gSy = dFdy(-vViewPosition), gR1 = cross(gSy, normal), gR2 = cross(normal, gSx);
          float gDet = dot(gSx, gR1); vec2 gDh = vec2(dFdx(gH), dFdy(gH)) * gHk;
          vec3 gGrad = sign(gDet) * (gDh.x * gR1 + gDh.y * gR2);
          if (gHk > 0.0) normal = normalize(abs(gDet) * normal - gGrad);
        }`);
    };
    material.customProgramCacheKey = () => 'terrain-macro-4';
  }
  const mesh = new THREE.Mesh(geo, material);
  mesh.name = 'terrain';
  mesh.matrixAutoUpdate = false;
  return mesh;
}
