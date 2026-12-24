// Tinhawk: boot, game state machine and the main loop.
import * as THREE from 'three';
import { TUNING, registerTuning } from './config.js';
import { createEvents } from './core/events.js';
import { createInput } from './core/input.js';
import { createWorld } from './world/world.js';
import { listMaps, getMap, ACTIVE_MAP_ID, mapUrl, missionMap, missionFitsActiveMap } from './world/maps/index.js';
import { DEFAULT_THEME, THEMES } from './world/theme.js';
import { createFlight } from './player/flight.js';
import { createCameraRig } from './player/camera.js';
import { createViews, nextView, viewName, modelScaleFor, VIEW_IDS } from './player/views.js';
import { buildDroneModel } from './player/droneModels.js';
import { createFpvFrame, FRAME_MODES } from './player/fpvFrame.js';
import { fpvProfile } from './player/fpvProfiles.js';
import { createPlayer } from './player/player.js';
import { createAutopilot } from './player/autopilot.js';
import { createEnemyManager } from './enemies/manager.js';
import { createCombat } from './combat/combat.js';
import { createDefense } from './systems/defense.js';
import { createWaves } from './systems/waves.js';
import { createBattery } from './systems/battery.js';
import { createSignal } from './systems/signal.js';
import { createScore } from './systems/score.js';
import { createSkill } from './systems/skill.js';
import { createHangar } from './systems/hangar.js';
import { createMissionDirector } from './missions/director.js';
import { missionById } from './missions/missions.js';
import { createCampaign } from './missions/campaign.js';
import { createFx } from './fx/effects.js';
import { createPost } from './fx/post.js';
import { createAudio } from './audio/audio.js';
import { createHud } from './ui/hud.js';
import { createMenus } from './ui/menus.js';
import { createDebugPanel } from './ui/debugPanel.js';
import { createTouchControls } from './ui/touch.js';

const Q = new URLSearchParams(location.search);
const store = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };

const G = registerTuning('game', {
  pixelRatioCap: 1.5, simStep: 1 / 90, overviewHeight: 430, overviewRadius: 760, overviewSpeed: 0.05,
  pausedFps: 20,            // the picture behind the pause menu stands still: draw it this often, not at the screen's rate
}, { pausedFps: { min: 5, max: 240, step: 5 }, pixelRatioCap: { min: 0.5, max: 3, step: 0.25 }, simStep: { min: 1 / 240, max: 1 / 30, step: 0.001 }, overviewHeight: { min: 100, max: 900, step: 10 }, overviewRadius: { min: 200, max: 1500, step: 10 }, overviewSpeed: { min: 0, max: 0.5, step: 0.01 } });

// ------------------------------------------------------------ renderer / scene
const canvas = document.getElementById('game');
let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' }); }
catch (err) {
  window.__noWebgl = true;
  const b = document.getElementById('boot');
  if (b) b.innerHTML = '<b>TINHAWK</b><span style="letter-spacing:.05em;max-width:520px;text-align:center;line-height:1.6">This game needs WebGL 2. Turn on hardware acceleration in your browser settings, or try a current version of Edge, Chrome or Firefox.</span>';
  throw new Error('WebGL is not available');
}
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.info.autoReset = false;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(82, innerWidth / innerHeight, 0.3, 12000);
scene.add(camera);

