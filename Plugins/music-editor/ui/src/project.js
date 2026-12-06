// Where songs live. Inside Piston the page runs as a plugin panel and `window.piston` reaches the open project
// (reads anywhere in it, writes only into the folder the manifest declares). Opened in a plain browser (for working on
// the editor itself: `python3 -m http.server` in ui/), it falls back to file downloads and uploads.
export const MUSIC_DIR = 'assets/music';
const SUFFIX = '.song.json';
const host = globalThis.piston?.project ? globalThis.piston : null;

export const inPiston = !!host;
export const info = async () => (host ? host.project.info() : { open: false, name: '' });
export const songPath = slug => `${MUSIC_DIR}/${slug}${SUFFIX}`;
export const wavPath = slug => `${MUSIC_DIR}/${slug}.wav`;

/** Song file names (without ".song.json") in the project's music folder, sorted. */
export async function listSongs() {
    if (!host) return [];
    const names = await host.project.list(MUSIC_DIR);
    return names.filter(n => n.endsWith(SUFFIX)).map(n => n.slice(0, -SUFFIX.length)).sort((a, b) => a.localeCompare(b));
}
export const readSong = slug => host.project.readText(songPath(slug));
export const writeSong = (slug, text) => host.project.writeText(songPath(slug), text);
export const writeWav = (slug, base64) => host.project.writeBase64(wavPath(slug), base64);
export const notify = text => host?.notify(text);
/** Called when Piston opens another project (or reloads plugins). */
export const onProjectChange = fn => addEventListener('piston:project', e => fn(e.detail || {}));

/** Browser fallback: save bytes or text as a download. */
export function download(name, data, type) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type }));
    a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
/** Yes/no question (a native sheet inside Piston). */
export const ask = (text, ok = 'OK') => (host ? host.ui.confirm(text, ok) : Promise.resolve(window.confirm(text)));
