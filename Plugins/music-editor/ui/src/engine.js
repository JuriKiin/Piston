// AudioEngine (WebAudio graph) and Player (lookahead scheduler that walks the song in ticks).
import { DRUMS, songTicks, secondsPerTick, isDrums } from './model.js';
import { buildSchedule, tickAt } from './scheduler.js';
import { playMelodic, playDrum } from './instruments.js';

/** Schedules one note of `track` on any (realtime or offline) audio context. */
export function scheduleNote(ctx, out, track, note, time, durSec, cache) {
    if (isDrums(track)) playDrum(ctx, out, DRUMS[note.p]?.id, time, note.v, cache);
    else playMelodic(ctx, out, track.instrument, { p: note.p, t: time, dur: durSec, vel: note.v }, cache);
}

export class AudioEngine {
    constructor() { this.ctx = null; this.cache = {}; this.buses = new Map(); }
    ensure() {
        if (!this.ctx) {
            const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return false;
            const c = this.ctx = new AC();
            this.master = c.createGain(); this.master.gain.value = 0.8;
            const comp = c.createDynamicsCompressor(); this.master.connect(comp).connect(c.destination);
            this.newSession();
        }
        if (this.ctx.state === 'suspended') this.ctx.resume();
        return true;
    }
    newSession() { this.session = this.ctx.createGain(); this.session.connect(this.master); this.buses.clear(); }
    /** Cut everything already scheduled. */
    stopAll() {
        if (!this.ctx) return;
        const old = this.session, t = this.ctx.currentTime; old.gain.setTargetAtTime(0, t, 0.015);
        setTimeout(() => { try { old.disconnect(); } catch { /* gone */ } }, 200); this.newSession();
    }
    bus(track) {
        let b = this.buses.get(track.id); if (!b) { b = this.ctx.createGain(); b.connect(this.session); this.buses.set(track.id, b); }
        b.gain.value = track.vol; return b;
    }
    playNote(track, note, time, durSec) { scheduleNote(this.ctx, this.bus(track), track, note, time, durSec, this.cache); }
    /** Immediate audition of a pitch / drum lane. */
    preview(track, p) {
        if (!this.ensure()) return;
        this.playNote({ ...track, id: '_pv', vol: track.vol }, { p, v: 0.8 }, this.ctx.currentTime + 0.005, 0.3);
    }
}

export class Player {
    constructor(engine, getSong) {
        this.engine = engine; this.getSong = getSong; this.playing = false; this.loop = true;
        this.pos = 0; this.dirty = true; this.marks = []; this.timer = null; this.onEnd = null;
    }
    invalidate() { this.dirty = true; }
    play(from = this.pos) {
        if (!this.engine.ensure()) return;
        this.stopTimer(); const c = this.engine.ctx;
        this.playing = true; this.next = Math.max(0, Math.floor(from)); this.nextTime = c.currentTime + 0.06; this.marks = [];
        this.timer = setInterval(() => this.pump(), 25); this.pump();
    }
    stop() {
        this.stopTimer(); if (this.playing) this.engine.stopAll();
        this.playing = false; this.pos = 0; this.marks = [];
    }
    pause() { this.pos = this.tick(); this.stopTimer(); if (this.playing) this.engine.stopAll(); this.playing = false; }
    seek(tick) { const was = this.playing; this.pos = tick; if (was) { this.engine.stopAll(); this.play(tick); } }
    stopTimer() { clearInterval(this.timer); this.timer = null; }
    /** Current playhead in (fractional) ticks. */
    tick() {
        if (!this.playing) return this.pos;
        const t = tickAt(this.marks, this.engine.ctx.currentTime); return t === null ? this.next : t;
    }
    pump() {
        const song = this.getSong(), c = this.engine.ctx, now = c.currentTime;
        if (this.dirty || !this.sched) { this.sched = buildSchedule(song); this.dirty = false; }
        const spt = secondsPerTick(song.bpm), total = songTicks(song);
        while (this.nextTime < now + 0.15) {
            if (this.next >= total) {
                if (this.loop) this.next = 0;
                else { if (now >= this.nextTime) { this.stop(); this.onEnd?.(); } return; }
            }
            const ev = this.sched.byTick.get(this.next);
            if (ev) for (const { track, note } of ev) this.engine.playNote(track, note, this.nextTime, note.len * spt);
            this.marks.push({ time: this.nextTime, tick: this.next, spt }); this.nextTime += spt; this.next++;
        }
        while (this.marks.length > 2 && this.marks[1].time < now - 0.5) this.marks.shift();
    }
}
