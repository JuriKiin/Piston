// Profiler panel. Polls the engine profiler in the Game view (piston.game.profile), draws it, and runs the advisor and auto-tune.
import { advise, engineWork } from './advisor.js';
import { autoTune } from './autotune.js';
import { buildReport, mergeProjectSettings, KEEPABLE } from './report.js';
import { drawChart, legendHTML, tooltipHTML, frameAt } from './charts.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const POLL_MS = 250, KEEP = 1800;

const api = (action, args) => window.piston.game.profile(action, args);

const S = {
    running: false, editorState: 'stopped', recording: false, autoRecord: true, deep: false, frozen: false,
    cols: null, seq: 0, poll: null, history: [], findings: [], engine: [], tab: 'findings',
    tune: null, tuning: false, tuneProgress: null, cancelTune: false, hover: -1, seconds: 10, project: '', lastPane: 0,
    tuneVisual: false,
    tried: new Map(), // tunable id -> value set from a finding's "Try it"
};
window.pprof = S; // for the editor self-test and debugging (Safari ▸ Develop)

function msg(text, kind = '') { const m = $('msg'); m.textContent = text; m.className = kind; }

// ---------------------------------------------------------------- polling

async function tick() {
    let p;
    try { p = await api('poll', { since: S.seq }); }
    catch (e) { msg(e.message, 'err'); return; }
    if (!p || p.notRunning) { setRunning(false, p?.editorState ?? 'stopped'); return; }
    setRunning(true, p.editorState ?? p.playState);
    if (!p.status?.on) {
        if (S.autoRecord && !S.recording) await start();
        return;
    }
    S.recording = true;
    if (p.status.seq < S.seq) resetData(); // a new game instance (Stop + Play): its profiler starts from 0
    if (p.frames) append(p.frames);
    S.poll = p;
    S.deep = !!p.status.deep;
    track(p);
    S.findings = advise(p, trendOf(S.history));
    S.engine = engineWork(S.findings);
    renderBar();
    renderTiles();
    if (!S.frozen) renderChart();
    if (performance.now() - S.lastPane > 900) renderPane();
}

function setRunning(running, editorState) {
    const was = S.running;
    S.running = running; S.editorState = editorState;
    $('empty').hidden = running;
    if (!running && was) { S.recording = false; S.tried.clear(); S.tune = null; }
    renderBar();
}

async function start() {
    resetData();
    const st = await api('start', { deep: S.deep });
    S.recording = !!st?.on;
    msg('Recording', 'ok');
}

function resetData() { S.cols = null; S.seq = 0; S.history = []; }

function append({ from, to, cols }) {
    if (!S.cols) S.cols = Object.fromEntries(Object.keys(cols).map((k) => [k, []]));
    for (const k in cols) { const a = S.cols[k]; a.push(...cols[k]); if (a.length > KEEP) a.splice(0, a.length - KEEP); }
    S.seq = to; void from;
}

function track(p) {
    S.history.push({ t: performance.now() / 1000, entities: p.scene?.entities?.total ?? 0, rebuilds: p.scene?.renderLists?.rebuilds ?? null, heap: p.memory?.heap?.usedMB ?? null });
    if (S.history.length > 80) S.history.shift(); // ~20 s
}

/** Rates over the tracked history (needs ~10 s so a spawn wave doesn't look like a leak). */
function trendOf(h) {
    if (h.length < 40) return {};
    const a = h[0], b = h[h.length - 1], dt = Math.max(1e-3, b.t - a.t);
    // growth that never falls back: compare the minimum of the last quarter with the maximum of the first quarter
    const q = Math.floor(h.length / 4), firstMax = Math.max(...h.slice(0, q).map((x) => x.entities)), lastMin = Math.min(...h.slice(-q).map((x) => x.entities));
    return {
        entitiesPerSec: lastMin > firstMax ? (lastMin - firstMax) / dt : 0,
        renderRebuildsPerSec: a.rebuilds != null && b.rebuilds != null ? (b.rebuilds - a.rebuilds) / dt : 0,
        heapMBPerSec: a.heap != null && b.heap != null ? (b.heap - a.heap) / dt : 0,
    };
}

// ---------------------------------------------------------------- header + tiles

