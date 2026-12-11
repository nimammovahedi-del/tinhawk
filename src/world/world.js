// Assembles the world: data (targets, pads, height field) plus themed visuals that can be rebuilt.
import * as THREE from 'three';
import { LAYOUT } from './layout.js';
import { heightAt } from './terrain.js';
import { createTargets, createPads } from './targets.js';
import { getTheme, createMaterials } from './theme.js';
import { buildTerrainMesh } from './terrainMesh.js';
import { createProps } from './props.js';
import { createSky } from './sky.js';
import { setEnemyTheme } from '../enemies/models.js';

export function createWorld(game, themeId) {
  const world = {
    heightAt, layout: LAYOUT,
    targets: createTargets(), pads: createPads(),
    theme: null, sky: null, props: null, terrain: null, mat: null,
    wind: new THREE.Vector3(),
  };
  game.world = world;

  function build(id) {
    const theme = getTheme(id);
    world.theme = theme; game.theme = theme;
    world.mat = createMaterials(theme);
    world.terrain = buildTerrainMesh(theme, world.mat);
    world.sky = createSky(game, theme);
    world.props = createProps(game, theme, world.mat);
    if (game.scene) {
      game.scene.add(world.terrain, world.sky.group, world.props.group);
      game.scene.fog = world.sky.fog;
    }
    if (game.renderer) game.renderer.toneMapping = theme.tone === 'none' ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    setEnemyTheme(theme);
    world.props.sync();
  }

  world.setTheme = id => {
    if (world.theme && world.theme.id === id) return;
    const moodIndex = world.sky ? world.sky.moodIndex : 0;
    if (world.terrain) { world.terrain.geometry.dispose(); world.terrain.removeFromParent(); }
    world.sky?.dispose(); world.props?.dispose(); world.mat?.dispose();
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
  };

  build(themeId);
  return world;
}
