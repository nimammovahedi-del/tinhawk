# Maps

Tinhawk can run on more than one map. A map is one module under `src/world/maps/<id>.js`, listed in
`src/world/maps/index.js`. Two ship today:

| id | name | sites (village / plant / relay) | default weather |
|---|---|---|---|
| `valley` (default) | Brindle Valley | Brindle Hollow / Kessler Power Station / Saddle Relay | `day` |
| `coast` | Gullhaven Coast | Gullhaven / Gullhaven Terminal / Corran Head | `seafog` |

## How the active map is chosen

The terrain height grid, `LAYOUT` and the ground plan are module-level data that every system imports
(enemy AI, HUD, signal, flight...). So the map is picked **once, when the page loads**, and a map change is a
page reload:

1. `globalThis.TINHAWK_MAP` (set before the first import, if you need it)
2. the `TINHAWK_MAP` environment variable (Node tests and tools: `TINHAWK_MAP=coast node tools/world-fingerprint.mjs`)
3. the `map` URL parameter: `index.html?map=coast`
4. otherwise `valley`. An unknown id falls back to `valley`.

`src/world/layout.js` re-exports the active map's `LAYOUT` and the definition itself as `MAP`;
`src/world/terrain.js` takes the active map's terrain (`rawHeight`, river, lake, gorge, post, water level).

## API for menus and missions

```js
import { listMaps, getMap, hasMap, ACTIVE_MAP_ID, missionMap, missionFitsActiveMap, mapUrl } from './world/maps/index.js';
listMaps()   // [{ id, name, description, sites: [{ id, name, role }], pads: [{ id, name, label }], conditions, default }]
```

In the running game:

- `game.maps.list()`: same as `listMaps()`.
- `game.maps.active`: the id of the loaded map.
- `game.maps.missionMap(missionId)`: the map a mission plays on (`null` = any map, for Long Watch).
- `game.maps.url(mapId, missionId?)`: the URL that loads that map (keeps the other query parameters).
- `game.maps.switchTo(mapId, missionId?)`: reloads on that map; with a mission id the run starts at once.
- `game.world.map`: `{ id, name, description, conditions, roles, sites: [{ id, name, role, extra, radius, pos }],
  pads: [{ id, name, label, forward, pos, yaw }], routes, routeNames, routeInfo, landmarks }`.
- `game.startMission(id)`: if the mission belongs to another map, it calls `switchTo` for you.

Start Long Watch on the coast: `index.html?map=coast&mission=endless` (or `game.maps.switchTo('coast', 'endless')`).

### Missions

A mission may declare `map: '<id>'`. Missing means `'valley'`, so all existing missions stay on the valley.
`map: null` means "any map": Long Watch (`ENDLESS`) has it, and then takes the map's own default weather.
Campaign rows (`campaign.list()`, `campaign.challenges()`) carry the resolved `map` field so a menu can group
or filter them (`missionFitsActiveMap(def)`).

## Map definition format

```js
export default {
  id: 'coast', name: 'Gullhaven Coast', description: 'one or two lines for the map menu',
  builder: 'coast',                 // 'valley' = the original hand-made plan in world/plan.js
  seeds: { targets: 20261, plan: 90210 },
  layout: {                         // what used to be LAYOUT: everything is read through it
    worldHalf, cell, playRadius, spawnRadius,
    sites: {                        // the ids are roles used by HUD, defence, waves and AI
      village: { id, name, x, z, radius },          // the settlement
      plant:   { id, name, x, z, radius, rot },     // critical infrastructure
      relay:   { id, name, x, z, radius, hill },    // the signal relay (signal.js uses it)
      bridge:  { id, name, x, z, radius, extra: true },   // optional, missions enable it
    },
    bridge: { x, z, axis, rotY, length, width, deckY, clearance },
    pads:        [{ id: 'pad-a', name, label, x, z, yaw }, ...],  // home pads a..c (Long Watch uses them)
    forwardPads: [{ id: 'pad-d', ..., forward: true }, ...],
  },
  terrain: {                        // pure functions of (x, z), no three.js
    waterLevel, river, riverHalf, riverHalfAt, lake, lakeField, gorge, gorgeHalf, gorgeFloorAt, post, rawHeight,
  },
  water: { river: true, lake: false, sea: { level: 0, extent: 9000 } },
  roles: { village: 'settlement', plant: 'critical', relay: 'signal' },
  routes: { convoy: 'what it is', ... },   // descriptions of the named routes the plan builds
  landmarks: ['lighthouse', 'arch', ...],
  approach: { ring, altitude, bearings, sea: [minDeg, maxDeg] },
  sky: { conditions: 'seafog', fogScale: 1 },  // default weather (theme.js CONDITIONS)
  flocks: [[x, z, height, radius], ...],       // optional bird flocks
  groundMap: { waterBox, gorgeBox, aprons },   // optional ground-texture overlay areas
  features: { ... },                           // map-specific shapes the plan builder shares
  // only for builder !== 'valley':
  targets(make, rng, heightAt),   // -> [target], the defended buildings (props.js kinds)
  extraTargets(make),             // -> [target], e.g. the bridge spans
  createPlan(targets, pads, kit, map),   // -> the ground plan (see below)
};
```

