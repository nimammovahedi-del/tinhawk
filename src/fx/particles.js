// Pooled camera-facing sprite particles: one instanced quad draw call per pool, procedural shapes
// in the shader (no textures), velocity-stretched streaks built in screen space (sparks, rain, speed
// lines), linear fog applied by hand so additive glows fade instead of brightening in fog.
// Only live particles are packed and uploaded each frame. No allocations per frame.
import * as THREE from 'three';

export const SHAPE = { SMOKE: 0, FIRE: 1, STREAK: 2, GLOW: 3, RING: 4, LEAF: 5, DOT: 6, MIST: 7, CHUNK: 8, CONTACT: 9 };

const VERT = `
  attribute vec4 iPos; attribute vec4 iCol; attribute vec4 iMisc; attribute vec4 iVel;
  uniform vec2 uRes; uniform float uMinPx, uMaxPx; uniform vec2 uNear;
  varying vec2 vUv; varying vec4 vCol; varying float vSeed, vShape, vDepth;
  void main(){
    vec4 mv = modelViewMatrix * vec4(iPos.xyz, 1.0);
    float sz = iPos.w, P11 = projectionMatrix[1][1];
    vec2 q = position.xy;
    vUv = q + 0.5; vCol = iCol; vSeed = iMisc.z; vShape = iMisc.w; vDepth = -mv.z;
    if (mv.z > -0.25) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    // keep tiny far sprites at least uMinPx tall, and fade sprites that are about to fill the lens
    // smoke and fire right at the lens shrink so a close kill streams past instead of filling the frame
    if ((iMisc.w < 1.5 || (iMisc.w > 2.5 && iMisc.w < 3.5)) && iMisc.y <= 0.0) sz *= clamp(-mv.z / 8.0, 0.3, 1.0);
    float pxSize = sz * P11 / -mv.z * uRes.y * 0.5;
    // contact sprites stand in for a model only while the model itself is a few pixels big
    if (iMisc.w > 8.5) vCol.a *= 1.0 - smoothstep(7.0, 16.0, pxSize);
    if (pxSize < uMinPx) { sz *= uMinPx / max(pxSize, 1e-4); }
    else if (pxSize > uMaxPx) { sz *= uMaxPx / pxSize; }
    vCol.a *= smoothstep(uNear.x, uNear.y, -mv.z);
    if (iMisc.y > 0.0) {
      vec3 vel = (viewMatrix * vec4(iVel.xyz, 0.0)).xyz;
      vec4 mvT = mv; mvT.xyz -= vel * iMisc.y;
      mvT.z = min(mvT.z, -0.25);
      vec4 cH = projectionMatrix * mv, cT = projectionMatrix * mvT;
      float aspect = projectionMatrix[1][1] / projectionMatrix[0][0];
      vec2 d = (cH.xy / cH.w - cT.xy / cT.w) * vec2(aspect, 1.0);
      float L = length(d);
      vec2 dir = L > 1e-6 ? d / L : vec2(0.0, 1.0);
      vec2 perp = vec2(dir.y, -dir.x);   // (perp, dir) keeps the quad's winding front-facing
      vec4 c = mix(cT, cH, q.y + 0.5);
      float w = max(sz * P11, 1.6 / uRes.y * c.w * 2.0);
      c.xy += perp * vec2(1.0 / aspect, 1.0) * q.x * w;
      // stretch fades a little as it lengthens (motion blur spreads the same light)
      vCol.a *= clamp(6.0 * sz * P11 / max(L * cH.w, 1e-4) + 0.25, 0.25, 1.0);
      gl_Position = c;
    } else {
      float r = iVel.w, cs = cos(r), sn = sin(r);
      vec2 o = mat2(cs, sn, -sn, cs) * (q * vec2(sz * iMisc.x, sz));
      mv.xy += o;
      gl_Position = projectionMatrix * mv;
    }
  }`;

