// Mission actors: convoy trucks, tankers, a radar van, gate rings, beacons and searchlights.
// Also publishes world.routes and world.landmarks (in Node too) for missions and enemy AI.
//
// createActors(game, theme, mat, plan) -> { list, group, spawn(kind, opts) -> Actor, remove(a), clear(), update(dt, mood, time), dispose() }
// Actor = Target fields { id, site, kind, name, pos, radius, height, hp, maxHp, alive, weight, dims }
//   + { yaw, vel, mobile, mesh, speed, setPath(points, speed, { loop }), stopped, progress 0..1, onArrive }
// yaw: heading, the mesh's nose (+Z) points along (sin yaw, cos yaw). Vehicles ride plan.roadY (the
// bridge deck over the Cut), pitch with the road, hold short of a destroyed bridge span, smoke when
// below 55 % hp and burn out when dead. Without a scene (Node) spawn returns data actors (mesh null).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { heightAt, WATER_LEVEL, GORGE, LAKE, POST } from './terrain.js';
import { LAYOUT } from './layout.js';
import { lineAt } from './plan.js';
import { createBeamMaterial, createPuffs } from './puffs.js';
import { createPower } from './power.js';

const HALF_PI = Math.PI / 2;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1), _a = new THREE.Vector3();

const DEF = {
  truck: { radius: 4.5, height: 3.6, hp: 120, weight: 1.5, speed: 9, site: 'convoy', name: 'Supply truck', mobile: true },
  tanker: { radius: 5, height: 3.6, hp: 140, weight: 2, speed: 8, site: 'convoy', name: 'Fuel tanker', mobile: true },
  radarVan: { radius: 4, height: 4.5, hp: 110, weight: 2, speed: 7, site: 'radar', name: 'Radar van', mobile: true },
  gate: { radius: 12, height: 24, hp: 1, weight: 0, speed: 0, site: 'gate', name: 'Gate', mobile: false },
  beacon: { radius: 1.5, height: 9, hp: 40, weight: 0.5, speed: 0, site: 'beacon', name: 'Beacon', mobile: false },
  searchlight: { radius: 2.5, height: 6, hp: 60, weight: 0.5, speed: 0, site: 'plant', name: 'Searchlight', mobile: false },
};

