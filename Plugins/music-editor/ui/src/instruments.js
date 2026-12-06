// Procedural instruments, WebAudio only (no samples). Each melodic voice: (ctx, out, {p,t,dur,vel}, cache).
// Drum voices: (ctx, out, t, vel, cache). Importing is side-effect free.
const freq = p => 440 * Math.pow(2, (p - 69) / 12);

/** Attack, exponential decay to a sustain fraction, then release at t+dur. Returns the time the voice ends. */
function adsr(g, t, dur, { atk = 0.005, peak = 0.3, tau = 0.3, sus = 0.5, rel = 0.15 } = {}) {
    dur = Math.max(dur, atk + 0.01);
    g.setValueAtTime(0.0001, t); g.linearRampToValueAtTime(peak, t + atk);
    g.setTargetAtTime(peak * sus, t + atk, tau);
    const at = peak * (sus + (1 - sus) * Math.exp(-(dur - atk) / tau));
    g.setValueAtTime(at, t + dur); g.setTargetAtTime(0.0001, t + dur, rel / 3);
    return t + dur + rel * 1.6;
}
function osc(ctx, type, f, detune = 0) { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = detune; return o; }
function noiseBuf(ctx, cache) {
    if (!cache.noise) { const n = ctx.sampleRate * 2, b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0); for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1; cache.noise = b; }
    return cache.noise;
}
function noise(ctx, cache, t, dur) { const s = ctx.createBufferSource(); s.buffer = noiseBuf(ctx, cache); s.start(t, Math.random()); s.stop(t + dur); return s; }
const filt = (ctx, type, f, q = 0.7) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };

function piano(ctx, out, { p, t, dur, vel }, cache) {
    const f = freq(p), g = ctx.createGain(), lp = filt(ctx, 'lowpass', Math.min(9000, f * 9 + 800));
    const tau = 2.4 - ((p - 36) / 60) * 1.7;
    const end = adsr(g.gain, t, dur, { atk: 0.003, peak: 0.34 * vel, tau, sus: 0.2, rel: 0.25 });
    g.connect(lp).connect(out);
    [[1, 1], [2, 0.5], [3, 0.28], [4, 0.16], [5, 0.09], [6, 0.05]].forEach(([k, a], i) => {
        const o = osc(ctx, 'sine', f * k * (1 + 0.0004 * k * k)), og = ctx.createGain(); og.gain.value = a;
        if (i > 1) { og.gain.setValueAtTime(a, t); og.gain.exponentialRampToValueAtTime(a * 0.15, t + 0.6); }
        o.connect(og).connect(g); o.start(t); o.stop(end);
    });
    const hammer = noise(ctx, cache, t, 0.03), hg = ctx.createGain(); hg.gain.value = 0.05 * vel;
    hammer.connect(filt(ctx, 'bandpass', Math.min(5000, f * 4))).connect(hg).connect(out);
}
function guitarBuffer(ctx, p, cache) {
    const key = 'g' + p; if (cache[key]) return cache[key];
    const sr = ctx.sampleRate, f = freq(p), N = Math.max(2, Math.round(sr / f)), len = Math.floor(sr * (p < 52 ? 3 : 2.2));
    const buf = ctx.createBuffer(1, len, sr), d = buf.getChannelData(0), line = new Float32Array(N);
    let lastv = 0; for (let i = 0; i < N; i++) { const r = Math.random() * 2 - 1; lastv = lastv * 0.5 + r * 0.5; line[i] = lastv; }   // softened pluck
    const damp = 0.9965 - Math.max(0, (p - 60)) * 0.00008;
    let idx = 0; for (let i = 0; i < len; i++) { const a = line[idx], b = line[(idx + 1) % N]; const v = (a + b) * 0.5 * damp; d[i] = a; line[idx] = v; idx = (idx + 1) % N; }
    return (cache[key] = buf);
}
function guitar(ctx, out, { p, t, dur, vel }, cache) {
    const s = ctx.createBufferSource(); s.buffer = guitarBuffer(ctx, p, cache);
    const g = ctx.createGain(), body = filt(ctx, 'peaking', 220, 1.2); body.gain.value = 5;
    const lim = Math.min(Math.max(dur, 0.25), 2.5);
    g.gain.setValueAtTime(0.9 * vel, t); g.gain.setValueAtTime(0.9 * vel, t + lim); g.gain.setTargetAtTime(0.0001, t + lim, 0.05);
    s.connect(g).connect(body).connect(out); s.start(t); s.stop(t + lim + 0.4);
}
function bass(ctx, out, { p, t, dur, vel }) {
    const f = freq(p), g = ctx.createGain(), lp = filt(ctx, 'lowpass', 300, 2);
    lp.frequency.setValueAtTime(f * 7, t); lp.frequency.exponentialRampToValueAtTime(Math.max(120, f * 1.6), t + 0.25);
    const end = adsr(g.gain, t, dur, { atk: 0.008, peak: 0.42 * vel, tau: 0.5, sus: 0.7, rel: 0.1 });
    const a = osc(ctx, 'sawtooth', f), b = osc(ctx, 'sine', f / 2), bg = ctx.createGain(); bg.gain.value = 0.9;
    a.connect(lp); b.connect(bg).connect(lp); lp.connect(g).connect(out);
    a.start(t); b.start(t); a.stop(end); b.stop(end);
}
function strings(ctx, out, { p, t, dur, vel }) {
    const f = freq(p), g = ctx.createGain(), lp = filt(ctx, 'lowpass', Math.min(5000, f * 4 + 600), 0.5);
    const end = adsr(g.gain, t, Math.max(dur, 0.3), { atk: 0.22, peak: 0.12 * vel, tau: 0.4, sus: 0.85, rel: 0.5 });
    lp.connect(g).connect(out);
    for (const c of [-9, 0, 9]) { const o = osc(ctx, 'sawtooth', f, c), l = osc(ctx, 'sine', 5 + Math.random(), 0), lg = ctx.createGain(); lg.gain.value = 3; l.connect(lg).connect(o.detune); o.connect(lp); o.start(t); l.start(t); o.stop(end); l.stop(end); }
}
function lead(ctx, out, { p, t, dur, vel }) {
    const f = freq(p), g = ctx.createGain(), lp = filt(ctx, 'lowpass', 600, 4);
    lp.frequency.setValueAtTime(f * 2, t); lp.frequency.linearRampToValueAtTime(Math.min(7000, f * 6), t + 0.12);
    const end = adsr(g.gain, t, dur, { atk: 0.01, peak: 0.16 * vel, tau: 0.3, sus: 0.8, rel: 0.12 });
    lp.connect(g).connect(out);
    const l = osc(ctx, 'sine', 5.5), lg = ctx.createGain(); lg.gain.setValueAtTime(0, t); lg.gain.linearRampToValueAtTime(14, t + 0.4); l.connect(lg); l.start(t); l.stop(end);
    for (const [type, c] of [['sawtooth', -7], ['square', 7]]) { const o = osc(ctx, type, f, c); lg.connect(o.detune); o.connect(lp); o.start(t); o.stop(end); }
}

