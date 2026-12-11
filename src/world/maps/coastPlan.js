// Ground plan builder for the coast map (builder 'coast'). Called by world/plan.js createPlan() with a kit of
// the plan helpers and the active terrain, it returns a plan object with the same fields as the valley's
// (see the bottom of world/plan.js), so groundMap, scenery, obstacles, actors and life work unchanged.
// Pure data (no three.js). Positions in metres, +X east, +Z south, rotY = three.js rotation.y.
import { mulberry32, hash2, fbm, smoothstep, clamp } from '../../core/math.js';

export function buildCoastPlan(targets, pads, kit, map) {
  const { heightAt, WATER_LEVEL: WL, catmull, lineAt, segDist, gradePath, bridgeGeom, FIELD, riverEdge, gorgeDistFast, RIVER, GORGE, GORGE_HALF, gorgeFloorAt, riverHalfAt, POST, LAYOUT } = kit;
  const F = map.features, rng = mulberry32(map.seeds.plan);
  const V = LAYOUT.sites.village, P = LAYOUT.sites.plant, R = LAYOUT.sites.relay;
  const homePads = pads.filter(p => !p.forward);
  const BR = bridgeGeom();
  const plantW = (lx, lz) => [P.x + lx, P.z + lz], plantL = (x, z) => [x - P.x, z - P.z];
  const APRON = { x0: 262 - P.x, x1: 480 - P.x, z0: 30 - P.z, z1: 318 - P.z };
  const apronDist = (x, z) => { const [lx, lz] = plantL(x, z), dx = Math.max(APRON.x0 - lx, lx - APRON.x1), dz = Math.max(APRON.z0 - lz, lz - APRON.z1); return dx > 0 && dz > 0 ? Math.hypot(dx, dz) : Math.max(dx, dz); };
  const villageDist = (x, z) => Math.hypot((x - V.x) / 1.15, (z - V.z) / 0.85);
  const quayApron = F.APRONS[0];
  const quayDist = (x, z) => { const [x0, z0, x1, z1] = quayApron, dx = Math.max(x0 - x, x - x1), dz = Math.max(z0 - z, z - z1); return dx > 0 && dz > 0 ? Math.hypot(dx, dz) : Math.max(dx, dz); };

  // ---------- water ----------
  const aboveWater = (x, z) => heightAt(x, z) - WL;
  const seaEdge = (x, z) => F.inlandAt(x, z);
  const waterEdge = (x, z) => Math.min(riverEdge(x, z), seaEdge(x, z));
  const inTrench = (x, z) => heightAt(x, z) < 1.5 && waterEdge(x, z) < 40;
  const bridgeDist = (x, z) => segDist(x, z, BR.W[0], BR.W[1], BR.E[0], BR.E[1]) - BR.width / 2;
  const solids = targets.filter(t => t.kind !== 'bridge').map(t => ({ x: t.pos.x, z: t.pos.z, r: t.radius, t }));
  const solidClear = (x, z) => { let b = 1e9; for (const s of solids) b = Math.min(b, Math.hypot(s.x - x, s.z - z) - s.r); return b; };
  const railDist = (x, z) => {
    let b = 1e9;
    for (const p of pads) {
      const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw), dx = x - p.x, dz = z - p.z, a = dx * fx + dz * fz;
      if (a < -4 || a > 120) continue;
      b = Math.min(b, Math.abs(dx * fz - dz * fx) - (8 + Math.max(0, a) * 0.22));
    }
    return b;
  };
  const siteZones = [{ x: POST.x, z: POST.z, r: POST.r + 6 }, { x: R.x, z: R.z + 40, r: 70 }];
  const siteDist = (x, z) => { let b = Math.min(apronDist(x, z), quayDist(x, z)); for (const s of siteZones) b = Math.min(b, Math.hypot(x - s.x, z - s.z) - s.r); return b; };
  const stripDist = () => 1e9;
  const slopeAt = (x, z) => { const h = heightAt(x, z); return Math.hypot(heightAt(x + 4, z) - h, heightAt(x, z + 4) - h) / 4; };

  // ---------- roads ----------
  const roads = [];
  const addRoad = (kind, width, ctrl, spacing = 6, name) => { const pts = catmull(ctrl, spacing); roads.push({ kind, width, pts, name }); return pts; };
  const gateN = [300, 22];
  // the coast road: clifftop from the west, down through the town, along the quay, past the terminal, over the creek
  const mainPts = addRoad('main', 7, [[-1360, -30], [-1120, 0], [-900, 50], [-720, 170], [-610, 240], [-470, 190], [-330, 110], [-235, 66], [-120, 60], [-20, 66], [120, 80], [240, 74], [300, 24], [420, 16], [520, 60], [600, 190], [BR.W[0] - 26, BR.W[1]], BR.W, BR.E, [BR.E[0] + 26, BR.E[1]], [900, 230], [1080, 196], [1360, 150]], 6, 'main');
  // town streets stepping up the slope (shared with the house placement in coast.js)
  for (const [i, s] of F.STREETS.entries()) addRoad(i === F.STREETS.length - 1 ? 'lane' : 'lane', i === F.STREETS.length - 1 ? 5 : 4.6, s, 5, i === F.STREETS.length - 1 ? 'upper' : undefined);
  // lane out to Corran Head
  addRoad('lane', 4.4, [[-610, 240], [-606, 330], [-612, 380], [-600, 470], [R.x + 14, R.z + 70]], 5, 'headland');
  // lane from the top of the town to the mouth of the Wyke, then a track up its floor
  const wykeLane = addRoad('lane', 4.2, [F.STREETS.at(-1).at(-1), [-200, -150], [-290, -140], [GORGE[0][0], GORGE[0][1]]], 6, 'wyke');
  let gorgeTrack = null;
  { const ctrl = [[GORGE[0][0], GORGE[0][1]]]; for (let s = 40; s <= 900; s += 45) { const [x, z, dx, dz] = lineAt(GORGE, s), o = 5 * Math.sin(s * 0.013 + 1) - 3; ctrl.push([x - dz * o, z + dx * o]); } gorgeTrack = addRoad('track', 3.4, ctrl, 6, 'gorge'); }
  let postTrack = null;
  {
    const j = wykeLane[Math.floor(wykeLane.length * 0.6)], top = [POST.x + 10, POST.z + POST.r - 4];
    const ctrl = gradePath(j, top, [Math.min(j[0], top[0]) - 160, top[1] - 60, Math.max(j[0], top[0]) + 160, j[1] + 40], 10, 0.17, (x, z) => heightAt(x, z) < 1 || gorgeDistFast(x, z) < GORGE_HALF + 4);
    if (ctrl) { ctrl.push([POST.x + 2, POST.z + 9]); postTrack = addRoad('track', 3.6, ctrl, 5, 'post'); }
  }
  // terminal service roads: along the crane rails and round the tank farm
  roads.push({ kind: 'service', width: 7, pts: catmull([[290, 40], [292, 160], [292, 300]], 6), name: 'quayside' });
  roads.push({ kind: 'service', width: 6, pts: catmull([[300, 30], [470, 34], [474, 130], [470, 250], [400, 300]], 6), name: 'perimeter' });
  // the creek-end camp lane
  addRoad('track', 3.4, [[BR.E[0] + 30, BR.E[1] - 4], [800, 190], [812, 160]], 5, 'creekend');
  for (const p of homePads) { /* pads A and B sit on the aprons; C is on the headland lane */ }
  for (const r of roads) r.onBridge = r.pts.map(p => bridgeDist(p[0], p[1]) < 1 && BR.local(p[0], p[1])[0] > -BR.length / 2 - 0.5 && BR.local(p[0], p[1])[0] < BR.length / 2 + 0.5 && heightAt(p[0], p[1]) < BR.deckY - 0.5);
  const RC = 28, roadGrid = new Map();
  for (const r of roads) for (const p of r.pts) { const key = Math.floor(p[0] / RC) + ',' + Math.floor(p[1] / RC); let c = roadGrid.get(key); if (!c) roadGrid.set(key, c = []); c.push(p[0], p[1], r.width / 2); }
  const roadDist = (x, z) => {
    const cx = Math.floor(x / RC), cz = Math.floor(z / RC); let best = 1e9;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const c = roadGrid.get((cx + i) + ',' + (cz + j)); if (!c) continue; for (let k = 0; k < c.length; k += 3) { const d = Math.hypot(c[k] - x, c[k + 1] - z) - c[k + 2]; if (d < best) best = d; } }
    return best;
  };
  const roadY = (x, z) => { const g = heightAt(x, z); if (bridgeDist(x, z) < 2) { const l = BR.local(x, z)[0]; if (Math.abs(l) <= BR.length / 2 + 2) return Math.max(g, BR.deckY); } return g; };

  // ---------- town yards ----------
  const vSolids = solids.filter(s => s.t.site === 'village');
  const yards = [];
  for (const s of vSolids) {
    const t = s.t; if (t.kind !== 'house') continue;
    let clear = 1e9; for (const o of vSolids) if (o !== s) clear = Math.min(clear, Math.hypot(o.x - s.x, o.z - s.z) - o.r - 0.8);
    const { w, d, rotY } = t.dims; let hw = w / 2 + 3 + rng() * 3, hd = d / 2 + 3 + rng() * 4;
    const k = Math.min(1, clear / Math.hypot(hw, hd)); hw *= k; hd *= k;
    if (hw < w / 2 + 1.4 || hd < d / 2 + 1.4 || roadDist(s.x, s.z) < Math.min(hw, hd) - 1) continue;
    yards.push({ x: s.x, z: s.z, y: t.pos.y, hw, hd, rot: rotY, kind: Math.floor(rng() * 4), house: t });
  }

  // ---------- structures ----------
  const decor = [], vehicles = [], lamps = [], beacons = [], windsocks = [], flags = [], chimneys = [];
  const put = (kind, x, z, rotY, o = {}) => { const d = { kind, x, z, y: heightAt(x, z), rotY, ...o }; decor.push(d); return d; };
  const car = (x, z, rotY, type = 'car') => vehicles.push({ type, x, z, y: heightAt(x, z), rotY, tint: Math.floor(rng() * 6) });
  // quay walls round the basin (a vertical concrete face over the rubble slope)
  const B = F.BASIN, QT = 4.4, QB = -4;
  const quaySegs = [[[B.x0 + B.r, B.z0], [B.x1 - B.r, B.z0]], [[B.x1, B.z0 + B.r], [B.x1, 318]], [[B.x0, B.z0 + B.r], [B.x0, 300]]];
  for (const [a, b] of quaySegs) {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.ceil(L / 12);
    for (let k = 0; k < n; k++) { const t0 = k / n, t1 = (k + 1) / n; put('quayWall', 0, 0, 0, { a: [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0], b: [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1], top: QT, bottom: QB }); }
  }
  for (const d of decor) if (d.kind === 'quayWall') { d.x = (d.a[0] + d.b[0]) / 2; d.z = (d.a[1] + d.b[1]) / 2; d.y = QT; }
  // rounded basin corners: short wall pieces round the arcs
  for (const [cx, cz, a0] of [[B.x0 + B.r, B.z0 + B.r, Math.PI], [B.x1 - B.r, B.z0 + B.r, -Math.PI / 2]]) for (let k = 0; k < 4; k++) {
    const t0 = a0 + k / 4 * Math.PI / 2, t1 = a0 + (k + 1) / 4 * Math.PI / 2;
    put('quayWall', cx + Math.cos((t0 + t1) / 2) * B.r, cz + Math.sin((t0 + t1) / 2) * B.r, 0, { a: [cx + Math.cos(t0) * B.r, cz + Math.sin(t0) * B.r], b: [cx + Math.cos(t1) * B.r, cz + Math.sin(t1) * B.r], top: QT, bottom: QB }).y = QT;
  }
  // gantry cranes on the freight quay, booms out over the basin (local +X = west, over the water)
  const cranes = [];
  for (const z of [168, 214, 262]) { const c = put('crane', 276, z, Math.PI, { span: 16, h: 30, boom: 44, back: 16, rail: 14 }); c.y = QT; cranes.push(c); }
  // the freighter alongside the east quay and container stacks on the terminal apron
  const ship = put('freighter', 251, 232, Math.PI / 2, { len: 128, beam: 21, draft: 6, free: 8.5, y: WL }); ship.y = WL;
  for (let row = 0; row < 7; row++) for (let col = 0; col < 3; col++) {
    const x = 318 + col * 15, z = 176 + row * 18;
    if (railDist(x, z) < 6) continue;
    const n = 1 + Math.floor(hash2(row * 7 + 1, col * 3 + 5) * 3.2);
    for (let s = 0; s < n; s++) { const d = put('container', x, z, Math.PI / 2 + (s ? (hash2(row, s) - 0.5) * 0.04 : 0), { tint: (row * 3 + col * 5 + s * 2) % 5, lift: s * 2.62, tier: s }); d.y = QT; }
    if (hash2(row, col) < 0.5) { const d = put('container', x, z + 6.5, Math.PI / 2, { tint: (row + col * 2) % 5, lift: 0 }); d.y = QT; }
  }
  // fishing boats along the north quay and a pontoon on the west side
  const jetty = { x: B.x0 + 4, z: 190, rotY: 0, len: 46, w: 2.6 };
  put('jetty', jetty.x, jetty.z, jetty.rotY, { len: jetty.len, w: jetty.w, deckY: WL + 1.1 });
  const boathouse = { x: B.x0 - 18, z: 150, rotY: 0 };
  put('workshop', boathouse.x, boathouse.z, Math.PI / 2, { w: 14, d: 10, h: 6 });
  for (let k = 0; k < 7; k++) { const x = -30 + k * 30 + (hash2(k, 4) - 0.5) * 6, z = B.z0 + 8 + hash2(k, 9) * 2; put('trawler', x, z, (k % 2 ? 0 : Math.PI) + (hash2(k, 2) - 0.5) * 0.08, { len: 15 + hash2(k, 1) * 6, tint: k % 4, y: WL }).y = WL; }
  for (const [l, t, ry, L] of [[10, 5, 0.04, 12], [24, -5, -0.06, 14], [36, 5.2, 0.02, 10]]) put('trawler', jetty.x + l * Math.cos(jetty.rotY) + 3, jetty.z + t, Math.PI / 2 + ry, { len: L, tint: (l | 0) % 4, y: WL }).y = WL;
  for (const [x, z, ry] of [[120, 290, 0.5], [-10, 260, -0.3], [40, 230, 1.2]]) put('boat', x, z, ry, { len: 5, float: true }).y = WL;
  // fish market and net sheds on the north quay
  put('workshop', 60, 88, 0, { w: 26, d: 11, h: 6.5 }); put('shed', 130, 86, 0, { w: 14, d: 7, h: 4 }); put('shed', 180, 86, 0, { w: 12, d: 7, h: 4 });
  put('crates', 95, 100, 0.2, { n: 6 }); put('crates', 160, 102, -0.3, { n: 4 }); put('crates', 20, 102, 0.5, { n: 5 });
  // the breakwater: a crown wall on the sea side, harbour lights at the head and on the west pierhead
  {
    const M = F.MOLE;
    for (let i = 0; i < M.length - 1; i++) {
      const [ax, az] = M[i], [bx, bz] = M[i + 1], L = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / L, uz = (bz - az) / L, nx = uz, nz = -ux;   // n: to the sea side (south / east)
      for (let s = 6; s < L - 2; s += 10) { const x = ax + ux * s + nx * (F.MOLE_HALF - 3), z = az + uz * s + nz * (F.MOLE_HALF - 3); const d = put('wall', x, z, Math.atan2(-uz, ux), { len: 10.4, h: 2.2, crown: true }); d.y = F.MOLE_Y; }
    }
    const hx = M[3][0] - 12, hz = M[3][1] + 4;
    put('beaconMast', hx, hz, 0, { h: 12, lattice: true }).y = F.MOLE_Y; beacons.push({ x: hx, z: hz, y: F.MOLE_Y + 12.4, kind: 'harbour' });
    const wx = B.x0 + 6, wz = 312; put('beaconMast', wx, wz, 0, { h: 9 }); beacons.push({ x: wx, z: wz, y: heightAt(wx, wz) + 9.4, kind: 'harbour', amber: true });
  }
  // the rock arch from Corran Head to the stack
  put('seaArch', (F.ARCH.a[0] + F.ARCH.b[0]) / 2, (F.ARCH.a[1] + F.ARCH.b[1]) / 2, 0, { a: F.ARCH.a, b: F.ARCH.b, w: F.ARCH.w, under: F.ARCH.under, top: F.ARCH.top }).y = 0;
  // terminal: floodlight masts (the searchlights), a gatehouse, workshops, trucks
  const searchlights = [[270, 40], [470, 40], [470, 300], [300, 316]].map(([x, z]) => ({ x, z, y: heightAt(x, z), h: 18 }));
  for (const s of searchlights) put('lightTower', s.x, s.z, 0, { h: s.h });
  put('gatehouse', 304, 18, 0, { w: 6, d: 5, h: 3.2 });
  put('workshop', 440, 220, Math.PI / 2, { w: 14, d: 10, h: 5.5 });
  for (const [x, z, ry, type] of [[300, 120, Math.PI / 2, 'truck'], [360, 150, 0, 'truck'], [410, 180, 0.2, 'truck'], [420, 280, -0.4, 'car'], [330, 60, 0, 'car'], [345, 60, 0, 'car']]) car(x, z, ry, type);
  for (const [x, z] of [[290, 60], [290, 130], [290, 200], [290, 270], [-50, 74], [30, 74], [110, 74], [190, 74]]) lamps.push({ x, z, y: heightAt(x, z), h: 9, flood: x > 280 });
  windsocks.push({ x: 455, z: 300, y: heightAt(455, 300), h: 7 });
  flags.push({ x: 290, z: 14, y: heightAt(290, 14), h: 9, tint: 0 }, { x: 296, z: 14, y: heightAt(296, 14), h: 9, tint: 1 });
  const carPark = { corners: [[316, 46], [356, 46], [356, 70], [316, 70]] };
  // the town: infill cottages along the streets, walls, parked cars, lamps; chimneys
  const decorNear = (x, z, r) => decor.some(d => Math.hypot(d.x - x, d.z - z) < r + Math.max(d.w || 3, d.d || 3) * 0.6) || vehicles.some(v => Math.hypot(v.x - x, v.z - z) < r + 2);
  for (const pts of roads.filter(r => r.kind === 'lane' || r.kind === 'main').map(r => r.pts)) {
    let run = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], seg = Math.hypot(b[0] - a[0], b[1] - a[1]); run += seg; if (run < 12) continue; run = 0;
      if (villageDist(b[0], b[1]) > V.radius + 25 || quayDist(b[0], b[1]) < 4) continue;
      const dx = (b[0] - a[0]) / seg, dz = (b[1] - a[1]) / seg, ry = Math.atan2(-dz, dx);
      for (const side of [-1, 1]) {
        const nx = -dz * side, nz = dx * side, w = 7 + rng() * 2.5, d = 6.5 + rng() * 1.5, o = 3.2 + d / 2 + 1.2, x = b[0] + nx * o, z = b[1] + nz * o, rr = Math.hypot(w, d) / 2;
        const ok = solidClear(x, z) > rr + 1.2 && roadDist(x, z) > d / 2 + 0.8 && !decorNear(x, z, rr) && aboveWater(x, z) > 3 && quayDist(x, z) > 2 && railDist(x, z) > rr && Math.abs(heightAt(x + dx * 4, z + dz * 4) - heightAt(x - dx * 4, z - dz * 4)) < 2.2;
        if (ok) { const c = put('cottage', x, z, ry + (side > 0 ? Math.PI : 0), { w, d, h: 5.6 + rng() * 2.6, roofH: 3 + rng() * 1.2, wall: Math.floor(rng() * 4), roof: Math.floor(rng() * 4), infill: true }); solids.push({ x, z, r: rr, t: { site: 'village', kind: 'infill' } }); if (rng() < 0.6) chimneys.push([c.x, c.y + c.h + c.roofH + 0.4, c.z]); }
        else if (rng() < 0.25) { const cx = b[0] + nx * 4.2, cz = b[1] + nz * 4.2; if (solidClear(cx, cz) > 2.5 && !decorNear(cx, cz, 2) && roadDist(cx, cz) > 0.4 && railDist(cx, cz) > 3) car(cx, cz, ry + (side > 0 ? Math.PI : 0)); }
      }
      if (rng() < 0.5) { const s = rng() < 0.5 ? -1 : 1, x = b[0] - dz * s * 4, z = b[1] + dx * s * 4; if (solidClear(x, z) > 1.5 && !decorNear(x, z, 1)) lamps.push({ x, z, y: heightAt(x, z), h: 6 }); }
    }
  }
  for (const y of yards) { const hs = y.house.dims; if (rng() < 0.6) chimneys.push([y.x, y.y + hs.h + hs.roofH * 0.9, y.z]); }
  // Corran Head: a fenced compound with generators by the mast
  for (const [dx, dz, ry] of [[-6, -28, 0.4], [-30, -34, 1.6]]) { const x = R.x + dx, z = R.z + dz; if (railDist(x, z) > 3) put('generator', x, z, ry, {}); }
  // wind turbines on the moor ridge to the north-east (strong landmarks), pylons from the substation
  const turbines = [];
  for (const [x, z] of [[160, -760], [330, -820], [500, -860], [-60, -820]]) turbines.push({ x, z, y: heightAt(x, z), phase: rng() * 6.28, yaw: 2.6 + (rng() - 0.5) * 0.3 });
  const power = [];
  {
    const runs = [[[470, 165], [520, -150], [560, -560], [640, -1000]]];
    for (const pts of runs) for (let leg = 0; leg < pts.length - 1; leg++) {
      const [[x0, z0], [x1, z1]] = [pts[leg], pts[leg + 1]], len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(2, Math.round(len / 95)), ry = Math.atan2(x1 - x0, z1 - z0), towers = [];
      if (leg > 0) towers.push(power[power.length - 1].towers.at(-1));
      for (let k = leg > 0 ? 1 : 0; k <= n; k++) {
        let t = k / n; const ok = t => { const x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t; return riverEdge(x, z) > 30 && heightAt(x, z) > 2 && roadDist(x, z) > 6 && railDist(x, z) > 12 && solidClear(x, z) > 6; };
        if (!ok(t)) for (let d = 1; d < 60; d++) { const dt = d * 2 / len; if (t + dt <= 1 && ok(t + dt)) { t += dt; break; } if (t - dt >= 0 && ok(t - dt)) { t -= dt; break; } }
        const x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t; towers.push([x, heightAt(x, z), z]);
      }
      power.push({ towers, ry, shared: leg > 0 });
    }
  }
  // Wyke: warning beacons at the mouth and marker posts along the floor
  for (const s of [-1, 1]) { const [x, z, dx, dz] = lineAt(GORGE, 20), o = s * (GORGE_HALF + 4), bx = x - dz * o, bz = z + dx * o; put('beaconMast', bx, bz, 0, { h: 14 }); beacons.push({ x: bx, z: bz, y: heightAt(bx, bz) + 14.4, kind: 'gorge' }); }
  for (let s = 140; s < 880; s += 120) { const [x, z, dx, dz] = lineAt(GORGE, s), o = GORGE_HALF - 5, bx = x + dz * o, bz = z - dx * o; beacons.push({ x: bx, z: bz, y: heightAt(bx, bz) + 3, kind: 'marker', amber: true }); put('post', bx, bz, 0, { h: 3 }); }
  // Wyke Post: tents, a radio mast, sandbags
  const sites = {};
  {
    const y = POST.y, c = Math.cos(0.4), s = Math.sin(0.4), L = (lx, lz) => [POST.x + lx * c + lz * s, POST.z - lx * s + lz * c];
    const add = (kind, lx, lz, rot, o) => { const [x, z] = L(lx, lz); const d = put(kind, x, z, 0.4 + rot, o); d.y = Math.max(y, heightAt(x, z)); return d; };
    add('tent', -15, -10, 0.2, { w: 5, d: 7, h: 2.6 }); add('tent', -19, 5, -0.1, { w: 5, d: 7, h: 2.6 });
    const m = add('radioMast', 13, 11, 0, { h: 22 }); add('generator', 19, 1, 0.3, {}); add('sandbags', 0, -21, 0, { r: 7, arc: 2.2 }); add('crates', -6, -18, 0.4, { n: 4 });
    beacons.push({ x: m.x, z: m.z, y: y + 22.4, kind: 'mast' });
    sites.post = { id: 'pad-e', x: POST.x, z: POST.z, y, mast: m };
  }
  // creek end: a small camp by the bridge
  { const pf = pads.find(p => p.id === 'pad-f') || { x: 812, z: 150 }; put('tent', pf.x + 18, pf.z - 10, 0.3, { w: 5, d: 7, h: 2.6 }); put('container', pf.x + 16, pf.z + 14, 0.2, { tint: 4, lift: 0 }); put('crates', pf.x - 14, pf.z - 16, 0.3, { n: 4 }); }
  // bridge approach lamps
  for (const s of [-1, 1]) for (const o of [10, 30]) { const e = s < 0 ? BR.W : BR.E, x = e[0] + BR.ax * o * s + BR.nx * 7.6, z = e[1] + BR.az * o * s + BR.nz * 7.6; lamps.push({ x, z, y: heightAt(x, z), h: 7, face: Math.atan2(-BR.nz, -BR.nx) }); }
  // launch pad dressing (rail lights, signs, fences, crates), kept out of the climb-out corridors
  const padFences = [];
  for (const p of pads) {
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw), sx = fz, sz = -fx, Pp = (a, l) => [p.x + fx * a + sx * l, p.z + fz * a + sz * l];
    const clearOf = (x, z, r) => roadDist(x, z) > r && solidClear(x, z) > r && aboveWater(x, z) > 0.8 && Math.abs(heightAt(x, z) - p.pos.y) < 3;
    for (let a = 14; a <= 62; a += 8) for (const sd of [-1, 1]) { const [x, z] = Pp(a, sd * (8 + a * 0.22 + 1.6)); if (!clearOf(x, z, 1)) continue; put('post', x, z, 0, { h: 0.9, pad: p.id }); beacons.push({ x, z, y: heightAt(x, z) + 1.05, kind: 'marker', amber: (a / 8) % 2 < 1 }); }
    { const [x, z] = Pp(9, -(8 + 9 * 0.22 + 3.5)); if (clearOf(x, z, 2)) put('sign', x, z, p.yaw + Math.PI / 2, { pad: p.id }); }
    for (const l of [-12, -4, 4, 12]) { const [x, z] = Pp(-17, l); if (clearOf(x, z, 1)) padFences.push([x, heightAt(x, z), z, p.yaw + Math.PI / 2, 8]); }
    { const [x, z] = Pp(-3, 14); if (clearOf(x, z, 2.5)) put('crates', x, z, p.yaw + 0.3, { n: 4 }); }
  }
  // nothing in front of a launch rail
  const fixedKinds = new Set(['quayWall', 'crane', 'freighter', 'trawler', 'jetty', 'seaArch', 'wall', 'beaconMast', 'sign', 'post', 'lightTower', 'boat', 'container']);
  for (const d of [...decor, ...vehicles]) {
    if (fixedKinds.has(d.kind)) continue;
    for (let it = 0; it < 30; it++) {
      const r = (d.r || Math.hypot(d.w || 4, d.d || d.len || 4) / 2) + 1; if (railDist(d.x, d.z) > r) break;
      let best = null;
      for (const p of pads) { const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw), dx = d.x - p.x, dz = d.z - p.z, a = dx * fx + dz * fz; if (a < -4 || a > 120) continue; const side = dx * fz - dz * fx >= 0 ? 1 : -1; best = [fz * side, -fx * side]; }
      if (!best) break; d.x += best[0] * 2; d.z += best[1] * 2; d.y = heightAt(d.x, d.z);
    }
  }
  const decorClear = (x, z) => { let b = 1e9; for (const d of decor) b = Math.min(b, Math.hypot(d.x - x, d.z - z) - (d.r || Math.hypot(d.w || 4, d.d || d.len || 4) / 2)); return b; };

  // ---------- queries ----------
  /** moor pasture: gentle, dry, inland ground away from the town, the terminal and the cliffs */
  const fieldness = (x, z) => {
    const h = heightAt(x, z); if (h < 14 || h > 110) return 0;
    let f = smoothstep(14, 24, h) * (1 - smoothstep(80, 110, h));
    f *= 1 - smoothstep(0.12, 0.25, slopeAt(x, z));
    f *= smoothstep(V.radius + 40, V.radius + 120, villageDist(x, z));
    f *= smoothstep(40, 120, apronDist(x, z));
    f *= smoothstep(120, 220, seaEdge(x, z));
    if (f > 0) f *= smoothstep(30, 60, riverEdge(x, z));
    if (f > 0) f *= smoothstep(GORGE_HALF + 60, GORGE_HALF + 140, gorgeDistFast(x, z));
    if (f > 0) f *= smoothstep(0.35, 0.55, fbm(x * 0.0028 + 9, z * 0.0028 + 4, 3));
    return f * 0.9;
  };
  const forest = (x, z) => 0.1 * smoothstep(0.5, 0.65, fbm(x * 0.004 + 31.7, z * 0.004 + 17.3, 4));
  const blocked = (x, z, pad = 2) => {
    if (aboveWater(x, z) < 1.0 + pad * 0.3) return true;
    if (solidClear(x, z) < pad + 1.5) return true;
    if (roadDist(x, z) < pad) return true;
    for (const p of pads) if (Math.hypot(p.x - x, p.z - z) < 13 + pad) return true;
    if (siteDist(x, z) < pad) return true;
    if (bridgeDist(x, z) < pad + 16) return true;
    if (railDist(x, z) < pad) return true;
    if (F.moleDist(x, z) < F.MOLE_HALF + 6) return true;
    return false;
  };
  const steadDist = () => 1e9;

  // ---------- vegetation ----------
  const veg = { conifers: [], broadleaf: [], willows: [], bushes: [], hedges: [], fences: [], rocks: [], outcrops: [], reeds: [], bales: [], driftwood: [], walls: [] };
  veg.fences.push(...padFences);
  const vr = mulberry32(map.seeds.plan + 7);
  // shelter: 0 on the exposed cliff tops and moor, up to 1 in hollows and behind the town
  const shelter = (x, z) => smoothstep(0.42, 0.62, fbm(x * 0.006 + 3.3, z * 0.006 + 7.1, 3)) * (1 - smoothstep(60, 120, heightAt(x, z)));
  // wind-bent trees: small broadleaf in sheltered spots, scrub everywhere else; leaning away from the sea
  for (let i = 0; i < 120000 && veg.broadleaf.length < 1700; i++) {
    const a = vr() * Math.PI * 2, r = Math.sqrt(vr()) * 1500, x = Math.cos(a) * r, z = Math.sin(a) * r, h = heightAt(x, z);
    if (h < 3 || h > 150 || vr() > shelter(x, z) * 0.9 + 0.02) continue;
    if (fieldness(x, z) > 0.3 || slopeAt(x, z) > 0.55 || seaEdge(x, z) < 25 || blocked(x, z, 2.5) || inTrench(x, z)) continue;
    veg.broadleaf.push([x, h, z, 0.55 + vr() * 0.55, vr() * 6.28, vr(), 0.18 + vr() * 0.12]);
  }
  // a few dark conifer shelter belts on the moor
  for (let b = 0; b < 9; b++) {
    const a0 = vr() * 6.28, r0 = 450 + vr() * 700, cx = Math.cos(a0) * r0, cz = Math.min(-150, Math.sin(a0) * r0), dir = vr() * 6.28, n = 14 + Math.floor(vr() * 16);
    for (let k = 0; k < n; k++) { const x = cx + Math.cos(dir) * k * 7 + (vr() - 0.5) * 3, z = cz + Math.sin(dir) * k * 7 + (vr() - 0.5) * 3, h = heightAt(x, z); if (h < 8 || h > 140 || blocked(x, z, 2.5) || slopeAt(x, z) > 0.5) continue; veg.conifers.push([x, h, z, 0.7 + vr() * 0.4, vr() * 6.28, vr()]); }
  }
  // town gardens
  for (const y of yards) for (let k = 0; k < 2; k++) if (vr() < 0.5) { const c = Math.cos(-y.rot), s = Math.sin(-y.rot), lx = (y.hw - 1.4) * (vr() < 0.5 ? -1 : 1), lz = (y.hd - 1.4) * (vr() < 0.5 ? -1 : 1), x = y.x + lx * c - lz * s, z = y.z + lx * s + lz * c; if (!blocked(x, z, 1.4) && decorClear(x, z) > 2) veg.broadleaf.push([x, heightAt(x, z), z, 0.5 + vr() * 0.4, vr() * 6.28, vr(), 0.1]); }
  for (const y of yards) { const c = Math.cos(-y.rot), s = Math.sin(-y.rot), toW = (lx, lz) => [y.x + lx * c - lz * s, y.z + lx * s + lz * c];
    for (const [lx, lz, lr, len] of [[0, -y.hd, 0, y.hw * 2], [0, y.hd, 0, y.hw * 2], [-y.hw, 0, Math.PI / 2, y.hd * 2], [y.hw, 0, Math.PI / 2, y.hd * 2]]) { const [x, z] = toW(lx, lz); if (roadDist(x, z) < 0.8 || solidClear(x, z) < 0.6) continue; veg.walls.push([x, heightAt(x, z), z, y.rot + lr, len]); } }
  // gorse and heather scrub across the moor and the cliff tops
  for (let i = 0; i < 90000 && veg.bushes.length < 6500; i++) {
    const a = vr() * Math.PI * 2, r = Math.sqrt(vr()) * 1550, x = Math.cos(a) * r, z = Math.sin(a) * r, h = heightAt(x, z);
    if (h < 2.5 || h > 300 || vr() > 0.55) continue;
    if (blocked(x, z, 1.2) || slopeAt(x, z) > 0.9 || fieldness(x, z) > 0.45 || villageDist(x, z) < V.radius - 10) continue;
    const m = vr() < 0.4 ? 3 : 1;
    for (let k = 0; k < m; k++) { const bx = x + (vr() - 0.5) * 6, bz = z + (vr() - 0.5) * 6; if (k && blocked(bx, bz, 0.8)) continue; veg.bushes.push([bx, heightAt(bx, bz) - 0.1, bz, 0.4 + vr() * 0.8, vr() * 6.28, 0.05 + vr() * 0.35]); }
  }
  // dry-stone walls across the moor pasture
  {
    const wr = mulberry32(map.seeds.plan + 11);
    for (let run = 0, tries = 0; run < 40 && tries < 5000; tries++) {
      const a = wr() * 6.28, r = 250 + Math.sqrt(wr()) * 1100; let x = Math.cos(a) * r, z = Math.sin(a) * r;
      const h0 = heightAt(x, z); if (h0 < 14 || h0 > 140 || slopeAt(x, z) > 0.5 || seaEdge(x, z) < 60) continue;
      run++;
      let dir = wr() * 6.28; const n = 30 + Math.floor(wr() * 60);
      for (let k = 0; k < n; k++) {
        dir += (wr() - 0.5) * 0.1; const dx = Math.cos(dir) * 3, dz = Math.sin(dir) * 3, mx = x + dx / 2, mz = z + dz / 2;
        const ok = !blocked(mx, mz, 1) && roadDist(mx, mz) > 3 && railDist(mx, mz) > 6 && slopeAt(mx, mz) < 0.7 && seaEdge(mx, mz) > 40;
        if (!ok) { if (k > 8) break; x += dx; z += dz; continue; }
        if (wr() > 0.05) veg.walls.push([mx, heightAt(mx, mz), mz, Math.atan2(-dz, dx), 3.5]);
        x += dx; z += dz;
      }
    }
  }
  // cliffs: weathered slabs on the steep faces, boulders at their feet and on the shore platforms
  for (let i = 0; i < 160000 && veg.outcrops.length < 1300; i++) {
    const x = (vr() * 2 - 1) * 1500, z = -300 + vr() * 1300, h = heightAt(x, z); if (h < -2 || Math.hypot(x, z) > 1550) continue;
    const sl = slopeAt(x, z), se = seaEdge(x, z); if (sl < 0.7 || se > 60 || se < -30) continue;
    if (railDist(x, z) < 14 || siteDist(x, z) < 6 || roadDist(x, z) < 8 || Math.hypot(x - F.ARCH.a[0], z - F.ARCH.a[1]) < 14) continue;
    veg.outcrops.push([x, h, z, 2.0 + vr() * 3.6, vr() * 6.28, vr(), 0.2 + vr() * 0.4]);
  }
  for (let i = 0; i < 160000 && veg.rocks.length < 2600; i++) {
    const x = (vr() * 2 - 1) * 1500, z = -500 + vr() * 1500, h = heightAt(x, z); if (Math.hypot(x, z) > 1550) continue;
    const se = seaEdge(x, z);
    const shore = h > -1.2 && h < 2.5 && se > -60 && se < 25, moor = h > 20 && slopeAt(x, z) > 0.25 && vr() < 0.25;
    if (!shore && !moor) continue;
    if (roadDist(x, z) < 2 || siteDist(x, z) < 2 || F.basinSd(x, z) < 6 || railDist(x, z) < 6) continue;
    veg.rocks.push([x, Math.max(h, WL - 0.5), z, 0.5 + vr() * vr() * 2.6, vr() * 6.28, vr(), 0]);
  }
  // breakwater armour: big angular blocks down both flanks
  {
    const M = F.MOLE;
    for (let i = 0; i < M.length - 1; i++) {
      const [ax, az] = M[i], [bx, bz] = M[i + 1], L = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / L, uz = (bz - az) / L, nx = uz, nz = -ux;
      for (let s = 0; s < L; s += 3.2) for (const sd of [-1, 1]) for (const o of [F.MOLE_HALF + 2, F.MOLE_HALF + 6.5]) {
        const x = ax + ux * s + nx * o * sd + (vr() - 0.5) * 1.5, z = az + uz * s + nz * o * sd + (vr() - 0.5) * 1.5;
        veg.outcrops.push([x, Math.max(heightAt(x, z), WL - 1.2), z, 1.3 + vr() * 0.9, vr() * 6.28, 0.15 + vr() * 0.3, vr() * 0.5]);
      }
    }
    const [hx, hz] = M[M.length - 1];
    for (let a = 0; a < 6.28; a += 0.14) for (const o of [F.MOLE_HEAD + 2, F.MOLE_HEAD + 6]) { const x = hx + Math.cos(a) * o, z = hz + Math.sin(a) * o; if (F.moleDist(x, z) < F.MOLE_HALF + 1) continue; veg.outcrops.push([x, Math.max(heightAt(x, z), WL - 1.2), z, 1.3 + vr() * 0.9, vr() * 6.28, 0.2, vr() * 0.5]); }
  }
  // sea stack and the headland tip: big slabs
  for (let k = 0; k < 40; k++) { const a = vr() * 6.28, o = F.STACK.r + vr() * 6, x = F.STACK.x + Math.cos(a) * o, z = F.STACK.z + Math.sin(a) * o; veg.outcrops.push([x, Math.max(WL - 1, heightAt(x, z) - 4), z, 2.5 + vr() * 3, vr() * 6.28, vr(), 0.3 + vr() * 0.3]); }
  // creek: reeds at the mouth, scrub along the banks; driftwood on the cove beach
  for (let s = 10; s < RIVER[RIVER.length - 1][2]; s += 3) {
    const [cx, cz, dx, dz] = lineAt(RIVER, s); if (Math.hypot(cx, cz) > 1200) continue;
    const hw = riverHalfAt(s);
    for (const side of [-1, 1]) {
      const nx = -dz * side, nz = dx * side;
      if (vr() < 0.5) { const o = hw + 1 + vr() * 5, x = cx + nx * o, z = cz + nz * o, aw = aboveWater(x, z); if (aw > -0.4 && aw < 1.2 && roadDist(x, z) > 2 && bridgeDist(x, z) > 6) veg.reeds.push([x, heightAt(x, z), z, 0.6 + vr() * 0.6, vr() * 6.28, vr()]); }
      if (vr() < 0.08) { const o = hw + 4 + vr() * 12, x = cx + nx * o, z = cz + nz * o, aw = aboveWater(x, z); if (aw > 1 && aw < 8 && !blocked(x, z, 1)) veg.willows.push([x, heightAt(x, z), z, 0.7 + vr() * 0.4, vr() * 6.28, vr()]); }
    }
  }
  for (let i = 0; i < 80; i++) { const x = 480 + vr() * 160, z = shoreZFor(x) - 30 + vr() * 50, aw = aboveWater(x, z); if (aw > 0.2 && aw < 2) veg.driftwood.push([x, heightAt(x, z), z, 2 + vr() * 4, vr() * 6.28, vr()]); }
  function shoreZFor(x) { return F.inlandAt ? (() => { let z = 0; for (let k = 0; k < 60; k++) { if (F.inlandAt(x, z) < 0) break; z += 10; } return z; })() : 300; }

  // ---------- routes and landmarks ----------
  const convoyRoute = mainPts.filter((p, i) => i % 2 === 0 || i === mainPts.length - 1).map(p => [p[0], p[1]]);
  const eastPts = mainPts.filter(p => p[0] > 470);
  const gorgeRoute = []; for (let s = 0; s <= Math.min(1150, GORGE[GORGE.length - 1][2]); s += 25) { const [x, z] = lineAt(GORGE, s); gorgeRoute.push([x, z, heightAt(x, z) + 14]); }
  const riverRoute = []; for (let s = 300; s <= RIVER[RIVER.length - 1][2]; s += 20) { const [x, z] = lineAt(RIVER, s); riverRoute.push([x, z, Math.max(heightAt(x, z), WL) + 3.5]); }
  riverRoute.push([700, 420, WL + 3.5]);
  // sea approach: from far out in the south-west, low over the swell, round the breakwater head into the basin
  const seaRoute = [[-300, 1250, 30], [-150, 900, 18], [0, 560, 10], [20, 380, 8], [80, 260, 9], [120, 170, 12]];
  {
    const near = (x, z, r) => mainPts.some(p => Math.hypot(p[0] - x, p[1] - z) < r);
    const SOLID = new Set(['cottage', 'shed', 'workshop', 'container', 'lightTower', 'wall', 'crates', 'tent', 'generator']);
    const prune = (arr, keep) => { let j = 0; for (const o of arr) if (keep(o)) arr[j++] = o; arr.length = j; };
    prune(vehicles, v => !near(v.x, v.z, 3 + 2.4) || v.x > 290);
    prune(decor, d => !SOLID.has(d.kind) || d.crown || !near(d.x, d.z, 3 + Math.max(d.w || 2, d.d || 2) * 0.62));
  }
  const L = F.ARCH, mx = (L.a[0] + L.b[0]) / 2, mz = (L.a[1] + L.b[1]) / 2;
  const landmarks = {
    lighthouse: (() => { const t = targets.find(o => o.kind === 'lighthouse'); return t ? { x: t.pos.x, y: t.pos.y + t.height, z: t.pos.z } : null; })(),
    arch: { x: mx, y: (L.under + WL) / 2, z: mz, under: L.under, a: L.a, b: L.b },
    stack: { x: F.STACK.x, y: F.STACK.y, z: F.STACK.z, r: F.STACK.r },
    breakwater: { x: F.MOLE[3][0], y: F.MOLE_Y, z: F.MOLE[3][1] },
    harbourMouth: { x: 0, y: WL + 8, z: 380 },
  };

  return {
    FIELD, village: V, plant: P, relay: R, plantW, plantL, APRON, apronDist, villageDist,
    ponds: [], pondDist: () => 1e9, roads, roadDist, roadY, lanes: [], yards, farms: [], hamlets: [], steads: [], steadDist, turbines, power,
    decor, vehicles, lamps, fenceRuns: [], pipes: [], carPark, veg, beacons, windsocks, flags, chimneys, searchlights,
    fieldness, forest, blocked, solidClear, slopeAt, streetVia: [], streetClear: 0, gates: { south: gateN, north: gateN },
    water: { level: WL, edge: waterEdge, riverEdge, lakeEdge: () => 1e9, aboveWater, inTrench, weir: null, bars: [], jetty, boathouse, landing: null, seaEdge },
    bridge: BR, bridgeDist, sites, siteDist, stripDist, railDist, passGate: null, footbridge: null, farmYard: null,
    tracks: { post: postTrack, gorge: gorgeTrack },
    routeData: { convoy: convoyRoute, gorge: gorgeRoute, river: riverRoute, east: eastPts.map(p => [p[0], p[1]]), extra: { sea: seaRoute, headland: roads.find(r => r.name === 'headland').pts.map(p => [p[0], p[1]]) } },
    landmarks, map: map.id, cranes, ship,
  };
}
