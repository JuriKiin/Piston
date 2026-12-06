import { Entity } from "./Entity.js";
import { Component } from "./Component.js";
import { ImageCache } from "./ImageCache.js";
import Debug from "./static/Debug.js";
import { SpatialGrid } from "./Physics/Colliders/SpacialGrid.js";

/**
 * Engine profiler: measures where a running game spends its time and memory, so you (or the Profiler plugin) can tell what to optimise.
 * Owned by the GameLoop (`loop.profiler`) and OFF by default; while off, every hook in the loop is one boolean check.
 *
 *   loop.profiler.start();                 // basic: frame time, per-phase timings, counts, physics counters, memory estimates
 *   loop.profiler.start({ deep: true });   // + time per script/component class, draw calls by class, costly canvas state, off-screen draws
 *   loop.profiler.summary();               // averages and percentiles over the last 5 s
 *   loop.profiler.poll(sinceSeq);          // what the Profiler panel reads (new frames + scene, memory and deep data)
 *
 * Basic mode costs a few `performance.now()` calls per frame. Deep mode wraps the update/draw methods of every Entity and Component class
 * in the scene and the canvas drawing calls, so it slows the game down a little (it reports its own overhead); compare classes with each
 * other, not with a run where deep mode was off. Nothing here changes how the game behaves, except the tunables (`setTunable`), which change
 * this running instance only.
 */

/** Simulation phases, timed inside each fixed step (summed over the steps of a frame). */
export const SIM_PHASES = ['sweep', 'scripts', 'joints', 'grid', 'ccd', 'collide', 'rest'];
/** Render phases, timed once per frame. */
export const RENDER_PHASES = ['lists', 'world', 'post', 'screen'];
/** Per-frame columns kept in the ring buffer. Times in ms. */
export const COLUMNS = ['t', 'interval', 'cpu', 'sim', 'steps', 'render', ...SIM_PHASES.map(p => 'sim.' + p), ...RENDER_PHASES.map(p => 'render.' + p),
    'entities', 'colliders', 'tests', 'contacts', 'pairs', 'spawned', 'dropped', 'drawCalls', 'heap'];
const COL = Object.fromEntries(COLUMNS.map((c, i) => [c, i]));
export const PH = Object.fromEntries([...SIM_PHASES.map((p, i) => [p, COL['sim.' + p]]), ...RENDER_PHASES.map(p => [p, COL['render.' + p]])]);

const DRAW_OPS = ['drawImage', 'fill', 'stroke', 'fillRect', 'strokeRect', 'fillText', 'strokeText', 'putImageData'];
const now = () => performance.now();

export class Profiler {
    constructor(loop) {
        this.loop = loop;
        this.on = false;
        this.deep = false;
        this.capacity = 1800; // frames kept (30 s at 60 fps)
        this.seq = 0;          // frames recorded since start (monotonic; poll() takes the last seq it saw)
        this._cols = null;
        this._cur = new Float64Array(COLUMNS.length);
        this._t = 0;           // lap clock
        this._frameStart = 0;
        this._startedAt = 0;
        this._lastFrameAt = 0;
        this._spawnedAtStart = 0;
        this._tunableDefaults = new Map();
        this._resetDeep();
    }

    // ---- lifecycle ----

    /** Starts recording (clears earlier data). `deep: true` also times every script/component class and counts draw calls. */
    start({ deep = false, capacity } = {}) {
        if (capacity) this.capacity = Math.max(60, capacity | 0);
        this._cols = COLUMNS.map(() => new Float32Array(this.capacity));
        this.seq = 0;
        this._startedAt = null;
        this._lastFrameAt = 0;
        this._spawned = Entity.created ?? 0;
        this._dropped = this.loop.stepper?.dropped ?? 0;
        this.on = true;
        this.setDeep(deep);
        return this.status();
    }

    stop() {
        this.setDeep(false);
        this.on = false;
        return this.status();
    }

    status() {
        return { on: this.on, deep: this.deep, seq: this.seq, capacity: this.capacity };
    }

    // ---- hooks called by GameLoop (only while `on`) ----

