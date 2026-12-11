// Mission actors: vehicles and other mission-spawned objects with a mesh (convoy trucks, radar van,
// gate rings, searchlights...). PLACEHOLDER written by the lead; the world agent owns this file.
// Interface: docs/CAMPAIGN.md.
export function createActors(game, theme, mat, plan) {
  const actors = { list: [], group: null };
  actors.spawn = () => null;
  actors.remove = () => {};
  actors.clear = () => { actors.list.length = 0; };
  actors.update = () => {};
  actors.dispose = () => {};
  return actors;
}