/** Routes and landmarks from the plan (also in Node). */
export function publishRoutes(world, plan) {
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const rd = plan?.routeData;
  const B = LAYOUT.bridge, R = rd ? {
    convoy: rd.convoy.map(([x, z]) => V(x, plan.roadY(x, z), z)),
    gorge: rd.gorge.map(([x, z, y]) => V(x, y, z)),
    river: rd.river.map(([x, z, y]) => V(x, y, z)),
    east: rd.east.map(([x, z]) => V(x, plan.roadY(x, z), z)),
  } : {};
  if (plan?.tracks?.post) R.post = plan.tracks.post.map(([x, z]) => V(x, heightAt(x, z), z));
  if (plan?.tracks?.gorge) R.gorgeTrack = plan.tracks.gorge.map(([x, z]) => V(x, heightAt(x, z), z));
  const lake = plan?.roads?.find(r => r.name === 'lakeside');
  if (lake) R.lakeside = lake.pts.map(([x, z]) => V(x, heightAt(x, z), z));
  // map-specific routes: routeData.extra { name: [[x, z] | [x, z, y], ...] } (y defaults to the road height)
  for (const [k, pts] of Object.entries(rd?.extra || {})) R[k] = pts.map(([x, z, y]) => V(x, y ?? plan.roadY(x, z), z));
  world.routes = R;
  const g0 = lineAt(GORGE, 0), at = s => { const [x, z] = lineAt(GORGE, s); return V(x, heightAt(x, z), z); };
  const exitS = (() => { for (let s = 0; s < GORGE[GORGE.length - 1][2]; s += 10) { const [x, z] = lineAt(GORGE, s); if (Math.hypot(x, z) > LAYOUT.playRadius - 40) return s; } return GORGE[GORGE.length - 1][2]; })();
  const L = {
    bridge: { pos: V(B.x, B.deckY, B.z), under: V(B.x, WATER_LEVEL + 6, B.z), axis: V(B.axis[0], 0, B.axis[1]), deckY: B.deckY, clearance: B.deckY - WATER_LEVEL, piers: [-22, 22].map(o => V(B.x + B.axis[0] * o, WATER_LEVEL, B.z + B.axis[1] * o)) },
    gorgeMouth: { pos: V(g0[0], heightAt(g0[0], g0[1]), g0[1]), dir: V(g0[2], 0, g0[3]) },
    gorgeExit: { pos: at(exitS), s: exitS },
    post: { pos: V(POST.x, POST.y, POST.z), r: POST.r },
    lake: { pos: V(LAKE.x, WATER_LEVEL, LAKE.z), rx: LAKE.rx, rz: LAKE.rz },
    plantGate: { pos: plan?.gates?.south ? V(plan.gates.south[0], heightAt(plan.gates.south[0], plan.gates.south[1]), plan.gates.south[1]) : V(157, heightAt(157, -81), -81) },
  };
  if (plan) {
    L.searchlights = { pos: V(plan.searchlights[0]?.x ?? 0, 0, plan.searchlights[0]?.z ?? 0), list: plan.searchlights.map(s => V(s.x, s.y + s.h + 1.2, s.z)) };
    if (plan.passGate) { const p = plan.passGate; L.passGate = { pos: V(p.x, p.y + p.h * 0.6, p.z), s: p.s, dir: V(p.dx, 0, p.dz), masts: [V(p.a[0], heightAt(p.a[0], p.a[1]), p.a[1]), V(p.b[0], heightAt(p.b[0], p.b[1]), p.b[1])], height: p.h }; }
    if (plan.footbridge) { const f = plan.footbridge; L.footbridge = { pos: V(f.x, f.y, f.z), a: V(f.a[0], f.y, f.a[1]), b: V(f.b[0], f.y, f.b[1]) }; }
    if (plan.water?.weir) { const w = plan.water.weir; L.weir = { pos: V(w.x, WATER_LEVEL, w.z), crestY: w.crestY, crestA: w.crestA ? V(...w.crestA) : null, crestB: w.crestB ? V(...w.crestB) : null, dir: V(w.dx, 0, w.dz) }; }
    if (plan.water?.jetty) { const j = plan.water.jetty; L.jetty = { pos: V(j.x, WATER_LEVEL + 1.1, j.z) }; }
    const S = plan.sites || {};
    if (S.farmStrip) L.farmStrip = { pos: V(S.farmStrip.x, heightAt(S.farmStrip.x, S.farmStrip.z), S.farmStrip.z), strip: S.farmStrip.strip };
    if (S.lakeside) L.lakeside = { pos: V(S.lakeside.x, heightAt(S.lakeside.x, S.lakeside.z), S.lakeside.z) };
    if (plan.farmYard) L.farm = { pos: V(plan.farmYard.x, heightAt(plan.farmYard.x, plan.farmYard.z), plan.farmYard.z) };
    for (const k of ['village', 'plant', 'relay']) if (plan[k]) L[k] = { pos: V(plan[k].x, heightAt(plan[k].x, plan[k].z), plan[k].z) };
    // map-specific landmarks: plan.landmarks { name: { x, y, z, ...data } } -> { pos, ...data }
    for (const [k, l] of Object.entries(plan.landmarks || {})) if (l) { const { x, y, z, ...rest } = l; L[k] = { pos: V(x, y ?? heightAt(x, z), z), ...rest }; }
  }
  world.landmarks = L;
}