    /** Start of a display frame. */
    frameBegin(t) {
        this._cur.fill(0);
        this._frameStart = now(); // t is the loop's clock (a test or bot may drive it); cpu time is always real time
        this._startedAt ??= t;
        this._cur[COL.t] = t - this._startedAt;
        this._cur[COL.interval] = this._lastFrameAt ? t - this._lastFrameAt : 0;
        this._lastFrameAt = t;
        this._t = this._frameStart;
        this.phys().reset?.();
    }

    /** Resets the lap clock (start of a step or of the render). */
    mark() { this._t = now(); }

    /** Adds the time since the last mark/lap to column `i` (one of `PH`). */
    lap(i) { const t = now(); this._cur[i] += t - this._t; this._t = t; }

    /** After each fixed step: `ms` is what the step cost. */
    step(ms) { this._cur[COL.sim] += ms; this._cur[COL.steps]++; }

    /** End of the display frame (after render). */
    frameEnd() {
        const c = this._cur, loop = this.loop, t = now();
        c[COL.cpu] = t - this._frameStart;
        c[COL.render] = c[COL['render.lists']] + c[COL['render.world']] + c[COL['render.post']] + c[COL['render.screen']];
        c[COL.entities] = loop.entities.length;
        c[COL.colliders] = loop.activeColliders?.length ?? 0;
        const pc = this.phys();
        c[COL.tests] = pc.tests ?? 0; c[COL.contacts] = pc.contacts ?? 0; c[COL.pairs] = pc.pairs ?? 0;
        const created = Entity.created ?? 0;
        c[COL.spawned] = created - this._spawned; this._spawned = created;
        const dropped = loop.stepper?.dropped ?? 0;
        c[COL.dropped] = dropped - this._dropped; this._dropped = dropped;
        c[COL.drawCalls] = this._drawThisFrame; this._drawThisFrame = 0;
        c[COL.heap] = globalThis.performance?.memory?.usedJSHeapSize ? performance.memory.usedJSHeapSize / 1048576 : 0;
        const slot = this.seq % this.capacity;
        for (let i = 0; i < c.length; i++) this._cols[i][slot] = c[i];
        this.seq++;
        if (this.deep) {
            this.deepFrames++; this._deepOverheadMs += this._overheadThisFrame; this._overheadThisFrame = 0;
            // Spikes: a frame that took much longer than usual keeps its own per-method breakdown, so a once-a-second stall can be traced.
            const cpu = c[COL.cpu];
            if (this._cpuEma > 0 && cpu > Math.max(4, this._cpuEma * 2.5)) {
                const top = [...this._frameSelf.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([key, ms]) => ({ key, ms }));
                this._spikes.push({ seq: this.seq - 1, t: c[COL.t], cpu, sim: c[COL.sim], render: c[COL.render], top });
                if (this._spikes.length > 20) this._spikes.shift();
            }
            this._cpuEma = this._cpuEma ? this._cpuEma * 0.95 + cpu * 0.05 : cpu;
            this._frameSelf.clear();
        }
    }

    phys() { return this.loop.physicsEngine?.counters ?? {}; }

    // ---- reading ----

    /** The frames recorded after `since` (a seq from an earlier poll), oldest first, as one array per column. */
    frames(since = 0, max = this.capacity) {
        const from = Math.max(since, this.seq - this.capacity, this.seq - max);
        const out = {};
        for (let i = 0; i < COLUMNS.length; i++) {
            const col = this._cols?.[i], arr = [];
            if (col) for (let s = from; s < this.seq; s++) arr.push(Math.round(col[s % this.capacity] * 1000) / 1000);
            out[COLUMNS[i]] = arr;
        }
        return { from, to: this.seq, cols: out };
    }

