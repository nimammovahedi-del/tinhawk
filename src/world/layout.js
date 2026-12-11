// World layout: pure data shared by terrain, props, AI, waves, HUD. Units: metres. Y is up.
// The map is a fictional valley. Origin = centre of the valley. +X east, +Z south.
export const LAYOUT = {
  worldHalf: 2200,        // terrain spans [-2200, 2200] on X and Z
  cell: 20,               // terrain grid cell size
  playRadius: 1350,       // beyond this the mountain rim rises; treat as out of bounds
  spawnRadius: 1200,      // enemies appear on a ring of roughly this radius
  spawnAltitude: [110, 240],
  ceiling: 420,           // soft altitude limit for everything
  sites: {
    village: { id: 'village', name: 'Brindle Hollow', x: -260, z: 120, radius: 125 },
    plant: { id: 'plant', name: 'Kessler Power Station', x: 280, z: -160, radius: 135, rot: -0.5 },
    relay: { id: 'relay', name: 'Relay Hill', x: 40, z: 400, radius: 45, hill: 58 },
    // extra sites: only defended in missions that enable them (world.enableSite)
    bridge: { id: 'bridge', name: 'Brindle Bridge', x: 20, z: -50, radius: 70, extra: true },
    farms: { id: 'farms', name: 'Hollin Farm', x: -770, z: -70, radius: 70, extra: true },
  },
  // The road bridge over the river trench. axis = unit direction of the deck (west to east), rotY = three.js
  // rotation.y that maps local +X onto the axis. The deck runs from -length/2 to +length/2 along the axis.
  bridge: { x: 20, z: -50, axis: [0.9928, -0.1197], rotY: 0.12, length: 132, width: 12, deckY: 2.2, clearance: 12 },
  // Launch pads for the player's interceptors. y is filled in from the terrain at load.
  pads: [
    { id: 'pad-a', name: 'PAD A', label: 'Village', x: -110, z: 30, yaw: Math.PI * 1.5 },                  // rail points east over open ground, away from the village roofs
    { id: 'pad-b', name: 'PAD B', label: 'Plant', x: 150, z: -40, yaw: Math.PI * 0.75 },                   // rail points away from the plant halls and towers
    { id: 'pad-c', name: 'PAD C', label: 'Relay Hill', x: 62, z: 384, yaw: 0 },
  ],
  // Forward launch sites used by missions. Only the pads a mission activates can be deployed from.
  forwardPads: [
    { id: 'pad-d', name: 'FARM STRIP', label: 'West fields', x: -660, z: -150, yaw: -Math.PI / 2 },
    { id: 'pad-e', name: 'KESTREL POST', label: 'Gorge shoulder', x: 440, z: -640, yaw: 3.266 },      // rail points at the gorge mouth
    { id: 'pad-f', name: 'LAKESIDE', label: 'Lake Marrow', x: 510, z: 610, yaw: 2.13 },               // rail points out over the lake
  ],
};
