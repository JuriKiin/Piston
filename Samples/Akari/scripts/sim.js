// Pure game rules: no DOM, so node can run it for tests.
// The world is unbounded; the camera follows the player and only shows a small window of it.
// Hazards telegraph (hollow) for `warn` seconds, then turn solid (filled) and can kill.

import { Akari, SPEED } from './ai.js';

export const W = 960, H = 640, DT = 1 / 60;
export const ZOOM = 1.7;                         // camera zoom: the player sees W/ZOOM x H/ZOOM world units
export const VIEW_HW = W / ZOOM / 2, VIEW_HH = H / ZOOM / 2;
export { SPEED };
export const PR = 9;                             // player radius
export const PULSE_R = 190;
const MAX_HAZARDS = 90;
const CULL = 1300;                               // hazards this far from the player are dropped

const lerp = (a, b, t) => a + (b - a) * t;

export function mulberry(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function newWorld(seed = (Math.random() * 1e9) | 0, loadout = ['shield', 'pulse']) {
    return {
        loadout,
        rand: mulberry(seed),
        t: 0,
        alive: true,
        bonus: 0,
        grazes: 0,
        player: { x: 0, y: 0, shield: 0, inv: 0 },
        ai: new Akari(),
        hazards: [],
        pickups: [],
        particles: [],
        rings: [],
        events: [],
        coins: [],
        coinIn: 1.5,
        coinsEarned: 0,
        slowT: 0, phaseT: 0, magnetT: 0,
        decoy: null,
        ghosts: [],                  // Akari's latest guesses, for drawing
        spawnIn: 2,                  // grace period before the first move
        pickupIn: 5,
    };
}

export const score = (w) => Math.floor(w.t * 10) + w.bonus;
export const difficulty = (w) => 1 - Math.exp(-w.t / 70);

// ------------------------------------------------------------------ geometry
const isSolid = (h) => h.age >= h.warn && (h.type === 'shot' || h.age < h.warn + h.life);

function rectOf(h) {
    if (h.type === 'beam') {
        const half = h.len / 2;
        return h.axis === 'h'
            ? { x0: h.o - half, x1: h.o + half, y0: h.c - h.th / 2, y1: h.c + h.th / 2 }
            : { x0: h.c - h.th / 2, x1: h.c + h.th / 2, y0: h.o - half, y1: h.o + half };
    }
    return { x0: h.x - h.w / 2, x1: h.x + h.w / 2, y0: h.y - h.h / 2, y1: h.y + h.h / 2 };
}

/** Distance from a circle (x, y, r) to the hazard's edge; < 0 means touching. */
function gap(h, x, y, r) {
    if (h.type === 'shot') return Math.hypot(x - h.x, y - h.y) - h.r - r;
    const b = rectOf(h);
    const dx = Math.max(b.x0 - x, 0, x - b.x1), dy = Math.max(b.y0 - y, 0, y - b.y1);
    return Math.hypot(dx, dy) - r;
}

const nearHazard = (w, x, y, r) => w.hazards.some((h) => gap(h, x, y, r) < 0);

// ------------------------------------------------------------------ fx
function burst(w, x, y, n, speed = 160) {
    for (let i = 0; i < n; i++) {
        const a = w.rand() * Math.PI * 2, s = speed * (0.3 + w.rand() * 0.7);
        w.particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.5 + w.rand() * 0.4, max: 0.9 });
    }
}
const ring = (w, x, y, r, life = 0.45) => w.rings.push({ x, y, r, life, max: life });

// ------------------------------------------------------------------ Akari's moves
function spawnBlock(w, x, y, size, warn, life) {
    w.hazards.push({ type: 'block', x, y, w: size, h: size, age: 0, warn, life, grazed: false });
}

function spawnBeam(w, axis, c, o, th, warn) {
    w.hazards.push({ type: 'beam', axis, c, o, len: 1000, th, age: 0, warn, life: 0.3, grazed: false });
}

