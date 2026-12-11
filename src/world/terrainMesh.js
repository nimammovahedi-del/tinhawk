// Renders the height field from terrain.js with the same triangulation heightAt() uses.
import * as THREE from 'three';
import { hash2, smoothstep } from '../core/math.js';
import { LAYOUT } from './layout.js';
import { heights, GRID_N, GRID_V } from './terrain.js';

export function buildTerrainMesh(theme, mat) {
  const HALF = LAYOUT.worldHalf, CELL = LAYOUT.cell;
  const cg0 = new THREE.Color(theme.grass[0]), cg1 = new THREE.Color(theme.grass[1]), cr = new THREE.Color(theme.rock), cs = new THREE.Color(theme.snow);
  const cf = theme.fields.map(f => new THREE.Color(f)), c = new THREE.Color();
  const colorAt = (x, y, z, slope) => {
    if (y < 1.0) {
      const u = x * 0.92 + z * 0.39, v = -x * 0.39 + z * 0.92;
      c.copy(cf[Math.floor(hash2(Math.floor(u / 64), Math.floor(v / 46)) * cf.length)]);
    } else {
      const j = (hash2(x | 0, z | 0) - 0.5);
      c.copy(cg0).lerp(cg1, smoothstep(3, 70, y + j * 16));
      c.lerp(cr, Math.max(smoothstep(120, 210, y + j * 30), smoothstep(0.55, 0.9, slope)));
      c.lerp(cs, smoothstep(300, 380, y + j * 40) * (1 - smoothstep(0.7, 1.1, slope) * 0.6));
    }
    const k = 1 + (hash2((x * 3) | 0, (z * 3) | 0) - 0.5) * 0.07;
    c.multiplyScalar(k);
    return c;
  };
  const vx = i => -HALF + i * CELL, hAt = (i, j) => heights[j * GRID_V + i];
  let geo;
  if (theme.flat) {
    // non-indexed: one flat colour per triangle
    const tris = GRID_N * GRID_N * 2, pos = new Float32Array(tris * 9), col = new Float32Array(tris * 9);
    let o = 0;
    const tri = (i0, j0, i1, j1, i2, j2) => {
      const x0 = vx(i0), z0 = vx(j0), y0 = hAt(i0, j0), x1 = vx(i1), z1 = vx(j1), y1 = hAt(i1, j1), x2 = vx(i2), z2 = vx(j2), y2 = hAt(i2, j2);
      const slope = (Math.max(y0, y1, y2) - Math.min(y0, y1, y2)) / CELL;
      colorAt((x0 + x1 + x2) / 3, (y0 + y1 + y2) / 3, (z0 + z1 + z2) / 3, slope);
      pos[o] = x0; pos[o + 1] = y0; pos[o + 2] = z0; pos[o + 3] = x1; pos[o + 4] = y1; pos[o + 5] = z1; pos[o + 6] = x2; pos[o + 7] = y2; pos[o + 8] = z2;
      for (let k = 0; k < 9; k += 3) { col[o + k] = c.r; col[o + k + 1] = c.g; col[o + k + 2] = c.b; }
      o += 9;
    };
    for (let j = 0; j < GRID_N; j++) for (let i = 0; i < GRID_N; i++) { tri(i, j, i, j + 1, i + 1, j); tri(i + 1, j, i, j + 1, i + 1, j + 1); }
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  } else {
    const pos = new Float32Array(GRID_V * GRID_V * 3), col = new Float32Array(GRID_V * GRID_V * 3), idx = new Uint32Array(GRID_N * GRID_N * 6);
    for (let j = 0; j < GRID_V; j++) for (let i = 0; i < GRID_V; i++) {
      const o = (j * GRID_V + i) * 3, y = hAt(i, j);
      const slope = Math.max(Math.abs(hAt(Math.min(i + 1, GRID_N), j) - y), Math.abs(hAt(i, Math.min(j + 1, GRID_N)) - y)) / CELL;
      pos[o] = vx(i); pos[o + 1] = y; pos[o + 2] = vx(j);
      colorAt(vx(i), y, vx(j), slope); col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b;
    }
    let o = 0;
    for (let j = 0; j < GRID_N; j++) for (let i = 0; i < GRID_N; i++) {
      const a = j * GRID_V + i, b = a + 1, d = a + GRID_V, e = d + 1;
      idx[o++] = a; idx[o++] = d; idx[o++] = b; idx[o++] = b; idx[o++] = d; idx[o++] = e;
    }
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, mat('#ffffff', { vc: true }));
  mesh.name = 'terrain';
  mesh.matrixAutoUpdate = false;
  return mesh;
}
