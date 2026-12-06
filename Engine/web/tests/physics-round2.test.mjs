// Run: node Engine/web/tests/physics-round2.test.mjs   (no browser needed)
// Engine round 2: kinematic rigidbodies, cached render sorting, continuous (swept) collision, project fixedHz.
import assert from 'node:assert/strict';
import { loadLoopHarness } from './_harness.mjs';
import { Rigidbody } from '../Physics/Rigidbody.js';
import { PhysicsMaterial } from '../Physics/PhysicsMaterial.js';
import { Vector2 } from '../Physics/Vector2.js';
import { Transform } from '../Transform.js';
import { CircleCollider } from '../Physics/Colliders/CircleCollider.js';
import { PolygonCollider } from '../Physics/Colliders/PolygonCollider.js';
import { CollisionMatrix, Layers } from '../Physics/CollisionMatrix.js';
import { EntityPool } from '../EntityPool.js';
import { serializeEntity } from '../SceneIO.js';

let passed = 0; const test = async (n, f) => { await f(); passed++; console.log('PASS', n); };
const { makeLoop, Entity, GameLoop, makeCanvas, Scene } = await loadLoopHarness();

/** A body with a circle (radius r) or box (w x h) collider; no gravity, no friction unless asked. */
class Body extends Entity {
    constructor(x = 0, y = 0, { r = null, w = 10, h = 10, vx = 0, vy = 0, isStatic = false, kinematic = false, continuous = false, trigger = false, mass = 1, friction = 0, restitution = 0, tag = 'Body' } = {}) {
        super(new Transform(new Vector2(x, y), 0, new Vector2(r ? r * 2 : w, r ? r * 2 : h)), new Rigidbody(new Vector2(vx, vy), 0, false, mass), tag);
        const rb = this.rigidbody;
        rb.physicsMaterial = new PhysicsMaterial(friction, restitution);
        rb.isStatic = isStatic; rb.kinematic = kinematic; rb.continuous = continuous;
        rb.collider = r ? new CircleCollider(this, r) : new PolygonCollider(this, 4, w, h);
        rb.collider.isTrigger = trigger;
        this.enters = []; this.exits = [];
        rb.collider.onCollisionEnter = (other) => this.enters.push(other.entity);
        rb.collider.onCollisionExit = (other) => this.exits.push(other.entity);
    }
    start() {}
}
/** A script-moved entity (like NeonWarden's Bolt): moves itself by vx/vy per step, its rigidbody velocity stays zero. */
class ScriptMover extends Body {
    constructor(x, y, vx, vy, opts = {}) { super(x, y, { r: 4, kinematic: true, ...opts }); this.svx = vx; this.svy = vy; }
    update() { super.update(); this.transform.position.x += this.svx; this.transform.position.y += this.svy; }
}
const step = (loop, n = 1) => { for (let i = 0; i < n; i++) loop.stepOnce(); };
const x = (e) => e.transform.position.x;

// --- Kinematic ---------------------------------------------------------------------------------------------------------------

await test('kinematic: ignores gravity and friction damping, moves by its velocity', () => {
    const k = new Body(0, 0, { r: 5, kinematic: true, vx: 3, friction: 0.5 });
    k.rigidbody.gravity = -10; k.rigidbody.useGravity = true;
    const loop = makeLoop(() => [k]); step(loop, 10);
    assert.equal(k.rigidbody.velocity.x, 3); assert.equal(k.rigidbody.velocity.y, 0);
    assert.equal(x(k), 30);
    assert.equal(k.rigidbody.inverseMass, 0); assert.equal(k.rigidbody.getInverseInertia(), 0);
});

await test('kinematic: pushes a dynamic body it runs into and is not slowed or moved back by it', () => {
    const k = new Body(0, 0, { w: 20, h: 20, kinematic: true, vx: 2 });
    const d = new Body(21, 0, { w: 20, h: 20, mass: 1 });
    const loop = makeLoop(() => [k, d]); step(loop, 20);
    assert.equal(k.rigidbody.velocity.x, 2, 'kinematic keeps its velocity');
    assert.equal(x(k), 40, 'kinematic moves exactly by its velocity');
    assert.ok(x(d) > 40 + 15, 'dynamic box was pushed ahead: ' + x(d));
    assert.ok(d.rigidbody.velocity.x > 0, 'and was given velocity');
});

