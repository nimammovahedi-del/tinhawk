// Art themes (material palettes, HUD style, post-processing look) and moods (sky, light, fog).
// A theme decides how things are painted; a mood decides how they are lit. The world can
// cross-fade between moods at runtime (time of day / weather) and rebuild for a new theme.
import * as THREE from 'three';

const HUD_BASE = { warn: '#ffb020', weight: 600, lw: 1.5, glow: 0, outline: null, osd: false, panel: 'rgba(20,30,40,.35)' };

// ---------------- moods ----------------
// sky: [top, mid, horizon, below]   fog: [colour, near, far]   hemi: [sky, ground, intensity]   dir: [colour, intensity]
const MOODS_NATURAL = [
  { id: 'dawn', name: 'Dawn', sky: ['#3f6fb4', '#9fc0de', '#ffd7a2', '#e6b88a'], sun: '#fff0c4', sunDir: [0.62, 0.14, -0.77], sunDisc: 1,
    fog: ['#f1cfa8', 260, 2300], hemi: ['#bcd6ff', '#c9a27a', 1.0], dir: ['#ffd9a0', 2.4], exposure: 1.0, night: 0, stars: 0, cloud: '#fff3df', bloom: 0.15, wind: 2 },
  { id: 'day', name: 'Clear day', sky: ['#2a78d2', '#74b0ea', '#d3ebfa', '#b8d8ee'], sun: '#ffffff', sunDir: [0.35, 0.78, -0.42], sunDisc: 1,
    fog: ['#cfe6f5', 450, 3000], hemi: ['#dbeaff', '#a8b890', 1.15], dir: ['#fff4dc', 2.5], exposure: 1.0, night: 0, stars: 0, cloud: '#ffffff', bloom: 0.08, wind: 3 },
  { id: 'overcast', name: 'Overcast', sky: ['#77828e', '#98a2ab', '#bac1c5', '#a3aaae'], sun: '#ffffff', sunDir: [-0.3, 0.7, 0.4], sunDisc: 0,
    fog: ['#b2babf', 110, 1250], hemi: ['#d2d9df', '#80857a', 1.3], dir: ['#dadee0', 0.8], exposure: 0.95, night: 0, stars: 0, cloud: '#c9cfd3', bloom: 0.0, wind: 9 },
  { id: 'dusk', name: 'Dusk', sky: ['#0d0826', '#4a1c66', '#ff6a3c', '#3a1040'], sun: '#ffb070', sunDir: [-0.66, 0.03, 0.75], sunDisc: 1,
    fog: ['#6a2a58', 200, 1900], hemi: ['#8a66c8', '#2a1a48', 1.15], dir: ['#ff7a4a', 1.9], exposure: 1.15, night: 1, stars: 0.8, cloud: '#7a3a6e', bloom: 0.55, wind: 4 },
  { id: 'night', name: 'Night', sky: ['#04060e', '#0a1226', '#1c2c4c', '#0a1020'], sun: '#cfe0ff', sunDir: [0.3, 0.55, 0.6], sunDisc: 0.5,
    fog: ['#121b32', 150, 1600], hemi: ['#3f5088', '#0c1020', 1.0], dir: ['#8fb0ff', 0.85], exposure: 1.1, night: 1, stars: 1, cloud: '#1a2440', bloom: 0.5, wind: 5 },
];
const MOODS_GRITTY = [
  { id: 'overcast', name: 'Overcast', sky: ['#878c92', '#a2a5a6', '#b6b8b4', '#9a9c98'], sun: '#ffffff', sunDir: [0.3, 0.7, -0.4], sunDisc: 0,
    fog: ['#abada8', 160, 1800], hemi: ['#cdd1d5', '#7a776c', 1.3], dir: ['#dcdcd4', 1.0], exposure: 1.5, night: 0, stars: 0, cloud: null, bloom: 0, wind: 7 },
  { id: 'haze', name: 'Haze', sky: ['#98978a', '#b8b29c', '#d6caa8', '#aca690'], sun: '#fff0c4', sunDir: [0.6, 0.3, -0.7], sunDisc: 0.75,
    fog: ['#cdc4a6', 40, 950], hemi: ['#dcd6c2', '#8a846e', 1.35], dir: ['#f2dfb0', 1.5], exposure: 1.4, night: 0, stars: 0, cloud: null, bloom: 0, wind: 4 },
  { id: 'storm', name: 'Storm light', sky: ['#4c5258', '#666c70', '#8a8c88', '#6c6e6a'], sun: '#ffffff', sunDir: [0.3, 0.7, -0.4], sunDisc: 0,
    fog: ['#7c7f7c', 80, 1050], hemi: ['#a8aeb4', '#58564e', 1.2], dir: ['#bcc0c4', 0.7], exposure: 1.4, night: 0.4, stars: 0, cloud: null, bloom: 0, wind: 12 },
  { id: 'dusk', name: 'Grey dusk', sky: ['#3a4254', '#6c6468', '#d89a66', '#5a4c42'], sun: '#ffb070', sunDir: [-0.66, 0.09, 0.75], sunDisc: 1,
    fog: ['#7a685c', 130, 1400], hemi: ['#8c90a4', '#40383a', 1.5], dir: ['#ff9c5a', 2.0], exposure: 1.45, night: 0.6, stars: 0.2, cloud: null, bloom: 0.2, wind: 5 },
  { id: 'dawn', name: 'Misty dawn', sky: ['#5f6e8c', '#b09c9c', '#ffbe82', '#b09480'], sun: '#ffc888', sunDir: [0.62, 0.15, -0.77], sunDisc: 1,
    fog: ['#d8b494', 70, 1250], hemi: ['#b8bccc', '#6a6258', 1.1], dir: ['#ffc48a', 2.3], exposure: 1.4, night: 0.25, stars: 0, cloud: null, bloom: 0.15, wind: 2 },
  { id: 'rain', name: 'Steady rain', sky: ['#5d646b', '#777d82', '#92958f', '#74766f'], sun: '#ffffff', sunDir: [0.3, 0.7, -0.4], sunDisc: 0,
    fog: ['#868a86', 70, 980], hemi: ['#aab0b6', '#55534c', 1.2], dir: ['#bcc0c2', 0.6], exposure: 1.4, night: 0.3, stars: 0, cloud: null, bloom: 0, wind: 8 },
  { id: 'night', name: 'Overcast night', sky: ['#07090d', '#10141a', '#232830', '#12151a'], sun: '#b8c8e0', sunDir: [0.3, 0.6, 0.55], sunDisc: 0.25,
    fog: ['#1b212b', 110, 1250], hemi: ['#6c7a9c', '#242832', 1.5], dir: ['#9fb4dc', 1.05], exposure: 1.7, night: 1, stars: 0.1, cloud: null, bloom: 0.35, wind: 4 },
  { id: 'clear', name: 'Cold clear day', sky: ['#56728f', '#8fa8ba', '#c6d0d0', '#a4a8a2'], sun: '#fff6e0', sunDir: [-0.5, 0.52, 0.34], sunDisc: 1,
    fog: ['#b6c4ca', 280, 2700], hemi: ['#c2d0dc', '#74725f', 0.95], dir: ['#fff0d2', 2.8], exposure: 1.3, night: 0, stars: 0, cloud: null, bloom: 0.05, wind: 3 },
];

