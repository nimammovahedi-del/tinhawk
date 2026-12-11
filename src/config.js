// Central tuning registry. Every module registers its own section of numbers here so the
// debug panel can list and live-edit them. Modules must READ values from the returned object
// every frame (do not copy them into locals at creation time), so slider edits take effect live.
//
//   const T = registerTuning('flight', { maxSpeed: 55, ... }, { maxSpeed: { min: 10, max: 120, step: 1 } });
//   ... later: vel.clampLength(0, T.maxSpeed)

export const TUNING = {};
export const TUNING_META = {};

export function registerTuning(section, defaults, meta = {}) {
  TUNING[section] = Object.assign(TUNING[section] || {}, { ...defaults, ...(TUNING[section] || {}) });
  TUNING_META[section] = Object.assign(TUNING_META[section] || {}, meta);
  return TUNING[section];
}
