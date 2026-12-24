// DOM menus: title, maps, missions, briefing, hangar, pause, debrief, gameover, settings, controls.
// Styling lives in ui.css: bone and orange type straight over the live feed, with the logo's corner brackets
// around whatever is selected. Everything is sized in rem, which ui.css ties to the window, so a page keeps its
// proportions from a laptop to a big screen; phones get their own arrangement, upright and sideways.
// Navigation: mouse, touch, keyboard (arrows move, Enter / Space select, Esc back, Q / E tabs, Left / Right change
// a setting) and gamepad (D-pad / left stick move, A select on release, B back, LB / RB tabs), polled only while
// a menu is open.
import { LAYOUT } from '../world/layout.js';
import { heightAt, RIVER, LAKE, GORGE, lakeField, WATER_LEVEL } from '../world/terrain.js';
import { MISSIONS, missionById } from '../missions/missions.js';
import { markSvg } from './brand.js';
import { THREATS, threatName, threatStats, threatSize, threatSeen } from './threats.js';
import { listMaps, ACTIVE_MAP } from '../world/maps/index.js';
import { applyKeys, keysOf, defaultKeysOf, keyLabel, REBINDABLE, RESERVED_KEYS } from '../core/input.js';

const THEMES = [['A', 'Sunrise'], ['B', 'Analog feed'], ['C', 'Toon'], ['D', 'Neon']];
const BEST_KEY = 'fpv-interceptor-best';
/** The game's display name, in one place so it can be swapped. */
export const GAME_TITLE = 'Tinhawk';
const TYPE_NAMES = { scout: 'Scout', kamikaze: 'Kamikaze', bomber: 'Bomber', splitter: 'Splitter', swarmlet: 'Swarmlet', carrier: 'Carrier', carrierPod: 'Pod', jammer: 'Jammer', hunter: 'Hunter', courier: 'Courier', heavy: 'Heavy', decoy: 'Decoy', tether: 'Tether', runner: 'Runner', delta: 'Delta', screamer: 'Screamer', lance: 'Lance', spotter: 'Spotter', longbow: 'Longbow', arrow: 'Glide bomb' };
const SKILL_NAMES = {
  lowpass: 'Low pass', threadgap: 'Threaded a gap', underbridge: 'Under the bridge', gorgerun: 'Gorge run', diveram: 'Dive ram',
  headon: 'Head-on ram', boostram: 'Boost ram', highg: 'High-g ram', butter: 'Butter landing', chain: 'Kill chain',
};
const CONDITIONS = {
  overcast: ['Overcast', 'Grey sky, light wind'], seafog: ['Sea fog', 'Short view, steady breeze'],
  dawn: ['Dawn', 'Low sun, light air'], day: ['Day', 'Overcast, light wind'], clear: ['Clear', 'Good visibility'],
  haze: ['Haze', 'Soft light, light wind'], windy: ['Gale', 'Strong wind and gust fronts: fly into it'],
  rain: ['Rain', 'Wet lens, gusty, reduced visibility'], storm: ['Storm', 'Heavy gusts, lightning, poor visibility'],
  dusk: ['Dusk', 'Fading light'], night: ['Night', 'Dark: watch the nav lights'], stormnight: ['Storm, night', 'Darkness, rain, lightning and gusts'],
};
const ROUTE_NAMES = { convoy: 'Convoy road', gorge: 'Gorge runner', river: 'River runner', hills: 'Hills runner', lakeside: 'Lakeside runner', carrier: 'Carrier path' };
const MEDALS = ['bronze', 'silver', 'gold'];

// Control rows: [action, keyboard (html with {action} tokens = the live binding; {action!} = first key only),
// gamepad, essential?]. Checked against src/core/input.js and player.js: in angle mode Space / Enter / A also
// arm (Space and Enter are the fixed confirm keys); in the rate layout (acro, rigid angle) arming is its own
// press (arm key, Back / R3). Boost: gamepad X or RB (never the throttle trigger). Gamepad buttons are fixed.
const KEYS_ANGLE = [
  ['Arm / disarm', '{arm!} or <kbd>Space</kbd>', 'A (or Back / R3)', 1],
  ['Lift off / climb', 'hold {up}', 'hold A', 1],
  ['Forward / brake', '{forward} / {back}', 'RT / LT, left stick', 1],
  ['Steer', '<kbd>Mouse</kbd>', 'Right stick', 1],
  ['Boost', '{boost}', 'X or RB', 1],
  ['Descend / land', '{down}', 'B or LB', 1],
  ['Strafe', '{left} / {right}', 'Left stick X', 0],
  ['Aim with keys', '{yawL} {yawR} {pitchU} {pitchD}', '-', 0],
  ['Angle / acro', '{modeToggle}', 'L3', 0],
  ['Camera view', '{camera}', 'D-pad down', 0],
  ['Pick a pad', '{pad1!} {pad2!} {pad3!}', 'D-pad L / U / R', 0],
  ['Flip back over', 'hold {arm!}', 'hold Back', 0],
  ['Self-destruct', 'hold {selfDestruct}', 'hold Y', 0],
  ['Pause', '<kbd>Esc</kbd> or <kbd>P</kbd>', 'Start', 0],
  ['Mute sound', '<kbd>N</kbd>', '-', 0],
];
const KEYS_ACRO = [
  ['Arm / disarm', '{arm}', 'Back or R3', 1],
  ['Throttle (lift off)', '{forward} / {back}, {up} / {down!}', 'RT (or left stick Y)', 1],
  ['Roll', '{left} / {right}', 'Right stick X', 1],
  ['Pitch / yaw', '{pitchU} {pitchD} {yawL} {yawR}, <kbd>Mouse</kbd>', 'Right stick Y / left X', 1],
  ['Boost', '{boost}', 'X or RB', 1],
  ['Descend / land', 'lower throttle', 'ease off RT', 1],
  ['Angle / acro', '{modeToggle}', 'L3', 0],
  ['Camera view', '{camera}', 'D-pad down', 0],
  ['Pick a pad', '{pad1!} {pad2!} {pad3!}', 'D-pad L / U / R', 0],
  ['Flip back over', 'hold {arm!}', 'hold Back', 0],
  ['Self-destruct', 'hold {selfDestruct}', 'hold Y', 0],
  ['Pause', '<kbd>Esc</kbd> or <kbd>P</kbd>', 'Start', 0],
  ['Mute sound', '<kbd>N</kbd>', '-', 0],
];
/** Names of the rebindable actions on the controls page. */
const ACTION_NAMES = {
  forward: 'Forward (acro: throttle up)', back: 'Brake / back (acro: throttle down)', left: 'Strafe left (acro: roll left)', right: 'Strafe right (acro: roll right)',
  up: 'Lift off / climb', down: 'Descend / land', yawL: 'Yaw left', yawR: 'Yaw right', pitchU: 'Pitch up / aim up', pitchD: 'Pitch down / aim down',
  boost: 'Boost', arm: 'Arm / disarm (hold: flip over)', selfDestruct: 'Self-destruct (hold)', modeToggle: 'Angle / acro', camera: 'Camera view', pad1: 'Pad 1', pad2: 'Pad 2', pad3: 'Pad 3',
};
/** No orphan wraps: a single trailing letter or number ("PAD A", "STAGE 2") stays with the word before it. */
const nb = t => String(t == null ? '' : t).replace(/ ([A-Za-z0-9])(?=$|[\s.,;:!?)])/g, '\u00a0$1');
const condName = m => { const d = missionById(m.id) || {}, c = m.conditions || d.conditions, k = CONDITIONS[c]; return k ? k[0] + ': ' + k[1] : typeof c === 'string' ? c : ''; };
const kl = a => keyLabel(keysOf(a)[0] || '');
const kbdOf = (a, first) => {
  const labels = [...new Set(keysOf(a).map(keyLabel))];
  if (!labels.length) return '<i>unbound</i>';
  return (first ? labels.slice(0, 1) : labels).map(l => `<kbd>${l.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))}</kbd>`).join(' or ');
};
/** A keyboard cell with its {action} tokens replaced by the live bindings. */
const kbCell = t => t.replace(/\{(\w+)(!?)\}/g, (m, a, f) => kbdOf(a, !!f));

const NEW_IDEA = {
  m1: 'arm, lift off, fly the rings, ram the scouts, land',
  m2: 'wind pushes you sideways: fly into it and expect the shift',
  m3: 'stay near the convoy: it only pushes on with you close',
  m4: 'jammers cut your link: follow the bearing circles to each emitter',
  m5: 'night and a small battery: land on PAD B to swap packs and restart the plant',
  m6: 'runners take one of four routes: listen for the call and cut them off',
  m7: 'armour shrugs off slow hits: dive or boost above 151 km/h, or hit from behind or above',
  m8: 'the carrier is shielded until its escort and pods are down',
};

const cap = t => { t = String(t || ''); return t.charAt(0).toUpperCase() + t.slice(1); };
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function fmt(n) { return Math.round(n || 0).toLocaleString('en-US'); }
function clock(t) { t = Math.max(0, Math.round(t || 0)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); }
const fmtv = v => (typeof v === 'number' ? (Number.isInteger(v) ? fmt(v) : v.toFixed(1)) : String(v));
const pct = v => Math.round(Math.max(0, Math.min(1, v || 0)) * 100);
const allPads = () => [...LAYOUT.pads, ...(LAYOUT.forwardPads || [])];
const padById = id => allPads().find(p => p.id === id);

