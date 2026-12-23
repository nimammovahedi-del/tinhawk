// World effects and screen feel.
//   - layered explosions (flash, fireball, smoke that drifts with the wind, sparks, tumbling debris,
//     shock ring, ground dust, scorch marks, water splashes), falling burning wrecks shaped like the
//     enemy that died, burning structures, damage smoke on enemies
//   - glow halos for every enemy nav light / engine (read at night and at distance)
//   - weather (weather.js) and player feel (playerfx.js) are created and driven from here
//   - screen feel: trauma (shake), FOV punch, hit-stop, plus fx.feed kicks that post.js turns into
//     video-feed reactions (white-out, glitch, tearing, static)
// Pools only: a handful of draw calls whatever is going on, nothing allocated per frame.
import * as THREE from 'three';
import { registerTuning } from '../config.js';
import { clamp } from '../core/math.js';
import { createSprites, SHAPE } from './particles.js';
import { createDecals, DECAL } from './decals.js';
import { createWeather } from './weather.js';
import { createPlayerFx } from './playerfx.js';
import { createWreckMesh, createEnemyMesh, createBombMesh, setEnemyTime, lightLevel, enemyGlowColor, MODEL_TYPES } from '../enemies/models.js';

const T = registerTuning('fx', {
  hitstopScale: 0.06,     // time scale during hit-stop
  shakeDecay: 1.9,        // trauma units per second
  punchDecay: 7,          // fov punch exponential decay (1/s)
  ramPunch: 7,            // degrees of fov punch on a killing ram
  ramShake: 0.45,
  explosionScale: 1,
  smokeRate: 1,
  fireBright: 1.15,       // HDR multiplier on fire so it punches through the analog grade
  haloScale: 1,
  wreckChance: 1,
}, {
  hitstopScale: { min: 0, max: 1, step: 0.01 }, shakeDecay: { min: 0.2, max: 6, step: 0.1 }, punchDecay: { min: 1, max: 20, step: 0.5 },
  ramPunch: { min: 0, max: 25, step: 0.5 }, ramShake: { min: 0, max: 1, step: 0.01 }, explosionScale: { min: 0.3, max: 3, step: 0.05 }, smokeRate: { min: 0, max: 3, step: 0.1 },
  fireBright: { min: 0.5, max: 5, step: 0.1 }, haloScale: { min: 0, max: 3, step: 0.05 }, wreckChance: { min: 0, max: 1, step: 0.05 },
});

const MAX_DEBRIS = 220, MAX_WRECKS = 12;
const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3();
const _c = new THREE.Color(), _c2 = new THREE.Color(), _axis = new THREE.Vector3(), _res = new THREE.Vector2();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const rnd = (a = 1) => (Math.random() - 0.5) * 2 * a;

