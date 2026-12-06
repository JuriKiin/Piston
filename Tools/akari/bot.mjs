// Balance check: a greedy dodging bot plays N seeded runs headlessly. `node Tools/akari/bot.mjs [runs] [maxSeconds]`
import { newWorld, step, rectOf, DT, score } from '../../Samples/Akari/scripts/sim.js';

const DIRS = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];

function pick(w, prev) {
    const p = w.player;
    let best = prev, bs = -1e9;
    for (const d of DIRS) {
        const L = Math.hypot(d[0], d[1]) || 1;
        const x = p.x + (d[0] / L) * 70, y = p.y + (d[1] / L) * 70;
        let s = 0;
        for (const h of w.hazards) {
            let dist;
            if (h.type === 'shot') dist = Math.hypot(h.x + h.vx * 0.2 - x, h.y + h.vy * 0.2 - y) - h.r;
            else { const b = rectOf(h); dist = Math.hypot(Math.max(b.x0 - x, 0, x - b.x1), Math.max(b.y0 - y, 0, y - b.y1)); }
            if (h.age + 0.9 >= h.warn && dist < 70) s -= (70 - dist) ** 2 * (h.age >= h.warn ? 3 : 1);
        }
        for (const k of w.pickups) s += 40 / (1 + Math.hypot(k.x - x, k.y - y) / 80);
        if (d[0] === 0 && d[1] === 0) s -= 60;
        if (d === prev) s += 4;
        if (s > bs) { bs = s; best = d; }
    }
    return best;
}

const runs = Number(process.argv[2]) || 12, maxT = Number(process.argv[3]) || 240;
const times = [];
for (let seed = 1; seed <= runs; seed++) {
    const w = newWorld(seed);
    let d = DIRS[0], n = 0;
    while (w.alive && w.t < maxT) {
        if (n-- <= 0) { d = pick(w, d); n = 3; }
        step(w, { x: d[0], y: d[1] }, DT);
        w.events.length = 0;
    }
    times.push(w.t);
    console.log(`seed ${seed}: ${w.t.toFixed(1)}s  score ${score(w)}  grazes ${w.grazes}`);
}
times.sort((a, b) => a - b);
console.log(`median ${times[times.length >> 1].toFixed(1)}s, min ${times[0].toFixed(1)}s, max ${times[times.length - 1].toFixed(1)}s`);
