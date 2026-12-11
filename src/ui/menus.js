// DOM menus: title, pause, gameover. Styling lives in ui.css; colours come from game.theme.hud via CSS variables.
const THEMES = [['A', 'Sunrise'], ['B', 'Analog'], ['C', 'Toon'], ['D', 'Neon']];
const FALLBACK = {
  col: '#ffffff', enemy: '#ff5a4a', accent: '#ffd24a', warn: '#ffb020',
  font: '"Segoe UI", system-ui, sans-serif', weight: 600, lw: 1.5, glow: 0, outline: null, osd: false,
  panel: 'rgba(20,30,40,.35)',
};
const BEST_KEY = 'fpv-interceptor-best';
const VOL_KEY = 'fpv-interceptor-volume';
const TYPE_NAMES = { scout: 'Scout', kamikaze: 'Kamikaze', bomber: 'Bomber', splitter: 'Splitter', swarmlet: 'Swarmlet', carrier: 'Carrier', carrierPod: 'Pod' };

const KEYS = [
  ['Steer', '<kbd>Mouse</kbd>', 'Right stick'],
  ['Throttle / brake', '<kbd>W</kbd><kbd>S</kbd>', 'Left stick Y / RT LT'],
  ['Strafe', '<kbd>A</kbd><kbd>D</kbd>', 'Left stick X'],
  ['Climb / descend', '<kbd>Space</kbd><kbd>Ctrl</kbd>', 'A / B, bumpers'],
  ['Boost', '<kbd>Shift</kbd>', 'RT full / X'],
  ['Redeploy pad', '<kbd>1</kbd><kbd>2</kbd><kbd>3</kbd>', 'D-pad'],
  ['Self-destruct', 'hold <kbd>R</kbd>', 'hold Y'],
  ['Pause', '<kbd>Esc</kbd> / <kbd>P</kbd>', 'Start'],
];

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function fmt(n) { return Math.round(n || 0).toLocaleString('en-US'); }
function clock(t) { t = Math.max(0, Math.round(t || 0)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); }

