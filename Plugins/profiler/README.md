# Profiler (built-in plugin)

**Plugins ▸ Profiler…**, then Play. Shows where a running game spends its time and memory, says what to change, tries engine settings on the running game and keeps the ones that win. User guide: `EditorDocs/18-profiling.md`.

![Findings](../../docs/profiler/7-findings-deep.png)

## Pieces
| | |
|---|---|
| `Engine/web/Profiler.js` | The engine profiler (`loop.profiler`). Off by default. Basic mode: per-frame ring buffer (frame interval, game work, simulation phases sweep/scripts/joints/grid/ccd/collide/rest, render phases lists/world/post/screen, steps, entities, colliders, narrowphase tests/contacts/pairs, entities created, dropped steps, JS heap). Deep mode: wraps `update`/`draw`/`render`/collision methods of every Entity and Component class in the scene (own time and inclusive time, inherited base methods reported under the instance's class), counts canvas draw calls by class with shadow/filter/composite state, oversized `drawImage`s and off-screen world draws, and keeps the per-method breakdown of spike frames. Plus scene stats, memory estimates and tunables. |
| `GameLoop.js`, `PhysicsEngine.js`, `FixedStep.js`, `Entity.js` | The hooks: one `if (P.on)` per phase, integer physics counters, `stepper.dropped`, `Entity.created`. |
| `SpacialGrid.autoCellSize` + project `"tuning"` | Engine self-tuning: `"tuning": { "gridCellSize": "auto" }` sizes collision cells from the colliders (re-checked every 30 steps). `physicsIterations` too. Read by `EngineSettings.swift`, passed to the Game view (`tuning` query item, `Bridge/web/common.js`) and to builds (`__PISTON_PROJECT__.tuning`). |
| `Bridge/web/play.js` `profiler` | The Game view's request handler. |
| `PluginHost.panelGameRequest` / `PluginPanel` `game` op | `piston.game.profile(action, args)` for panels that declare `"game": ["profile"]`; only the `profiler` request is forwarded. Polls carry `processMB` (phys footprint of the game's WebContent process via `_webProcessIdentifier` + `proc_pid_rusage`). |
| `ui/src/advisor.js` | Findings with numbers, a live fix where one exists, how to keep it, and engine work. |
| `ui/src/autotune.js` | Measures, tries values one setting at a time, confirms the winner with a second measurement, keeps it only if ≥ 7 % and ≥ 0.1 ms faster, reverts the rest. Never touches `fixedHz`. |
| `ui/src/report.js` | Markdown report (`profiles/`) and the `project.piston.json` merge for Save to project. |

## Tests
* `node Engine/web/tests/profiler.test.mjs` (15): recording, phases, polling, hitches, ring buffer, churn, scene stats, deep timings and draw calls, off-screen, spikes, tunables, project tuning, auto cell size, dropped steps.
* `node Plugins/profiler/test/profiler-plugin.test.mjs` (9): advisor against real engine data, auto-tune on a real loop (crowded 6 px colliders: 128 px -> auto, about 4x less game work), settings merge, report.
* `node Plugins/profiler/test/browser-check.mjs [outDir]`: Neon Warden's boss fight in headless Chromium with the panel in a second tab (bridge stand-in), screenshots every tab, runs auto-tune, Save to project and Save report. Needs Playwright.
* `Piston --selftest`: opens the panel on Neon Warden in the real editor, records, deep mode, changes a setting, saves `tuning`, checks the permission gate and that the saved setting applies at the next Play.

## Cost
1,000 kinematic circles, node, best of 7 × 200 frames: off 1.28 ms/frame, basic 1.24 ms (no measurable cost), deep 2.08 ms (about 0.8 µs per wrapped call).
