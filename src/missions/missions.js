// Campaign mission definitions (data only). PLACEHOLDER written by the lead: the missions agent owns
// this file and replaces it with the full scripted missions. See docs/CAMPAIGN.md for the format.
export const MISSIONS = [
  { id: 'm1', index: 1, name: 'First Light', tagline: 'Pre-flight, first contact', conditions: 'dawn', pads: ['pad-a'], sites: ['village'] },
  { id: 'm2', index: 2, name: 'Crosswind', tagline: 'Hold the western fields in a gale', conditions: 'windy', pads: ['pad-d'], sites: ['village'] },
  { id: 'm3', index: 3, name: 'Iron Road', tagline: 'Escort the convoy over Brindle Bridge', conditions: 'day', pads: ['pad-a', 'pad-d'], sites: ['bridge', 'village'] },
  { id: 'm4', index: 4, name: 'Static', tagline: 'Hunt the jammers in the rain', conditions: 'rain', pads: ['pad-c'], sites: ['relay'] },
  { id: 'm5', index: 5, name: 'Night Shift', tagline: 'Defend the power station in the dark', conditions: 'night', pads: ['pad-b'], sites: ['plant'] },
  { id: 'm6', index: 6, name: 'Kestrel Gap', tagline: 'Run down the courier before it clears the gorge', conditions: 'dusk', pads: ['pad-e'], sites: ['plant'] },
  { id: 'm7', index: 7, name: 'Storm Front', tagline: 'Armoured raiders ride in on the storm', conditions: 'storm', pads: ['pad-f', 'pad-c'], sites: ['relay', 'bridge'] },
  { id: 'm8', index: 8, name: 'Carrier Down', tagline: 'Everything they have left', conditions: 'stormnight', pads: ['pad-a', 'pad-b', 'pad-c'], sites: ['village', 'plant', 'relay'] },
];
export const ENDLESS = { id: 'endless', index: 0, name: 'Long Watch', tagline: 'Endless waves over the whole valley', conditions: 'day', pads: ['pad-a', 'pad-b', 'pad-c'], sites: ['village', 'plant', 'relay'] };
export function missionById(id) { return id === 'endless' ? ENDLESS : MISSIONS.find(m => m.id === id) || null; }
