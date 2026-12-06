# What the profiler found (Dec 2026)

Measured in this container: node with a no-op canvas for engine bookkeeping, and headless Chromium (software rendering, no GPU) for Neon Warden. Drawing costs in headless Chromium are far higher than on a Mac with a GPU, so read the Neon Warden numbers as "where the time goes", not as what players see. Re-run on the Mac (Plugins ▸ Profiler…) for real numbers.

## Done in this change (engine self-tuning)
* **Collision cell size.** The broadphase grid was a fixed 128 px. For small fast things (bullets, sparks) that is the biggest single cost: 800 crowded 6 px colliders take 8.5 ms per frame at 128 px and 1.9 ms at 32 px; 1,500 8 px bullets over a 1080p arena 3.5 ms vs 1.7 ms. `"tuning": { "gridCellSize": "auto" }` picks the size from the colliders (median + 16 px) and was within about 5 % of the best fixed size in all four cases measured (see EditorDocs/18-profiling.md). Opt-in for now; making it the default needs a MiniGolf check, because the order bodies are tested in changes.
* Auto-tune and Save to project, so a game keeps what measured faster.

## Neon Warden (boss fight, headless Chromium)
* Post-processing is about 95 % of frame time in software rendering (147 ms of 152 ms). Bloom alone is about a quarter of it. Auto-tune (visual settings allowed) found bloom 0.7 -> 0 (-24 to -33 %) and post-processing off (-99 %).
* With post-processing off the game runs at 60 fps with ~1.5 ms of game work, but some frames stall 14-15 ms inside `UIElement.render` (HUD, screen space) in bursts of several frames. Deep mode's slowest-frames table pins it there. Worth checking on the Mac: if it shows there too, it is the HUD (likely the health bar images, which are also drawn at 1/3-1/4 of their size).
* HUD bar images (`art/bar_frame.png`, `bar_chip.png`, `bar_fill.png`) are drawn at 1/3-1/4 of their size every frame.
* Simulation is cheap (~0.2 ms per step for ~60 entities and ~30 colliders).

## Engine work, in order of measured payoff
1. **Make `gridCellSize: "auto"` the default** after a MiniGolf regression run (4x on bullet-heavy scenes).
2. **Narrowphase tests every candidate pair twice** (A against B, then B against A) and builds a sorted string key per contact. Test each pair once (`idA < idB`, fire both sides' callbacks) and key by number. Should roughly halve the collide phase, which dominates simulation in every synthetic case measured.
3. **SpatialGrid allocations**: string cell keys in a Map, a new Set and array per `getNearby` per body per step. Integer keys and a reused query buffer.
4. **PostProcess on Canvas2D** is the dominant render cost wherever it is on. A WebGL path for bloom/lighting, or a cheaper bloom chain (fewer levels, quarter resolution only).
5. **View culling**: every active world entity is drawn whether or not the camera sees it. Deep mode counts off-screen draws per class; skip entities whose bounds are outside the view.
6. **Draw-list rebuilds** on every spawn/pool change (seen in round 2: 72 rebuilds in 9 s); insert/remove into the sorted lists instead of re-sorting.
7. **Inactive pooled entities stay in `loop.entities`**, so every per-frame pass walks them; keep them in a side list.
