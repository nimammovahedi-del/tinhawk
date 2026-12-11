// Visuals for everything standing on the terrain: defended structures (with damage states),
// launch pads, trees, roads, pylons, cooling-tower steam.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32, smoothstep } from '../core/math.js';
import { LAYOUT } from './layout.js';
import { heightAt } from './terrain.js';

const HALF_PI = Math.PI / 2;

// Merges primitives into one vertex-coloured geometry.
class VC {
  constructor() { this.list = []; this.m = new THREE.Matrix4(); this.c = new THREE.Color(); }
  add(geo, color, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    this.m.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(this.m);
    const n = g.attributes.position.count, col = new Float32Array(n * 3);
    this.c.set(color);
    for (let i = 0; i < n; i++) { col[i * 3] = this.c.r; col[i * 3 + 1] = this.c.g; col[i * 3 + 2] = this.c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    this.list.push(g);
    return this;
  }
  get empty() { return this.list.length === 0; }
  build() { const g = mergeGeometries(this.list, false); g.computeVertexNormals(); g.computeBoundingSphere(); return g; }
}
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const cyl = (rt, rb, h, n = 10) => new THREE.CylinderGeometry(rt, rb, h, n);
const roofGeo = (w, h, d) => { const g = new THREE.ConeGeometry(0.72, 1, 4, 1); g.rotateY(Math.PI / 4); g.scale(w, h, d); return g; };
const plane = (w, h) => new THREE.PlaneGeometry(w, h);

export function createProps(game, theme, mat) {
  const group = new THREE.Group(); group.name = 'props';
  const rng = mulberry32(4242);
  const targets = game.world.targets, pads = game.world.pads;
  const seg = theme.flat ? 12 : 24;

  // shared special materials
  const vcMat = mat('#ffffff', { vc: true });
  const scorchedMat = mat('#a39a92', { vc: true });
  const rubbleMat = mat(theme.rubble, { vc: true });
  const windowMat = new THREE.MeshBasicMaterial({ color: '#27323e', toneMapped: false });
  const beaconMat = new THREE.MeshBasicMaterial({ color: '#ff3030', toneMapped: false });
  const padMat = new THREE.MeshBasicMaterial({ color: theme.pad, toneMapped: false });
  const neonMat = new THREE.MeshBasicMaterial({ color: theme.neon ? '#3af0ff' : theme.window, toneMapped: false });
  const owned = [windowMat, beaconMat, padMat, neonMat];
  const winDay = new THREE.Color('#27323e'), winNight = new THREE.Color(theme.window);

  const visuals = new Map();   // target.id -> visual state
  const steamSources = [];     // { target, x, y, z }

  function register(t, body, glowParts, opts = {}) {
    const g = new THREE.Group();
    g.position.copy(t.pos); g.rotation.y = t.dims.rotY || 0;
    const mesh = new THREE.Mesh(body.build(), vcMat); g.add(mesh);
    const glows = [];
    for (const [builder, material] of glowParts) if (!builder.empty) { const m = new THREE.Mesh(builder.build(), material); g.add(m); glows.push(m); }
    group.add(g);
    visuals.set(t.id, { target: t, group: g, mesh, glows, state: 'ok', collapse: 0, tilt: (rng() - 0.5) * 0.25, tiltX: (rng() - 0.5) * 0.2, pulse: 0, squash: opts.squash ?? 0.28 });
  }

  // ---------- builders per kind ----------
  const build = {
    house(t) {
      const { w, d, h, roofH, wall, roof } = t.dims, b = new VC(), win = new VC();
      b.add(box(w, h, d), theme.walls[wall % theme.walls.length], 0, h / 2, 0);
      b.add(roofGeo(w * 1.08, roofH, d * 1.08), theme.roofs[roof % theme.roofs.length], 0, h + roofH / 2, 0);
      if (rng() < 0.6) b.add(box(1.1, 2.2, 1.1), theme.roofs[(roof + 1) % theme.roofs.length], w * 0.22, h + roofH * 0.55, 0);  // chimney
      for (const s of [-1, 1]) {
        win.add(plane(1.5, 1.7), '#ffffff', -w * 0.22, h * 0.55, s * (d / 2 + 0.06), 0, s > 0 ? 0 : Math.PI, 0);
        win.add(plane(1.5, 1.7), '#ffffff', w * 0.22, h * 0.55, s * (d / 2 + 0.06), 0, s > 0 ? 0 : Math.PI, 0);
      }
      win.add(plane(1.4, 1.6), '#ffffff', w / 2 + 0.06, h * 0.55, 0, 0, HALF_PI, 0);
      register(t, b, [[win, windowMat]]);
    },
    church(t) {
      const b = new VC(), win = new VC();
      b.add(box(12, 11, 24), theme.walls[0], 0, 5.5, 0);
      b.add(roofGeo(13, 6, 25.5), theme.roofs[0], 0, 14, 0);
      b.add(box(7, 26, 7), theme.walls[0], 0, 13, -15);
      const sp = new THREE.ConeGeometry(5.4, 15, 4, 1); sp.rotateY(Math.PI / 4);
      b.add(sp, theme.roofs[1 % theme.roofs.length], 0, 33.5, -15);
      for (const s of [-1, 1]) for (let k = 0; k < 3; k++) win.add(plane(1.6, 4), '#ffffff', s * 6.06, 6, -6 + k * 7, 0, s * HALF_PI, 0);
      win.add(plane(2, 4), '#ffffff', 0, 19, -11.44);
      register(t, b, [[win, windowMat]], { squash: 0.22 });
    },
    watertower(t) {
      const b = new VC();
      b.add(cyl(6, 5, 7, seg), theme.metal, 0, 22, 0);
      b.add(new THREE.ConeGeometry(6.6, 3, seg), theme.accent, 0, 27, 0);
      for (let k = 0; k < 4; k++) b.add(cyl(0.5, 0.5, 19, 5), theme.metal, Math.cos(k * HALF_PI + 0.78) * 4, 9.5, Math.sin(k * HALF_PI + 0.78) * 4);
      b.add(cyl(0.6, 0.6, 19, 5), theme.metal, 0, 9.5, 0);
      register(t, b, [], { squash: 0.18 });
    },
    coolingtower(t) {
      const b = new VC(), HT = t.height, prof = [];
      for (let i = 0; i <= 12; i++) { const y = i / 12 * HT, k = (y - HT * 0.72) / (HT * 0.44); prof.push(new THREE.Vector2(19 * Math.sqrt(1 + k * k * 1.9), y)); }
      b.add(new THREE.LatheGeometry(prof, seg + 4), theme.concrete);
      b.add(cyl(21.4, 20.8, 3.2, seg + 4), theme.accent, 0, HT - 4.5, 0);
      const cap = new THREE.CircleGeometry(19.5, seg + 4); cap.rotateX(-HALF_PI);
      b.add(cap, '#2a2a30', 0, HT - 3, 0);
      const glow = new VC();
      for (let k = 0; k < 4; k++) glow.add(new THREE.IcosahedronGeometry(1.3, 0), '#ffffff', Math.cos(k * HALF_PI) * 21.6, HT + 0.5, Math.sin(k * HALF_PI) * 21.6);
      register(t, b, [[glow, beaconMat]], { squash: 0.3 });
      steamSources.push({ target: t, x: t.pos.x, y: t.pos.y + HT, z: t.pos.z });
    },
    hall(t) {
      const { w, h, d } = t.dims, b = new VC(), win = new VC(), neon = new VC();
      b.add(box(w, h, d), theme.white, 0, h / 2, 0);
      b.add(box(w * 0.96, 2.5, d * 0.5), theme.metal, 0, h + 1.25, 0);
      for (let k = 0; k < 5; k++) b.add(cyl(1.6, 1.6, 3, 8), theme.metal, -w * 0.36 + k * w * 0.18, h + 3.2, d * 0.12);
      for (let k = 0; k < 9; k++) win.add(plane(4, 2.6), '#ffffff', -w * 0.4 + k * w * 0.1, h * 0.62, d / 2 + 0.08);
      for (let k = 0; k < 9; k++) win.add(plane(4, 2.6), '#ffffff', -w * 0.4 + k * w * 0.1, h * 0.62, -d / 2 - 0.08, 0, Math.PI, 0);
      neon.add(box(w + 0.5, 0.7, d + 0.5), '#ffffff', 0, h, 0);
      register(t, b, theme.neon ? [[win, windowMat], [neon, neonMat]] : [[win, windowMat]]);
    },
    block(t) {
      const { w, h, d } = t.dims, b = new VC(), win = new VC();
      b.add(box(w, h, d), theme.concrete, 0, h / 2, 0);
      b.add(box(w * 0.6, 5, d * 0.6), theme.metal, 0, h + 2.5, 0);
      b.add(box(w * 1.05, 1.2, d * 1.05), theme.accent, 0, h * 0.82, 0);
      for (let r = 0; r < 4; r++) for (let k = 0; k < 3; k++) win.add(plane(3, 2), '#ffffff', -w * 0.3 + k * w * 0.3, 6 + r * 6.5, d / 2 + 0.08);
      register(t, b, [[win, windowMat]]);
    },
    stack(t) {
      const b = new VC(), glow = new VC(), n = 6, sh = t.height / n;
      for (let k = 0; k < n; k++) b.add(cyl(3.2 - (k + 1) * 0.12, 3.2 - k * 0.12, sh, seg), k % 2 ? theme.white : theme.accent, 0, sh * (k + 0.5), 0);
      glow.add(new THREE.IcosahedronGeometry(1.2, 0), '#ffffff', 0, t.height + 1, 0);
      register(t, b, [[glow, beaconMat]], { squash: 0.16 });
    },
    tank(t) {
      const b = new VC();
      b.add(cyl(9, 9, 9, seg + 2), theme.white, 0, 4.5, 0);
      b.add(new THREE.ConeGeometry(9, 2.2, seg + 2), theme.metal, 0, 10.1, 0);
      b.add(cyl(9.15, 9.15, 0.9, seg + 2), theme.accent, 0, 6.5, 0);
      register(t, b, [], { squash: 0.35 });
    },
    substation(t) {
      const { w, d } = t.dims, b = new VC(), glow = new VC();
      b.add(box(w, 0.5, d), theme.concrete, 0, 0.25, 0);
      for (let k = 0; k < 10; k++) {
        const x = -w * 0.4 + (k % 5) * w * 0.2, z = (k < 5 ? -1 : 1) * d * 0.25, hh = 5 + (k % 3) * 1.6;
        b.add(box(5, hh, 5), theme.metal, x, hh / 2 + 0.5, z);
        b.add(cyl(0.35, 0.35, 3, 5), theme.white, x - 1.2, hh + 2, z); b.add(cyl(0.35, 0.35, 3, 5), theme.white, x + 1.2, hh + 2, z);
      }
      for (const s of [-1, 1]) { b.add(box(0.6, 11, 0.6), theme.metal, s * w * 0.47, 5.5, 0); glow.add(new THREE.IcosahedronGeometry(0.7, 0), '#ffffff', s * w * 0.47, 11.5, 0); }
      b.add(box(w * 0.94, 0.5, 0.5), theme.metal, 0, 10.5, 0);
      register(t, b, [[glow, neonMat]], { squash: 0.3 });
    },
    mast(t) {
      const b = new VC(), glow = new VC(), H = t.height;
      const lat = new THREE.CylinderGeometry(0.5, 3.4, H, 4, 6);
      b.add(lat, theme.metal, 0, H / 2, 0);
      for (let k = 0; k < 3; k++) { const y = H * (0.55 + k * 0.14); b.add(box(7 - k * 1.6, 0.5, 0.5), theme.white, 0, y, 0); b.add(box(0.5, 0.5, 7 - k * 1.6), theme.white, 0, y, 0); }
      for (const [dx, dz, ry] of [[1.8, 0, HALF_PI], [-1.8, 0, -HALF_PI], [0, 1.8, 0]]) { const dish = new THREE.CylinderGeometry(2.2, 0.6, 1.1, 10); dish.rotateX(HALF_PI); b.add(dish, theme.white, dx, H * 0.78, dz, 0, ry, 0); }
      b.add(cyl(0.2, 0.2, 9, 4), theme.accent, 0, H + 4.5, 0);
      for (const y of [H * 0.5, H, H + 9]) glow.add(new THREE.IcosahedronGeometry(0.9, 0), '#ffffff', 0, y, 0);
      register(t, b, [[glow, beaconMat]], { squash: 0.12 });
    },
    hut(t) {
      const { w, h, d } = t.dims, b = new VC(), win = new VC();
      b.add(box(w, h, d), theme.concrete, 0, h / 2, 0);
      b.add(box(w * 1.1, 0.5, d * 1.1), theme.metal, 0, h + 0.25, 0);
      win.add(plane(1.6, 1.4), '#ffffff', 0, h * 0.6, d / 2 + 0.06);
      register(t, b, [[win, windowMat]]);
    },
  };
  for (const t of targets) (build[t.kind] || build.hut)(t);

  // ---------- launch pads ----------
  const padGlow = [];
  for (const p of pads) {
    const b = new VC(), glow = new VC();
    b.add(cyl(8, 8.6, 0.8, 8), theme.concrete, 0, 0.4, 0);
    b.add(box(1.6, 0.9, 9), theme.metal, 0, 1.2, 0, -0.12, 0, 0);                       // launch rail
    b.add(box(3.2, 2.4, 3.2), theme.metal, -5.2, 1.6, -3.5);                             // control box
    b.add(cyl(0.25, 0.25, 9, 5), theme.metal, 5.4, 5, 3.6);                              // beacon pole
    glow.add(new THREE.TorusGeometry(7.2, 0.28, 4, 8), '#ffffff', 0, 0.86, 0, HALF_PI, 0, Math.PI / 8);
    glow.add(new THREE.IcosahedronGeometry(0.8, 0), '#ffffff', 5.4, 9.8, 3.6);
    glow.add(box(0.5, 0.12, 8.5), '#ffffff', 0, 1.72, 0, -0.12, 0, 0);
    const g = new THREE.Group(); g.position.copy(p.pos); g.rotation.y = p.yaw;
    g.add(new THREE.Mesh(b.build(), vcMat)); const gm = new THREE.Mesh(glow.build(), padMat); g.add(gm); padGlow.push(gm);
    group.add(g);
  }

  // ---------- roads ----------
  {
    const V = LAYOUT.sites.village, P = LAYOUT.sites.plant, R = LAYOUT.sites.relay;
    const paths = [
      [[V.x + 60, V.z - 20], [-90, 60], [60, -20], [P.x - 90, P.z + 70]],
      [[V.x - 60, V.z + 40], [V.x - 300, V.z + 160], [V.x - 520, V.z + 180]],
      [[-40, 60], [0, 200], [R.x - 60, R.z - 90], [R.x - 10, R.z - 20]],
      [[P.x + 60, P.z - 100], [P.x + 260, P.z - 260], [P.x + 480, P.z - 300]],
    ];
    const verts = [];
    for (const pts of paths) {
      const curve = new THREE.CatmullRomCurve3(pts.map(([x, z]) => new THREE.Vector3(x, 0, z)));
      const n = Math.ceil(curve.getLength() / 7), samples = curve.getSpacedPoints(n);
      let prevL = null, prevR = null;
      for (let i = 0; i <= n; i++) {
        const a = samples[Math.max(0, i - 1)], c = samples[Math.min(n, i + 1)], p = samples[i];
        const dx = c.x - a.x, dz = c.z - a.z, l = Math.hypot(dx, dz) || 1, nx = -dz / l * 3.2, nz = dx / l * 3.2;
        const L = [p.x - nx, heightAt(p.x - nx, p.z - nz) + 0.35, p.z - nz], Rr = [p.x + nx, heightAt(p.x + nx, p.z + nz) + 0.35, p.z + nz];
        if (prevL) verts.push(...prevL, ...L, ...prevR, ...prevR, ...L, ...Rr);
        prevL = L; prevR = Rr;
      }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3)); g.computeVertexNormals();
    const road = new THREE.Mesh(g, mat(theme.road, { side: THREE.DoubleSide })); road.name = 'roads'; group.add(road);
  }