export function createMenus(game) {
  // stylesheet
  if (!document.querySelector('link[data-fpv-ui]')) {
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.href = new URL('./ui.css', import.meta.url).href; link.setAttribute('data-fpv-ui', '1');
    document.head.appendChild(link);
  }
  const root = document.createElement('div');
  root.className = 'fm-root';
  document.body.appendChild(root);

  const api = { show, hide, current: null, root };
  const emit = (n, p) => { if (game.events) game.events.emit(n, p || {}); };

  function applyTheme() {
    const t = (game.theme && game.theme.hud) || FALLBACK;
    const g = k => (t[k] !== undefined ? t[k] : FALLBACK[k]);
    const s = root.style;
    s.setProperty('--col', g('col')); s.setProperty('--enemy', g('enemy')); s.setProperty('--accent', g('accent')); s.setProperty('--warn', g('warn'));
    s.setProperty('--font', g('font')); s.setProperty('--weight', g('weight'));
    s.setProperty('--lw', Math.max(1.5, g('lw') * 1.2) + 'px');
    s.setProperty('--panel', g('panel') === FALLBACK.panel ? 'rgba(12,18,26,.62)' : g('panel'));
    s.setProperty('--glow', g('glow') ? `0 0 ${g('glow')}px ${g('col')}` : '0 0 0 transparent');
    s.setProperty('--ink', g('outline') || 'transparent');
    root.classList.toggle('fm-ink', !!g('outline'));
    root.classList.toggle('fm-osd', !!g('osd'));
  }

  function bestScore() {
    const sc = game.systems && game.systems.score;
    let b = sc && sc.best ? sc.best : 0;
    try { b = Math.max(b, Number(localStorage.getItem(BEST_KEY)) || 0); } catch (e) { /* ignore */ }
    return b;
  }

  function themeSelector() {
    const cur = (game.theme && game.theme.id) || window.__themeId || 'A';
    let h = '<div class="fm-themes"><span>Art theme</span>';
    for (const [id, name] of THEMES) h += `<button class="fm-theme${id === cur ? ' fm-on' : ''}" data-theme="${id}" title="${name}">${id}</button>`;
    return h + `<span class="fm-themename">${esc((THEMES.find(t => t[0] === cur) || [])[1] || '')}</span></div>`;
  }

  function controlsTable(kind) {
    const idx = kind === 'pad' ? 2 : 1;
    let h = `<table class="fm-controls"><caption>${kind === 'pad' ? 'Gamepad' : 'Keyboard + mouse'}</caption>`;
    for (const r of KEYS) h += `<tr><td>${r[0]}</td><td>${kind === 'pad' ? esc(r[2]) : r[1]}</td></tr>`;
    return h + '</table>';
  }

  function volumeValue() {
    if (game.audio && typeof game.audio.volume === 'number') return game.audio.volume;
    try { const v = localStorage.getItem(VOL_KEY); if (v != null) return Number(v); } catch (e) { /* ignore */ }
    return 0.7;
  }

  const views = {
    title() {
      const best = bestScore();
      return `<div class="fm-panel">
        <p class="fm-kicker">Valley defence // interceptor drone</p>
        <h1 class="fm-h1">FPV <em>Interceptor</em></h1>
        <p class="fm-premise">Hostile drones are inbound on a quiet mountain valley. Fly the interceptor, ram them out of the sky before they reach the village, the power station and the relay mast. When the drone dies, redeploy and keep going. Time is your only resource.</p>
        <div class="fm-cols">${controlsTable('kb')}${controlsTable('pad')}</div>
        <div class="fm-row">
          <button class="fm-btn fm-primary" data-act="start">Start</button>
          <span class="fm-hint">Enter / Space</span>
          <div class="fm-best"><b>${fmt(best)}</b><span>Best score</span></div>
        </div>
        ${themeSelector()}
      </div>`;
    },
    pause() {
      return `<div class="fm-panel fm-narrow">
        <p class="fm-kicker">Link on hold</p>
        <h1 class="fm-big">Paused</h1>
        <div class="fm-slider"><span>Volume</span><input type="range" min="0" max="1" step="0.01" value="${volumeValue()}" data-vol><output data-volout>${Math.round(volumeValue() * 100)}</output></div>
        <div class="fm-row"><button class="fm-btn fm-primary" data-act="resume">Resume</button><button class="fm-btn" data-act="restart">Restart</button><span class="fm-hint">Enter / Space</span></div>
        <div class="fm-cols" style="margin-top:24px">${controlsTable('kb')}${controlsTable('pad')}</div>
      </div>`;
    },
    gameover(data) {
      data = data || {};
      const st = data.stats || {};
      const score = st.score != null ? st.score : (game.systems && game.systems.score ? game.systems.score.score : 0);
      const best = Math.max(st.best || 0, bestScore(), score || 0);
      const sites = (game.world && game.world.layout && game.world.layout.sites) || {};
      const reasons = { plant: (sites.plant && sites.plant.name) || 'The power station', village: (sites.village && sites.village.name) || 'The village' };
      const reason = data.reason ? (reasons[data.reason] ? reasons[data.reason] + ' has fallen' : String(data.reason)) : 'Mission failed';
      const by = st.byType || st.kills || {};
      let kills = '', total = 0;
      for (const k in by) { if (typeof by[k] !== 'number') continue; total += by[k]; kills += `<span><i>${esc(TYPE_NAMES[k] || k)}</i>${by[k]}</span>`; }
      const newBest = score > 0 && score >= best;
      return `<div class="fm-panel fm-narrow" style="width:min(680px,94vw)">
        <p class="fm-kicker">Mission over</p>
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
        <div class="fm-row"><button class="fm-btn fm-primary" data-act="restart">Restart</button><span class="fm-hint">Enter / Space</span></div>
      </div>`;
    },
  };

  function show(name, data) {
    if (!views[name]) return;
    applyTheme();
    api.current = name;
    root.innerHTML = views[name](data);
    root.classList.add('fm-open');
    const p = root.querySelector('.fm-primary'); if (p) p.focus({ preventScroll: true });
  }
  function hide() { api.current = null; root.classList.remove('fm-open'); root.innerHTML = ''; }

  root.addEventListener('click', e => {
    const b = e.target.closest('[data-act],[data-theme]'); if (!b) return;
    if (b.dataset.theme) {
      const id = b.dataset.theme;
      window.__themeId = id;
      emit('ui:theme', { id });
      setTimeout(() => { if (api.current) show(api.current); }, 0);
      return;
    }
    const act = b.dataset.act;
    if (act === 'start') emit('ui:start');
    else if (act === 'resume') emit('ui:resume');
    else if (act === 'restart') emit('ui:restart');
  });
  root.addEventListener('input', e => {
    if (!e.target.matches('[data-vol]')) return;
    const v = Number(e.target.value);
    const o = root.querySelector('[data-volout]'); if (o) o.textContent = Math.round(v * 100);
    try { localStorage.setItem(VOL_KEY, String(v)); } catch (err) { /* ignore */ }
    emit('ui:volume', { value: v });
  });
  window.addEventListener('keydown', e => {
    if (!api.current) return;
    if (e.key !== 'Enter' && e.key !== ' ' && e.code !== 'Space') return;
    const t = e.target;
    if (t && t.closest && t.closest('.fm-theme, input')) return; // let those handle their own keys
    const p = root.querySelector('.fm-primary'); if (!p) return;
    e.preventDefault(); e.stopPropagation();
    if (!e.repeat) p.click();
  }, true);

  window.addEventListener('keyup', e => {
    if (api.current && (e.code === 'Space' || e.key === 'Enter') && !(e.target.closest && e.target.closest('input'))) e.preventDefault();
  }, true);

  return api;
}
