// Plant power state driven by mission events: 'powercut' darkens the plant's lamps, lit windows,
// floodlights and searchlights; 'powerrestored' brings them back with a short flicker.
// Payload fields (lights, searchlights) are optional; anything missing falls back to the event id.

export function createPower(game) {
  let lights = 1, search = 1, flick = 0, t = 0;
  const state = { level: 1, searchLevel: 1 };
  const on = (p) => {
    const d = p && typeof p === 'object' ? (p.data && typeof p.data === 'object' ? p.data : p) : null;
    const id = d?.id ?? p?.id;
    if (id !== 'powercut' && id !== 'powerrestored') return;
    const def = id === 'powerrestored';
    const l = typeof d.lights === 'boolean' ? d.lights : def;
    const s = typeof d.searchlights === 'boolean' ? d.searchlights : l;
    if (l && !lights) flick = 1.3;
    lights = l ? 1 : 0; search = s ? 1 : 0;
  };
  const unsub = game?.events?.on?.('mission:event', on);
  return {
    state,
    update(dt) {
      t += dt || 0;
      let k = 1;
      if (flick > 0) { flick -= dt || 0; k = Math.sin(t * 37) + Math.sin(t * 23.3) > 0.3 ? 1 : 0.12; }
      state.level = lights * k;
      state.searchLevel = search * k;
    },
    dispose() { if (typeof unsub === 'function') unsub(); },
  };
}
