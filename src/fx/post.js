// Post-processing: optional bloom, then the analog "video feed" pass. The feed reacts to the flight:
//   weak signal      tearing bands, line jitter, colour loss, a hum bar, rolling vertical hold, then snow
//   jamming          herringbone interference, wobbling lines, chroma crawl, tearing
//   lightning        a burst of static and white lines (fx.feed.zap)
//   hard hits        macro-block glitch and channel split (fx.feed.glitch), torn lines (fx.feed.tear)
//   close explosion  white-out that blooms then recovers (fx.feed.whiteout)
//   rain             drops on the lens that slide down when slow and streak outward at speed, wet smear
//   low battery      brown-out: dim, sepia, flickering supply
// Subtle when all is well; everything decays within a second or two so the feed never stays unreadable.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { registerTuning } from '../config.js';
import { damp, clamp } from '../core/math.js';

const NO_LENS = Object.freeze({ barrel: 1, ca: 1, grain: 1, vignette: 1 });
const T = registerTuning('post', {
  enabled: true, bloom: true, bloomScale: 1, staticScale: 1, grainScale: 1, distortionScale: 1, lensRain: 1, feedFx: 1, flashScale: 1,
}, { bloomScale: { min: 0, max: 3, step: 0.05 }, staticScale: { min: 0, max: 2, step: 0.05 }, grainScale: { min: 0, max: 3, step: 0.05 }, distortionScale: { min: 0, max: 3, step: 0.05 },
  lensRain: { min: 0, max: 2, step: 0.05 }, feedFx: { min: 0, max: 2, step: 0.05 } });