function renderBar() {
    const st = $('state');
    st.textContent = !S.running ? 'Not running' : S.editorState === 'paused' ? 'Paused' : 'Playing';
    st.className = 'pill ' + (!S.running ? '' : S.editorState === 'paused' ? 'paused' : 'playing') + (S.recording ? ' rec' : '');
    $('rec').textContent = S.recording ? '■ Stop' : '● Record';
    $('rec').classList.toggle('on', S.recording);
    $('rec').disabled = !S.running;
    $('deep').checked = S.deep;
    $('freeze').classList.toggle('on', S.frozen);
    $('tune').disabled = !S.running || S.tuning;
    $('tune').textContent = S.tuning ? '⚡ Tuning…' : '⚡ Auto-tune';
    $('report').disabled = !S.poll;
}

function tile(k, v, unit, sub, bad = false) {
    return `<div class="tile ${bad ? 'bad' : 'ok'}"><div class="k">${k}</div><div class="v">${v}<span class="u">${unit}</span></div><div class="s">${sub}</div></div>`;
}

function renderTiles() {
    const p = S.poll, s = p?.summary, sc = p?.scene, m = p?.memory;
    if (!s || !sc) { $('tiles').innerHTML = ''; return; }
    const budget = s.refreshMs, f = (v, d = 1) => (v ?? 0).toFixed(d);
    const memV = p.processMB ? [f(p.processMB, 0), 'MB', 'game web process'] : m?.heap ? [f(m.heap.usedMB, 0), 'MB', 'JS heap'] : [f(m?.estimatedMB, 0), 'MB', 'images + canvases + audio'];
    $('tiles').innerHTML = [
        tile('FPS', f(s.fps, 0), '', `display ${Math.round(1000 / budget)} Hz`, s.fps < 1000 / budget * 0.9),
        tile('Frame', f(s.interval.avg), 'ms', `p95 ${f(s.interval.p95)} · max ${f(s.interval.max, 0)}`, s.interval.p95 > budget * 1.5),
        tile('Game work', f(s.cpu.avg, 2), 'ms', `p95 ${f(s.cpu.p95, 2)} of ${f(budget)}`, s.cpu.p95 > budget * 0.8),
        tile('Simulation', f(s.sim.avg, 2), 'ms', `${f(s.steps, 2)} steps × ${f(s.stepMs, 2)}`, s.stepMs > s.budgetMs * 0.5),
        tile('Rendering', f(s.render.avg, 2), 'ms', `post ${f(s.render.phases.post, 2)}`),
        tile('Entities', Math.round(sc.entities.active).toLocaleString(), '', `${sc.entities.inactive} inactive · ${f(s.spawnedPerSec, 0)}/s new`),
        tile('Colliders', sc.colliders.total.toLocaleString(), '', `${Math.round(s.tests).toLocaleString()} tests/frame`),
        tile('Draw calls', S.deep ? Math.round(s.drawCalls).toLocaleString() : '—', '', S.deep ? 'per frame' : 'turn on Deep mode'),
        tile('Memory', memV[0], memV[1], memV[2]),
        tile('Hitches', String(s.hitches), '', `last ${f(s.seconds, 0)} s · ${s.droppedSteps} steps dropped`, s.hitches > 2 || s.droppedSteps > 0),
    ].join('');
}

// ---------------------------------------------------------------- chart

let hitTest = () => -1;
function renderChart() {
    hitTest = drawChart($('chart'), S.cols, { budget: S.poll?.summary?.refreshMs ?? 16.7, seconds: S.seconds });
    showTip();
}

function showTip() {
    const tip = $('tip'), cross = $('cross');
    if (S.hover < 0 || !S.cols) { tip.hidden = cross.hidden = true; return; }
    const i = hitTest(S.hover);
    if (i < 0) { tip.hidden = cross.hidden = true; return; }
    cross.hidden = false; cross.style.left = `${Math.round(S.hover)}px`;
    tip.innerHTML = tooltipHTML(frameAt(S.cols, i));
    tip.hidden = false;
    const box = $('chartBox').getBoundingClientRect();
    tip.style.left = `${Math.min(S.hover + 14, box.width - tip.offsetWidth - 6)}px`;
    tip.style.top = '8px';
}

// ---------------------------------------------------------------- tabs