const game = {
  scene, camera, renderer, canvas,
  events: createEvents(),
  time: { now: 0, dt: 0, real: 0, scale: 1 },
  state: 'menu',
  systems: {},
  tuning: TUNING,
  perf: { fps: 0, ms: 0, worst: 0, frames: 0, log: [] },
  bot: Q.get('bot') === '1',
  dev: Q.get('dev') === '1',
  mode: 'endless',          // 'campaign' | 'endless'
  // player options (persisted). Read them live: game.settings.flightMode etc.
  settings: { flightMode: 'angle', sensitivity: 1, invertY: false, quality: 'high', shadows: true, volume: 0.8, assist: 1, rigidCam: false, uptilt: 25, expo: 0.3, rates: 1, hudLadder: false, throttleMode: 'trigger', hudLayout: 'full', acroMouseRoll: false,
    shake: 1, feedFx: 'full', flashes: 'on', hudScale: 1,     // comfort: camera shake 0..1, feed effects full|light|off, flashes on|reduced, HUD text scale
    touchControls: 'auto',   // on-screen sticks: auto (touch screens) | on | off
    touchAim: 'drag', touchAimSpeed: 1, touchSize: 1, touchHaptics: true,   // phones: drag-to-aim or aim stick, drag speed, control size, vibration
    camView: 'fpv',          // camera view: fpv | chase | far | cine | top (player/views.js)
    frameView: 'full',       // the drone's own frame in the FPV picture: full | minimal (props only) | off (player/fpvFrame.js)
    airframe: 'standard' },   // hangar selection (validated by systems/hangar.js; ?airframe=<id> picks one for this page only)
};
// every setting is checked against its default's type and a range or list, so a bad saved or URL value cannot break a frame
const SETTING_DEFAULTS = { ...game.settings };
const SETTING_RANGE = { touchAimSpeed: [0.3, 3], touchSize: [0.7, 1.4], sensitivity: [0.1, 5], volume: [0, 1], assist: [0, 1], uptilt: [0, 60], expo: [0, 1], rates: [0.3, 3], shake: [0, 1], hudScale: [0.6, 1.6], fov: [60, 120] };
const SETTING_ENUM = { flightMode: ['angle', 'acro', 'rigid'], quality: ['low', 'medium', 'high'], feedFx: ['full', 'light', 'off'], flashes: ['on', 'reduced'], touchControls: ['auto', 'on', 'off'], touchAim: ['drag', 'stick'], camView: VIEW_IDS, frameView: FRAME_MODES };
function saneSetting(k, v) {
  const d = SETTING_DEFAULTS[k];
  if (SETTING_ENUM[k]) return SETTING_ENUM[k].includes(v) ? v : d;
  if (SETTING_RANGE[k]) { const n = Number(v); return Number.isFinite(n) && typeof v !== 'boolean' && v !== null && v !== '' ? Math.min(SETTING_RANGE[k][1], Math.max(SETTING_RANGE[k][0], n)) : d; }
  if (typeof d === 'boolean') return typeof v === 'boolean' ? v : d;
  if (typeof d === 'number') return Number.isFinite(v) ? v : d;
  if (typeof d === 'string') return typeof v === 'string' && v.length < 40 ? v : d;
  return v;                                            // settings with no default here (pad mapping and the like) pass through
}
const savedSettings = {};                              // what is persisted: never the URL overrides
try { const raw = JSON.parse(store.get('fpv-interceptor-settings', '{}')); if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const k of Object.keys(raw)) { if (k === '__proto__' || k === 'constructor') continue; savedSettings[k] = saneSetting(k, raw[k]); } } catch { /* corrupt settings */ }
Object.assign(game.settings, savedSettings);
// a system that asks for reduced motion gets gentler defaults (the player can still change them)
try { if (!store.get('fpv-interceptor-settings', '') && matchMedia('(prefers-reduced-motion: reduce)').matches) Object.assign(game.settings, { shake: 0.3, flashes: 'reduced' }); } catch { /* no matchMedia */ }
for (const k of Object.keys(SETTING_DEFAULTS)) if (Q.has(k)) { const v = Q.get(k); game.settings[k] = saneSetting(k, v === 'true' ? true : v === 'false' ? false : (v !== '' && !isNaN(v) ? Number(v) : v)); }
window.__game = game;

const themeId = (Q.get('theme') || store.get('fpv-interceptor-look', DEFAULT_THEME)).toUpperCase();
const world = createWorld(game, THEMES[themeId] ? themeId : DEFAULT_THEME);
if (Q.get('mood')) world.setMood(Q.get('mood'), 0);
if (world.map.conditions !== 'day' && !Q.get('conditions')) world.setConditions(world.map.conditions, 0);   // e.g. the coast's sea fog
// maps: the active one is fixed for the page (?map=<id>); switching reloads with the new map (see docs/MAPS.md)
game.maps = {
  list: listMaps, get: getMap, active: ACTIVE_MAP_ID,
  /** the map a mission plays on: null = any map (Long Watch), else its id ('valley' by default) */
  missionMap: id => (id === 'endless' ? null : missionMap(missionById(id) || {})),
  url: mapUrl,
  /** load a map (page reload); with a mission id the run starts straight away */
  switchTo(mapId, missionId) { if (!getMap(mapId)) return false; location.href = mapUrl(mapId, missionId); return true; },
};