await test('kinematic vs static and kinematic vs kinematic: callbacks fire, nothing is resolved', () => {
    const k = new Body(0, 0, { r: 10, kinematic: true, vx: 1 });
    const wall = new Body(15, 0, { w: 10, h: 40, isStatic: true });
    const k2 = new Body(0, 15, { r: 10, kinematic: true });
    const loop = makeLoop(() => [k, wall, k2]); step(loop, 3);
    assert.equal(x(k), 3, 'kinematic was not pushed out of the static wall');
    assert.equal(k2.transform.position.y, 15, 'other kinematic not moved');
    assert.ok(k.enters.includes(wall) && wall.enters.includes(k), 'enter fired with the static wall');
    assert.ok(k.enters.includes(k2), 'enter fired with the other kinematic');
});

await test('kinematic: not snapped to rest when slow (a slow moving platform keeps moving)', () => {
    const k = new Body(0, 0, { r: 5, kinematic: true, vx: 0.01 });
    const loop = makeLoop(() => [k]); step(loop, 60);
    assert.equal(k.rigidbody.velocity.x, 0.01);
});

await test('kinematic: joints and chains treat it as immovable (like a pinned body)', async () => {
    const { solveDistance } = await import('../Physics/DistanceConstraint.js');
    const k = new Body(0, 0, { r: 5, kinematic: true }), d = new Body(200, 0, { r: 5 });
    solveDistance(k, d, 100); assert.equal(x(k), 0); assert.equal(x(d), 100); assert.equal(k.rigidbody.velocity.x, 0);
});

await test('kinematic and continuous: saved in scene data, restored on load and on Stop', () => {
    const b = new Body(0, 0, { r: 5, kinematic: true, continuous: true });
    const data = serializeEntity(b);
    assert.equal(data.rigidbody.kinematic, true); assert.equal(data.rigidbody.continuous, true);
    const state = b.captureEditState(); b.rigidbody.kinematic = false; b.rigidbody.continuous = false; b.restoreEditState(state);
    assert.equal(b.rigidbody.kinematic, true); assert.equal(b.rigidbody.continuous, true);
    // New rigidbodies (and older saves, which load with `?? false`) are dynamic and discrete.
    assert.equal(new Rigidbody().kinematic, false); assert.equal(new Rigidbody().continuous, false);
});

// --- Continuous collision ----------------------------------------------------------------------------------------------------

await test('continuous: a fast trigger bolt that jumps clean over a small target still hits it (and the discrete pass alone misses)', () => {
    const run = (continuous) => {
        const bolt = new ScriptMover(0, 0, 60, 0, { trigger: true, continuous });
        const target = new Body(30, 0, { r: 6, kinematic: true, trigger: true, tag: 'Target' });
        const loop = makeLoop(() => [bolt, target]); step(loop, 2);
        return { bolt, target };
    };
    const off = run(false); assert.equal(off.bolt.enters.length, 0, 'discrete: tunnelled (as before)');
    const on = run(true);
    assert.deepEqual(on.bolt.enters, [on.target]); assert.deepEqual(on.target.enters, [on.bolt]);
    assert.equal(x(on.bolt), 120, 'a trigger is not stopped by what it passes through');
    assert.deepEqual(on.bolt.exits, [on.target], 'exit follows on the next step');
});

await test('continuous: a trigger passes through several targets in one step and hits each once', () => {
    const bolt = new ScriptMover(0, 0, 200, 0, { trigger: true, continuous: true });
    const ts = [40, 80, 120].map(px => new Body(px, 0, { r: 5, kinematic: true, trigger: true }));
    const loop = makeLoop(() => [bolt, ...ts]); step(loop, 1);
    assert.equal(bolt.enters.length, 3); assert.deepEqual(new Set(bolt.enters), new Set(ts));
});

