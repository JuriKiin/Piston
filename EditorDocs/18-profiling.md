# Profiling and tuning

Piston has a profiler built into the engine and a **Profiler** window that shows it. Open **Plugins ▸ Profiler…** (approve it once), then press **Play**: recording starts by itself and follows the game until you Stop.

## What it shows
* **Tiles**: frames per second, frame interval (avg, p95, max), game work per frame (the engine's own JavaScript time: simulation + rendering), simulation (steps per frame × cost per step), rendering (with post-processing), entities (active, pooled, created per second), colliders and narrowphase tests, draw calls (Deep mode), memory (the game's web process, as Activity Monitor shows it), hitches and dropped steps.
* **Frame chart**: game work per frame stacked by phase (scripts, physics, drawing the world, post-processing, drawing the UI, other) against the frame interval and the display's budget. Hover for one frame's numbers; **Freeze** to inspect.
* **Findings**: what stands out in the last 5 seconds, most severe first, each with the numbers behind it, what to do, and often a **Try it** button that changes the running game so you see the effect at once.
* **Breakdown**: every phase in ms and share; physics work (tests, contacts, resolved pairs, cost per step). With **Deep mode**: the hottest methods by their own time (`Orb.update`, `ParticleEmitter.draw`...), draw calls by class, and the **slowest frames** with the methods that made them slow.
* **Scene**: entities and components by class, colliders by kind, the collision grid (cell size, bodies per cell, collider sizes), canvas size, simulation rate, entities drawn off-screen (Deep mode).
* **Memory**: the game's web process, JS heap (where the browser reports it), decoded images (largest first), canvases and effect buffers, decoded audio.
* **Engine settings**: settings you can change on the running game (collision cell size, solver iterations, simulation rate, bloom, post-processing, particle budget, collider outlines), **Auto-tune**, and **Save to project**.
* **Engine work**: what the engine itself should improve, backed by this game's numbers. **Save report** writes everything to `profiles/<scene>-<time>.md`.

**Deep mode** wraps every script and component class's `update` and `draw` and the canvas drawing calls. It costs a little (the panel shows how much), so compare classes with each other and switch it off for absolute numbers.

The editor's Game view draws collider outlines; exported games don't. Hide them (Engine settings, or the finding's button) before judging draw time.

## Auto-tune
Auto-tune measures game work per frame for about 3 seconds per value while it tries other values for each engine setting, one setting at a time. It keeps a value only if it is at least 7% faster twice in a row, and puts everything else back. By default it only tries settings that cannot change what the game looks like or how it plays (collision cell size, collider outlines); tick the box to also try bloom, post-processing, the particle budget and solver iterations. It never changes the simulation rate, because velocities are per step and that would change the game's speed. Play normally while it runs so it measures a real moment of the game.

Changes made in the Profiler apply to the running game only (Stop throws them away). **Save to project** writes the ones that belong in `project.piston.json`:

```json
"fixedHz": 60,
"tuning": { "gridCellSize": "auto", "physicsIterations": 4 }
```

They apply at the next Play and in every build.

## Collision cell size, and "auto"
The broadphase sorts colliders into a grid; a body is only tested against bodies in the cells it touches. Cells much bigger than the bodies mean testing many far-away bodies; cells much smaller mean every body sits in many cells. `"gridCellSize": "auto"` sizes the cells from the colliders (median size + 16 px, between 32 and 512) and follows them as the game changes. Measured with the profiler (node, kinematic circles, game work per frame):

| Colliders | fixed 128 px (the default) | best fixed size | auto |
|---|---|---|---|
| 800 × 6 px, crowded | 8.5 ms | 1.9 ms (32 px) | 1.9 ms (32 px) |
| 1,500 × 8 px over 1920×1080 | 3.5 ms | 1.7 ms (32 px) | 1.7 ms (32 px) |
| 400 × 120 px | 3.1 ms | 3.1 ms (96-128 px) | 3.2 ms (144 px) |
| 160 × 220 px | 2.0 ms | 1.8 ms (192-256 px) | 1.9 ms (240 px) |

The same set of pairs is found whatever the size; only the order bodies are tested in changes.

## From code
The profiler is part of the engine (`Engine/web/Profiler.js`), so it also works in a build or a browser tab:

```js
const p = window.Piston.gameLoop.profiler;
p.start({ deep: true });          // off by default; while off it costs one check per hook
// ...play a while...
p.summary();                      // fps, frame/cpu percentiles, phases, physics counters, hitches
p.poll(0);                        // everything the window shows (frames, scene, memory, deep, tunables)
p.setTunable('gridCellSize', 'auto');
p.stop();
```
