// DOM menus: title, missions, briefing, pause, debrief, gameover, settings.
// Styling lives in ui.css; colours come from game.theme.hud via CSS variables. In the OSD look (theme B)
// the menus read as a ground-station / goggle menu over the feed: mono caps, hard edges, one cursor row.
// Navigation: mouse, keyboard (arrows move, Enter / Space select, Esc back, Left / Right change a setting)
// and gamepad (D-pad / left stick move, A select on release, B back), polled only while a menu is open.
import { LAYOUT } from '../world/layout.js';
import { heightAt, RIVER, LAKE, GORGE, lakeField, WATER_LEVEL } from '../world/terrain.js';
import { MISSIONS, missionById } from '../missions/missions.js';

const THEMES = [['A', 'Sunrise'], ['B', 'Analog feed'], ['C', 'Toon'], ['D', 'Neon']];
const FALLBACK = {
  col: '#ffffff', enemy: '#ff5a4a', accent: '#ffd24a', warn: '#ffb020',
  font: '"Segoe UI", system-ui, sans-serif', weight: 600, lw: 1.5, glow: 0, outline: null, osd: false,
  panel: 'rgba(20,30,40,.35)',
};
const BEST_KEY = 'fpv-interceptor-best';
const TYPE_NAMES = { scout: 'Scout', kamikaze: 'Kamikaze', bomber: 'Bomber', splitter: 'Splitter', swarmlet: 'Swarmlet', carrier: 'Carrier', carrierPod: 'Pod', jammer: 'Jammer', hunter: 'Hunter', courier: 'Courier', heavy: 'Heavy' };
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
const MAP_ROUTES = { m3: ['convoy'], m6: ['gorge', 'river'] };
const MEDALS = ['bronze', 'silver', 'gold'];