await test('continuous: a fast ball stops at a thin wall it would have passed through and bounces off it', () => {
    const run = (continuous) => {
        const ball = new Body(0, 0, { r: 5, vx: 50, continuous, restitution: 1 });
        const wall = new Body(75, 0, { w: 4, h: 200, isStatic: true });
        const loop = makeLoop(() => [ball, wall]); step(loop, 4);
        return { ball, wall };
    };
    const off = run(false); assert.ok(x(off.ball) > 150, 'discrete: went straight through, x=' + x(off.ball));
    const on = run(true);
    assert.ok(x(on.ball) < 75, 'stopped on the near side: x=' + x(on.ball));
    assert.ok(on.ball.rigidbody.velocity.x < 0, 'and bounced: vx=' + on.ball.rigidbody.velocity.x);
    assert.deepEqual(on.ball.enters.slice(0, 1), [on.wall]);
});

await test('continuous: the layer matrix is respected; slow bodies and targets touched at the start are left to the normal pass', () => {
    CollisionMatrix.ignore(Layers.PlayerProjectile, Layers.Player, true);
    try {
        const bolt = new ScriptMover(0, 0, 60, 0, { trigger: true, continuous: true }); bolt.rigidbody.collider.layer = Layers.PlayerProjectile;
        const me = new Body(30, 0, { r: 6, kinematic: true, trigger: true }); me.rigidbody.collider.layer = Layers.Player;
        const loop = makeLoop(() => [bolt, me]); step(loop, 1);
        assert.equal(bolt.enters.length, 0);
    } finally { CollisionMatrix.ignore(Layers.PlayerProjectile, Layers.Player, false); }
    // Slow: moves less than half its size per step, so no sweep is needed and the result equals the discrete pass.
    const slow = new ScriptMover(0, 0, 2, 0, { trigger: true, continuous: true }); const t = new Body(12, 0, { r: 4, kinematic: true, trigger: true });
    const loop2 = makeLoop(() => [slow, t]); step(loop2, 3); assert.deepEqual(new Set(slow.enters), new Set([t])); // (the discrete pass reports a pair from both sides, so twice)
});

await test('continuous: a pooled body re-spawned elsewhere is not swept along the jump', () => {
    let built = 0, loop = null;
    const pool = new EntityPool({ loop: () => loop, create: () => { built++; return new ScriptMover(0, 0, 0, 0, { trigger: true, continuous: true }); }, onAcquire: (e, px) => { e.transform.position.x = px; e.svx = 0; } });
    const target = new Body(500, 0, { r: 6, kinematic: true, trigger: true });
    loop = makeLoop(() => [target]);
    const a = pool.acquire(0); step(loop, 1);
    // Recycle it during the next step, from inside an update, to a point past the target: the jump crosses the target.
    class Spawner extends Entity { update() { super.update(); if (!this.done) { this.done = true; a.destroy(); pool.acquire(1000); } } start() {} }
    loop.entities.unshift(new Spawner()); step(loop, 2);
    assert.equal(built, 1); assert.equal(x(a), 1000);
    assert.equal(a.enters.length, 0, 'no hit along the teleport'); assert.equal(target.enters.length, 0);
});

await test('continuous: works for polygon movers and is deterministic', () => {
    const run = () => {
        const box = new Body(0, 0, { w: 6, h: 6, vx: 40, continuous: true });
        const wall = new Body(70, 0, { w: 3, h: 100, isStatic: true });
        const loop = makeLoop(() => [box, wall]); const xs = []; for (let i = 0; i < 6; i++) { loop.stepOnce(); xs.push(x(box)); } return xs;
    };
    const a = run(), b = run(); assert.deepEqual(a, b);
    assert.ok(a.every(v => v < 70), 'never crossed the wall: ' + a.map(v => v.toFixed(1)));
});

