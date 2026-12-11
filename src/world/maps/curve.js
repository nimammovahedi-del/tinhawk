// Curve helpers for map terrain definitions (pure, no three.js, no world imports).
import { clamp } from '../../core/math.js';

/** Catmull-Rom through control points [[x, z], ...] sampled about every `step` m: [[x, z, distanceAlong], ...]. */
export function catmull(ctrl, step = 12) {
  const out = [], n = ctrl.length;
  for (let i = 0; i < n - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)], p1 = ctrl[i], p2 = ctrl[i + 1], p3 = ctrl[Math.min(n - 1, i + 2)];
    const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), k = Math.max(2, Math.round(len / step));
    for (let j = 0; j < k; j++) {
      const u = j / k, u2 = u * u, u3 = u2 * u;
      out.push([
        0.5 * (2 * p1[0] + (p2[0] - p0[0]) * u + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * u2 + (3 * p1[0] - p0[0] - 3 * p2[0] + p3[0]) * u3),
        0.5 * (2 * p1[1] + (p2[1] - p0[1]) * u + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * u2 + (3 * p1[1] - p0[1] - 3 * p2[1] + p3[1]) * u3),
      ]);
    }
  }
  out.push(ctrl[n - 1].slice());
  let s = 0; out[0][2] = 0;
  for (let i = 1; i < out.length; i++) { s += Math.hypot(out[i][0] - out[i - 1][0], out[i][1] - out[i - 1][1]); out[i][2] = s; }
  out.length_ = s;
  return out;
}
/** Distance from (x, z) to a dense polyline [[x, z, s], ...]; res = { d, s } with s = distance along the line. */
export function polyDist(poly, x, z, res) {
  let best = Infinity, bs = 0;
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i], b = poly[i + 1], ex = b[0] - a[0], ez = b[1] - a[1];
    const u = clamp(((x - a[0]) * ex + (z - a[1]) * ez) / (ex * ex + ez * ez), 0, 1);
    const dx = x - a[0] - ex * u, dz = z - a[1] - ez * u, d2 = dx * dx + dz * dz;
    if (d2 < best) { best = d2; bs = a[2] + (b[2] - a[2]) * u; }
  }
  res.d = Math.sqrt(best); res.s = bs;
  return res;
}