function renderPane() {
    S.lastPane = performance.now();
    const pane = $('pane'), p = S.poll;
    if (!p?.summary) { pane.innerHTML = `<p class="dim">${S.running ? 'Collecting frames…' : 'Press Play in Piston to start profiling.'}</p>`; return; }
    if (S.tab === 'settings' && pane.contains(document.activeElement) && document.activeElement.tagName === 'SELECT') return; // don't yank an open menu
    pane.innerHTML = ({ findings: paneFindings, breakdown: paneBreakdown, scene: paneScene, memory: paneMemory, settings: paneSettings, engine: paneEngine })[S.tab]();
}

function findingHTML(f) {
    const tried = f.fix && S.tried.has(f.fix.id) && S.tried.get(f.fix.id) === f.fix.value;
    return `<div class="finding ${f.severity}"><div class="t"><span class="sev">${f.severity}</span><span>${esc(f.title)}</span></div>
      <div class="d">${esc(f.detail)}</div>
      ${f.keep ? `<div class="keep">Keep it: ${esc(f.keep)}</div>` : ''}
      ${f.engine ? `<div class="eng"><b>Engine:</b> ${esc(f.engine)}</div>` : ''}
      ${f.fix ? `<div class="act"><button class="sm" data-try="${esc(f.fix.id)}" data-val='${esc(JSON.stringify(f.fix.value))}'>${tried ? 'Undo' : esc(f.fix.label)}</button></div>` : ''}</div>`;
}

function paneFindings() {
    const list = S.findings.filter((f) => f.area !== 'engine');
    if (!list.length) return `<p class="dim">Nothing stands out in the last ${S.poll.summary.seconds.toFixed(0)} s. ${S.deep ? '' : 'Deep mode looks closer (per-class times, draw calls, off-screen draws).'}</p>`;
    return list.map(findingHTML).join('');
}

function barRow(cells, value, max, color = '#338ced') {
    const w = max > 0 ? Math.max(1, Math.round((value / max) * 120)) : 0;
    return `<tr>${cells[0]}<td class="n"><span class="bar" style="width:${w}px;background:${color}"></span>${cells[1]}</td>${cells.slice(2).join('')}</tr>`;
}

function paneBreakdown() {
    const s = S.poll.summary, d = S.poll.deep;
    const phases = [...Object.entries(s.sim.phases).map(([k, v]) => [`Simulation · ${k}`, v, '#e76624']), ...Object.entries(s.render.phases).map(([k, v]) => [`Render · ${k}`, v, '#00a888']), ['Other', s.other, '#0aac23']];
    phases.find((r) => r[0] === 'Simulation · scripts')[2] = '#338ced';
    const max = Math.max(...phases.map((r) => r[1]));
    let html = `<div class="cols"><div><h3>Per frame, last ${s.seconds.toFixed(0)} s</h3><table><tr><th>Phase</th><th class="n">ms</th><th class="n">share</th></tr>`
        + phases.map(([k, v, c]) => barRow([`<td>${k}</td>`, v.toFixed(3), `<td class="n">${Math.round((v / Math.max(1e-9, s.cpu.avg)) * 100)}%</td>`], v, max, c)).join('') + '</table>'
        + `<h3 style="margin-top:14px">Physics work per frame</h3><table>
            <tr><td>Colliders</td><td class="n">${Math.round(s.colliders)}</td></tr><tr><td>Narrowphase tests</td><td class="n">${Math.round(s.tests)}</td></tr>
            <tr><td>Contacts (each pair counted from both sides)</td><td class="n">${Math.round(s.contacts)}</td></tr><tr><td>Pairs resolved</td><td class="n">${Math.round(s.pairs)}</td></tr>
            <tr><td>Steps per frame</td><td class="n">${s.steps.toFixed(2)}</td></tr><tr><td>Cost per step</td><td class="n">${s.stepMs.toFixed(3)} ms</td></tr></table></div><div>`;
    if (!d) html += `<h3>Scripts and components</h3><p class="dim">Turn on <b>Deep mode</b> to time every script and component class, count draw calls by class, and find costly drawing (shadow blur, filters, oversized images, off-screen draws).</p>`;
    else {
        const mx = Math.max(...d.timings.map((t) => t.selfMs), 1e-9);
        html += `<h3>Hottest methods (own time per frame)</h3><table><tr><th>Method</th><th class="n">self ms</th><th class="n">calls</th><th class="n">incl. ms</th></tr>`
            + d.timings.slice(0, 18).map((t) => barRow([`<td>${esc(t.key)}${t.base ? ' <span class="dim" title="The engine\'s Entity/Component method, run for this class">· engine</span>' : ''}</td>`, t.selfMs.toFixed(3), `<td class="n">${t.calls.toFixed(1)}</td>`, `<td class="n">${t.totalMs.toFixed(3)}</td>`], t.selfMs, mx)).join('') + '</table>';
        if (d.draws.length) {
            const md = Math.max(...d.draws.map((x) => x.calls));
            html += `<h3 style="margin-top:14px">Draw calls per frame by class</h3><table><tr><th>Drawn by</th><th class="n">calls</th><th class="n">shadow</th><th class="n">filter</th></tr>`
                + d.draws.slice(0, 12).map((x) => barRow([`<td>${esc(x.key)}</td>`, x.calls.toFixed(0), `<td class="n">${x.shadow ? x.shadow.toFixed(0) : ''}</td>`, `<td class="n">${x.filter ? x.filter.toFixed(0) : ''}</td>`], x.calls, md, '#00a888')).join('') + '</table>';
        }
        if (d.spikes?.length) {
            html += `<h3 style="margin-top:14px">Slowest frames (own time of the top methods in that frame)</h3><table><tr><th>Frame</th><th class="n">game work</th><th>Top methods</th></tr>`
                + d.spikes.slice(0, 10).map((sp) => `<tr><td>${(sp.t / 1000).toFixed(1)} s</td><td class="n">${sp.cpu.toFixed(1)} ms</td><td>${sp.top.slice(0, 3).map((x) => `${esc(x.key)} ${x.ms.toFixed(1)}`).join(', ')}</td></tr>`).join('') + '</table>';
        }
        html += `<p class="dim">Deep mode overhead ≈ ${d.overheadMs.toFixed(2)} ms per frame, over ${d.frames} frames.</p>`;
    }
    return html + '</div></div>';
}

