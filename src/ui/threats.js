// What the Enemy drones page says about each type: one entry per enemy, in the order Long Watch brings them in.
// Speeds, rams, damage, size and points come from src/enemies/types.js, so they cannot drift from the game.
// Pure data and functions (tests/unit/threats.test.js).
import { ENEMY_TYPES } from '../enemies/types.js';
import { modelRadius } from '../enemies/models.js';
import { WAVES } from '../systems/waves.js';

// light: the running light over the drone ([colour, words]); the colours are the beacon colours in enemies/models.js
export const THREATS = [
  { id: 'scout', role: 'Light raider', does: 'Quick and jumpy. It comes in with others and breaks away when you close fast.', beat: 'Come in from behind.', light: ['#ffe000', 'Yellow, steady'] },
  { id: 'kamikaze', role: 'Dive drone', does: 'Cruises high, then dives into a site at nearly twice the speed.', beat: 'Catch it before it dives.', light: ['#ff0000', 'Deep red, fast strobe'] },
  { id: 'delta', role: 'One-way attack drone', does: 'Flies to a site in a vee and dives on it. It never dodges, but it rarely comes alone.', beat: 'Ram the one in the middle: its warhead takes the drones beside it.', light: ['#ff6a00', 'Orange, double blink'] },
  { id: 'bomber', role: 'Bomber', does: 'Slow and heavy. It flies over a site dropping bombs while its escorts screen it.', beat: 'One boosted ram, past the escorts.', light: ['#ff9000', 'Orange wingtip pair, slow blink'] },
  { id: 'splitter', role: 'Swarm carrier', does: 'Opens up near its target and bursts into four swarmlets.', beat: 'Kill it before it bursts.', light: ['#20ff40', 'Green, double blink'] },
  { id: 'swarmlet', role: 'Swarm', does: 'Tiny and weak, but it comes in a cloud that scatters when you charge.', beat: 'Wait until they bunch up.', light: ['#60ff90', 'Mint, steady, small'] },
  { id: 'tether', role: 'Linked pair', does: 'Two drones joined by a link that shields both of them.', beat: 'Fly through the link first, then ram one before it returns.', light: ['#00e8ff', 'Cyan and white, alternating'] },
  { id: 'carrier', role: 'Boss', does: 'The mothership. It parks near a site and keeps launching drones. Its core is shielded while a pod is left.', beat: 'Four pods first, then the core.', light: ['#ffffff', 'White, slow blink'], damage: 'Via drones' },
  { id: 'carrierPod', role: 'Part of the Carrier', does: 'One of the four engines that shield the Carrier\'s core. Losing one stops its launches for a while.', beat: 'Two rams, or one boosted.', light: ['#ff9000', 'Orange, steady'], with: 'carrier' },
  { id: 'hunter', role: 'Interceptor', does: 'It is after you, not the sites. A tone warns you when it locks on.', beat: 'Break late, then ram it from behind.', light: ['#ff10d0', 'Magenta, fast double strobe'], damage: 'Rams you' },
  { id: 'heavy', role: 'Armour', does: 'Slab-sided and slow to turn. A slow ram bounces off its plates.', beat: 'Dive or boost past 151 km/h.', light: ['#ff4000', 'Red-orange, slow pulse'] },
  { id: 'runner', role: 'Low raider', does: 'Hugs the valley floor, too low to dive on.', beat: 'Meet it head-on, or at bends.', light: ['#b4ff00', 'Lime, triple blink, underneath'] },
  { id: 'decoy', role: 'Lure', does: 'Built to look like a bomber and draw you away from the real one.', beat: 'Leave it and find the bomber.', light: ['#ff9000', 'Like a bomber, but quick, short blinks'] },
  { id: 'spotter', role: 'Support', does: 'Unarmed. While it circles a site, every hit there does a third more damage.', beat: 'Down it first.', light: ['#30a0ff', 'Blue and white, alternating'] },
  { id: 'lance', role: 'Loitering drone', does: 'Circles over a site looking for a target, then drops almost straight down.', beat: 'Come from above. Its camera looks down.', light: ['#ff30a0', 'Pink, slow pulse'] },
  { id: 'longbow', role: 'Standoff bomber', does: 'Circles half a kilometre out and sends in four glide bombs, one at a time.', beat: 'Two rams, before its racks are empty.', light: ['#ff9000', 'Orange and red, alternating'] },
  { id: 'arrow', role: 'Dropped by the Longbow', does: 'A guided bomb on a straight glide to its target.', beat: 'Cut across its line.', light: ['#ff3000', 'Red-orange, fast strobe, small'], with: 'longbow' },
  { id: 'screamer', role: 'Jet attack drone', does: 'The jet version of the Delta, too fast to run down from behind without boost.', beat: 'Get out in front and meet it head-on.', light: ['#ff0030', 'Red and amber, alternating'] },
  { id: 'jammer', role: 'Support', does: 'Breaks up your video link while it hovers. Moving, it jams less.', beat: 'Chase it so it runs, then ram it.', light: ['#a020ff', 'Violet, pulsing'] },
  { id: 'courier', role: 'Fast runner', does: 'Follows a route low and fast, and escapes if it reaches the end.', beat: 'Boost, or cut the corner.', light: ['#1a6bff', 'Blue, steady'] },
];

const def = t => ENEMY_TYPES[t.id];
export const threatName = t => def(t).name;
const hits = d => (d.launch ? ENEMY_TYPES[d.launch.type].damage : d.bomb ? d.bomb.damage : d.damage) || 0;

/** The numbers on the right of the page: [label, value for the bar, text, unit]. */
const NUMBERS = [
  ['Cruise', d => d.speed * 3.6, v => Math.round(v), 'km/h'],
  ['Top speed', d => Math.max(d.speed, ...['diveSpeed', 'dashSpeed', 'attackSpeed', 'fleeSpeed', 'jinkSpeed'].map(k => d[k] || 0)) * 3.6, v => Math.round(v), 'km/h'],
  ['Rams to down', d => d.hp, v => v, ''],
  ['Site damage', hits, v => v || 'None', ''],
  ['Points', d => d.score, v => v.toLocaleString('en-US'), ''],
];
export function threatStats(t) {
  return NUMBERS.map(([label, get, text, unit]) => {
    const v = get(def(t)), max = Math.max(...THREATS.map(x => get(def(x)))), own = label === 'Site damage' && t.damage;
    return { label: label === 'Site damage' && (def(t).bomb || def(t).launch) ? 'Damage per bomb' : label, rel: max ? v / max : 0, text: own || String(text(v)), unit: own ? '' : unit };
  });
}
/** Overall size in metres (the drone's bounding circle). */
export const threatSize = t => Math.round(modelRadius(t.id) * 2);
/** Where the player first meets it in Long Watch. */
export function threatSeen(t) {
  const i = WAVES.findIndex(w => w.groups.some(g => g.type === (t.with || t.id)));
  return i < 0 ? 'Missions and challenges' : `Long Watch from wave ${i + 1}`;
}
