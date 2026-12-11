// Solid scenery the player can hit (trees, pylons, turbines, farm buildings, the bridge...).
// PLACEHOLDER written by the lead; the world agent owns this file. Interface: docs/CAMPAIGN.md.
export function createObstacles(game, plan) {
  return { list: [], query: (x, z, range, out = []) => { out.length = 0; return out; }, hit: () => null };
}
