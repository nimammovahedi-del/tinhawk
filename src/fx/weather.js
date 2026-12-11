// Weather effects driven by world.weather { rain, lightning, gust, wind, vis } and world.windAt:
//   rain     streaks in a box that travels with the camera; each drop falls with the wind and is drawn
//            stretched along its velocity RELATIVE to the camera, so at speed the rain comes at you
//   splashes tiny ground splashes and river ripples near the drone
//   mist     soft banks lying in the river trench and low ground (dawn, rain, night)
//   lightning jagged bolts with branches and re-strikes, world.sky.flash, ground strike sparks and
//            scorch, emits weather:lightning { pos, distance } (audio delays thunder by distance)
//   gusts    leaves and dust blown through the frame when a gust rolls past
// Created and updated by fx (effects.js). No allocations per frame.
import * as THREE from 'three';
import { registerTuning } from '../config.js';
import { clamp } from '../core/math.js';
import { createSprites, SHAPE } from './particles.js';
import { DECAL } from './decals.js';

const T = registerTuning('weather', {
  rainDrops: 4400, rainBox: 22, rainFall: 17, rainStretch: 0.055, rainAlpha: 0.55,
  mist: 1, leaves: 1, boltEvery: 11, boltWidth: 2.2,
}, {
  rainDrops: { min: 0, max: 6000, step: 100 }, rainBox: { min: 10, max: 60, step: 1 }, rainFall: { min: 4, max: 30, step: 0.5 }, rainStretch: { min: 0, max: 0.15, step: 0.005 },
  rainAlpha: { min: 0, max: 1, step: 0.01 }, mist: { min: 0, max: 3, step: 0.05 }, leaves: { min: 0, max: 3, step: 0.05 }, boltEvery: { min: 2, max: 60, step: 0.5 }, boltWidth: { min: 0.3, max: 8, step: 0.1 },
});

const MAX_DROPS = 6000, MAX_MIST = 70, BOLT_SEG = 220;
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _c = new THREE.Color(), _w = new THREE.Vector3();
const rnd = (a = 1) => (Math.random() - 0.5) * 2 * a;

