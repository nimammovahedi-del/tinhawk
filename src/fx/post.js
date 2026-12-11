// Post-processing: optional bloom, then the "video feed" pass (lens distortion, chromatic
// aberration, grain, scanlines, signal static and tearing, vignette, hit flashes).
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { registerTuning } from '../config.js';
import { damp } from '../core/math.js';

const T = registerTuning('post', {
  enabled: true, bloom: true, bloomScale: 1, staticScale: 1, grainScale: 1, distortionScale: 1,
}, { bloomScale: { min: 0, max: 3, step: 0.05 }, staticScale: { min: 0, max: 2, step: 0.05 }, grainScale: { min: 0, max: 3, step: 0.05 }, distortionScale: { min: 0, max: 3, step: 0.05 } });

const FeedShader = {
  uniforms: {
    tDiffuse: { value: null }, time: { value: 0 }, res: { value: new THREE.Vector2(1280, 720) },
    stat: { value: 0 }, grain: { value: 0.03 }, scan: { value: 0 }, ca: { value: 0.0006 }, barrel: { value: 0.04 },
    vignette: { value: 0.3 }, sat: { value: 1 }, flash: { value: 0 }, hurt: { value: 0 }, dead: { value: 0 },
  },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    varying vec2 vUv; uniform sampler2D tDiffuse; uniform vec2 res;
    uniform float time, stat, grain, scan, ca, barrel, vignette, sat, flash, hurt, dead;
    float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
    void main(){
      vec2 c = vUv - 0.5; float r2 = dot(c, c);
      vec2 uv = 0.5 + c * (1.0 + barrel * r2 * 2.0) / (1.0 + barrel * 0.5);
      float s = clamp(stat, 0.0, 1.0);
      // horizontal tearing bands + line jitter when the signal is bad
      float row = floor(uv.y * 64.0), tick = floor(time * 18.0);
      float band = step(1.0 - s * 0.22, hash(vec2(row, tick)));
      uv.x += band * (hash(vec2(row + 3.0, tick)) - 0.5) * 0.16 * s;
      uv.x += (hash(vec2(floor(uv.y * res.y * 0.5), tick)) - 0.5) * 0.006 * s;
      uv.y += step(0.985, hash(vec2(tick, 7.0))) * s * 0.03;
      float a = ca * (1.0 + s * 7.0) * (1.0 + r2 * 5.0);
      vec3 col = vec3(texture2D(tDiffuse, uv + vec2(a, 0.0)).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - vec2(a, 0.0)).b);
      float l = dot(col, vec3(0.3, 0.59, 0.11));
      col = mix(vec3(l), col, sat * (1.0 - s * 0.75));
      float n = hash(uv * res + fract(time) * 91.7) - 0.5;
      col += n * (grain + s * 0.5);
      // snow takes over as the link dies
      float snow = hash(floor(uv * res * 0.5) + tick * 1.7);
      col = mix(col, vec3(snow * 0.9), smoothstep(0.55, 1.0, s) * 0.9 + dead * 0.9);
      col *= 1.0 - scan * (0.5 + 0.5 * sin(gl_FragCoord.y * 2.094));
      col *= 1.0 - vignette * smoothstep(0.12, 0.55, r2);
      col += flash;
      col = mix(col, vec3(0.85, 0.08, 0.05), hurt * smoothstep(0.08, 0.5, r2));
      gl_FragColor = vec4(col, 1.0);
    }`,
};

export function createPost(game) {
  const renderer = game.renderer;
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: Math.min(4, renderer.capabilities.maxSamples || 0) });
  const composer = new EffectComposer(renderer, rt);
  const renderPass = new RenderPass(game.scene, game.camera);
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.4, 0.6, 0.82);
  const outputPass = new OutputPass();
  const feedPass = new ShaderPass(FeedShader);
  composer.addPass(renderPass); composer.addPass(bloomPass); composer.addPass(outputPass); composer.addPass(feedPass);
  const U = feedPass.uniforms;

  const post = { composer, flash: 0, hurt: 0, dead: 0, staticLevel: 0 };
  const E = game.events;
  E.on('ram', p => { post.flash = Math.max(post.flash, p?.killed ? 0.3 : 0.14); });
  E.on('player:damaged', p => { post.hurt = Math.min(1, post.hurt + 0.35 + (p?.amount || 0) / 80); });
  E.on('player:destroyed', () => { post.dead = 1; });
  E.on('player:launch', () => { post.dead = 0; post.hurt = 0; });
  E.on('bomb:explode', p => { const cam = game.camera; if (cam && p?.pos && cam.position.distanceTo(p.pos) < 120) post.flash = Math.max(post.flash, 0.18); });

  post.resize = (w, h, pixelRatio) => {
    composer.setPixelRatio(pixelRatio); composer.setSize(w, h);
    U.res.value.set(w * pixelRatio, h * pixelRatio);
  };

  post.render = (dtReal, time) => {
    const theme = game.theme || {}, P = theme.post || {}, mood = game.world?.sky?.mood;
    const player = game.player;
    // static follows the radio link; the theme can add a base amount (analog look)
    let target = P.staticBase || 0;
    if (player && game.state === 'playing') {
      const sig = player.signal ?? 1;
      if (player.alive) target = Math.max(target, Math.pow(Math.max(0, 1 - sig / 0.55), 1.4));
      if (player.state === 'dead') target = 1;
    }
    post.staticLevel = damp(post.staticLevel, target * T.staticScale, target > post.staticLevel ? 10 : 4, dtReal);
    post.flash *= Math.exp(-9 * dtReal); post.hurt *= Math.exp(-2.6 * dtReal);
    if (post.dead > 0 && player && player.state !== 'dead') post.dead = Math.max(0, post.dead - dtReal * 2.5);

    const bloom = (mood ? mood.bloom : 0) * T.bloomScale;
    bloomPass.enabled = T.bloom && bloom > 0.03;
    bloomPass.strength = bloom;

    if (!T.enabled) { renderer.render(game.scene, game.camera); return; }
    U.time.value = time; U.stat.value = post.staticLevel;
    U.grain.value = (P.grain ?? 0.03) * T.grainScale; U.scan.value = P.scan ?? 0;
    U.ca.value = (P.ca ?? 0.0006) * T.distortionScale; U.barrel.value = (P.barrel ?? 0.04) * T.distortionScale;
    U.vignette.value = P.vignette ?? 0.3; U.sat.value = P.sat ?? 1;
    U.flash.value = post.flash; U.hurt.value = Math.min(0.8, post.hurt); U.dead.value = player && player.state === 'dead' ? 1 : post.dead * 0.6;
    composer.render(dtReal);
  };
  return post;
}