function paneScene() {
    const sc = S.poll.scene, g = sc.grid;
    const list = (rows) => { const mx = Math.max(1, ...rows.map((r) => r.count)); return rows.map((r) => barRow([`<td>${esc(r.name)}</td>`, String(r.count)], r.count, mx)).join(''); };
    return `<div class="cols"><div><h3>Entities by class</h3><table><tr><th>Class</th><th class="n">count</th></tr>${list(sc.byClass)}</table>
      <h3 style="margin-top:14px">Components by class</h3><table><tr><th>Class</th><th class="n">count</th></tr>${list(sc.componentsByClass)}</table></div>
      <div><h3>Scene</h3><table>
        <tr><td>Scene</td><td class="n">${esc(sc.scene)}</td></tr>
        <tr><td>Entities: active / inactive / screen-space</td><td class="n">${sc.entities.active} / ${sc.entities.inactive} / ${sc.entities.screen}</td></tr>
        <tr><td>Components</td><td class="n">${sc.entities.components}</td></tr>
        <tr><td>Entities created since load</td><td class="n">${sc.created}</td></tr>
        <tr><td>Colliders (triggers, kinematic, continuous)</td><td class="n">${sc.colliders.total} (${sc.colliders.triggers}, ${sc.colliders.kinematic}, ${sc.colliders.continuous})</td></tr>
        <tr><td>Particles / lights</td><td class="n">${sc.particles} / ${sc.lights}</td></tr>
        <tr><td>Post-processing</td><td class="n">${sc.post.active ? esc(sc.post.effects.join(', ')) : 'off'}</td></tr>
        <tr><td>Canvas</td><td class="n">${sc.canvas.width}×${sc.canvas.height} @${sc.canvas.dpr}x</td></tr>
        <tr><td>Simulation rate</td><td class="n">${sc.time.fixedHz} steps/s (time scale ${sc.time.timeScale})</td></tr>
        <tr><td>Draw-list rebuilds (total)</td><td class="n">${sc.renderLists.rebuilds ?? '—'}</td></tr>
      </table>
      ${g ? `<h3 style="margin-top:14px">Collision grid</h3><table>
        <tr><td>Cell size</td><td class="n">${g.cellSize} px</td></tr><tr><td>Occupied cells</td><td class="n">${g.cells}</td></tr>
        <tr><td>Colliders per cell: avg / max</td><td class="n">${g.avgPerCell.toFixed(1)} / ${g.maxPerCell}</td></tr>
        <tr><td>Collider size p50 / p90 / max</td><td class="n">${g.colliderSize ? `${Math.round(g.colliderSize.p50)} / ${Math.round(g.colliderSize.p90)} / ${Math.round(g.colliderSize.max)} px` : '—'}</td></tr>
        <tr><td>Containment colliders (tested against all)</td><td class="n">${g.alwaysNearby}</td></tr></table>` : ''}
      ${S.deep && S.poll.deep?.offscreen?.length ? `<h3 style="margin-top:14px">Drawn off-screen (per frame)</h3><table><tr><th>Class</th><th class="n">drawn</th><th class="n">off-screen</th></tr>${S.poll.deep.offscreen.map((o) => `<tr><td>${esc(o.cls)}</td><td class="n">${o.drawn.toFixed(0)}</td><td class="n">${o.offscreen.toFixed(0)}</td></tr>`).join('')}</table>` : ''}
      </div></div>`;
}