export function createFx(game) {
  const group = new THREE.Group(); group.name = 'fx';
  if (game.scene) game.scene.add(group);
  const low = () => game.settings?.quality === 'low';

  // ---------------------------------------------------------------- render objects
  const smoke = createSprites(2600, { near: [0.8, 4] });                  // smoke, dust, steam, explosion columns
  const fine = createSprites(400, { near: [0.3, 1.2] });                   // small stuff: rain splashes, leaves, wash grit, droplets
  const glow = createSprites(1800, { add: true, near: [0.4, 2] });         // fire, sparks, flashes, rings, streaks
  const halo = createSprites(900, { add: true, minPx: 2.4, maxPx: 40, near: [1.5, 4], order: 6 });
  // contacts: a dark silhouette per enemy with a 3 px floor, so a distant enemy is a visible speck by day
  const contact = createSprites(320, { minPx: 6, near: [2, 6], order: 3 });
  smoke.mesh.renderOrder = 4; fine.mesh.renderOrder = 4;
  const decals = createDecals(144, 48);                                     // 48 persistent scorches + 96 ripples / foam
  group.add(decals.mesh, contact.mesh, smoke.mesh, fine.mesh, glow.mesh, halo.mesh);

  const chunkGeo = new THREE.DodecahedronGeometry(1, 0);
  const debrisMat = new THREE.MeshStandardMaterial({ color: '#26282c', roughness: 0.85, metalness: 0.3, flatShading: true });
  const debrisMesh = new THREE.InstancedMesh(chunkGeo, debrisMat, MAX_DEBRIS);
  debrisMesh.frustumCulled = false; debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); debrisMesh.count = 0;
  group.add(debrisMesh);

  // one light for explosion flashes: always present (intensity 0 at rest) so the light count never changes
  const boomLight = new THREE.PointLight('#ffb070', 0, 90, 1.6);
  group.add(boomLight);
  let boomI = 0, boomMax = 0;

  // ---------------------------------------------------------------- palette
  const fireHot = new THREE.Color(), fireMid = new THREE.Color(), fireDeep = new THREE.Color(), smokeCol = new THREE.Color(), smokeDark = new THREE.Color();
  const dustCol = new THREE.Color(), sparkCol = new THREE.Color(), sparkEnd = new THREE.Color(), white = new THREE.Color(1, 1, 1), steamCol = new THREE.Color('#c8ccce');
  const flashCol = new THREE.Color(), waterCol = new THREE.Color('#cdd4d4');
  const jamCol = new THREE.Color('#8fd8ff'), contactCol = new THREE.Color('#16181c'), deflectCol = new THREE.Color('#dff4ff');
  function applyTheme() {
    const th = game.theme || {};
    const f = th.fire || ['#fff0b0', '#ffb44a', '#f0683a', '#6a5e5a'];
    // fire keeps some heat even in a desaturated theme: blend the palette towards real flame colours
    fireHot.set(f[0]).lerp(_c.set('#ffc66a'), 0.75); fireMid.set(f[1]).lerp(_c.set('#ff6410'), 0.8); fireDeep.set(f[2]).lerp(_c.set('#9a2a0a'), 0.7);
    smokeCol.set(f[3]).lerp(_c.set('#4a4642'), 0.5); smokeDark.copy(smokeCol).multiplyScalar(0.34);
    contactCol.set(th.enemy || '#2b2f3a').multiplyScalar(0.3);
    dustCol.set(th.road || '#a89a80').lerp(_c.set(th.rock || '#8a7f70'), 0.4);
    sparkCol.set('#fff4d6'); sparkEnd.copy(fireMid);
    flashCol.set('#fff6e2');
    debrisMat.color.set(th.enemy || '#26282c').multiplyScalar(1.2);
    steamCol.set(th.steam || '#c8ccce');
    decals.uniforms.uDark.value.set(th.rubble || '#151210').multiplyScalar(0.45);
  }
  applyTheme();

  // ---------------------------------------------------------------- state
  const fx = { group, trauma: 0, fovPunch: 0, hitstop: 0, timeScale: 1, applyTheme,
    feed: { whiteout: 0, glitch: 0, tear: 0, zap: 0, bonus: 0 },     // kicks read and decayed by post.js
    wind: new THREE.Vector3(), camVel: new THREE.Vector3(), clock: 0, smoke, fine, glow, halo, contact, decals };
  const world = () => game.world;
  const surfaceY = (x, z) => world()?.surfaceAt ? world().surfaceAt(x, z) : (world()?.heightAt ? world().heightAt(x, z) : 0);
  const isWater = (x, z) => { const w = world(); return !!(w?.waterDepth && w.waterDepth(x, z) > 0.25); };
  const camDist = pos => game.camera ? game.camera.position.distanceTo(pos) : 1e9;

  // ---------------------------------------------------------------- primitives
  function sm(x, y, z, vx, vy, vz, life, s0, s1, c0, c1, a0, drag, grav, windK, shape = SHAPE.SMOKE) {
    const i = smoke.spawn(x, y, z, vx, vy, vz, life, s0, s1, shape);
    smoke.color(i, c0, c1, a0, 0); smoke.motion(i, drag, grav, windK); smoke.vrot[i] = rnd(0.4);
    return i;
  }
  function gl(x, y, z, vx, vy, vz, life, s0, s1, c0, c1, a0, drag, grav, shape = SHAPE.FIRE) {
    const i = glow.spawn(x, y, z, vx, vy, vz, life, s0, s1, shape);
    glow.color(i, c0, c1, a0, 0); glow.motion(i, drag, grav, 0); glow.fadeIn[i] = shape === SHAPE.FIRE ? 0.05 : 0;
    return i;
  }
  const hdr = (c, k) => _c2.copy(c).multiplyScalar(k);

  const flashK = () => game.tuning?.post?.flashScale ?? 1;     // comfort setting: scales every flash
  function flash(pos, size, life = 0.12, strength = 1) {
    strength *= flashK();
    const i = gl(pos.x, pos.y, pos.z, 0, 0, 0, life, size * 0.6, size, hdr(flashCol, 3 * strength), fireMid, 1, 0, 0, SHAPE.GLOW);
    glow.fadeIn[i] = 0;
    if (!low()) {
      boomLight.position.copy(pos);
      const want = Math.min(4000, size * 60 * strength);
      if (want > boomI) { boomI = boomMax = want; boomLight.distance = Math.min(260, size * 14); }
    }
  }
  function ring(pos, size, life, color, a = 0.6) {
    const i = gl(pos.x, pos.y, pos.z, 0, 0, 0, life, size * 0.15, size, color, color, a, 0, 0, SHAPE.RING);
    glow.fadeIn[i] = 0;
  }
  function sparkBurst(pos, n = 16, speed = 16, vel = null, opts = {}) {
    const bias = opts.bias ?? 0.5, life = opts.life ?? 0.5, size = opts.size ?? 0.07;
    if (low()) n = Math.ceil(n * 0.5);
    for (let i = 0; i < n; i++) {
      _v.set(rnd(1), rnd(1), rnd(1)).normalize().multiplyScalar(speed * (0.35 + Math.random() * 0.75));
      if (opts.dir) _v.addScaledVector(opts.dir, speed * (opts.dirK ?? 0.8));
      const j = gl(pos.x, pos.y, pos.z, (vel ? vel.x * bias : 0) + _v.x, (vel ? vel.y * bias : 0) + _v.y + speed * 0.15, (vel ? vel.z * bias : 0) + _v.z,
        life * (0.4 + Math.random() * 0.9), size, size * 0.6, hdr(sparkCol, 3), sparkEnd, 1, 1.6, 11, SHAPE.STREAK);
      glow.stretch[j] = 0.045;
    }
  }
  function dust(pos, size = 3, n = 6, col = dustCol) {
    if (low()) n = Math.ceil(n * 0.5);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283, sp = size * (0.8 + Math.random());
      sm(pos.x + rnd(size * 0.4), pos.y + Math.random() * size * 0.25, pos.z + rnd(size * 0.4), Math.cos(a) * sp, 0.6 + Math.random() * 1.6, Math.sin(a) * sp,
        1.4 + Math.random() * 1.6, size * 0.35, size * (0.9 + Math.random() * 0.6), col, col, 0.55, 1.6, -0.3, 0.7);
    }
  }
  /** Water splash: a crown of droplets, a column, spray mist, ripples and foam. size ~ metres. */
  function splash(x, z, size = 2, vel = null) {
    const y = world()?.waterLevel ?? surfaceY(x, z);
    const n = Math.round(clamp(18 + size * 10, 18, 90) * (low() ? 0.5 : 1));
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283, out = size * (0.8 + Math.random() * 1.6), up = size * (3 + Math.random() * 5) * (i < n * 0.35 ? 1.8 : 1);
      const j = fine.spawn(x + Math.cos(a) * size * 0.3, y + 0.2, z + Math.sin(a) * size * 0.3, Math.cos(a) * out + (vel ? vel.x * 0.15 : 0), up, Math.sin(a) * out + (vel ? vel.z * 0.15 : 0),
        0.8 + Math.random() * 0.9, 0.15 + size * 0.05, 0.08, SHAPE.STREAK);
      fine.color(j, waterCol, waterCol, 0.9, 0.25); fine.motion(j, 0.3, 9.8, 0); fine.stretch[j] = 0.05; fine.floor[j] = y - 0.5; fine.fadeIn[j] = 0;
    }
    // the column: white puffs thrown straight up that slow, hang and fall back
    const nCol = Math.round((6 + Math.min(4, size)) * (low() ? 0.6 : 1));
    for (let i = 0; i < nCol; i++) {
      const j = smoke.spawn(x + rnd(size * 0.25), y + 0.3, z + rnd(size * 0.25), rnd(1) + (vel ? vel.x * 0.05 : 0), (8 + Math.random() * 6) * Math.min(1.6, 0.6 + size * 0.2), rnd(1) + (vel ? vel.z * 0.05 : 0),
        1.4 + Math.random() * 0.8, size * 0.5, size * (1.3 + Math.random() * 0.6), SHAPE.SMOKE);
      smoke.color(j, white, waterCol, 0.75, 0.1); smoke.motion(j, 0.5, 9.8, 0.4); smoke.floor[j] = y; smoke.fadeIn[j] = 0.02;
    }
    for (let i = 0; i < 6 + size * 2; i++) sm(x + rnd(size), y + Math.random() * size, z + rnd(size), rnd(size), 1 + Math.random() * size, rnd(size), 1.6 + Math.random() * 1.4, size * 0.6, size * 2.2, waterCol, steamCol, 0.45, 1.5, -0.2, 0.8);
    decals.add(DECAL.RIPPLE, x, y, z, size * 3, 2.6, 4);
    decals.add(DECAL.RIPPLE, x, y, z, size * 2, 3.4, 5);
    decals.add(DECAL.FOAM, x, y, z, size * 3.5, 7, 1.6);
  }

  /** Layered explosion. size ~ radius of the thing that blew up. opts: { vel, debris, ground, scorch, burning, bright } */
  function explosion(pos, size = 2, opts = {}) {
    const k = size * T.explosionScale, q = low() ? 0.55 : 1, vel = opts.vel || null;
    const bx = vel ? vel.x * 0.3 : 0, by = vel ? vel.y * 0.3 : 0, bz = vel ? vel.z * 0.3 : 0;
    const B = T.fireBright * (opts.bright ?? 1);
    // 1. flash
    flash(pos, k * 9, 0.13, 1.5);
    farFlash(pos, k);
    gl(pos.x, pos.y, pos.z, bx, by, bz, 0.8, k * 4.5, k * 9, hdr(fireMid, B * 0.9), fireDeep, 0.7, 2, 0, SHAPE.GLOW);
    // 2. fireball: a short white-hot core, then a body of orange fire that expands, rises and cools to red
    const nFire = Math.round(clamp(10 + k * 4, 10, 44) * q);
    for (let i = 0; i < nFire; i++) {
      _v.set(rnd(1), rnd(1) * 0.8 + 0.2, rnd(1)).normalize().multiplyScalar((2.2 + k * 3.9) * (0.3 + Math.random() * 0.8));
      const life = 0.9 + Math.random() * 0.9 + k * 0.08;
      const j = gl(pos.x + _v.x * 0.2, pos.y + _v.y * 0.2, pos.z + _v.z * 0.2, bx + _v.x, by + _v.y + k * 0.4, bz + _v.z,
        life, k * (1.8 + Math.random() * 0.9), k * (4.5 + Math.random() * 2.1), hdr(fireMid, B * 1.15), fireDeep, 1, 2.6, -2.5);
      glow.r1[j] *= B; glow.g1[j] *= B; glow.b1[j] *= B; glow.a1[j] = 0.75;
      if (i % 3 === 0) {   // hot core: only the first fifth of the fireball's life
        const h = gl(pos.x + _v.x * 0.1, pos.y + _v.y * 0.1, pos.z + _v.z * 0.1, bx + _v.x * 0.6, by + _v.y * 0.6, bz + _v.z * 0.6,
          life * 0.25, k * (1.5 + Math.random() * 0.75), k * 3.0, hdr(fireHot, B * 1.8), fireMid, 1, 3, 0);
        glow.a1[h] = 0.6;
      }
    }
    // 3. smoke: dark core rolling up out of the fireball, then a grey column that drifts with the wind
    const nSmoke = Math.round(clamp(6 + k * 2.2, 6, 30) * q);
    for (let i = 0; i < nSmoke; i++) {
      _v.set(rnd(1), Math.random() * 0.8 + 0.3, rnd(1)).normalize().multiplyScalar((1 + k * 1.3) * (0.4 + Math.random() * 0.7));
      const j = sm(pos.x + _v.x * 0.3, pos.y + _v.y * 0.3, pos.z + _v.z * 0.3, bx * 0.6 + _v.x, by * 0.4 + _v.y + 1, bz * 0.6 + _v.z,
        4.5 + Math.random() * 2 + k * 0.2, k * (0.9 + Math.random() * 0.4), k * (3.6 + Math.random() * 2.2), smokeDark, smokeCol, 0.95, 1.1, -1.4, 1);
      smoke.fadeIn[j] = 0.12 + Math.random() * 0.1;
    }
    // 4. sparks and 5. debris
    sparkBurst(pos, Math.round(clamp(18 + k * 9, 18, 110)), 12 + k * 5, vel, { bias: 0.3, life: 0.8 });
    if (opts.debris !== false) {
      const nD = Math.round(clamp(4 + k * 2.2, 4, 26) * q);
      for (let i = 0; i < nD; i++) {
        const sp = 7 + k * 3.5;
        addDebris(pos.x, pos.y, pos.z, bx * 1.4 + rnd(sp), by * 1.4 + rnd(sp) + 5, bz * 1.4 + rnd(sp), 0.12 + Math.random() * 0.22 * Math.min(k, 4), Math.random() < 0.35);
      }
    }
    // 6. shock ring and a skirt of dust and fragments thrown out sideways, sagging as it slows
    ring(pos, k * 9, 0.22, hdr(fireHot, 0.8), 0.25);
    for (let i = 0, n = Math.round(12 * q); i < n; i++) {
      const a = i / n * 6.283 + rnd(0.2), sp = 4 + k * 3.2;
      const j = sm(pos.x, pos.y, pos.z, bx + Math.cos(a) * sp, by - 0.5 + rnd(1), bz + Math.sin(a) * sp, 3 + Math.random() * 2, k * 0.5, k * (1.8 + Math.random()), smokeCol, dustCol, 0.55, 1.8, 1.5, 1);
      smoke.fadeIn[j] = 0.05;
    }
    // 7. ground: dust skirt, scorch or splash
    const gy = surfaceY(pos.x, pos.z), above = pos.y - gy;
    if (above < k * 3 || opts.ground) {
      if (isWater(pos.x, pos.z)) splash(pos.x, pos.z, Math.min(6, k * 0.8), vel);
      else {
        _v.set(pos.x, gy + 0.3, pos.z); dust(_v, k * 1.3, Math.round(6 + k * 2));
        if (opts.scorch !== false) decals.add(opts.crater ? DECAL.CRATER : DECAL.SCORCH, pos.x, gy, pos.z, k * (opts.crater ? 3.4 : 2.6), 120, 1);
      }
    }
    // white-out when it goes off right in front of the lens
    const d = camDist(pos), r = k * 7;
    if (d < r) fx.feed.whiteout = Math.max(fx.feed.whiteout, (1 - d / r) * 0.55);
    if (d < r * 1.6) fx.feed.glitch = Math.max(fx.feed.glitch, (1 - d / (r * 1.6)) * 0.6);
  }

  /** A bomb on the ground: a hard ground flash, a dust ring racing out to the blast radius, a dirt column,
   *  thrown dirt clods and a crater scorch matched to the blast size. R = blast radius (m). */
  // a short flash drawn through the halo pool, which has a minimum screen size, so a kill at 300+ m still pops
  const FF = { x: new Float32Array(16), y: new Float32Array(16), z: new Float32Array(16), s: new Float32Array(16), t: new Float32Array(16), n: 0 };
  let lastDtR = 0.016;
  function farFlash(pos, k) { const i = FF.n++ % 16; FF.x[i] = pos.x; FF.y[i] = pos.y; FF.z[i] = pos.z; FF.s[i] = Math.max(k * 6, camDist(pos) * 0.035); FF.t[i] = 0.35; }   // ~15+ px wide at any range
  function groundBlast(pos, R) {
    const gy = surfaceY(pos.x, pos.z), q = low() ? 0.55 : 1;
    if (isWater(pos.x, pos.z)) { splash(pos.x, pos.z, Math.min(10, R * 0.35)); return; }
    _v.set(pos.x, gy + 1, pos.z);
    flash(_v, R * 1.6, 0.16, 1.3);
    gl(_v.x, gy + 0.5, _v.z, 0, 0, 0, 0.5, R * 0.6, R * 1.6, hdr(fireMid, 1.2 * flashK()), fireDeep, 0.6, 0, 0, SHAPE.GLOW);
    // dust ring rolling outward along the ground
    const nRing = Math.round(44 * q);
    _c.copy(dustCol).lerp(smokeCol, 0.45);
    for (let i = 0; i < nRing; i++) {
      const a = (i / nRing) * 6.283 + rnd(0.1), sp = R * (1.2 + Math.random() * 0.5);
      const j = sm(_v.x + Math.cos(a) * 1.5, gy + 0.8, _v.z + Math.sin(a) * 1.5, Math.cos(a) * sp, 0.5 + Math.random(), Math.sin(a) * sp,
        2.6 + Math.random() * 1.6, R * 0.18, R * (0.5 + Math.random() * 0.2), _c, _c, 0.7, 1.4, -0.2, 0.6);
      smoke.floor[j] = gy + 0.5;
    }
    // dirt column: dark puffs thrown up and falling back
    for (let i = 0; i < Math.round(12 * q); i++) {
      const j = sm(_v.x + rnd(R * 0.1), gy + 1, _v.z + rnd(R * 0.1), rnd(4), 12 + Math.random() * R * 1.1, rnd(4), 1.8 + Math.random() * 1.2, R * 0.14, R * (0.3 + Math.random() * 0.2), smokeDark, _c, 0.9, 0.5, 9, 0.3);
      smoke.floor[j] = gy + 1;
    }
    // clods: dark chunks on ballistic arcs
    for (let i = 0; i < Math.round(26 * q); i++) {
      const a = Math.random() * 6.283, out = R * (0.3 + Math.random() * 0.7), up = 8 + Math.random() * R * 0.9;
      const j = fine.spawn(_v.x, gy + 0.6, _v.z, Math.cos(a) * out, up, Math.sin(a) * out, 1.4 + Math.random(), 0.45 + Math.random() * 0.5, 0.35, SHAPE.CHUNK);
      fine.color(j, smokeDark, dustCol, 1, 0.9); fine.motion(j, 0.2, 14, 0); fine.floor[j] = gy + 0.05; fine.fadeIn[j] = 0;
    }
    decals.add(DECAL.CRATER, pos.x, gy, pos.z, R * 0.9, 120, 1);
    decals.add(DECAL.SCORCH, pos.x, gy, pos.z, R * 1.5, 120, 1);
  }

  // ---------------------------------------------------------------- debris (tumbling chunks, some burning)
  const DB = { x: new Float32Array(MAX_DEBRIS), y: new Float32Array(MAX_DEBRIS), z: new Float32Array(MAX_DEBRIS), vx: new Float32Array(MAX_DEBRIS), vy: new Float32Array(MAX_DEBRIS), vz: new Float32Array(MAX_DEBRIS),
    s: new Float32Array(MAX_DEBRIS), life: new Float32Array(MAX_DEBRIS), rot: new Float32Array(MAX_DEBRIS), spin: new Float32Array(MAX_DEBRIS), ax: new Float32Array(MAX_DEBRIS * 3), burn: new Uint8Array(MAX_DEBRIS), acc: new Float32Array(MAX_DEBRIS) };
  let dbCursor = 0;
  function addDebris(x, y, z, vx, vy, vz, s, burning) {
    const i = dbCursor; dbCursor = (dbCursor + 1) % MAX_DEBRIS;
    DB.x[i] = x; DB.y[i] = y; DB.z[i] = z; DB.vx[i] = vx; DB.vy[i] = vy; DB.vz[i] = vz; DB.s[i] = s; DB.life[i] = 3 + Math.random() * 3;
    DB.rot[i] = Math.random() * 6; DB.spin[i] = 6 + Math.random() * 14; _v.set(rnd(1), rnd(1), rnd(1)).normalize(); DB.ax[i * 3] = _v.x; DB.ax[i * 3 + 1] = _v.y; DB.ax[i * 3 + 2] = _v.z;
    DB.burn[i] = burning ? 1 : 0; DB.acc[i] = 0;
  }
  function updateDebris(dt) {
    let k = 0;
    for (let i = 0; i < MAX_DEBRIS; i++) {
      if (DB.life[i] <= 0) continue;
      DB.life[i] -= dt; if (DB.life[i] <= 0) continue;
      const d = Math.exp(-0.25 * dt);
      DB.vx[i] *= d; DB.vz[i] *= d; DB.vy[i] = DB.vy[i] * d - 15 * dt;
      DB.x[i] += DB.vx[i] * dt; DB.y[i] += DB.vy[i] * dt; DB.z[i] += DB.vz[i] * dt;
      DB.rot[i] += DB.spin[i] * dt;
      if (DB.vy[i] < 0) {
        const g = surfaceY(DB.x[i], DB.z[i]);
        if (DB.y[i] < g + DB.s[i] * 0.5) {
          if (isWater(DB.x[i], DB.z[i])) { if (DB.s[i] > 0.2) decals.add(DECAL.RIPPLE, DB.x[i], g, DB.z[i], 1 + DB.s[i] * 4, 2, 3); DB.life[i] = 0; continue; }
          DB.y[i] = g + DB.s[i] * 0.5; DB.vy[i] *= -0.28; DB.vx[i] *= 0.45; DB.vz[i] *= 0.45; DB.spin[i] *= 0.5;
          if (Math.abs(DB.vy[i]) < 1) { DB.vy[i] = 0; DB.spin[i] = 0; DB.burn[i] = DB.burn[i] ? 2 : 0; }
        }
      }
      if (DB.burn[i]) {
        DB.acc[i] += dt * (DB.burn[i] === 1 ? 16 : 4);
        while (DB.acc[i] >= 1) {
          DB.acc[i] -= 1;
          if (Math.random() < 0.6) gl(DB.x[i], DB.y[i], DB.z[i], 0, 1, 0, 0.25 + Math.random() * 0.2, DB.s[i] * 2.2, DB.s[i] * 0.8, hdr(fireMid, T.fireBright), fireDeep, 0.9, 2, -2);
          if (Math.random() < 0.45) sm(DB.x[i], DB.y[i], DB.z[i], 0, 0.8, 0, 1.4 + Math.random(), DB.s[i] * 2.4, DB.s[i] * 11, smokeDark, smokeCol, 0.32, 1.2, -1.2, 1);
        }
      }
      const t = DB.life[i];
      _axis.set(DB.ax[i * 3], DB.ax[i * 3 + 1], DB.ax[i * 3 + 2]);
      _q.setFromAxisAngle(_axis, DB.rot[i]);
      // a chunk right at the lens is a screen-filling slab: it shrinks to nothing inside about a metre and is full size from 4 m
      const cp = game.camera?.position, cd = cp ? Math.hypot(DB.x[i] - cp.x, DB.y[i] - cp.y, DB.z[i] - cp.z) : 9;
      const s = DB.s[i] * (t < 0.5 ? t / 0.5 : 1) * Math.max(0, Math.min(1, (cd - 1.2) / 2.8));
      debrisMesh.setMatrixAt(k++, _m.compose(_p.set(DB.x[i], DB.y[i], DB.z[i]), _q, _s.set(s, s * 0.45, s * 0.8)));
    }
    debrisMesh.count = k;
    if (k) debrisMesh.instanceMatrix.needsUpdate = true;
  }

  // ---------------------------------------------------------------- wrecks: the dead enemy's hull falls, burning
  const wrecks = [], wreckPool = new Map();
  function spawnWreck(enemy, push) {
    if (!game.scene || Math.random() > T.wreckChance) return;
    const type = enemy.type, r = enemy.radius || 1.5;
    if (r < 1.3 && Math.random() < 0.5) return;        // not every swarmlet leaves a hull
    let w = null;
    if (wrecks.length >= MAX_WRECKS) { w = wrecks.shift(); releaseWreck(w); }
    const pool = wreckPool.get(type) || [];
    const mesh = pool.pop() || createWreckMesh(type);
    mesh.position.set(0, 0, 0);
    mesh.castShadow = true;
    group.add(mesh); mesh.visible = true;
    mesh.position.copy(enemy.pos); mesh.quaternion.copy(enemy.quat || mesh.quaternion);
    w = { mesh, type, r, vel: new THREE.Vector3(), spin: new THREE.Vector3(rnd(2.5), rnd(2.5), rnd(2.5)), state: 'fall', t: 0, acc: 0, boomT: 1 + Math.random(), big: !!enemy.isBoss };
    w.vel.copy(enemy.vel || _v.set(0, 0, 0)).multiplyScalar(w.big ? 0.4 : 0.55);
    if (push) w.vel.addScaledVector(push, 0.35);
    w.vel.y += w.big ? 2 : 3 + Math.random() * 3;
    if (w.big) w.spin.multiplyScalar(0.12);
    wrecks.push(w);
  }
  function releaseWreck(w) {
    w.mesh.removeFromParent();
    if (!wreckPool.has(w.type)) wreckPool.set(w.type, []);
    wreckPool.get(w.type).push(w.mesh);
  }
  function updateWrecks(dt) {
    for (let i = wrecks.length - 1; i >= 0; i--) {
      const w = wrecks[i], m = w.mesh, p = m.position;
      w.t += dt;
      // the hull of a drone just rammed starts on top of the camera: it shows once it is clear of the lens
      { const cp = game.camera?.position; if (cp) m.visible = w.t > 1.2 || p.distanceTo(cp) > Math.max(5, w.r * 3); }
      if (w.state === 'fall') {
        w.vel.y -= (w.big ? 6 : 13) * dt; w.vel.multiplyScalar(Math.exp(-0.15 * dt));
        p.addScaledVector(w.vel, dt);
        _q.setFromEuler(_e.set(w.spin.x * dt, w.spin.y * dt, w.spin.z * dt)); m.quaternion.multiply(_q);
        // trail: fire licking off the hull, thick smoke behind
        w.acc += dt * (low() ? 18 : 34);
        while (w.acc >= 1) {
          w.acc -= 1;
          const j = gl(p.x + rnd(w.r * 0.4), p.y + rnd(w.r * 0.3), p.z + rnd(w.r * 0.4), w.vel.x * 0.2, w.vel.y * 0.2 + 1, w.vel.z * 0.2, 0.3 + Math.random() * 0.3, w.r * 0.7, w.r * 0.3, hdr(fireHot, T.fireBright), fireDeep, 0.9, 2, -3);
          glow.r1[j] *= 1.5; glow.g1[j] *= 1.5;
          // smoke every third tick (bigger puffs): a dozen falling wrecks must not drain the pool
          if ((w.n = (w.n || 0) + 1) % 3 === 0 && camDist(p) < 900) sm(p.x, p.y, p.z, w.vel.x * 0.1 + rnd(0.6), w.vel.y * 0.1 + 0.5, w.vel.z * 0.1 + rnd(0.6), 2.5 + Math.random() * 2.5, w.r * 0.7, w.r * (2.6 + Math.random()), smokeDark, smokeCol, 0.75, 0.8, -0.8, 1);
        }
        if (w.big && (w.boomT -= dt) <= 0) { w.boomT = 0.7 + Math.random() * 1.1; _v.set(p.x + rnd(w.r), p.y + rnd(w.r * 0.4), p.z + rnd(w.r)); explosion(_v, w.r * 0.35, { debris: true }); }
        const g = surfaceY(p.x, p.z);
        if (p.y - w.r * 0.25 <= g || w.t > 25) {
          if (isWater(p.x, p.z)) {
            splash(p.x, p.z, Math.min(10, 1.5 + w.r * 1.2), w.vel);
            for (let k = 0; k < 8; k++) sm(p.x + rnd(w.r), g + 0.5, p.z + rnd(w.r), rnd(1), 2 + Math.random() * 2, rnd(1), 2 + Math.random() * 2, w.r * 0.5, w.r * 2.5, steamCol, steamCol, 0.5, 1, -1, 1);
            releaseWreck(w); wrecks.splice(i, 1); continue;
          }
          p.y = g + w.r * 0.2;
          _v.set(p.x, g + w.r * 0.4, p.z);
          explosion(_v, Math.max(1.2, w.r * (w.big ? 0.9 : 0.6)), { vel: w.vel, ground: true, crater: w.big, debris: true });
          if (camDist(p) < 260) fx.trauma = Math.min(1, fx.trauma + clamp(w.r * 10 / (camDist(p) + 30), 0, 0.4));
          w.state = 'ground'; w.t = 0; w.acc = 0;
          setEmitter('wreck' + (wreckId++ % 40), p, w.r * 0.3, { rate: 3 + w.r * 0.3, fire: w.big ? 30 : 8, size: Math.min(9, 1.5 + w.r * 0.6), life: w.big ? 90 : 22, ember: w.big ? 60 : 16 });
        }
      } else {
        // resting: smoulders, then settles into the ground
        if (w.t > 14) { p.y -= dt * 0.4; if (w.t > 18) { releaseWreck(w); wrecks.splice(i, 1); } }
      }
    }
  }
  let wreckId = 0;
  const _e = new THREE.Euler();

  // ---------------------------------------------------------------- persistent emitters (burning structures and wrecks)
  const emitters = new Map();   // key -> { x, y, z, fire, rate, acc, size, life }
  function setEmitter(key, pos, height, opts) {
    emitters.set(key, { x: pos.x, y: pos.y + height, z: pos.z, fire: opts.fire || 0, rate: opts.rate, acc: Math.random(), size: opts.size, life: opts.life ?? Infinity, ember: opts.ember || 0, eAcc: 0 });
  }
  function updateEmitters(dt) {
    const rateK = T.smokeRate * (low() ? 0.5 : 1);
    for (const [key, em] of emitters) {
      em.life -= dt; if (em.life <= 0) { emitters.delete(key); continue; }
      em.acc += dt * em.rate * rateK * (em.fire > 0 ? 1.6 : 1);
      if (em.fire > 0) em.fire -= dt;
      const fade = Math.min(1, em.life / 8);
      // embers: a low red glow lying in the wreck while it smoulders
      if (em.ember > 0) {
        em.ember -= dt; em.eAcc += dt * 5;
        while (em.eAcc >= 1) {
          em.eAcc -= 1;
          const j = gl(em.x + rnd(em.size * 0.4), em.y - em.size * 0.2, em.z + rnd(em.size * 0.4), 0, 0.2, 0, 0.5 + Math.random() * 0.4, em.size * 0.9, em.size * 1.1, hdr(fireDeep, 1.6 * Math.min(1, em.ember / 6)), fireDeep, 0.5, 1, 0, SHAPE.GLOW);
          glow.fadeIn[j] = 0.3;
        }
      }
      while (em.acc >= 1) {
        em.acc -= 1;
        const j = sm(em.x + rnd(em.size * 0.6), em.y, em.z + rnd(em.size * 0.6), rnd(1), 3 + Math.random() * 3, rnd(1), 5 + Math.random() * 4, em.size * 0.6, em.size * (2.6 + Math.random() * 1.5),
          smokeDark, smokeCol, 0.75 * fade, 0.25, -0.5, 1);
        smoke.fadeIn[j] = 0.06;
        if (em.fire > 0) {
          for (let f = 0; f < 2; f++) gl(em.x + rnd(em.size * 0.7), em.y - em.size * 0.3 + Math.random() * em.size * 0.4, em.z + rnd(em.size * 0.7), rnd(0.6), 2 + Math.random() * 3, rnd(0.6), 0.5 + Math.random() * 0.6, em.size * 0.7, em.size * 0.2, hdr(fireHot, T.fireBright), fireDeep, 0.9, 1, -2);
          if (Math.random() < 0.15) { const s = gl(em.x, em.y, em.z, rnd(2), 4 + Math.random() * 5, rnd(2), 1 + Math.random(), 0.06, 0.04, hdr(sparkCol, 2), fireMid, 1, 0.6, 1, SHAPE.DOT); glow.fadeIn[s] = 0; }
        }
      }
    }
  }

  // ---------------------------------------------------------------- the weir: a standing veil of spray off the crest
  let weirAcc = 0;
  function weirSpray(dt) {
    const w = world()?.plan?.water?.weir, cam = game.camera; if (!w || !cam || dt <= 0) return;
    const d = Math.hypot(cam.position.x - w.x, cam.position.z - w.z); if (d > 700) return;
    const lm = world()?.landmarks?.weir, crest = lm?.crestY ?? lm?.crest ?? ((lm?.pos?.y ?? (world()?.waterLevel ?? -11)) + 1.6);
    const base = world()?.waterLevel ?? -11;
    weirAcc += dt * (low() ? 6 : 14);
    while (weirAcc >= 1) {
      weirAcc -= 1;
      const o = rnd(w.half - 8), down = 1 + Math.random() * 4;
      const x = w.x - w.dz * o + w.dx * down, z = w.z + w.dx * o + w.dz * down;
      const j = sm(x, base + 0.6 + Math.random() * (crest - base), z, w.dx * 2 + fx.wind.x * 0.4, 0.6 + Math.random() * 0.8, w.dz * 2 + fx.wind.z * 0.4,
        2.5 + Math.random() * 2, 1.2, 4 + Math.random() * 3, white, steamCol, 0.22, 0.8, -0.15, 1);
      smoke.fadeIn[j] = 0.25;
    }
  }

  // ---------------------------------------------------------------- enemy lights and damage smoke
  let trailAcc = 0;
  function enemyTrails(dt) {
    trailAcc += dt;
    if (trailAcc < 0.04 || !game.enemies?.list) return;
    const step = trailAcc; trailAcc = 0;
    const list = game.enemies.list, cp = game.camera?.position;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      // far enemies: half the puffs beyond 150 m, none beyond 350 m (the columns over burning targets matter more)
      const dc = cp ? cp.distanceToSquared(e.pos) : 0;
      if (dc > 350 * 350) continue;
      if (dc > 150 * 150 && ((e._fxSkip = !e._fxSkip))) continue;
      if (e.jamPower > 0.25 || (e.def?.jam && e.jamPower == null)) {
        e._fxPulse = (e._fxPulse || 0) - step;
        if (e._fxPulse <= 0) { e._fxPulse = 1.1 + Math.random() * 0.4; ring(e.pos, 14 + 22 * (e.jamPower ?? 0.6), 0.9, hdr(jamCol, 0.9 * (e.jamPower ?? 0.6)), 0.5); }
      }
      const diving = typeof e.state === 'string' && e.state.indexOf('div') === 0;
      const hurt = e.maxHp > 1 && e.hp < e.maxHp, crit = hurt && e.hp / e.maxHp <= 0.5;
      if (diving) sm(e.pos.x, e.pos.y, e.pos.z, rnd(0.4), rnd(0.4), rnd(0.4), 0.9, e.radius * 0.2, e.radius * 0.7, steamCol, smokeCol, 0.35, 1, -0.2, 1);
      if (hurt) {
        const pts = e.mesh?.userData?.smoke, sp = pts ? pts[(Math.random() * pts.length) | 0] : null;
        _v.copy(sp || _v2.set(0, 0, 0)); if (e.quat) _v.applyQuaternion(e.quat); _v.add(e.pos);
        sm(_v.x, _v.y, _v.z, rnd(0.6), 0.6 + rnd(0.4), rnd(0.6), crit ? 2.2 : 1.5, e.radius * 0.25, e.radius * (crit ? 1.3 : 0.9), smokeDark, smokeCol, crit ? 0.8 : 0.55, 1, -0.6, 1);
        if (crit && Math.random() < 0.6) gl(_v.x, _v.y, _v.z, 0, 0.5, 0, 0.2, e.radius * 0.45, e.radius * 0.2, hdr(fireMid, T.fireBright), fireDeep, 0.9, 1, -1);
        if (crit && Math.random() < step * 6) sparkBurst(_v, 3, 6, e.vel, { bias: 0.8, life: 0.4 });
      }
    }
    const bombs = game.enemies.bombs;
    if (bombs) for (let i = 0; i < bombs.length; i++) { const b = bombs[i]; if (b.alive !== false) sm(b.pos.x, b.pos.y, b.pos.z, 0, 0, 0, 0.7, 0.2, 0.6, steamCol, smokeCol, 0.4, 1, 0, 0.5); }
  }
  function writeHalos(night) {
    halo.count = 0;
    const list = game.enemies?.list, cam = game.camera;
    if (!list || !cam || T.haloScale <= 0) { halo.finish(fx.clock); return; }
    const t = fx.clock, gc = enemyGlowColor(), cp = cam.position, sizeK = T.haloScale * (0.55 + 1.5 * night), aK = 1.0;
    halo.uniforms.uMinPx.value = 4 - 1.6 * night;     // by day a light needs ~4 px to be found at all
    const put = (e, lights) => {
      const sc = e.mesh?.scale?.x || 1;
      for (let j = 0; j < lights.length; j++) {
        const L = lights[j]; if (L.size <= 0) continue;
        let lv = lightLevel(L.kind, L.phase, t), sz = 1;
        if (L.kind === 0 && e.lockedOn) { lv *= 1.3 + 0.7 * (Math.sin(t * 22) > 0 ? 1 : 0); sz = 2.2; }
        if (L.kind === 4 && e.jamPower != null) { lv *= 0.25 + 1.2 * e.jamPower; sz = 0.8 + e.jamPower * 1.6; }
        if (e.hp < e.maxHp && e.hp / e.maxHp <= 0.5 && Math.sin(t * 31 + j * 7) > 0.55) lv *= 0.15;   // damaged: lights stutter
        if (lv < 0.08) continue;
        _v.set(L.x * sc, L.y * sc, L.z * sc); if (e.quat) _v.applyQuaternion(e.quat); _v.add(e.pos);
        _v2.subVectors(cp, _v); const d = _v2.length(); _v.addScaledVector(_v2, Math.min(0.9, L.size * 0.6) / Math.max(d, 0.01));
        const r = L.kind === 0 ? gc.r : L.r, g = L.kind === 0 ? gc.g : L.g, b = L.kind === 0 ? gc.b : L.b;
        const strobe = L.kind === 2 ? 1.2 : 1, a = Math.min(1.6, lv * aK * strobe) * (d > 900 ? Math.max(0, 1 - (d - 900) / 700) : 1);
        halo.put(_v.x, _v.y, _v.z, L.size * sc * sizeK * sz * (L.kind === 2 ? 1.3 : 1), r * 1.6, g * 1.6, b * 1.6, a, SHAPE.GLOW);
      }
    };
    for (let i = 0; i < list.length; i++) { const e = list[i], ls = e.mesh?.userData?.lights; if (ls && e.mesh.visible !== false) put(e, ls); }
    const bombs = game.enemies.bombs;
    if (bombs) for (let i = 0; i < bombs.length; i++) { const b = bombs[i], ls = b.mesh?.userData?.lights; if (ls && b.alive !== false) put(b, ls); }
    const fk = flashK();
    for (let i = 0; i < 16; i++) if (FF.t[i] > 0) {
      const a = FF.t[i] / 0.35; FF.t[i] -= lastDtR;
      halo.put(FF.x[i], FF.y[i], FF.z[i], FF.s[i] * (0.6 + 0.4 * a), fireHot.r * 3, fireHot.g * 3, fireHot.b * 3, Math.min(1.6, 1.6 * a * fk), SHAPE.GLOW);
    }
    halo.finish(t);
  }
  const CONTACT_ASP = { scout: 1.7, kamikaze: 2.3, bomber: 1.6, splitter: 1.9, swarmlet: 1.5, carrier: 2.6, carrierPod: 1.7, jammer: 1.4, hunter: 1.9, courier: 2.5, heavy: 1.6 };
  function writeContacts(night) {
    contact.count = 0;
    const list = game.enemies?.list;
    if (list) {
      const a = 0.85 * (1 - 0.65 * night);
      for (let i = 0; i < list.length; i++) {
        const e = list[i]; if (!e.pos || e.mesh?.visible === false) continue;
        const r = (e.mesh?.userData?.radius || e.radius || 1.5) * (e.mesh?.scale?.x || 1);
        contact.put(e.pos.x, e.pos.y, e.pos.z, r * 0.7, contactCol.r, contactCol.g, contactCol.b, a, SHAPE.CONTACT, CONTACT_ASP[e.type] || e.def?.contactAsp || 1.6, 0);
      }
    }
    contact.finish(fx.clock);
  }

  // ---------------------------------------------------------------- the ram: the game's reward moment
  function ramBurst(pos, killed, boosted, enemy) {
    const pv = game.player?.vel, sp = pv ? pv.length() : 20;
    _v2.copy(pv || _v.set(0, 0, -1)).normalize();
    flash(pos, killed ? 5 + (boosted ? 2 : 0) : 3, killed ? 0.11 : 0.08, killed ? 0.75 : 0.5);   // at the camera: a bigger one whites out the whole feed
    ring(pos, killed ? 12 : 6, 0.18, hdr(fireHot, 0.8), 0.3);
    // white-hot shower thrown forward along the pilot's line, plus a wider burst
    sparkBurst(pos, killed ? 70 : 24, 10 + sp * 0.35, pv, { bias: 0.7, life: 0.9, dir: _v2, dirK: 0.6, size: 0.09 });
    sparkBurst(pos, killed ? 30 : 10, 26, null, { life: 0.35 });
    if (killed) {
      // debris that tumbles past the lens
      for (let i = 0; i < (boosted ? 16 : 10); i++) addDebris(pos.x, pos.y, pos.z, (pv?.x || 0) * 0.8 + rnd(12), (pv?.y || 0) * 0.8 + rnd(10) + 3, (pv?.z || 0) * 0.8 + rnd(12), 0.1 + Math.random() * 0.25, Math.random() < 0.4);
      fx.feed.glitch = Math.max(fx.feed.glitch, boosted ? 0.55 : 0.35);
      fx.feed.tear = Math.max(fx.feed.tear, 0.5);
      fx.feed.whiteout = Math.max(fx.feed.whiteout, boosted ? 0.3 : 0.18);
    }
  }

  // ---------------------------------------------------------------- events
  const E = game.events, subs = [];
  const on = (n, f) => subs.push(E.on(n, f));
  on('fx:shake', p => { fx.trauma = Math.min(1, fx.trauma + (p?.amount ?? 0.2)); });
  on('fx:hitstop', p => { fx.hitstop = Math.max(fx.hitstop, p?.duration ?? 0.06); });
  on('ram', p => {
    if (!p?.pos) return;
    ramBurst(p.pos, !!p.killed, !!p.boosted, p.enemy);
    fx.fovPunch += p.killed ? T.ramPunch * (p.boosted ? 1.4 : 1) : T.ramPunch * 0.4;
    fx.trauma = Math.min(1, fx.trauma + T.ramShake * (p.killed ? 1 : 0.6));
  });
  on('bump', p => { if (p?.pos) sparkBurst(p.pos, 14, 10); fx.trauma = Math.min(1, fx.trauma + 0.35); fx.feed.glitch = Math.max(fx.feed.glitch, 0.4); });
  on('ram:deflect', p => {
    const pos = p?.enemy?.pos || game.player?.pos; if (!pos) return;
    _v.copy(pos); if (game.player?.pos) _v.lerp(game.player.pos, 0.5);
    _v2.copy(game.player?.vel || _v2.set(0, 0, 1)).normalize().negate();
    sparkBurst(_v, 90, 24, null, { dir: _v2, dirK: 0.7, life: 0.7, size: 0.1 });
    flash(_v, 5, 0.08, 0.8); ring(_v, 7, 0.2, hdr(sparkCol, 1.5), 0.8);
    fx.trauma = Math.min(1, fx.trauma + 0.55); fx.feed.glitch = Math.max(fx.feed.glitch, 0.7); fx.feed.tear = Math.max(fx.feed.tear, 0.6);
    fx.fovPunch -= 3;
    // armour: a hard blue-white flash off the plates so the bounce reads as "that one needs more speed"
    const e = p?.enemy;
    if (e && (e.type === 'heavy' || e.def?.armorSpeed)) {
      flash(_v, 12, 0.14, 2.2); ring(_v, 10, 0.16, hdr(deflectCol, 2), 0.55);
      sparkBurst(_v, 40, 30, null, { dir: _v2, dirK: 0.4, life: 0.45, size: 0.12 });
    }
  });
  on('enemy:damaged', p => {
    const e = p?.enemy; if (!e?.pos) return;
    _v.copy(e.pos); if (game.player?.pos) _v.lerp(game.player.pos, 0.25);
    sparkBurst(_v, 18, 14, e.vel, { bias: 0.6, life: 0.5 });
    flash(_v, 3, 0.07, 0.6);
    for (let i = 0; i < 3; i++) sm(_v.x + rnd(0.5), _v.y + rnd(0.5), _v.z + rnd(0.5), rnd(1) + (e.vel ? e.vel.x * 0.3 : 0), 0.8, rnd(1) + (e.vel ? e.vel.z * 0.3 : 0), 1.6 + Math.random(), (e.radius || 1.5) * 0.3, (e.radius || 1.5) * 1.2, smokeDark, smokeCol, 0.7, 1, -0.4, 1);
  });
  on('enemy:killed', p => {
    const e = p?.enemy; if (!e) return;
    const cause = p.cause; if (cause === 'despawn' || cause === 'escape') return;
    const pos = p.pos || e.pos, r = e.radius || 1.5;
    if (cause === 'split') { sparkBurst(pos, 24, 12); flash(pos, 5, 0.1, 0.6); ring(pos, 8, 0.3, hdr(flashCol, 1), 0.4); _v.copy(pos); sm(pos.x, pos.y, pos.z, 0, 1, 0, 2, r, r * 3, smokeCol, smokeCol, 0.5, 1, -0.5, 1); return; }
    const big = e.isBoss || r >= 3;
    explosion(pos, e.isBoss ? r * 1.4 : r * (big ? 1.4 : 1.2), { vel: e.vel, ground: cause === 'crash', crater: cause === 'impact' && r > 1.8 });
    if (e.isBoss) for (let i = 0; i < 6; i++) { _v.set(pos.x + rnd(r * 1.6), pos.y + rnd(r * 0.6), pos.z + rnd(r * 1.6)); explosion(_v, r * 0.55, { debris: true }); }
    if (cause !== 'impact' && cause !== 'crash' && pos.y - surfaceY(pos.x, pos.z) > r * 2) spawnWreck(e, cause === 'ram' ? game.player?.vel : null);
    const d = camDist(pos); fx.trauma = Math.min(1, fx.trauma + clamp(r * 14 / (d + 20), 0, 0.5));
  });
  on('bomb:explode', p => {
    if (!p?.pos) return;
    const R0 = p.radius || 18, k = R0 * 0.32;
    explosion(p.pos, k, { debris: false, ground: true, crater: false, scorch: false });
    groundBlast(p.pos, R0);
    const d = camDist(p.pos); fx.trauma = Math.min(1, fx.trauma + clamp(60 / (d + 30), 0, 0.6));
  });
  on('target:damaged', p => {
    const t = p?.target; if (!t) return;
    _v.copy(p.pos || t.pos); if (!p.pos) _v.y += (t.height || 4) * 0.7;
    dust(_v, Math.min(8, 2 + (t.radius || 4) * 0.25), 5); sparkBurst(_v, 10, 10);
    if (t.alive && t.hp / t.maxHp < 0.55 && !emitters.has(t.id)) setEmitter(t.id, t.pos, (t.height || 4) * 0.8, { rate: 1.1, size: Math.min(6, 1.5 + (t.radius || 4) * 0.18) });
  });
  on('target:destroyed', p => {
    const t = p?.target; if (!t) return;
    const R = t.radius || 4, H = t.height || 4;
    _v.copy(t.pos); _v.y += H * 0.4;
    explosion(_v, Math.min(14, 3 + R * 0.45), { debris: true, crater: true });
    _v.y = t.pos.y + H * 0.8; explosion(_v, Math.min(8, 2 + R * 0.25), { debris: false, scorch: false });
    _v.y = t.pos.y + 1; dust(_v, Math.min(20, R * 1.2), 14);
    setEmitter(t.id, t.pos, Math.max(3, H * 0.22), { rate: 1.6, fire: 28, size: Math.min(8, 2 + R * 0.25) });
    const d = camDist(t.pos); fx.trauma = Math.min(1, fx.trauma + clamp(R * 6 / (d + 30), 0, 0.5));
  });
  on('player:destroyed', p => {
    if (p?.pos) {
      if (p.cause === 'water') splash(p.pos.x, p.pos.z, 2.5, game.player?.vel);
      else explosion(p.pos, 2.2, { vel: game.player?.vel, ground: p.cause === 'terrain' });
    }
    fx.trauma = 1;
  });
  on('player:damaged', p => {
    const a = p?.amount || 10;
    fx.trauma = Math.min(1, fx.trauma + clamp(a / 60, 0.15, 0.6));
    fx.feed.glitch = Math.max(fx.feed.glitch, clamp(a / 25, 0.15, 0.9));
  });
  on('skill:bonus', p => { fx.fovPunch += 2; fx.feed.bonus = 1; });
  on('enemy:escaped', p => {
    const e = p?.enemy; fx.feed.tear = Math.max(fx.feed.tear, 0.35);
    if (!e?.pos) return;
    // it is gone: a smear of light along its track and a fading heat shimmer
    _v2.copy(e.vel || _v2.set(0, 0, 1)); const sp = Math.max(20, _v2.length()); _v2.normalize();
    for (let i = 0; i < 18; i++) {
      const j = gl(e.pos.x - _v2.x * i * 1.5, e.pos.y - _v2.y * i * 1.5, e.pos.z - _v2.z * i * 1.5, _v2.x * sp * 1.6, _v2.y * sp * 1.6, _v2.z * sp * 1.6, 0.5, 0.25, 0.1, hdr(fireMid, 1.4), fireDeep, 0.7, 0, 0, SHAPE.STREAK);
      glow.stretch[j] = 0.06;
    }
    flash(e.pos, 4, 0.1, 0.4);
  });
  on('hunter:hit', p => {
    fx.trauma = Math.min(1, fx.trauma + 0.7); fx.feed.glitch = Math.max(fx.feed.glitch, 0.95); fx.feed.tear = Math.max(fx.feed.tear, 0.8);
    const pos = p?.enemy?.pos || game.player?.pos; if (pos) sparkBurst(pos, 40, 18, game.player?.vel, { life: 0.5 });
  });
  on('boss:phase', p => {
    const e = p?.enemy; if (!e?.pos) return;
    const r = e.radius || 9;
    // armour and hull plates blowing off as the carrier changes phase
    for (let i = 0; i < 3; i++) { _v.set(e.pos.x + rnd(r), e.pos.y + rnd(r * 0.4), e.pos.z + rnd(r)); explosion(_v, r * 0.28, { vel: e.vel, scorch: false }); }
    const d = camDist(e.pos); fx.trauma = Math.min(1, fx.trauma + clamp(r * 8 / (d + 40), 0, 0.4));
  });
  // telegraphs: a hard strobe and a short streak at the enemy that is about to commit
  on('enemy:telegraph', p => {
    const e = p?.enemy || game.enemies?.list?.find?.(x => x.id === p?.id); if (!e?.pos) return;
    const col = p.type === 'split' ? jamCol : sparkCol;
    flash(e.pos, (e.radius || 2) * 3, 0.09, 1.1);
    _v2.copy(e.vel || _v2.set(0, -1, 0)); if (_v2.lengthSq() < 0.01) _v2.set(0, -1, 0); _v2.normalize();
    for (let i = 0; i < 6; i++) { const j = gl(e.pos.x, e.pos.y, e.pos.z, _v2.x * 30 + rnd(3), _v2.y * 30 + rnd(3), _v2.z * 30 + rnd(3), 0.25, 0.12, 0.08, hdr(col, 2.5), fireMid, 1, 1, 0, SHAPE.STREAK); glow.stretch[j] = 0.05; }
    ring(e.pos, (e.radius || 2) * 4, 0.25, hdr(col, 1.4 * flashK()), 0.5);
  });
  // the carrier is shielded while its pods live: a ripple of light at the contact point
  on('enemy:immune', p => {
    const e = p?.enemy; if (!e?.pos) return;
    _v.copy(game.player?.pos || e.pos); _v.lerp(e.pos, 0.35);
    ring(_v, 8, 0.35, hdr(jamCol, 1.6 * flashK()), 0.7); ring(_v, 14, 0.5, hdr(jamCol, 0.8 * flashK()), 0.4);
    sparkBurst(_v, 20, 14, null, { life: 0.4 });
    fx.feed.glitch = Math.max(fx.feed.glitch, 0.35);
  });
  // the shield collapses
  on('boss:exposed', p => {
    const e = p?.enemy; if (!e?.pos) return;
    const r = e.radius || 12;
    ring(e.pos, r * 3.5, 0.6, hdr(jamCol, 2 * flashK()), 0.8); ring(e.pos, r * 2, 0.4, hdr(white, 1.5 * flashK()), 0.6);
    flash(e.pos, r * 2.5, 0.2, 1.2);
    for (let i = 0; i < 4; i++) { _v.set(e.pos.x + rnd(r), e.pos.y + rnd(r * 0.4), e.pos.z + rnd(r)); sparkBurst(_v, 30, 20, e.vel, { life: 0.8 }); }
    const d = camDist(e.pos); fx.trauma = Math.min(1, fx.trauma + clamp(r * 6 / (d + 40), 0, 0.35));
  });
  on('enemy:relocate', p => { const e = p?.enemy; if (e?.pos) ring(e.pos, 30, 0.6, hdr(jamCol, 1.2), 0.5); });
  on('mission:event', p => {
    const id = p?.id || '';
    if (id === 'powercut') { fx.feed.tear = Math.max(fx.feed.tear, 0.5); fx.feed.glitch = Math.max(fx.feed.glitch, 0.3); }
    if (id === 'jamming') fx.feed.tear = Math.max(fx.feed.tear, 0.7);
  });
  on('theme:changed', applyTheme);

  // ---------------------------------------------------------------- sub-systems
  const weather = createWeather(game, fx, { smoke, fine, glow, decals, splashSmall: (x, z) => decals.add(DECAL.RIPPLE, x, world()?.waterLevel ?? 0, z, 0.6, 0.8, 3) });
  const playerFx = createPlayerFx(game, fx, { smoke, fine, glow, decals, dust, splash, sparkBurst });
  fx.weather = weather; fx.playerFx = playerFx;
  fx.explosion = explosion; fx.sparkBurst = sparkBurst; fx.dust = dust; fx.splash = splash; fx.flash = flash; fx.ring = ring;
  fx.spawnWreck = spawnWreck; fx.ramBurst = ramBurst; fx.setEmitter = setEmitter; fx.addDebris = addDebris;

  fx.reset = () => {
    emitters.clear(); fx.trauma = 0; fx.fovPunch = 0; fx.hitstop = 0; fx.timeScale = 1;
    for (const k in fx.feed) fx.feed[k] = 0;
    smoke.clear(); fine.clear(); glow.clear(); decals.clear();
    DB.life.fill(0); debrisMesh.count = 0;
    while (wrecks.length) releaseWreck(wrecks.pop());
    boomI = 0; boomLight.intensity = 0;
    weather.reset(); playerFx.reset();
  };

  // rotor wash: smoke and dust right under the drone is pushed down and out
  const makeWash = P => (i, dt) => {
    const pl = game.player; if (!pl?.alive) return;
    const dx = P.x[i] - pl.pos.x, dz = P.z[i] - pl.pos.z, dy = P.y[i] - pl.pos.y;
    if (dy > 2 || dy < -14) return;
    const h2 = dx * dx + dz * dz; if (h2 > 64) return;
    const th = pl.flight?.thrust ?? 0.5, k = th * 30 * dt * (1 - Math.sqrt(h2) / 8), inv = 1 / Math.sqrt(h2 + 0.5);
    P.vx[i] += dx * inv * k; P.vz[i] += dz * inv * k; P.vy[i] -= k * 0.8 * (dy > -6 ? 1 : 0.3);
  };
  const washHook = makeWash(smoke), fineWash = makeWash(fine);

  // ---------------------------------------------------------------- shader warm-up
  // Everything created late (wrecks, every enemy and bomb model, the bolt, decals, debris, each sprite pool)
  // is drawn once, far under the terrain, for the first two frames, so its programs (and the shadow depth
  // programs) compile at load instead of hitching the first kill or the first lightning strike.
  let warm = null, warmFrames = 0, warmedOnce = false;
  game.events?.on?.('theme:changed', () => { warmedOnce = false; });
  function warmUp() {
    warm = new THREE.Group(); warm.name = 'fx-warmup'; warm.position.set(0, -600, 0);
    for (const t of MODEL_TYPES) {
      const w = createWreckMesh(t); w.castShadow = true; warm.add(w);
      if (!wreckPool.has(t)) wreckPool.set(t, []);
      warm.add(createEnemyMesh(t));
    }
    warm.add(createBombMesh());
    warm.traverse(o => { o.frustumCulled = false; });
    game.scene.add(warm);
    decals.add(DECAL.SCORCH, 0, -600, 0, 1, 0.2, 1); decals.add(DECAL.RIPPLE, 0, -600, 0, 1, 0.2, 1);
    addDebris(0, -600, 0, 0, 0, 0, 0.1, false);
    for (const P of [smoke, fine, glow]) { const j = P.spawn(0, -600, 0, 0, 0, 0, 0.2, 1, 1, SHAPE.SMOKE); P.color(j, white, white, 0.01, 0); }
    weather.warm?.(true);
  }
  /** Compile everything fx can draw now (call behind a fade: briefing, mission start). Safe to call repeatedly. */
  fx.prewarm = () => {
    if (!game.scene) return;
    if (!warm && !warmedOnce) { warmUp(); warmFrames = 1; warmedOnce = true; }   // once per look; removed again two frames later by update()
    try { if (game.renderer && game.camera) game.renderer.compile(game.scene, game.camera); } catch (err) { /* compile is best effort */ }
  };
  function warmDone() {
    // keep the wreck hulls: they become the first entries of the wreck pool
    for (let i = warm.children.length - 1; i >= 0; i--) {
      const o = warm.children[i];
      if (o.name.startsWith('wreck:') && wreckPool.get(o.name.slice(6)).length < 2) { o.frustumCulled = true; o.removeFromParent(); wreckPool.get(o.name.slice(6)).push(o); }
      else if (o.name.startsWith('wreck:')) o.removeFromParent();
    }
    warm.removeFromParent(); warm = null; weather.warm?.(false);
  }

  /** dtReal: wall-clock frame time (for hit-stop and shake); dt: simulation time (for particles). */
  fx.update = (dtReal, dt) => {
    lastDtR = dtReal || 0;
    // feel
    if (fx.hitstop > 0) { fx.hitstop -= dtReal; fx.timeScale = T.hitstopScale; } else fx.timeScale = 1;
    fx.trauma = Math.max(0, fx.trauma - T.shakeDecay * dtReal);
    fx.fovPunch *= Math.exp(-T.punchDecay * dtReal); if (Math.abs(fx.fovPunch) < 0.01) fx.fovPunch = 0;
    fx.clock += dt;
    setEnemyTime(fx.clock);
    if (warmFrames < 3 && game.scene) { if (warmFrames === 0) warmUp(); else if (warmFrames === 2 && warm) warmDone(); warmFrames++; }

    const cam = game.camera, w = world();
    if (cam && w?.windAt) w.windAt(cam.position, fx.wind); else if (w?.wind) fx.wind.copy(w.wind); else fx.wind.set(0, 0, 0);
    const pl = game.player;
    if (pl?.alive && pl.vel && !game.freeCam) fx.camVel.copy(pl.vel); else fx.camVel.set(0, 0, 0);
    const night = w?.sky?.mood?.night ?? 0;

    updateEmitters(dt);
    weirSpray(dt);
    enemyTrails(dt);
    updateWrecks(dt);
    updateDebris(dt);
    weather.update(dtReal, dt);
    playerFx.update(dtReal, dt);

    if (game.renderer) game.renderer.getDrawingBufferSize(_res); else _res.set(1280, 720);
    const fog = game.scene?.fog || null;
    smoke.sync(fog, _res.x, _res.y); fine.sync(fog, _res.x, _res.y); glow.sync(fog, _res.x, _res.y); halo.sync(fog, _res.x, _res.y); contact.sync(fog, _res.x, _res.y);
    smoke.update(dt, fx.wind, fx.camVel, fx.clock, washHook);
    fine.update(dt, fx.wind, fx.camVel, fx.clock, fineWash);
    glow.update(dt, fx.wind, fx.camVel, fx.clock, null);
    writeHalos(night);
    writeContacts(night);
    // lit pools (smoke, dust, spray) darken at night and catch lightning; contacts keep their own darkness
    smoke.uniforms.uLight.value = fine.uniforms.uLight.value = (1 - night * 0.72) + (fx.lightning || 0) * 0.8;
    decals.update(dt, fog);

    if (boomI > 0) { boomI = Math.max(0, boomI - boomMax * dt * 5); boomLight.intensity = boomI; } else boomLight.intensity = 0;
  };

  fx.dispose = () => { subs.forEach(u => u()); weather.dispose?.(); playerFx.dispose?.(); group.removeFromParent(); };
  return fx;
}