  // ---------- pylons and lines (decor) ----------
  {
    const b = new VC(), linePts = [];
    const sub = targets.find(t => t.id === 'plant-substation'), V = LAYOUT.sites.village;
    const runs = [
      [[sub.pos.x - 30, sub.pos.z + 20], [V.x + 150, V.z - 30]],
      [[sub.pos.x - 10, sub.pos.z + 40], [LAYOUT.sites.relay.x + 70, LAYOUT.sites.relay.z - 110]],
      [[sub.pos.x + 40, sub.pos.z + 30], [900, 520]],
    ];
    for (const [[x0, z0], [x1, z1]] of runs) {
      const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(2, Math.round(len / 95)), ry = Math.atan2(x1 - x0, z1 - z0);
      const tops = [];
      for (let k = 0; k <= n; k++) {
        const x = x0 + (x1 - x0) * k / n, z = z0 + (z1 - z0) * k / n, y = heightAt(x, z);
        b.add(new THREE.CylinderGeometry(0.5, 3.0, 32, 4), theme.metal, x, y + 16, z, 0, ry + Math.PI / 4, 0);
        b.add(box(17, 0.8, 0.8), theme.metal, x, y + 29, z, 0, ry, 0);
        b.add(box(11, 0.8, 0.8), theme.metal, x, y + 23, z, 0, ry, 0);
        tops.push([x, y + 29, z]);
      }
      const ox = Math.cos(ry) * 8, oz = -Math.sin(ry) * 8;
      for (let k = 0; k < n; k++) for (const s of [-1, 1]) for (let i = 0; i < 8; i++) {
        const p = t => { const a = tops[k], c = tops[k + 1]; return [a[0] + (c[0] - a[0]) * t + ox * s, a[1] + (c[1] - a[1]) * t - Math.sin(t * Math.PI) * 6, a[2] + (c[2] - a[2]) * t + oz * s]; };
        linePts.push(...p(i / 8), ...p((i + 1) / 8));
      }
    }
    group.add(new THREE.Mesh(b.build(), vcMat));
    const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(linePts, 3));
    const lm = new THREE.LineBasicMaterial({ color: theme.neon ? '#0e0a1e' : '#30343a', transparent: true, opacity: 0.75 }); owned.push(lm);
    group.add(new THREE.LineSegments(lg, lm));
  }

  // ---------- trees ----------
  {
    const a = new THREE.ConeGeometry(3.4, 7, 6); a.translate(0, 5.2, 0);
    const b2 = new THREE.ConeGeometry(2.5, 6, 6); b2.translate(0, 9.2, 0);
    const trunk = new THREE.CylinderGeometry(0.5, 0.6, 2.4, 5); trunk.translate(0, 1.0, 0);
    const treeGeo = mergeGeometries([a, b2, trunk].map(g => g.toNonIndexed()), false); treeGeo.computeVertexNormals();
    const clear = [...targets.map(t => [t.pos.x, t.pos.z, t.radius + 6]), ...pads.map(p => [p.x, p.z, 16])];
    const spots = [];
    for (let i = 0; i < 30000 && spots.length < 2400; i++) {
      const ang = rng() * Math.PI * 2, r = Math.sqrt(rng()) * (LAYOUT.playRadius + 250), x = Math.cos(ang) * r, z = Math.sin(ang) * r, y = heightAt(x, z);
      if (y > 210) continue;
      const density = y < 1.0 ? 0.03 : 0.25 + smoothstep(2, 40, y) * 0.75;
      if (rng() > density) continue;
      if (clear.some(c => Math.hypot(c[0] - x, c[1] - z) < c[2])) continue;
      spots.push([x, y, z, 0.8 + rng() * 0.9, rng() * 6.28]);
    }
    // tree rows inside the village and along a few field edges
    for (let i = 0; i < 500 && spots.length < 2600; i++) {
      const V = LAYOUT.sites.village, ang = rng() * 6.28, r = 20 + rng() * (V.radius + 40), x = V.x + Math.cos(ang) * r, z = V.z + Math.sin(ang) * r;
      if (clear.some(c => Math.hypot(c[0] - x, c[1] - z) < c[2])) continue;
      if (rng() < 0.25) spots.push([x, heightAt(x, z), z, 0.7 + rng() * 0.5, rng() * 6.28]);
    }
    const M = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), s = new THREE.Vector3(), p = new THREE.Vector3();
    theme.tree.forEach((tc, ti) => {
      const mine = spots.filter((_, i) => i % theme.tree.length === ti);
      const im = new THREE.InstancedMesh(treeGeo, mat(tc), mine.length);
      mine.forEach((sp, i) => { q.setFromAxisAngle(up, sp[4]); s.set(sp[3], sp[3] * (1 + (i % 3) * 0.14), sp[3]); p.set(sp[0], sp[1] - 0.4, sp[2]); M.compose(p, q, s); im.setMatrixAt(i, M); });
      im.instanceMatrix.needsUpdate = true; im.name = 'trees'; im.frustumCulled = false;
      group.add(im);
    });
  }

  // ---------- cooling tower steam ----------
  const PUFFS = 9, steamCount = steamSources.length * PUFFS;
  const steamMat = new THREE.MeshStandardMaterial({ color: theme.steam, emissive: theme.steam, emissiveIntensity: theme.toon ? 0 : 0.35, roughness: 1, flatShading: theme.flat, transparent: theme.steamOp < 1, opacity: theme.steamOp, depthWrite: theme.steamOp >= 1 });
  owned.push(steamMat);
  const steam = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, theme.flat ? 0 : 2), steamMat, Math.max(1, steamCount));
  steam.frustumCulled = false; steam.name = 'steam'; group.add(steam);
  const steamM = new THREE.Matrix4(), steamS = new THREE.Vector3(), steamP = new THREE.Vector3(), steamQ = new THREE.Quaternion();
  let steamT = 0;

  // ---------- damage visuals ----------
  function onDamaged({ target }) {
    const v = visuals.get(target.id); if (!v || v.state === 'destroyed') return;
    v.pulse = 1;
    if (target.hp / target.maxHp < 0.55 && v.state === 'ok') { v.state = 'damaged'; v.mesh.material = scorchedMat; }
  }
  function onDestroyed({ target }) {
    const v = visuals.get(target.id); if (!v || v.state === 'destroyed') return;
    v.state = 'destroyed'; v.mesh.material = rubbleMat; v.collapse = 0.0001;
    for (const g of v.glows) g.visible = false;
  }
  const unsub = [game.events.on('target:damaged', onDamaged), game.events.on('target:destroyed', onDestroyed)];

  /** Snap visuals to the current hp of every target (after a theme rebuild). */
  function sync() {
    for (const v of visuals.values()) {
      const t = v.target;
      if (!t.alive) {
        v.state = 'destroyed'; v.mesh.material = rubbleMat; v.collapse = 1;
        v.group.scale.set(1.12, v.squash, 1.12); v.group.rotation.z = v.tilt; v.group.rotation.x = v.tiltX;
        for (const g of v.glows) g.visible = false;
      } else if (t.hp / t.maxHp < 0.55) { v.state = 'damaged'; v.mesh.material = scorchedMat; }
    }
  }

  function reset() {
    for (const v of visuals.values()) {
      v.state = 'ok'; v.collapse = 0; v.pulse = 0; v.mesh.material = vcMat;
      v.group.scale.set(1, 1, 1); v.group.rotation.x = 0; v.group.rotation.z = 0;
      for (const g of v.glows) g.visible = true;
    }
  }

  function update(dt, mood, time) {
    // windows and lights follow the mood
    const night = mood ? mood.night : 0;
    windowMat.color.copy(winDay).lerp(winNight, night);
    const blink = (Math.sin(time * 3.2) > 0.2) ? 1 : 0.25;
    beaconMat.color.setRGB(1 * blink, 0.19 * blink, 0.19 * blink);
    for (const v of visuals.values()) {
      if (v.pulse > 0) { v.pulse = Math.max(0, v.pulse - dt * 5); if (v.state !== 'destroyed') { const k = 1 + Math.sin(v.pulse * Math.PI) * 0.035; v.group.scale.set(k, 1 / k, k); } }
      if (v.collapse > 0 && v.collapse < 1) {
        v.collapse = Math.min(1, v.collapse + dt / 0.8);
        const e = 1 - Math.pow(1 - v.collapse, 3);
        v.group.scale.set(1 + e * 0.12, 1 - e * (1 - v.squash), 1 + e * 0.12);
        v.group.rotation.z = v.tilt * e; v.group.rotation.x = v.tiltX * e;
      }
    }
    // steam
    steamT += dt;
    const wx = mood ? mood.windVec.x : 2, wz = mood ? mood.windVec.z : 0;
    let i = 0;
    for (const src of steamSources) {
      const alive = src.target.alive;
      for (let k = 0; k < PUFFS; k++, i++) {
        const life = ((steamT * 0.055 + k / PUFFS) % 1), r = alive ? (9 + life * 30) * Math.min(1, life * 6) * (1 - smoothstep(0.75, 1, life)) : 0.0001;
        steamP.set(src.x + wx * life * life * 14 + Math.sin(k * 7.1) * 5, src.y + 4 + life * 115, src.z + wz * life * life * 14 + Math.cos(k * 4.3) * 5);
        steamS.set(r, r * 0.85, r); steamM.compose(steamP, steamQ, steamS); steam.setMatrixAt(i, steamM);
      }
    }
    steam.instanceMatrix.needsUpdate = true;
  }

  function dispose() {
    unsub.forEach(u => u());
    group.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    owned.forEach(m => m.dispose());
    group.removeFromParent();
  }

  return { group, update, reset, sync, dispose, visuals };
}
