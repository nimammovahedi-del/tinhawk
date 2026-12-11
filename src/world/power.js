// Valley power state driven by mission events.
//   'powercut'      the plant's lamps, lit windows, floodlights and searchlights die, and the valley
//                   grid sags with it: village windows and street lamps drop to about 15 percent
//                   (a few candle-lit windows are the scenery's business: use state.valley as the factor).
//                   Optional payload: { site: 'plant' | 'valley' | ..., lights, searchlights, seconds }.
//                   seconds: restore by itself after that long.
//   'powerrestored' everything comes back in a staggered flicker: the plant first, the valley a moment later.
// Every module that needs it makes its own instance; they all see the same events and dt, so they agree.
// state.level       plant lamps / windows / floods (0..1)
// state.searchLevel plant searchlights (0..1)
// state.valley      village windows and street lamps (VALLEY_FLOOR..1)

export const VALLEY_FLOOR = 0.15;

export function createPower(game) {
  let lights = 1, search = 1, valley = 1, t = 0, auto = 0;
  let flickPlant = 0, flickValley = 0, valleyDelay = 0;
  const state = { level: 1, searchLevel: 1, valley: 1, cut: false };
  const restore = () => {
    if (!lights) flickPlant = 1.3;
    if (valley < 1) { valleyDelay = 0.6; flickValley = 1.8; }
    lights = 1; search = 1; valley = 1; state.cut = false; auto = 0;
  };
  const on = (p) => {
    const d = p && typeof p === 'object' ? (p.data && typeof p.data === 'object' ? p.data : p) : null;
    const id = d?.id ?? p?.id;
    if (id !== 'powercut' && id !== 'powerrestored') return;
    if (id === 'powerrestored') {
      const l = typeof d.lights === 'boolean' ? d.lights : true;
      if (l) restore(); else { lights = 0; search = typeof d.searchlights === 'boolean' && d.searchlights ? 1 : 0; }
      return;
    }
    const l = typeof d.lights === 'boolean' ? d.lights : false;
    const s = typeof d.searchlights === 'boolean' ? d.searchlights : l;
    lights = l ? 1 : 0; search = s ? 1 : 0;
    // the plant feeds the valley: a plant (or unspecified) cut takes the village down with it
    const site = d.site || 'plant';
    if (site === 'plant' || site === 'valley' || site === 'grid') { valley = VALLEY_FLOOR; flickValley = 0; valleyDelay = 0; }
    state.cut = true;
    auto = Number.isFinite(d.seconds) && d.seconds > 0 ? d.seconds : 0;
  };
  const unsub = game?.events?.on?.('mission:event', on);
  const flick = (ph) => (Math.sin(t * 37 + ph) + Math.sin(t * 23.3 + ph * 1.7) > 0.3 ? 1 : 0.12);
  return {
    state,
    update(dt) {
      dt = dt || 0; t += dt;
      if (auto > 0) { auto -= dt; if (auto <= 0) restore(); }
      let k = 1;
      if (flickPlant > 0) { flickPlant -= dt; k = flick(0); }
      state.level = lights * k;
      state.searchLevel = search * k;
      let v = valley;
      if (valleyDelay > 0) { valleyDelay -= dt; v = VALLEY_FLOOR; }
      else if (flickValley > 0) { flickValley -= dt; v = flick(2.1) > 0.5 ? 1 : VALLEY_FLOOR + 0.1; }
      state.valley = v;
    },
    dispose() { if (typeof unsub === 'function') unsub(); },
  };
}
