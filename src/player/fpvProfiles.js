// First-person camera profile of each airframe: how its goggle feed differs from the standard Warden's.
// Pure data (Node tests read it). Only the camera and the feed use it: the flight model never sees it.
//
//   fov        degrees added to the base FOV (the pilot's own FOV setting stays the base)
//   speedFov   x the extra FOV that speed adds (how much the view stretches when fast)
//   tilt       degrees of extra camera uptilt on top of the pilot's uptilt (+ = looks higher)
//   hoverTilt  degrees the view tips up when slow (a tailsitter stands on its tail); fades out between
//              hoverFade[0] and hoverFade[1] m/s of speed, and only part of it applies on the ground
//   lens       x the feed's barrel distortion, chromatic aberration, grain and vignette
//   vib        camera vibration: wash x prop-wash wobble, buzz x motor / strain buzz at buzzHz,
//              sway: degrees of slow airborne frame sway at swayHz (a heavy frame wallowing),
//              rumble x the high-speed rumble, impact x hit shake, gust: degrees of slow wind wander
//              (a tiny frame blown about; grows with speed), rattle: how much the frame parts in view
//              jump on a hit
export const FPV_DEFAULT = Object.freeze({
  fov: 0, speedFov: 1, tilt: 0, hoverTilt: 0, hoverFade: [8, 24],
  lens: Object.freeze({ barrel: 1, ca: 1, grain: 1, vignette: 1 }),
  vib: Object.freeze({ wash: 1, buzz: 1, buzzHz: 55, sway: 0, swayHz: 1, rumble: 1, impact: 1, gust: 0, rattle: 0.3 }),
});

export const FPV_PROFILES = {
  // Warden: the reference quad
  standard: {},
  // Wisp: light racer, camera low in a skinny stack: wider, twitchy fine buzz, cleaner small HD-ish camera
  light: { fov: 5, speedFov: 1.1, vib: { buzz: 1.7, buzzHz: 78, wash: 1.25, impact: 1.15, rattle: 0.5 }, lens: { grain: 0.85 } },
  // Anvil: looks out through the bumper cage: narrower, slow heavy sway, low buzz, hard hits that rattle the bars
  heavy: { fov: -4, speedFov: 0.85, vib: { buzz: 0.55, buzzHz: 36, wash: 0.7, sway: 0.45, swayHz: 0.8, impact: 1.3, rattle: 1 }, lens: { vignette: 1.15 } },
  // Tern: long-range cruiser: the steadiest, cleanest picture, a little less uptilt for cruising
  endurance: { tilt: -4, vib: { buzz: 0.35, wash: 0.45, impact: 0.9, rattle: 0.2 }, lens: { grain: 0.75, ca: 0.75 } },
  // Dart: camera in the bullet nose: the cone's rim rings the picture, big speed stretch, high-speed rumble
  sprint: { fov: -3, speedFov: 1.7, vib: { buzz: 1.2, buzzHz: 70, wash: 0.5, rumble: 3, impact: 1.1, rattle: 0.4 }, lens: { vignette: 1.35, ca: 1.3 } },
  // Gannet: tailsitter wing: tips up when slow or hovering, levels out in the glide; smooth glide
  wing: { fov: 3, hoverTilt: 18, hoverFade: [6, 20], vib: { buzz: 0.5, buzzHz: 48, wash: 0.6, sway: 0.2, swayHz: 0.6, rattle: 0.4 } },
  // Midge: ducted micro: tiny fisheye camera with more lens bend and a noisier feed, blown about by the wind
  micro: { fov: 10, speedFov: 0.8, vib: { buzz: 1.3, buzzHz: 92, wash: 1.4, gust: 1.4, impact: 0.9, rattle: 0.6 }, lens: { barrel: 3, ca: 1.2, grain: 1.7, vignette: 1.4 } },
  // Drayman: heavy hex: narrower, steady heavy sway, low buzz
  hex: { fov: -4, speedFov: 0.85, vib: { buzz: 0.6, buzzHz: 40, wash: 0.6, sway: 0.35, swayHz: 0.65, impact: 0.85, rattle: 0.7 }, lens: { vignette: 1.1 } },
};

/** The full profile of an airframe (unknown ids get the standard one); defaults filled in. */
export function fpvProfile(id) {
  const p = FPV_PROFILES[id] || {};
  return {
    ...FPV_DEFAULT, ...p,
    lens: { ...FPV_DEFAULT.lens, ...(p.lens || {}) },
    vib: { ...FPV_DEFAULT.vib, ...(p.vib || {}) },
  };
}

/** Degrees of extra uptilt for a profile at a speed (m/s); `ground` 0..1 is how settled on the ground it is. */
export function profileTilt(prof, speed, ground = 0) {
  let t = prof.tilt || 0;
  if (prof.hoverTilt) {
    const [a, b] = prof.hoverFade || [8, 24];
    const x = Math.min(1, Math.max(0, (speed - a) / Math.max(0.1, b - a)));
    const slow = 1 - x * x * (3 - 2 * x);
    t += prof.hoverTilt * slow * (1 - 0.55 * ground);       // on the pad only part of it, so the pad stays in view
  }
  return t;
}