const FeedShader = {
  uniforms: {
    tDiffuse: { value: null }, time: { value: 0 }, res: { value: new THREE.Vector2(1280, 720) },
    stat: { value: 0 }, jam: { value: 0 }, roll: { value: 0 }, tear: { value: 0 }, glitch: { value: 0 }, white: { value: 0 }, brown: { value: 0 }, zap: { value: 0 },
    rain: { value: 0 }, wet: { value: 0 }, flowK: { value: 0 }, bonus: { value: 0 },
    grain: { value: 0.03 }, scan: { value: 0 }, ca: { value: 0.0006 }, barrel: { value: 0.04 },
    vignette: { value: 0.3 }, sat: { value: 1 }, flash: { value: 0 }, hurt: { value: 0 }, dead: { value: 0 },
  },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    varying vec2 vUv; uniform sampler2D tDiffuse; uniform vec2 res;
    uniform float time, stat, jam, roll, tear, glitch, white, brown, zap, rain, wet, flowK, bonus;
    uniform float grain, scan, ca, barrel, vignette, sat, flash, hurt, dead;
    float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
    vec2 hash2(vec2 p){ return vec2(hash(p), hash(p + 17.31)); }
    float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y); }

    // one layer of lens drops in lattice space q (cell id -> drop); returns refraction offset (xy) and coverage (z)
    vec3 dropCell(vec2 q, float density, float t, float rate, vec2 stretch){
      vec2 id = floor(q), f = fract(q) - 0.5;
      vec2 h = hash2(id);
      float life = fract(t * rate + h.x * 7.13);
      float on = step(h.y, density) * smoothstep(0.0, 0.06, life) * (1.0 - smoothstep(0.55, 1.0, life));
      vec2 o = (hash2(id + 3.7) - 0.5) * 0.45;
      vec2 d = (f - o) / stretch;
      float r = 0.1 + 0.16 * hash(id + 9.1);
      float L = length(d);
      float m = (1.0 - smoothstep(r * 0.75, r, L)) * on;
      return vec3(-d * (1.0 - L / r) * 0.9, m);
    }
    vec3 lensDrops(vec2 uv){
      if (rain < 0.005) return vec3(0.0);
      float asp = res.x / res.y;
      vec2 c = (uv - 0.5) * vec2(asp, 1.0);
      // slow: drops sit and slide down; fast: airflow drives them outward from the centre
      vec2 qs = uv * vec2(asp, 1.0) * 9.0 + vec2(0.0, time * 0.06);
      vec3 a = dropCell(qs, rain * 0.55, time, 0.11, vec2(1.0, 1.25));
      vec3 a2 = dropCell(qs * 1.9 + 4.3, rain * 0.45, time, 0.17, vec2(1.0, 1.1));
      float rr = length(c) + 0.03;
      vec2 qp = vec2(atan(c.y, c.x) / 6.2832 * 46.0, log(rr) * 7.0 - time * 2.4);
      vec3 b = dropCell(qp, rain * 0.7, time, 0.6, vec2(0.55, 2.6));
      vec3 s1 = a + a2 * 0.8;
      vec3 r = mix(s1, b, flowK);
      r.xy *= 0.03;
      return r;
    }

    void main(){
      vec2 c = vUv - 0.5; float r2 = dot(c, c);
      // the lens bend reaches exactly the picture's corners, never past them (post.render widens the camera to match)
      vec2 uv = 0.5 + c * (1.0 + barrel * r2 * 2.0) / (1.0 + barrel);
      float s = clamp(stat, 0.0, 1.0);
      float tick = floor(time * 18.0), gt = floor(time * 26.0);
      // rolling vertical hold
      float rollOff = roll * fract(time * (0.35 + roll * 0.9));
      uv.y = fract(uv.y + rollOff);
      // tearing bands and line jitter (signal, jamming, hits)
      float tr = max(tear, s * 0.8);
      float row = floor(uv.y * 72.0);
      float band = step(1.0 - tr * 0.24, hash(vec2(row, tick)));
      uv.x += band * (hash(vec2(row + 3.0, tick)) - 0.5) * 0.14 * tr;
      uv.x += (hash(vec2(floor(uv.y * res.y * 0.5), tick)) - 0.5) * 0.006 * max(s, jam * 0.6);
      uv.x += tear * 0.025 * sin(uv.y * 9.0 + time * 23.0) * step(0.5, sin(uv.y * 3.0 - time * 7.0));
      uv.y += step(0.985, hash(vec2(tick, 7.0))) * s * 0.03;
      // jamming: wobbling lines
      uv.x += jam * 0.0045 * sin(uv.y * res.y * 0.21 + time * 70.0) + jam * 0.012 * sin(uv.y * 5.0 + time * 3.1);
      // macro-block glitch on a hard hit
      if (glitch > 0.01) {
        vec2 blk = floor(uv * vec2(22.0, 13.0));
        float hb = hash(blk + gt);
        if (hb < glitch * 0.32) uv += (hash2(blk + gt * 1.3) - 0.5) * vec2(0.12, 0.03) * glitch;
        if (hash(vec2(row, gt)) < glitch * 0.15) uv.x += 0.05 * glitch;
      }
      // drops on the lens refract what is behind them
      #ifdef LOW
      vec3 dr = vec3(0.0);
      #else
      vec3 dr = lensDrops(uv) * T_LENS;
      uv += dr.xy * dr.z;
      #endif
      // chroma fringe stays gentle in the middle 60% of the frame (thin masts must not turn into rainbows)
      float a = ca * mix(0.5, 1.0, smoothstep(0.3, 0.5, max(abs(c.x), abs(c.y)))) * (1.0 + s * 7.0 + glitch * 16.0 + jam * 7.0 + bonus * 4.0 + zap * 6.0) * (1.0 + r2 * 5.0);
      vec3 col = vec3(texture2D(tDiffuse, uv + vec2(a, 0.0)).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - vec2(a, 0.0)).b);
      // wet lens smear: soft patches where the water film blurs and lifts the image
      #ifndef LOW
      if (wet > 0.01) {
        float m = wet * smoothstep(0.35, 0.85, vn(uv * vec2(3.0, 2.2) + vec2(0.0, time * 0.02)) * 0.7 + vn(uv * 9.0) * 0.3);
        float o = 0.004 + 0.006 * wet;
        vec3 bl = (texture2D(tDiffuse, uv + vec2(o, 0.0)).rgb + texture2D(tDiffuse, uv - vec2(o, 0.0)).rgb + texture2D(tDiffuse, uv + vec2(0.0, o)).rgb + texture2D(tDiffuse, uv - vec2(0.0, o)).rgb) * 0.25;
        col = mix(col, bl * 1.04 + 0.015, m * 0.85);
      }
      // each drop: darker body, a bright rim where its edge catches the light, a highlight on its lower side
      col *= 1.0 - dr.z * 0.12;
      col += smoothstep(0.25, 0.9, dr.z * (1.0 - dr.z) * 4.0) * 0.07;
      col += dr.z * smoothstep(0.0, 0.01, -dr.y) * 0.07;
      #endif
      float l = dot(col, vec3(0.3, 0.59, 0.11));
      col = mix(vec3(l), col, sat * (1.0 - s * 0.75) * (1.0 - jam * 0.35));
      // brown-out: dim, sepia, supply flicker
      if (brown > 0.0) {
        float fl = 0.75 + 0.25 * step(0.55, hash(vec2(floor(time * 13.0), 3.0)));
        col = mix(col, vec3(l) * vec3(1.12, 0.94, 0.68), brown * 0.7);
        col *= 1.0 - brown * 0.55 * fl;
        col *= 1.0 - brown * 0.25 * smoothstep(0.0, 0.5, abs(fract(vUv.y * 0.5 + time * 0.7) - 0.5));
      }
      float n = hash(uv * res + fract(time) * 91.7) - 0.5;
      col += n * (grain + s * 0.5 + zap * 0.4 + jam * 0.12);
      // jamming herringbone
      col += jam * 0.09 * sin(gl_FragCoord.x * 1.1 + gl_FragCoord.y * 0.55 + time * 90.0) * (0.6 + 0.4 * sin(vUv.y * 40.0 + time * 9.0));
      // hum bar and rolling sync bar
      col *= 1.0 - 0.18 * max(s, jam * 0.7) * (0.5 + 0.5 * sin((vUv.y + time * 0.27) * 6.2832));
      float barPos = fract(-time * (0.35 + roll * 0.9));
      float bd = abs(vUv.y - barPos); bd = min(bd, 1.0 - bd);
      col *= 1.0 - roll * 0.9 * (1.0 - smoothstep(0.0, 0.035, bd));
      // snow takes over as the link dies; lightning adds a burst
      float snow = hash(floor(uv * res * 0.5) + tick * 1.7);
      col = mix(col, vec3(snow * 0.9), clamp(smoothstep(0.55, 1.0, s) * 0.9 + dead * 0.9 + zap * 0.35, 0.0, 1.0));
      col += zap * step(0.965, hash(vec2(row, gt))) * 0.7;
      col *= 1.0 - scan * (0.5 + 0.5 * sin(gl_FragCoord.y * 2.094));
      col *= 1.0 - vignette * smoothstep(0.12, 0.55, r2);
      col *= 1.0 + bonus * 0.12;
      col += flash;
      // white-out: the sensor saturates and blooms
      col = mix(col, vec3(1.0, 0.98, 0.94), white * 0.85);
      col += white * 0.5 * smoothstep(0.15, 0.8, l);
      col = mix(col, vec3(0.85, 0.08, 0.05), hurt * smoothstep(0.08, 0.5, r2));
      gl_FragColor = vec4(col, 1.0);
    }`,
};

/**
 * UnrealBloomPass without its last step. The stock pass blends the glow back over its input; here the input is the
 * multisampled scene target, and drawing into that again costs a second full multisample resolve. The glow is left
 * in glowTexture instead and the output pass adds it, which gives the same picture.
 */
class GlowPass extends UnrealBloomPass {
  get glowTexture() { return this.renderTargetsHorizontal[0].texture; }
  render(renderer, writeBuffer, readBuffer) {
    renderer.getClearColor(this._oldClearColor);
    const oldAlpha = renderer.getClearAlpha(), oldAutoClear = renderer.autoClear;
    renderer.autoClear = false; renderer.setClearColor(this.clearColor, 0);
    const draw = (material, target) => { this._fsQuad.material = material; renderer.setRenderTarget(target); renderer.clear(); this._fsQuad.render(renderer); };
    // bright areas
    this.highPassUniforms.tDiffuse.value = readBuffer.texture;
    this.highPassUniforms.luminosityThreshold.value = this.threshold;
    draw(this.materialHighPassFilter, this.renderTargetBright);
    // blurred down the mip chain
    let input = this.renderTargetBright;
    for (let i = 0; i < this.nMips; i++) {
      const m = this.separableBlurMaterials[i], h = this.renderTargetsHorizontal[i], v = this.renderTargetsVertical[i];
      m.uniforms.colorTexture.value = input.texture; m.uniforms.direction.value = UnrealBloomPass.BlurDirectionX; draw(m, h);
      m.uniforms.colorTexture.value = h.texture; m.uniforms.direction.value = UnrealBloomPass.BlurDirectionY; draw(m, v);
      input = v;
    }
    // all mips together
    const C = this.compositeMaterial.uniforms;
    C.bloomStrength.value = this.strength; C.bloomRadius.value = this.radius; C.bloomTintColors.value = this.bloomTintColors;
    draw(this.compositeMaterial, this.renderTargetsHorizontal[0]);
    renderer.setClearColor(this._oldClearColor, oldAlpha); renderer.autoClear = oldAutoClear;
  }
}

export function createPost(game) {
  const renderer = game.renderer;
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  // Only the scene needs multisampling and depth. The passes after it draw one full-screen quad, so their target has
  // neither: each extra multisampled target costs a full resolve per frame. The scene goes into the composer's read
  // buffer; the depth is never sampled, so it is not resolved either.
  const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, depthBuffer: false });
  const composer = new EffectComposer(renderer, rt);
  const postTarget = composer.renderTarget1, sceneTarget = composer.renderTarget2;
  sceneTarget.depthBuffer = true; sceneTarget.resolveDepthBuffer = false;
  sceneTarget.samples = Math.min(4, renderer.capabilities.maxSamples || 0);
  const renderPass = new RenderPass(game.scene, game.camera);
  let bloomWarm = 3;
  const bloomPass = new GlowPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.4, 0.6, 0.82);
  const outputPass = new OutputPass();
  outputPass.uniforms.tGlow = { value: bloomPass.glowTexture }; outputPass.uniforms.glowOn = { value: 0 };
  outputPass.material.fragmentShader = outputPass.material.fragmentShader
    .replace('uniform sampler2D tDiffuse;', 'uniform sampler2D tDiffuse; uniform sampler2D tGlow; uniform float glowOn;')
    .replace('gl_FragColor = texture2D( tDiffuse, vUv );', 'gl_FragColor = texture2D( tDiffuse, vUv ); gl_FragColor.rgb += glowOn * texture2D( tGlow, vUv ).rgb;');
  const shader = { ...FeedShader, uniforms: { ...FeedShader.uniforms, lensK: { value: 1 } },
    fragmentShader: FeedShader.fragmentShader.replace('uniform float grain,', 'uniform float lensK; uniform float grain,').replace('T_LENS', 'lensK') };
  const feedPass = new ShaderPass(shader);
  feedPass.material.defines = feedPass.material.defines || {};
  composer.addPass(renderPass); composer.addPass(bloomPass); composer.addPass(outputPass); composer.addPass(feedPass);
  const U = feedPass.uniforms;

  const post = { composer, flash: 0, hurt: 0, dead: 0, staticLevel: 0, roll: 0, jam: 0, rain: 0, wet: 0, brown: 0 };
  const E = game.events;
  E.on('ram', p => { post.flash = Math.max(post.flash, p?.killed ? 0.3 : 0.14); });
  E.on('player:damaged', p => { post.hurt = Math.min(1, post.hurt + 0.35 + (p?.amount || 0) / 80); });
  E.on('player:destroyed', () => { post.dead = 1; });
  // interference (a bolt hit, a jammer pulse): a burst of static for its duration on top of the weak-link static
  let staticBurst = 0;
  E.on('signal:static', p => { staticBurst = Math.max(staticBurst, clamp(p?.seconds ?? 1, 0.2, 5)); });
  const revive = () => { post.dead = 0; post.hurt = 0; };
  E.on('player:launch', revive); E.on('player:ready', revive); E.on('game:start', () => { revive(); post.wet = 0; post.rain = 0; });
  E.on('bomb:explode', p => { const cam = game.camera; if (cam && p?.pos && cam.position.distanceTo(p.pos) < 120) post.flash = Math.max(post.flash, 0.18); });
  E.on('weather:lightning', p => { if (!p?.cloud) post.flash = Math.max(post.flash, clamp(0.25 - (p?.distance ?? 1000) / 6000, 0.04, 0.22)); });

  // bloom renders at half resolution on low quality
  const bloomSetSize = bloomPass.setSize.bind(bloomPass);
  bloomPass.setSize = (w, h) => bloomSetSize(lowQ ? Math.max(1, w >> 1) : w, lowQ ? Math.max(1, h >> 1) : h);
  let lowQ = false, qInit = false, lastW = size.x, lastH = size.y, lastPR = 1;
  /** Low quality: no MSAA on the scene target, no lens drops / wet smear branches, half-res bloom. */
  function applyQuality() {
    const q = game.settings?.quality === 'low';
    if (q === lowQ && qInit) return;
    lowQ = q; qInit = true;
    const samples = q ? 0 : Math.min(4, renderer.capabilities.maxSamples || 0);
    if (sceneTarget.samples !== samples) { sceneTarget.samples = samples; sceneTarget.dispose(); }
    if (q) feedPass.material.defines.LOW = 1; else delete feedPass.material.defines.LOW;
    feedPass.material.needsUpdate = true;
    bloomPass.setSize(lastW * lastPR, lastH * lastPR);
  }
  post.resize = (w, h, pixelRatio) => {
    lastW = w; lastH = h; lastPR = pixelRatio;
    composer.setPixelRatio(pixelRatio); composer.setSize(w, h);
    U.res.value.set(w * pixelRatio, h * pixelRatio);
  };

  post.render = (dtReal, time) => {
    const theme = game.theme || {}, P = theme.post || {}, mood = game.world?.sky?.mood;
    const player = game.player, F = game.fx?.feed, K = T.feedFx;
    const playing = game.state === 'playing' && !game.freeCam;
    // static follows the radio link; the theme can add a base amount (analog look)
    let target = P.staticBase || 0, jamT = 0, rollT = 0;
    if (player && playing) {
      const sig = player.signal ?? 1;
      const weak = player.alive ? Math.pow(Math.max(0, 1 - sig / 0.55), 1.4) : 0;
      target = Math.max(target, weak);
      jamT = clamp(game.systems?.signal?.jammed ?? 0, 0, 1);
      rollT = clamp((weak - 0.3) / 0.7, 0, 1) * 0.6 + jamT * 0.25;
      if (player.state === 'dead') target = 1;
    }
    if (staticBurst > 0) { staticBurst -= dtReal; target = Math.max(target, 0.45 + 0.25 * Math.min(1, staticBurst)); rollT = Math.max(rollT, 0.25); }
    post.staticLevel = damp(post.staticLevel, target * T.staticScale, target > post.staticLevel ? 10 : 4, dtReal);
    post.jam = damp(post.jam, jamT * K, 3, dtReal);
    post.roll = damp(post.roll, rollT * K, 1.5, dtReal);
    post.flash *= Math.exp(-9 * dtReal); post.hurt *= Math.exp(-2.6 * dtReal);
    if (post.dead > 0 && player && player.state !== 'dead') post.dead = Math.max(0, post.dead - dtReal * 2.5);

    // fx kicks decay here (fx writes them, the feed owns their recovery)
    let white = 0, glitch = 0, tear = 0, zap = 0, bonus = 0;
    if (F) {
      F.whiteout = Math.max(0, F.whiteout - dtReal * (0.6 + F.whiteout * 2.2)); white = F.whiteout;
      F.glitch = Math.max(0, F.glitch - dtReal * 2.4); glitch = F.glitch;
      F.tear = Math.max(0, F.tear - dtReal * 1.8); tear = F.tear;
      F.zap = Math.max(0, F.zap - dtReal * 3.2); zap = F.zap;
      F.bonus = Math.max(0, F.bonus - dtReal * 3); bonus = F.bonus;
    }
    // rain on the lens: more when flying into it, the film lingers after the rain stops
    const W = game.world?.weather, speed = player?.speed ?? 0;
    const rainT = (W?.rain ?? 0) * (playing || game.freeCam ? 1 : 0.6) * (0.55 + 0.45 * clamp(speed / 30, 0, 1)) * T.lensRain;
    post.rain = damp(post.rain, rainT, 1.2, dtReal);
    post.wet = damp(post.wet, rainT * 0.8, rainT > post.wet ? 0.35 : 0.08, dtReal);
    if ((W?.rain ?? 0) <= 0) {   // dry again: drops and film clear in about 3 s
      post.rain = Math.max(0, post.rain - dtReal / 3); post.wet = Math.max(0, post.wet - dtReal / 3);
    }
    // brown-out on a low battery (and when the pack sags under load)
    let brownT = 0;
    if (player?.alive && playing) {
      const b = player.battery ?? 1, sag = game.systems?.battery?.sag ?? 0;
      brownT = clamp((0.16 - b) / 0.16, 0, 1) * 0.8 + clamp(sag - 0.5, 0, 0.5) * 0.4;
    }
    post.brown = damp(post.brown, brownT * K, 3, dtReal);

    const bloom = (mood ? mood.bloom : 0) * T.bloomScale + white * 0.6;
    applyQuality();
    // the first frames run the bloom pass once at zero strength so its shaders compile during loading,
    // not on the first explosion (that was a 130 ms hitch on the first ram)
    bloomPass.enabled = T.bloom && (bloom > 0.03 || bloomWarm-- > 0);
    bloomPass.strength = bloom; outputPass.uniforms.glowOn.value = bloomPass.enabled ? 1 : 0;

    if (!T.enabled) { renderer.render(game.scene, game.camera); return; }
    U.time.value = time; U.stat.value = post.staticLevel;
    U.jam.value = post.jam; U.roll.value = post.roll; U.tear.value = tear * K; U.glitch.value = glitch * K; U.white.value = white * (T.flashScale ?? 1); U.zap.value = zap * K; U.bonus.value = bonus;
    U.rain.value = post.rain; U.wet.value = Math.min(1, post.wet * 1.2); U.flowK.value = clamp((speed - 8) / 30, 0, 1); U.brown.value = post.brown;
    U.lensK.value = 1;
    // the airframe's own camera (FPV view only): a tiny fisheye bends and grains more, a nose cone darkens the edges
    const L = (game.view === 'fpv' && playing && game.fpvLens) || NO_LENS;
    U.grain.value = (P.grain ?? 0.03) * T.grainScale * L.grain; U.scan.value = P.scan ?? 0;
    U.ca.value = (P.ca ?? 0.0006) * T.distortionScale * L.ca; U.barrel.value = (P.barrel ?? 0.04) * T.distortionScale * L.barrel;
    U.vignette.value = (P.vignette ?? 0.3) * L.vignette; U.sat.value = P.sat ?? 1;
    U.flash.value = post.flash * (T.flashScale ?? 1); U.hurt.value = Math.min(0.8, post.hurt); U.dead.value = player && player.state === 'dead' ? 1 : post.dead * 0.6;
    composer.readBuffer = sceneTarget; composer.writeBuffer = postTarget;      // the scene always lands in the multisampled target
    // The bend pulls the corners inward, so the scene is drawn a little wider than the picture: without the margin the
    // corners read past the frame's edge (sky under the ground, ground above the sky). The centre keeps its scale, so
    // HUD markers, which use the camera's own projection, stay where they were.
    const pm = game.camera.projectionMatrix, b = U.barrel.value, wide = (1 + b * 0.5) / (1 + b), e0 = pm.elements[0], e5 = pm.elements[5];
    pm.elements[0] = e0 * wide; pm.elements[5] = e5 * wide; game.camera.projectionMatrixInverse.copy(pm).invert();
    composer.render(dtReal);
    pm.elements[0] = e0; pm.elements[5] = e5; game.camera.projectionMatrixInverse.copy(pm).invert();
  };
  return post;
}
