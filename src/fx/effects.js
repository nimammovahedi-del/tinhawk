// Explosions, smoke, sparks, debris, shock rings, plus screen-shake trauma, FOV punch and hit-stop.
// Everything is pooled: four draw calls for all particles regardless of count.
import * as THREE from 'three';
import { registerTuning } from '../config.js';
import { clamp } from '../core/math.js';

const T = registerTuning('fx', {
  hitstopScale: 0.06,     // time scale during hit-stop
  shakeDecay: 1.9,        // trauma units per second
  punchDecay: 7,          // fov punch exponential decay (1/s)
  ramPunch: 7,            // degrees of fov punch on a killing ram
  ramShake: 0.45,
  explosionScale: 1,
  smokeRate: 1,
}, {
  hitstopScale: { min: 0, max: 1, step: 0.01 }, shakeDecay: { min: 0.2, max: 6, step: 0.1 }, punchDecay: { min: 1, max: 20, step: 0.5 },
  ramPunch: { min: 0, max: 25, step: 0.5 }, ramShake: { min: 0, max: 1, step: 0.01 }, explosionScale: { min: 0.3, max: 3, step: 0.05 }, smokeRate: { min: 0, max: 3, step: 0.1 },
});

const MAX_FIRE = 320, MAX_SMOKE = 520, MAX_DEBRIS = 160, MAX_SPARKS = 700, MAX_RINGS = 10;
const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _q = new THREE.Quaternion(), _c = new THREE.Color(), _v = new THREE.Vector3();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

function makePool(n) {
  return { n, count: 0, cursor: 0,
    x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), vx: new Float32Array(n), vy: new Float32Array(n), vz: new Float32Array(n),
    life: new Float32Array(n), max: new Float32Array(n), s0: new Float32Array(n), s1: new Float32Array(n), drag: new Float32Array(n), grav: new Float32Array(n),
    rot: new Float32Array(n), kind: new Uint8Array(n) };
}
function alloc(pool) { const i = pool.cursor; pool.cursor = (pool.cursor + 1) % pool.n; return i; }

