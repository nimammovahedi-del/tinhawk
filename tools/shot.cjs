// Headless page runner + screenshot helper (uses the installed Edge/Chrome through puppeteer-core).
//
//   node tools/shot.cjs <page> [out.png] [--w 1280] [--h 720] [--wait "<js expr>"] [--script file.js]
//                       [--ms 500] [--full] [--timeout 60000]
//
//   <page>     path relative to the project root, e.g. index.html or dev/flight.html?auto=1
//   --wait     JS expression polled in the page until truthy (default: window.__ready === true)
//   --script   a JS file whose contents are evaluated in the page (may be async, last expression /
//              returned promise value is printed as JSON on a line starting with RESULT:)
//   --ms       extra settle time before the screenshot
//   --dir      folder for screenshots the page script takes itself with `await window.__shot('name')`
//              (default: the folder of out.png, else test-output). Lets one run capture a sequence.
// It starts its own static server on a free port, prints page console errors, and exits non-zero
// if the page threw an uncaught error. Safe to run several copies at once.
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const { start } = require('./serve.cjs');

const BROWSER = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/opt/pw-browsers/chromium',
].find(p => fs.existsSync(p));

function parseArgs(argv) {
  const o = { _: [], w: 1280, h: 720, wait: 'window.__ready === true', ms: 500, timeout: 60000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--full') o.full = true;
    else if (a.startsWith('--')) o[a.slice(2)] = argv[++i];
    else o._.push(a);
  }
  return o;
}

async function launch() {
  return puppeteer.launch({
    executablePath: BROWSER, headless: true,
    args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--mute-audio',
      '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
      // Linux CI and containers run as root, where Chrome refuses to start with its sandbox on
      ...(process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : [])],
  });
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const page0 = (o._[0] || 'index.html').replace(/^\/+/, '');
  const out = o._[1];
  const { server, port } = await start(0);
  const browser = await launch();
  let failed = false;
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: Number(o.w), height: Number(o.h), deviceScaleFactor: 1 });
    page.on('console', m => { if (m.type() === 'error' || m.type() === 'warn' || o.verbose) console.log(`[page ${m.type()}]`, m.text()); });
    page.on('pageerror', e => { failed = true; console.log('[pageerror]', e.stack || e.message); });
    const shotDir = path.resolve(o.dir || (out ? path.dirname(out) : 'test-output'));
    await page.exposeFunction('__shot', async name => {
      fs.mkdirSync(shotDir, { recursive: true });
      const file = path.join(shotDir, String(name).replace(/[^\w.-]+/g, '_').replace(/\.png$/i, '') + '.png');
      await page.screenshot({ path: file });
      console.log('saved', path.relative(process.cwd(), file));
      return file;
    });
    await page.goto(`http://127.0.0.1:${port}/${page0}`, { waitUntil: 'load' });
    await page.waitForFunction(o.wait, { timeout: Number(o.timeout) }).catch(e => { failed = true; console.log('[wait timed out]', o.wait); });
    if (o.script) {
      const code = fs.readFileSync(o.script, 'utf8');
      const result = await page.evaluate(`(async () => { ${code} })()`).catch(e => { failed = true; return { error: e.message }; });
      console.log('RESULT:' + JSON.stringify(result));
    }
    await new Promise(r => setTimeout(r, Number(o.ms)));
    if (out) {
      fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
      await page.screenshot({ path: out, fullPage: !!o.full });
      console.log('saved', out);
    }
  } finally {
    await browser.close();
    server.close();
  }
  process.exit(failed ? 1 : 0);
}

module.exports = { launch, BROWSER };
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
