// The deployed pages must keep their look when nothing but the page itself loads.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test-output', 'site-build');

test('built pages carry their own styling, logo and icon sizes', t => {
  t.after(() => fs.rmSync(OUT, { recursive: true, force: true }));
  execFileSync(process.execPath, [path.join(ROOT, 'site/build.cjs'), 'test-output/site-build'], { cwd: ROOT });
  const pages = fs.readdirSync(OUT).filter(f => f.endsWith('.html'));
  assert.ok(pages.length >= 7);
  for (const name of pages) {
    const html = fs.readFileSync(path.join(OUT, name), 'utf8');
    assert.ok(!/<link rel="stylesheet"/.test(html), `${name} still needs a separate stylesheet`);
    assert.ok(html.includes('.play-cell'), `${name} has no styling inside it`);
    assert.ok(html.includes('src="data:image/svg+xml;base64,'), `${name} has no logo inside it`);
    assert.ok(!html.includes('%SITE_URL%'), `${name} has an unreplaced address`);
    for (const [svg] of html.replace(/<style>[\s\S]*?<\/style>/g, '').matchAll(/<svg\b[^>]*>/g)) {
      assert.match(svg, / width="\d+" height="\d+"/, `${name}: an icon has no size of its own`);
    }
  }
  assert.ok(fs.readFileSync(path.join(OUT, 'play/index.html'), 'utf8').includes('src="data:image/svg+xml;base64,'));
});