export function createWeather(game, fx, { smoke, fine, glow, decals }) {
  const group = new THREE.Group(); group.name = 'weather';
  fx.group.add(group);
  const low = () => game.settings?.quality === 'low';
  const world = () => game.world;
  const surf = (x, z) => world()?.surfaceAt ? world().surfaceAt(x, z) : (world()?.heightAt ? world().heightAt(x, z) : 0);

  // ---------------------------------------------------------------- rain
  const rain = createSprites(MAX_DROPS, { near: [0.35, 1.4], order: 7 });
  group.add(rain.mesh);
  const dx = new Float32Array(MAX_DROPS), dy = new Float32Array(MAX_DROPS), dz = new Float32Array(MAX_DROPS), dk = new Float32Array(MAX_DROPS);
  for (let i = 0; i < MAX_DROPS; i++) { dx[i] = rnd(1); dy[i] = rnd(1); dz[i] = rnd(1); dk[i] = 0.75 + Math.random() * 0.5; }
  let rainInit = false;
  const rainCol = new THREE.Color();

  // ---------------------------------------------------------------- mist banks
  const mist = createSprites(MAX_MIST, { near: [6, 40], order: 3 });
  group.add(mist.mesh);
  const M = { x: new Float32Array(MAX_MIST), y: new Float32Array(MAX_MIST), z: new Float32Array(MAX_MIST), s: new Float32Array(MAX_MIST), a: new Float32Array(MAX_MIST), on: new Uint8Array(MAX_MIST) };
  const mistCol = new THREE.Color();
  let mistAmt = 0;
  function placeMist(i, cx, cz, near) {
    const w = world();
    for (let tries = 0; tries < 10; tries++) {
      const ang = Math.random() * 6.283, r = (near ? 30 : 180) + Math.random() * (near ? 380 : 260);
      const x = cx + Math.cos(ang) * r, z = cz + Math.sin(ang) * r;
      const g = surf(x, z), wet = w?.waterDepth ? w.waterDepth(x, z) > 0 : false;
      const lowGround = wet || g < (w?.waterLevel ?? -7) + 7;
      if (!lowGround && Math.random() > 0.22) continue;
      M.s[i] = (lowGround ? 7 : 5) + Math.random() * 5;
      M.x[i] = x; M.z[i] = z; M.y[i] = g + M.s[i] * 0.42 + Math.random() * (lowGround ? 3 : 1.5); M.a[i] = lowGround ? 1 : 0.55; M.on[i] = 1;
      return;
    }
    M.on[i] = 0;
  }

  // ---------------------------------------------------------------- lightning bolt (one ribbon mesh, rebuilt per strike)
  const boltPos = new Float32Array(BOLT_SEG * 2 * 6 * 3), boltA = new Float32Array(BOLT_SEG * 2 * 6), boltI = new Float32Array(BOLT_SEG * 2 * 6);
  const boltGeo = new THREE.BufferGeometry();
  boltGeo.setAttribute('position', new THREE.BufferAttribute(boltPos, 3).setUsage(THREE.DynamicDrawUsage));
  boltGeo.setAttribute('aA', new THREE.BufferAttribute(boltA, 1).setUsage(THREE.DynamicDrawUsage));
  boltGeo.setAttribute('aI', new THREE.BufferAttribute(boltI, 1).setUsage(THREE.DynamicDrawUsage));
  boltGeo.setDrawRange(0, 0);
  const boltMat = new THREE.ShaderMaterial({
    uniforms: { uI: { value: 0 }, uCol: { value: new THREE.Color(2.4, 2.6, 3.4) } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: 'attribute float aA, aI; varying float vA, vI; void main(){ vA = aA; vI = aI; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform float uI; uniform vec3 uCol; varying float vA, vI; void main(){ float c = 1.0 - abs(vA); gl_FragColor = vec4(uCol * uI * vI * c * c, 1.0); }',
  });
  const bolt = new THREE.Mesh(boltGeo, boltMat);
  bolt.frustumCulled = false; bolt.renderOrder = 8; bolt.visible = false;
  group.add(bolt);
  const pts = [];                       // scratch polyline points (allocated once)
  for (let i = 0; i < 260; i++) pts.push(new THREE.Vector3());
  let vCount = 0;
  const QP = new Float32Array(12), QI = [0, 1, 2, 0, 2, 3], QA = [-1, 1, 1, -1, 1, -1];
  function ribbon(a, b, w, camPos, alpha) {
    if (vCount + 12 > BOLT_SEG * 2 * 6) return;
    _v.subVectors(b, a); _v2.subVectors(camPos, a); _v3.crossVectors(_v, _v2).normalize().multiplyScalar(w);
    // one quad (two triangles), aA = -1..1 across the width for a soft core
    QP[0] = a.x - _v3.x; QP[1] = a.y - _v3.y; QP[2] = a.z - _v3.z; QP[3] = a.x + _v3.x; QP[4] = a.y + _v3.y; QP[5] = a.z + _v3.z;
    QP[6] = b.x + _v3.x; QP[7] = b.y + _v3.y; QP[8] = b.z + _v3.z; QP[9] = b.x - _v3.x; QP[10] = b.y - _v3.y; QP[11] = b.z - _v3.z;
    for (let j = 0; j < 6; j++) {
      const o = QI[j] * 3, v = vCount++;
      boltPos[v * 3] = QP[o]; boltPos[v * 3 + 1] = QP[o + 1]; boltPos[v * 3 + 2] = QP[o + 2];
      boltA[v] = QA[j]; boltI[v] = alpha;
    }
  }
  function jag(a, b, n, rough, out, start) {
    // random walk from a to b with n segments (no recursion, no allocation)
    for (let i = 0; i <= n; i++) {
      const t = i / n, p = out[start + i];
      p.lerpVectors(a, b, t);
      if (i > 0 && i < n) { const k = rough * Math.sin(t * Math.PI); p.x += rnd(k); p.z += rnd(k); p.y += rnd(k * 0.3); p.add(_w.copy(out[start + i - 1]).sub(_v.lerpVectors(a, b, (i - 1) / n)).multiplyScalar(0.55)); }
    }
  }
  const boltTop = new THREE.Vector3(), boltGround = new THREE.Vector3(), boltBranchA = new THREE.Vector3(), boltBranchB = new THREE.Vector3();
  function buildBolt(top, ground, camPos) {
    vCount = 0;
    const len = top.distanceTo(ground), n = 46;
    const W = T.boltWidth * clamp(camPos.distanceTo(ground) / 500, 0.6, 3);
    jag(top, ground, n, len * 0.09, pts, 0);
    for (let i = 0; i < n; i++) { ribbon(pts[i], pts[i + 1], W * (2.0 - 0.7 * i / n), camPos, 1); }   // hot core
    for (let i = 0; i < n; i++) { ribbon(pts[i], pts[i + 1], W * 4, camPos, 0.35); }     // inner glow
    for (let i = 0; i < n; i++) { ribbon(pts[i], pts[i + 1], W * 10, camPos, 0.12); }    // outer sheath
    const nb = 3 + ((Math.random() * 4) | 0);
    for (let b = 0; b < nb; b++) {
      const at = 4 + ((Math.random() * (n * 0.65)) | 0);
      boltBranchA.copy(pts[at]);
      _v.subVectors(ground, top).normalize();
      boltBranchB.copy(boltBranchA).addScaledVector(_v, len * (0.12 + Math.random() * 0.25)).add(_v2.set(rnd(len * 0.18), 0, rnd(len * 0.18)));
      const m = 14, base = n + 1 + b * (m + 1);
      if (base + m >= pts.length) break;
      jag(boltBranchA, boltBranchB, m, len * 0.05, pts, base);
      for (let i = 0; i < m; i++) ribbon(pts[base + i], pts[base + i + 1], W * 0.55 * (1 - i / m), camPos, 1);
    }
    boltGeo.attributes.position.needsUpdate = true; boltGeo.attributes.aA.needsUpdate = true; boltGeo.attributes.aI.needsUpdate = true;
    boltGeo.setDrawRange(0, vCount);
  }
  // glow sprites along the channel and a cloud glow on the bolt's side of the sky (clamped nearer the camera so fog keeps it)
  const boltGlowCol = new THREE.Color(0.7, 0.78, 1.0);
  function boltGlow(k, cp, channel = true) {
    const fk = game.tuning?.post?.flashScale ?? 1, Wd = T.boltWidth * clamp(cp.distanceTo(boltGround) / 500, 0.6, 3);
    if (channel) for (let i = 0; i <= 46; i += 3) {
      const p = pts[i], j = glow.spawn(p.x, p.y, p.z, 0, 0, 0, 0.16, Wd * 14, Wd * 18, SHAPE.GLOW);
      glow.color(j, _c.copy(boltGlowCol).multiplyScalar(1.6 * k * fk), boltGlowCol, 0.5 * k, 0); glow.fadeIn[j] = 0;
    }
    _v.subVectors(boltTop, cp); const d = _v.length(), near = Math.min(d, 650); _v.multiplyScalar(near / d).add(cp);
    const j = glow.spawn(_v.x, _v.y, _v.z, 0, 0, 0, 0.28, near * 0.7, near * 0.9, SHAPE.GLOW);
    glow.color(j, _c.copy(boltGlowCol).multiplyScalar(0.9 * k * fk), boltGlowCol, 0.45 * k, 0); glow.fadeIn[j] = 0;
  }
  let boltPulseDone = -1;
  let boltT = -1, boltPulse = [0, 0.07, 0.19, 0.31], boltDur = 0.45, nextStrike = 8 + Math.random() * 10, gustKick = 0;
  const strikePos = new THREE.Vector3();
  /** Lightning now. pos: ground point (optional, else random around the camera). cloud: intra-cloud flash only. */
  function strike(pos = null, cloud = false) {
    const cam = game.camera, w = world(); if (!cam) return;
    const cp = cam.position;
    if (pos) strikePos.copy(pos);
    else {
      const ang = Math.random() * 6.283, d = Math.random() < 0.12 ? 110 + Math.random() * 200 : 300 + Math.random() * 1300;
      strikePos.set(cp.x + Math.cos(ang) * d, 0, cp.z + Math.sin(ang) * d);
    }
    strikePos.y = surf(strikePos.x, strikePos.z);
    const dist = strikePos.distanceTo(cp);
    if (!cloud) {
      boltGround.copy(strikePos);
      boltTop.set(strikePos.x + rnd(160), 420 + Math.random() * 140, strikePos.z + rnd(160));
      buildBolt(boltTop, boltGround, cp);
      bolt.visible = true;
    }
    boltT = 0; boltDur = 0.35 + Math.random() * 0.3; boltPulse[2] = 0.14 + Math.random() * 0.1; boltPulse[3] = cloud ? 9 : 0.26 + Math.random() * 0.12;
    const amt = clamp(1.25 - dist / 1800, 0.35, 1) * (cloud ? 0.55 : 1);
    w?.sky?.flash?.(amt * 0.7);          // flatter sky flash; the light is localised by boltGlow
    boltPulseDone = 0;
    if (!cloud) boltGlow(amt, cp);
    else { _v.copy(boltTop.set(strikePos.x, 500, strikePos.z)); boltGlow(amt * 0.6, cp, false); }
    fx.lightning = amt;
    if (!cloud) {
      game.events.emit('weather:lightning', { pos: strikePos.clone(), distance: dist });
      if (dist < 700) fx.feed.zap = Math.max(fx.feed.zap, clamp(1 - dist / 700, 0.25, 1));
      if (dist < 600) {
        fx.flash(strikePos, 20, 0.2, 1.4);
        _v.copy(strikePos); _v.y += 1;
        fx.sparkBurst(_v, 60, 22, null, { life: 0.8, size: 0.14 });
        fx.dust(_v, 6, 10);
        decals.add(DECAL.SCORCH, strikePos.x, strikePos.y, strikePos.z, 7, 60, 1);
        fx.trauma = Math.min(1, fx.trauma + clamp(1 - dist / 600, 0, 0.5));
      }
    } else game.events.emit('weather:lightning', { pos: strikePos.clone(), distance: dist, cloud: true });
  }

  // ---------------------------------------------------------------- events
  const subs = [];
  subs.push(game.events.on('mission:event', p => {
    const id = p?.id || '';
    if (id === 'lightning-strike' || id === 'lightning') {
      let pos = p.pos && typeof p.pos.x === 'number' ? _v3.copy(p.pos) : null;
      if (!pos && game.player?.pos) { const pp = game.player.pos, a = Math.random() * 6.283; pos = _v3.set(pp.x + Math.cos(a) * (60 + Math.random() * 90), 0, pp.z + Math.sin(a) * (60 + Math.random() * 90)); }
      strike(pos);
    }
    if (id === 'gustfront' || id === 'gust') gustKick = 1;
    if (id === 'lightning-warning' && p.pos && typeof p.pos.x === 'number') {
      // a faint pre-strike leader: the air over the strike point starts to glow and crackle
      let k = 0; for (let i = 1; i < 4; i++) if (WARN.t[i] < WARN.t[k]) k = i;
      WARN.x[k] = p.pos.x; WARN.z[k] = p.pos.z; WARN.t[k] = p.seconds || 2; WARN.max[k] = WARN.t[k];
    }
  }));

  // ---------------------------------------------------------------- update
  const WARN = { x: new Float32Array(4), z: new Float32Array(4), t: new Float32Array(4), max: new Float32Array(4) };
  const leaderCol = new THREE.Color(0.55, 0.65, 1.0);
  function updateWarnings(dt) {
    const fk = game.tuning?.post?.flashScale ?? 1;
    for (let i = 0; i < 4; i++) {
      if (WARN.t[i] <= 0) continue;
      WARN.t[i] -= dt;
      const prog = 1 - WARN.t[i] / WARN.max[i], g = surf(WARN.x[i], WARN.z[i]);
      // a ground glow that swells, and leader sparks flickering up the column
      if (Math.random() < 0.5) { const j = glow.spawn(WARN.x[i], g + 1, WARN.z[i], 0, 0, 0, 0.12, 6 + prog * 10, 8 + prog * 12, SHAPE.GLOW); glow.color(j, _c.copy(leaderCol).multiplyScalar((0.4 + prog) * fk), leaderCol, 0.25 + prog * 0.35, 0); glow.fadeIn[j] = 0; }
      const n = 1 + (prog * 3) | 0;
      for (let k = 0; k < n; k++) {
        const h = Math.random() * (20 + prog * 60);
        const j = glow.spawn(WARN.x[i] + rnd(3), g + h, WARN.z[i] + rnd(3), rnd(6), rnd(10), rnd(6), 0.08, 0.15, 0.1, SHAPE.STREAK);
        glow.color(j, _c.copy(leaderCol).multiplyScalar(2.5 * fk), leaderCol, 0.4 + prog * 0.5, 0); glow.stretch[j] = 0.12; glow.fadeIn[j] = 0;
      }
    }
  }
  const leafCols = [new THREE.Color('#5a4a2c'), new THREE.Color('#6b6a3a'), new THREE.Color('#3f4a2a'), new THREE.Color('#7a5a34')];
  const dustCol = new THREE.Color();
  let leafAcc = 0, dustAcc = 0, splashAcc = 0, lastStrikeCheck = 0;
  const weather = {
    strike, group,
    /** Shader warm-up (fx): draw a degenerate bolt for a couple of frames so its program compiles at load. */
    warm(on) { if (boltT >= 0) return; bolt.visible = on; boltGeo.setDrawRange(0, on ? 6 : 0); boltMat.uniforms.uI.value = 0; },
    get rainCount() { return rain.count; },
    reset() { WARN.t.fill(0); boltT = -1; bolt.visible = false; gustKick = 0; nextStrike = 6 + Math.random() * 8; rainInit = false; for (let i = 0; i < MAX_MIST; i++) M.on[i] = 0; },
    update(dtReal, dt) {
      const w = world(), cam = game.camera; if (!w || !cam) return;
      const W = w.weather || { rain: 0, lightning: 0, gust: 0, wind: 0, vis: 1, id: 'day' };
      const cp = cam.position, mood = w.sky?.mood, night = mood?.night ?? 0;
      const fog = game.scene?.fog || null;
      const res = rain.uniforms.uRes.value; if (game.renderer) game.renderer.getDrawingBufferSize(res);
      rain.sync(fog, res.x, res.y); mist.sync(fog, res.x, res.y);
      const flashNow = fx.lightning || 0;

      // ---- rain
      rain.count = 0;
      const want = Math.min(low() ? 800 : MAX_DROPS, Math.round(T.rainDrops * Math.pow(clamp(W.rain, 0, 1), 1.4)));   // storm clearly heavier than rain
      if (want > 0) {
        const B = T.rainBox, fall = T.rainFall, wnd = fx.wind, cv = fx.camVel;
        if (!rainInit) { rainInit = true; }
        rainCol.copy(fog ? fog.color : _c.set('#9aa0a4')).lerp(_c.set('#f4f6f8'), 0.8 - night * 0.35).multiplyScalar(1 + flashNow * 2.5);
        const a = T.rainAlpha * (0.55 + 0.45 * W.rain) * (1 - night * 0.35);
        for (let i = 0; i < want; i++) {
          const k = dk[i];
          // drop positions live in a unit cube that scrolls with the wind; wrapped around the camera
          dx[i] += (wnd.x * 1.2) * dt / (2 * B); dz[i] += (wnd.z * 1.2) * dt / (2 * B); dy[i] -= fall * k * dt / (2 * B);
          let x = cp.x + (((dx[i] * 2 * B - cp.x) % (2 * B)) + 3 * B) % (2 * B) - B;
          let y = cp.y + (((dy[i] * 2 * B - cp.y) % (2 * B)) + 3 * B) % (2 * B) - B;
          let z = cp.z + (((dz[i] * 2 * B - cp.z) % (2 * B)) + 3 * B) % (2 * B) - B;
          const vx = wnd.x * 1.2 - cv.x, vy = -fall * k - cv.y, vz = wnd.z * 1.2 - cv.z;
          // the nearest streaks are wider and brighter: they are what sells the rain on an FPV feed
          const dd = (x - cp.x) * (x - cp.x) + (y - cp.y) * (y - cp.y) + (z - cp.z) * (z - cp.z), near = dd < 49 ? 1 + (1 - dd / 49) * 0.8 : 1;
          rain.putStreak(x, y, z, (0.02 + k * 0.014) * near, rainCol.r, rainCol.g, rainCol.b, Math.min(1, a * k * near), vx, vy, vz, T.rainStretch);
        }
        // splashes on the ground / water close below
        const g = surf(cp.x, cp.z), agl = cp.y - g;
        if (agl < 35) {
          splashAcc += dt * W.rain * (low() ? 50 : 120) * (1 - agl / 35);
          const wl = w.waterLevel ?? -7;
          while (splashAcc >= 1) {
            splashAcc -= 1;
            const sx = cp.x + rnd(22), sz = cp.z + rnd(22), sy = surf(sx, sz);
            const wet = w.waterDepth ? w.waterDepth(sx, sz) > 0 : false;
            if (wet && Math.random() < 0.35) decals.add(DECAL.RIPPLE, sx, wl, sz, 0.5 + Math.random() * 0.6, 0.7, 3);
            const j = fine.spawn(sx, sy + 0.05, sz, rnd(0.6), 1.2 + Math.random() * 1.6, rnd(0.6), 0.25, 0.05, 0.03, SHAPE.STREAK);
            fine.color(j, rainCol, rainCol, 0.7, 0); fine.motion(j, 0.5, 9.8, 0); fine.stretch[j] = 0.03; fine.fadeIn[j] = 0;
          }
        }
      }
      rain.finish(fx.clock);

      // ---- lightning
      updateWarnings(dt);
      fx.lightning = Math.max(0, (fx.lightning || 0) - dtReal * 4);
      if (W.lightning > 0.02 && game.state !== 'paused') {
        nextStrike -= dt;
        if (nextStrike <= 0) {
          strike(null, Math.random() < 0.28);
          nextStrike = (T.boltEvery / clamp(W.lightning, 0.1, 1)) * (0.25 + Math.random() * 1.2);
        }
      }
      if (boltT >= 0) {
        boltT += dtReal;
        let I = 0;
        for (let pi = 0; pi < 4; pi++) { const d = boltT - boltPulse[pi]; if (d >= 0 && d < 0.09) I = Math.max(I, 1 - d / 0.09); }
        // re-strikes: each pulse flickers the sky and the channel glow again, a little weaker
        for (let pi = boltPulseDone + 1; pi < 4; pi++) if (boltT >= boltPulse[pi]) {
          boltPulseDone = pi; const kk = 0.75 - pi * 0.12;
          w.sky?.flash?.(0.5 * kk); fx.lightning = Math.max(fx.lightning || 0, 0.6 * kk);
          if (game.camera) boltGlow(kk, game.camera.position, bolt.visible);
        }
        boltMat.uniforms.uI.value = I;
        if (boltT > boltDur && boltT > boltPulse[3] + 0.1) { boltT = -1; bolt.visible = false; }
      }

      // ---- mist banks: dawn, rain, a little at night, more when visibility is low
      const id = W.id || mood?.id || '';
      const target = T.mist * clamp((id === 'dawn' ? 1 : 0) + W.rain * 0.45 + night * 0.25 + (1 - (W.vis ?? 1)) * 1.2, 0, 1.3) * (low() ? 0.6 : 1);
      mistAmt += (target - mistAmt) * Math.min(1, dt * 0.5 + (mistAmt === 0 ? 1 : 0));
      mist.count = 0;
      if (mistAmt > 0.02) {
        mistCol.copy(fog ? fog.color : _c.set('#c0c4c4')).lerp(_c.set('#f2f0ea'), 0.25 - night * 0.2).multiplyScalar(1 + flashNow * 1.5);
        const live = Math.round(MAX_MIST * Math.min(1, mistAmt));
        for (let i = 0; i < live; i++) {
          if (!M.on[i] || Math.hypot(M.x[i] - cp.x, M.z[i] - cp.z) > 520) placeMist(i, cp.x, cp.z, !M.on[i]);
          if (!M.on[i]) continue;
          M.x[i] += fx.wind.x * 0.25 * dt; M.z[i] += fx.wind.z * 0.25 * dt;
          mist.put(M.x[i], M.y[i], M.z[i], M.s[i], mistCol.r, mistCol.g, mistCol.b, 0.3 * Math.min(1, mistAmt) * M.a[i], SHAPE.MIST, 6, 0);
        }
      }
      mist.finish(fx.clock);

      // ---- leaves and dust in gusts
      _w.copy(fx.wind); _w.y = 0;
      const ws = _w.length(), base = Math.max(1, W.wind || 1);
      gustKick = Math.max(0, gustKick - dt * 0.25);
      const gust = clamp((ws - base * 0.95) / (base * 0.5), 0, 1) * clamp(W.gust * 1.3, 0, 1) + gustKick;
      if (gust > 0.05 && ws > 2) {
        _w.multiplyScalar(1 / ws);
        const g = surf(cp.x, cp.z), agl = cp.y - g;
        leafAcc += dt * gust * T.leaves * (low() ? 20 : 55) * clamp(1.4 - agl / 80, 0.2, 1);
        while (leafAcc >= 1) {
          leafAcc -= 1;
          // upwind of the camera so they blow through the frame
          // upwind and close, so they whip across the lens big enough to read in one frame
          const x = cp.x - _w.x * (3 + Math.random() * 14) + rnd(9), z = cp.z - _w.z * (3 + Math.random() * 14) + rnd(9);
          const y = Math.max(surf(x, z) + 0.5, cp.y + rnd(5));
          const sz = 0.18 + Math.random() * 0.16;
          const j = fine.spawn(x, y, z, fx.wind.x * 1.3, rnd(2), fx.wind.z * 1.3, 2 + Math.random() * 2, sz, sz, SHAPE.LEAF);
          const lc = leafCols[(Math.random() * leafCols.length) | 0];
          fine.color(j, lc, lc, 1, 0.9); fine.motion(j, 1.6, 0.8, 1); fine.vrot[j] = rnd(9); fine.asp[j] = 1; fine.fadeIn[j] = 0.1;
        }
        if (agl < 30) {
          dustCol.set(game.theme?.road || '#a09580');
          dustAcc += dt * gust * (low() ? 5 : 12) * (1 - agl / 30);
          while (dustAcc >= 1) {
            dustAcc -= 1;
            const x = cp.x - _w.x * (4 + Math.random() * 26) + rnd(18), z = cp.z - _w.z * (4 + Math.random() * 26) + rnd(18);
            const wet = w.waterDepth ? w.waterDepth(x, z) > 0 : false;
            if (wet && W.rain < 0.2) continue;
            const sz = 4 + Math.random() * 5, y = surf(x, z) + sz * 0.4;
            const j = smoke.spawn(x, y, z, fx.wind.x * 1.2, 0.6, fx.wind.z * 1.2, 3 + Math.random() * 2, 1.5, sz, SHAPE.SMOKE);
            smoke.color(j, wet ? mistCol : dustCol, wet ? mistCol : dustCol, 0.24, 0); smoke.motion(j, 1.2, -0.25, 1);
          }
        }
      }
    },
    dispose() { subs.forEach(u => u()); group.removeFromParent(); },
  };
  return weather;
}
