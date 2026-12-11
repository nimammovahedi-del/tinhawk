// Map: the valley (the original map). A fictional mountain valley with a village, a power station and
// a relay hill, a river trench with a road bridge, a lake and a rock gorge. Everything here is pure data
// or pure functions (no three.js, no imports from the world modules): see docs/MAPS.md.
//
// The layout and the terrain shape were moved here unchanged from world/layout.js and world/terrain.js;
// the dressing (farms, hamlets, roads, forests, river works...) is built by world/plan.js (builder 'valley').
import { fbm, smoothstep, clamp } from '../../core/math.js';
import { catmull, polyDist } from './curve.js';

// ---------------------------------------------------------------- layout (units: metres, +X east, +Z south)
const LAYOUT = {
  worldHalf: 2200,        // terrain spans [-2200, 2200] on X and Z
  cell: 20,               // terrain grid cell size
  playRadius: 1350,       // beyond this the mountain rim rises; treat as out of bounds
  spawnRadius: 1200,      // enemies appear on a ring of roughly this radius
  spawnAltitude: [110, 240],
  ceiling: 420,           // soft altitude limit for everything
  sites: {
    village: { id: 'village', name: 'Brindle Hollow', x: -260, z: 120, radius: 125 },
    plant: { id: 'plant', name: 'Kessler Power Station', x: 280, z: -160, radius: 135, rot: -0.5 },
    relay: { id: 'relay', name: 'Relay Hill', x: 40, z: 400, radius: 45, hill: 58 },
    // extra sites: only defended in missions that enable them (world.enableSite)
    bridge: { id: 'bridge', name: 'Brindle Bridge', x: 20, z: -50, radius: 70, extra: true },
    farms: { id: 'farms', name: 'Hollin Farm', x: -770, z: -70, radius: 70, extra: true },
  },
  // The road bridge over the river trench. axis = unit direction of the deck (west to east), rotY = three.js
  // rotation.y that maps local +X onto the axis. The deck runs from -length/2 to +length/2 along the axis.
  bridge: { x: 20, z: -50, axis: [0.9928, -0.1197], rotY: 0.12, length: 132, width: 12, deckY: 2.2, clearance: 12 },
  // Launch pads for the player's interceptors. y is filled in from the terrain at load.
  pads: [
    { id: 'pad-a', name: 'PAD A', label: 'Village', x: -110, z: 30, yaw: Math.PI * 1.5 },                  // rail points east over open ground, away from the village roofs
    { id: 'pad-b', name: 'PAD B', label: 'Plant', x: 150, z: -40, yaw: Math.PI * 0.75 },                   // rail points away from the plant halls and towers
    { id: 'pad-c', name: 'PAD C', label: 'Relay Hill', x: 62, z: 384, yaw: 0 },
  ],
  // Forward launch sites used by missions. Only the pads a mission activates can be deployed from.
  forwardPads: [
    { id: 'pad-d', name: 'FARM STRIP', label: 'West fields', x: -660, z: -150, yaw: -Math.PI / 2 },
    { id: 'pad-e', name: 'KESTREL POST', label: 'Gorge shoulder', x: 440, z: -640, yaw: 3.266 },      // rail points at the gorge mouth
    { id: 'pad-f', name: 'LAKESIDE', label: 'Lake Marrow', x: 510, z: 610, yaw: 2.13 },               // rail points out over the lake
  ],
};

// ---------------------------------------------------------------- terrain features
/** Water surface height. The river ("the Cut") and Lake Marrow sit in a trench below the valley floor. */
const WATER_LEVEL = -11;
/** River centreline, north to south: [x, z, distanceAlong]. It ends in the lake. */
const RIVER = catmull([[170, -1400], [150, -1180], [178, -960], [112, -760], [60, -540], [36, -330], [12, -170], [20, -50], [42, 70], [150, 178], [300, 238], [410, 372], [432, 520], [345, 662], [235, 765]]);
const RIVER_HALF = 31;                                  // half-width of the water at the centre of a reach
const LAKE = { x: 215, z: 795, rx: 165, rz: 92 };       // Lake Marrow, a rough ellipse
/** The gorge ("Kestrel Gap") through the north-east massif: floor centreline, valley mouth first. */
const GORGE = catmull([[470, -400], [560, -520], [612, -660], [722, -762], [800, -880], [902, -992], [1010, -1100], [1150, -1240], [1300, -1400], [1460, -1570]]);
const GORGE_HALF = 30;                                  // half-width of the flat floor
/** Flat hilltop for the forward launch site on the west shoulder of the gorge. */
const POST = { x: 440, z: -640, y: 72, r: 30 };

const _r = { d: 0, s: 0 };
/** Half-width of the water at distance s along the river (it meanders between narrow and wide reaches). */
function riverHalfAt(s) { return RIVER_HALF + 7 * Math.sin(s * 0.0125 + 1.3) + 4 * Math.sin(s * 0.031); }
/** < 1 inside the lake outline, 1 on the shore, > 1 outside. */
function lakeField(x, z) {
  const a = Math.atan2(z - LAKE.z, x - LAKE.x), wob = 1 + 0.13 * Math.sin(a * 3 + 0.7) + 0.07 * Math.sin(a * 5 + 2.1);
  return Math.hypot((x - LAKE.x) / (LAKE.rx * wob), (z - LAKE.z) / (LAKE.rz * wob));
}
/** Gorge floor height at distance s along it: it climbs gently from the valley to the pass. */
function gorgeFloorAt(s) { return 5 + 42 * clamp(s / 900, 0, 1.25) + 30 * clamp((s - 1125) / 900, 0, 1); }

