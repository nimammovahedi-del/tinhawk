// Testing switches, in one place.
//
// UNLOCK_ALL_FOR_TESTING: while true, every campaign mission, every pack 2 mission, every challenge card and every
// airframe is playable, so the owner can test anything. It marks nothing as completed and never touches saved
// progress: the real unlock rules still run and are shown, they are just not enforced. Flip it to false to ship
// the real rules. `?locks=on` in the URL applies the real rules for one page anyway (to check them).
export const UNLOCK_ALL_FOR_TESTING = true;

/** True when the testing switch is in force for this page (the switch on and no ?locks=on). */
export function unlockAllForTesting() {
  try {
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('locks') === 'on') return false;
  } catch { /* no url */ }
  return UNLOCK_ALL_FOR_TESTING;
}