function spawnShot(w, sx, sy, tx, ty, speed, warn) {
    const d = Math.hypot(tx - sx, ty - sy) || 1;
    w.hazards.push({
        type: 'shot', x: sx, y: sy, sx, sy, tx, ty, r: 9, age: 0, warn, life: 0,
        vx: ((tx - sx) / d) * speed, vy: ((ty - sy) / d) * speed, grazed: false,
    });
}

const note = (w, x, y) => { w.ghosts.push({ x, y, t: 0.6 }); if (w.ghosts.length > 6) w.ghosts.shift(); };

const focus = (w) => w.decoy ?? w.player;

/** Akari's best guess of where the thing it is hunting will be, `lead` seconds from now. A lure takes its attention. */
function predict(w, lead) {
    const dc = w.decoy;
    if (dc && w.rand() < 0.85) return { x: dc.x + dc.vx * lead, y: dc.y + dc.vy * lead, hx: Math.sign(dc.vx), hy: Math.sign(dc.vy) };
    return w.ai.predict(w.player, lead, w.rand);
}

/** One guess at where the player will be in `lead` seconds. Sometimes assumes they are going for a pickup. */
function target(w, lead, noise, useBait = true) {
    const p = focus(w);
    let pred;
    const pk = useBait && w.pickups.find((k) => Math.hypot(k.x - p.x, k.y - p.y) < 300);
    if (pk && w.rand() < 0.4) pred = { x: pk.x, y: pk.y, hx: 0, hy: 0 };
    else pred = predict(w, lead);
    pred.x += (w.rand() - 0.5) * noise;
    pred.y += (w.rand() - 0.5) * noise;
    note(w, pred.x, pred.y);
    return pred;
}

/** Which way a barrier should run to block this heading: 'v' (a vertical wall) stops horizontal travel. */
function across(w, pred) {
    if (Math.abs(pred.hx) > Math.abs(pred.hy)) return 'v';
    if (Math.abs(pred.hy) > Math.abs(pred.hx)) return 'h';
    return w.rand() < 0.5 ? 'v' : 'h';
}

const blockSize = (w) => 36 + w.rand() * 18;

function patternCutoff(w, d, warn, noise) {
    const pred = target(w, warn + 0.1, noise);
    const size = blockSize(w), life = 4 + w.rand() * 2.5;
    spawnBlock(w, pred.x, pred.y, size, warn, life);
    if (d > 0.25 && w.rand() < 0.6) {            // flank it so sidestepping is not enough
        const vertical = across(w, pred) === 'v';
        const off = size + 52;
        const [ox, oy] = vertical ? [0, off] : [off, 0];
        spawnBlock(w, pred.x + ox, pred.y + oy, size * 0.8, warn, life);
        spawnBlock(w, pred.x - ox, pred.y - oy, size * 0.8, warn, life);
    }
}

/** Hedge: several independent guesses, so a player who is not perfectly habitual still gets boxed in. */
function patternNet(w, d, warn, noise) {
    const n = 2 + (d > 0.5 ? 1 : 0);
    const seen = [];
    for (let i = 0; i < n * 3 && seen.length < n; i++) {
        const pred = predict(w, warn + 0.1);
        if (seen.some((q) => Math.hypot(q.x - pred.x, q.y - pred.y) < 80)) continue;
        seen.push(pred);
        note(w, pred.x, pred.y);
        spawnBlock(w, pred.x + (w.rand() - 0.5) * noise, pred.y + (w.rand() - 0.5) * noise, blockSize(w), warn, 4.5);
    }
    if (!seen.length) patternCutoff(w, d, warn, noise);
}

/** Block where they are going, and close the door behind them. */
function patternPincer(w, d, warn, noise) {
    const p = focus(w);
    const pred = target(w, warn + 0.1, noise, false);
    spawnBlock(w, pred.x, pred.y, blockSize(w) + 8, warn, 5);
    let bx = -pred.hx, by = -pred.hy;
    if (!bx && !by) { bx = w.rand() < 0.5 ? 1 : -1; by = 0; }
    const l = Math.hypot(bx, by);
    bx /= l; by /= l;
    const cx = p.x + bx * 120, cy = p.y + by * 120;   // behind the player
    note(w, cx, cy);
    for (let i = -1; i <= 1; i++) spawnBlock(w, cx - by * i * 50, cy + bx * i * 50, 38, warn + 0.15, 4);
}

