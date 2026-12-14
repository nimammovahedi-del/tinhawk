#!/usr/bin/env node
// Assembles the deploy folder for a static host (Cloudflare Pages): no dependencies, no build step.
//
//   node site/build.cjs [outDir]        (default: dist/ in the project root)
//
//   dist/                 the site pages: index.html, how-to-play.html, ... , 404.html, style.css, img/
//   dist/play/            the game: index.html, src/, vendor/  (exactly what the game loads at runtime)
//   dist/brand/           the logo files from brand/; ROOT_ICONS are also copied to dist/ itself, where
//                         browsers and link previews look for them, and GAME_BRAND to dist/play/brand/
//
// The site folder is copied whole except build.cjs and README.md. The game list below is everything the
// game's index.html pulls in: ./src/main.js and its static and dynamic imports (all under src/, including
// src/ui/ui.css which menus.js loads by URL) and the import map targets under vendor/three/ (build/ and
// addons/; LICENSE goes along with it). Nothing else at the project root is needed to play.
'use strict';
const fs = require('fs');
const path = require('path');

// =====================================================================================================
// SITE_URL: the public address of the deployed site, with no trailing slash. Every %SITE_URL% in the
// .html pages is replaced with it at build time (canonical links, og:url, og:image, twitter:image).
// Change it here when the site moves to its own domain.
const SITE_URL = 'https://tinhawk.pages.dev';
// =====================================================================================================

const ROOT = path.resolve(__dirname, '..');
const SITE = __dirname;
const OUT = path.resolve(ROOT, process.argv[2] || 'dist');

const BRAND = path.join(ROOT, 'brand');               // logo files -> dist/brand/ (optional)
const ROOT_ICONS = ['favicon.ico', 'favicon.svg', 'apple-touch-icon.png', 'og-image.png'];
const GAME_BRAND = ['favicon.ico', 'favicon.svg', 'apple-touch-icon.png', 'tinhawk-lockup-on-dark.svg'];  // what index.html loads
const GAME = ['index.html', 'src', 'vendor'];          // relative to the project root -> dist/play/
const SITE_SKIP = new Set(['build.cjs', 'README.md']);  // tooling and notes, not served

// Refuse to wipe anything that is not a dedicated output folder inside the project.
if (OUT === ROOT || !OUT.startsWith(ROOT + path.sep) || [SITE, BRAND, ...GAME.map(g => path.join(ROOT, g))].includes(OUT)) {
  console.error(`build: refusing to use ${OUT} as the output folder`);
  process.exit(1);
}

let files = 0, bytes = 0;
function copy(src, dst) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src)) copy(path.join(src, name), path.join(dst, name));
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (/\.html$/i.test(src) && src.startsWith(SITE + path.sep)) {
      fs.writeFileSync(dst, fs.readFileSync(src, 'utf8').split('%SITE_URL%').join(SITE_URL.replace(/\/+$/, '')));
    } else fs.copyFileSync(src, dst);
    files++; bytes += st.size;
  }
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

for (const name of fs.readdirSync(SITE)) {
  if (SITE_SKIP.has(name)) continue;
  copy(path.join(SITE, name), path.join(OUT, name));
}
if (fs.existsSync(BRAND)) {
  for (const name of fs.readdirSync(BRAND)) {
    if (/\.md$/i.test(name)) continue;
    copy(path.join(BRAND, name), path.join(OUT, 'brand', name));          // the header logo and the rest of the kit
  }
  for (const name of ROOT_ICONS) copy(path.join(BRAND, name), path.join(OUT, name));
  for (const name of GAME_BRAND) copy(path.join(BRAND, name), path.join(OUT, 'play', 'brand', name));
} else console.warn('build: no brand/ folder, the pages will have no favicon or header mark');
for (const g of GAME) {
  const src = path.join(ROOT, g);
  if (!fs.existsSync(src)) { console.error(`build: missing game file ${g}`); process.exit(1); }
  copy(src, path.join(OUT, 'play', g));
}

// Cloudflare Pages serves 404.html (at the output root) for any unknown path; without it the host answers
// unknown paths with the home page. It is copied with the rest of site/; make sure it is there.
if (!fs.existsSync(path.join(OUT, '404.html'))) { console.error('build: site/404.html is missing'); process.exit(1); }

console.log(`build: ${files} files, ${(bytes / 1048576).toFixed(1)} MB -> ${path.relative(ROOT, OUT) || '.'}`);