await test('broadphase: two triggers flying together across a grid cell boundary stay in contact (no spurious exit + enter)', () => {
    for (const continuous of [false, true]) {
        const a = new ScriptMover(0, 37, 27.5, 0, { trigger: true, continuous }), b = new ScriptMover(0, 36, 27.5, 0, { trigger: true, continuous });
        const loop = makeLoop(() => [a, b]); step(loop, 12);
        assert.ok(a.enters.every(e => e === b) && a.enters.length >= 1, 'entered'); assert.equal(a.exits.length, 0, `continuous=${continuous}: no exit while still overlapping`);
    }
});

// --- Cached render sorting ---------------------------------------------------------------------------------------------------

class Order { constructor(o) { this.sortingOrder = o; this.enabled = true; } draw() {} update() {} start() {} captureState() { return {}; } restoreState() {} }
class Drawn extends Entity {
    constructor(name, order, log, space) { super(); this.tag = name; this.space = space; this.r = this.addComponent(new Order(order)); this.log = log; }
    draw() { this.log.push(this.tag); }
    start() {}
}
await test('render cache: same draw order as sorting every frame; rebuilt only on changes', () => {
    const log = [];
    const a = new Drawn('a', 2, log), b = new Drawn('b', 1, log), c = new Drawn('c', 2, log), hud = new Drawn('hud', 0, log, 'Screen');
    const loop = makeLoop(() => [a, b, c, hud]);
    const frame = () => { log.length = 0; loop.stepOnce(); return log.join(''); };
    assert.equal(frame(), 'bachud'); const r0 = loop._renderCache.rebuilds;
    frame(); frame(); assert.equal(loop._renderCache.rebuilds, r0, 'nothing changed: no rebuild');
    a.r.sortingOrder = 0; assert.equal(frame(), 'abchud', 'order change picked up');
    c.active = false; assert.equal(frame(), 'abhud', 'deactivation picked up');
    c.active = true; b.space = 'Screen'; assert.equal(frame(), 'achudb', 'space change picked up');
    const d = new Drawn('d', -1, log); loop.entities.push(d); assert.equal(frame(), 'dachudb', 'added entity picked up');
    d.destroy(); assert.equal(frame(), 'achudb', 'removed entity picked up');
    const r1 = loop._renderCache.rebuilds; frame(); assert.equal(loop._renderCache.rebuilds, r1);
});

await test('render cache: an entity\'s components are drawn in sortingOrder, cache follows added components and order edits', () => {
    const log = [];
    class Mark { constructor(id, o) { this.id = id; this.sortingOrder = o; this.enabled = true; } draw() { log.push(this.id); } update() {} start() {} captureState() { return {}; } restoreState() {} }
    class E extends Entity { start() {} }
    const e = new E(); e.addComponent(new Mark('x', 3)); const y = e.addComponent(new Mark('y', 1));
    const ctx = new Proxy({}, { get: () => () => {} });
    e.render(ctx); assert.equal(log.join(''), 'yx');
    log.length = 0; y.sortingOrder = 5; e.render(ctx); assert.equal(log.join(''), 'xy');
    log.length = 0; e.addComponent(new Mark('z', 0)); e.render(ctx); assert.equal(log.join(''), 'zxy');
    log.length = 0; e.components.splice(0, 1); e.render(ctx); assert.equal(log.join(''), 'zy');
});

// --- fixedHz from the project --------------------------------------------------------------------------------------------------

await test('fixedHz: the project setting is the default; an explicit option still wins', () => {
    const scene = new Scene({ id: 'hz', name: 'hz', create: () => [] });
    const saved = globalThis.__PISTON_PROJECT__;
    try {
        globalThis.__PISTON_PROJECT__ = { ...(saved ?? {}), fixedHz: 120 };
        assert.equal(new GameLoop(makeCanvas(), scene, { devTools: false }).fixedHz, 120);
        assert.equal(new GameLoop(makeCanvas(), scene, { devTools: false, fixedHz: 30 }).fixedHz, 30);
        globalThis.__PISTON_PROJECT__ = { ...(saved ?? {}) }; delete globalThis.__PISTON_PROJECT__.fixedHz;
        assert.equal(new GameLoop(makeCanvas(), scene, { devTools: false }).fixedHz, 60);
    } finally { globalThis.__PISTON_PROJECT__ = saved; }
});

console.log(`\n${passed} passed`);
