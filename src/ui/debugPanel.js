// Live tuning panel. Lists every TUNING section (from src/config.js) with a slider + number box per
// numeric value and a checkbox per boolean, plus live readouts. Changed values are persisted to
// localStorage (only the values that differ from the registered defaults) and restored when a
// section first appears, so sections registered later by other modules work too.
//
//   const panel = createDebugPanel(game);  panel.toggle();  panel.update(dt) every frame.
//   panel.setReadout('enemies', 12)   // optional extra live readout lines
import { TUNING, TUNING_META } from '../config.js';
import { setInputSuppressed } from '../core/input.js';

const STORE_KEY = 'fpv-interceptor.tuning.v1';
const SUPPRESS_ID = 'debugPanel';

function guessMeta(v) {
  if (v === 0) return { min: 0, max: 1, step: 0.01 };
  const a = Math.abs(v);
  const max = a * 3;
  const mag = Math.pow(10, Math.floor(Math.log10(max)) - 2);
  const step = Number.isInteger(v) && a >= 10 ? 1 : mag;
  return v > 0 ? { min: 0, max, step } : { min: -max, max, step };
}
const fmt = (v, step) => {
  const d = step >= 1 ? 0 : Math.min(6, Math.max(0, Math.ceil(-Math.log10(step))));
  return Number(v).toFixed(d);
};

function loadStore() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch { return {}; }
}

const CSS = `
.dbgp{position:fixed;top:8px;right:8px;width:360px;max-height:calc(100vh - 16px);overflow:auto;z-index:10000;
 background:rgba(14,18,24,.92);color:#dfe6ee;font:12px/1.35 ui-monospace,Consolas,monospace;border:1px solid #3a4656;
 border-radius:6px;box-shadow:0 4px 18px rgba(0,0,0,.5);user-select:none}
.dbgp *{box-sizing:border-box}
.dbgp .hd{position:sticky;top:0;background:#1b2330;padding:6px 8px;border-bottom:1px solid #3a4656;z-index:1}
.dbgp .ro{display:grid;grid-template-columns:repeat(2,1fr);gap:1px 10px;margin:4px 0 6px;color:#9fe0a8}
.dbgp button{background:#2b3646;color:#dfe6ee;border:1px solid #4a586c;border-radius:3px;font:inherit;padding:2px 6px;cursor:pointer}
.dbgp button:hover{background:#3a485c}
.dbgp details{border-bottom:1px solid #2a3442}
.dbgp summary{padding:5px 8px;cursor:pointer;font-weight:bold;color:#ffd24a;display:flex;justify-content:space-between;align-items:center}
.dbgp .row{display:grid;grid-template-columns:118px 1fr 64px;gap:6px;align-items:center;padding:1px 8px}
.dbgp .row label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dbgp .row.chg label{color:#7fc8ff}
.dbgp input[type=range]{width:100%;margin:0}
.dbgp input[type=number]{width:64px;background:#0d1117;color:#dfe6ee;border:1px solid #3a4656;font:inherit;padding:1px 3px}
.dbgp .msg{color:#7fc8ff;margin-left:6px}
`;