// Mission conditions: theme-independent weather. world.setConditions(id) picks the closest mood of
// the active theme (first id in `moods` that the theme has) and drives world.weather towards these numbers.
// rain / lightning / gust are 0..1, wind is the base wind speed in m/s, vis scales the mood's fog distance.
export const CONDITIONS = {
  dawn:     { moods: ['dawn', 'gold', 'ember', 'haze', 'dusk'], rain: 0, lightning: 0, gust: 0.1, wind: 2, vis: 1 },
  day:      { moods: ['overcast', 'day'], rain: 0, lightning: 0, gust: 0.2, wind: 4, vis: 1 },
  clear:    { moods: ['clear', 'day'], rain: 0, lightning: 0, gust: 0.15, wind: 3, vis: 1 },
  haze:     { moods: ['haze', 'gold', 'day', 'dusk'], rain: 0, lightning: 0, gust: 0.2, wind: 4, vis: 1 },
  windy:    { moods: ['overcast', 'day'], rain: 0, lightning: 0, gust: 0.7, wind: 8, vis: 1 },
  rain:     { moods: ['rain', 'overcast', 'afterglow', 'dusk'], rain: 0.7, lightning: 0, gust: 0.45, wind: 8, vis: 0.9 },
  storm:    { moods: ['storm', 'overcast', 'afterglow', 'dusk'], rain: 1, lightning: 1, gust: 1, wind: 13, vis: 0.8 },
  dusk:     { moods: ['dusk', 'afterglow'], rain: 0, lightning: 0, gust: 0.2, wind: 4, vis: 1 },
  night:    { moods: ['night'], rain: 0, lightning: 0, gust: 0.2, wind: 4, vis: 1 },
  stormnight: { moods: ['night'], rain: 0.9, lightning: 1, gust: 0.9, wind: 12, vis: 0.8 },
  // sea fog rolling in off the water (the coast map's default): a short grey horizon, a steady onshore breeze
  seafog:   { moods: ['haze', 'overcast', 'day'], rain: 0, lightning: 0, gust: 0.25, wind: 6, vis: 0.62 },
};
const MOODS_TOON = [
  { id: 'day', name: 'Sunny', sky: ['#2386e8', '#62b6f6', '#c4ecff', '#a4dcff'], sun: '#ffffff', sunDir: [-0.45, 0.75, 0.2], sunDisc: 0,
    fog: ['#c9ecff', 500, 3200], hemi: ['#ffffff', '#9ad0a0', 1.25], dir: ['#ffffff', 2.1], exposure: 1, night: 0, stars: 0, cloud: '#ffffff', bloom: 0, wind: 2 },
  { id: 'gold', name: 'Golden hour', sky: ['#3a7ae0', '#8ac0f0', '#ffe2a0', '#ffd090'], sun: '#fff6c0', sunDir: [0.62, 0.2, -0.75], sunDisc: 1,
    fog: ['#ffe6b8', 450, 2800], hemi: ['#fff0d0', '#b0c880', 1.2], dir: ['#ffe0a0', 2.2], exposure: 1, night: 0, stars: 0, cloud: '#fff4d8', bloom: 0, wind: 3 },
  { id: 'dusk', name: 'Sunset', sky: ['#2a2a7a', '#8a4ab0', '#ff9a5a', '#b05a7a'], sun: '#ffd0a0', sunDir: [-0.66, 0.05, 0.75], sunDisc: 1,
    fog: ['#c07a9a', 350, 2400], hemi: ['#c0a0f0', '#5a4a80', 1.2], dir: ['#ffa070', 1.9], exposure: 1, night: 0.8, stars: 0.5, cloud: '#ffb0a0', bloom: 0, wind: 3 },
  { id: 'night', name: 'Night', sky: ['#0a1040', '#1a2a70', '#3a5ab0', '#1a2a60'], sun: '#e0f0ff', sunDir: [0.3, 0.6, 0.6], sunDisc: 1,
    fog: ['#22366e', 300, 2200], hemi: ['#7090e0', '#203060', 1.2], dir: ['#a0c0ff', 1.3], exposure: 1, night: 1, stars: 1, cloud: '#4a5aa0', bloom: 0, wind: 3 },
];
const MOODS_NEON = [
  { id: 'dusk', name: 'Dusk', sky: ['#0d0826', '#4a1c66', '#ff6a3c', '#3a1040'], sun: '#ffb070', sunDir: [0.62, 0.02, -0.78], sunDisc: 1,
    fog: ['#6a2a58', 160, 1800], hemi: ['#9a76d8', '#4a3a80', 2.0], dir: ['#ff7a4a', 2.2], exposure: 1.4, night: 1, stars: 0.9, cloud: '#7a3a6e', bloom: 0.7, wind: 3 },
  { id: 'afterglow', name: 'Afterglow', sky: ['#080620', '#2a1a5a', '#c0407a', '#2a0c3a'], sun: '#ff80a0', sunDir: [0.62, -0.02, -0.78], sunDisc: 0,
    fog: ['#4a2060', 160, 1700], hemi: ['#8a70e0', '#40347a', 2.0], dir: ['#e060a0', 1.6], exposure: 1.4, night: 1, stars: 1, cloud: '#5a2a6e', bloom: 0.75, wind: 4 },
  { id: 'night', name: 'Neon night', sky: ['#03040c', '#0a0c2a', '#1a2060', '#080a20'], sun: '#a0c0ff', sunDir: [0.3, 0.55, 0.6], sunDisc: 0.5,
    fog: ['#141a44', 140, 1500], hemi: ['#6474d8', '#2a2a5c', 2.0], dir: ['#6080ff', 1.2], exposure: 1.45, night: 1, stars: 1, cloud: '#1a1a4a', bloom: 0.8, wind: 5 },
  { id: 'ember', name: 'Ember dawn', sky: ['#1a0a2e', '#6a2060', '#ff8a4a', '#4a1830'], sun: '#ffc080', sunDir: [-0.66, 0.05, 0.75], sunDisc: 1,
    fog: ['#7a3050', 180, 1900], hemi: ['#b080d0', '#503868', 2.0], dir: ['#ff9050', 2.2], exposure: 1.4, night: 0.8, stars: 0.6, cloud: '#8a4060', bloom: 0.65, wind: 3 },
];

