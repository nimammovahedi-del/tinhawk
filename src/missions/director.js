// Mission director. PLACEHOLDER written by the lead so the game keeps running while the real one is
// built: every mission just runs the endless wave director with the mission's weather, pads and sites.
// The missions agent owns this file. Interface: docs/CAMPAIGN.md.
import { missionById } from './missions.js';

export function createMissionDirector(game) {
  const mission = {
    def: null, state: 'idle', phase: null, objectives: [], markers: [], timer: null, comms: null, intensity: 0, result: null, time: 0,
  };
  mission.start = id => {
    const def = missionById(id) || missionById('endless');
    mission.def = def; mission.state = 'active'; mission.result = null; mission.time = 0;
    mission.objectives = []; mission.markers = []; mission.timer = null; mission.comms = null;
    const w = game.world;
    if (w) {
      w.setActivePads?.(def.pads);
      for (const s of def.sites || []) if (w.layout?.sites?.[s]?.extra) w.enableSite?.(s, true);
      w.setConditions?.(def.conditions || 'day', 0);
    }
    game.events.emit('mission:start', { mission: def });
    game.systems.waves?.start();
  };
  mission.update = dt => { if (mission.state === 'active') { mission.time += dt; game.systems.waves?.update(dt); } };
  mission.reset = () => { mission.def = null; mission.state = 'idle'; mission.phase = null; mission.objectives = []; mission.markers = []; mission.timer = null; mission.result = null; mission.time = 0; };
  mission.skipPhase = () => game.systems.waves?.skip?.();
  return mission;
}