const FRAG = `
  uniform vec3 fogColor; uniform float fogNear, fogFar, uAdd, uTime, uMinPx, uLight;
  varying vec2 vUv; varying vec4 vCol; varying float vSeed, vShape, vDepth;
  float h21(vec2 p){ p = fract(p * vec2(233.34, 851.73)); p += dot(p, p + 23.45); return fract(p.x * p.y); }
  float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }
  void main(){
    vec2 q = vUv - 0.5; float r = length(q) * 2.0;
    vec3 col = vCol.rgb; float a = vCol.a; float s = vShape;
    if (s < 0.5) {                     // smoke puff: lumpy edge, lit from above
      float n = vn(q * 3.2 + vSeed * 17.0) * 0.6 + vn(q * 7.0 - vSeed * 9.0) * 0.4;
      float m = 1.0 - smoothstep(0.35, 1.0, r + (n - 0.5) * 0.55);
      col *= 0.72 + 0.5 * vUv.y + (n - 0.5) * 0.25;
      a *= m;
    } else if (s < 1.5) {              // fire: hot core, ragged rim
      float n = vn(q * 3.5 + vSeed * 13.0 + vec2(0.0, -uTime * 1.5)) * 0.6 + vn(q * 9.0 - vSeed * 5.0 + vec2(uTime, 0.0)) * 0.4;
      float m = 1.0 - smoothstep(0.1, 0.95, r + (n - 0.5) * 0.9);
      col *= 0.35 + 1.5 * pow(m, 1.5) * (0.6 + n * 0.8);
      a *= m * (0.55 + 0.45 * n);
    } else if (s < 2.5) {              // streak: bright head, fading tail
      float across = 1.0 - smoothstep(0.0, 0.5, abs(q.x));
      a *= across * (0.2 + 0.8 * vUv.y) * smoothstep(0.0, 0.12, vUv.y) * (1.0 - smoothstep(0.92, 1.0, vUv.y));
    } else if (s < 3.5) {              // glow / flash
      a *= exp(-r * r * 4.5) + 0.6 * exp(-r * r * 40.0);
      col *= 1.0 + exp(-r * r * 30.0);
    } else if (s < 4.5) {              // shock ring
      a *= smoothstep(0.4, 0.84, r) * (1.0 - smoothstep(0.84, 1.0, r)) * 0.8;
    } else if (s < 5.5) {              // leaf: pointed oval with a darker vein
      vec2 e = q * vec2(2.4, 1.0);
      float m = 1.0 - smoothstep(0.38, 0.46, length(e) + abs(q.y) * 0.25);
      col *= 0.8 + 0.4 * smoothstep(0.0, 0.08, abs(q.x));
      a *= m;
    } else if (s < 6.5) {              // dot / droplet / grit
      a *= 1.0 - smoothstep(0.45, 1.0, r);
    } else if (s < 7.5) {              // mist bank: very soft, slow internal motion
      float n = vn(q * 2.2 + vSeed * 7.0 + uTime * 0.03) * 0.7 + vn(q * 5.0 + vSeed * 3.0 - uTime * 0.05) * 0.3;
      a *= pow(max(0.0, 1.0 - r), 1.6) * (0.45 + 0.9 * n);
    } else if (s > 8.5) {              // contact: a dark silhouette that keeps a distant enemy visible
      // dark core reads against sky; a pale sky-lit rim reads against dark ground
      float core = 1.0 - smoothstep(0.62, 0.8, r), rim = 1.0 - smoothstep(0.86, 1.0, r);
      col = mix(vec3(0.78, 0.8, 0.8), col, core);
      a *= max(core, rim * 0.5);
    } else {                           // chunky grit with a hard edge
      float n = vn(q * 5.0 + vSeed * 31.0);
      a *= step(r + (n - 0.5) * 0.6, 0.75);
    }
    // sprites with a guaranteed size (halos, contacts) only half-fade in fog so they are not erased
    float f = smoothstep(fogNear, fogFar, vDepth) * (uMinPx > 0.0 ? 0.4 : 1.0);
    if (uAdd > 0.5) {
      // premultiplied: fire also occludes what is behind it (so it stays orange over a bright sky); sparks and glows only add
      float occ = (s > 0.5 && s < 1.5) ? 0.95 : 0.0;
      gl_FragColor = vec4(col * a * (1.0 - f * 0.92), a * occ * (1.0 - f));
    }
    else { col = mix(col * uLight, fogColor, f); gl_FragColor = vec4(col, a); }
    if (gl_FragColor.a < 0.002 && uAdd < 0.5) discard;
    #include <colorspace_fragment>
  }`;

