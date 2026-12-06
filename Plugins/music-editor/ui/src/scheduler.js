// Pure scheduling: turns a song into a tick -> events table and maps ticks to seconds.
import { songTicks, secondsPerTick } from './model.js';

/** Tracks that should be heard right now (mute / solo rules). */
export function audibleTracks(song) {
    const anySolo = song.tracks.some(t => t.solo);
    return song.tracks.filter(t => (anySolo ? t.solo : !t.mute));
}
/** Map<tick, [{track, note}]> for audible tracks, plus total length in ticks. */
export function buildSchedule(song) {
    const byTick = new Map();
    for (const track of audibleTracks(song)) for (const note of track.notes) {
        let a = byTick.get(note.t); if (!a) byTick.set(note.t, a = []); a.push({ track, note });
    }
    return { byTick, total: songTicks(song) };
}
/** Events starting in [from, to). Handy for tests and offline rendering. */
export function eventsInRange(sched, from, to) {
    const out = [];
    for (let t = from; t < to; t++) { const a = sched.byTick.get(t); if (a) for (const e of a) out.push({ tick: t, ...e }); }
    return out;
}
export const ticksToSeconds = (bpm, ticks) => ticks * secondsPerTick(bpm);
/** Position (ticks, fractional) at wall time `now`, given an ordered list of {time,tick,spt} marks. */
export function tickAt(marks, now) {
    let m = null; for (const k of marks) { if (k.time <= now) m = k; else break; }
    return m ? m.tick + (now - m.time) / m.spt : null;
}