function paneMemory() {
    const m = S.poll.memory, p = S.poll, heapTrend = trendOf(S.history).heapMBPerSec;
    const imgs = m.images.largest;
    const mx = Math.max(1e-9, ...imgs.map((i) => i.mb));
    return `<div class="cols"><div><h3>Totals</h3><table>
        <tr><td>Game web process (Activity Monitor "Memory")</td><td class="n">${p.processMB ? p.processMB.toFixed(0) + ' MB' : '—'}</td></tr>
        <tr><td>JS heap used / allocated</td><td class="n">${m.heap ? `${m.heap.usedMB.toFixed(1)} / ${m.heap.totalMB.toFixed(1)} MB` : 'not reported by this browser'}</td></tr>
        ${heapTrend ? `<tr><td>Heap trend</td><td class="n">${heapTrend.toFixed(2)} MB/s</td></tr>` : ''}
        <tr><td>Decoded images (${m.images.count}, ${m.images.loaded} loaded)</td><td class="n">${m.images.mb.toFixed(1)} MB</td></tr>
        <tr><td>Canvases (screen + effect buffers)</td><td class="n">${m.canvases.mb.toFixed(1)} MB</td></tr>
        <tr><td>Decoded audio (${m.audio.clips} clips)</td><td class="n">${m.audio.mb.toFixed(1)} MB</td></tr>
        <tr><td><b>Engine-held total (estimate)</b></td><td class="n"><b>${m.estimatedMB.toFixed(1)} MB</b></td></tr></table>
        <p class="dim">Images and canvases cost width × height × 4 bytes once decoded, whatever their file size. Entities, components and scripts live in the JS heap.</p></div>
      <div><h3>Largest images</h3><table><tr><th>Image</th><th class="n">MB</th><th class="n">size</th></tr>
        ${imgs.length ? imgs.map((i) => barRow([`<td>${esc(i.path)}</td>`, i.mb.toFixed(2), `<td class="n">${i.w}×${i.h}</td>`], i.mb, mx)).join('') : '<tr><td class="dim" colspan="3">No images loaded</td></tr>'}</table>
      ${m.canvases.surfaces.length ? `<h3 style="margin-top:14px">Effect buffers</h3><table>${m.canvases.surfaces.map((x) => `<tr><td>${esc(x.name)}</td><td class="n">${x.mb.toFixed(2)} MB</td></tr>`).join('')}</table>` : ''}</div></div>`;
}