export function createDebugPanel(game) {
  const hasDom = typeof document !== 'undefined';
  // The tuning panel is a development tool: without ?dev=1 it stays closed and stored tuning is ignored,
  // so a player can never break the game with a stray value.
  const dev = !!game.dev;
  const store = hasDom && dev ? loadStore() : {};
  const defaults = {};          // section -> { key: default value } captured when first seen
  const rows = {};              // section -> { key: { range, box, check, row } }
  const extra = {};             // setReadout values
  let signature = '';
  let el = null, body = null, roEl = null, msgEl = null;
  let frames = 0, fpsT0 = 0, fps = 0, roTimer = 0, scanTimer = 0, syncTimer = 0;

  const panel = {
    visible: false,
    get el() { return el; },
    toggle(force) {
      panel.visible = dev && (typeof force === 'boolean' ? force : !panel.visible);
      if (!el) return panel.visible;
      el.style.display = panel.visible ? '' : 'none';
      if (!panel.visible) setInputSuppressed(SUPPRESS_ID, false);
      else scan();
      return panel.visible;
    },
    setReadout(name, value) { extra[name] = value; },
    update(dt) {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      frames++;
      if (!fpsT0) fpsT0 = now;
      if (now - fpsT0 >= 500) { fps = (frames * 1000) / (now - fpsT0); frames = 0; fpsT0 = now; }
      scanTimer -= dt;
      if (scanTimer <= 0) { scanTimer = 0.5; scan(); }  // picks up sections registered later
      if (!panel.visible || !el) return;
      roTimer -= dt;
      if (roTimer <= 0) { roTimer = 0.2; drawReadouts(); }
      syncTimer -= dt;
      if (syncTimer <= 0) { syncTimer = 0.5; syncFromTuning(); }
    },
    /** Reset one section (or all when omitted) to registered defaults. */
    reset(section) {
      for (const s of section ? [section] : Object.keys(defaults)) {
        Object.assign(TUNING[s], defaults[s]);
        delete store[s];
        refreshSection(s);
      }
      save();
    },
    copyJSON() { return copyText(JSON.stringify(TUNING, null, 2)); },
    dispose() { setInputSuppressed(SUPPRESS_ID, false); el?.remove(); },
  };

  function save() {
    if (!hasDom) return;
    try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch { /* quota / privacy mode */ }
  }

  function setValue(section, key, v) {
    TUNING[section][key] = v;
    if (v === defaults[section][key]) { if (store[section]) delete store[section][key]; }
    else (store[section] ||= {})[key] = v;
    if (store[section] && !Object.keys(store[section]).length) delete store[section];
    save();
    const r = rows[section]?.[key];
    if (r) r.row.classList.toggle('chg', v !== defaults[section][key]);
  }

  // Discover new sections / new keys, capture defaults, apply stored values, build rows.
  function scan() {
    let sig = '';
    for (const s in TUNING) sig += s + ':' + Object.keys(TUNING[s]).length + ';';
    if (sig === signature) return;
    signature = sig;
    for (const s in TUNING) {
      const sec = TUNING[s];
      defaults[s] ||= {};
      let changed = false;
      for (const k in sec) {
        if (k in defaults[s]) continue;
        const v = sec[k];
        if (typeof v !== 'number' && typeof v !== 'boolean') continue;
        defaults[s][k] = v;
        const sv = store[s]?.[k];
        if (sv !== undefined && typeof sv === typeof v) sec[k] = sv;
        changed = true;
      }
      if (changed && el) buildSection(s);
    }
  }

  function buildSection(s) {
    let det = body.querySelector(`details[data-sec="${s}"]`);
    if (!det) {
      det = document.createElement('details');
      det.dataset.sec = s;
      const sum = document.createElement('summary');
      sum.innerHTML = `<span>${s}</span>`;
      const rb = document.createElement('button');
      rb.textContent = 'reset';
      rb.title = `Reset "${s}" to defaults`;
      rb.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); panel.reset(s); });
      sum.appendChild(rb);
      det.appendChild(sum);
      if (s === 'flight') det.open = true;
      body.appendChild(det);
      rows[s] = {};
    }
    const meta = TUNING_META[s] || {};
    for (const k in defaults[s]) {
      if (rows[s][k]) continue;
      const v = TUNING[s][k];
      const row = document.createElement('div');
      row.className = 'row';
      const lab = document.createElement('label');
      lab.textContent = k; lab.title = `${s}.${k} (default ${defaults[s][k]})`;
      row.appendChild(lab);
      const r = { row };
      if (typeof v === 'boolean') {
        const cb = document.createElement('input');
        cb.type = 'checkbox'; cb.checked = v;
        cb.addEventListener('change', () => setValue(s, k, cb.checked));
        row.appendChild(cb); row.appendChild(document.createElement('span'));
        r.check = cb;
      } else {
        const m = { ...guessMeta(defaults[s][k]), ...(meta[k] || {}) };
        const range = document.createElement('input');
        range.type = 'range'; range.min = m.min; range.max = m.max; range.step = m.step;
        const box = document.createElement('input');
        box.type = 'number'; box.step = m.step;
        range.value = v; box.value = fmt(v, m.step);
        range.addEventListener('input', () => { const x = Number(range.value); box.value = fmt(x, m.step); setValue(s, k, x); });
        box.addEventListener('change', () => {
          const x = Number(box.value);
          if (!Number.isFinite(x)) { box.value = fmt(TUNING[s][k], m.step); return; }
          // the box may go a little outside the slider range on purpose, but never to a value that cannot work
          const lo = Number(m.min), hi = Number(m.max), span = Math.max(1e-9, hi - lo);
          const y = Number.isFinite(lo) && Number.isFinite(hi) ? Math.min(hi + span, Math.max(lo > 0 ? lo * 0.25 : lo - span, x)) : x;
          box.value = fmt(y, m.step); range.value = y; setValue(s, k, y);
        });
        row.appendChild(range); row.appendChild(box);
        r.range = range; r.box = box; r.step = m.step;
      }
      row.classList.toggle('chg', v !== defaults[s][k]);
      rows[s][k] = r;
      det.appendChild(row);
    }
  }

  function refreshSection(s) {
    for (const k in rows[s] || {}) refreshRow(s, k);
  }
  function refreshRow(s, k) {
    const r = rows[s][k], v = TUNING[s][k];
    if (r.check) { if (r.check.checked !== v) r.check.checked = v; }
    else if (document.activeElement !== r.box && document.activeElement !== r.range) {
      if (Number(r.range.value) !== v) r.range.value = v;
      const t = fmt(v, r.step); if (r.box.value !== t) r.box.value = t;
    }
    r.row.classList.toggle('chg', v !== defaults[s][k]);
  }
  // values may be changed by code (console, other tools): keep the widgets in sync
  function syncFromTuning() { for (const s in rows) refreshSection(s); }

  function drawReadouts() {
    const p = game?.player, fl = p?.flight || p;
    const lines = [`FPS ${fps.toFixed(0)}`];
    if (fl && fl.pos) {
      const h = game?.world?.heightAt ? game.world.heightAt(fl.pos.x, fl.pos.z) : 0;
      const agl = typeof fl.aglHint === 'number' ? fl.aglHint : fl.pos.y - h;
      lines.push(`speed ${(fl.speed ?? 0).toFixed(1)} m/s`, `air ${(fl.airspeed ?? fl.speed ?? 0).toFixed(1)} m/s`,
        `alt ${fl.pos.y.toFixed(0)} m`, `AGL ${agl.toFixed(1)} m`,
        `mode ${fl.mode ?? '-'}${fl.rigid ? ' rigid' : ''}`, `${fl.armed ? 'ARMED' : 'disarmed'}${fl.grounded ? ' gnd' : ''}`,
        `thrust ${((fl.thrust ?? 0) * 100).toFixed(0)}%`, `stick ${((fl.collective ?? 0) * 100).toFixed(0)}%`,
        `g ${(fl.gLoad ?? 1).toFixed(2)}`, `tilt ${((fl.tilt ?? 0) * 57.3).toFixed(0)} deg`,
        `boost ${Math.round((fl.boostCharge ?? p?.boost ?? 0) * 100)}%${fl.boosting ? ' ON' : ''}`, `bank ${((fl.roll ?? 0) * 57.3).toFixed(0)} deg`,
        `wash ${((fl.propWash ?? 0) * 100).toFixed(0)}%`, `state ${p?.state ?? '-'}`);
      const b = game?.systems?.battery;
      if (b && typeof b.voltage === 'number') lines.push(`bat ${(b.level * 100).toFixed(0)}% ${b.voltage.toFixed(2)}V`, `${b.amps.toFixed(0)}A ${b.mah.toFixed(0)}mAh`);
    }
    for (const k in extra) lines.push(`${k} ${typeof extra[k] === 'number' ? +extra[k].toFixed(2) : extra[k]}`);
    roEl.innerHTML = lines.map(l => `<span>${l}</span>`).join('');
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); flash('copied'); return true; } catch { /* fall back */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy'); ta.remove();
      flash(ok ? 'copied' : 'copy failed'); return ok;
    } catch { flash('copy failed'); return false; }
  }
  function flash(t) { if (!msgEl) return; msgEl.textContent = t; setTimeout(() => { if (msgEl.textContent === t) msgEl.textContent = ''; }, 1500); }

  if (hasDom) {
    if (!document.getElementById('dbgp-style')) {
      const st = document.createElement('style'); st.id = 'dbgp-style'; st.textContent = CSS; document.head.appendChild(st);
    }
    el = document.createElement('div');
    el.className = 'dbgp';
    el.style.display = 'none';
    el.innerHTML = `<div class="hd"><b>TUNING</b> <button data-a="copy">copy JSON</button> <button data-a="resetall">reset all</button>
      <button data-a="close" style="float:right">x</button><span class="msg"></span><div class="ro"></div></div><div class="bd"></div>`;
    body = el.querySelector('.bd'); roEl = el.querySelector('.ro'); msgEl = el.querySelector('.msg');
    el.querySelector('[data-a=copy]').addEventListener('click', () => panel.copyJSON());
    el.querySelector('[data-a=resetall]').addEventListener('click', () => panel.reset());
    el.querySelector('[data-a=close]').addEventListener('click', () => panel.toggle(false));
    // Keep the game from seeing input aimed at the panel.
    el.addEventListener('mouseenter', () => setInputSuppressed(SUPPRESS_ID, true));
    el.addEventListener('mouseleave', () => { if (!el.contains(document.activeElement) || document.activeElement === document.body) setInputSuppressed(SUPPRESS_ID, false); });
    el.addEventListener('focusout', () => { if (!el.matches(':hover')) setInputSuppressed(SUPPRESS_ID, false); });
    for (const t of ['mousedown', 'mouseup', 'click', 'wheel', 'pointerdown', 'contextmenu']) el.addEventListener(t, e => e.stopPropagation());
    el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      // input is suppressed while hovering, so the panel handles its own close keys
      if (e.code === 'F1' || e.code === 'Backquote' || e.code === 'Escape') { e.preventDefault(); e.target.blur?.(); panel.toggle(false); }
    });
    window.addEventListener('keydown', (e) => {
      if (panel.visible && el.matches(':hover') && (e.code === 'F1' || e.code === 'Backquote')) { e.preventDefault(); panel.toggle(false); }
    });
    document.body.appendChild(el);
  }
  scan();
  if (el) for (const s in defaults) buildSection(s);
  return panel;
}