// ------------------------------------------------------------------ drums
const env = (g, t, peak, dur) => { g.setValueAtTime(peak, t); g.exponentialRampToValueAtTime(0.0008, t + dur); };
const DRUM = {
    kick(ctx, out, t, v) {
        const o = osc(ctx, 'sine', 150), g = ctx.createGain(); o.frequency.exponentialRampToValueAtTime(44, t + 0.12); env(g.gain, t, 0.9 * v, 0.42);
        o.connect(g).connect(out); o.start(t); o.stop(t + 0.45);
    },
    snare(ctx, out, t, v, c) {
        const o = osc(ctx, 'triangle', 190), og = ctx.createGain(); o.frequency.exponentialRampToValueAtTime(130, t + 0.1); env(og.gain, t, 0.35 * v, 0.12); o.connect(og).connect(out); o.start(t); o.stop(t + 0.15);
        const n = noise(ctx, c, t, 0.22), g = ctx.createGain(); env(g.gain, t, 0.5 * v, 0.2); n.connect(filt(ctx, 'highpass', 1500)).connect(g).connect(out);
    },
    clap(ctx, out, t, v, c) {
        for (const d of [0, 0.011, 0.024, 0.04]) { const n = noise(ctx, c, t + d, 0.2), g = ctx.createGain(); env(g.gain, t + d, 0.4 * v, d === 0.04 ? 0.18 : 0.02); n.connect(filt(ctx, 'bandpass', 1400, 1.2)).connect(g).connect(out); }
    },
    hatc(ctx, out, t, v, c) { const n = noise(ctx, c, t, 0.08), g = ctx.createGain(); env(g.gain, t, 0.28 * v, 0.06); n.connect(filt(ctx, 'highpass', 7500)).connect(g).connect(out); },
    hato(ctx, out, t, v, c) { const n = noise(ctx, c, t, 0.4), g = ctx.createGain(); env(g.gain, t, 0.26 * v, 0.34); n.connect(filt(ctx, 'highpass', 7000)).connect(g).connect(out); },
    tomh(ctx, out, t, v) { tom(ctx, out, t, v, 230); },
    tomm(ctx, out, t, v) { tom(ctx, out, t, v, 165); },
    toml(ctx, out, t, v) { tom(ctx, out, t, v, 115); },
    crash(ctx, out, t, v, c) { const n = noise(ctx, c, t, 1.6), g = ctx.createGain(); env(g.gain, t, 0.34 * v, 1.5); n.connect(filt(ctx, 'bandpass', 6500, 0.5)).connect(g).connect(out); },
    ride(ctx, out, t, v) {
        const g = ctx.createGain(), hp = filt(ctx, 'highpass', 6000); env(g.gain, t, 0.16 * v, 0.7); hp.connect(g).connect(out);
        for (const r of [2, 3, 4.16, 5.43, 6.79, 8.21]) { const o = osc(ctx, 'square', 340 * r); o.connect(hp); o.start(t); o.stop(t + 0.75); }
    },
};
function tom(ctx, out, t, v, f) {
    const o = osc(ctx, 'sine', f * 1.5), g = ctx.createGain(); o.frequency.exponentialRampToValueAtTime(f, t + 0.08); env(g.gain, t, 0.6 * v, 0.38);
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.4);
}

export const VOICES = { piano, guitar, bass, strings, lead };
export function playMelodic(ctx, out, instrument, params, cache) { VOICES[instrument]?.(ctx, out, params, cache); }
export function playDrum(ctx, out, laneId, t, vel, cache) { DRUM[laneId]?.(ctx, out, t, vel, cache); }
