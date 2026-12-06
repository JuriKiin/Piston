// Frame-time chart: game work per frame as stacked areas by engine phase (one ms axis), the frame interval as a thin line on the same
// axis, and the display's frame budget as a dashed rule. Hover shows one frame's breakdown.

/** Stacked series, bottom to top. Colours are the validated categorical order (dark mode). */
export const SERIES = [
    { id: 'scripts', label: 'Scripts', color: '#338ced', of: (f) => f['sim.scripts'] },
    { id: 'physics', label: 'Physics', color: '#e76624', of: (f) => f['sim.grid'] + f['sim.collide'] + f['sim.ccd'] + f['sim.joints'] + f['sim.rest'] + f['sim.sweep'] },
    { id: 'world', label: 'Draw world', color: '#00a888', of: (f) => f['render.world'] + f['render.lists'] },
    { id: 'post', label: 'Post-processing', color: '#d28e05', of: (f) => f['render.post'] },
    { id: 'screen', label: 'Draw UI', color: '#e24d8b', of: (f) => f['render.screen'] },
    { id: 'other', label: 'Other', color: '#0aac23', of: (f) => Math.max(0, f.cpu - f.sim - f.render) },
];

/** Frame `i` of a column set as an object. */
export function frameAt(cols, i) {
    const f = {};
    for (const k in cols) f[k] = cols[k][i] ?? 0;
    return f;
}

export function legendHTML() {
    return SERIES.map((s) => `<span><span class="sw" style="background:${s.color}"></span>${s.label}</span>`).join('')
        + '<span><span class="line"></span>Frame interval</span><span><span class="dash"></span>Display budget</span>';
}

/**
 * Draws the chart. `cols` holds the frames to show (oldest first), `budget` the display frame time.
 * Returns a hit-test function (x in CSS px) -> frame index, for the tooltip.
 */
export function drawChart(canvas, cols, { budget = 16.7, seconds = 10 } = {}) {
    const dpr = window.devicePixelRatio || 1, W = canvas.clientWidth, H = canvas.clientHeight;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const n = cols?.cpu?.length ?? 0;
    const padL = 44, padR = 10, padT = 10, padB = 18, pw = W - padL - padR, ph = H - padT - padB;
    // x is time (the t column, ms since recording started), so a slow game's few frames still span the window correctly
    const tNow = n ? cols.t[n - 1] : 0, span = seconds * 1000, t0 = tNow - span;
    let start = n;
    while (start > 0 && cols.t[start - 1] >= t0) start--;
    // y scale: fit the stack and the interval line, at least 1.5x the budget, in nice steps
    let top = budget * 1.5;
    for (let i = start; i < n; i++) top = Math.max(top, Math.min(cols.interval[i] || 0, budget * 6), cols.cpu[i]);
    const step = niceStep(top / 4);
    top = Math.ceil(top / step) * step;
    const y = (v) => padT + ph - (v / top) * ph;
    const x = (i) => padL + ((cols.t[i] - t0) / span) * pw;

    // grid + axis labels (recessive)
    g.font = '11px system-ui, sans-serif'; g.fillStyle = '#8a92a6'; g.strokeStyle = '#2a2f3d'; g.lineWidth = 1; g.textAlign = 'right'; g.textBaseline = 'middle';
    for (let v = 0; v <= top + 1e-9; v += step) {
        g.beginPath(); g.moveTo(padL, Math.round(y(v)) + 0.5); g.lineTo(W - padR, Math.round(y(v)) + 0.5); g.stroke();
        g.fillText(`${+v.toFixed(1)} ms`, padL - 6, y(v));
    }
    if (n - start > 1) {
        // stacked areas: cumulative per frame, a 1 px surface gap between layers
        const acc = new Float64Array(n - start);
        for (const s of SERIES) {
            const lower = Float64Array.from(acc);
            for (let i = start; i < n; i++) acc[i - start] += Math.max(0, s.of(frameAt(cols, i)));
            g.beginPath();
            for (let i = start; i < n; i++) g.lineTo(x(i), y(acc[i - start]));
            for (let i = n - 1; i >= start; i--) g.lineTo(x(i), y(lower[i - start]));
            g.closePath(); g.fillStyle = s.color; g.fill();
            g.beginPath(); for (let i = start; i < n; i++) g.lineTo(x(i), y(acc[i - start]));
            g.strokeStyle = '#1c1f28'; g.lineWidth = 1; g.stroke();
        }
        // frame interval
        g.beginPath();
        for (let i = start; i < n; i++) { const v = Math.min(cols.interval[i] || 0, top); g.lineTo(x(i), y(v)); }
        g.strokeStyle = '#9aa3b8'; g.lineWidth = 1.5; g.stroke();
    }
    // budget rule
    g.setLineDash([5, 4]); g.strokeStyle = '#8a92a6'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(padL, y(budget)); g.lineTo(W - padR, y(budget)); g.stroke(); g.setLineDash([]);
    g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillStyle = '#c3c9d6';
    g.fillText(`${budget.toFixed(1)} ms budget`, padL + 6, y(budget) - 3);
    g.textAlign = 'right'; g.textBaseline = 'top'; g.fillStyle = '#8a92a6';
    g.fillText('now', W - padR, H - padB + 3);
    g.textAlign = 'left'; g.fillText(`-${seconds} s`, padL, H - padB + 3);

    return (px) => {
        if (n - start < 1) return -1;
        const t = t0 + ((px - padL) / pw) * span;
        let best = -1, bestD = Infinity;
        for (let i = start; i < n; i++) { const d = Math.abs(cols.t[i] - t); if (d < bestD) { bestD = d; best = i; } }
        return best;
    };
}

export function tooltipHTML(f) {
    const rows = SERIES.map((s) => `<div class="row"><span><span class="sw" style="background:${s.color}"></span>${s.label}</span><b>${s.of(f).toFixed(2)}</b></div>`).join('');
    return `<div class="row"><span>Frame interval</span><b>${f.interval.toFixed(1)} ms</b></div><div class="row"><span>Game work</span><b>${f.cpu.toFixed(2)} ms</b></div>`
        + `<hr style="border:0;border-top:1px solid #323848;margin:5px 0">${rows}`
        + `<hr style="border:0;border-top:1px solid #323848;margin:5px 0"><div class="row"><span>Steps</span><b>${f.steps}</b></div><div class="row"><span>Entities</span><b>${f.entities}</b></div>`
        + `<div class="row"><span>Narrowphase tests</span><b>${f.tests}</b></div>${f.drawCalls ? `<div class="row"><span>Draw calls</span><b>${f.drawCalls}</b></div>` : ''}`;
}

function niceStep(raw) {
    const p = Math.pow(10, Math.floor(Math.log10(Math.max(1e-6, raw)))), m = raw / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}
