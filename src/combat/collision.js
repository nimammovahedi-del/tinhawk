// Pure collision helpers. Work on any {x, y, z} objects (THREE.Vector3 or plain), no allocations.
//
// Targets are upright cylinders: { pos /* centre of the footprint at ground level */, radius, height }.

/**
 * Two spheres moving linearly over one step: A from p0 to p1 (radius r0), B from q0 to q1 (radius r1).
 * Returns the normalised time of first contact in [0, 1], 0 if they already overlap at the start,
 * or null if they never touch during the step (including parallel motion at a distance).
 */
export function sweptSpheres(p0, p1, r0, q0, q1, r1) {
  const R = r0 + r1;
  // relative position of B with respect to A, and its change over the step
  const dx = q0.x - p0.x, dy = q0.y - p0.y, dz = q0.z - p0.z;
  const c = dx * dx + dy * dy + dz * dz - R * R;
  if (c <= 0) return 0;
  const ex = (q1.x - q0.x) - (p1.x - p0.x), ey = (q1.y - q0.y) - (p1.y - p0.y), ez = (q1.z - q0.z) - (p1.z - p0.z);
  const a = ex * ex + ey * ey + ez * ez;
  if (a < 1e-12) return null;                 // no relative motion and not overlapping
  const b = 2 * (dx * ex + dy * ey + dz * ez);
  if (b >= 0) return null;                    // moving apart
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t >= 0 && t <= 1 ? t : null;
}

/** Squared distance between two points. */
export function distSq(a, b) {
  const x = a.x - b.x, y = a.y - b.y, z = a.z - b.z;
  return x * x + y * y + z * z;
}

/** Parameter in [0, 1] of the point on segment a-b closest to p. */
export function closestTOnSegment(a, b, p) {
  const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
  const l2 = ux * ux + uy * uy + uz * uz;
  if (l2 < 1e-12) return 0;
  const t = ((p.x - a.x) * ux + (p.y - a.y) * uy + (p.z - a.z) * uz) / l2;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/** Squared distance from point p to segment a-b. */
export function segmentPointDistSq(a, b, p) {
  const t = closestTOnSegment(a, b, p);
  const x = a.x + (b.x - a.x) * t - p.x, y = a.y + (b.y - a.y) * t - p.y, z = a.z + (b.z - a.z) * t - p.z;
  return x * x + y * y + z * z;
}

/** Point on segment a-b at parameter t, written into out. */
export function lerpPoint(a, b, t, out) {
  out.x = a.x + (b.x - a.x) * t; out.y = a.y + (b.y - a.y) * t; out.z = a.z + (b.z - a.z) * t;
  return out;
}

/** True if a sphere (centre c, radius r) touches the upright cylinder target. */
export function sphereVsTarget(c, r, target) {
  const y0 = target.pos.y, y1 = y0 + target.height;
  if (c.y < y0 - r || c.y > y1 + r) return false;
  const dx = c.x - target.pos.x, dz = c.z - target.pos.z, R = target.radius + r;
  return dx * dx + dz * dz <= R * R;
}

/**
 * A sphere of radius r moving from p0 to p1 against an upright cylinder target (the cylinder is
 * grown by r; its ends are flat). Returns the time of first contact in [0, 1] (0 if it starts
 * inside) or null. If normalOut is given it receives the outward surface normal at contact
 * (horizontal on the side, +Y on the roof, -Y underneath).
 */
export function sweptSphereTarget(p0, p1, r, target, normalOut) {
  const cx = target.pos.x, cz = target.pos.z, R = target.radius + r;
  const yb = target.pos.y - r, yt = target.pos.y + target.height + r;
  const sx = p0.x - cx, sz = p0.z - cz, sy = p0.y;
  const dx = p1.x - p0.x, dy = p1.y - p0.y, dz = p1.z - p0.z;
  const r2 = R * R;
  const inside0 = sx * sx + sz * sz <= r2;
  if (inside0 && sy >= yb && sy <= yt) {
    if (normalOut) {
      // pick the nearest face for the push-out normal
      const radial = R - Math.sqrt(sx * sx + sz * sz), top = yt - sy, bot = sy - yb;
      if (top <= radial && top <= bot) setN(normalOut, 0, 1, 0);
      else if (bot < radial) setN(normalOut, 0, -1, 0);
      else radialNormal(normalOut, sx, sz);
    }
    return 0;
  }
  let best = null, kind = 0;
  // side wall
  const a = dx * dx + dz * dz;
  if (a > 1e-12 && !inside0) {
    const b = 2 * (sx * dx + sz * dz), c = sx * sx + sz * sz - r2;
    const disc = b * b - 4 * a * c;
    if (disc >= 0 && b < 0) {
      const t = (-b - Math.sqrt(disc)) / (2 * a);
      if (t >= 0 && t <= 1) {
        const y = sy + dy * t;
        if (y >= yb && y <= yt) { best = t; kind = 1; }
      }
    }
  }
  // roof and floor caps
  if (Math.abs(dy) > 1e-12) {
    for (let k = 0; k < 2; k++) {
      const plane = k === 0 ? yt : yb;
      if (k === 0 ? (sy < yt || dy >= 0) : (sy > yb || dy <= 0)) continue;
      const t = (plane - sy) / dy;
      if (t < 0 || t > 1 || (best !== null && t >= best)) continue;
      const x = sx + dx * t, z = sz + dz * t;
      if (x * x + z * z <= r2) { best = t; kind = k === 0 ? 2 : 3; }
    }
  }
  if (best !== null && normalOut) {
    if (kind === 1) radialNormal(normalOut, sx + dx * best, sz + dz * best);
    else setN(normalOut, 0, kind === 2 ? 1 : -1, 0);
  }
  return best;
}

function setN(o, x, y, z) { o.x = x; o.y = y; o.z = z; return o; }
function radialNormal(o, x, z) {
  const l = Math.sqrt(x * x + z * z);
  return l > 1e-9 ? setN(o, x / l, 0, z / l) : setN(o, 1, 0, 0);
}