    /** Averages and percentiles over the last `seconds` of recorded frames. */
    summary(seconds = 5) {
        if (!this._cols || this.seq === 0) return null;
        const n = Math.min(this.seq, this.capacity);
        const idx = [];
        const tEnd = this._cols[COL.t][(this.seq - 1) % this.capacity];
        for (let k = 0; k < n; k++) {
            const s = this.seq - 1 - k, slot = s % this.capacity;
            if (tEnd - this._cols[COL.t][slot] > seconds * 1000) break;
            idx.push(slot);
        }
        const col = (name) => idx.map(i => this._cols[COL[name]][i]);
        const stats = (arr) => {
            if (!arr.length) return { avg: 0, p50: 0, p95: 0, p99: 0, max: 0 };
            const s = [...arr].sort((a, b) => a - b), q = (p) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
            return { avg: arr.reduce((a, b) => a + b, 0) / arr.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: s[s.length - 1] };
        };
        const intervals = col('interval').filter(v => v > 0);
        const interval = stats(intervals);
        // The display's frame time: the shortest typical interval (5th percentile), snapped to a common refresh rate and never longer than
        // 60 Hz, so a game that is slow all the time is still measured against the display it should keep up with.
        const p05 = intervals.length ? [...intervals].sort((a, b) => a - b)[Math.floor(intervals.length * 0.05)] : 1000 / 60;
        const refreshMs = 1000 / ([240, 165, 144, 120, 90, 75, 60].find((hz) => p05 <= 1000 / hz * 1.12) ?? 60);
        const cpu = col('cpu');
        // A hitch is a frame much longer than the frames around it typically are (a slow game is slow, not hitching).
        const typical = Math.max(refreshMs, interval.p50 || 0);
        let hitches = 0, hitchesOutside = 0;
        for (let k = 0; k < idx.length; k++) {
            const iv = this._cols[COL.interval][idx[k]];
            if (iv > typical * 1.7) { hitches++; if (this._cols[COL.cpu][idx[k]] < typical * 0.5) hitchesOutside++; }
        }
        const avg = (name) => { const a = col(name); return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; };
        const sim = {}, render = {};
        for (const p of SIM_PHASES) sim[p] = avg('sim.' + p);
        for (const p of RENDER_PHASES) render[p] = avg('render.' + p);
        const steps = avg('steps');
        return {
            frames: idx.length, seconds: idx.length ? (tEnd - this._cols[COL.t][idx[idx.length - 1]]) / 1000 : 0,
            fps: interval.avg > 0 ? 1000 / interval.avg : 0, refreshMs, interval, cpu: stats(cpu),
            sim: { ...stats(col('sim')), phases: sim }, render: { ...stats(col('render')), phases: render },
            other: Math.max(0, avg('cpu') - avg('sim') - avg('render')),
            steps, stepMs: steps > 0 ? avg('sim') / steps : 0, budgetMs: 1000 / (this.loop.fixedHz || 60),
            hitches, hitchesOutside,
            entities: avg('entities'), colliders: avg('colliders'),
            tests: avg('tests'), contacts: avg('contacts'), pairs: avg('pairs'),
            spawnedPerSec: idx.length ? col('spawned').reduce((a, b) => a + b, 0) / Math.max(0.001, (tEnd - this._cols[COL.t][idx[idx.length - 1]]) / 1000) : 0,
            drawCalls: avg('drawCalls'), heapMB: avg('heap'),
            droppedSteps: col('dropped').reduce((a, b) => a + b, 0), droppedTotal: this.loop.stepper?.dropped ?? 0,
        };
    }

    /** Everything the Profiler panel shows, in one JSON-friendly object. */
    poll(since = 0, { maxFrames = 600 } = {}) {
        return {
            status: this.status(),
            frames: this.frames(since, maxFrames),
            summary: this.summary(),
            scene: this.sceneStats(),
            memory: this.memoryStats(),
            deep: this.deep ? this.deepStats() : null,
            tunables: this.tunables(),
            playState: this.loop.playState,
        };
    }