export function createMenus(game) {
  if (!document.querySelector('link[data-fpv-ui]')) {
    const href = new URL('./ui.css', import.meta.url).href;
    const link = document.createElement('link');
    let retries = 0;   // the menus are unusable without it, so a dropped request is asked for again
    link.onerror = () => { if (retries < 3) setTimeout(() => { link.href = href + '?retry=' + retries; }, 500 * 2 ** retries++); };
    link.rel = 'stylesheet'; link.href = href; link.setAttribute('data-fpv-ui', '1');
    document.head.appendChild(link);
  }
  const root = document.createElement('div');
  root.className = 'fm-root';
  document.body.appendChild(root);

  const api = { show, hide, current: null, root, data: null };
  const emit = (n, p) => { if (game.events) game.events.emit(n, p || {}); };

  // The menus have one look of their own (ui.css): bone and orange over the live feed. Only the feed's treatment
  // follows the art style: the analog look (B) shows it in greyscale behind the menus.
  function applyTheme() {
    document.documentElement.classList.toggle('fm-grey', !!(game.theme && game.theme.hud && game.theme.hud.osd));
  }

  // ------------------------------------------------------------ data helpers
  function bestScore() {
    const sc = game.systems && game.systems.score;
    let b = sc && sc.best ? sc.best : 0;
    try { b = Math.max(b, Number(localStorage.getItem(BEST_KEY)) || 0); } catch (e) { /* ignore */ }
    return b;
  }
  // ---- mission packs, challenge cards, Long Watch table (game.campaign / game.systems.score)
  let packSel = 1, lwPlace = 0, lwPlaceT = 0;
  if (game.events) game.events.on('longwatch:record', p => { lwPlace = (p && p.place) || 0; lwPlaceT = performance.now(); });
  const isChallenge = id => { const d = missionById(id); return !!d && d.kind === 'challenge'; };
  /** Races and arcade modes: always open, judged on their own measure (a time, points), briefed like a card. */
  const isFree = id => { const d = missionById(id); return !!d && (d.kind === 'race' || d.kind === 'arcade'); };
  const CARD_KINDS = { challenge: { tab: 'chal', word: 'Challenge', letter: 'C', list: 'Challenges' }, race: { tab: 'race', word: 'Race', letter: 'R', list: 'Races' }, arcade: { tab: 'arc', word: 'Arcade', letter: 'A', list: 'Arcade' } };
  const packOf = id => { const d = missionById(id); return d && d.pack != null ? d.pack : 1; };
  // ---- maps (game.maps; the active map is fixed per page load, another map is a reload)
  const activeMap = () => (game.maps && game.maps.active) || (ACTIVE_MAP && ACTIVE_MAP.id) || 'valley';
  function mapsList() { try { const l = game.maps && game.maps.list ? game.maps.list() : listMaps(); return l && l.length ? l : listMaps(); } catch (e) { return listMaps(); } }
  const mapInfo = id => mapsList().find(m => m.id === id) || { id, name: cap(id), description: '', sites: [] };
  /** The map a mission plays on; null = any map (Long Watch). */
  function missionMapOf(id) {
    if (id === 'endless') return null;
    try { if (game.maps && game.maps.missionMap) { const m = game.maps.missionMap(id); if (m !== undefined) return m; } } catch (e) { /* fall through */ }
    const d = missionById(id); return d ? (d.map === null ? null : d.map || 'valley') : 'valley';
  }
  /** Which map a pack belongs to: its own `map`, else the map of its first mission. */
  function packMap(p) {
    if (p && p.map) return p.map;
    const l = campaignList(p ? p.id : 1); return (l[0] && (l[0].map || missionMapOf(l[0].id))) || 'valley';
  }
  function packsFor(mapId) {
    const ps = packList() || [{ id: 1, name: 'Campaign', unlocked: true, lockText: null, total: campaignList(1).length, done: campaignList(1).filter(m => m.done).length }];
    return ps.filter(p => packMap(p) === mapId);
  }
  const challengesFor = mapId => challengeList().filter(c => (c.map || missionMapOf(c.id) || 'valley') === mapId);
  /** Long Watch table for one map: score.longWatchBests(mapId) when it knows maps, else the shared table on the active map only. */
  function lwBestsFor(mapId) {
    try {
      const sc = game.systems && game.systems.score; if (!sc || !sc.longWatchBests) return [];
      const rows = sc.longWatchBests(mapId) || [];
      if (rows.length && rows[0].map === undefined && mapId !== activeMap()) return [];
      return rows;
    } catch (e) { return []; }
  }
  const imgOf = id => new URL('./img/map-' + id + '.jpg', import.meta.url).href;
  /** Load another map (a page reload). `ui` reopens a page there: 'briefing:k1', 'missions:lw'. */
  function goMap(mapId, missionId, ui) {
    let url = game.maps && game.maps.url ? game.maps.url(mapId, missionId || undefined) : 'index.html' + (mapId === 'valley' ? '' : '?map=' + mapId) ;
    if (ui) url += (url.includes('?') ? '&' : '?') + 'ui=' + encodeURIComponent(ui);
    show('loading', { map: mapId, mission: missionId });
    setTimeout(() => { location.href = url; }, 80);   // let the loading panel paint first
  }
  // a reload from goMap() opens the page it asked for instead of the title
  let bootUi = null;
  try {
    const q = new URLSearchParams(location.search), u = q.get('ui');
    if (u) {
      const i = u.indexOf(':'); bootUi = { view: i < 0 ? u : u.slice(0, i), arg: i < 0 ? '' : u.slice(i + 1) };
      q.delete('ui'); const qs = q.toString(); history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
    }
  } catch (e) { bootUi = null; }
  let mapSel = null;
  function packList() { try { return game.campaign && game.campaign.packs ? game.campaign.packs() : null; } catch (e) { return null; } }
  function challengeList() { try { return game.campaign && game.campaign.challenges ? game.campaign.challenges() || [] : []; } catch (e) { return []; } }
  function raceList() { try { return game.campaign && game.campaign.races ? game.campaign.races() || [] : []; } catch (e) { return []; } }
  function arcadeList() { try { return game.campaign && game.campaign.arcade ? game.campaign.arcade() || [] : []; } catch (e) { return []; } }
  const racesFor = mapId => raceList().filter(c => (c.map || 'valley') === mapId);
  const arcadeFor = mapId => arcadeList().filter(c => (c.map || 'valley') === mapId);
  const cardRowOf = id => raceList().concat(arcadeList()).find(x => x.id === id) || {};
  function lwBests() { try { const sc = game.systems && game.systems.score; return sc && sc.longWatchBests ? sc.longWatchBests() || [] : []; } catch (e) { return []; } }
  function bestsTable(rows, hi) {
    if (!rows.length) return '<p class="fm-sec">No watches flown yet. Your five best appear here.</p>';
    let h = '<table class="fm-table fm-bests"><thead><tr><th>#</th><th>Wave</th><th>Score</th><th>Time</th><th>Kills</th><th>Date</th></tr></thead><tbody>';
    rows.forEach((r, i) => { h += `<tr${i === hi ? ' class="fm-hirow"' : ''}><td>${i + 1}</td><td>${fmt(r.wave)}</td><td>${fmt(r.score)}</td><td>${clock(r.time)}</td><td>${fmt(r.kills)}</td><td>${esc(String(r.date || '').slice(0, 10))}</td></tr>`; });
    return h + '</tbody></table>';
  }
  function campaignList(pack = 1) {
    let list = null;
    try { list = game.campaign && game.campaign.list ? game.campaign.list(pack) : null; } catch (e) { list = null; }
    if (pack !== 1) return list || [];
    if (!list || !list.length) list = MISSIONS.map((m, i) => ({ id: m.id, index: m.index, name: m.name, tagline: m.tagline, unlocked: i === 0, medal: null, best: 0, done: false }));
    return list;
  }
  function themeId() { return (game.theme && game.theme.id) || window.__themeId || 'A'; }
  function setting(k, d) { const s = game.settings; return s && s[k] !== undefined ? s[k] : d; }
  const MEDAL_NAMES = { gold: 'Gold medal', silver: 'Silver medal', bronze: 'Bronze medal' };
  /** A medal as a coloured disc; nothing at all when there is none (an empty ring when `big`, on the debrief). */
  function medal(m, big) {
    if (!m) return big ? '<span class="fm-medal fm-bigmedal fm-none" role="img" aria-label="No medal"></span>' : '';
    return `<span class="fm-medal fm-${m}${big ? ' fm-bigmedal' : ''}" role="img" aria-label="${MEDAL_NAMES[m] || esc(m)}"></span>`;
  }
  const LOCK_ICON = '<svg class="fm-lockicon" viewBox="0 0 16 16" role="img" aria-label="Locked"><rect x="2.5" y="7" width="11" height="7.5" rx="1" fill="currentColor"/><path d="M5 7V5a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
  const btn = (label, act, extra = '') => `<button class="fm-btn fm-nav" data-act="${act}" ${extra}><span>${label}</span></button>`;
  const PRIMARY = 'data-primary';

  // ---- page frame. Every page is: a heading (with optional tabs), a body that scrolls when it has to, a foot with
  // what is selected on the left and the actions on the right (the main one last, solid orange), and the key hints.
  const touchOn = () => !!(game.touchUi && game.touchUi.enabled);
  const touchGround = lead => (rateMode() ? `${lead}: tap ARM, then raise the left stick (throttle).` : `${lead}: tap CLIMB to arm, then hold it to lift off.`);
  /** How to get off the ground, in the words of the controls in use. */
  const groundHint = () => (touchOn() ? touchGround('On the ground') : rateMode() ? `On the ground: ${kl('arm')} to arm, then raise the throttle (${kl('forward')}).` : `On the ground: ${kl('arm')} to arm, hold ${kl('up')} to lift off.`);
  /** Key hints, bottom right: [['Esc', 'back'], ...]. None on a touch screen: everything there is a button. */
  function keys(list) {
    if (touchOn()) return '';
    return `<div class="fm-keys">${list.map(k => `<span><b>${k[0]}</b> ${k[1]}</span>`).join('')}</div>`;
  }
  const ARROW = '<svg class="fm-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12H4M11.5 4.5 4 12l7.5 7.5" fill="none" stroke="currentColor" stroke-width="3"/></svg>';
  /** The arrow at the top left of every page below the main menu: one page back, the same as Esc. */
  const arrow = () => `<button class="fm-btn fm-nav fm-goback" data-act="goback" aria-label="Back" title="Back">${ARROW}</button>`;
  /** Straight to the main menu. Left out while a mission is paused: leaving it is a choice on the pause page. */
  const homeBtn = () => (game.state === 'paused' ? markSvg('fm-mark') : `<button class="fm-btn fm-nav fm-home" data-act="title"><span>Main menu</span>${markSvg('fm-mark')}</button>`);
  const topBar = title => `<header class="fm-top">${arrow()}${title ? `<h1 class="fm-h1">${title}</h1>` : ''}${homeBtn()}</header>`;
  // the published game sits at /play/ under the website; anywhere else there is no site to go back to
  const siteUrl = () => (/\/play\/(index\.html)?$/.test(location.pathname) ? '../' : null);
  function page(cls, o) {
    return `<div class="fm-page fm-p-${cls}">
      ${topBar(o.title)}${o.tabs || ''}
      <div class="fm-body fm-scroll">${o.body}</div>
      <footer class="fm-foot"><div class="fm-info" data-strip>${o.info || ''}</div><nav class="fm-acts">${o.acts}</nav></footer>
      ${keys(o.keys || [['Enter', 'select'], ['Esc', 'back']])}
    </div>`;
  }
  // ---- key rebinding: settings.keys = { action: [codes] } for every rebindable action (validated in input.js)
  let bindWait = null, bindMsg = '';
  function saveKeys(map) {
    const v = applyKeys(map);          // live at once (also in the dev mock); main re-applies on settings:changed
    if (game.settings) game.settings.keys = v;
    emit('ui:setting', { key: 'keys', value: v });
  }
  function bindKey(code) {
    const a = bindWait; bindWait = null;
    if (!a) return;
    const name = keyLabel(code);
    // Space confirms in menus and arms in angle mode, so it cannot move to another action
    if (code === 'Space' && !keysOf(a).includes('Space')) { bindMsg = 'Space confirms in menus and arms the drone, so it stays where it is. Pick another key.'; return; }
    if (RESERVED_KEYS.has(code)) { bindMsg = name + ' is reserved (menus, pause, mute or the browser). Pick another key.'; return; }
    const cur = {}; for (const b of REBINDABLE) cur[b] = keysOf(b);
    if (cur[a].length === 1 && cur[a][0] === code) { bindMsg = ACTION_NAMES[a] + ' stays on ' + name + '.'; return; }
    const other = REBINDABLE.find(b => b !== a && cur[b].includes(code));
    if (other) {
      const give = cur[a].filter(c => c !== code && !cur[other].includes(c));
      const rest = cur[other].filter(c => c !== code);
      if (!give.length && !rest.length) { bindMsg = name + ' is the only key for ' + ACTION_NAMES[other] + ': rebind that first.'; return; }
      cur[other] = rest.length ? rest : give;
      bindMsg = 'Swapped: ' + ACTION_NAMES[a] + ' is now ' + name + ', ' + ACTION_NAMES[other] + ' is now ' + [...new Set(cur[other].map(keyLabel))].join(' / ') + '.';
    } else bindMsg = ACTION_NAMES[a] + ' is now ' + name + '.';
    cur[a] = [code];
    saveKeys(cur);
  }
  // ---- hangar (game.hangar from systems/hangar.js)
  const frameName = () => { try { return (game.hangar && game.hangar.current().name) || ''; } catch (e) { return ''; } };
  // One airframe at a time: its name and character on the left, the model in the middle, its numbers on the right as
  // bars against the best airframe in each, with a tick where the one you fly now stands. The strip at the foot picks.
  const STATS = [['speed', 'Speed'], ['boost', 'Boost'], ['agility', 'Turn'], ['hull', 'Hull'], ['battery', 'Flight time'],
    ['radius', 'Turn radius'], ['ram', 'Damage per ram'], ['armour', 'Breaks armour at'], ['pit', 'Pit stop']];
  const MAIN_STATS = 5;
  let frameSel = null, allStats = false;
  function frameBars(a) {
    const cmp = game.hangar.compare ? game.hangar.compare() : [], mine = game.hangar.selected;
    let h = '';
    STATS.slice(0, allStats ? STATS.length : MAIN_STATS).forEach(([k, label]) => {
      const r = cmp.find(x => x.key === k); if (!r) return;
      const max = Math.max(...r.cells.map(x => x.rel)), at = id => { const c = r.cells.find(x => x.id === id); return c ? Math.max(3, Math.min(100, c.rel / max * 100)) : 0; };
      const c = r.cells.find(x => x.id === a.id) || {};
      h += `<div class="fm-stat${c.best ? ' fm-best' : ''}"><span>${esc(label)}${c.best ? ' <small>Best</small>' : ''}</span><b>${esc(c.text || '').replace(/^([\d.]+) ?([^\d.].*)$/, '$1 <small>$2</small>')}</b><i><b style="width:${at(a.id).toFixed(1)}%"></b>${a.id !== mine ? `<u style="left:${at(mine).toFixed(1)}%"></u>` : ''}</i></div>`;
    });
    const cur = game.hangar.list().find(x => x.id === mine);
    return `<div class="fm-bars${allStats ? ' fm-barsall' : ''}">${h}</div><p class="fm-small">${a.id !== mine && cur ? `White tick: your ${esc(cur.name)}. ` : ''}Longer is better.</p>${btn(allStats ? 'Main numbers' : 'All numbers', 'allstats', 'data-link')}`;
  }
  function frameInfo(a) {
    return `<h2 class="fm-name">${esc(a.name || '')}</h2><p class="fm-role">${esc(a.role || '')}</p><p>${esc(a.description || '')}</p>
      <p class="fm-sec"><b>Best for</b> ${esc(a.bestFor || '')}</p><p class="fm-sec"><b>Special</b> ${esc(a.special || '')}</p>
      ${a.unlocked ? '' : `<p class="fm-warn" data-msg>Locked: ${esc(game.hangar.unlockRule)}</p>`}`;
  }
  /** The hangar's actions for the airframe on show: fly it, or (when you already do) go on. */
  function frameActs(a, data) {
    const fromBrief = data && data.from === 'briefing', launchable = fromBrief && data.id && !lockRule(data.id);
    const flying = a.id === game.hangar.selected;
    const back = p => btn(fromBrief ? 'Back to briefing' : flying ? 'Done' : 'Back', 'hangarback', 'data-back' + (p ? ' ' + PRIMARY : ''));
    if (!a.unlocked) return back(true);
    if (!flying) return back(false) + btn('Fly ' + esc(a.name), 'frame', `${PRIMARY} data-id="${esc(a.id)}" data-fly`);
    return launchable ? back(false) + btn('Launch', 'launch', `${PRIMARY} data-id="${esc(data.id)}"`) : back(true);
  }
  /** Put one airframe on show (focus, hover or tap in the strip) without flying it yet. */
  function showFrame(id) {
    const a = game.hangar.list().find(x => x.id === id); if (!a || api.current !== 'hangar') return;
    if (frameSel !== id) {
      frameSel = id;
      root.querySelector('[data-frameinfo]').innerHTML = frameInfo(a);
      root.querySelector('[data-framebars]').innerHTML = frameBars(a);
      root.querySelector('.fm-acts').innerHTML = frameActs(a, api.data);
      for (const t of root.querySelectorAll('.fm-frame')) t.classList.toggle('fm-cur', t.dataset.id === id);
      bayTop();
    }
    hangarViewSync();
  }
  // ---- enemy drones (src/ui/threats.js): the hangar's layout, for what you are up against
  let foeSel = null;
  const foeOf = id => THREATS.find(t => t.id === id) || THREATS[0];
  const foeKey = id => 'foe-' + id;                       // their picture ids (an airframe and an enemy can share an id)
  function foeInfo(t) {
    return `<h2 class="fm-name">${esc(threatName(t))}</h2><p class="fm-role">${esc(t.role)}</p><p>${esc(t.does)}</p>
      <p class="fm-sec"><b>Beat it</b> ${esc(t.beat)}</p>
      <p class="fm-sec fm-light"><i style="background:${t.light[0]}"></i><span><b>Light</b> ${esc(t.light[1])}</span></p>
      <p class="fm-sec"><b>Seen in</b> ${esc(threatSeen(t))}</p>`;
  }
  const foeBars = t => `<div class="fm-bars">${threatStats(t).map(s => `<div class="fm-stat"><span>${esc(s.label)}</span><b>${esc(s.text)}${s.unit ? ` <small>${s.unit}</small>` : ''}</b><i><b style="width:${(s.rel * 100).toFixed(1)}%"></b></i></div>`).join('')}</div>
    <p class="fm-small">About ${threatSize(t)} m across. A boosted ram counts as two.</p>`;
  function showFoe(id) {
    if (api.current !== 'enemies') return;
    if (foeSel !== id) {
      foeSel = id;
      const t = foeOf(id);
      root.querySelector('[data-frameinfo]').innerHTML = foeInfo(t);
      root.querySelector('[data-framebars]').innerHTML = foeBars(t);
      for (const e of root.querySelectorAll('.fm-frame')) e.classList.toggle('fm-cur', e.dataset.id === id);
      bayTop();
    }
    hangarViewSync();
  }
  // ---- hangar 3D view (src/ui/hangarView.js): one small separate renderer while the Hangar or Enemy drones page is open
  let hangarView = null, hangarViewLoading = false, hangarViewFor = '';
  const TURN_PAGES = {
    hangar: { make: mod => mod.createHangarView({ airframes: game.hangar.list().map(a => ({ id: a.id, look: a.look })) }), id: () => frameSel || game.hangar.selected },
    enemies: { make: mod => mod.createHangarView({ fit: true, airframes: THREATS.map(t => ({ id: foeKey(t.id), build: () => mod.ownEnemyMesh(t.id) })) }), id: () => foeKey(foeOf(foeSel).id) },
  };
  const hangarThumbs = {};
  function putThumbs() {
    for (const s of root.querySelectorAll('[data-thumb]')) { const t = hangarThumbs[s.dataset.thumb]; if (t && !s.firstChild) s.innerHTML = `<img alt="" src="${t}">`; }
  }
  function hangarViewSync() {
    const on = api.current, P = TURN_PAGES[on];
    if (hangarView && hangarViewFor !== on) { hangarView.dispose(); hangarView = null; }
    if (!P) return;
    const slot = root.querySelector('[data-turn]');
    if (!slot) return;
    if (!hangarView) {
      if (hangarViewLoading) return;
      hangarViewLoading = true;
      import('./hangarView.js').then(mod => {
        hangarViewLoading = false;
        if (hangarView) return;
        if (api.current !== on) { hangarViewSync(); return; }   // moved on while it loaded
        hangarView = P.make(mod); hangarViewFor = on;
        if (!hangarView) return;
        Object.assign(hangarThumbs, hangarView.thumbs());
        putThumbs();
        hangarViewSync();
      }).catch(() => { hangarViewLoading = false; });
      return;
    }
    if (hangarView.canvas.parentNode !== slot) slot.prepend(hangarView.canvas);
    hangarView.show(P.id());
  }
  /** The picture of the current airframe for the briefing: drawn once, then the small renderer is let go. */
  let thumbBusy = false;
  function thumbSync() {
    const s = root.querySelector('[data-thumb]'); if (!s || api.current !== 'briefing') return;
    const id = s.dataset.thumb;
    if (hangarThumbs[id]) { putThumbs(); return; }
    if (thumbBusy) return;
    thumbBusy = true;
    import('./hangarView.js').then(mod => {
      const a = game.hangar.list().find(x => x.id === id), v = a && api.current === 'briefing' && mod.createHangarView({ airframes: [{ id, look: a.look }] });
      if (v) { Object.assign(hangarThumbs, v.thumbs()); v.dispose(); putThumbs(); }
    }).catch(() => { /* no picture: the name is enough */ }).finally(() => { thumbBusy = false; });
  }
  const muteText = () => (game.audio && game.audio.muted ? 'Muted' : 'On');
  const assistOffered = id => { try { return !!(game.campaign && game.campaign.offerAssist && game.campaign.offerAssist(id)); } catch (e) { return false; } };
  const assistLabel = () => 'Reduced threat: ' + (game.campaign && game.campaign.assist ? 'On' : 'Off');
  const rateMode = () => setting('flightMode', 'angle') === 'acro' || !!setting('rigidCam', false);
  const ctlRows = () => (rateMode() ? KEYS_ACRO : KEYS_ANGLE);
  /** Touch controls (phones and tablets), for the controls page while the on-screen sticks are on. */
  function touchTable() {
    const rows = rateMode()
      ? [['Left stick', 'Throttle (up / down, stays where you leave it) and yaw'], ['Right stick', 'Roll and pitch (push forward to nose down)'], ['ARM', 'Arm / disarm; hold to flip back over'], ['CLIMB / DESC', 'Not used in acro: the throttle does it'], ['BOOST', 'Hold for boost']]
      : [['Left stick', 'Move: forward, brake, strafe. Push out past the ring to boost'], ['Right thumb', (game.settings && game.settings.touchAim) === 'stick' ? 'Aim stick: where the drone flies' : 'Drag anywhere to aim, like a mouse'], ['CLIMB', 'Tap to arm, hold to lift off and climb'], ['DESC', 'Hold to descend and land'], ['BOOST', 'Hold for boost'], ['ARM', 'On the ground: arm / disarm; hold to flip back over']];
    rows.push(['II', 'Pause'], ['CAM', 'Next camera view: FPV, chase, high chase, cinematic, top-down'], ['OBJ', 'Show or hide the objectives'], ['SPARE', 'Hold: self-destruct and take a spare airframe'], ['PAD 1-3', 'Pick a launch pad after losing a drone']);
    return `<table class="fm-table"><tbody>${rows.map(r => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`).join('')}</tbody></table>`;
  }
  /** Every control for the briefing: what it does, the keys, the gamepad. */
  function controlsTable() {
    if (touchOn()) return touchTable();
    return `<table class="fm-table"><thead><tr><th>${rateMode() ? 'Acro' : 'Angle'} mode</th><th>Keyboard and mouse</th><th>Gamepad</th></tr></thead><tbody>${ctlRows().map(r => `<tr><td>${r[0]}</td><td>${kbCell(r[1])}</td><td>${esc(r[2])}</td></tr>`).join('')}</tbody></table>`;
  }

  /** The unlock rule in words when `id` (mission, pack 2 mission or challenge) cannot be launched yet, else null. */
  function lockRule(id) {
    if (isFree(id)) return null;
    if (isChallenge(id)) { const c = challengeList().find(x => x.id === id); return c && !c.unlocked ? 'Locked: ' + (c.lockText || 'not open yet') : null; }
    const pack = packOf(id), m = campaignList(pack).find(x => x.id === id);
    if (!m || m.unlocked) return null;
    if (pack !== 1) return 'Locked: ' + (((packList() || []).find(p => p.id === pack) || {}).lockText || 'not open yet');
    const prev = campaignList(1).find(x => x.index === (m.index || 1) - 1);
    return 'Locked: complete mission ' + ((m.index || 1) - 1) + (prev ? ' (' + prev.name + ')' : '') + ' first.';
  }

  // ---- picture tiles: missions, challenges, races and arcade modes all pick the same way. The tile shows the place,
  // the number and name, and a medal or a lock; the foot of the page tells the rest about the one that is selected.
  const sceneOf = id => new URL('./img/scenes/' + id + '.jpg', import.meta.url).href;
  let picked = {};     // tab -> id of the selected tile
  const rowOf = id => (isFree(id) ? cardRowOf(id) : isChallenge(id) ? challengeList().find(x => x.id === id) : campaignList(packOf(id)).find(x => x.id === id)) || {};
  function tiles(list) {
    const cur = pickedOf(list);
    return `<div class="fm-tiles" data-n="${list.length}">${list.map((m, i) => {
      const lock = m.unlocked === false, n = m.index || String(m.id || '').replace(/^\D+/, '') || i + 1;
      return `<button class="fm-tile fm-nav${lock ? ' fm-locked' : ''}${m.id === cur ? ' fm-cur' : ''}" data-act="brief" data-id="${esc(m.id)}">
        <span class="fm-pic"><img src="${sceneOf(m.id)}" alt="" onerror="this.remove()"></span>
        <span class="fm-tname"><span>${esc(n)}&ensp;${esc(m.name)}</span>${lock ? LOCK_ICON : medal(m.medal)}</span></button>`;
    }).join('')}</div>`;
  }
  /** The selected tile of a list: the one looked at last, else the next one to fly. */
  function pickedOf(list) {
    if (list.some(m => m.id === picked[packSel])) return picked[packSel];
    const next = list.find(m => m.unlocked !== false && !m.done) || list[0];
    return next ? next.id : null;
  }
  /** What the foot says about a mission or card. */
  function stripInfo(id) {
    const d = missionById(id) || {}, m = rowOf(id), lock = lockRule(id), cond = CONDITIONS[d.conditions || m.conditions];
    const free = isFree(id), line = isChallenge(id) || d.kind === 'arcade' ? d.rule : m.tagline || d.tagline;
    const meta = [];
    if (d.kind === 'race' && d.medalLines) meta.push(`Gold ${esc(d.medalLines.gold)}, silver ${esc(d.medalLines.silver)}, bronze ${esc(d.medalLines.bronze)}`);
    else { if (d.rules && d.rules.length) meta.push(esc(cap(d.rules.length))); if (cond) meta.push(esc(cond[0] + (free ? '' : ': ' + cond[1].charAt(0).toLowerCase() + cond[1].slice(1)))); }
    if (m.bestStat || m.best) meta.push('Best ' + esc(m.bestStat || fmt(m.best)));
    if (m.attempts) meta.push(m.attempts === 1 ? '1 try' : m.attempts + ' tries');
    if (m.assistOffered) meta.push('Reduced threat available');
    if (m.unlockedBy === 'attempts' || m.assistUnlock) meta.push('Unlocked after 3 attempts');
    return `<h2 class="fm-h2">${esc(d.name || id)}</h2><p>${esc(nb(line || ''))}</p><p class="fm-small">${lock ? `<span class="fm-warn">${esc(lock)}</span>` : meta.map(t => `<span>${t}</span>`).join('')}</p>`;
  }
  /** Select a tile: brackets on it, its details in the foot, and the Briefing button opens it. */
  function pickTile(id) {
    if (picked[packSel] === id && root.querySelector('.fm-tile.fm-cur')?.dataset.id === id) return;
    picked[packSel] = id;
    for (const t of root.querySelectorAll('.fm-tile')) t.classList.toggle('fm-cur', t.dataset.id === id);
    const s = root.querySelector('[data-strip]'), b = root.querySelector('.fm-acts [data-act="brief"]');
    if (s) s.innerHTML = stripInfo(id);
    if (b) b.dataset.id = id;
  }

  /** The Long Watch tab of a map page: what it is on this map and the personal bests there. */
  function lwSection(mapId, rows) {
    const m = mapInfo(mapId), names = (m.sites || []).map(x => x.name);
    const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names.join('');
    return `<div class="fm-lw"><div>
        <h2 class="fm-h2">Endless waves</h2>
        <p>Hold ${esc(list || 'the sites')} against wave after wave. The watch ends when a site falls; every few waves a heavier raid comes in.</p>
        <h3 class="fm-h3">Your best watches</h3>
        ${bestsTable(rows || lwBestsFor(mapId), -1)}
      </div><span class="fm-pic"><img src="${imgOf(mapId)}" alt="" onerror="this.remove()"></span></div>`;
  }

  function failText(r) {
    const t = r.reasonText;
    if (t && !/^Mission (failed|complete)\.?$/i.test(t)) return t;
    const c = String(r.reason || '');
    const known = { airframes: 'No drones left', convoy: 'The convoy was lost', escaped: 'The runners got through', bridge: ((LAYOUT.sites.bridge && LAYOUT.sites.bridge.name) || 'The bridge') + ' went down', carrier: 'The carrier got through', time: 'Out of time', signal: 'The link was lost' };
    if (known[c]) return known[c];
    const sid = c.startsWith('site:') ? c.slice(5) : c;
    const site = LAYOUT.sites[sid];
    if (site) return site.name + ' was destroyed';
    return t || 'The mission could not be completed';
  }

  // ------------------------------------------------------------ views
  let briefPane = 'main', briefId = null;     // the briefing's right side: main | text (the full briefing) | keys
  const PANES = [['text', 'Full briefing'], ['keys', 'Controls']];
  const listItem = (label, status, act, extra = '') => `<button class="fm-item fm-nav" data-act="${act}" ${extra}><span>${label}</span>${status ? `<small>${status}</small>` : ''}</button>`;
  const bigItem = (label, status, act, extra = '') => `<button class="fm-item fm-hero fm-nav" data-act="${act}" ${PRIMARY} ${extra}><span>${label}</span>${status ? `<small>${status}</small>` : ''}</button>`;
  const stat = (value, label, hi) => `<div class="fm-num${hi ? ' fm-hi' : ''}"><b>${value}</b><span>${label}</span></div>`;
  function objList(list) {
    let h = '';
    for (const o of list || []) {
      if (!o || o.state === 'hidden') continue;
      const s = o.state === 'done' ? 'done' : o.state === 'failed' ? 'failed' : 'open';
      h += `<li class="fm-o-${s}"><span>${o.kind === 'bonus' ? '<i>Bonus</i> ' : ''}${esc(nb(o.text))}</span><b>${o.note || ''}</b></li>`;
    }
    return h;
  }
  const views = {
    title() {
      const list = campaignList(), next = list.find(m => m.unlocked && !m.done);
      const ch = challengeList(), am = mapInfo(activeMap()), lw = lwBestsFor(activeMap()).reduce((a, r) => Math.max(a, r.wave || 0), 0);
      let allDone = 0;
      for (const p of packList() || []) allDone += p.done || 0;
      const firstRun = !allDone && !list.some(m => m.done), first = list[0] || { id: 'm1', name: 'First Light' };
      return `<div class="fm-page fm-p-title fm-scroll">
        <header class="fm-logo">${markSvg('fm-mark')}<h1>${esc(GAME_TITLE)}</h1></header>
        <nav class="fm-list">
          ${firstRun ? bigItem('Play', 'First mission: ' + esc(first.name), 'firstrun', `data-id="${esc(first.id)}"`) : bigItem('Play', next ? 'Next mission: ' + esc(next.name) : 'Choose a map', 'play')}
          ${firstRun ? '<p class="fm-premise">Take off, hunt down the raiders and ram them out of the sky before they reach what you defend.</p>' : ''}
          ${listItem('Long Watch', lw ? 'Best wave ' + lw : 'Endless waves on ' + esc(am.name), 'longwatch')}
          ${ch.length ? listItem('Challenges', ch.some(c => c.unlocked) ? `${ch.filter(c => c.done).length} of ${ch.length} cleared` : esc(ch[0].lockText || 'Locked'), 'challenges') : ''}
          ${listItem('Races and arcade', '', 'races')}
          ${game.hangar ? listItem('Hangar', 'Flying ' + esc(frameName()), 'hangar') : ''}
          ${listItem('Enemy drones', THREATS.length + ' types and how to beat them', 'enemies')}
          <div class="fm-minor">${btn('Settings', 'settings')}${btn('Controls', 'controls')}${siteUrl() ? `<button class="fm-btn fm-nav fm-site" data-act="site">${ARROW}<span>Website</span></button>` : ''}</div>
        </nav>
        ${keys([['Click', 'or Enter to select'], ['&uarr; &darr;', 'to move']])}
      </div>`;
    },

    maps(data) {
      // a first-time player: the first mission's map carries a "Start here" tag and takes the focus
      const fid = data && data.first, fm = fid ? missionById(fid) : null, fMap = fm ? (missionMapOf(fid) || 'valley') : null;
      const cards = mapsList().map(m => {
        let d = 0, t = 0; for (const p of packsFor(m.id)) { d += p.done || 0; t += p.total || 0; }
        const wave = lwBestsFor(m.id).reduce((a, r) => Math.max(a, r.wave || 0), 0), first = fMap === m.id;
        return `<button class="fm-tile fm-maptile fm-nav" data-act="map" data-id="${esc(m.id)}"${first || (!fMap && m.id === activeMap()) ? ' data-first' : ''}>
          <span class="fm-pic"><img src="${imgOf(m.id)}" alt="" onerror="this.remove()">${first ? `<span class="fm-tag">Start here: ${esc(fm.name)}</span>` : ''}</span>
          <span class="fm-tname"><span>${esc(m.name)}</span></span>
          <span class="fm-tdesc">${esc(m.description || '')}</span>
          <span class="fm-tmeta"><span>${d} of ${t} missions done</span><span>${wave ? 'Long Watch: best wave ' + wave : 'Long Watch: not flown'}</span></span>
        </button>`;
      }).join('');
      return page('maps', { title: 'Choose a map', body: `<div class="fm-maptiles">${cards}</div>`,
        info: '<p>Each map has its own missions, races and Long Watch.</p>', acts: btn('Back', 'title', 'data-back') });
    },

    loading(data) {
      const m = mapInfo((data && data.map) || 'valley');
      return `<div class="fm-page fm-p-loading">${markSvg('fm-mark')}
        <h1 class="fm-h1">Loading ${esc(m.name)}</h1>
        <p>${data && data.mission === 'endless' ? 'Long Watch starts as soon as the map is up.' : 'This takes a few seconds.'}</p>
        <div class="fm-loadbar"><i></i></div></div>`;
    },

    missions(data) {
      if (data && data.map) mapSel = data.map;
      if (data && data.tab != null) packSel = data.tab;
      const maps = mapsList(); if (!mapSel || !maps.some(m => m.id === mapSel)) mapSel = activeMap();
      const mp = mapInfo(mapSel), here = mapSel === activeMap();
      const packs = packsFor(mapSel), chs = challengesFor(mapSel), rcs = racesFor(mapSel), arcs = arcadeFor(mapSel);
      const ids = packs.map(p => p.id).concat(['lw'], chs.length ? ['chal'] : [], rcs.length ? ['race'] : [], arcs.length ? ['arc'] : []);
      packSel = ids.find(x => String(x) === String(packSel)) ?? (packs.length ? packs[0].id : 'lw');
      const pk = packs.find(p => p.id === packSel), lwB = lwBestsFor(mapSel), lwWave = lwB.reduce((a, r) => Math.max(a, r.wave || 0), 0);
      const tab = (label, sub, id, locked) => `<button class="fm-tab fm-nav" data-act="pack" data-id="${esc(id)}" role="tab" aria-selected="${id === packSel}"${id === packSel ? ' data-on' : ''}>${esc(label)}<small>${sub}</small>${locked ? LOCK_ICON : ''}</button>`;
      const tabs = `<div class="fm-tabs" role="tablist">${packs.map(p => tab(p.name, p.done + '/' + p.total, p.id, !p.unlocked)).join('')}${tab('Long Watch', lwWave ? 'Wave ' + lwWave : 'Endless', 'lw')}${chs.length ? tab('Challenges', chs.filter(c => c.done).length + '/' + chs.length, 'chal', chs.every(c => !c.unlocked)) : ''}${rcs.length ? tab('Races', rcs.length, 'race') : ''}${arcs.length ? tab('Arcade', arcs.length, 'arc') : ''}</div>`;
      const lw = packSel === 'lw', list = lw ? [] : packSel === 'chal' ? chs : packSel === 'race' ? rcs : packSel === 'arc' ? arcs : pk ? campaignList(packSel) : [];
      const cur = pickedOf(list), loads = here ? '' : `${esc(mp.name)} loads when you start.`;
      return page('missions', { title: esc(mp.name), tabs, body: lw ? lwSection(mapSel, lwB) : tiles(list),
        info: lw ? `<p>${loads}</p>` : cur ? stripInfo(cur) : '',
        acts: btn('Maps', 'play', 'data-back') + (lw ? btn('Start watch', 'lwstart', `${PRIMARY} data-map="${esc(mapSel)}"`) : cur ? btn('Briefing', 'brief', `${PRIMARY} data-id="${esc(cur)}"`) : ''),
        keys: [['Enter', lw ? 'start' : 'briefing'], ['Q E', 'change tab'], ['Esc', 'maps']] });
    },

    briefing(data) {
      const id = (data && data.id) || 'm1', d = missionById(id) || {};
      if (briefId !== id) { briefId = id; briefPane = 'main'; }
      mapSel = missionMapOf(id) || activeMap();
      const K = CARD_KINDS[d.kind], free = d.kind === 'race' || d.kind === 'arcade', row = rowOf(id);
      packSel = K ? K.tab : d.pack != null ? d.pack : 1;
      picked[packSel] = id;
      const cond = CONDITIONS[d.conditions] || [cap(d.conditions || 'Day'), ''], R = d.rules || {};
      // the time limit and the drone count have their own places, so the losing list keeps to what is special here
      const lose = (R.lose || []).map(String), limit = lose.map(t => /not done after ([\d:]+)/.exec(t)).find(Boolean);
      const special = lose.filter(t => !/not done after|airframes? (is )?lost$/.test(t));
      const drones = d.airframes == null ? 1 : d.airframes;
      const fact = (h, t) => `<div><h3>${h}</h3><p>${t}</p></div>`;
      const facts = [fact(esc(cond[0]), esc(cond[1])),
        fact(esc(cap(R.length || 'No set length')), (Number.isFinite(drones) ? drones + (drones === 1 ? ' drone' : ' drones') : 'Unlimited drones') + (limit ? ', ' + limit[1] + ' limit' : '')),
        fact('You lose if', esc(nb(special.length ? cap(special.join('; ')) : drones === 1 ? 'You lose the drone' : 'You lose every drone')))].join('');
      const objs = (d.objectives || []).filter(o => !o.hidden), li = k => objs.filter(o => (o.kind === 'bonus') === k).map(o => `<li>${esc(nb(o.text))}</li>`).join('');
      const ml = d.medalLines || d.medals, medals = ml ? `<p class="fm-medals">${MEDALS.slice().reverse().map(k => ml[k] != null ? `<span>${medal(k)} ${typeof ml[k] === 'number' ? fmt(ml[k]) : esc(ml[k])}</span>` : '').join('')}${row.bestStat || row.best ? `<span>Your best ${esc(row.bestStat || fmt(row.best))}</span>` : ''}</p>` : '';
      const paras = d.briefing && d.briefing.length ? d.briefing : ['Arm on the pad, lift off and follow the objective markers. Ram hostiles at speed: slow bumps damage you. Land on a pad to recharge.'];
      const idea = d.newIdea || NEW_IDEA[id];
      const pane = briefPane === 'keys' ? controlsTable()
        : briefPane === 'text' ? `<div class="fm-text">${paras.filter(p => p && !(d.rules && /^Win: /.test(p))).map(p => `<p>${esc(nb(p))}</p>`).join('')}${R.win ? `<p><b>To win:</b> ${esc(nb(R.win))}.</p>` : ''}${lose.length ? `<p><b>You lose if:</b> ${esc(nb(lose.join('; ')))}.</p>` : ''}</div>`
        : `${K && d.rule ? `<p class="fm-rule">${esc(nb(d.rule))}</p>` : idea ? `<p class="fm-rule">${esc(nb(cap(idea)))}</p>` : ''}
          <div class="fm-objs"><div><h2 class="fm-h3">Objectives</h2><ul>${li(false) || '<li>Given over the radio once you are airborne</li>'}</ul></div>${li(true) ? `<div><h2 class="fm-h3">Bonus</h2><ul>${li(true)}</ul></div>` : ''}</div>
          <div class="fm-facts">${facts}</div>${medals}`;
      const rule = lockRule(id), back = p => btn(K ? K.list : 'Missions', 'missions', 'data-back' + (p ? ' ' + PRIMARY : ''));
      return `<div class="fm-page fm-p-briefing">
        <div class="fm-mapbox"><canvas class="fm-map" data-map="${esc(id)}" role="img" aria-label="Map of the mission"></canvas><nav class="fm-mapnav">${arrow()}${homeBtn()}</nav></div>
        <div class="fm-side">
          <header><p class="fm-n${K ? ' fm-kind' : ''}">${K ? K.word + ' ' : ''}${esc(d.index || '')}</p><h1 class="fm-title">${esc(d.name || id)}</h1><p class="fm-tagline">${esc(d.tagline || '')}</p></header>
          <div class="fm-pane fm-scroll">${pane}</div>
          <nav class="fm-links">${PANES.map(([k, l]) => btn(briefPane === k ? 'Objectives' : l, 'bpane', `data-link data-id="${k}"`)).join('')}${assistOffered(id) ? btn(assistLabel(), 'assist', 'data-link' + (game.campaign.assist ? ' data-on' : '')) : ''}</nav>
          <div class="fm-launch">${rule ? `<p class="fm-warn" data-msg>${esc(rule)}</p>` : btn('Launch', 'launch', `${PRIMARY} data-id="${esc(id)}"`)}
            ${game.hangar ? `<button class="fm-drone fm-nav" data-act="hangar" data-from="briefing" data-id="${esc(id)}"><span data-thumb="${esc(game.hangar.selected)}"></span><span><b>${esc(frameName())}</b>Change</span></button>` : ''}
            ${back(!!rule)}</div>
          ${rule ? '' : `<p class="fm-small fm-ground">${esc(groundHint())}</p>`}
        </div>
        ${keys([['Enter', 'launch'], ['Esc', K ? K.list.toLowerCase() : 'missions']])}
      </div>`;
    },

    pause() {
      const m = game.mission, d = m && m.def, camp = game.mode === 'campaign' && d && d.id !== 'endless';
      const objs = objList(((m && m.objectives) || []).map(o => o && { ...o, note: o.state === 'done' ? 'Done' : o.state === 'failed' ? 'Failed' : o.count ? esc(o.count) : o.progress != null ? pct(o.progress) + '%' : '' }));
      return `<div class="fm-page fm-p-pause fm-scroll">
        <header class="fm-top"><h1 class="fm-h1">Paused</h1></header>
        <nav class="fm-list">
          ${bigItem('Resume', '', 'resume')}
          ${listItem('Restart', '', 'retry')}
          ${listItem('Settings', '', 'settings')}
          ${listItem('Controls', '', 'controls')}
          ${game.audio && game.audio.toggleMute ? listItem('Sound', muteText(), 'mute') : ''}
          ${listItem(camp ? 'Quit to missions' : 'Quit to main menu', '', camp ? 'abort' : 'title')}
        </nav>
        <section class="fm-now"><h2 class="fm-h2">${camp ? esc(d.name) : 'Long Watch'}</h2>${m && m.phase && m.phase.name ? `<p>${esc(m.phase.name)}</p>` : ''}${objs ? `<ul class="fm-olist">${objs}</ul>` : ''}</section>
        ${keys([['Enter', 'select'], ['Esc', 'resume']])}
      </div>`;
    },

    debrief(data) {
      const r = (data && data.result) || {};
      const d = missionById(r.missionId) || {};
      const ok = !!r.success, st = r.stats || {};
      const cc = r.campaignComplete || (data && data.campaignComplete);
      const assist = r.assist || (game.campaign && game.campaign.assist);
      const missed = Array.isArray(r.missed) ? r.missed : [];
      const par = d.par && d.par.time;
      let integ = '';
      for (const id in r.integrity || {}) {
        const v = r.integrity[id], nm = (LAYOUT.sites[id] && LAYOUT.sites[id].name) || cap(id);
        integ += `<div class="fm-stat"><span>${esc(nm)}</span><b>${pct(v)}<small> %</small></b><i><b style="width:${pct(v)}%"></b></i></div>`;
      }
      const objs = objList((r.objectives || []).map(o => o && { ...o, note: o.state === 'done' ? 'Done' : o.state === 'failed' ? 'Failed' : 'Missed' }));
      const tag = (label, v) => `<span>${esc(label)} <b>${v}</b></span>`;
      let skills = '', kills = '', total = 0, rating = '';
      for (const k in st.skill || {}) {
        const v = st.skill[k], n = typeof v === 'number' ? v : v && (v.count != null ? v.count : v.n);
        if (n) skills += tag(SKILL_NAMES[k] || k, 'x' + n);
      }
      for (const k in st.byType || {}) { const n = st.byType[k]; if (typeof n !== 'number' || !n) continue; total += n; kills += tag(TYPE_NAMES[k] || k, n); }
      for (const p of r.ratingParts || []) rating += tag(p.label, fmt(p.points));
      const rv = r.rating != null ? r.rating : r.score || 0;
      const medalNext = d.medals ? MEDALS.find(k => d.medals[k] != null && rv < d.medals[k]) : null;
      const kind = d.kind || r.kind, free = kind === 'race' || kind === 'arcade';
      const chal = kind === 'challenge' || free, broken = kind === 'challenge' && r.reason === 'rule';
      const K = CARD_KINDS[kind] || CARD_KINDS.challenge;
      const word = free ? (kind === 'race' ? 'Race' : 'Run') : chal ? 'Challenge' : 'Mission';
      const under = par && r.time != null && r.time <= par;
      const part = (p, v) => (p === 'time' && v > 10 ? clock(v) : v > 0 && v < 1 ? pct(v) + '%' : esc(fmtv(v)));
      const lines = [];
      if (ok) {
        lines.push((r.medal ? MEDAL_NAMES[r.medal] : d.medals || d.medalLines ? 'No medal this time' : 'Flight logged') + (!free && medalNext ? `. ${cap(medalNext)} at ${fmt(d.medals[medalNext])}, you have ${fmt(rv)}` : free && d.medalLines ? '. Gold is ' + esc(d.medalLines.gold) : '') + '.');
        if (!free) for (const x of missed) lines.push(`For ${esc(x.medal || medalNext || 'a better medal')}: ${esc(x.part || '')}${x.have != null ? ' ' + part(x.part, x.have) + ', needs ' + part(x.part, x.need) : ''}${x.tip ? '. ' + esc(cap(x.tip)) : ''}.`);
      } else {
        lines.push(esc(failText(r)).replace(/\.?$/, '.'));
        if (assistOffered(r.missionId)) lines.push('Struggling? Switch Reduced threat on below, then retry.');
      }
      if (r.tip) lines.push(esc(r.tip));
      const sec = (h, body, cls) => (body ? `<section><h2 class="fm-h3">${h}</h2><div class="${cls}">${body}</div></section>` : '');
      const next = data && data.next && !cc;
      return page('debrief', {
        body: `<header class="fm-dhead">${ok ? medal(r.medal, true) : ''}<div>
            <p class="fm-n">${esc(d.name || r.missionId || 'Mission')}${assist ? ' <span class="fm-tag">Reduced threat</span>' : ''}</p>
            <h1 class="fm-title${ok ? '' : ' fm-bad'}">${ok ? word + ' complete' : broken ? 'Rule broken' : word + ' failed'}</h1>
            ${kind === 'challenge' && d.rule ? `<p class="fm-tagline">${esc(nb(d.rule))}: ${broken ? 'broken' : 'kept'}.</p>` : ''}
            ${lines.map((t, i) => `<p${i ? ' class="fm-sec"' : ''}>${t}</p>`).join('')}</div></header>
          <div class="fm-nums">${chal && r.stat ? stat(esc(r.stat), 'This run', true) : ''}${stat(fmt(r.score), 'Score', !(chal && r.stat))}${stat(clock(r.time), par && ok ? `Time, ${under ? 'under' : 'over'} the ${clock(par)} par` : 'Time')}${stat(fmt(total), 'Drones downed')}${stat(fmt(st.rams), 'Rams' + (st.boostedRams ? `, ${fmt(st.boostedRams)} boosted` : ''))}${chal && r.stat ? '' : stat(fmt(st.lostDrones), 'Drones lost')}</div>
          ${cc ? `<section class="fm-cc"><h2 class="fm-h2">Campaign complete</h2><p>All eight missions flown. Long Watch now fields every enemy type.</p><p class="fm-medals">${MEDALS.slice().reverse().map(k => cc.medals && cc.medals[k] != null ? `<span>${medal(k)} ${cc.medals[k]}</span>` : '').join('')}</p></section>` : ''}
          <div class="fm-dcols"><div>${sec('Objectives', objs ? `<ul class="fm-olist">${objs}</ul>` : '', '')}</div><div>
            ${sec('Sites', integ, 'fm-bars')}${ok && !free ? sec(`Rating ${fmt(r.rating)}`, rating, 'fm-tags') : ''}${sec('Skill bonuses', skills, 'fm-tags')}${sec('Kills', kills, 'fm-tags')}</div></div>`,
        info: '',
        acts: (!ok && !cc && assistOffered(r.missionId) ? btn(assistLabel(), 'assist', game.campaign.assist ? 'data-on' : '') : '')
          + (cc ? btn('Retry', 'retry') + btn('Mission list', 'abort', PRIMARY + ' data-back')
            : (chal ? btn(K.list, 'abortc', `data-back data-tab="${K.tab}"`) : btn('Missions', 'abort', 'data-back')) + (next ? btn('Retry', 'retry') + btn('Next mission', 'next', PRIMARY) : btn('Retry', 'retry', PRIMARY))),
        keys: [['Enter', next ? 'next mission' : cc ? 'mission list' : 'retry'], ['Esc', chal ? K.list.toLowerCase() : 'missions']] });
    },

    gameover(data) {
      data = data || {};
      const st = data.stats || {};
      const score = st.score != null ? st.score : (game.systems && game.systems.score ? game.systems.score.score : 0);
      const best = Math.max(st.best || 0, bestScore(), score || 0);
      const ls = LAYOUT.sites || {}, reason = data.reason ? (ls[data.reason] && ls[data.reason].name ? ls[data.reason].name + ' has fallen' : String(data.reason)) : 'The line has fallen';
      const by = st.byType || st.kills || {};
      let kills = '', total = 0;
      for (const k in by) { if (typeof by[k] !== 'number' || !by[k]) continue; total += by[k]; kills += `<span>${esc(TYPE_NAMES[k] || k)} <b>${by[k]}</b></span>`; }
      const newBest = score > 0 && score >= best;
      const lwB = lwBests();
      let hiB = performance.now() - lwPlaceT < 20000 && lwPlace > 0 ? lwPlace - 1 : -1;
      if (hiB < 0 && lwB.length) { let k = 0; for (let i = 1; i < lwB.length; i++) if (String(lwB[i].date) > String(lwB[k].date)) k = i; if (lwB[k].score === Math.round(score || 0)) hiB = k; }
      return page('debrief', {
        body: `<header class="fm-dhead"><div><p class="fm-n">Long Watch</p><h1 class="fm-title fm-bad">Watch over</h1><p>${esc(reason)}.${hiB >= 0 ? ` This watch placed number ${hiB + 1}.` : ''}</p></div></header>
          <div class="fm-nums">${stat(fmt(score), newBest ? 'Score, a new best' : 'Score', true)}${stat(fmt(best), 'Best')}${stat(fmt(st.wavesCleared), 'Waves cleared')}${stat(fmt(total), 'Drones downed')}${stat(fmt(st.lostDrones), 'Drones lost')}${stat(clock(st.time), 'Time')}</div>
          <div class="fm-dcols"><section><h2 class="fm-h3">Your best watches</h2>${bestsTable(lwB, hiB)}</section>${kills ? `<section><h2 class="fm-h3">Kills</h2><div class="fm-tags">${kills}</div></section>` : ''}</div>`,
        acts: btn('Main menu', 'title', 'data-back') + btn('Restart', 'restart', PRIMARY),
        keys: [['Enter', 'restart'], ['Esc', 'main menu']] });
    },

    enemies() {
      const t = foeOf(foeSel); foeSel = t.id;
      return `<div class="fm-page fm-p-hangar fm-p-enemies">
        ${topBar('Enemy drones')}
        <div class="fm-bay">
          <div class="fm-frameinfo fm-scroll" data-frameinfo>${foeInfo(t)}</div>
          <div class="fm-turn" data-turn></div>
          <div class="fm-framebars fm-scroll" data-framebars>${foeBars(t)}</div>
        </div>
        <div class="fm-frames">${THREATS.map(x => `<button class="fm-tile fm-frame fm-nav${x.id === t.id ? ' fm-cur' : ''}" data-act="foe" data-id="${x.id}">
          <span class="fm-fpic" data-thumb="${foeKey(x.id)}">${hangarThumbs[foeKey(x.id)] ? `<img alt="" src="${hangarThumbs[foeKey(x.id)]}">` : ''}</span><span class="fm-tname"><span>${esc(TYPE_NAMES[x.id])}</span></span></button>`).join('')}</div>
        ${keys([['&larr; &rarr;', 'choose'], ['Drag', 'to spin'], ['Esc', 'back']])}
      </div>`;
    },

    hangar(data) {
      const list = game.hangar ? game.hangar.list() : [];
      frameSel = game.hangar.selected;
      const a = list.find(x => x.id === frameSel) || list[0] || {};
      return `<div class="fm-page fm-p-hangar">
        ${topBar('Hangar')}
        <div class="fm-bay">
          <div class="fm-frameinfo fm-scroll" data-frameinfo>${frameInfo(a)}</div>
          <div class="fm-turn" data-turn></div>
          <div class="fm-framebars fm-scroll" data-framebars>${frameBars(a)}</div>
        </div>
        <nav class="fm-acts">${frameActs(a, data)}</nav>
        <div class="fm-frames">${list.map(x => `<button class="fm-tile fm-frame fm-nav${x.unlocked ? '' : ' fm-locked'}${x.id === frameSel ? ' fm-cur' : ''}" data-act="${x.unlocked ? 'frame' : 'framelocked'}" data-id="${esc(x.id)}" aria-pressed="${!!x.selected}">
          <span class="fm-fpic" data-thumb="${esc(x.id)}">${hangarThumbs[x.id] ? `<img alt="" src="${hangarThumbs[x.id]}">` : ''}</span><span class="fm-tname"><span>${esc(x.name)}</span>${x.unlocked ? '' : LOCK_ICON}</span>${x.selected ? '<span class="fm-flying">Flying</span>' : ''}</button>`).join('')}</div>
        ${keys([['Enter', 'fly it'], ['Drag', 'to spin'], ['Esc', 'back']])}
      </div>`;
    },

    controls() {
      let kb = '', pad = '';
      for (const a of REBINDABLE) {
        const changed = keysOf(a).join() !== defaultKeysOf(a).join();
        kb += `<button class="fm-set fm-bind fm-nav${changed ? ' fm-changed' : ''}" data-act="rebind" data-action="${a}"><span class="fm-slabel">${esc(ACTION_NAMES[a] || a)}</span><span>${bindWait === a ? '<em>Press a key</em>' : kbdOf(a)}</span></button>`;
      }
      const fixed = (l, k) => `<div class="fm-set fm-bind fm-fixed"><span class="fm-slabel">${l}</span><span>${k}</span></div>`;
      kb += fixed('Pause', '<kbd>Esc</kbd> or <kbd>P</kbd>') + fixed('Mute sound', '<kbd>N</kbd>') + fixed('Confirm (angle: also arms)', '<kbd>Enter</kbd> or <kbd>Space</kbd>');
      for (const r of ctlRows()) if (r[2] !== '-') pad += `<tr><td>${r[0]}</td><td>${esc(r[2])}</td></tr>`;
      return page('controls', { title: 'Controls',
        body: `${touchOn() ? `<section class="fm-touchctl"><h2 class="fm-h3">Touch screen</h2><p class="fm-sec">Thumb sticks appear wherever your thumbs land on each half of the screen.</p>${touchTable()}</section>` : ''}
          <div class="fm-ctlcols"><section><h2 class="fm-h3">Keyboard and mouse</h2>${kb}</section><section><h2 class="fm-h3">Gamepad, ${rateMode() ? 'acro' : 'angle'} mode</h2><table class="fm-table"><tbody>${pad}</tbody></table></section></div>`,
        info: `<p data-bindmsg>${bindMsg ? esc(bindMsg) : 'Select an action, then press the key you want. A key already in use swaps over.'}</p>`,
        acts: btn('Reset keys', 'keyreset') + btn('Done', 'back', 'data-back ' + PRIMARY),
        keys: [['Enter', 'change a key'], ['Esc', 'back']] });
    },

    settings() {
      const rows = SETTINGS.map(s => (s.group ? `<h2 class="fm-h3">${esc(s.group)}</h2>` : '') + settingRow(s)).join('');
      return page('settings', { title: 'Settings', body: `<div class="fm-setlist">${rows}</div>`, info: '<p data-help></p>',
        acts: (hasPadSetup() ? btn('Gamepad / radio setup', 'padsetup') : '') + btn('Done', 'back', 'data-back ' + PRIMARY),
        keys: [['&uarr; &darr;', 'move'], ['&larr; &rarr;', 'change'], ['Esc', 'done']] });
    },

    padsetup() {
      const map = (game.settings && game.settings.padMap) || null;
      let rows = '';
      for (const a of PAD_AXES) {
        const m = map && map[a[0]];
        rows += `<div class="fm-padrow" data-ax="${a[0]}"><span class="fm-slabel">${a[1]}</span><span class="fm-padbar"><i></i></span>
          <span class="fm-padax">${m ? 'Axis ' + m.axis : 'Standard'}</span>
          ${btn('Assign', 'padassign', `data-link data-ax="${a[0]}"`)}${btn(m && m.invert ? 'Inverted' : 'Normal', 'padinv', `data-link data-ax="${a[0]}"${m ? '' : ' disabled'}`)}</div>`;
      }
      return page('padsetup', { title: 'Gamepad and radio',
        body: `<p class="fm-lead">For a radio in joystick mode or a non-standard pad. Press Assign, then move that stick fully in the direction shown. Standard gamepads need nothing here.</p>${rows}<p class="fm-small" data-raw></p>`,
        info: '<p data-padmsg></p>', acts: btn('Reset to standard', 'padreset') + btn('Done', 'settings', 'data-back ' + PRIMARY) });
    },
  };

  // ------------------------------------------------------------ gamepad / radio axis setup
  // input.padAxes() -> raw axes; input.detectAxis(cb) -> cb({ axis, delta }) once, returns cancel.
  // Saved as settings.padMap = { roll, pitch, yaw, throttle: { axis, invert } } (+ = right / forward / right / full).
  const PAD_AXES = [['roll', 'Roll', 'Move ROLL fully right'], ['pitch', 'Pitch', 'Push PITCH fully forward'], ['yaw', 'Yaw', 'Move YAW fully right'], ['throttle', 'Throttle', 'Raise THROTTLE to full']];
  const PAD_STD = { roll: 2, pitch: 3, yaw: 0, throttle: 1 };
  const hasPadSetup = () => !!(game.input && typeof game.input.padAxes === 'function' && typeof game.input.detectAxis === 'function');
  let padDetect = null, padDetectKey = null, padLoop = false;
  function padCancel() { if (padDetect) { try { padDetect(); } catch (e) { /* gone */ } } padDetect = null; padDetectKey = null; }
  function savePadMap(map) {
    const v = map && Object.keys(map).some(k => map[k]) ? map : null;
    if (game.settings) game.settings.padMap = v;
    emit('ui:setting', { key: 'padMap', value: v });
  }
  function padMsg(t) { const m = root.querySelector('[data-padmsg]'); if (m) m.textContent = t; }
  function padAssign(key) {
    if (!hasPadSetup()) return;
    padCancel();
    const a = PAD_AXES.find(x => x[0] === key); if (!a) return;
    padDetectKey = key;
    padMsg(a[2] + '...  (Esc / B to cancel)');
    const b = root.querySelector(`[data-act="padassign"][data-ax="${key}"]`); if (b) b.firstElementChild.textContent = 'Move it';
    padDetect = game.input.detectAxis(r => {
      padDetect = null; padDetectKey = null;
      if (!r || !Number.isInteger(r.axis)) return;
      const map = Object.assign({}, (game.settings && game.settings.padMap) || {});
      map[key] = { axis: r.axis, invert: r.delta < 0 };
      savePadMap(map);
      show('padsetup');
      padMsg(a[1] + ' set to axis ' + r.axis + (r.delta < 0 ? ', inverted' : '') + '.');
    });
  }
  function padTick() {
    if (api.current !== 'padsetup') { padLoop = false; padCancel(); return; }
    requestAnimationFrame(padTick);
    let ax = null; try { ax = game.input.padAxes(); } catch (e) { ax = null; }
    const map = (game.settings && game.settings.padMap) || {};
    for (const row of root.querySelectorAll('.fm-padrow')) {
      const k = row.dataset.ax, m = map[k], i = m ? m.axis : PAD_STD[k];
      let v = ax && ax.length > i ? ax[i] : 0; if (m && m.invert) v = -v;
      const bar = row.querySelector('.fm-padbar i');
      if (bar) { const c = Math.max(-1, Math.min(1, v)); bar.style.left = (c < 0 ? 50 + c * 50 : 50) + '%'; bar.style.width = Math.abs(c) * 50 + '%'; }
    }
    const raw = root.querySelector('[data-raw]');
    const said = raw && raw.textContent.length;
    if (raw) raw.textContent = ax && ax.length ? 'Raw axes: ' + Array.from(ax, (v, i) => i + ':' + (v >= 0 ? '+' : '') + v.toFixed(2)).join('  ') : 'No gamepad or radio detected: connect one and move a stick.';
    if (raw && !said) cueAll();
  }

  // ------------------------------------------------------------ settings model
  const SETTINGS = [
    { key: 'flightMode', group: 'Flying', label: 'Flight mode', opts: [['angle', 'Angle'], ['acro', 'Acro']], help: 'Angle: the drone levels itself and follows where you point (mouse friendly). Acro: rate mode, no self-levelling (sticks).' },
    { key: 'sensitivity', label: 'Mouse sensitivity', min: 0.2, max: 3, step: 0.1, def: 1, show: v => v.toFixed(1) + 'x', help: 'How far the view turns per mouse movement.' },
    { key: 'invertY', label: 'Invert Y', opts: [[false, 'Off'], [true, 'On']], help: 'Push forward to pitch up.' },
    { key: 'rates', label: 'Rates', min: 0.5, max: 2, step: 0.1, def: 1, show: v => v.toFixed(1) + 'x', help: 'Maximum rotation rate in acro mode.' },
    { key: 'expo', label: 'Stick expo', min: 0, max: 1, step: 0.05, def: 0.3, show: v => Math.round(v * 100) + '%', help: 'Softens the sticks around centre for fine aiming.' },
    { key: 'uptilt', label: 'Camera uptilt', min: 0, max: 45, step: 1, def: 25, show: v => Math.round(v) + '°', help: 'Camera angle on the airframe: more uptilt suits fast forward flight.' },
    { key: 'camView', label: 'Camera view', opts: [['fpv', 'FPV'], ['chase', 'Chase'], ['far', 'High chase'], ['cine', 'Cinematic'], ['top', 'Top-down']], def: 'fpv', help: 'FPV: the goggle feed. Chase and High chase: behind the drone. Cinematic: a camera on the ground that follows you. Top-down: from above. Switch in flight with V, d-pad down or CAM.' },
    { key: 'frameView', label: 'Frame in view', opts: [['full', 'Full'], ['minimal', 'Props only'], ['off', 'Off']], def: 'full', help: 'Your drone\'s own props, guards, cage or nose in the FPV picture. Each airframe shows its own. Off gives a clean picture.' },
    { key: 'rigidCam', label: 'Camera mount', opts: [[false, 'Soft'], [true, 'Rigid']], help: 'Rigid: the view is locked to the airframe, like a real hard-mounted FPV camera.' },
    { key: 'assist', label: 'Aim assist', min: 0, max: 1, step: 0.1, def: 1, show: v => Math.round(v * 100) + '%', help: 'Nudges you toward the target you are lined up on.' },
    { key: 'acroMouseRoll', label: 'Acro mouse', opts: [[false, 'Yaw'], [true, 'Roll']], help: 'In acro, sideways mouse movement yaws the drone or rolls it.' },
    { key: 'throttleMode', label: 'Gamepad throttle', opts: [['trigger', 'Trigger'], ['stick', 'Stick']], help: 'Acro on a gamepad: throttle on RT, or on the left stick with centre = hover.' },
    { key: 'touchControls', label: 'Touch controls', opts: [['auto', 'Auto'], ['on', 'On'], ['off', 'Off']], def: 'auto', help: 'On-screen thumb sticks and buttons for phones and tablets. Auto shows them on a touch screen.' },
    { key: 'touchAim', label: 'Touch aiming', opts: [['drag', 'Drag'], ['stick', 'Stick']], def: 'drag', help: 'Angle mode on a touch screen. Drag: slide your right thumb anywhere to aim, like a mouse (precise). Stick: a thumb stick that keeps turning while held.' },
    { key: 'touchAimSpeed', label: 'Touch aim speed', min: 0.4, max: 2.5, step: 0.1, def: 1, show: v => v.toFixed(1) + 'x', help: 'How far the view turns per swipe when aiming by drag.' },
    { key: 'touchSize', label: 'Touch control size', opts: [[0.85, 'Small'], [1, 'Normal'], [1.2, 'Large']], def: 1, help: 'Size of the on-screen sticks and buttons.' },
    { key: 'touchHaptics', label: 'Touch vibration', opts: [[true, 'On'], [false, 'Off']], def: true, help: 'Short vibrations on button presses, hits and kills (phones that support it; not iPhone).' },
    { key: 'hudLayout', label: 'HUD layout', opts: [['full', 'Full'], ['objectives', 'Lean'], ['osd', 'OSD only']], help: 'Full: everything. Lean: objectives only while you hold Tab. OSD only: just the goggle readouts and targets (hold Tab for objectives).' },
    { key: 'hudLadder', label: 'HUD pitch ladder', opts: [[false, 'Off'], [true, 'On']], help: 'Off: a plain goggle horizon line and numbers. On: pitch ladder and speed / altitude tapes.' },
    { key: 'shake', group: 'Comfort', label: 'Screen shake', opts: [[0, '0%'], [0.25, '25%'], [0.5, '50%'], [0.75, '75%'], [1, '100%']], def: 1, help: 'How much the camera shakes on hits, wind and boost.' },
    { key: 'feedFx', label: 'Feed effects', opts: [['full', 'Full'], ['light', 'Light'], ['off', 'Off']], def: 'full', help: 'Grain, lens distortion and static on the analog feed.' },
    { key: 'flashes', label: 'Flashes', opts: [['on', 'On'], ['reduced', 'Reduced']], def: 'on', help: 'Reduced tones down lightning and hit flashes.' },
    { key: 'hudScale', label: 'HUD size', opts: [[0.9, '90%'], [1, '100%'], [1.15, '115%'], [1.3, '130%']], def: 1, help: 'Scales every in-flight readout.' },
    { key: 'volume', group: 'Sound and look', label: 'Volume', min: 0, max: 1, step: 0.05, def: 0.8, show: v => Math.round(v * 100) + '%', help: 'Master volume.' },
    { key: 'quality', label: 'Graphics quality', opts: [['high', 'High'], ['low', 'Low']], help: 'Low turns shadows off and thins distant scenery for frame rate. Applies at once in the menus, or from the next mission.' },
    { key: 'shadows', label: 'Shadows', opts: [[true, 'On'], [false, 'Off']], def: true, help: 'Sun shadows from terrain, buildings and drones. Applies at once in the menus, or from the next mission.' },
    { key: 'look', label: 'Look', opts: THEMES.map(t => [t[0], t[0] + ' ' + t[1]]), help: 'Art style. B is the analog FPV goggle feed.' },
  ];
  function settingValue(s) {
    if (s.key === 'look') return themeId();
    if (s.key === 'volume') return setting('volume', game.audio && typeof game.audio.volume === 'number' ? game.audio.volume : 0.8);
    return setting(s.key, s.def !== undefined ? s.def : s.opts ? s.opts[0][0] : s.def);
  }
  function settingRow(s) {
    const v = settingValue(s);
    let val;
    if (s.opts) {
      val = '<span class="fm-opts">' + s.opts.map(o => `<span class="fm-opt${o[0] === v ? ' fm-on' : ''}" data-opt="${esc(String(o[0]))}">${esc(o[1])}</span>`).join('') + '</span>';
    } else {
      const n = 16, k = Math.round((v - s.min) / (s.max - s.min) * n);
      let seg = '';
      for (let i = 0; i < n; i++) seg += `<i class="${i < k ? 'fm-f' : ''}"></i>`;
      val = `<span class="fm-slider2"><span class="fm-segs">${seg}</span><output>${esc(s.show(v))}</output></span>`;
    }
    const off = s.key === 'look' && lookLocked();
    return `<div class="fm-set fm-nav${off ? ' fm-disabled' : ''}" tabindex="0" data-key="${s.key}"${s === SETTINGS[0] ? ' data-first' : ''} data-help="${esc(off ? 'Change the look from the main menu.' : s.help || '')}"${off ? ' aria-disabled="true"' : ''}><span class="fm-slabel">${esc(s.label)}${off ? ' <small>Change the look from the main menu</small>' : ''}</span>${val}</div>`;
  }
  // main.js ignores ui:theme unless game.state === 'menu' (the look is chosen on the ground)
  const lookLocked = () => !!game.state && game.state !== 'menu';
  function changeSetting(key, dir, absolute) {
    const s = SETTINGS.find(x => x.key === key); if (!s) return;
    if (key === 'look' && lookLocked()) return;
    let v = settingValue(s);
    if (s.opts) {
      let i = s.opts.findIndex(o => o[0] === v); if (i < 0) i = 0;
      if (absolute != null) i = absolute; else i = (i + dir + s.opts.length) % s.opts.length;
      v = s.opts[i][0];
    } else {
      v = absolute != null ? s.min + absolute * (s.max - s.min) : v + dir * s.step;
      v = Math.max(s.min, Math.min(s.max, Math.round(v / s.step) * s.step));
      v = Number(v.toFixed(3));
    }
    if (key === 'look') { window.__themeId = v; emit('ui:theme', { id: v }); refresh(); return; }
    if (game.settings) game.settings[key] = v;   // main also stores it on ui:setting; keep the view in sync now
    emit('ui:setting', { key, value: v });
    if (key === 'volume') emit('ui:volume', { value: v });
    const row = root.querySelector(`.fm-set[data-key="${key}"]`);
    if (row) { const tmp = document.createElement('div'); tmp.innerHTML = settingRow(s); row.replaceWith(tmp.firstChild); focusEl(root.querySelector(`.fm-set[data-key="${key}"]`)); }
  }

  // ------------------------------------------------------------ briefing map
  /** Mission geometry for the map: def.mapRoutes / def.mapPoints when present, else built from world.routes
   *  and world.landmarks the way the missions lay them out. Points are [x, z]. */
  function mapGeometry(id, d) {
    const W = game.world || {}, R = W.routes || {}, L = W.landmarks || {};
    const xz = list => (list || []).map(p => (Array.isArray(p) ? [p[0], p[p.length === 3 ? 2 : 1]] : [p.x, p.z]));
    const hot = '#ff7a45', acc = '#ece8de';   // raiders' routes in orange, your side's in bone
    const routes = [], points = [];
    const add = (name, pts, color) => { if (pts && pts.length > 1) routes.push({ name, label: ROUTE_NAMES[name] || cap(name), pts, color, river: name === 'river' }); };
    const lm = (k, fx, fz) => (L[k] && L[k].pos ? [L[k].pos.x, L[k].pos.z] : fx != null ? [fx, fz] : null);
    if (d.mapRoutes && d.mapRoutes.length && typeof d.mapRoutes[0] === 'object' && !Array.isArray(d.mapRoutes[0])) {
      for (const r of d.mapRoutes) add(r.name || 'route', xz(r.points || r.pts), r.color || (/course/i.test(r.name || '') ? acc : hot));
    } else if (d.mapRoutes) for (const rn of d.mapRoutes) add(rn, xz(R[rn]), rn === 'convoy' ? acc : hot);
    if (d.mapPoints) for (const p of d.mapPoints) points.push({ x: p.x ?? p[0], z: p.z ?? p[1], label: p.label || '', kind: p.kind || 'point' });
    if (d.kind === 'race') { const rn = ['river', 'gorge', 'convoy'][d.index - 1]; if (rn && R[rn]) add(rn, xz(R[rn]), acc); for (const r of routes) r.label = 'Course'; }
    if (!d.mapRoutes && !d.mapPoints) {
      const B = LAYOUT.bridge, V = LAYOUT.sites.village;
      if (id === 'm1') {
        const br = [B.x, B.z], weir = lm('weir', B.x + 10, B.z - 320), foot = lm('footbridge', B.x, B.z + 250);
        const g = [[V.x, V.z], [-470, -10], foot, weir, [(weir[0] + br[0]) / 2, (weir[1] + br[1]) / 2], br];
        g.forEach((p, i) => points.push({ x: p[0], z: p[1], label: String(i + 1), kind: 'gate' }));
      } else if (id === 'm3') add('convoy', xz(R.convoy), acc);
      else if (id === 'm6') {
        const pass = lm('passGate');
        let gorge = xz(R.gorge);
        if (pass && gorge.length) { let bi = 0, bd = 1e18; gorge.forEach((p, i) => { const q = (p[0] - pass[0]) ** 2 + (p[1] - pass[1]) ** 2; if (q < bd) { bd = q; bi = i; } }); gorge = gorge.slice(0, bi + 1); }
        add('gorge', gorge, hot);
        add('river', xz(R.river), hot);
        add('hills', [[-250, 1000], [-700, 640], [-1000, 200], [-1020, -300], [-820, -820]], hot);
        const lk = xz(R.lakeside); add('lakeside', lk.length ? [...lk, [780, 860]] : [[370, -290], [520, 200], [520, 600], [780, 860]], hot);
        if (pass) points.push({ x: pass[0], z: pass[1], label: 'Goal: pass gate', kind: 'goal' });
      } else if (id === 'm8') {
        const gorge = xz(R.gorge).filter(p => Math.hypot(p[0], p[1]) < LAYOUT.playRadius - 120).reverse(), river = xz(R.river);
        const near = (x, z) => river.reduce((b, p, i) => (Math.hypot(p[0] - x, p[1] - z) < Math.hypot(river[b][0] - x, river[b][1] - z) ? i : b), 0);
        let leg = [];
        if (river.length) { const a = near(36, -330), b = near(30, 40); leg = a <= b ? river.slice(a, b + 1) : river.slice(b, a + 1).reverse(); }
        add('carrier', [...gorge, ...leg], hot);
      }
    }
    return { routes, points };
  }
  /** Named water and land features of a non-valley map for the briefing drawing: [text, x, z, align]. */
  function mapLandmarks() {
    const F = (ACTIVE_MAP && ACTIVE_MAP.features) || {}, out = [];
    const mid = l => l && l.length ? l[Math.floor(l.length / 2)] : null;
    if (ACTIVE_MAP && ACTIVE_MAP.water && ACTIVE_MAP.water.sea) {
      const sz = F.shoreZ ? F.shoreZ(150) + 330 : 700; out.push(['Open sea', 150, Math.min(EXT - 60, sz)]);
    }
    if (F.BASIN) out.push(['Harbour basin', (F.BASIN.x0 + F.BASIN.x1) / 2, (F.BASIN.z0 + F.BASIN.z1) / 2]);
    const rv = RIVER && RIVER.length ? RIVER[Math.floor(RIVER.length * 0.55)] : null;
    if (rv && ACTIVE_MAP.water && ACTIVE_MAP.water.river) out.push([ACTIVE_MAP.id === 'coast' ? 'Sallow Creek' : 'River', rv[0] + 30, rv[1], 'left']);
    const gz = mid(GORGE); if (gz) out.push([ACTIVE_MAP.id === 'coast' ? 'The Wyke' : 'Ravine', gz[0] - 40, gz[1], 'right']);
    return out;
  }
  let relief = null;
  const EXT = 1350;  // map half-extent in metres (the play area)
  /** Shaded greyscale relief with contour lines and dark water, drawn once per page load. */
  function reliefCanvas() {
    if (relief) return relief;
    const N = 500, c = document.createElement('canvas'); c.width = c.height = N;
    const x2 = c.getContext('2d'), img = x2.createImageData(N, N), D = img.data, step = (EXT * 2) / N;
    // one height per cell corner, shared by its neighbours
    const H = new Float32Array((N + 1) * (N + 1));
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) H[j * (N + 1) + i] = heightAt(-EXT + (i + 0.5) * step, -EXT + (j + 0.5) * step);
    // how wet each cell is, softened and sharpened again so the shore is a smooth line instead of steps
    let wet = new Float32Array(N * N).map((_, i) => (H[Math.floor(i / N) * (N + 1) + i % N] < WATER_LEVEL + 0.3 ? 1 : 0));
    for (let pass = 0; pass < 2; pass++) wet = wet.map((v, i) => {
      const x = i % N; if (x < 1 || x > N - 2 || i < N || i >= N * (N - 1)) return v;
      return (v * 4 + 2 * (wet[i - 1] + wet[i + 1] + wet[i - N] + wet[i + N]) + wet[i - N - 1] + wet[i - N + 1] + wet[i + N - 1] + wet[i + N + 1]) / 16;
    });
    const band = h => Math.floor(Math.max(0, h) / 40);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const k = j * (N + 1) + i, h = H[k], hx = H[k + 1], hz = H[k + N + 1];
      const land = 42 + Math.min(54, Math.max(0, h) * 0.17) + Math.max(-1, Math.min(1, ((h - hx) + (h - hz)) * 0.09)) * 32 + (band(h) !== band(hx) || band(h) !== band(hz) ? 14 : 0);
      const w = Math.max(0, Math.min(1, (wet[j * N + i] - 0.5) * 2 + 0.5)), L = land + (132 - land) * w;
      const o = (j * N + i) * 4; D[o] = D[o + 1] = D[o + 2] = L; D[o + 3] = 255;
    }
    x2.putImageData(img, 0, 0);
    return (relief = c);
  }
  /** The briefing map: framed on what this mission is about (its pads, sites, routes and marks), north up. */
  function drawMap(cv, id) {
    const d = missionById(id) || {}, box = cv.getBoundingClientRect();
    if (!box.width || !box.height) return;
    // drawing units are 1/16 of the page's rem, so labels keep the size of the menu text; the backing store is at device pixels
    const u = (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16, dpr = Math.min(3, window.devicePixelRatio || 1);
    const W = box.width / u, S = box.height / u;
    cv.width = Math.round(box.width * dpr); cv.height = Math.round(box.height * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr * u, 0, 0, dpr * u, 0, 0);
    const geo = mapGeometry(id, d), defend = d.sites || [], mp = d.pads || [], ink = '#ece8de', hot = '#ff7a45';
    // frame: everything the mission uses, with room for labels; never closer than a kilometre or so
    const pts = [...allPads().filter(p => mp.includes(p.id)).map(p => [p.x, p.z]), ...defend.map(s => LAYOUT.sites[s]).filter(Boolean).map(s => [s.x, s.z]),
      ...geo.points.map(p => [p.x, p.z]), ...geo.routes.flatMap(r => r.pts)].map(p => p.map(v => Math.max(-EXT, Math.min(EXT, v))));
    if (!pts.length) pts.push([0, 0]);
    const xs = pts.map(p => p[0]), zs = pts.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    // the back and main menu buttons lie over the map's top left corner: the mission sits below them
    const nav = cv.parentNode.querySelector('.fm-mapnav'), nb0 = nav && nav.getBoundingClientRect();
    const navR = nb0 ? (nb0.right - box.left) / u + 6 : 0, navB = nb0 ? (nb0.bottom - box.top) / u + 6 : 0;
    const top = Math.max(75, navB + 40), foot = Math.min(75, S * 0.2), room = Math.max(60, S - top - foot);
    const cover = Math.max(W, S) / (EXT * 2), k = Math.max(cover, Math.min(0.62, (W - 130) / Math.max(1, x1 - x0), room / Math.max(1, z1 - z0)));
    // when it cannot all fit, the pads, sites and rings stay in view and the ends of the routes go
    const must = [...allPads().filter(p => mp.includes(p.id)), ...defend.map(q => LAYOUT.sites[q]).filter(Boolean), ...geo.points].map(p => p.z), iz0 = must.length ? Math.min(...must) : z0, iz1 = must.length ? Math.max(...must) : z1;
    const inside = (c, half) => (half >= EXT ? 0 : Math.max(-EXT + half, Math.min(EXT - half, c)));
    const cx = inside((x0 + x1) / 2, W / 2 / k), cz = inside(Math.min((iz0 + (S / 2 - top) / k), Math.max(iz1 - (S / 2 - foot) / k, (z0 + z1) / 2 + (S / 2 - top - room / 2) / k)), S / 2 / k);
    const P = (x, z) => [(x - cx) * k + W / 2, (z - cz) * k + S / 2];
    const fpx = 16, face = (size, weight = 600) => `${weight} ${size}px Barlow, "Segoe UI", sans-serif`;
    ctx.fillStyle = '#1c1c1c'; ctx.fillRect(0, 0, W, S);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    { const [a, b] = P(-EXT, -EXT); ctx.drawImage(reliefCanvas(), a, b, EXT * 2 * k, EXT * 2 * k); }
    const line = list => { ctx.beginPath(); list.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); };
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    // play area
    ctx.strokeStyle = 'rgba(255,255,255,.28)'; ctx.setLineDash([6, 6]); ctx.lineWidth = 1.5;
    { const [a, b] = P(0, 0); ctx.beginPath(); ctx.arc(a, b, LAYOUT.playRadius * k, 0, Math.PI * 2); ctx.stroke(); }
    // gorge walls, dashed either side of the floor
    ctx.strokeStyle = 'rgba(236,232,222,.5)'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 5]);
    for (const side of [-1, 1]) {
      line(GORGE.map((p, i) => {
        const q = GORGE[Math.min(GORGE.length - 1, i + 1)], o = GORGE[Math.max(0, i - 1)];
        let dx = q[0] - o[0], dz = q[1] - o[1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
        return P(p[0] - dz * 40 * side, p[1] + dx * 40 * side);
      }));
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const strokes = [];   // points along the lines, which labels keep off when they can
    const along = q => { for (let i = 1; i < q.length; i++) { const [a, b] = q[i - 1], [c, d] = q[i], n = Math.max(1, Math.ceil(Math.hypot(c - a, d - b) / 10)); for (let j = 0; j <= n; j++) strokes.push([a + (c - a) * j / n, b + (d - b) * j / n]); } };
    // bridge
    const B = LAYOUT.bridge;
    if (B) {
      const q = [P(B.x - B.axis[0] * B.length / 2, B.z - B.axis[1] * B.length / 2), P(B.x + B.axis[0] * B.length / 2, B.z + B.axis[1] * B.length / 2)];
      line(q); along(q);
      ctx.strokeStyle = '#111'; ctx.lineWidth = 8; ctx.stroke(); ctx.strokeStyle = ink; ctx.lineWidth = 3.5; ctx.stroke();
    }
    // mission routes: dashed, with an arrow head at the end (a route along the river sits beside the water)
    const ends = [];
    for (const r of geo.routes) {
      const q = [];
      r.pts.forEach((p, i) => { const a = P(p[0], p[1]), b = q[q.length - 1]; if (!b || i === r.pts.length - 1 || Math.hypot(a[0] - b[0], a[1] - b[1]) > 22) q.push(a); });
      if (r.river) for (let i = 0; i < q.length; i++) {
        const a = q[Math.max(0, i - 1)], b = q[Math.min(q.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
        q[i] = [q[i][0] - dy / l * 9, q[i][1] + dx / l * 9];
      }
      along(q);
      const e = q[q.length - 1], f = q[Math.max(0, q.length - 3)];
      for (const [c, w] of [['rgba(0,0,0,.8)', 6], [r.color, 2.5]]) {
        ctx.strokeStyle = c; ctx.lineWidth = w; ctx.setLineDash([9, 8]); line(q); ctx.stroke(); ctx.setLineDash([]);
        ctx.save(); ctx.translate(e[0], e[1]); ctx.rotate(Math.atan2(e[1] - f[1], e[0] - f[0])); line([[-10, -7], [0, 0], [-10, 7]]); ctx.stroke(); ctx.restore();
      }
      // named once, at the point nearest the middle that is in view
      const seen = q.filter(p => p[0] > 70 && p[0] < W - 70 && p[1] > 40 && p[1] < S - 40), at = seen[Math.floor(seen.length / 2)];
      if (at && !ends.some(x => x[0] === r.label)) ends.push([r.label, at[0], at[1], r.color]);
    }
    // labels avoid everything placed before them, nudging up, down or sideways; an optional one with no room is left out
    ctx.textBaseline = 'middle';
    const placed = [];
    const label = (str, x, y, c, al = 'left', optional) => {
      ctx.font = face(fpx);
      const w = ctx.measureText(str).width, h = fpx + 3, y00 = y;
      let bx = al === 'center' ? x - w / 2 : al === 'right' ? x - w : x;
      let strict = true;
      const fit = (a, b) => (!strict || !strokes.some(([p, q]) => p > a - 3 && p < a + w + 3 && q > b - h / 2 && q < b + h / 2)) && a > 6 && a + w < W - 6 && b > 20 && b < S - 14 && !placed.some(r => a - 4 < r[0] + r[2] && a + w + 4 > r[0] && b - h / 2 - 2 < r[1] + r[3] && b + h / 2 + 2 > r[1]);
      // where it belongs, then on the other side, then a little up or down; a place name stays close to its place
      const seek = () => {
        if (fit(bx, y)) return true;
        if (al === 'left' && fit(2 * x - bx - w - 44, y)) { bx = x - 44 - w; return true; }
        for (let n = 0; n < (optional ? 6 : 14); n++) { const yy = y00 + (n % 2 ? -1 : 1) * h * 0.55 * (Math.floor(n / 2) + 1); for (const a of [bx, x - w / 2, x - 44 - w]) if (fit(a, yy)) { bx = a; y = yy; return true; } }
        return false;
      };
      let ok = seek();
      if (!ok) { strict = false; ok = seek(); }
      if (!ok && optional) return;
      bx = Math.max(6, Math.min(W - w - 6, bx));
      placed.push([bx, y - h / 2, w, h]);
      ctx.textAlign = 'left'; ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(14,14,14,.92)'; ctx.strokeText(str, bx, y); ctx.fillStyle = c; ctx.fillText(str, bx, y);
    };
    const inView = (x, y) => x > -20 && x < W + 20 && y > -20 && y < S + 20;
    placed.push([W - 44, 8, 36, 54], [0, 0, navR, navB]);
    // every symbol is reserved before any label is placed
    const sites = Object.keys(LAYOUT.sites).map(sid => ({ s: LAYOUT.sites[sid], def: defend.includes(sid) })).filter(x => x.def || !x.s.extra)
      .map(x => ({ ...x, at: P(x.s.x, x.s.z), r: Math.max(26, x.s.radius * k * 0.72) }));
    for (const { def, at: [x, y], r } of sites) if (def) {
      const l = Math.min(16, r * 0.7); placed.push([x - 9, y - 9, 18, 18]);
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) placed.push([x + (a < 0 ? -r : r - l), y + (b < 0 ? -r : r - l), l, l]);
    }
    const pads = allPads().filter(p => mp.includes(p.id)).map(p => ({ p, at: P(p.x, p.z), launch: mp[0] === p.id }));
    for (const x of pads) placed.push([x.at[0] - 12, x.at[1] - 12, 24, 24]);
    // the scale: a round distance that fits, in the bottom corner with nothing in it
    const marksAt = [...sites.filter(x => x.def), ...pads].map(x => x.at).concat(geo.points.map(p => P(p.x, p.z)));
    const spots = [500, 250, 100].filter(d => d * k + 90 < W * 0.8).flatMap(d => { const w = d * k + 84; return [[d, 8, w], [d, W - w - 8, w]]; });
    const [dist, sx, sw] = spots.find(([, x0, w]) => !marksAt.some(([a, b]) => a > x0 - 14 && a < x0 + w + 14 && b > S - 56)) || spots[0] || [100, 8, 100 * k + 84], km = dist * k;
    placed.push([sx, S - 42, sw, 34]);
    // rings in order, joined up; other marks as diamonds
    const gates = geo.points.filter(p => p.kind === 'gate');
    if (gates.length > 1 && !geo.routes.length) { ctx.setLineDash([3, 6]); ctx.strokeStyle = ink; ctx.lineWidth = 1.5; line(gates.map(p => P(p.x, p.z))); ctx.stroke(); ctx.setLineDash([]); }
    const names = [];
    for (const pt of geo.points) {
      const [x, y] = P(pt.x, pt.z);
      if (pt.kind === 'gate') {
        ctx.beginPath(); ctx.arc(x, y, 12, 0, Math.PI * 2); ctx.fillStyle = '#161616'; ctx.fill(); ctx.strokeStyle = ink; ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = ink; ctx.textAlign = 'center'; ctx.font = face(15); ctx.fillText(pt.label, x, y + 1); placed.push([x - 13, y - 13, 26, 26]);
      } else {
        const c = pt.kind === 'goal' ? hot : ink;
        line([[x, y - 8], [x + 8, y], [x, y + 8], [x - 8, y]]); ctx.closePath(); ctx.fillStyle = c; ctx.fill(); ctx.strokeStyle = '#111'; ctx.lineWidth = 2; ctx.stroke();
        placed.push([x - 9, y - 9, 18, 18]);
        if (pt.label && !names.some(n => n[0] === pt.label)) names.push([pt.label, x + 15, y, c]);
      }
    }
    // what you defend sits in the reticle
    for (const { at: [x, y], r, def } of sites) if (def) {
      const l = Math.min(16, r * 0.7); ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
      for (const [c, w] of [['rgba(0,0,0,.6)', 7], [hot, 4]]) { ctx.strokeStyle = c; ctx.lineWidth = w; for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { line([[x + a * r, y + b * (r - l)], [x + a * r, y + b * r], [x + a * (r - l), y + b * r]]); ctx.stroke(); } }
      if (!gates.some(g => { const [a, b] = P(g.x, g.z); return Math.hypot(a - x, b - y) < 14; })) { ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fillStyle = hot; ctx.fill(); }
    }
    // pads: the launch pad solid, the others outlined
    for (const { p, at: [x, y], launch } of pads) {
      const r = launch ? 10 : 8;
      ctx.beginPath(); ctx.rect(x - r, y - r, r * 2, r * 2); ctx.fillStyle = launch ? ink : '#161616'; ctx.fill(); ctx.strokeStyle = launch ? '#111' : ink; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = launch ? '#111' : ink; ctx.textAlign = 'center'; ctx.font = face(launch ? 15 : 12); ctx.fillText('H', x, y + 1);
    }
    // on a phone's small map the launch pad is named first and shortest, and other marks only where there is room
    const tight = S < 320, start = () => { for (const { p, at: [x, y], launch } of pads) if (launch) label(tight ? 'Launch' : 'Launch: ' + padName(p), x + 20, y, ink, 'left', tight); };
    if (tight) start();
    for (const { s, at: [x, y], r, def } of sites) if (def) label(s.name, x, y - r - 13, hot, 'center');
    if (!tight) start();
    for (const n of names) label(...n, 'left', tight);
    for (const { p, at: [x, y], launch } of pads) if (!launch && x > 0 && x < W && y > 0 && y < S) label(padName(p), x + 18, y, ink);
    for (const n of ends) label(n[0], n[1] + 14, n[2], n[3], 'left', tight);
    const dim = '#c9c5bb';
    for (const { s, at: [x, y], def } of sites) if (!def && inView(x, y)) label(s.name, x, y, dim, 'center', true);
    const marks = activeMap() === 'valley' ? [['Kestrel Gap', 700, -720], ['Lake Marrow', LAKE.x, LAKE.z]] : mapLandmarks();
    for (const [t, x, z] of marks) { const [a, b] = P(x, z); if (inView(a, b)) label(t, a, b, dim, 'center', true); }
    // north and scale, on plates like the buttons'
    ctx.fillStyle = 'rgba(23,23,23,.85)'; ctx.fillRect(W - 44, 8, 36, 54); ctx.fillRect(sx, S - 42, sw, 34);
    ctx.strokeStyle = ink; ctx.fillStyle = ink; ctx.lineWidth = 2; ctx.font = face(15); ctx.textAlign = 'center'; ctx.fillText('N', W - 26, 22);
    line([[W - 26, 54], [W - 26, 36]]); ctx.stroke(); line([[W - 32, 42], [W - 26, 35], [W - 20, 42]]); ctx.stroke();
    line([[sx + 10, S - 28], [sx + 10, S - 22], [sx + 10 + km, S - 22], [sx + 10 + km, S - 28]]); ctx.stroke(); ctx.textAlign = 'left'; ctx.fillText(dist + ' m', sx + 18 + km, S - 24);
  }
  /** Pad names as words: "PAD A" is Pad A, "KESTREL POST" is Kestrel Post. */
  const padName = p => String(p.name || p.id).toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase());

  // ------------------------------------------------------------ show / hide / focus
  const lastFocus = {};   // view -> focus selector, so Back returns to the item you came from
  function show(name, data) {
    if (bootUi && name === 'title') {     // after a map reload: the page that asked for it
      const b = bootUi; bootUi = null;
      if (b.view === 'briefing' && missionById(b.arg)) { name = 'briefing'; data = { id: b.arg }; }
      else if (b.view === 'missions') { name = 'missions'; data = { map: activeMap(), tab: b.arg || undefined }; }
    }
    if (!views[name]) return;
    if (name === 'title' || name === 'maps') {   // back in the menus: a page refresh should not restart the run the URL launched
      try { const q = new URLSearchParams(location.search); if (q.has('mission')) { q.delete('mission'); const qs = q.toString(); history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash); } } catch (e) { /* ignore */ }
    }
    applyTheme();
    if (api.current && api.current !== name && document.activeElement && root.contains(document.activeElement)) lastFocus[api.current] = focusKey(document.activeElement);
    const same = api.current === name;
    const prevFocus = same && document.activeElement && root.contains(document.activeElement) ? focusKey(document.activeElement) : null;
    const scrolls = same ? [...root.querySelectorAll('.fm-scroll')].map(s => s.scrollTop) : null;
    if (same && (data === undefined || (name === 'briefing' && !(data && data.id)) || name === 'settings' || name === 'title' || name === 'missions')) data = api.data;
    api.current = name; api.data = data;
    root.innerHTML = views[name](data);
    root.dataset.view = name;
    root.classList.add('fm-open');
    document.documentElement.classList.add('fm-on');   // ui.css: the readouts step aside and the analog feed goes grey
    root.classList.toggle('fm-enter', !same);          // the entrance plays when the page changes, not when it redraws itself
    if (scrolls && name !== 'briefing' && name !== 'missions') root.querySelectorAll('.fm-scroll').forEach((s, i) => { s.scrollTop = scrolls[i] || 0; });
    redrawMap(); requestAnimationFrame(redrawMap);     // again once the stylesheet has sized it
    const key = prevFocus || (name !== 'briefing' && name !== 'debrief' ? lastFocus[name] : null);
    const restore = key && root.querySelector(key);
    focusEl(restore || root.querySelector('.fm-tile.fm-cur') || root.querySelector('[data-first]') || root.querySelector('[data-primary]') || root.querySelector('.fm-nav'));
    const on = root.querySelector('.fm-tab[data-on]'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'center' });
    scrollCue();
    hangarViewSync();                                  // the hangar's 3D view lives only while its page is open
    thumbSync();
    if (!same || name !== 'padsetup') padCancel();
    if (name === 'padsetup' && !padLoop && hasPadSetup()) { padLoop = true; requestAnimationFrame(padTick); }
    startPadPoll(!same); // a new view ignores whatever was held when it opened; a re-render keeps repeats going
  }
  function redrawMap() { const cv = root.querySelector('canvas[data-map]'); if (cv) drawMap(cv, cv.dataset.map); }
  if (document.fonts && document.fonts.load) document.fonts.load('600 16px Barlow').then(redrawMap, () => {});   // the map's labels are drawn, so they wait for the font
  /** A scrolling area with more below fades out at its foot. */
  function scrollCue() {
    for (const s of root.querySelectorAll('.fm-scroll')) s.addEventListener('scroll', () => cue(s), { passive: true });
    requestAnimationFrame(cueAll); cueAll();
  }
  const cue = s => s.classList.toggle('fm-more', s.scrollHeight - s.clientHeight - s.scrollTop > 6);
  /** Check every fade again: the window or a page's words changed. */
  const cueAll = () => root.querySelectorAll('.fm-scroll').forEach(cue);
  /** Another drone on show: its page starts from the top. */
  function bayTop() {
    for (const s of root.querySelectorAll('.fm-bay, .fm-bay .fm-scroll')) s.scrollTop = 0;
    cueAll();
  }
  window.addEventListener('resize', () => { redrawMap(); cueAll(); });
  function refresh() { if (api.current) show(api.current, api.data); }
  function hide() { api.current = null; api.data = null; root.classList.remove('fm-open'); document.documentElement.classList.remove('fm-on'); root.innerHTML = ''; hangarViewSync(); }
  function focusKey(el) {
    if (el.dataset.key) return `.fm-set[data-key="${el.dataset.key}"]`;
    const own = el.classList.contains('fm-tile') ? '.fm-tile' : '';
    if (el.dataset.id && el.dataset.act) return `${own}[data-act="${el.dataset.act}"][data-id="${el.dataset.id}"]`;
    if (el.dataset.action && el.dataset.act) return `[data-act="${el.dataset.act}"][data-action="${el.dataset.action}"]`;
    if (el.dataset.act) return `[data-act="${el.dataset.act}"]`;
    return null;
  }
  function focusEl(el, still) {
    if (!el) return;
    el.focus({ preventScroll: true });
    if (!still) el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    const help = root.querySelector('[data-help]:not(.fm-set)');
    if (help && el.dataset.help) help.textContent = el.dataset.help;
  }
  function navItems() { return [...root.querySelectorAll('.fm-nav:not([disabled])')].filter(e => e.offsetParent !== null); }
  function move(dx, dy) {
    const items = navItems(); if (!items.length) return;
    const cur = document.activeElement;
    if (!items.includes(cur)) { focusEl(root.querySelector('[data-primary]') || items[0]); return; }
    const r = cur.getBoundingClientRect(), x0 = r.left + r.width / 2, y0 = r.top + r.height / 2;
    let best = null, bs = Infinity;
    for (const it of items) {
      if (it === cur) continue;
      const q = it.getBoundingClientRect(), box = it.closest('.fm-scroll');
      if (box && !box.contains(cur) && q.top >= box.getBoundingClientRect().bottom) continue; // scrolled out of sight below
      // how far on it is along the arrow, and how far off to the side (nothing when the two overlap on that axis)
      const along = dx ? (q.left + q.width / 2 - x0) * dx : (q.top + q.height / 2 - y0) * dy;
      if (along <= 4 || (dy && (dy > 0 ? q.top < r.bottom - 6 : q.bottom > r.top + 6))) continue;
      const gap = dx ? Math.max(0, q.top - r.bottom, r.top - q.bottom) : Math.max(0, q.left - r.right, r.left - q.right);
      const off = dx ? Math.abs(q.top + q.height / 2 - y0) : Math.abs(q.left + q.width / 2 - x0);
      // left and right stay on the row; only a row with nothing further along looks elsewhere
      const sc = along + gap * 2.5 + off * 0.35 + (dx && gap ? 1e5 : 0);
      if (sc < bs) { bs = sc; best = it; }
    }
    // past the end of a row of tiles comes the next tile, not a tab or a button
    if (dx && cur.classList.contains('fm-tile') && !(bs < 1e5)) {
      const tiles = items.filter(e => e.classList.contains('fm-tile')); best = tiles[tiles.indexOf(cur) + dx] || null;
    }
    // the tabs are one row: up from anywhere lands on the open one
    if (best && dy < 0 && best.classList.contains('fm-tab')) best = root.querySelector('.fm-tab[data-on]') || best;
    // and down from the tabs lands on the selected tile
    if (best && dy > 0 && cur.classList.contains('fm-tab') && best.classList.contains('fm-tile')) best = root.querySelector('.fm-tile.fm-cur') || best;
    if (!best && dy) { // wrap vertically through the list
      const i = items.indexOf(cur); best = items[(i + (dy > 0 ? 1 : -1) + items.length) % items.length];
    }
    if (best) focusEl(best);
  }
  /** Scroll the text on pages that are read rather than picked from. False when it cannot go further that way. */
  function scrollText(dy, smooth) {
    if (!['briefing', 'debrief', 'gameover', 'pause'].includes(api.current)) return false;
    for (const s of root.querySelectorAll('.fm-scroll')) {
      const room = dy > 0 ? s.scrollHeight - s.clientHeight - s.scrollTop : s.scrollTop;
      if (s.scrollHeight - s.clientHeight > 6 && room > 1) { s.scrollBy({ top: dy, behavior: smooth ? 'smooth' : 'auto' }); return true; }
    }
    return false;
  }
  /** The next or previous tab (Q / E, LB / RB). */
  function stepTab(d) {
    const tabs = [...root.querySelectorAll('.fm-tab')]; if (!tabs.length) return;
    const i = tabs.findIndex(t => t.hasAttribute('data-on')); tabs[(i + d + tabs.length) % tabs.length].click();
  }
  function back() {
    if (api.current === 'pause') { emit('ui:resume'); return; }
    if (padDetectKey) { padCancel(); show('padsetup'); padMsg('Cancelled.'); return; }
    if (api.current === 'briefing' && briefPane !== 'main') { briefPane = 'main'; show('briefing'); return; }
    const b = root.querySelector('[data-back]'); if (b) b.click(); else if (api.current !== 'title') act('title');
  }
  function activate(el) {
    if (!el) el = root.querySelector('[data-primary]');
    if (!el) return;
    if (el.dataset.key) { changeSetting(el.dataset.key, 1); return; }
    el.click();
  }
  function shake(el) { el.classList.remove('fm-shake'); void el.offsetWidth; el.classList.add('fm-shake'); }

  // ------------------------------------------------------------ actions
  function act(a, el) {
    switch (a) {
      case 'play': show('maps'); break;
      case 'map': {
        const first = el.hasAttribute('data-first') && api.data && api.data.first;
        mapSel = el.dataset.id; packSel = null; show('missions', { map: el.dataset.id });
        if (first) { const t = root.querySelector(`.fm-tile[data-id="${first}"]`); if (t) { pickTile(first); focusEl(t); } }
        break;
      }
      case 'firstrun': show('maps', { first: el.dataset.id || 'm1' }); break;
      case 'lwstart': { const mm = el.dataset.map || activeMap(); if (mm !== activeMap()) goMap(mm, 'endless'); else emit('ui:start'); break; }
      case 'endless': emit('ui:start'); break;
      case 'longwatch': show('missions', { map: activeMap(), tab: 'lw' }); break;
      case 'challenges': show('missions', { map: 'valley', tab: 'chal' }); break;
      case 'abortc': { const mm = game.mission && game.mission.def && game.mission.def.map; mapSel = mm || activeMap(); packSel = el.dataset.tab || 'chal'; emit('ui:menu', { menu: 'missions' }); break; }
      case 'races': show('missions', { map: activeMap(), tab: 'race' }); break;
      case 'pack': { const v = el.dataset.id; packSel = /^\d+$/.test(v) ? +v : v; api.data = { map: mapSel, tab: packSel }; show('missions'); focusEl(root.querySelector('.fm-tab[data-on]')); break; }
      case 'settings': show('settings'); break;
      case 'controls': bindWait = null; bindMsg = ''; show('controls'); break;
      case 'rebind': bindWait = el.dataset.action; bindMsg = 'Press the new key for ' + (ACTION_NAMES[bindWait] || bindWait) + '. Esc cancels.'; show('controls'); break;
      case 'keyreset': bindWait = null; saveKeys({}); bindMsg = 'All keys are back to the defaults.'; show('controls'); break;
      case 'padsetup': show('padsetup'); break;
      case 'mute': if (game.audio && game.audio.toggleMute) { game.audio.toggleMute(); el.lastElementChild.textContent = muteText(); } break;
      case 'padassign': padAssign(el.dataset.ax); break;
      case 'padinv': { const map = Object.assign({}, (game.settings && game.settings.padMap) || {}), k = el.dataset.ax; if (map[k]) { map[k] = { axis: map[k].axis, invert: !map[k].invert }; savePadMap(map); show('padsetup'); } break; }
      case 'padreset': padCancel(); savePadMap(null); show('padsetup'); padMsg('Back to the standard gamepad mapping.'); break;
      case 'assist': if (game.campaign) { game.campaign.assist = !game.campaign.assist; el.firstElementChild.textContent = assistLabel(); el.toggleAttribute('data-on', !!game.campaign.assist); } break;
      case 'bpane': briefPane = briefPane === el.dataset.id ? 'main' : el.dataset.id; show('briefing'); break;
      case 'allstats': allStats = !allStats; root.querySelector('[data-framebars]').innerHTML = frameBars(game.hangar.list().find(x => x.id === frameSel)); focusEl(root.querySelector('[data-act="allstats"]')); scrollCue(); break;
      case 'title': if (game.state === 'paused' || game.state === 'gameover' || game.state === 'debrief') emit('ui:menu', { menu: 'title' }); else show('title'); break;
      case 'missions': show('missions'); break;
      case 'goback': back(); break;
      case 'site': if (siteUrl()) location.href = siteUrl(); break;
      case 'brief': { const id = el.dataset.id, mm = missionMapOf(id); if (mm && mm !== activeMap()) goMap(mm, null, 'briefing:' + id); else show('briefing', { id }); break; }
      case 'launch': emit('ui:launch', { id: el.dataset.id }); break;
      case 'hangar': {
        if (!game.hangar) break;
        show('hangar', el.dataset.from === 'briefing' ? { from: 'briefing', id: el.dataset.id } : { from: 'title' });
        focusEl(root.querySelector('.fm-frame.fm-cur'));
        break;
      }
      case 'frame': if (game.hangar && game.hangar.select(el.dataset.id)) { show('hangar', api.data); focusEl(root.querySelector(el.hasAttribute('data-fly') ? '[data-primary]' : '.fm-frame.fm-cur')); } break;
      case 'enemies': show('enemies'); focusEl(root.querySelector('.fm-frame.fm-cur')); break;
      case 'foe': showFoe(el.dataset.id); break;
      case 'framelocked': showFrame(el.dataset.id); shake(el); break;
      case 'hangarback': { const d = api.data || {}; if (d.from === 'briefing') show('briefing', { id: d.id }); else show('title'); break; }
      case 'resume': emit('ui:resume'); break;
      case 'retry': emit('ui:retry'); break;
      case 'restart': emit('ui:restart'); break;
      case 'next': emit('ui:next'); break;
      case 'abort': emit('ui:menu', { menu: 'missions' }); break;
      case 'back': show(game.state === 'paused' ? 'pause' : 'title'); break;
      default: break;
    }
  }
  root.addEventListener('click', e => {
    const opt = e.target.closest('.fm-opt');
    const row = e.target.closest('.fm-set[data-key]');
    if (row) {
      const s = SETTINGS.find(x => x.key === row.dataset.key);
      if (opt && s && s.opts) { const i = s.opts.findIndex(o => String(o[0]) === opt.dataset.opt); changeSetting(s.key, 0, i < 0 ? 0 : i); }
      else if (s && !s.opts) {
        const segs = row.querySelector('.fm-segs'), r = segs.getBoundingClientRect();
        if (e.clientX >= r.left - 4 && e.clientX <= r.right + 4) changeSetting(s.key, 0, Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
        else changeSetting(s.key, 1);
      } else changeSetting(row.dataset.key, 1);
      return;
    }
    const b = e.target.closest('[data-act]'); if (!b) return;
    act(b.dataset.act, b);
  });
  // a focused tile is the selected one (keyboard, gamepad, touch)
  root.addEventListener('focusin', e => {
    const t = e.target.closest && e.target.closest('.fm-tile'); if (!t) return;
    if (t.classList.contains('fm-frame')) { if (api.current === 'enemies') showFoe(t.dataset.id); else showFrame(t.dataset.id); } else if (api.current === 'missions') pickTile(t.dataset.id);
  });
  // the mouse selects what it is over. A picture tile waits a moment, so crossing the others on the way to the
  // foot's button does not change the selection
  let hoverT = 0, mouseAt = '';
  const mouseMoved = e => { const at = e.clientX + ',' + e.clientY, moved = at !== mouseAt; mouseAt = at; return moved; };
  window.addEventListener('mousemove', mouseMoved, { passive: true });
  root.addEventListener('mouseover', e => {
    // a page that opens or scrolls under a resting mouse is not the mouse choosing something
    if (!mouseMoved(e) || touchOn()) return;
    clearTimeout(hoverT);
    const n = e.target.closest('.fm-nav');
    if (!n || n === document.activeElement) return;
    if (n.classList.contains('fm-tile')) hoverT = setTimeout(() => { if (n.isConnected && n.matches(':hover')) focusEl(n, true); }, 130);
    else focusEl(n, true);
  });

  // keyboard: capture phase so game input never sees menu keys (Enter must not arm the drone on launch)
  window.addEventListener('keydown', e => {
    if (!api.current) return;
    if (bindWait && api.current === 'controls') { // the next key rebinds the waiting action
      e.preventDefault(); e.stopPropagation();
      if (e.repeat) return;
      api.keyHeldAt = performance.now();   // main ignores its pause key for a moment (Esc and P land here first)
      if (e.code === 'Escape') { bindWait = null; bindMsg = 'Cancelled.'; } else bindKey(e.code);
      show('controls');
      return;
    }
    const k = e.key, f = document.activeElement;
    const inRoot = f && root.contains(f);
    let handled = true;
    if (k === 'PageUp' || k === 'PageDown') scrollText(k === 'PageUp' ? -260 : 260, true);
    else if (k === 'ArrowUp') { if (!scrollText(-70)) move(0, -1); }
    else if (k === 'ArrowDown') { if (!scrollText(70)) move(0, 1); }
    else if ((e.code === 'KeyQ' || e.code === 'KeyE') && root.querySelector('.fm-tab')) { if (!e.repeat) stepTab(e.code === 'KeyQ' ? -1 : 1); }
    else if (k === 'ArrowLeft' || k === 'ArrowRight') {
      const d = k === 'ArrowLeft' ? -1 : 1;
      if (inRoot && f.dataset.key) changeSetting(f.dataset.key, d); else move(d, 0);
    } else if (k === 'Enter' || k === ' ' || e.code === 'Space') { if (!e.repeat) activate(inRoot ? f : null); }
    else if (k === 'Escape' || k === 'Backspace') {
      if (api.current === 'pause' && k === 'Escape') handled = false; // main resumes on its pause key
      else if (!e.repeat) { api.keyHeldAt = performance.now(); back(); }   // going back to the pause menu must not also resume the game
    } else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  window.addEventListener('keyup', e => {
    if (api.current && (e.code === 'Space' || e.key === 'Enter' || e.key.startsWith('Arrow'))) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  // gamepad: polled only while a menu is open. A acts on release so the press never reaches the game.
  let polling = false, prev = [], holdDir = 0, holdT = 0, lastT = 0;
  let aArmed = false;
  function resetPad() { prev = null; holdDir = 0; holdT = 0; aArmed = false; }
  function startPadPoll(fresh) {
    if (fresh) resetPad();
    if (polling || typeof navigator === 'undefined' || !navigator.getGamepads) return;
    polling = true; prev = null; lastT = performance.now();
    requestAnimationFrame(poll);
  }
  function poll(now) {
    if (!api.current) { polling = false; return; }
    requestAnimationFrame(poll);
    const dt = Math.min(0.1, (now - lastT) / 1000); lastT = now;
    let gp = null;
    try { for (const p of navigator.getGamepads() || []) if (p && p.connected) { gp = p; break; } } catch (e) { gp = null; }
    if (!gp) return;
    const b = i => !!(gp.buttons[i] && (gp.buttons[i].pressed || gp.buttons[i].value > 0.5));
    const now2 = [b(0), b(1), b(12), b(13), b(14), b(15), b(4), b(5)];
    if (!prev) { // menu just opened: a direction or A still held from before is ignored until released
      prev = now2;
      const ax0 = gp.axes[0] || 0, ay0 = gp.axes[1] || 0;
      holdDir = now2[2] ? 1 : now2[3] ? 2 : now2[4] ? 3 : now2[5] ? 4 : ay0 < -0.6 ? 1 : ay0 > 0.6 ? 2 : ax0 < -0.6 ? 3 : ax0 > 0.6 ? 4 : 0;
      holdT = holdDir ? 1e9 : 0;
      return;
    }
    if (padDetectKey) { if (now2[1] && !prev[1]) { padCancel(); show('padsetup'); padMsg('Cancelled.'); } prev = now2; return; }
    const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
    let dir = now2[2] ? 1 : now2[3] ? 2 : now2[4] ? 3 : now2[5] ? 4 : 0;
    if (!dir) dir = ay < -0.6 ? 1 : ay > 0.6 ? 2 : ax < -0.6 ? 3 : ax > 0.6 ? 4 : 0;
    const ry = gp.axes[3] || 0;
    if (Math.abs(ry) > 0.25) scrollText(ry * 900 * dt);
    if (dir && dir !== holdDir) { holdDir = dir; holdT = 0.42; step(dir); }
    else if (dir) { holdT -= dt; if (holdT <= 0) { holdT = 0.12; step(dir); } }
    else holdDir = 0;
    if (now2[0] && !prev[0]) aArmed = true;
    if (prev[0] && !now2[0] && aArmed) aArmed = false, activate(root.contains(document.activeElement) ? document.activeElement : null);
    if (now2[1] && !prev[1]) back();
    if (now2[6] && !prev[6]) stepTab(-1); else if (now2[7] && !prev[7]) stepTab(1);
    prev = now2;
  }
  function step(dir) {
    const f = document.activeElement, set = f && root.contains(f) && f.dataset.key;
    if ((dir === 1 || dir === 2) && scrollText(dir === 1 ? -70 : 70)) return;
    if (dir === 1) move(0, -1); else if (dir === 2) move(0, 1);
    else if (set) changeSetting(f.dataset.key, dir === 3 ? -1 : 1);
    else move(dir === 3 ? -1 : 1, 0);
  }

  return api;
}