export function createFx(game) {
  const group = new THREE.Group(); group.name = 'fx';
  if (game.scene) game.scene.add(group);

  // ---- render objects ----
  const blob = new THREE.IcosahedronGeometry(1, 0);
  const fireMesh = new THREE.InstancedMesh(blob, new THREE.MeshBasicMaterial({ toneMapped: false, fog: true }), MAX_FIRE);
  const smokeMesh = new THREE.InstancedMesh(blob, new THREE.MeshStandardMaterial({ roughness: 1, flatShading: true, transparent: true, opacity: 0.9 }), MAX_SMOKE);
  const debrisMesh = new THREE.InstancedMesh(new THREE.TetrahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color: '#2b2f3a', roughness: 0.9, flatShading: true }), MAX_DEBRIS);
  for (const m of [fireMesh, smokeMesh, debrisMesh]) {
    m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < m.count; i++) { m.setMatrixAt(i, ZERO); if (m !== debrisMesh) m.setColorAt(i, _c.set('#ffffff')); }
    if (m.instanceColor) m.instanceColor.setUsage(THREE.DynamicDrawUsage);
    group.add(m);
  }
  const sparkGeo = new THREE.BufferGeometry();
  const sparkPos = new Float32Array(MAX_SPARKS * 3), sparkCol = new Float32Array(MAX_SPARKS * 3);
  sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3).setUsage(THREE.DynamicDrawUsage));
  sparkGeo.setAttribute('color', new THREE.BufferAttribute(sparkCol, 3).setUsage(THREE.DynamicDrawUsage));
  const sparkMesh = new THREE.Points(sparkGeo, new THREE.PointsMaterial({ size: 0.55, sizeAttenuation: true, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false }));
  sparkMesh.frustumCulled = false; group.add(sparkMesh);
  const rings = [];
  const ringGeo = new THREE.RingGeometry(0.82, 1, 28);
  for (let i = 0; i < MAX_RINGS; i++) {
    const r = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending, fog: false }));
    r.visible = false; r.userData = { life: 0, max: 1, size: 1 }; rings.push(r); group.add(r);
  }
  let ringCursor = 0;

  const fire = makePool(MAX_FIRE), smoke = makePool(MAX_SMOKE), debris = makePool(MAX_DEBRIS), sparks = makePool(MAX_SPARKS);
  const fireRamp = [new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color()];
  const smokeCol = new THREE.Color('#6a6460'), smokeDark = new THREE.Color('#2a2826'), dustCol = new THREE.Color('#b8a890');
  function applyTheme() {
    const th = game.theme || {};
    const f = th.fire || ['#fff0b0', '#ffb44a', '#f0683a', '#6a5e5a'];
    f.forEach((c, i) => fireRamp[i].set(c));
    smokeCol.set(f[3]); smokeDark.copy(smokeCol).multiplyScalar(0.45);
    debrisMesh.material.color.set(th.enemy || '#2b2f3a');
    smokeMesh.material.flatShading = th.flat !== false; smokeMesh.material.needsUpdate = true;
  }
  applyTheme();

  // ---- spawners ----
  function puff(pool, kind, x, y, z, vx, vy, vz, life, s0, s1, drag, grav) {
    const i = alloc(pool);
    pool.x[i] = x; pool.y[i] = y; pool.z[i] = z; pool.vx[i] = vx; pool.vy[i] = vy; pool.vz[i] = vz;
    pool.life[i] = pool.max[i] = life; pool.s0[i] = s0; pool.s1[i] = s1; pool.drag[i] = drag; pool.grav[i] = grav; pool.kind[i] = kind; pool.rot[i] = Math.random() * 6.28;
  }
  const rnd = (a = 1) => (Math.random() - 0.5) * 2 * a;

  /** Chunky fireball + smoke + debris + sparks + ring. size is roughly the radius of the thing that blew up. */
  function explosion(pos, size = 2, opts = {}) {
    const k = size * T.explosionScale, vel = opts.vel || null, bx = vel ? vel.x * 0.35 : 0, by = vel ? vel.y * 0.35 : 0, bz = vel ? vel.z * 0.35 : 0;
    const nFire = clamp(Math.round(5 + k * 2.2), 5, 26), nSmoke = clamp(Math.round(4 + k * 1.6), 4, 20), nDebris = opts.debris === false ? 0 : clamp(Math.round(4 + k * 2), 4, 22), nSparks = clamp(Math.round(14 + k * 8), 14, 90);
    for (let i = 0; i < nFire; i++) { const sp = 2 + k * 2.2; puff(fire, 0, pos.x + rnd(k * 0.5), pos.y + rnd(k * 0.5), pos.z + rnd(k * 0.5), bx + rnd(sp), by + rnd(sp) + k * 0.6, bz + rnd(sp), 0.35 + Math.random() * 0.45, k * (0.55 + Math.random() * 0.5), k * 0.2, 2.6, -1); }
    for (let i = 0; i < nSmoke; i++) { const sp = 1.5 + k * 1.4; puff(smoke, 0, pos.x + rnd(k * 0.7), pos.y + rnd(k * 0.7), pos.z + rnd(k * 0.7), bx * 0.6 + rnd(sp), by * 0.6 + rnd(sp) + 1.5, bz * 0.6 + rnd(sp), 1.2 + Math.random() * 1.5, k * 0.4, k * (0.9 + Math.random() * 0.7), 1.6, -1.6); }
    for (let i = 0; i < nDebris; i++) { const sp = 7 + k * 3.5; puff(debris, 0, pos.x, pos.y, pos.z, bx * 1.6 + rnd(sp), by * 1.6 + rnd(sp) + 4, bz * 1.6 + rnd(sp), 1.2 + Math.random() * 1.4, 0.18 + Math.random() * 0.3 * Math.min(k, 3), 0.05, 0.25, 16); }
    for (let i = 0; i < nSparks; i++) { const sp = 12 + k * 6; puff(sparks, 0, pos.x, pos.y, pos.z, bx + rnd(sp), by + rnd(sp), bz + rnd(sp), 0.25 + Math.random() * 0.5, 1, 0, 2.2, 9); }
    ring(pos, k * 5, 0.38, fireRamp[0]);
  }
  function sparkBurst(pos, n = 16, speed = 16, vel = null) {
    for (let i = 0; i < n; i++) puff(sparks, 0, pos.x, pos.y, pos.z, (vel ? vel.x * 0.5 : 0) + rnd(speed), (vel ? vel.y * 0.5 : 0) + rnd(speed), (vel ? vel.z * 0.5 : 0) + rnd(speed), 0.18 + Math.random() * 0.35, 1, 0, 2.5, 9);
  }
  function dust(pos, size = 3, n = 6) {
    for (let i = 0; i < n; i++) puff(smoke, 1, pos.x + rnd(size), pos.y + Math.random() * size * 0.5, pos.z + rnd(size), rnd(size), 1 + Math.random() * 2.5, rnd(size), 0.9 + Math.random() * 0.9, size * 0.3, size * (0.6 + Math.random() * 0.4), 1.8, -0.6);
  }
  function ring(pos, size, life, color) {
    const r = rings[ringCursor]; ringCursor = (ringCursor + 1) % MAX_RINGS;
    r.position.copy(pos); r.userData.life = r.userData.max = life; r.userData.size = size; r.material.color.copy(color); r.visible = true;
  }

  // ---- persistent emitters (burning / smoking structures) ----
  const emitters = new Map();   // key -> { x, y, z, fire (seconds left), rate, acc, size }
  function setEmitter(key, pos, height, opts) {
    emitters.set(key, { x: pos.x, y: pos.y + height, z: pos.z, fire: opts.fire || 0, rate: opts.rate, acc: Math.random(), size: opts.size });
  }

  // ---- screen feel state ----
  const fx = { group, trauma: 0, fovPunch: 0, hitstop: 0, timeScale: 1, explosion, sparkBurst, dust, applyTheme };

  // ---- events ----
  const E = game.events, subs = [];
  const on = (n, f) => subs.push(E.on(n, f));
  on('fx:shake', p => { fx.trauma = Math.min(1, fx.trauma + (p?.amount ?? 0.2)); });
  on('fx:hitstop', p => { fx.hitstop = Math.max(fx.hitstop, p?.duration ?? 0.06); });
  on('ram', p => {
    if (!p?.pos) return;
    sparkBurst(p.pos, p.killed ? 26 : 16, p.killed ? 22 : 14, game.player?.vel);
    fx.fovPunch += p.killed ? T.ramPunch * (p.boosted ? 1.4 : 1) : T.ramPunch * 0.4;
    fx.trauma = Math.min(1, fx.trauma + T.ramShake * (p.killed ? 1 : 0.6));
  });
  on('bump', p => { if (p?.pos) sparkBurst(p.pos, 10, 9); fx.trauma = Math.min(1, fx.trauma + 0.35); });
  on('enemy:killed', p => {
    const e = p?.enemy; if (!e || p.cause === 'despawn') return;
    const pos = p.pos || e.pos, r = e.radius || 1.5;
    if (p.cause === 'split') { sparkBurst(pos, 20, 12); dust(pos, r, 4); return; }
    explosion(pos, e.isBoss ? r * 1.6 : r * 1.25, { vel: e.vel });
    if (e.isBoss) for (let i = 0; i < 5; i++) { _v.set(pos.x + rnd(r * 1.6), pos.y + rnd(r * 0.6), pos.z + rnd(r * 1.6)); explosion(_v, r * 0.8); }
    const cam = game.camera;
    if (cam) { const d = cam.position.distanceTo(pos); fx.trauma = Math.min(1, fx.trauma + clamp(r * 14 / (d + 20), 0, 0.5)); }
  });
  on('bomb:explode', p => {
    if (!p?.pos) return;
    explosion(p.pos, (p.radius || 18) * 0.32, { debris: false }); dust(p.pos, (p.radius || 18) * 0.45, 8);
    const cam = game.camera; if (cam) fx.trauma = Math.min(1, fx.trauma + clamp(60 / (cam.position.distanceTo(p.pos) + 30), 0, 0.6));
  });
  on('target:damaged', p => {
    const t = p?.target; if (!t) return;
    _v.copy(p.pos || t.pos); if (!p.pos) _v.y += t.height * 0.7;
    dust(_v, Math.min(8, 2 + t.radius * 0.25), 5); sparkBurst(_v, 8, 10);
    if (t.alive && t.hp / t.maxHp < 0.55 && !emitters.has(t.id)) setEmitter(t.id, t.pos, t.height * 0.8, { rate: 1.1, size: Math.min(6, 1.5 + t.radius * 0.18) });
  });
  on('target:destroyed', p => {
    const t = p?.target; if (!t) return;
    _v.copy(t.pos); _v.y += t.height * 0.4;
    explosion(_v, Math.min(14, 3 + t.radius * 0.45), { debris: true });
    _v.y = t.pos.y + 1; dust(_v, Math.min(20, t.radius * 1.2), 12);
    setEmitter(t.id, t.pos, Math.max(3, t.height * 0.22), { rate: 1.6, fire: 28, size: Math.min(8, 2 + t.radius * 0.25) });
    const cam = game.camera; if (cam) fx.trauma = Math.min(1, fx.trauma + clamp(t.radius * 6 / (cam.position.distanceTo(t.pos) + 30), 0, 0.5));
  });
  on('player:destroyed', p => { if (p?.pos) explosion(p.pos, 2.4); fx.trauma = 1; });
  on('player:launch', p => { const pad = p?.pad; if (pad?.pos) { _v.copy(pad.pos); _v.y += 1; dust(_v, 5, 10); } });
  on('player:damaged', p => { fx.trauma = Math.min(1, fx.trauma + clamp((p?.amount || 10) / 60, 0.15, 0.6)); });
  on('theme:changed', applyTheme);

  fx.reset = () => {
    emitters.clear(); fx.trauma = 0; fx.fovPunch = 0; fx.hitstop = 0; fx.timeScale = 1;
    for (const pool of [fire, smoke, debris, sparks]) pool.life.fill(0);
    for (const r of rings) r.visible = false;
  };

  let trailAcc = 0;
  /** dtReal: wall-clock frame time (for hit-stop and shake); dt: simulation time (for particles). */
  fx.update = (dtReal, dt) => {
    // feel
    if (fx.hitstop > 0) { fx.hitstop -= dtReal; fx.timeScale = T.hitstopScale; } else fx.timeScale = 1;
    fx.trauma = Math.max(0, fx.trauma - T.shakeDecay * dtReal);
    fx.fovPunch *= Math.exp(-T.punchDecay * dtReal); if (fx.fovPunch < 0.01) fx.fovPunch = 0;

    // emitters
    const wind = game.world?.wind;
    const wx = wind ? wind.x * 0.5 : 0, wz = wind ? wind.z * 0.5 : 0;
    for (const em of emitters.values()) {
      em.acc += dt * em.rate * T.smokeRate;
      if (em.fire > 0) em.fire -= dt;
      while (em.acc >= 1) {
        em.acc -= 1;
        puff(smoke, 0, em.x + rnd(em.size), em.y, em.z + rnd(em.size), wx + rnd(1), 5 + Math.random() * 4, wz + rnd(1), 3.2 + Math.random() * 2, em.size * 0.5, em.size * (1.6 + Math.random()), 0.3, -0.8);
        if (em.fire > 0) puff(fire, 0, em.x + rnd(em.size), em.y - 1, em.z + rnd(em.size), rnd(1), 3 + Math.random() * 3, rnd(1), 0.5 + Math.random() * 0.5, em.size * 0.6, em.size * 0.15, 1, -2);
      }
    }
    // smoke trails for diving and wounded enemies
    trailAcc += dt;
    if (trailAcc > 0.045 && game.enemies?.list) {
      trailAcc = 0;
      const list = game.enemies.list;
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        const diving = typeof e.state === 'string' && e.state.indexOf('div') === 0;
        if (diving || (e.hp < e.maxHp && e.maxHp > 1 && Math.random() < 0.5)) {
          puff(smoke, diving ? 1 : 0, e.pos.x, e.pos.y, e.pos.z, rnd(0.6), rnd(0.6) + 0.5, rnd(0.6), diving ? 0.8 : 1.3, e.radius * 0.25, e.radius * (diving ? 0.6 : 0.9), 1, -0.5);
        }
      }
      const bombs = game.enemies.bombs;
      if (bombs) for (let i = 0; i < bombs.length; i++) { const b = bombs[i]; if (b.alive !== false) puff(smoke, 1, b.pos.x, b.pos.y, b.pos.z, 0, 0, 0, 0.5, 0.25, 0.5, 1, 0); }
    }

    // integrate + write instances
    step(fire, dt, wx, wz); step(smoke, dt, wx, wz); step(debris, dt, 0, 0); step(sparks, dt, 0, 0);
    for (let i = 0; i < MAX_FIRE; i++) {
      if (fire.life[i] <= 0) { if (fire.kind[i] !== 255) { fireMesh.setMatrixAt(i, ZERO); fire.kind[i] = 255; } continue; }
      const t = 1 - fire.life[i] / fire.max[i], s = fire.s0[i] + (fire.s1[i] - fire.s0[i]) * t * t;
      const grow = Math.min(1, t * 9);
      _p.set(fire.x[i], fire.y[i], fire.z[i]); _s.setScalar(s * grow); _q.setFromAxisAngle(_v.set(0.3, 1, 0.2).normalize(), fire.rot[i]);
      fireMesh.setMatrixAt(i, _m.compose(_p, _q, _s));
      const seg = Math.min(2.999, t * 3), k = Math.floor(seg);
      fireMesh.setColorAt(i, _c.copy(fireRamp[k]).lerp(fireRamp[k + 1], seg - k));
    }
    for (let i = 0; i < MAX_SMOKE; i++) {
      if (smoke.life[i] <= 0) { if (smoke.kind[i] !== 255) { smokeMesh.setMatrixAt(i, ZERO); smoke.kind[i] = 255; } continue; }
      const t = 1 - smoke.life[i] / smoke.max[i], s = (smoke.s0[i] + (smoke.s1[i] - smoke.s0[i]) * Math.sqrt(t)) * (t > 0.7 ? (1 - t) / 0.3 : 1);
      _p.set(smoke.x[i], smoke.y[i], smoke.z[i]); _s.setScalar(Math.max(0.0001, s)); _q.setFromAxisAngle(_v.set(0.3, 1, 0.2).normalize(), smoke.rot[i] + t);
      smokeMesh.setMatrixAt(i, _m.compose(_p, _q, _s));
      smokeMesh.setColorAt(i, smoke.kind[i] === 1 ? _c.copy(dustCol) : _c.copy(smokeDark).lerp(smokeCol, t));
    }
    for (let i = 0; i < MAX_DEBRIS; i++) {
      if (debris.life[i] <= 0) { if (debris.kind[i] !== 255) { debrisMesh.setMatrixAt(i, ZERO); debris.kind[i] = 255; } continue; }
      const t = 1 - debris.life[i] / debris.max[i];
      _p.set(debris.x[i], debris.y[i], debris.z[i]); _s.setScalar(debris.s0[i] * (t > 0.8 ? (1 - t) / 0.2 : 1) + 0.0001); _q.setFromAxisAngle(_v.set(0.5, 0.6, 0.62).normalize(), debris.rot[i] + t * 14);
      debrisMesh.setMatrixAt(i, _m.compose(_p, _q, _s));
    }
    fireMesh.instanceMatrix.needsUpdate = true; fireMesh.instanceColor.needsUpdate = true;
    smokeMesh.instanceMatrix.needsUpdate = true; smokeMesh.instanceColor.needsUpdate = true;
    debrisMesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < MAX_SPARKS; i++) {
      const o = i * 3;
      if (sparks.life[i] <= 0) { sparkPos[o + 1] = -9999; continue; }
      const k = sparks.life[i] / sparks.max[i];
      sparkPos[o] = sparks.x[i]; sparkPos[o + 1] = sparks.y[i]; sparkPos[o + 2] = sparks.z[i];
      _c.copy(fireRamp[1]).lerp(fireRamp[0], k);
      sparkCol[o] = _c.r * k; sparkCol[o + 1] = _c.g * k; sparkCol[o + 2] = _c.b * k;
    }
    sparkGeo.attributes.position.needsUpdate = true; sparkGeo.attributes.color.needsUpdate = true;
    const cam = game.camera;
    for (const r of rings) {
      if (!r.visible) continue;
      r.userData.life -= dt;
      if (r.userData.life <= 0) { r.visible = false; continue; }
      const t = 1 - r.userData.life / r.userData.max, s = r.userData.size * (0.15 + 0.85 * (1 - (1 - t) * (1 - t)));
      r.scale.setScalar(s); r.material.opacity = (1 - t) * 0.7; if (cam) r.quaternion.copy(cam.quaternion);
    }
  };

  function step(pool, dt, wx, wz) {
    for (let i = 0; i < pool.n; i++) {
      if (pool.life[i] <= 0) continue;
      pool.life[i] -= dt;
      const d = Math.exp(-pool.drag[i] * dt);
      pool.vx[i] = pool.vx[i] * d + wx * dt * 0.6; pool.vy[i] = pool.vy[i] * d - pool.grav[i] * dt; pool.vz[i] = pool.vz[i] * d + wz * dt * 0.6;
      pool.x[i] += pool.vx[i] * dt; pool.y[i] += pool.vy[i] * dt; pool.z[i] += pool.vz[i] * dt;
    }
  }

  fx.dispose = () => { subs.forEach(u => u()); group.removeFromParent(); };
  return fx;
}
