// Run: node Engine/web/tests/profiler.test.mjs   (no browser needed)
// The engine Profiler (loop.profiler): frame/phase timings, physics counters, scene and memory stats, deep per-class timings, draw-call
// counting, tunables, and that it is truly off (no wrappers left behind) when stopped.
import assert from 'node:assert/strict';
import { loadLoopHarness } from './_harness.mjs';
import { Rigidbody } from '../Physics/Rigidbody.js';
import { Vector2 } from '../Physics/Vector2.js';
import { Transform } from '../Transform.js';
import { CircleCollider } from '../Physics/Colliders/CircleCollider.js';
import { Component } from '../Component.js';
import { COLUMNS } from '../Profiler.js';
import { FixedStep } from '../FixedStep.js';
import Debug from '../static/Debug.js';
import { MainCamera } from '../MainCamera.js';

let passed = 0; const test = async (n, f) => { await f(); passed++; console.log('PASS', n); };
const { makeLoop, Entity, GameLoop, Scene, PlayState } = await loadLoopHarness();

class Ball extends Entity {
    constructor(x, y, r = 8) {
        super(new Transform(new Vector2(x, y), 0, new Vector2(r * 2, r * 2)), new Rigidbody(new Vector2(0, 0), 0, false, 1), 'Ball');
        this.rigidbody.collider = new CircleCollider(this, r);
        this.rigidbody.kinematic = true;
    }
    start() {}
}
class Busy extends Component {
    update() { let s = 0; for (let i = 0; i < 20000; i++) s += Math.sqrt(i); this.s = s; }
    draw(ctx) { ctx.fillRect(0, 0, 4, 4); ctx.drawImage({ width: 1024, height: 1024, src: 'assets/big.png' }, 0, 0, 16, 16); }
}
class Shadowy extends Component {
    draw(ctx) { ctx.shadowBlur = 12; ctx.shadowColor = '#fff'; ctx.fillRect(0, 0, 2, 2); ctx.shadowBlur = 0; }
}

/** A 2D context stand-in that remembers assigned state and has every method as a no-op (the harness's own one forgets assignments). */
function fakeCtx() {
    const state = { shadowBlur: 0, shadowColor: 'rgba(0, 0, 0, 0)', filter: 'none', globalCompositeOperation: 'source-over' };
    const fn = () => {};
    const ctx = new Proxy(state, { get: (t, k) => (k in t ? t[k] : k === 'getTransform' ? () => ({ a: 1, b: 0, c: 0, d: 1 }) : fn), set: (t, k, v) => { t[k] = v; return true; }, deleteProperty: (t, k) => { delete t[k]; return true; } });
    for (const op of ['drawImage', 'fill', 'stroke', 'fillRect', 'strokeRect', 'fillText', 'strokeText', 'putImageData', 'clearRect']) state[op] = fn;
    return ctx;
}
function loopWith(entities, { ctx = null } = {}) {
    const loop = makeLoop(() => entities);
    if (ctx) loop.ctx = ctx;
    for (const e of loop.entities) e.start?.(loop.canvas);
    return loop;
}
const run = (loop, frames, dtMs = 1000 / 60) => { let t = loop.lastTime; for (let i = 0; i < frames; i++) { t += dtMs; loop.update(t); } };

await test('off by default: no frames recorded, no cost beyond a flag', () => {
    const loop = loopWith([new Ball(10, 10)]);
    assert.equal(loop.profiler.on, false);
    run(loop, 10);
    assert.equal(loop.profiler.seq, 0);
    assert.equal(loop.profiler.summary(), null);
});

await test('basic: one record per frame with steps, phases, counts', () => {
    const balls = [new Ball(10, 10), new Ball(14, 10), new Ball(200, 200)];
    const loop = loopWith(balls);
    loop.profiler.start();
    run(loop, 30);
    const p = loop.profiler;
    assert.equal(p.seq, 30);
    const f = p.frames(0).cols;
    assert.deepEqual(Object.keys(f), COLUMNS);
    assert.equal(f.steps.reduce((a, b) => a + b, 0), 30, 'one 60 Hz step per 60 Hz frame');
    assert.ok(f.cpu.every(v => v >= 0));
    assert.equal(f.colliders[29], 3);
    // the two overlapping balls are found from both sides: 2 contacts, 1 resolved pair (kinematic vs kinematic: callbacks only, not resolved)
    assert.equal(f.contacts[29], 2);
    assert.ok(f.tests[29] >= 2);
    const s = p.summary();
    assert.ok(s.fps > 55 && s.fps < 65, 'fps from the loop clock: ' + s.fps);
    assert.ok(Math.abs(s.steps - 1) < 1e-9);
    assert.ok(s.sim.phases.collide >= 0 && s.render.phases.world >= 0);
    assert.equal(s.hitches, 0);
});

