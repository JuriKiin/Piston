import assert from 'node:assert/strict';
// Run: node Plugins/profiler/test/profiler-plugin.test.mjs   (advisor, auto-tune and report logic against a real engine profiler; no browser)
import { advise, engineWork } from '../ui/src/advisor.js';
import { autoTune, plan, measure } from '../ui/src/autotune.js';
import { mergeProjectSettings, buildReport } from '../ui/src/report.js';
import { loadLoopHarness } from '../../../Engine/web/tests/_harness.mjs';
import { Rigidbody } from '../../../Engine/web/Physics/Rigidbody.js';
import { Vector2 } from '../../../Engine/web/Physics/Vector2.js';
import { Transform } from '../../../Engine/web/Transform.js';
import { CircleCollider } from '../../../Engine/web/Physics/Colliders/CircleCollider.js';
import Debug from '../../../Engine/web/static/Debug.js';

let n = 0; const t = async (name, f) => { await f(); n++; console.log('ok', name); };
const { makeLoop, Entity } = await loadLoopHarness();

class Rock extends Entity {
    constructor(x, y, r) {
        super(new Transform(new Vector2(x, y), 0, new Vector2(r * 2, r * 2)), new Rigidbody(new Vector2(0, 0), 0, false, 1), 'Rock');
        this.rigidbody.collider = new CircleCollider(this, r); this.rigidbody.kinematic = true;
    }
    start() {}
}
/** A loop with `count` rocks of radius r scattered over w x h, profiled for `frames` frames. */
function profiled({ count = 300, r = 6, w = 1600, h = 900, frames = 60 } = {}) {
    let seed = 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const loop = makeLoop(() => Array.from({ length: count }, () => new Rock(rnd() * w, rnd() * h, r)));
    loop.profiler.start();
    let clock = loop.lastTime;
    for (let i = 0; i < frames; i++) loop.update((clock += 1000 / 60));
    return { loop, poll: loop.profiler.poll(0), step: (k) => { for (let i = 0; i < k; i++) loop.update((clock += 1000 / 60)); } };
}

await t('advisor: crowded small colliders in the default 128 px cells -> grid finding, "auto" to try now and to keep', () => {
    const { poll } = profiled({ count: 800, r: 3, w: 400, h: 300 });
    const f = advise(poll).find((x) => x.id === 'grid-size');
    assert.ok(f, JSON.stringify(poll.scene.grid));
    assert.equal(poll.scene.grid.suggested, 32);
    assert.deepEqual(f.fix, { id: 'gridCellSize', value: 'auto', label: 'Try auto (32 px)' });
    assert.match(f.keep, /"tuning": \{ "gridCellSize": "auto" \}/);
    assert.notEqual(f.severity, 'low', 'collision dominates here');
});

await t('advisor: big colliders -> a (low) grid finding toward bigger cells', () => {
    const { poll } = profiled({ count: 120, r: 120 });
    const f = advise(poll).find((x) => x.id === 'grid-size');
    assert.ok(f && poll.scene.grid.suggested === 256, JSON.stringify(poll.scene.grid));
});

await t('advisor: well-sized grid -> no grid finding; empty or short polls -> nothing', () => {
    const { poll } = profiled({ count: 200, r: 40 });
    assert.ok(!advise(poll).some((x) => x.id.startsWith('grid-')), JSON.stringify(poll.scene.grid));
    assert.deepEqual(advise(null), []);
    assert.deepEqual(advise({ summary: { frames: 3 }, scene: {} }), []);
});

await t('advisor: synthetic poll covers budget, GC hitches, dropped steps, post, shadow, churn, leak, engine work', () => {
    const { poll } = profiled({ count: 50, r: 10 });
    const s = poll.summary;
    Object.assign(s, { refreshMs: 16.7, cpu: { ...s.cpu, avg: 14, p95: 20, max: 30 }, hitches: 4, hitchesOutside: 3, droppedSteps: 12, spawnedPerSec: 250, tests: 5000, contacts: 400, pairs: 150 });
    s.render.phases.post = 6; s.sim.phases.collide = 4; s.sim.phases.grid = 1.2;
    poll.scene.post = { active: true, effects: ['bloom'] };
    poll.tunables.push({ id: 'bloom', label: 'Bloom', value: 1.2, options: [0, 1.2], safe: false });
    poll.deep = { frames: 60, overheadMs: 0.5, timings: [{ key: 'Orb.update', calls: 400, selfMs: 6, totalMs: 7 }], draws: [{ key: 'Glow.draw', calls: 2000, byOp: { fill: 2000 }, shadow: 300, filter: 0, composite: 0 }], oversize: [{ src: 'assets/bg.png', drawsPerFrame: 1, ratio: 16 }], offscreen: [{ cls: 'Orb', drawn: 400, offscreen: 150 }] };
    poll.scene.entities.total = 900;
    const found = advise(poll, { entitiesPerSec: 12, renderRebuildsPerSec: 0 });
    const ids = found.map((x) => x.id);
    for (const id of ['budget', 'hitch-gc', 'dropped', 'post', 'shadow', 'churn', 'leak', 'engine-pairs', 'engine-grid', 'hot-Orb.update', 'draw-calls', 'oversize-assets/bg.png', 'offscreen', 'deep-overhead']) assert.ok(ids.includes(id), `${id} in ${ids}`);
    assert.equal(found[0].severity, 'high', 'most severe first');
    assert.deepEqual(found.find((x) => x.id === 'post').fix, { id: 'bloom', value: 0, label: 'Try without bloom' });
    const eng = engineWork(found);
    assert.ok(eng.length >= 4 && eng.every((e) => e.engine));
    assert.equal(new Set(eng.map((e) => e.engine)).size, eng.length, 'de-duplicated');
});

