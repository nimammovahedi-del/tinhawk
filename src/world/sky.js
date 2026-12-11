// Sky dome, sun/hemisphere lights, fog, stars and clouds, with smooth cross-fades between moods.
import * as THREE from 'three';
import { mulberry32, lerp } from '../core/math.js';

const COLOR_KEYS = ['top', 'mid', 'hor', 'bot', 'sun', 'fog', 'hemiSky', 'hemiGround', 'dir', 'cloud'];
const NUM_KEYS = ['sunDisc', 'fogNear', 'fogFar', 'hemiI', 'dirI', 'exposure', 'night', 'stars', 'bloom', 'wind'];

function flatten(m) {
  return {
    id: m.id, name: m.name,
    top: new THREE.Color(m.sky[0]), mid: new THREE.Color(m.sky[1]), hor: new THREE.Color(m.sky[2]), bot: new THREE.Color(m.sky[3]),
    sun: new THREE.Color(m.sun), sunDir: new THREE.Vector3(...m.sunDir).normalize(), sunDisc: m.sunDisc,
    fog: new THREE.Color(m.fog[0]), fogNear: m.fog[1], fogFar: m.fog[2],
    hemiSky: new THREE.Color(m.hemi[0]), hemiGround: new THREE.Color(m.hemi[1]), hemiI: m.hemi[2],
    dir: new THREE.Color(m.dir[0]), dirI: m.dir[1], exposure: m.exposure, night: m.night, stars: m.stars,
    cloud: new THREE.Color(m.cloud || m.fog[0]), cloudOn: m.cloud ? 1 : 0, bloom: m.bloom, wind: m.wind,
  };
}