const flight = createFlight({ heightAt: world.surfaceAt });      // water counts as ground for the drone
game.player = createPlayer(game, flight);
game.enemies = createEnemyManager(game);
game.combat = createCombat(game);
game.systems.defense = createDefense(game);
game.systems.waves = createWaves(game);
game.systems.battery = createBattery(game);
game.systems.signal = createSignal(game);
game.systems.score = createScore(game);
game.systems.skill = createSkill(game);
game.campaign = createCampaign();
game.hangar = createHangar(game);                // airframes: apply() at mission start, reset() back in the menus
game.mission = createMissionDirector(game);      // not in game.systems: it is started and reset explicitly below
game.fx = createFx(game);
game.post = createPost(game);
const rig = createCameraRig(camera);
const views = createViews(camera, { heightAt: world.surfaceAt });
game.input = createInput(canvas);
game.input.setOptions?.(game.settings);
game.autopilot = createAutopilot(game);
game.autopilot.enabled = game.bot || Q.get('demo') === '1';
game.audio = createAudio(game);
game.audio.setVolume?.(game.settings.volume);          // the saved volume applies from the first sound
game.hud = createHud(game);
game.menus = createMenus(game);
game.debugPanel = createDebugPanel(game);
game.touchUi = createTouchControls(game);       // phones and tablets: thumb sticks and buttons over the feed

// The interceptor's own frame in the FPV picture (props, guards, cage, nose cone, wing...), different per airframe,
// and its camera profile (FOV, uptilt, lens, vibration): player/fpvFrame.js and player/fpvProfiles.js.
const fpvFrame = createFpvFrame(camera);
game.fpvFrame = fpvFrame;
let fpvProf = fpvProfile('standard');
game.fpvLens = null;              // the selected airframe's lens multipliers for the feed (post.js), FPV view only
function applyAirframeLook() {
  const a = game.hangar.current() || {}, id = a.id || 'standard';
  fpvFrame.setAirframe(id, a.look || {});
  fpvFrame.setMode(game.settings.frameView);
  fpvProf = fpvProfile(id);
  rig.profile = fpvProf; rig.reset();
  game.fpvLens = fpvProf.lens;
}

// The drone as others see it: shown in the outside camera views (chase, cinematic, top-down), never in FPV.
let droneModel = null, droneModelId = '';
function buildPlayerModel() {
  const a = game.hangar.current?.() || {}, id = a.id || 'standard';
  if (droneModel && droneModelId === id) return;
  if (droneModel) { scene.remove(droneModel); droneModel.userData.dispose?.(); }
  droneModel = buildDroneModel(id, a.look || {}); droneModelId = id;
  droneModel.traverse(o => { if (o.isMesh) { o.castShadow = true; } });
  droneModel.visible = false; scene.add(droneModel);
}
function placePlayerModel(show, dt) {
  if (!droneModel) return;
  droneModel.visible = show;
  if (!show) return;
  droneModel.position.copy(flight.pos);
  droneModel.quaternion.copy(flight.bodyQuat);
  droneModel.scale.setScalar(modelScaleFor(game.view));
  const spin = flight.armed ? 40 + 140 * Math.min(1, (flight.spool ?? 1)) : 0;
  for (const pr of droneModel.userData.props || []) pr.obj.rotation.y += (pr.dir || 1) * spin * dt;
}
/** Cycle the camera view (V / d-pad down / CAM) and save it like any other setting. */
function cycleView(dir = 1) {
  const v = nextView(game.settings.camView, dir);
  E.emit('ui:setting', { key: 'camView', value: v });
  E.emit('ui:toast', { text: 'CAMERA: ' + viewName(v), kind: 'info' });
}
game.cycleView = cycleView;

