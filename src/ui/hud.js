// In-game HUD: one full-window 2D canvas drawn from live `game` state.
// Contract: docs/ARCHITECTURE.md. All colours / fonts / weights come from game.theme.hud.
// Projection is done with the camera's matrices directly (zero allocation). three is only imported for
// one scratch vector handed to world.windAt.
// Campaign additions (docs/CAMPAIGN.md "UI"): pre-flight / landed panels, mission block (objectives, timer,
// radio), mission markers on screen and on the scope, dynamic site bars, airframes, g, wind, flight mode,
// skill pops, hunter lock, jamming, armour deflect. Everything reads game.* lazily and tolerates missing data.
import { Vector3 } from 'three';
import { LAYOUT, MAP } from '../world/layout.js';
import { TUNING } from '../config.js';
import { keysOf, keyLabel, getKeysVersion } from '../core/input.js';

const FALLBACK = {
  col: '#ffffff', enemy: '#ff5a4a', accent: '#ffd24a', warn: '#ffb020',
  font: '"Segoe UI", system-ui, sans-serif', weight: 600, lw: 1.5, glow: 0, outline: null, osd: false,
  panel: 'rgba(20,30,40,.35)',
};

const TYPES = {
  scout: { name: 'SCOUT', danger: 1.0, radar: 2.6 },
  kamikaze: { name: 'KAMIKAZE', danger: 1.6, radar: 3.4 },
  bomber: { name: 'BOMBER', danger: 1.4, radar: 4.2 },
  splitter: { name: 'SPLITTER', danger: 1.1, radar: 3.8 },
  swarmlet: { name: 'SWARM', danger: 0.45, radar: 1.8 },
  carrier: { name: 'CARRIER', danger: 1.8, radar: 8 },
  carrierPod: { name: 'POD', danger: 0.8, radar: 3 },
  jammer: { name: 'JAMMER', danger: 1.2, radar: 3.4 },
  hunter: { name: 'HUNTER', danger: 1.7, radar: 3.4 },
  courier: { name: 'COURIER', danger: 1.5, radar: 3.2 },
  heavy: { name: 'HEAVY', danger: 1.5, radar: 4.4 },
  // content round 2. decoy: shown exactly as a bomber (same label, priority and scope blip) until it bursts
  decoy: { name: 'BOMBER', danger: 1.4, radar: 4.2 },
  tether: { name: 'TETHER', danger: 1.5, radar: 3.4 },
  runner: { name: 'RUNNER', danger: 1.6, radar: 3.2 },
  // content round 3: the long-range wave
  delta: { name: 'DELTA', danger: 1.4, radar: 3.4 },
  screamer: { name: 'SCREAMER', danger: 1.7, radar: 3.4 },
  lance: { name: 'LANCE', danger: 1.5, radar: 3.4 },
  spotter: { name: 'SPOTTER', danger: 1.3, radar: 3.4 },
  longbow: { name: 'LONGBOW', danger: 1.4, radar: 4.6 },
  arrow: { name: 'GLIDE BOMB', danger: 1.2, radar: 2.2 },
};
const SITE_IDS = ['village', 'plant', 'relay'];
// site names on the HUD come from the active map: a short form per map, else the first word of the site's name
const SHORT_BY_MAP = {
  valley: { village: 'VILLAGE', plant: 'PLANT', relay: 'RELAY', bridge: 'BRIDGE' },
  coast: { village: 'TOWN', plant: 'TERMINAL', relay: 'HEAD', bridge: 'BRIDGE' },
};
const TINY_BY_MAP = {
  valley: { village: 'VLG', plant: 'PWR', relay: 'RLY', bridge: 'BRG' },
  coast: { village: 'TWN', plant: 'TRM', relay: 'HED', bridge: 'BRG' },
};
const MAP_ID = (MAP && MAP.id) || 'valley';
const SITE_SHORT = { convoy: 'CONVOY' };
for (const id in LAYOUT.sites) SITE_SHORT[id] = (SHORT_BY_MAP[MAP_ID] || {})[id] || String(LAYOUT.sites[id].name || id).split(/\s+/)[0].toUpperCase();
const CAUSES = {
  ram: 'Wrecked in a collision', terrain: 'Crashed into terrain', building: 'Crashed into a structure',
  blast: 'Caught in a bomb blast', battery: 'Battery depleted', signal: 'Control signal lost', self: 'Self-destructed',
  water: 'Went into the water', obstacle: 'Hit an obstacle', hunter: 'Taken down by a hunter', landing: 'Hard landing',
};
const COMMS = 4;          // radio lines kept
const SKILLS = 4;         // skill pops visible at once
const MAX_SITES = 6;
const MAX_MARKERS = 24;
const OBJ_CH = 26;        // objective wrap width (characters)
const COM_CH = 64;        // radio wrap width (characters; two lines)
const _wind = new Vector3();
const NEW_BLIP = { jammer: 1, hunter: 1, courier: 1, heavy: 1, delta: 1, screamer: 1, lance: 1, spotter: 1, longbow: 1, arrow: 1 };

const CAP = 384;          // max enemies processed per frame
const LABELS = 12;        // max labelled brackets
const ARROWS = 6;         // max off-screen arrows
const RADAR_RANGE = 800;  // metres
const PAD_DIR = ['LEFT', 'UP', 'RIGHT'];
const FAIL_FRACTION = 0.35;
const POPUPS = 24;
const TOASTS = 6;

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const KINDS = { info: 'col', good: 'good', warn: 'warn', bad: 'enemy' };

// ---- goggle OSD style (themes with hud.osd = true). Kept here so theme.js stays untouched. ----
// White monospace glyphs with a hard black outline; one restrained alert colour for hostile
// markers and critical warnings only.
const OSD_INK = 'rgba(0,0,0,.92)';
const OSD_HOT = '#f04c3c';
const OSD_DIM = 'rgba(244,244,244,.62)';
const OSD_EMPTY = 'rgba(255,255,255,.2)';
const OSD_PACK_MAH = 1300;          // fictional pack size for the consumed-capacity counter
const OSD_CELL_FULL = 4.2, OSD_CELL_EMPTY = 3.3;
const OSD_CARD = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const OSD_SITE = { convoy: 'CVY' };
for (const id in SITE_SHORT) if (id !== 'convoy') OSD_SITE[id] = (TINY_BY_MAP[MAP_ID] || {})[id] || SITE_SHORT[id].replace(/[AEIOU]/g, '').slice(0, 3) || SITE_SHORT[id].slice(0, 3);
const RAD2DEG = 57.29578, DEG2RAD = 0.0174533;
const pad2 = n => (n < 10 ? '0' : '') + n;
const mmss = t => { t = Math.max(0, Math.floor(t)); return pad2(Math.floor(t / 60)) + ':' + pad2(t % 60); };
const hhmmss = t => { t = Math.max(0, Math.floor(t)); return pad2(Math.floor(t / 3600)) + ':' + pad2(Math.floor(t / 60) % 60) + ':' + pad2(t % 60); };

