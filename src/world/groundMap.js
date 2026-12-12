// Procedural ground textures (no image files):
//  - detailTextures(): a small tiling noise texture (three frequency bands in R, G, B) and a matching
//    normal map, used for close-up ground and wall detail.
//  - paintGroundMap(): one large painted map of the valley floor: field parcels with crop rows, roads
//    with markings, village lanes and yards, the power station apron, ponds, and soft contact shadows
//    under buildings and trees. It is alpha-blended over the terrain's vertex colours.
import * as THREE from 'three';
import { mulberry32, hash2, vnoise, smoothstep as smooth } from '../core/math.js';
import { FIELD, fieldCell, fieldX, fieldZ, CROP, gorgeDistFast } from './plan.js';
import { heightAt, GORGE_HALF } from './terrain.js';
import { MAP } from './layout.js';

export const MACRO_EXT = 1440;   // the painted map covers x, z in [-MACRO_EXT, MACRO_EXT]

// ---------------- tiling noise ----------------
function tileNoise(size, period, seed) {
  const rng = mulberry32(seed), lat = new Float32Array(period * period);
  for (let i = 0; i < lat.length; i++) lat[i] = rng();
  const out = new Float32Array(size * size), k = period / size;
  for (let y = 0; y < size; y++) {
    const fy = y * k, y0 = Math.floor(fy), ty = fy - y0, sy = ty * ty * (3 - 2 * ty), ya = (y0 % period) * period, yb = ((y0 + 1) % period) * period;
    for (let x = 0; x < size; x++) {
      const fx = x * k, x0 = Math.floor(fx), tx = fx - x0, sx = tx * tx * (3 - 2 * tx), xa = x0 % period, xb = (x0 + 1) % period;
      const a = lat[ya + xa] + (lat[ya + xb] - lat[ya + xa]) * sx, b = lat[yb + xa] + (lat[yb + xb] - lat[yb + xa]) * sx;
      out[y * size + x] = a + (b - a) * sy;
    }
  }
  return out;
}
function tileFbm(size, period, octaves, seed) {
  const out = new Float32Array(size * size);
  let amp = 1, sum = 0;
  for (let o = 0; o < octaves; o++) {
    const n = tileNoise(size, period << o, seed + o * 17);
    for (let i = 0; i < out.length; i++) out[i] += n[i] * amp;
    sum += amp; amp *= 0.55;
  }
  // normalise to mean 0.5 with a fixed spread so shader strengths are predictable
  let mean = 0; for (let i = 0; i < out.length; i++) { out[i] /= sum; mean += out[i]; } mean /= out.length;
  let dev = 0; for (let i = 0; i < out.length; i++) dev += (out[i] - mean) ** 2; dev = Math.sqrt(dev / out.length) || 1;
  for (let i = 0; i < out.length; i++) out[i] = Math.min(1, Math.max(0, 0.5 + (out[i] - mean) / dev * 0.17));
  return out;
}

let detail = null;
/** Shared tiling detail textures: { noise, normal }. Created once. */
export function detailTextures(maxAniso = 8) {
  if (detail) return detail;
  const S = 512;
  const fine = tileFbm(S, 32, 4, 11), mid = tileFbm(S, 6, 5, 23), big = tileFbm(S, 3, 4, 37);
  const mk = () => { const c = document.createElement('canvas'); c.width = c.height = S; return c; };
  const c1 = mk(), x1 = c1.getContext('2d'), d1 = x1.createImageData(S, S);
  const c2 = mk(), x2 = c2.getContext('2d'), d2 = x2.createImageData(S, S);
  const hgt = i => fine[i] * 0.55 + mid[i] * 0.45;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x, o = i * 4;
    d1.data[o] = fine[i] * 255; d1.data[o + 1] = mid[i] * 255; d1.data[o + 2] = big[i] * 255; d1.data[o + 3] = 255;
    const xl = y * S + ((x + S - 1) % S), xr = y * S + ((x + 1) % S), yu = ((y + S - 1) % S) * S + x, yd = ((y + 1) % S) * S + x;
    let nx = (hgt(xl) - hgt(xr)) * 5.5, ny = (hgt(yu) - hgt(yd)) * 5.5, nz = 1;
    const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    d2.data[o] = (nx * 0.5 + 0.5) * 255; d2.data[o + 1] = (ny * 0.5 + 0.5) * 255; d2.data[o + 2] = (nz * 0.5 + 0.5) * 255; d2.data[o + 3] = 255;
  }
  x1.putImageData(d1, 0, 0); x2.putImageData(d2, 0, 0);
  const noise = new THREE.CanvasTexture(c1), normal = new THREE.CanvasTexture(c2);
  for (const t of [noise, normal]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = maxAniso; t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true; }
  detail = { noise, normal };
  return detail;
}

// ---------------- colour helpers ----------------
const tmpA = new THREE.Color(), tmpB = new THREE.Color();
function css(c, a = 1) { return `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${a})`; }
/** mix two sRGB hex colours (in display space, which is what a 2D canvas paints in), optional brightness and alpha */
function mixc(a, b, t, k = 1, alpha = 1) {
  tmpA.set(a); tmpB.set(b);
  const A = tmpA.getHexString(), B = tmpB.getHexString();
  const ch = i => Math.min(255, Math.round((parseInt(A.substr(i, 2), 16) * (1 - t) + parseInt(B.substr(i, 2), 16) * t) * k));
  return `rgba(${ch(0)},${ch(2)},${ch(4)},${alpha})`;
}

/**
 * Paint the big ground map.
 * @param theme  active theme (palette)
 * @param plan   ground plan from plan.js
 * @param targets, pads  world data (for footprint shadows)
 * @param size   canvas size in px (power of two)
 */