function patternBeam(w, d, warn, noise) {
    const bw = warn + 0.25;
    const pred = target(w, bw + 0.15, noise * 0.5);
    const axis = across(w, pred);
    const th = lerp(34, 52, d);
    spawnBeam(w, axis, axis === 'v' ? pred.x : pred.y, axis === 'v' ? pred.y : pred.x, th, bw);
    if (d > 0.5 && w.rand() < 0.45) {                   // a second one crossing the first
        spawnBeam(w, axis === 'v' ? 'h' : 'v', axis === 'v' ? pred.y : pred.x, axis === 'v' ? pred.x : pred.y, th * 0.8, bw + 0.15);
    }
}

function patternShot(w, d, warn, noise) {
    const speed = lerp(260, 400, d);
    const p = w.player;
    // Fire from just inside the visible edge so the telegraph can be seen.
    const side = (w.rand() * 4) | 0;
    const u = (w.rand() * 2 - 1);
    const sx = p.x + (side === 0 ? -VIEW_HW + 18 : side === 1 ? VIEW_HW - 18 : u * VIEW_HW * 0.9);
    const sy = p.y + (side === 2 ? -VIEW_HH + 18 : side === 3 ? VIEW_HH - 18 : u * VIEW_HH * 0.9);
    const sw = 0.55;
    let pred = { x: p.x, y: p.y };
    for (let i = 0; i < 3; i++) {   // intercept: aim at where they will be when the shot arrives
        const travel = Math.hypot(pred.x - sx, pred.y - sy) / speed;
        pred = predict(w, sw + travel);
    }
    pred.x += (w.rand() - 0.5) * noise * 0.5;
    pred.y += (w.rand() - 0.5) * noise * 0.5;
    note(w, pred.x, pred.y);
    const fan = d > 0.35 ? 1 + ((w.rand() * 3) | 0) : 0;       // volley of 1, 3, 5 or 7
    const base = Math.atan2(pred.y - sy, pred.x - sx), dist = Math.hypot(pred.x - sx, pred.y - sy) || 1;
    for (let k = -fan; k <= fan; k++) {
        const a = base + k * 0.17;
        spawnShot(w, sx, sy, sx + Math.cos(a) * dist, sy + Math.sin(a) * dist, speed, sw);
    }
}

function patternTrap(w, d, warn, noise) {
    const hs = w.ai.hotspot();
    const p = w.player;
    if (w.decoy || hs.heat < 1.2 || Math.hypot(hs.x - p.x, hs.y - p.y) > 200) return patternCutoff(w, d, warn, noise);
    note(w, hs.x, hs.y);
    spawnBlock(w, hs.x, hs.y, 64, warn + 0.15, 5);
    spawnBlock(w, hs.x + 64, hs.y, 42, warn + 0.15, 5);
    spawnBlock(w, hs.x - 64, hs.y, 42, warn + 0.15, 5);
}

function patternWall(w, d, warn, noise) {
    const pred = target(w, warn + 0.3, noise * 0.5);
    const vertical = across(w, pred) === 'v';
    const size = 34, step = 44, n = 11;
    const gapAt = 1 + ((w.rand() * (n - 3)) | 0);          // two cells left open
    for (let i = 0; i < n; i++) {
        if (i === gapAt || i === gapAt + 1) continue;
        const o = (i - (n - 1) / 2) * step;
        spawnBlock(w, pred.x + (vertical ? 0 : o), pred.y + (vertical ? o : 0), size, warn + 0.3, 3);
    }
}

