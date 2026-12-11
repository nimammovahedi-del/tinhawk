// Visuals for the defended structures (with damage states), launch pads and cooling-tower steam.
// Everything else that stands on the terrain (trees, farms, fences, vehicles...) lives in scenery.js.
//
// Each target is one merged, vertex-coloured body mesh (shared lit material) plus a few merged
// "glow" meshes (lit windows A/B, always-on work lights, beacons, neon) using unlit materials.
// Fake ambient occlusion is baked into the vertex colours (darker near the ground, under eaves).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32, smoothstep } from '../core/math.js';
import { heightAt, WATER_LEVEL } from './terrain.js';
import { createPuffs } from './puffs.js';
import { createPower } from './power.js';
import { createBeamMaterial } from './puffs.js';

const HALF_PI = Math.PI / 2, TAU = Math.PI * 2;
const _v = new THREE.Vector3(), _d = new THREE.Vector3(), _x = new THREE.Vector3(), _z = new THREE.Vector3();
const _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _one = new THREE.Vector3(1, 1, 1), _up = new THREE.Vector3(0, 1, 0);
const hash = i => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

// Merges primitives into one vertex-coloured geometry. Each primitive keeps its own normals, so
// curved primitives (cylinders, lathes, cones, spheres) stay smooth and boxes stay crisp; flat
// themes get their faceted look from the material (flatShading).
// add(..., o): o.ao = [bottom, top] colour factor across the primitive's height, o.eave = factor for
// its top-most vertices, o.shade = (x, y, z) => factor. build() darkens everything near y = 0.
class VC {
  constructor(o = {}) { this.list = []; this.m = new THREE.Matrix4(); this.c = new THREE.Color(); this.ao = o.ao ?? 0.36; this.aoH = o.aoH ?? 2.6; this.rotY = 0; }
  add(geo, color, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, o) {
    _q.setFromEuler(_e.set(rx, ry, rz, 'YXZ'));   // roll, then pitch, then heading
    this.m.compose(_v.set(x, y, z), _q, _one);
    return this.addM(geo, color, this.m, o);
  }
  /** A bar from point a to point b ([x,y,z]); t = thickness (t2 = depth); side = [x,y,z] orients the box's t axis. */
  beam(a, b, t, color, o, round, t2, side) {
    _d.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const len = _d.length(); if (len < 1e-4) return this;
    _d.divideScalar(len);
    if (side) { _x.set(side[0], side[1], side[2]); _x.addScaledVector(_d, -_x.dot(_d)).normalize(); _z.crossVectors(_x, _d); this.m.makeBasis(_x, _d, _z); }
    else { _q.setFromUnitVectors(_up, _d); this.m.makeRotationFromQuaternion(_q); }
    this.m.setPosition((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    return this.addM(round ? cyl(t, t, len, round === true ? 6 : round) : box(t, len, t2 ?? t), color, this.m, o);
  }
  addM(geo, color, m, o) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.applyMatrix4(m);
    if (!g.attributes.normal) g.computeVertexNormals();
    const pos = g.attributes.position, n = pos.count, col = new Float32Array(n * 3);
    this.c.set(color);
    let y0 = Infinity, y1 = -Infinity;
    if (o && (o.ao || o.eave)) for (let i = 0; i < n; i++) { const y = pos.getY(i); if (y < y0) y0 = y; if (y > y1) y1 = y; }
    for (let i = 0; i < n; i++) {
      let f = 1;
      if (o) {
        const y = pos.getY(i);
        if (o.ao) f *= o.ao[0] + (o.ao[1] - o.ao[0]) * (y1 > y0 ? (y - y0) / (y1 - y0) : 1);
        if (o.eave && y > y1 - 0.02) f *= o.eave;
        if (o.shade) f *= o.shade(pos.getX(i), y, pos.getZ(i));
      }
      col[i * 3] = this.c.r * f; col[i * 3 + 1] = this.c.g * f; col[i * 3 + 2] = this.c.b * f;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    this.list.push(g);
    return this;
  }
  get empty() { return this.list.length === 0; }
  build() {
    const g = mergeGeometries(this.list, false);
    if (this.ao > 0) {
      const p = g.attributes.position, c = g.attributes.color;
      for (let i = 0; i < p.count; i++) { const f = 1 - this.ao * (1 - smoothstep(-0.2, this.aoH, p.getY(i))); c.setXYZ(i, c.getX(i) * f, c.getY(i) * f, c.getZ(i) * f); }
    }
    if (this.rotY) g.rotateY(this.rotY);
    g.computeBoundingSphere();
    return g;
  }
}

// Hand-built polygons (flat normals). Pass the outward normal so the winding is fixed up for you.
class Poly {
  constructor() { this.p = []; }
  tri(a, b, c, n) {
    if (n) {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      if ((uy * vz - uz * vy) * n[0] + (uz * vx - ux * vz) * n[1] + (ux * vy - uy * vx) * n[2] < 0) { const t = b; b = c; c = t; }
    }
    this.p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    return this;
  }
  quad(a, b, c, d, n) { this.tri(a, b, c, n); return this.tri(a, c, d, n); }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(this.p.length / 3 * 2), 2));
    g.computeVertexNormals();
    return g;
  }
}

const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const cyl = (rt, rb, h, n = 10, hs = 1, open = false) => new THREE.CylinderGeometry(rt, rb, h, n, hs, open);
const plane = (w, h) => new THREE.PlaneGeometry(w, h);
const V2 = (x, y) => new THREE.Vector2(x, y);
/** Box whose side walls get extra vertex rows at the given absolute heights (for baked AO gradients). */
function wallBox(wx, wz, rows) {
  const n = rows.length - 1, g = new THREE.BoxGeometry(wx, 1, wz, 1, n, 1), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, rows[Math.round((p.getY(i) + 0.5) * n)]);
  return g;
}
/** Solid ring (annulus with thickness) around the Y axis. */
const ringGeo = (r0, r1, y0, y1, n) => new THREE.LatheGeometry([V2(r0, y0), V2(r1, y0), V2(r1, y1), V2(r0, y1), V2(r0, y0)], n);
/** Gable roof slab, ridge along X: L long, S wide, ridge top at `top`, eave edge top at `ye`, thickness th. */
function gableRoofGeo(L, S, top, ye, th) {
  const P = new Poly(), x0 = -L / 2, x1 = L / 2;
  for (const s of [-1, 1]) {
    const z = s * S / 2;
    P.quad([x0, top, 0], [x1, top, 0], [x1, ye, z], [x0, ye, z], [0, 1, 0]);
    P.quad([x0, ye, z], [x1, ye, z], [x1, ye - th, z], [x0, ye - th, z], [0, 0, s]);
    P.quad([x0, ye - th, z], [x1, ye - th, z], [x1, top - th, 0], [x0, top - th, 0], [0, -1, 0]);
    for (const e of [-1, 1]) { const x = e * L / 2; P.quad([x, top, 0], [x, ye, z], [x, ye - th, z], [x, top - th, 0], [e, 0, 0]); }
  }
  return P.geo();
}
/** Hip roof slab over an L x S rectangle (L >= S), same pitch on all four sides. */
function hipRoofGeo(L, S, top, ye, th) {
  const P = new Poly(), hx = L / 2, hz = S / 2, rx = Math.max(0.001, hx - hz), lo = ye - th;
  const A = [-hx, ye, -hz], B = [hx, ye, -hz], C = [hx, ye, hz], D = [-hx, ye, hz], R0 = [-rx, top, 0], R1 = [rx, top, 0];
  const A2 = [-hx, lo, -hz], B2 = [hx, lo, -hz], C2 = [hx, lo, hz], D2 = [-hx, lo, hz];
  P.quad(D, C, R1, R0, [0, 1, 1]); P.quad(B, A, R0, R1, [0, 1, -1]); P.tri(C, B, R1, [1, 1, 0]); P.tri(A, D, R0, [-1, 1, 0]);
  P.quad(D, C, C2, D2, [0, 0, 1]); P.quad(A, B, B2, A2, [0, 0, -1]); P.quad(C, B, B2, C2, [1, 0, 0]); P.quad(A, D, D2, A2, [-1, 0, 0]);
  P.quad(A2, B2, C2, D2, [0, -1, 0]);
  return P.geo();
}
/** Square pyramid (flat faces) with base half-size h at y0 and apex at y1. */
function pyramidGeo(h, y0, y1) {
  const P = new Poly(), c = [[-h, -h], [h, -h], [h, h], [-h, h]];
  for (let i = 0; i < 4; i++) { const a = c[i], b = c[(i + 1) % 4]; P.tri([a[0], y0, a[1]], [b[0], y0, b[1]], [0, y1, 0], [(a[0] + b[0]) / 2, 0.5, (a[1] + b[1]) / 2]); }
  return P.geo();
}
/** Ribbed insulator (lathe), base at y = 0. */
function insulatorGeo(h, r, n = 5) {
  const m = Math.max(2, Math.round(h / 0.32)), pts = [V2(0.001, 0)];
  for (let i = 0; i < m; i++) { const y = (i + 0.15) * h / m; pts.push(V2(r * 0.42, y), V2(r, y + h / m * 0.3), V2(r * 0.42, y + h / m * 0.62)); }
  pts.push(V2(r * 0.42, h), V2(0.001, h));
  return new THREE.LatheGeometry(pts, n);
}

