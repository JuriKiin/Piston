import assert from 'node:assert/strict';
// Run: node Plugins/music-editor/test/music.test.mjs   (pure model, scheduling and WAV code; no browser needed)
import * as M from '../ui/src/model.js';
import * as S from '../ui/src/scheduler.js';
import { foldTail, trimSilence, encodeWav, toBase64, fileSlug } from '../ui/src/render.js';
import fs from 'node:fs';

let n = 0; const t = (name, f) => { f(); n++; console.log('ok', name); };

t('default song', () => {
    const s = M.createSong();
    assert.equal(s.tracks.length, 2); assert.equal(M.songTicks(s), 4 * 4 * M.TPB);
});
t('add / move / resize / delete', () => {
    const s = M.createSong(), tr = s.tracks[0];
    const a = M.addNote(s, tr, { t: 12, len: 12, p: 60 });
    assert.ok(a); assert.equal(M.findNote(tr, 20, 60), a); assert.equal(M.findNote(tr, 24, 60), null);
    M.moveNote(s, tr, a, 1000, 200); assert.equal(a.p, M.PITCH_MAX); assert.equal(a.t, M.songTicks(s) - a.len);
    M.resizeNote(s, a, 9999); assert.equal(a.len, M.songTicks(s) - a.t);
    assert.equal(M.addNote(s, tr, { t: -1, len: 1, p: 60 }), null);
    assert.ok(M.removeNote(tr, a)); assert.equal(tr.notes.length, 0);
});
t('drum hits unique and lane-clamped', () => {
    const s = M.createSong(), d = s.tracks[1];
    assert.ok(M.addNote(s, d, { t: 0, len: 5, p: 0 })); assert.equal(M.addNote(s, d, { t: 0, len: 1, p: 0 }), null);
    assert.equal(M.addNote(s, d, { t: 3, len: 1, p: 99 }).p, M.DRUMS.length - 1);
    assert.equal(d.notes[0].len, 1);
});
t('shrinking bars trims notes', () => {
    const s = M.createSong(), tr = s.tracks[0];
    M.addNote(s, tr, { t: 3 * 48 + 24, len: 48, p: 60 }); M.addNote(s, tr, { t: 60, len: 12, p: 62 });
    M.setBars(s, 2); assert.equal(tr.notes.length, 1);
    M.setBars(s, 4); M.addNote(s, tr, { t: 90, len: 500, p: 60 });
    M.setTimeSig(s, 3, 4); assert.equal(M.songTicks(s), 4 * 36);
    for (const n of tr.notes) assert.ok(n.t + n.len <= 144);
});
t('instrument kinds', () => {
    const s = M.createSong();
    assert.ok(M.setInstrument(s.tracks[0], 'guitar')); assert.ok(!M.setInstrument(s.tracks[0], 'drums'));
    assert.ok(!M.removeTrack({ tracks: [1] }, 'x'));
});
t('schedule and mute/solo', () => {
    const s = M.createSong(); const [p, d] = s.tracks;
    M.addNote(s, p, { t: 0, len: 12, p: 60 }); M.addNote(s, d, { t: 0, len: 1, p: 0 }); M.addNote(s, d, { t: 12, len: 1, p: 1 });
    let sc = S.buildSchedule(s); assert.equal(S.eventsInRange(sc, 0, 13).length, 3);
    assert.equal(S.eventsInRange(sc, 1, 12).length, 0);
    d.mute = true; sc = S.buildSchedule(s); assert.equal(S.eventsInRange(sc, 0, 13).length, 1);
    p.solo = true; d.mute = false; sc = S.buildSchedule(s); assert.equal(S.eventsInRange(sc, 0, 13).length, 1);
});
t('timing', () => {
    assert.ok(Math.abs(S.ticksToSeconds(120, M.TPB) - 0.5) < 1e-9);
    const marks = [{ time: 1, tick: 0, spt: 0.1 }, { time: 1.1, tick: 1, spt: 0.1 }];
    assert.ok(Math.abs(S.tickAt(marks, 1.15) - 1.5) < 1e-9); assert.equal(S.tickAt(marks, 0.5), null);
});
t('save/load roundtrip and bad input', () => {
    const s = M.createSong(); M.addNote(s, s.tracks[0], { t: 5, len: 7, p: 64, v: 0.5 }); s.bpm = 140; s.tracks[0].solo = true;
    const r = M.deserialize(M.serialize(s));
    assert.equal(r.bpm, 140); assert.equal(r.tracks[0].notes[0].len, 7); assert.equal(r.tracks[0].solo, true);
    assert.throws(() => M.deserialize('{"x":1}')); assert.throws(() => M.deserialize('nope'));
    const g = M.deserialize({ bars: 9999, num: 0, den: 3, bpm: 'x', tracks: [{ instrument: 'zzz', notes: [{ t: 1, len: 1, p: 9999 }, null] }] });
    assert.equal(g.bars, M.MAX_BARS); assert.equal(g.tracks[0].notes[0].p, M.PITCH_MAX);
});
t('loop folding wraps the tail onto the start', () => {
    const out = foldTail(Float32Array.from([1, 2, 3, 4, 10, 20, 30, 40, 50]), 4);
    assert.deepEqual([...out], [1 + 10 + 50, 2 + 20, 3 + 30, 4 + 40]);
    assert.equal(trimSilence(Float32Array.from([1, 0, 0.5, 0, 0]), 1).length, 3);
    assert.equal(trimSilence(Float32Array.from([0, 0, 0]), 2).length, 2);
});
t('wav encoding', () => {
    const wav = encodeWav(Float32Array.from([0, 1, -1, 2]), 22050), v = new DataView(wav.buffer);
    assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF'); assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE');
    assert.equal(wav.length, 44 + 8); assert.equal(v.getUint32(24, true), 22050); assert.equal(v.getUint16(22, true), 1);
    assert.deepEqual([0, 1, 2, 3].map(i => v.getInt16(44 + i * 2, true)), [0, 32767, -32768, 32767]);
    assert.equal(Buffer.from(toBase64(wav), 'base64').compare(Buffer.from(wav)), 0);
    const big = new Uint8Array(100000).map((_, i) => i * 7); assert.equal(Buffer.from(toBase64(big), 'base64').compare(Buffer.from(big)), 0);
});
t('file names', () => {
    assert.equal(fileSlug('My Song!'), 'My_Song'); assert.equal(fileSlug('  '), 'song'); assert.equal(fileSlug('../../etc'), 'etc');
});
t('manifest declares the panel, menu and only the music folder', () => {
    const m = JSON.parse(fs.readFileSync(new URL('../piston-plugin.json', import.meta.url), 'utf8'));
    assert.deepEqual(m.permissions, { write: ['assets/music'] });
    assert.equal(m.contributes.panels[0].page, 'ui/index.html'); assert.ok(fs.existsSync(new URL('../ui/index.html', import.meta.url)));
    assert.equal(m.contributes.menus[0].command, 'open');
});
console.log(n + ' tests passed');