function director(w, dt) {
    w.spawnIn -= dt;
    if (w.spawnIn > 0 || w.hazards.length > MAX_HAZARDS) return;
    const d = difficulty(w);
    w.spawnIn = lerp(1.25, 0.28, d) * (0.85 + w.rand() * 0.3);

    const warn = lerp(0.9, 0.5, d);
    const noise = lerp(70, 6, d);
    const t = w.t;
    // [weight, fn]; patterns unlock as the run goes on.
    const menu = [[4, patternCutoff]];
    if (t > 5) menu.push([2 + d * 2, patternShot]);
    if (t > 10) menu.push([2, patternNet], [1.5 + d * 2, patternBeam]);
    if (t > 16) menu.push([1.5 + d, patternTrap], [2, patternPincer]);
    if (t > 28) menu.push([1 + d * 1.5, patternWall]);

    const moves = 1 + (t > 35 && w.rand() < d * 0.8 ? 1 : 0) + (t > 90 && w.rand() < d * 0.5 ? 1 : 0);
    for (let m = 0; m < moves; m++) {
        let r = w.rand() * menu.reduce((s, e) => s + e[0], 0);
        for (const [wt, fn] of menu) {
            r -= wt;
            if (r <= 0) { fn(w, d, warn, noise); break; }
        }
    }
    w.events.push('warn');
}

function spawnPickup(w) {
    if (!w.loadout.length) return;
    const p = w.player;
    for (let i = 0; i < 30; i++) {
        const a = w.rand() * Math.PI * 2, r = 150 + w.rand() * 170;
        const x = p.x + Math.cos(a) * r, y = p.y + Math.sin(a) * r;
        if (nearHazard(w, x, y, 56)) continue;
        w.pickups.push({ type: w.loadout[(w.rand() * w.loadout.length) | 0], x, y, age: 0, life: 12 });
        return;
    }
}

function spawnCoin(w) {
    const p = w.player;
    for (let i = 0; i < 20; i++) {
        const a = w.rand() * Math.PI * 2, r = 70 + w.rand() * 170;
        const x = p.x + Math.cos(a) * r, y = p.y + Math.sin(a) * r;
        if (nearHazard(w, x, y, 36)) continue;
        w.coins.push({ x, y, age: 0, life: 9 });
        return;
    }
}

// ------------------------------------------------------------------ pulse
export function pulse(w, x, y) {
    ring(w, x, y, PULSE_R, 0.55);
    let n = 0;
    w.hazards = w.hazards.filter((h) => {
        if (gap(h, x, y, PULSE_R) > 0) return true;
        burst(w, h.type === 'beam' ? x : h.x, h.type === 'beam' ? y : h.y, 6, 200);
        n++;
        return false;
    });
    w.bonus += n * 15;
    w.events.push('pulse');
}