function rawHeight(x, z) {
  const { village, plant, relay } = LAYOUT.sites;
  const dV = Math.hypot(x - village.x, z - village.z) - village.radius;
  const dP = Math.hypot(x - plant.x, z - plant.z) - plant.radius;
  const flat = smoothstep(50, 520, Math.min(dV, dP));
  // rolling hills that fade out to a flat valley floor around the sites
  let h = Math.max(0, fbm(x * 0.0036 + 7.3, z * 0.0036 + 2.1) - 0.36) * 190 * flat;
  h += fbm(x * 0.02 + 3, z * 0.02 + 9, 3) * 2.2 * flat;   // small undulation
  // relay hill with a flat top
  const dR = Math.hypot(x - relay.x, z - relay.z);
  const k = smoothstep(230, 48, dR);
  h = h * (1 - k) + relay.hill * k;
  // mountain rim around the play area
  const r = Math.hypot(x, z);
  const rim = smoothstep(LAYOUT.playRadius - 150, LAYOUT.playRadius + 650, r);
  h += rim * (150 + 460 * Math.pow(fbm(x * 0.0016 + 40, z * 0.0016 + 11), 1.5));

  // north-east massif with the gorge cut through it
  const g = polyDist(GORGE, x, z, _r), gd = g.d, gs = g.s;
  if (gd < 420) {
    const along = smoothstep(0, 190, gs) * smoothstep(-135, 130, dP - 135);
    const lump = 0.72 + 0.56 * fbm(x * 0.006 + 21, z * 0.006 + 5);
    h += 135 * along * lump * smoothstep(400, 95, gd);
    if (gd < 130) {
      const floor = gorgeFloorAt(gs), w = Math.max(0, gd - GORGE_HALF) / 62;
      const wall = floor + 175 * Math.pow(w, 1.55) + (gd > GORGE_HALF ? 3 * fbm(x * 0.03, z * 0.03 + 8, 2) : 0);
      const fade = 1 - smoothstep(1900, 2150, r);                 // the pass runs on into the mountains, out of sight
      h = h + (Math.min(h, wall) - h) * fade * smoothstep(-40, 60, gs);
    }
  }
  // flat hilltop for the forward post
  const dPost = Math.hypot(x - POST.x, z - POST.z);
  if (dPost < 120) { const k2 = smoothstep(105, POST.r, dPost); h = h * (1 - k2) + POST.y * k2; }

  // the river trench and the lake basin, below the valley floor
  const rv = polyDist(RIVER, x, z, _r), rd = rv.d, rs = rv.s;
  const reach = 1 - smoothstep(1130, 1330, r);                    // the river rises out of a dry ravine at the rim
  if (reach > 0 && rd < 190) {
    const hw = riverHalfAt(rs), bank = 24 + 0.6 * Math.max(0, h);      // steep banks: a real corridor to fly in
    const bed = WATER_LEVEL - 3.4 + 3.0 * smoothstep(hw * 0.3, hw, rd);      // deepest in the middle, shallow at the edge
    const cut = bed + (h - bed) * smoothstep(hw, hw + bank, rd);
    h = h + (Math.min(h, cut) - h) * reach;
  }
  const lf = lakeField(x, z);
  if (lf < 1.5) {
    const bed = WATER_LEVEL - 5.5 + 5.1 * smoothstep(0.45, 1.0, lf);
    const cut = bed + (h - bed) * smoothstep(1.0, 1.42, lf);
    h = Math.min(h, cut);
  }
  return h;
}

export default {
  id: 'valley',
  name: 'Brindle Valley',
  description: 'A farmed mountain valley: a village, a power station and a relay hill, cut by a river trench and a rock gorge.',
  builder: 'valley',                 // world/plan.js builds the valley's roads, farms, forests and river works
  seeds: { targets: 20261, plan: 90210 },
  layout: LAYOUT,
  terrain: { waterLevel: WATER_LEVEL, river: RIVER, riverHalf: RIVER_HALF, riverHalfAt, lake: LAKE, lakeField, gorge: GORGE, gorgeHalf: GORGE_HALF, gorgeFloorAt, post: POST, rawHeight },
  // which water surfaces world/water.js draws
  water: { river: true, lake: true, sea: null },
  // the three base sites every map has (ids are roles the HUD, defense, waves and AI know):
  // village = the settlement, plant = the critical infrastructure, relay = the signal mast
  roles: { village: 'village', plant: 'power station', relay: 'relay hill' },
  // named routes published as world.routes (built by plan.js / actors.js); see docs/MAPS.md
  routes: {
    convoy: 'Main road: west hamlet, through Brindle Hollow, over Brindle Bridge to the plant gate',
    east: 'East road: plant north gate, past the mouth of Kestrel Gap',
    gorge: 'Kestrel Gap floor, 14 m up, valley mouth to the pass',
    river: 'The Cut, 3.5 m over the water, from the north into Lake Marrow',
    post: 'Track up to Kestrel Post', gorgeTrack: 'Dirt track on the gorge floor', lakeside: 'Lane down the east bank to the lakeside camp',
  },
  landmarks: ['bridge', 'gorgeMouth', 'gorgeExit', 'post', 'lake', 'plantGate', 'searchlights', 'passGate', 'footbridge', 'weir', 'jetty', 'farmStrip', 'lakeside', 'farm', 'village', 'plant', 'relay'],
  // enemy approach: spawn ring radius and altitude come from the layout; any bearing is open
  approach: { ring: LAYOUT.spawnRadius, altitude: LAYOUT.spawnAltitude, bearings: null, sea: null },
  sky: { conditions: 'day', fogScale: 1 },
  dressing: { trees: { conifer: 0.42, broadleaf: 0.58 }, fields: true, forest: true, clutter: 'farmland' },
};
