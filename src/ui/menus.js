// DOM menus: title, missions, briefing, pause, debrief, gameover, settings.
// Styling lives in ui.css; colours come from game.theme.hud via CSS variables. In the OSD look (theme B)
// the menus read as a ground-station / goggle menu over the feed: mono caps, hard edges, one cursor row.
// Navigation: mouse, keyboard (arrows move, Enter / Space select, Esc back, Left / Right change a setting)
// and gamepad (D-pad / left stick move, A select on release, B back), polled only while a menu is open.
import { LAYOUT } from '../world/layout.js';
import { heightAt, RIVER, LAKE, GORGE, lakeField, WATER_LEVEL } from '../world/terrain.js';
import { MISSIONS, missionById } from '../missions/missions.js';
import { markSvg } from './brand.js';
import { listMaps, ACTIVE_MAP } from '../world/maps/index.js';
import { applyKeys, keysOf, defaultKeysOf, keyLabel, REBINDABLE, RESERVED_KEYS } from '../core/input.js';

const THEMES = [['A', 'Sunrise'], ['B', 'Analog feed'], ['C', 'Toon'], ['D', 'Neon']];
const FALLBACK = {
  col: '#ffffff', enemy: '#ff5a4a', accent: '#ffd24a', warn: '#ffb020',
  font: '"Segoe UI", system-ui, sans-serif', weight: 600, lw: 1.5, glow: 0, outline: null, osd: false,
  panel: 'rgba(20,30,40,.35)',
};
const BEST_KEY = 'fpv-interceptor-best';
/** The game's display name, in one place so it can be swapped. The last word is drawn in the accent colour. */
export const GAME_TITLE = 'Tinhawk';
const TYPE_NAMES = { scout: 'Scout', kamikaze: 'Kamikaze', bomber: 'Bomber', splitter: 'Splitter', swarmlet: 'Swarmlet', carrier: 'Carrier', carrierPod: 'Pod', jammer: 'Jammer', hunter: 'Hunter', courier: 'Courier', heavy: 'Heavy', decoy: 'Decoy', tether: 'Tether', runner: 'Runner' };
const SKILL_NAMES = {
  lowpass: 'Low pass', threadgap: 'Threaded a gap', underbridge: 'Under the bridge', gorgerun: 'Gorge run', diveram: 'Dive ram',
  headon: 'Head-on ram', boostram: 'Boost ram', highg: 'High-g ram', butter: 'Butter landing', chain: 'Kill chain',
};
const CONDITIONS = {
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
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.href = new URL('./ui.css', import.meta.url).href; link.setAttribute('data-fpv-ui', '1');
    document.head.appendChild(link);
  }
  const root = document.createElement('div');
  root.className = 'fm-root';
  document.body.appendChild(root);

  const api = { show, hide, current: null, root, data: null };
  const emit = (n, p) => { if (game.events) game.events.emit(n, p || {}); };
  let osd = false;

  function hud() { return (game.theme && game.theme.hud) || FALLBACK; }
  function applyTheme() {
    const t = hud();
    const g = k => (t[k] !== undefined ? t[k] : FALLBACK[k]);
    const s = root.style;
    s.setProperty('--col', g('col')); s.setProperty('--enemy', g('enemy')); s.setProperty('--accent', g('accent')); s.setProperty('--warn', g('warn'));
    s.setProperty('--font', g('font')); s.setProperty('--weight', g('weight'));
    s.setProperty('--lw', Math.max(1.5, g('lw') * 1.2) + 'px');
    s.setProperty('--panel', g('panel') === FALLBACK.panel ? 'rgba(12,18,26,.62)' : g('panel'));
    s.setProperty('--glow', g('glow') ? `0 0 ${g('glow')}px ${g('col')}` : '0 0 0 transparent');
    s.setProperty('--ink', g('outline') || 'transparent');
    osd = !!g('osd');
    root.classList.toggle('fm-ink', !!g('outline'));
    root.classList.toggle('fm-osd', osd);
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
    if (!rows.length) return '<p class="fm-sub fm-empty">No watches flown yet. Your five best appear here.</p>';
    let h = '<table class="fm-bests"><thead><tr><th>#</th><th>Wave</th><th>Score</th><th>Time</th><th>Kills</th><th>Date</th></tr></thead><tbody>';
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
  function medal(m, big) {
    if (!m) return `<span class="fm-medal fm-none${big ? ' fm-bigmedal' : ''}" title="No medal"></span>`;
    return `<span class="fm-medal fm-${m}${big ? ' fm-bigmedal' : ''}" title="${esc(m)}">${esc(m[0].toUpperCase())}</span>`;
  }
  const btn = (label, act, extra = '') => `<button class="fm-btn fm-nav" data-act="${act}" ${extra}>${label}</button>`;

  function header(left, right) {
    return `<div class="fm-bar"><span>${left}</span><span>${right || ''}</span></div>`;
  }
  const touchOn = () => !!(game.touchUi && game.touchUi.enabled);
  const touchGround = lead => (rateMode() ? `${lead}: tap ARM, then raise the left stick (throttle).` : `${lead}: tap CLIMB to arm, then hold it to lift off.`);
  function hints(back) {
    if (game.touchUi && game.touchUi.enabled) return '<div class="fm-hints"><span><b>TAP</b> to select</span></div>';
    return `<div class="fm-hints"><span><b>&uarr;&darr;&larr;&rarr;</b> move</span><span><b>ENTER</b> / <b>A</b> select</span>${back ? `<span><b>ESC</b> / <b>B</b> ${back}</span>` : ''}</div>`;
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
  // The hangar's selector IS the comparison: one row per airframe (thumbnail, name, role) with every stat in
  // aligned columns (the unit in the header), a mini bar under each value, the best in each column marked,
  // the selected airframe lit. Rows are the buttons that select (locked ones explain the rule).
  const STAT_COLS = [['speed', 'Speed', 'km/h'], ['boost', 'Boost', 'km/h'], ['agility', 'Turn', 'g'], ['radius', 'Radius', 'm'], ['hull', 'Hull', ''],
    ['ram', 'Ram', '% hull'], ['armour', 'Armour', 'km/h'], ['battery', 'Flight', 'min'], ['pit', 'Pit', 's']];
  function frameRows(list) {
    const cmp = game.hangar.compare ? game.hangar.compare() : [];
    const col = {}; for (const r of cmp) col[r.key] = r;
    const head = `<div class="fm-fhdr" aria-hidden="true"><span>Airframe</span>${STAT_COLS.map(([k, l, u]) => `<span title="${esc((col[k] && col[k].label) || l)}">${esc(l)}<small>${esc(u) || '&nbsp;'}</small></span>`).join('')}</div>`;
    const rows = list.map(a => {
      const lock = !a.unlocked, sel = a.selected, th = hangarThumbs[a.id];
      const cells = STAT_COLS.map(([k]) => {
        const r = col[k]; if (!r) return '<span></span>';
        const c = r.cells.find(x => x.id === a.id) || {}, max = Math.max(...r.cells.map(x => x.rel));
        const w = Math.max(6, Math.min(100, (c.rel || 0) / max * 100));
        return `<span class="fm-fc${c.best ? ' fm-cbestv' : ''}"><em>${c.best ? '<span class="fm-star" title="Best">&#9670;</span>' : ''}${esc(c.short ?? c.text ?? '')}</em><i><b style="width:${w.toFixed(0)}%"></b></i></span>`;
      }).join('');
      return `<button class="fm-frame fm-frow fm-nav${lock ? ' fm-flocked' : ''}${sel ? ' fm-sel' : ''}" data-act="${lock ? 'framelocked' : 'frame'}" data-id="${esc(a.id)}" ${lock ? 'aria-disabled="true"' : ''} aria-pressed="${sel}">
        <span class="fm-fid"><span class="fm-fthumb">${th ? `<img alt="" src="${th}">` : ''}</span><span class="fm-fname"><b>${esc(a.name)}</b><small>${esc(a.role)}</small></span><span class="fm-ftag">${lock ? 'LOCKED' : sel ? 'FLYING' : ''}</span></span>${cells}</button>`;
    }).join('');
    return `<div class="fm-ftable">${head}${rows}</div><p class="fm-cmpnote"><span class="fm-star">&#9670;</span> best in the column; longer bar is better; all measured in flight.</p>`;
  }
  /** The left panel's text for one airframe (what the turntable shows). */
  function frameInfo(a) {
    if (!a) return '';
    return `<p class="fm-turndesc">${esc(a.description || '')}</p><p class="fm-fbest"><b>Best for</b> ${esc(a.bestFor || '')}</p><p class="fm-fspecial"><b>Special</b> ${esc(a.special || '')}</p>${a.unlocked ? '' : `<p class="fm-fspecial fm-lockrule">Locked: ${esc(game.hangar.unlockRule)}</p>`}`;
  }
  // ---- hangar 3D view (src/ui/hangarView.js): one small separate renderer while the Hangar page is open
  let hangarView = null, hangarViewLoading = false;
  const hangarThumbs = {};
  function hangarViewSync(focusId) {
    if (api.current !== 'hangar') { if (hangarView) { hangarView.dispose(); hangarView = null; } return; }
    const slot = root.querySelector('[data-turn]');
    if (!slot) return;
    if (!hangarView) {
      if (hangarViewLoading) return;
      hangarViewLoading = true;
      import('./hangarView.js').then(mod => {
        hangarViewLoading = false;
        if (api.current !== 'hangar' || hangarView) return;
        hangarView = mod.createHangarView({ airframes: game.hangar.list().map(a => ({ id: a.id, look: a.look })) });
        if (!hangarView) return;
        Object.assign(hangarThumbs, hangarView.thumbs());
        for (const img of root.querySelectorAll('.fm-frame')) { const t = hangarThumbs[img.dataset.id], s = img.querySelector('.fm-fthumb'); if (t && s && !s.firstChild) s.innerHTML = `<img alt="" src="${t}">`; }
        hangarViewSync();
      }).catch(() => { hangarViewLoading = false; });
      return;
    }
    if (hangarView.canvas.parentNode !== slot) slot.prepend(hangarView.canvas);
    const f = document.activeElement, id = focusId || (f && f.classList && f.classList.contains('fm-frame') ? f.dataset.id : null) || game.hangar.selected;
    hangarView.show(id);
    const a = game.hangar.list().find(x => x.id === id);
    const nm = root.querySelector('[data-turnname]'), ds = root.querySelector('[data-turndesc]');
    if (a && nm) nm.innerHTML = `${esc(a.name)} <small>${esc(a.role)}</small>`;
    if (a && ds) ds.innerHTML = frameInfo(a);
  }
  const muteLabel = () => 'Sound: ' + (game.audio && game.audio.muted ? 'Muted' : 'On') + ' <small>N in flight</small>';
  const assistOffered = id => { try { return !!(game.campaign && game.campaign.offerAssist && game.campaign.offerAssist(id)); } catch (e) { return false; } };
  const assistLabel = () => 'Reduced threat: ' + (game.campaign && game.campaign.assist ? 'On' : 'Off');
  const rateMode = () => setting('flightMode', 'angle') === 'acro' || !!setting('rigidCam', false);
  const ctlRows = () => (rateMode() ? KEYS_ACRO : KEYS_ANGLE);
  let ctlFull = false;
  /** Touch controls (phones and tablets), for the controls page while the on-screen sticks are on. */
  function touchTable() {
    const rows = rateMode()
      ? [['Left stick', 'Throttle (up / down, stays where you leave it) and yaw'], ['Right stick', 'Roll and pitch (push forward to nose down)'], ['ARM', 'Arm / disarm; hold to flip back over'], ['CLIMB / DESC', 'Not used in acro: the throttle does it'], ['BOOST', 'Hold for boost']]
      : [['Left stick', 'Move: forward, brake, strafe'], ['Right stick', 'Aim: where the drone flies'], ['CLIMB', 'Tap to arm, hold to lift off and climb'], ['DESC', 'Hold to descend and land'], ['BOOST', 'Hold for boost'], ['ARM', 'Arm / disarm; hold to flip back over']];
    rows.push(['II', 'Pause'], ['CAM', 'Next camera view: FPV, chase, high chase, cinematic, top-down'], ['OBJ', 'Show or hide the objectives'], ['SPARE', 'Hold: self-destruct and take a spare airframe'], ['PAD 1-3', 'Pick a launch pad after losing a drone']);
    return `<table class="fm-controls"><caption>Touch screen</caption>${rows.map(r => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`).join('')}</table>`;
  }
  function controlsTable(kind, rows = ctlRows()) {
    let h = `<table class="fm-controls"><caption>${kind === 'pad' ? 'Gamepad' : 'Keyboard + mouse'}</caption>`;
    for (const r of rows) h += `<tr><td>${r[0]}</td><td>${kind === 'pad' ? esc(r[2]) : kbCell(r[1])}</td></tr>`;
    return h + '</table>';
  }

  function controlsCompact(rows) {
    let h = `<table class="fm-controls fm-ctl${ctlFull ? ' fm-ctlfull' : ''}"><caption>Controls <span>${rateMode() ? 'acro' : 'angle'} mode: keyboard / gamepad</span></caption>`;
    for (const r of rows) h += `<tr class="${r[3] ? '' : 'fm-extra'}"><td>${r[0]}</td><td>${kbCell(r[1])}</td><td>${esc(r[2])}</td></tr>`;
    return h + `</table>${btn(ctlFull ? 'Fewer controls' : 'Full controls', 'ctlfull', 'data-small')}`;
  }

  /** The unlock rule in words when `id` (mission, pack 2 mission or challenge) cannot be launched yet, else null. */
  function lockRule(id) {
    if (isFree(id)) return null;
    if (isChallenge(id)) { const c = challengeList().find(x => x.id === id); return c && !c.unlocked ? 'Locked: ' + (c.lockText || 'not open yet') : null; }
    const pack = packOf(id), m = campaignList(pack).find(x => x.id === id);
    if (!m || m.unlocked) return null;
    if (pack === 2) return 'Locked: ' + (((packList() || []).find(p => p.id === 2) || {}).lockText || 'not open yet');
    const prev = campaignList(1).find(x => x.index === (m.index || 1) - 1);
    return 'Locked: complete mission ' + String((m.index || 1) - 1).padStart(2, '0') + (prev ? ' (' + prev.name + ')' : '') + ' first.';
  }
  /** Launch, or for a locked mission a disabled Launch (Back takes the primary slot) plus the rule. */
  function launchRow(id, back, extra = '') {
    const rule = lockRule(id);
    if (!rule) return btn('Launch', 'launch', `data-primary data-id="${esc(id)}"`) + extra + back(false);
    return `<button class="fm-btn fm-nav fm-launchoff" data-act="launchlocked" data-id="${esc(id)}" aria-disabled="true">Launch</button>${back(true)}<span class="fm-hint fm-lockrule" data-msg>${esc(rule)}</span>`;
  }

  /** Compact briefing for a challenge card: the one rule in large type, then the short brief and the medal lines. */
  function challengeBrief(id, d) {
    const K = CARD_KINDS[d.kind] || CARD_KINDS.challenge, free = d.kind === 'race' || d.kind === 'arcade';
    const c = free ? cardRowOf(id) : challengeList().find(x => x.id === id) || {};
    const cond = CONDITIONS[d.conditions] || [d.conditions || 'Day', ''];
    const brief = (d.briefing || []).filter(p => p && !/^Win: /.test(p)).map(p => `<p>${esc(nb(p))}</p>`).join('');
    const rl = d.rules || {};
    let objH = '';
    for (const o of d.objectives || []) if (!o.hidden) objH += `<li class="${o.kind === 'bonus' ? 'fm-bonus' : ''}">${o.kind === 'bonus' ? '<i>Bonus</i> ' : ''}${esc(nb(o.text))}</li>`;
    const ml = d.medalLines;
    const medalsH = free ? (ml ? `<div class="fm-medals"><span>Medals</span>${MEDALS.map(k => ml[k] != null ? `<b>${medal(k)} ${esc(ml[k])}</b>` : '').join('')}</div>` : '')
      : d.medals ? `<div class="fm-medals"><span>Medals</span>${MEDALS.map(k => d.medals[k] != null ? `<b>${medal(k)} ${fmt(d.medals[k])}</b>` : '').join('')}</div>` : '';
    return `${header(K.word.toUpperCase() + ' // ' + K.letter + esc(d.index || ''), esc(cond[0]).toUpperCase())}
      <div class="fm-panel fm-narrow fm-cbrief" style="width:min(900px,94vw)">
        <p class="fm-kicker">${K.word} ${esc(d.index || '')}${rl.length ? ' // ' + esc(rl.length) : ''}</p>
        <h1 class="fm-big">${esc(d.name || id)}</h1>
        ${d.tagline ? `<p class="fm-tagline">${esc(d.tagline)}</p>` : ''}
        <div class="fm-rulebox fm-rulebig"><span class="fm-rulelab">${d.kind === 'race' ? 'The course' : d.kind === 'arcade' ? 'How it works' : 'The rule'}</span><b>${esc(nb(d.rule || ''))}</b></div>
        <div class="fm-btext">${brief}</div>
        ${objH ? `<h3 class="fm-h3">Objectives</h3><ul class="fm-objs">${objH}</ul>` : ''}
        <table class="fm-facts">
          ${rl.lose ? `<tr><td>Ends if</td><td>${esc(nb((rl.lose || []).map(cap).join('; ')))}</td></tr>` : ''}
          <tr><td>Conditions</td><td>${esc(cond[0])}${cond[1] ? ` <small>${esc(cond[1])}</small>` : ''}</td></tr>
          <tr><td>${free ? 'Drones' : 'Spare drones'}</td><td>${esc(d.airframes == null ? 1 : Number.isFinite(d.airframes) ? d.airframes : 'Unlimited')}</td></tr>
          ${c.bestStat || c.best ? `<tr><td>Your best</td><td>${medal(c.medal)} ${esc(c.bestStat || fmt(c.best))}</td></tr>` : ''}
        </table>
        ${medalsH}
        <div class="fm-row">${launchRow(id, p => btn('Back', 'missions', 'data-back' + (p ? ' data-primary' : '')))}<span class="fm-hint">${esc(touchOn() ? touchGround('On the ground') : rateMode() ? `On the ground: ${kl('arm')} to arm, then raise the throttle (${kl('forward')}).` : `On the ground: ${kl('arm')} to arm, hold ${kl('up')} to lift off.`)}</span></div>
      </div>${hints('back')}`;
  }

  /** The Long Watch tab of a map page: what it is on this map and the personal bests there. */
  function lwSection(mapId, rows) {
    const m = mapInfo(mapId), names = (m.sites || []).map(x => x.name);
    const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names.join('');
    return `<div class="fm-lwcard">
        <p class="fm-kicker">Endless waves on ${esc(m.name)}</p>
        <p class="fm-sub">Hold ${esc(list || 'the sites')} against wave after wave. The watch ends when a site falls; every few waves a heavier raid comes in.</p>
        <h3 class="fm-h3">Personal bests on ${esc(m.name)}</h3>
        ${bestsTable(rows || lwBestsFor(mapId), -1)}
      </div>`;
  }
  function chalCards(list) {
    const allLocked = list.length && list.every(c => !c.unlocked);
    let cards = '';
    for (const c of list) {
      const lock = !c.unlocked, n = String(c.id || '').replace(/^c/i, '');
      cards += `<button class="fm-card fm-chal fm-nav${lock ? ' fm-locked' : ''}${c.done ? ' fm-done' : ''}" data-act="brief" data-id="${esc(c.id)}">
          <span class="fm-num">C${esc(n)}</span>
          <span class="fm-cname">${esc(c.name)}</span>
          <span class="fm-crule">${esc(nb(c.rule || ''))}</span>
          <span class="fm-tag">${esc(c.tagline || '')}${c.length ? ` <small>${esc(c.length)}</small>` : ''}</span>
          <span class="fm-cfoot">${lock ? `<span class="fm-lock">LOCKED</span>${allLocked ? '' : `<span class="fm-funlock">${esc(c.lockText || '')}</span>`}` : medal(c.medal) + `<span class="fm-cbest">${c.bestStat ? esc(c.bestStat) : c.best ? 'BEST ' + fmt(c.best) : c.done ? 'DONE' : 'NEW'}</span>${c.attempts ? `<span class="fm-cbest">TRIES ${c.attempts}</span>` : ''}`}</span>
        </button>`;
    }
    return `<p class="fm-sub">Short runs of two to three minutes, one airframe, one rule. Break the rule and the card ends at once.</p>
        ${allLocked ? `<p class="fm-new fm-lockban"><b>Locked:</b> ${esc(list[0].lockText || 'not open yet')}</p>` : ''}
        <div class="fm-cards">${cards}</div>`;
  }

  /** Race and arcade cards: always open; the foot shows your medal and best (a time, points, catches). */
  function freeCards(list, kind) {
    let cards = '';
    for (const c of list) {
      cards += `<button class="fm-card fm-chal fm-nav${c.done ? ' fm-done' : ''}" data-act="brief" data-id="${esc(c.id)}">
          <span class="fm-num">${kind === 'race' ? 'R' : 'A'}${esc(c.index || '')}</span>
          <span class="fm-cname">${esc(c.name)}</span>
          <span class="fm-crule">${kind === 'race' && c.medalLines ? `Gold ${esc(c.medalLines.gold)} // silver ${esc(c.medalLines.silver)}` : esc(nb(c.rule || ''))}</span>
          <span class="fm-tag">${esc(c.tagline || '')}${c.length ? ` <small>${esc(c.length)}</small>` : ''}</span>
          <span class="fm-cfoot">${medal(c.medal)}<span class="fm-cbest">${c.bestStat ? 'BEST ' + esc(c.bestStat) : 'NEW'}</span>${c.attempts ? `<span class="fm-cbest">TRIES ${c.attempts}</span>` : ''}</span>
        </button>`;
    }
    const sub = kind === 'race' ? 'Ring courses against the clock. The clock starts at ring 1; your best run flies beside you as a ghost next time. Medals are times.'
      : 'Modes built for a quick run: chase points, runners or hunters, or just fly. Always open.';
    return `<p class="fm-sub">${sub}</p><div class="fm-cards">${cards}</div>`;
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
  const views = {
    title() {
      const list = campaignList();
      const done = list.filter(m => m.done).length, medals = list.filter(m => m.medal).length;
      const next = list.find(m => m.unlocked && !m.done) || list[0];
      const tw = GAME_TITLE.trim().split(/\s+/), tLast = tw.pop();
      const ch = challengeList(), chDone = ch.filter(c => c.done).length, chOpen = ch.some(c => c.unlocked);
      const maps = mapsList(), am = mapInfo(activeMap());
      let allDone = 0, allTotal = 0;
      for (const p of packList() || []) { allDone += p.done || 0; allTotal += p.total || 0; }
      if (!allTotal) { allDone = done; allTotal = list.length; }
      const firstRun = !list.some(m => m.done) && !allDone;
      return `${header('GROUND STATION', 'LINK STANDBY')}
      <div class="fm-panel fm-title">
        <p class="fm-kicker">Air defence // interceptor drone</p>
        <h1 class="fm-h1 fm-brandh">${markSvg('fm-mark', osd)}<span>${tw.length ? esc(tw.join(' ')) + ' <em>' + esc(tLast) + '</em>' : esc(tLast)}</span></h1>
        <p class="fm-premise">Hostile drones are raiding a quiet mountain valley. You fly a first-person interceptor: take off from a launch pad, hunt them down and <b>ram</b> them out of the sky before they reach what you defend. Land back on a pad to recharge.</p>
        <nav class="fm-menu">
          ${firstRun ? btn(`Play <small>Start with ${esc((list[0] && list[0].name) || 'First Light')} on ${esc(mapInfo('valley').name)}</small>`, 'firstrun', 'data-primary data-id="' + esc((list[0] && list[0].id) || 'm1') + '"')
            : btn(`Play <small>${maps.length} maps - ${allDone}/${allTotal} missions done${next && !next.done ? ' - next: ' + esc(next.name) : ''}</small>`, 'play', 'data-primary')}
          ${btn(`Long Watch <small>endless waves on ${esc(am.name)}</small>`, 'longwatch')}
          ${ch.length ? btn(`Challenges <small>${chOpen ? `${chDone}/${ch.length} cleared, one rule each` : esc((ch[0] && ch[0].lockText) || 'locked')}</small>`, 'challenges') : ''}
          ${btn(`Races and arcade <small>ring courses, Blitz, Pursuit, Duel, free flight</small>`, 'races')}
          ${game.hangar ? btn(`Hangar <small>airframe: ${esc(frameName())}</small>`, 'hangar') : ''}
          ${btn('Settings <small>flight mode, comfort, sound, look</small>', 'settings')}
          ${btn(`Controls <small>${touchOn() ? 'touch, keyboard and gamepad' : 'keyboard and gamepad'}</small>`, 'controls')}
          <div class="fm-foot fm-navstats">
            <div class="fm-best"><b>${fmt(bestScore())}</b><span>Long Watch best</span></div>
            <div class="fm-best"><b>${medals}/${list.length}</b><span>Medals</span></div>
          </div>
        </nav>
      </div>${hints()}`;
    },

    maps(data) {
      const act0 = activeMap();
      // a first-time player: the first mission's map carries a "Start here" tag and takes the focus
      const fid = data && data.first, fm = fid ? missionById(fid) : null, fMap = fm ? (missionMapOf(fid) || 'valley') : null;
      let cards = '';
      for (const m of mapsList()) {
        let d = 0, t = 0; for (const p of packsFor(m.id)) { d += p.done || 0; t += p.total || 0; }
        const lw = lwBestsFor(m.id), wave = lw.reduce((a, r) => Math.max(a, r.wave || 0), 0);
        const first = fMap === m.id;
        cards += `<button class="fm-card fm-mapcard fm-nav" data-act="map" data-id="${esc(m.id)}"${first ? ' data-first' : ''}>
          <span class="fm-mapimg"><img src="${imgOf(m.id)}" alt="" onerror="this.remove()"><span class="fm-maptag">${m.id === act0 ? 'LOADED' : 'LOADS ON LAUNCH'}</span>${first ? `<span class="fm-starthere">Start here: ${esc(fm.name)}</span>` : ''}</span>
          <span class="fm-cname">${esc(m.name)}</span>
          <span class="fm-tag">${esc(m.description || '')}</span>
          <span class="fm-msites">${(m.sites || []).map(x => `<i>${esc(x.name)}</i>`).join('')}</span>
          <span class="fm-cfoot"><span class="fm-cbest">MISSIONS ${d}/${t}</span><span class="fm-cbest">LONG WATCH ${wave ? 'BEST WAVE ' + wave : 'NOT FLOWN'}</span></span>
        </button>`;
      }
      return `${header('PLAY // CHOOSE A MAP', 'LOADED: ' + esc(mapInfo(act0).name).toUpperCase())}
      <div class="fm-panel fm-wide">
        <p class="fm-sub">Each map has its own missions and its own Long Watch. A map other than the loaded one takes a few seconds to load when you launch.</p>
        <div class="fm-cards fm-mapcards">${cards}</div>
        <div class="fm-row">${btn('Back', 'title', 'data-back')}<span class="fm-hint" data-msg></span></div>
      </div>${hints('back')}`;
    },

    loading(data) {
      const m = mapInfo((data && data.map) || 'valley');
      return `${header('LINK // RETUNING', 'LOADING')}
      <div class="fm-panel fm-narrow fm-loading" style="width:min(560px,92vw)">
        ${markSvg('fm-mark fm-loadmark', osd)}
        <h1 class="fm-big">Loading ${esc(m.name)}</h1>
        <p class="fm-sub">${data && data.mission === 'endless' ? 'Long Watch starts as soon as the map is up.' : 'The map loads fresh: a few seconds.'}</p>
        <div class="fm-loadbar"><i></i></div>
      </div>`;
    },

    missions(data) {
      if (data && data.map) mapSel = data.map;
      if (data && data.tab != null) packSel = data.tab;
      const maps = mapsList(); if (!mapSel || !maps.some(m => m.id === mapSel)) mapSel = activeMap();
      const mp = mapInfo(mapSel), here = mapSel === activeMap();
      const packs = packsFor(mapSel), chs = challengesFor(mapSel), rcs = racesFor(mapSel), arcs = arcadeFor(mapSel);
      const ids = packs.map(p => p.id).concat(['lw'], chs.length ? ['chal'] : [], rcs.length ? ['race'] : [], arcs.length ? ['arc'] : []);
      if (!ids.some(x => String(x) === String(packSel))) packSel = packs.length ? packs[0].id : 'lw';
      else packSel = ids.find(x => String(x) === String(packSel));
      const pk = packs.find(p => p.id === packSel);
      const list = pk ? campaignList(packSel) : [];
      const tab = (label, sub, id, on, locked) => btn(`${esc(label)} <small>${sub}</small>`, 'pack', `data-id="${esc(id)}" role="tab" aria-selected="${on}"${on ? ' data-on' : ''}${locked ? ' data-lockedtab' : ''}`);
      const lwB = lwBestsFor(mapSel), lwWave = lwB.reduce((a, r) => Math.max(a, r.wave || 0), 0);
      const tabs = `<div class="fm-tabs" role="tablist">${packs.map(p => tab(p.name, p.unlocked ? p.done + '/' + p.total + ' done' : 'Locked: view only', p.id, p.id === packSel, !p.unlocked)).join('')}${tab('Long Watch', lwWave ? 'best wave ' + lwWave : 'endless waves', 'lw', packSel === 'lw')}${chs.length ? tab('Challenges', chs.filter(c => c.done).length + '/' + chs.length + ' cleared', 'chal', packSel === 'chal', chs.every(c => !c.unlocked)) : ''}${rcs.length ? tab('Races', rcs.length + ' ring courses', 'race', packSel === 'race') : ''}${arcs.length ? tab('Arcade', arcs.length + ' modes', 'arc', packSel === 'arc') : ''}</div>`;
      let body = '';
      if (packSel === 'lw') body = lwSection(mapSel, lwB);
      else if (packSel === 'chal') body = chalCards(chs);
      else if (packSel === 'race') body = freeCards(rcs, 'race');
      else if (packSel === 'arc') body = freeCards(arcs, 'arcade');
      else {
      let cards = '';
      for (let li = 0; li < list.length; li++) {
        const m = list[li], lock = !m.unlocked, pm = list[li - 1];
        const netUnlock = !lock && pm && !pm.done && (pm.fails || 0) >= 3; // the safety net opened it
        // locked cards stay readable (name, pitch, conditions) and open their briefing with Launch disabled
        cards += `<button class="fm-card fm-nav${lock ? ' fm-locked' : ''}${m.done ? ' fm-done' : ''}" data-act="brief" data-id="${esc(m.id)}">
          <span class="fm-num">${String(m.index || '').padStart(2, '0')}</span>
          <span class="fm-cname">${esc(m.name)}</span>
          <span class="fm-tag">${esc(m.tagline || '')}</span>
          <span class="fm-ccond">${esc(condName(m))}</span>
          ${lock ? `<span class="fm-tag fm-note fm-lockrule">${esc(lockRule(m.id) || 'Locked')}</span>` : m.ruleLocked ? '<span class="fm-tag fm-note fm-testnote">Open for testing</span>' : ''}
          <span class="fm-cfoot">${lock ? '<span class="fm-lock">LOCKED</span>' : medal(m.medal) + `<span class="fm-cbest">${m.best ? 'BEST ' + fmt(m.best) : m.done ? 'DONE' : 'NEW'}</span>${m.attempts ? `<span class="fm-cbest">TRIES ${m.attempts}</span>` : ''}`}</span>
          ${netUnlock || m.unlockedBy === 'attempts' || m.assistUnlock ? '<span class="fm-tag fm-note">Unlocked after 3 attempts</span>' : ''}
          ${m.assistOffered ? '<span class="fm-tag fm-note fm-assistnote">Reduced threat available</span>' : ''}
        </button>`;
      }
      body = `${pk && !pk.unlocked ? `<p class="fm-new fm-lockban"><b>Locked:</b> ${esc(pk.lockText || 'not open yet')}. Every mission can be read; none can be launched yet.</p>` : ''}
        <div class="fm-cards">${cards}</div>`;
      }
      const tabName = packSel === 'lw' ? 'LONG WATCH' : packSel === 'chal' ? 'CHALLENGES' : packSel === 'race' ? 'RACES' : packSel === 'arc' ? 'ARCADE' : packs.length > 1 ? String((pk && pk.name) || 'Campaign').toUpperCase() + ' // SELECT MISSION' : 'SELECT MISSION';
      return `${header(esc(mp.name).toUpperCase() + ' // ' + esc(tabName), here ? 'MAP LOADED' : 'LOADS ON LAUNCH')}
      <div class="fm-panel fm-wide fm-mapview">
        ${tabs}
        ${body}
        <div class="fm-row">${packSel === 'lw' ? btn('Start watch', 'lwstart', `data-primary data-map="${esc(mapSel)}"`) : ''}${btn('Maps', 'play', 'data-back')}<span class="fm-hint" data-msg>${here ? '' : esc(mp.name) + ' loads when you launch.'}</span></div>
      </div>${hints('maps')}`;
    },

    briefing(data) {
      const id = (data && data.id) || 'm1';
      const d = missionById(id) || {};
      mapSel = missionMapOf(id) || activeMap();
      if (d.kind === 'challenge' || d.kind === 'race' || d.kind === 'arcade') { packSel = CARD_KINDS[d.kind].tab; return challengeBrief(id, d); }
      packSel = d.pack != null ? d.pack : 1;
      const launch = padById((d.pads || [])[0]);
      const cond = CONDITIONS[d.conditions] || [d.conditions || 'Day', ''];
      const paras = d.briefing && d.briefing.length ? d.briefing
        : [d.tagline ? d.tagline + '.' : '', 'Arm on the pad, lift off and follow the objective markers. Ram hostiles at speed: slow bumps damage you. Land on a pad to recharge.'];
      const objs = d.objectives || [];
      let objH = '';
      for (const o of objs) if (!o.hidden) objH += `<li class="${o.kind === 'bonus' ? 'fm-bonus' : ''}">${o.kind === 'bonus' ? '<i>Bonus</i> ' : ''}${esc(nb(o.text))}</li>`;
      if (!objH) objH = '<li>Objectives are given over the radio once you are airborne.</li>';
      const sites = (d.sites || []).map(s => (LAYOUT.sites[s] && LAYOUT.sites[s].name) || s).join(', ');
      const rows = [
        ['Conditions', esc(cond[0]) + (cond[1] ? ` <small>${esc(cond[1])}</small>` : '')],
        ['Launch', launch ? esc(launch.name) + ` <small>${esc(launch.label || '')}</small>` : '-'],
        (d.pads || []).length > 1 ? ['Pads', (d.pads || []).map(p => esc((padById(p) || {}).name || p)).join(' / ')] : null,
        sites ? ['Defend', esc(sites)] : null,
        d.airframes != null && d.airframes !== Infinity ? ['Spare drones', String(d.airframes)] : null,
        d.par && d.par.time ? ['Par time', clock(d.par.time)] : null,
      ].filter(Boolean);
      const brief = paras.filter(p => p && !(d.rules && /^Win: /.test(p))).map(p => `<p>${esc(nb(p))}</p>`).join('');
      const ctl = ctlRows();
      const idea = d.newIdea || NEW_IDEA[id];
      const geo = mapGeometry(id, d);
      const rules = d.rules ? `<div class="fm-rules"><div><b>Win</b><span>${esc(nb(cap(d.rules.win)))}</span></div><div><b>Lose</b><span>${esc(nb((d.rules.lose || []).map(cap).join('; ')))}</span></div>${d.rules.length ? `<div><b>Length</b><span>${esc(nb(cap(d.rules.length)))}</span></div>` : ''}</div>` : '';
      let lg = '';
      for (const r of geo.routes) lg += `<span style="color:${r.color}"><i class="lg-route"></i><em style="color:var(--col);font-style:normal">${esc(r.label)}</em></span>`;
      if (geo.points.some(p => p.kind === 'gate')) lg += '<span><i class="lg-gate"></i>Rings</span>';
      return `${header('BRIEFING // MISSION ' + String(d.index || '').padStart(2, '0'), esc(cond[0]).toUpperCase())}
      <div class="fm-panel fm-wide fm-brief"><div class="fm-bgrid">
        <div class="fm-bcol">
          <p class="fm-kicker">Mission ${esc(d.index || '')}</p>
          <h1 class="fm-big">${esc(d.name || id)}</h1>
          ${d.tagline ? `<p class="fm-tagline">${esc(d.tagline)}</p>` : ''}
          ${idea ? `<p class="fm-new"><b>New:</b> ${esc(idea)}</p>` : ''}
          <h3 class="fm-h3">Objectives</h3>
          <ul class="fm-objs">${objH}</ul>
          <div class="fm-btext fm-btop">${brief}</div>
          ${rules}
          <table class="fm-facts">${rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('')}</table>
          ${d.medals ? `<div class="fm-medals"><span>Medals</span>${MEDALS.map(k => d.medals[k] != null ? `<b>${medal(k)} ${fmt(d.medals[k])}</b>` : '').join('')}</div>` : ''}
        </div>
        <div class="fm-bcol fm-mapcol">
          <canvas class="fm-map" width="560" height="560" data-map="${esc(id)}"></canvas>
          <div class="fm-legend"><span><i class="lg-pad lg-launch"></i>Launch pad</span><span><i class="lg-pad"></i>Pad</span><span><i class="lg-site lg-def"></i>Defend</span><span><i class="lg-water"></i>${ACTIVE_MAP && ACTIVE_MAP.water && ACTIVE_MAP.water.sea ? 'Sea / creek' : 'River / lake'}</span>${lg}</div>
          ${controlsCompact(ctl)}
        </div></div>
        <div class="fm-row fm-span">${launchRow(id, p => btn('Back', 'missions', 'data-back' + (p ? ' data-primary' : '')), game.hangar ? `<span class="fm-frameline">Airframe: <b>${esc(frameName())}</b>${btn('Change', 'hangar', `data-small data-from="briefing" data-id="${esc(id)}"`)}</span>` : '')}${assistOffered(id) ? btn(assistLabel(), 'assist', game.campaign.assist ? 'data-on' : '') : ''}<span class="fm-hint">${esc(touchOn() ? touchGround('You start on the ground') : rateMode() ? `You start on the ground: ${kl('arm')} to arm, then raise the throttle (${kl('forward')}).` : `You start on the ground: ${kl('arm')} to arm, hold ${kl('up')} to lift off.`)}</span><span class="fm-scrollhint">${touchOn() ? 'swipe to scroll' : '&uarr;&darr; / right stick: scroll'}</span></div>
      </div>${hints('back')}`;
    },

    pause() {
      const m = game.mission, d = m && m.def, camp = game.mode === 'campaign' && d && d.id !== 'endless';
      let objs = '';
      for (const o of (m && m.objectives) || []) {
        if (!o || o.state === 'hidden') continue;
        objs += `<li class="fm-o-${esc(o.state)}${o.kind === 'bonus' ? ' fm-bonus' : ''}"><span class="fm-ostate">${o.state === 'done' ? 'DONE' : o.state === 'failed' ? 'FAILED' : o.count ? esc(o.count) : o.progress != null ? pct(o.progress) + '%' : ''}</span>${o.kind === 'bonus' ? '<i>Bonus</i> ' : ''}${esc(o.text)}</li>`;
      }
      return `${header('LINK ON HOLD', camp ? ({ challenge: 'C', race: 'R', arcade: 'A' }[d.kind] || 'M') + esc(d.index) + ' ' + esc(d.name).toUpperCase() : 'LONG WATCH')}
      <div class="fm-panel fm-narrow">
        <p class="fm-kicker">${camp ? esc(d.name) : 'Long Watch'}${m && m.phase && m.phase.name ? ' // ' + esc(m.phase.name) : ''}</p>
        <h1 class="fm-big">Paused</h1>
        ${objs ? `<h3 class="fm-h3">Objectives</h3><ul class="fm-objs fm-live">${objs}</ul>` : ''}
        <nav class="fm-menu">
          ${btn('Resume', 'resume', 'data-primary')}
          ${btn('Restart', 'retry')}
          ${btn('Settings', 'settings')}
          ${btn('Controls', 'controls')}
          ${game.audio && game.audio.toggleMute ? btn(muteLabel(), 'mute') : ''}
          ${btn(camp ? 'Abort to missions' : 'Quit to title', camp ? 'abort' : 'title')}
        </nav>
      </div>${hints('resume')}`;
    },

    debrief(data) {
      const r = (data && data.result) || {};
      const d = missionById(r.missionId) || {};
      const ok = !!r.success, st = r.stats || {};
      const reason = failText(r), cc = r.campaignComplete || (data && data.campaignComplete);
      const assist = r.assist || (game.campaign && game.campaign.assist);
      const missed = Array.isArray(r.missed) ? r.missed : [];
      const par = d.par && d.par.time;
      let integ = '';
      for (const id in r.integrity || {}) {
        const v = r.integrity[id], nm = (LAYOUT.sites[id] && LAYOUT.sites[id].name) || id;
        integ += `<div class="fm-ibar"><span>${esc(nm)}</span><i><b style="width:${pct(v)}%"></b></i><em>${pct(v)}%</em></div>`;
      }
      let objs = '';
      for (const o of r.objectives || []) {
        if (!o || o.state === 'hidden') continue;
        const s = o.state === 'done' ? 'done' : o.state === 'failed' ? 'failed' : 'open';
        objs += `<li class="fm-o-${s}${o.kind === 'bonus' ? ' fm-bonus' : ''}"><span class="fm-ostate">${s === 'done' ? 'DONE' : s === 'failed' ? 'FAILED' : 'MISSED'}</span>${o.kind === 'bonus' ? '<i>Bonus</i> ' : ''}${esc(o.text)}</li>`;
      }
      let skills = '';
      const sk = st.skill || {};
      for (const k in sk) {
        const v = sk[k], n = typeof v === 'number' ? v : v && (v.count != null ? v.count : v.n), pts = v && typeof v === 'object' ? v.points : null;
        if (!n) continue;
        skills += `<span><i>${esc(SKILL_NAMES[k] || k)}</i>x${n}${pts ? ' <small>+' + fmt(pts) + '</small>' : ''}</span>`;
      }
      let kills = '', total = 0;
      const by = st.byType || {};
      for (const k in by) { if (typeof by[k] !== 'number' || !by[k]) continue; total += by[k]; kills += `<span><i>${esc(TYPE_NAMES[k] || k)}</i>${by[k]}</span>`; }
      const timeStr = clock(r.time) + (par && ok ? ` <small>par ${clock(par)}</small>` : '');
      const under = par && r.time != null && r.time <= par;
      let rating = '';
      for (const p of r.ratingParts || []) rating += `<span><i>${esc(p.label)}</i>${fmt(p.points)}</span>`;
      const rv = r.rating != null ? r.rating : r.score || 0;
      const medalNext = d.medals ? MEDALS.find(k => d.medals[k] != null && rv < d.medals[k]) : null;
      const kind = d.kind || r.kind, free = kind === 'race' || kind === 'arcade';
      const chal = kind === 'challenge' || free, broken = kind === 'challenge' && r.reason === 'rule';
      const K = CARD_KINDS[kind] || CARD_KINDS.challenge;
      const word = free ? (kind === 'race' ? 'Race' : 'Run') : chal ? 'Challenge' : 'Mission';
      const ruleBox = kind === 'challenge' && d.rule ? `<div class="fm-rulebox${broken ? ' fm-broken' : ''}"><span class="fm-rulelab">The rule</span><b>${esc(nb(d.rule))}</b><span class="fm-rulestate">${broken ? 'Broken' : ok ? 'Kept' : 'Kept, but the card was lost'}</span></div>` : '';
      return `${header('DEBRIEF // ' + (chal ? K.word.toUpperCase() + ' ' + K.letter + esc(d.index || '') : 'MISSION ' + String(d.index || '').padStart(2, '0')), ok ? word.toUpperCase() + ' COMPLETE' : broken ? 'RULE BROKEN' : word.toUpperCase() + ' FAILED')}
      <div class="fm-panel fm-wide fm-debrief">
        <div class="fm-dhead">
          ${medal(r.medal, true)}
          <div>
            <p class="fm-kicker">${esc(d.name || r.missionId || 'Mission')}</p>
            <h1 class="fm-big${ok ? '' : ' fm-bad'}">${ok ? word + ' complete' : broken ? 'Rule broken' : word + ' failed'}</h1>
            ${assist ? '<span class="fm-tagbox">Reduced threat</span>' : ''}
            <p class="fm-sub">${ok ? (r.medal ? esc(r.medal[0].toUpperCase() + r.medal.slice(1)) + ' medal' : d.medalLines ? 'No medal this time' : 'Flight logged') + (free ? (d.medalLines ? ' - medals ' + MEDALS.map(k => d.medalLines[k] != null ? esc(d.medalLines[k]) : '').filter(Boolean).join(' / ') : '') : '') + (!free && medalNext && d.medals ? ` - ${medalNext} at ${fmt(d.medals[medalNext])} (you: ${fmt(r.rating != null ? r.rating : r.score || 0)})` : '') : esc(reason)}</p>
            ${r.tip ? `<p class="fm-tip">${esc(r.tip)}</p>` : ''}
            ${!ok && assistOffered(r.missionId) ? '<p class="fm-tip">Struggling? Switch Reduced threat on below, then Retry.</p>' : ''}
            ${missed.length && ok && !free ? `<ul class="fm-missed">${missed.map(x => `<li>For ${esc(x.medal || medalNext || 'a better medal')}: ${esc(cap(x.part || ''))} ${x.have != null ? esc(fmtv(x.have)) + ' / ' + esc(fmtv(x.need)) : ''}${x.tip ? ' <small>' + esc(x.tip) + '</small>' : ''}</li>`).join('')}</ul>` : ''}
          </div>
        </div>
        ${ruleBox}
        <div class="fm-stats">
          ${chal && r.stat ? `<div class="fm-stat fm-hi fm-statwide"><b>${esc(r.stat)}</b><span>This run</span></div>` : ''}
          <div class="fm-stat${chal && r.stat ? '' : ' fm-hi'}"><b>${fmt(r.score)}</b><span>Score</span></div>
          <div class="fm-stat"><b>${timeStr}</b><span>Time${par && ok ? (under ? ' - under par' : ' - over par') : ''}</span></div>
          <div class="fm-stat"><b>${fmt(total)}</b><span>Drones downed</span></div>
          <div class="fm-stat"><b>${fmt(st.rams)}</b><span>Rams${st.boostedRams ? ' (' + fmt(st.boostedRams) + ' boosted)' : ''}</span></div>
          ${chal && r.stat ? '' : `<div class="fm-stat"><b>${fmt(st.lostDrones)}</b><span>Drones lost</span></div>`}
        </div>
        <div class="fm-dcols">
          <div>${objs ? `<h3 class="fm-h3">Objectives</h3><ul class="fm-objs">${objs}</ul>` : ''}</div>
          <div>${integ ? `<h3 class="fm-h3">Site integrity</h3>${integ}` : ''}
            ${rating && ok && !free ? `<h3 class="fm-h3">Rating ${fmt(r.rating)}${d.medals ? ' <small>medals ' + MEDALS.map(k => d.medals[k] != null ? fmt(d.medals[k]) : '').filter(Boolean).join(' / ') + '</small>' : ''}</h3><div class="fm-rating">${rating}</div>` : ''}
            ${skills ? `<h3 class="fm-h3">Skill bonuses</h3><div class="fm-kills">${skills}</div>` : ''}
            ${kills ? `<h3 class="fm-h3">Kills</h3><div class="fm-kills">${kills}</div>` : ''}</div>
        </div>
        ${cc ? `<div class="fm-campaign"><h3 class="fm-h3">Campaign complete</h3><p>All eight missions flown. Medals: ${MEDALS.slice().reverse().map(k => cc.medals && cc.medals[k] != null ? `${medal(k)} ${cc.medals[k]}` : '').join(' ')}${cc.total != null ? ` <small>${esc(cc.total)} in all</small>` : ''}</p><p>Long Watch now fields every enemy type.</p></div>` : ''}
        <div class="fm-row">
          ${cc ? btn('Mission list', 'abort', 'data-primary data-back') : ''}
          ${data && data.next && !cc ? btn('Next mission', 'next', 'data-primary') : ''}
          ${btn('Retry', 'retry', (data && data.next) || cc ? '' : 'data-primary')}
          ${!ok && !cc && assistOffered(r.missionId) ? btn(assistLabel(), 'assist', game.campaign.assist ? 'data-on' : '') : ''}
          ${cc ? '' : chal ? btn(K.list, 'abortc', 'data-back data-tab="' + K.tab + '"') : btn('Missions', 'abort', 'data-back')}
        </div>
      </div>${hints(chal ? K.list.toLowerCase() : 'missions')}`;
    },

    gameover(data) {
      data = data || {};
      const st = data.stats || {};
      const score = st.score != null ? st.score : (game.systems && game.systems.score ? game.systems.score.score : 0);
      const best = Math.max(st.best || 0, bestScore(), score || 0);
      const ls = LAYOUT.sites || {}, reason = data.reason ? (ls[data.reason] && ls[data.reason].name ? ls[data.reason].name + ' has fallen' : String(data.reason)) : (activeMap() === 'valley' ? 'The valley has fallen' : 'The line has fallen');
      const by = st.byType || st.kills || {};
      let kills = '', total = 0;
      for (const k in by) { if (typeof by[k] !== 'number') continue; total += by[k]; kills += `<span><i>${esc(TYPE_NAMES[k] || k)}</i>${by[k]}</span>`; }
      const newBest = score > 0 && score >= best;
      const lwB = lwBests();
      let hiB = performance.now() - lwPlaceT < 20000 && lwPlace > 0 ? lwPlace - 1 : -1;
      if (hiB < 0 && lwB.length) { let k = 0; for (let i = 1; i < lwB.length; i++) if (String(lwB[i].date) > String(lwB[k].date)) k = i; if (lwB[k].score === Math.round(score || 0)) hiB = k; }
      return `${header('LONG WATCH // END OF WATCH', 'SIGNAL LOST')}
      <div class="fm-panel fm-narrow" style="width:min(680px,94vw)">
        <p class="fm-kicker">Long Watch over</p>
        <h1 class="fm-big fm-bad">Valley lost</h1>
        <p class="fm-sub">${esc(reason)}.</p>
        <div class="fm-stats">
          <div class="fm-stat fm-hi"><b>${fmt(score)}</b><span>Score${newBest ? ' - new best' : ''}</span></div>
          <div class="fm-stat"><b>${fmt(best)}</b><span>Best</span></div>
          <div class="fm-stat"><b>${fmt(st.wavesCleared)}</b><span>Waves cleared</span></div>
          <div class="fm-stat"><b>${fmt(total)}</b><span>Drones downed</span></div>
          <div class="fm-stat"><b>${fmt(st.lostDrones)}</b><span>Drones lost</span></div>
          <div class="fm-stat"><b>${clock(st.time)}</b><span>Time</span></div>
        </div>
        ${kills ? `<div class="fm-kills">${kills}</div>` : ''}
        <h3 class="fm-h3">Personal bests${hiB >= 0 ? ` <small>- this watch placed #${hiB + 1}</small>` : ''}</h3>
        ${bestsTable(lwB, hiB)}
        <div class="fm-row">${btn('Restart', 'restart', 'data-primary')}${btn('Title', 'title', 'data-back')}</div>
      </div>${hints('title')}`;
    },

    challenges() {
      const list = challengeList(), allLocked = list.length && list.every(c => !c.unlocked);
      let cards = '';
      for (const c of list) {
        const lock = !c.unlocked, n = String(c.id || '').replace(/^c/i, '');
        cards += `<button class="fm-card fm-chal fm-nav${lock ? ' fm-locked' : ''}${c.done ? ' fm-done' : ''}" data-act="brief" data-id="${esc(c.id)}">
          <span class="fm-num">C${esc(n)}</span>
          <span class="fm-cname">${esc(c.name)}</span>
          <span class="fm-crule">${esc(nb(c.rule || ''))}</span>
          ${`<span class="fm-tag">${esc(c.tagline || '')}${c.length ? ` <small>${esc(c.length)}</small>` : ''}</span>`}
          <span class="fm-cfoot">${lock ? `<span class="fm-lock">LOCKED</span>${allLocked ? '' : `<span class="fm-funlock">${esc(c.lockText || '')}</span>`}` : medal(c.medal) + `<span class="fm-cbest">${c.bestStat ? esc(c.bestStat) : c.best ? 'BEST ' + fmt(c.best) : c.done ? 'DONE' : 'NEW'}</span>${c.attempts ? `<span class="fm-cbest">TRIES ${c.attempts}</span>` : ''}`}</span>
        </button>`;
      }
      return `${header('CHALLENGES // ONE RULE EACH', 'CLEARED ' + list.filter(c => c.done).length + '/' + list.length)}
      <div class="fm-panel fm-wide">
        <p class="fm-sub">Short runs of two to three minutes, one airframe, one rule. Break the rule and the card ends at once.</p>
        ${allLocked ? `<p class="fm-new fm-lockban"><b>Locked:</b> ${esc(list[0].lockText || 'not open yet')}</p>` : ''}
        <div class="fm-cards">${cards || '<p class="fm-sub">No challenge cards in this build.</p>'}</div>
        <div class="fm-row">${btn('Back', 'title', 'data-back')}<span class="fm-hint" data-msg></span></div>
      </div>${hints('back')}`;
    },

    longwatch() {
      const b = lwBests();
      return `${header('LONG WATCH', 'ENDLESS')}
      <div class="fm-panel fm-narrow" style="width:min(760px,94vw)">
        <p class="fm-kicker">Endless waves, all three sites</p>
        <h1 class="fm-big">Long Watch</h1>
        <p class="fm-sub">Hold ${esc(Object.values(LAYOUT.sites || {}).filter(x => !x.extra).map(x => x.name).join(', ').replace(/, ([^,]*)$/, ' and $1'))} against wave after wave. The watch ends when a site falls. Every few waves a heavier raid comes in.</p>
        <h3 class="fm-h3">Personal bests</h3>
        ${bestsTable(b, -1)}
        <div class="fm-row">${btn('Start watch', 'endless', 'data-primary')}${btn('Back', 'title', 'data-back')}</div>
      </div>${hints('back')}`;
    },

    hangar(data) {
      const list = game.hangar ? game.hangar.list() : [];
      const open = list.filter(a => a.unlocked).length, cur = list.find(a => a.selected) || list[0] || {};
      const fromBrief = data && data.from === 'briefing';
      const launchable = fromBrief && data.id && !lockRule(data.id);
      return `${header('HANGAR // SELECT AIRFRAME', 'AIRFRAMES ' + open + '/' + list.length)}
      <div class="fm-panel fm-wide fm-hangar">
        <div class="fm-hgrid">
          <div class="fm-hleft">
            <div class="fm-turn" data-turn><span class="fm-turnname" data-turnname>${esc(cur.name || '')} <small>${esc(cur.role || '')}</small></span><span class="fm-turnhint">Drag to spin</span></div>
            <div class="fm-finfo" data-turndesc>${frameInfo(cur)}</div>
          </div>
          <div class="fm-hright">${frameRows(list)}</div>
        </div>
        <div class="fm-row">${btn(fromBrief ? 'Back to briefing' : 'Done', 'hangarback', 'data-back' + (launchable ? '' : ' data-primary'))}${launchable ? btn('Launch', 'launch', `data-primary data-id="${esc(data.id)}"`) : ''}<span class="fm-hint" data-msg>Flying: ${esc(cur.name || '')}${cur.role ? ' (' + esc(cur.role) + ')' : ''}. Select a row to fly it.</span></div>
      </div>${hints('back')}`;
    },

    controls() {
      const rows = ctlRows();
      let kb = '', pad = '';
      for (const a of REBINDABLE) {
        const changed = keysOf(a).join() !== defaultKeysOf(a).join();
        kb += `<button class="fm-bind fm-nav${changed ? ' fm-changed' : ''}" data-act="rebind" data-action="${a}"><span>${esc(ACTION_NAMES[a] || a)}</span><span class="fm-bkeys">${bindWait === a ? '<em>Press a key... (Esc cancels)</em>' : kbdOf(a)}</span></button>`;
      }
      kb += '<div class="fm-bind fm-fixed"><span>Pause</span><span class="fm-bkeys"><kbd>Esc</kbd> or <kbd>P</kbd></span></div><div class="fm-bind fm-fixed"><span>Mute sound</span><span class="fm-bkeys"><kbd>N</kbd></span></div><div class="fm-bind fm-fixed"><span>Confirm (angle: also arms)</span><span class="fm-bkeys"><kbd>Enter</kbd> or <kbd>Space</kbd></span></div>';
      for (const r of rows) pad += `<tr><td>${r[0]}</td><td>${esc(r[2])}</td></tr>`;
      return `${header('CONTROLS', rateMode() ? 'ACRO MODE' : 'ANGLE MODE')}
      <div class="fm-panel fm-narrow fm-settings" style="width:min(940px,96vw)">
        <h1 class="fm-big">Controls</h1>
        <p class="fm-sub">${touchOn() ? 'Touch: thumb sticks appear wherever your thumbs land on each half of the screen. Keyboard: ' : ''}Select an action and press a key to rebind it. A key already in use swaps over. Pause, mute and confirm keys and all gamepad buttons are fixed. ${rateMode() ? 'Acro layout: arming is its own press.' : 'Angle layout: the mouse or right stick steers.'}</p>
        <div class="fm-setlist">${touchOn() ? touchTable() : ''}<div class="fm-cols fm-ctlpage"><div class="fm-binds"><div class="fm-cap">Keyboard + mouse</div>${kb}</div><table class="fm-controls"><caption>Gamepad (fixed)</caption>${pad}</table></div></div>
        <p class="fm-sub fm-sethelp" data-bindmsg>${esc(bindMsg)}</p>
        <div class="fm-row">${btn('Back', 'back', 'data-back data-primary')}${btn('Reset to defaults', 'keyreset')}</div>
      </div>${hints('back')}`;
    },

    settings() {
      const rows = SETTINGS.map(s => (s.group ? `<div class="fm-group">${esc(s.group)}</div>` : '') + settingRow(s)).join('');
      return `${header('SETTINGS', game.state === 'paused' ? 'LINK ON HOLD' : 'GROUND STATION')}
      <div class="fm-panel fm-narrow fm-settings" style="width:min(700px,94vw)">
        <h1 class="fm-big">Settings</h1>
        <div class="fm-setlist">${rows}</div>
        <p class="fm-sub fm-sethelp" data-help></p>
        <div class="fm-row">${btn('Done', 'back', 'data-back')}${hasPadSetup() ? btn('Gamepad / radio setup', 'padsetup') : ''}</div>
      </div>${hints('back')}`;
    },

    padsetup() {
      const map = (game.settings && game.settings.padMap) || null;
      let rows = '';
      for (const a of PAD_AXES) {
        const m = map && map[a[0]];
        rows += `<div class="fm-padrow" data-ax="${a[0]}"><span class="fm-slabel">${a[1]}</span><span class="fm-padbar"><i></i><b></b></span>
          <span class="fm-padax">${m ? 'Axis ' + m.axis + (m.invert ? ' inv' : '') : 'Standard'}</span>
          ${btn('Assign', 'padassign', `data-ax="${a[0]}"`)}${btn(m && m.invert ? 'Inverted' : 'Normal', 'padinv', `data-ax="${a[0]}"${m ? '' : ' disabled'}`)}</div>`;
      }
      return `${header('GAMEPAD / RADIO SETUP', map ? 'CUSTOM MAP' : 'STANDARD MAPPING')}
      <div class="fm-panel fm-narrow fm-settings" style="width:min(760px,94vw)">
        <h1 class="fm-big">Gamepad / radio</h1>
        <p class="fm-sub">For a radio in joystick mode or a non-standard pad. Press Assign, then move that stick fully in the direction shown. Standard gamepads need nothing here.</p>
        <div class="fm-setlist">${rows}<div class="fm-padraw" data-raw></div></div>
        <p class="fm-sub fm-sethelp" data-padmsg></p>
        <div class="fm-row">${btn('Back', 'settings', 'data-back data-primary')}${btn('Reset to standard', 'padreset')}</div>
      </div>${hints('back')}`;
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
    const b = root.querySelector(`[data-act="padassign"][data-ax="${key}"]`); if (b) b.textContent = 'Move it...';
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
    if (raw) raw.textContent = ax && ax.length ? 'Raw axes: ' + Array.from(ax, (v, i) => i + ':' + (v >= 0 ? '+' : '') + v.toFixed(2)).join('  ') : 'No gamepad or radio detected: connect one and move a stick.';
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
    return `<div class="fm-set fm-nav${off ? ' fm-disabled' : ''}" tabindex="0" data-key="${s.key}" data-help="${esc(off ? 'Change the look from the main menu.' : s.help || '')}"${off ? ' aria-disabled="true"' : ''}><span class="fm-slabel">${esc(s.label)}${off ? ' <small>Change the look from the main menu</small>' : ''}</span>${val}</div>`;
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
    const hot = osd ? '#f04c3c' : (hud().enemy || '#ff5a4a'), acc = osd ? '#f4f4f4' : (hud().accent || '#ffd24a');
    const routes = [], points = [];
    const add = (name, pts, color) => { if (pts && pts.length > 1) routes.push({ name, label: ROUTE_NAMES[name] || cap(name), pts, color, river: name === 'river' }); };
    const lm = (k, fx, fz) => (L[k] && L[k].pos ? [L[k].pos.x, L[k].pos.z] : fx != null ? [fx, fz] : null);
    if (d.mapRoutes && d.mapRoutes.length && typeof d.mapRoutes[0] === 'object' && !Array.isArray(d.mapRoutes[0])) {
      for (const r of d.mapRoutes) add(r.name || 'route', xz(r.points || r.pts), r.color || hot);
    } else if (d.mapRoutes) for (const rn of d.mapRoutes) add(rn, xz(R[rn]), rn === 'convoy' ? acc : hot);
    if (d.mapPoints) for (const p of d.mapPoints) points.push({ x: p.x ?? p[0], z: p.z ?? p[1], label: p.label || '', kind: p.kind || 'point' });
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
        if (pass) points.push({ x: pass[0], z: pass[1], label: osd ? 'GOAL: PASS GATE' : 'Goal: pass gate', kind: 'goal' });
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
  let relief = null, reliefOsd = null;
  const EXT = 1080;  // map half-extent in metres (the play area plus the gorge exit)
  function reliefCanvas(isOsd) {
    if (relief && reliefOsd === isOsd) return relief;
    const N = 220, c = document.createElement('canvas'); c.width = c.height = N;
    const x2 = c.getContext('2d'), img = x2.createImageData(N, N), D = img.data;
    const step = (EXT * 2) / N;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const x = -EXT + (i + 0.5) * step, z = -EXT + (j + 0.5) * step;
      const h = heightAt(x, z), hx = heightAt(x + step, z), hz = heightAt(x, z + step);
      const shade = Math.max(-1, Math.min(1, ((h - hx) + (h - hz)) * 0.05));
      const band = Math.floor(Math.max(0, h) / 40) !== Math.floor(Math.max(0, hx) / 40) || Math.floor(Math.max(0, h) / 40) !== Math.floor(Math.max(0, hz) / 40);
      const water = h < WATER_LEVEL + 0.3;
      let r, g, b;
      if (isOsd) {
        const L = water ? 34 : 46 + Math.min(70, Math.max(0, h) * 0.22) + shade * 40 + (band ? 26 : 0);
        r = g = b = L; if (water) { r = 30; g = 38; b = 44; }
      } else {
        if (water) { r = 40; g = 96; b = 140; }
        else { const k = Math.min(1, Math.max(0, h) / 260); r = 70 + k * 90 + shade * 40; g = 100 + k * 60 + shade * 40; b = 62 + k * 70 + shade * 30; if (band) { r += 22; g += 22; b += 22; } }
      }
      const o = (j * N + i) * 4; D[o] = r; D[o + 1] = g; D[o + 2] = b; D[o + 3] = 255;
    }
    x2.putImageData(img, 0, 0);
    relief = c; reliefOsd = isOsd;
    return c;
  }
  function drawMap(cv, id) {
    const d = missionById(id) || {};
    // backing store at devicePixelRatio x the CSS size; drawing stays in a 560-unit logical square
    const cssW = cv.getBoundingClientRect().width || 400, dprM = Math.min(3, window.devicePixelRatio || 1);
    cv.width = cv.height = Math.max(200, Math.round(cssW * dprM));
    const ctx = cv.getContext('2d'), S = 560;
    ctx.setTransform(cv.width / S, 0, 0, cv.width / S, 0, 0);
    const fpx = Math.max(15, Math.round(13 * S / cssW)); // labels at least 13 CSS px
    const P = (x, z) => [(x + EXT) / (EXT * 2) * S, (z + EXT) / (EXT * 2) * S];
    const ink = osd ? '#f4f4f4' : '#ffffff', hot = osd ? '#f04c3c' : (hud().enemy || '#ff5a4a'), acc = osd ? '#f4f4f4' : (hud().accent || '#ffd24a');
    const mono = osd ? `700 ${fpx}px Consolas, "Courier New", monospace` : `600 ${fpx}px "Segoe UI", system-ui, sans-serif`;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(reliefCanvas(osd), 0, 0, S, S);
    // play area
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.setLineDash([6, 6]); ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(S / 2, S / 2, LAYOUT.playRadius / (EXT * 2) * S, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    // river + lake
    const water = osd ? 'rgba(170,190,205,.9)' : 'rgba(110,190,255,.95)';
    ctx.strokeStyle = water; ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); RIVER.forEach((p, i) => { const [x, y] = P(p[0], p[1]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }); ctx.stroke();
    ctx.fillStyle = water; ctx.beginPath();
    if (!ACTIVE_MAP || !ACTIVE_MAP.water || ACTIVE_MAP.water.lake !== false) for (let a = 0; a <= 64; a++) {
      const t = a / 64 * Math.PI * 2; let r = 1;
      for (let k = 0; k < 12 && Math.abs(lakeField(LAKE.x + Math.cos(t) * LAKE.rx * r, LAKE.z + Math.sin(t) * LAKE.rz * r) - 1) > 0.01; k++) r /= lakeField(LAKE.x + Math.cos(t) * LAKE.rx * r, LAKE.z + Math.sin(t) * LAKE.rz * r);
      const [x, y] = P(LAKE.x + Math.cos(t) * LAKE.rx * r, LAKE.z + Math.sin(t) * LAKE.rz * r); if (a) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.fill();
    // gorge: walls as dashed lines either side of the floor
    ctx.strokeStyle = osd ? 'rgba(255,255,255,.75)' : 'rgba(255,240,210,.85)'; ctx.lineWidth = 2; ctx.setLineDash([5, 4]);
    for (const side of [-1, 1]) {
      ctx.beginPath();
      GORGE.forEach((p, i) => {
        const q = GORGE[Math.min(GORGE.length - 1, i + 1)], o = GORGE[Math.max(0, i - 1)];
        let dx = q[0] - o[0], dz = q[1] - o[1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
        const [x, y] = P(p[0] - dz * 40 * side, p[1] + dx * 40 * side); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      });
      ctx.stroke();
    }
    ctx.setLineDash([]);
    // mission routes (dashed; routes along the river sit beside it so the water stays visible) and points
    const geo = mapGeometry(id, d);
    for (const r of geo.routes) {
      const pts = r.pts.map(p => P(p[0], p[1]));
      if (r.river) { // offset sideways by 9 units in screen space
        for (let i = 0; i < pts.length; i++) {
          const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
          let dx = b[0] - a[0], dy = b[1] - a[1]; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
          pts[i] = [pts[i][0] - dy * 9, pts[i][1] + dx * 9];
        }
      }
      ctx.strokeStyle = 'rgba(0,0,0,.75)'; ctx.lineWidth = 5; ctx.setLineDash([10, 6]);
      ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.stroke();
      ctx.strokeStyle = r.color; ctx.lineWidth = 2.5; ctx.stroke();
      ctx.setLineDash([]);
      // chevron at the end shows the direction of travel
      const e = pts[pts.length - 1], f = pts[Math.max(0, pts.length - 4)];
      const ang = Math.atan2(e[1] - f[1], e[0] - f[0]);
      ctx.save(); ctx.translate(e[0], e[1]); ctx.rotate(ang);
      ctx.beginPath(); ctx.moveTo(-10, -7); ctx.lineTo(0, 0); ctx.lineTo(-10, 7); ctx.strokeStyle = r.color; ctx.lineWidth = 3; ctx.stroke();
      ctx.restore();
    }
    // bridge
    const B = LAYOUT.bridge;
    if (B) {
      const [a1, b1] = P(B.x - B.axis[0] * B.length / 2, B.z - B.axis[1] * B.length / 2), [a2, b2] = P(B.x + B.axis[0] * B.length / 2, B.z + B.axis[1] * B.length / 2);
      ctx.strokeStyle = '#000'; ctx.lineWidth = 7; ctx.beginPath(); ctx.moveTo(a1, b1); ctx.lineTo(a2, b2); ctx.stroke();
      ctx.strokeStyle = ink; ctx.lineWidth = 3.5; ctx.stroke();
    }
    ctx.font = mono; ctx.textBaseline = 'middle';
    const placed = [];
    // labels avoid everything placed before them (with a small margin, so they never touch); one pushed well away
    // from its symbol gets a thin leader line back to it. ax/ay = the symbol it names (default: the anchor point).
    const label = (str, x, y, c, al = 'left', ax, ay, optional) => {
      ctx.textAlign = al;
      const w = ctx.measureText(str).width, h = fpx + 2, m = 4, y00 = y;
      let x0 = al === 'center' ? x - w / 2 : al === 'right' ? x - w : x;
      const ox = x0;
      const hitAt = (xa, ya) => placed.some(r => xa - m < r[0] + r[2] && xa + w + m > r[0] && ya - h / 2 - m < r[1] + r[3] && ya + h / 2 + m > r[1]);
      // a left-anchored label may flip to the other side of its symbol first; then nudge down / up, then sideways
      if (al === 'left' && hitAt(x0, y) && !hitAt(x - 44 - w, y)) x0 = x - 44 - w;
      let ok = !hitAt(x0, y);
      for (let k = 0; k < 10 && !ok; k++) { const yy = y00 + (k % 2 ? -1 : 1) * (h * 0.6) * (Math.floor(k / 2) + 1); if (!hitAt(x0, yy)) { y = yy; ok = true; } }
      if (!ok && optional) return;   // a scenery name that cannot sit near its place is left out rather than misplaced
      for (let k = 0; k < 8 && !ok; k++) { const xx = ox + (k % 2 ? -1 : 1) * (w * 0.35 + 8) * (Math.floor(k / 2) + 1), yy = y00 + h * 0.8 * (k % 4 < 2 ? 1 : -1); if (!hitAt(xx, yy)) { x0 = xx; y = yy; ok = true; } }
      x0 = Math.max(2, Math.min(S - w - 2, x0));
      placed.push([x0, y - h / 2, w, h]);
      const sx = ax != null ? ax : (al === 'left' ? x - 14 : x), sy = ay != null ? ay : y00;
      const lx = Math.max(x0, Math.min(x0 + w, sx)), ly = sy < y ? y - h / 2 : y + h / 2;
      if (Math.abs(y - y00) > h * 1.2 && Math.hypot(lx - sx, ly - sy) > h * 1.6) {   // leader line (only for a label pushed up or down)
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(lx, ly); ctx.strokeStyle = 'rgba(0,0,0,.8)'; ctx.lineWidth = 3; ctx.stroke(); ctx.strokeStyle = c; ctx.lineWidth = 1.2; ctx.stroke();
      }
      ctx.textAlign = 'left'; ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,.9)'; ctx.strokeText(str, x0, y); ctx.fillStyle = c; ctx.fillText(str, x0, y);
    };
    const defend = d.sites || [];
    placed.push([S - 36, 8, 30, 50], [8, S - 32, 500 / (EXT * 2) * S + 8, 24]); // north arrow, scale bar
    // reserve every pad and site symbol before any label is placed
    for (const p of allPads()) { const i = (d.pads || []).indexOf(p.id); if (i < 0) continue; const [x, y] = P(p.x, p.z), r = i === 0 ? 18 : 10; placed.push([x - r, y - r, r * 2, r * 2]); }
    // reserve the geometry first, then labels avoid it
    for (const pt of geo.points) {
      const [x, y] = P(pt.x, pt.z);
      if (pt.kind === 'gate') {
        const gr = Math.max(9, fpx * 0.72); ctx.beginPath(); ctx.arc(x, y, gr, 0, Math.PI * 2); ctx.fillStyle = 'rgba(0,0,0,.7)'; ctx.fill(); ctx.strokeStyle = acc; ctx.lineWidth = 2.5; ctx.stroke();
        ctx.fillStyle = acc; ctx.textAlign = 'center'; ctx.font = mono.replace(`${fpx}px`, `${Math.round(fpx * 0.9)}px`); ctx.fillText(pt.label, x, y + 1); ctx.font = mono;
        placed.push([x - gr, y - gr, gr * 2, gr * 2]);
      } else {
        ctx.beginPath(); ctx.moveTo(x, y - 9); ctx.lineTo(x + 9, y); ctx.lineTo(x, y + 9); ctx.lineTo(x - 9, y); ctx.closePath(); ctx.fillStyle = hot; ctx.fill();
        placed.push([x - 10, y - 10, 20, 20]);
        if (pt.label) label(pt.label, x + 14, y, hot);
      }
    }
    if (geo.points.length > 1 && geo.points[0].kind === 'gate') {
      ctx.setLineDash([3, 5]); ctx.strokeStyle = acc; ctx.lineWidth = 1.5; ctx.beginPath();
      geo.points.forEach((pt, i) => { const [x, y] = P(pt.x, pt.z); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }); ctx.stroke(); ctx.setLineDash([]);
    }
    // pads (labels first: the launch pad label gets the best spot)
    const mp = d.pads || [];
    for (const p of allPads()) {
      const i = mp.indexOf(p.id); if (i < 0) continue;
      const [x, y] = P(p.x, p.z), launch = i === 0, r = launch ? 9 : 7;
      ctx.fillStyle = launch ? ink : 'rgba(0,0,0,.6)'; ctx.strokeStyle = ink; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.rect(x - r, y - r, r * 2, r * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = launch ? '#000' : ink; ctx.textAlign = 'center'; ctx.font = mono.replace(`${fpx}px`, '12px'); ctx.fillText('H', x, y + 1); ctx.font = mono;
      placed.push([x - r - 2, y - r - 2, r * 2 + 4, r * 2 + 4]);
      if (launch) { ctx.beginPath(); ctx.arc(x, y, 17, 0, Math.PI * 2); ctx.strokeStyle = ink; ctx.lineWidth = 2; ctx.stroke(); }
      label((launch ? (osd ? 'LAUNCH ' : 'Launch: ') : '') + p.name, x + 22, y, ink);
    }
    // sites
    for (const sid in LAYOUT.sites) {
      const s = LAYOUT.sites[sid], [x, y] = P(s.x, s.z), def = defend.includes(sid);
      if (s.extra && !def) continue;
      const r = Math.max(9, s.radius / (EXT * 2) * S);
      ctx.lineWidth = def ? 3 : 1.5; ctx.strokeStyle = def ? hot : 'rgba(255,255,255,.7)';
      ctx.beginPath(); ctx.rect(x - r, y - r, r * 2, r * 2); ctx.stroke();
      label((osd ? s.name.toUpperCase() : s.name), x, y - r - 10, def ? hot : 'rgba(255,255,255,.8)', 'center', x, y - r);
    }
    // other landmarks: per map (the valley's two as before; other maps from their feature data)
    const lmc = 'rgba(255,255,255,.85)', up = t => (osd ? t.toUpperCase() : t);
    if (activeMap() === 'valley') {
      label(up('Kestrel Gap'), P(700, -720)[0] + 22, P(700, -720)[1], lmc);
      label(up('Lake Marrow'), P(LAKE.x, LAKE.z)[0], P(LAKE.x, LAKE.z)[1] + 46, lmc, 'center');
    } else for (const [t, x, z, al] of mapLandmarks()) { const [px, py] = P(x, z); label(up(t), px, py, lmc, al || 'center', undefined, undefined, true); }
    // north + scale
    ctx.textAlign = 'center'; ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,.9)'; ctx.strokeText('N', S - 22, 22); ctx.fillStyle = ink; ctx.fillText('N', S - 22, 22);
    ctx.strokeStyle = ink; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(S - 22, 52); ctx.lineTo(S - 22, 34); ctx.moveTo(S - 28, 40); ctx.lineTo(S - 22, 33); ctx.lineTo(S - 16, 40); ctx.stroke();
    const km = 500 / (EXT * 2) * S;
    ctx.beginPath(); ctx.moveTo(16, S - 18); ctx.lineTo(16 + km, S - 18); ctx.moveTo(16, S - 24); ctx.lineTo(16, S - 12); ctx.moveTo(16 + km, S - 24); ctx.lineTo(16 + km, S - 12); ctx.stroke();
    label(osd ? '500M' : '500 m', 16 + km + 8, S - 18, ink);
    ctx.restore();
  }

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
    if (same && (data === undefined || (name === 'briefing' && !(data && data.id)) || name === 'settings' || name === 'title' || name === 'missions')) data = api.data;
    api.current = name; api.data = data;
    root.innerHTML = views[name](data);
    root.dataset.view = name;
    root.classList.add('fm-open');
    const cv = root.querySelector('canvas[data-map]');
    if (cv) { drawMap(cv, cv.dataset.map); requestAnimationFrame(() => { if (cv.isConnected) drawMap(cv, cv.dataset.map); }); } // again once the stylesheet has sized it
    const key = prevFocus || (name !== 'briefing' && name !== 'debrief' ? lastFocus[name] : null);
    const restore = key && root.querySelector(key);
    focusEl(restore || root.querySelector('[data-primary]') || root.querySelector('[role="tab"][data-on]') || root.querySelector('.fm-nav'));
    scrollCue();
    hangarViewSync();                                  // the hangar's 3D view lives only while its page is open
    if (!same || name !== 'padsetup') padCancel();
    if (name === 'padsetup' && !padLoop && hasPadSetup()) { padLoop = true; requestAnimationFrame(padTick); }
    startPadPoll(!same); // a new view ignores whatever was held when it opened; a re-render keeps repeats going
  }
  /** A panel whose content runs under its pinned action row shows "more below" until it is scrolled to the end. */
  function scrollCue() {
    const pn = root.querySelector('.fm-panel'); if (!pn) return;
    if (pn.classList.contains('fm-brief') || root.querySelector('.fm-cbrief')) {   // briefings: each column scrolls on its own
      const cols = [...root.querySelectorAll('.fm-bcol, .fm-cbrief')], hint = root.querySelector('.fm-scrollhint');
      const upd = () => {
        let any = false;
        for (const c of cols) { const more = c.scrollHeight - c.clientHeight - c.scrollTop > 6; c.classList.toggle('fm-more', more); any = any || more; }
        if (hint) { hint.classList.toggle('fm-morecue', any); hint.textContent = touchOn() ? (any ? 'More below: swipe up' : 'Swipe to scroll') : any ? 'More below: \u2191\u2193 / right stick' : '\u2191\u2193 / right stick: scroll'; }
      };
      for (const c of cols) c.addEventListener('scroll', upd, { passive: true });
      requestAnimationFrame(upd); upd();
      if (pn.classList.contains('fm-brief')) return;
    }
    const row = pn.querySelector(':scope > .fm-row:last-child'); if (!row) return;
    let cue = row.querySelector('.fm-morecue');
    const upd = () => {
      const more = pn.scrollHeight - pn.clientHeight - pn.scrollTop > 6;
      if (more && !cue) { cue = document.createElement('span'); cue.className = 'fm-morecue'; cue.textContent = touchOn() ? 'More below: swipe up' : 'More below: scroll or arrow keys'; row.appendChild(cue); }
      if (cue) cue.hidden = !more;
    };
    pn.addEventListener('scroll', upd, { passive: true });
    requestAnimationFrame(upd); upd();
  }
  window.addEventListener('resize', () => { const cv = root.querySelector('canvas[data-map]'); if (cv) drawMap(cv, cv.dataset.map); });
  function refresh() { if (api.current) show(api.current, api.data); }
  function hide() { api.current = null; api.data = null; root.classList.remove('fm-open'); root.innerHTML = ''; hangarViewSync(); }
  function focusKey(el) {
    if (el.dataset.key) return `.fm-set[data-key="${el.dataset.key}"]`;
    if (el.dataset.id && el.dataset.act) return `[data-act="${el.dataset.act}"][data-id="${el.dataset.id}"]`;
    if (el.dataset.action && el.dataset.act) return `[data-act="${el.dataset.act}"][data-action="${el.dataset.action}"]`;
    if (el.dataset.act) return `[data-act="${el.dataset.act}"]`;
    return null;
  }
  function focusEl(el) {
    if (!el) return;
    el.focus({ preventScroll: true });
    // the pinned action row is always on screen: scrolling to it would only push the tabs off the top
    const pinned = el.parentElement && el.parentElement.matches('.fm-panel > .fm-row:last-child');
    if (!pinned) el.scrollIntoView?.({ block: 'nearest' });
    const help = root.querySelector('[data-help]:not(.fm-set)');
    if (help) help.textContent = el.dataset.help || '';
  }
  function navItems() { return [...root.querySelectorAll('.fm-nav')]; }
  function move(dx, dy) {
    const items = navItems(); if (!items.length) return;
    const cur = document.activeElement;
    if (!items.includes(cur)) { focusEl(root.querySelector('[data-primary]') || items[0]); return; }
    const r = cur.getBoundingClientRect(), x0 = r.left + r.width / 2, y0 = r.top + r.height / 2;
    let best = null, bs = Infinity;
    for (const it of items) {
      if (it === cur) continue;
      const q = it.getBoundingClientRect(), x = q.left + q.width / 2, y = q.top + q.height / 2;
      const along = (x - x0) * dx + (y - y0) * dy;
      if (along <= 4) continue;
      const across = Math.abs((x - x0) * dy) + Math.abs((y - y0) * dx);
      const sc = along + across * 2.2;
      if (sc < bs) { bs = sc; best = it; }
    }
    if (!best && dy) { // wrap vertically through the list
      const i = items.indexOf(cur); best = items[(i + (dy > 0 ? 1 : -1) + items.length) % items.length];
    }
    if (best) focusEl(best);
  }
  /** Scroll both briefing columns (each clamped), so everything is reachable without a mouse. */
  function scrollBrief(dy) {
    for (const c of root.querySelectorAll('.fm-bcol, .fm-bgrid, .fm-cbrief')) c.scrollBy({ top: dy, behavior: Math.abs(dy) > 100 ? 'smooth' : 'auto' });
  }
  function back() {
    if (api.current === 'pause') { emit('ui:resume'); return; }
    if (padDetectKey) { padCancel(); show('padsetup'); padMsg('Cancelled.'); return; }
    const b = root.querySelector('[data-back]'); if (b) b.click();
  }
  function activate(el) {
    if (!el) el = root.querySelector('[data-primary]');
    if (!el) return;
    if (el.classList.contains('fm-set')) { changeSetting(el.dataset.key, 1); return; }
    el.click();
  }

  // ------------------------------------------------------------ actions
  function act(a, el) {
    switch (a) {
      case 'campaign': show('missions', { map: activeMap() }); break;
      case 'play': show('maps'); break;
      case 'map': {
        const first = el.hasAttribute('data-first') && api.data && api.data.first;
        mapSel = el.dataset.id; packSel = null; show('missions', { map: el.dataset.id });
        if (first) focusEl(root.querySelector(`.fm-card[data-id="${first}"]`));
        break;
      }
      case 'firstrun': show('maps', { first: el.dataset.id || 'm1' }); focusEl(root.querySelector('.fm-mapcard[data-first]') || root.querySelector('.fm-mapcard')); break;
      case 'lwstart': { const mm = el.dataset.map || activeMap(); if (mm !== activeMap()) goMap(mm, 'endless'); else emit('ui:start'); break; }
      case 'endless': emit('ui:start'); break;
      case 'longwatch': show('missions', { map: activeMap(), tab: 'lw' }); break;
      case 'challenges': show('missions', { map: 'valley', tab: 'chal' }); break;
      case 'abortc': { const mm = game.mission && game.mission.def && game.mission.def.map; mapSel = mm || activeMap(); packSel = el.dataset.tab || 'chal'; emit('ui:menu', { menu: 'missions' }); break; }
      case 'races': show('missions', { map: activeMap(), tab: 'race' }); break;
      case 'pack': { const v = el.dataset.id; packSel = /^\d+$/.test(v) ? +v : v; api.data = { map: mapSel, tab: packSel }; show('missions'); focusEl(root.querySelector('[data-act="pack"][data-on]')); break; }
      case 'packlocked': case 'chlocked': {
        const m = root.querySelector('[data-msg]');
        const t = el.dataset.act === 'packlocked' ? ((packList() || []).find(p => String(p.id) === el.dataset.id) || {}).lockText : (challengeList()[0] || {}).lockText;
        if (m) m.textContent = 'Locked: ' + (t || 'not open yet');
        el.classList.remove('fm-shake'); void el.offsetWidth; el.classList.add('fm-shake'); break;
      }
      case 'settings': show('settings'); break;
      case 'controls': bindWait = null; bindMsg = ''; show('controls'); break;
      case 'rebind': bindWait = el.dataset.action; bindMsg = 'Press the new key for ' + (ACTION_NAMES[bindWait] || bindWait) + '. Esc cancels.'; show('controls'); break;
      case 'keyreset': bindWait = null; saveKeys({}); bindMsg = 'All keys are back to the defaults.'; show('controls'); break;
      case 'padsetup': show('padsetup'); break;
      case 'mute': if (game.audio && game.audio.toggleMute) { game.audio.toggleMute(); el.innerHTML = muteLabel(); } break;
      case 'padassign': padAssign(el.dataset.ax); break;
      case 'padinv': { const map = Object.assign({}, (game.settings && game.settings.padMap) || {}), k = el.dataset.ax; if (map[k]) { map[k] = { axis: map[k].axis, invert: !map[k].invert }; savePadMap(map); show('padsetup'); } break; }
      case 'padreset': padCancel(); savePadMap(null); show('padsetup'); padMsg('Back to the standard gamepad mapping.'); break;
      case 'assist': if (game.campaign) { game.campaign.assist = !game.campaign.assist; el.innerHTML = assistLabel(); el.toggleAttribute('data-on', !!game.campaign.assist); } break;
      case 'ctlfull': { ctlFull = !ctlFull; const t = root.querySelector('.fm-ctl'); if (t) t.classList.toggle('fm-ctlfull', ctlFull); el.innerHTML = ctlFull ? 'Fewer controls' : 'Full controls'; break; }
      case 'title': if (game.state === 'paused' || game.state === 'gameover' || game.state === 'debrief') emit('ui:menu', { menu: 'title' }); else show('title'); break;
      case 'missions': show('missions'); break;
      case 'brief': { const id = el.dataset.id, mm = missionMapOf(id); if (mm && mm !== activeMap()) goMap(mm, null, 'briefing:' + id); else show('briefing', { id }); break; }
      case 'locked': { const m = root.querySelector('[data-msg]'); if (m) m.textContent = packSel === 2 ? 'Locked: ' + (((packList() || []).find(p => p.id === 2) || {}).lockText || 'not open yet') : 'Locked: complete mission ' + String(Math.max(1, ((campaignList().find(x => x.id === el.dataset.id) || {}).index || 2) - 1)).padStart(2, '0') + ' first.'; el.classList.remove('fm-shake'); void el.offsetWidth; el.classList.add('fm-shake'); break; }
      case 'launch': emit('ui:launch', { id: el.dataset.id }); break;
      case 'launchlocked': { const m = root.querySelector('[data-msg]'); if (m) m.textContent = lockRule(el.dataset.id) || ''; el.classList.remove('fm-shake'); void el.offsetWidth; el.classList.add('fm-shake'); break; }
      case 'hangar': {
        if (!game.hangar) break;
        show('hangar', el.dataset.from === 'briefing' ? { from: 'briefing', id: el.dataset.id } : { from: 'title' });
        focusEl(root.querySelector('.fm-frame.fm-sel') || root.querySelector('.fm-frame'));
        break;
      }
      case 'frame': if (game.hangar && game.hangar.select(el.dataset.id)) show('hangar', api.data); break;
      case 'framelocked': { const m = root.querySelector('[data-msg]'); if (m) m.textContent = 'Locked: ' + (game.hangar ? game.hangar.unlockRule : ''); el.classList.remove('fm-shake'); void el.offsetWidth; el.classList.add('fm-shake'); break; }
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
    const row = e.target.closest('.fm-set');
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
  // the hangar turntable follows the focused airframe card (keyboard, gamepad, mouse)
  root.addEventListener('focusin', e => { const c = e.target.closest && e.target.closest('.fm-frame'); if (c && api.current === 'hangar' && hangarView) hangarViewSync(c.dataset.id); });
  root.addEventListener('mouseover', e => {
    const n = e.target.closest('.fm-nav');
    if (n && n !== document.activeElement) focusEl(n);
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
    if ((k === 'ArrowUp' || k === 'ArrowDown' || k === 'PageUp' || k === 'PageDown') && api.current === 'briefing') scrollBrief((k === 'ArrowUp' || k === 'PageUp' ? -1 : 1) * (k.startsWith('Page') ? 260 : 70));
    else if (k === 'ArrowUp') move(0, -1);
    else if (k === 'ArrowDown') move(0, 1);
    else if (k === 'ArrowLeft' || k === 'ArrowRight') {
      const d = k === 'ArrowLeft' ? -1 : 1;
      if (inRoot && f.classList.contains('fm-set')) changeSetting(f.dataset.key, d); else move(d, 0);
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
    const now2 = [b(0), b(1), b(12), b(13), b(14), b(15)];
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
    if (api.current === 'briefing' && Math.abs(ry) > 0.25) scrollBrief(ry * 900 * dt);
    if (dir && dir !== holdDir) { holdDir = dir; holdT = 0.42; step(dir); }
    else if (dir) { holdT -= dt; if (holdT <= 0) { holdT = 0.12; step(dir); } }
    else holdDir = 0;
    if (now2[0] && !prev[0]) aArmed = true;
    if (prev[0] && !now2[0] && aArmed) aArmed = false, activate(root.contains(document.activeElement) ? document.activeElement : null);
    if (now2[1] && !prev[1]) back();
    prev = now2;
  }
  function step(dir) {
    const f = document.activeElement, set = f && root.contains(f) && f.classList.contains('fm-set');
    if ((dir === 1 || dir === 2) && api.current === 'briefing') scrollBrief(dir === 1 ? -70 : 70);
    else if (dir === 1) move(0, -1); else if (dir === 2) move(0, 1);
    else if (set) changeSetting(f.dataset.key, dir === 3 ? -1 : 1);
    else move(dir === 3 ? -1 : 1, 0);
  }

  return api;
}