export function createActors(game, theme, mat, plan) {
  const world = game.world || (game.world = {});
  publishRoutes(world, plan);
  const power = createPower(game);
  const scene = !!(game.scene || game.renderer);
  const group = scene ? new THREE.Group() : null; if (group) group.name = 'actors';
  const list = [];
  let seq = 0;
  const roadY = plan?.roadY || ((x, z) => Math.max(heightAt(x, z), WATER_LEVEL));

  // ---------- meshes ----------
  const C = h => new THREE.Color(h), mixHex = (a, b, t) => '#' + C(a).lerp(C(b), t).getHexString();
  const owned = [], geos = {};
  let gateNextMat, gateHaloMat, gateIdleMat;
  let vcMat, burntMat, glowMat, gateMat, gateFrameMat, beamMat, redMat, smokeMat, smoke;
  if (scene) {
    vcMat = mat('#ffffff', { vc: true }); burntMat = mat('#2a2622', { vc: true });
    glowMat = new THREE.MeshBasicMaterial({ color: '#fff0d0', toneMapped: false });
    gateMat = new THREE.MeshBasicMaterial({ color: theme.neon ? '#3af0ff' : '#ffb030', toneMapped: false, fog: false });
    gateFrameMat = new THREE.MeshBasicMaterial({ color: '#222', toneMapped: false });
    // 'next' ring: bright, thick, pulsing, with an additive halo so it reads from 300 m by day
    gateNextMat = new THREE.MeshBasicMaterial({ color: theme.neon ? '#7af8ff' : '#ffd060', toneMapped: false, fog: false });
    gateHaloMat = new THREE.MeshBasicMaterial({ color: theme.neon ? '#3af0ff' : '#ffb030', toneMapped: false, fog: false, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    gateIdleMat = new THREE.MeshBasicMaterial({ color: theme.neon ? '#1a6a78' : '#8a6420', toneMapped: false });
    owned.push(gateNextMat, gateHaloMat, gateIdleMat);
    redMat = new THREE.MeshBasicMaterial({ color: '#ff2a1a', toneMapped: false });
    beamMat = createBeamMaterial('#fff0d0', 120, 0.07);
    smokeMat = null;
    owned.push(glowMat, gateMat, gateFrameMat, redMat, beamMat, burntMat);
    smoke = createPuffs(16 * 6, { color: '#33302c', opacity: 0.42, name: 'actor-smoke' }); group.add(smoke.mesh);
    const paint = parts => {
      const out = [];
      for (const [g0, hex, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0] of parts) {
        const g = g0.index ? g0.toNonIndexed() : g0, c = C(hex), n = g.attributes.position.count, col = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) { const k = 0.8 + 0.25 * Math.min(1, Math.max(0, g.attributes.position.getY(i) + 0.5)); col[i * 3] = c.r * k; col[i * 3 + 1] = c.g * k; col[i * 3 + 2] = c.b * k; }
        g.setAttribute('color', new THREE.BufferAttribute(col, 3));
        _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz, 'XYZ')), _s.set(1, 1, 1)); g.applyMatrix4(_m); out.push(g);
      }
      return mergeGeometries(out, false);
    };
    const box = (w, h, d) => new THREE.BoxGeometry(w, h, d), cyl = (a, b, h, n = 10) => new THREE.CylinderGeometry(a, b, h, n);
    const wheel = r => cyl(r, r, 0.35, 10).rotateZ(HALF_PI);
    const olive = mixHex(theme.tree[0], theme.metal, 0.45), dark = mixHex(theme.metal, '#111', 0.5), glass = '#1c2228';
    const wheels = zs => zs.flatMap(z => [-1.1, 1.1].map(x => [wheel(0.55), '#151515', x, 0.55, z]));
    const cab = z => [[box(2.4, 1.9, 2.0), olive, 0, 1.75, z], [box(2.2, 0.8, 0.08), glass, 0, 2.2, z + 1.02], [box(2.5, 0.3, 0.3), dark, 0, 0.85, z + 1.1]];
    geos.truck = paint([...cab(2.6), [box(2.5, 2.4, 5.0), mixHex(olive, theme.fields[0], 0.25), 0, 2.1, -1.2], [box(2.4, 0.3, 7.6), dark, 0, 0.8, 0], ...wheels([2.6, -1.2, -2.6])]);
    geos.tanker = paint([...cab(2.6), [cyl(1.15, 1.15, 5.2, 14).rotateX(HALF_PI), mixHex(theme.white, theme.metal, 0.4), 0, 2.0, -1.2], [box(0.5, 0.4, 0.5), dark, 0, 3.25, -1.2], [box(2.4, 0.3, 7.6), dark, 0, 0.8, 0], ...wheels([2.6, -1.2, -2.6])]);
    geos.radarVan = paint([[box(2.3, 2.3, 5.2), olive, 0, 1.75, 0], [box(2.1, 0.8, 0.08), glass, 0, 2.2, 2.62], [box(1.4, 0.8, 1.4), dark, 0, 3.3, -1.2], ...wheels([1.7, -1.7])]);
    geos.dish = paint([[new THREE.CylinderGeometry(1.6, 0.3, 0.5, 16, 1, true).rotateX(-HALF_PI + 0.35), mixHex(theme.white, theme.metal, 0.3)], [box(0.15, 1.2, 0.15), dark, 0, -0.6, 0], [box(0.1, 0.1, 1.2), dark, 0, 0.2, 0.55]]);
    geos.lamps = paint([[box(0.35, 0.18, 0.06), '#ffffff', -0.8, 1.0, 0], [box(0.35, 0.18, 0.06), '#ffffff', 0.8, 1.0, 0]]);
    geos.beacon = paint([[cyl(0.14, 0.2, 8, 6), theme.accent, 0, 4, 0], [box(1.4, 0.6, 1.4), theme.concrete, 0, 0.3, 0], [cyl(0.35, 0.35, 0.2, 8), dark, 0, 8.1, 0]]);
    geos.searchlight = paint([[box(2.2, 1.2, 2.2), theme.concrete, 0, 0.6, 0], [cyl(0.25, 0.35, 3, 8), dark, 0, 2.7, 0]]);
    geos.head = paint([[cyl(0.75, 0.6, 1.3, 12).rotateX(HALF_PI), dark, 0, 0, 0]]);
    geos.cone = (() => { const g = new THREE.ConeGeometry(8, 120, 20, 6, true); g.translate(0, -60, 0); g.rotateX(-HALF_PI); return g; })();
    for (const k in geos) owned.push(geos[k]);
  }

  function buildMesh(a, o) {
    if (!scene) return null;
    const g = new THREE.Group(); g.name = 'actor-' + a.kind;
    const k = a.kind;
    if (k === 'truck' || k === 'tanker' || k === 'radarVan') {
      const body = new THREE.Mesh(geos[k], vcMat); body.castShadow = body.receiveShadow = true; g.add(body); a._body = body;
      const lights = new THREE.Mesh(geos.lamps, glowMat); lights.position.z = k === 'radarVan' ? 2.63 : 3.63; g.add(lights);
      if (k === 'radarVan') { const d = new THREE.Mesh(geos.dish, vcMat); d.position.set(0, 4.6, -1.2); d.castShadow = true; g.add(d); a._dish = d; }
    } else if (k === 'gate') {
      const r = a.radius, ring = new THREE.Mesh(new THREE.TorusGeometry(r, Math.max(0.25, r * 0.03), 6, 48), gateMat);
      const frame = new THREE.Mesh(new THREE.TorusGeometry(r + 0.6, 0.12, 4, 48), gateFrameMat);
      ring.material = gateIdleMat;
      const next = new THREE.Group();
      const thick = new THREE.Mesh(new THREE.TorusGeometry(r, Math.max(0.6, r * 0.075), 8, 56), gateNextMat);
      const halo = new THREE.Mesh(new THREE.RingGeometry(r * 0.82, r * 1.55, 56, 1), gateHaloMat); halo.renderOrder = 4;
      next.add(thick, halo); owned.push(thick.geometry, halo.geometry);
      const chev = new THREE.ConeGeometry(1.1, 2.8, 3); owned.push(chev);
      for (let i = 0; i < 8; i++) { const t = new THREE.Mesh(chev, gateNextMat); const an = i / 8 * Math.PI * 2; t.position.set(Math.cos(an) * (r + 2.6), Math.sin(an) * (r + 2.6), 0); t.rotation.z = an + HALF_PI; next.add(t); }
      for (const o of [ring, frame, thick, halo]) o.userData.noShadow = true;
      next.traverse(o => { o.userData.noShadow = true; });
      next.visible = false; g.add(ring, frame, next); owned.push(ring.geometry, frame.geometry);
      a._ring = ring; a._next = next;
    } else if (k === 'beacon') {
      const m = new THREE.Mesh(geos.beacon, vcMat); m.castShadow = true; g.add(m);
      const l = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 0), redMat); l.position.y = 8.5; g.add(l); owned.push(l.geometry);
    } else if (k === 'searchlight') {
      const m = new THREE.Mesh(geos.searchlight, vcMat); m.castShadow = true; g.add(m);
      const head = new THREE.Group(); head.position.y = 4.4; g.add(head);
      head.add(new THREE.Mesh(geos.head, vcMat));
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.6, 12), glowMat); lens.position.z = 0.66; head.add(lens); owned.push(lens.geometry);
      const cone = new THREE.Mesh(geos.cone, beamMat); cone.renderOrder = 3; head.add(cone);
      a._head = head; a._cone = cone; a._sweep = o.sweep ?? 1.2; a._aim = o.aim ?? a.yaw; a._ph = Math.random() * 6;
    }
    group.add(g);
    return g;
  }

  function spawn(kind, opts = {}) {
    const d = DEF[kind] || DEF.truck;
    const p = opts.pos || new THREE.Vector3();
    const a = {
      id: opts.id || `${kind}-${++seq}`, site: opts.site ?? d.site, kind, name: opts.name || d.name,
      pos: new THREE.Vector3(p.x, p.y ?? 0, p.z), radius: opts.radius ?? d.radius, height: opts.height ?? d.height,
      hp: opts.hp ?? d.hp, maxHp: opts.hp ?? d.hp, alive: true, weight: opts.weight ?? d.weight, dims: { rotY: opts.yaw || 0, ...(opts.dims || {}) },
      yaw: opts.yaw || 0, pitch: 0, vel: new THREE.Vector3(), mobile: d.mobile, mesh: null, speed: opts.speed ?? d.speed,
      stopped: false, progress: 0, onArrive: opts.onArrive || null, label: opts.label || null,
      path: null, _s: 0, _cum: null, _loop: false, _hint: 0, _hold: false, _burn: 0,
    };
    if (a.mobile && (opts.pos?.y == null || opts.ground !== false)) a.pos.y = roadY(a.pos.x, a.pos.z);
    if (kind === 'gate') { a.normal = new THREE.Vector3(Math.sin(a.yaw), 0, Math.cos(a.yaw)); a.state = 'open'; a.setState = s => { a.state = s; if (a._ring) { a._ring.material = s === 'passed' ? gateFrameMat : gateIdleMat; a._ring.visible = s !== 'next'; } if (a._next) a._next.visible = s === 'next'; }; }
    a.setPath = (points, speed, o = {}) => {
      const pts = points.map(q => (q.isVector3 ? q.clone() : new THREE.Vector3(q[0], q[2] ?? 0, q[1])));
      const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
      a.path = pts; a._cum = cum; a._s = o.start || 0; a._loop = !!o.loop; a._hint = 0; a.stopped = false; a.progress = 0;
      if (speed != null) a.speed = speed;
      place(a, 0);
      return a;
    };
    a.mesh = buildMesh(a, opts);
    if (a.mesh) a.mesh.position.copy(a.pos);
    list.push(a);
    return a;
  }

  /** sample the path at a._s into a.pos (x, z) and return heading dx, dz in _a */
  function sample(a, s) {
    const P = a.path, cum = a._cum; let i = a._hint;
    if (i >= cum.length - 1 || cum[i] > s) i = 0;
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    a._hint = i;
    const p = P[i], q = P[i + 1] || p, L = Math.max(1e-6, cum[i + 1] - cum[i]), u = Math.min(1, Math.max(0, (s - cum[i]) / L));
    _a.set((q.x - p.x) / L, 0, (q.z - p.z) / L);
    return [p.x + (q.x - p.x) * u, p.z + (q.z - p.z) * u];
  }
  const vehicle = a => a.kind === 'truck' || a.kind === 'tanker' || a.kind === 'radarVan';
  function place(a, dt) {
    const total = a._cum[a._cum.length - 1];
    const [x, z] = sample(a, a._s);
    const ox = a.pos.x, oz = a.pos.z, oy = a.pos.y;
    a.pos.x = x; a.pos.z = z;
    a.pos.y = vehicle(a) ? roadY(x, z) : a.path[Math.min(a._hint + 1, a.path.length - 1)].y;
    if (_a.lengthSq() > 0) a.yaw = Math.atan2(_a.x, _a.z);
    if (vehicle(a)) { const f = 3, yf = roadY(x + _a.x * f, z + _a.z * f), yb = roadY(x - _a.x * f, z - _a.z * f); a.pitch = -Math.atan2(yf - yb, 2 * f); }
    if (dt > 0) a.vel.set((a.pos.x - ox) / dt, (a.pos.y - oy) / dt, (a.pos.z - oz) / dt);
    a.progress = total > 0 ? Math.min(1, a._s / total) : 1;
  }
  /** true when the road a few metres ahead crosses a destroyed bridge span */
  function brokenAhead(a) {
    const spans = world.extraTargets || world.allTargets || [];
    const B = LAYOUT.bridge, look = 16 + a.speed;
    const x = a.pos.x + Math.sin(a.yaw) * look, z = a.pos.z + Math.cos(a.yaw) * look;
    const along = (x - B.x) * B.axis[0] + (z - B.z) * B.axis[1], across = -(x - B.x) * B.axis[1] + (z - B.z) * B.axis[0];
    if (Math.abs(along) > B.length / 2 || Math.abs(across) > B.width) return false;
    const k = Math.max(-1, Math.min(1, Math.round(along / 44)));
    for (const t of spans) if (t.kind === 'bridge' && t.dims?.span === k && !t.alive) return true;
    return false;
  }

  function remove(a) {
    const i = list.indexOf(a); if (i >= 0) list.splice(i, 1);
    if (a.mesh) { a.mesh.removeFromParent(); a.mesh = null; }
    a.alive = false;
  }
  function clear() { for (const a of list.slice()) remove(a); }

  let tt = 0;
  function update(dt, mood, time) {
    tt += dt;
    const night = mood ? mood.night : 0;
    let si = 0;
    for (const a of list) {
      const dead = a.alive === false || a.hp <= 0;
      if (dead && a.alive !== false) a.alive = false;
      // own path following (missions may also move pos directly)
      if (a.path && !dead) {
        a._hold = vehicle(a) && brokenAhead(a);
        if (!a.stopped && !a._hold) {
          const total = a._cum[a._cum.length - 1];
          a._s += a.speed * dt;
          if (a._s >= total) { if (a._loop) a._s -= total; else { a._s = total; a.stopped = true; a.onArrive?.(a); } }
          place(a, dt);
        } else a.vel.set(0, 0, 0);
      } else if (dead) a.vel.set(0, 0, 0);
      if (!a.mesh) continue;
      const m = a.mesh;
      m.position.copy(a.pos);
      if (vehicle(a)) {
        if (!a.path && a.mobile) { const f = 3, sx = Math.sin(a.yaw), sz = Math.cos(a.yaw); a.pitch = -Math.atan2(roadY(a.pos.x + sx * f, a.pos.z + sz * f) - roadY(a.pos.x - sx * f, a.pos.z - sz * f), 2 * f); }
        m.rotation.set(a.pitch + (dead ? 0.05 : 0), a.yaw, dead ? 0.12 : 0, 'YXZ');
        if (a._dish && !dead) a._dish.rotation.y = tt * 1.4;
        if (dead && a._body.material !== burntMat) { a._body.material = burntMat; m.children[1].visible = false; }
        m.children[1].visible = !dead && night > 0.3;
        // smoke when hurt, heavier when burnt out
        if ((dead || a.hp / a.maxHp < 0.55) && si < 16 * 6) {
          const big = dead ? 1.4 : 0.8;
          for (let k = 0; k < 6; k++, si++) {
            const life = (tt * 0.25 + k / 6 + (a.id.length * 0.13) % 1) % 1;
            smoke.set(si, a.pos.x + life * 4, a.pos.y + 2.8 + life * 16 * big, a.pos.z + life * 1.5, (1.0 + life * 4) * big, Math.min(1, life * 6) * (1 - life));
          }
        }
      } else if (a.kind === 'gate') {
        m.rotation.set(0, a.yaw, 0);
        if (a._next) { const nx = a.state === 'next'; a._next.visible = nx; a._ring.visible = !nx; a._ring.material = a.state === 'passed' ? gateFrameMat : gateIdleMat; }   // missions may set state directly
        if (a.state === 'next' && a._next) {
          const p = 0.5 + 0.5 * Math.sin(tt * 5.5);
          a._next.scale.setScalar(1 + 0.05 * p);
          gateNextMat.color.setRGB(theme.neon ? 0.45 + 0.55 * p : 1.4 + 0.6 * p, theme.neon ? 0.97 : 0.8 + 0.35 * p, theme.neon ? 1 : 0.25 + 0.2 * p);
          gateHaloMat.opacity = (0.18 + 0.32 * p) * (1 - night * 0.35);
        }
      } else if (a.kind === 'beacon') {
        m.rotation.y = a.yaw;
        m.children[1].visible = !dead && (tt % 1.4) < 0.55;
      } else if (a.kind === 'searchlight') {
        m.rotation.y = 0;
        const on = !dead && (night > 0.35 || a.label === 'on') && power.state.searchLevel > 0.01;
        a._cone.visible = on;
        a._head.rotation.set(-0.35 - 0.15 * Math.sin(tt * 0.3 + a._ph), a._aim + Math.sin(tt * 0.25 + a._ph) * a._sweep, 0, 'YXZ');
      }
    }
    if (smoke) { smoke.commit(si); smoke.light(mood, 0.25, 0.6); }
    power.update(dt);
    if (beamMat) beamMat.uniforms.uOpacity.value = (0.07 + (world.weather?.rain || 0) * 0.06) * power.state.searchLevel;
  }

  function dispose() {
    power.dispose();
    clear();
    owned.forEach(o => o.dispose());
    smoke?.dispose();
    group?.removeFromParent();
  }
  return { list, group, spawn, remove, clear, update, dispose };
}
