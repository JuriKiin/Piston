// Markdown report of a profiling session (saved to profiles/ in the project), and the project.piston.json edit that keeps tuned settings.
// Pure, tested in node.

const ms = (v) => `${(v ?? 0).toFixed(2)} ms`;

/** Which tunables can be kept in project.piston.json, and where. */
export const KEEPABLE = { gridCellSize: 'tuning', physicsIterations: 'tuning', fixedHz: 'top' };

/**
 * Returns the new project.piston.json text with `settings` ({ gridCellSize: 96, fixedHz: 60, ... }) merged in. Other keys are kept as
 * they were; unknown or non-keepable settings are ignored. Throws if the file isn't a JSON object.
 */
export function mergeProjectSettings(text, settings) {
    const cfg = JSON.parse(text);
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('project.piston.json is not a JSON object');
    for (const [id, value] of Object.entries(settings)) {
        const where = KEEPABLE[id];
        const ok = (typeof value === 'number' && Number.isFinite(value)) || (id === 'gridCellSize' && value === 'auto');
        if (!where || !ok) continue;
        if (where === 'top') cfg[id] = value;
        else { cfg.tuning = (cfg.tuning && typeof cfg.tuning === 'object' && !Array.isArray(cfg.tuning)) ? cfg.tuning : {}; cfg.tuning[id] = value; }
    }
    return JSON.stringify(cfg, null, 2) + '\n';
}

/** A readable report: summary, phase breakdown, top classes, memory, findings, engine work, auto-tune results. */
export function buildReport({ poll, findings = [], engine = [], tune = null, project = '', date = new Date() }) {
    const s = poll?.summary, sc = poll?.scene, mem = poll?.memory, deep = poll?.deep;
    const L = [];
    L.push(`# Performance report${project ? `: ${project}` : ''}`, '', `${date.toISOString().replace('T', ' ').slice(0, 16)} UTC, scene \`${sc?.scene ?? '?'}\`, made by the Piston Profiler plugin.`, '');
    if (s) {
        L.push('## Frame', '', '| | avg | p50 | p95 | p99 | max |', '|---|---|---|---|---|---|');
        for (const [name, st] of [['Frame interval', s.interval], ['Game work (CPU)', s.cpu], ['Simulation', s.sim], ['Rendering', s.render]]) {
            L.push(`| ${name} | ${ms(st.avg)} | ${ms(st.p50)} | ${ms(st.p95)} | ${ms(st.p99)} | ${ms(st.max)} |`);
        }
        L.push('', `${s.fps.toFixed(1)} fps over ${s.seconds.toFixed(1)} s (${s.frames} frames). Display frame ${ms(s.refreshMs)}; ${s.steps.toFixed(2)} steps per frame at ${ms(s.stepMs)} each (step length ${ms(s.budgetMs)}). Hitches: ${s.hitches} (${s.hitchesOutside} outside the game). Dropped steps: ${s.droppedSteps} in this window, ${s.droppedTotal ?? s.droppedSteps} since Play.`, '');
        L.push('### Where the time goes (per frame)', '', '| Phase | ms |', '|---|---|');
        for (const [k, v] of Object.entries(s.sim.phases)) L.push(`| sim: ${k} | ${v.toFixed(3)} |`);
        for (const [k, v] of Object.entries(s.render.phases)) L.push(`| render: ${k} | ${v.toFixed(3)} |`);
        L.push(`| other (loop, sweep in edit, timers) | ${s.other.toFixed(3)} |`, '');
        L.push(`Physics per frame: ${Math.round(s.tests)} narrowphase tests, ${Math.round(s.contacts)} contacts, ${Math.round(s.pairs)} resolved pairs, ${Math.round(s.colliders)} colliders. Entities created: ${s.spawnedPerSec.toFixed(1)}/s.`, '');
    }
    if (sc) {
        L.push('## Scene', '', `${sc.entities.active} active entities (${sc.entities.inactive} inactive, ${sc.entities.screen} screen-space), ${sc.entities.components} components, ${sc.colliders.total} colliders (${sc.colliders.triggers} triggers, ${sc.colliders.kinematic} kinematic, ${sc.colliders.continuous} continuous), ${sc.particles} particles, ${sc.lights} lights. Post: ${sc.post.active ? sc.post.effects.join(', ') : 'off'}.`);
        if (sc.grid) L.push(`Grid: ${sc.grid.cellSize} px cells, ${sc.grid.cells} occupied, ${sc.grid.avgPerCell.toFixed(1)} avg / ${sc.grid.maxPerCell} max per cell; collider size p50 ${Math.round(sc.grid.colliderSize?.p50 ?? 0)} px.`);
        L.push(`Canvas ${sc.canvas.width}x${sc.canvas.height}, fixedHz ${sc.time.fixedHz}.`, '');
        L.push('Entities by class: ' + sc.byClass.slice(0, 12).map((c) => `${c.name} ${c.count}`).join(', '), '');
    }
    if (deep?.timings?.length) {
        L.push('## Hottest classes (deep mode, own time per frame)', '', '| Method | calls/frame | self ms | total ms |', '|---|---|---|---|');
        for (const t of deep.timings.slice(0, 15)) L.push(`| ${t.key} | ${t.calls.toFixed(1)} | ${t.selfMs.toFixed(3)} | ${t.totalMs.toFixed(3)} |`);
        L.push('', `Deep mode overhead: about ${ms(deep.overheadMs)} per frame.`, '');
        if (deep.draws?.length) L.push('Draw calls per frame: ' + deep.draws.slice(0, 8).map((d) => `${d.key} ${d.calls.toFixed(0)}`).join(', '), '');
    }
    if (mem) {
        L.push('## Memory', '');
        if (poll.processMB) L.push(`Game web process: ${poll.processMB.toFixed(0)} MB.`);
        if (mem.heap) L.push(`JS heap: ${mem.heap.usedMB.toFixed(1)} MB used of ${mem.heap.totalMB.toFixed(1)} MB.`);
        L.push(`Decoded images: ${mem.images.mb.toFixed(1)} MB (${mem.images.count}); canvases: ${mem.canvases.mb.toFixed(1)} MB; audio: ${mem.audio.mb.toFixed(1)} MB (${mem.audio.clips} clips).`, '');
    }
    if (findings.length) {
        L.push('## Findings', '');
        for (const f of findings) L.push(`- **${f.severity}** ${f.title}. ${f.detail}${f.keep ? ` Keep: ${f.keep}.` : ''}`);
        L.push('');
    }
    if (engine.length) {
        L.push('## Suggested engine work', '');
        for (const e of engine) L.push(`- ${e.engine} (seen: ${e.title})`);
        L.push('');
    }
    if (tune) {
        L.push('## Auto-tune', '');
        if (!tune.changes.length) L.push('Nothing beat the current settings by enough to keep.');
        for (const c of tune.changes) L.push(`- ${c.label}: ${c.from} -> ${c.to}, ${ms(c.beforeMs)} -> ${ms(c.afterMs)} per frame (${Math.round(c.gain * 100)}% less)`);
        L.push('');
    }
    return L.join('\n');
}