    /** What the scene is made of right now. */
    sceneStats() {
        const loop = this.loop, byClass = new Map(), compByClass = new Map();
        let active = 0, inactive = 0, destroyed = 0, particles = 0, screen = 0, lights = 0, components = 0;
        const colliders = { total: 0, triggers: 0, kinematic: 0, continuous: 0, resting: 0, inverse: 0 };
        const post = { active: false, effects: [] };
        for (const e of loop.entities) {
            if (e.destroyed) { destroyed++; continue; }
            if (e.active === false) { inactive++; continue; }
            active++;
            if (e.space === 'Screen') screen++;
            const name = e.constructor?.name || 'Entity';
            byClass.set(name, (byClass.get(name) ?? 0) + 1);
            for (const c of e.components ?? []) {
                components++;
                const cn = c.constructor?.name || 'Component';
                compByClass.set(cn, (compByClass.get(cn) ?? 0) + 1);
                if (Array.isArray(c.particles)) particles += c.particles.length;
                if (cn === 'Light2D' && c.enabled !== false) lights++;
                if (cn === 'PostProcess' && c.enabled && c.active) {
                    post.active = true;
                    if (c.bloom > 0.001) post.effects.push('bloom');
                    if (lightsOn(c)) post.effects.push('lighting');
                    if (c.vignette > 0.001) post.effects.push('vignette');
                    if (c.chromatic > 0.05) post.effects.push('chromatic');
                    if (c.tintAmount > 0.001 || c.exposure !== 1 || c.contrast !== 1 || c.saturation !== 1) post.effects.push('grade');
                }
            }
            const rb = e.rigidbody, col = rb?.collider;
            if (col && col.enabled !== false) {
                colliders.total++;
                if (col.isTrigger) colliders.triggers++;
                if (col.isInverse) colliders.inverse++;
                if (rb.kinematic) colliders.kinematic++;
                if (rb.continuous) colliders.continuous++;
                if (rb.isAtRest || rb.atRest || rb.sleeping) colliders.resting++;
            }
        }
        const top = (m, n = 20) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count }));
        const grid = loop.spatialGrid;
        let cells = 0, maxPerCell = 0, sumPerCell = 0;
        if (grid?.grid) for (const list of grid.grid.values()) { cells++; sumPerCell += list.length; if (list.length > maxPerCell) maxPerCell = list.length; }
        // Typical collider size, to judge the grid's cell size against.
        const sizes = [];
        for (const e of loop.activeColliders ?? []) {
            const b = safeBounds(e);
            if (b) sizes.push(Math.max(b.w, b.h));
            if (sizes.length >= 400) break;
        }
        sizes.sort((a, b) => a - b);
        return {
            scene: loop.scene?.id ?? null, playState: loop.playState,
            entities: { total: loop.entities.length, active, inactive, destroyed, screen, components },
            byClass: top(byClass), componentsByClass: top(compByClass),
            colliders, particles, lights, post,
            grid: grid ? { cellSize: grid.cellSize, cells, maxPerCell, avgPerCell: cells ? sumPerCell / cells : 0, alwaysNearby: grid.alwaysNearby?.length ?? 0,
                auto: !!loop.autoGridCellSize, suggested: SpatialGrid.autoCellSize(loop.activeColliders ?? []),
                colliderSize: sizes.length ? { p50: sizes[Math.floor(sizes.length / 2)], p90: sizes[Math.floor(sizes.length * 0.9)], max: sizes[sizes.length - 1] } : null } : null,
            renderLists: { rebuilds: loop._renderCache?.rebuilds ?? null },
            time: { fixedHz: loop.fixedHz, timeScale: loop.timeScale, stepCostMs: loop.stepCostMs, maxSteps: loop.stepper?.maxSteps, droppedSteps: loop.stepper?.dropped ?? 0, simSteps: loop.simSteps },
            canvas: { width: loop.canvas?.width ?? 0, height: loop.canvas?.height ?? 0, dpr: globalThis.devicePixelRatio ?? 1 },
            debug: { showColliders: !!Debug.showColliders },
            created: Entity.created ?? 0,
        };
    }

    /** Memory: the JS heap where the browser reports it (Chrome), plus estimates of the big things the engine holds (decoded images, canvases, audio). */
    memoryStats() {
        const MB = 1048576;
        const images = [];
        let imageBytes = 0, imagesLoaded = 0;
        for (const [path, entry] of ImageCache.cache ?? []) {
            const img = entry.image, w = img?.naturalWidth || img?.width || 0, h = img?.naturalHeight || img?.height || 0;
            const bytes = w * h * 4;
            if (entry.loaded) imagesLoaded++;
            imageBytes += bytes;
            images.push({ path, w, h, mb: bytes / MB });
        }
        images.sort((a, b) => b.mb - a.mb);
        const loop = this.loop, cv = loop.canvas;
        let canvasBytes = (cv?.width ?? 0) * (cv?.height ?? 0) * 4;
        const surfaces = [];
        for (const e of loop.entities) for (const c of e.components ?? []) {
            const b = c._buffers;
            if (!b) continue;
            for (const [k, v] of Object.entries(b)) if (v && v.canvas) { const bytes = v.canvas.width * v.canvas.height * 4; canvasBytes += bytes; surfaces.push({ name: `${c.constructor.name}.${k}`, mb: bytes / MB }); }
        }
        const audio = loop.audio, sizes = (this._audioSizes ??= new Map());
        for (const [path, p] of audio?.buffers ?? []) {
            if (sizes.has(path) || !p?.then) continue;
            sizes.set(path, 0);
            p.then(buf => sizes.set(path, (buf?.length ?? 0) * (buf?.numberOfChannels ?? 0) * 4), () => sizes.delete(path));
        }
        const audioBytes = [...sizes.values()].reduce((a, b) => a + b, 0);
        const pm = globalThis.performance?.memory;
        return {
            heap: pm ? { usedMB: pm.usedJSHeapSize / MB, totalMB: pm.totalJSHeapSize / MB, limitMB: pm.jsHeapSizeLimit / MB } : null,
            images: { count: images.length, loaded: imagesLoaded, mb: imageBytes / MB, largest: images.slice(0, 8) },
            canvases: { mb: canvasBytes / MB, surfaces },
            audio: { clips: sizes.size, mb: audioBytes / MB },
            estimatedMB: (imageBytes + canvasBytes + audioBytes) / MB,
        };
    }

    // ---- deep mode: per-class timings and draw calls ----

    setDeep(on) {
        on = !!on && this.on;
        if (on === this.deep) return;
        if (on) { this._resetDeep(); this.deep = true; this._patchClasses(); this._instrumentCtx(this.loop.ctx); }
        else { this.deep = false; this._unpatchAll(); }
    }

    resetDeep() { if (this.deep) { const p = this._patched, c = this._ctxs; this._resetDeep(); this._patched = p; this._ctxs = c; } }

    _resetDeep() {
        this.deepFrames = 0;
        this._deepOverheadMs = 0; this._overheadThisFrame = 0;
        this._timings = new Map();     // "Class.method" -> { calls, self, total }
        this._draws = new Map();       // "Class.method" -> { calls, byOp: {}, shadow, filter, text }
        this._oversize = new Map();    // image src -> { draws, srcPx, dstPx }
        this._offscreen = new Map();   // entity class -> { drawn, offscreen }
        this._stack = [];
        this._frameSelf = new Map();   // this frame's own time per "Class.method" (for spikes)
        this._inherited ??= new Set(); // keys whose code is the engine's base Entity/Component method
        this._spikes = [];             // slow frames with their breakdown
        this._cpuEma = 0;
        this._drawThisFrame = 0;
        this._patched ??= [];
        this._ctxs ??= new Set();
    }

    /** Wraps own update/draw/render/collision methods of every Entity and Component class present (and new ones as they appear). */
    _patchClasses() {
        const seen = (this._seenProtos ??= new WeakSet());
        const visit = (obj, base) => {
            for (let proto = Object.getPrototypeOf(obj); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
                if (seen.has(proto)) break;
                seen.add(proto);
                const cls = proto.constructor?.name || 'anonymous';
                for (const m of ['update', 'draw', 'render', 'onCollisionEnter', 'onCollisionExit', 'drawCollider']) {
                    if (Object.prototype.hasOwnProperty.call(proto, m) && typeof proto[m] === 'function' && !proto[m].__pistonProfiled) this._wrap(proto, m, cls);
                }
                if (proto === base) break;
            }
        };
        for (const e of this.loop.entities) {
            visit(e, Entity.prototype);
            for (const c of e.components ?? []) visit(c, Component.prototype);
            const col = e.rigidbody?.collider;
            if (col) visit(col, null);
        }
        this._lastPatchCount = this.loop.entities.length;
    }

    _wrap(proto, method, cls) {
        const original = proto[method], prof = this, key = `${cls}.${method}`;
        const isEntityRender = method === 'render' && proto === Entity.prototype;
        // A method inherited from the base classes is reported under the instance's class ("UIElement.render", not "Entity.render"),
        // so a slow kind of entity shows up by name even when it doesn't override anything.
        const isBase = proto === Entity.prototype || proto === Component.prototype;
        const keys = isBase ? new Map() : null;
        const wrapped = function (...args) {
            if (!prof.deep) return original.apply(this, args);
            const t0 = now();
            let k = key;
            if (keys) { const C = this.constructor; k = keys.get(C); if (!k) { keys.set(C, (k = `${C?.name || cls}.${method}`)); prof._inherited.add(k); } }
            const frame = { key: k, child: 0 };
            prof._stack.push(frame);
            if (isEntityRender) prof._countOffscreen(this);
            try { return original.apply(this, args); }
            finally {
                const t1 = now();
                prof._stack.pop();
                const total = t1 - t0, rec = prof._timings.get(k) ?? (prof._timings.set(k, { calls: 0, self: 0, total: 0 }), prof._timings.get(k));
                rec.calls++; rec.self += total - frame.child; rec.total += total;
                prof._frameSelf.set(k, (prof._frameSelf.get(k) ?? 0) + total - frame.child);
                const parent = prof._stack[prof._stack.length - 1];
                if (parent) parent.child += total;
                prof._overheadThisFrame += now() - t1;
            }
        };
        wrapped.__pistonProfiled = true;
        proto[method] = wrapped;
        this._patched.push({ proto, method, original });
    }

    _unpatchAll() {
        for (const { proto, method, original } of this._patched ?? []) proto[method] = original;
        this._patched = [];
        this._seenProtos = new WeakSet();
        for (const ctx of this._ctxs ?? []) for (const op of [...DRAW_OPS, 'clearRect']) delete ctx[op];
        this._ctxs = new Set();
    }

    /** Counts draw calls on a 2D context (the main canvas, post-process surfaces) by the class drawing, and notes costly state. */
    _instrumentCtx(ctx) {
        if (!ctx || this._ctxs.has(ctx) || typeof ctx.drawImage !== 'function') return;
        this._ctxs.add(ctx);
        const prof = this;
        for (const op of DRAW_OPS) {
            const original = ctx[op];
            if (typeof original !== 'function') continue;
            ctx[op] = function (...args) {
                if (prof.deep) prof._countDraw(ctx, op, args);
                return original.apply(ctx, args);
            };
        }
    }

    /** For contexts that only exist once a post-process effect is on. */
    instrument(ctx) { if (this.deep) this._instrumentCtx(ctx); }

    _countDraw(ctx, op, args) {
        const t0 = now();
        this._drawThisFrame++;
        const key = this._stack[this._stack.length - 1]?.key ?? '(engine)';
        const rec = this._draws.get(key) ?? (this._draws.set(key, { calls: 0, byOp: {}, shadow: 0, filter: 0, composite: 0 }), this._draws.get(key));
        rec.calls++;
        rec.byOp[op] = (rec.byOp[op] ?? 0) + 1;
        if (ctx.shadowBlur > 0 && ctx.shadowColor && !/^(transparent|rgba\([^)]*,\s*0\))$/.test(ctx.shadowColor)) rec.shadow++;
        if (ctx.filter && ctx.filter !== 'none') rec.filter++;
        if (ctx.globalCompositeOperation && ctx.globalCompositeOperation !== 'source-over') rec.composite++;
        if (op === 'drawImage' && args.length >= 5) {
            const img = args[0], sw = args.length >= 9 ? args[3] : (img?.naturalWidth || img?.width), sh = args.length >= 9 ? args[4] : (img?.naturalHeight || img?.height);
            const dw = args.length >= 9 ? args[7] : args[3], dh = args.length >= 9 ? args[8] : args[4];
            const m = ctx.getTransform?.(), scale = m ? Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) : 1;
            const srcPx = Math.abs(sw * sh), dstPx = Math.abs(dw * dh) * scale * scale;
            if (srcPx > 0 && dstPx > 0 && srcPx > dstPx * 4) {
                const src = img?.src ? String(img.src).split('/').slice(-2).join('/') : `${img?.constructor?.name ?? 'image'} ${img?.width}x${img?.height}`;
                const o = this._oversize.get(src) ?? (this._oversize.set(src, { draws: 0, srcPx: 0, dstPx: 0 }), this._oversize.get(src));
                o.draws++; o.srcPx += srcPx; o.dstPx += dstPx;
            }
        }
        this._overheadThisFrame += now() - t0;
    }

    _countOffscreen(entity) {
        if (entity.active === false || entity.space === 'Screen') return;
        const cam = this._frameCamera, cv = this.loop.canvas;
        if (!cam || !cv) return;
        const cls = entity.constructor?.name || 'Entity';
        const rec = this._offscreen.get(cls) ?? (this._offscreen.set(cls, { drawn: 0, offscreen: 0 }), this._offscreen.get(cls));
        rec.drawn++;
        const p = entity.transform?.position;
        if (!p) return;
        const b = safeBounds(entity), half = (b ? Math.max(b.w, b.h) / 2 : 64) * (cam.zoom || 1) + 32;
        const s = cam.worldToScreen(p, cv.width, cv.height);
        if (s.x < -half || s.y < -half || s.x > cv.width + half || s.y > cv.height + half) rec.offscreen++;
    }

    /** Called by the loop at the start of render in deep mode (camera for the off-screen test; patches classes that appeared since). */
    renderBegin(camera) {
        this._frameCamera = camera;
        if (this.deep && this.loop.entities.length !== this._lastPatchCount && (this.seq % 30 === 0)) this._patchClasses();
    }

    deepStats() {
        const frames = Math.max(1, this.deepFrames);
        const timings = [...this._timings.entries()].map(([key, r]) => ({ key, calls: r.calls / frames, selfMs: r.self / frames, totalMs: r.total / frames, ...(this._inherited.has(key) ? { base: true } : {}) }))
            .sort((a, b) => b.selfMs - a.selfMs).slice(0, 40);
        const draws = [...this._draws.entries()].map(([key, r]) => ({ key, calls: r.calls / frames, byOp: Object.fromEntries(Object.entries(r.byOp).map(([k, v]) => [k, v / frames])), shadow: r.shadow / frames, filter: r.filter / frames, composite: r.composite / frames }))
            .sort((a, b) => b.calls - a.calls).slice(0, 30);
        const oversize = [...this._oversize.entries()].map(([src, o]) => ({ src, drawsPerFrame: o.draws / frames, ratio: o.srcPx / Math.max(1, o.dstPx) }))
            .sort((a, b) => b.drawsPerFrame * b.ratio - a.drawsPerFrame * a.ratio).slice(0, 10);
        const offscreen = [...this._offscreen.entries()].map(([cls, r]) => ({ cls, drawn: r.drawn / frames, offscreen: r.offscreen / frames }))
            .sort((a, b) => b.offscreen - a.offscreen).slice(0, 15);
        return { frames: this.deepFrames, overheadMs: this._deepOverheadMs / frames, timings, draws, oversize, offscreen, spikes: this._spikes.slice().reverse() };
    }

    // ---- tunables: engine settings the panel (or auto-tune) may change on this running game ----

    tunables() {
        const loop = this.loop, post = activePost(loop), emitters = particleEmitters(loop);
        const list = [
            { id: 'gridCellSize', label: 'Broadphase cell size (px)', value: loop.autoGridCellSize ? 'auto' : loop.spatialGrid?.cellSize, options: ['auto', 32, 48, 64, 96, 128, 192, 256, 384, 512], safe: true,
              note: `How big each cell of the collision grid is. Same collisions either way; only the cost changes. "auto" follows the colliders' size${loop.autoGridCellSize ? ` (now ${loop.spatialGrid?.cellSize} px)` : ''}.` },
            { id: 'showColliders', label: 'Draw collider outlines', value: !!Debug.showColliders, options: [true, false], safe: true,
              note: 'Editor overlay only (exported games never draw it).' },
            { id: 'physicsIterations', label: 'Solver iterations', value: loop.physicsEngine?.physicsIterations, options: [1, 2, 3, 4, 6, 8], safe: false,
              note: 'Fewer is cheaper; stacked or resting bodies may jitter more.' },
            { id: 'fixedHz', label: 'Simulation rate (steps/s)', value: loop.fixedHz, options: [30, 45, 60, 90, 120], safe: false,
              note: 'Velocities are per step, so this changes game speed too. Keep it with "fixedHz" in project.piston.json.' },
        ];
        if (post) {
            // bloom first: auto-tune tries the smaller change before switching all post-processing off
            list.push({ id: 'bloom', label: 'Bloom intensity', value: post.bloom, options: [...new Set([0, this._default('bloom', post.bloom)])], safe: false, note: 'Visual change. Bloom is the costliest post effect.' });
            list.push({ id: 'postProcess', label: 'Post-processing', value: post.enabled, options: [true, false], safe: false, note: 'Visual change: bloom, lighting, grading off.' });
        }
        if (emitters.length) {
            const scale = this._particleScale ?? 1;
            list.push({ id: 'particleScale', label: 'Particle budget', value: scale, options: [0.25, 0.5, 1], safe: false, note: 'Visual change: scales every emitter\'s max particles.' });
        }
        for (const t of list) t.default = this._default(t.id, t.value);
        return list;
    }

    _default(id, value) { if (!this._tunableDefaults.has(id)) this._tunableDefaults.set(id, value); return this._tunableDefaults.get(id); }

    /** Changes one tunable on this running game. Returns the new list. */
    setTunable(id, value) {
        const loop = this.loop;
        this.tunables(); // records defaults before the first change
        switch (id) {
            case 'gridCellSize': {
                loop.autoGridCellSize = value === 'auto';
                const v = loop.autoGridCellSize ? SpatialGrid.autoCellSize(loop.activeColliders ?? []) : Math.max(8, Number(value) || 128);
                loop.spatialGrid.cellSize = v; loop.spatialGrid.gridWidth = Math.ceil(loop.canvas.width / v); loop.spatialGrid.gridHeight = Math.ceil(loop.canvas.height / v);
                break;
            }
            case 'showColliders': Debug.showColliders = !!value; break;
            case 'physicsIterations': loop.physicsEngine.physicsIterations = Math.max(1, Math.min(16, value | 0)); break;
            case 'fixedHz': loop.fixedHz = Number(value) || 60; break;
            case 'postProcess': { const p = activePost(loop, true); if (p) p.enabled = !!value; break; }
            case 'bloom': { const p = activePost(loop); if (p) p.bloom = Math.max(0, Number(value) || 0); break; }
            case 'particleScale': {
                const s = Math.max(0.05, Math.min(1, Number(value) || 1));
                for (const em of particleEmitters(loop)) { em.__profMax ??= em.maxParticles; em.maxParticles = Math.max(1, Math.round(em.__profMax * s)); }
                this._particleScale = s; break;
            }
            default: throw new Error(`Unknown tunable ${id}`);
        }
        return this.tunables();
    }

    /** Puts every tunable back to what it was when first read. */
    resetTunables() {
        for (const [id, v] of this._tunableDefaults) { try { this.setTunable(id, v); } catch { /* gone (e.g. the post-process entity was removed) */ } }
        return this.tunables();
    }
}

function lightsOn(c) { const a = String(c.ambient ?? '#ffffff').toLowerCase(); return a !== '#ffffff' && a !== '#fff' && a !== 'white'; }

function activePost(loop, includeDisabled = false) {
    for (const e of loop.entities) {
        if (e.destroyed) continue;
        for (const c of e.components ?? []) if (c.constructor?.name === 'PostProcess' && (includeDisabled || c.enabled)) return c;
    }
    return null;
}

function particleEmitters(loop) {
    const out = [];
    for (const e of loop.entities) for (const c of e.components ?? []) if (c.constructor?.name === 'ParticleEmitter' && typeof c.maxParticles === 'number') out.push(c);
    return out;
}

function safeBounds(entity) {
    try {
        const b = entity.rigidbody?.collider?.getTransformedBounds?.();
        if (!b) return null;
        const w = Math.abs(b.right.x - b.left.x), h = Math.abs(b.bottom.y - b.top.y);
        return Number.isFinite(w) && Number.isFinite(h) ? { w, h } : null;
    } catch { return null; }
}