export function paintGroundMap(theme, plan, targets, pads, size = 4096, maxAniso = 8) {
  const S = size, canvas = document.createElement('canvas'); canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d');
  const k = S / (2 * MACRO_EXT), world = () => ctx.setTransform(k, 0, 0, k, S / 2, S / 2);
  const rng = mulberry32(7);
  const G0 = theme.grass[0], G1 = theme.grass[1], F = theme.fields, dirtHex = '#' + new THREE.Color(theme.rock).lerp(new THREE.Color(F[2]), 0.55).getHexString();
  const soft = theme.toon ? 0.55 : 1;      // toon theme: keep the paint simpler and cleaner

  // ---------- fields ----------
  world(); ctx.transform(FIELD.c, FIELD.s, -FIELD.s, FIELD.c, 0, 0);     // now drawing in field (u, v) coords
  const cropCol = [mixc(F[2], theme.rock, 0.3, 0.86), F[1], F[0], mixc(G0, F[1], 0.4, 1.08), F[3], mixc(theme.tree[0], G1, 0.45, 0.9), F[4]];
  const rowGap = [2.3, 3.1, 4.6, 9, 2.7, 0, 5];
  const span = Math.ceil((MACRO_EXT * 1.45) / FIELD.V);
  const m = FIELD.margin;
  function parcel(u0, v0, u1, v1, type, dir, shade, seed) {
    const w = u1 - u0, h = v1 - v0;
    ctx.fillStyle = mixc(cropCol[type], '#000000', 0, shade);
    ctx.fillRect(u0, v0, w, h);
    const gap = rowGap[type];
    if (gap > 0) {
      const dark = type === CROP.MEADOW ? 0.05 : type === CROP.STUBBLE ? 0.1 : 0.2;
      ctx.strokeStyle = `rgba(0,0,0,${dark * soft})`; ctx.lineWidth = gap * 0.46; ctx.beginPath();
      if (dir === 0) for (let v = v0 + gap * 0.5; v < v1; v += gap) { ctx.moveTo(u0, v); ctx.lineTo(u1, v); }
      else for (let u = u0 + gap * 0.5; u < u1; u += gap) { ctx.moveTo(u, v0); ctx.lineTo(u, v1); }
      ctx.stroke();
      // tramlines left by machinery
      if (type !== CROP.MEADOW) {
        ctx.strokeStyle = mixc(cropCol[type], dirtHex, 0.5, 1.12, 0.5 * soft); ctx.lineWidth = 0.7; ctx.beginPath();
        const tg = 21;
        if (dir === 0) for (let v = v0 + 7 + (seed % 5); v < v1 - 3; v += tg) { ctx.moveTo(u0, v); ctx.lineTo(u1, v); ctx.moveTo(u0, v + 1.9); ctx.lineTo(u1, v + 1.9); }
        else for (let u = u0 + 7 + (seed % 5); u < u1 - 3; u += tg) { ctx.moveTo(u, v0); ctx.lineTo(u, v1); ctx.moveTo(u + 1.9, v0); ctx.lineTo(u + 1.9, v1); }
        ctx.stroke();
      }
    }
    // headland strip and a few uneven patches
    ctx.strokeStyle = `rgba(0,0,0,${0.09 * soft})`; ctx.lineWidth = 5; ctx.strokeRect(u0 + 2.5, v0 + 2.5, w - 5, h - 5);
    for (let i = 0; i < 4; i++) {
      const px = u0 + rng() * w, py = v0 + rng() * h, r = 6 + rng() * 16;
      ctx.fillStyle = rng() < 0.5 ? `rgba(0,0,0,${0.06 * soft})` : `rgba(255,255,230,${0.05 * soft})`;
      ctx.beginPath(); ctx.ellipse(px, py, r, r * (0.4 + rng() * 0.5), rng() * 3, 0, 6.2832); ctx.fill();
    }
  }
  for (let iu = -span; iu <= span; iu++) for (let iv = -span; iv <= span; iv++) {
    const u0 = iu * FIELD.U, v0 = iv * FIELD.V, cu = u0 + FIELD.U / 2, cv = v0 + FIELD.V / 2;
    const cx = fieldX(cu, cv), cz = fieldZ(cu, cv);
    if (Math.abs(cx) > MACRO_EXT + 90 || Math.abs(cz) > MACRO_EXT + 90) continue;
    let any = plan.fieldness(cx, cz) > 0;
    for (let c = 0; c < 4 && !any; c++) any = plan.fieldness(fieldX(u0 + (c & 1) * FIELD.U, v0 + (c >> 1) * FIELD.V), fieldZ(u0 + (c & 1) * FIELD.U, v0 + (c >> 1) * FIELD.V)) > 0;
    if (!any) continue;
    const cell = fieldCell(iu, iv), seed = Math.floor(hash2(iu, iv) * 1000);
    const U0 = u0 + m, V0 = v0 + m, U1 = u0 + FIELD.U - m, V1 = v0 + FIELD.V - m;
    if (cell.type === CROP.WOOD || cell.split === 0) parcel(U0, V0, U1, V1, cell.type, cell.dir, cell.shade, seed);
    else if (cell.split === 1) {
      const mid = u0 + FIELD.U * (0.4 + hash2(iu + 5, iv) * 0.2);
      parcel(U0, V0, mid - 0.6, V1, cell.type, cell.dir, cell.shade, seed);
      parcel(mid + 0.6, V0, U1, V1, cell.type2, 1 - cell.dir, 1.9 - cell.shade, seed + 3);
    } else {
      const a = v0 + FIELD.V / 3, b = v0 + FIELD.V * 2 / 3;
      parcel(U0, V0, U1, a - 0.5, cell.type, 0, cell.shade, seed);
      parcel(U0, a + 0.5, U1, b - 0.5, cell.type2, 0, 1, seed + 1);
      parcel(U0, b + 0.5, U1, V1, (cell.type2 + 2) % 5, 0, 1.9 - cell.shade, seed + 2);
    }
  }
  // keep the fields only on the cultivated valley floor
  {
    const M = 720, mc = document.createElement('canvas'); mc.width = mc.height = M;
    const mx = mc.getContext('2d'), img = mx.createImageData(M, M);
    for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
      const x = (i + 0.5) / M * 2 * MACRO_EXT - MACRO_EXT, z = (j + 0.5) / M * 2 * MACRO_EXT - MACRO_EXT;
      img.data[(j * M + i) * 4 + 3] = plan.fieldness(x, z) * 255;
    }
    mx.putImageData(img, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalCompositeOperation = 'destination-in'; ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(mc, 0, 0, S, S);
    ctx.globalCompositeOperation = 'source-over';
  }
  world();
  const rotRect = (x, z, rotY, fn) => { ctx.save(); ctx.translate(x, z); ctx.rotate(-rotY); fn(); ctx.restore(); };
  const roundRect = (x, y, w, h, r) => { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); };

  // ---------- river banks, lake shore and the gorge floor (per-pixel overlays) ----------
  if (plan.water) {
    const rgb = h => { tmpA.set(h); return [tmpA.r, tmpA.g, tmpA.b].map(v => Math.pow(v, 1 / 2.2) * 255); };   // linear -> display
    const mixA = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    const cDirt = rgb(dirtHex), cRock = rgb(theme.rock), cG1 = rgb(G1), cG0 = rgb(G0), cWhite = rgb(theme.white), cTree = rgb(theme.tree[0]);
    const mud = mixA(cDirt, [26, 24, 20], 0.55), silt = mixA(cRock, [10, 12, 12], 0.6);
    const shingle = mixA(cRock, cWhite, soft < 1 ? 0.15 : 0.3), sand = mixA(shingle, cDirt, 0.45);
    const bankGrass = mixA(cG1, cDirt, 0.32), reedy = mixA(cTree, rgb(F[2]), 0.45);
    const scree = mixA(cRock, cWhite, 0.18), floorGrass = mixA(cG1, cRock, 0.35);
    const W = plan.water;
    const overlay = (x0, z0, x1, z1, mpp, fn) => {
      const w = Math.ceil((x1 - x0) / mpp), h = Math.ceil((z1 - z0) / mpp), oc = document.createElement('canvas'); oc.width = w; oc.height = h;
      const ox = oc.getContext('2d'), img = ox.createImageData(w, h), d = img.data, out = [0, 0, 0, 0];
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const x = x0 + (i + 0.5) * mpp, z = z0 + (j + 0.5) * mpp;
        out[3] = 0; fn(x, z, out); if (out[3] <= 0) continue;
        const o = (j * w + i) * 4; d[o] = out[0]; d[o + 1] = out[1]; d[o + 2] = out[2]; d[o + 3] = out[3] * 255;
      }
      ox.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = true; ctx.drawImage(oc, x0, z0, w * mpp, h * mpp);
    };
    const set = (out, c, a, k = 1) => { out[0] = c[0] * k; out[1] = c[1] * k; out[2] = c[2] * k; out[3] = a; };
    // river and lake: from the waterline up to the lip of the trench
    const [wx0, wz0, wx1, wz1, wmpp] = MAP.groundMap?.waterBox || [-140, -1330, 470, 940, 1.25];
    overlay(wx0, wz0, wx1, wz1, wmpp, (x, z, out) => {
      const g = plan.water.aboveWater(x, z), lip = heightAt(x, z);
      if (lip > 0.6 || W.edge(x, z) > 85) return;
      const n1 = vnoise(x * 0.09, z * 0.09), n2 = vnoise(x * 0.31 + 7, z * 0.31), n3 = vnoise(x * 0.025 + 3, z * 0.025 + 11);
      const grain = 0.86 + n2 * 0.26;
      let c;
      if (g < -0.25) c = silt;
      else if (g < 0.45 + n1 * 0.5) c = mixA(mud, silt, 0.3 * n2);
      else if (g < 1.6 + n3 * 2.6) c = n1 > 0.62 ? mixA(sand, mud, 0.3) : mixA(shingle, sand, n2);
      else {
        const t = smooth(1.6, 5.5, g - n3 * 2.5);
        c = mixA(mixA(sand, mud, 0.25), bankGrass, t);
        if (n3 > 0.55 && g < 4.2) c = mixA(c, reedy, (n3 - 0.55) * 2.2 * (0.6 + 0.4 * n2));
        if (n1 > 0.7 && g > 3) c = mixA(c, mixA(cRock, cDirt, 0.5), 0.45);      // slumped earth and bare clay
      }
      set(out, c, (1 - smooth(-1.6, 0.6, lip)) * 0.97, grain);
    });
    // Kestrel Gap: a scree and gravel floor, grassy in the middle
    const [gx0, gz0, gx1, gz1] = MAP.groundMap?.gorgeBox || [380, -1260, 1180, -330];
    if (plan.tracks) overlay(gx0, gz0, gx1, gz1, 2, (x, z, out) => {
      const gd = gorgeDistFast(x, z); if (gd > GORGE_HALF + 18) return;
      const sl = plan.slopeAt(x, z), n1 = vnoise(x * 0.07, z * 0.07), n2 = vnoise(x * 0.4, z * 0.4 + 3);
      const edge = smooth(GORGE_HALF - 14 - n1 * 8, GORGE_HALF + 2, gd);
      const c = mixA(floorGrass, scree, Math.min(1, edge + n1 * 0.25));
      set(out, c, (1 - smooth(0.7, 1.4, sl)) * (1 - smooth(GORGE_HALF + 6, GORGE_HALF + 18, gd)), 0.85 + n2 * 0.3);
    });
  }

  // ---------- forward sites ----------
  if (plan.sites) {
    const S = plan.sites, gravelC = mixc(theme.road, dirtHex, 0.5, 0.98), mown = mixc(G0, F[1], 0.3, 1.12), mownD = mixc(G0, G1, 0.5, 0.96);
    if (S.farmStrip) {
      const st = S.farmStrip.strip, len = st.b[0] - st.a[0], cx = (st.a[0] + st.b[0]) / 2, cz = st.a[1];
      ctx.fillStyle = mixc(G0, dirtHex, 0.2, 1.0, 0.8); roundRect(st.a[0] - 4, cz - st.w / 2 - 4, len + 8, st.w + 8, 6); ctx.fill();
      for (let i = 0; i < 6; i++) { ctx.fillStyle = i % 2 ? mown : mownD; ctx.fillRect(st.a[0], cz - st.w / 2 + i * st.w / 6, len, st.w / 6 + 0.05); }
      ctx.strokeStyle = mixc(dirtHex, G1, 0.3, 0.95, 0.55); ctx.lineWidth = 1.1; ctx.beginPath();
      for (const o of [-2.6, 2.6]) { ctx.moveTo(st.a[0] + 8, cz + o); ctx.lineTo(st.b[0] - 8, cz + o); } ctx.stroke();       // worn wheel tracks
      ctx.fillStyle = mixc(theme.white, G0, 0.25, 1, 0.85);
      for (const x0 of [st.a[0] + 4, st.b[0] - 10]) for (let k = -3; k <= 3; k++) ctx.fillRect(x0, cz + k * 2.6 - 0.6, 6, 1.2);   // threshold bars
      for (let x = st.a[0] + 20; x < st.b[0] - 16; x += 24) ctx.fillRect(x, cz - 0.4, 9, 0.8);                                   // centre dashes
      const hg = S.farmStrip.hangar;
      ctx.fillStyle = gravelC; roundRect(hg.x - 14, hg.z - 13, 34, 36, 5); ctx.fill();
      ctx.fillStyle = `rgba(0,0,0,${0.08 * soft})`; for (let i = 0; i < 14; i++) { ctx.beginPath(); ctx.ellipse(hg.x - 12 + rng() * 30, hg.z - 10 + rng() * 32, 1 + rng() * 3, 0.8 + rng() * 2, rng() * 3, 0, 6.2832); ctx.fill(); }
    }
    if (S.post) {
      ctx.fillStyle = mixc(theme.road, dirtHex, 0.6, 0.95, 0.9); ctx.beginPath(); ctx.ellipse(S.post.x, S.post.z, 30, 27, 0.3, 0, 6.2832); ctx.fill();
      ctx.strokeStyle = `rgba(0,0,0,${0.12 * soft})`; ctx.lineWidth = 0.9; ctx.beginPath(); ctx.arc(S.post.x, S.post.z, 19, 0.3, 4.6); ctx.stroke();
    }
    if (S.lakeside) {
      ctx.fillStyle = gravelC; ctx.beginPath(); ctx.ellipse(S.lakeside.x - 12, S.lakeside.z, 34, 30, 0, 0, 6.2832); ctx.fill();
      const { top, foot } = S.lakeside.slipway;
      ctx.lineCap = 'butt'; ctx.strokeStyle = mixc(theme.concrete, theme.road, 0.4, 0.85); ctx.lineWidth = 5.6; ctx.beginPath(); ctx.moveTo(top[0], top[1]); ctx.lineTo(foot[0], foot[1]); ctx.stroke();
      ctx.strokeStyle = `rgba(0,0,0,${0.15 * soft})`; ctx.lineWidth = 0.25; const dx = foot[0] - top[0], dz = foot[1] - top[1], L = Math.hypot(dx, dz);
      ctx.beginPath(); for (let s = 1.5; s < L; s += 1.5) { const x = top[0] + dx * s / L, z = top[1] + dz * s / L; ctx.moveTo(x + dz / L * 2.8, z - dx / L * 2.8); ctx.lineTo(x - dz / L * 2.8, z + dx / L * 2.8); } ctx.stroke(); ctx.lineCap = 'round';
    }
    // jetty landing and boathouse yard
    if (plan.water?.boathouse) { const b = plan.water.boathouse; ctx.fillStyle = mixc(dirtHex, G1, 0.3, 1, 0.9); ctx.beginPath(); ctx.ellipse(b.x - 4, b.z + 6, 16, 14, 0, 0, 6.2832); ctx.fill(); }
  }

  // ---------- farmyards and hamlets ----------
  for (const s of plan.steads) {
    ctx.save(); ctx.translate(s.x, s.z); ctx.rotate(FIELD.angle);
    const [hu, hv] = s.half;
    ctx.fillStyle = mixc(G0, dirtHex, 0.25, 1); roundRect(-hu - 6, -hv - 4, hu * 2 + 12, hv * 2 + 8, 14); ctx.fill();
    ctx.fillStyle = mixc(dirtHex, theme.road, 0.3, 1, 0.85); roundRect(-hu * 0.72, -hv * 0.62, hu * 1.44, hv * 1.24, 10); ctx.fill();
    for (let i = 0; i < 10; i++) { ctx.fillStyle = `rgba(0,0,0,${0.07 * soft})`; ctx.beginPath(); ctx.ellipse((rng() - 0.5) * hu * 1.3, (rng() - 0.5) * hv * 1.1, 3 + rng() * 9, 2 + rng() * 5, rng() * 3, 0, 6.2832); ctx.fill(); }
    ctx.restore();
  }

  // ---------- village ground, square and yards ----------
  {
    const V = plan.village;
    ctx.save(); ctx.translate(V.x, V.z); ctx.scale(1.12, 0.86);
    const g = ctx.createRadialGradient(0, 0, V.radius * 0.5, 0, 0, V.radius + 22);
    g.addColorStop(0, mixc(G0, dirtHex, 0.22, 1.02, 0.9)); g.addColorStop(1, mixc(G0, dirtHex, 0.22, 1.02, 0));
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, V.radius + 22, 0, 6.2832); ctx.fill();
    ctx.restore();
    const yardCol = [mixc(G0, F[1], 0.5, 1.1), mixc(F[2], theme.rock, 0.3, 0.9), mixc(theme.road, dirtHex, 0.5, 1.02), mixc(G1, F[3], 0.4, 0.95)];
    for (const y of plan.yards) rotRect(y.x, y.z, y.rot, () => {
      ctx.fillStyle = yardCol[y.kind]; ctx.fillRect(-y.hw, -y.hd, y.hw * 2, y.hd * 2);
      if (y.kind === 1) { ctx.strokeStyle = `rgba(0,0,0,${0.22 * soft})`; ctx.lineWidth = 0.5; ctx.beginPath(); for (let v = -y.hd + 1; v < y.hd; v += 1.3) { ctx.moveTo(-y.hw + 0.8, v); ctx.lineTo(y.hw * 0.2, v); } ctx.stroke(); }
      ctx.strokeStyle = `rgba(0,0,0,${0.2 * soft})`; ctx.lineWidth = 0.7; ctx.strokeRect(-y.hw, -y.hd, y.hw * 2, y.hd * 2);
    });
    // paved square by the chapel
    const ch = targets.find(t => t.kind === 'church');
    if (ch) rotRect(ch.pos.x, ch.pos.z, ch.dims.rotY || 0, () => { ctx.fillStyle = mixc(theme.road, theme.concrete, 0.5, 1.05); roundRect(-13, -24, 26, 46, 4); ctx.fill(); ctx.strokeStyle = `rgba(0,0,0,${0.12 * soft})`; ctx.lineWidth = 0.4; ctx.beginPath(); for (let v = -22; v < 22; v += 2.2) { ctx.moveTo(-13, v); ctx.lineTo(13, v); } ctx.stroke(); });
  }

  // ---------- power station apron ----------
  {
    const P = plan.plant, A = plan.APRON;
    ctx.save(); ctx.translate(P.x, P.z); ctx.rotate(-P.rot);      // plant local coords
    ctx.fillStyle = MAP.builder === 'valley' ? mixc(theme.road, dirtHex, 0.45, 0.98) : mixc(theme.concrete, theme.road, 0.5, 0.9); roundRect(A.x0 - 5, A.z0 - 5, A.x1 - A.x0 + 10, A.z1 - A.z0 + 10, 12); ctx.fill();   // gravel verge
    ctx.fillStyle = mixc(theme.concrete, theme.road, 0.35, 0.86); roundRect(A.x0, A.z0, A.x1 - A.x0, A.z1 - A.z0, 8); ctx.fill();
    // slab joints
    ctx.strokeStyle = `rgba(0,0,0,${0.1 * soft})`; ctx.lineWidth = 0.35; ctx.beginPath();
    for (let x = A.x0 + 8; x < A.x1; x += 8) { ctx.moveTo(x, A.z0); ctx.lineTo(x, A.z1); }
    for (let z = A.z0 + 8; z < A.z1; z += 8) { ctx.moveTo(A.x0, z); ctx.lineTo(A.x1, z); }
    ctx.stroke();
    // stains and wear
    for (let i = 0; i < 70; i++) { ctx.fillStyle = `rgba(0,0,0,${(0.04 + rng() * 0.08) * soft})`; ctx.beginPath(); ctx.ellipse(A.x0 + rng() * (A.x1 - A.x0), A.z0 + rng() * (A.z1 - A.z0), 2 + rng() * 10, 1.5 + rng() * 5, rng() * 3, 0, 6.2832); ctx.fill(); }
    // coal yard, tank bunds, substation gravel, hazard boxes (the valley's power station layout)
    if (MAP.builder === 'valley') {
    ctx.fillStyle = 'rgba(20,20,22,.7)'; roundRect(18, 82, 64, 34, 6); ctx.fill();
    ctx.fillStyle = mixc(theme.road, theme.rock, 0.5, 0.9); ctx.fillRect(-44, 80, 58, 30);
    ctx.strokeStyle = mixc(theme.white, '#c9b040', 0.6, 1, 0.75); ctx.lineWidth = 0.5;
    for (const [x, z, w, h] of [[62, -18, 30, 66], [-37, 57, 74, 6]]) ctx.strokeRect(x, z, w, h);
    }
    ctx.restore();
    // staff car park
    const cp = plan.carPark.corners;
    ctx.fillStyle = mixc(theme.road, '#202022', 0.35, 0.92); ctx.beginPath(); cp.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath(); ctx.fill();
    if (MAP.builder === 'valley') {
    ctx.save(); ctx.translate(P.x, P.z); ctx.rotate(-P.rot);
    ctx.strokeStyle = mixc(theme.white, theme.road, 0.2, 1, 0.75); ctx.lineWidth = 0.22; ctx.beginPath();
    for (let i = 0; i <= 11; i++) { const x = -50.7 + i * 5.4; ctx.moveTo(x, 133); ctx.lineTo(x, 141.5); ctx.moveTo(x, 146.5); ctx.lineTo(x, 155); }
    ctx.stroke(); ctx.restore();
    }
    // other maps: extra paved aprons (world-axis rectangles [x0, z0, x1, z1]), e.g. the coast's town quay
    for (const [x0, z0, x1, z1] of MAP.groundMap?.aprons || []) {
      ctx.fillStyle = mixc(theme.concrete, theme.road, 0.35, 0.86); roundRect(x0, z0, x1 - x0, z1 - z0, 6); ctx.fill();
      ctx.strokeStyle = `rgba(0,0,0,${0.1 * soft})`; ctx.lineWidth = 0.35; ctx.beginPath();
      for (let x = x0 + 8; x < x1; x += 8) { ctx.moveTo(x, z0); ctx.lineTo(x, z1); }
      for (let z = z0 + 8; z < z1; z += 8) { ctx.moveTo(x0, z); ctx.lineTo(x1, z); }
      ctx.stroke();
    }
  }

  // ---------- launch pad aprons ----------
  for (const p of pads) {
    ctx.fillStyle = mixc(theme.concrete, theme.road, 0.4, 0.9); ctx.beginPath(); ctx.arc(p.x, p.z, 15, 0, 6.2832); ctx.fill();
    ctx.strokeStyle = mixc(theme.white, theme.concrete, 0.3, 1, 0.7); ctx.lineWidth = 0.6; ctx.setLineDash([2.4, 1.6]); ctx.beginPath(); ctx.arc(p.x, p.z, 12.5, 0, 6.2832); ctx.stroke(); ctx.setLineDash([]);
  }

  // ---------- ponds ----------
  for (const p of plan.ponds) {
    ctx.save(); ctx.translate(p.x, p.z); ctx.rotate(-p.rot);
    ctx.fillStyle = mixc(dirtHex, G1, 0.5, 0.8, 0.9); ctx.beginPath(); ctx.ellipse(0, 0, p.rx + 5, p.rz + 5, 0, 0, 6.2832); ctx.fill();
    ctx.fillStyle = mixc(G1, theme.tree[0], 0.5, 0.9, 0.9); ctx.beginPath(); ctx.ellipse(0, 0, p.rx + 2.2, p.rz + 2.2, 0, 0, 6.2832); ctx.fill();
    ctx.fillStyle = '#2c3438'; ctx.beginPath(); ctx.ellipse(0, 0, p.rx, p.rz, 0, 0, 6.2832); ctx.fill();
    ctx.restore();
  }

  // ---------- roads ----------
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  let curRoad = null;
  const path = pts => {   // road points carried by the bridge deck are not painted on the ground
    const skip = curRoad && curRoad.onBridge; ctx.beginPath(); let pen = false;
    for (let i = 0; i < pts.length; i++) {
      if (skip && skip[i]) { pen = false; continue; }
      if (pen) ctx.lineTo(pts[i][0], pts[i][1]); else { ctx.moveTo(pts[i][0], pts[i][1]); pen = true; }
    }
  };
  const order = { track: 0, lane: 1, main: 2, service: 3 };
  const asphalt = mixc(theme.road, '#1e1e20', theme.toon ? 0 : 0.42, 1), gravel = mixc(theme.road, dirtHex, 0.45, 1.06);
  const sorted = plan.roads.slice().sort((a, b) => order[a.kind] - order[b.kind]);
  for (const r of sorted) {        // verges first so junctions stay clean
    if (r.kind === 'service') continue;
    curRoad = r; path(r.pts); ctx.strokeStyle = mixc(dirtHex, G1, 0.4, 0.95, r.kind === 'track' ? 0.45 : 0.6); ctx.lineWidth = r.width + (r.kind === 'main' ? 4 : 2.2); ctx.stroke();
  }
  for (const r of sorted) {
    curRoad = r; path(r.pts);
    if (r.kind === 'track') {
      ctx.strokeStyle = mixc(dirtHex, F[2], 0.3, 1.05, 0.9); ctx.lineWidth = r.width; ctx.stroke();
      ctx.strokeStyle = mixc(G0, dirtHex, 0.3, 0.95, 0.8); ctx.lineWidth = 0.9; ctx.stroke();
    } else if (r.kind === 'lane') {
      ctx.strokeStyle = gravel; ctx.lineWidth = r.width; ctx.stroke();
      ctx.strokeStyle = `rgba(0,0,0,${0.08 * soft})`; ctx.lineWidth = r.width * 0.28; ctx.stroke();
    } else {
      ctx.strokeStyle = r.kind === 'service' ? mixc(theme.road, '#1e1e20', theme.toon ? 0 : 0.3, 1) : asphalt; ctx.lineWidth = r.width; ctx.stroke();
      if (r.kind === 'main') {
        ctx.strokeStyle = mixc(theme.white, theme.road, 0.25, 1, 0.8); ctx.lineWidth = 0.28;
        ctx.setLineDash([3.2, 5.2]); ctx.lineCap = 'butt'; ctx.stroke(); ctx.setLineDash([]); ctx.lineCap = 'round';
      }
    }
  }
  if (!theme.toon) for (const r of sorted) {      // worn wheel paths and patch repairs on asphalt
    if (r.kind !== 'main') continue;
    for (let i = 4; i < r.pts.length; i += 3 + Math.floor(rng() * 9)) { const p = r.pts[i]; ctx.fillStyle = `rgba(0,0,0,${0.06 + rng() * 0.08})`; ctx.beginPath(); ctx.ellipse(p[0] + (rng() - 0.5) * 3, p[1] + (rng() - 0.5) * 3, 1 + rng() * 2.5, 0.8 + rng() * 1.5, rng() * 3, 0, 6.2832); ctx.fill(); }
  }

  // ---------- contact shadows ----------
  // shadowBlur is in device pixels, so shapes are drawn far off-canvas and only their blurred shadow lands on it
  const OFF = S * 3, shadowOn = (blur, a) => { ctx.shadowColor = `rgba(0,0,0,${a})`; ctx.shadowBlur = blur * k; ctx.shadowOffsetX = OFF; ctx.shadowOffsetY = 0; ctx.fillStyle = '#000'; };
  const shadowOff = () => { ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetX = 0; };
  const sh = theme.toon ? 0.28 : 0.5;
  shadowOn(5, sh);
  const off = OFF / k;   // the same offset in world units (unrotated frame)
  const box = (x, z, rotY, w, d) => { ctx.save(); ctx.translate(x - off, z); ctx.rotate(-rotY); ctx.fillRect(-w / 2 - 0.8, -d / 2 - 0.8, w + 1.6, d + 1.6); ctx.restore(); };
  const disc = (x, z, r) => { ctx.beginPath(); ctx.arc(x - off, z, r, 0, 6.2832); ctx.fill(); };
  for (const t of targets) {
    const d = t.dims || {};
    if (t.kind === 'house' || t.kind === 'hall' || t.kind === 'block' || t.kind === 'hut' || t.kind === 'substation') box(t.pos.x, t.pos.z, d.rotY || 0, d.w, d.d);
    else if (t.kind === 'church') { box(t.pos.x, t.pos.z, d.rotY || 0, 12, 24); }
    else disc(t.pos.x, t.pos.z, t.kind === 'mast' ? 3.5 : t.kind === 'coolingtower' ? 27 : t.radius * 0.95);
  }
  for (const d of plan.decor) {
    if (d.kind === 'silo' || d.kind === 'pile') disc(d.x, d.z, d.r);
    else if (d.kind === 'container') box(d.x, d.z, d.rotY, 6.1, 2.5);
    else if (d.w) box(d.x, d.z, d.rotY, d.w, d.d);
  }
  for (const v of plan.vehicles) box(v.x, v.z, v.rotY, v.type === 'truck' ? 8 : 4.2, 2);
  shadowOn(3.2, sh * 0.75);
  for (const t of plan.veg.conifers) disc(t[0], t[2], 2.1 * t[3]);
  for (const t of plan.veg.broadleaf) disc(t[0], t[2], 3.2 * t[3]);
  shadowOn(2, sh * 0.6);
  for (const h of plan.veg.hedges) box(h[0], h[2], h[3], h[4], 1.6);
  for (const b of plan.veg.bushes) disc(b[0], b[2], 1.2 * b[3]);
  shadowOff();

  // ---------- relay compound: gravel apron and cable trench scars ----------
  if (plan.relay && !theme.toon) {
    const R = plan.relay;
    ctx.fillStyle = 'rgba(132,128,118,0.82)'; ctx.beginPath(); ctx.ellipse(R.x, R.z, 17, 14, 0.5, 0, 6.2832); ctx.fill();
    ctx.strokeStyle = 'rgba(70,58,44,0.7)'; ctx.lineWidth = 0.8;
    for (const [dx, dz] of [[13, 10], [-14, 6], [6, -15]]) { ctx.beginPath(); ctx.moveTo(R.x, R.z); ctx.lineTo(R.x + dx * 0.5 + 2, R.z + dz * 0.5 - 1); ctx.lineTo(R.x + dx, R.z + dz); ctx.stroke(); }
  }
  // ---------- village road furniture: drain covers and worn patches at the kerbs ----------
  if (!theme.toon) {
    const V = plan.village;
    // a worn dashed centre line down the main street through the village
    ctx.strokeStyle = 'rgba(214,210,196,0.55)'; ctx.lineWidth = 0.14; ctx.setLineDash([3, 4.5]);
    for (const r of plan.roads) {
      if (r.kind !== 'main') continue;
      ctx.beginPath(); let on = false;
      for (const p of r.pts) { const inV = Math.hypot(p[0] - V.x, p[1] - V.z) < V.radius + 25; if (inV && !on) { ctx.moveTo(p[0], p[1]); on = true; } else if (inV) ctx.lineTo(p[0], p[1]); else on = false; }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const r of plan.roads) {
      if (r.kind !== 'main' && r.kind !== 'lane') continue;
      for (let i = 2; i < r.pts.length - 1; i += 3) {
        const a = r.pts[i - 1], b = r.pts[i]; if (Math.hypot(b[0] - V.x, b[1] - V.z) > V.radius + 10) continue;
        const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1, side = (i % 2) ? 1 : -1, o = r.width / 2 - 0.45;
        const x = b[0] - dz / l * o * side, z = b[1] + dx / l * o * side;
        rotRect(x, z, Math.atan2(-dz, dx), () => { ctx.fillStyle = 'rgba(24,24,26,0.85)'; ctx.fillRect(-0.35, -0.25, 0.7, 0.5); ctx.strokeStyle = 'rgba(120,120,118,0.6)'; ctx.lineWidth = 0.06; ctx.strokeRect(-0.35, -0.25, 0.7, 0.5); });
        if (rng() < 0.4) { ctx.fillStyle = `rgba(0,0,0,${0.05 + rng() * 0.06})`; ctx.beginPath(); ctx.ellipse(b[0] + (rng() - 0.5) * r.width * 0.6, b[1] + (rng() - 0.5) * r.width * 0.6, 0.8 + rng() * 1.6, 0.5 + rng(), rng() * 3, 0, 6.2832); ctx.fill(); }
      }
    }
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false; tex.premultiplyAlpha = true;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.anisotropy = maxAniso;
  tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  tex.userData.classMap = theme.flat || theme.toon ? null : paintClassMap(plan, targets, pads, 2048, maxAniso);
  return tex;
}

