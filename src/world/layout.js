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
  },
  // Launch pads for the player's interceptors. y is filled in from the terrain at load.
  pads: [
    { id: 'pad-a', name: 'PAD A', label: 'Village', x: -110, z: 30, yaw: Math.PI * 0.75 },
    { id: 'pad-b', name: 'PAD B', label: 'Plant', x: 150, z: -40, yaw: -Math.PI * 0.25 },
    { id: 'pad-c', name: 'PAD C', label: 'Relay Hill', x: 62, z: 384, yaw: Math.PI },
  ],
};