export function createSky(game, theme) {
  const group = new THREE.Group(); group.name = 'sky';
  const moods = theme.moods.map(flatten);
  const cur = flatten(theme.moods[0]);
  cur.windVec = new THREE.Vector3(1, 0, 0.3).normalize().multiplyScalar(cur.wind);
  let from = null, to = null, t = 1, dur = 1, moodIndex = 0, flashV = 0, vis = 1;

  const fog = new THREE.Fog(cur.fog.getHex(), cur.fogNear, cur.fogFar);
  const hemi = new THREE.HemisphereLight(cur.hemiSky, cur.hemiGround, cur.hemiI);
  const sun = new THREE.DirectionalLight(cur.dir, cur.dirI);
  group.add(hemi, sun, sun.target);
  // Real-time shadows: one shadow map that follows the camera (themes with `shadows`, setting on).
  const SH = { on: !!(theme.shadows && game.renderer && game.settings?.shadows !== false && game.settings?.quality !== 'low'), R: 190, size: game.settings?.quality === 'low' ? 1024 : 2048 };
  const sRight = new THREE.Vector3(), sUp = new THREE.Vector3(), sDir = new THREE.Vector3(), sFocus = new THREE.Vector3(), sFwd = new THREE.Vector3();
  if (SH.on) {
    sun.castShadow = true;
    const s = sun.shadow;
    s.mapSize.set(SH.size, SH.size);
    s.camera.left = -SH.R; s.camera.right = SH.R; s.camera.top = SH.R; s.camera.bottom = -SH.R; s.camera.near = 20; s.camera.far = 1500;
    s.bias = -0.0005; s.normalBias = 0.7;
    s.camera.updateProjectionMatrix();
  }
  /** Keep the shadow box around what the camera sees, snapped to whole texels so shadows do not swim. */
  function followShadow() {
    const cam = game.camera; if (!cam) return;
    sDir.copy(cur.sunDir); if (sDir.y < 0.24) { sDir.y = 0.24; } sDir.normalize();      // no endless shadows at a low sun
    cam.getWorldDirection(sFwd); sFwd.y = 0; if (sFwd.lengthSq() > 1e-6) sFwd.normalize();
    sFocus.copy(cam.position).addScaledVector(sFwd, SH.R * 0.55);
    sRight.set(sDir.z, 0, -sDir.x).normalize(); sUp.crossVectors(sDir, sRight).normalize();
    const texel = (2 * SH.R) / SH.size, a = Math.round(sFocus.dot(sRight) / texel) * texel, b = Math.round(sFocus.dot(sUp) / texel) * texel, c = sFocus.dot(sDir);
    sFocus.set(0, 0, 0).addScaledVector(sRight, a).addScaledVector(sUp, b).addScaledVector(sDir, c);
    sun.target.position.copy(sFocus); sun.position.copy(sFocus).addScaledVector(sDir, 700);
    sun.target.updateMatrixWorld();
  }

  const uniforms = {
    top: { value: cur.top }, mid: { value: cur.mid }, hor: { value: cur.hor }, bot: { value: cur.bot }, fogC: { value: cur.fog },
    sunDir: { value: cur.sunDir }, sunCol: { value: cur.sun }, disc: { value: cur.sunDisc }, hard: { value: theme.toon ? 1 : 0 },
    deck: { value: theme.cloudDeck || 0 }, time: { value: 0 }, flash: { value: 0 },
  };
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false, uniforms,
    vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec3 vDir; uniform vec3 top, mid, hor, bot, sunDir, sunCol, fogC; uniform float disc, hard, deck, time, flash;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y); }
      float fbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * vn(p); p = p * 2.03 + vec2(17.0, 9.0); a *= 0.5; } return s; }
      void main(){ vec3 d = normalize(vDir); float h = d.y; vec3 c;
        if (h < 0.0) c = mix(hor, bot, smoothstep(0.0, -0.25, h));
        else if (h < 0.22) c = mix(hor, mid, pow(h / 0.22, 0.7));
        else c = mix(mid, top, smoothstep(0.22, 0.75, h));
        c = mix(fogC, c, smoothstep(0.0, 0.11, abs(h + 0.012)));     // the horizon band takes the fog colour, so far terrain melts into the sky
        float s = max(dot(d, sunDir), 0.0);
        float core = smoothstep(0.9993, 0.9996, s) * 1.2;
        float halo = mix(pow(s, 180.0) * 0.55 + pow(s, 14.0) * 0.22, 0.0, hard);
        c += sunCol * disc * (core + halo);
        if (deck > 0.0 && h > 0.0) {   // overcast cloud deck: slow-moving light and dark bands
          vec2 q = d.xz / (h + 0.14) * 1.25 + vec2(0.006, 0.002) * time;
          float cl = smoothstep(0.28, 0.78, fbm(q) * 0.72 + fbm(q * 2.9 + 5.0) * 0.28);
          c = mix(c, c * mix(0.66, 1.16, cl), deck * smoothstep(0.03, 0.42, h));
        }
        c += vec3(0.62, 0.68, 0.85) * flash * (0.35 + 0.65 * smoothstep(-0.05, 0.5, h));
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), skyMat);
  dome.scale.setScalar(6000); dome.renderOrder = -10; dome.frustumCulled = false; group.add(dome);

  // stars
  const rng = mulberry32(77), sp = [];
  for (let i = 0; i < 700; i++) { const a = rng() * Math.PI * 2, e = 0.12 + rng() * 1.35; sp.push(Math.cos(a) * Math.cos(e) * 5600, Math.sin(e) * 5600, Math.sin(a) * Math.cos(e) * 5600); }
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
  const starMat = new THREE.PointsMaterial({ color: '#ffeef8', size: 2.0, sizeAttenuation: false, fog: false, transparent: true, opacity: 0, depthWrite: false });
  const stars = new THREE.Points(sg, starMat); stars.frustumCulled = false; stars.renderOrder = -9; group.add(stars);

  // clouds: instanced blobs in a wide ring, drifting with the wind
  const CLOUDS = 26, BLOBS = 6;
  const cloudMat = theme.toon
    ? new THREE.MeshToonMaterial({ color: cur.cloud, fog: false })
    : new THREE.MeshStandardMaterial({ color: cur.cloud, emissive: cur.cloud, emissiveIntensity: 0.35, roughness: 1, flatShading: theme.flat, fog: false, transparent: true, opacity: 0.94 });
  const clouds = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, theme.flat ? 0 : 2), cloudMat, CLOUDS * BLOBS);
  clouds.frustumCulled = false; clouds.name = 'clouds'; group.add(clouds);
  const cloudData = [];
  for (let i = 0; i < CLOUDS; i++) {
    const a = rng() * Math.PI * 2, r = 900 + rng() * 2600, blobs = [];
    for (let k = 0; k < BLOBS; k++) blobs.push([(k - BLOBS / 2) * 60 + rng() * 30, rng() * 22, rng() * 50, 45 + rng() * 60]);
    cloudData.push({ x: Math.cos(a) * r, y: 520 + rng() * 380, z: Math.sin(a) * r, blobs });
  }
  const cm = new THREE.Matrix4(), cp = new THREE.Vector3(), cs = new THREE.Vector3(), cq = new THREE.Quaternion();
  let cloudScale = cur.cloudOn;

  function apply() {
    fog.color.copy(cur.fog); fog.near = cur.fogNear * vis; fog.far = cur.fogFar * vis;
    hemi.color.copy(cur.hemiSky); hemi.groundColor.copy(cur.hemiGround); hemi.intensity = cur.hemiI;
    sun.color.copy(cur.dir); sun.intensity = cur.dirI; sun.position.copy(cur.sunDir).multiplyScalar(500);
    uniforms.disc.value = cur.sunDisc;
    starMat.opacity = cur.stars * 0.9; stars.visible = cur.stars > 0.01;
    cloudMat.color.copy(cur.cloud); if (cloudMat.emissive) cloudMat.emissive.copy(cur.cloud);
    if (game.renderer) game.renderer.toneMappingExposure = cur.exposure;
    cur.windVec.set(1, 0, 0.3).normalize().multiplyScalar(cur.wind);
  }
  apply();

  /** Cross-fade to a mood by id or index over `seconds`. */
  function setMood(which, seconds = 8) {
    const i = typeof which === 'number' ? ((which % moods.length) + moods.length) % moods.length : Math.max(0, moods.findIndex(m => m.id === which));
    moodIndex = i; to = moods[i];
    from = {}; for (const k of COLOR_KEYS) from[k] = cur[k].clone(); for (const k of NUM_KEYS) from[k] = cur[k];
    from.sunDir = cur.sunDir.clone(); from.cloudOn = cloudScale;
    cur.id = to.id; cur.name = to.name;
    t = 0; dur = Math.max(0.001, seconds);
    if (seconds <= 0) update(0);
  }

  function update(dt, time = 0) {
    if (to && t < 1) {
      t = Math.min(1, t + dt / dur);
      const e = t * t * (3 - 2 * t);
      for (const k of COLOR_KEYS) cur[k].copy(from[k]).lerp(to[k], e);
      for (const k of NUM_KEYS) cur[k] = lerp(from[k], to[k], e);
      cur.sunDir.copy(from.sunDir).lerp(to.sunDir, e).normalize();
      cloudScale = lerp(from.cloudOn, to.cloudOn, e);
      apply();
    }
    // follow the camera so the dome never clips
    if (game.camera) { dome.position.copy(game.camera.position); stars.position.copy(game.camera.position); }
    uniforms.time.value = time;
    if (SH.on) followShadow();
    // lightning flash: brief extra sky and ambient light
    if (flashV > 0.001 || uniforms.flash.value > 0) { flashV = Math.max(0, flashV - dt * 5.5); uniforms.flash.value = flashV; hemi.intensity = cur.hemiI + flashV * 3.2; }
    // clouds drift
    let i = 0;
    for (const c of cloudData) {
      c.x += cur.windVec.x * dt * 2.2; c.z += cur.windVec.z * dt * 2.2;
      if (c.x > 3600) c.x -= 7200; if (c.z > 3600) c.z -= 7200;
      for (const b of c.blobs) {
        cp.set(c.x + b[0], c.y + b[1], c.z + b[2]); const r = b[3] * cloudScale + 0.0001;
        cs.set(r * 1.5, r * 0.5, r); cm.compose(cp, cq, cs); clouds.setMatrixAt(i++, cm);
      }
    }
    clouds.instanceMatrix.needsUpdate = true;
    clouds.visible = cloudScale > 0.01;
  }
  update(0);

  function dispose() {
    group.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material && o.material.dispose) o.material.dispose(); });
    group.removeFromParent();
  }

  /** Lightning: light the sky and the ground for a moment. amount 0..1. */
  function flash(amount = 1) { flashV = Math.max(flashV, amount * api.flashScale); }
  /** Scale the mood's fog distances (weather visibility). */
  function setVisibility(v) { if (v !== vis) { vis = v; fog.near = cur.fogNear * vis; fog.far = cur.fogFar * vis; } }

  const api = { group, fog, mood: cur, moods, setMood, update, dispose, flash, setVisibility, flashScale: 1, get flashLevel() { return flashV; }, get moodIndex() { return moodIndex; } };
  return api;
}