// ---------------- themes ----------------
export const THEMES = {
  A: { id: 'A', name: 'Low-poly sunrise', flat: true, toon: false, tone: 'aces',
    grass: ['#8fb86a', '#6c9a56'], fields: ['#cdc36c', '#a7c46c', '#dcb56c', '#8cb268', '#bb9c5c'], rock: '#8d8478', snow: '#f8f3ea', road: '#cfc6b4',
    walls: ['#f3e8d4', '#ead3b0', '#dccab9', '#f6efe4'], roofs: ['#c8553d', '#a9452f', '#d97b4a', '#7b5b4a'],
    tree: ['#4f8a55', '#3f7a4c', '#6a9c52'], concrete: '#d2ccc0', metal: '#8e9aa6', accent: '#d9483b', white: '#f4f0e8', rubble: '#5a534c',
    enemy: '#2b2f3a', enemyPanel: '#474d5c', enemyLight: '#ff4433', enemyRotorOpacity: 0.34, steam: '#ffffff', steamOp: 0.9, window: '#ffc66a', pad: '#3aa0ff',
    fire: ['#fff0b0', '#ffb44a', '#f0683a', '#6a5e5a'],
    post: { grain: 0.03, scan: 0, ca: 0.0006, barrel: 0.04, vignette: 0.32, sat: 1.0, staticBase: 0 },
    hud: { ...HUD_BASE, col: '#ffffff', enemy: '#ff5040', accent: '#ffd24a', font: '"Segoe UI", system-ui, sans-serif', shadow: 'rgba(40,30,20,.6)' },
    moods: MOODS_NATURAL },
  B: { id: 'B', name: 'Gritty analog FPV feed', flat: false, toon: false, tone: 'aces', detail: 1, cloudDeck: 1, shadows: 1,
    grass: ['#6c7552', '#58644b'], fields: ['#9d9267', '#66754f', '#77624b', '#4f5f44', '#8b8b67'], rock: '#75716a', snow: '#bdbdb8', road: '#8b8a85',
    walls: ['#b4ac9c', '#9e9585', '#bfbab0', '#908b81'], roofs: ['#76493c', '#5d4b45', '#7d5d4d', '#4f4b49'],
    tree: ['#47593f', '#536545', '#3f503c'], concrete: '#97968f', metal: '#70757a', accent: '#8f3b32', white: '#c0beb6', rubble: '#3c3a36',
    enemy: '#2a2c2f', enemyPanel: '#3e4045', enemyLight: '#ff3b2a', enemyRotorOpacity: 0.4, steam: '#c9c9c6', steamOp: 0.8, window: '#e8c890', pad: '#d0d0d0',
    fire: ['#e8dcc0', '#c9a070', '#8a5a40', '#3c3a38'],
    post: { grain: 0.11, scan: 0.15, ca: 0.0013, barrel: 0.13, vignette: 0.4, sat: 0.74, staticBase: 0.05 },
    hud: { ...HUD_BASE, col: '#f4f4f4', enemy: '#f4f4f4', accent: '#f4f4f4', warn: '#f4f4f4', font: '"Consolas", "Courier New", monospace', weight: 700, osd: true, shadow: 'rgba(0,0,0,.9)', panel: 'rgba(0,0,0,.25)' },
    moods: MOODS_GRITTY },
  C: { id: 'C', name: 'Clean bright toon', flat: false, toon: true, tone: 'none',
    grass: ['#6fd04a', '#4fb83e'], fields: ['#ffd84a', '#9be04a', '#ffb84a', '#58c94a', '#e9e06a'], rock: '#b8a796', snow: '#ffffff', road: '#f3e2b8',
    walls: ['#fff4dc', '#ffe2b8', '#ffd3d3', '#e2f1ff'], roofs: ['#f0503c', '#ff8a2a', '#3c8cf0', '#d93c6a'],
    tree: ['#2fa84a', '#38b858', '#249a52'], concrete: '#eceaf2', metal: '#9ab0c8', accent: '#ff3c3c', white: '#ffffff', rubble: '#7a6a70',
    enemy: '#4a4060', enemyPanel: '#6a6088', enemyLight: '#ff2a4a', enemyRotorOpacity: 0.36, steam: '#ffffff', steamOp: 1, window: '#ffe07a', pad: '#2a8cff',
    fire: ['#fff36a', '#ffb02a', '#ff5a2a', '#6a5a6a'],
    post: { grain: 0, scan: 0, ca: 0, barrel: 0.03, vignette: 0.12, sat: 1.08, staticBase: 0 },
    hud: { ...HUD_BASE, col: '#ffffff', enemy: '#ff3c3c', accent: '#ffcf2a', font: '"Segoe UI", "Arial Black", system-ui, sans-serif', weight: 800, lw: 3.2, outline: '#1c2a44', panel: 'rgba(28,42,68,.55)' },
    moods: MOODS_TOON },
  D: { id: 'D', name: 'Dusk neon', flat: true, toon: false, tone: 'aces',
    grass: ['#33275c', '#2a2050'], fields: ['#43306c', '#372a5e', '#4e3676', '#2e2352', '#45305e'], rock: '#3a3060', snow: '#63508a', road: '#4a3c70',
    walls: ['#54447c', '#5e4a84', '#4a3c70'], roofs: ['#2a2046', '#33264e', '#3a2452'],
    tree: ['#1d1740', '#221b48', '#281a4a'], concrete: '#55467e', metal: '#2e2a4a', accent: '#ff2a6a', white: '#55467a', rubble: '#1c1630',
    enemy: '#0c0a18', enemyPanel: '#1c1830', enemyLight: '#ff2a8a', enemyRotor: '#ff2a8a', enemyRotorOpacity: 0.3, steam: '#c98ab0', steamOp: 0.75, window: '#ffc66a', pad: '#3af0ff',
    fire: ['#fff0c0', '#ff8a3a', '#ff2a8a', '#5a1a5a'], neon: true,
    post: { grain: 0.035, scan: 0.05, ca: 0.0012, barrel: 0.05, vignette: 0.45, sat: 1.1, staticBase: 0 },
    hud: { ...HUD_BASE, col: '#4af2ff', enemy: '#ff3aa0', accent: '#ffe04a', warn: '#ffb020', font: '"Consolas", "Segoe UI", monospace', glow: 10, panel: 'rgba(10,20,40,.45)' },
    moods: MOODS_NEON },
};

