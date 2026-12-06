// Tiny WebAudio synth: no samples. Everything is a short enveloped tone or noise burst.

let ctx = null, master = null, muted = false;
try { muted = localStorage.getItem('akari.muted') === '1'; } catch { /* storage unavailable */ }

function ensure() {
    if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return false;
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = muted ? 0 : 0.5;
        master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return true;
}

function tone(freq, dur, { type = 'sine', gain = 0.2, slide = 0, delay = 0 } = {}) {
    if (!ensure()) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq + slide), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + dur + 0.02);
}

function noise(dur, gain = 0.25) {
    if (!ensure()) return;
    const n = Math.floor(ctx.sampleRate * dur), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const s = ctx.createBufferSource(), g = ctx.createGain();
    s.buffer = buf;
    g.gain.value = gain;
    s.connect(g).connect(master);
    s.start();
}

const SFX = {
    warn: () => tone(1400, 0.04, { type: 'square', gain: 0.025 }),
    solid: () => tone(110, 0.09, { type: 'triangle', gain: 0.12, slide: -40 }),
    graze: () => tone(1800, 0.05, { gain: 0.07 }),
    shield: () => { tone(520, 0.12, { type: 'triangle', gain: 0.18 }); tone(780, 0.16, { type: 'triangle', gain: 0.18, delay: 0.08 }); },
    break: () => { noise(0.25, 0.3); tone(300, 0.25, { type: 'sawtooth', gain: 0.15, slide: -200 }); },
    pulse: () => { noise(0.4, 0.22); tone(180, 0.4, { gain: 0.25, slide: 500 }); },
    die: () => { noise(0.7, 0.4); tone(160, 0.7, { type: 'sawtooth', gain: 0.2, slide: -130 }); },
    coin: () => { tone(1320, 0.05, { type: 'square', gain: 0.06 }); tone(1760, 0.09, { type: 'square', gain: 0.06, delay: 0.045 }); },
    power: () => tone(300, 0.25, { type: 'triangle', gain: 0.2, slide: 500 }),
    tick: () => tone(900, 0.03, { gain: 0.05 }),
    deny: () => tone(130, 0.14, { type: 'square', gain: 0.08 }),
    start: () => { tone(440, 0.1, { type: 'triangle' }); tone(660, 0.14, { type: 'triangle', delay: 0.08 }); },
};

export const sfx = {
    play(name) { SFX[name]?.(); },
    get muted() { return muted; },
    toggleMute() {
        muted = !muted;
        try { localStorage.setItem('akari.muted', muted ? '1' : '0'); } catch { /* ignore */ }
        if (master) master.gain.value = muted ? 0 : 0.5;
        return muted;
    },
    unlock: ensure,
};
