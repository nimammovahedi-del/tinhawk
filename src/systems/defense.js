// Defense: owns target hp, per-site integrity, "under attack" flags and the endless-mode fail state.
// Sites are dynamic: any `site` id present in world.targets gets an entry in defense.sites on demand
// (village / plant / relay always exist). Missions add their own targets with addTarget (convoy trucks,
// radar vans...). In campaign mode (game.mode === 'campaign') defense never ends the run: the mission
// director decides failure. In endless mode plant or village below failIntegrity emits game:over.
import { registerTuning } from '../config.js';

const T = registerTuning('defense', {
  failIntegrity: 0.35,      // endless: plant or village below this fraction ends the run
  criticalIntegrity: 0.5,   // site:critical fires below this
  attackHold: 4,            // s a site stays "under attack" after the last hit
  minSplash: 0.01,          // splash below this many hp is ignored
}, {
  failIntegrity: { min: 0.05, max: 0.9, step: 0.01 },
  criticalIntegrity: { min: 0.1, max: 0.95, step: 0.01 },
  attackHold: { min: 0.5, max: 15, step: 0.1 },
  minSplash: { min: 0, max: 5, step: 0.01 },
});

export const BASE_SITE_IDS = ['village', 'plant', 'relay'];

export function createDefense(game) {
  const sites = {};
  const timers = {};
  const critical = {};
  const ids = [];            // every site id seen so far (stable order; base sites first)
  let over = false;

  function ensureSite(id) {
    if (id == null) return null;
    let s = sites[id];
    if (!s) {
      s = sites[id] = { integrity: 1, alive: 0, total: 0, underAttack: false, hp: 0, maxHp: 0 };
      timers[id] = 0; critical[id] = false; ids.push(id);
    }
    return s;
  }
  for (const id of BASE_SITE_IDS) ensureSite(id);

  function targets() { return (game.world && game.world.targets) || []; }

  function refresh(id) {
    const s = ensureSite(id);
    let hp = 0, maxHp = 0, alive = 0, total = 0;
    const list = targets();
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (t.site !== id) continue;
      total++; maxHp += t.maxHp;
      if (t.alive) { alive++; hp += Math.max(0, t.hp); }
    }
    s.hp = hp; s.maxHp = maxHp; s.alive = alive; s.total = total;
    s.integrity = maxHp > 0 ? hp / maxHp : 1;
    return s;
  }
  function refreshAll() {
    const list = targets();
    for (let i = 0; i < list.length; i++) if (!sites[list[i].site]) ensureSite(list[i].site);
    for (let i = 0; i < ids.length; i++) refresh(ids[i]);
  }

  function integrity(siteId) {
    return sites[siteId] || targets().some(t => t.site === siteId) ? refresh(siteId).integrity : 1;
  }

  function checkSite(id) {
    const s = sites[id];
    if (!critical[id] && s.total > 0 && s.integrity < T.criticalIntegrity) {
      critical[id] = true;
      game.events.emit('site:critical', { site: id });
    }
    if (game.mode === 'campaign') return;          // the mission director decides failure
    if (!over && (id === 'plant' || id === 'village') && s.total > 0 && s.integrity < T.failIntegrity) {
      over = true;
      const sc = game.systems && game.systems.score;
      game.events.emit('game:over', { reason: id, stats: (sc && sc.stats) || {} });
    }
  }

  function damageTarget(target, amount, pos, source) {
    if (game.state !== 'playing') return false;
    if (!target || !target.alive || !(amount > 0)) return false;
    amount *= defense.damageScale;           // reduced-threat retries (the director sets it per run)
    const st = source && source.type && defense.sourceScale[source.type];
    if (st != null) amount *= st;            // per enemy type (Long Watch softens dive drones on sites)
    if (source && target.site != null) amount *= game.enemies?.spottedAt?.(target.site) ?? 1;   // a spotter overhead
    const applied = Math.min(amount, target.hp);
    target.hp = Math.max(0, target.hp - amount);
    const p = pos || target.pos;
    game.events.emit('target:damaged', { target, amount: applied, pos: p, source });
    let destroyed = false;
    if (target.hp <= 0) {
      target.hp = 0; target.alive = false; destroyed = true;
      game.events.emit('target:destroyed', { target, pos: target.pos });
    }
    const id = target.site;
    if (id != null) {
      refresh(id);
      timers[id] = T.attackHold;
      sites[id].underAttack = true;
      checkSite(id);
    }
    return destroyed;
  }

  function damageArea(pos, radius, amount, source) {
    if (game.state !== 'playing' || !(radius > 0) || !(amount > 0)) return 0;
    let hits = 0;
    const list = targets();
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!t.alive) continue;
      const dx = pos.x - t.pos.x, dz = pos.z - t.pos.z;
      const dh = Math.max(0, Math.hypot(dx, dz) - t.radius);
      const dv = pos.y < t.pos.y ? t.pos.y - pos.y : pos.y > t.pos.y + t.height ? pos.y - (t.pos.y + t.height) : 0;
      const d = Math.hypot(dh, dv);
      if (d > radius) continue;
      const dmg = amount * (1 - d / radius);
      if (dmg < T.minSplash) continue;
      damageTarget(t, dmg, pos, source);
      hits++;
    }
    return hits;
  }

  /** Add a mission target (actor with hp) to the defended list. Its site appears in defense.sites. */
  function addTarget(t) {
    if (!t || !game.world) return t;
    if (!game.world.targets) game.world.targets = [];
    if (!game.world.targets.includes(t)) game.world.targets.push(t);
    if (t.maxHp == null) t.maxHp = t.hp ?? 1;
    if (t.hp == null) t.hp = t.maxHp;
    if (t.alive == null) t.alive = t.hp > 0;
    ensureSite(t.site);
    refresh(t.site);
    return t;
  }
  /** Remove a target from the defended list (it stops counting toward its site). */
  function removeTarget(t) {
    const list = targets();
    const i = list.indexOf(t);
    if (i >= 0) list.splice(i, 1);
    if (t && sites[t.site]) refresh(t.site);
  }

  function update(dt) {
    let any = false;
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (timers[id] > 0) timers[id] = Math.max(0, timers[id] - dt);
      sites[id].underAttack = timers[id] > 0;
      if (sites[id].underAttack) any = true;
    }
    defense.underAttack = any;
  }

  function reset() {
    for (const t of targets()) { t.hp = t.maxHp; t.alive = true; }
    // drop mission-only sites that no longer have targets so the HUD does not show stale bars
    for (let i = ids.length - 1; i >= 0; i--) {
      const id = ids[i];
      if (BASE_SITE_IDS.includes(id) || targets().some(t => t.site === id)) continue;
      delete sites[id]; delete timers[id]; delete critical[id]; ids.splice(i, 1);
    }
    for (const id of ids) { timers[id] = 0; critical[id] = false; }
    over = false;
    refreshAll();
    for (const id of ids) sites[id].underAttack = false;
    defense.underAttack = false;
  }

  const defense = {
    sites, underAttack: false,
    /** Multiplier on all damage to defended targets (1; 0.75 on a reduced-threat campaign retry). */
    damageScale: 1,
    /** Per enemy type multipliers on site damage ({ kamikaze: 0.6 }); the wave director sets it for Long Watch. */
    sourceScale: {},
    damageTarget, damageArea, integrity, update, reset, refresh: refreshAll, addTarget, removeTarget,
    /** Site ids with at least one defended target this run (base sites first). */
    get siteIds() { return ids.filter(id => sites[id].total > 0); },
    get isOver() { return over; },
  };
  refreshAll();
  return defense;
}
