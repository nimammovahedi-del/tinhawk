// Tinhawk brand mark as an inline SVG string (same geometry as brand/tinhawk-mark-on-dark.svg): an orange
// hawk diving inside goggle corner brackets. `mono` draws it in currentColor (for the one-colour OSD look);
// otherwise it uses the brand palette (see brand/README.md).
const BRACKETS = 'M4 26V4H26M74 4H96V26M96 74V96H74M26 96H4V74';
const HAWK = 'M50 4 57 26 96 66 60 52 55 70 64 94 50 85 36 94 45 70 40 52 4 66 43 26Z';
/** The mark as an SVG element string; `cls` goes on the svg, `mono` uses currentColor. */
export function markSvg(cls = '', mono = false) {
  return `<svg class="${cls}" viewBox="0 0 100 100" aria-hidden="true" focusable="false">`
    + `<path d="${BRACKETS}" fill="none" stroke="${mono ? 'currentColor' : '#ece8de'}" stroke-width="8" stroke-linecap="square"/>`
    + `<path d="${HAWK}" fill="${mono ? 'currentColor' : '#f05a24'}" transform="translate(54.07 54.07) rotate(135) scale(.64) translate(-50 -49)"/></svg>`;
}