await test('poll(since) returns only new frames', () => {
    const loop = loopWith([new Ball(0, 0)]);
    loop.profiler.start();
    run(loop, 5);
    const a = loop.profiler.poll(0);
    assert.equal(a.frames.cols.t.length, 5);
    run(loop, 3);
    const b = loop.profiler.poll(a.frames.to);
    assert.equal(b.frames.cols.t.length, 3);
    assert.equal(b.frames.from, 5);
    assert.ok(b.scene && b.memory && Array.isArray(b.tunables));
    JSON.stringify(b); // must be JSON-safe: it crosses the editor bridge
});

await test('hitches: a long frame with little game work is counted as outside the game', () => {
    const loop = loopWith([new Ball(0, 0)]);
    loop.profiler.start();
    run(loop, 30);
    run(loop, 1, 100); // a 100 ms gap (GC, tab switch): the game itself did ~nothing
    const s = loop.profiler.summary();
    assert.equal(s.hitches, 1);
    assert.equal(s.hitchesOutside, 1);
});

await test('ring buffer keeps the last `capacity` frames', () => {
    const loop = loopWith([new Ball(0, 0)]);
    loop.profiler.start({ capacity: 60 });
    run(loop, 100);
    const f = loop.profiler.frames(0);
    assert.equal(f.cols.t.length, 60);
    assert.equal(f.from, 40);
});

await test('spawn churn is counted', () => {
    const loop = loopWith([new Ball(0, 0)]);
    loop.profiler.start();
    run(loop, 2);
    for (let i = 0; i < 5; i++) loop.add(new Ball(i * 50, 0));
    run(loop, 1);
    const f = loop.profiler.frames(0).cols;
    assert.equal(f.spawned[2], 5);
});

await test('scene stats: counts and grid', () => {
    const e = new Ball(0, 0, 10); e.addComponent(new Busy());
    const loop = loopWith([e, new Ball(30, 0, 10), new Ball(300, 300, 10)]);
    loop.profiler.start(); run(loop, 2);
    const s = loop.profiler.sceneStats();
    assert.equal(s.entities.active, loop.entities.length);
    assert.deepEqual(s.byClass.find(c => c.name === 'Ball'), { name: 'Ball', count: 3 });
    assert.deepEqual(s.componentsByClass.find(c => c.name === 'Busy'), { name: 'Busy', count: 1 });
    assert.equal(s.colliders.total, 3); assert.equal(s.colliders.kinematic, 3);
    assert.equal(s.grid.cellSize, 128);
    assert.ok(s.grid.cells >= 2);
    assert.equal(s.grid.colliderSize.p50, 20);
    assert.equal(s.time.fixedHz, 60);
});

await test('deep: per-class self time, draw calls by class, oversized images, costly state; unpatched on stop', () => {
    const ctx = fakeCtx();
    const e = new Ball(0, 0); e.addComponent(new Busy()); e.addComponent(new Shadowy());
    const loop = loopWith([e], { ctx });
    const origUpdate = Busy.prototype.update, origRender = Entity.prototype.render;
    loop.profiler.start({ deep: true });
    assert.notEqual(Busy.prototype.update, origUpdate, 'wrapped while deep');
    run(loop, 20);
    const d = loop.profiler.deepStats();
    assert.equal(d.frames, 20);
    const busy = d.timings.find(t => t.key === 'Busy.update');
    assert.ok(busy && busy.calls === 1 && busy.selfMs > 0, JSON.stringify(d.timings));
    // the base Entity.update, reported under the instance's class; its own (self) time excludes Busy.update, which it calls
    const ent = d.timings.find(t => t.key === 'Ball.update');
    assert.equal(ent.base, true);
    assert.ok(ent.totalMs >= busy.totalMs && ent.selfMs < ent.totalMs);
    const draws = d.draws.find(x => x.key === 'Busy.draw');
    assert.equal(draws.calls, 2); assert.equal(draws.byOp.drawImage, 1);
    assert.equal(d.draws.find(x => x.key === 'Shadowy.draw').shadow, 1);
    assert.equal(d.oversize[0].src, 'assets/big.png'); assert.ok(d.oversize[0].ratio > 1000);
    assert.ok(Array.isArray(d.spikes));
    const engineDraws = d.draws.find(x => x.key === '(engine)')?.calls ?? 0; // the scene background fill
    assert.equal(loop.profiler.frames(0).cols.drawCalls[19], 3 + engineDraws);
    loop.profiler.stop();
    assert.equal(Busy.prototype.update, origUpdate, 'restored');
    assert.equal(Entity.prototype.render, origRender, 'restored');
});

