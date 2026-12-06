// Turns a profiler poll into findings: what is slow, why, what to try (a live toggle where one exists), how to keep it, and what the
// ENGINE should do next. Pure (no DOM), so it is tested in node (test/profiler-plugin.test.mjs).
//
// A finding: { id, severity: 'high'|'medium'|'low'|'info', area, title, detail, fix?: { id, value, label }, keep?: string, engine?: string }
//  - fix:    a tunable the panel can change on the running game right now ("Try it")
//  - keep:   how to make the change permanent
//  - engine: a suggestion for engine work, backed by the measurement (collected on the Engine tab and in the report)

const SEV = { high: 0, medium: 1, low: 2, info: 3 };
const ms = (v) => `${(v ?? 0).toFixed(v >= 10 ? 1 : 2)} ms`;
const pct = (v) => `${Math.round((v ?? 0) * 100)}%`;
const n0 = (v) => Math.round(v ?? 0).toLocaleString('en-US');

/**
 * @param {object} poll    what `loop.profiler.poll()` returned (+ processMB from the editor)
 * @param {object} [trend] rates the panel derives from successive polls: { entitiesPerSec, renderRebuildsPerSec, heapMBPerSec }
 * @returns {object[]} findings, most severe first
 */
export function advise(poll, trend = {}) {
    const out = [];
    const s = poll?.summary, scene = poll?.scene, mem = poll?.memory, deep = poll?.deep;
    if (!s || !scene || s.frames < 10) return out;
    const tun = Object.fromEntries((poll.tunables ?? []).map((t) => [t.id, t]));
    const add = (f) => out.push(f);
    const refresh = s.refreshMs || 1000 / 60;
    const cpu = s.cpu?.avg ?? 0;
    const share = (v) => (cpu > 0 ? v / cpu : 0);
    const simP = s.sim?.phases ?? {}, renP = s.render?.phases ?? {};

    // ---- frame budget ----
    const p95 = s.cpu?.p95 ?? 0;
    if (p95 > refresh * 0.8) {
        const parts = [['simulation', s.sim?.avg ?? 0], ['rendering', s.render?.avg ?? 0], ['other', s.other ?? 0]].sort((a, b) => b[1] - a[1]);
        add({ id: 'budget', severity: p95 > refresh ? 'high' : 'medium', area: 'frame',
            title: `Frames need ${ms(p95)} of game work (p95); the display gives ${ms(refresh)}`,
            detail: `Average ${ms(cpu)}. Most of it is ${parts[0][0]} (${ms(parts[0][1])}), then ${parts[1][0]} (${ms(parts[1][1])}). The findings below say where inside those.` });
    }
    if (s.fps > 0 && s.fps < 1000 / refresh * 0.9 && p95 <= refresh * 0.8) {
        add({ id: 'fps-outside', severity: 'medium', area: 'frame', title: `${s.fps.toFixed(0)} fps although the game's own work fits the budget`,
            detail: 'Time is going outside the game\'s JavaScript: the browser compositing a large canvas, GPU work for drawing, or another tab or window. Try a smaller game resolution, fewer full-screen effects, or check Activity Monitor.' });
    }

    // ---- hitches ----
    if (s.hitches > 0) {
        const outside = s.hitchesOutside ?? 0;
        if (outside >= s.hitches / 2) {
            add({ id: 'hitch-gc', severity: s.hitches >= 3 ? 'medium' : 'low', area: 'memory',
                title: `${s.hitches} hitch${s.hitches > 1 ? 'es' : ''} in ${s.seconds.toFixed(0)} s, ${outside} while the game itself was idle`,
                detail: `A long frame where the game did little work is usually garbage collection or the browser. ${s.spawnedPerSec > 5 ? `The game creates ${n0(s.spawnedPerSec)} entities per second; every one becomes garbage later. ` : ''}Fewer allocations per frame (pooled entities, reused arrays and vectors) mean fewer, shorter collections.` });
        } else {
            add({ id: 'hitch-game', severity: 'medium', area: 'frame', title: `${s.hitches} hitch${s.hitches > 1 ? 'es' : ''}: frames where the game's own work spiked (max ${ms(s.cpu.max)})`,
                detail: 'Something occasionally does a lot of work in one frame (a scene load, a big spawn wave, a path search). Spread it over several frames or do it up front. Deep mode shows which class.' });
        }
    }
    if ((s.droppedSteps ?? 0) > 0) {
        add({ id: 'dropped', severity: 'high', area: 'physics', title: `${n0(s.droppedSteps)} simulation steps dropped in the last ${s.seconds.toFixed(0)} s`,
            detail: 'Frames owed more steps than the loop allows, so the game fell behind real time and ran in slow motion. It happens after a long hitch, or when frames (or single steps) take much longer than a step lasts.' });
    }

    // ---- simulation ----
    const budget = s.budgetMs || 1000 / 60;
    if (s.stepMs > budget * 0.5) {
        const lower = (tun.fixedHz?.options ?? []).filter((o) => o < (tun.fixedHz?.value ?? 60)).sort((a, b) => b - a)[0];
        add({ id: 'step-cost', severity: s.stepMs > budget * 0.8 ? 'high' : 'medium', area: 'physics',
            title: `One simulation step costs ${ms(s.stepMs)} of its ${ms(budget)}`,
            detail: `At ${tun.fixedHz?.value ?? 60} steps per second the loop can barely catch up after a slow frame. Make the step cheaper first (see below). A lower rate also helps, but velocities are per step, so it changes how fast the game runs.`,
            fix: lower ? { id: 'fixedHz', value: lower, label: `Try ${lower} steps/s` } : undefined,
            keep: lower ? `"fixedHz": ${lower} in project.piston.json (then halve-check your per-step speeds)` : undefined });
    }
    if (s.steps > 1.3 && (tun.fixedHz?.value ?? 60) > 1000 / refresh * 1.2) {
        add({ id: 'steps-per-frame', severity: 'low', area: 'physics', title: `${s.steps.toFixed(1)} simulation steps per displayed frame`,
            detail: `The simulation runs at ${tun.fixedHz?.value} steps/s on a ${Math.round(1000 / refresh)} Hz display, so each frame pays for ${s.steps.toFixed(1)} steps. Fine if you need it for fast bodies; otherwise continuous collision on the fast ones is cheaper.` });
    }

    // Broadphase: the grid's cell size against the colliders' size.
    const g = scene.grid, cs = g?.colliderSize, cellT = tun.gridCellSize;
    if (g && cs && scene.colliders?.total >= 20 && cellT) {
        const cell = g.cellSize, want = g.suggested;
        const small = want < cell, ratio = want && cell ? Math.max(want / cell, cell / want) : 1;
        const cost = (simP.grid ?? 0) + (simP.collide ?? 0);
        if (!g.auto && ratio >= (small ? 2 : 1.5)) {
            add({ id: 'grid-size', severity: share(cost) > 0.3 && small ? 'high' : share(cost) > 0.15 ? 'medium' : 'low', area: 'physics',
                title: `Collision cells are ${cell} px but the colliders are ${Math.round(cs.p50)} px: ${want} px cells fit them better`,
                detail: small
                    ? `With cells this much bigger than the bodies, each body is tested against everything sharing its cell (${(s.colliders > 0 ? s.tests / s.colliders / Math.max(1, s.steps) : 0).toFixed(1)} tests per body per step, ${g.avgPerCell.toFixed(1)} bodies per occupied cell, up to ${g.maxPerCell}). Collision takes ${ms(cost)} per frame. In measurements, 6-8 px bullets ran 4-5x faster in 32 px cells than in 128 px ones.`
                    : `Each body spans several cells, so the grid costs more to fill and query (grid ${ms(simP.grid)}, collide ${ms(simP.collide)} per frame). The gain is usually modest (5-15%).`,
                fix: { id: 'gridCellSize', value: 'auto', label: `Try auto (${want} px)` },
                keep: '"tuning": { "gridCellSize": "auto" } in project.piston.json (the cell size then follows the colliders as the game changes)' });
        }
        if (g.alwaysNearby > 0 && scene.colliders.total > 50) {
            add({ id: 'inverse', severity: 'low', area: 'physics', title: `${g.alwaysNearby} containment collider${g.alwaysNearby > 1 ? 's' : ''} (isInverse) tested against every body`,
                detail: `An inverse collider is "near" everything, so it adds ${n0(scene.colliders.total)} narrowphase tests per step. If it only has to keep a few bodies in, put it on a collision layer that ignores the rest.` });
        }
    }
    // Narrowphase: every overlapping pair is found from both sides.
    if (s.tests > 0 && share((simP.collide ?? 0)) > 0.1) {
        add({ id: 'engine-pairs', severity: 'info', area: 'engine', title: `Narrowphase: ${n0(s.tests)} tests and ${n0(s.contacts)} contacts per frame for ${n0(s.pairs)} resolved pairs`,
            detail: `Collision takes ${ms(simP.collide)} per frame (${pct(share(simP.collide))} of game work). Each pair of nearby bodies is tested twice, once from each side, and a string key is built for every contact.`,
            engine: 'PhysicsEngine.handleCollisions: test each candidate pair once (only when idA < idB, firing both sides\' callbacks from that one test) and key pairs by number instead of a sorted string. Roughly halves narrowphase time; keep enter/exit order deterministic for MiniGolf.' });
    }
    if ((simP.grid ?? 0) > 0.4 && share(simP.grid) > 0.08) {
        add({ id: 'engine-grid', severity: 'info', area: 'engine', title: `Broadphase rebuild takes ${ms(simP.grid)} per frame`,
            detail: `The grid is cleared and refilled every step (${n0(s.colliders)} colliders) with string keys ("x,y") in a Map, and getNearby() allocates a Set and an array per body.`,
            engine: 'SpatialGrid: integer cell keys (x * 65536 + y), reuse cell arrays between steps, and a query that writes into a reused buffer instead of allocating a Set + array per body.' });
    }
    if ((simP.ccd ?? 0) > 0.5) {
        add({ id: 'ccd', severity: 'low', area: 'physics', title: `Continuous collision costs ${ms(simP.ccd)} per frame (${scene.colliders.continuous} bodies)`,
            detail: 'Only bodies that can cross something in one step need `rigidbody.continuous`. Slow ones can switch it off.',
            engine: share(simP.ccd) > 0.15 ? 'sweepContinuous: an exact circle-vs-shape sweep instead of sampling would be cheaper and never miss a grazing contact.' : undefined });
    }

    // ---- scripts ----
    const scripts = simP.scripts ?? 0;
    if (deep?.timings?.length) {
        // Game classes only: the engine's own (base classes, post-processing, built-in renderers) have their own findings.
        const engineClass = /^(Entity|Component|PostProcess|Light2D|ParticleEmitter|TrailRenderer|BeamRenderer|SpriteRenderer|SpriteAnimator|ShapeRenderer|PolygonRenderer|Animator|Text|Button|UIContainer|UIElement|AudioSource|Camera|MainCamera|PolygonCollider|CircleCollider|Collider)\./;
        const top = deep.timings.filter((t) => !t.base && !engineClass.test(t.key)).slice(0, 3);
        for (const t of top) {
            if (t.selfMs < 0.5 || share(t.selfMs) < 0.05) continue;
            add({ id: `hot-${t.key}`, severity: share(t.selfMs) > 0.25 ? 'high' : share(t.selfMs) > 0.1 ? 'medium' : 'low', area: 'scripts', title: `${t.key} takes ${ms(t.selfMs)} per frame (${pct(share(t.selfMs))} of game work)`,
                detail: `${t.calls.toFixed(t.calls < 10 ? 1 : 0)} calls per frame, ${(t.selfMs / Math.max(1e-9, t.calls) * 1000).toFixed(1)} µs each (its own time, not counting what it calls). Look for searches over loop.entities, new objects or arrays per call, and work that could run less often than every frame.` });
        }
    } else if (share(scripts) > 0.3 && scripts > 1) {
        add({ id: 'scripts-deep', severity: 'low', area: 'scripts', title: `Entity and component updates take ${ms(scripts)} per frame (${pct(share(scripts))})`,
            detail: 'Turn on Deep mode to see which classes.' });
    }

    // Spike frames (deep mode keeps each one's breakdown): which method is behind them.
    if (deep?.spikes?.length >= 2) {
        const blame = new Map();
        for (const sp of deep.spikes) { const k = sp.top[0]?.key; if (k) blame.set(k, [...(blame.get(k) ?? []), sp.top[0].ms]); }
        const [key, list] = [...blame.entries()].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
        if (key && list.length >= 2) {
            const worst = Math.max(...list);
            add({ id: `spike-${key}`, severity: worst > refresh ? 'high' : 'medium', area: 'scripts',
                title: `${key} is behind ${list.length} of the last ${deep.spikes.length} slow frames (up to ${ms(worst)} in one frame)`,
                detail: /\.(render|draw)$/.test(key)
                    ? `It is cheap on average but some frames stall inside it. In a draw method that is often the browser flushing queued canvas work (large images, full-screen fills, filters, text) at that moment, so the slow part may be what was drawn just before. Compare the stalls with Draw UI / Draw world in the chart, and try Hide outlines and fewer full-screen layers.`
                    : 'It is cheap on average but now and then does a lot in a single frame. Look for work that happens on a timer or an event (a wave spawn, a path search, text or a cache being rebuilt) and spread it out or prepare it ahead.' });
        }
    }

    // ---- rendering ----
    if ((renP.post ?? 0) > 1.5 || share(renP.post ?? 0) > 0.25) {
        const fx = scene.post?.effects ?? [];
        add({ id: 'post', severity: share(renP.post) > 0.3 ? 'high' : 'medium', area: 'render', title: `Post-processing costs ${ms(renP.post)} per frame (${fx.join(', ') || 'effects on'})`,
            detail: 'Bloom blurs four downscaled copies of the screen and lighting draws a half-size light map; both scale with canvas size. A lower bloom or a smaller game resolution are the cheap wins.',
            fix: tun.bloom && tun.bloom.value > 0 ? { id: 'bloom', value: 0, label: 'Try without bloom' } : tun.postProcess ? { id: 'postProcess', value: false, label: 'Try without post-processing' } : undefined,
            keep: 'Lower Bloom intensity (or untick the PostProcess component) in the scene.',
            engine: 'PostProcess runs on Canvas2D filters. A WebGL path (or caching the blur chain at quarter resolution only) would cut this the most.' });
    }
    if (scene.debug?.showColliders && (scene.colliders?.total ?? 0) > 0) {
        const cost = deep?.timings?.filter((t) => /\.drawCollider$/.test(t.key)).reduce((a, t) => a + t.selfMs, 0);
        add({ id: 'colliders-overlay', severity: cost > 1 ? 'medium' : 'low', area: 'render',
            title: `Collider outlines are being drawn${cost ? ` (${ms(cost)} per frame)` : ''}`,
            detail: 'The editor\'s Game view draws every collider for debugging. Exported games never do, so measure with it off.',
            fix: tun.showColliders ? { id: 'showColliders', value: false, label: 'Hide outlines' } : undefined });
    }
    if (deep?.draws?.length) {
        const total = deep.draws.reduce((a, d) => a + d.calls, 0);
        const shadow = deep.draws.filter((d) => d.shadow > 0).sort((a, b) => b.shadow - a.shadow);
        if (shadow.length) {
            const n = shadow.reduce((a, d) => a + d.shadow, 0);
            add({ id: 'shadow', severity: n > 20 ? 'high' : 'medium', area: 'render', title: `${n0(n)} draws per frame use shadowBlur (${shadow.slice(0, 3).map((d) => d.key).join(', ')})`,
                detail: 'Canvas shadow blur is one of the slowest things you can draw: the browser blurs every shape on its own. Bake the glow into a sprite once (or draw a radial-gradient sprite) and drawImage it.' });
        }
        const filt = deep.draws.filter((d) => d.filter > 0 && d.key !== '(engine)' && !/^PostProcess\./.test(d.key));
        if (filt.length) add({ id: 'filter', severity: 'medium', area: 'render', title: `Game code draws with a canvas filter ${n0(filt.reduce((a, d) => a + d.filter, 0))} times per frame (${filt.map((d) => d.key).join(', ')})`,
            detail: 'ctx.filter (blur, drop-shadow, ...) is applied per draw. Pre-render the filtered result to an offscreen canvas and reuse it.' });
        if (total > 1500) {
            const top = deep.draws.slice(0, 3).map((d) => `${d.key} ${n0(d.calls)}`).join(', ');
            add({ id: 'draw-calls', severity: total > 4000 ? 'medium' : 'low', area: 'render', title: `${n0(total)} canvas draw calls per frame`,
                detail: `Most from: ${top}. Each call has a fixed cost in Canvas2D. Fewer, larger draws (a pre-rendered background, one sprite instead of several shapes) help.`,
                engine: 'A batched renderer (WebGL sprite batching behind the same SpriteRenderer/ShapeRenderer API) would make draw count nearly free.' });
        }
        const text = deep.draws.reduce((a, d) => a + (d.byOp?.fillText ?? 0) + (d.byOp?.strokeText ?? 0), 0);
        if (text > 100) add({ id: 'text', severity: 'low', area: 'render', title: `${n0(text)} text draws per frame`,
            detail: 'fillText re-shapes the string every time. Cache labels that rarely change in an offscreen canvas.', engine: 'UI Text: cache the rendered string per (text, font, colour) and redraw only on change.' });
    }
    for (const o of deep?.oversize ?? []) {
        if (o.ratio < 4 || o.drawsPerFrame < 1 || !/\.(png|jpe?g|webp|gif|avif|svg)$/i.test(o.src)) continue; // image files only (engine canvases are sized on purpose)
        const img = mem?.images?.largest?.find((i) => o.src.endsWith(i.path.split('/').slice(-2).join('/')));
        add({ id: `oversize-${o.src}`, severity: o.drawsPerFrame > 50 ? 'medium' : 'low', area: 'memory', title: `${o.src} is drawn at about 1/${Math.round(Math.sqrt(o.ratio))} of its size`,
            detail: `${o.drawsPerFrame.toFixed(0)} draws per frame shrink it ${o.ratio.toFixed(0)}x in area. A smaller file looks the same, decodes faster and uses less memory${img ? ` (it takes ${img.mb.toFixed(1)} MB decoded)` : ''}.` });
        if (out.filter((f) => f.id.startsWith('oversize-')).length >= 3) break;
    }
    const off = (deep?.offscreen ?? []).filter((o) => o.offscreen >= 5 && o.offscreen / Math.max(1, o.drawn) > 0.2);
    if (off.length) {
        const n = off.reduce((a, o) => a + o.offscreen, 0), drawn = (deep.offscreen ?? []).reduce((a, o) => a + o.drawn, 0);
        add({ id: 'offscreen', severity: n > 100 ? 'medium' : 'low', area: 'render', title: `${n0(n)} entities per frame are drawn off-screen (${pct(n / Math.max(1, drawn))} of world draws)`,
            detail: `Mostly ${off.slice(0, 3).map((o) => `${o.cls} (${n0(o.offscreen)})`).join(', ')}. The engine draws every active entity whether or not the camera sees it.`,
            engine: 'GameLoop render: skip world entities whose bounds are outside the camera view (view culling). Needs a bounds per renderer (sprite size, shape size, collider bounds as fallback).' });
    }
    if ((trend.renderRebuildsPerSec ?? 0) > 10 && (s.entities ?? 0) > 300) {
        add({ id: 'engine-relist', severity: 'info', area: 'engine', title: `Draw lists re-sorted ${trend.renderRebuildsPerSec.toFixed(0)} times per second (${n0(s.entities)} entities)`,
            detail: `Render list bookkeeping costs ${ms(renP.lists)} per frame. Every spawn, pool hand-out or sortingOrder change triggers a full rebuild and sort.`,
            engine: 'GameLoop#renderLists: insert/remove single entities into the sorted lists (binary search by order) instead of rebuilding them on any change.' });
    }

    // ---- entities and memory ----
    if (s.spawnedPerSec > 30) {
        add({ id: 'churn', severity: s.spawnedPerSec > 200 ? 'medium' : 'low', area: 'memory', title: `${n0(s.spawnedPerSec)} entities created per second`,
            detail: 'Each new entity builds its components and later becomes garbage. For bullets, sparks and damage numbers use an EntityPool: entities are built once and switched on and off.',
            engine: s.spawnedPerSec > 200 ? 'Entity constructor: the id is built from Date + Math.random strings for every entity; a counter would do.' : undefined });
    }
    if ((scene.entities?.inactive ?? 0) > 500) {
        add({ id: 'pooled', severity: 'info', area: 'engine', title: `${n0(scene.entities.inactive)} inactive (pooled) entities stay in the scene list`,
            detail: 'They are skipped, but every frame still walks over them (the destroyed-sweep, the render-list check, the update loop).',
            engine: 'Keep inactive pooled entities out of loop.entities (or in a separate list) so per-frame passes only see live ones.' });
    }
    if ((trend.entitiesPerSec ?? 0) > 2 && (scene.entities?.total ?? 0) > 200) {
        add({ id: 'leak', severity: 'high', area: 'memory', title: `Entity count keeps growing (+${trend.entitiesPerSec.toFixed(1)} per second, now ${n0(scene.entities.total)})`,
            detail: 'Something is created and never destroyed (or never returned to its pool). Check lifetimes and the Entities by class list: whatever keeps climbing is it.' });
    }
    if ((trend.heapMBPerSec ?? 0) > 1) {
        add({ id: 'heap-growth', severity: 'medium', area: 'memory', title: `JS heap grows ${trend.heapMBPerSec.toFixed(1)} MB per second`, detail: 'Steady growth between collections means something holds on to objects (arrays that only grow, listeners never removed, caches without limits).' });
    }
    if ((scene.particles ?? 0) > 3000) {
        add({ id: 'particles', severity: 'low', area: 'render', title: `${n0(scene.particles)} live particles`, detail: 'Each particle is a draw call. Lower Max particles or Rate on the busiest emitters.',
            fix: tun.particleScale && tun.particleScale.value > 0.5 ? { id: 'particleScale', value: 0.5, label: 'Try half the particles' } : undefined });
    }
    if ((mem?.images?.mb ?? 0) > 200) {
        add({ id: 'images', severity: 'medium', area: 'memory', title: `Decoded images take ${n0(mem.images.mb)} MB`, detail: `Largest: ${mem.images.largest.slice(0, 3).map((i) => `${i.path} ${i.w}x${i.h}`).join(', ')}. Every pixel costs 4 bytes once decoded, whatever the file size on disk.` });
    }
    if ((poll.processMB ?? 0) > 1500) {
        add({ id: 'process', severity: 'medium', area: 'memory', title: `The game's web process uses ${n0(poll.processMB)} MB`, detail: 'Big for a 2D game. Check decoded images and canvases above; iPhones and Chromebooks will kill tabs well below this.' });
    }
    if (deep?.overheadMs > 0.2) {
        add({ id: 'deep-overhead', severity: 'info', area: 'frame', title: `Deep mode adds about ${ms(deep.overheadMs)} per frame`, detail: 'Compare classes with each other; for absolute numbers switch Deep mode off.' });
    }

    return out.sort((a, b) => SEV[a.severity] - SEV[b.severity]);
}

/** Engine work from a set of findings, de-duplicated, for the Engine tab and the report. */
export function engineWork(findings) {
    const seen = new Set();
    return findings.filter((f) => f.engine && !seen.has(f.engine) && seen.add(f.engine)).map((f) => ({ id: f.id, title: f.title, engine: f.engine, detail: f.detail }));
}