await t('measure + plan', () => {
    assert.equal(measure({ cpu: [] }), null);
    const m = measure({ cpu: [1, 2, 3, 4, 0] }); assert.equal(m.mean, 2.5); assert.equal(m.frames, 4);
    const tun = [{ id: 'gridCellSize', value: 128, options: [32, 48, 64, 96, 128, 192, 256, 384, 512], safe: true, label: 'g' },
        { id: 'showColliders', value: true, options: [true, false], safe: true, label: 's' },
        { id: 'fixedHz', value: 60, options: [30, 60], safe: false, label: 'f' },
        { id: 'bloom', value: 1, options: [0, 1], safe: false, label: 'b' }];
    assert.deepEqual(plan(tun).map((p) => [p.id, p.values]), [['gridCellSize', ['auto', 64, 96, 192, 256]], ['showColliders', [false]]]);
    assert.deepEqual(plan(tun, { visual: true }).map((p) => p.id), ['gridCellSize', 'showColliders', 'bloom']);
});

await t('auto-tune on a real engine: crowded small colliders -> keeps "auto" cells (several times faster), reverts the rest', async () => {
    const { loop, step } = profiled({ count: 800, r: 3, w: 400, h: 300, frames: 5 });
    Debug.showColliders = false;
    // simulated time: every sleep advances the game by that many frames, so measurement windows hold real profiler data
    const io = {
        profile: async (action, args = {}) => {
            const p = loop.profiler;
            if (action === 'poll') return p.poll(args.since ?? 0);
            if (action === 'set') return p.setTunable(args.id, args.value);
            throw new Error(action);
        },
        sleep: async (ms) => step(Math.max(1, Math.round(ms / (1000 / 60)))),
    };
    const res = await autoTune(io, { settleMs: 50, measureMs: 400, minGain: 0.07 });
    const grid = res.changes.find((c) => c.id === 'gridCellSize');
    assert.ok(grid, 'kept a grid change: ' + JSON.stringify(res));
    assert.ok(grid.to === 'auto' || grid.to <= 64, String(grid.to));
    assert.ok(grid.afterMs < grid.beforeMs * 0.6, `${grid.beforeMs} -> ${grid.afterMs}`);
    assert.ok(loop.spatialGrid.cellSize <= 64, 'left applied');
    assert.equal(loop.physicsEngine.physicsIterations, 4, 'unsafe settings untouched without the visual/unsafe opt-in');
    console.log(`   grid ${grid.from} -> ${grid.to}: ${grid.beforeMs.toFixed(2)} -> ${grid.afterMs.toFixed(2)} ms/frame`);
});

await t('auto-tune refuses when nothing is running', async () => {
    await assert.rejects(autoTune({ profile: async () => ({ notRunning: true }), sleep: async () => {} }), /not running/);
});

await t('project settings merge keeps the rest of the file', () => {
    const before = JSON.stringify({ name: 'Neon', engine: '0.1.0', resolution: { width: 1920, height: 1080 }, tuning: { physicsIterations: 4 } }, null, 2);
    const out = JSON.parse(mergeProjectSettings(before, { gridCellSize: 'auto', fixedHz: 120, showColliders: false, bloom: 0, physicsIterations: 'x' }));
    assert.deepEqual(out, { name: 'Neon', engine: '0.1.0', resolution: { width: 1920, height: 1080 }, tuning: { physicsIterations: 4, gridCellSize: 'auto' }, fixedHz: 120 });
    assert.throws(() => mergeProjectSettings('[1]', {}));
});

await t('report is markdown with every section', () => {
    const { poll } = profiled({ count: 120, r: 120 });
    const findings = advise(poll);
    const md = buildReport({ poll, findings, engine: engineWork(findings), tune: { changes: [{ label: 'Cell', from: 128, to: 256, beforeMs: 2, afterMs: 1, gain: 0.5 }], tried: [] }, project: 'Test', date: new Date('2026-12-06T05:00:00Z') });
    for (const h of ['# Performance report: Test', '## Frame', '### Where the time goes', '## Scene', '## Memory', '## Findings', '## Auto-tune']) assert.ok(md.includes(h), h);
    assert.ok(md.includes('Cell: 128 -> 256'));
});

console.log(`\n${n} profiler plugin tests passed`);
