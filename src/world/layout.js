// World layout: pure data shared by terrain, props, AI, waves, HUD. Units: metres. Y is up. +X east, +Z south.
// It is the active map's layout (src/world/maps/, chosen by ?map=, default the valley):
//   worldHalf, cell, playRadius, spawnRadius, spawnAltitude, ceiling,
//   sites { village, plant, relay, ...extra sites }, bridge, pads (home), forwardPads.
// See docs/MAPS.md. The object is the map definition's own layout (same identity), so read it, never edit it.
import { ACTIVE_MAP } from './maps/index.js';

export const LAYOUT = ACTIVE_MAP.layout;
/** The active map's definition (id, name, terrain, water, sky...). */
export const MAP = ACTIVE_MAP;