// ------------------------------------------------------------ sizing
let pausedDrawAt = -1e9;          // when the paused picture was last drawn
function resize() {
  const qpr = Number(Q.get('pr'));
  const w = Math.max(1, innerWidth), h = Math.max(1, innerHeight), pr = Math.min(devicePixelRatio || 1, qpr > 0 ? Math.min(3, Math.max(0.25, qpr)) : game.settings.quality === 'low' ? Math.min(1, G.pixelRatioCap) : G.pixelRatioCap);
  renderer.setPixelRatio(pr); renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  game.post.resize(w, h, pr);
  pausedDrawAt = -1e9;                                     // resizing clears the canvas: redraw even if paused
  game.hud.resize?.();
}
addEventListener('resize', resize);
resize();

// ------------------------------------------------------------ state machine
const E = game.events;
let lastMissionId = 'endless';
/** Start a mission ('m1'..'m8') or the endless mode ('endless'). Every run starts on the ground at a launch pad. */
function startMission(id = lastMissionId) {
  id = String(id || 'endless').toLowerCase();
  lastMissionId = id === 'endless' || missionById(id) ? id : 'endless';      // an unknown id plays the endless mode, as endless
  if (lastMissionId !== 'endless' && !missionFitsActiveMap(missionById(lastMissionId))) { game.maps.switchTo(missionMap(missionById(lastMissionId)), lastMissionId); return; }   // a mission on another map: load that map
  if (pendingRebuild) { pendingRebuild = false; world.rebuild(); applyComfort(); }
  game.mode = lastMissionId === 'endless' ? 'endless' : 'campaign';
  game.hangar.apply(game);                                 // the selected airframe's multipliers, before the pack and hull are filled
  applyAirframeLook(); buildPlayerModel(); views.reset();
  world.reset();
  game.enemies.clear(); game.combat.reset?.();
  for (const s of Object.values(game.systems)) s.reset?.();
  game.mission.reset();
  game.fx.reset();
  game.time.now = 0; game.time.scale = 1;
  game.state = 'playing';
  game.menus.hide();
  E.emit('game:start', { mission: lastMissionId, mode: game.mode });
  game.mission.start(lastMissionId);                       // sets weather, active pads, extra sites, objectives
  game.player.beginRun({ select: world.pads.length > 1 && game.mode === 'endless' });
  game.fx.prewarm?.();                                     // compile every effect, enemy and wreck material now, not at the first explosion
  if (!game.bot && !game.touchUi.enabled) game.input.requestPointerLock();
}
const startRun = () => startMission('endless');
function pause() {
  if (game.state !== 'playing') return;
  game.state = 'paused'; game.input.exitPointerLock?.(); game.menus.show('pause'); E.emit('game:pause', {});
}
function resume() {
  if (game.state !== 'paused') return;
  game.state = 'playing'; game.menus.hide(); E.emit('game:resume', {});
  if (!game.bot && !game.touchUi.enabled) game.input.requestPointerLock();
}
let pendingRebuild = false;
function toMenu(which = 'title', data) {
  game.state = 'menu'; game.player.idle();
  game.hangar.reset(game);                                 // the base numbers are back whenever no mission runs
  // leave nothing of the last mission behind the menu
  game.enemies.clear(); game.combat.reset?.(); game.mission.reset(); game.fx.reset(); world.reset();
  if (pendingRebuild) { pendingRebuild = false; world.rebuild(); applyComfort(); }
  game.menus.show(which, data);
}