export const DEFAULT_THEME = 'B';
export function getTheme(id) { return THEMES[id] || THEMES[DEFAULT_THEME]; }

// ---------------- material factory ----------------
let gradientMap = null;
function toonGradient() {
  if (!gradientMap) {
    gradientMap = new THREE.DataTexture(new Uint8Array([110, 110, 110, 255, 190, 190, 190, 255, 255, 255, 255, 255]), 3, 1, THREE.RGBAFormat);
    gradientMap.minFilter = gradientMap.magFilter = THREE.NearestFilter; gradientMap.needsUpdate = true;
  }
  return gradientMap;
}

// World-space grunge for lit vertex-coloured surfaces on detailed themes: blotches, fine grain,
// vertical streaks on walls and faint course lines (brick / cladding / roof tile rows).
function addGrunge(m, tex, amt) {
  m.onBeforeCompile = sh => {
    sh.uniforms.gDetail = { value: tex }; sh.uniforms.gAmt = { value: amt };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 gWPos;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 gWP = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          gWP = instanceMatrix * gWP;
        #endif
        gWPos = (modelMatrix * gWP).xyz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D gDetail; uniform float gAmt; varying vec3 gWPos;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec3 gN = abs(normalize(cross(dFdx(gWPos), dFdy(gWPos))));
          vec2 gUv = gN.y > 0.7 ? gWPos.xz : (gN.x > gN.z ? gWPos.zy : gWPos.xy);
          float gFine = texture2D(gDetail, gUv * 0.23).r - 0.5;
          float gBlot = texture2D(gDetail, gUv * 0.037).g - 0.5;
          float gStreak = texture2D(gDetail, vec2(gUv.x * 0.31, gUv.y * 0.035)).g - 0.5;
          float gWall = 1.0 - step(0.7, gN.y);
          float gG = gFine * 0.6 + gBlot * 0.85 + gStreak * 0.9 * gWall;
          float gRow = gWPos.y * mix(2.6, 2.2, gWall);
          float gLine = (1.0 - smoothstep(0.0, 0.07, abs(fract(gRow) - 0.5))) * (1.0 - smoothstep(0.12, 0.45, fwidth(gRow))) * step(gN.y, 0.96);
          diffuseColor.rgb *= (1.0 + gG * gAmt) * (1.0 - gLine * 0.13 * gAmt);
        }`);
  };
  m.customProgramCacheKey = () => 'grunge';
}

/**
 * Create a material cache bound to a theme. Call .dispose() when rebuilding the world.
 * @param detailNoise optional tiling noise texture; enables surface grunge on themes with `detail`.
 * Options: vc (vertex colours), plain (no grunge), basic (unlit), flat, rough, metal, emissive, ei, opacity, side.
 */
export function createMaterials(theme, detailNoise = null) {
  const cache = new Map();
  function mat(color, opts = {}) {
    const key = color + '|' + JSON.stringify(opts);
    let m = cache.get(key);
    if (m) return m;
    const transparent = opts.opacity != null && opts.opacity < 1;
    if (opts.basic) {
      m = new THREE.MeshBasicMaterial({ color, transparent, opacity: opts.opacity ?? 1, toneMapped: false, fog: opts.fog !== false, side: opts.side ?? THREE.FrontSide });
    } else if (theme.toon) {
      m = new THREE.MeshToonMaterial({ color, gradientMap: toonGradient(), vertexColors: !!opts.vc, side: opts.side ?? THREE.FrontSide, transparent, opacity: opts.opacity ?? 1,
        emissive: opts.emissive ?? '#000000', emissiveIntensity: opts.ei ?? 1 });
    } else {
      m = new THREE.MeshStandardMaterial({ color, roughness: opts.rough ?? 0.95, metalness: opts.metal ?? 0, flatShading: opts.flat ?? theme.flat, vertexColors: !!opts.vc,
        side: opts.side ?? THREE.FrontSide, emissive: opts.emissive ?? '#000000', emissiveIntensity: opts.ei ?? 1, transparent, opacity: opts.opacity ?? 1 });
      if (detailNoise && theme.detail && opts.vc && !opts.plain) addGrunge(m, detailNoise, theme.detail);
    }
    cache.set(key, m);
    return m;
  }
  mat.dispose = () => { for (const m of cache.values()) m.dispose(); cache.clear(); };
  return mat;
}
