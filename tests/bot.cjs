// Headless bot test: launches the game in Edge/Chrome with the built-in autopilot flying,
// records console errors, an FPS log and gameplay events, takes screenshots, and fails if the
// game errors, stalls, or the bot cannot play it.
//
//   node tests/bot.cjs [--secs 90] [--theme A] [--mission m3] [--map coast] [--wave 1] [--w 1280] [--h 720] [--min-fps 25] [--out test-output/bot]
//
// Without --mission the bot plays the endless mode. With --mission it flies that mission and restarts it
// whenever it ends, so a long run exercises the debrief and restart path too.
//
// Results: <out>/report.json, <out>/fps.csv, <out>/shot-*.png. Exit code 0 = pass.
const fs = require('fs');
const path = require('path');
const { start } = require('../tools/serve.cjs');
const { launch } = require('../tools/shot.cjs');

function args(argv) {
  const o = { secs: 90, theme: '', mission: '', map: '', wave: 1, w: 1280, h: 720, 'min-fps': 25, out: 'test-output/bot', shots: 5 };
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[++i];
  return o;
}

(async () => {
  const o = args(process.argv.slice(2));
  const outDir = path.resolve(o.out); fs.mkdirSync(outDir, { recursive: true });
  const { server, port } = await start(0);
  const browser = await launch();
  const consoleErrors = [], pageErrors = [];
  let report = null;
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: Number(o.w), height: Number(o.h), deviceScaleFactor: 1 });
    page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('pageerror', e => pageErrors.push(e.stack || e.message));
    const url = `http://127.0.0.1:${port}/index.html?bot=1${o.theme ? '&theme=' + o.theme : ''}${Number(o.wave) > 1 ? '&wave=' + o.wave : ''}${o.mission ? '&mission=' + o.mission : ''}${o.map ? '&map=' + encodeURIComponent(o.map) : ''}`;
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForFunction('window.__ready === true', { timeout: 60000 });

    // instrument: count events inside the page
    await page.evaluate(() => {
      const g = window.__game, B = window.__bot = { counts: {}, kills: {}, deaths: {}, rams: 0, maxEnemies: 0, launches: 0, results: [], phases: [], bonuses: {} };
      g.events.on('*', (n, p) => {
        B.counts[n] = (B.counts[n] || 0) + 1;
        if (n === 'enemy:killed' && p && p.enemy) { const k = p.enemy.type + ':' + p.cause; B.kills[k] = (B.kills[k] || 0) + 1; }
        if (n === 'player:destroyed' && p) B.deaths[p.cause] = (B.deaths[p.cause] || 0) + 1;
        if (n === 'ram') B.rams++;
        if (n === 'player:launch') B.launches++;
        if ((n === 'mission:complete' || n === 'mission:failed') && p && p.result) B.results.push({ success: !!p.result.success, reason: p.result.reason, score: p.result.score, medal: p.result.medal, time: Math.round(p.result.time || 0) });
        if (n === 'mission:phase' && p && p.phase) B.phases.push(p.phase.id || p.phase.name);
        if (n === 'skill:bonus' && p) B.bonuses[p.kind] = (B.bonuses[p.kind] || 0) + 1;
      });
      setInterval(() => { B.maxEnemies = Math.max(B.maxEnemies, g.enemies.list.length); }, 250);
    });

    const secs = Number(o.secs), shots = Number(o.shots);
    for (let i = 1; i <= shots; i++) {
      await new Promise(r => setTimeout(r, (secs * 1000) / shots));
      await page.screenshot({ path: path.join(outDir, `shot-${i}.png`) });
      // if the run ended, restart so the bot keeps exercising the game
      await page.evaluate(() => { const g = window.__game; if (g.state === 'gameover' || g.state === 'debrief') { window.__bot.gameovers = (window.__bot.gameovers || 0) + 1; g.startMission(); } });
    }

    report = await page.evaluate(() => {
      const g = window.__game, B = window.__bot, log = g.perf.log.filter(e => e.state === 'playing');
      const fps = log.map(e => e.fps), avg = fps.reduce((a, b) => a + b, 0) / Math.max(1, fps.length);
      return {
        errors: window.__errors, state: g.state, simTime: +g.time.now.toFixed(1), wave: g.systems.waves.index,
        mission: g.mission && g.mission.def ? { id: g.mission.def.id, state: g.mission.state, phase: g.mission.phase && (g.mission.phase.id || g.mission.phase.name), time: Math.round(g.mission.time || 0), objectives: (g.mission.objectives || []).map(ob => `${ob.id}:${ob.state}`) } : null,
        score: g.systems.score.score, kills: g.systems.score.kills, stats: g.systems.score.stats,
        sites: Object.fromEntries(Object.entries(g.systems.defense.sites).map(([k, v]) => [k, +v.integrity.toFixed(3)])),
        bot: B, fpsAvg: +avg.toFixed(1), fpsMin: fps.length ? Math.min(...fps) : 0, worstFrameMs: Math.max(0, ...log.map(e => e.worstMs)),
        maxDrawCalls: Math.max(0, ...log.map(e => e.calls)), maxTriangles: Math.max(0, ...log.map(e => e.tris)), perfLog: g.perf.log,
      };
    });
  } finally {
    await browser.close(); server.close();
  }

  report.consoleErrors = consoleErrors; report.pageErrors = pageErrors;
  const checks = [
    ['no uncaught page errors', pageErrors.length === 0 && report.errors.length === 0],
    ['no console errors', consoleErrors.length === 0],
    ['simulation advanced', report.simTime > Number(o.secs) * 0.5 || report.bot.results.length > 0],
    ['player launched', report.bot.launches >= 1 || report.bot.rams >= 1 || (report.kills || 0) >= 1],   // the event hook attaches after load and can miss an early launch
    ...((o.mission || 'endless') === 'endless' ? [['enemies spawned', (report.bot.counts['enemy:spawn'] || 0) >= 1]] : []),   // missions open with their own beats (a ring course, a quiet first minute)
    ...((o.mission || 'endless') === 'endless' && Number(o.secs) >= 60 ? [['bot rammed at least one enemy', report.bot.rams >= 1]] : []),   // chase and timed missions give the weak autopilot no fair ram in a short run
    [`average fps >= ${o['min-fps']}`, report.fpsAvg >= Number(o['min-fps'])],
  ];
  report.checks = checks.map(([name, pass]) => ({ name, pass }));
  fs.writeFileSync(path.join(outDir, 'fps.csv'), 't,fps,worstMs,drawCalls,triangles,enemies,state\n' + report.perfLog.map(e => [e.t, e.fps, e.worstMs, e.calls, e.tris, e.enemies, e.state].join(',')).join('\n') + '\n');
  const { perfLog, ...summary } = report;
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(summary, null, 2));

  console.log(`\nFPV Interceptor bot test (${o.secs}s${o.theme ? ', theme ' + o.theme : ''}${o.mission ? ', mission ' + o.mission : ''})`);
  for (const c of report.checks) console.log(`  ${c.pass ? 'PASS' : 'FAIL'}  ${c.name}`);
  console.log(`  fps avg ${report.fpsAvg}, min ${report.fpsMin}, worst frame ${report.worstFrameMs} ms, max draw calls ${report.maxDrawCalls}, max triangles ${report.maxTriangles}`);
  console.log(`  wave ${report.wave}, score ${report.score}, kills ${report.kills}, rams ${report.bot.rams}, launches ${report.bot.launches}, deaths ${JSON.stringify(report.bot.deaths)}`);
  console.log(`  kills by type/cause ${JSON.stringify(report.bot.kills)}`);
  if (report.mission) console.log(`  mission ${JSON.stringify(report.mission)}`);
  if (report.bot.results.length) console.log(`  results ${JSON.stringify(report.bot.results)}`);
  if (Object.keys(report.bot.bonuses).length) console.log(`  skill bonuses ${JSON.stringify(report.bot.bonuses)}`);
  console.log(`  site integrity ${JSON.stringify(report.sites)}`);
  if (consoleErrors.length) console.log('  console errors:\n    ' + consoleErrors.slice(0, 10).join('\n    '));
  if (pageErrors.length) console.log('  page errors:\n    ' + pageErrors.slice(0, 10).join('\n    '));
  console.log(`  report: ${path.join(o.out, 'report.json')}`);
  process.exit(report.checks.every(c => c.pass) ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