function paneSettings() {
    const ts = S.poll.tunables ?? [];
    const val = (v) => (typeof v === 'boolean' ? (v ? 'On' : 'Off') : String(v));
    const rows = ts.map((t) => {
        const opts = [...new Set([...t.options, t.value])].map((o) => `<option value='${esc(JSON.stringify(o))}' ${o === t.value ? 'selected' : ''}>${val(o)}${o === t.default ? ' (start)' : ''}</option>`).join('');
        const changed = t.value !== t.default;
        return `<div>${esc(t.label)}${changed ? ` <span class="changed">● was ${val(t.default)}</span>` : ''}</div><select data-tun="${t.id}">${opts}</select><div class="dim">${esc(t.note)}${KEEPABLE[t.id] ? ' Can be saved to the project.' : ''}</div>`;
    }).join('');
    const changed = ts.filter((t) => t.value !== t.default && KEEPABLE[t.id]);
    const tune = S.tune;
    return `<p class="dim">These change the game that is running now, so you can see the effect right away. Stop throws them away; <b>Save to project</b> keeps the ones that belong in project.piston.json.</p>
      <div class="tun">${rows}</div>
      <div class="actions"><button id="resetTun" class="sm">Put everything back</button>
        <button id="saveProj" class="sm" ${changed.length ? '' : 'disabled'}>Save to project${changed.length ? ` (${changed.map((t) => t.id).join(', ')})` : ''}</button></div>
      <h3>Auto-tune</h3>
      <p class="dim">Measures game work per frame while trying other values for each setting (about 3 s per value), keeps a value only if it is at least 7% faster (checked twice), and puts everything else back. Play normally while it runs so it measures a real scene. It never changes the simulation rate (that changes game speed).</p>
      <label class="chk" style="margin-bottom:6px"><input id="tuneVisual" type="checkbox" ${S.tuneVisual ? 'checked' : ''}> Also try settings that change how the game looks (bloom, post-processing, particle budget)</label>
      <div class="actions"><button id="tune2" class="sm" ${S.running && !S.tuning ? '' : 'disabled'}>⚡ Run auto-tune</button>${S.tuning ? '<button id="cancelTune" class="sm">Cancel</button>' : ''}</div>
      ${S.tuneProgress ? `<div class="dim">${esc(S.tuneProgress.text)}</div><div class="progress"><div style="width:${Math.round(S.tuneProgress.f * 100)}%"></div></div>` : ''}
      ${tune ? `<table><tr><th>Setting</th><th>Change</th><th class="n">before</th><th class="n">after</th><th class="n">gain</th></tr>
        ${tune.changes.length ? tune.changes.map((c) => `<tr><td>${esc(c.label)}</td><td>${val(c.from)} → ${val(c.to)}</td><td class="n">${c.beforeMs.toFixed(2)} ms</td><td class="n">${c.afterMs.toFixed(2)} ms</td><td class="n">${Math.round(c.gain * 100)}%</td></tr>`).join('') : '<tr><td colspan="5" class="dim">No setting beat the current one by 7% or more: the engine settings are not the bottleneck here. See Findings.</td></tr>'}</table>
        <p class="dim">${tune.tried.length} values tried. Measurements move with what happens in the game, so run it during a representative moment and re-run to confirm.</p>` : ''}`;
}

function paneEngine() {
    const all = S.engine;
    return `<p class="dim">What the engine itself should do next, from what this game measures. Each item names the code to change and the evidence; "Save report" puts them in profiles/ so they can go on the engine roadmap.</p>`
        + (all.length ? all.map((e) => `<div class="finding info"><div class="t"><span class="sev">engine</span><span>${esc(e.engine)}</span></div><div class="d">Seen: ${esc(e.title)}. ${esc(e.detail)}</div></div>`).join('')
            : `<p class="dim">No engine-level bottleneck shows in this run${S.deep ? '' : ' (Deep mode finds more: draw calls, off-screen draws, text)'}.</p>`);
}

// ---------------------------------------------------------------- actions

async function setTunable(id, value) {
    try {
        const list = await api('set', { id, value });
        if (S.poll) S.poll.tunables = list;
        msg(`${id} = ${value} in the running game`, 'ok');
    } catch (e) { msg(e.message, 'err'); }
    renderPane();
}

async function runTune() {
    if (S.tuning) return;
    S.tuning = true; S.cancelTune = false; S.tune = null; S.tab = 'settings'; selectTab();
    const visual = !!S.tuneVisual;
    renderBar();
    try {
        S.tune = await autoTune({ profile: api, sleep, cancelled: () => S.cancelTune || !S.running,
            onProgress: (text, f) => { S.tuneProgress = { text, f }; renderPane(); } }, { visual });
        msg(S.tune.changes.length ? `Auto-tune kept ${S.tune.changes.length} change(s). Save to project to keep them.` : 'Auto-tune: current settings are already the fastest it found.', 'ok');
    } catch (e) { msg(e.message, 'err'); }
    S.tuning = false; S.tuneProgress = null;
    try { const fresh = await api('poll', { since: 1e12 }); if (fresh?.tunables && S.poll) S.poll.tunables = fresh.tunables; } catch { /* the game stopped */ }
    renderBar(); renderPane();
}