export function createHud(game) {
  const canvas = document.createElement('canvas');
  canvas.className = 'fpv-hud';
  canvas.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:10;';
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');

  // ---- resolved theme (refreshed every frame, no allocation) ----
  const H = { ...FALLBACK };
  function readTheme() {
    const t = (game.theme && game.theme.hud) || FALLBACK;
    for (const k in FALLBACK) H[k] = t[k] !== undefined ? t[k] : FALLBACK[k];
    if (H.outline === undefined) H.outline = null;
    H.good = t.good || H.col;
    // derived roles shared by the campaign elements of both draw paths
    H.hot = H.osd ? OSD_HOT : H.enemy;      // threats, failures
    H.hi = H.osd ? H.col : H.accent;        // emphasis
    H.wrn = H.osd ? OSD_HOT : H.warn;       // cautions
    H.dim = H.osd ? OSD_DIM : 'rgba(255,255,255,.66)';
  }

  // ---- layout state ----
  let W = 1, Hh = 1, dpr = 1, u = 1, cx = 0, cy = 0, fs = 16, hudScale = 1;
  let flashRed = null, flashWhite = null;
  let lastFontKey = '', curFont = '';

  // ---- dynamic state ----
  let clock = 0;
  let redFlash = 0, whiteFlash = 0, flashWarm = 4;
  let lastCause = '';
  let nextBoss = false;
  let altitude = 0, pullUp = false, outOfBounds = false;
  // OSD-only readouts (derived here, not stored in game state)
  let flyTime = 0, mah = 0, lastBat = -1, latMs = 20, rssi = -50, latT = 0;
  const banner = { text: '', sub: '', t: 0, dur: 0, boss: false };
  const popups = [];
  for (let i = 0; i < POPUPS; i++) popups.push({ x: 0, y: 0, z: 0, text: '', sub: '', age: 99, combo: 1 });
  let popupHead = 0;
  const toasts = [];
  for (let i = 0; i < TOASTS; i++) toasts.push({ text: '', kind: 'info', age: 99 });
  let toastHead = 0;
  const warns = [];
  for (let i = 0; i < 10; i++) warns.push({ text: '', sub: '', color: '', blink: false });
  let nWarns = 0;
  // ---- campaign HUD state (all preallocated) ----
  const comms = [];
  for (let i = 0; i < COMMS; i++) comms.push({ from: '', text: '', l1: '', l2: '', kind: 'info', t: -99, src: null, len: 0, body: '', raw: '', osd: null });
  let commsHead = 0, commsN = 0, lastSeenComm = null;
  const skillPops = [];
  for (let i = 0; i < SKILLS; i++) skillPops.push({ label: '', pts: '', age: 99 });
  let skillHead = 0, lastSkillLabel = '', lastSkillClock = -1;
  const hunters = [null, null, null, null, null, null];
  const deflect = { age: 99, need: 0, speed: 0, weak: 0 }; let weakTold = false;
  let armFailT = -99, armFailReason = '';
  // per-frame placed label rectangles (x, y, w, h), so labels nudge or drop instead of piling up
  const LBL = 160, lblR = new Float32Array(LBL * 4); let nLbl = 0;
  // off-screen edge markers (enemy chevrons + mission markers), merged by type within 8 degrees, at most 6
  const EDGE = 40, EDGE_MAX = 6, edgeAng = new Float32Array(EDGE), edgePri = new Float32Array(EDGE), edgeAx = new Float32Array(EDGE), edgeAy = new Float32Array(EDGE);
  const edgeSrc = new Int16Array(EDGE), edgeRef = new Int16Array(EDGE), edgeCnt = new Int16Array(EDGE), edgeOrd = new Int16Array(EDGE), edgeDr = new Float32Array(EDGE);
  const edgeKey = new Array(EDGE).fill(''); let nEdge = 0;
  // strings cached by value, rebuilt only when the number changes (no per-frame string garbage)
  const strN = new Float64Array(600).fill(NaN), strS = new Array(600).fill('');
  // site attack edges: the UNDER ATTACK warning shows for 2.5 s after a site comes under attack
  const atkPrev = Object.create(null), atkAt = Object.create(null);
  let tabHeld = false;
  const onKey = e => {
    if (e.code === 'Tab' && game.state === 'playing') { tabHeld = e.type === 'keydown'; e.preventDefault(); }
    // N: mute / unmute (KeyN is not bound in input.js)
    if (e.code === 'KeyN' && e.type === 'keydown' && !e.repeat && game.state === 'playing' && game.audio && game.audio.toggleMute) {
      const m = game.audio.toggleMute(); toast(m ? 'SOUND MUTED (N)' : 'SOUND ON', 'info');
    }
  };
  window.addEventListener('keydown', onKey); window.addEventListener('keyup', onKey);
  window.addEventListener('blur', () => { tabHeld = false; });
  let rechargeT = -99, landT = -99, landQ = 1, armedT = -99, modeT = -99;
  const objHl = new Map();               // objective id -> clock when its state changed
  const siteList = []; let nSites = 0;   // site ids shown this frame
  const wrapCache = new Map(), upCache = new Map(), shortCache = new Map();
  // mission snapshot for this frame
  let misDef = null, misOn = false;
  // enemy scratch
  const eSX = new Float32Array(CAP), eSY = new Float32Array(CAP), eDist = new Float32Array(CAP);
  const eState = new Uint8Array(CAP); // 0 skip, 1 on-screen, 2 off-screen
  const eNear = new Uint8Array(CAP);
  const near = new Int32Array(LABELS);
  const arrowIdx = new Int32Array(ARROWS), arrowScore = new Float32Array(ARROWS);
  const arrowVX = new Float32Array(CAP), arrowVY = new Float32Array(CAP);
  let nNear = 0, nArrows = 0;
  // projection scratch
  let vx = 0, vy = 0, vz = 0, sx = 0, sy = 0, P0 = 1, P5 = 1;
  let M = null;
  let fwdX = 0, fwdZ = -1, hfov = 1.5;

  // ---- events ----
  const offs = [];
  const on = (n, f) => { if (game.events) offs.push(game.events.on(n, f)); };
  on('player:damaged', e => {
    redFlash = clamp01(Math.max(redFlash, 0.45 + (e && e.amount ? e.amount / 40 : 0)));
    // the hull cost of the contact just reported goes on the ram popup
    const c = e && e.cause;
    if (clock - popT < 0.35 && (c === 'ram' || c === 'bump' || c === 'armor' || c === 'hunter')) { popHull += +e.amount || 0; popStr = ''; }
  });
  on('ram', e => {
    whiteFlash = 0.32;
    popWord = e && e.trade ? 'TRADE: BOTH DOWN' : e && e.killed ? (e.boosted ? 'BOOSTED RAM' : 'CLEAN RAM') : 'HIT: NOT DOWN YET';
    popGood = !!(e && e.killed); popT = clock; popHull = 0; popStr = '';
  });
  on('bump', e => { if (e && e.immune) popWord = e.shield === 'link' ? SHIELD_WORD : 'NO EFFECT: IT IS SHIELDED'; else popWord = 'TOO SLOW: BUMP'; popGood = false; popT = clock; popHull = 0; popStr = ''; });
  on('ram:deflect', () => { popWord = 'ARMOUR HELD'; popGood = false; popT = clock; popHull = 0; popStr = ''; });
  const SHIELD_WORD = 'SHIELDED - CUT THE LINK';
  on('enemy:immune', e => { if (e && e.reason === 'link') { popWord = SHIELD_WORD; popGood = false; popT = clock; popStr = ''; } });
  on('tether:break', () => { popWord = 'LINK DOWN - RAM NOW'; popGood = true; popT = clock; popHull = 0; popStr = ''; });
  on('warhead:chain', e => { popWord = 'WARHEAD CHAIN: ' + ((e && e.down) || 1) + ' MORE DOWN'; popGood = true; popT = clock; popHull = 0; popStr = ''; });
  on('site:spotted', e => { if (e && e.on && e.site) toast('SPOTTER OVER ' + upper(siteShort(e.site)) + ': HITS THERE COUNT MORE', 'bad'); });
  on('decoy:chaff', e => {
    popWord = 'DECOY: CHAFF, NO DAMAGE'; popGood = false; popT = clock; popHull = 0; popStr = '';
    // ask the feed for its static burst (post.js reads and decays fx.feed)
    const f = game.fx && game.fx.feed, k = Math.max(0, Math.min(1, +(e && e.static) || 0.5));
    if (f) { f.glitch = Math.max(f.glitch || 0, k); f.tear = Math.max(f.tear || 0, k * 0.6); }
  });
  on('player:destroyed', e => { lastCause = (e && e.cause) || ''; });
  on('player:launch', () => { lastCause = ''; flyTime = 0; mah = 0; lastBat = -1; });
  on('wave:countdown', e => { nextBoss = !!(e && e.boss); });
  on('wave:start', e => {
    const boss = !!(e && e.boss);
    setBanner(boss ? 'BOSS WAVE' : 'WAVE ' + (e && e.index != null ? e.index : ''), e && e.name ? String(e.name).toUpperCase() : '', 2.6, boss);
  });
  on('wave:clear', e => {
    let sub = '';
    if (e && e.integrity) {
      const i = e.integrity;
      sub = SITE_SHORT.village + ' ' + Math.round((i.village || 0) * 100) + '%  ' + SITE_SHORT.plant + ' ' + Math.round((i.plant || 0) * 100) + '%  ' + SITE_SHORT.relay + ' ' + Math.round((i.relay || 0) * 100) + '%';
    }
    setBanner('WAVE CLEAR', sub, 2.8, false);
  });
  on('score:add', e => {
    if (!e) return;
    // skill bonuses get their own pop; skip the duplicate score popup the score module raises for them
    if (e.label && e.label === lastSkillLabel && lastSkillClock === clock) return;
    const p = popups[popupHead]; popupHead = (popupHead + 1) % POPUPS;
    if (e.pos) { p.x = e.pos.x; p.y = e.pos.y; p.z = e.pos.z; p.has = true; } else p.has = false;
    p.text = '+' + e.points; p.sub = e.label || ''; p.combo = e.combo || 1; p.age = 0;
  });
  on('site:critical', e => {
    const s = e && e.site; const nm = siteName(s);
    if (!H.osd) toast(nm + ' CRITICAL', 'bad'); // the OSD shows it as its single warning line instead
  });
  on('ui:toast', e => { if (e) toast(e.text, e.kind); });
  on('game:start', () => {
    for (const p of popups) p.age = 99;
    for (const t of toasts) t.age = 99;
    banner.t = banner.dur = 0; redFlash = whiteFlash = 0; lastCause = '';
    for (const s of skillPops) s.age = 99;
    for (const c of comms) { c.t = -99; c.src = null; }
    commsN = 0; lastSeenComm = null;
    for (let i = 0; i < hunters.length; i++) hunters[i] = null;
    deflect.age = 99; rechargeT = landT = armedT = modeT = -99; objHl.clear();
    flyTime = 0; mah = 0; lastBat = -1;
  });
  // ---- campaign events ----
  on('player:takeoff', () => { lastCause = ''; flyTime = 0; mah = 0; lastBat = -1; });
  on('player:armed', () => { armedT = clock; });
  // airframe traits: a motor lost (hexacopter limp) flashes a warning; the frame's name is cached for the OSD
  // mission header: pack letter (C challenge, K coast pack, M otherwise) + index + name, built once per mission def
  let mhDef = null, mhStr = '', mhStr2 = '';
  function misHead(d) {
    if (d !== mhDef) {
      mhDef = d;
      const L = d.kind === 'challenge' ? 'C' : d.kind === 'race' ? 'R' : d.kind === 'arcade' ? 'A' : d.pack === 'coast' || d.map === 'coast' ? 'K' : 'M';
      mhStr = L + (d.index || '') + ' ' + upper(d.name || ''); mhStr2 = L + (d.index || '') + '  ' + upper(d.name || '');
    }
    return mhStr;
  }
  /** A phase line worth showing: not the prelaunch phase and not just the mission's own name again. */
  const phaseShown = (ph, d) => !!(ph && ph.name && ph.id !== 'prelaunch' && upper(ph.name) !== upper((d && d.name) || ''));
  let limpT = -99;
  on('player:limp', e => { if (e && e.factor < (e.from == null ? 1 : e.from)) limpT = clock; });
  let frameId = null, frameStr = '';
  function frameLabel() {
    let f = null; try { f = game.hangar && game.hangar.current ? game.hangar.current() : null; } catch (e) { f = null; }
    if (!f) return '';
    if (f.id !== frameId) { frameId = f.id; frameStr = String(f.name || f.id || '').toUpperCase(); }
    return frameStr;
  }
  on('player:armfail', e => { armFailT = clock; armFailReason = (e && e.reason) || 'throttle'; });
  on('player:recharge', () => { rechargeT = clock; });
  on('player:landed', e => { landT = clock; landQ = e && e.quality != null ? e.quality : 1; });
  on('player:mode', e => { modeT = clock; if (e && e.mode) toast('MODE ' + (e.mode === 'acro' ? 'ACRO' : 'ANGLE'), 'info'); });
  on('mission:comms', e => pushComm(e));
  on('mission:phase', e => {
    const p = e && e.phase; if (!p || p.id === 'prelaunch' || !p.name) return;
    const d = game.mission && game.mission.def;
    if (d && d.name && upper(p.name) === upper(d.name)) return;   // a phase named like the mission adds nothing
    setBanner(String(p.name).toUpperCase(), d && d.name ? String(d.name).toUpperCase() : '', 2.8, false);
  });
  on('mission:objective', e => {
    const o = e && e.objective; if (!o) return;
    objHl.set(o.id, clock);
    if (o.state === 'done') toast((o.kind === 'bonus' ? 'BONUS DONE: ' : 'OBJECTIVE DONE: ') + (o.text || ''), 'good');
    else if (o.state === 'failed') toast('OBJECTIVE FAILED: ' + (o.text || ''), 'bad');
    else if (o.state === 'active' && o.kind === 'bonus') toast('NEW BONUS: ' + (o.text || ''), 'info');
  });
  on('skill:bonus', e => {
    if (!e) return;
    const s = skillPops[skillHead]; skillHead = (skillHead + 1) % SKILLS;
    s.label = upper(e.label || e.kind || 'BONUS'); s.pts = e.points ? '+' + e.points : ''; s.age = 0;
    lastSkillLabel = e.label || ''; lastSkillClock = clock;
    // the score module may have raised its popup for this bonus first: hide it
    for (let i = 0; i < POPUPS; i++) { const p = popups[i]; if (p.age === 0 && p.sub === e.label) p.age = 99; }
  });
  on('enemy:lockon', e => {
    const en = e && e.enemy; if (!en) return;
    let free = -1;
    for (let i = 0; i < hunters.length; i++) { if (hunters[i] === en) return; if (free < 0 && !hunters[i]) free = i; }
    if (free >= 0) hunters[free] = en;
  });
  const dropHunter = e => { const en = e && e.enemy; if (!en) return; for (let i = 0; i < hunters.length; i++) if (hunters[i] === en) hunters[i] = null; };
  on('enemy:lockoff', dropHunter);
  on('enemy:killed', dropHunter);
  on('enemy:escaped', e => { dropHunter(e); const en = e && e.enemy; toast(en && en.type === 'longbow' ? 'LONGBOW EMPTY: IT IS LEAVING' : 'RUNNER ESCAPED', en && en.type === 'longbow' ? 'info' : 'bad'); });
  // enemy wind-ups: flash the bracket and tag it for the telegraph time
  const TELE = 12, teleE = new Array(TELE).fill(null), teleT = new Float32Array(TELE), teleW = ['', '', '', '', '', '', '', '', '', '', '', ''];
  const TELE_WORD = { dive: 'DIVING', bombrun: 'BOMB RUN', split: 'SPLITTING', 'tether-stretch': 'STRETCHING', 'tether-relink': 'RELINKING', 'runner-attack': 'ATTACK RUN', launch: 'LAUNCHING' };
  on('enemy:telegraph', e => {
    if (e && e.type === 'hunter-run') return; // the break cue (attackEta) covers it
    if (e && e.type === 'hunter-raid') { const t = e.target, nm = t && (t.name || (typeof t === 'string' ? siteLong(t) : t.id && siteLong(t.id))); raidStr = 'HUNTER BREAKING OFF FOR ' + upper(nm || 'A SITE'); raidT = Math.max(2.5, Math.min(6, +e.time || 3)); return; }
    const en = e && (e.enemy || (e.id != null && game.enemies && game.enemies.list && game.enemies.list.find(x => x && x.id === e.id)));
    if (!en) return;
    let k = teleE.indexOf(en); if (k < 0) { k = 0; for (let j = 1; j < TELE; j++) if (teleT[j] < teleT[k]) k = j; }
    teleE[k] = en; teleT[k] = Math.max(0.6, Math.min(6, +e.time || 1.2)); teleW[k] = TELE_WORD[e.type] || 'WARNING';
    if (e.type === 'runner-slow') { teleT[k] = Math.max(1.5, Math.min(6, (+e.time || 0) + 2)); teleW[k] = e.reason === 'bridge' ? 'SLOWING: BRIDGE' : 'SLOWING: BEND'; }
  });
  let raidStr = '', raidT = 0, heavyStr = '', heavyT = 0;
  on('heavy:hint', e => {
    if (!e) return;
    heavyStr = 'ARMOUR: NEED ' + Math.round(+e.need || 0) + ' M/S, YOU HAD ' + Math.round(+e.have || 0) + '. BOOST, DIVE OR HIT THE REAR';
    heavyT = 3;
  });
  function teleOf(e) { for (let k = 0; k < TELE; k++) if (teleE[k] === e && teleT[k] > 0) return k; return -1; }
  function teleDraw(e, x, y, s, osd) {
    const k = teleOf(e);
    if (k < 0) { // no wind-up: a tether drone still shows its shield state
      if (e.def && e.def.link) {
        const lk = !!e.linked;
        if (!lk || blinkOn(1)) {
          const w = lk ? 'SHIELDED' : 'OPEN - RAM', px = Math.max(12, Math.round(fs * 0.74));
          const yy = place(x, y + s + 13 * u, measure(w, px), px, 1, 'center', !lk);
          if (yy === yy) { ga(lk ? 0.7 : 1); tx(w, x, yy, lk ? (osd ? H.col : H.dim) : (osd ? H.col : H.accent), 'center', px); ga(1); }
        }
      }
      return;
    }
    const c = osd ? OSD_HOT : H.enemy, on2 = blinkOn(5);
    if (on2) { bracketPath(x, y, s * 1.25, false); osd ? ol(c, Math.max(2, 2.4 * u)) : stk(c, lwu() + 1.5 * u); }
    tx(teleW[k], x, y - s * 1.25 - (hunting(e) || (game.combat && game.combat.lock === e) ? 30 : 12) * u, c, 'center', Math.max(12, Math.round(fs * 0.78))); // above: the ram cue sits below
  }
  // nearing the map edge: TURN BACK with the distance while the event keeps firing
  let bndD = 0, bndT = 0, fwdOnlyT = 0;
  // ram feedback popup: what the contact did, in plain words, with its hull cost
  let popWord = '', popStr = '', popT = -99, popHull = 0, popGood = false;
  function ramPopup() {
    const age = clock - popT; if (age > 1.6 || !popWord) return;
    if (!popStr) popStr = popWord + (popHull >= 0.5 ? '   -' + Math.round(popHull) + ' HULL' : '');
    ga(age < 1.1 ? 1 : 1 - (age - 1.1) / 0.5); // fades, never blinks
    tx(popStr, cx, cy + 80 * u, popGood ? (H.osd ? H.col : H.good) : (H.osd ? OSD_HOT : H.warn), 'center', Math.max(12, Math.round(fs * 0.95)));
    ga(1);
  }
  on('player:boundary', e => { bndD = Math.max(0, +(e && e.distance) || 0); bndT = 0.8; });
  const bndStr = n => n + 'M TO THE EDGE';
  on('ram:deflect', e => {
    deflect.age = 0; deflect.speed = e && e.speed != null ? e.speed : 0;
    deflect.need = e && e.need != null ? e.need : (e && e.enemy && e.enemy.def && e.enemy.def.armorSpeed) || 0;
    const w = e && e.weak;
    deflect.weak = !weakTold && w != null && w !== false ? (typeof w === 'number' ? w : deflect.need * 0.75) : 0;
    if (deflect.weak) weakTold = true; // the weak-spot advice once per mission
  });
  on('game:start', () => { weakTold = false; });

  function pushComm(c) {
    if (!c || !c.text) return;
    if (commsN) {
      const l = comms[(commsHead - 1 + COMMS) % COMMS];
      if (l.src === c || (l.raw === c.text && clock - l.t < 2)) return;
    }
    const s = comms[commsHead]; commsHead = (commsHead + 1) % COMMS; if (commsN < COMMS) commsN++;
    s.src = c; s.raw = c.text; s.kind = c.kind || 'info'; s.t = clock;
    s.from = String(c.from || 'CTRL').toUpperCase();
    s.body = s.from + ': ' + String(c.text); s.osd = null; // wrapped lazily in the current style
    s.len = Math.min(s.body.length, COM_CH * 2);
  }
  /** Word wrap into at most `max` lines of `w` characters (cached, OSD text upper-cased). */
  function wrapText(str, w, max) {
    const key = (H.osd ? 'U' : 'l') + w + '|' + str;
    let r = wrapCache.get(key);
    if (r) return r;
    if (wrapCache.size > 160) wrapCache.clear();
    const s = H.osd ? String(str).toUpperCase() : String(str);
    r = [];
    let line = '';
    const words = s.split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      const wd = words[i]; if (!wd) continue;
      if (!line) line = wd;
      else if (line.length + 1 + wd.length <= w) line += ' ' + wd;
      else { r.push(line); line = wd; if (r.length === max) break; }
    }
    if (r.length < max && line) r.push(line);
    else if (r.length === max && line && r[max - 1] !== line) r[max - 1] = r[max - 1].length > w - 2 ? r[max - 1].slice(0, w - 2) + '..' : r[max - 1] + '..';
    wrapCache.set(key, r);
    return r;
  }
  function upper(s) {
    s = String(s == null ? '' : s);
    let r = upCache.get(s);
    if (r === undefined) { if (upCache.size > 200) upCache.clear(); r = s.toUpperCase(); upCache.set(s, r); }
    return r;
  }
  function siteShort(id) {
    let r = shortCache.get(id);
    if (r === undefined) { r = OSD_SITE[id] || String(id).slice(0, 3).toUpperCase(); shortCache.set(id, r); }
    return r;
  }
  const measureCache = new Map();
  /** Cached text width at px in the current HUD font (OSD fonts are monospace: estimated). */
  /** Cached string for slot k: pre + n + suf, rebuilt only when n changes. */
  function cs(k, n, pre, suf) { if (strN[k] !== n) { strN[k] = n; strS[k] = pre + n + suf; } return strS[k]; }
  /** Cached string from a formatter for slot k (fmt is a module-level function, no closure per frame). */
  function cf(k, n, f) { if (strN[k] !== n) { strN[k] = n; strS[k] = f(n); } return strS[k]; }
  const kmh = v => Math.round(v * 3.6);
  // ---- label placement: returns the y to draw at, or NaN when there is no room
  function lblHit(x0, y0, w, h, keepCentre) {
    if (keepCentre && x0 < cx + 60 * u && x0 + w > cx - 60 * u && y0 < cy + 40 * u && y0 + h > cy - 40 * u) return true;
    for (let k = 0; k < nLbl; k++) {
      const o = k * 4;
      if (x0 < lblR[o] + lblR[o + 2] && x0 + w > lblR[o] && y0 < lblR[o + 1] + lblR[o + 3] && y0 + h > lblR[o + 1]) return true;
    }
    return false;
  }
  function lblAdd(x0, y0, w, h) { if (nLbl < LBL) { const o = nLbl * 4; lblR[o] = x0; lblR[o + 1] = y0; lblR[o + 2] = w; lblR[o + 3] = h; nLbl++; } }
  /** Reserve a block of `lines` lines (widest `w`) anchored at (x, y = centre of the first line). */
  function placeL(x, y, w, px, lines, align, force) { return place(x, y, w, px, lines, align, force); }
  function place(x, y, w, px, lines, align, force) {
    const h = px * 1.2 * lines, x0 = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
    if (force) { lblAdd(x0, y - px * 0.6, w, h); return y; }
    for (let k = 0; k < 7; k++) { // nudge apart vertically: 0, +h, -h, +2h, -2h, +3h, -3h
      const dy = k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * h;
      if (!lblHit(x0, y - px * 0.6 + dy, w, h, true)) { lblAdd(x0, y - px * 0.6 + dy, w, h); return y + dy; }
    }
    return NaN;
  }
  /** Draw one label if it fits. */
  function ptx(str, x, y, c, align, px) {
    const yy = place(x, y, measure(str, px), px, 1, align, false);
    if (yy === yy) tx(str, x, yy, c, align, px);
  }
  /** Fixed centre cues (skill pop, deflect) claim their space before trackers and markers. */
  function teleTick(dt) { for (let k = 0; k < TELE; k++) if (teleT[k] > 0) { teleT[k] -= dt; if (teleT[k] <= 0) teleE[k] = null; } }
  function reserveFixed() {
    nLbl = 0; nEdge = 0;
    const s = skillPops[(skillHead - 1 + SKILLS) % SKILLS];
    if (s.age <= 1.2) lblAdd(cx - 120 * u, cy - 64 * u - fs * 0.7, 240 * u, fs * 1.4);
    if (deflect.age <= 1.5) lblAdd(cx - 150 * u, cy - 132 * u, 300 * u, 66 * u);
    if (nWarns) lblAdd(cx - 160 * u, cy + 98 * u, 320 * u, 44 * u); // last frame's warning line
    const t = game.mission && game.mission.timer;
    if (t && t.seconds != null) lblAdd(cx - 140 * u, 28 * u + 58 * u, 280 * u, 26 * u);   // mission timer
    const offT = 166 * u; // speed / altitude readouts beside the side bars
    lblAdd(cx - offT - 64 * u, cy - 14 * u, 64 * u, 60 * u); lblAdd(cx + offT, cy - 14 * u, 64 * u, 60 * u);
    const ps = game.player && game.player.state;
    if (ps === 'ready' || ps === 'landed' || ps === 'flipped') lblAdd(cx - 170 * u, cy - 92 * u, 340 * u, 270 * u); // ground panel
    if (game.touchUi && game.touchUi.visible && game.touchUi.rects) { for (const r of game.touchUi.rects()) lblAdd(r[0], r[1], r[2], r[3]); lblAdd(W - 230 * u, 0, 230 * u, 120 * u); lblAdd(W - 140 * u - 32 * u, 120 * u, 140 * u, 125 * u); }   // thumb buttons, and the battery block they push labels toward
  }
  function measure(str, px) {
    if (H.osd) { if (px < 12 * u || px < 12) px = Math.max(12, Math.round(12 * u)); return str.length * px * 0.6; } // same floor as ot(); a monospace glyph is 0.6 em wide
    if (px < 12) px = 12;
    const key = lastFontKey + px + '|' + str;
    let w = measureCache.get(key);
    if (w === undefined) { if (measureCache.size > 300) measureCache.clear(); font(px); w = ctx.measureText(str).width; measureCache.set(key, w); }
    return w;
  }
  function siteLong(id) { return SITE_SHORT[id] || upper(id); }

  function siteName(id) {
    const s = layoutSites()[id];
    return String((s && s.name) || SITE_SHORT[id] || id || 'SITE').toUpperCase();
  }
  function layoutSites() { return (game.world && game.world.layout && game.world.layout.sites) || LAYOUT.sites; }
  function setBanner(text, sub, dur, boss) { banner.text = text; banner.sub = sub; banner.t = 0; banner.dur = dur; banner.boss = boss; }
  function toast(text, kind) {
    const t = toasts[toastHead]; toastHead = (toastHead + 1) % TOASTS;
    t.text = String(text == null ? '' : text).toUpperCase(); t.kind = kind || 'info'; t.age = 0;
  }

  // ---- sizing ----
  let touchSized = false;
  function resize() {
    touchSized = !!(game.touchUi && game.touchUi.enabled);
    W = window.innerWidth || 1280; Hh = window.innerHeight || 720;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(Hh * dpr);
    hudScale = clamp((game.settings && +game.settings.hudScale) || 1, 0.6, 1.6);
    // narrow windows shrink the layout, but not below the point where 12 px text stops fitting its rows
    // on a phone (touch controls on) the readouts shrink further, so the thumbs and the feed keep their room
    u = clamp(Math.min(Hh / 720, W / 1100), game.touchUi && game.touchUi.enabled ? 0.62 : 0.88, 2.4) * hudScale;
    cx = W / 2; cy = Hh / 2; fs = Math.max(11, Math.round(16 * u));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    flashRed = edgeGradient('255,40,30'); flashWhite = edgeGradient('255,255,255'); flashWarm = 4;
    lastFontKey = '';
  }
  function edgeGradient(rgb) {
    const g = ctx.createRadialGradient(cx, cy, Math.min(W, Hh) * 0.28, cx, cy, Math.hypot(cx, cy));
    g.addColorStop(0, 'rgba(' + rgb + ',0)'); g.addColorStop(0.6, 'rgba(' + rgb + ',.28)'); g.addColorStop(1, 'rgba(' + rgb + ',.85)');
    return g;
  }
  if (typeof window !== 'undefined') window.addEventListener('resize', resize);
  resize();

  // ---- drawing primitives ----
  function font(px) {
    const key = H.weight + '|' + H.font;
    if (key !== lastFontKey) { lastFontKey = key; fontCache.clear(); }
    let f = fontCache.get(px);
    if (!f) { f = H.weight + ' ' + px + 'px ' + H.font; fontCache.set(px, f); }
    if (f !== curFont) { curFont = f; ctx.font = f; }
  }
  const fontCache = new Map();

  function setGlow(c) {
    if (H.outline) { ctx.shadowBlur = 0; ctx.shadowOffsetX = ctx.shadowOffsetY = 0; return; }
    if (H.glow) { ctx.shadowColor = c; ctx.shadowBlur = H.glow * Math.sqrt(u); ctx.shadowOffsetX = ctx.shadowOffsetY = 0; }
    else if (H.osd) { ctx.shadowColor = 'rgba(0,0,0,.9)'; ctx.shadowBlur = 0; ctx.shadowOffsetX = ctx.shadowOffsetY = 1.5 * u; }
    else { ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 3 * u; ctx.shadowOffsetX = ctx.shadowOffsetY = 0; }
  }
  let layerA = 1;  // alpha multiplier for the secondary (game) layer in the OSD look
  function ga(a) { ctx.globalAlpha = a * layerA; }
  function layer(a) { layerA = a; ctx.globalAlpha = a; }
  function plain() { ctx.shadowBlur = 0; ctx.shadowOffsetX = ctx.shadowOffsetY = 0; }
  const lwu = () => H.lw * (0.6 + 0.4 * u);

  function text(str, x, y, c, align, px) {
    if (px < 12) px = 12;
    font(px || fs);
    ctx.textAlign = align || 'left';
    if (H.outline) {
      ctx.shadowBlur = 0; ctx.shadowOffsetX = ctx.shadowOffsetY = 0;
      ctx.strokeStyle = H.outline; ctx.lineWidth = Math.max(3, 4.5 * u); ctx.strokeText(str, x, y);
    }
    setGlow(c); ctx.fillStyle = c; ctx.fillText(str, x, y);
  }
  function stk(c, lw) {
    lw = lw || lwu();
    if (H.outline) { plain(); ctx.strokeStyle = H.outline; ctx.lineWidth = lw + 4 * u; ctx.stroke(); }
    setGlow(c); ctx.strokeStyle = c; ctx.lineWidth = lw; ctx.stroke();
  }
  function fil(c) {
    if (H.outline) { plain(); ctx.strokeStyle = H.outline; ctx.lineWidth = 3 * u; ctx.stroke(); }
    setGlow(c); ctx.fillStyle = c; ctx.fill();
  }
  function rect(x, y, w, h, c) { setGlow(c); ctx.fillStyle = c; ctx.fillRect(x, y, w, h); }

  /** Horizontal meter. Non-OSD: outlined box with fill. OSD: segmented blocks. */
  function bar(x, y, w, h, v, c, tick) {
    v = clamp01(v);
    if (H.osd) {
      const N = 12, gap = 2 * u, seg = (w - gap * (N - 1)) / N, filled = Math.ceil(v * N - 1e-6);
      for (let i = 0; i < N; i++) rect(x + i * (seg + gap), y, seg, h, i < filled ? c : 'rgba(255,255,255,.16)');
    } else {
      plain(); ctx.fillStyle = H.panel; ctx.fillRect(x, y, w, h);
      const inset = Math.max(1.5, 2 * u * (H.outline ? 1 : 0.8));
      ctx.beginPath(); ctx.rect(x, y, w, h); stk(H.col, Math.min(lwu(), 2.5 * u));
      if (v > 0.005) rect(x + inset, y + inset, (w - inset * 2) * v, h - inset * 2, c);
    }
    if (tick != null) {
      ctx.beginPath(); const tx = x + w * tick; ctx.moveTo(tx, y - 3 * u); ctx.lineTo(tx, y + h + 3 * u); stk(H.warn, Math.max(1.5, 2 * u));
    }
    plain();
  }

  // ---- projection ----
  function view(x, y, z) {
    vx = M[0] * x + M[4] * y + M[8] * z + M[12];
    vy = M[1] * x + M[5] * y + M[9] * z + M[13];
    vz = M[2] * x + M[6] * y + M[10] * z + M[14];
  }
  function toScreen() { const k = 1 / -vz; sx = (vx * P0 * k * 0.5 + 0.5) * W; sy = (-vy * P5 * k * 0.5 + 0.5) * Hh; }

  // ---- per-frame model update ----
  function update(dt) {
    teleTick(dt || 0);
    if (bndT > 0) bndT -= dt || 0;
    if (raidT > 0) raidT -= dt || 0;
    if (heavyT > 0) heavyT -= dt || 0;
    // launch help: armed on the pad, only forward held (no climb) for 1.5 s
    const pl0 = game.player, c0 = game.input && game.input.controls, fl0 = pl0 && pl0.flight;
    if (pl0 && fl0 && fl0.armed && (pl0.state === 'ready' || pl0.state === 'landed') && c0 && (c0.forward || 0) > 0.3 && !((c0.vertical || 0) > 0.1) && !rateLayout(fl0)) fwdOnlyT += dt || 0;
    else fwdOnlyT = 0;
    if (!(dt > 0)) dt = 0;
    clock += dt;
    redFlash = Math.max(0, redFlash - dt * 2.2);
    whiteFlash = Math.max(0, whiteFlash - dt * 4);
    if (banner.dur > 0) { banner.t += dt; if (banner.t >= banner.dur) banner.dur = 0; }
    for (let i = 0; i < POPUPS; i++) popups[i].age += dt;
    for (let i = 0; i < TOASTS; i++) toasts[i].age += dt;
    for (let i = 0; i < SKILLS; i++) skillPops[i].age += dt;
    deflect.age += dt;
    for (let i = 0; i < hunters.length; i++) { const h = hunters[i]; if (h && (h.alive === false || h.hp <= 0)) hunters[i] = null; }
    // radio: pick up lines the director stored without an event
    const mc = game.mission && game.mission.comms;
    if (mc && mc.length) { const l = mc[mc.length - 1]; if (l !== lastSeenComm) { lastSeenComm = l; pushComm(l); } }

    const dsU = game.systems && game.systems.defense && game.systems.defense.sites;
    if (dsU) for (const id in dsU) { const a = !!dsU[id].underAttack; if (a && !atkPrev[id]) atkAt[id] = clock; atkPrev[id] = a; }
    const pl = game.player;
    // OSD flight timer, consumed capacity, link readouts
    if (pl && (pl.state === 'flying' || pl.state === 'launching')) {
      flyTime += dt;
      const b = pl.battery == null ? 1 : pl.battery;
      if (lastBat >= 0 && b < lastBat) mah += (lastBat - b) * OSD_PACK_MAH;
      lastBat = b;
    }
    latT -= dt;
    if (latT <= 0) {
      latT = 0.3;
      const q = pl && pl.signal != null ? clamp01(pl.signal) : 1, l = 1 - q;
      const jit = 0.5 + 0.5 * Math.sin(clock * 7.3) * Math.cos(clock * 2.9);
      latMs = Math.round(18 + l * l * 120 + jit * (3 + l * 40));
      rssi = Math.round(-42 - l * 58 - jit * 3);
    }

    // terrain proximity / bounds
    pullUp = false; outOfBounds = false; altitude = 0;
    if (pl && pl.pos && game.world && game.world.heightAt && pl.state !== 'selecting' && pl.state !== 'dead') {
      const hAt = game.world.surfaceAt || game.world.heightAt, p = pl.pos, v = pl.vel;
      const ground = hAt(p.x, p.z);
      altitude = p.y - ground;
      const spd = v ? Math.hypot(v.x, v.y, v.z) : 0;
      if (v && spd > 12 && pl.state === 'flying') {
        const ahead = hAt(p.x + v.x * 1.1, p.z + v.z * 1.1);
        const futureAlt = p.y + v.y * 1.1 - ahead;
        pullUp = (altitude < 16 && v.y < 2) || futureAlt < 5 || (v.y < -8 && altitude / -v.y < 1.6);
        const lim = (game.world.layout && game.world.layout.playRadius) || LAYOUT.playRadius;
        outOfBounds = Math.hypot(p.x, p.z) > lim - 40;
      }
    }
  }

  // ---- main draw ----
  function draw() {
    const hidden = !api.visible || game.state === 'menu';
    if (hidden) {
      if (!api.wasHidden) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height); api.wasHidden = true; }
      return;
    }
    api.wasHidden = false;
    if (canvas.width !== Math.round(W * dpr) || (window.innerHeight || 0) !== Hh || ((game.settings && +game.settings.hudScale) || 1) !== hudScale || !!(game.touchUi && game.touchUi.enabled) !== touchSized) resize();
    readTheme();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, Hh);
    ctx.save();
    ctx.textBaseline = 'middle'; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    curFont = ''; // ctx.save/restore resets font

    // camera matrices
    const cam = game.camera;
    M = null;
    if (cam && cam.matrixWorld && cam.matrixWorldInverse && cam.projectionMatrix) {
      cam.updateMatrixWorld();
      cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
      M = cam.matrixWorldInverse.elements;
      P0 = cam.projectionMatrix.elements[0]; P5 = cam.projectionMatrix.elements[5];
      const e = cam.matrixWorld.elements;
      fwdX = -e[8]; fwdZ = -e[10];
      hfov = 2 * Math.atan(1 / P0);
    } else if (game.player && game.player.flight && game.player.flight.forward) {
      fwdX = game.player.flight.forward.x; fwdZ = game.player.flight.forward.z;
    }
    let fl = Math.hypot(fwdX, fwdZ);
    if (fl < 0.05 && M) { const e = cam.matrixWorld.elements; fwdX = e[4]; fwdZ = e[6]; fl = Math.hypot(fwdX, fwdZ); }
    if (fl > 1e-4) { fwdX /= fl; fwdZ /= fl; } else { fwdX = 0; fwdZ = -1; }

    const pl = game.player;
    const pstate = pl ? pl.state : 'flying';
    const piloting = !!pl && (pstate === 'flying' || pstate === 'launching');
    const ground = !!pl && (pstate === 'ready' || pstate === 'landed' || pstate === 'flipped');
    const live = piloting || ground;
    const sys = game.systems || {};
    readMission();
    collectSites(sys);
    reserveFixed();
    const lay = (game.settings && game.settings.hudLayout) || 'full';
    showGame = lay !== 'osd'; showObj = tabHeld || (game.touchUi && game.touchUi.enabled ? !!game.touchUi.objOpen : lay === 'full');
    { const ac = game.mission && game.mission.active; rdDown = !!(ac && ac.radarDown > 0); }

    // the first frames draw both edge flashes almost invisibly, so the browser builds their gradient fill now and not on the first ram
    if (flashWarm > 0) { flashWarm--; ga(0.012); ctx.fillStyle = flashWhite; ctx.fillRect(0, 0, W, Hh); ctx.fillStyle = flashRed; ctx.fillRect(0, 0, W, Hh); ga(1); }
    if (whiteFlash > 0.01) { ga(whiteFlash); ctx.fillStyle = flashWhite; ctx.fillRect(0, 0, W, Hh); ga(1); }
    if (redFlash > 0.01) { ga(Math.min(1, redFlash)); ctx.fillStyle = flashRed; ctx.fillRect(0, 0, W, Hh); ga(1); }

    if (H.osd) { drawOSD(pl, pstate, piloting, sys, ground); ctx.restore(); return; }

    lblAdd(0, 0, 270 * u, objBottom + 6 * u);
    if (live && M) {
      drawEnemies();
      drawMarkers();
      drawEdges();
      if (piloting) drawFlightPath();
    }
    if (live) { drawReticle(); aimPoint(game.player); }
    captureHint(); centreCaptions(); breakCue(); ramPopup();
    if (showGame) drawScoreBlock(sys);
    objBottom = showObj ? drawObjectives(22 * u, 112 * u, Math.round(fs * 0.95), Math.max(21 * u, fs * 0.95 * 1.32)) : 112 * u;
    drawTopCentre(sys);
    if (live) drawGauges(pl, pstate);
    drawRadar(pl, sys);
    drawComms(cx, Hh - 34 * u, true);
    if (pstate !== 'selecting') { drawPopups(); drawSkillPops(); buildWarnings(pl, sys); drawWarnings(); drawBanner(sys); drawDeflect(); }
    if (pl && pstate === 'selecting') drawSelect(pl, sys);
    else if (pl && pstate === 'launching') drawLaunching();
    else if (ground) drawGroundPanel(pl, pstate);
    ctx.restore();
  }

  // ================================================================ shared campaign elements (both styles)
  let rdDown = false;      // Dark Relay: mission.active.radarDown hides the scope and every threat marker
  let showGame = true, showObj = true, objBottom = 300, topLeftEnd = 0, topRightStart = 1e9, flightRowY = 0, sitesRight = 0;
  function readMission() {
    const m = game.mission;
    misDef = (m && m.def) || null;
    misOn = !!misDef && misDef.id !== 'endless' && game.mode !== 'endless';
  }
  const isBaseSite = id => id === 'village' || id === 'plant' || id === 'relay';
  /** Sites shown this frame: the mission's own sites first, then extra (non-base) sites that appeared. */
  function collectSites(sys) {
    nSites = 0;
    const ds = sys.defense && sys.defense.sites; if (!ds) return;
    const ms = game.mission && game.mission.sites;
    if (misOn) { // campaign: exactly the mission's sites (defended + watched), possibly none
      if (ms && ms.length) { for (let i = 0; i < ms.length && nSites < MAX_SITES; i++) if (ds[ms[i].id]) siteList[nSites++] = ms[i].id; }
      else if (misDef.sites) for (let i = 0; i < misDef.sites.length && nSites < MAX_SITES; i++) if (ds[misDef.sites[i]]) siteList[nSites++] = misDef.sites[i];
      return;
    }
    const want = misDef && misDef.sites && misDef.sites.length ? misDef.sites : null;
    if (want) {
      for (let i = 0; i < want.length && nSites < MAX_SITES; i++) if (ds[want[i]]) siteList[nSites++] = want[i];
      for (const id in ds) {
        if (nSites >= MAX_SITES) break;
        if (isBaseSite(id) || want.indexOf(id) >= 0) continue;
        siteList[nSites++] = id;
      }
    } else for (const id in ds) { if (nSites < MAX_SITES) siteList[nSites++] = id; }
  }
  /** Can this site lose the run (gets the fail tick)? */
  function missionSite(id) { const ms = game.mission && game.mission.sites; if (ms) for (let i = 0; i < ms.length; i++) if (ms[i].id === id) return ms[i]; return null; }
  function siteCritical(id) {
    const m = misOn && missionSite(id); if (m) return m.failAt != null;
    if (misOn && misDef.sites) return misDef.sites.indexOf(id) >= 0;
    return id === 'village' || id === 'plant';
  }
  function siteFail(id) {
    const m = misOn && missionSite(id); if (m && typeof m.failAt === 'number') return m.failAt;
    const f = misDef && (misDef.siteFail || misDef.failAt || misDef.fail);
    return f && typeof f[id] === 'number' ? f[id] : FAIL_FRACTION;
  }
  const tx = (str, x, y, c, align, px) => (H.osd ? ot(str, x, y, c, align, px) : text(str, x, y, c, align, px));
  const segBar = (x, y, w, h, v, n, c, tick) => (H.osd ? oseg(x, y, w, h, v, n, c, tick) : bar(x, y, w, h, v, c, tick));
  const line = (c, lw) => (H.osd ? ol(c, lw) : stk(c, lw));
  const fill = c => (H.osd ? ofl(c) : fil(c));
  function hunting(e) { for (let i = 0; i < hunters.length; i++) if (hunters[i] === e) return true; return false; }
  function anyHunter() { for (let i = 0; i < hunters.length; i++) if (hunters[i]) return true; return false; }
  const jamLevel = () => { const s = game.systems && game.systems.signal; return s && s.jammed > 0 ? clamp01(s.jammed) : 0; };

  // ---- objectives: box = primary, diamond = bonus; filled + tick when done, X when failed
  function drawObjectives(x, y0, px, lh) {
    const m = game.mission, list = m && m.objectives;
    if (!list || !list.length) return y0;
    let y = y0, shown = 0;
    const bs = px * 0.62;
    let curObj = -1; // the current objective: the first open primary one, else the first open one
    for (let i = 0; i < list.length; i++) { const o = list[i]; if (o && o.state === 'active' && o.kind !== 'bonus') { curObj = i; break; } }
    if (curObj < 0) for (let i = 0; i < list.length; i++) { const o = list[i]; if (o && o.state === 'active') { curObj = i; break; } }
    for (let i = 0; i < list.length && shown < 8; i++) {
      const o = list[i]; if (!o || o.state === 'hidden') continue;
      shown++;
      const done = o.state === 'done', failed = o.state === 'failed', bonus = o.kind === 'bonus';
      const hlAt = objHl.get(o.id), hl = hlAt != null && clock - hlAt < 2.2;
      const cur = i === curObj, c = failed ? H.hot : done ? H.dim : cur ? H.hi : H.col;
      if (hl && !blinkOn(4)) ga(0.35);
      else if (!cur && !done && !failed) ga(0.68);           // the rest: dim, so the eye lands on "what now"
      if (cur) { // pointer at the current objective
        const ax0 = x - bs * 0.55, ay0 = y;
        ctx.beginPath(); ctx.moveTo(ax0 - bs * 0.55, ay0 - bs * 0.6); ctx.lineTo(ax0 + bs * 0.25, ay0); ctx.lineTo(ax0 - bs * 0.55, ay0 + bs * 0.6); ctx.closePath();
        if (H.osd) { ctx.strokeStyle = '#000'; ctx.lineWidth = 3; ctx.stroke(); }
        plain(); ctx.fillStyle = H.hi; ctx.fill();
      }
      // glyph
      const gx = x + bs * 0.6, gy = y;
      ctx.beginPath();
      if (bonus) { ctx.moveTo(gx, gy - bs * 0.62); ctx.lineTo(gx + bs * 0.62, gy); ctx.lineTo(gx, gy + bs * 0.62); ctx.lineTo(gx - bs * 0.62, gy); ctx.closePath(); }
      else ctx.rect(gx - bs / 2, gy - bs / 2, bs, bs);
      if (done) fill(c); else line(c, Math.max(1.2, 1.4 * u));
      if (done || failed) {
        ctx.beginPath();
        if (done) { ctx.moveTo(gx - bs * 0.3, gy); ctx.lineTo(gx - bs * 0.05, gy + bs * 0.28); ctx.lineTo(gx + bs * 0.38, gy - bs * 0.3); plain(); ctx.strokeStyle = H.osd ? '#000' : '#101418'; ctx.lineWidth = Math.max(1.4, 1.6 * u); ctx.stroke(); }
        else { ctx.moveTo(gx - bs * 0.32, gy - bs * 0.32); ctx.lineTo(gx + bs * 0.32, gy + bs * 0.32); ctx.moveTo(gx + bs * 0.32, gy - bs * 0.32); ctx.lineTo(gx - bs * 0.32, gy + bs * 0.32); line(H.hot, Math.max(1.2, 1.4 * u)); }
      }
      const lines = wrapText(bonus ? 'Bonus: ' + (o.text || '') : (o.text || ''), OBJ_CH, 3);
      const tx0 = x + bs * 1.6 + 6 * u;
      for (let k = 0; k < lines.length; k++) {
        const last = k === lines.length - 1;
        tx(lines[k], tx0, y, c, 'left', px);
        if (done) { const w0 = measure(lines[k], px); plain(); ctx.fillStyle = H.dim; ctx.fillRect(tx0, y - Math.max(1, u * 0.8), w0, Math.max(1.5, 1.6 * u)); } // struck through
        if (last && o.count && !done) tx(String(o.count), tx0 + measure(lines[k], px) + px * 0.6, y, H.hi, 'left', px);
        y += lh;
      }
      if (o.progress != null && !done && !failed) {
        segBar(tx0, y - lh * 0.45, 110 * u, 4 * u, o.progress, 10, H.col, null);
        y += lh * 0.45;
      }
      ga(1);
      y += lh * 0.25;
    }
    return y;
  }

  // ---- mission timer
  function drawTimeLeft(y, px) {
    const m = game.mission; if (!m) return false;
    let left = m.timeLeft;
    if (left == null) { const lim = m.limit != null ? m.limit : m.def && m.def.limit; if (lim != null && m.time != null) left = lim - m.time; }
    if (left == null || !(left <= 90) || m.state === 'ended' || m.state === 'idle') return false;
    left = Math.max(0, left);
    const hot = left <= 20;
    if (hot && !blinkOn(2)) ga(0.4);
    tx(cf(598, Math.ceil(left), timeLeftStr), cx, y, hot ? H.hot : H.wrn, 'center', px);
    ga(1);
    return true;
  }
  const timeLeftStr = n => 'TIME LEFT ' + mmss(n);
  function drawTimer(y, px) {
    const t = game.mission && game.mission.timer;
    if (!t || t.seconds == null) return drawTimeLeft(y, px);
    if (drawTimeLeft(y + px * 1.3, Math.round(px * 0.85))) { /* both clocks */ }
    const warn = t.warn === true || (typeof t.warn === 'number' && t.seconds <= t.warn);
    const s = Math.max(0, t.seconds), str = t.text ? upper(t.text) : (t.label ? upper(t.label) + ' ' : '') + mmss(Math.ceil(s));
    if (warn && !blinkOn(2)) ga(0.45);
    tx(H.osd ? str : str, cx, y, warn ? H.wrn : H.col, 'center', px);
    ga(1);
    return true;
  }

  // ---- radio: newest line typed out, the one before it dimmed
  function drawComms(x, yb, centred) {
    if (!commsN) return;
    const sm = Math.max(13, Math.round(fs * (H.osd ? 0.9 : 0.95))), lh = sm * 1.35, al = centred ? 'center' : 'left';
    let y = yb, shown = 0;
    for (let k = 0; k < commsN && shown < 2; k++) {
      const c = comms[(commsHead - 1 - k + COMMS * 2) % COMMS];
      const age = clock - c.t, life = 7 + c.len * 0.06;
      if (age > life + (k === 0 ? 0 : 3)) break;
      const fade = k === 0 ? 1 - smooth(life - 0.6, life, age) : 0.8 * (1 - smooth(life + 2.4, life + 3, age));
      if (fade <= 0.02) continue;
      if (c.osd !== H.osd || !c.L) { c.L = wrapText(c.body, COM_CH, 3).slice(); c.osd = H.osd; }
      const L = c.L, n = L.length;
      let typed = k === 0 ? Math.floor(age * 60) : 1e9;
      const hot = c.kind === 'bad' || c.kind === 'warn';
      // dark strip behind the block so it reads over bright sky
      let wMax = 0; for (let q = 0; q < n; q++) wMax = Math.max(wMax, measure(L[q], sm));
      const bw = wMax + 20 * u, bh = n * lh + 6 * u, top = y - (n - 1) * lh - lh * 0.5 - 3 * u;
      ga(fade); plain(); ctx.fillStyle = H.osd ? 'rgba(0,0,0,.5)' : H.panel; ctx.fillRect(centred ? x - bw / 2 : x - 10 * u, top, bw, bh);
      const col = k > 0 ? H.dim : hot ? H.hot : c.kind === 'good' ? H.good : H.col; // the newest line bright, the older one dim
      for (let q = 0; q < n; q++) {
        const line0 = L[q], part = typed >= line0.length ? line0 : typed > 0 ? line0.slice(0, typed) : '';
        typed -= line0.length;
        if (part) tx(part, x, top + 3 * u + lh * 0.5 + q * lh, col, al, sm);
      }
      y = top - lh * 0.6;
      shown++;
    }
    ga(1);
  }

  // ---- skill bonus pops (above the crosshair, stacked)
  function drawSkillPops() {
    // one short centred line (the newest bonus) that fades out over 1.2 s
    const s = skillPops[(skillHead - 1 + SKILLS) % SKILLS];
    if (s.age > 1.2) return;
    const px = Math.round(fs * (H.osd ? 0.95 : 1.1));
    ga(s.age < 0.08 ? s.age / 0.08 : 1 - smooth(0.7, 1.2, s.age));
    tx(s.label + (s.pts ? ' ' + s.pts : ''), cx, cy - (deflect.age <= 1.5 ? 160 : 64) * u, H.hi, 'center', px);
    ga(1);
  }

  // ---- armour deflect cue under the crosshair
  function deflectStr() {
    const k = kmh(deflect.need) * 10000 + (deflect.speed ? kmh(deflect.speed) : 0);
    if (strN[6] !== k) { strN[6] = k; strS[6] = 'NEED ' + kmh(deflect.need) + ' KM/H' + (deflect.speed ? ', HIT AT ' + kmh(deflect.speed) : ''); }
    return strS[6];
  }
  function drawDeflect() {
    if (deflect.age > 1.5) return;
    ga(1 - smooth(1.1, 1.5, deflect.age));
    const big = Math.round(fs * (H.osd ? 1.3 : 1.5)), sm = Math.round(fs * 0.78), y0 = cy - 118 * u; // above the crosshair, clear of the target's RAM tag
    tx('TOO SLOW', cx, y0, H.hot, 'center', big);
    tx(deflectStr(), cx, y0 + big * 0.6 + sm * 0.6 + 6 * u, H.col, 'center', sm);
    if (deflect.weak) tx(cs(21, kmh(deflect.weak), H.osd ? 'REAR OR TOP: ' : 'Rear or top: ', H.osd ? ' KM/H' : ' km/h'), cx, y0 + big * 0.6 + sm * 1.8 + 10 * u, H.hi, 'center', sm);
    ga(1);
  }

  // ---- mission markers on screen (edge-clamped with an arrow when off screen)
  const distO = n => (n < 0 ? -n : n) >= 1000 ? ((n < 0 ? -n : n) / 1000).toFixed(1) + 'KM' : (n < 0 ? -n : n) + 'M';
  const distL = n => (n < 0 ? -n : n) >= 1000 ? ((n < 0 ? -n : n) / 1000).toFixed(1) + ' km' : (n < 0 ? -n : n) + ' m';
  const distLm = n => n + 'm';
  const gateStr = n => (H.osd ? 'GATE ' + distO(n) : 'Gate ' + distL(n));
  const landStr = n => (H.osd ? 'LAND ' + distO(n) : 'Land ' + distL(n));
  function markerColor(k) { return k === 'threat' ? H.hot : k === 'friendly' && !H.osd ? H.good : H.col; }
  function markerGlyph(kind, x, y, s, c) {
    ctx.beginPath();
    if (kind === 'objective' || kind === 'threat') { ctx.moveTo(x, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s, y); ctx.closePath(); line(c, Math.max(1.4, 1.7 * u)); if (kind === 'threat') { ctx.beginPath(); ctx.arc(x, y, s * 0.28, 0, 6.2832); fill(c); } }
    else if (kind === 'friendly') { ctx.rect(x - s * 0.8, y - s * 0.8, s * 1.6, s * 1.6); line(c, Math.max(1.4, 1.6 * u)); ctx.beginPath(); ctx.rect(x - s * 0.3, y - s * 0.3, s * 0.6, s * 0.6); fill(c); }
    else if (kind === 'land') {
      ctx.rect(x - s, y - s, s * 2, s * 2); line(c, Math.max(1.4, 1.6 * u));
      ctx.beginPath(); ctx.moveTo(x - s * 0.45, y - s * 0.55); ctx.lineTo(x - s * 0.45, y + s * 0.55); ctx.moveTo(x + s * 0.45, y - s * 0.55); ctx.lineTo(x + s * 0.45, y + s * 0.55); ctx.moveTo(x - s * 0.45, y); ctx.lineTo(x + s * 0.45, y); line(c, Math.max(1.3, 1.5 * u));
    } else if (kind === 'gate') { ctx.arc(x, y, s, 0, 6.2832); line(c, Math.max(1.4, 1.7 * u)); }
    else { ctx.arc(x, y, s * 0.55, 0, 6.2832); line(c, Math.max(1.3, 1.5 * u)); ctx.beginPath(); ctx.arc(x, y, s * 0.18, 0, 6.2832); fill(c); }
  }
  function drawMarkers() {
    const list = game.mission && game.mission.markers;
    primBrg = NaN;
    if (!list || !list.length || !M) return;
    const pp = game.player && game.player.pos;
    const n = Math.min(list.length, MAX_MARKERS), sm = Math.round(fs * (H.osd ? 0.68 : 0.8));
    const primI = primaryMarker(list, n);
    const mg = 34 * u, rx = W * 0.36, ry = Hh * 0.38;
    let firstGate = true;
    for (let i = 0; i < n; i++) {
      const m = list[i]; if (!m || !m.pos) continue;
      const kind = m.kind || 'waypoint', c = markerColor(kind);
      const fol = kind === 'threat' && m.follow && m.follow.alive !== false ? m.follow : null;
      if (i === primI) { if (kind === 'gate') firstGate = false; drawPrimary(m, i, kind, pp); continue; }
      if (!showGame && kind !== 'gate' && kind !== 'land') continue;
      if (rdDown && kind === 'threat') continue;
      view(m.pos.x, m.pos.y, m.pos.z);
      const d = pp ? Math.hypot(m.pos.x - pp.x, m.pos.y - pp.y, m.pos.z - pp.z) : Math.sqrt(vx * vx + vy * vy + vz * vz);
      const isGate = kind === 'gate', nextGate = isGate && firstGate;
      if (isGate) firstGate = false;
      const dr = d >= 1000 ? Math.round(d / 100) * 100 : Math.round(d);
      const dStr = cf(20 + i, dr * (H.osd ? 1 : -1), H.osd ? distO : distL);
      if (vz < -0.5) {
        toScreen();
        if (sx > mg && sx < W - mg && sy > mg && sy < Hh - mg) {
          if (fol) continue; // the enemy tracker already labels it
          if (isGate) {
            const r = clamp((m.radius || 8) * P5 / -vz * Hh * 0.5, 7 * u, Hh * 0.46);
            ga(nextGate ? (r > Hh * 0.2 ? 0.7 : 1) : 0.45);
            ctx.beginPath(); ctx.arc(sx, sy, r, 0, 6.2832); line(c, Math.max(1.6, (nextGate ? 2.2 : 1.4) * u));
            if (nextGate) { // four inner ticks make it read as a ring to fly through
              ctx.beginPath();
              for (let k = 0; k < 4; k++) { const a = k * 1.5708 + 0.785; ctx.moveTo(sx + Math.cos(a) * r, sy + Math.sin(a) * r); ctx.lineTo(sx + Math.cos(a) * (r - 7 * u), sy + Math.sin(a) * (r - 7 * u)); }
              line(c, Math.max(1.4, 1.6 * u));
              if (r < Hh * 0.3) ptx(cf(50 + i, dr, gateStr), sx, sy + r + 11 * u, c, 'center', sm);
            }
            ga(1);
          } else {
            const s = (kind === 'waypoint' ? 6 : 8) * u;
            markerGlyph(kind, sx, sy, s, c);
            if (m.label) ptx(H.osd ? upper(m.label) : m.label, sx, sy - s - 9 * u, c, 'center', sm);
            ptx(dStr, sx, sy + s + 10 * u, c, 'center', sm);
          }
          continue;
        }
      }
      if (isGate && !nextGate) continue;
      let ax = vx, ay = -vy;
      if (vz > -0.5 && Math.abs(ax) < 1e-3 && Math.abs(ay) < 1e-3) ay = 1;
      const l = Math.hypot(ax, ay) || 1; ax /= l; ay /= l;
      if (fol) { // a followed threat already has its enemy chevron when it ranks; queue it as a threat otherwise
        let dup = false; for (let k = 0; k < nEdge; k++) if (edgeSrc[k] === 0 && game.enemies.list[arrowIdx[edgeRef[k]]] === fol) { dup = true; break; }
        if (dup) continue;
      }
      pushEdge(1, i, Math.atan2(ay, ax), kind === 'threat' ? 1 + d / 5000 : 0, kind, ax, ay, dr);
    }
    plain();
  }
  /** The one waypoint to fly to now: an explicit primary, else the next ring, a landing pad, an objective. */
  const PRIM_ORDER = ['gate', 'land', 'objective', 'waypoint', 'friendly'];
  function primaryMarker(list, n) {
    for (let i = 0; i < n; i++) if (list[i] && list[i].primary && list[i].pos) return i;
    for (let r = 0; r < PRIM_ORDER.length; r++) for (let i = 0; i < n; i++) { const m = list[i]; if (m && m.pos && (m.kind || 'waypoint') === PRIM_ORDER[r]) return i; }
    return -1;
  }
  let primBrg = NaN, primKey = '', primName = '';
  const primDist = n => (n >= 1000 ? (n / 1000).toFixed(1) + 'KM' : n + 'M');
  function primLabel(m, kind) {
    const key = kind + '|' + (m.label || '');
    if (key !== primKey) { primKey = key; primName = m.label ? upper(m.label) : kind === 'gate' ? 'NEXT RING' : kind === 'land' ? 'LAND HERE' : 'OBJECTIVE'; }
    return primName;
  }
  /** Emphasised cue for the primary waypoint: big glyph and distance on screen, a big outlined edge arrow
   *  with name, distance and TURN LEFT / RIGHT / BEHIND YOU when it is more than 60 degrees off the nose. */
  function drawPrimary(m, i, kind, pp) {
    const place = (x, y, w, px, ln, al) => { const r = placeL(x, y, w, px, ln, al, false); return r === r ? r : placeL(x, y, w, px, ln, al, true); };
    const c = H.osd ? H.col : markerColor(kind) === H.hot ? H.hot : H.hi;
    const d = pp ? Math.hypot(m.pos.x - pp.x, m.pos.y - pp.y, m.pos.z - pp.z) : 0;
    const dr = d >= 1000 ? Math.round(d / 100) * 100 : Math.round(d);
    if (pp) { primBrg = Math.atan2(m.pos.x - pp.x, -(m.pos.z - pp.z)) * RAD2DEG; if (primBrg < 0) primBrg += 360; }
    const name = primLabel(m, kind), dS = cf(590, dr, primDist), big = Math.max(14, Math.round(fs * 1.0));
    view(m.pos.x, m.pos.y, m.pos.z);
    const off = Math.atan2(Math.hypot(vx, vy), -vz);
    const mg = 40 * u;
    if (vz < -0.5) {
      toScreen();
      if (sx > mg && sx < W - mg && sy > mg && sy < Hh - mg) {
        if (kind === 'gate') {
          const r = clamp((m.radius || 8) * P5 / -vz * Hh * 0.5, 10 * u, Hh * 0.46);
          ga(r > Hh * 0.2 ? 0.75 : 1);
          ctx.beginPath(); ctx.arc(sx, sy, r, 0, 6.2832); ctx.strokeStyle = 'rgba(0,0,0,.8)'; ctx.lineWidth = Math.max(4.5, 4.6 * u); ctx.stroke();
          ctx.strokeStyle = c; ctx.lineWidth = Math.max(2.4, 2.6 * u); ctx.stroke();
          ctx.beginPath();
          for (let k = 0; k < 4; k++) { const a = k * 1.5708 + 0.785; ctx.moveTo(sx + Math.cos(a) * r, sy + Math.sin(a) * r); ctx.lineTo(sx + Math.cos(a) * (r - 9 * u), sy + Math.sin(a) * (r - 9 * u)); }
          ctx.lineWidth = Math.max(2.2, 2.4 * u); ctx.stroke();
          ga(1); plain();
          if (r < Hh * 0.3) { const ly = place(sx, sy + r + big * 0.9, measure(dS, big), big, 1, 'center', false);  tx(dS, sx, ly, c, 'center', big); }
        } else {
          const s = 13 * u;
          ctx.beginPath(); ctx.moveTo(sx, sy - s); ctx.lineTo(sx + s, sy); ctx.lineTo(sx, sy + s); ctx.lineTo(sx - s, sy); ctx.closePath();
          ctx.strokeStyle = 'rgba(0,0,0,.8)'; ctx.lineWidth = Math.max(4.5, 4.6 * u); ctx.stroke(); ctx.strokeStyle = c; ctx.lineWidth = Math.max(2.4, 2.6 * u); ctx.stroke();
          ctx.beginPath(); ctx.arc(sx, sy, s * 0.25, 0, 6.2832); plain(); ctx.fillStyle = c; ctx.fill();
          const ly = place(sx, sy - s - big * 0.8, measure(name, big), big, 1, 'center', false);  tx(name, sx, ly, c, 'center', big);
          const ly2 = place(sx, sy + s + big * 0.9, measure(dS, big), big, 1, 'center', false);  tx(dS, sx, ly2, c, 'center', big);
        }
        return;
      }
    }
    // off screen: a big outlined arrow on the edge that points the way to turn
    let ax = vx, ay = -vy;
    if (vz > -0.5 && Math.abs(ax) < 1e-3 && Math.abs(ay) < 1e-3) ay = 1;
    let l = Math.hypot(ax, ay) || 1; ax /= l; ay /= l;
    if (off > 1.047) { // well off the nose: the arrow goes on the side you turn toward
      ax = vx < 0 ? -1 : 1; ay = clamp(ay, -0.35, 0.35); l = Math.hypot(ax, ay); ax /= l; ay /= l;
    }
    const rx = W * 0.42 - 30 * u, ry = Hh * 0.40 - 30 * u;
    let px = cx + ax * rx, py = cy + ay * ry;
    const ang = Math.atan2(ay * ry, ax * rx), s = 17 * u;
    // slide along the edge out of reserved blocks (objective list, radio, scope, timer)
    const lw0 = measure(name + '  ' + dS, big), lh0 = big * (off > 1.047 ? 2.6 : 1.4);
    const busy = (x, y) => lblHit(x - s * 1.6, y - s * 1.6, s * 3.2, s * 3.2, false) || lblHit(clamp(x - ax * 70 * u, 90 * u, W - 90 * u) - lw0 / 2, clamp(y - ay * 44 * u, 60 * u, Hh - 60 * u) - big * 0.7, lw0, lh0, false);
    const side = Math.abs(ax) > Math.abs(ay), px0 = px, py0 = py;
    for (let k = 0; k < 20 && busy(px, py); k++) {
      const o = (k % 2 ? -1 : 1) * 26 * u * Math.ceil((k + 1) / 2);
      if (side) py = clamp(py0 + o, 70 * u, Hh - 70 * u); else px = clamp(px0 + o, 120 * u, W - 120 * u);
    }
    ctx.save(); ctx.translate(px, py); ctx.rotate(ang);
    ctx.beginPath(); ctx.moveTo(s * 1.5, 0); ctx.lineTo(-s * 0.7, -s * 1.05); ctx.lineTo(-s * 0.25, 0); ctx.lineTo(-s * 0.7, s * 1.05); ctx.closePath();
    ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(0,0,0,.9)'; ctx.lineWidth = Math.max(4, 4 * u); ctx.stroke();
    ctx.fillStyle = c; ctx.fill();
    ctx.restore(); plain();
    // name and distance beside it (inward), then the turn word
    const tx0 = clamp(px - ax * 70 * u, 90 * u, W - 90 * u), ty0 = clamp(py - ay * 44 * u, 60 * u, Hh - 60 * u);
    lblAdd(px - s * 1.6, py - s * 1.6, s * 3.2, s * 3.2);
    const lab = name + '  ' + dS;
    const ly = place(tx0, ty0, measure(lab, big), big, off > 1.047 ? 2.2 : 1, 'center', true);
    tx(name, tx0 - measure(dS, big) / 2 - big * 0.4, ly, c, 'center', big);
    tx(dS, tx0 + measure(name, big) / 2 + big * 0.4, ly, c, 'center', big);
    if (off > 1.047) {
      const word = off > 2.36 ? 'BEHIND YOU' : vx < 0 ? 'TURN LEFT' : 'TURN RIGHT';
      tx(word, tx0, ly + big * 1.35, c, 'center', Math.round(big * 1.12));
    }
  }
  function drawMarkerEdge(m, i, ax, ay, dr, count) {
    const kind = m.kind || 'waypoint', c = markerColor(kind), sm = Math.round(fs * (H.osd ? 0.68 : 0.8));
    const rx = W * 0.36, ry = Hh * 0.38;
    let px = cx + ax * rx, py = cy + ay * ry;
    const gate = kind === 'gate', ang = Math.atan2(ay * ry, ax * rx), s = (gate ? 11 : 7) * u;
    // keep the edge marker out of reserved blocks (objective list, radio, scope): slide it along the edge
    const px0 = px, py0 = py, side = Math.abs(ax) > Math.abs(ay);
    for (let k = 0; k < 16 && lblHit(px - 14 * u, py - 14 * u, 28 * u, 28 * u, false); k++) {
      const o = (k % 2 ? -1 : 1) * 30 * u * Math.ceil((k + 1) / 2);
      if (side) py = clamp(py0 + o, 40 * u, Hh - 40 * u); else px = clamp(px0 + o, 40 * u, W - 40 * u);
    }
    lblAdd(px - 12 * u, py - 12 * u, 24 * u, 24 * u);
    ctx.save(); ctx.translate(px, py); ctx.rotate(ang);
    ctx.beginPath(); ctx.moveTo(s * 1.9, 0); ctx.lineTo(s * 0.9, -s * 0.8); ctx.moveTo(s * 1.9, 0); ctx.lineTo(s * 0.9, s * 0.8);
    if (gate) { // the next ring: larger, bright, with a dark edge so it reads over haze and sky
      ctx.lineCap = 'round'; ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.lineWidth = Math.max(4.5, 5 * u); ctx.stroke();
      ctx.strokeStyle = H.osd ? H.col : c; ctx.lineWidth = Math.max(2.2, 2.6 * u); ctx.stroke();
    } else line(c, Math.max(1.6, 2 * u));
    ctx.restore();
    if (gate) { ctx.beginPath(); ctx.arc(px, py, 7.5 * u, 0, 6.2832); ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.lineWidth = Math.max(4, 4.5 * u); ctx.stroke(); ctx.strokeStyle = H.osd ? H.col : c; ctx.lineWidth = Math.max(2, 2.2 * u); ctx.stroke(); plain(); }
    else markerGlyph(kind, px, py, 5.5 * u, c);
    const dStr = cf(20 + i, dr * (H.osd ? 1 : -1), H.osd ? distO : distL);
    const lab = kind === 'gate' ? cf(50 + i, dr, gateStr) : kind === 'land' ? cf(80 + i, dr, landStr) : dStr;
    ptx(count > 1 ? count + (H.osd ? 'X ' : 'x ') + lab : lab, px - ax * (gate ? 30 : 24) * u, py - ay * (gate ? 20 : 14) * u + (ay > 0.5 ? -4 * u : 6 * u), gate && H.osd ? H.col : c, 'center', gate ? Math.round(fs * 0.8) : sm);
  }
  /** Markers on a radar / scope disc (centre rx, ry, radius R). */
  function radarMarkers(pp, rx, ry, R, rightX, rightZ) {
    const list = game.mission && game.mission.markers; if (!list || !list.length) return;
    const n = Math.min(list.length, MAX_MARKERS);
    let firstGate = true;
    for (let i = 0; i < n; i++) {
      const m = list[i]; if (!m || !m.pos) continue;
      const kind = m.kind || 'waypoint';
      if (kind === 'gate') { if (!firstGate) continue; firstGate = false; }
      radarXY(m.pos.x - pp.x, m.pos.z - pp.z, rightX, rightZ, R, 0.94);
      markerGlyph(kind, rx + rpx, ry + rpy, (kind === 'waypoint' ? 3.6 : 3.4) * u, markerColor(kind));
    }
  }

  // ---- pre-flight (ready) and landed panels
  function deployHint(n) {
    if (deviceIsTouch()) return n === 1 ? 'TAP PAD 1 TO DEPLOY' : 'TAP A PAD BUTTON TO DEPLOY';
    if (deviceIsPad()) return n === 1 ? 'D-PAD LEFT TO DEPLOY' : n === 2 ? 'D-PAD LEFT / UP TO DEPLOY' : 'D-PAD LEFT / UP / RIGHT TO DEPLOY';
    return n === 1 ? 'PRESS 1 TO DEPLOY' : n === 2 ? 'PRESS 1 OR 2 TO DEPLOY' : 'PRESS 1  2  3 TO DEPLOY';
  }
  function deviceIsPad() { const c = game.input && game.input.controls; return !!c && c.device === 'gamepad'; }
  function deviceIsTouch() { const c = game.input && game.input.controls; return !!c && c.device === 'touch'; }
  function padName(pl) {
    const p = pl.onPad || (game.world && game.world.pads && game.world.pads[pl.lastPad || 0]);
    if (!p) return '';
    const nm = upper(p.name || 'PAD'), lb = p.label ? upper(p.label) : '';
    return lb && lb !== nm ? nm + ' - ' + lb : nm;
  }
  /** Rate layout (acro, or angle with a rigid camera): arming is its own switch and W / RT is the collective. */
  function rateLayout(fl) {
    const st = game.settings || {};
    return (fl.mode || st.flightMode) === 'acro' || !!(fl.rigid || st.rigidCam);
  }
  // live key names for the prompts (rebinding), rebuilt only when the bindings change
  let kVer = -1; const KS = Object.create(null);
  function ks(id, build) {
    const v0 = getKeysVersion();
    if (v0 !== kVer) { kVer = v0; for (const k in KS) delete KS[k]; }
    let v = KS[id]; if (v === undefined) v = KS[id] = build();
    return v;
  }
  const kn = a => { const c = keysOf(a)[0]; return c ? keyLabel(c).toUpperCase() : 'UNBOUND'; };
  const pitStr = n => n + 'S LEFT';
  /** What-to-press prompts (arm, lift off, flip, land): one style, one place below the crosshair. */
  const promptY = () => cy + 80 * u;
  function promptLine(str, y, c) {
    const px = Math.max(14, Math.round(fs * 1.08)), w = measure(str, px) + 26 * u, h = px * 1.55;
    plain(); ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(cx - w / 2, y - h / 2, w, h);
    ctx.beginPath(); ctx.rect(cx - w / 2, y - h / 2, w, h); ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1; ctx.stroke();
    tx(str, cx, y, c || H.col, 'center', px);
  }
  function liftHint(fl, pad) {
    const rate = rateLayout(fl);
    if (deviceIsTouch()) return rate ? 'RAISE THE LEFT STICK TO LIFT OFF' : 'HOLD  CLIMB  TO LIFT OFF';
    if (pad) return rate ? (game.settings && game.settings.throttleMode === 'stick' ? 'LEFT STICK UP TO LIFT OFF' : 'SQUEEZE  RT  TO LIFT OFF') : 'HOLD  A  TO LIFT OFF';
    return rate ? ks('lr', () => 'RAISE THROTTLE  (' + kn('forward') + ')') : ks('la', () => 'HOLD  ' + kn('up') + '  TO LIFT OFF');
  }
  function liftSub(fl, pad) {
    const rate = rateLayout(fl);
    if (pad || deviceIsTouch()) return rate ? 'RIGHT STICK ROLL / PITCH  -  LEFT STICK YAW' : 'LEFT STICK MOVES  -  RIGHT STICK AIMS';
    return rate ? ks('sr', () => kn('left') + ' / ' + kn('right') + ' ROLL  -  ' + (kn('pitchU') === 'UP' && kn('yawL') === 'LEFT' ? 'ARROWS' : kn('pitchU') + ' ' + kn('pitchD') + ' ' + kn('yawL') + ' ' + kn('yawR')) + ' PITCH AND YAW') : ks('sa', () => kn('forward') + ' FORWARD  -  MOUSE STEERS');
  }
  function armHint(fl, pad) {
    const rate = rateLayout(fl);
    if (deviceIsTouch()) return rate ? 'TAP  ARM  TO ARM' : 'TAP  CLIMB  OR  ARM  TO ARM';
    if (pad) return rate ? 'PRESS  BACK  TO ARM' : 'PRESS  A  TO ARM';
    return rate ? ks('ar', () => 'PRESS  ' + kn('arm') + '  TO ARM') : ks('aa', () => kn('arm') === 'SPACE' ? 'PRESS  SPACE  TO ARM' : 'PRESS  ' + kn('arm') + '  OR  SPACE  TO ARM');
  }
  function drawGroundPanel(pl, pstate) {
    const fl = pl.flight || {}, pad = deviceIsPad();
    const big = Math.round(fs * (H.osd ? 2.0 : 2.2)), md = Math.round(fs * 0.9), sm = Math.round(fs * 0.76);
    const pn = padName(pl), yS = cy + 44 * u;
    if (!H.osd) { plain(); ctx.fillStyle = H.panel; ctx.fillRect(cx - 250 * u, yS - 30 * u, 500 * u, 162 * u); ctx.beginPath(); ctx.rect(cx - 250 * u, yS - 30 * u, 500 * u, 162 * u); stk(H.col, lwu()); }
    if (pstate === 'flipped') {
      if (blinkOn(1.5)) tx('TURTLE', cx, yS, H.hot, 'center', big);
      promptLine(deviceIsTouch() ? 'HOLD  ARM  TO FLIP OVER' : pad ? 'HOLD  BACK  TO FLIP OVER' : ks('fl', () => 'HOLD  ' + kn('arm') + '  TO FLIP OVER'), promptY());
      tx(deviceIsTouch() ? 'OR HOLD  SPARE  FOR A NEW AIRFRAME' : pad ? 'OR HOLD  Y  TO SELF-DESTRUCT' : ks('sd', () => 'OR HOLD  ' + kn('selfDestruct') + '  TO SELF-DESTRUCT'), cx, promptY() + 30 * u, H.hi, 'center', Math.max(13, sm));
      return;
    }
    if (pstate === 'ready') {
      const armed = !!fl.armed;
      if (pn) tx(pn, cx, cy - 58 * u, H.col, 'center', md);
      if (!armed) {
        tx('DISARMED', cx, yS, H.col, 'center', big);
        promptLine(armHint(fl, pad), promptY());
      } else if (clock - armedT < 1.5 && armedT > -99) {
        if (blinkOn(3)) tx('ARMED', cx, yS, H.osd ? H.col : H.good, 'center', big);
      } else {
        tx('ARMED', cx, yS, H.osd ? H.col : H.good, 'center', Math.round(big * 0.8));
        promptLine(liftHint(fl, pad), promptY());
        tx(liftSub(fl, pad), cx, promptY() + 30 * u, H.hi, 'center', Math.max(13, sm));
        // throttle % stays on the flight row at the bottom
      }
      // pre-flight checklist (well below the centre)
      const bat = pl.battery == null ? 1 : clamp01(pl.battery), q = pl.signal == null ? 1 : clamp01(pl.signal);
      const mode = (fl.mode || (game.settings && game.settings.flightMode) || 'angle') === 'acro' ? 'ACRO' : 'ANGL';
      const ok = (v, lim) => (v >= lim ? 'OK' : 'LOW');
      // the airframe flown this mission, on the first pad of the run only
      const af = frameLabel();
      tx('BATT ' + Math.round(bat * 100) + '% ' + ok(bat, 0.3) + '   LINK ' + Math.round(q * 100) + ' ' + ok(q, 0.3) + '   MODE ' + mode + (af ? '   FRAME ' + af : ''), cx, cy + 184 * u, H.dim, 'center', sm);
    } else {
      const charging = clock - rechargeT < 0.7;
      const bat = pl.battery == null ? 1 : clamp01(pl.battery), hull = pl.maxHull ? clamp01(pl.hull / pl.maxHull) : 1;
      const full = bat > 0.985 && hull > 0.985;
      tx('LANDED' + (pn ? '  ' + pn : ''), cx, cy - 58 * u, H.col, 'center', md);
      if (clock - landT < 2.5) tx(landQ > 0.75 ? 'SOFT LANDING' : landQ > 0.4 ? 'FIRM LANDING' : 'HARD LANDING', cx, cy - 80 * u, landQ > 0.4 ? H.hi : H.hot, 'center', sm);
      const svc = pl.pitProgress != null && pl.onPad != null, svcDone = svc && pl.pitProgress > 0.995;
      const st = svc ? (svcDone ? 'READY' : 'SERVICING') : charging ? (full ? 'CHARGED' : 'CHARGING') : full ? 'READY' : pl.onPad === null ? 'NOT ON A PAD' : 'ON PAD';
      if ((svc ? !svcDone : charging && !full) && !(game.settings && game.settings.flashes === 'reduced')) ga(0.55 + 0.45 * Math.abs(Math.sin(clock * 2.5))); tx(st, cx, yS, charging || full ? H.col : H.wrn, 'center', Math.round(fs * 1.5)); ga(1);
      const bw = 190 * u, bx = cx - bw / 2 + 16 * u;
      const pp = pl.pitProgress, onPad = pl.onPad !== null && pl.onPad !== undefined;
      if (pp != null && onPad) { // one SERVICE bar (battery swap and repair together) with the seconds left
        const v = clamp01(pp), done = v > 0.995;
        tx('SERVICE', bx - 10 * u, yS + 34 * u, H.col, 'right', sm); segBar(bx, yS + 30 * u, bw, 10 * u, v, 16, H.col, null);
        tx(done ? 'DONE' : cf(596, Math.max(1, Math.ceil(pl.pitEta || 0)), pitStr), bx + bw + 8 * u, yS + 34 * u, H.col, 'left', sm);
        if (done) tx(ks(pad ? 'rdp' : 'rdk', () => pad ? (rateLayout(fl) ? 'READY: SQUEEZE RT TO TAKE OFF' : 'READY: HOLD  A  TO TAKE OFF') : (rateLayout(fl) ? 'READY: RAISE THROTTLE (' + kn('forward') + ') TO TAKE OFF' : 'READY: HOLD  ' + kn('up') + '  TO TAKE OFF')), cx, yS + 60 * u, H.hi, 'center', md);
        else tx(liftHint(fl, pad).replace(' TO LIFT OFF', ' TO TAKE OFF NOW'), cx, cy + 162 * u, H.dim, 'center', sm);
      } else {
        tx('BATT', bx - 10 * u, yS + 30 * u, H.col, 'right', sm); segBar(bx, yS + 26 * u, bw, 9 * u, bat, 16, bat < 0.25 ? H.wrn : H.col, null); tx(Math.round(bat * 100) + '%', bx + bw + 8 * u, yS + 30 * u, H.col, 'left', sm);
        tx('REPAIR', bx - 10 * u, yS + 50 * u, H.col, 'right', sm); segBar(bx, yS + 46 * u, bw, 9 * u, hull, 16, hull < 0.3 ? H.wrn : H.col, null); tx(Math.round(hull * 100) + '%', bx + bw + 8 * u, yS + 50 * u, H.col, 'left', sm);
        tx(liftHint(fl, pad).replace(' TO LIFT OFF', ' TO TAKE OFF'), cx, cy + 162 * u, H.dim, 'center', sm);
      }
    }
  }

  // ---------------------------------------------------------------- reticle
  /** Outside camera views (chase, cinematic, top-down): the crosshair sits where the nose points, not at screen centre. */
  let rcx = 0, rcy = 0;
  function reticleSpot(pl) {
    rcx = cx; rcy = cy;
    if (!game.view || game.view === 'fpv') return true;
    const fl = pl && pl.flight, p = pl && (pl.pos || (fl && fl.pos)), f = fl && fl.forward;
    if (!M || !p || !f) return false;
    view(p.x + f.x * 120, p.y + f.y * 120, p.z + f.z * 120);
    if (vz > -0.5) return false;
    toScreen();
    if (sx < 0 || sx > W || sy < 0 || sy > Hh) return false;
    rcx = sx; rcy = sy; return true;
  }
  /** Outside views seen from afar (high chase, cinematic, top-down): a ring round the drone with a tick on its heading,
   *  so it can be found at a glance over busy ground. */
  function selfMarker(pl) {
    const v = game.view; if (!v || v === 'fpv' || v === 'chase' || !M) return;
    const fl = pl && pl.flight, p = pl && (pl.pos || (fl && fl.pos)), f = fl && fl.forward;
    if (!p || !pl.alive) return;
    view(p.x, p.y, p.z); if (vz > -0.5) return; toScreen();
    const x0 = sx, y0 = sy; if (x0 < 0 || x0 > W || y0 < 0 || y0 > Hh) return;
    let hx = 0, hy = -1;
    if (f) { view(p.x + f.x * 4, p.y + f.y * 4, p.z + f.z * 4); if (vz < -0.5) { toScreen(); const l = Math.hypot(sx - x0, sy - y0); if (l > 0.5) { hx = (sx - x0) / l; hy = (sy - y0) / l; } } }
    const r = 17 * u, c = H.osd ? H.col : H.hi;
    ga(0.85);
    ctx.beginPath(); ctx.arc(x0, y0, r, 0, 6.2832);
    if (H.osd) ol(c, Math.max(1.2, 1.4 * u)); else stk(c, Math.max(1.2, 1.4 * u));
    ctx.beginPath(); ctx.moveTo(x0 + hx * (r + 9 * u), y0 + hy * (r + 9 * u)); ctx.lineTo(x0 + hx * r - hy * 5 * u, y0 + hy * r + hx * 5 * u); ctx.lineTo(x0 + hx * r + hy * 5 * u, y0 + hy * r - hx * 5 * u); ctx.closePath();
    fill(c);
    ga(1); plain();
  }
  function drawReticle() {
    selfMarker(game.player);
    if (!reticleSpot(game.player)) return;
    const cx = rcx, cy = rcy;
    const r = 15 * u;
    ctx.beginPath();
    if (H.osd) {
      ctx.moveTo(cx - 14 * u, cy); ctx.lineTo(cx - 5 * u, cy); ctx.moveTo(cx + 5 * u, cy); ctx.lineTo(cx + 14 * u, cy);
      ctx.moveTo(cx, cy - 14 * u); ctx.lineTo(cx, cy - 5 * u); ctx.moveTo(cx, cy + 5 * u); ctx.lineTo(cx, cy + 14 * u);
      stk(H.col, Math.max(2, 2 * u));
    } else {
      ctx.arc(cx, cy, r, 0, 6.2832); stk(H.col);
      ctx.beginPath();
      for (let i = 0; i < 4; i++) { const a = i * 1.5708; ctx.moveTo(cx + Math.cos(a) * (r + 5 * u), cy + Math.sin(a) * (r + 5 * u)); ctx.lineTo(cx + Math.cos(a) * (r + 12 * u), cy + Math.sin(a) * (r + 12 * u)); }
      stk(H.col);
      ctx.beginPath(); ctx.arc(cx, cy, 2 * u, 0, 6.2832); stk(H.accent, 2 * u);
    }
    plain();
  }

  function drawFlightPath() {
    const pl = game.player;
    if (!pl || !pl.vel || pl.state !== 'flying') return;
    const v = pl.vel;
    const spd = Math.hypot(v.x, v.y, v.z);
    if (spd < 4) return;
    // direction only: rotate velocity into view space (w = 0)
    const dx = M[0] * v.x + M[4] * v.y + M[8] * v.z, dy = M[1] * v.x + M[5] * v.y + M[9] * v.z, dz = M[2] * v.x + M[6] * v.y + M[10] * v.z;
    if (dz > -0.01 * spd) return; // moving sideways/backwards relative to view
    const k = 1 / -dz;
    const fx = (dx * P0 * k * 0.5 + 0.5) * W, fy = (-dy * P5 * k * 0.5 + 0.5) * Hh;
    if (Math.hypot(fx - cx, fy - cy) < 9 * u) return;
    if (fx < 0 || fx > W || fy < 0 || fy > Hh) return;
    const r = 7 * u;
    ctx.beginPath(); ctx.arc(fx, fy, r, 0, 6.2832);
    ctx.moveTo(fx - r - 8 * u, fy); ctx.lineTo(fx - r, fy); ctx.moveTo(fx + r, fy); ctx.lineTo(fx + r + 8 * u, fy); ctx.moveTo(fx, fy - r); ctx.lineTo(fx, fy - r - 7 * u);
    if (H.osd) ol(H.col, Math.max(1.3, 1.3 * u)); else stk(H.accent, Math.max(1.5, lwu() * 0.9));
    plain();
  }

  // ---------------------------------------------------------------- enemies
  function typeOf(e) { return TYPES[e.type] || TYPES.scout; }
  function nameOf(e) {
    const t = TYPES[e.type]; if (t) return t.name;
    return upper((e.def && (e.def.label || e.def.name)) || e.type || 'ENEMY');
  }
  function dangerOf(e) {
    const t = TYPES[e.type];
    const d = t ? t.danger : e.def && e.def.threat != null ? 0.4 + e.def.threat * 0.45 : 1;
    return hunting(e) ? d * 3 : d;
  }
  /**
   * Armour rule, the same one combat uses (game.combat.armorCheck when present, else the identical
   * local copy): the player's own speed counts (fully when he flies at it, else along the line),
   * against armorSpeed, times weakSpot for a rear or top hit. Fills armr { need, front, weakNeed, have, weak, ok }.
   */
  const armr = { need: 0, front: 0, weakNeed: 0, have: 0, weak: false, ok: true };
  function armourInfo(e) {
    const def = e.def || {}, P = game.player, scale = (game.combat && game.combat.tuning && game.combat.tuning.armorScale) || 1;
    let r = null;
    try { r = game.combat && game.combat.armorCheck ? game.combat.armorCheck(e, P) : null; } catch (err) { r = null; }
    const ws = def.weakSpot != null ? def.weakSpot : 1;
    if (r) {
      armr.need = r.need; armr.have = r.have; armr.weak = !!r.weak; armr.ok = !!r.ok;
      armr.front = r.weak && ws ? r.need / ws : r.need; armr.weakNeed = armr.front * ws;
      return armr;
    }
    const pv = P && P.vel, pp = P && P.pos;
    let nx = 0, ny = 0, nz = -1;
    if (pp && e.pos) { nx = e.pos.x - pp.x; ny = e.pos.y - pp.y; nz = e.pos.z - pp.z; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l; }
    const sp = pv ? Math.hypot(pv.x, pv.y, pv.z) : 0, along = pv ? pv.x * nx + pv.y * ny + pv.z * nz : 0;
    armr.have = sp > 1 && along / sp >= Math.cos(def.armorCone != null ? def.armorCone : 0.87) ? sp : Math.max(0, along);
    const fx = Math.sin(e.yaw || 0), fz = Math.cos(e.yaw || 0), front = -(fx * nx + fz * nz);
    armr.weak = front < -0.3 || -ny > 0.6;
    armr.front = (def.armorSpeed || 0) * scale; armr.weakNeed = armr.front * ws;
    armr.need = armr.weak ? armr.weakNeed : armr.front;
    armr.ok = !def.armorSpeed || armr.have >= armr.need;
    return armr;
  }
  /** Need-versus-have bar for the locked armoured target: fill = your counted speed, tick = need, green when ok. */
  const ARM_OK = '#46d65a';
  function armourBar(x, y) {
    const w = 110 * u, h = 7 * u, top = Math.max(armr.weakNeed, armr.front) * 1.35 || 1;
    const f = clamp01(armr.have / top), t = clamp01(armr.need / top), c = armr.ok ? ARM_OK : (H.osd ? OSD_HOT : H.warn);
    plain();
    ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(x - w / 2 - 1, y - 1, w + 2, h + 2);
    ctx.fillStyle = c; ctx.fillRect(x - w / 2, y, w * f, h);
    ctx.fillStyle = H.osd ? H.col : '#fff'; ctx.fillRect(x - w / 2 + w * t - 1.5, y - 4 * u, 3, h + 8 * u);
    ctx.beginPath(); ctx.rect(x - w / 2, y, w, h); stk(H.osd ? H.col : '#fff', 1);
  }
  let armKey = -1, armStrO = '', armStrL = '';
  function armourStr(osd) {
    const f = kmh(armr.front), w = kmh(armr.weakNeed), k = f * 10000 + w;
    if (k !== armKey) { armKey = k; armStrO = 'NEED ' + f + ' KM/H' + (w !== f ? ' (REAR/TOP ' + w + ')' : ''); armStrL = 'Armour: need ' + f + ' km/h' + (w !== f ? ' (rear/top ' + w + ')' : ''); }
    return osd ? armStrO : armStrL;
  }
  /** Ram rule for the locked target. Armour: the shared armour rule (own speed, rear / top factor). */
  let ramNeed = 0;
  function ramSlow(e, closing, own) {
    const armor = e.def && e.def.armorSpeed;
    if (armor) { const a = armourInfo(e); ramNeed = a.need; return !a.ok; }
    const minSpd = game.combat && game.combat.ramMinSpeed;
    ramNeed = minSpd || 0;
    return minSpd != null && closing < minSpd && own < minSpd;
  }

  function drawEnemies() {
    const en = game.enemies, list = en && en.list;
    nNear = 0; nArrows = 0;
    if (!list || !list.length || rdDown) return;
    const pl = game.player, pp = pl && pl.pos;
    const n = Math.min(list.length, CAP);
    const margin = 14 * u;
    for (let i = 0; i < n; i++) {
      const e = list[i];
      eState[i] = 0; eNear[i] = 0;
      if (!e || !e.pos || e.alive === false) continue;
      view(e.pos.x, e.pos.y, e.pos.z);
      const d = Math.sqrt(vx * vx + vy * vy + vz * vz);
      eDist[i] = d;
      const isPod = e.type === 'carrierPod';
      if (vz < -0.5) {
        toScreen();
        if (sx > margin && sx < W - margin && sy > margin && sy < Hh - margin) {
          eSX[i] = sx; eSY[i] = sy; eState[i] = 1;
          if ((!isPod && e.type !== 'swarmlet') || e.isBoss) insertNear(i, e);
          continue;
        }
      }
      eState[i] = 2; arrowVX[i] = vx; arrowVY[i] = vy;
      // danger score for off-screen ranking
      let dt = d;
      if (e.target && e.target.pos) {
        const tp = e.target.pos, dx = e.pos.x - tp.x, dy = e.pos.y - tp.y, dz = e.pos.z - tp.z;
        dt = Math.sqrt(dx * dx + dy * dy + dz * dz);
      }
      const score = dangerOf(e) * (1 / (1 + dt / 220) + 0.35 / (1 + d / 350)) * (e.isBoss ? 1.5 : 1);
      insertArrow(i, score);
    }
    const lockE = game.combat && game.combat.lock;
    // minor markers for on-screen enemies that are not labelled
    for (let i = 0; i < n; i++) {
      if (eState[i] !== 1 || eNear[i]) continue;
      const e = list[i];
      drawBracketSmall(eSX[i], eSY[i], eDist[i], e === lockE);
    }
    // labelled brackets, farthest first so near ones sit on top
    for (let k = nNear - 1; k >= 0; k--) {
      const i = near[k], e = list[i];
      drawBracket(e, i, e === lockE, pp);
    }
    if (lockE && lockE.alive !== false) {
      const li = list.indexOf(lockE);
      if (li < 0 || li >= CAP || !eNear[li]) { // locked but not already drawn labelled (e.g. beyond label cap)
        if (li >= 0 && li < CAP && eState[li] === 1) drawBracket(lockE, li, true, pp);
      }
    }
    // boss pointer & off-screen arrows
    for (let k = 0; k < nArrows; k++) { // queued; drawEdges() merges them with mission markers
      const e = list[arrowIdx[k]], i = arrowIdx[k];
      let ax = arrowVX[i], ay = -arrowVY[i], l = Math.hypot(ax, ay);
      if (l < 1e-3) { ax = 0; ay = 1; l = 1; }
      pushEdge(0, k, Math.atan2(ay / l, ax / l), 1 + (1 - clamp01(arrowScore[k])), e.isBoss ? 'boss' : e.type || 'enemy', ax / l, ay / l, eDist[i]);
    }
    plain();
  }

  function insertNear(i, e) {
    const d = eDist[i];
    let p = nNear;
    if (p === LABELS) { if (d >= eDist[near[LABELS - 1]]) return; p = LABELS - 1; eNear[near[LABELS - 1]] = 0; } else nNear++;
    while (p > 0 && eDist[near[p - 1]] > d) { near[p] = near[p - 1]; p--; }
    near[p] = i; eNear[i] = 1;
    // swarmlets only get labels if there is room left (they sort by distance anyway)
  }
  function insertArrow(i, score) {
    let p = nArrows;
    if (p === ARROWS) { if (score <= arrowScore[ARROWS - 1]) return; p = ARROWS - 1; } else nArrows++;
    while (p > 0 && arrowScore[p - 1] < score) { arrowScore[p] = arrowScore[p - 1]; arrowIdx[p] = arrowIdx[p - 1]; p--; }
    arrowScore[p] = score; arrowIdx[p] = i;
  }

  function bracketPath(x, y, s, diamond) {
    ctx.beginPath();
    if (diamond) { ctx.moveTo(x, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s, y); ctx.closePath(); }
    else {
      const q = s * 0.45;
      for (let a = -1; a <= 1; a += 2) for (let b = -1; b <= 1; b += 2) {
        ctx.moveTo(x + a * s, y + b * (s - q)); ctx.lineTo(x + a * s, y + b * s); ctx.lineTo(x + a * (s - q), y + b * s);
      }
    }
  }
  const diamondStyle = () => !H.osd && !H.outline;

  function drawBracketSmall(x, y, d, locked) {
    if (H.osd) { osdBracketSmall(x, y, d); return; }
    const a = 0.85 * (1 - smooth(500, 1300, d) * 0.6);
    ga(a);
    const s = clamp(2600 / d, 5, 12) * u;
    bracketPath(x, y, s, diamondStyle());
    stk(H.enemy, Math.max(1.2, lwu() * 0.7));
    ga(1); plain();
  }

  function drawBracket(e, i, locked, pp) {
    if (H.osd) { osdBracket(e, i, locked, pp); return; }
    const x = eSX[i], y = eSY[i], d = eDist[i];
    const boss = e.isBoss && e.type !== 'carrierPod';
    const pod = e.type === 'carrierPod';
    const rad = (e.radius || 1) * P5 / d * Hh * 0.5;
    let s = clamp(rad * 1.7, 11 * u, 30 * u);
    if (boss) s = clamp(rad * 1.2, 26 * u, 80 * u);
    if (locked) s = Math.max(s, 24 * u) * 1.25;
    const fade = locked ? 1 : 1 - smooth(450, 1500, d) * 0.65;
    ga(fade);
    const col = H.enemy;
    bracketPath(x, y, s, diamondStyle() || boss);
    if (locked) {
      stk(col, lwu() + 1 * u);
      ctx.beginPath(); ctx.arc(x, y, s + 8 * u, 0, 6.2832); stk(H.accent, lwu());
    } else stk(col, lwu());
    if (boss) { ctx.beginPath(); ctx.arc(x, y, s * 1.25, 0, 6.2832); stk(H.accent, lwu() * 0.8); }
    // label
    const small = fs * (pod ? 0.8 : 0.9);
    const lx = x + s + 7 * u, ly = locked ? y - s * 0.5 : y;
    const nm = boss ? 'CARRIER CORE' : nameOf(e), lpx = Math.round(small);
    const lab = locked || boss || d <= 400 ? nm + ' ' + Math.round(d) + 'm' : cf(200 + i, Math.round(d), distLm);
    const lyy = place(lx, ly, measure(lab, lpx), lpx, locked ? 2 : 1, 'left', locked);
    if (lyy === lyy) text(lab, lx, lyy, col, 'left', lpx);
    if (hunting(e) && blinkOn(3)) { ctx.beginPath(); ctx.arc(x, y, s + 12 * u, 0, 6.2832); stk(H.enemy, lwu() + u); text('HUNTING YOU', x, y - s - 18 * u, H.enemy, 'center', Math.round(small)); }
    teleDraw(e, x, y, s, false);
    if (locked) {
      // closing speed along the line of sight
      let closing = 0;
      if (pp && e.vel && game.player.vel) {
        const pv = game.player.vel, ev = e.vel;
        const dx = e.pos.x - pp.x, dy = e.pos.y - pp.y, dz = e.pos.z - pp.z, dl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        closing = -((ev.x - pv.x) * dx + (ev.y - pv.y) * dy + (ev.z - pv.z) * dz) / dl;
      }
      const own = game.player.vel ? Math.hypot(game.player.vel.x, game.player.vel.y, game.player.vel.z) : 0;
      // a ram needs either our own speed or the closing speed above the threshold (armour: armourInfo())
      const slow = ramSlow(e, closing, own), armor = !!(e.def && e.def.armorSpeed);
      text('CLOSING ' + Math.max(0, kmh(closing)) + ' km/h', lx, ly + small * 1.25, slow ? H.warn : H.good, 'left', Math.round(small * 0.95));
      if (armor) armourBar(x, y + s + 17 * u + (e.maxHp > 1 ? 9 * u : 0) + fs * 1.0);
      text(armor ? (slow ? armourStr(false) : 'RAM! ' + armourStr(false)) : slow ? 'TOO SLOW' : 'RAM!', x, y + s + 17 * u + (e.maxHp > 1 ? 9 * u : 0), slow ? H.warn : H.accent, 'center', Math.round(fs * 1.1));
    }
    // hp pips
    if (e.maxHp > 1 && !boss) {
      const pw = 6 * u, gap = 3 * u, tot = e.maxHp * pw + (e.maxHp - 1) * gap, py = y + s + 8 * u;
      for (let k = 0; k < e.maxHp && k < 8; k++) {
        const px = x - tot / 2 + k * (pw + gap);
        if (k < e.hp) rect(px, py, pw, pw, H.enemy); else { ctx.beginPath(); ctx.rect(px, py, pw, pw); stk(H.enemy, 1.2 * u); }
      }
      plain();
    }
    ga(1); plain();
  }

  function pushEdge(src, ref, ang, pri, key, ax, ay, d) {
    if (nEdge >= EDGE) return;
    edgeSrc[nEdge] = src; edgeRef[nEdge] = ref; edgeAng[nEdge] = ang; edgePri[nEdge] = pri; edgeKey[nEdge] = key; edgeAx[nEdge] = ax; edgeAy[nEdge] = ay; edgeDr[nEdge] = d; edgeCnt[nEdge] = 1; nEdge++;
  }
  /** Draw the queued edge markers: most important first (objectives always), same type within 8 degrees merged. */
  function drawEdges() {
    if (!nEdge) return;
    for (let i = 0; i < nEdge; i++) edgeOrd[i] = i;
    for (let i = 1; i < nEdge; i++) { const v = edgeOrd[i]; let j = i - 1; while (j >= 0 && edgePri[edgeOrd[j]] > edgePri[v]) { edgeOrd[j + 1] = edgeOrd[j]; j--; } edgeOrd[j + 1] = v; }
    let shown = 0;
    const acc = edgeOrd; // accepted entries are compacted to the front of edgeOrd
    for (let k = 0; k < nEdge; k++) {
      const a = edgeOrd[k];
      let merged = false;
      for (let j = 0; j < shown; j++) {
        const b = acc[j];
        let da = Math.abs(edgeAng[a] - edgeAng[b]); if (da > Math.PI) da = 2 * Math.PI - da;
        if (edgeKey[a] === edgeKey[b] && da < 0.14) { edgeCnt[b]++; merged = true; break; }
      }
      if (merged) continue;
      if (shown < EDGE_MAX || edgePri[a] < 1) acc[shown++] = a; // objectives (priority 0) are never dropped
    }
    const list = game.enemies && game.enemies.list, ml = game.mission && game.mission.markers;
    for (let j = 0; j < shown; j++) {
      const a = acc[j];
      if (edgeSrc[a] === 0) { const k = edgeRef[a], i = arrowIdx[k]; if (list && list[i]) drawArrow(list[i], i, k, edgeCnt[a]); }
      else if (ml && ml[edgeRef[a]]) drawMarkerEdge(ml[edgeRef[a]], edgeRef[a], edgeAx[a], edgeAy[a], edgeDr[a], edgeCnt[a]);
    }
    plain();
  }
  function drawArrow(e, i, rank, count) {
    if (H.osd) { osdArrow(e, i, rank, count); return; }
    let ax = arrowVX[i], ay = -arrowVY[i];
    let l = Math.hypot(ax, ay);
    if (l < 1e-3) { ax = 0; ay = 1; l = 1; } // directly behind: point down
    ax /= l; ay /= l;
    const urg = clamp01(arrowScore[rank] * 1.4);
    const rx = W * 0.3, ry = Hh * 0.3;
    const px = cx + ax * rx, py = cy + ay * ry;
    const ang = Math.atan2(ay * ry, ax * rx);
    const size = (9 + urg * 13) * u * (e.isBoss ? 1.3 : 1);
    ctx.save();
    ctx.translate(px, py); ctx.rotate(ang);
    const pulse = urg > 0.75 ? 0.65 + 0.35 * Math.sin(clock * 12) : 1;
    ga((0.55 + urg * 0.45) * pulse);
    ctx.beginPath(); ctx.moveTo(size, 0); ctx.lineTo(-size * 0.7, -size * 0.75); ctx.lineTo(-size * 0.3, 0); ctx.lineTo(-size * 0.7, size * 0.75); ctx.closePath();
    fil(H.enemy);
    ctx.restore();
    ga((0.6 + urg * 0.4) * pulse);
    if (rank < 3) {
      const tx = px - ax * (size + 14 * u), ty = py - ay * (size + 8 * u);
      ptx(count > 1 ? count + 'x ' + Math.round(eDist[i]) + 'm' : cf(170 + rank, Math.round(eDist[i]), distLm), clamp(tx, 30 * u, W - 30 * u), clamp(ty, 20 * u, Hh - 20 * u), H.enemy, 'center', Math.round(fs * 0.8));
    }
    ga(1); plain();
  }

  // ---------------------------------------------------------------- score
  function drawScoreBlock(sys) {
    const sc = sys.score; if (!sc) return;
    const x = 22 * u, y = 26 * u;
    text('SCORE ' + fmt(sc.score || 0), x, y, H.col, 'left', Math.round(fs * 1.25));
    text('KILLS ' + (sc.kills || 0), x, y + 24 * u, H.col, 'left', Math.round(fs * 0.9));
    const combo = sc.combo || 1;
    if (combo > 1) {
      const cy2 = y + 50 * u;
      text('x' + (Number.isInteger(combo) ? combo : combo.toFixed(1)) + ' COMBO', x, cy2, H.accent, 'left', Math.round(fs * 1.1));
      const bw = 110 * u, by = cy2 + 13 * u, v = clamp01(sc.comboTimer == null ? 1 : sc.comboTimer);
      plain(); ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(x, by, bw, 5 * u);
      rect(x, by, bw * v, 5 * u, v < 0.25 && Math.floor(clock * 8) % 2 ? H.enemy : H.accent); plain();
    }
  }
  const fmt = n => { n = Math.round(n); const s = String(n); return n < 1000 ? s : n < 1000000 ? s.slice(0, -3) + ',' + s.slice(-3) : s.slice(0, -6) + ',' + s.slice(-6, -3) + ',' + s.slice(-3); };

  function drawPopups() {
    if (!M) return;
    for (let i = 0; i < POPUPS; i++) {
      const p = popups[i];
      if (p.age > 1.4) continue;
      let x, y;
      if (p.has) {
        view(p.x, p.y, p.z);
        if (vz > -0.5) continue;
        toScreen(); x = sx; y = sy;
      } else { x = cx; y = cy - 80 * u; }
      if (H.osd && Math.abs(x - cx) < W * 0.26 && Math.abs(y - cy) < Hh * 0.28) {
        // keep the centre box clear: score pops rise beside the score block instead
        x = 30 * u + 190 * u; y = 28 * u + 100 * u + (i % 3) * 4 * u;
      }
      y -= (p.age * 46 + Math.sqrt(p.age) * 10) * u * (H.osd ? 0.4 : 1);
      const a = p.age < 0.15 ? p.age / 0.15 : 1 - smooth(0.7, 1.4, p.age);
      const pop = 1 + Math.max(0, 0.35 - p.age * 1.4);
      ga(a);
      const tf = H.osd ? ot : text;
      tf(p.text, x, y, p.combo > 1 ? H.accent : H.col, 'center', Math.round(fs * (H.osd ? 1.1 : 1.35 * pop)));
      if (p.sub) tf(p.combo > 1 ? p.sub + (H.osd ? ' X' : ' x') + p.combo : p.sub, x, y + 17 * u, H.col, 'center', Math.round(fs * (H.osd ? 0.68 : 0.8)));
      ga(1);
    }
    plain();
  }

  // ---------------------------------------------------------------- top centre
  function drawTopCentre(sys) {
    const wv = sys.waves, def = sys.defense;
    let line = '';
    if (wv && wv.index > 0) {
      if (wv.state === 'countdown' && wv.countdown > 0) line = 'NEXT WAVE ' + Math.ceil(wv.countdown) + 's';
      else line = (wv.current && wv.current.boss ? 'BOSS WAVE ' : 'WAVE ') + wv.index + (wv.remaining != null ? '  /  ' + wv.remaining + ' LEFT' : '');
    }
    if (!line && misOn) {
      const ph = game.mission && game.mission.phase;
      misHead(misDef); line = phaseShown(ph, misDef) ? mhStr2 + '  /  ' + upper(ph.name) : mhStr2;
    }
    if (line) text(line, cx, 22 * u, H.col, 'center', Math.round(fs * 1.1));
    let by = 50 * u;
    const bh = 10 * u;
    if (def && def.sites && nSites) {
      const bw = (nSites > 3 ? 96 : 118) * u, gap = 20 * u, total = bw * nSites + gap * (nSites - 1), x0 = cx - total / 2;
      for (let i = 0; i < nSites; i++) {
        const id = siteList[i], s = def.sites[id]; if (!s) continue;
        const x = x0 + i * (bw + gap), v = clamp01(s.integrity == null ? 1 : s.integrity);
        const flash = s.underAttack && Math.floor(clock * 5) % 2 === 0;
        const crit = siteCritical(id), fail = siteFail(id);
        const c = crit && v < fail ? H.enemy : v < 0.6 ? H.warn : H.col;
        text(siteLong(id), x, 38 * u, flash ? H.enemy : H.col, 'left', Math.round(fs * 0.8));
        text(Math.round(v * 100) + '%', x + bw, 38 * u, flash ? H.enemy : c, 'right', Math.round(fs * 0.8));
        bar(x, by, bw, bh, v, flash ? H.enemy : c, crit ? fail : null);
      }
    } else by = 20 * u;
    if (drawTimer(by + bh + 22 * u, Math.round(fs * 1.25))) by += 30 * u;
    drawBossBar(by + bh + 22 * u);
  }

  function drawBossBar(y) {
    const list = game.enemies && game.enemies.list;
    if (!list) return;
    let boss = null;
    const n = Math.min(list.length, CAP);
    for (let i = 0; i < n; i++) { const e = list[i]; if (e && e.isBoss && e.type !== 'carrierPod' && e.alive !== false) { boss = e; break; } }
    if (!boss) return;
    const w = 340 * u, x = cx - w / 2, h = 12 * u;
    text('CARRIER', x, y - 2 * u, H.enemy, 'left', Math.round(fs * 0.85));
    // pods
    let pods = 0, podsAlive = 0;
    for (let i = 0; i < n; i++) { const e = list[i]; if (e && e.type === 'carrierPod' && (e.parent === boss || !e.parent)) { pods++; if (e.alive !== false && e.hp > 0) podsAlive++; } }
    if (boss.pods && boss.pods.length) { pods = boss.pods.length; podsAlive = 0; for (const p of boss.pods) if (p.hp > 0) podsAlive++; }
    const podTotal = Math.max(pods, boss.podCount || 4);
    const pw = 9 * u, gp = 4 * u;
    for (let k = 0; k < podTotal; k++) {
      const px = x + w - (podTotal - k) * (pw + gp) + gp, py = y - 8 * u;
      if (k < podsAlive) rect(px, py, pw, pw, H.enemy); else { ctx.beginPath(); ctx.rect(px, py, pw, pw); stk(H.enemy, 1.3 * u); }
    }
    if (podTotal) text(podsAlive > 0 ? 'PODS' : 'CORE EXPOSED', x + w - podTotal * (pw + gp) - 4 * u, y - 2 * u, podsAlive > 0 ? H.col : H.accent, 'right', Math.round(fs * 0.75));
    const v = clamp01(boss.hp / (boss.maxHp || 1));
    bar(x, y + 6 * u, w, h, v, podsAlive > 0 ? H.warn : H.enemy);
    plain();
  }

  // ---------------------------------------------------------------- bottom-left gauges
  function drawGauges(pl, pstate) {
    if (!pl) return;
    const x = 22 * u, bw = 140 * u, bh = 12 * u, lh = 24 * u, lx = x + 70 * u;
    let y = Hh - 22 * u - lh * 5;
    // flight mode, g, wind, airframes
    {
      const fl = pl.flight || {}, sm = Math.round(fs * 0.85);
      const mode = (fl.mode || (game.settings && game.settings.flightMode) || 'angle') === 'acro' ? 'ACRO' : 'ANGLE';
      let xx = x;
      text(mode, xx, y, clock - modeT < 1.5 && blinkOn(4) ? H.accent : H.col, 'left', sm); xx += 62 * u;
      if (fl.gLoad != null) { const g = fl.gLoad; text(g.toFixed(1) + ' G', xx, y, g > 5 ? H.warn : H.col, 'left', sm); xx += 58 * u; }
      xx = drawWind(pl, xx, y, sm);
      const af = pl.airframes;
      if (af != null && af !== Infinity) text(af <= 1 ? 'LAST DRONE' : 'SPARES ' + af, xx + 14 * u, y, af <= 1 ? H.warn : H.col, 'left', sm);
      y += lh;
    }
    const blink = Math.floor(clock * 4) % 2 === 0;
    const small = Math.round(fs * 0.88);
    // battery
    const bat = pl.battery == null ? 1 : pl.battery;
    let bc = H.col; if (bat < 0.25) bc = H.warn; if (bat < 0.1) bc = blink ? H.enemy : H.warn;
    text(H.osd ? 'BAT' : 'BATTERY', x, y, bat < 0.25 && blink ? bc : H.col, 'left', small);
    bar(lx, y - bh / 2, bw, bh, bat, bc); text(Math.round(bat * 100) + '%', lx + bw + 8 * u, y, bc, 'left', small);
    y += lh;
    // signal
    const sg = pl.signal == null ? 1 : pl.signal, jam = jamLevel();
    if (jam > 0.05) text('JAMMED', x, y, blink ? H.enemy : H.warn, 'left', small);
    else text(H.osd ? 'RSSI' : 'SIGNAL', x, y, H.col, 'left', small);
    const n = sg <= 0.01 ? 0 : Math.max(1, Math.ceil(sg * 5 - 1e-6));
    const sc2 = sg < 0.2 ? (blink ? H.enemy : H.warn) : sg < 0.45 ? H.warn : H.col;
    for (let i = 0; i < 5; i++) {
      const bh2 = (4 + i * 3.2) * u; rect(lx + i * 12 * u, y + 7 * u - bh2, 8 * u, bh2, i < n ? sc2 : 'rgba(128,128,128,.4)');
    }
    plain();
    y += lh;
    // hull
    const hull = pl.maxHull ? pl.hull / pl.maxHull : 1;
    text('HULL', x, y, H.col, 'left', small);
    bar(lx, y - bh / 2, bw, bh, hull, hull < 0.3 ? H.enemy : H.col);
    y += lh;
    // boost
    const bo = pl.boost == null ? 1 : pl.boost;
    text('BOOST', x, y, pl.boosting ? H.accent : H.col, 'left', small);
    bar(lx, y - bh / 2, bw, bh, bo, H.accent);
    y += lh;
    // speed / altitude
    const spd = pl.speed != null ? pl.speed : (pl.vel ? Math.hypot(pl.vel.x, pl.vel.y, pl.vel.z) : 0);
    text(H.osd ? 'SPD ' + Math.round(spd * 3.6) + ' KM/H   ALT ' + Math.round(altitude) + ' M' : Math.round(spd * 3.6) + ' km/h    ALT ' + Math.round(altitude) + ' m', x, y, H.col, 'left', Math.round(fs * 1.0));
    plain();
  }

  /** Wind relative to the nose: an arrow pointing where the air is going (up = tailwind) and its speed.
   *  Draws from x (left aligned) and returns the x after it. */
  function drawWind(pl, x, y, px) {
    const w = game.world;
    if (!w || !pl || !pl.pos) return x;
    let wx = 0, wz = 0;
    if (w.windAt) { const o = w.windAt(pl.pos, _wind); const r = o || _wind; wx = r.x || 0; wz = r.z || 0; }
    else if (w.wind) { wx = w.wind.x || 0; wz = w.wind.z || 0; }
    const spd = Math.hypot(wx, wz);
    if (spd < 0.5) return x;
    const along = wx * fwdX + wz * fwdZ, side = wx * -fwdZ + wz * fwdX; // forward / right components
    const ang = Math.atan2(side, along);
    const s = px * 0.45, ax = x + s + 2 * u;
    ctx.save(); ctx.translate(ax, y); ctx.rotate(ang);
    ctx.beginPath(); ctx.moveTo(0, s * 1.1); ctx.lineTo(0, -s * 1.1); ctx.moveTo(-s * 0.6, -s * 0.4); ctx.lineTo(0, -s * 1.1); ctx.lineTo(s * 0.6, -s * 0.4);
    line(spd > 10 ? H.wrn : H.col, Math.max(1.4, 1.6 * u));
    ctx.restore();
    const str = (H.osd ? 'W' : 'WIND ') + Math.round(spd) + (H.osd ? 'M/S' : ' m/s');
    tx(str, ax + s + 5 * u, y, spd > 10 ? H.wrn : H.col, 'left', px);
    return ax + s + 5 * u + str.length * px * 0.56;
  }

  // ---------------------------------------------------------------- radar
  /** Repeaters restored so far (the 'repeaters' objective), for the RADAR DOWN tag. */
  function repeatersUp() {
    const os = game.mission && game.mission.objectives; if (!os) return 0;
    for (let i = 0; i < os.length; i++) {
      const o = os[i]; if (!o || o.id !== 'repeaters') continue;
      if (o.state === 'done') return 3;
      if (typeof o.count === 'string') { const n = parseInt(o.count, 10); if (n === n) return n; }
      if (typeof o.count === 'number') return o.count;
      return Math.round(clamp01(o.progress || 0) * 3);
    }
    return 0;
  }
  const RD_STR = ['RADAR DOWN 0/3', 'RADAR DOWN 1/3', 'RADAR DOWN 2/3', 'RADAR DOWN 3/3'];
  function radarDownTag(rx, ry, R) {
    const n = Math.max(0, Math.min(3, repeatersUp())), str = RD_STR[n], px = Math.max(13, Math.round(fs * 0.8));
    const w = measure(str, px) + 18 * u, h = px + 12 * u;
    plain(); ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(rx - w / 2, ry - h / 2, w, h);
    ctx.strokeStyle = H.osd ? H.col : H.warn; ctx.lineWidth = Math.max(1, 1.2 * u); ctx.strokeRect(rx - w / 2, ry - h / 2, w, h);
    tx(str, rx, ry, H.osd ? H.col : H.warn, 'center', px);
    ga(0.6); tx('LAND ON THE REPEATERS', rx, ry + h * 0.5 + px * 0.9, H.osd ? H.col : H.dim, 'center', Math.max(12, Math.round(px * 0.78))); ga(1);
  }
  function drawRadar(pl, sys) {
    const R = 64 * u, rx = W - R - 26 * u, ry = touchSized ? 150 * u + R : Hh - R - 26 * u;
    if (rdDown) { radarDownTag(rx, ry, R); return; }
    const pp = pl && pl.pos; if (!pp) return;
    const rightX = -fwdZ, rightZ = fwdX;
    // disc
    ctx.beginPath(); ctx.arc(rx, ry, R, 0, 6.2832); plain(); ctx.fillStyle = H.panel; ctx.fill(); stk(H.col);
    // range rings + crosshair
    ctx.beginPath(); ctx.arc(rx, ry, R / 3, 0, 6.2832); ctx.moveTo(rx + R * 2 / 3, ry); ctx.arc(rx, ry, R * 2 / 3, 0, 6.2832);
    ctx.moveTo(rx, ry - R); ctx.lineTo(rx, ry + R); ctx.moveTo(rx - R, ry); ctx.lineTo(rx + R, ry);
    ga(0.35); ctx.strokeStyle = H.col; ctx.lineWidth = Math.max(1, u); plain(); ctx.stroke(); ga(1);
    // fov wedge
    if (M) {
      const hf = hfov / 2; ctx.beginPath(); ctx.moveTo(rx, ry);
      ctx.lineTo(rx - Math.sin(hf) * R, ry - Math.cos(hf) * R); ctx.moveTo(rx, ry); ctx.lineTo(rx + Math.sin(hf) * R, ry - Math.cos(hf) * R);
      ga(0.5); ctx.strokeStyle = H.col; ctx.lineWidth = Math.max(1, u); ctx.stroke(); ga(1);
    }
    // north tick
    text('N', rx - fwdX * (R + 9 * u), ry + fwdZ * (R + 9 * u), H.col, 'center', Math.round(fs * 0.7));
    // pads
    const pads = game.world && game.world.pads;
    if (pads) {
      ctx.beginPath();
      for (let i = 0; i < pads.length; i++) {
        const p = pads[i]; if (!p.pos) continue;
        radarXY(p.pos.x - pp.x, p.pos.z - pp.z, rightX, rightZ, R, 0.92);
        ctx.moveTo(rx + rpx - 3 * u, ry + rpy); ctx.lineTo(rx + rpx + 3 * u, ry + rpy); ctx.moveTo(rx + rpx, ry + rpy - 3 * u); ctx.lineTo(rx + rpx, ry + rpy + 3 * u);
      }
      ga(0.8); stk(H.col, Math.max(1.2, 1.4 * u)); ga(1);
    }
    // sites
    const ls = layoutSites(), ds = sys.defense && sys.defense.sites;
    const ns = nSites || 3;
    for (let i = 0; i < ns; i++) {
      const id = nSites ? siteList[i] : SITE_IDS[i], s = ls[id]; if (!s || s.x == null) continue;
      radarXY(s.x - pp.x, s.z - pp.z, rightX, rightZ, R, 0.9);
      const st = ds && ds[id], v = st ? st.integrity : 1;
      const flash = st && st.underAttack && Math.floor(clock * 5) % 2 === 0;
      const c = flash ? H.enemy : siteCritical(id) && v < siteFail(id) ? H.enemy : v < 0.6 ? H.warn : H.col;
      const sz = 4.2 * u;
      ctx.beginPath(); ctx.rect(rx + rpx - sz, ry + rpy - sz, sz * 2, sz * 2); fil(c);
      text(siteShort(id)[0], rx + rpx, ry + rpy + 0.5 * u, H.outline ? H.col : '#101418', 'center', Math.round(fs * 0.62));
    }
    plain();
    radarMarkers(pp, rx, ry, R, rightX, rightZ);
    plain();
    // enemies
    const list = game.enemies && game.enemies.list;
    let beyond = 0;
    if (list) {
      const n = Math.min(list.length, CAP);
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < n; i++) {
          const e = list[i]; if (!e || !e.pos || e.alive === false) continue;
          const dx = e.pos.x - pp.x, dz = e.pos.z - pp.z, d2 = dx * dx + dz * dz;
          const out = d2 > RADAR_RANGE * RADAR_RANGE;
          if ((pass === 0) === (e.isBoss || e.type === 'kamikaze' || e.type === 'bomber')) continue;
          if (out) { if (pass === 1) beyond++; if (!(e.isBoss) && e.type === 'swarmlet') continue; }
          radarXY(dx, dz, rightX, rightZ, R, out ? 1.0 : 0.96);
          const t = typeOf(e);
          const c = e.type === 'kamikaze' ? H.warn : H.enemy;
          const sz = t.radar * u * (out ? 0.8 : 1);
          if (out) ga(0.55);
          if (e.isBoss && e.type !== 'carrierPod') {
            ctx.beginPath(); ctx.arc(rx + rpx, ry + rpy, sz, 0, 6.2832); fil(c);
            ctx.beginPath(); ctx.arc(rx + rpx, ry + rpy, sz + 3 * u, 0, 6.2832); stk(c, Math.max(1.2, u));
          } else if (NEW_BLIP[e.type]) {
            newBlip(e, rx + rpx, ry + rpy, sz, R, c);
          } else if (e.type === 'kamikaze') {
            const X = rx + rpx, Y = ry + rpy; ctx.beginPath(); ctx.moveTo(X, Y - sz); ctx.lineTo(X + sz, Y + sz); ctx.lineTo(X - sz, Y + sz); ctx.closePath(); fil(c);
          } else if (e.type === 'bomber' || e.type === 'splitter') {
            ctx.beginPath(); ctx.rect(rx + rpx - sz * 0.8, ry + rpy - sz * 0.8, sz * 1.6, sz * 1.6); fil(c);
          } else {
            ctx.fillStyle = c; plain(); ctx.beginPath(); ctx.arc(rx + rpx, ry + rpy, sz * 0.75, 0, 6.2832); ctx.fill();
          }
          ga(1);
        }
      }
    }
    plain();
    // player triangle
    ctx.beginPath(); ctx.moveTo(rx, ry - 6 * u); ctx.lineTo(rx + 4.5 * u, ry + 5 * u); ctx.lineTo(rx, ry + 2.5 * u); ctx.lineTo(rx - 4.5 * u, ry + 5 * u); ctx.closePath(); fil(H.accent);
    if (beyond > 0) text('+' + beyond + ' OUT OF RANGE', rx, ry + R + 14 * u, H.enemy, 'center', Math.round(fs * 0.68));
    plain();
  }
  /** Scope glyphs for the campaign enemy types: jammer = ring (+ its jam radius), hunter = X,
   *  courier = diamond, heavy = big square with a frame. The long-range wave: delta = chevron, screamer = two
   *  chevrons, lance = plus, spotter = ring with a dot, longbow = wide bar on a stem, arrow = small dot. */
  function newBlip(e, X, Y, sz, R, c) {
    const t = e.type;
    if (t === 'jammer') {
      ctx.beginPath(); ctx.arc(X, Y, sz * 0.9, 0, 6.2832); line(c, Math.max(1.3, 1.5 * u));
      const jr = e.def && e.def.jam && e.def.jam.radius;
      if (jr) { ctx.globalAlpha *= 0.35; ctx.beginPath(); ctx.arc(X, Y, Math.min(R, jr / RADAR_RANGE * R), 0, 6.2832); line(c, Math.max(1, u)); ga(1); }
    } else if (t === 'hunter') {
      const s = sz * (hunting(e) && blinkOn(3) ? 1.3 : 1);
      ctx.beginPath(); ctx.moveTo(X - s, Y - s); ctx.lineTo(X + s, Y + s); ctx.moveTo(X + s, Y - s); ctx.lineTo(X - s, Y + s); line(c, Math.max(1.6, 2 * u));
    } else if (t === 'courier') {
      ctx.beginPath(); ctx.moveTo(X, Y - sz); ctx.lineTo(X + sz * 0.75, Y); ctx.lineTo(X, Y + sz); ctx.lineTo(X - sz * 0.75, Y); ctx.closePath(); fill(c);
    } else if (t === 'delta' || t === 'screamer') {
      ctx.beginPath();
      for (let k = t === 'screamer' ? -1 : 0; k <= (t === 'screamer' ? 1 : 0); k += 2) { const y = Y + k * sz * 0.5; ctx.moveTo(X - sz, y + sz * 0.6); ctx.lineTo(X, y - sz * 0.6); ctx.lineTo(X + sz, y + sz * 0.6); }
      line(c, Math.max(1.5, 1.9 * u));
    } else if (t === 'lance') {
      ctx.beginPath(); ctx.moveTo(X - sz, Y); ctx.lineTo(X + sz, Y); ctx.moveTo(X, Y - sz); ctx.lineTo(X, Y + sz); line(c, Math.max(1.6, 2 * u));
    } else if (t === 'spotter') {
      ctx.beginPath(); ctx.arc(X, Y, sz, 0, 6.2832); line(c, Math.max(1.2, 1.4 * u));
      ctx.beginPath(); ctx.arc(X, Y, sz * 0.36, 0, 6.2832); fill(c);
    } else if (t === 'longbow') {
      ctx.beginPath(); ctx.rect(X - sz * 1.2, Y - sz * 0.5, sz * 2.4, sz * 0.6); ctx.rect(X - sz * 0.25, Y - sz * 0.9, sz * 0.5, sz * 1.8); fill(c);
    } else if (t === 'arrow') {
      ctx.beginPath(); ctx.arc(X, Y, sz * 0.7, 0, 6.2832); fill(c);
    } else {
      ctx.beginPath(); ctx.rect(X - sz * 0.7, Y - sz * 0.7, sz * 1.4, sz * 1.4); fill(c);
      ctx.beginPath(); ctx.rect(X - sz * 1.15, Y - sz * 1.15, sz * 2.3, sz * 2.3); line(c, Math.max(1, u));
    }
  }
  let rpx = 0, rpy = 0;
  function radarXY(dx, dz, rightX, rightZ, R, edge) {
    let x = (dx * rightX + dz * rightZ) / RADAR_RANGE * R;
    let y = -(dx * fwdX + dz * fwdZ) / RADAR_RANGE * R;
    const l = Math.hypot(x, y), lim = R * edge;
    if (l > lim) { x *= lim / l; y *= lim / l; }
    rpx = x; rpy = y;
  }

  // ---------------------------------------------------------------- warnings
  /** 2 = critical (under attack and below failAt + 0.1), 1 = just came under attack (2.5 s), 0 = quiet. */
  function siteAlert(id, s) {
    if (!s || !s.underAttack) return 0;
    if (siteCritical(id) && (s.integrity == null ? 1 : s.integrity) < siteFail(id) + 0.1) return 2;
    return atkAt[id] != null && clock - atkAt[id] < 2.5 ? 1 : 0;
  }
  function addWarn(text, sub, color, blink) {
    if (nWarns >= warns.length) return;
    const w = warns[nWarns++]; w.text = text; w.sub = sub; w.color = color; w.blink = blink;
  }
  function buildWarnings(pl, sys) {
    nWarns = 0;
    const piloting = pl && (pl.state === 'flying' || pl.state === 'launching');
    if (pl && pl.alive !== false && anyHunter()) addWarn('HUNTER LOCKED ON', 'BREAK HARD - LURE IT INTO TERRAIN', H.enemy, true);
    if (piloting && jamLevel() > 0.4) addWarn('LINK JAMMED', 'FIND AND RAM THE JAMMER', H.warn, true);
    if (clock - armFailT < 2) addWarn(armFailReason === 'angle' ? 'CANNOT ARM: NOT LEVEL' : 'CANNOT ARM: THROTTLE UP', armFailReason === 'angle' ? 'LEVEL THE DRONE FIRST' : 'LOWER THE THROTTLE, THEN ARM', H.enemy, false);
    if (piloting) {
      const bat = pl.battery == null ? 1 : pl.battery;
      if (bat < 0.1) addWarn('BATTERY CRITICAL', 'LAND ON A PAD TO RECHARGE', H.enemy, true);
      else if (bat < 0.25) addWarn('LOW BATTERY', '', H.warn, false);
      // airframe traits (src/player/traits.js): a flying wing wallowing below its transition speed, a hexacopter limping
      if (pl.flight && pl.flight.wallow > 0.6) addWarn('STALL', 'GAIN SPEED: HOVER IS FOR TAKE-OFF AND LANDING', H.warn, true);
      if (pl.limp != null && pl.limp < 1) addWarn(pl.limp < 0.7 ? 'TWO MOTORS LOST' : 'MOTOR LOST', 'LIMPING: PIT ON A PAD TO REPAIR', H.warn, false);
      const sg = sys.signal, q = pl.signal == null ? 1 : pl.signal;
      if (sg && sg.lostFor > 0) {
        const lim = sg.lostLimit || sg.maxLost || sg.lostTimeout || 4;
        addWarn('RXLOSS', 'FAILSAFE IN ' + Math.max(0, lim - sg.lostFor).toFixed(1) + 's', H.enemy, true);
      } else if (q < 0.25) addWarn('SIGNAL WEAK', '', H.warn, false);
      if (pullUp) addWarn('PULL UP', '', H.enemy, true);
      if (bndT > 0) addWarn('TURN BACK', cf(599, Math.round(bndD), bndStr), H.warn, true);
      if (outOfBounds) addWarn('OUT OF BOUNDS', 'RETURN TO THE VALLEY', H.enemy, true);
    }
    const ds = sys.defense && sys.defense.sites;
    if (ds) for (let i = 0; i < nSites; i++) {
      const id = siteList[i], s = ds[id], a = siteAlert(id, s); if (!a) continue;
      addWarn(siteName(id) + (a === 2 ? ' CRITICAL' : ' UNDER ATTACK'), '', a === 2 ? H.enemy : H.warn, a === 2);
    }
    // toasts: newest first
    for (let k = 0; k < TOASTS; k++) {
      const t = toasts[(toastHead - 1 - k + TOASTS * 2) % TOASTS];
      if (t.age < 3.2) addWarn(t.text, '', t.kind === 'bad' ? H.enemy : t.kind === 'warn' ? H.warn : t.kind === 'good' ? H.good : H.col, false, t.age);
    }
  }
  function drawWarnings() {
    const blink = Math.floor(clock * 5) % 2 === 0;
    let y = 118 * u + (bossShown() ? 34 * u : 0) + (game.mission && game.mission.timer ? 30 * u : 0) - (nSites ? 0 : 30 * u);
    const max = Math.min(nWarns, 5);
    for (let i = 0; i < max; i++) {
      const w = warns[i];
      if (w.blink && !blink) { y += (w.sub ? 44 : 28) * u; continue; }
      text('! ' + w.text + ' !', cx, y, w.color, 'center', Math.round(fs * 1.2));
      y += 24 * u;
      if (w.sub) { text(w.sub, cx, y - 2 * u, w.color, 'center', Math.round(fs * 0.85)); y += 16 * u; }
      y += 4 * u;
    }
    plain();
  }
  function bossShown() {
    const list = game.enemies && game.enemies.list; if (!list) return false;
    const n = Math.min(list.length, CAP);
    for (let i = 0; i < n; i++) if (list[i] && list[i].isBoss && list[i].type !== 'carrierPod' && list[i].alive !== false) return true;
    return false;
  }

  // ---------------------------------------------------------------- banner
  function drawBanner(sys) {
    if (banner.dur > 0) {
      const t = banner.t, k = t / banner.dur;
      const a = t < 0.2 ? t / 0.2 : 1 - smooth(0.7, 1, k);
      const sc = 1 + Math.max(0, 0.3 - t * 0.9);
      const y = Hh * 0.66;
      ga(a);
      const col = banner.boss ? H.enemy : banner.text === 'WAVE CLEAR' ? H.good : H.accent;
      text(banner.text, cx, y, col, 'center', Math.round(fs * 3.4 * sc));
      if (banner.sub && banner.sub !== banner.text) text(banner.sub, cx, y + 40 * u, H.col, 'center', Math.round(fs * 1.05));
      ga(1); plain();
      return;
    }
    const wv = sys.waves;
    if (wv && wv.state === 'countdown' && wv.countdown > 0 && wv.index != null) {
      const y = Hh * 0.66;
      text((nextBoss ? 'BOSS WAVE IN ' : 'WAVE ' + (wv.index + 1) + ' IN ') + Math.ceil(wv.countdown), cx, y, nextBoss ? H.enemy : H.col, 'center', Math.round(fs * 1.6));
      plain();
    }
  }

  // ---------------------------------------------------------------- redeploy
  function nearestSite(p) {
    const ls = layoutSites(); let best = 'village', bd = 1e18;
    for (let i = 0; i < 3; i++) { const s = ls[SITE_IDS[i]]; if (!s) continue; const d = (s.x - p.x) * (s.x - p.x) + (s.z - p.z) * (s.z - p.z); if (d < bd) { bd = d; best = SITE_IDS[i]; } }
    return best;
  }
  function drawSelect(pl, sys) {
    ctx.fillStyle = 'rgba(0,0,0,.42)'; plain(); ctx.fillRect(0, 0, W, Hh);
    const sig = lastCause === 'signal';
    const title = lastCause ? (sig ? 'LINK LOST' : 'DRONE LOST') : 'SELECT LAUNCH PAD';
    const y0 = Hh * 0.2;
    text(title, cx, y0, lastCause ? H.enemy : H.accent, 'center', Math.round(fs * 3));
    if (lastCause) text((CAUSES[lastCause] || lastCause).toUpperCase(), cx, y0 + 38 * u, H.col, 'center', Math.round(fs * 1.1));
    const pads = (game.world && game.world.pads) || [];
    const cw = 200 * u, ch = 128 * u, gap = 22 * u, total = pads.length * cw + (pads.length - 1) * gap, x0 = cx - total / 2, y1 = Hh * 0.36;
    const ds = sys.defense && sys.defense.sites;
    const blink = Math.floor(clock * 5) % 2 === 0;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i], x = x0 + i * (cw + gap);
      const id = p.pos ? nearestSite(p.pos) : 'village', st = ds && ds[id], v = st ? clamp01(st.integrity) : 1;
      const atk = st && st.underAttack;
      plain(); ctx.fillStyle = H.panel; ctx.fillRect(x, y1, cw, ch);
      ctx.beginPath(); ctx.rect(x, y1, cw, ch); stk(atk && blink ? H.enemy : H.col, lwu());
      text(String(i + 1), x + 16 * u, y1 + 26 * u, H.accent, 'left', Math.round(fs * 2));
      text(String(p.name || 'PAD ' + (i + 1)).toUpperCase(), x + 46 * u, y1 + 20 * u, H.col, 'left', Math.round(fs * 1.15));
      text(String(p.label || SITE_SHORT[id]).toUpperCase(), x + 46 * u, y1 + 40 * u, H.col, 'left', Math.round(fs * 0.85));
      text('KEY ' + (i + 1), x + cw - 12 * u, y1 + 24 * u, H.col, 'right', Math.round(fs * 0.8));
      const c = v < FAIL_FRACTION ? H.enemy : v < 0.6 ? H.warn : H.col;
      text(SITE_SHORT[id] + ' ' + Math.round(v * 100) + '%', x + 14 * u, y1 + 76 * u, c, 'left', Math.round(fs * 0.9));
      bar(x + 14 * u, y1 + 90 * u, cw - 28 * u, 10 * u, v, c, FAIL_FRACTION);
      if (atk) text('UNDER ATTACK', x + cw / 2, y1 + 114 * u, blink ? H.enemy : H.warn, 'center', Math.round(fs * 0.8));
    }
    // auto-pick
    const st = pl.selectTimer;
    if (st != null) {
      const by = y1 + ch + 36 * u;
      text('AUTO DEPLOY IN ' + Math.max(0, st).toFixed(1) + 's', cx, by, H.col, 'center', Math.round(fs * 1.1));
      const tw = Math.min(total, 360 * u), maxT = pl.selectTimeout || pl.selectMax || 8;
      bar(cx - tw / 2, by + 16 * u, tw, 8 * u, clamp01(st / maxT), H.accent);
    }
    text(deployHint(pads.length), cx, y1 + ch + 90 * u, H.col, 'center', Math.round(fs * 0.9));
    plain();
  }
  function drawLaunching() {
    const y = Hh * 0.7, w = 300 * u;
    const a = 0.7 + 0.3 * Math.sin(clock * 14);
    ga(a);
    plain(); ctx.fillStyle = H.panel; ctx.fillRect(cx - w / 2, y - 20 * u, w, 40 * u);
    ctx.beginPath(); ctx.rect(cx - w / 2, y - 20 * u, w, 40 * u); stk(H.accent, lwu());
    text(H.osd ? '>> LAUNCHING <<' : 'LAUNCHING', cx, y, H.accent, 'center', Math.round(fs * 1.4));
    ga(1); plain();
  }

  // ================================================================ OSD (goggle feed) draw path
  // Used instead of the drawing above when theme.hud.osd is true. Edges inward, centre kept clear:
  //   top-left: link bars / LQ / RSSI / latency, wave, score       top-right: cell voltage, %, mAh, amps, FRAME
  //   top centre: REC timecode, heading tape, FLY timer, home arrow, boss bar
  //   left / right: speed and altitude tapes          centre: crosshair, horizon + pitch ladder, trackers
  //   bottom-left: site integrity   bottom centre: messages, mode / throttle / boost   bottom-right: scope
  const ow = () => Math.max(1, 0.9 * u);
  function ot(str, x, y, c, align, px) {
    if (px < 12 * u || px < 12) px = Math.max(12, Math.round(12 * u));
    font(px); ctx.textAlign = align || 'left';
    ctx.lineWidth = Math.max(2.6, px * 0.26); ctx.strokeStyle = OSD_INK; ctx.strokeText(str, x, y);
    ctx.fillStyle = c; ctx.fillText(str, x, y);
  }
  function ol(c, lw) {
    plain(); ctx.strokeStyle = OSD_INK; ctx.lineWidth = lw + 2.6 * ow(); ctx.stroke();
    ctx.strokeStyle = c; ctx.lineWidth = lw; ctx.stroke();
  }
  function ofl(c) { plain(); ctx.strokeStyle = OSD_INK; ctx.lineWidth = 2.6 * ow(); ctx.stroke(); ctx.fillStyle = c; ctx.fill(); }
  /** Segmented block bar on a black backing (the usual OSD meter). */
  function oseg(x, y, w, h, v, n, c, tick) {
    v = clamp01(v);
    const gap = Math.max(1, 1.5 * u), sw = (w - gap * (n - 1)) / n, k = Math.ceil(v * n - 1e-6), b = ow() * 1.3;
    plain(); ctx.fillStyle = OSD_INK; ctx.fillRect(x - b, y - b, w + 2 * b, h + 2 * b);
    for (let i = 0; i < n; i++) { ctx.fillStyle = i < k ? c : OSD_EMPTY; ctx.fillRect(x + i * (sw + gap), y, sw, h); }
    if (tick != null) {
      const tx = Math.round(x + w * tick);
      ctx.beginPath(); ctx.moveTo(tx, y - 3.5 * u); ctx.lineTo(tx, y + h + 3.5 * u); ol(H.col, Math.max(1, 1.3 * u));
    }
  }
  /** Inverse-video block: dark text on a light block. */
  function oinv(str, x, y, px, bg, fg) {
    font(px);
    const w = str.length * px * 0.56 + 12 * u, h = px * 1.3, b = ow();
    plain(); ctx.fillStyle = OSD_INK; ctx.fillRect(x - w / 2 - b, y - h / 2 - b, w + 2 * b, h + 2 * b);
    ctx.fillStyle = bg; ctx.fillRect(x - w / 2, y - h / 2, w, h);
    ctx.textAlign = 'center'; ctx.fillStyle = fg; ctx.fillText(str, x, y + px * 0.05);
  }
  const blinkOn = hz => (game.settings && game.settings.flashes === 'reduced') || Math.floor(clock * hz * 2) % 2 === 0; // reduced flashes: solid, no strobe

  function drawOSD(pl, pstate, piloting, sys, ground) {
    const flying = !!pl && (pstate === 'flying' || pstate === 'launching');
    const live = piloting || ground;
    const hasPl = !!pl && pstate !== 'selecting';
    const mx = 30 * u, my = 28 * u; // safe-area margins
    if (pstate === 'selecting') { plain(); ctx.fillStyle = 'rgba(0,0,0,.5)'; ctx.fillRect(0, 0, W, Hh); }
    lblAdd(0, 0, 280 * u, objBottom + 6 * u);       // top-left block (link, mission, score, objectives) from last frame
    lblAdd(0, Hh - 150 * u, 380 * u, 150 * u);       // radio + site bars
    lblAdd(W - 140 * u, Hh - 150 * u, 140 * u, 150 * u); // scope
    if (live && M) { if (!game.view || game.view === 'fpv') osdAttitude(pl); layer(0.75); drawEnemies(); drawMarkers(); drawEdges(); layer(1); if (piloting) drawFlightPath(); }
    if (live) { osdCross(); aimPoint(pl); }
    captureHint(); centreCaptions(); breakCue(); ramPopup();
    const yObj = osdLinkBlock(pl, sys, mx, my, hasPl);
    layer(0.75);
    layer(1); // pending objectives: OSD white with the full dark edge (done ones are dimmed in drawObjectives)
    objBottom = pstate !== 'selecting' && showObj ? drawObjectives(mx, yObj, Math.round(fs * 0.9), Math.max(19 * u, Math.max(13, fs * 0.9) * 1.32)) : yObj;
    layer(1);
    osdTopCentre(pl, sys, my, flying, live);
    if (hasPl) { osdBattery(pl, sys, W - mx, my); osdFlightRow(pl, pstate); }
    if (hasPl && pstate !== 'dead') osdTapes(pl);
    layer(0.75);
    const sitesTop = showGame ? osdSites(sys, mx, Hh - my) : Hh - my + 8 * u;
    osdScope(pl, sys);
    layer(1);
    if (pstate !== 'selecting') drawComms(mx, sitesTop - 26 * u, false);
    if (pstate !== 'selecting') { drawPopups(); drawSkillPops(); osdWarnings(pl, sys); osdBanner(sys); drawDeflect(); }
    osdMessages(pstate === 'selecting' ? Hh - 70 * u : Hh - 54 * u);
    if (pl && pstate === 'selecting') osdSelect(pl, sys);
    else if (pl && pstate === 'launching') osdLaunching();
    else if (pl && pstate === 'dead') osdDead();
    else if (ground) drawGroundPanel(pl, pstate);
    plain();
  }

  // ---- centre: crosshair, artificial horizon, pitch ladder
  /** Angle mode: the aim point (where the pilot is steering) as a small open diamond, when it leads the nose by > 1.5 deg. */
  function aimPoint(pl) {
    const fl = pl && pl.flight; if (!fl || rateLayout(fl) || !M) return;
    let dx, dy, dz;
    const ad = fl.aimDir, ay0 = fl.aim && fl.aim.yaw != null ? fl.aim.yaw : fl.aimYaw, ap0 = fl.aim && fl.aim.pitch != null ? fl.aim.pitch : fl.aimPitch;
    if (ad && ad.x != null) { dx = ad.x; dy = ad.y; dz = ad.z; }
    else if (ay0 != null && ap0 != null) { const cp = Math.cos(ap0); dx = -Math.sin(ay0) * cp; dy = Math.sin(ap0); dz = -Math.cos(ay0) * cp; }
    else return;
    const f = fl.forward; let lead = fl.aimLead;
    if (lead == null && f && f.x != null) { const l = Math.hypot(dx, dy, dz) || 1; lead = Math.acos(clamp((f.x * dx + f.y * dy + f.z * dz) / l, -1, 1)); }
    if (lead == null || lead < 0.026) return;
    const p = pl.pos || fl.pos; if (!p) return;
    view(p.x + dx * 200, p.y + dy * 200, p.z + dz * 200);
    if (vz > -0.5) return;
    toScreen();
    if (sx < 0 || sx > W || sy < 0 || sy > Hh) return;
    const r = 7 * u, c = H.osd ? H.col : H.hi;
    ga(0.85);
    ctx.beginPath(); ctx.moveTo(sx, sy - r); ctx.lineTo(sx + r, sy); ctx.lineTo(sx, sy + r); ctx.lineTo(sx - r, sy); ctx.closePath();
    if (H.osd) ol(c, Math.max(1.2, 1.3 * u)); else stk(c, Math.max(1.2, 1.3 * u));
    // more turn is queued than the marker can show: chevrons pointing further out, one per ~30 degrees pending
    const pend = Math.abs(fl.aimPending || 0);
    if (pend > 0.06) {
      let ox = sx - cx, oy = sy - cy; const ol2 = Math.hypot(ox, oy) || 1; ox /= ol2; oy /= ol2;
      const n = Math.min(3, 1 + Math.floor(pend / 0.52)), px2 = -oy, py2 = ox;
      for (let k = 0; k < n; k++) {
        const bx = sx + ox * (r * 1.9 + k * r * 0.9), by = sy + oy * (r * 1.9 + k * r * 0.9);
        ctx.beginPath(); ctx.moveTo(bx - ox * r * 0.5 + px2 * r * 0.7, by - oy * r * 0.5 + py2 * r * 0.7); ctx.lineTo(bx + ox * r * 0.3, by + oy * r * 0.3); ctx.lineTo(bx - ox * r * 0.5 - px2 * r * 0.7, by - oy * r * 0.5 - py2 * r * 0.7);
        if (H.osd) ol(c, Math.max(1.2, 1.3 * u)); else stk(c, Math.max(1.2, 1.3 * u));
      }
    }
    ga(1); plain();
  }
  /** One-off captions: armour lesson (heavy:hint), hunter raid call-out, pad launch help. */
  function centreCaptions() {
    const px = Math.max(14, Math.round(fs * 1.0)), wch = Math.max(20, Math.floor((W - 60 * u) / (px * 0.6)));
    let y = cy - 196 * u;
    if (heavyT > 0) {
      const ls = wrapText(heavyStr, wch, 2);
      for (let k = 0; k < ls.length; k++) tx(ls[k], cx, y + k * px * 1.3, H.osd ? OSD_HOT : H.warn, 'center', px);
      y += ls.length * px * 1.3 + 6 * u;
    }
    if (raidT > 0) { tx(raidStr, cx, y, H.osd ? H.col : H.warn, 'center', px); }
    // slow and close over a pad: say which key sets the drone down (nothing else in flight names it)
    const plh = game.player, pads = game.world && game.world.pads;
    if (plh && plh.state === 'flying' && pads && plh.pos && !rateLayout(plh.flight)) {
      const v = plh.vel || (plh.flight && plh.flight.vel), sp = v ? Math.hypot(v.x, v.z) : 0;
      for (let i = 0; i < pads.length; i++) {
        const pp = pads[i] && (pads[i].pos || pads[i]); if (!pp) continue;
        const dh = Math.hypot(plh.pos.x - pp.x, plh.pos.z - pp.z), up = plh.pos.y - (pp.y || 0);
        if (dh < 40 && up > 2.5 && up < 60 && sp < 16) { promptLine(deviceIsTouch() ? 'HOLD  DESC  TO DESCEND AND LAND' : deviceIsPad() ? 'HOLD  B  TO DESCEND AND LAND' : ks('dl', () => 'HOLD  ' + kn('down') + '  TO DESCEND AND LAND'), promptY()); break; }
      }
    }
  }
  /** Hunter attack run: brackets close on the crosshair with attackEta (6 s .. 0); below 2.2 s a solid BREAK box. */
  function breakCue() {
    const list = game.enemies && game.enemies.list; if (!list) return;
    let eta = 99;
    for (let i = 0; i < list.length && i < CAP; i++) { const e = list[i]; if (e && e.alive !== false && e.runArmed && e.attackEta >= 0 && e.attackEta <= 6 && e.attackEta < eta) eta = e.attackEta; }
    if (eta > 6) return;
    const hot = eta < 2.2, c = H.osd ? OSD_HOT : H.enemy, k = eta / 6;
    const gap = 26 * u + k * 150 * u, h = 36 * u + k * 30 * u, lw = Math.max(2, (hot ? 3.2 : 2.2) * u);
    ctx.beginPath();
    ctx.moveTo(cx - gap + 10 * u, cy - h / 2); ctx.lineTo(cx - gap, cy - h / 2); ctx.lineTo(cx - gap, cy + h / 2); ctx.lineTo(cx - gap + 10 * u, cy + h / 2);
    ctx.moveTo(cx + gap - 10 * u, cy - h / 2); ctx.lineTo(cx + gap, cy - h / 2); ctx.lineTo(cx + gap, cy + h / 2); ctx.lineTo(cx + gap - 10 * u, cy + h / 2);
    if (H.osd) ol(c, lw); else stk(c, lw);
    const by = cy - 66 * u, big = Math.round(fs * 1.3);
    if (hot) { // solid state change, no strobe
      const w = measure('BREAK', big) + 28 * u, bh = big * 1.5;
      plain(); ctx.fillStyle = c; ctx.fillRect(cx - w / 2, by - bh / 2, w, bh);
      font(big); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#000'; ctx.fillText('BREAK', cx, by + 1);
    } else tx(cf(597, Math.ceil(eta * 10), etaStr), cx, by, c, 'center', Math.round(fs * 0.9));
    plain();
  }
  const etaStr = n => 'HUNTER RUN ' + (n / 10).toFixed(1) + 'S';
  function captureHint() {
    const inp = game.input;
    if (game.state !== 'playing' || game.bot || !inp || inp.hasPointerLock !== false || deviceIsPad() || deviceIsTouch() || (game.touchUi && game.touchUi.enabled)) return;
    ga(0.6 + 0.4 * Math.abs(Math.sin(clock * 2.5)));
    const ps = game.player && game.player.state, gnd = ps === 'ready' || ps === 'landed' || ps === 'flipped';
    tx('CLICK TO CAPTURE MOUSE', cx, gnd ? cy + 208 * u : cy + 30 * u, H.col, 'center', Math.max(12, Math.round(fs * 0.85)));
    ga(1);
  }
  function osdCross() {
    selfMarker(game.player);
    if (!reticleSpot(game.player)) return;
    const cx = rcx, cy = rcy;
    const a = 4 * u, b = 12 * u;
    ctx.beginPath();
    ctx.moveTo(cx - b, cy); ctx.lineTo(cx - a, cy); ctx.moveTo(cx + a, cy); ctx.lineTo(cx + b, cy);
    ctx.moveTo(cx, cy - b * 0.7); ctx.lineTo(cx, cy - a);
    ol(H.col, Math.max(1.5, 1.6 * u));
    plain(); ctx.fillStyle = H.col; ctx.fillRect(cx - u, cy - u, 2 * u, 2 * u);
  }

  function osdAttitude(pl) {
    // world "up" seen in screen space (x right, y down) and the view pitch, from the camera itself,
    // so the line matches the picture including the camera uptilt and extra bank
    let ux = 0, uy = -1, pitch = 0;
    const cam = game.camera;
    if (M && cam && cam.matrixWorld) { const e = cam.matrixWorld.elements; ux = e[1]; uy = -e[5]; pitch = Math.asin(clamp(-e[9], -1, 1)); }
    else if (pl && pl.flight) { const r = pl.flight.roll || 0; ux = Math.sin(r); uy = -Math.cos(r); pitch = pl.flight.pitch || 0; }
    const n = Math.hypot(ux, uy); if (n < 0.05) return;
    ux /= n; uy /= n;
    const hx = -uy, hy = ux; // along the horizon
    const f = P5 * Hh * 0.5;
    const bx = 190 * u, by = 130 * u, sm = Math.round(fs * 0.62);
    if (!(game.settings && game.settings.hudLadder)) {
      // goggle default: one horizon line through the centre plus two fixed side bars
      const off = f * Math.tan(clamp(pitch, -0.7, 0.7)), px = cx - ux * off, py = cy - uy * off;
      const g = (pl && pl.state === 'launching' ? 38 : 26) * u, L = 118 * u;      // clear of the word LAUNCH
      ctx.save(); ctx.beginPath(); ctx.rect(cx - bx, cy - by, bx * 2, by * 2); ctx.clip();
      ctx.beginPath();
      ctx.moveTo(px + hx * g, py + hy * g); ctx.lineTo(px + hx * L, py + hy * L);
      ctx.moveTo(px - hx * g, py - hy * g); ctx.lineTo(px - hx * L, py - hy * L);
      ga(0.9); ol(H.col, Math.max(1.4, 1.6 * u)); ga(1);
      ctx.restore(); curFont = '';
      const sbx = 142 * u, sbh = 44 * u;
      ctx.beginPath();
      for (let side = -1; side <= 1; side += 2) {
        const x = cx + side * sbx;
        ctx.moveTo(x, cy - sbh); ctx.lineTo(x, cy + sbh);
        for (let k = -2; k <= 2; k++) { if (!k) continue; const yy = cy + k * sbh / 2; ctx.moveTo(x, yy); ctx.lineTo(x - side * 4 * u, yy); }
        ctx.moveTo(x - side * 3 * u, cy); ctx.lineTo(x - side * 9 * u, cy - 4 * u); ctx.moveTo(x - side * 3 * u, cy); ctx.lineTo(x - side * 9 * u, cy + 4 * u);
      }
      ga(0.75); ol(H.col, Math.max(1, 1.1 * u)); ga(1);
      return;
    }
    ctx.save();
    ctx.beginPath(); ctx.rect(cx - bx, cy - by, bx * 2, by * 2); ctx.clip();
    for (let k = -4; k <= 4; k++) {
      const rel = pitch - k * 10 * DEG2RAD;
      if (rel > 0.8 || rel < -0.8) continue;
      const off = f * Math.tan(rel), px = cx - ux * off, py = cy - uy * off;
      ctx.beginPath();
      if (k === 0) {
        const g = 24 * u, L = 165 * u;
        ctx.moveTo(px + hx * g, py + hy * g); ctx.lineTo(px + hx * L, py + hy * L);
        ctx.moveTo(px - hx * g, py - hy * g); ctx.lineTo(px - hx * L, py - hy * L);
        ga(0.9); ol(H.col, Math.max(1.3, 1.5 * u));
      } else {
        const g = 34 * u, L = 62 * u, sg = k > 0 ? 1 : -1, tx = -ux * 5 * u * sg, ty = -uy * 5 * u * sg;
        for (let side = -1; side <= 1; side += 2) {
          const ax = px + hx * g * side, ay = py + hy * g * side, ex = px + hx * L * side, ey = py + hy * L * side;
          if (k > 0) { ctx.moveTo(ax, ay); ctx.lineTo(ex, ey); }
          else { // below the horizon: dashed
            const m1 = g + 11 * u, m2 = g + 17 * u;
            ctx.moveTo(ax, ay); ctx.lineTo(px + hx * m1 * side, py + hy * m1 * side);
            ctx.moveTo(px + hx * m2 * side, py + hy * m2 * side); ctx.lineTo(ex, ey);
          }
          ctx.moveTo(ex, ey); ctx.lineTo(ex + tx, ey + ty);
        }
        ga(0.7); ol(H.col, Math.max(1, 1.1 * u));
        const lab = k > 0 ? String(k * 10) : String(-k * 10), lo = L + 11 * u;
        ot(lab, px + hx * lo, py + hy * lo, H.col, 'center', sm);
        ot(lab, px - hx * lo, py - hy * lo, H.col, 'center', sm);
      }
      ga(1);
    }
    ctx.restore();
    curFont = ''; // restore() reset the context font
  }

  // ---- enemy trackers (called from drawEnemies when H.osd)
  function osdBracketSmall(x, y, d) {
    ga(0.9 * (1 - smooth(500, 1300, d) * 0.55));
    const s = clamp(2600 / d, 4, 9) * u;
    bracketPath(x, y, s, false); ol(OSD_HOT, Math.max(1, 1.1 * u));
    ga(1);
  }

  function osdBracket(e, i, locked, pp) {
    const x = eSX[i], y = eSY[i], d = eDist[i];
    const boss = e.isBoss && e.type !== 'carrierPod';
    const rad = (e.radius || 1) * P5 / d * Hh * 0.5;
    let s = clamp(rad * 1.6, 9 * u, 26 * u);
    if (boss) s = clamp(rad * 1.15, 24 * u, 80 * u);
    if (locked) s = Math.max(s, 20 * u) * 1.2;
    ga(locked ? 1 : 1 - smooth(450, 1500, d) * 0.5);
    const sm = Math.round(fs * 0.68);
    bracketPath(x, y, s, false);
    ol(locked ? H.col : OSD_HOT, locked ? Math.max(1.6, 2 * u) : Math.max(1.2, 1.4 * u));
    const lx = x + s + 5 * u;
    let ty = y - s + sm * 0.5;
    if (ty < 80 * u) ty = y + s + sm * 1.2 + (e.maxHp > 1 ? 10 * u : 0); // near the top strip: labels below
    const named = locked || boss || d <= 400, nm = boss ? 'CARRIER CORE' : nameOf(e), dS = cf(200 + i, Math.round(d), distO);
    const lw = named ? Math.max(measure(nm, sm), measure(dS, sm)) : measure(dS, sm);
    ty = place(lx, ty, lw, sm, locked ? 3 : named ? 2 : 1, 'left', locked);
    if (ty === ty) {
      if (named) { ot(nm, lx, ty, H.col, 'left', sm); ot(dS, lx, ty + sm * 1.15, H.col, 'left', sm); }
      else ot(dS, lx, ty, H.col, 'left', sm);
    }
    const pips = e.maxHp > 1 && !boss;
    if (hunting(e)) {
      if (blinkOn(3)) { ctx.beginPath(); ctx.arc(x, y, s * 1.45 + 4 * u, 0, 6.2832); ol(OSD_HOT, Math.max(1.4, 1.8 * u)); }
      ot('HUNTING', x, y - s * 1.45 - 12 * u, OSD_HOT, 'center', sm);
    }
    teleDraw(e, x, y, s, true);
    if (hunting(e)) { /* tagged above */ } else if (!locked && named && ty === ty && e.def && e.def.armorSpeed) ot('ARMR', lx, ty + sm * 2.3, H.col, 'left', sm);
    if (locked) {
      // tracker gate: inner ticks + LOCK tag
      const q = s * 0.38;
      ctx.beginPath();
      ctx.moveTo(x - s, y); ctx.lineTo(x - s + q, y); ctx.moveTo(x + s, y); ctx.lineTo(x + s - q, y);
      ctx.moveTo(x, y - s); ctx.lineTo(x, y - s + q); ctx.moveTo(x, y + s); ctx.lineTo(x, y + s - q);
      ol(H.col, Math.max(1, 1.2 * u));
      ot('LOCK', x - s, y - s - sm * 0.85, H.col, 'left', sm);
      // closing speed along the line of sight (positive = approaching)
      let closing = 0;
      const pv = game.player && game.player.vel;
      if (pp && e.vel && pv) {
        const ev = e.vel, dx = e.pos.x - pp.x, dy = e.pos.y - pp.y, dz = e.pos.z - pp.z, dl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        closing = -((ev.x - pv.x) * dx + (ev.y - pv.y) * dy + (ev.z - pv.z) * dz) / dl;
      }
      const own = pv ? Math.hypot(pv.x, pv.y, pv.z) : 0;
      // ram rule: own speed OR closing speed >= ramMinSpeed, otherwise it is a harmful bump;
      // armoured types: the shared armour rule (own speed, rear / top factor), see armourInfo()
      const slow = ramSlow(e, closing, own), armor = !!(e.def && e.def.armorSpeed);
      ot(cs(7, Math.max(0, kmh(closing)), 'CLS ', 'KM/H'), lx, ty + sm * 2.3, slow ? OSD_HOT : H.col, 'left', sm);
      const cy2 = y + s + 13 * u + (pips ? 9 * u : 0);
      if (deflect.age <= 1.5) { /* the deflect cue says it */ }
      else if (armor) { ot(armourStr(true), x, cy2, slow ? OSD_HOT : H.col, 'center', sm); armourBar(x, cy2 + sm * 1.1); if (!slow) oinv('RAM', x, cy2 + sm * 2.6, Math.round(fs * 0.9), H.col, '#000'); }
      else if (!slow) oinv('RAM', x, cy2, Math.round(fs * 0.9), H.col, '#000');
      else { ga(blinkOn(3) ? 1 : 0.4); ot(cs(9, kmh(ramNeed), 'TOO SLOW <', 'KM/H'), x, cy2, OSD_HOT, 'center', sm); ga(1); }
    }
    if (pips) {
      const pw = 5 * u, gap = 3 * u, n = Math.min(e.maxHp, 8), tot = n * pw + (n - 1) * gap, py = y + s + 5 * u;
      for (let k = 0; k < n; k++) {
        const px = x - tot / 2 + k * (pw + gap);
        ctx.beginPath(); ctx.rect(px, py, pw, pw);
        if (k < e.hp) ofl(H.col); else ol(H.col, Math.max(1, u));
      }
    }
    ga(1); plain();
  }

  function osdArrow(e, i, rank, count) {
    let ax = arrowVX[i], ay = -arrowVY[i];
    let l = Math.hypot(ax, ay);
    if (l < 1e-3) { ax = 0; ay = 1; l = 1; }
    ax /= l; ay /= l;
    const urg = clamp01(arrowScore[rank] * 1.4);
    const rx = W * 0.33, ry = Hh * 0.33;
    const px = cx + ax * rx, py = cy + ay * ry;
    const ang = Math.atan2(ay * ry, ax * rx);
    const size = (7 + urg * 7) * u * (e.isBoss ? 1.3 : 1);
    const a = (0.6 + urg * 0.4) * (urg > 0.75 && !blinkOn(3) ? 0.45 : 1);
    ctx.save();
    ctx.translate(px, py); ctx.rotate(ang);
    ga(a);
    ctx.beginPath(); ctx.moveTo(-size * 0.55, -size * 0.85); ctx.lineTo(size * 0.45, 0); ctx.lineTo(-size * 0.55, size * 0.85);
    if (urg > 0.5) { ctx.moveTo(-size * 1.15, -size * 0.85); ctx.lineTo(-size * 0.15, 0); ctx.lineTo(-size * 1.15, size * 0.85); }
    ol(OSD_HOT, Math.max(1.6, 2 * u));
    ctx.restore();
    if (rank < 3) {
      ga(a);
      const tx = px - ax * (size + 16 * u), ty = py - ay * (size + 10 * u);
      ptx(count > 1 ? count + 'X ' + distO(Math.round(eDist[i])) : cf(150 + rank, Math.round(eDist[i]), distO), clamp(tx, 30 * u, W - 30 * u), clamp(ty, 20 * u, Hh - 20 * u), H.col, 'center', Math.round(fs * 0.68));
      ga(1);
    }
  }

  // ---- top-left: link, mission, score
  function osdLinkBlock(pl, sys, x, y, flying) {
    const px = Math.round(fs * 1.0), sm = Math.round(fs * 0.72);
    if (flying && pl) {
      const q = pl.signal == null ? 1 : clamp01(pl.signal);
      const lost = !!(sys.signal && sys.signal.lostFor > 0);
      const c = lost || q < 0.15 ? OSD_HOT : H.col;
      const n = q <= 0.01 ? 0 : Math.max(1, Math.ceil(q * 5 - 1e-6));
      const bw = 4 * u, gap = 2 * u, base = y + 7 * u, b = ow();
      plain();
      for (let i = 0; i < 5; i++) {
        const h = (4 + i * 2.6) * u, bx = x + i * (bw + gap);
        ctx.fillStyle = OSD_INK; ctx.fillRect(bx - b, base - h - b, bw + 2 * b, h + 2 * b);
        ctx.fillStyle = i < n ? c : OSD_EMPTY; ctx.fillRect(bx, base - h, bw, h);
      }
      ga(q < 0.25 && !blinkOn(2) ? 0.35 : 1);
      ot(cs(10, lost ? 0 : Math.round(q * 100), 'LQ ', ''), x + 36 * u, y, c, 'left', px);
      ga(1);
      if (strN[11] !== rssi * 1000 + latMs) { strN[11] = rssi * 1000 + latMs; strS[11] = 'RSSI ' + rssi + 'DBM  LAT ' + latMs + 'MS'; }
      ot(strS[11], x, y + Math.max(19 * u, 15), OSD_DIM, 'left', sm);
      topLeftEnd = x + measure(strS[11], Math.max(12, sm));
      const jam = jamLevel();
      if (jam > 0.03) {
        ga(jam > 0.5 && !blinkOn(3) ? 0.4 : 1);
        ot('JAM', x + 104 * u, y, OSD_HOT, 'left', px);
        oseg(x + 142 * u, y - 4 * u, 50 * u, 8 * u, jam, 5, OSD_HOT, null);
        ga(1);
      }
    }
    // mission (line heights measured from the real text size, so wrapped lines push the blocks below)
    const lhS = Math.max(14 * u, Math.max(12, sm) * 1.3), lhP = Math.max(19 * u, Math.max(12, px) * 1.25);
    let yy = y + 50 * u, yEnd = yy + lhP;
    const wv = sys.waves;
    if (misOn) {
      const ph = game.mission && game.mission.phase;
      ot(misHead(misDef), x, yy, H.col, 'left', px);
      if (phaseShown(ph, misDef)) { ot(upper(ph.name), x, yy + lhP, OSD_DIM, 'left', sm); yEnd = yy + lhP + lhS; }
      else if (misDef.tagline && pl && pl.state === 'ready') {
        const tl = wrapText(misDef.tagline, clamp(Math.floor((cx - 150 * u - x) / (Math.max(12, sm) * 0.56)), 16, 40), 3); // clear of the centre timer
        for (let k = 0; k < tl.length; k++) ot(tl[k], x, yy + lhP + k * lhS, OSD_DIM, 'left', sm);
        yEnd = yy + lhP + tl.length * lhS;
      }
    } else if (wv && wv.index > 0) {
      if (wv.state === 'countdown' && wv.countdown > 0) {
        ot((nextBoss ? 'BOSS IN ' : 'NEXT WAVE ') + Math.ceil(wv.countdown) + 'S', x, yy, nextBoss ? OSD_HOT : H.col, 'left', px);
      } else {
        const bw2 = wv.current && wv.current.boss;
        ot((bw2 ? 'BOSS WAVE ' : 'WAVE ') + pad2(wv.index), x, yy, H.col, 'left', px);
        if (wv.remaining != null) ot('HOSTILES ' + wv.remaining, x, yy + 19 * u, H.col, 'left', sm);
      }
    }
    // score (secondary game layer)
    const sc = sys.score; if (!sc || !showGame) return Math.max(y + (sc ? 100 : 150) * u, yEnd + 8 * u);
    yy = Math.max(y + 100 * u, yEnd + lhP * 0.6);
    layer(0.75);
    ot(cf(12, sc.score || 0, scoreStr), x, yy, H.col, 'left', px);
    const combo = sc.combo || 1;
    ot('KILLS ' + (sc.kills || 0) + (combo > 1 ? '  X' + (Number.isInteger(combo) ? combo : combo.toFixed(1)) : ''), x, yy + lhP, H.col, 'left', sm);
    if (combo > 1) {
      const v = clamp01(sc.comboTimer == null ? 1 : sc.comboTimer), bw3 = 96 * u, by = yy + lhP + lhS * 0.8, b = ow();
      plain(); ctx.fillStyle = OSD_INK; ctx.fillRect(x - b, by - b, bw3 + 2 * b, 3 * u + 2 * b);
      ctx.fillStyle = OSD_EMPTY; ctx.fillRect(x, by, bw3, 3 * u);
      ctx.fillStyle = H.col; ctx.fillRect(x, by, bw3 * v, 3 * u);
    }
    layer(1);
    return Math.max(y + 150 * u, yy + lhP + lhS * 1.6);
  }

  const scoreStr = n => 'SCORE ' + fmt(n);
  const recStr = n => 'REC ' + hhmmss(n);
  const flyStr = n => 'FLY ' + mmss(n);
  const hdgStr = h => (h < 10 ? '00' + h : h < 100 ? '0' + h : String(h));
  // ---- top centre: REC, heading tape, flight timer, home arrow, boss
  function osdTopCentre(pl, sys, y, flying, piloting) {
    const sm = Math.round(fs * 0.72);
    const sc = sys.score, mt = sc && sc.stats && sc.stats.time != null ? sc.stats.time : clock;
    const recX = cx - 150 * u, rs = cf(13, Math.floor(mt), recStr), smp = Math.max(12, sm);
    // top row: REC is dropped on narrow windows, and anything that would touch the link or battery blocks
    if (W >= 900 && recX - measure(rs, smp) - 18 * u > topLeftEnd) {
      ot(rs, recX, y, H.col, 'right', sm);
      if (blinkOn(0.75)) { ctx.beginPath(); ctx.arc(recX - measure(rs, smp) - 9 * u, y, 4 * u, 0, 6.2832); ofl(H.col); }
    }
    if (flying) { const fsS = cf(14, Math.floor(flyTime), flyStr); if (cx + 150 * u + measure(fsS, smp) < topRightStart - 8 * u) ot(fsS, cx + 150 * u, y, H.col, 'left', sm); }
    if (piloting) osdCompass(y);
    if (flying) osdHome(pl, y + 44 * u);
    const t = drawTimer(y + 70 * u, Math.round(fs * 1.05));
    osdBoss(y + (t ? 96 : 70) * u);
  }

  function osdCompass(y) {
    let hdg = Math.atan2(fwdX, -fwdZ) * RAD2DEG; if (hdg < 0) hdg += 360;
    const half = Math.min(112 * u, Math.max(40 * u, Math.min(cx - topLeftEnd, topRightStart - cx) - 16 * u)), span = 50, ppd = half / span, sm = Math.round(fs * 0.72);
    ctx.beginPath();
    for (let d = Math.ceil((hdg - span) / 10) * 10; d <= hdg + span; d += 10) {
      const x = cx + (d - hdg) * ppd, major = ((d % 30) + 30) % 30 === 0;
      ctx.moveTo(x, y + (major ? 8 : 11) * u); ctx.lineTo(x, y + 15 * u);
    }
    ol(H.col, Math.max(1, 1.2 * u));
    for (let d = Math.ceil((hdg - span) / 45) * 45; d <= hdg + span; d += 45) {
      const x = cx + (d - hdg) * ppd;
      if (Math.abs(x - cx) < 30 * u) continue; // the readout box covers the middle
      ot(OSD_CARD[((Math.round(d / 45) % 8) + 8) % 8], x, y, H.col, 'center', sm);
    }
    // primary waypoint on the tape: a solid notch, or an arrow at the end of the tape when it is off it
    if (primBrg === primBrg) {
      let rel = primBrg - hdg; rel = ((rel + 540) % 360) - 180;
      const on = Math.abs(rel) <= span, x = on ? cx + rel * ppd : cx + Math.sign(rel) * (half + 10 * u), t = 7 * u;
      ctx.beginPath();
      if (on) { ctx.moveTo(x - t, y + 17 * u + t); ctx.lineTo(x + t, y + 17 * u + t); ctx.lineTo(x, y + 16 * u); ctx.closePath(); }
      else { const sg = Math.sign(rel); ctx.moveTo(x + sg * t, y + 8 * u); ctx.lineTo(x - sg * t * 0.6, y + 8 * u - t); ctx.lineTo(x - sg * t * 0.6, y + 8 * u + t); ctx.closePath(); }
      ctx.strokeStyle = '#000'; ctx.lineWidth = 3; ctx.stroke(); plain(); ctx.fillStyle = H.col; ctx.fill();
    }
    // heading readout box with a pointer into the tape
    const h = Math.round(hdg) % 360, hs = cf(15, h, hdgStr);
    const bw = 22 * u, bh = 9 * u;
    plain(); ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(cx - bw, y - bh, bw * 2, bh * 2);
    ctx.beginPath(); ctx.rect(cx - bw, y - bh, bw * 2, bh * 2); ctx.moveTo(cx, y + bh); ctx.lineTo(cx, y + 15 * u);
    ol(H.col, Math.max(1, 1.2 * u));
    ot(hs, cx, y + 0.5 * u, H.col, 'center', Math.round(fs * 0.85));
  }

  function osdHome(pl, y) {
    const pads = game.world && game.world.pads, pp = pl && pl.pos;
    if (!pads || !pads.length || !pp) return;
    let best = -1, bd = 1e18;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i].pos; if (!p) continue;
      const d2 = (p.x - pp.x) * (p.x - pp.x) + (p.z - pp.z) * (p.z - pp.z);
      if (d2 < bd) { bd = d2; best = i; }
    }
    if (best < 0) return;
    const p = pads[best].pos;
    const rel = Math.atan2(p.x - pp.x, -(p.z - pp.z)) - Math.atan2(fwdX, -fwdZ);
    const ax = cx - 44 * u, s = 7 * u;
    ctx.save(); ctx.translate(ax, y); ctx.rotate(rel);
    ctx.beginPath(); ctx.moveTo(0, -s * 1.2); ctx.lineTo(s * 0.85, s); ctx.lineTo(0, s * 0.45); ctx.lineTo(-s * 0.85, s); ctx.closePath();
    ofl(H.col);
    ctx.restore();
    ot(cs(16, Math.round(Math.sqrt(bd)), 'HOME ', 'M'), ax + 14 * u, y, H.col, 'left', Math.round(fs * 0.78));
  }

  function osdBoss(y) {
    const list = game.enemies && game.enemies.list; if (!list) return;
    let boss = null;
    const n = Math.min(list.length, CAP);
    for (let i = 0; i < n; i++) { const e = list[i]; if (e && e.isBoss && e.type !== 'carrierPod' && e.alive !== false) { boss = e; break; } }
    if (!boss) return;
    let pods = 0, podsAlive = 0;
    for (let i = 0; i < n; i++) { const e = list[i]; if (e && e.type === 'carrierPod' && (e.parent === boss || !e.parent)) { pods++; if (e.alive !== false && e.hp > 0) podsAlive++; } }
    if (boss.pods && boss.pods.length) { pods = boss.pods.length; podsAlive = 0; for (let k = 0; k < boss.pods.length; k++) if (boss.pods[k].hp > 0) podsAlive++; }
    const podTotal = Math.max(pods, boss.podCount || 4);
    const sm = Math.round(fs * 0.72), w = 250 * u, x = cx - w / 2;
    ot('CARRIER', x, y, OSD_HOT, 'left', sm);
    if (podsAlive > 0) {
      const pw = 7 * u, gp = 4 * u;
      for (let k = 0; k < podTotal; k++) {
        const px = x + w - (podTotal - k) * (pw + gp) + gp;
        ctx.beginPath(); ctx.rect(px, y - pw / 2, pw, pw);
        if (k < podsAlive) ofl(H.col); else ol(H.col, Math.max(1, u));
      }
      ot('PODS', x + w - podTotal * (pw + gp) - 2 * u, y, H.col, 'right', sm);
    } else if (blinkOn(2)) ot('CORE EXPOSED', x + w, y, H.col, 'right', sm);
    oseg(x, y + 10 * u, w, 6 * u, boss.hp / (boss.maxHp || 1), 20, podsAlive > 0 ? H.col : OSD_HOT);
  }

  // ---- top-right: battery and frame
  function osdBattery(pl, sys, xr, y) {
    const bat = pl.battery == null ? 1 : clamp01(pl.battery);
    const crit = bat < 0.1, low = bat < 0.25, on = blinkOn(2);
    const c = crit ? OSD_HOT : H.col;
    const big = Math.round(fs * 1.3), sm = Math.round(fs * 0.72);
    const bs = sys.battery || {};
    // loaded cell voltage (the battery system's sag when present), else derived from the charge
    let cell = typeof bs.voltage === 'number' ? bs.voltage : OSD_CELL_EMPTY + (OSD_CELL_FULL - OSD_CELL_EMPTY) * bat;
    if (cell > 5) cell /= Math.max(1, Math.round(cell / 3.9)); // a pack voltage: show it per cell
    const vs = cf(17, Math.round(cell * 100), n => (n / 100).toFixed(2) + 'V');
    ga(low && !on ? 0.35 : 1); ot(vs, xr, y, c, 'right', big); ga(1);
    topRightStart = xr - measure(vs, big) - 40 * u;
    const iw = 24 * u, ih = 12 * u, ix = xr - vs.length * big * 0.56 - 10 * u - iw - 3 * u, iy = y - ih / 2;
    ctx.beginPath(); ctx.rect(ix, iy, iw, ih); ctx.rect(ix + iw, iy + ih * 0.3, 3 * u, ih * 0.4);
    ol(c, Math.max(1.2, 1.4 * u));
    plain(); ctx.fillStyle = c; ctx.fillRect(ix + 2.5 * u, iy + 2.5 * u, (iw - 5 * u) * bat, ih - 5 * u);
    const amps = typeof bs.amps === 'number' ? bs.amps : bs.drainRate ? bs.drainRate * OSD_PACK_MAH * 3.6 : 0;
    const used = typeof bs.mah === 'number' ? bs.mah : mah;
    const ka = Math.round(used) * 10000 + Math.round(amps * 10);
    if (strN[18] !== ka) { strN[18] = ka; strS[18] = Math.round(used) + 'MAH  ' + amps.toFixed(1) + 'A'; }
    ot(strS[18], xr, y + 21 * u, H.col, 'right', sm);
    // crash damage: a small line, only once the frame has taken hits
    // the airframe flown, then crash damage and motors out (only once they happen), then the spare drones
    let ly = y + 40 * u;
    const fn = frameLabel();
    if (fn) { ga(0.75); ot(fn, xr, ly, H.col, 'right', sm); ga(1); ly += 19 * u; }
    const hull = pl.maxHull ? clamp01(pl.hull / pl.maxHull) : 1;
    if (hull < 0.995) { ga(hull < 0.3 && !on ? 0.35 : 1); ot('HULL ' + Math.round(hull * 100) + '%', xr, ly, hull < 0.3 ? OSD_HOT : H.col, 'right', sm); ga(1); ly += 19 * u; }
    if (pl.limp != null && pl.limp < 1) { ot(pl.limp < 0.7 ? '2 MOTORS OUT' : '1 MOTOR OUT', xr, ly, OSD_HOT, 'right', sm); ly += 19 * u; }
    const af = pl.airframes;
    if (af != null && af !== Infinity) {
      ga(af <= 1 && !on ? 0.4 : 1);
      ot(af <= 1 ? 'LAST DRONE' : 'SPARES ' + af, xr, ly, af <= 1 ? OSD_HOT : H.col, 'right', sm);
      ga(1);
    }
  }

  // ---- speed (left) and altitude (right) tapes
  function osdTapes(pl) {
    const spd = pl.speed != null ? pl.speed : (pl.vel ? Math.hypot(pl.vel.x, pl.vel.y, pl.vel.z) : 0);
    let off = Math.min(300 * u, W * 0.3);
    if (game.settings && game.settings.hudLadder) {
      osdTape(cx - off, spd * 3.6, 'KM/H', 1);
      osdTape(cx + off, altitude, 'M', -1);
    } else {
      // plain readouts beside the side bars, like a goggle OSD
      off = 166 * u;
      const big = Math.round(fs * 1.15), sm0 = Math.round(fs * 0.78);
      ot(cs(1, kmh(spd), '', ''), cx - off, cy, H.col, 'right', big);
      ot('KM/H', cx - off, cy + 18 * u, H.col, 'right', sm0);
      ot(cs(2, Math.round(altitude), '', ''), cx + off, cy, H.col, 'left', big);
      ot('M', cx + off, cy + 18 * u, H.col, 'left', sm0);
      off -= 14 * u;
    }
    const sm = Math.round(fs * 0.78), fl = pl.flight;
    if (fl && fl.gLoad != null) {
      const g = fl.gLoad, hot = g > 5;
      ga(hot && !blinkOn(3) ? 0.45 : 1);
      ot(cf(3, Math.round(g * 10), n => (n / 10).toFixed(1) + 'G'), cx - off - 14 * u, cy + 42 * u, hot ? OSD_HOT : H.col, 'right', Math.round(fs * 0.95));
      ga(1);
    }
    drawWind(pl, cx + off + 14 * u, cy + 42 * u, sm);
  }
  function osdTape(x, val, unit, side) {
    const half = 62 * u, pp = 1.3 * u, step = 10, major = 50;
    ctx.beginPath();
    for (let v = Math.ceil((val - half / pp) / step) * step; v <= val + half / pp; v += step) {
      const y = cy - (v - val) * pp, len = (((v % major) + major) % major === 0 ? 9 : 4.5) * u;
      ctx.moveTo(x, y); ctx.lineTo(x + side * len, y);
    }
    ctx.moveTo(x, cy - half); ctx.lineTo(x, cy + half);
    ga(0.7); ol(H.col, Math.max(1, 1.1 * u)); ga(1);
    // pointer at the current value
    const t = 7 * u;
    ctx.beginPath(); ctx.moveTo(x - side * 2 * u, cy); ctx.lineTo(x - side * (2 * u + t), cy - t * 0.7); ctx.lineTo(x - side * (2 * u + t), cy + t * 0.7); ctx.closePath();
    ofl(H.col);
    const nx = x - side * (14 * u), al = side > 0 ? 'right' : 'left';
    ot(String(Math.round(val)), nx, cy, H.col, al, Math.round(fs * 1.6));
    ot(unit, nx, cy + 20 * u, H.col, al, Math.round(fs * 0.7));
  }

  // ---- bottom centre: flight mode, throttle, boost
  function osdFlightRow(pl, pstate) {
    const fl = pl.flight;
    const thr = fl && fl.throttle != null ? Math.round(clamp01(fl.throttle) * 100) : -1;
    const bo = Math.round(clamp01(pl.boost == null ? 1 : pl.boost) * 100);
    const m = (fl && fl.mode) || (game.settings && game.settings.flightMode) || 'angle';
    const armed = !fl || fl.armed !== false || pstate === 'flying' || pstate === 'launching';
    const mode = !armed ? 'DISARMED' : pstate === 'launching' ? 'LAUNCH' : m === 'acro' ? 'ACRO' : 'ANGL';
    const t = fl && fl.thrust != null ? Math.round(clamp01(fl.thrust) * 100) : thr;
    if (clock - modeT < 1.5 && !blinkOn(4)) ga(0.4);
    const fr = Math.round(fs * 0.82);
    const mk = (mode === 'DISARMED' ? 1000 : mode === 'LAUNCH' ? 2000 : mode === 'ACRO' ? 3000 : 4000) + t;
    if (strN[4] !== mk) { strN[4] = mk; strS[4] = mode + '   THR ' + (t < 0 ? '--' : t) + '%'; }
    const half = measure(strS[4], fr) / 2;
    let fy = Hh - 28 * u;
    if (cx - half < sitesRight + 10 * u) fy = Hh - 28 * u - nSites * Math.max(19 * u, 16) - 18 * u; // narrow: above the site bars
    if (cx + half + 100 * u > W - 150 * u) fy = Math.min(fy, Hh - 170 * u); // and clear of the scope
    flightRowY = fy;
    ot(strS[4], cx, fy, H.col, 'center', fr);
    // boost flag only while boosting (blinking) or while it refills
    if (pl.boosting) { if (blinkOn(3)) oinv('BST', cx + 112 * u, flightRowY, fr, H.col, '#000'); }
    else if (bo < 100) ot(cs(19, bo, 'BST ', '%'), cx + 92 * u, flightRowY, H.col, 'left', fr);
    ga(1);
  }

  // ---- bottom-left: site integrity
  function osdSites(sys, x, yb) {
    const def = sys.defense; if (!def || !def.sites || !nSites) { sitesRight = 0; return yb + 8 * u; }
    const sm = Math.round(fs * 0.78), rowH = Math.max(19 * u, 16), cw = Math.max(12, sm) * 0.56, on = blinkOn(2.5);
    sitesRight = x + cw * 10 + 84 * u + 7 * u + cw * 4;
    for (let i = 0; i < nSites; i++) {
      const id = siteList[i], s = def.sites[id]; if (!s) continue;
      const y = yb - (nSites - 1 - i) * rowH, v = clamp01(s.integrity == null ? 1 : s.integrity);
      const fail = siteCritical(id), ff = siteFail(id);
      const danger = (fail && v < ff + 0.1) || (s.underAttack && v < 0.5);
      const c = danger ? OSD_HOT : H.col;
      if (s.underAttack && on) ot('!', x, y, OSD_HOT, 'left', sm);
      ot(siteLong(id), x + cw * 1.5, y, c, 'left', sm);
      const bx = x + cw * 10, bw = 84 * u;
      oseg(bx, y - 3.5 * u, bw, 7 * u, v, 10, c, fail ? ff : null);
      ot(Math.round(v * 100) + '%', bx + bw + 7 * u, y, c, 'left', sm);
    }
    return yb - (nSites - 1) * rowH;
  }

  // ---- bottom-right: minimal scope
  function osdScope(pl, sys) {
    const pp = pl && pl.pos; if (!pp) return;
    // touch controls own the bottom-right corner (thumb buttons): the scope moves up under the battery block
    const R = 54 * u, rx = W - R - 32 * u, ry = touchSized ? 120 * u + R : Hh - R - 34 * u, sm = Math.round(fs * 0.62);
    if (rdDown) { radarDownTag(rx, ry, R); return; }
    const rightX = -fwdZ, rightZ = fwdX;
    plain(); ctx.beginPath(); ctx.arc(rx, ry, R, 0, 6.2832); ctx.fillStyle = 'rgba(0,0,0,.2)'; ctx.fill();
    ol(H.col, Math.max(1, 1.1 * u));
    ctx.beginPath();
    for (let k = 0; k < 12; k++) {
      const a = k * 0.5236, s = Math.sin(a), c = Math.cos(a), r0 = R - (k % 3 === 0 ? 7 : 3.5) * u;
      ctx.moveTo(rx + s * r0, ry - c * r0); ctx.lineTo(rx + s * R, ry - c * R);
    }
    if (M) {
      const hf = hfov / 2, r1 = R * 0.35;
      ctx.moveTo(rx + Math.sin(hf) * r1, ry - Math.cos(hf) * r1); ctx.lineTo(rx + Math.sin(hf) * R * 0.75, ry - Math.cos(hf) * R * 0.75);
      ctx.moveTo(rx - Math.sin(hf) * r1, ry - Math.cos(hf) * r1); ctx.lineTo(rx - Math.sin(hf) * R * 0.75, ry - Math.cos(hf) * R * 0.75);
    }
    ga(0.6); ol(H.col, Math.max(1, u)); ga(1);
    ot('N', rx - fwdX * (R + 9 * u), ry + fwdZ * (R + 9 * u), H.col, 'center', sm);
    ot(RADAR_RANGE + 'M', rx + R + 4 * u, ry + R + 6 * u, OSD_DIM, 'right', sm);
    // pads
    const pads = game.world && game.world.pads;
    if (pads) {
      ctx.beginPath();
      for (let i = 0; i < pads.length; i++) {
        const p = pads[i]; if (!p.pos) continue;
        radarXY(p.pos.x - pp.x, p.pos.z - pp.z, rightX, rightZ, R, 0.92);
        ctx.moveTo(rx + rpx - 3 * u, ry + rpy); ctx.lineTo(rx + rpx + 3 * u, ry + rpy); ctx.moveTo(rx + rpx, ry + rpy - 3 * u); ctx.lineTo(rx + rpx, ry + rpy + 3 * u);
      }
      ol(H.col, Math.max(1, 1.2 * u));
    }
    // sites
    const ls = layoutSites(), ds = sys.defense && sys.defense.sites, on = blinkOn(2.5);
    const ns = nSites || 3;
    for (let i = 0; i < ns; i++) {
      const id = nSites ? siteList[i] : SITE_IDS[i], s = ls[id]; if (!s || s.x == null) continue;
      radarXY(s.x - pp.x, s.z - pp.z, rightX, rightZ, R, 0.86);
      const st = ds && ds[id], v = st ? st.integrity : 1;
      const hot = (siteCritical(id) && v < siteFail(id) + 0.1) || (st && st.underAttack && on);
      ot(siteShort(id)[0], rx + rpx, ry + rpy, hot ? OSD_HOT : H.col, 'center', Math.round(fs * 0.7));
    }
    radarMarkers(pp, rx, ry, R, rightX, rightZ);
    // enemies
    const list = game.enemies && game.enemies.list;
    let beyond = 0;
    if (list) {
      const n = Math.min(list.length, CAP), b = ow();
      for (let i = 0; i < n; i++) {
        const e = list[i]; if (!e || !e.pos || e.alive === false) continue;
        const dx = e.pos.x - pp.x, dz = e.pos.z - pp.z;
        const out = dx * dx + dz * dz > RADAR_RANGE * RADAR_RANGE;
        if (out) { beyond++; if (!e.isBoss) continue; }
        radarXY(dx, dz, rightX, rightZ, R, 0.96);
        const X = rx + rpx, Y = ry + rpy;
        if (e.isBoss && e.type !== 'carrierPod') {
          ctx.beginPath(); ctx.arc(X, Y, 4.5 * u, 0, 6.2832); ol(OSD_HOT, Math.max(1.2, 1.5 * u));
        } else if (NEW_BLIP[e.type]) {
          newBlip(e, X, Y, 3 * u, R, OSD_HOT);
        } else if (e.type === 'kamikaze') {
          const sz = 3.2 * u; ctx.beginPath(); ctx.moveTo(X, Y - sz); ctx.lineTo(X + sz, Y + sz); ctx.lineTo(X - sz, Y + sz); ctx.closePath(); ofl(OSD_HOT);
        } else {
          const sz = (e.type === 'swarmlet' || e.type === 'carrierPod' ? 1.4 : e.type === 'scout' ? 2 : 2.6) * u;
          plain(); ctx.fillStyle = OSD_INK; ctx.fillRect(X - sz - b, Y - sz - b, sz * 2 + 2 * b, sz * 2 + 2 * b);
          ctx.fillStyle = OSD_HOT; ctx.fillRect(X - sz, Y - sz, sz * 2, sz * 2);
        }
      }
    }
    // own drone
    ctx.beginPath(); ctx.moveTo(rx, ry - 5.5 * u); ctx.lineTo(rx + 4 * u, ry + 4.5 * u); ctx.lineTo(rx, ry + 2.2 * u); ctx.lineTo(rx - 4 * u, ry + 4.5 * u); ctx.closePath(); ofl(H.col);
    if (beyond > 0) ot('+' + beyond, rx - R - 2 * u, ry - R + 2 * u, OSD_HOT, 'left', sm);
  }

  // ---- warnings (centre, below the crosshair), messages, banner
  /** ONE warning line at a time, goggle style. Priority: RXLOSS > LAND NOW > BATT LOW > PULL UP >
   *  hunter > jamming > arming refusals > range / link > site alerts. */
  function osdWarnings(pl, sys) {
    nWarns = 0;
    const piloting = pl && (pl.state === 'flying' || pl.state === 'launching');
    const sg = sys.signal, q = pl && pl.signal != null ? pl.signal : 1;
    const bat = pl && pl.battery != null ? pl.battery : 1;
    if (piloting && sg && sg.lostFor > 0) {
      const lim = (TUNING.signal && TUNING.signal.graceTime) || sg.lostLimit || 3;
      addWarn('RXLOSS', 'FAILSAFE IN ' + Math.max(0, lim - sg.lostFor).toFixed(1) + 'S', OSD_HOT, true);
    }
    if (piloting && bat < 0.1) addWarn('LAND NOW', 'LAND ON A PAD TO RECHARGE', OSD_HOT, true);
    else if (piloting && bat < 0.25) addWarn('BATT LOW', 'LAND ON A PAD TO RECHARGE', OSD_HOT, false);
    if (piloting && pullUp) addWarn('PULL UP', '', OSD_HOT, true);
    // airframe traits (src/player/traits.js), as in the legacy HUD: a flying wing too slow, a hexacopter losing motors
    if (piloting && pl.flight && pl.flight.wallow > 0.6) addWarn('STALL', 'GAIN SPEED - NOSE DOWN', OSD_HOT, true);
    if (piloting && pl.limp != null && pl.limp < 1 && clock - limpT < 4) addWarn(pl.limp < 0.7 ? 'TWO MOTORS LOST' : 'MOTOR LOST', 'SLOWER NOW - LAND ON A PAD TO REPAIR', OSD_HOT, true);
    if (pl && pl.alive !== false && anyHunter()) addWarn('HUNTER LOCK', 'BREAK - DRAG IT INTO TERRAIN', OSD_HOT, true);
    if (piloting && jamLevel() > 0.4) addWarn('JAMMED', 'RAM THE JAMMER', OSD_HOT, true);
    if (clock - armFailT < 2) addWarn(armFailReason === 'angle' ? 'ANGLE' : 'THROTTLE', armFailReason === 'angle' ? 'NOT LEVEL - CANNOT ARM' : 'LOWER THROTTLE TO ARM', OSD_HOT, false);
    if (piloting && bndT > 0) addWarn('TURN BACK', cf(599, Math.round(bndD), bndStr), OSD_HOT, true);
    else if (piloting && outOfBounds) addWarn('OUT OF RANGE', 'TURN BACK TO THE VALLEY', OSD_HOT, true);
    if (piloting && !(sg && sg.lostFor > 0) && q < 0.25) addWarn('LINK LOW', '', H.col, true);
    const ds = sys.defense && sys.defense.sites;
    if (ds) for (let i = 0; i < nSites; i++) {
      const id = siteList[i], s = ds[id], a = siteAlert(id, s); if (!a) continue;
      addWarn(siteLong(id) + (a === 2 ? ' CRITICAL' : ' UNDER ATTACK'), '', a === 2 ? OSD_HOT : H.col, a === 2);
    }
    if (!nWarns) return;
    const w = warns[0], px = Math.round(fs * 1.05), sm = Math.round(fs * 0.75);
    const st = pl && pl.state, y = cy + (st === 'ready' || st === 'landed' || st === 'flipped' ? 142 : 112) * u;
    ga(w.blink && !blinkOn(2.5) ? 0.3 : 1);
    ot(w.text, cx, y, w.color, 'center', px);
    if (w.sub) ot(w.sub, cx, y + 18 * u, w.color, 'center', sm);
    ga(1);
  }

  function osdMessages(yBase) {
    let y = yBase, shown = 0;
    const sm = Math.round(fs * 0.76);
    for (let k = 0; k < TOASTS && shown < 3; k++) {
      const t = toasts[(toastHead - 1 - k + TOASTS * 2) % TOASTS];
      if (t.age >= 3.2) continue;
      ga(1 - smooth(2.7, 3.2, t.age));
      ot(t.text, cx, y, t.kind === 'bad' ? OSD_HOT : H.col, 'center', sm);
      y -= 18 * u; shown++;
    }
    ga(1);
  }

  function osdBanner(sys) {
    // top third, under the heading strip / home / timer / boss rows, so it never covers the trackers
    const y = 28 * u + (game.mission && game.mission.timer ? 124 : 98) * u + (bossShown() ? 30 * u : 0);
    if (banner.dur > 0) {
      const t = banner.t;
      if (t < 0.45 && Math.floor(t * 12) % 2 === 1) return; // blink in
      ga(0.72 * (1 - smooth(banner.dur - 0.35, banner.dur, t)));
      ot(banner.text, cx, y, banner.boss ? OSD_HOT : H.col, 'center', Math.round(fs * 1.5));
      if (banner.sub && banner.sub !== banner.text) ot(banner.sub, cx, y + 22 * u, H.col, 'center', Math.round(fs * 0.8));
      ga(1);
      return;
    }
    const wv = sys.waves;
    if (wv && wv.state === 'countdown' && wv.countdown > 0 && wv.index != null) {
      ot((nextBoss ? 'BOSS WAVE IN ' : 'WAVE ' + pad2(wv.index + 1) + ' IN ') + Math.ceil(wv.countdown) + 'S', cx, y, nextBoss ? OSD_HOT : H.col, 'center', Math.round(fs * 1.3));
    }
  }

  // ---- state screens
  function osdSelect(pl, sys) {
    const sig = lastCause === 'signal';
    const y0 = Hh * 0.2;
    ot(lastCause ? (sig ? 'RXLOSS' : 'DRONE LOST') : 'SELECT LAUNCH PAD', cx, y0, lastCause ? OSD_HOT : H.col, 'center', Math.round(fs * 2.1));
    if (lastCause) ot((CAUSES[lastCause] || lastCause).toUpperCase(), cx, y0 + 30 * u, H.col, 'center', Math.round(fs * 0.85));
    const pads = (game.world && game.world.pads) || [];
    const ds = sys.defense && sys.defense.sites, on = blinkOn(2.5);
    const md = Math.round(fs * 0.95), sm = Math.round(fs * 0.7), x0 = cx - 300 * u, rowH = 32 * u;
    let y = Hh * 0.36;
    if (lastCause) ot('SELECT LAUNCH PAD', x0, y - 6 * u, H.col, 'left', md);
    y += 18 * u;
    ot(deviceIsPad() ? 'D-PAD' : deviceIsTouch() ? 'TAP' : 'KEY', x0, y, OSD_DIM, 'left', sm); ot('PAD', x0 + 50 * u, y, OSD_DIM, 'left', sm);
    ot('COVERS', x0 + 196 * u, y, OSD_DIM, 'left', sm); ot('NEAREST SITE', x0 + 340 * u, y, OSD_DIM, 'left', sm);
    ctx.beginPath(); ctx.moveTo(x0, y + 10 * u); ctx.lineTo(x0 + 600 * u, y + 10 * u); ga(0.6); ol(H.col, Math.max(1, u)); ga(1);
    y += 10 * u;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i], ry = y + rowH * (i + 0.65);
      const id = p.pos ? nearestSite(p.pos) : 'village', st = ds && ds[id], v = st ? clamp01(st.integrity) : 1;
      const atk = st && st.underAttack, fail = id !== 'relay';
      const c = fail && v < FAIL_FRACTION + 0.1 ? OSD_HOT : H.col;
      ot(deviceIsPad() ? PAD_DIR[i] || '' : '[' + (i + 1) + ']', x0, ry, H.col, 'left', md);
      ot(String(p.name || 'PAD ' + (i + 1)).toUpperCase(), x0 + 50 * u, ry, H.col, 'left', md);
      ot(String(p.label || SITE_SHORT[id]).toUpperCase(), x0 + 196 * u, ry, H.col, 'left', md);
      ot(OSD_SITE[id] + ' ' + Math.round(v * 100) + '%', x0 + 340 * u, ry, c, 'left', md);
      oseg(x0 + 440 * u, ry - 4 * u, 90 * u, 8 * u, v, 10, c, fail ? FAIL_FRACTION : null);
      if (atk && on) ot('ATTACK', x0 + 600 * u, ry, OSD_HOT, 'right', sm);
    }
    y += rowH * pads.length + 26 * u;
    const st = pl.selectTimer;
    if (st != null) {
      ot('AUTO DEPLOY ' + Math.max(0, st).toFixed(1) + 'S', cx, y, H.col, 'center', md);
      const maxT = pl.selectTimeout || pl.selectMax || 8, tw = 260 * u;
      oseg(cx - tw / 2, y + 14 * u, tw, 6 * u, st / maxT, 26, H.col);
      y += 46 * u;
    }
    ot(deployHint(pads.length), cx, y, OSD_DIM, 'center', sm);
  }
  function osdLaunching() {
    if (blinkOn(2)) ot('ARMED', cx, cy - 64 * u, H.col, 'center', Math.round(fs * 1.9));
    ot('LAUNCH', cx, cy - 38 * u, H.col, 'center', Math.round(fs * 0.85));
  }
  function osdDead() {
    const sig = lastCause === 'signal';
    if (blinkOn(1.5)) ot(sig ? 'RXLOSS' : 'DRONE DOWN', cx, cy - 12 * u, OSD_HOT, 'center', Math.round(fs * 2.1));
    if (lastCause) ot((CAUSES[lastCause] || lastCause).toUpperCase(), cx, cy + 20 * u, H.col, 'center', Math.round(fs * 0.85));
  }

  const api = {
    update, draw, resize, toast, canvas, visible: true, wasHidden: false,
    /** Wipe the canvas (used when the HUD is hidden for clean screenshots). */
    clear() { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); },
    destroy() { for (const o of offs) o && o(); window.removeEventListener('resize', resize); window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onKey); canvas.remove(); },
  };
  return api;
}