// control reminder rows: [action, keyboard (html), gamepad]
const KEYS = [
  ['Arm motors', '<kbd>Enter</kbd>', 'A'],
  ['Lift off / climb', '<kbd>Space</kbd>', 'RT / A'],
  ['Steer', '<kbd>Mouse</kbd>', 'Right stick'],
  ['Forward / brake', '<kbd>W</kbd><kbd>S</kbd>', 'Left stick'],
  ['Strafe', '<kbd>A</kbd><kbd>D</kbd>', 'Left stick X'],
  ['Descend', '<kbd>Ctrl</kbd> / <kbd>C</kbd>', 'B / LB'],
  ['Boost', '<kbd>Shift</kbd>', 'X'],
  ['Deploy pad', '<kbd>1</kbd><kbd>2</kbd><kbd>3</kbd>', 'D-pad'],
  ['Self-destruct', 'hold <kbd>R</kbd>', 'hold Y'],
  ['Pause', '<kbd>Esc</kbd>', 'Start'],
];

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function fmt(n) { return Math.round(n || 0).toLocaleString('en-US'); }
function clock(t) { t = Math.max(0, Math.round(t || 0)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); }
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
  function campaignList() {
    let list = null;
    try { list = game.campaign && game.campaign.list ? game.campaign.list() : null; } catch (e) { list = null; }
    if (!list || !list.length) list = MISSIONS.map((m, i) => ({ id: m.id, index: m.index, name: m.name, tagline: m.tagline, unlocked: i === 0, medal: null, best: 0, done: false }));
    return list;
  }
  function themeId() { return (game.theme && game.theme.id) || window.__themeId || 'A'; }
  function setting(k, d) { const s = game.settings; return s && s[k] !== undefined ? s[k] : d; }
  function medal(m, big) {
    if (!m) return `<span class="fm-medal fm-none${big ? ' fm-bigmedal' : ''}" title="No medal">-</span>`;
    return `<span class="fm-medal fm-${m}${big ? ' fm-bigmedal' : ''}" title="${esc(m)}">${esc(m[0].toUpperCase())}</span>`;
  }
  const btn = (label, act, extra = '') => `<button class="fm-btn fm-nav" data-act="${act}" ${extra}>${label}</button>`;

  function header(left, right) {
    return `<div class="fm-bar"><span>${left}</span><span>${right || ''}</span></div>`;
  }
  function hints(back) {
    return `<div class="fm-hints"><span><b>&uarr;&darr;&larr;&rarr;</b> move</span><span><b>ENTER</b> / <b>A</b> select</span>${back ? `<span><b>ESC</b> / <b>B</b> ${back}</span>` : ''}</div>`;
  }
  function controlsTable(kind, rows = KEYS) {
    let h = `<table class="fm-controls"><caption>${kind === 'pad' ? 'Gamepad' : 'Keyboard + mouse'}</caption>`;
    for (const r of rows) h += `<tr><td>${r[0]}</td><td>${kind === 'pad' ? esc(r[2]) : r[1]}</td></tr>`;
    return h + '</table>';
  }

  function controlsCompact(rows) {
    let h = '<table class="fm-controls fm-ctl"><caption>Controls <span>keyboard + mouse / gamepad</span></caption>';
    for (const r of rows) h += `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${esc(r[2])}</td></tr>`;
    return h + '</table>';
  }

  // ------------------------------------------------------------ views
  const views = {
    title() {
      const list = campaignList();
      const done = list.filter(m => m.done).length, medals = list.filter(m => m.medal).length;
      const next = list.find(m => m.unlocked && !m.done) || list[0];
      return `${header('INTERCEPTOR GROUND STATION', 'LINK STANDBY')}
      <div class="fm-panel fm-title">
        <p class="fm-kicker">Valley defence // interceptor drone</p>
        <h1 class="fm-h1">FPV <em>Interceptor</em></h1>
        <p class="fm-premise">Hostile drones are raiding a quiet mountain valley. You fly a first-person interceptor: take off from a launch pad, hunt them down and <b>ram</b> them out of the sky before they reach what you defend. Land back on a pad to recharge.</p>
        <nav class="fm-menu">
          ${btn(`Campaign <small>${done}/${list.length} complete${next ? ' - next: ' + esc(next.name) : ''}</small>`, 'campaign', 'data-primary')}
          ${btn('Long Watch <small>endless waves, all three sites</small>', 'endless')}
          ${btn('Settings <small>flight mode, controls, sound, look</small>', 'settings')}
        </nav>
        <div class="fm-row fm-foot">
          <div class="fm-best"><b>${fmt(bestScore())}</b><span>Long Watch best</span></div>
          <div class="fm-best"><b>${medals}/${list.length}</b><span>Medals</span></div>
        </div>
      </div>${hints()}`;
    },

    missions() {
      const list = campaignList();
      let cards = '';
      for (const m of list) {
        const lock = !m.unlocked;
        cards += `<button class="fm-card fm-nav${lock ? ' fm-locked' : ''}${m.done ? ' fm-done' : ''}" data-act="${lock ? 'locked' : 'brief'}" data-id="${esc(m.id)}" ${lock ? 'aria-disabled="true"' : ''}>
          <span class="fm-num">${String(m.index || '').padStart(2, '0')}</span>
          <span class="fm-cname">${esc(m.name)}</span>
          <span class="fm-tag">${esc(lock ? 'Complete mission ' + String((m.index || 1) - 1).padStart(2, '0') + ' to unlock' : m.tagline || '')}</span>
          <span class="fm-cfoot">${lock ? '<span class="fm-lock">LOCKED</span>' : medal(m.medal) + `<span class="fm-cbest">${m.best ? 'BEST ' + fmt(m.best) : m.done ? 'DONE' : 'NEW'}</span>`}</span>
        </button>`;
      }
      return `${header('CAMPAIGN // SELECT MISSION', 'MISSIONS ' + list.filter(m => m.done).length + '/' + list.length)}
      <div class="fm-panel fm-wide">
        <div class="fm-cards">${cards}</div>
        <div class="fm-row">${btn('Back', 'title', 'data-back')}<span class="fm-hint" data-msg></span></div>
      </div>${hints('back')}`;
    },

    briefing(data) {
      const id = (data && data.id) || 'm1';
      const d = missionById(id) || {};
      const launch = padById((d.pads || [])[0]);
      const cond = CONDITIONS[d.conditions] || [d.conditions || 'Day', ''];
      const paras = d.briefing && d.briefing.length ? d.briefing
        : [d.tagline ? d.tagline + '.' : '', 'Arm on the pad, lift off and follow the objective markers. Ram hostiles at speed: slow bumps damage you. Land on a pad to recharge.'];
      const objs = d.objectives || [];
      let objH = '';
      for (const o of objs) objH += `<li class="${o.kind === 'bonus' ? 'fm-bonus' : ''}">${o.kind === 'bonus' ? '<i>Bonus</i> ' : ''}${esc(o.text)}</li>`;
      if (!objH) objH = '<li>Objectives are given over the radio once you are airborne.</li>';
      const sites = (d.sites || []).map(s => (LAYOUT.sites[s] && LAYOUT.sites[s].name) || s).join(', ');
      const rows = [
        ['Conditions', esc(cond[0]) + (cond[1] ? ` <small>${esc(cond[1])}</small>` : '')],
        ['Launch', launch ? esc(launch.name) + ` <small>${esc(launch.label || '')}</small>` : '-'],
        (d.pads || []).length > 1 ? ['Pads', (d.pads || []).map(p => esc((padById(p) || {}).name || p)).join(' / ')] : null,
        sites ? ['Defend', esc(sites)] : null,
        d.airframes != null && d.airframes !== Infinity ? ['Airframes', String(d.airframes)] : null,
        d.par && d.par.time ? ['Par time', clock(d.par.time)] : null,
      ].filter(Boolean);
      const brief = paras.filter(Boolean).map(p => `<p>${esc(p)}</p>`).join('');
      const ctl = KEYS.slice(0, 8);
      return `${header('BRIEFING // MISSION ' + String(d.index || '').padStart(2, '0'), esc(cond[0]).toUpperCase())}
      <div class="fm-panel fm-wide fm-brief"><div class="fm-bgrid">
        <div class="fm-bcol">
          <p class="fm-kicker">Mission ${esc(d.index || '')}</p>
          <h1 class="fm-big">${esc(d.name || id)}</h1>
          <div class="fm-btext">${brief}</div>
          <table class="fm-facts">${rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('')}</table>
          ${d.medals ? `<div class="fm-medals"><span>Medals</span>${MEDALS.map(k => d.medals[k] != null ? `<b>${medal(k)} ${fmt(d.medals[k])}</b>` : '').join('')}</div>` : ''}
          <h3 class="fm-h3">Objectives</h3>
          <ul class="fm-objs">${objH}</ul>
        </div>
        <div class="fm-bcol fm-mapcol">
          <canvas class="fm-map" width="560" height="560" data-map="${esc(id)}"></canvas>
          <div class="fm-legend"><span><i class="lg-pad lg-launch"></i>Launch pad</span><span><i class="lg-pad"></i>Pad</span><span><i class="lg-site lg-def"></i>Defend</span><span><i class="lg-water"></i>River / lake</span></div>
          ${controlsCompact(ctl)}
        </div></div>
        <div class="fm-row fm-span">${btn('Launch', 'launch', `data-primary data-id="${esc(id)}"`)}${btn('Back', 'missions', 'data-back')}<span class="fm-hint">You start on the ground: arm, then throttle up</span></div>
      </div>${hints('back')}`;
    },

    pause() {
      const m = game.mission, d = m && m.def, camp = game.mode === 'campaign' && d && d.id !== 'endless';
      let objs = '';
      for (const o of (m && m.objectives) || []) {
        if (!o || o.state === 'hidden') continue;
        objs += `<li class="fm-o-${esc(o.state)}${o.kind === 'bonus' ? ' fm-bonus' : ''}"><span class="fm-ostate">${o.state === 'done' ? 'DONE' : o.state === 'failed' ? 'FAILED' : o.count ? esc(o.count) : o.progress != null ? pct(o.progress) + '%' : ''}</span>${o.kind === 'bonus' ? '<i>Bonus</i> ' : ''}${esc(o.text)}</li>`;
      }
      return `${header('LINK ON HOLD', camp ? 'M' + esc(d.index) + ' ' + esc(d.name).toUpperCase() : 'LONG WATCH')}
      <div class="fm-panel fm-narrow">
        <p class="fm-kicker">${camp ? esc(d.name) : 'Long Watch'}${m && m.phase && m.phase.name ? ' // ' + esc(m.phase.name) : ''}</p>
        <h1 class="fm-big">Paused</h1>
        ${objs ? `<h3 class="fm-h3">Objectives</h3><ul class="fm-objs fm-live">${objs}</ul>` : ''}
        <nav class="fm-menu">
          ${btn('Resume', 'resume', 'data-primary')}
          ${btn('Restart', 'retry')}
          ${btn('Settings', 'settings')}
          ${btn(camp ? 'Abort to missions' : 'Quit to title', camp ? 'abort' : 'title')}
        </nav>
      </div>${hints('resume')}`;
    },

    debrief(data) {
      const r = (data && data.result) || {};
      const d = missionById(r.missionId) || {};
      const ok = !!r.success, st = r.stats || {};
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
      const timeStr = clock(r.time) + (par ? ` <small>par ${clock(par)}</small>` : '');
      const under = par && r.time != null && r.time <= par;
      const medalNext = d.medals ? MEDALS.find(k => d.medals[k] != null && (r.score || 0) < d.medals[k]) : null;
      return `${header('DEBRIEF // MISSION ' + String(d.index || '').padStart(2, '0'), ok ? 'MISSION COMPLETE' : 'MISSION FAILED')}
      <div class="fm-panel fm-wide fm-debrief">
        <div class="fm-dhead">
          ${medal(r.medal, true)}
          <div>
            <p class="fm-kicker">${esc(d.name || r.missionId || 'Mission')}</p>
            <h1 class="fm-big${ok ? '' : ' fm-bad'}">${ok ? 'Mission complete' : 'Mission failed'}</h1>
            <p class="fm-sub">${ok ? (r.medal ? esc(r.medal[0].toUpperCase() + r.medal.slice(1)) + ' medal' : 'No medal this time') + (medalNext && d.medals ? ` - ${fmt(d.medals[medalNext])} for ${medalNext}` : '') : esc(r.reason || 'The mission could not be completed')}</p>
          </div>
        </div>
        <div class="fm-stats">
          <div class="fm-stat fm-hi"><b>${fmt(r.score)}</b><span>Score</span></div>
          <div class="fm-stat"><b>${timeStr}</b><span>Time${par ? (under ? ' - under par' : ' - over par') : ''}</span></div>
          <div class="fm-stat"><b>${fmt(total)}</b><span>Drones downed</span></div>
          <div class="fm-stat"><b>${fmt(st.rams)}</b><span>Rams${st.boostedRams ? ' (' + fmt(st.boostedRams) + ' boosted)' : ''}</span></div>
          <div class="fm-stat"><b>${fmt(st.lostDrones)}</b><span>Airframes lost</span></div>
        </div>
        <div class="fm-dcols">
          <div>${objs ? `<h3 class="fm-h3">Objectives</h3><ul class="fm-objs">${objs}</ul>` : ''}</div>
          <div>${integ ? `<h3 class="fm-h3">Site integrity</h3>${integ}` : ''}
            ${skills ? `<h3 class="fm-h3">Skill bonuses</h3><div class="fm-kills">${skills}</div>` : ''}
            ${kills ? `<h3 class="fm-h3">Kills</h3><div class="fm-kills">${kills}</div>` : ''}</div>
        </div>
        <div class="fm-row">
          ${data && data.next ? btn('Next mission', 'next', 'data-primary') : ''}
          ${btn('Retry', 'retry', data && data.next ? '' : 'data-primary')}
          ${btn('Missions', 'abort', 'data-back')}
        </div>
      </div>${hints('missions')}`;
    },

    gameover(data) {
      data = data || {};
      const st = data.stats || {};
      const score = st.score != null ? st.score : (game.systems && game.systems.score ? game.systems.score.score : 0);
      const best = Math.max(st.best || 0, bestScore(), score || 0);
      const reasons = { plant: LAYOUT.sites.plant.name, village: LAYOUT.sites.village.name };
      const reason = data.reason ? (reasons[data.reason] ? reasons[data.reason] + ' has fallen' : String(data.reason)) : 'The valley has fallen';
      const by = st.byType || st.kills || {};
      let kills = '', total = 0;
      for (const k in by) { if (typeof by[k] !== 'number') continue; total += by[k]; kills += `<span><i>${esc(TYPE_NAMES[k] || k)}</i>${by[k]}</span>`; }
      const newBest = score > 0 && score >= best;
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
        <div class="fm-row">${btn('Restart', 'restart', 'data-primary')}${btn('Title', 'title', 'data-back')}</div>
      </div>${hints('title')}`;
    },

    settings() {
      const rows = SETTINGS.map(s => settingRow(s)).join('');
      return `${header('SETTINGS', game.state === 'paused' ? 'LINK ON HOLD' : 'GROUND STATION')}
      <div class="fm-panel fm-narrow fm-settings" style="width:min(700px,94vw)">
        <h1 class="fm-big">Settings</h1>
        <div class="fm-setlist">${rows}</div>
        <p class="fm-sub fm-sethelp" data-help></p>
        <div class="fm-row">${btn('Done', 'back', 'data-back')}</div>
      </div>${hints('back')}`;
    },
  };

  // ------------------------------------------------------------ settings model
  const SETTINGS = [
    { key: 'flightMode', label: 'Flight mode', opts: [['angle', 'Angle'], ['acro', 'Acro']], help: 'Angle: the drone levels itself and follows where you point (mouse friendly). Acro: rate mode, no self-levelling (sticks).' },
    { key: 'sensitivity', label: 'Mouse sensitivity', min: 0.2, max: 3, step: 0.1, def: 1, show: v => v.toFixed(1) + 'x', help: 'How far the view turns per mouse movement.' },
    { key: 'invertY', label: 'Invert Y', opts: [[false, 'Off'], [true, 'On']], help: 'Push forward to pitch up.' },
    { key: 'rates', label: 'Rates', min: 0.5, max: 2, step: 0.1, def: 1, show: v => v.toFixed(1) + 'x', help: 'Maximum rotation rate in acro mode.' },
    { key: 'expo', label: 'Stick expo', min: 0, max: 1, step: 0.05, def: 0.3, show: v => Math.round(v * 100) + '%', help: 'Softens the sticks around centre for fine aiming.' },
    { key: 'uptilt', label: 'Camera uptilt', min: 0, max: 45, step: 1, def: 25, show: v => Math.round(v) + '°', help: 'Camera angle on the airframe: more uptilt suits fast forward flight.' },
    { key: 'rigidCam', label: 'Camera mount', opts: [[false, 'Soft'], [true, 'Rigid']], help: 'Rigid: the view is locked to the airframe, like a real hard-mounted FPV camera.' },
    { key: 'assist', label: 'Aim assist', min: 0, max: 1, step: 0.1, def: 1, show: v => Math.round(v * 100) + '%', help: 'Nudges you toward the target you are lined up on.' },
    { key: 'hudLadder', label: 'HUD pitch ladder', opts: [[false, 'Off'], [true, 'On']], help: 'Off: a plain goggle horizon line and numbers. On: pitch ladder and speed / altitude tapes.' },
    { key: 'volume', label: 'Volume', min: 0, max: 1, step: 0.05, def: 0.8, show: v => Math.round(v * 100) + '%', help: 'Master volume.' },
    { key: 'quality', label: 'Graphics quality', opts: [['high', 'High'], ['low', 'Low']], help: 'Low trades detail and shadows for frame rate.' },
    { key: 'look', label: 'Look', opts: THEMES.map(t => [t[0], t[0] + ' ' + t[1]]), help: 'Art style. B is the analog FPV goggle feed.' },
  ];
  function settingValue(s) {
    if (s.key === 'look') return themeId();
    if (s.key === 'volume') return setting('volume', game.audio && typeof game.audio.volume === 'number' ? game.audio.volume : 0.8);
    return setting(s.key, s.opts ? s.opts[0][0] : s.def);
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
    return `<div class="fm-set fm-nav" tabindex="0" data-key="${s.key}" data-help="${esc(s.help || '')}"><span class="fm-slabel">${esc(s.label)}</span>${val}</div>`;
  }
  function changeSetting(key, dir, absolute) {
    const s = SETTINGS.find(x => x.key === key); if (!s) return;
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
    const ctx = cv.getContext('2d'), S = cv.width;
    const P = (x, z) => [(x + EXT) / (EXT * 2) * S, (z + EXT) / (EXT * 2) * S];
    const ink = osd ? '#f4f4f4' : '#ffffff', hot = osd ? '#f04c3c' : (hud().enemy || '#ff5a4a'), acc = osd ? '#f4f4f4' : (hud().accent || '#ffd24a');
    const mono = osd ? '700 15px Consolas, "Courier New", monospace' : '600 15px "Segoe UI", system-ui, sans-serif';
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
    for (let a = 0; a <= 64; a++) {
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
    // routes for this mission (from the world when it is built)
    const routes = (d.mapRoutes || MAP_ROUTES[id] || []);
    for (const rn of routes) {
      const r = game.world && game.world.routes && game.world.routes[rn];
      if (!r || !r.length) continue;
      ctx.strokeStyle = rn === 'convoy' ? acc : hot; ctx.lineWidth = 2.5; ctx.setLineDash([10, 6]);
      ctx.beginPath(); r.forEach((p, i) => { const [x, y] = P(p.x, p.z); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }); ctx.stroke();
      ctx.setLineDash([]);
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
    const label = (str, x, y, c, al = 'left') => {
      ctx.textAlign = al;
      const w = ctx.measureText(str).width, h = 16;
      let x0 = al === 'center' ? x - w / 2 : al === 'right' ? x - w : x;
      // nudge down / up until it does not overlap a label already placed
      for (let k = 0; k < 8; k++) {
        const hit = placed.some(r => x0 < r[0] + r[2] && x0 + w > r[0] && y - h / 2 < r[1] + r[3] && y + h / 2 > r[1]);
        if (!hit) break;
        y += (k % 2 ? -1 : 1) * h * (k + 1);
      }
      x0 = Math.max(2, Math.min(S - w - 2, x0));
      placed.push([x0, y - h / 2, w, h]);
      ctx.textAlign = 'left'; ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,.9)'; ctx.strokeText(str, x0, y); ctx.fillStyle = c; ctx.fillText(str, x0, y);
    };
    const defend = d.sites || [];
    // pads (labels first: the launch pad label gets the best spot)
    const mp = d.pads || [];
    for (const p of allPads()) {
      const i = mp.indexOf(p.id); if (i < 0) continue;
      const [x, y] = P(p.x, p.z), launch = i === 0, r = launch ? 9 : 7;
      ctx.fillStyle = launch ? ink : 'rgba(0,0,0,.6)'; ctx.strokeStyle = ink; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.rect(x - r, y - r, r * 2, r * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = launch ? '#000' : ink; ctx.textAlign = 'center'; ctx.font = mono.replace('15px', '12px'); ctx.fillText('H', x, y + 1); ctx.font = mono;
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
      label((osd ? s.name.toUpperCase() : s.name), x, y - r - 10, def ? hot : 'rgba(255,255,255,.8)', 'center');
    }
    // other landmarks
    label(osd ? 'KESTREL GAP' : 'Kestrel Gap', P(700, -720)[0] + 22, P(700, -720)[1], 'rgba(255,255,255,.85)');
    label(osd ? 'LAKE MARROW' : 'Lake Marrow', P(LAKE.x, LAKE.z)[0], P(LAKE.x, LAKE.z)[1] + 46, 'rgba(255,255,255,.85)', 'center');
    // north + scale
    label('N', S - 22, 22, ink, 'center');
    ctx.strokeStyle = ink; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(S - 22, 52); ctx.lineTo(S - 22, 34); ctx.moveTo(S - 28, 40); ctx.lineTo(S - 22, 33); ctx.lineTo(S - 16, 40); ctx.stroke();
    const km = 500 / (EXT * 2) * S;
    ctx.beginPath(); ctx.moveTo(16, S - 18); ctx.lineTo(16 + km, S - 18); ctx.moveTo(16, S - 24); ctx.lineTo(16, S - 12); ctx.moveTo(16 + km, S - 24); ctx.lineTo(16 + km, S - 12); ctx.stroke();
    label(osd ? '500M' : '500 m', 16 + km + 8, S - 18, ink);
    ctx.restore();
  }

  // ------------------------------------------------------------ show / hide / focus
  function show(name, data) {
    if (!views[name]) return;
    applyTheme();
    const same = api.current === name;
    const prevFocus = same && document.activeElement && root.contains(document.activeElement) ? focusKey(document.activeElement) : null;
    if (same && (data === undefined || (name === 'briefing' && !(data && data.id)) || name === 'settings' || name === 'title' || name === 'missions')) data = api.data;
    api.current = name; api.data = data;
    root.innerHTML = views[name](data);
    root.dataset.view = name;
    root.classList.add('fm-open');
    const cv = root.querySelector('canvas[data-map]'); if (cv) drawMap(cv, cv.dataset.map);
    const restore = prevFocus && root.querySelector(prevFocus);
    focusEl(restore || root.querySelector('[data-primary]') || root.querySelector('.fm-nav'));
    startPadPoll();
  }
  function refresh() { if (api.current) show(api.current, api.data); }
  function hide() { api.current = null; api.data = null; root.classList.remove('fm-open'); root.innerHTML = ''; }
  function focusKey(el) {
    if (el.dataset.key) return `.fm-set[data-key="${el.dataset.key}"]`;
    if (el.dataset.id && el.dataset.act) return `[data-act="${el.dataset.act}"][data-id="${el.dataset.id}"]`;
    if (el.dataset.act) return `[data-act="${el.dataset.act}"]`;
    return null;
  }
  function focusEl(el) {
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: 'nearest' });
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
  function back() {
    if (api.current === 'pause') { emit('ui:resume'); return; }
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
      case 'campaign': show('missions'); break;
      case 'endless': emit('ui:start'); break;
      case 'settings': show('settings'); break;
      case 'title': if (game.state === 'paused' || game.state === 'gameover' || game.state === 'debrief') emit('ui:menu', { menu: 'title' }); else show('title'); break;
      case 'missions': show('missions'); break;
      case 'brief': show('briefing', { id: el.dataset.id }); break;
      case 'locked': { const m = root.querySelector('[data-msg]'); if (m) m.textContent = 'Locked: finish the mission before it first.'; el.classList.remove('fm-shake'); void el.offsetWidth; el.classList.add('fm-shake'); break; }
      case 'launch': emit('ui:launch', { id: el.dataset.id }); break;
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
  root.addEventListener('mouseover', e => {
    const n = e.target.closest('.fm-nav');
    if (n && n !== document.activeElement) focusEl(n);
  });

  // keyboard: capture phase so game input never sees menu keys (Enter must not arm the drone on launch)
  window.addEventListener('keydown', e => {
    if (!api.current) return;
    const k = e.key, f = document.activeElement;
    const inRoot = f && root.contains(f);
    let handled = true;
    if (k === 'ArrowUp') move(0, -1);
    else if (k === 'ArrowDown') move(0, 1);
    else if (k === 'ArrowLeft' || k === 'ArrowRight') {
      const d = k === 'ArrowLeft' ? -1 : 1;
      if (inRoot && f.classList.contains('fm-set')) changeSetting(f.dataset.key, d); else move(d, 0);
    } else if (k === 'Enter' || k === ' ' || e.code === 'Space') { if (!e.repeat) activate(inRoot ? f : null); }
    else if (k === 'Escape' || k === 'Backspace') {
      if (api.current === 'pause' && k === 'Escape') handled = false; // main resumes on its pause key
      else if (!e.repeat) back();
    } else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  window.addEventListener('keyup', e => {
    if (api.current && (e.code === 'Space' || e.key === 'Enter' || e.key.startsWith('Arrow'))) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  // gamepad: polled only while a menu is open. A acts on release so the press never reaches the game.
  let polling = false, prev = [], holdDir = 0, holdT = 0, lastT = 0;
  function startPadPoll() {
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
    if (!prev) { prev = now2; return; } // ignore buttons already held when the menu opened
    const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
    let dir = now2[2] ? 1 : now2[3] ? 2 : now2[4] ? 3 : now2[5] ? 4 : 0;
    if (!dir) dir = ay < -0.6 ? 1 : ay > 0.6 ? 2 : ax < -0.6 ? 3 : ax > 0.6 ? 4 : 0;
    if (dir && dir !== holdDir) { holdDir = dir; holdT = 0.42; step(dir); }
    else if (dir) { holdT -= dt; if (holdT <= 0) { holdT = 0.12; step(dir); } }
    else holdDir = 0;
    if (prev[0] && !now2[0]) activate(root.contains(document.activeElement) ? document.activeElement : null);
    if (now2[1] && !prev[1]) back();
    prev = now2;
  }
  function step(dir) {
    const f = document.activeElement, set = f && root.contains(f) && f.classList.contains('fm-set');
    if (dir === 1) move(0, -1); else if (dir === 2) move(0, 1);
    else if (set) changeSetting(f.dataset.key, dir === 3 ? -1 : 1);
    else move(dir === 3 ? -1 : 1, 0);
  }

  return api;
}
