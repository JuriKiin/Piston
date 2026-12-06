// End-to-end check of the Profiler panel against a real game, outside the Mac editor:
//   node Plugins/profiler/test/browser-check.mjs [outDir]
// Serves the repo, runs Samples/NeonWarden (arena, boss fight) in headless Chromium with the repo's engine, opens the panel page in a
// second tab with a stand-in for the editor's `window.piston` bridge (game.profile is routed to the game tab's loop.profiler exactly the
// way Bridge/web/play.js does), records, turns on deep mode, runs auto-tune, saves to a scratch copy of project.piston.json, writes a
// report, and screenshots each tab. Needs Playwright (`require('playwright')`).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const out = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), 'piston-profiler-check'));
fs.mkdirSync(out, { recursive: true });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'profiler-project-'));
fs.copyFileSync(path.join(root, 'Samples/NeonWarden/project.piston.json'), path.join(scratch, 'project.piston.json'));

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.woff2': 'font/woff2' };
const gamePage = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#000}canvas{width:960px;height:540px;display:block}</style>
<canvas id="game"></canvas>
<script type="importmap">{"imports":{"@piston/":"/Engine/web/"}}</script>
<script type="module">
globalThis.__PISTON_PROJECT__ = { scenes: './scenes', prefabs: './prefabs', sceneIds: ['title', 'arena'], resolution: [1920, 1080] };
await import('./scripts/GameContent.js');
const { startGame } = await import('/Engine/web/Player.js');
window.__loop = await startGame({ canvas: document.getElementById('game'), startScene: 'arena' });
</script>`;
const server = http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (url === '/Samples/NeonWarden/__profile.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(gamePage); }
    const file = path.join(root, url);
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ args: ['--enable-precise-memory-info'] });
const ctx = await browser.newContext({ viewport: { width: 1180, height: 760 }, deviceScaleFactor: 1 });
const errors = [];
const game = await ctx.newPage();
game.on('pageerror', (e) => errors.push(`game: ${e.message}`));
game.on('console', (m) => { if (m.type() === 'error') errors.push(`game console: ${m.text()}`); });
await game.goto(`${base}/Samples/NeonWarden/__profile.html`);
await game.waitForFunction(() => window.__loop && window.NeonWarden?.director, null, { timeout: 20000 });
// Heavy part of the game: the boss fight, with the player kept alive (no one is steering it).
await game.evaluate(() => { window.NeonWarden.director.toBoss(); setInterval(() => { const p = window.NeonWarden.player; if (p) { p.hp = p.maxHp; p.invuln = 5; } }, 200); });

// The same request handler the editor's Game view has (Bridge/web/play.js `profiler`).
async function gameProfile(args) {
    return game.evaluate((a) => {
        const loop = window.__loop, p = loop?.profiler;
        if (!p) return { notRunning: true, editorState: 'stopped' };
        const r = (() => {
            switch (a.action) {
                case 'start': return p.start({ deep: a.deep });
                case 'stop': return p.stop();
                case 'deep': p.setDeep(a.deep); return p.status();
                case 'resetDeep': p.resetDeep(); return p.status();
                case 'poll': return p.on ? p.poll(a.since ?? 0) : { status: p.status(), playState: loop.playState };
                case 'set': return p.setTunable(a.id, a.value);
                case 'resetTunables': return p.resetTunables();
                default: throw new Error('Unknown profiler action ' + a.action);
            }
        })();
        if (a.action === 'poll') r.editorState = 'playing';
        return JSON.parse(JSON.stringify(r)); // what crossing the bridge does
    }, args);
}
const panel = await ctx.newPage();
panel.on('pageerror', (e) => errors.push(`panel: ${e.message}`));
panel.on('console', (m) => { if (m.type() === 'error') errors.push(`panel console: ${m.text()}`); });
await panel.exposeFunction('__bridge', async (op, args) => {
    if (op === 'game') return gameProfile(args);
    if (op === 'info') return { open: true, name: 'NeonWarden' };
    if (op === 'readText') return fs.readFileSync(path.join(scratch, args.path), 'utf8');
    if (op === 'writeText') {
        if (!(args.path === 'project.piston.json' || args.path.startsWith('profiles/'))) throw new Error('not allowed ' + args.path);
        const f = path.join(scratch, args.path); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, args.text); return true;
    }
    if (op === 'confirm') return true;
    throw new Error('unknown op ' + op);
});
await panel.addInitScript(() => {
    const call = (op, args) => window.__bridge(op, args);
    window.piston = Object.freeze({
        platform: 'editor-panel', notify() {}, close() {},
        ui: { confirm: (t, ok) => call('confirm', { text: t, ok }) },
        project: { info: () => call('info'), readText: (p) => call('readText', { path: p }), writeText: (p, t) => call('writeText', { path: p, text: t }), list: async () => [], exists: async () => false },
        game: { profile: (action, args) => call('game', Object.assign({}, args || {}, { action })) },
    });
});
await panel.goto(`${base}/Plugins/profiler/ui/index.html`);
const shot = (name) => panel.screenshot({ path: path.join(out, name) });
const tab = async (name) => { await panel.click(`#tabs button[data-tab="${name}"]`); await panel.waitForTimeout(400); };