E.on('ui:start', () => { game.audio.unlock(); startMission('endless'); });
E.on('ui:restart', () => { game.audio.unlock(); startMission(lastMissionId); });
E.on('ui:retry', () => { game.audio.unlock(); startMission(lastMissionId); });
E.on('ui:launch', p => { game.audio.unlock(); startMission(p?.id || 'm1'); });
// next mission goes through its briefing: that is where each mission's new idea is written down
E.on('ui:next', () => {
  game.audio.unlock();
  const n = game.campaign.next?.(lastMissionId);
  if (n) toMenu('briefing', { id: n }); else toMenu('missions');
});
E.on('ui:menu', p => toMenu(p?.menu || 'title'));
// comfort settings drive the feed effects, flashes and camera shake
function applyComfort() {
  const s = game.settings, P = TUNING.post;
  const k = s.feedFx === 'off' ? 0 : s.feedFx === 'light' ? 0.45 : 1;
  if (P) { P.grainScale = k; P.distortionScale = k; P.staticScale = 0.35 + 0.65 * k; P.flashScale = s.flashes === 'reduced' ? 0.25 : 1; }
  if (world.sky) world.sky.flashScale = s.flashes === 'reduced' ? 0.3 : 1;
}
E.on('settings:changed', p => {
  game.input.setOptions?.(game.settings); applyComfort();
  fpvFrame.setMode(game.settings.frameView);
  // quality and shadows need the world rebuilt: at once in the menus, otherwise before the next mission
  if (p && (p.key === 'quality' || p.key === 'shadows')) { if (game.state === 'menu') { world.rebuild(); applyComfort(); } else pendingRebuild = true; }
});
E.on('theme:changed', applyComfort);
applyComfort();
E.on('ui:setting', p => { if (!p || !(p.key in game.settings)) return; const v = saneSetting(p.key, p.value); game.settings[p.key] = v; savedSettings[p.key] = v; store.set('fpv-interceptor-settings', JSON.stringify(savedSettings)); E.emit('settings:changed', { key: p.key, value: p.value }); });
E.on('ui:resume', resume);
E.on('ui:theme', p => {
  // the look can only change between missions: a rebuild would drop the mission's vehicles and props
  if (game.state !== 'menu') { E.emit('ui:toast', { text: 'Change the look from the main menu', kind: 'info' }); return; }
  if (p && THEMES[p.id]) { world.setTheme(p.id); applyComfort(); store.set('fpv-interceptor-look', p.id); if (game.menus.current) game.menus.show(game.menus.current, lastMenuData); } });
E.on('ui:volume', p => { game.settings.volume = p?.value ?? 0.8; game.audio.setVolume?.(game.settings.volume); });
let lastMenuData;
E.on('game:over', p => {
  if (game.state !== 'playing') return;
  game.state = 'gameover';
  const sc = game.systems.score; sc.save?.();
  const stats = { ...(sc.stats || {}), score: sc.score, best: sc.best, wave: game.systems.waves.index };
  if (p) p.stats = stats;
  lastMenuData = { reason: p?.reason, stats };
  game.input.exitPointerLock?.();
  setTimeout(() => { if (game.state === 'gameover') game.menus.show('gameover', lastMenuData); }, 1600);
});
// mission end: the director reports the result; show the debrief after a beat
function endMission(result) {
  if (game.state !== 'playing') return;
  game.state = 'debrief';
  game.systems.score.save?.();
  game.campaign.record?.(result);
  lastMenuData = { result, next: result?.success ? game.campaign.next?.(lastMissionId) : null };
  game.input.exitPointerLock?.();
  setTimeout(() => { if (game.state === 'debrief') game.menus.show('debrief', lastMenuData); }, 2400);
}
E.on('mission:complete', p => endMission(p?.result));
E.on('mission:failed', p => endMission(p?.result));
// endless mode: time of day advances with the waves (missions set their own conditions)
E.on('wave:countdown', p => { if (game.mode === 'endless' && p && p.index > 1) world.setMood(p.index - 1, Math.min(10, p.seconds || 8)); });
E.on('target:destroyed', p => { if (p?.target && p.target.kind !== 'house') E.emit('ui:toast', { text: `${p.target.name} destroyed`, kind: 'bad' }); });

canvas.addEventListener('click', () => { game.audio.unlock(); if (game.state === 'playing' && !game.input.hasPointerLock && !game.bot && !game.touchUi.enabled) game.input.requestPointerLock(); });
addEventListener('keydown', () => game.audio.unlock(), { once: true });
addEventListener('blur', () => { if (!game.bot) pause(); });

