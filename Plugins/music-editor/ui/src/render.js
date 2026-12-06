// Offline rendering: turns a song into PCM and a .wav file a game can play. The DOM-free helpers (foldTail, encodeWav,
// toBase64) are pure and tested in node; renderSong needs an OfflineAudioContext (the editor's web view).
import { songTicks, secondsPerTick } from './model.js';
import { buildSchedule } from './scheduler.js';
import { scheduleNote } from './engine.js';

export const TAIL_SECONDS = 2.5;   // long enough for the slowest release (strings, crash)

/**
 * Renders the song (mono). With `loop`, the sound that rings past the last bar is mixed back onto the start, so the clip
 * loops seamlessly at exactly the song's length. Without it, the tail is kept and trailing silence is trimmed.
 */
export async function renderSong(song, { sampleRate = 44100, loop = true } = {}) {
    const spt = secondsPerTick(song.bpm), seconds = songTicks(song) * spt;
    const songFrames = Math.round(seconds * sampleRate), frames = songFrames + Math.ceil(TAIL_SECONDS * sampleRate);
    const OAC = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
    if (!OAC) throw new Error('Offline audio rendering is not available here');
    const ctx = new OAC(1, frames, sampleRate), cache = {};
    const master = ctx.createGain(); master.gain.value = 0.8;
    const comp = ctx.createDynamicsCompressor(); master.connect(comp).connect(ctx.destination);
    const buses = new Map();
    for (const [tick, events] of buildSchedule(song).byTick) for (const { track, note } of events) {
        let bus = buses.get(track.id);
        if (!bus) { bus = ctx.createGain(); bus.gain.value = track.vol; bus.connect(master); buses.set(track.id, bus); }
        scheduleNote(ctx, bus, track, note, tick * spt, note.len * spt, cache);
    }
    const data = (await ctx.startRendering()).getChannelData(0);
    return { samples: loop ? foldTail(data, songFrames) : trimSilence(data, songFrames), sampleRate };
}

/** First `length` samples, with everything after them added back from the start (wrapping as often as needed). */
export function foldTail(data, length) {
    const out = new Float32Array(length); out.set(data.subarray(0, length));
    for (let i = length; i < data.length; i++) out[(i - length) % length] += data[i];
    return out;
}

/** Drops near-silence after the song's end (never cuts inside the song itself). */
export function trimSilence(data, minLength, threshold = 1e-4) {
    let end = data.length; while (end > minLength && Math.abs(data[end - 1]) < threshold) end--;
    return data.slice(0, end);
}

/** 16-bit PCM mono WAV. Samples are clipped to [-1, 1]. */
export function encodeWav(samples, sampleRate) {
    const bytes = new Uint8Array(44 + samples.length * 2), v = new DataView(bytes.buffer);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i); };
    str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) { const s = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
    return bytes;
}

export function toBase64(bytes) {
    let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
}

/** "My Song!" → "My_Song" (safe as a project file name). */
export const fileSlug = name => (String(name || '').trim().replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'song').slice(0, 40);
