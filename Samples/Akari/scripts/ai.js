// Akari's brain: it watches how the player moves and guesses where they will be.
//
// Two things are learned live, per run:
//  - a Markov table over the nine movement states (idle + 8 directions): "after going LEFT, this player
//    usually goes UP next", plus how long they typically hold each state (dwell time);
//  - a heat map of where the player spends time, so camping gets punished.
// predict() rolls the player forward through those habits, so the further the run goes the better the guess.

export const SPEED = 230;
const CELL = 64;

const sign = (v) => (v > 0.35 ? 1 : v < -0.35 ? -1 : 0);
const stateOf = (dx, dy) => (sign(dx) + 1) * 3 + (sign(dy) + 1);   // 4 = idle
const dirOf = (s) => [Math.floor(s / 3) - 1, (s % 3) - 1];

export class Akari {
    constructor() {
        this.T = Array.from({ length: 9 }, () => new Float32Array(9));
        this.T2 = new Map();      // (previous state, current state) -> next-state counts: what they did last time in this exact situation
        this.prev = 4;
        this.dwell = new Float32Array(9).fill(0.45);
        this.cur = 4;
        this.since = 0;
        this.idleFor = 0;
        this.heat = new Map();    // "cx,cy" -> seconds spent (decaying), the world is unbounded
        this.moves = 0;   // how many direction changes have been observed
    }

    observe(p, dir, dt) {
        const s = stateOf(dir.x, dir.y);
        if (s !== this.cur) {
            this.T[this.cur][s] += 1;
            const k = this.prev * 9 + this.cur;
            if (!this.T2.has(k)) this.T2.set(k, new Float32Array(9));
            this.T2.get(k)[s] += 1;
            this.prev = this.cur;
            if (this.since > 0.05) this.dwell[this.cur] = this.dwell[this.cur] * 0.65 + this.since * 0.35;
            this.cur = s;
            this.since = 0;
            this.moves++;
        }
        this.since += dt;
        this.idleFor = s === 4 ? this.idleFor + dt : 0;

        const decay = Math.exp(-dt / 25);
        for (const [k, v] of this.heat) {
            if (v < 0.02) this.heat.delete(k);
            else this.heat.set(k, v * decay);
        }
        const key = Math.floor(p.x / CELL) + ',' + Math.floor(p.y / CELL);
        this.heat.set(key, (this.heat.get(key) || 0) + dt);
    }

    /** Where will the player be `lead` seconds from now? `rand` is a 0..1 source. Returns {x, y, hx, hy}. */
    predict(p, lead, rand) {
        let x = p.x, y = p.y, s = this.cur, before = this.prev, left = lead, spent = this.since;
        for (let step = 0; step < 4 && left > 0; step++) {
            const rem = Math.max(0.08, this.dwell[s] - spent);
            const run = Math.min(left, rem);
            const [dx, dy] = dirOf(s);
            const len = Math.hypot(dx, dy) || 1;
            x += (dx / len) * SPEED * run;
            y += (dy / len) * SPEED * run;
            left -= run;
            spent = 0;
            if (left <= 0) break;

            let row = this.T[s];
            const row2 = this.T2.get(before * 9 + s);
            if (row2 && row2.reduce((a, b) => a + b, 0) >= 2) row = row2;   // enough history for this exact situation
            let tot = 0;
            for (let i = 0; i < 9; i++) tot += row[i] * row[i];
            if (tot <= 0) {   // nothing learned about this state yet: assume they keep going
                const [cx, cy] = dirOf(s), cl = Math.hypot(cx, cy) || 1;
                x += (cx / cl) * SPEED * left;
                y += (cy / cl) * SPEED * left;
                left = 0;
                break;
            }
            let r = rand() * tot;
            let next = s;
            for (let i = 0; i < 9; i++) {
                r -= row[i] * row[i];
                if (r <= 0) { next = i; break; }
            }
            before = s;
            s = next;
        }
        const [hx, hy] = dirOf(this.cur);
        return { x, y, hx, hy };
    }

    /** Centre of the player's favourite hangout, and how hot it is. */
    hotspot() {
        let best = 0, bk = '0,0';
        for (const [k, v] of this.heat) if (v > best) { best = v; bk = k; }
        const [cx, cy] = bk.split(',').map(Number);
        return { x: (cx + 0.5) * CELL, y: (cy + 0.5) * CELL, heat: best };
    }
}