// ------------------------------------------------------------ cameras for non-flying states
const _look = new THREE.Vector3();
let orbit = Math.random() * 6;
function overviewCamera(dt, low) {
  orbit += dt * G.overviewSpeed;
  const r = low ? 520 : G.overviewRadius, h = low ? 190 : G.overviewHeight;
  camera.position.set(20 + Math.cos(orbit) * r, h, 110 + Math.sin(orbit) * r);
  camera.up.set(0, 1, 0); camera.lookAt(_look.set(20, 20, 110));
  if (Math.abs(camera.fov - 55) > 0.01) { camera.fov = 55; camera.updateProjectionMatrix(); }
}

// ------------------------------------------------------------ main loop
let last = performance.now(), perfAcc = 0, perfFrames = 0, perfWorst = 0, hudCleared = false, hudFault = false;
function frame(nowMs) {
  requestAnimationFrame(frame);
  const real = Math.min(0.1, Math.max(0.0001, (nowMs - last) / 1000)); last = nowMs;
  game.time.real += real;
  const controls = game.input.update(real);
  if (game.autopilot.enabled) game.autopilot.apply(controls, real);
  if (game.scriptControls) game.scriptControls(controls, real);        // test / judge hook: a function that edits the controls each frame
  if (controls.debug) game.debugPanel.toggle();
  if (controls.viewCycle && game.state === 'playing') cycleView(1);
  // the pause key resumes only from the pause menu itself: on a page opened from it (Controls, Settings) Esc goes back, and it never fires while a key is being rebound
  if (controls.pause) { if (game.state === 'playing') pause(); else if (game.state === 'paused' && game.menus.current === 'pause' && !game.menus.keyHeldAt) resume(); }
  if (game.menus.keyHeldAt && nowMs - game.menus.keyHeldAt > 250) game.menus.keyHeldAt = 0;
  if (controls.lockLost && game.state === 'playing' && !game.bot) pause();

  if (game.state === 'paused' && !game.freeCam) {
    if (nowMs - pausedDrawAt < 1000 / G.pausedFps) { game.audio.update(real); return; }
    pausedDrawAt = nowMs;
  } else pausedDrawAt = -1e9;

  let simDt = 0;
  if (game.state === 'playing') {
    game.time.scale = game.fx.timeScale;
    simDt = Math.min(real, 1 / 15) * game.time.scale;                 // down to 15 fps the simulation keeps real time with extra steps
    const step = Math.min(0.05, Math.max(1 / 480, Number(G.simStep) || 1 / 120));
    const steps = Math.min(16, Math.max(1, Math.ceil(simDt / step))), h = simDt / steps;
    for (let i = 0; i < steps; i++) {
      game.time.dt = h; game.time.now += h;
      game.player.update(h, controls);
      // one-shot inputs must only apply to the first sub-step
      controls.lookYaw = 0; controls.lookPitch = 0; controls.padSelect = 0; controls.selfDestruct = false; controls.confirm = false;
      game.enemies.update(h);
      game.combat.update(h);
      game.mission.update(h);                              // runs the mission script (and the wave director in endless mode)
      game.systems.defense.update(h); game.systems.battery.update(h); game.systems.signal.update(h); game.systems.score.update(h); game.systems.skill.update(h);
      if (game.state !== 'playing') break;
    }
  }
  world.update(game.state === 'paused' ? 0 : (game.state === 'playing' ? simDt : real), game.time.real);

  const p = game.player;
  if (game.freeCam) {                                                  // test / judge hook: look at the world from anywhere
    const c = game.freeCam;
    camera.position.set(c.x ?? 0, c.y ?? 60, c.z ?? 0); camera.rotation.set(c.pitch ?? 0, c.yaw ?? 0, c.roll ?? 0, 'YXZ');
    if (Math.abs(camera.fov - (c.fov ?? 82)) > 0.01) { camera.fov = c.fov ?? 82; camera.updateProjectionMatrix(); }
    fpvFrame.update(real, { visible: false }); placePlayerModel(false, 0);
  } else if (game.state !== 'menu' && (p.alive || p.state === 'dead')) {
    camera.up.set(0, 1, 0);
    const shake = game.fx.trauma * (game.settings.shake ?? 1);
    const outside = game.settings.camView !== 'fpv' && !game.bot;
    if (!outside || p.alive) {
      rig.update(real, flight, { shake, fovPunch: game.fx.fovPunch * (0.4 + 0.6 * (game.settings.shake ?? 1)) });
      // the outside views take over the camera the rig just placed (the rig still runs: FOV, ground state)
      if (outside) views.update(real, flight, { view: game.settings.camView, shake, boostSpeed: TUNING.flight?.boostSpeed });
    }
    game.view = outside ? game.settings.camView : 'fpv';
    fpvFrame.update(game.state === 'paused' ? 0 : real, { visible: p.alive && !outside, armed: flight.armed, spool: flight.spool ?? 1, trauma: Math.min(1, shake), rattle: fpvProf.vib.rattle });
    placePlayerModel(outside && p.alive, game.state === 'paused' ? 0 : real);
  } else {
    fpvFrame.update(real, { visible: false }); game.view = 'fpv'; placePlayerModel(false, 0);
    overviewCamera(real, game.state === 'menu');
  }
  camera.updateMatrixWorld();
  game.fx.update(real, game.state === 'paused' ? 0 : (game.state === 'playing' ? simDt : real));            // after the camera, so rain and halos do not lag a frame

  game.audio.update(real);
  try { game.hud.update(real); if (!game.hideHud) game.hud.draw(); } catch (err) { if (!hudFault) { hudFault = true; console.error('HUD draw failed', err); } }
  if (game.hideHud && !hudCleared) { game.hud.clear?.(); hudCleared = true; }
  renderer.info.reset();
  game.debugPanel.update?.(real);
  game.post.render(real, game.time.real);

  // perf log (one entry per second)
  perfAcc += real; perfFrames++; perfWorst = Math.max(perfWorst, real);
  game.perf.frames++;
  if (perfAcc >= 1) {
    const info = renderer.info.render;
    game.perf.fps = perfFrames / perfAcc; game.perf.ms = 1000 * perfAcc / perfFrames; game.perf.worst = perfWorst * 1000;
    game.perf.log.push({ t: +game.time.real.toFixed(1), fps: +game.perf.fps.toFixed(1), worstMs: +(perfWorst * 1000).toFixed(1), calls: info.calls, tris: info.triangles, enemies: game.enemies.list.length, state: game.state });
    if (game.perf.log.length > 900) game.perf.log.shift();
    perfAcc = 0; perfFrames = 0; perfWorst = 0;
  }
}

