// Guarded enemy spawning shared by the mission director and the wave director.
// The new enemy types (jammer, hunter, courier, heavy) may not exist yet in ENEMY_TYPES while the enemy
// agent builds them: spawn a stand-in type instead and mark the instance so missions keep working.
import { ENEMY_TYPES } from '../enemies/types.js';

/** Stand-in type when a type is missing, plus per-instance traits to keep its mission role. */
export const FALLBACK_TYPES = {
  jammer: { type: 'scout', jam: { radius: 320, strength: 0.6 } },
  hunter: { type: 'scout' },
  courier: { type: 'scout' },
  heavy: { type: 'bomber' },
};

export function typeExists(game, type) {
  if (ENEMY_TYPES[type]) return true;
  return !!game.enemies?.types?.[type];
}

/**
 * Spawn an enemy, falling back to a stand-in type when `type` is unknown and swallowing manager errors.
 * Returns the enemy (or null). The enemy carries `tag`, `squad`, `missionType` (the requested type) and
 * `stand` (true when a stand-in was used).
 */
export function safeSpawn(game, type, pos, opts = {}) {
  const en = game.enemies;
  if (!en || !en.spawn) return null;
  let use = type, fb = null;
  // fake managers in tests have no type table: trust them with any id
  const strict = !!en.update;
  if (strict && !typeExists(game, type)) { fb = FALLBACK_TYPES[type]; use = fb ? fb.type : 'scout'; }
  let e = null;
  try { e = en.spawn(use, pos, opts); } catch (err) {
    if (use !== 'scout') { try { e = en.spawn('scout', pos, opts); } catch { e = null; } }
  }
  if (!e) return null;
  if (opts.tag != null && e.tag == null) e.tag = opts.tag;
  if (opts.squad != null && e.squad == null) e.squad = opts.squad;
  e.missionType = type;
  if (use !== type) {
    e.stand = true;
    if (fb && fb.jam && !e.jam) e.jam = { ...fb.jam };
    if (opts.route && !e.route) e.route = opts.route;
  }
  return e;
}