### The plan

`createPlan` returns the object that `groundMap.js`, `scenery.js`, `obstacles.js`, `actors.js`, `life.js`,
`water.js`, `clutter.js` and `trees.js` read. `src/world/maps/coastPlan.js` is the worked example: its return
statement lists every field. It gets a `kit` of plan helpers (`catmull`, `lineAt`, `segDist`, `gradePath`,
`bridgeGeom`, `heightAt`...) so map modules never import world modules (no import cycles).

Fields a map may leave empty: `ponds`, `lanes`, `farms`, `hamlets`, `steads`, `fenceRuns`, `pipes`,
`water.weir` (`null`), `water.bars` (`[]`), `passGate`, `footbridge`, `farmYard`.
Extra named routes go in `routeData.extra` (`{ name: [[x, z] | [x, z, y], ...] }`) and extra landmarks in
`plan.landmarks` (`{ name: { x, y, z, ... } }`); both appear in `game.world.routes` / `.landmarks`.

### Decor kinds

Everything in `plan.decor` is merged into a handful of meshes by `scenery.js` (one draw call for all of them)
and gets collision in `obstacles.js`. Kinds added for the coast: `crane` (`span, h, boom, back, rail`),
`freighter` (`len, beam, draft, free`), `trawler` (`len, tint`), `quayWall` (`a, b, top, bottom`, world
coordinates), `seaArch` (`a, b, w, under, top`, world coordinates), `ruin` (`r, h, intact`: a broken stone tower, or with `intact` a town clock tower), `sheep`,
`buoy` (`tint` 0 red can / 1 green cone, floats at the water level), `pierLight` (`r, h`). `container` takes
`tier` (stack level) for its collision height and `plain` (door end only, no ribs) for big cheap yards.
`plan.boatLoops` (closed `[[x, z], ...]` loops on open water) gets small boats under way (life.js). The sea
plane marks open water with `aFlow.z = -1` (basin `-0.6`): the water shader adds a swell and breaking crest
lines only there, and `aEdge.y` carries the surf band along the shore and round the breakwater. Targets: `lighthouse` (`dims: { r, h }`) in `props.js`, with a lamp that flashes
every 6 s and a rotating beam pair at night or in fog.

## Permanent repeaters and coast checks

A map's plan may return `signalSources: [{ name, x, y, z, height, range }]`. `world.js` adds them to the signal
system on every `mission:start` (after the director has cleared and re-added its own sources), so they hold in
every mission, Long Watch included. The valley declares none. The coast has five (east ridge mast, turbine ridge,
north-west knoll, creek end, breakwater light); `TINHAWK_MAP=coast node tools/signal-coverage.mjs` reports the
coverage at 40 m over the ground (no line of sight).

`TINHAWK_MAP=coast node tools/coast-checks.mjs` checks against the real obstacles and terrain: the clear height band
through the sea-arch passage at each offset along the span, the clear gap under the middle span of Sallow Creek
Bridge, and the convoy / east routes at road + 9 m and the river route at its own height.

## Adding a map

1. Copy `src/world/maps/coast.js` and `coastPlan.js` to `<id>.js` / `<id>Plan.js`; give everything invented,
   generic names (no real places, countries, militaries or brands).
2. Keep the site ids `village`, `plant`, `relay` and pads `pad-a`..`pad-c` (home) and `pad-d`..`pad-f`
   (forward): the HUD, defence, waves and the enemy AI key on them.
3. Register it in `src/world/maps/index.js` (`MAPS`).
4. Check it: `TINHAWK_MAP=<id> node tools/world-fingerprint.mjs` (prints counts; it must not throw),
   `node tests/bot.cjs --map <id> --mission endless --secs 60 --shots 1`, frames with
   `node tools/shot.cjs "index.html?map=<id>&hud=0&cam=x,y,z,yaw,pitch" out.png`, and add checks to
   `tests/unit/maps.test.js` (sites and pads on dry level ground, routes on the terrain, no NaN).
5. The valley must not change: `node tools/world-fingerprint.mjs` must still print `TOTAL a228f1dcd154e47e`.
