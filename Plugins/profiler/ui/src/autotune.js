// Auto-tune: the "self-optimize" loop. For each engine tunable it measures the running game, tries other values one at a time, keeps the
// fastest only if it beats the current setting by a clear margin, and reverts everything else. It only changes the running game (Stop
// throws it away); `Save to project` keeps the winners. Pure logic with injected I/O, so it is tested in node.
//
//   const result = await autoTune({ profile, sleep, onProgress }, { visual: false });
//   result.changes -> [{ id, label, from, to, beforeMs, afterMs, gain }]

/** Mean and p95 of game work per frame (ms) over the frames in a poll's column set. */
export function measure(cols) {
    const cpu = (cols?.cpu ?? []).filter((v) => v > 0);
    if (!cpu.length) return null;
    const sorted = [...cpu].sort((a, b) => a - b);
    return { mean: cpu.reduce((a, b) => a + b, 0) / cpu.length, p95: sorted[Math.floor(0.95 * (sorted.length - 1))], frames: cpu.length };
}

/** Which values to try for each tunable. Safe ones always; visual ones only when allowed. Never fixedHz (it changes game speed). */
export function plan(tunables, { visual = false } = {}) {
    const out = [];
    for (const t of tunables) {
        if (t.id === 'fixedHz') continue;
        if (!t.safe && !visual) continue;
        let values;
        if (t.id === 'gridCellSize') {
            // "auto" (sized from the colliders) first, then the fixed sizes around the current one
            const opts = t.options.filter((o) => typeof o === 'number').sort((a, b) => a - b), i = opts.indexOf(t.value);
            const near = i < 0 ? [] : [opts[i - 2], opts[i - 1], opts[i + 1], opts[i + 2]].filter((v) => v !== undefined);
            values = t.value === 'auto' ? [] : ['auto', ...near];
        } else if (t.id === 'physicsIterations') {
            values = t.options.filter((o) => o < t.value && o >= 2);
        } else if (typeof t.value === 'boolean') {
            values = t.value ? [false] : []; // only ever try switching something off
        } else {
            values = t.options.filter((o) => o !== t.value && o < t.value);
        }
        if (values.length) out.push({ id: t.id, label: t.label, from: t.value, values, safe: !!t.safe });
    }
    return out;
}

/**
 * @param {object} io
 * @param {(action: string, args?: object) => Promise<any>} io.profile  the panel's piston.game.profile
 * @param {(ms: number) => Promise<void>} io.sleep
 * @param {(text: string, fraction: number) => void} [io.onProgress]
 * @param {() => boolean} [io.cancelled]
 * @param {object} [opts] { visual, settleMs, measureMs, minGain }
 */
export async function autoTune(io, { visual = false, settleMs = 600, measureMs = 2500, minGain = 0.07, minSavedMs = 0.1 } = {}) {
    const { profile, sleep, onProgress = () => {}, cancelled = () => false } = io;
    const first = await profile('poll', { since: 1e12 });
    if (first?.notRunning) throw new Error('The game is not running. Press Play first.');
    const steps = plan(first.tunables ?? [], { visual });
    const total = steps.reduce((a, s) => a + s.values.length + 2, 0) || 1;
    let done = 0;
    const changes = [], tried = [];

    const window = async (label) => {
        onProgress(label, done / total);
        await sleep(settleMs);
        const start = (await profile('poll', { since: 1e12 }))?.frames?.to ?? 0;
        await sleep(measureMs);
        const p = await profile('poll', { since: start });
        if (p?.notRunning) throw new Error('The game stopped during auto-tune.');
        done++;
        return measure(p.frames?.cols);
    };

    for (const step of steps) {
        if (cancelled()) break;
        const base = await window(`Measuring ${step.label} = ${fmt(step.from)}`);
        if (!base) continue;
        let best = { value: step.from, m: base };
        for (const v of step.values) {
            if (cancelled()) break;
            await profile('set', { id: step.id, value: v });
            const m = await window(`Trying ${step.label} = ${fmt(v)}`);
            tried.push({ id: step.id, value: v, mean: m?.mean ?? null, p95: m?.p95 ?? null, baseMean: base.mean });
            if (m && m.mean < best.m.mean) best = { value: v, m };
        }
        let gain = 1 - best.m.mean / base.mean;
        if (best.value !== step.from && gain >= minGain) {
            // Confirm: measure the winner again (the scene changes while we measure); keep it only if it still wins.
            await profile('set', { id: step.id, value: best.value });
            const again = await window(`Confirming ${step.label} = ${fmt(best.value)}`);
            if (again) { best.m = { ...best.m, mean: Math.max(best.m.mean, again.mean) }; gain = 1 - best.m.mean / base.mean; }
        }
        if (best.value !== step.from && gain >= minGain && base.mean - best.m.mean >= minSavedMs) {
            await profile('set', { id: step.id, value: best.value });
            changes.push({ id: step.id, label: step.label, from: step.from, to: best.value, beforeMs: base.mean, afterMs: best.m.mean, gain, safe: step.safe });
        } else {
            await profile('set', { id: step.id, value: step.from });
        }
    }
    onProgress('Done', 1);
    return { changes, tried, cancelled: cancelled() };
}

const fmt = (v) => (typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v));