/**
 * A pool of n sprite particles.
 * opts: { add: additive blending, minPx / maxPx: on-screen size clamp in pixels, near: [fade start, fade end] metres,
 *         depthTest (default true), order: renderOrder }
 */
export function createSprites(n, opts = {}) {
  const P = {
    n, count: 0, cursor: 0, stolen: 0,
    x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n),
    vx: new Float32Array(n), vy: new Float32Array(n), vz: new Float32Array(n),
    life: new Float32Array(n), max: new Float32Array(n),
    s0: new Float32Array(n), s1: new Float32Array(n), asp: new Float32Array(n),
    rot: new Float32Array(n), vrot: new Float32Array(n),
    drag: new Float32Array(n), grav: new Float32Array(n), windK: new Float32Array(n),
    r0: new Float32Array(n), g0: new Float32Array(n), b0: new Float32Array(n),
    r1: new Float32Array(n), g1: new Float32Array(n), b1: new Float32Array(n),
    a0: new Float32Array(n), a1: new Float32Array(n), fadeIn: new Float32Array(n),
    shape: new Uint8Array(n), stretch: new Float32Array(n), seed: new Float32Array(n),
    flag: new Uint8Array(n),       // user flags (wash-reactive, floor-collide ...)
    floor: new Float32Array(n),    // y below which the particle stops falling (-1e9 = none)
  };
  P.floor.fill(-1e9);
  const quad = new THREE.InstancedBufferGeometry();
  quad.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
  quad.setIndex([0, 1, 2, 0, 2, 3]);
  const aPos = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const aCol = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const aMisc = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const aVel = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const ATTRS = [aPos, aCol, aMisc, aVel];
  quad.setAttribute('iPos', aPos); quad.setAttribute('iCol', aCol); quad.setAttribute('iMisc', aMisc); quad.setAttribute('iVel', aVel);
  quad.instanceCount = 0;
  const uniforms = {
    fogColor: { value: new THREE.Color('#888888') }, fogNear: { value: 1e8 }, fogFar: { value: 2e8 },
    uAdd: { value: opts.add ? 1 : 0 }, uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1280, 720) },
    uLight: { value: 1 }, uMinPx: { value: opts.minPx || 0 }, uMaxPx: { value: opts.maxPx || 1e5 }, uNear: { value: new THREE.Vector2(...(opts.near || [0.3, 1.2])) },
  };
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, uniforms, transparent: true, depthWrite: false, depthTest: opts.depthTest !== false,
    blending: opts.add ? THREE.CustomBlending : THREE.NormalBlending,
  });
  if (opts.add) { mat.blendSrc = THREE.OneFactor; mat.blendDst = THREE.OneMinusSrcAlphaFactor; mat.blendSrcAlpha = THREE.ZeroFactor; mat.blendDstAlpha = THREE.OneFactor; }
  const mesh = new THREE.Mesh(quad, mat);
  mesh.frustumCulled = false; mesh.renderOrder = opts.order ?? 5;
  P.mesh = mesh; P.uniforms = uniforms;

  /** Allocate a particle (oldest is recycled when full). Returns its index; fill fields with set helpers below. */
  P.spawn = (x, y, z, vx, vy, vz, life, s0, s1, shape) => {
    // ring allocation, but skip a few live slots first so long-lived particles are not cut short
    let i = P.cursor;
    for (let probe = 0; probe < 12 && P.life[i] > 0; probe++) i = (i + 1) % n;
    if (P.life[i] > 0) { i = P.cursor; P.stolen++; }   // a live particle is recycled (pool too small for the load)
    P.cursor = (i + 1) % n;
    P.x[i] = x; P.y[i] = y; P.z[i] = z; P.vx[i] = vx; P.vy[i] = vy; P.vz[i] = vz;
    P.life[i] = P.max[i] = Math.max(0.001, life); P.s0[i] = s0; P.s1[i] = s1; P.shape[i] = shape;
    P.asp[i] = 1; P.rot[i] = Math.random() * 6.283; P.vrot[i] = 0; P.drag[i] = 1; P.grav[i] = 0; P.windK[i] = 0;
    P.r0[i] = P.r1[i] = 1; P.g0[i] = P.g1[i] = 1; P.b0[i] = P.b1[i] = 1; P.a0[i] = 1; P.a1[i] = 0; P.fadeIn[i] = 0.08;
    P.stretch[i] = 0; P.seed[i] = Math.random(); P.flag[i] = 0; P.floor[i] = -1e9;
    return i;
  };
  P.color = (i, c0, c1 = c0, a0 = 1, a1 = 0) => {
    P.r0[i] = c0.r; P.g0[i] = c0.g; P.b0[i] = c0.b; P.r1[i] = c1.r; P.g1[i] = c1.g; P.b1[i] = c1.b; P.a0[i] = a0; P.a1[i] = a1;
  };
  P.motion = (i, drag, grav, windK = 0) => { P.drag[i] = drag; P.grav[i] = grav; P.windK[i] = windK; };
  P.clear = () => { P.life.fill(0); P.count = 0; quad.instanceCount = 0; };

  /**
   * Integrate and pack. wind: Vector3 air velocity, cam: camera (for fog), camVel: Vector3 for relative streaks,
   * hook(i, dt) optional per-particle callback (rotor wash etc.).
   */
  P.update = (dt, wind, camVel, time, hook) => {
    const wx = wind ? wind.x : 0, wy = wind ? wind.y : 0, wz = wind ? wind.z : 0;
    const cvx = camVel ? camVel.x : 0, cvy = camVel ? camVel.y : 0, cvz = camVel ? camVel.z : 0;
    const pa = aPos.array, ca = aCol.array, ma = aMisc.array, va = aVel.array;
    let k = 0;
    for (let i = 0; i < n; i++) {
      if (P.life[i] <= 0) continue;
      P.life[i] -= dt;
      if (P.life[i] <= 0) continue;
      const d = Math.exp(-P.drag[i] * dt), wk = P.windK[i] * (1 - d);
      P.vx[i] = P.vx[i] * d + wx * wk; P.vy[i] = P.vy[i] * d + wy * wk - P.grav[i] * dt; P.vz[i] = P.vz[i] * d + wz * wk;
      if (hook) hook(i, dt);
      P.x[i] += P.vx[i] * dt; P.y[i] += P.vy[i] * dt; P.z[i] += P.vz[i] * dt;
      if (P.y[i] < P.floor[i]) { P.y[i] = P.floor[i]; P.vy[i] = 0; P.vx[i] *= 0.5; P.vz[i] *= 0.5; }
      P.rot[i] += P.vrot[i] * dt;
      const t = 1 - P.life[i] / P.max[i];
      const size = P.s0[i] + (P.s1[i] - P.s0[i]) * Math.sqrt(t);
      let a = P.a0[i] + (P.a1[i] - P.a0[i]) * t;
      const fi = P.fadeIn[i]; if (fi > 0 && t < fi) a *= t / fi;
      if (t > 0.75) a *= (1 - t) * 4;
      const o = k * 4;
      pa[o] = P.x[i]; pa[o + 1] = P.y[i]; pa[o + 2] = P.z[i]; pa[o + 3] = size;
      ca[o] = P.r0[i] + (P.r1[i] - P.r0[i]) * t; ca[o + 1] = P.g0[i] + (P.g1[i] - P.g0[i]) * t; ca[o + 2] = P.b0[i] + (P.b1[i] - P.b0[i]) * t; ca[o + 3] = a;
      ma[o] = P.asp[i]; ma[o + 1] = P.stretch[i]; ma[o + 2] = P.seed[i]; ma[o + 3] = P.shape[i];
      va[o] = P.vx[i] - cvx; va[o + 1] = P.vy[i] - cvy; va[o + 2] = P.vz[i] - cvz; va[o + 3] = P.rot[i];
      k++;
    }
    P.count = k; quad.instanceCount = k;
    if (k) {
      for (let ai = 0; ai < 4; ai++) { const at = ATTRS[ai]; at.clearUpdateRanges(); at.addUpdateRange(0, k * 4); at.needsUpdate = true; }
    }
    uniforms.uTime.value = time;
  };
  /**
   * Direct mode (for pools that are rebuilt every frame, like light halos): call put() for each sprite,
   * then finish(time). Do not mix with spawn()/update() on the same pool.
   */
  P.put = (x, y, z, size, r, g, b, a, shape, asp = 1, rot = 0) => {
    const k = P.count; if (k >= n) return;
    const o = k * 4, pa = aPos.array, ca = aCol.array, ma = aMisc.array, va = aVel.array;
    pa[o] = x; pa[o + 1] = y; pa[o + 2] = z; pa[o + 3] = size;
    ca[o] = r; ca[o + 1] = g; ca[o + 2] = b; ca[o + 3] = a;
    ma[o] = asp; ma[o + 1] = 0; ma[o + 2] = (k * 0.618) % 1; ma[o + 3] = shape;
    va[o] = 0; va[o + 1] = 0; va[o + 2] = 0; va[o + 3] = rot;
    P.count = k + 1;
  };
  /** Direct-mode streak: stretched along (vx, vy, vz) * stretch, relative velocity already applied by the caller. */
  P.putStreak = (x, y, z, size, r, g, b, a, vx, vy, vz, stretch, shape = SHAPE.STREAK) => {
    const k = P.count; if (k >= n) return;
    const o = k * 4, pa = aPos.array, ca = aCol.array, ma = aMisc.array, va = aVel.array;
    pa[o] = x; pa[o + 1] = y; pa[o + 2] = z; pa[o + 3] = size;
    ca[o] = r; ca[o + 1] = g; ca[o + 2] = b; ca[o + 3] = a;
    ma[o] = 1; ma[o + 1] = stretch; ma[o + 2] = (k * 0.618) % 1; ma[o + 3] = shape;
    va[o] = vx; va[o + 1] = vy; va[o + 2] = vz; va[o + 3] = 0;
    P.count = k + 1;
  };
  P.finish = time => {
    const k = P.count; quad.instanceCount = k;
    if (k) for (let ai = 0; ai < 4; ai++) { const at = ATTRS[ai]; at.clearUpdateRanges(); at.addUpdateRange(0, k * 4); at.needsUpdate = true; }
    uniforms.uTime.value = time;
  };
  /** Copy fog and resolution from the scene / renderer once per frame. */
  P.sync = (fog, resX, resY) => {
    if (fog) { uniforms.fogColor.value.copy(fog.color); uniforms.fogNear.value = fog.near; uniforms.fogFar.value = fog.far; }
    else { uniforms.fogNear.value = 1e8; uniforms.fogFar.value = 2e8; }
    uniforms.uRes.value.set(resX, resY);
  };
  P.dispose = () => { quad.dispose(); mat.dispose(); mesh.removeFromParent(); };
  return P;
}
