// Tinhawk brand mark as an inline SVG string (same geometry as brand/tinhawk-mark.svg): a kestrel head in
// profile folded from flat sheet-metal facets, one rivet on the neck plate. `mono` draws it in currentColor
// shades (for the one-colour OSD look); otherwise it uses the brand palette (see brand/README.md).
const FACETS = [
  ['6,31 12,14 26,7 40,8 48,14 38,22 18,26', '#ece8dd', 1],
  ['18,26 38,22 48,14 47,28 44,37 30,34', '#c9c4b7', 0.78],
  ['6,31 18,26 30,34 44,37 37,58 10,58', '#8f8b81', 0.55],
  ['48,14 56,15 62,23 59,34 54,28 47,28', '#ffb238', 1],
];
const CUTS = ['38,16 42,12 46,16 42,19', '35,21 40,21 35,37 30,34'];
/** The mark as an SVG element string; `cls` goes on the svg, `mono` uses currentColor. */
export function markSvg(cls = '', mono = false) {
  let s = `<svg class="${cls}" viewBox="0 0 64 64" aria-hidden="true" focusable="false">`;
  for (const [pts, col, a] of FACETS) s += mono ? `<polygon points="${pts}" fill="currentColor" fill-opacity="${a}"/>` : `<polygon points="${pts}" fill="${col}"/>`;
  for (const pts of CUTS) s += `<polygon points="${pts}" fill="#0a0b0a"/>`;
  return s + '<circle cx="17" cy="48" r="2.8" fill="#0a0b0a"/></svg>';
}