export function createProps(game, theme, mat) {
  const group = new THREE.Group(); group.name = 'props';
  const rng = mulberry32(4242);
  const targets = game.world.allTargets || game.world.targets, pads = game.world.allPads || game.world.pads;
  const seg = theme.flat ? 12 : 24;

  // shared special materials
  const vcMat = mat('#ffffff', { vc: true });
  const scorchedMat = mat('#a39a92', { vc: true });
  // vertex colours multiply the material colour, so the rubble tint is brightened to land near theme.rubble on average
  const rubbleMat = mat('#' + new THREE.Color(theme.rubble).multiplyScalar(2.6).getHexString(), { vc: true });
  const windowMat = new THREE.MeshBasicMaterial({ color: '#27323e', toneMapped: false, vertexColors: true });   // lit windows; variant B is baked in as a warmer, dimmer vertex tint (one draw call per building)
  const winTintB = (() => { const w = new THREE.Color(theme.window), b = w.clone().offsetHSL(-0.025, 0.05, -0.14);
    return new THREE.Color(Math.min(1, b.r / (w.r + 1e-3)), Math.min(1, b.g / (w.g + 1e-3)), Math.min(1, b.b / (w.b + 1e-3))); })();
  const windowMatB = new THREE.MeshBasicMaterial({ color: '#27323e', toneMapped: false });  // lit windows, warmer and dimmer
  const workMat = new THREE.MeshBasicMaterial({ color: '#8c8b84', toneMapped: false });     // always-on work lights
  const beaconMat = new THREE.MeshBasicMaterial({ color: '#ff3030', toneMapped: false });
  const padMat = new THREE.MeshBasicMaterial({ color: theme.pad, toneMapped: false }), padBase = new THREE.Color(theme.pad);
  const neonMat = new THREE.MeshBasicMaterial({ color: theme.neon ? '#3af0ff' : theme.window, toneMapped: false });
  const plantWindowMat = windowMat.clone(), plantWorkMat = workMat.clone();
  const power = createPower(game);
  const owned = [windowMat, windowMatB, workMat, beaconMat, padMat, neonMat, plantWindowMat, plantWorkMat];
  const winDay = new THREE.Color('#27323e'), winNight = new THREE.Color(theme.window);
  const winNightB = new THREE.Color(theme.window).offsetHSL(-0.025, 0.05, -0.14);
  const workDay = new THREE.Color(theme.neon ? '#5a5a78' : '#8c8b84'), workNight = new THREE.Color(theme.neon ? '#c8f6ff' : '#fff0d4');

  // palette helpers
  const nW = theme.walls.length, nR = theme.roofs.length;
  const tint = (c, dl = 0, dh = 0) => new THREE.Color(c).offsetHSL(dh, 0, dl);
  const mul = (c, k) => new THREE.Color(c).multiplyScalar(k);
  const glassC = theme.neon ? '#1c1830' : '#262c33';
  const metalC = theme.metal, darkMetal = mul(theme.metal, 0.55), blackC = mul(theme.metal, 0.22);
  const concC = theme.concrete, plinthC = mul(theme.concrete, 0.7), stepC = mul(theme.concrete, 0.85);

  const visuals = new Map();   // target.id -> visual state
  // lighthouse lamps (flash every few seconds) and their rotating beams
  const lighthouses = [], lighthouseLampMat = new THREE.MeshBasicMaterial({ color: '#fff4d8', toneMapped: false });
  const lighthouseBeamMat = createBeamMaterial(theme.neon ? '#bff6ff' : '#fff4d8', 900, 0.1);
  const lighthouseBeamGeo = (() => { const g = new THREE.ConeGeometry(16, 900, 16, 4, true); g.translate(0, -450, 0); g.rotateX(-HALF_PI); return g; })();
  owned.push(lighthouseLampMat, lighthouseBeamMat);
  const steamSources = [];     // { target, x, y, z }

  function glowSet(rotY = 0) {
    const s = { a: new VC({ ao: 0 }), w: new VC({ ao: 0 }), beacon: new VC({ ao: 0 }), neon: new VC({ ao: 0 }) };
    for (const k of ['a', 'w', 'beacon', 'neon']) s[k].rotY = rotY;
    s.b = { add: (geo, c, ...r) => s.a.add(geo, winTintB, ...r) };   // variant B windows share A's mesh
    s.parts = () => [[s.a, windowMat], [s.w, workMat], [s.beacon, beaconMat], [s.neon, neonMat]];
    return s;
  }

  function register(t, body, glowParts, opts = {}) {
    const g = new THREE.Group();
    g.position.copy(t.pos); g.rotation.y = t.dims.rotY || 0;
    const mesh = new THREE.Mesh(body.build(), vcMat); g.add(mesh);
    const glows = [];
    const atPlant = t.site === 'plant';     // the plant's own windows and work lights go dark on a mission power cut
    for (const [builder, material] of glowParts) if (!builder.empty) { const m = new THREE.Mesh(builder.build(), atPlant ? (material === windowMat ? plantWindowMat : material === workMat ? plantWorkMat : material) : material); g.add(m); glows.push(m); }
    group.add(g);
    visuals.set(t.id, { target: t, group: g, mesh, glows, state: 'ok', collapse: 0, tilt: (rng() - 0.5) * 0.25, tiltX: (rng() - 0.5) * 0.2, pulse: 0, squash: opts.squash ?? 0.28 });
  }

  // ---------- facade helpers ----------
  // A facade is { ry, cx, cz }: wall surface centre (cx, cz), facing direction ry (0 = +Z).
  // u runs along the wall, o is the outward offset from the wall surface.
  const fx = (f, u, o) => f.cx + u * Math.cos(f.ry) + o * Math.sin(f.ry);
  const fz = (f, u, o) => f.cz - u * Math.sin(f.ry) + o * Math.cos(f.ry);
  const fp = (f, u, o, y) => [fx(f, u, o), y, fz(f, u, o)];
  const pickLit = (G, lit) => (rng() < lit ? (rng() < 0.6 ? G.a : G.b) : null);
  /** Glass pane: into a lit glow builder or, when dark, into the body as dark glass. */
  function pane(b, G, lit, f, u, y, w, h, o = 0.1) {
    const tg = pickLit(G, lit);
    (tg || b).add(plane(w, h), tg ? '#ffffff' : glassC, fx(f, u, o), y, fz(f, u, o), 0, f.ry, 0);
  }
  function windowAt(b, G, lit, f, u, yc, ww, wh, frameC, o = {}) {
    b.add(box(ww + 0.26, wh + 0.36, 0.08), frameC, fx(f, u, 0.04), yc - 0.05, fz(f, u, 0.04), 0, f.ry, 0);
    pane(b, G, lit, f, u, yc, ww, wh);
    if (o.mullion !== false) {
      b.add(plane(0.08, wh), frameC, fx(f, u, 0.13), yc, fz(f, u, 0.13), 0, f.ry, 0);
      if (wh > 1.1) b.add(plane(ww, 0.07), frameC, fx(f, u, 0.13), yc + wh * 0.2, fz(f, u, 0.13), 0, f.ry, 0);
    }
    if (o.shutter) for (const s of [-1, 1]) b.add(plane(ww * 0.48, wh + 0.12), o.shutter, fx(f, u + s * (ww * 0.74 + 0.16), 0.06), yc, fz(f, u + s * (ww * 0.74 + 0.16), 0.06), 0, f.ry, 0);
  }
  function doorAt(b, f, u, y0, frameC, doorC, o = {}) {
    const dw = o.w ?? 1.0, dh = o.h ?? 2.1;
    b.add(box(dw + 0.3, dh + 0.18, 0.08), frameC, fx(f, u, 0.04), y0 + (dh + 0.18) / 2, fz(f, u, 0.04), 0, f.ry, 0);
    b.add(plane(dw, dh), doorC, fx(f, u, 0.1), y0 + dh / 2, fz(f, u, 0.1), 0, f.ry, 0);
    if (y0 > 0.15) b.add(box(dw + 0.7, y0 + 0.6, 0.75), stepC, fx(f, u, 0.38), (y0 - 0.6) / 2, fz(f, u, 0.38), 0, f.ry, 0);
    if (o.canopy) {
      const cy = y0 + dh + 0.42;
      b.add(box(dw + 1.1, 0.13, 1.15), o.canopy, fx(f, u, 0.58), cy, fz(f, u, 0.58), 0.2, f.ry, 0);
      for (const s of [-1, 1]) b.beam(fp(f, u + s * (dw / 2 + 0.35), 0.05, cy - 0.75), fp(f, u + s * (dw / 2 + 0.35), 0.95, cy - 0.12), 0.08, frameC);
    }
  }
  /** Roll-up door with horizontal slat lines. */
  function bigDoor(b, f, u, dw, dh, panelC, frameC) {
    b.add(box(dw + 0.5, dh + 0.35, 0.22), frameC, fx(f, u, 0.06), (dh + 0.35) / 2, fz(f, u, 0.06), 0, f.ry, 0);
    b.add(plane(dw, dh), panelC, fx(f, u, 0.19), dh / 2, fz(f, u, 0.19), 0, f.ry, 0);
    const lineC = mul(panelC, 0.7);
    for (let k = 1; k < 7; k++) b.add(plane(dw, 0.06), lineC, fx(f, u, 0.21), dh * k / 7, fz(f, u, 0.21), 0, f.ry, 0);
  }
  /** Louvred vent / opening. */
  function louvre(b, f, u, y, w, h, c, slats = 4) {
    b.add(plane(w, h), blackC, fx(f, u, 0.05), y, fz(f, u, 0.05), 0, f.ry, 0);
    for (let k = 0; k < slats; k++) b.add(plane(w, h / slats * 0.7), c, fx(f, u, 0.12), y - h / 2 + (k + 0.5) * h / slats, fz(f, u, 0.12), -0.55, f.ry, 0);
  }
  /** Railing along a polyline of [x, z] points at floor height y. */
  function railing(b, pts, y, c, step = 3, closed = true, h = 1.05) {
    const n = pts.length, segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const a = pts[i], q = pts[(i + 1) % n];
      b.beam([a[0], y + h, a[1]], [q[0], y + h, q[1]], 0.06, c);
      b.beam([a[0], y + h * 0.5, a[1]], [q[0], y + h * 0.5, q[1]], 0.04, c);
      const L = Math.hypot(q[0] - a[0], q[1] - a[1]), k = Math.max(1, Math.round(L / step));
      for (let j = 0; j < k; j++) { const s = j / k, x = a[0] + (q[0] - a[0]) * s, z = a[1] + (q[1] - a[1]) * s; b.add(box(0.07, h, 0.07), c, x, y + h / 2, z); }
    }
  }
  /** Circular railing (torus rails + posts) at radius r, floor height y. */
  function ringRail(b, r, y, c, posts = 16) {
    b.add(new THREE.TorusGeometry(r, 0.05, 3, seg + 8), c, 0, y + 1.05, 0, HALF_PI, 0, 0);
    b.add(new THREE.TorusGeometry(r, 0.035, 3, seg + 8), c, 0, y + 0.55, 0, HALF_PI, 0, 0);
    for (let k = 0; k < posts; k++) { const a = k / posts * TAU; b.add(box(0.07, 1.05, 0.07), c, Math.cos(a) * r, y + 0.52, Math.sin(a) * r); }
  }
  /** Ladder at polar angle a, from (r0, y0) to (r1, y1), facing outward; optional safety cage. */
  function ladder(b, a, r0, y0, r1, y1, c, o = {}) {
    const w = o.w ?? 0.55, step = o.step ?? 1.0, ca = Math.cos(a), sa = Math.sin(a);
    const P = (r, tt, y) => [ca * r - sa * tt, y, sa * r + ca * tt], rr = y => r0 + (r1 - r0) * (y - y0) / (y1 - y0);
    for (const s of [-1, 1]) b.beam(P(r0, s * w / 2, y0), P(r1, s * w / 2, y1), 0.07, c);
    for (let y = y0 + 0.5; y < y1 - 0.2; y += step) b.beam(P(rr(y), -w / 2, y), P(rr(y), w / 2, y), 0.05, c);
    if (o.cage) {
      const cw = w / 2 + 0.12, hoop = o.hoop ?? 2.2, ys = o.cageFrom ?? y0 + 2.6;
      let last = ys;
      for (let y = ys; y < y1 - 0.3; y += hoop) {
        const r = rr(y), R = r + 0.8;
        b.beam(P(r, -cw, y), P(R, -cw, y), 0.05, c); b.beam(P(R, -cw, y), P(R, cw, y), 0.05, c); b.beam(P(R, cw, y), P(r, cw, y), 0.05, c);
        last = y;
      }
      if (last > ys) for (const tt of [-cw, 0, cw]) b.beam(P(rr(ys) + 0.8, tt, ys), P(rr(last) + 0.8, tt, last), 0.04, c);
    }
  }
  /** Switch-back stair tower against facade f, centred at u0, from ground to height H. */
  function stairTower(b, f, u0, H, c, glowW) {
    const nF = Math.max(2, Math.round(H / 2.6)), hf = H / nF, run = 3.0, half = run / 2 + 0.75;
    const laneO = [1.05, 2.25];
    for (const s of [-1, 1]) for (const o of [0.45, 2.85]) b.beam(fp(f, u0 + s * half, o, -0.4), fp(f, u0 + s * half, o, H + 1.1), 0.16, c);
    for (let k = 0; k < nF; k++) {
      const dir = k % 2 ? -1 : 1, o = laneO[k % 2], y0 = k * hf, y1 = y0 + hf;
      const a = fp(f, u0 - dir * run / 2, o, y0 + 0.05), q = fp(f, u0 + dir * run / 2, o, y1 + 0.05);
      b.beam(a, q, 0.16, darkMetal, null, false, 1.1, [0, 1, 0]);   // slab: thin across the slope, 1.1 wide
      const ro = o + 0.55;
      b.beam(fp(f, u0 - dir * run / 2, ro, y0 + 1.05), fp(f, u0 + dir * run / 2, ro, y1 + 1.05), 0.05, c);
      b.add(box(1.5, 0.16, 2.6), darkMetal, fx(f, u0 + dir * (half - 0.7), 1.65), y1, fz(f, u0 + dir * (half - 0.7), 1.65), 0, f.ry, 0);
      if (glowW && k % 3 === 2) glowW.add(box(0.35, 0.14, 0.3), '#ffffff', fx(f, u0 + dir * (half - 0.7), 2.6), y1 + 2.0, fz(f, u0 + dir * (half - 0.7), 2.6));
    }
    railing(b, [[fx(f, u0 - half, 2.95), fz(f, u0 - half, 2.95)], [fx(f, u0 + half, 2.95), fz(f, u0 + half, 2.95)]], H, c, 1.6, false);
  }

  // ---------- builders per kind ----------
  const build = {
    house(t) {
      const { w, d, h: H, roofH: RH, wall, roof } = t.dims;
      const swap = d > w, L = Math.max(w, d), S = Math.min(w, d), R = t.radius - 0.12;
      const b = new VC(), G = glowSet(swap ? HALF_PI : 0); b.rotY = swap ? HALF_PI : 0;
      const oh = 0.42, hw = L / 2 - oh, hd = S / 2 - oh;
      const wallC = tint(theme.walls[wall % nW], (rng() - 0.5) * 0.07, (rng() - 0.5) * 0.015);
      const roofC = tint(theme.roofs[roof % nR], (rng() - 0.5) * 0.06);
      const trimC = rng() < 0.55 ? tint(theme.white, 0.03) : mul(theme.roofs[(roof + 2) % nR], 0.75);
      const doorC = mul(theme.roofs[(roof + 1) % nR], 0.62), gutC = mul(theme.metal, 0.75);
      const shutC = rng() < 0.3 ? mul(theme.roofs[(roof + 3) % nR], 0.85) : null;
      const hip = rng() < 0.3, lit = rng() < 0.2 ? 0 : 0.25 + rng() * 0.45;
      const th = 0.24, top = H + RH - 0.2, Lr = L - 0.25, Sr = S - 0.25;
      const ye = top - (top - H - th) * (Sr / 2) / hd, k = (top - ye) / (Sr / 2), rx = hip ? Math.max(0, Lr / 2 - Sr / 2) : Lr;
      const roofY = (x, z) => top - k * Math.max(Math.abs(z), Math.abs(x) - rx);
      const front = { ry: 0, cx: 0, cz: hd }, back = { ry: Math.PI, cx: 0, cz: -hd }, endR = { ry: HALF_PI, cx: hw, cz: 0 }, endL = { ry: -HALF_PI, cx: -hw, cz: 0 };

      // body: plinth, walls (AO rows), gable ends
      b.add(box(2 * hw + 0.14, 2.35, 2 * hd + 0.14), plinthC, 0, -0.42, 0);
      b.add(wallBox(2 * hw, 2 * hd, [0.7, 2.3, H - 0.8, H]), wallC, 0, 0, 0, 0, 0, 0, { eave: 0.7 });
      if (!hip) {
        const P = new Poly(), gc = rng() < 0.3 ? tint(trimC, -0.08) : wallC;
        for (const e of [-1, 1]) P.tri([e * hw, H, -hd], [e * hw, H, hd], [e * hw, top - th, 0], [e, 0, 0]);
        b.add(P.geo(), gc, 0, 0, 0, 0, 0, 0, { ao: [0.92, 0.7] });
      }
      // roof, ridge, bargeboards, gutters, downpipes
      b.add(hip ? hipRoofGeo(Lr, Sr, top, ye, th) : gableRoofGeo(Lr, Sr, top, ye, th), roofC, 0, 0, 0, 0, 0, 0, { ao: [0.82, 1.05] });
      const ridgeL = hip ? 2 * rx : Lr + 0.06;
      if (ridgeL > 0.4) b.add(box(ridgeL, 0.3, 0.3), mul(roofC, 0.78), 0, top + 0.02, 0, Math.PI / 4, 0, 0);
      if (!hip) {
        const P = new Poly();
        for (const e of [-1, 1]) for (const s of [-1, 1]) { const x = e * (Lr / 2 + 0.03), z = s * Sr / 2; P.quad([x, top + 0.05, 0], [x, ye + 0.05, z], [x, ye - 0.32, z], [x, top - 0.32, 0], [e, 0, 0]); }
        b.add(P.geo(), trimC);
      }
      for (const s of [-1, 1]) {
        b.add(box(Lr - 0.1, 0.15, 0.17), gutC, 0, ye - th - 0.04, s * (Sr / 2 + 0.07));
        const px = (rng() < 0.5 ? -1 : 1) * (hw - 0.25);
        b.add(box(0.11, ye - th, 0.11), gutC, px, (ye - th) / 2 - 0.1, s * (hd + 0.1));
      }
      // chimney
      if (rng() < 0.75) {
        const cx = (rng() < 0.5 ? -1 : 1) * (hip ? Math.min(rx, Lr * 0.22) : Lr * (0.16 + rng() * 0.16)), cz = (rng() < 0.5 ? -1 : 1) * Sr * (0.05 + rng() * 0.08);
        const yb = roofY(Math.abs(cx) + 0.45, Math.abs(cz) + 0.35) - 0.25, yt = Math.max(yb + 1.0, H + RH - 0.45);
        const chC = rng() < 0.5 ? tint(theme.roofs[(roof + 1) % nR], 0.05) : tint(wallC, -0.08);
        b.add(box(0.85, yt - yb, 0.7), chC, cx, (yt + yb) / 2, cz);
        b.add(box(1.05, 0.16, 0.9), stepC, cx, yt + 0.08, cz);
        b.add(cyl(0.13, 0.15, 0.42, 6), blackC, cx + 0.18, yt + 0.37, cz);
      }

      // extensions: rear lean-to / rear garage / front porch
      const fitDepth = (ax, zIn) => Math.sqrt(Math.max(0, R * R - ax * ax)) - zIn;
      const roll = rng();
      let ext = null, porchBox = false;
      if (roll < 0.45) {
        const garage = roll < 0.16, eL = garage ? 3.7 : Math.min(6, Math.max(3.2, 2 * hw * 0.45));
        let ex = (rng() < 0.5 ? -1 : 1) * Math.max(0, hw - eL / 2 - 0.2), dep = fitDepth(Math.abs(ex) + eL / 2 + 0.25, hd) - 0.15;
        if (dep < 2.5) { ex = 0; dep = fitDepth(eL / 2 + 0.25, hd) - 0.15; }
        dep = Math.min(dep, garage ? 4.0 : 3.4);
        if (dep >= 1.8) {
          const eh = garage ? 2.8 : Math.min(2.9, H - 2.3), zc = -(hd + dep / 2), ef = { ry: Math.PI, cx: ex, cz: -(hd + dep) };
          b.add(box(eL + 0.12, 2.35, dep + 0.12), plinthC, ex, -0.42, zc);
          b.add(wallBox(eL, dep, [0.7, 1.9, eh - 0.4, eh]), garage ? tint(wallC, -0.05) : wallC, ex, 0, zc, 0, 0, 0, { eave: 0.75 });
          if (garage) {
            b.add(box(eL + 0.3, 0.3, dep + 0.25), mul(concC, 0.8), ex, eh + 0.15, zc - 0.08);
            bigDoor(b, ef, 0, 2.6, 2.15, tint(theme.metal, 0.06), trimC);
          } else {
            const hi = eh + 1.0, lo = eh + 0.05, run = dep + 0.3, ang = Math.atan2(hi - lo, run), len = Math.hypot(hi - lo, run);
            b.add(box(eL + 0.35, 0.16, len), roofC, ex, (hi + lo) / 2 + 0.08, -(hd + run / 2), -ang, 0, 0, { ao: [0.85, 1] });
            if (eL > 4.2 && rng() < 0.5) { doorAt(b, ef, eL * 0.22, 0.6, trimC, doorC); windowAt(b, G, lit, ef, -eL * 0.22, 1.85, 0.9, 1.0, trimC, { mullion: false }); }
            else windowAt(b, G, lit, ef, 0, 1.85, 1.2, 1.1, trimC);
          }
          ext = { x0: ex - eL / 2 - 0.75, x1: ex + eL / 2 + 0.75 };
        }
      } else if (roll < 0.6) porchBox = true;

      // windows and doors
      const ww = 1.05 + rng() * 0.3, two = H >= 7, gY = two ? 1.95 : Math.min(2.35, H * 0.42), uY = H - 1.5;
      const nL = Math.max(2, Math.round(2 * hw / 3.1)), slot = i => -hw + (i + 0.5) * (2 * hw / nL);
      const doorI = nL % 2 ? (nL - 1) / 2 : (rng() < 0.5 ? nL / 2 - 1 : nL / 2);
      for (const f of [front, back]) for (let i = 0; i < nL; i++) {
        const u = slot(i), x = fx(f, u, 0);
        if (f === front && i === doorI) {
          const pw = 2.5, pd = 1.9, ph = 2.75;
          if (porchBox && Math.hypot(Math.abs(u) + pw / 2 + 0.3, hd + pd + 0.3) <= R) {
            const zc = hd + pd / 2, pf = { ry: 0, cx: u, cz: hd + pd };
            b.add(box(pw + 0.1, 2.35, pd + 0.1), plinthC, u, -0.42, zc);
            b.add(wallBox(pw, pd, [0.7, 1.5, ph - 0.3, ph]), wallC, u, 0, zc, 0, 0, 0, { eave: 0.78 });
            b.add(gableRoofGeo(pd + 0.45, pw + 0.45, ph + 1.0, ph - 0.05, 0.16), roofC, u, 0, hd + (pd + 0.45) / 2 - 0.02, 0, HALF_PI, 0, { ao: [0.85, 1] });
            const P = new Poly(); P.tri([u - pw / 2, ph, hd + pd], [u + pw / 2, ph, hd + pd], [u, ph + 0.84, hd + pd], [0, 0, 1]);
            b.add(P.geo(), wallC);
            doorAt(b, pf, 0, 0.6, trimC, doorC);
            for (const s of [-1, 1]) windowAt(b, G, lit * 0.6, { ry: s * HALF_PI, cx: u + s * pw / 2, cz: zc }, 0, 1.95, 0.55, 0.75, trimC, { mullion: false });
          } else doorAt(b, f, u, 0.6, trimC, doorC, { canopy: rng() < 0.55 ? roofC : null });
        } else if (!(f === back && ext && x > ext.x0 && x < ext.x1)) windowAt(b, G, lit, f, u, gY, ww, 1.35, trimC, { shutter: shutC });
        if (two) windowAt(b, G, lit, f, u, uY, ww, 1.2, trimC, { shutter: shutC });
      }
      const nE = 2 * hd > 8.4 ? 2 : 1, eslot = i => -hd + (i + 0.5) * (2 * hd / nE);
      const sideDoor = rng() < 0.3 ? (rng() < 0.5 ? endL : endR) : null;
      for (const f of [endL, endR]) {
        for (let i = 0; i < nE; i++) {
          if (f === sideDoor && i === nE - 1) doorAt(b, f, eslot(i), 0.6, trimC, doorC);
          else windowAt(b, G, lit, f, eslot(i), gY, ww * 0.9, 1.3, trimC, { shutter: shutC });
          if (two) windowAt(b, G, lit, f, eslot(i), uY, ww * 0.9, 1.15, trimC, { shutter: shutC });
        }
        if (!hip && RH >= 3.9) windowAt(b, G, lit * 0.6, f, 0, H + (top - th - H) * 0.33, 0.75, 0.8, trimC, { mullion: false });
      }
      // dormers
      if (!hip && RH >= 4.3 && rng() < 0.5) {
        const nd = hw > 5.2 ? 2 : 1, s = porchBox ? -1 : 1, dw = 1.7;
        for (let j = 0; j < nd; j++) {
          const du = nd === 1 ? 0 : (j ? 1 : -1) * hw * 0.45, zf = hd * 0.62, yf = roofY(0, zf) - 0.1, yt = yf + 1.55;
          const zb = (top - yt - 0.85) / k, dd = zf - zb;
          if (dd < 0.7) continue;
          b.add(box(dw, yt - yf + 0.6, dd), wallC, du, (yt + yf - 0.6) / 2, s * (zf - dd / 2), 0, 0, 0, { eave: 0.75 });
          b.add(gableRoofGeo(dd + 0.35, dw + 0.4, yt + 0.7, yt - 0.04, 0.14), roofC, du, 0, s * (zf - dd / 2 + 0.175), 0, HALF_PI, 0);
          const P = new Poly(); P.tri([du - dw / 2, yt, s * zf], [du + dw / 2, yt, s * zf], [du, yt + 0.56, s * zf], [0, 0, s]);
          b.add(P.geo(), wallC);
          windowAt(b, G, lit, { ry: s > 0 ? 0 : Math.PI, cx: du, cz: s * zf }, 0, (yf + yt) / 2 + 0.05, 1.0, 0.95, trimC, { mullion: false });
        }
      }
      register(t, b, G.parts());
    },

    church(t) {
      const b = new VC(), G = glowSet();
      const wallC = tint(theme.walls[0], -0.03), stoneC = tint(theme.concrete, 0.02), roofC = theme.roofs[0], trimC = tint(theme.white, 0.02), doorC = mul(theme.roofs[1 % nR], 0.6);
      const NW = 5.5, NZ0 = -7.8, NZ1 = 12, NH = 10, NL = NZ1 - NZ0, ncz = (NZ0 + NZ1) / 2;
      // nave
      b.add(box(2 * NW + 0.24, 2.6, NL + 0.24), plinthC, 0, -0.5, ncz);
      b.add(wallBox(2 * NW, NL, [0.8, 2.6, NH - 1.0, NH]), wallC, 0, 0, ncz, 0, 0, 0, { eave: 0.7 });
      const RT = NH + 5.6, th = 0.3, Sr = 2 * NW + 1.0, ye = RT - (RT - NH - th) * (Sr / 2) / NW;
      b.add(gableRoofGeo(NL + 0.8, Sr, RT, ye, th), roofC, 0, 0, ncz, 0, HALF_PI, 0, { ao: [0.84, 1.05] });
      b.add(box(0.34, 0.34, NL + 0.8), mul(roofC, 0.78), 0, RT + 0.02, ncz, 0, 0, Math.PI / 4);
      let P = new Poly();
      for (const e of [-1, 1]) P.tri([-NW, NH, e > 0 ? NZ1 : NZ0], [NW, NH, e > 0 ? NZ1 : NZ0], [0, RT - th, e > 0 ? NZ1 : NZ0], [0, 0, e]);
      b.add(P.geo(), wallC, 0, 0, 0, 0, 0, 0, { ao: [0.95, 0.75] });
      for (const s of [-1, 1]) b.add(box(0.17, 0.15, NL + 0.6), darkMetal, s * (Sr / 2 + 0.07), ye - th - 0.04, ncz);
      // buttresses and tall windows
      const butZ = [-7.3, -2.6, 2.4, 7.2, 11.6], winZ = [-4.95, -0.1, 4.8, 9.4];
      for (const s of [-1, 1]) {
        for (const z of butZ) {
          b.add(box(1.15, 7.4, 0.9), stoneC, s * (NW + 0.57), 2.9, z);
          b.add(box(0.75, 2.0, 0.75), stoneC, s * (NW + 0.37), 7.4, z);
          b.add(box(1.2, 0.25, 0.95), mul(stoneC, 0.85), s * (NW + 0.6), 6.65, z, 0, 0, -s * 0.55);
        }
        winZ.forEach((z, i) => {
          const f = { ry: s * HALF_PI, cx: s * NW, cz: z };
          if (s > 0 && i === 1) return;   // porch door bay
          b.add(box(1.45, 4.6, 0.1), stoneC, fx(f, 0, 0.05), 5.2, fz(f, 0, 0.05), 0, f.ry, 0);
          b.add(box(1.04, 1.04, 0.1), stoneC, fx(f, 0, 0.05), 7.5, fz(f, 0, 0.05), 0, f.ry, Math.PI / 4);
          const tg = pickLit(G, 0.85), dst = tg || b, gc = tg ? '#ffffff' : glassC;
          dst.add(plane(0.95, 4.0), gc, fx(f, 0, 0.12), 5.2, fz(f, 0, 0.12), 0, f.ry, 0);
          dst.add(plane(0.67, 0.67), gc, fx(f, 0, 0.12), 7.2, fz(f, 0, 0.12), 0, f.ry, Math.PI / 4);
          b.add(plane(0.07, 4.0), stoneC, fx(f, 0, 0.15), 5.2, fz(f, 0, 0.15), 0, f.ry, 0);
        });
      }
      // apse with small windows, round gable window
      const apN = Math.max(6, seg / 2);
      b.add(new THREE.CylinderGeometry(3.6, 3.6, 8.8, apN, 3, true, -HALF_PI, Math.PI), wallC, 0, 2.6, NZ1, 0, 0, 0, { eave: 0.78 });
      b.add(new THREE.ConeGeometry(3.85, 2.8, apN, 1, false, -HALF_PI, Math.PI), roofC, 0, 8.4, NZ1);
      for (const a of [-0.75, 0, 0.75]) {
        const f = { ry: a, cx: Math.sin(a) * 3.6, cz: NZ1 + Math.cos(a) * 3.6 };
        b.add(box(0.85, 2.7, 0.1), stoneC, fx(f, 0, 0.03), 4.0, fz(f, 0, 0.03), 0, a, 0);
        pane(b, G, 0.8, f, 0, 4.0, 0.5, 2.3, 0.1);
      }
      b.add(new THREE.TorusGeometry(1.45, 0.16, 4, 16), stoneC, 0, NH + 2.1, NZ1 + 0.08);
      { const tg = pickLit(G, 0.8); (tg || b).add(new THREE.CircleGeometry(1.4, 16), tg ? '#ffffff' : glassC, 0, NH + 2.1, NZ1 + 0.06); }
      // side porch with door
      { const zp = winZ[1], pd = 2.4, pw = 3.0, ph = 3.4, pc = NW + pd / 2;
        b.add(box(pd + 0.1, 2.6, pw + 0.1), plinthC, pc, -0.5, zp);
        b.add(wallBox(pd, pw, [0.8, 1.6, ph - 0.3, ph]), wallC, pc, 0, zp, 0, 0, 0, { eave: 0.75 });
        b.add(gableRoofGeo(pd + 0.45, pw + 0.5, ph + 1.3, ph - 0.05, 0.18), roofC, NW + (pd + 0.45) / 2 - 0.05, 0, zp, 0, 0, 0, { ao: [0.85, 1] });
        P = new Poly(); P.tri([NW + pd, ph, zp - pw / 2], [NW + pd, ph, zp + pw / 2], [NW + pd, ph + 1.1, zp], [1, 0, 0]); b.add(P.geo(), wallC);
        doorAt(b, { ry: HALF_PI, cx: NW + pd, cz: zp }, 0, 0.8, stoneC, doorC, { w: 1.3, h: 2.3 }); }
      // tower: body, string courses, belfry with louvres, spire, plain finial
      const TW = 3.2, TZ = -11.0;
      b.add(box(2 * TW + 0.3, 2.6, 2 * TW + 0.3), plinthC, 0, -0.5, TZ);
      b.add(wallBox(2 * TW, 2 * TW, [0.8, 2.6, 20.2, 21]), wallC, 0, 0, TZ, 0, 0, 0, { eave: 0.8 });
      b.add(box(2 * TW + 0.3, 0.35, 2 * TW + 0.3), stoneC, 0, 10.6, TZ);
      b.add(box(2 * TW + 0.45, 0.5, 2 * TW + 0.45), stoneC, 0, 21.1, TZ);
      b.add(wallBox(2 * TW - 0.4, 2 * TW - 0.4, [21.3, 22.2, 25.5, 26]), wallC, 0, 0, TZ, 0, 0, 0, { eave: 0.75 });
      b.add(box(2 * TW + 0.3, 0.45, 2 * TW + 0.3), stoneC, 0, 26.15, TZ);
      b.add(pyramidGeo(TW + 0.05, 26.35, 33.0), roofC, 0, 0, TZ, 0, 0, 0, { ao: [0.8, 1.05] });
      b.add(cyl(0.07, 0.12, 1.0, 6), darkMetal, 0, 33.4, TZ);
      b.add(new THREE.SphereGeometry(0.22, 8, 6), darkMetal, 0, 33.55, TZ);
      for (let i = 0; i < 4; i++) {
        const a = i * HALF_PI, f = { ry: a, cx: Math.sin(a) * (TW - 0.2), cz: TZ + Math.cos(a) * (TW - 0.2) };
        louvre(b, f, 0, 23.6, 1.5, 2.6, tint(theme.metal, 0.05), 5);
        b.add(box(1.9, 0.3, 0.12), stoneC, fx(f, 0, 0.06), 25.0, fz(f, 0, 0.06), 0, a, 0);
        const ft = { ry: a, cx: Math.sin(a) * TW, cz: TZ + Math.cos(a) * TW };
        if (i !== 0) for (const y of [7.2, 15.4]) { b.add(box(0.75, 1.9, 0.1), stoneC, fx(ft, 0, 0.04), y, fz(ft, 0, 0.04), 0, a, 0); pane(b, G, 0.3, ft, 0, y, 0.42, 1.55); }
        else pane(b, G, 0.3, ft, 0, 17.5, 0.42, 1.55);
      }
      { const f = { ry: Math.PI, cx: 0, cz: TZ - TW };
        doorAt(b, f, 0, 0.8, stoneC, doorC, { w: 1.6, h: 2.8 });
        b.add(box(1.15, 1.15, 0.1), stoneC, fx(f, 0, 0.04), 3.9, fz(f, 0, 0.04), 0, Math.PI, Math.PI / 4);
        b.add(box(2.4, 0.16, 1.1), roofC, fx(f, 0, 0.6), 4.25, fz(f, 0, 0.6), 0.22, Math.PI, 0);
        b.add(box(2.6, 0.5, 1.1), stepC, fx(f, 0, 0.85), 0.0, fz(f, 0, 0.85), 0, Math.PI, 0); }
      G.w.add(box(0.3, 0.2, 0.25), '#ffffff', 0, 4.0, TZ - TW - 0.25);
      register(t, b, G.parts(), { squash: 0.22 });
    },

    watertower(t) {
      const b = new VC(), G = glowSet(), tankC = tint(theme.metal, 0.04), mC = theme.metal, dC = mul(theme.metal, 0.72);
      const rL = y => 5.0 - (y / 18.3) * 1.1, legs = [0, 1, 2, 3].map(k => k * HALF_PI + Math.PI / 4);
      const P = (a, y) => [Math.cos(a) * rL(y), y, Math.sin(a) * rL(y)];
      for (const a of legs) {
        b.add(box(1.4, 1.7, 1.4), mul(concC, 0.85), Math.cos(a) * 5.05, -0.5, Math.sin(a) * 5.05);
        b.beam(P(a, -0.5), P(a, 18.4), 0.36, mC, null, true);
      }
      const lv = [0.6, 6.4, 12.3, 18.0];
      for (let i = 0; i < 4; i++) {
        const a0 = legs[i], a1 = legs[(i + 1) % 4];
        for (let l = 1; l < lv.length; l++) b.beam(P(a0, lv[l]), P(a1, lv[l]), 0.2, mC);
        for (let l = 0; l < lv.length - 1; l++) { b.beam(P(a0, lv[l]), P(a1, lv[l + 1]), 0.09, dC); b.beam(P(a1, lv[l]), P(a0, lv[l + 1]), 0.09, dC); }
      }
      b.add(cyl(0.55, 0.55, 18.8, 8), dC, 0, 9.0, 0);
      b.add(box(2.2, 2.2, 1.8), mul(concC, 0.9), 0, 0.6, 0);
      const tankShade = (x, y, z) => { const c = Math.round((Math.atan2(z, x) / TAU + 0.5) * seg) % seg; return (0.9 + 0.12 * hash(c * 3.1 + 7)) * (0.82 + 0.18 * smoothstep(18.6, 21.5, y)); };
      b.add(cyl(5.6, 1.5, 1.3, seg), dC, 0, 17.95, 0);
      b.add(cyl(5.6, 5.6, 7.4, seg, 4), tankC, 0, 22.3, 0, 0, 0, 0, { shade: tankShade });
      b.add(cyl(5.67, 5.67, 0.55, seg), theme.accent, 0, 24.9, 0);
      b.add(cyl(0.38, 5.85, 2.3, seg), mul(tankC, 0.85), 0, 27.15, 0);
      b.add(cyl(0.3, 0.4, 0.5, 8), dC, 0, 28.5, 0);
      b.add(cyl(0.55, 0.55, 0.16, 8), dC, 0, 28.84, 0);
      b.add(ringGeo(5.3, 6.9, 18.3, 18.55, seg), dC);
      ringRail(b, 6.8, 18.55, mC, 16);
      ladder(b, legs[0], 6.25, -0.2, 6.1, 19.6, mC, { cage: true, cageFrom: 3.0 });
      for (const y of [3.5, 8.5, 13.5]) b.beam(P(legs[0], y), [Math.cos(legs[0]) * 6.2, y, Math.sin(legs[0]) * 6.2], 0.1, dC);
      ladder(b, 0.7, 5.75, 18.6, 5.75, 26.2, mC, { w: 0.45 });
      ladder(b, 0.7, 5.95, 26.2, 1.2, 27.9, mC, { w: 0.45, step: 0.8 });
      G.beacon.add(new THREE.IcosahedronGeometry(0.35, 0), '#ffffff', 0, 29.05, 0);
      G.w.add(box(0.4, 0.2, 0.3), '#ffffff', 6.0, 20.6, 0.8);
      register(t, b, G.parts(), { squash: 0.18 });
    },

    coolingtower(t) {
      const b = new VC({ aoH: 5 }), G = glowSet(), HT = t.height, n = seg + 4;
      const ys = 7.2, yT = HT * 0.74, a = 18.6, rb = 29.4, bq = (yT - ys) / Math.sqrt((rb / a) ** 2 - 1);
      const rAt = y => a * Math.sqrt(1 + ((y - yT) / bq) ** 2), rT = rAt(HT);
      const shellC = tint(concC, 0.02), seed = rng() * 100;
      const shade = (x, y, z) => {
        const c = Math.round((Math.atan2(z, x) / TAU + 0.5) * n) % n;
        let f = 1 - (0.08 + 0.1 * smoothstep(HT * 0.25, HT, y)) * hash(c + seed) - 0.05 * hash(c * 2.3 + seed + 9);
        f *= 0.74 + 0.26 * smoothstep(ys, ys + 16, y);
        f *= 1 - 0.3 * smoothstep(HT - 18, HT, y);
        return f;
      };
      // shell
      const prof = []; for (let i = 0; i <= 30; i++) { const y = ys + (HT - ys) * i / 30; prof.push(V2(rAt(y), y)); }
      b.add(new THREE.LatheGeometry(prof, n), shellC, 0, 0, 0, 0, 0, 0, { shade });
      // painted band near the top
      { const p = []; for (let i = 0; i <= 2; i++) { const y = HT - 8 + i * 1.6; p.push(V2(rAt(y) + 0.12, y)); } b.add(new THREE.LatheGeometry(p, n), theme.accent, 0, 0, 0, 0, 0, 0, { shade: (x, y, z) => 0.95 }); }
      // inner wall at the top + dark well
      { const p = []; for (let i = 0; i <= 4; i++) { const y = HT - 16 * i / 4; p.push(V2(rAt(y) - 0.35, y)); } b.add(new THREE.LatheGeometry(p, n), mul(concC, 0.42)); }
      const well = new THREE.CircleGeometry(rAt(HT - 16), n); well.rotateX(-HALF_PI);
      b.add(well, mul(concC, 0.16), 0, HT - 16, 0);
      // rim lip, walkway + railing
      b.add(ringGeo(rT - 0.4, rT + 0.35, HT - 0.7, HT, n), mul(concC, 0.8));
      b.add(ringGeo(rAt(HT - 2.6) - 0.05, rT + 1.5, HT - 2.75, HT - 2.5, n), darkMetal);
      ringRail(b, rT + 1.4, HT - 2.5, metalC, 28);
      // base: ring beam, diagonal legs, dark open inlet, basin kerb
      b.add(ringGeo(rb - 0.7, rb + 0.25, ys - 0.7, ys + 0.3, n), mul(concC, 0.86));
      const NL = theme.flat ? 18 : 26, dl = Math.PI / NL;
      for (let i = 0; i < NL; i++) {
        const a0 = i * 2 * dl, r0 = rb - 0.15, r1 = rb - 0.25;
        for (const s of [-1, 1]) b.beam([Math.cos(a0 + s * dl) * r0, -1.0, Math.sin(a0 + s * dl) * r0], [Math.cos(a0) * r1, ys - 0.5, Math.sin(a0) * r1], 0.7, mul(concC, 0.9));
      }
      b.add(cyl(rb - 2.2, rb - 2.2, ys + 1.5, n, 1, true), mul(concC, 0.12), 0, (ys + 1.5) / 2 - 1.0, 0);
      const pond = new THREE.CircleGeometry(rb - 0.4, n); pond.rotateX(-HALF_PI);
      b.add(pond, mul(concC, 0.2), 0, 0.15, 0);
      b.add(ringGeo(rb - 0.6, rb + 0.45, -1.0, 0.45, n), mul(concC, 0.75));
      // ladder with cage from a landing up to the rim walkway
      const aL = 2.2 + rng() * 0.6, ca = Math.cos(aL), sa = Math.sin(aL);
      const yl0 = 12, yl1 = HT - 2.5, LS = 16, Pp = (o, tt, y) => { const r = rAt(y) + o; return [ca * r - sa * tt, y, sa * r + ca * tt]; };
      for (let i = 0; i < LS; i++) {
        const y0 = yl0 + (yl1 - yl0) * i / LS, y1 = yl0 + (yl1 - yl0) * (i + 1) / LS;
        for (const s of [-1, 1]) { b.beam(Pp(0.6, s * 0.3, y0), Pp(0.6, s * 0.3, y1), 0.08, metalC); b.beam(Pp(1.45, s * 0.45, y0), Pp(1.45, s * 0.45, y1), 0.05, metalC); }
        b.beam(Pp(1.6, 0, y0), Pp(1.6, 0, y1), 0.05, metalC);
        for (let r = 0; r < 3; r++) { const y = y0 + (y1 - y0) * (r + 0.5) / 3; b.beam(Pp(0.6, -0.3, y), Pp(0.6, 0.3, y), 0.05, metalC); }
        const yh = y0; b.beam(Pp(0.55, -0.48, yh), Pp(1.6, -0.48, yh), 0.05, metalC); b.beam(Pp(1.6, -0.48, yh), Pp(1.6, 0.48, yh), 0.05, metalC); b.beam(Pp(1.6, 0.48, yh), Pp(0.55, 0.48, yh), 0.05, metalC);
      }
      { const r = rAt(yl0) + 1.0; b.add(box(2.4, 0.2, 2.0), darkMetal, ca * r, yl0 - 0.1, sa * r, 0, -aL, 0); }
      for (let k = 0; k < 4; k++) G.beacon.add(new THREE.IcosahedronGeometry(1.0, 0), '#ffffff', Math.cos(k * HALF_PI + 0.4) * (rT + 0.1), HT + 0.6, Math.sin(k * HALF_PI + 0.4) * (rT + 0.1));
      for (let k = 0; k < 6; k++) { const a2 = k / 6 * TAU + 0.2; G.w.add(box(0.6, 0.3, 0.4), '#ffffff', Math.cos(a2) * (rb - 0.4), ys - 1.1, Math.sin(a2) * (rb - 0.4), 0, -a2, 0); }
      register(t, b, G.parts(), { squash: 0.3 });
      steamSources.push({ target: t, x: t.pos.x, y: t.pos.y + HT, z: t.pos.z });
    },

    hall(t) {
      const { w, h, d } = t.dims, b = new VC(), G = glowSet();
      const W = w - 1.4, D = d - 1.4, HW = h - 3.4;
      const whiteC = tint(theme.white, -0.02), lowC = tint(concC, -0.03), pilC = mul(concC, 0.9), mC = metalC;
      b.add(box(W + 0.3, 2.8, D + 0.3), plinthC, 0, -0.4, 0);
      b.add(wallBox(W + 0.12, D + 0.12, [1.0, 2.8, 7.2]), lowC, 0, 0, 0);
      b.add(wallBox(W, D, [7.2, 12, HW - 1.0, HW]), whiteC, 0, 0, 0, 0, 0, 0, { eave: 0.85 });
      for (const y of [10.2, 13.55, 16.85]) b.add(box(W + 0.16, 0.14, D + 0.16), y === 10.2 ? mul(whiteC, 0.85) : pilC, 0, y, 0);
      b.add(box(W + 0.18, 0.7, D + 0.18), theme.accent, 0, HW - 1.6, 0);
      b.add(box(W - 0.2, 0.3, D - 0.2), mul(theme.metal, 0.6), 0, HW + 0.05, 0);
      // parapet + roof edge railing
      for (const s of [-1, 1]) { b.add(box(W + 0.2, 0.6, 0.35), pilC, 0, HW + 0.3, s * (D / 2 - 0.07)); b.add(box(0.35, 0.6, D), pilC, s * (W / 2 - 0.07), HW + 0.3, 0); }
      railing(b, [[-W / 2 + 0.3, -D / 2 + 0.3], [W / 2 - 0.3, -D / 2 + 0.3], [W / 2 - 0.3, D / 2 - 0.3], [-W / 2 + 0.3, D / 2 - 0.3]], HW + 0.2, mC, 6);
      // pilasters + window strips
      const nB = 12, bay = W / nB;
      for (const s of [-1, 1]) {
        const f = { ry: s > 0 ? 0 : Math.PI, cx: 0, cz: s * D / 2 };
        for (let i = 0; i <= nB; i++) b.add(box(0.55, HW - 1.0, 0.4), pilC, -W / 2 + i * bay, (HW + 1.0) / 2, s * (D / 2 + 0.2));
        for (let i = 0; i < nB; i++) { const u = -W / 2 + (i + 0.5) * bay; pane(b, G, 0.55, f, u, 15.2, bay - 0.9, 2.9); b.add(plane(0.12, 2.9), pilC, fx(f, u, 0.14), 15.2, fz(f, u, 0.14), 0, f.ry, 0); }
        const fe = { ry: s * HALF_PI, cx: s * W / 2, cz: 0 }, eb = D / 5;
        for (let j = 1; j < 5; j++) b.add(box(0.4, HW - 1.0, 0.55), pilC, s * (W / 2 + 0.2), (HW + 1.0) / 2, -D / 2 + j * eb);
        for (let j = 0; j < 5; j++) if (j !== 2 || s > 0) pane(b, G, 0.4, fe, -D / 2 + (j + 0.5) * eb, 15.2, eb - 0.9, 2.9);
      }
      // loading doors, personnel doors, work lights
      const fF = { ry: 0, cx: 0, cz: D / 2 }, fB = { ry: Math.PI, cx: 0, cz: -D / 2 }, fW = { ry: -HALF_PI, cx: -W / 2, cz: 0 };
      const doorPanel = tint(theme.metal, 0.08), doorFrame = mul(theme.metal, 0.6);
      for (const i of [2, 7]) { const u = -W / 2 + (i + 0.5) * bay; bigDoor(b, fF, u, 4.6, 6.2, doorPanel, doorFrame); G.w.add(box(0.8, 0.22, 0.45), '#ffffff', fx(fF, u, 0.4), 7.1, fz(fF, u, 0.4)); }
      bigDoor(b, fW, 0, 4.4, 6.6, doorPanel, doorFrame); G.w.add(box(0.45, 0.22, 0.8), '#ffffff', fx(fW, 0, 0.4), 7.5, fz(fW, 0, 0.4));
      for (const [f, i] of [[fF, 4], [fF, 10], [fB, 4], [fB, 8]]) { const u = -W / 2 + (i + 0.5) * bay; doorAt(b, f, u, 0.95, doorFrame, mul(theme.metal, 0.8), { w: 1.1, h: 2.2, canopy: mC }); G.w.add(box(0.45, 0.12, 0.3), '#ffffff', fx(f, u, 0.5), 3.55, fz(f, u, 0.5)); }
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) G.w.add(box(0.5, 0.3, 0.5), '#ffffff', sx * (W / 2 + 0.35), 12.0, sz * (D / 2 + 0.35));
      // roof monitor with clerestory glazing, vents, ducts, HVAC units
      const MW = W * 0.78, y0 = HW + 0.2;
      b.add(box(MW, 2.4, 6.5), whiteC, 0, y0 + 1.2, 0, 0, 0, 0, { ao: [0.8, 1] });
      b.add(box(MW + 0.4, 0.25, 7.1), mul(theme.metal, 0.7), 0, y0 + 2.5, 0);
      for (const s of [-1, 1]) { const f = { ry: s > 0 ? 0 : Math.PI, cx: 0, cz: s * 3.25 }; for (let k = 0; k < 6; k++) pane(b, G, 0.6, f, -MW / 2 + (k + 0.5) * MW / 6, y0 + 1.25, MW / 6 - 0.6, 1.1, 0.05); }
      for (let k = 0; k < 6; k++) { const x = -W * 0.38 + k * W * 0.152, z = (k % 2 ? 1 : -1) * 8.2; b.add(cyl(1.0, 1.0, 1.8, 10), mC, x, y0 + 0.9, z); b.add(cyl(1.35, 1.35, 0.25, 10), mul(theme.metal, 0.6), x, y0 + 1.95, z); }
      b.add(box(W * 0.62, 1.4, 1.4), tint(theme.metal, 0.06), -W * 0.05, y0 + 1.6, -11.0);
      for (const s of [-1, 1]) { b.add(box(1.4, 1.0, 1.4), tint(theme.metal, 0.06), -W * 0.05 + s * W * 0.31, y0 + 0.5, -11.0); }
      for (let k = 0; k < 5; k++) b.add(box(0.2, 0.9, 1.6), darkMetal, -W * 0.33 + k * W * 0.14, y0 + 0.45, -11.0);
      for (let k = 0; k < 3; k++) { const x = W * 0.12 + k * 6.5; b.add(box(3.2, 1.6, 2.2), tint(theme.white, -0.08), x, y0 + 0.8, 10.2); b.add(cyl(0.85, 0.85, 0.12, 10), blackC, x - 0.6, y0 + 1.62, 10.2); }
      // pipe rack along the back wall, stair tower
      const pz = -(D / 2 + 1.7), px0 = -W * 0.45, px1 = W * 0.22;
      for (const [r, y] of [[0.55, 5.6], [0.4, 6.7]]) b.add(cyl(r, r, px1 - px0, 10), tint(theme.metal, 0.1), (px0 + px1) / 2, y, pz, 0, 0, HALF_PI);
      b.add(cyl(0.55, 0.55, 6.2, 10), tint(theme.metal, 0.1), px0, 2.5, pz);
      for (let x = px0 + 2; x <= px1; x += 8) { b.beam([x, -0.5, pz], [x, 7.3, pz], 0.3, darkMetal); b.beam([x, 7.3, pz], [x, 7.3, -D / 2], 0.25, darkMetal); }
      stairTower(b, fB, -W * 0.36, HW + 0.2, mC, G.w);
      if (theme.neon) for (const s of [-1, 1]) { G.neon.add(box(W + 0.5, 0.25, 0.25), '#ffffff', 0, HW + 0.7, s * (D / 2 + 0.05)); G.neon.add(box(0.25, 0.25, D + 0.5), '#ffffff', s * (W / 2 + 0.05), HW + 0.7, 0); }
      register(t, b, G.parts());
    },

    block(t) {
      const { w, h, d } = t.dims, b = new VC(), G = glowSet();
      const W = w - 1.0, D = d - 1.0, HW = h - 6, wallC = tint(concC, 0.0), pilC = mul(concC, 0.85), mC = metalC;
      b.add(box(W + 0.3, 2.8, D + 0.3), plinthC, 0, -0.4, 0);
      b.add(wallBox(W, D, [1.0, 3.0, HW - 1.2, HW]), wallC, 0, 0, 0, 0, 0, 0, { eave: 0.82 });
      b.add(box(W + 0.18, 1.2, D + 0.18), theme.accent, 0, HW - 4.6, 0);
      b.add(box(W - 0.2, 0.3, D - 0.2), mul(theme.metal, 0.6), 0, HW + 0.05, 0);
      for (const s of [-1, 1]) { b.add(box(W + 0.2, 0.6, 0.3), pilC, 0, HW + 0.3, s * (D / 2 - 0.05)); b.add(box(0.3, 0.6, D), pilC, s * (W / 2 - 0.05), HW + 0.3, 0); }
      railing(b, [[-W / 2 + 0.3, -D / 2 + 0.3], [W / 2 - 0.3, -D / 2 + 0.3], [W / 2 - 0.3, D / 2 - 0.3], [-W / 2 + 0.3, D / 2 - 0.3]], HW + 0.2, mC, 3.5);
      const faces = [{ ry: 0, cx: 0, cz: D / 2, half: W / 2 }, { ry: Math.PI, cx: 0, cz: -D / 2, half: W / 2 }, { ry: HALF_PI, cx: W / 2, cz: 0, half: D / 2 }, { ry: -HALF_PI, cx: -W / 2, cz: 0, half: D / 2 }];
      faces.forEach((f, fi) => {
        const nr = 6, sp = 2 * f.half / nr;
        for (let i = 0; i <= nr; i++) b.add(box(0.4, HW - 1.0, 0.3), pilC, fx(f, -f.half + i * sp, 0.15), (HW + 1.0) / 2, fz(f, -f.half + i * sp, 0.15), 0, f.ry, 0);
        const cols = fi < 2 ? 3 : 2;
        for (let r = 0; r < 4; r++) {
          const y = 6.5 + r * 5.0;
          b.add(box(2 * f.half, 0.16, 0.22), pilC, fx(f, 0, 0.11), y - 1.25, fz(f, 0, 0.11), 0, f.ry, 0);
          for (let c = 0; c < cols; c++) { const u = -f.half + (c + 0.5) * 2 * f.half / cols; if (fi === 2 && Math.abs(u) < 3.2) continue; pane(b, G, 0.5, f, u, y, 2 * f.half / cols - 1.6, 2.1); b.add(plane(0.1, 2.1), pilC, fx(f, u, 0.14), y, fz(f, u, 0.14), 0, f.ry, 0); }
        }
      });
      bigDoor(b, faces[0], -W * 0.18, 4.4, 5.6, tint(theme.metal, 0.08), mul(theme.metal, 0.6));
      G.w.add(box(0.8, 0.22, 0.45), '#ffffff', fx(faces[0], -W * 0.18, 0.4), 6.5, fz(faces[0], -W * 0.18, 0.4));
      doorAt(b, faces[0], W * 0.3, 0.95, mul(theme.metal, 0.6), mul(theme.metal, 0.8), { w: 1.1, h: 2.2, canopy: mC });
      // vertical pipes up the back face, turning into the wall
      for (const s of [-1, 1]) {
        const x = s * 3.2, z = -(D / 2 + 0.9);
        b.add(cyl(0.5, 0.5, HW - 3.5, 10), tint(theme.metal, 0.1), x, (HW - 3.5) / 2 - 0.5, z);
        b.add(cyl(0.5, 0.5, 1.0, 10), tint(theme.metal, 0.1), x, HW - 4.0, z + 0.5, HALF_PI, 0, 0);
        for (let y = 4; y < HW - 4; y += 6) b.add(box(0.2, 0.2, 0.9), darkMetal, x, y, z + 0.45);
      }
      // roof: penthouse, exhaust stacks, ducts
      const y0 = HW + 0.2;
      b.add(wallBox(10, 8, [y0, y0 + 1, y0 + 4]), tint(concC, 0.03), -2, 0, 1.5, 0, 0, 0, { eave: 0.85 });
      b.add(box(10.6, 0.3, 8.6), mul(theme.metal, 0.6), -2, y0 + 4.1, 1.5);
      louvre(b, { ry: 0, cx: -2, cz: 5.5 }, -2.5, y0 + 2.2, 2.4, 1.6, tint(theme.metal, 0.05));
      doorAt(b, { ry: 0, cx: -2, cz: 5.5 }, 2.2, y0, mul(theme.metal, 0.6), mul(theme.metal, 0.8), { w: 1.0, h: 2.1 });
      for (const [x, z] of [[6.0, -4.5], [6.0, 3.0]]) { b.add(cyl(0.9, 1.0, 34 - y0 - 0.4, 12), tint(theme.metal, 0.08), x, (34 - 0.4 + y0) / 2, z); b.add(cyl(1.05, 1.05, 0.4, 12), blackC, x, 33.8, z); }
      b.add(box(1.4, 1.4, 9), tint(theme.metal, 0.06), 6.0, y0 + 1.9, -0.7);
      b.add(box(6, 1.2, 1.2), tint(theme.metal, 0.06), -3.5, y0 + 0.6, -6.0);
      stairTower(b, faces[2], 0, HW + 0.2, mC, G.w);
      G.w.add(box(0.5, 0.3, 0.5), '#ffffff', -W / 2 - 0.3, 14, -D / 2 - 0.3);
      G.w.add(box(0.5, 0.3, 0.5), '#ffffff', -W / 2 - 0.3, 14, D / 2 + 0.3);
      register(t, b, G.parts());
    },

    stack(t) {
      const b = new VC(), G = glowSet(), H = t.height, n = seg, r0 = 3.15, r1 = 2.45, rA = y => r0 + (r1 - r0) * y / H, sd = rng() * 50;
      const shade = (x, y, z) => { const c = Math.round((Math.atan2(z, x) / TAU + 0.5) * n) % n; return (1 - 0.12 * hash(c + sd) * smoothstep(H * 0.2, H, y)) * (1 - 0.4 * smoothstep(H - 7, H, y)) * (0.85 + 0.15 * smoothstep(0, 8, y)); };
      b.add(cyl(3.95, 3.95, 2.2, 8), mul(concC, 0.75), 0, -0.6, 0);
      const yB = H * 0.64;
      b.add(cyl(rA(yB), r0, yB, n, 6), concC, 0, yB / 2, 0, 0, 0, 0, { shade });
      const nb = 5, bh = (H - 0.6 - yB) / nb;
      for (let k = 0; k < nb; k++) b.add(cyl(rA(yB + (k + 1) * bh), rA(yB + k * bh), bh, n, 2), k % 2 ? theme.white : theme.accent, 0, yB + (k + 0.5) * bh, 0, 0, 0, 0, { shade });
      b.add(cyl(r1 + 0.12, r1 + 0.12, 0.6, n), mul(theme.metal, 0.45), 0, H - 0.3, 0);
      const hole = new THREE.CircleGeometry(r1, n); hole.rotateX(-HALF_PI); b.add(hole, mul(concC, 0.1), 0, H - 0.35, 0);
      for (const y of [H * 0.46, H * 0.9]) { const r = rA(y); b.add(ringGeo(r - 0.05, r + 0.85, y - 0.12, y + 0.12, n), darkMetal); ringRail(b, r + 0.78, y + 0.12, metalC, 12); for (let k = 0; k < 6; k++) { const a = k / 6 * TAU; b.beam([Math.cos(a) * r, y - 1.2, Math.sin(a) * r], [Math.cos(a) * (r + 0.8), y - 0.1, Math.sin(a) * (r + 0.8)], 0.1, darkMetal); } }
      ladder(b, 0.4, r0 + 0.35, 0.5, rA(H * 0.9) + 0.35, H * 0.9 + 0.12, metalC, { cage: true, cageFrom: 3.0, hoop: 3.0, step: 1.2 });
      for (let k = 0; k < 3; k++) { const a = k / 3 * TAU + 1; G.beacon.add(new THREE.IcosahedronGeometry(0.6, 0), '#ffffff', Math.cos(a) * (r1 + 0.3), H + 0.3, Math.sin(a) * (r1 + 0.3)); G.beacon.add(new THREE.IcosahedronGeometry(0.5, 0), '#ffffff', Math.cos(a + 0.5) * (rA(H * 0.46) + 0.9), H * 0.46 + 1.4, Math.sin(a + 0.5) * (rA(H * 0.46) + 0.9)); }
      register(t, b, G.parts(), { squash: 0.16 });
    },

    tank(t) {
      const b = new VC(), G = glowSet(), RT = 7.3, n = seg + 4, shellC = tint(theme.white, (rng() - 0.5) * 0.05), sd = rng() * 50;
      const shade = (x, y, z) => { const c = Math.round((Math.atan2(z, x) / TAU + 0.5) * n) % n; return (1 - 0.1 * hash(c + sd) * smoothstep(3, 10, y)) * (0.86 + 0.14 * smoothstep(0.6, 3.5, y)); };
      b.add(ringGeo(8.35, 8.85, -0.9, 1.1, n), mul(concC, 0.92));
      b.add(cyl(8.4, 8.4, 0.6, n), mul(concC, 0.65), 0, -0.15, 0);
      b.add(cyl(7.6, 7.7, 0.6, n), concC, 0, 0.4, 0);
      b.add(cyl(RT, RT, 9.2, n, 5), shellC, 0, 5.2, 0, 0, 0, 0, { shade });
      for (const y of [2.5, 4.3, 6.1]) b.add(cyl(RT + 0.03, RT + 0.03, 0.06, n, 1, true), mul(shellC, 0.82), 0, y, 0);
      b.add(cyl(RT + 0.06, RT + 0.06, 0.8, n), theme.accent, 0, 8.2, 0);
      b.add(cyl(0.7, RT + 0.15, 1.2, n), mul(theme.metal, 0.9), 0, 10.4, 0);
      b.add(cyl(0.45, 0.55, 0.5, 8), darkMetal, 0, 11.0 - 0.25, 0);
      ringRail(b, RT - 0.15, 9.85, metalC, 16);
      // spiral stair
      const a0 = rng() * TAU, a1 = a0 + 1.75, yA = 0.75, yB2 = 9.85, ns = 24, pt = (r, s, dy = 0) => { const a = a0 + (a1 - a0) * s; return [Math.cos(a) * r, yA + (yB2 - yA) * s + dy, Math.sin(a) * r]; };
      for (let i = 0; i < ns; i++) { const s = (i + 0.5) / ns, a = a0 + (a1 - a0) * s; b.add(box(0.9, 0.1, 0.4), darkMetal, Math.cos(a) * (RT + 0.55), yA + (yB2 - yA) * s, Math.sin(a) * (RT + 0.55), 0, -a, 0); }
      for (let i = 0; i < 8; i++) {
        const s0 = i / 8, s1 = (i + 1) / 8;
        b.beam(pt(RT + 1.02, s0), pt(RT + 1.02, s1), 0.14, metalC);
        b.beam(pt(RT + 1.02, s0, 1.0), pt(RT + 1.02, s1, 1.0), 0.06, metalC);
        b.beam(pt(RT + 1.02, s1), pt(RT + 1.02, s1, 1.0), 0.06, metalC);
      }
      b.add(box(1.6, 0.14, 1.2), darkMetal, Math.cos(a1) * (RT + 0.4), yB2, Math.sin(a1) * (RT + 0.4), 0, -a1, 0);
      // outlet pipe with valve through the bund
      const ap = a0 - 0.8, ca = Math.cos(ap), sa = Math.sin(ap);
      b.add(cyl(0.35, 0.35, 1.9, 8), tint(theme.metal, 0.08), ca * (RT + 0.95), 1.1, sa * (RT + 0.95), 0, -ap, HALF_PI);
      b.add(box(0.6, 0.8, 0.6), theme.accent, ca * (RT + 0.7), 1.1, sa * (RT + 0.7), 0, -ap, 0);
      G.w.add(box(0.35, 0.18, 0.3), '#ffffff', Math.cos(a1) * (RT + 0.9), yB2 + 2.0, Math.sin(a1) * (RT + 0.9));
      register(t, b, G.parts(), { squash: 0.35 });
    },

    substation(t) {
      const { w, d } = t.dims, b = new VC(), G = glowSet(), W = w - 1.2, D = d - 1.2, y0 = 0.25;
      const eqC = tint(theme.metal, 0.05), insC = theme.neon ? theme.white : tint(theme.white, -0.06), gravC = tint(concC, -0.08);
      b.add(box(W, 1.6, D), gravC, 0, y0 - 0.8, 0);
      // fence
      const fen = [[-W / 2 + 0.2, -D / 2 + 0.2], [W / 2 - 0.2, -D / 2 + 0.2], [W / 2 - 0.2, D / 2 - 0.2], [-W / 2 + 0.2, D / 2 - 0.2]];
      for (let i = 0; i < 4; i++) {
        const a = fen[i], q = fen[(i + 1) % 4], L = Math.hypot(q[0] - a[0], q[1] - a[1]), k = Math.round(L / 3.6);
        for (let j = 0; j < k; j++) { const s = j / k; b.add(box(0.12, 2.7, 0.12), metalC, a[0] + (q[0] - a[0]) * s, y0 + 1.35, a[1] + (q[1] - a[1]) * s); }
        for (const y of [0.15, 1.25, 2.6]) b.beam([a[0], y0 + y, a[1]], [q[0], y0 + y, q[1]], 0.05, metalC);
      }
      // transformers with radiator fins, conservator and bushings
      for (let i = 0; i < 3; i++) {
        const x = -W * 0.28 + i * W * 0.24, z = D * 0.2;
        b.add(box(4.8, 0.45, 3.6), concC, x, y0 + 0.22, z);
        b.add(box(4.2, 3.4, 2.8), eqC, x, y0 + 0.45 + 1.7, z, 0, 0, 0, { ao: [0.85, 1] });
        for (const s of [-1, 1]) for (let f = 0; f < 7; f++) b.add(box(0.08, 2.7, 0.95), mul(eqC, 0.85), x - 1.8 + f * 0.6, y0 + 0.5 + 1.6, z + s * 1.9);
        b.add(cyl(0.45, 0.45, 2.6, 10), eqC, x - 0.6, y0 + 4.55, z - 0.6, 0, 0, HALF_PI);
        b.add(box(0.2, 0.7, 0.2), darkMetal, x - 0.6, y0 + 4.0, z - 0.6);
        for (let k = 0; k < 3; k++) b.add(insulatorGeo(1.4, 0.24), insC, x - 1.2 + k * 1.2, y0 + 3.85, z + 0.5);
      }
      // gantries with hanging insulator strings and conductors
      const gx = [-W * 0.44, -W * 0.08, W * 0.36], gz = [-D * 0.2, 0, D * 0.2], gy = 8.6;
      for (const x of gx) {
        for (const s of [-1, 1]) { b.beam([x, y0, s * D * 0.34], [x, gy, s * D * 0.34], 0.42, metalC); b.beam([x, y0 + 0.2, s * D * 0.34 - s * 1.4], [x, 3.5, s * D * 0.34], 0.14, darkMetal); }
        b.add(box(0.45, 0.5, D * 0.68 + 0.6), metalC, x, gy - 0.25, 0);
        for (const z of gz) b.add(insulatorGeo(1.3, 0.2), insC, x, gy - 1.85, z);
      }
      for (let i = 0; i < 2; i++) for (const z of gz) b.beam([gx[i], gy - 1.9, z], [gx[i + 1], gy - 1.9, z], 0.05, blackC);
      for (let k = 0; k < 3; k++) b.beam([gx[1], gy - 1.9, gz[k]], [-W * 0.04 + 0, y0 + 5.25, D * 0.2 + 0.5], 0.04, blackC);
      // disconnectors row
      for (let i = 0; i < 6; i++) {
        const x = -W * 0.36 + i * W * 0.12, z = -D * 0.22;
        b.add(box(0.35, 2.4, 0.35), darkMetal, x, y0 + 1.2, z);
        b.add(box(1.4, 0.25, 0.4), darkMetal, x, y0 + 2.5, z);
        for (const s of [-1, 1]) b.add(insulatorGeo(1.2, 0.18), insC, x + s * 0.55, y0 + 2.6, z);
        b.add(box(0.5, 0.5, 0.4), eqC, x, y0 + 0.6, z + 0.4);
      }
      // control building
      { const cx = -W / 2 + 4.8, cz = -D / 2 + 3.4, cw = 7, cd = 4.2, chh = 3.6, f = { ry: 0, cx, cz: cz + cd / 2 };
        b.add(wallBox(cw, cd, [y0 - 0.3, y0 + 0.8, chh - 0.3, chh]), tint(concC, 0.04), cx, 0, cz, 0, 0, 0, { eave: 0.8 });
        b.add(box(cw + 0.5, 0.3, cd + 0.5), mul(theme.metal, 0.6), cx, chh + 0.15, cz);
        doorAt(b, f, -2.0, y0, mul(theme.metal, 0.6), mul(theme.metal, 0.8));
        windowAt(b, G, 0.6, f, 1.2, 2.0, 1.6, 0.9, mul(theme.metal, 0.6), { mullion: false });
        b.add(box(0.9, 0.8, 0.6), tint(theme.white, -0.05), cx + cw / 2 + 0.35, 1.6, cz);
        G.w.add(box(0.4, 0.15, 0.3), '#ffffff', fx(f, -2.0, 0.3), y0 + 2.6, fz(f, -2.0, 0.3)); }
      // flood light poles
      for (const s of [-1, 1]) {
        const x = s * (W / 2 - 1.2);
        b.add(cyl(0.12, 0.18, 8.4, 6), metalC, x, y0 + 4.2, 0);
        b.add(box(1.0, 0.25, 0.5), darkMetal, x - s * 0.3, y0 + 8.4, 0);
        (theme.neon ? G.neon : G.w).add(box(0.8, 0.12, 0.4), '#ffffff', x - s * 0.3, y0 + 8.22, 0);
      }
      register(t, b, G.parts(), { squash: 0.3 });
    },

    mast(t) {
      const b = new VC(), G = glowSet(), H = t.height, HL = H - 6, rB = 3.4, rT = 0.75, rA = y => rB + (rT - rB) * y / HL;
      const legA = [0, 1, 2].map(i => i * TAU / 3 + Math.PI / 6), P = (a, y, o = 0) => [Math.cos(a) * (rA(y) + o), y, Math.sin(a) * (rA(y) + o)];
      const latC = tint(theme.metal, 0.05), braceC = mul(theme.metal, 0.85);
      b.add(cyl(4.6, 4.9, 1.6, 6), mul(concC, 0.85), 0, -0.4, 0);
      for (const a of legA) { b.add(box(1.1, 0.6, 1.1), concC, Math.cos(a) * rB, 0.6, Math.sin(a) * rB); b.beam(P(a, 0.3), P(a, HL), 0.3, latC, null, true); }
      const nS = 12, lv = k => 0.6 + (HL - 0.6) * k / nS;
      for (let i = 0; i < 3; i++) {
        const a0 = legA[i], a1 = legA[(i + 1) % 3];
        for (let k = 0; k <= nS; k++) b.beam(P(a0, lv(k)), P(a1, lv(k)), 0.13, latC);
        for (let k = 0; k < nS; k++) { b.beam(P(a0, lv(k)), P(a1, lv(k + 1)), 0.08, braceC); b.beam(P(a1, lv(k)), P(a0, lv(k + 1)), 0.08, braceC); }
      }
      b.beam([0, 0.6, 0], [0, HL * 0.97, 0], 0.28, blackC);   // feeder cable bundle
      // platforms with railings
      for (const y of [HL * 0.62, HL * 0.97]) {
        const tri = legA.map(a => P(a, y, 1.0)), Pl = new Poly();
        Pl.tri(tri[0], tri[1], tri[2], [0, 1, 0]); Pl.tri([tri[0][0], y - 0.15, tri[0][2]], [tri[1][0], y - 0.15, tri[1][2]], [tri[2][0], y - 0.15, tri[2][2]], [0, -1, 0]);
        b.add(Pl.geo(), darkMetal);
        railing(b, tri.map(p => [p[0], p[2]]), y, latC, 1.8);
      }
      // top pole, antenna panels, whip
      b.add(cyl(0.22, 0.32, 5.8, 8), latC, 0, HL + 2.9, 0);
      for (let s = 0; s < 3; s++) for (const o of [-0.45, 0.45]) {
        const a = legA[s] + Math.PI / 3 + o * 0.6, r = rA(HL - 4) + 0.8;
        b.add(box(0.5, 2.6, 0.18), tint(theme.white, -0.04), Math.cos(a) * r, HL - 3.8, Math.sin(a) * r, 0, HALF_PI - a, 0);
      }
      b.add(cyl(0.05, 0.08, 1.2, 4), blackC, 0, H - 0.6, 0);
      // dishes (concave front + back shell) on mounts
      const dp = [], db = [];
      for (let i = 0; i <= 5; i++) { const r = 1.15 * i / 5; dp.push(V2(Math.max(0.001, r), 0.38 * (r / 1.15) ** 2)); }
      for (let i = 5; i >= 0; i--) db.push(dp[i]);
      [[legA[0] + Math.PI / 3, HL * 0.67], [legA[1] + Math.PI / 3, HL * 0.7], [legA[2] + Math.PI / 3, HL * 0.64]].forEach(([a, y]) => {
        const r = rA(y) + 0.7, x = Math.cos(a) * r, z = Math.sin(a) * r;
        const back = new THREE.LatheGeometry(dp, 10); back.rotateX(HALF_PI);
        const face = new THREE.LatheGeometry(db, 10); face.rotateX(HALF_PI);
        b.add(back, mul(theme.white, 0.82), x, y, z, 0, HALF_PI - a, 0);
        b.add(face, tint(theme.white, 0.04), x, y, z, 0, HALF_PI - a, 0);
        b.beam([Math.cos(a) * (r - 0.8), y, Math.sin(a) * (r - 0.8)], [x, y, z], 0.12, darkMetal);
      });
      // guy wires to anchor blocks on the slope
      for (const a of legA) {
        const ax = Math.cos(a) * 26, az = Math.sin(a) * 26, ay = heightAt(t.pos.x + ax, t.pos.z + az) - t.pos.y;
        b.add(box(1.5, 1.4, 1.5), concC, ax, ay - 0.1, az);
        for (const y of [HL * 0.4, HL * 0.8]) b.beam(P(a, y), [ax, ay + 0.55, az], 0.06, blackC);
      }
      for (const y of [HL * 0.5, HL]) for (const a of legA) G.beacon.add(new THREE.IcosahedronGeometry(0.45, 0), '#ffffff', ...P(a, y, 0.35));
      G.beacon.add(new THREE.IcosahedronGeometry(0.6, 0), '#ffffff', 0, H - 0.1, 0);
      register(t, b, G.parts(), { squash: 0.12 });
    },

    hut(t) {
      const { w, h, d } = t.dims, b = new VC(), G = glowSet(), W = w - 0.4, D = d - 0.4, ry = t.dims.rotY || 0;
      const wallC = tint(concC, 0.03), frameC = mul(theme.metal, 0.6);
      b.add(box(W + 0.2, 2.2, D + 0.2), plinthC, 0, -0.6, 0);
      b.add(wallBox(W, D, [0.5, 1.8, h - 0.7, h - 0.3]), wallC, 0, 0, 0, 0, 0, 0, { eave: 0.78 });
      b.add(box(W + 0.6, 0.3, D + 0.6), mul(theme.metal, 0.65), 0, h - 0.15, 0);
      b.add(box(W + 0.7, 0.12, D + 0.7), mul(theme.metal, 0.5), 0, h - 0.3, 0);
      const fF = { ry: 0, cx: 0, cz: D / 2 }, fE = { ry: HALF_PI, cx: W / 2, cz: 0 }, fWst = { ry: -HALF_PI, cx: -W / 2, cz: 0 };
      doorAt(b, fF, -W * 0.25, 0.5, frameC, mul(theme.metal, 0.85), { canopy: frameC });
      windowAt(b, G, 0.7, fF, W * 0.25, 2.1, 1.3, 1.0, frameC);
      louvre(b, fWst, 0, 2.6, 1.0, 0.8, tint(theme.metal, 0.05));
      b.add(box(0.6, 0.9, 1.1), tint(theme.white, -0.04), W / 2 + 0.35, 1.7, -0.6);
      b.add(cyl(0.34, 0.34, 0.06, 10), blackC, W / 2 + 0.66, 1.7, -0.6, 0, 0, HALF_PI);
      b.add(box(0.5, 0.15, 1.0), darkMetal, W / 2 + 0.3, 1.2, -0.6);
      G.w.add(box(0.35, 0.14, 0.25), '#ffffff', fx(fF, -W * 0.25, 0.25), 3.25, fz(fF, -W * 0.25, 0.25));
      b.add(cyl(0.04, 0.05, 2.4, 4), blackC, -W * 0.3, h + 1.2, -D * 0.25);
      // cable tray to the mast
      const m = targets.find(o => o.kind === 'mast');
      if (m) {
        const dx = m.pos.x - t.pos.x, dz = m.pos.z - t.pos.z, lx = dx * Math.cos(ry) - dz * Math.sin(ry), lz = dx * Math.sin(ry) + dz * Math.cos(ry);
        const dist = Math.hypot(lx, lz), ux = lx / dist, uz = lz / dist;
        const te = Math.min(Math.abs((W / 2) / (ux || 1e-6)), Math.abs((D / 2) / (uz || 1e-6)));
        const ya = h - 1.0, yb = m.pos.y - t.pos.y + 3.0, len = dist - 4.0 - te;
        const A = [ux * te, ya, uz * te], B = [ux * (dist - 4.0), yb, uz * (dist - 4.0)], side = [-uz, 0, ux];
        b.beam(A, B, 0.5, darkMetal, null, false, 0.12, side);
        for (const s of [-1, 1]) b.beam([A[0] + side[0] * s * 0.25, ya + 0.1, A[2] + side[2] * s * 0.25], [B[0] + side[0] * s * 0.25, yb + 0.1, B[2] + side[2] * s * 0.25], 0.04, darkMetal, null, false, 0.2, side);
        const np = Math.max(1, Math.floor(len / 3.2));
        for (let i = 1; i <= np; i++) {
          const s = i / (np + 1), px = A[0] + (B[0] - A[0]) * s, pz = A[2] + (B[2] - A[2]) * s, py = A[1] + (B[1] - A[1]) * s;
          const wx = t.pos.x + px * Math.cos(ry) + pz * Math.sin(ry), wz = t.pos.z - px * Math.sin(ry) + pz * Math.cos(ry), gy = heightAt(wx, wz) - t.pos.y;
          b.beam([px, gy - 0.3, pz], [px, py - 0.08, pz], 0.12, darkMetal);
        }
      }
      register(t, b, G.parts());
    },

    // ---------- Brindle Bridge: one span per target; local +X runs along the bridge ----------
    // The deck (slab, girders, parapets, lamps) is the target's collapsible body; the piers and
    // abutments a span owns are a separate static mesh, so a destroyed span drops its deck into the
    // Cut and leaves the piers standing. 12 m of clear air between the water and the girders.
    bridge(t) {
      const { span, len: L, width: W, deckY } = t.dims, ry = t.dims.rotY || 0, cr = Math.cos(ry), sr = Math.sin(ry);
      const top = deckY - t.pos.y, slab = 0.9, gird = 1.5, under = top - slab - gird;
      const toW = (lx, lz) => [t.pos.x + lx * cr + lz * sr, t.pos.z - lx * sr + lz * cr];
      const b = new VC({ ao: 0 }), G = glowSet(), roadC = mul(theme.road, 0.9), markC = tint(theme.white, -0.05);
      const deckC = tint(concC, -0.02), parC = tint(concC, 0.04), railC = mul(theme.metal, 0.7);
      b.add(box(L - 0.1, slab, W + 1.6), deckC, 0, top - slab / 2, 0, 0, 0, 0, { ao: [0.7, 1] });
      b.add(box(L - 0.1, 0.06, W - 1.2), roadC, 0, top + 0.03, 0);
      for (const s of [-1, 1]) b.add(box(L - 0.1, 0.07, 0.16), markC, 0, top + 0.05, s * (W / 2 - 1.0));
      for (let x = -L / 2 + 2; x < L / 2 - 1; x += 6) b.add(box(3, 0.07, 0.15), markC, x + 1.5, top + 0.05, 0);
      for (const s of [-1, 1]) {
        b.add(box(L - 0.1, 0.25, 1.1), parC, 0, top + 0.12, s * (W / 2 + 0.25));                       // kerb / footway
        b.add(box(L - 0.1, 0.95, 0.35), parC, 0, top + 0.6, s * (W / 2 + 0.6), 0, 0, 0, { ao: [0.75, 1.05] });   // parapet
        b.add(box(L - 0.1, 0.12, 0.2), railC, 0, top + 1.35, s * (W / 2 + 0.6));
        for (let x = -L / 2 + 1; x < L / 2; x += 2.75) b.add(box(0.1, 0.35, 0.1), railC, x, top + 1.15, s * (W / 2 + 0.6));
        b.add(box(L - 0.1, 0.5, 0.18), mul(concC, 0.62), 0, top - slab - 0.1, s * (W / 2 + 0.85));      // drip edge, dark under the slab
        // lamp standard at mid span, arm out over the road
        const lz = s * (W / 2 + 0.6);
        b.add(cyl(0.11, 0.15, 7, 6), railC, 0, top + 3.5, lz); b.beam([0, top + 7, lz], [0, top + 7.4, lz - s * 1.6], 0.09, railC);
        b.add(box(0.8, 0.22, 0.45), darkMetal, 0, top + 7.4, lz - s * 1.9);
        G.w.add(box(0.6, 0.06, 0.32), '#ffffff', 0, top + 7.27, lz - s * 1.9);
      }
      for (const z of [-W * 0.36, 0, W * 0.36]) {          // steel girders under the slab, with stiffeners
        b.add(box(L - 0.1, gird, 0.35), darkMetal, 0, top - slab - gird / 2, z);
        b.add(box(L - 0.1, 0.12, 1.0), darkMetal, 0, under + 0.06, z);
        for (let x = -L / 2 + 2; x < L / 2 - 1; x += 4) b.add(box(0.1, gird, 0.9), mul(theme.metal, 0.4), x, top - slab - gird / 2, z);
      }
      for (let x = -L / 2 + 5.5; x < L / 2 - 2; x += 11) b.add(box(0.2, 0.9, W * 0.72), darkMetal, x, top - slab - gird / 2, 0);   // cross frames
      for (const e of [-1, 1]) b.add(box(0.12, 0.08, W - 1.2), blackC, e * (L / 2 - 0.1), top + 0.05, 0);                       // expansion joints
      register(t, b, G.parts());
      const v = visuals.get(t.id);
      // owned supports, in the same local frame but static
      const p = new VC({ ao: 0 }), pierC = tint(concC, -0.04), wetC = mul(concC, 0.45);
      const pier = lx => {
        const [wx, wz] = toW(lx, 0), bed = Math.min(heightAt(wx, wz) - t.pos.y, WATER_LEVEL - t.pos.y - 3), H = under - 0.6 - bed;
        p.add(box(2.6, H, W - 1.5), pierC, lx, bed + H / 2, 0, 0, 0, 0, { ao: [0.7, 1] });
        for (const s of [-1, 1]) p.add(cyl(1.3, 1.3, H, theme.flat ? 6 : 12), pierC, lx, bed + H / 2, s * (W / 2 - 0.75), 0, 0, 0, { ao: [0.7, 1] });
        p.add(box(3.4, 1.2, W + 1.8), tint(concC, 0.02), lx, under - 0.6, 0);
        for (const z of [-W * 0.36, 0, W * 0.36]) p.add(box(1.2, 0.35, 1.1), darkMetal, lx, under - 0.05 + 0.1, z);           // bearings
        const wl = WATER_LEVEL - t.pos.y;      // tide mark and a wet band at the waterline
        p.add(box(2.7, 1.6, W - 1.4), wetC, lx, wl + 0.3, 0);
        for (const s of [-1, 1]) p.add(cyl(1.34, 1.34, 1.6, theme.flat ? 6 : 12), wetC, lx, wl + 0.3, s * (W / 2 - 0.75));
        p.add(box(3.6, 2.0, W + 0.8), mul(theme.rock, 0.8), lx, bed + 0.4, 0, 0, 0, 0);                                      // scour apron
      };
      const abutment = lx => {
        const e = Math.sign(lx), [wx, wz] = toW(lx + e * 6, 0), g = Math.max(heightAt(wx, wz), heightAt(...toW(lx, 0))) - t.pos.y;
        const y0 = WATER_LEVEL - t.pos.y - 2, H = top - slab - y0;
        p.add(box(4, H, W + 3), pierC, lx + e * 1.6, y0 + H / 2, 0, 0, 0, 0, { ao: [0.65, 1] });
        for (const s of [-1, 1]) p.add(box(14, Math.max(2, g - y0 + 2), 1.0), pierC, lx + e * 7.5, y0 + Math.max(2, g - y0 + 2) / 2, s * (W / 2 + 1.5), 0, -s * e * 0.18, 0);   // wing walls
        p.add(box(3.2, 1.2, W + 2), parC, lx + e * 1.6, top + 0.5, 0);
      };
      if (span === -1) { pier(L / 2); abutment(-L / 2); }
      if (span === 1) { pier(-L / 2); abutment(L / 2); }
      if (!p.empty) { const pm = new THREE.Mesh(p.build(), vcMat); pm.position.copy(t.pos); pm.rotation.y = ry; pm.name = 'bridge-supports'; group.add(pm); }
      v.bridge = { baseY: t.pos.y, drop: span === 0 ? top - (WATER_LEVEL - t.pos.y) + 1.2 : 7.5, tilt: span === 0 ? 0.06 : -span * 0.3, roll: span === 0 ? 0.05 : 0.02 };
    },

    // ---------- Hollin Farm ----------
    farmhouse(t) {
      t.dims.wall = t.dims.wall ?? 2; t.dims.roof = t.dims.roof ?? 1;
      build.house(t);
      // a lean-to porch and a log pile against the long wall, inside the target footprint
      const v = visuals.get(t.id), b = new VC({ ao: 0 }), { w, d } = t.dims, swap = d > w, L = Math.max(w, d), S = Math.min(w, d);
      b.rotY = swap ? HALF_PI : 0;
      for (let k = 0; k < 3; k++) for (let j = 0; j < 4 - k; j++) { const g = cyl(0.17, 0.17, 1.3, 6); b.add(g, mul(theme.rock, 0.9 + (j % 2) * 0.15), -L * 0.32 + j * 0.36 + k * 0.18, 0.2 + k * 0.31, -S / 2 - 0.55, HALF_PI, 0, 0); }
      const m = new THREE.Mesh(b.build(), vcMat); v.group.add(m);
    },
    barn(t) {
      const { w, h, d, roofH } = t.dims, b = new VC(), G = glowSet();
      const sideC = tint(mul(theme.roofs[2 % nR], 0.85), (rng() - 0.5) * 0.05), plankC = mul(sideC, 0.72), roofC = tint(metalC, -0.02), trimC = tint(theme.white, -0.1);
      b.add(box(w + 0.4, 0.8, d + 0.4), plinthC, 0, 0.1, 0);
      b.add(wallBox(w, d, [0.5, 1.6, h - 0.5, h]), sideC, 0, 0, 0, 0, 0, 0, { eave: 0.8 });
      for (const s of [-1, 1]) for (let x = -w / 2 + 0.8; x < w / 2; x += 0.8) b.add(plane(0.06, h - 0.6), plankC, x, h / 2 + 0.25, s * (d / 2 + 0.01), 0, s > 0 ? 0 : Math.PI, 0);
      // gable ends (filled triangles) with a hay-loft door
      const P = new Poly();
      for (const e of [-1, 1]) P.tri([e * w / 2, h, -d / 2], [e * w / 2, h, d / 2], [e * w / 2, h + roofH, 0], [e, 0, 0]);
      b.addM(P.geo(), sideC, new THREE.Matrix4());
      for (const e of [-1, 1]) {
        b.add(plane(2.6, 2.0), blackC, e * (w / 2 + 0.02), h + 0.7, 0, 0, e * HALF_PI, 0);
        b.add(box(0.12, 0.12, 2.8), trimC, e * (w / 2 + 0.05), h + 1.75, 0);
        b.beam([e * (w / 2 + 0.6), h + roofH - 0.5, 0], [e * (w / 2 + 1.6), h + roofH - 0.5, 0], 0.16, darkMetal);   // hoist beam
      }
      b.add(gableRoofGeo(w + 1.2, d + 1.4, h + roofH + 0.15, h - 0.2, 0.18), roofC);
      for (let x = -w / 2; x <= w / 2; x += 1.2) for (const s of [-1, 1]) b.beam([x, h + roofH + 0.2, 0], [x, h - 0.05, s * (d / 2 + 0.7)], 0.03, mul(roofC, 0.8));
      // big sliding doors on the long front with X braces, and a small door
      const f = { ry: 0, cx: 0, cz: d / 2 };
      for (const u of [-w * 0.2, w * 0.22]) {
        b.add(box(5.2, 4.6, 0.15), mul(sideC, 0.9), fx(f, u, 0.1), 2.6, fz(f, u, 0.1));
        b.beam(fp(f, u - 2.4, 0.2, 0.5), fp(f, u + 2.4, 0.2, 4.7), 0.18, trimC); b.beam(fp(f, u + 2.4, 0.2, 0.5), fp(f, u - 2.4, 0.2, 4.7), 0.18, trimC);
        for (const s of [-1, 1]) b.add(box(0.16, 4.6, 0.2), trimC, fx(f, u + s * 2.55, 0.2), 2.6, fz(f, u + s * 2.55, 0.2));
        b.add(box(5.4, 0.16, 0.2), trimC, fx(f, u, 0.2), 4.9, fz(f, u, 0.2));
        G.w.add(box(0.4, 0.18, 0.3), '#ffffff', fx(f, u, 0.5), 5.5, fz(f, u, 0.5));
      }
      b.add(box(w + 0.2, 0.14, 0.24), darkMetal, 0, 5.15, d / 2 + 0.12);                  // door track
      doorAt(b, { ry: Math.PI, cx: 0, cz: -d / 2 }, w * 0.3, 0.5, trimC, mul(sideC, 0.6));
      for (const u of [-w * 0.3, 0, w * 0.15]) windowAt(b, G, 0.25, { ry: Math.PI, cx: 0, cz: -d / 2 }, u, 2.6, 1.0, 0.8, trimC);
      // gutters, a vent on the ridge
      for (const s of [-1, 1]) b.add(cyl(0.12, 0.12, w + 1.2, 6), darkMetal, 0, h - 0.25, s * (d / 2 + 0.75), 0, 0, HALF_PI);
      b.add(box(2.0, 0.9, 1.2), roofC, 0, h + roofH + 0.55, 0); b.add(box(2.4, 0.12, 1.6), mul(roofC, 0.8), 0, h + roofH + 1.0, 0);
      register(t, b, G.parts());
    },
    shed(t) {      // open-fronted machine shed with a mono-pitch roof, machines inside
      const { w, h, d, roofH } = t.dims, b = new VC(), G = glowSet();
      const wallC = tint(metalC, 0.04), roofC = mul(metalC, 0.85), postC = darkMetal;
      b.add(box(w, 0.25, d), mul(concC, 0.9), 0, 0.12, 0);
      b.add(box(w, h + roofH * 0.5, 0.15), wallC, 0, (h + roofH * 0.5) / 2, -d / 2, 0, 0, 0, { ao: [0.7, 1] });
      for (const e of [-1, 1]) b.add(box(0.15, h, d), wallC, e * w / 2, h / 2, 0, 0, 0, 0, { ao: [0.7, 1] });
      for (let x = -w / 2 + 1; x < w / 2; x += 1.0) b.add(plane(0.06, h), mul(wallC, 0.75), x, h / 2, -d / 2 + 0.09);
      for (let x = -w / 2; x <= w / 2 + 0.01; x += w / 3) b.add(box(0.3, h, 0.3), postC, x, h / 2, d / 2 - 0.2);
      b.add(box(w + 0.2, 0.5, 0.3), postC, 0, h - 0.25, d / 2 - 0.2);
      const pitch = Math.atan2(roofH * 0.5, d);
      b.add(box(w + 1.0, 0.15, Math.hypot(d + 1.2, roofH * 0.5)), roofC, 0, h + roofH * 0.25 + 0.1, 0, pitch, 0, 0);
      b.add(plane(w - 0.4, h - 0.6), mul(blackC, 1.4), 0, h / 2, -d / 2 + 0.12);                 // shadowed interior
      // a combine-ish machine and a trailer under the roof
      const mC = theme.toon ? '#c84a3a' : mul(theme.accent, 0.8);
      b.add(box(5, 2.4, 3), mC, -w * 0.2, 1.6, -0.5); b.add(box(1.8, 1.4, 1.8), glassC, -w * 0.2 + 1.6, 3.4, -0.5);
      for (const s of [-1, 1]) b.add(cyl(0.9, 0.9, 0.5, 10), blackC, -w * 0.2 + 1.4, 0.9, -0.5 + s * 1.6, HALF_PI, 0, 0);
      b.add(box(4.4, 1.0, 2.2), mul(theme.roofs[1 % nR], 0.8), w * 0.22, 1.2, 0.5); for (const s of [-1, 1]) b.add(cyl(0.5, 0.5, 0.3, 8), blackC, w * 0.22, 0.5, 0.5 + s * 1.15, HALF_PI, 0, 0);
      G.w.add(box(0.5, 0.15, 0.3), '#ffffff', 0, h - 0.6, d / 2 - 0.5);
      register(t, b, G.parts());
    },
    // a cliff-top lighthouse (coast map): tapered banded tower, gallery, lantern room with a flashing lamp
    // and a rotating beam pair that shows at night and in fog (see update)
    lighthouse(t) {
      const { r = 4.2, h = 27 } = t.dims, b = new VC(), G = glowSet(), n = theme.flat ? 10 : 18, rT = r * 0.72;
      const white = tint(theme.white, -0.02), band = theme.neon ? theme.accent : '#a8322a', rr = y => r + (rT - r) * y / h;
      b.add(cyl(r + 1.6, r + 1.9, 1.4, n), plinthC, 0, 0.2, 0);
      for (let k = 0; k < 6; k++) { const y0 = k * h / 6, y1 = (k + 1) * h / 6; b.add(cyl(rr(y1), rr(y0), y1 - y0, n), k % 2 ? band : white, 0, (y0 + y1) / 2 + 0.6, 0, 0, 0, 0, { ao: [0.85, 1.02] }); }
      for (const y of [h * 0.3, h * 0.55, h * 0.8]) { const f = { ry: 0, cx: 0, cz: rr(y) }; windowAt(b, G, 0.35, f, 0, y, 0.7, 1.1, darkMetal, { mullion: false }); }
      const top = h + 0.6;
      b.add(cyl(rT + 1.1, rT + 0.6, 0.5, n), darkMetal, 0, top + 0.25, 0);
      ringRail(b, rT + 1.0, top + 0.5, metalC, 14);
      b.add(cyl(1.9, 1.9, 0.4, n), darkMetal, 0, top + 0.7, 0);
      b.add(cyl(1.75, 1.75, 3.0, n, 1, true), glassC, 0, top + 2.4, 0);
      for (let k = 0; k < 6; k++) { const a = k / 6 * TAU; b.beam([Math.cos(a) * 1.8, top + 0.9, Math.sin(a) * 1.8], [Math.cos(a) * 1.8, top + 3.9, Math.sin(a) * 1.8], 0.08, darkMetal); }
      b.add(new THREE.ConeGeometry(2.2, 1.7, n), band, 0, top + 4.75, 0);
      b.add(new THREE.SphereGeometry(0.4, 8, 6), darkMetal, 0, top + 5.8, 0);
      b.add(cyl(0.04, 0.04, 2.2, 4), blackC, 0, top + 7, 0);
      // the keeper's annex against the foot of the tower
      b.add(box(8, 4.2, 6), tint(theme.white, -0.06), 0, 2.1 + 0.6, r + 2.4, 0, 0, 0, { eave: 0.8 });
      b.add(box(8.6, 0.4, 6.6), band, 0, 5.0, r + 2.4);
      doorAt(b, { ry: 0, cx: 0, cz: r + 5.4 }, 1.6, 0.6, darkMetal, mul(theme.metal, 0.8));
      windowAt(b, G, 0.6, { ry: 0, cx: 0, cz: r + 5.4 }, -1.8, 2.6, 1.0, 1.0, darkMetal);
      G.beacon.add(new THREE.IcosahedronGeometry(0.3, 0), '#ffffff', 0, top + 8.1, 0);
      register(t, b, G.parts(), { squash: 0.15 });
      const v = visuals.get(t.id), lamp = new THREE.Mesh(new THREE.IcosahedronGeometry(1.15, 1), lighthouseLampMat);
      lamp.position.set(0, top + 2.4, 0); lamp.userData.noShadow = true; v.group.add(lamp);
      const beams = new THREE.Group(); beams.position.set(0, top + 2.4, 0);
      for (const s of [0, Math.PI]) { const m = new THREE.Mesh(lighthouseBeamGeo, lighthouseBeamMat); m.rotation.y = s; m.userData.noShadow = true; m.renderOrder = 3; beams.add(m); }
      beams.visible = false; v.group.add(beams);
      lighthouses.push({ v, lamp, beams, ph: hash(t.pos.x) * 6 });
    },
    silo(t) {
      const { r, h } = t.dims, b = new VC(), G = glowSet(), n = theme.flat ? 10 : 20;
      const skin = tint(theme.white, -0.08), band = mul(metalC, 0.85);
      b.add(cyl(r + 0.4, r + 0.6, 1.0, n), plinthC, 0, 0.3, 0);
      b.add(cyl(r, r, h, n, 6), skin, 0, h / 2 + 0.8, 0, 0, 0, 0, { ao: [0.72, 1.05] });
      for (let y = 2.5; y < h; y += 2.2) b.add(ringGeo(r, r + 0.07, y, y + 0.2, n), band);
      b.add(new THREE.SphereGeometry(r + 0.05, n, 6, 0, TAU, 0, HALF_PI * 0.85), tint(metalC, 0.08), 0, h + 0.8, 0, 0, 0, 0, { ao: [0.9, 1.1] });
      b.add(cyl(0.6, 0.6, 0.6, 8), darkMetal, 0, h + 0.8 + r * 0.95, 0);
      ladder(b, 0.3, r + 0.05, 0.8, r + 0.05, h + 0.6, darkMetal, { cage: true });
      b.beam([r * 0.4, h + r * 0.9, 0], [r + 4, 2.5, 0], 0.3, mul(metalC, 0.7), null, 8);          // filler pipe
      b.add(box(1.2, 1.6, 1.2), darkMetal, -r - 0.5, 1.6, 0);                                   // unloader
      G.beacon.add(new THREE.IcosahedronGeometry(0.28, 0), '#ffffff', 0, h + 0.8 + r + 0.3, 0);
      register(t, b, G.parts(), { squash: 0.18 });
    },
  };
  for (const t of targets) (build[t.kind] || build.hut)(t);

  // ---------- launch pads ----------
  const padGlow = [];
  for (const p of pads) {
    const b = new VC(), glow = new VC({ ao: 0 }), markC = theme.detail ? mul(theme.white, 0.78) : tint(theme.white, 0.05), crateC = tint(theme.tree[1 % theme.tree.length], 0.06);
    const deckC = mul(concC, theme.detail ? 0.6 : 0.85);
    b.add(cyl(8, 8.6, 1.8, theme.flat ? 8 : 16), deckC, 0, -0.1, 0);
    b.add(ringGeo(8.0, 8.35, 0.79, 0.95, theme.flat ? 8 : 16), mul(deckC, 0.8));
    for (const s of [-1, 1]) b.add(box(0.22, 0.03, 9.5), markC, s * 1.7, 0.81, 0);
    for (let k = 0; k < 4; k++) { const a = k * HALF_PI + Math.PI / 4, r = 5.2, x = Math.cos(a) * r, z = Math.sin(a) * r; b.add(box(1.5, 0.03, 0.22), markC, x, 0.81, z, 0, -a + Math.PI / 4, 0); b.add(box(0.22, 0.03, 1.5), markC, x, 0.81, z, 0, -a + Math.PI / 4, 0); }
    for (let k = 0; k < 3; k++) for (const s of [-1, 1]) b.add(box(1.1, 0.03, 0.25), theme.accent, s * 0.42, 0.815, -5.6 - k * 0.7, 0, s * 0.6, 0);
    b.add(box(1.6, 0.9, 9), theme.metal, 0, 1.2, 0, -0.12, 0, 0);                       // launch rail
    for (const s of [-1, 1]) b.add(box(0.12, 0.14, 8.8), darkMetal, s * 0.6, 1.72, 0, -0.12, 0, 0);
    for (const z of [3.0, 0]) b.add(box(1.3, 1.2 + z * 0.12, 0.3), darkMetal, 0, 0.95 + z * 0.06, z);
    b.add(box(3.2, 2.4, 3.2), theme.metal, -5.2, 1.6, -3.5);                             // control box
    b.add(box(3.5, 0.15, 3.5), darkMetal, -5.2, 2.85, -3.5);
    b.add(plane(1.0, 1.8), darkMetal, -5.2, 1.6, -1.88);
    louvre(b, { ry: HALF_PI, cx: -3.6, cz: -3.5 }, 0, 2.0, 1.2, 0.6, tint(theme.metal, 0.05), 3);
    b.beam([-6.3, 2.9, -4.6], [-6.3, 7.5, -4.6], 0.1, darkMetal, null, true);
    b.add(cyl(0.03, 0.03, 1.6, 4), blackC, -6.3, 8.3, -4.6);
    b.add(cyl(0.25, 0.25, 9, 5), theme.metal, 5.4, 5, 3.6);                              // beacon pole
    // crates and drums
    for (const [x, y, z, s, r] of [[4.6, 1.4, -4.2, 1.2, 0.1], [5.9, 1.4, -4.0, 1.1, -0.15], [5.2, 2.55, -4.1, 1.0, 0.3], [6.5, 1.3, -2.6, 0.9, 0.5]]) {
      b.add(box(s, s, s), crateC, x, y - 0.6 + s / 2, z, 0, r, 0, { ao: [0.8, 1] });
      b.add(box(s + 0.06, 0.08, s + 0.06), mul(crateC, 0.7), x, y - 0.6 + s, z, 0, r, 0);
    }
    for (let k = 0; k < 3; k++) b.add(cyl(0.33, 0.33, 0.95, 10), k === 1 ? theme.accent : tint(theme.metal, 0.08), 3.0 + k * 0.72, 1.28, -5.6 + (k % 2) * 0.3);
    // windsock
    b.beam([-6.5, 0.8, 4.5], [-6.5, 7.2, 4.5], 0.1, metalC, null, true);
    const sock = (r0, r1, l, x, c) => b.add(cyl(r1, r0, l, 8, 1, true), c, -6.5 + x, 6.95, 4.5, 0, 0, -HALF_PI - 0.25);
    sock(0.42, 0.33, 1.0, 0.5, theme.accent); sock(0.33, 0.24, 0.9, 1.43, markC); sock(0.24, 0.16, 0.8, 2.25, theme.accent);
    // light posts
    for (const s of [-1, 1]) {
      const x = s * 6.6, z = -1.5 + s * 3.8;
      b.add(box(0.5, 0.3, 0.5), concC, x, 0.85, z);
      b.add(cyl(0.1, 0.13, 5, 6), metalC, x, 3.3, z);
      b.add(box(0.9, 0.22, 0.45), darkMetal, x - s * 0.3, 5.85, z);
      glow.add(box(0.7, 0.08, 0.35), '#ffffff', x - s * 0.3, 5.72, z);
    }
    glow.add(new THREE.TorusGeometry(7.2, 0.28, 4, 8), '#ffffff', 0, 0.86, 0, HALF_PI, 0, Math.PI / 8);
    glow.add(new THREE.IcosahedronGeometry(0.8, 0), '#ffffff', 5.4, 9.8, 3.6);
    glow.add(box(0.5, 0.12, 8.5), '#ffffff', 0, 1.72, 0, -0.12, 0, 0);
    const g = new THREE.Group(); g.position.copy(p.pos); g.rotation.y = p.yaw;
    g.add(new THREE.Mesh(b.build(), vcMat)); const gm = new THREE.Mesh(glow.build(), padMat); g.add(gm); padGlow.push(gm);
    group.add(g);
  }

  // ---------- cooling tower steam ----------
  const PUFFS = 9, steamCount = steamSources.length * PUFFS;
  const steamMat = new THREE.MeshStandardMaterial({ color: theme.steam, emissive: theme.steam, emissiveIntensity: theme.toon ? 0 : 0.35, roughness: 1, flatShading: theme.flat, transparent: theme.steamOp < 1, opacity: theme.steamOp, depthWrite: theme.steamOp >= 1 });
  owned.push(steamMat);
  // detailed themes get soft camera-facing steam; the stylised themes keep their solid puffs
  const softSteam = !!theme.detail;
  const steam = softSteam ? null : new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, theme.flat ? 0 : 2), steamMat, Math.max(1, steamCount));
  if (steam) { steam.frustumCulled = false; steam.name = 'steam'; group.add(steam); }
  const steamPuffs = softSteam ? createPuffs(Math.max(1, steamSources.length * 28), { color: theme.steam, opacity: 0.85, name: 'steam' }) : null;
  if (steamPuffs) group.add(steamPuffs.mesh);
  const steamBase = new THREE.Color(theme.steam), warm = new THREE.Color('#3a2a14');
  const steamM = new THREE.Matrix4(), steamS = new THREE.Vector3(), steamP = new THREE.Vector3(), steamQ = new THREE.Quaternion();
  let steamT = 0;

  // ---------- smoke from damaged and burning structures ----------
  const SMOKE_SRC = 24, SMOKE_P = 12;
  const smoke = createPuffs(SMOKE_SRC * SMOKE_P, { color: theme.neon ? '#2a2238' : '#34312d', opacity: 0.42, name: 'damage-smoke' });
  group.add(smoke.mesh);
  function poseBridge(v, e) {
    const B = v.bridge;
    v.group.position.y = B.baseY - B.drop * e;
    v.group.rotation.z = B.tilt * e; v.group.rotation.x = B.roll * e;
  }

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
        if (v.bridge) poseBridge(v, 1);
        else { v.group.scale.set(1.12, v.squash, 1.12); v.group.rotation.z = v.tilt; v.group.rotation.x = v.tiltX; }
        for (const g of v.glows) g.visible = false;
      } else if (t.hp / t.maxHp < 0.55) { v.state = 'damaged'; v.mesh.material = scorchedMat; }
    }
  }

  function reset() {
    for (const v of visuals.values()) {
      v.state = 'ok'; v.collapse = 0; v.pulse = 0; v.mesh.material = vcMat;
      v.group.scale.set(1, 1, 1); v.group.rotation.x = 0; v.group.rotation.z = 0;
      if (v.bridge) v.group.position.y = v.bridge.baseY;
      for (const g of v.glows) g.visible = true;
    }
  }

  function update(dt, mood, time) {
    // windows and lights follow the mood
    const night = mood ? mood.night : 0;
    windowMat.color.copy(winDay).lerp(winNight, night);
    windowMatB.color.copy(winDay).lerp(winNightB, night);
    workMat.color.copy(workDay).lerp(workNight, night);
    power.update(dt); { const pw = power.state.level; plantWindowMat.color.copy(winDay).lerp(windowMat.color, pw); plantWorkMat.color.copy(workDay).multiplyScalar(0.5).lerp(workMat.color, pw); }
    padMat.color.copy(padBase).multiplyScalar(theme.detail ? 0.55 - 0.3 * night : 0.85 - 0.35 * night);
    const blink = (Math.sin(time * 3.2) > 0.2) ? 1 : 0.25;
    if (lighthouses.length) {      // one white flash every 6 s; the beams sweep at night and in fog
      const fog = 1 - (game.world?.weather?.vis ?? 1), on = night > 0.25 || fog > 0.25;
      for (const L of lighthouses) {
        const alive = L.v.state !== 'destroyed', ph = ((time + L.ph) % 6) / 6, flash = Math.exp(-Math.pow((ph - 0.5) * 9, 2));
        L.lamp.visible = alive; L.lamp.scale.setScalar(0.6 + flash * 0.9);
        L.beams.visible = alive && on; L.beams.rotation.y = -(time + L.ph) / 6 * TAU;
      }
      lighthouseLampMat.color.setRGB(1, 0.96, 0.85).multiplyScalar(0.35 + 0.65 * Math.max(night, 0.4));
    }
    beaconMat.color.setRGB(1 * blink, 0.19 * blink, 0.19 * blink);
    for (const v of visuals.values()) {
      if (v.pulse > 0) { v.pulse = Math.max(0, v.pulse - dt * 5); if (v.state !== 'destroyed' && !v.bridge) { const k = 1 + Math.sin(v.pulse * Math.PI) * 0.035; v.group.scale.set(k, 1 / k, k); } }
      if (v.collapse > 0 && v.collapse < 1 && v.bridge) {
        v.collapse = Math.min(1, v.collapse + dt / 1.6);
        poseBridge(v, v.collapse * v.collapse);           // falls, accelerating
      } else if (v.collapse > 0 && v.collapse < 1) {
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
    if (steamPuffs) {
      // more, smaller, varied puffs: a billowing column with a dense core instead of a few soft blobs
      const SP = 28;
      for (const src of steamSources) {
        if (!src.target.alive) continue;
        for (let k = 0; k < SP; k++, i++) {
          const life = (steamT * 0.05 + k / SP) % 1, vary = 0.7 + 0.6 * (0.5 + 0.5 * Math.sin(k * 3.71));
          const r = (6 + life * 30) * vary * (0.55 + 0.45 * Math.min(1, life * 5));
          const bx = Math.sin(k * 7.1) * (3 + 9 * life), bz = Math.cos(k * 4.3) * (3 + 9 * life);
          steamPuffs.set(i, src.x + wx * life * life * 16 + bx, src.y + 2 + life * 120 + Math.sin(k * 2.3) * 4 * life, src.z + wz * life * life * 16 + bz, r,
            Math.min(1, life * 8) * (1 - smoothstep(0.5, 1, life)) * (0.75 + 0.25 * vary));
        }
      }
      steamPuffs.commit(i);
      // at night the steam is not a light source: almost black, a faint warm underglow only while the plant's floods are on
      warm.setRGB(0.012, 0.008, 0.003).multiplyScalar(night * power.state.level);
      steamPuffs.light(mood, 0.25 * (1 - night * 0.7), 0.96, warm);
    } else {
      steamMat.color.copy(steamBase).multiplyScalar(1 - night * 0.75); steamMat.emissive.copy(steamBase).multiplyScalar(1 - night * 0.85);
    }
    if (steam) for (const src of steamSources) {
      const alive = src.target.alive;
      for (let k = 0; k < PUFFS; k++, i++) {
        const life = ((steamT * 0.055 + k / PUFFS) % 1), r = alive ? (9 + life * 30) * Math.min(1, life * 6) * (1 - smoothstep(0.75, 1, life)) : 0.0001;
        steamP.set(src.x + wx * life * life * 14 + Math.sin(k * 7.1) * 5, src.y + 4 + life * 115, src.z + wz * life * life * 14 + Math.cos(k * 4.3) * 5);
        steamS.set(r, r * 0.85, r); steamM.compose(steamP, steamQ, steamS); steam.setMatrixAt(i, steamM);
      }
    }
    if (steam) steam.instanceMatrix.needsUpdate = true;
    // smoke: a dark column from every damaged or destroyed structure (heavier when destroyed)
    let si = 0;
    for (const v of visuals.values()) {
      if (v.state === 'ok' || si >= SMOKE_SRC * SMOKE_P) continue;
      const t = v.target, big = v.state === 'destroyed' ? 1.5 : 1, h0 = v.bridge ? t.dims.deckY - (v.state === 'destroyed' ? 4 : 0) : t.pos.y + (t.height || 8) * (v.state === 'destroyed' ? 0.35 : 0.8);
      for (let k = 0; k < SMOKE_P; k++, si++) {
        const life = (steamT * 0.12 + k / SMOKE_P + Math.abs(t.pos.x * 0.37 % 1)) % 1;
        smoke.set(si, t.pos.x + wx * life * 9 + Math.sin(k * 5.3) * 1.5 * life, h0 + life * 30 * big, t.pos.z + wz * life * 9 + Math.cos(k * 3.1) * 1.5 * life, (1.6 + life * 6) * big, Math.min(1, life * 6) * (1 - life));
      }
    }
    smoke.commit(si);
    smoke.light(mood, 0.25, 0.6);
  }

  function dispose() {
    unsub.forEach(u => u());
    smoke.dispose(); steamPuffs?.dispose(); power.dispose();
    group.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    owned.forEach(m => m.dispose());
    group.removeFromParent();
  }

  return { group, update, reset, sync, dispose, visuals };
}
