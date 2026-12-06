// Profiler for Piston: frame rate, frame time by engine phase, physics work, draw calls, memory, the hottest scripts, and what to change.
//
// Open it from Plugins ▸ Profiler…, then press Play. The panel reads the engine's built-in profiler (Engine/web/Profiler.js) in the
// Game view through `piston.game.profile`, suggests fixes (some you can try live), auto-tunes engine settings on the running game, saves
// the winners to project.piston.json ("tuning" / "fixedHz"), and writes Markdown reports to profiles/.
//
// The whole UI is a plugin panel (ui/index.html). This file only adds the menu command that opens it.
export default {
  activate(piston) {
    piston.commands.register('open', () => piston.ui.openPanel('profiler'));
  },
};