/**
 * Ground class map for the close-range terrain detail and the near-field clutter (same extent as the
 * painted map). Channels: R road surface (1 asphalt, 0.78 concrete), G loose surface (1 village
 * cobbles, 0.78 gravel lanes and yards, 0.51 dirt tracks), B fields: 0.25 / 0.44 bare soil with
 * furrows along field u / v, 0.69 / 0.94 crop rows along field u / v. Black is grass. Opaque.
 */
export function paintClassMap(plan, targets, pads, S = 2048, maxAniso = 8) {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d'), k = S / (2 * MACRO_EXT), world = () => ctx.setTransform(k, 0, 0, k, S / 2, S / 2);
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, S, S);
  // fields
  world(); ctx.transform(FIELD.c, FIELD.s, -FIELD.s, FIELD.c, 0, 0);
  const code = (type, dir) => type === CROP.GREEN ? (dir ? 240 : 176) : (type === CROP.PLOWED || type === CROP.DARK || type === CROP.STUBBLE) ? (dir ? 112 : 64) : 0;
  const parcel = (u0, v0, u1, v1, type, dir) => { const c = code(type, dir); if (!c) return; ctx.fillStyle = `rgb(0,0,${c})`; ctx.fillRect(u0, v0, u1 - u0, v1 - v0); };
  const span = Math.ceil((MACRO_EXT * 1.45) / FIELD.V), m = FIELD.margin;
  for (let iu = -span; iu <= span; iu++) for (let iv = -span; iv <= span; iv++) {
    const u0 = iu * FIELD.U, v0 = iv * FIELD.V, cx = fieldX(u0 + FIELD.U / 2, v0 + FIELD.V / 2), cz = fieldZ(u0 + FIELD.U / 2, v0 + FIELD.V / 2);
    if (Math.abs(cx) > MACRO_EXT + 90 || Math.abs(cz) > MACRO_EXT + 90) continue;
    const cell = fieldCell(iu, iv), U0 = u0 + m, V0 = v0 + m, U1 = u0 + FIELD.U - m, V1 = v0 + FIELD.V - m;
    if (cell.type === CROP.WOOD || cell.split === 0) parcel(U0, V0, U1, V1, cell.type, cell.dir);
    else if (cell.split === 1) { const mid = u0 + FIELD.U * (0.4 + hash2(iu + 5, iv) * 0.2); parcel(U0, V0, mid - 0.6, V1, cell.type, cell.dir); parcel(mid + 0.6, V0, U1, V1, cell.type2, 1 - cell.dir); }
    else { const a = v0 + FIELD.V / 3, b = v0 + FIELD.V * 2 / 3; parcel(U0, V0, U1, a - 0.5, cell.type, 0); parcel(U0, a + 0.5, U1, b - 0.5, cell.type2, 0); parcel(U0, b + 0.5, U1, V1, (cell.type2 + 2) % 5, 0); }
  }
  { // fields only where the valley floor is cultivated
    const M = 360, mc = document.createElement('canvas'); mc.width = mc.height = M;
    const mx = mc.getContext('2d'), img = mx.createImageData(M, M);
    for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) img.data[(j * M + i) * 4 + 3] = plan.fieldness((i + 0.5) / M * 2 * MACRO_EXT - MACRO_EXT, (j + 0.5) / M * 2 * MACRO_EXT - MACRO_EXT) > 0.5 ? 255 : 0;
    mx.putImageData(img, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalCompositeOperation = 'destination-in'; ctx.imageSmoothingEnabled = false; ctx.drawImage(mc, 0, 0, S, S);
    ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = '#000'; ctx.fillRect(0, 0, S, S); ctx.globalCompositeOperation = 'source-over';
  }
  world();
  const rr = (x, y, w, h) => ctx.fillRect(x, y, w, h);
  // yards, steadings, village square, apron, pads, forward sites
  ctx.fillStyle = 'rgb(0,200,0)';
  for (const y of plan.yards) { ctx.save(); ctx.translate(y.x, y.z); ctx.rotate(-y.rot); if (y.kind === 2) rr(-y.hw, -y.hd, y.hw * 2, y.hd * 2); ctx.restore(); }
  for (const s of plan.steads) { ctx.save(); ctx.translate(s.x, s.z); ctx.rotate(FIELD.angle); rr(-s.half[0] * 0.72, -s.half[1] * 0.62, s.half[0] * 1.44, s.half[1] * 1.24); ctx.restore(); }
  if (plan.sites?.post) { ctx.beginPath(); ctx.ellipse(plan.sites.post.x, plan.sites.post.z, 30, 27, 0.3, 0, 6.2832); ctx.fill(); }
  if (plan.relay) { ctx.beginPath(); ctx.ellipse(plan.relay.x, plan.relay.z, 17, 14, 0.5, 0, 6.2832); ctx.fill(); }   // relay compound gravel
  if (plan.sites?.lakeside) { ctx.beginPath(); ctx.ellipse(plan.sites.lakeside.x - 12, plan.sites.lakeside.z, 34, 30, 0, 0, 6.2832); ctx.fill(); }
  const ch = targets.find(t => t.kind === 'church');
  ctx.fillStyle = 'rgb(0,255,0)';
  if (ch) { ctx.save(); ctx.translate(ch.pos.x, ch.pos.z); ctx.rotate(-(ch.dims.rotY || 0)); rr(-13, -24, 26, 46); ctx.restore(); }
  ctx.fillStyle = 'rgb(200,0,0)';
  { const P = plan.plant, A = plan.APRON; ctx.save(); ctx.translate(P.x, P.z); ctx.rotate(-P.rot); rr(A.x0, A.z0, A.x1 - A.x0, A.z1 - A.z0); ctx.restore();
    const cp = plan.carPark.corners; ctx.fillStyle = 'rgb(255,0,0)'; ctx.beginPath(); cp.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath(); ctx.fill(); }
  ctx.fillStyle = 'rgb(200,0,0)'; for (const p of pads) { ctx.beginPath(); ctx.arc(p.x, p.z, 15, 0, 6.2832); ctx.fill(); }
  // roads (bridge spans are not on the ground)
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const V = plan.village;
  const stroke = (r, style, w) => { const skip = r.onBridge; ctx.beginPath(); let pen = false; for (let i = 0; i < r.pts.length; i++) { if (skip && skip[i]) { pen = false; continue; } if (pen) ctx.lineTo(r.pts[i][0], r.pts[i][1]); else { ctx.moveTo(r.pts[i][0], r.pts[i][1]); pen = true; } } ctx.strokeStyle = style; ctx.lineWidth = w; ctx.stroke(); };
  for (const r of plan.roads) if (r.kind === 'track') stroke(r, 'rgb(0,130,0)', r.width);
  for (const r of plan.roads) if (r.kind === 'lane') stroke(r, 'rgb(0,200,0)', r.width);
  ctx.save(); ctx.beginPath(); ctx.ellipse(V.x, V.z, (V.radius + 15) * 1.12, (V.radius + 15) * 0.86, 0, 0, 6.2832); ctx.clip();
  for (const r of plan.roads) if (r.kind === 'lane') stroke(r, 'rgb(0,255,0)', r.width);
  ctx.restore();
  for (const r of plan.roads) if (r.kind === 'main' || r.kind === 'service') stroke(r, 'rgb(255,0,0)', r.width);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace; tex.flipY = false; tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}
