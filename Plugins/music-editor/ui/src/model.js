// Pure song data model. No DOM, no WebAudio: node can import and test this.
// Time is measured in ticks; one beat (the denominator note of the time signature) is TPB ticks.
export const TPB = 12;                       // divisible by 1,2,3,4,6,12
export const SNAPS = [1, 2, 3, 4, 6];        // grid divisions per beat
export const PITCH_MIN = 36, PITCH_MAX = 96; // C2..C7
export const MAX_BARS = 128;

export const DRUMS = [
    { id: 'kick', name: 'KD', color: '#ef5b5b' },
    { id: 'snare', name: 'SN', color: '#f5a742' },
    { id: 'clap', name: 'CP', color: '#f0d54a' },
    { id: 'hatc', name: 'HC', color: '#8bd450' },
    { id: 'hato', name: 'HO', color: '#4fd1a5' },
    { id: 'tomh', name: 'T1', color: '#4fb8e8' },
    { id: 'tomm', name: 'T2', color: '#6a8ff0' },
    { id: 'toml', name: 'T3', color: '#9a7cf0' },
    { id: 'crash', name: 'CR', color: '#d37be0' },
    { id: 'ride', name: 'RD', color: '#ee7fb0' },
];

export const INSTRUMENTS = {
    piano:  { name: 'Piano',  icon: '🎹', kind: 'melodic', color: '#5aa9ff' },
    guitar: { name: 'Guitar', icon: '🎸', kind: 'melodic', color: '#ffb44f' },
    bass:   { name: 'Bass',   icon: '🪕', kind: 'melodic', color: '#ff6b6b' },
    strings:{ name: 'Strings',icon: '🎻', kind: 'melodic', color: '#b58cff' },
    lead:   { name: 'Lead',   icon: '🎛️', kind: 'melodic', color: '#4fe0b0' },
    drums:  { name: 'Drums',  icon: '🥁', kind: 'drums',   color: '#f0d54a' },
};

let idCounter = 1;
export const newId = () => 't' + (idCounter++) + Math.random().toString(36).slice(2, 5);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function createSong() {
    const s = { version: 1, name: 'Song', bars: 4, num: 4, den: 4, bpm: 110, tracks: [] };
    addTrack(s, 'piano'); addTrack(s, 'drums');
    return s;
}
export const ticksPerBar = s => s.num * TPB;
export const songTicks = s => s.bars * ticksPerBar(s);
export const secondsPerTick = bpm => 60 / bpm / TPB;
export const isDrums = t => INSTRUMENTS[t.instrument]?.kind === 'drums';
export const snapTicks = div => TPB / div;

export function addTrack(song, instrument) {
    const meta = INSTRUMENTS[instrument]; if (!meta) throw new Error('unknown instrument ' + instrument);
    const same = song.tracks.filter(t => t.instrument === instrument).length;
    const t = { id: newId(), name: meta.name + (same ? ' ' + (same + 1) : ''), instrument, color: meta.color, vol: 0.8, mute: false, solo: false, notes: [] };
    song.tracks.push(t); return t;
}
export function removeTrack(song, id) {
    const i = song.tracks.findIndex(t => t.id === id); if (i < 0 || song.tracks.length <= 1) return false;
    song.tracks.splice(i, 1); return true;
}
/** Switch instrument within the same kind (melodic<->melodic, drums stays drums). */
export function setInstrument(track, instrument) {
    const a = INSTRUMENTS[track.instrument], b = INSTRUMENTS[instrument];
    if (!b || a.kind !== b.kind) return false;
    track.instrument = instrument; track.color = b.color; return true;
}

function trimToSong(song) {
    const end = songTicks(song);
    for (const tr of song.tracks) {
        tr.notes = tr.notes.filter(n => n.t < end);
        for (const n of tr.notes) n.len = Math.max(1, Math.min(n.len, end - n.t));
    }
}
export function setBars(song, bars) { song.bars = clamp(Math.round(bars) || 1, 1, MAX_BARS); trimToSong(song); }
export function setTimeSig(song, num, den) {
    if (![2, 4, 8, 16].includes(den)) den = 4;
    song.num = clamp(Math.round(num) || 4, 1, 16); song.den = den; trimToSong(song);
}
export function setBpm(song, bpm) { song.bpm = clamp(Math.round(bpm) || 120, 30, 300); }

export const noteEnd = n => n.t + n.len;
export function findNote(track, t, p) {
    return track.notes.find(n => n.p === p && t >= n.t && t < n.t + n.len) || null;
}
/** Adds a note, clamped to the song. Drum hits are one cell and unique per (t,p). Returns the note or null. */
export function addNote(song, track, { t, len, p, v = 0.8 }) {
    const end = songTicks(song);
    t = Math.round(t); if (t < 0 || t >= end) return null;
    const drums = isDrums(track);
    if (drums) { p = clamp(Math.round(p), 0, DRUMS.length - 1); len = 1; if (track.notes.some(n => n.t === t && n.p === p)) return null; }
    else { p = clamp(Math.round(p), PITCH_MIN, PITCH_MAX); len = clamp(Math.round(len), 1, end - t); }
    const n = { t, len, p, v }; track.notes.push(n); return n;
}
export function moveNote(song, track, n, t, p) {
    const end = songTicks(song), drums = isDrums(track);
    n.t = clamp(Math.round(t), 0, drums ? end - 1 : end - n.len);
    n.p = drums ? clamp(Math.round(p), 0, DRUMS.length - 1) : clamp(Math.round(p), PITCH_MIN, PITCH_MAX);
}
export function resizeNote(song, n, len) { n.len = clamp(Math.round(len), 1, songTicks(song) - n.t); }
export function removeNote(track, n) { const i = track.notes.indexOf(n); if (i >= 0) track.notes.splice(i, 1); return i >= 0; }

export const serialize = song => JSON.stringify(song, null, 1);
/** Validates/normalises untrusted JSON into a song. Throws on garbage. */
export function deserialize(text) {
    const o = typeof text === 'string' ? JSON.parse(text) : text;
    if (!o || typeof o !== 'object' || !Array.isArray(o.tracks)) throw new Error('not a song');
    const s = { version: 1, name: String(o.name || 'Song').slice(0, 40), bars: 4, num: 4, den: 4, bpm: 110, tracks: [] };
    s.bars = clamp(Math.round(+o.bars) || 4, 1, MAX_BARS);
    s.num = clamp(Math.round(+o.num) || 4, 1, 16); s.den = [2, 4, 8, 16].includes(+o.den) ? +o.den : 4;
    s.bpm = clamp(Math.round(+o.bpm) || 110, 30, 300);
    for (const rt of o.tracks) {
        if (!rt || typeof rt !== 'object') continue;
        const inst = INSTRUMENTS[rt.instrument] ? rt.instrument : 'piano';
        const t = addTrack(s, inst);
        t.name = String(rt.name || t.name).slice(0, 24); t.vol = Number.isFinite(+rt.vol) && rt.vol !== null ? clamp(+rt.vol, 0, 1) : 0.8;
        t.mute = !!rt.mute; t.solo = !!rt.solo;
        for (const rn of Array.isArray(rt.notes) ? rt.notes : []) if (rn && Number.isFinite(+rn.t) && Number.isFinite(+rn.p)) addNote(s, t, { t: +rn.t, len: +rn.len || 1, p: +rn.p, v: clamp(+rn.v || 0.8, 0.05, 1) });
    }
    if (!s.tracks.length) addTrack(s, 'piano');
    return s;
}