async function saveToProject() {
    const changed = (S.poll?.tunables ?? []).filter((t) => t.value !== t.default && KEEPABLE[t.id]);
    if (!changed.length) return;
    try {
        const text = await window.piston.project.readText('project.piston.json');
        const next = mergeProjectSettings(text, Object.fromEntries(changed.map((t) => [t.id, t.value])));
        const ok = await window.piston.ui.confirm(`Save ${changed.map((t) => `${t.id} = ${t.value}`).join(', ')} to project.piston.json? It applies the next time you press Play and in builds.`, 'Save');
        if (!ok) return;
        await window.piston.project.writeText('project.piston.json', next);
        msg('Saved to project.piston.json', 'ok');
    } catch (e) { msg(e.message, 'err'); }
}

async function saveReport() {
    if (!S.poll) return;
    const now = new Date(), stamp = now.toISOString().slice(0, 19).replace(/[T:]/g, '-');
    const name = `profiles/${(S.poll.scene?.scene ?? 'scene').replace(/[^\w-]+/g, '_')}-${stamp}.md`;
    try {
        await window.piston.project.writeText(name, buildReport({ poll: S.poll, findings: S.findings, engine: S.engine, tune: S.tune, project: S.project, date: now }));
        msg(`Saved ${name}`, 'ok');
    } catch (e) { msg(e.message, 'err'); }
}

function selectTab() {
    for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('on', b.dataset.tab === S.tab);
    renderPane();
}

function wire() {
    $('legend').innerHTML = legendHTML();
    $('rec').onclick = async () => {
        if (S.recording) { S.autoRecord = false; await api('stop'); S.recording = false; msg('Stopped recording'); }
        else { S.autoRecord = true; await start(); }
        renderBar();
    };
    $('deep').onchange = async (e) => { S.deep = e.target.checked; if (S.recording) await api('deep', { deep: S.deep }); msg(S.deep ? 'Deep mode on: per-class timing and draw calls' : 'Deep mode off'); };
    $('resetDeep').onclick = () => api('resetDeep').catch(() => {});
    $('freeze').onclick = () => { S.frozen = !S.frozen; renderBar(); if (!S.frozen) renderChart(); };
    $('range').onchange = (e) => { S.seconds = Number(e.target.value); renderChart(); };
    $('tune').onclick = runTune;
    $('report').onclick = saveReport;
    for (const b of document.querySelectorAll('#tabs button')) b.onclick = () => { S.tab = b.dataset.tab; selectTab(); };
    $('pane').addEventListener('click', (e) => {
        const t = e.target.closest('button');
        if (!t) return;
        if (t.dataset.try) {
            const id = t.dataset.try, value = JSON.parse(t.dataset.val);
            const tun = S.poll?.tunables?.find((x) => x.id === id);
            if (S.tried.get(id) === value && tun) { S.tried.delete(id); setTunable(id, tun.default); }
            else { S.tried.set(id, value); setTunable(id, value); }
        } else if (t.id === 'resetTun') { S.tried.clear(); api('resetTunables').then((l) => { if (S.poll) S.poll.tunables = l; renderPane(); msg('Settings put back'); }); }
        else if (t.id === 'saveProj') saveToProject();
        else if (t.id === 'tune2') runTune();
        else if (t.id === 'cancelTune') S.cancelTune = true;
    });
    $('pane').addEventListener('change', (e) => { if (e.target.id === 'tuneVisual') { S.tuneVisual = e.target.checked; return; } const sel = e.target.closest('select[data-tun]'); if (sel) setTunable(sel.dataset.tun, JSON.parse(sel.value)); });
    const box = $('chartBox');
    box.addEventListener('mousemove', (e) => { S.hover = e.clientX - box.getBoundingClientRect().left; showTip(); });
    box.addEventListener('mouseleave', () => { S.hover = -1; showTip(); });
    window.addEventListener('resize', () => renderChart());
    addEventListener('piston:project', (e) => { S.project = e.detail?.name ?? ''; $('where').textContent = S.project; });
}

async function loop() {
    for (;;) {
        await tick();
        await sleep(POLL_MS);
    }
}

wire();
renderBar();
window.piston?.project?.info?.().then((i) => { S.project = i?.name ?? ''; $('where').textContent = S.project; }).catch(() => {});
loop();
