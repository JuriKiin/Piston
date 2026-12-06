# Engine round 2

Follows `ENGINE-ROUND-1.md` ("What is left"). Guide: `EditorDocs/17-simulation-and-pipeline.md` (new sections Kinematic bodies, Continuous collision; `fixedHz` in `project.piston.json`). Tests: `Engine/web/tests/physics-round2.test.mjs` (16 tests); all 20 suites pass.

## What shipped
| # | Item | Gap row | Notes |
|---|---|---|---|
| 1 | **`rigidbody.kinematic`** | 29 | Moves by its own velocity or by script; no gravity, no friction damping, never pushed or slowed by collisions, never snapped to rest. Pushes dynamic bodies (infinite mass in the solver, but its velocity counts). Kinematic vs static/kinematic: callbacks only. Joints and chains treat it as immovable. Saved in scene files, restored on Stop, Inspector checkbox. NeonWarden: `addBody` makes every actor kinematic except the Warden's chain links, which the RopeChain moves as dynamic bodies. |
| 2 | **Cached render sorting** | 18 | `GameLoop` keeps the sorted World/Screen draw lists and rebuilds them only when an entity is added/removed/reordered or its `active`, `space` or sortingOrder changes (one allocation-free scan per frame decides). `Entity.render` caches its component draw order the same way. Same draw order as before (stable sort, ties in list order). The camera is looked up once per frame instead of up to three times. |
| 3 | **Continuous collision** (`rigidbody.continuous`) | 8 | Sampled sweep of the step's movement for opted-in bodies that moved more than half their size: the first solid stops the body touching it (the normal pass then bounces it); triggers crossed are reported (enter this step, exit next), each once, without stopping it. Other continuous bodies are swept along their own paths. `rigidbody.resetSweep()` after a teleport; `EntityPool.acquire()` calls it. NeonWarden `Bolt` uses it. |
| 4 | **`fixedHz` project setting** | 8 | `"fixedHz": 120` in `project.piston.json` reaches the editor's Game view (query param read by `Bridge/web/common.js`) and Development and Release builds (`BuildSystem` writes it into `__PISTON_PROJECT__`). `GameLoop` uses it as the default; the `fixedHz` option and `loop.fixedHz` still win. No editor UI for it yet. |
| fix | **Broadphase grid built after movement** | | The spatial grid was built from start-of-step positions and queried with end-of-step ones. Two bodies moving together across a 128 px cell edge lost contact for one step (spurious exit + enter). Found while benchmarking item 3. The grid is now built after updates and joints, before collisions; same cost. |

## Numbers
Node, this container (no GPU, a no-op canvas, so drawing itself costs nothing: these numbers are only the engine's own bookkeeping). Best of 7 x 100 frames. N orbs with 3 components each, trigger colliders on a layer that ignores itself.

| Case | main | this branch |
|---|---|---|
| Render-only frame (paused), 500 / 1,000 / 2,000 entities | 0.22 / 0.47 / 1.1 ms | 0.12 / 0.29 / 0.6-0.8 ms |
| Full step + render, 500 / 1,000 / 2,000 | 0.7 / 2.1 / 7.1-8.0 ms | 0.6 / 1.9 / 7.0-7.8 ms |
| same with the orbs kinematic | n/a | 0.55 / 1.9 / 7.0-8.0 ms |
| 200 bolts at 27.5 px/step + 40 enemies, per step | 0.60-0.66 ms (discrete) | 1.1-1.2 ms (continuous); 2 % more hits |

Reading it honestly: the render cache roughly halves the per-frame sort bookkeeping, but in Neon Warden entities spawn and pool constantly, so the lists are rebuilt on many frames (72 rebuilds in about 9 s of boss fight in one run); the saving is largest in calmer scenes. Kinematic saves a per-step allocation per body, which does not show above the noise here; the step is dominated by the broadphase and the trigger pair checks. Continuous collision costs about 3 microseconds per swept body per step.

## Neon Warden check
Served the sample with the branch engine and with `main` in headless Chromium, ran `bench/bot.js` (fires 60 %, aim noise 0.2) for 90 boss fights each:

| | main | this branch |
|---|---|---|
| Win rate | 52 % | 60 % |
| Avg Warden HP left | 15.6 | 10.4 |
| Avg hits taken | 3.71 | 3.6 |
| Console errors | none | none |

Bolts landing a little more often is what continuous collision should do; the win-rate gap is within the noise of 90 fights (about +-10 points). A first run with the chain links kinematic too went 0 of 10 (the links lost their friction damping and swung wildly): that is why `Boss.js` sets them back to dynamic and why joints now treat kinematic bodies as immovable. Screenshots of the boss fight after 9 s look the same on `main` and the branch (checked by eye).

## What I could NOT verify
* **The Swift changes were not compiled** (no Swift toolchain here): `EditorModel.fixedHz` + the Game view query item, and `BuildSystem` writing `fixedHz`. They are a few lines each; run `swift build` and `Piston --selftest`.
* No person played it; the docs/play web build was not rebuilt (it still runs the old engine).
* The Inspector's two new checkboxes were not clicked.

## Left
* Per-second physics units (velocities are still per step).
* An editor field for `fixedHz` (Project settings).
* Collision callbacks fire twice per new pair (each side's pass reports it; round 1 noted this in a test). Games guard against it (NeonWarden's `dead` flags), and MiniGolf may rely on it, so it is left alone; swept trigger hits fire once.
* Swept collision samples the path (a contact that only grazes the edge of the path between two samples can be missed) and takes non-continuous bodies at their end position; an analytic circle sweep would be exact for circles.
* Joints: hinge/angle limits, SpringJoint; BeamRenderer hit-test helper (round 1 list).
