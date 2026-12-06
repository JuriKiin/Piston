// Music Editor for Piston: a piano roll and drum grid with procedural instruments (no samples).
//
// Songs are saved to  assets/music/<name>.song.json  (the editable source) and exported to  assets/music/<name>.wav,
// rendered as a seamless loop. Play the .wav in a game like any other clip, e.g. an Audio Source with bus "music" and Loop on.
//
// The whole editor is a plugin panel: an HTML page (ui/index.html) that Piston shows in its own window. This file only
// adds the menu command that opens it.
export default {
  activate(piston) {
    piston.commands.register('open', () => piston.ui.openPanel('editor'));
  },
};