// ------------------------------------------------------------------ step
export function step(w, dir, dt = DT) {
    stepFx(w, dt);
    if (!w.alive) return;

    const p = w.player;
    w.t += dt;
    p.inv = Math.max(0, p.inv - dt);
    w.phaseT = Math.max(0, w.phaseT - dt);
    w.magnetT = Math.max(0, w.magnetT - dt);
    w.slowT = Math.max(0, w.slowT - dt);
    const hdt = w.slowT > 0 ? dt * 0.5 : dt;       // Akari's world runs at half speed while slowed

    const len = Math.hypot(dir.x, dir.y);
    if (len > 0) {
        const k = Math.min(1, len) / len;
        p.x += dir.x * k * SPEED * dt;
        p.y += dir.y * k * SPEED * dt;
    }
    w.ai.observe(p, dir, dt);
    director(w, hdt);

    // lure: a wandering decoy that Akari mistakes for the player
    const dc = w.decoy;
    if (dc) {
        dc.t -= dt;
        dc.turn -= dt;
        if (dc.turn <= 0) {
            const a = ((w.rand() * 8) | 0) * (Math.PI / 4);
            const sp = w.rand() < 0.25 ? 0 : 140;
            dc.vx = Math.cos(a) * sp; dc.vy = Math.sin(a) * sp;
            dc.turn = 0.5 + w.rand() * 0.8;
        }
        dc.x += dc.vx * dt; dc.y += dc.vy * dt;
        if (dc.t <= 0) { burst(w, dc.x, dc.y, 10, 120); w.decoy = null; }
    }

    // pickups
    w.pickupIn -= dt;
    if (w.pickupIn <= 0 && w.pickups.length < 2) {
        spawnPickup(w);
        w.pickupIn = 6 + w.rand() * 6;
    }
    w.pickups = w.pickups.filter((k) => {
        k.age += dt;
        if (k.age > k.life || Math.hypot(k.x - p.x, k.y - p.y) > 700) return false;
        if (Math.hypot(k.x - p.x, k.y - p.y) > PR + 14) return true;
        w.bonus += 50;
        ring(w, p.x, p.y, 40, 0.4);
        switch (k.type) {
            case 'shield': if (!p.shield) p.shield = 1; else w.bonus += 50; break;
            case 'pulse': pulse(w, p.x, p.y); break;
            case 'slow': w.slowT = 4; break;
            case 'phase': w.phaseT = 3; break;
            case 'magnet': w.magnetT = 10; break;
            case 'lure': w.decoy = { x: p.x, y: p.y, vx: 0, vy: 0, t: 7, turn: 0 }; break;
        }
        w.events.push(k.type === 'shield' ? 'shield' : k.type === 'pulse' ? 'pulse' : 'power');
        return false;
    });

    // coins
    w.coinIn -= dt;
    if (w.coinIn <= 0) {
        if (w.coins.length < 5) spawnCoin(w);
        w.coinIn = 1 + w.rand() * 1.4;
    }
    w.coins = w.coins.filter((c) => {
        c.age += dt;
        const d = Math.hypot(c.x - p.x, c.y - p.y);
        if (c.age > c.life || d > 700) return false;
        if (w.magnetT > 0 && d < 280) {
            c.x += ((p.x - c.x) / d) * 420 * dt;
            c.y += ((p.y - c.y) / d) * 420 * dt;
        }
        if (d > PR + 9) return true;
        w.coinsEarned++;
        w.events.push('coin');
        return false;
    });

    // hazards
    const out = [];
    for (const h of w.hazards) {
        const was = isSolid(h);
        h.age += hdt;
        if (h.type === 'shot' && h.age >= h.warn) {
            h.x += h.vx * hdt;
            h.y += h.vy * hdt;
        }
        const far = Math.abs((h.type === 'beam' ? p.x : h.x) - p.x) > CULL || Math.abs((h.type === 'beam' ? p.y : h.y) - p.y) > CULL;
        if (far || (h.type === 'shot' && h.age > 6)) continue;
        if (h.type !== 'shot' && h.age >= h.warn + h.life) continue;
        if (!was && isSolid(h)) w.events.push('solid');
        if (isSolid(h)) {
            const g = gap(h, p.x, p.y, PR);
            if (g < 0 && p.inv <= 0 && w.phaseT <= 0) {
                if (p.shield) {
                    p.shield = 0;
                    p.inv = 1.2;
                    ring(w, p.x, p.y, 70, 0.5);
                    burst(w, p.x, p.y, 14);
                    w.events.push('break');
                    if (h.type !== 'beam') { burst(w, h.x, h.y, 8); continue; }
                } else {
                    w.alive = false;
                    burst(w, p.x, p.y, 40, 280);
                    ring(w, p.x, p.y, 120, 0.7);
                    w.events.push('die');
                }
            } else if (g < 12 && !h.grazed && g >= 0) {
                h.grazed = true;
                w.grazes++;
                w.bonus += 20;
                w.coinsEarned++;
                w.events.push('graze');
            }
        }
        out.push(h);
    }
    w.hazards = out;
    for (const g of w.ghosts) g.t -= dt;
    w.ghosts = w.ghosts.filter((g) => g.t > 0);
}

function stepFx(w, dt) {
    for (const q of w.particles) { q.x += q.vx * dt; q.y += q.vy * dt; q.vx *= 0.96; q.vy *= 0.96; q.life -= dt; }
    w.particles = w.particles.filter((q) => q.life > 0);
    for (const r of w.rings) r.life -= dt;
    w.rings = w.rings.filter((r) => r.life > 0);
}

export { isSolid, rectOf };