await test('deep: off-screen draws are counted', () => {
    const ctx = fakeCtx();
    const near = new Ball(50, 50), far = new Ball(5000, 5000);
    const loop = loopWith([near, far], { ctx });
    // a camera centred on the canvas, zoom 1
    loop.addEntityFromRegistry(MainCamera);
    loop.profiler.start({ deep: true });
    run(loop, 4);
    const off = loop.profiler.deepStats().offscreen.find(o => o.cls === 'Ball');
    assert.equal(off.drawn, 2); assert.equal(off.offscreen, 1);
    loop.profiler.stop();
});

await test('tunables: change this run, report defaults, reset', () => {
    const loop = loopWith([new Ball(0, 0)]);
    const before = Debug.showColliders;
    loop.profiler.start();
    let t = loop.profiler.setTunable('gridCellSize', 64);
    assert.equal(loop.spatialGrid.cellSize, 64);
    assert.equal(t.find(x => x.id === 'gridCellSize').default, 128);
    loop.profiler.setTunable('physicsIterations', 2); assert.equal(loop.physicsEngine.physicsIterations, 2);
    loop.profiler.setTunable('showColliders', !before); assert.equal(Debug.showColliders, !before);
    run(loop, 3); // still runs with the new cell size
    t = loop.profiler.resetTunables();
    assert.equal(loop.spatialGrid.cellSize, 128); assert.equal(loop.physicsEngine.physicsIterations, 4); assert.equal(Debug.showColliders, before);
    assert.throws(() => loop.profiler.setTunable('nope', 1));
});

await test('FixedStep counts dropped steps', () => {
    const fs = new FixedStep({ hz: 60, maxSteps: 2 });
    assert.equal(fs.advance(0.1), 2); // 6 steps owed, 2 run
    assert.equal(fs.dropped, 4);
});

await test('summary reports dropped steps from the stepper', () => {
    const loop = loopWith([new Ball(0, 0)]);
    loop.profiler.start();
    run(loop, 10);
    run(loop, 1, 500);
    assert.ok(loop.profiler.summary().droppedSteps > 0);
    assert.equal(loop.profiler.summary().droppedSteps, loop.profiler.summary().droppedTotal);
});

await test('project tuning: fixed cell size and solver iterations from __PISTON_PROJECT__.tuning; options win', () => {
    globalThis.__PISTON_PROJECT__ = { tuning: { gridCellSize: 64, physicsIterations: 2 } };
    try {
        const a = makeLoop(() => []);
        assert.equal(a.spatialGrid.cellSize, 64); assert.equal(a.physicsEngine.physicsIterations, 2);
        const b = makeLoop(() => [], { tuning: { gridCellSize: 200 } });
        assert.equal(b.spatialGrid.cellSize, 200); assert.equal(b.physicsEngine.physicsIterations, 2);
    } finally { delete globalThis.__PISTON_PROJECT__; }
});

await test('"auto" cell size follows the colliders (median size + 16, rounded up to 16, 32..512)', () => {
    const small = Array.from({ length: 50 }, (_, i) => new Ball(i * 20, 0, 3));
    const loop = loopWith(small);
    loop.autoGridCellSize = true; // what { tuning: { gridCellSize: 'auto' } } sets
    run(loop, 2);
    assert.equal(loop.spatialGrid.cellSize, 32);
    const big = loopWith(Array.from({ length: 10 }, (_, i) => new Ball(i * 300, 0, 110)), {});
    big.autoGridCellSize = true; run(big, 2);
    assert.equal(big.spatialGrid.cellSize, 240);
    const viaOption = makeLoop(() => [], { tuning: { gridCellSize: 'auto' } });
    assert.equal(viaOption.autoGridCellSize, true);
    // the profiler reports it, and switching it from the panel works both ways
    loop.profiler.start();
    assert.equal(loop.profiler.tunables().find((t) => t.id === 'gridCellSize').value, 'auto');
    loop.profiler.setTunable('gridCellSize', 128); assert.equal(loop.autoGridCellSize, false); assert.equal(loop.spatialGrid.cellSize, 128);
    loop.profiler.setTunable('gridCellSize', 'auto'); assert.equal(loop.autoGridCellSize, true); assert.equal(loop.spatialGrid.cellSize, 32);
});

await test('deep: a spike frame keeps its own breakdown naming the culprit', () => {
    class Stall extends Component { update() { if (++this.n % 20 === 0) { const t = performance.now(); while (performance.now() - t < 12) { /* stall */ } } } }
    const e = new Ball(0, 0); const st = new Stall(); st.n = 0; e.addComponent(st);
    const loop = loopWith([e], { ctx: fakeCtx() });
    loop.profiler.start({ deep: true });
    run(loop, 60);
    const spikes = loop.profiler.deepStats().spikes;
    assert.ok(spikes.length >= 2, JSON.stringify(spikes));
    assert.equal(spikes[0].top[0].key, 'Stall.update');
    assert.ok(spikes[0].top[0].ms >= 11 && spikes[0].cpu >= 12);
    loop.profiler.stop();
});

console.log(`\n${passed} profiler tests passed`);