// ------------------------------------------------------------ go
game.startRun = startRun; game.startMission = startMission; game.pause = pause; game.resume = resume; game.toMenu = toMenu;
document.getElementById('boot')?.remove();
try { sessionStorage.removeItem('tinhawk.reloaded'); } catch { /* storage blocked */ }   // set by index.html when it reloads after a failed file
toMenu();
if (Q.get('mission')) startMission(Q.get('mission'));
else if (Q.get('autostart') === '1' || game.bot) startRun();
if (Q.get('wave')) { const n = Math.min(50, Math.max(1, Math.floor(Number(Q.get('wave')) || 1))); for (let i = 1; i < n; i++) game.systems.waves.skip?.(); }
// ?cam=x,y,z,yaw,pitch[,fov] parks a free camera there (yaw 0 looks north / -Z, positive yaw turns left); ?hud=0 hides the HUD
if (Q.get('cam')) { const [x, y, z, yaw, pitch, fov] = Q.get('cam').split(',').map((v, i) => { const n = Number(v), lim = i < 3 ? 5000 : 1000; return Number.isFinite(n) ? Math.min(lim, Math.max(-lim, n)) : 0; }); game.freeCam = { x: x || 0, y: y ?? 60, z: z || 0, yaw: yaw || 0, pitch: pitch || 0, fov: Math.min(150, Math.max(10, fov || 82)) }; }
if (Q.get('hud') === '0') { game.hideHud = true; if (game.menus.root) game.menus.root.style.display = 'none'; for (const c of document.querySelectorAll('canvas')) if (c !== canvas) c.style.display = 'none'; }
if (Q.get('conditions')) world.setConditions(Q.get('conditions'), 0);
requestAnimationFrame(frame);
window.__ready = true;
