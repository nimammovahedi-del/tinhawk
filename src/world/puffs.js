// Soft, camera-facing puffs (smoke, steam): one draw call per pool, radial alpha, fogged, no
// per-frame allocation. set(i, x, y, z, radius, alpha) then commit(n) once per frame.
import * as THREE from 'three';

const vert = `
attribute vec4 aPuff;     // xyz centre, w radius
attribute float aAlpha;
varying vec2 vUv; varying float vA;
#include <fog_pars_vertex>
void main() {
  vUv = position.xy; vA = aAlpha;
  vec4 mvPosition = viewMatrix * vec4(aPuff.xyz, 1.0);
  float a = aPuff.x * 0.37 + aPuff.z * 0.11;            // a fixed per-puff spin so the lumps differ
  mat2 r = mat2(cos(a), -sin(a), sin(a), cos(a));
  mvPosition.xy += r * position.xy * aPuff.w;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const frag = `
uniform vec3 uColor; uniform float uOpacity;
varying vec2 vUv; varying float vA;
#include <fog_pars_fragment>
float h(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
void main() {
  float r = length(vUv);
  float lump = n2(vUv * 2.6 + 3.1) * 0.5 + n2(vUv * 5.3) * 0.25;
  float a = 1.0 - smoothstep(0.25 + lump * 0.35, 1.0, r);
  if (a <= 0.003) discard;
  vec3 c = uColor * (0.82 + 0.3 * lump + 0.12 * vUv.y);
  gl_FragColor = vec4(c, a * vA * uOpacity);
  #include <fog_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export function createPuffs(max, { color = '#888888', opacity = 0.25, name = 'puffs', additive = false } = {}) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const puff = new Float32Array(max * 4), alpha = new Float32Array(max);
  const aP = new THREE.InstancedBufferAttribute(puff, 4), aA = new THREE.InstancedBufferAttribute(alpha, 1);
  aP.setUsage(THREE.DynamicDrawUsage); aA.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('aPuff', aP); g.setAttribute('aAlpha', aA);
  g.instanceCount = 0;
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uColor: { value: new THREE.Color(color) }, uOpacity: { value: opacity } }]);
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: vert, fragmentShader: frag, transparent: true, depthWrite: false, fog: true, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending });
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false; mesh.name = name; mesh.userData.noShadow = true; mesh.renderOrder = 2;
  const base = new THREE.Color(color);
  return {
    mesh, material, uniforms, base, max,
    set(i, x, y, z, r, a) { const k = i * 4; puff[k] = x; puff[k + 1] = y; puff[k + 2] = z; puff[k + 3] = r; alpha[i] = a; },
    commit(n) { g.instanceCount = n; aP.needsUpdate = true; aA.needsUpdate = true; },
    /** tint toward the fog colour and darken at night; extra = optional warm light added */
    light(mood, fogMix = 0.3, nightDark = 0.75, extra = null) {
      if (!mood) return;
      uniforms.uColor.value.copy(base).multiplyScalar(1 - (mood.night || 0) * nightDark);
      if (mood.fog) uniforms.uColor.value.lerp(mood.fog, fogMix);
      if (extra) uniforms.uColor.value.add(extra);
    },
    dispose() { g.dispose(); material.dispose(); },
  };
}

/** Light-beam material for an open cone whose apex is at the origin and which opens along +Z:
 *  brightness falls off along the length and toward the grazing edges; additive, fogged. */
export function createBeamMaterial(color = '#fff0d0', length = 120, opacity = 0.12) {
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uColor: { value: new THREE.Color(color) }, uLen: { value: length }, uOpacity: { value: opacity } }]);
  return new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: true,
    vertexShader: `varying float vAlong; varying vec3 vN; varying vec3 vV;
      uniform float uLen;
      #include <fog_pars_vertex>
      void main() { vAlong = position.z / uLen; vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal); vV = normalize(-mvPosition.xyz);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `uniform vec3 uColor; uniform float uOpacity; varying float vAlong; varying vec3 vN; varying vec3 vV;
      #include <fog_pars_fragment>
      void main() { float f = abs(dot(normalize(vN), normalize(vV)));
        float a = pow(clamp(1.0 - vAlong, 0.0, 1.0), 1.6) * smoothstep(0.0, 0.06, vAlong) * pow(f, 1.4);
        gl_FragColor = vec4(uColor * a * uOpacity, 1.0);
        #include <fog_fragment>
        #ifdef USE_FOG
          gl_FragColor.rgb = uColor * a * uOpacity * (1.0 - fogFactor);   // additive: fade out, never add fog colour
        #endif
        #include <colorspace_fragment>
      }`,
  });
}