await panel.waitForFunction(() => window.pprof?.recording && window.pprof?.poll?.summary?.frames > 30, null, { timeout: 40000 }).catch(async (e) => {
    const p = await panel.evaluate(() => ({ rec: window.pprof?.recording, running: window.pprof?.running, seq: window.pprof?.seq, msg: document.getElementById('msg').textContent }));
    const g = await game.evaluate(() => ({ seq: window.__loop?.profiler?.seq, steps: window.__loop?.simSteps, vis: document.visibilityState }));
    console.log(JSON.stringify({ p, g, errors }));
    throw e;
});
await panel.waitForTimeout(4000);
const basic = await panel.evaluate(() => ({ tiles: [...document.querySelectorAll('.tile')].map((t) => t.innerText.replace(/\n/g, ' ')), findings: window.pprof.findings.map((f) => `${f.severity} ${f.id}: ${f.title}`), summary: window.pprof.poll.summary, grid: window.pprof.poll.scene.grid, mem: window.pprof.poll.memory }));
await shot('1-findings.png');
await tab('breakdown'); await shot('2-breakdown-basic.png');

await panel.check('#deep');
await panel.waitForTimeout(5000);
const deep = await panel.evaluate(() => ({ deep: window.pprof.poll.deep, findings: window.pprof.findings.map((f) => `${f.severity} ${f.id}: ${f.title}`), engine: window.pprof.engine.map((e) => e.engine) }));
await tab('breakdown'); await shot('3-breakdown-deep.png');
await tab('scene'); await shot('4-scene.png');
await tab('memory'); await shot('5-memory.png');
await tab('engine'); await shot('6-engine.png');
await tab('findings'); await shot('7-findings-deep.png');
await panel.uncheck('#deep');
await panel.waitForTimeout(1500);

// Auto-tune on the live game
await tab('settings');
await panel.check('#tuneVisual');
await panel.click('#tune2');
await panel.waitForFunction(() => window.pprof.tuning === false && window.pprof.tune, null, { timeout: 120000 });
await panel.waitForTimeout(600);
const tune = await panel.evaluate(() => window.pprof.tune);
await shot('8-settings-autotune.png');
// Keep a setting: switch the grid to "auto" in the settings list, then Save to project.
await panel.selectOption('select[data-tun="gridCellSize"]', '"auto"');
await panel.waitForTimeout(1200);
let saved = null;
if (await panel.isEnabled('#saveProj')) { await panel.click('#saveProj'); await panel.waitForTimeout(500); saved = JSON.parse(fs.readFileSync(path.join(scratch, 'project.piston.json'), 'utf8')); }
await panel.click('#report'); await panel.waitForTimeout(500);
const reports = fs.existsSync(path.join(scratch, 'profiles')) ? fs.readdirSync(path.join(scratch, 'profiles')) : [];
if (reports[0]) fs.copyFileSync(path.join(scratch, 'profiles', reports[0]), path.join(out, 'report.md'));

// With post-processing off (auto-tune's pick in a software renderer), the game is fast: deep mode now shows what the occasional slow frame is.
await panel.check('#deep');
await panel.waitForTimeout(9000);
const fast = await panel.evaluate(() => ({ summary: window.pprof.poll.summary, spikes: window.pprof.poll.deep?.spikes?.slice(0, 5), timings: window.pprof.poll.deep?.timings?.slice(0, 8), findings: window.pprof.findings.map((f) => `${f.severity} ${f.id}: ${f.title}`) }));
await tab('breakdown'); await panel.evaluate(() => { document.getElementById('pane').scrollTop = 10000; }); await shot('10-breakdown-fast-deep.png');
await tab('findings'); await shot('11-findings-fast-deep.png');
await panel.uncheck('#deep');

// Hover tooltip
await tab('findings');
const box = await panel.locator('#chartBox').boundingBox();
await panel.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2);
await panel.waitForTimeout(400);
await panel.screenshot({ path: path.join(out, '9-tooltip.png'), clip: { x: 0, y: 0, width: 1180, height: 400 } });

const result = { basic, deep, fast, tune, saved: saved ? { tuning: saved.tuning, fixedHz: saved.fixedHz, engine: saved.engine } : null, reports, errors };
fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ tiles: basic.tiles, findings: basic.findings, deepFindings: deep.findings, fastFindings: fast.findings, fastSpikes: fast.spikes, engine: deep.engine, tune: tune?.changes, saved: result.saved, reports, errors }, null, 2));
await browser.close();
server.close();
process.exit(errors.length ? 1 : 0);
