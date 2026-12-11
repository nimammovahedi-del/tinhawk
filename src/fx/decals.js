// Ground and water decals: scorch marks that slowly fade, expanding ripple rings and foam on water.
// One InstancedMesh of flat quads; kind / age / seed travel in instanceColor. No allocations per frame.
import * as THREE from 'three';

export const DECAL = { SCORCH: 0, RIPPLE: 1, FOAM: 2, CRATER: 3 };

export function createDecals(n = 144, nPersist = 48) {
  // two rings in one mesh: [0, nPersist) holds scorches / craters, the rest holds short-lived ripples and foam,
  // so rain ripples and rotor-wash foam never recycle a scorch
  const geo = new THREE.PlaneGeometry(1, 1); geo.rotateX(-Math.PI / 2);
  const uniforms = { fogColor: { value: new THREE.Color() }, fogNear: { value: 1e8 }, fogFar: { value: 2e8 }, uDark: { value: new THREE.Color('#0d0b0a') }, uFoam: { value: new THREE.Color('#d8dcd8') } };
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    vertexShader: `varying vec2 vUv; varying vec3 vD; varying float vDepth;
      void main(){ vUv = uv; vD = instanceColor; vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0); vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 fogColor, uDark, uFoam; uniform float fogNear, fogFar; varying vec2 vUv; varying vec3 vD; varying float vDepth;
      float h21(vec2 p){ p = fract(p * vec2(233.34, 851.73)); p += dot(p, p + 23.45); return fract(p.x * p.y); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }
      void main(){
        vec2 q = vUv - 0.5; float r = length(q) * 2.0; float kind = vD.x, t = vD.y, sd = vD.z * 50.0;
        vec3 col; float a;
        if (kind < 0.5 || kind > 2.5) {        // scorch / crater: ragged dark blotch, burnt rays
          float ang = atan(q.y, q.x);
          float n = vn(q * 6.0 + sd) * 0.6 + vn(q * 15.0 - sd) * 0.4;
          float rays = vn(vec2(ang * 3.0, sd)) * 0.35;
          float m = 1.0 - smoothstep(0.35, 1.0, r + (n - 0.5) * 0.5 - rays * (1.0 - r));
          col = uDark * (0.6 + n * 0.8);
          if (kind > 2.5) col *= 0.7 + 0.5 * smoothstep(0.25, 0.55, r);
          a = m * 0.88 * (1.0 - smoothstep(0.6, 1.0, t));
        } else if (kind < 1.5) {                // ripple: expanding ring that thins and fades
          float w = 0.08 + 0.1 * t;
          a = (1.0 - smoothstep(0.0, w, abs(r - (0.25 + 0.7 * t)))) * (1.0 - t) * 0.32;
          a += (1.0 - smoothstep(0.0, w, abs(r - (0.1 + 0.6 * t)))) * (1.0 - t) * 0.18;
          col = uFoam;
        } else {                                // foam patch
          float n = vn(q * 9.0 + sd);
          a = (1.0 - smoothstep(0.3, 1.0, r)) * smoothstep(0.35, 0.7, n + (1.0 - t) * 0.3) * (1.0 - t) * 0.8;
          col = uFoam;
        }
        float f = smoothstep(fogNear, fogFar, vDepth);
        gl_FragColor = vec4(mix(col, fogColor, f), a);
        if (a < 0.003) discard;
      }`,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, n);
  mesh.frustumCulled = false; mesh.renderOrder = 1; mesh.count = 0;
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  const D = { mesh, uniforms, n,
    x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), size: new Float32Array(n), grow: new Float32Array(n),
    age: new Float32Array(n), life: new Float32Array(n), kind: new Uint8Array(n), seed: new Float32Array(n), rot: new Float32Array(n), cP: 0, cT: 0 };
  D.life.fill(0);
  const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);

  /** kind DECAL.*, size metres, life seconds, grow: final size multiplier. */
  D.add = (kind, x, y, z, size, life, grow = 1) => {
    let i;
    if (kind === DECAL.SCORCH || kind === DECAL.CRATER) { i = D.cP; D.cP = (D.cP + 1) % nPersist; }
    else { i = nPersist + D.cT; D.cT = (D.cT + 1) % (n - nPersist); }
    D.x[i] = x; D.y[i] = y + (kind === DECAL.RIPPLE || kind === DECAL.FOAM ? 0.06 : 0.12); D.z[i] = z; D.size[i] = size; D.grow[i] = grow;
    D.age[i] = 0; D.life[i] = life; D.kind[i] = kind; D.seed[i] = Math.random(); D.rot[i] = Math.random() * 6.283;
    return i;
  };
  D.clear = () => { D.life.fill(0); mesh.count = 0; };
  D.update = (dt, fog) => {
    if (fog) { uniforms.fogColor.value.copy(fog.color); uniforms.fogNear.value = fog.near; uniforms.fogFar.value = fog.far; }
    const ca = mesh.instanceColor.array;
    let k = 0;
    for (let i = 0; i < n; i++) {
      if (D.life[i] <= 0) continue;
      D.age[i] += dt;
      if (D.age[i] >= D.life[i]) { D.life[i] = 0; continue; }
      const t = D.age[i] / D.life[i];
      const s = D.size[i] * (1 + (D.grow[i] - 1) * (1 - (1 - t) * (1 - t)));
      _q.setFromAxisAngle(_up, D.rot[i]);
      mesh.setMatrixAt(k, _m.compose(_p.set(D.x[i], D.y[i], D.z[i]), _q, _s.set(s, 1, s)));
      ca[k * 3] = D.kind[i]; ca[k * 3 + 1] = t; ca[k * 3 + 2] = D.seed[i];
      k++;
    }
    mesh.count = k;
    if (k) { mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true; }
  };
  return D;
}
