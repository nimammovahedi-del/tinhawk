// Assembles the world: data (targets, pads, height field) plus themed visuals that can be rebuilt.
import * as THREE from 'three';
import { LAYOUT, MAP } from './layout.js';
import { heightAt, surfaceAt, waterDepth, WATER_LEVEL } from './terrain.js';
import { createTargets, createExtraTargets, createPads } from './targets.js';
import { getTheme, createMaterials, CONDITIONS } from './theme.js';
import { buildTerrainMesh } from './terrainMesh.js';
import { createProps } from './props.js';
import { createSky } from './sky.js';
import { createScenery } from './scenery.js';
import { createPlan } from './plan.js';
import { detailTextures, paintGroundMap } from './groundMap.js';
import { createActors } from './actors.js';
import { createObstacles } from './obstacles.js';
import { setEnemyTheme } from '../enemies/models.js';

export function createWorld(game, themeId) {
  const allPads = createPads(), baseTargets = createTargets(), extraTargets = createExtraTargets();
  const world = {
    heightAt, surfaceAt, waterDepth, waterLevel: WATER_LEVEL, layout: LAYOUT,
    // targets = what is defended in this run (base sites plus any enabled extra site); same array for the whole session
    targets: baseTargets.slice(), baseTargets, extraTargets, allTargets: [...baseTargets, ...extraTargets],
    // pads = pads the player may deploy from right now (max 3, keys 1..3); allPads = every pad that exists
    pads: allPads.slice(0, 3), allPads,
    theme: null, sky: null, props: null, scenery: null, terrain: null, mat: null, plan: null, groundMap: null, actors: null, obstacles: null,
    wind: new THREE.Vector3(),
    // weather actually in effect (eased towards the active conditions); read by flight, fx, audio
    weather: { id: 'day', rain: 0, lightning: 0, gust: 0.2, wind: 4, vis: 1 },
  };
  // the active map (fixed for the page; ?map=<id> picks it): what a menu or a mission needs to know about it
  world.map = {
    id: MAP.id, name: MAP.name, description: MAP.description, conditions: MAP.sky?.conditions || 'day', roles: MAP.roles || {},
    sites: Object.values(LAYOUT.sites).map(s => ({ id: s.id, name: s.name, role: MAP.roles?.[s.id] || s.id, extra: !!s.extra, radius: s.radius, pos: new THREE.Vector3(s.x, heightAt(s.x, s.z), s.z) })),
    pads: allPads.map(p => ({ id: p.id, name: p.name, label: p.label, forward: p.forward, pos: p.pos, yaw: p.yaw })),
    /** named routes (arrays of THREE.Vector3), built with the plan: convoy, gorge, river, east, post, ... */
    get routes() { return world.routes || {}; },
    get routeNames() { return Object.keys(world.routes || {}); },
    routeInfo: MAP.routes || {},
    get landmarks() { return world.landmarks || {}; },
  };
  let conditions = null, wTime = 0;
  const windDir = new THREE.Vector3(1, 0, 0.3).normalize();
  game.world = world;

  /** Let lit, opaque meshes take part in the sun's shadow map. */
  function shadowFlags(root, cast) {
    root.traverse(o => {
      if (!o.isMesh) return;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!m || m.isMeshBasicMaterial || m.isShaderMaterial || m.transparent || m.blending !== THREE.NormalBlending) return;
      o.receiveShadow = true; if (cast && o.userData.noShadow !== true) o.castShadow = true;
    });
  }

  function build(id) {
    const theme = getTheme(id);
    world.theme = theme; game.theme = theme;
    const shadows = !!(theme.shadows && game.renderer && game.settings?.shadows !== false && game.settings?.quality !== 'low');
    if (game.renderer) { game.renderer.shadowMap.enabled = shadows; game.renderer.shadowMap.type = THREE.PCFShadowMap; }
    const canPaint = typeof document !== 'undefined';
    const aniso = game.renderer ? Math.min(16, game.renderer.capabilities.getMaxAnisotropy()) : 8;
    const detail = canPaint ? detailTextures(aniso) : null;
    world.plan = createPlan(world.allTargets, world.allPads);
    world.mat = createMaterials(theme, detail && detail.noise);
    world.groundMap = canPaint ? paintGroundMap(theme, world.plan, world.allTargets, world.allPads, game.options?.groundMapSize || 4096, aniso) : null;
    world.terrain = buildTerrainMesh(theme, world.mat, { macro: world.groundMap, detail });
    world.sky = createSky(game, theme);
    world.props = createProps(game, theme, world.mat);
    world.scenery = createScenery(game, theme, world.mat, world.plan);
    world.actors = createActors(game, theme, world.mat, world.plan);
    world.obstacles = createObstacles(game, world.plan);
    if (shadows) { world.terrain.receiveShadow = true; shadowFlags(world.props.group, true); shadowFlags(world.scenery.group, true); if (world.actors.group) shadowFlags(world.actors.group, true); }
    if (game.scene) {
      game.scene.add(world.terrain, world.sky.group, world.props.group, world.scenery.group);
      if (world.actors.group) game.scene.add(world.actors.group);
      game.scene.fog = world.sky.fog;
    }
    if (game.renderer) game.renderer.toneMapping = theme.tone === 'none' ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    setEnemyTheme(theme);
    world.props.sync();
  }

  /** Rebuild the world with the current look (after a quality or shadows change). Not during a mission. */
  world.rebuild = () => { const id = world.theme?.id; if (!id) return; world.theme = null; world.setTheme(id); };
  world.setTheme = id => {
    if (world.theme && world.theme.id === id) return;
    const moodIndex = world.sky ? world.sky.moodIndex : 0;
    if (world.terrain) { world.terrain.geometry.dispose(); world.terrain.material.dispose(); world.terrain.removeFromParent(); }
    world.groundMap?.dispose();
    world.sky?.dispose(); world.props?.dispose(); world.scenery?.dispose(); world.actors?.dispose?.(); world.mat?.dispose();
    build(id);
    world.sky.setMood(moodIndex, 0);
    game.events.emit('theme:changed', { theme: world.theme });
  };
  // permanent repeaters a map declares (plan.signalSources, e.g. the coast's ridge masts): the mission director
  // clears the signal sources and adds its own before it emits mission:start, so they are added back here
  if (game.events?.on) game.events.on('mission:start', () => {
    const sig = game.systems?.signal;
    for (const s of world.plan?.signalSources || []) sig?.addSource?.({ x: s.x, y: s.y, z: s.z }, s.range, { name: s.name, height: s.height });
  });
  /** Choose the pads the player may deploy from (ids, max 3). No argument = the three home pads. */
  world.setActivePads = ids => {
    const list = ids && ids.length ? ids.map(id => allPads.find(p => p.id === id)).filter(Boolean).slice(0, 3) : allPads.slice(0, 3);
    world.pads.length = 0; world.pads.push(...(list.length ? list : allPads.slice(0, 3)));
    return world.pads;
  };
  /** Add (or remove) an extra site's structures to the defended targets for this run. world.reset() removes them all. */
  world.enableSite = (siteId, on = true) => {
    for (const t of extraTargets) {
      if (t.site !== siteId) continue;
      const i = world.targets.indexOf(t);
      if (on && i < 0) world.targets.push(t); else if (!on && i >= 0) world.targets.splice(i, 1);
    }
  };
  world.setMood = (which, seconds) => { conditions = null; world.sky.setMood(which, seconds); };
  /** Mission weather: pick the theme's closest mood and ease world.weather towards the conditions. */
  world.setConditions = (id, seconds = 6) => {
    const known = typeof id === 'string' && Object.hasOwn(CONDITIONS, id), c = known ? CONDITIONS[id] : CONDITIONS.day;
    conditions = { id: known ? id : 'day', ...c, ease: Math.max(0.001, seconds) };
    const have = world.sky.moods.map(m => m.id), pick = c.moods.find(m => have.includes(m));
    world.sky.setMood(pick ?? 0, seconds);
    if (seconds <= 0) { Object.assign(world.weather, { id: conditions.id, rain: c.rain, lightning: c.lightning, gust: c.gust, wind: c.wind, vis: c.vis }); world.sky.setVisibility(c.vis); }
  };
  /**
   * Wind velocity (m/s) at a point: the steady wind plus gusts that roll through in space and time.
   * Deterministic for a given (pos, world time). Writes into `out` and returns it.
   */
  world.windAt = (pos, out) => {
    const wz = world.weather, g = wz.gust;
    const a = Math.sin(wTime * 0.37 + pos.x * 0.004 + pos.z * 0.003) + 0.6 * Math.sin(wTime * 0.91 + pos.x * 0.011 - pos.z * 0.007 + 1.7);
    const b = Math.sin(wTime * 0.53 - pos.x * 0.006 + pos.z * 0.005 + 4.1) + 0.5 * Math.sin(wTime * 1.31 + pos.z * 0.013 + 0.6);
    const burst = Math.max(0, Math.sin(wTime * 0.21 + pos.x * 0.002) * Math.sin(wTime * 0.13 + 2.0)) ** 2;      // occasional strong gust fronts
    const s = wz.wind * (1 + g * (0.35 * a + 0.9 * burst));
    const sideways = wz.wind * g * 0.45 * b;
    const up = wz.wind * g * 0.18 * Math.sin(wTime * 1.7 + pos.x * 0.02 + pos.z * 0.017);
    return out.set(windDir.x * s - windDir.z * sideways, up, windDir.z * s + windDir.x * sideways);
  };
  /** Turn the wind: it blows toward (sin a, 0, cos a). Eases over `seconds` (default 8). world.weather.dir is the current angle. */
  let windTarget = Math.atan2(windDir.x, windDir.z), windRate = 0;
  world.weather.dir = windTarget;
  world.setWindDir = (angle, seconds = 8) => { windTarget = angle; windRate = seconds > 0 ? 1 / seconds : Infinity; };
  const turnWind = dt => {
    let d = windTarget - world.weather.dir; d = Math.atan2(Math.sin(d), Math.cos(d));
    if (Math.abs(d) < 1e-4) return;
    world.weather.dir += d * Math.min(1, dt * windRate * 2.2);
    windDir.set(Math.sin(world.weather.dir), 0, Math.cos(world.weather.dir));
  };
  world.reset = () => {
    for (const t of world.allTargets) { t.hp = t.maxHp; t.alive = true; }
    world.targets.length = 0; world.targets.push(...baseTargets);
    world.setActivePads(null);
    world.actors?.clear?.();
    world.props.reset();
  };
  world.update = (dt, time) => {
    world.sky.update(dt, time);
    wTime += dt;
    turnWind(dt);
    const wz = world.weather;
    if (conditions) {
      const k = Math.min(1, dt / conditions.ease * 2.2);
      for (const key of ['rain', 'lightning', 'gust', 'wind', 'vis']) wz[key] += (conditions[key] - wz[key]) * k;
      wz.id = conditions.id;
    } else {            // free play: weather follows the mood's own wind, no rain
      const k = Math.min(1, dt * 0.3);
      wz.wind += (world.sky.mood.wind - wz.wind) * k; wz.rain += (0 - wz.rain) * k; wz.lightning += (0 - wz.lightning) * k; wz.gust += (0.2 - wz.gust) * k; wz.vis += (1 - wz.vis) * k;
      wz.id = world.sky.mood.id;
    }
    world.sky.setVisibility(wz.vis);
    world.wind.copy(windDir).multiplyScalar(wz.wind);
    world.props.update(dt, world.sky.mood, time);
    world.scenery.update(dt, world.sky.mood, time);
    world.actors.update(dt, world.sky.mood, time);
  };

  build(themeId);
  return world;
}
