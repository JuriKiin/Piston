# The Akari sample

An endless, almost-bullet-hell in black and white. You move; Akari learns how you move and builds things in your way. Survive, grab pickups, chase a high score. It is the opposite of Neon Warden: no sprites, no physics, no sound files, just one entity that draws everything on Canvas2D and a WebAudio synth for the sound.

**Play:** on the Hub choose **Open Sample: Akari**, then press Play. Arrows or WASD move (on touch, drag anywhere). P pauses, R restarts, M mutes, F toggles fullscreen. Hollow shapes are warnings, filled shapes kill, and the fading eye is where Akari thinks you are going next.

Coins appear during a run (and every close call gives one). They are banked when you die and spent in the SHOP on pickups: shield, pulse, slow, magnet, lure and phase. Before each run, the LOADOUT picks which pickups can appear (2 slots, 2 more for sale). Progress is saved in the browser's localStorage.

## How it is put together

| Piece | Where | What it shows |
|---|---|---|
| The game entity | `scripts/Game.js` (`AkariGame`) | A whole game in one Screen-space entity: it ignores the camera and maps its 960 x 640 design onto any canvas, letterboxed. The project's resolution is 1920 x 1280 so exports stay sharp. |
| Rules | `scripts/sim.js` | A pure, seeded simulation with no engine or DOM imports, so it runs headless in Node. It steps at the engine's fixed 60 Hz. |
| The predictor | `scripts/ai.js` | A Markov table of your movement habits plus a heat map of where you spend time. |
| Input | `scripts/input.js` | Keyboard and a floating touch stick, with presses held until the next simulation step so a quick tap is never lost. |
| Sound | `scripts/audio.js` | Short synthesized tones and noise bursts; no audio files. |
| Shop and save data | `scripts/data.js` | Pickup definitions and the profile kept in localStorage. |

Pressing Stop in the editor drops the run in progress and puts the game back on the title screen (`AkariGame.restoreEditState`).

## Checks
```bash
node Tools/akari/sim.test.mjs     # the sim never produces NaN, Akari learns a repetitive player, every pickup works
node Tools/akari/bot.mjs 12       # balance check: a dodging bot plays 12 seeded runs and reports how long it lasted
```
