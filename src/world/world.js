// Assembles the world: data (targets, pads, height field) plus themed visuals that can be rebuilt.
import * as THREE from 'three';
import { LAYOUT } from './layout.js';
import { heightAt } from './terrain.js';
import { createTargets, createPads } from './targets.js';
import { getTheme, createMaterials } from './theme.js';
import { buildTerrainMesh } from './terrainMesh.js';
import { createProps } from './props.js';
import { createSky } from './sky.js';
import { createScenery } from './scenery.js';
import { createPlan } from './plan.js';
import { detailTextures, paintGroundMap } from './groundMap.js';
import { setEnemyTheme } from '../enemies/models.js';

export function createWorld(game, themeId) {
  const world = {
    heightAt, layout: LAYOUT,
    targets: createTargets(), pads: createPads(),
    theme: null, sky: null, props: null, scenery: null, terrain: null, mat: null, plan: null, groundMap: null,
    wind: new THREE.Vector3(),
  };
  game.world = world;

  function build(id) {
    const theme = getTheme(id);
    world.theme = theme; game.theme = theme;
    const canPaint = typeof document !== 'undefined';
    const aniso = game.renderer ? Math.min(16, game.renderer.capabilities.getMaxAnisotropy()) : 8;
    const detail = canPaint ? detailTextures(aniso) : null;
    world.plan = createPlan(world.targets, world.pads);
    world.mat = createMaterials(theme, detail && detail.noise);
    world.groundMap = canPaint ? paintGroundMap(theme, world.plan, world.targets, world.pads, game.options?.groundMapSize || 4096, aniso) : null;
    world.terrain = buildTerrainMesh(theme, world.mat, { macro: world.groundMap, detail });
    world.sky = createSky(game, theme);
    world.props = createProps(game, theme, world.mat);
    world.scenery = createScenery(game, theme, world.mat, world.plan);
    if (game.scene) {
      game.scene.add(world.terrain, world.sky.group, world.props.group, world.scenery.group);
      game.scene.fog = world.sky.fog;
    }
    if (game.renderer) game.renderer.toneMapping = theme.tone === 'none' ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    setEnemyTheme(theme);
    world.props.sync();
  }

  world.setTheme = id => {
    if (world.theme && world.theme.id === id) return;
    const moodIndex = world.sky ? world.sky.moodIndex : 0;
    if (world.terrain) { world.terrain.geometry.dispose(); world.terrain.material.dispose(); world.terrain.removeFromParent(); }
    world.groundMap?.dispose();
    world.sky?.dispose(); world.props?.dispose(); world.scenery?.dispose(); world.mat?.dispose();
    build(id);
    world.sky.setMood(moodIndex, 0);
    game.events.emit('theme:changed', { theme: world.theme });
  };
  world.setMood = (which, seconds) => world.sky.setMood(which, seconds);
  world.reset = () => {
    for (const t of world.targets) { t.hp = t.maxHp; t.alive = true; }
    world.props.reset();
  };
  world.update = (dt, time) => {
    world.sky.update(dt, time);
    world.wind.copy(world.sky.mood.windVec);
    world.props.update(dt, world.sky.mood, time);
    world.scenery.update(dt, world.sky.mood, time);
  };

  build(themeId);
  return world;
}
