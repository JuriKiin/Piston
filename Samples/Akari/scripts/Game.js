import { Entity } from '@piston/Entity.js';
import { EntityRegistry } from '@piston/EntityRegistry.js';
import Constants from '@piston/static/Constants.js';
import { input } from './input.js';
import { sfx } from './audio.js';
import { newWorld, step, score, isSolid, rectOf, W, H, DT, ZOOM, VIEW_HW, VIEW_HH, PR } from './sim.js';
import { PICKUPS, SLOT_COSTS, profile, persist, resetProfile, owned, toggleLoadout, buyPickup, buySlot } from './data.js';
import { drawGlyph } from './glyph.js';

const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const MENU_MODES = ['title', 'loadout', 'shop', 'dead', 'howto', 'settings'];

/**
 * The whole game is this one entity: it runs the simulation (sim.js) and draws every screen itself on Canvas2D. It lives in Screen space, so the
 * camera never moves it; draw() maps Akari's fixed 960 x 640 design onto whatever canvas it gets, letterboxed (the export uses the project's
 * 1920 x 1280 resolution, so it stays sharp on high-density screens).
 */
export class AkariGame extends Entity {
    static description = 'Akari: simulation, menus and rendering for the whole game. Place one in an empty scene.';
    constructor() {
        super();
        this.tag = 'AkariGame';
        this.sceneId = 'akari';
        this.space = 'Screen';
        this.transform.position.x = 0;
        this.transform.position.y = 0;
        this.transform.size.x = W;
        this.transform.size.y = H;
        this.canvas = null;
        this.view = { scale: 1, offsetX: 0, offsetY: 0 };   // design (W x H) -> canvas pixels, refreshed every draw
        this.mode = 'title';          // title | loadout | shop | howto | settings | play | dead
        this.confirmReset = false;
        this.cursor = 0;
        this.regions = [];            // clickable rows from the last draw: { x, y, w, h, idx }
        this.paused = false;
        this.w = newWorld(undefined, []);
        this.deadFor = 0;
        this.newBest = false;
        this.earned = 0;              // coins banked by the run that just ended
        this.shake = 0;
        this.cam = { x: 0, y: 0 };
        this.clock = 0;               // wall clock for UI animation, runs while paused too
    }

    start(canvas) {
        this.canvas = canvas ?? null;
        input.attach(canvas);
        input.clear();
    }

    /** The editor's Stop (and undo) restores a snapshot: whatever run was in progress is dropped and the game is back on the title screen. */
    restoreEditState(state) {
        super.restoreEditState(state);
        this.mode = 'title';
        this.cursor = 0;
        this.paused = false;
        this.confirmReset = false;
        this.w = newWorld(undefined, []);
        this.cam = { x: 0, y: 0 };
        this.shake = 0;
        this.flash = null;
        input.clear();
    }

    begin() {
        this.w = newWorld(undefined, [...profile.loadout]);
        this.cam = { x: 0, y: 0 };
        this.mode = 'play';
        this.paused = false;
        this.deadFor = 0;
        this.newBest = false;
        sfx.play('start');
    }

    go(mode, cursor = 0) { this.mode = mode; this.cursor = cursor; this.confirmReset = false; }

    /** The rows of whichever menu is showing. */
    items() {
        if (this.mode === 'title') return [{ label: 'PLAY', act: 'loadout' }, { label: 'SHOP', act: 'shop' }, { label: 'HOW TO PLAY', act: 'howto' }, { label: 'SETTINGS', act: 'settings' }];
        if (this.mode === 'howto') return [{ label: 'BACK', act: 'title' }];
        if (this.mode === 'settings') {
            const st = profile.settings, on = (b) => (b ? 'ON' : 'OFF');
            return [
                { label: `SOUND   ${on(!sfx.muted)}`, act: 'sound' },
                { label: `SCREEN SHAKE   ${on(st.shake)}`, act: 'shake' },
                { label: `AKARI'S EYE   ${on(st.eye)}`, act: 'eye' },
                { label: 'FULLSCREEN', act: 'fullscreen' },
                { label: this.confirmReset ? 'SURE? PRESS AGAIN' : 'RESET PROGRESS', act: 'reset' },
                { label: 'BACK', act: 'title' },
            ];
        }
        if (this.mode === 'dead') return [{ label: 'PLAY AGAIN', act: 'loadout' }, { label: 'SHOP', act: 'shop' }];
        if (this.mode === 'loadout') {
            return [
                ...PICKUPS.map((d) => ({ def: d, act: 'toggle' })),
                { label: 'START RUN', act: 'start' },
                { label: 'BACK', act: 'title' },
            ];
        }
        return [
            ...PICKUPS.map((d) => ({ def: d, act: 'buy' })),
            { slot: 3, act: 'slot' },
            { slot: 4, act: 'slot' },
            { label: 'BACK', act: 'title' },
        ];
    }

    activate(it) {
        switch (it.act) {
            case 'loadout': this.go('loadout', PICKUPS.length); break;
            case 'shop': this.go('shop'); break;
            case 'title': this.go('title'); break;
            case 'start': this.begin(); break;
            case 'howto': this.go('howto'); break;
            case 'settings': this.go('settings'); break;
            case 'sound': sfx.toggleMute(); sfx.play('tick'); break;
            case 'shake': profile.settings.shake = !profile.settings.shake; persist(); sfx.play('tick'); break;
            case 'eye': profile.settings.eye = !profile.settings.eye; persist(); sfx.play('tick'); break;
            case 'fullscreen': this.toggleFullscreen(); break;
            case 'reset':
                if (!this.confirmReset) { this.confirmReset = true; sfx.play('deny'); break; }
                resetProfile(); this.confirmReset = false; sfx.play('break');
                break;
            case 'toggle': sfx.play(toggleLoadout(it.def.id) ? 'shield' : 'deny'); break;
            case 'buy': this.purchase(buyPickup(it.def.id)); break;
            case 'slot': this.purchase(it.slot === profile.slots + 1 && buySlot()); break;
        }
    }

    toggleFullscreen() {
        if (document.fullscreenElement) document.exitFullscreen?.();
        else document.documentElement.requestFullscreen?.().catch(() => {});
    }

    purchase(ok) {
        sfx.play(ok ? 'shield' : 'deny');
        this.flash = { idx: this.cursor, t: ok ? 0.45 : 0, no: !ok ? 0.3 : 0 };
    }

    /** Client (CSS) pixels -> virtual game coordinates. */
    toVirtual(px, py) {
        const c = this.canvas, v = this.view;
        const r = c.getBoundingClientRect?.() ?? { left: 0, top: 0, width: c.width, height: c.height };
        const cx = (px - r.left) * (c.width / (r.width || c.width)), cy = (py - r.top) * (c.height / (r.height || c.height));
        return { x: (cx - v.offsetX) / v.scale, y: (cy - v.offsetY) / v.scale };
    }

    updateMenu(confirm, tap, pause) {
        const items = this.items();
        const n = items.length;
        if (this.cursor >= n) this.cursor = n - 1;
        if (this.mode === 'dead' && this.deadFor < 0.9) return;
        const grid = this.mode === 'shop';   // 3-column card grid: left/right step, up/down jump a row
        const move = (d) => { this.cursor = d; this.confirmReset = false; sfx.play('tick'); };
        const back = n - 1;   // in the shop the last item is the back arrow, not a card
        const c = this.cursor;
        if (input.take('up')) move(grid ? (c === back ? back : c < 3 ? back : c - 3) : (c + n - 1) % n);
        if (input.take('down')) move(grid ? (c === back ? 0 : c + 3 < back ? c + 3 : c < 6 ? back - 1 : c) : (c + 1) % n);
        if (input.take('left')) { if (grid && c !== back && c % 3 > 0) move(c - 1); }
        if (input.take('right')) { if (grid && c !== back && c % 3 < 2 && c + 1 < back) move(c + 1); }
        if (tap && input.tapPos && this.canvas) {
            const q = this.toVirtual(input.tapPos.x, input.tapPos.y);
            const hit = this.regions.find((r) => q.x >= r.x && q.x <= r.x + r.w && q.y >= r.y && q.y <= r.y + r.h);
            if (hit) { this.cursor = hit.idx; this.activate(items[hit.idx]); return; }
        }
        if (confirm) { sfx.unlock(); this.activate(items[this.cursor]); }
        else if (pause && this.mode !== 'title') this.go('title');
    }

    update() {
        if (Constants.DELTA_TIME <= 0) return;   // frozen (time scale 0): the sim steps at its own fixed DT, so it simply waits
        const dt = DT;
        this.clock += dt;
        this.shake *= 0.9;
        if (this.flash) { this.flash.t -= dt; this.flash.no -= dt; if (this.flash.t <= 0 && this.flash.no <= 0) this.flash = null; }
        this.cam.x += (this.w.player.x - this.cam.x) * 0.18;
        this.cam.y += (this.w.player.y - this.cam.y) * 0.18;

        if (input.take('mute')) sfx.toggleMute();
        if (input.take('fullscreen')) this.toggleFullscreen();
        const confirm = input.take('confirm'), tap = input.take('tap'), restart = input.take('restart');
        const pause = input.take('pause'), blur = input.take('blur');

        if (this.mode === 'dead') {
            this.deadFor += dt;
            step(this.w, { x: 0, y: 0 }, dt);   // lets particles finish
        }
        if (MENU_MODES.includes(this.mode)) {
            this.updateMenu(confirm, tap, pause);
            input.clear();
            return;
        }

        if (blur) this.paused = true;
        else if (pause) this.paused = !this.paused;
        if (this.paused) {
            if (tap && input.touchSeen) this.paused = false;
            if (restart) this.begin();
            input.clear();
            return;
        }
        if (restart) { this.begin(); input.clear(); return; }

        const w = this.w;
        step(w, input.dir(), dt);
        for (const e of w.events) {
            sfx.play(e);
            if (!profile.settings.shake) continue;
            if (e === 'die') this.shake = 14;
            if (e === 'break' || e === 'pulse') this.shake = Math.max(this.shake, 6);
        }
        w.events.length = 0;
        if (!w.alive) {
            this.go('dead');
            this.deadFor = 0;
            const s = score(w);
            this.earned = w.coinsEarned;
            profile.coins += this.earned;
            if (s > profile.best) { profile.best = s; this.newBest = true; }
            persist();
        }
        input.clear();
    }

    // ------------------------------------------------------------------ drawing
    draw(ctx) {
        const cw = ctx.canvas?.width ?? this.canvas?.width ?? W, ch = ctx.canvas?.height ?? this.canvas?.height ?? H;
        const scale = Math.min(cw / W, ch / H);
        this.view = { scale, offsetX: (cw - W * scale) / 2, offsetY: (ch - H * scale) / 2 };
        ctx.save();
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, cw, ch);
        ctx.translate(this.view.offsetX, this.view.offsetY);
        ctx.scale(scale, scale);
        ctx.beginPath();
        ctx.rect(0, 0, W, H);
        ctx.clip();
        this.drawScreen(ctx);
        ctx.restore();
    }

    /** Everything, in design coordinates (0..W, 0..H). */
    drawScreen(ctx) {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, W, H);
        this.regions = [];
        if (MENU_MODES.includes(this.mode) && this.mode !== 'dead') {
            if (this.mode === 'title') this.drawDemo(ctx);
        } else {
            ctx.save();
            const sh = this.shake > 0.3 ? this.shake : 0;
            ctx.translate(W / 2 + (Math.random() - 0.5) * sh, H / 2 + (Math.random() - 0.5) * sh);
            ctx.scale(ZOOM, ZOOM);
            ctx.translate(-this.cam.x, -this.cam.y);
            this.drawGrid(ctx);
            this.drawWorld(ctx);
            ctx.restore();
            if (this.mode === 'play') this.drawPointers(ctx);
        }

        if (this.mode === 'play') this.drawHud(ctx);
        if (this.mode === 'title') this.drawTitle(ctx);
        if (this.mode === 'loadout') this.drawStore(ctx);
        if (this.mode === 'shop') this.drawShop(ctx);
        if (this.mode === 'howto') this.drawHowTo(ctx);
        if (this.mode === 'settings') this.drawSettings(ctx);
        if (this.mode === 'dead' && this.deadFor > 0.5) this.drawDead(ctx);
        if (this.paused && this.mode === 'play') this.drawPause(ctx);
        if (input.stick && this.mode === 'play') this.drawStick(ctx);
    }

    /** A sparse dot grid so movement reads on an otherwise empty, infinite floor. */
    drawGrid(ctx) {
        const S = 80, x0 = Math.floor((this.cam.x - VIEW_HW) / S) * S, y0 = Math.floor((this.cam.y - VIEW_HH) / S) * S;
        ctx.fillStyle = '#fff';
        ctx.globalAlpha = 0.28;
        for (let x = x0; x <= this.cam.x + VIEW_HW + S; x += S) {
            for (let y = y0; y <= this.cam.y + VIEW_HH + S; y += S) ctx.fillRect(x - 1, y - 1, 2, 2);
        }
        ctx.globalAlpha = 1;
    }

    /** Small arrows on the screen edge toward pickups that are out of view. */
    drawPointers(ctx) {
        for (const k of this.w.pickups) {
            const dx = (k.x - this.cam.x) * ZOOM, dy = (k.y - this.cam.y) * ZOOM;
            if (Math.abs(dx) < W / 2 - 20 && Math.abs(dy) < H / 2 - 20) continue;
            const a = Math.atan2(dy, dx);
            const s = Math.min((W / 2 - 34) / Math.abs(Math.cos(a) || 1e-6), (H / 2 - 34) / Math.abs(Math.sin(a) || 1e-6));
            const x = W / 2 + Math.cos(a) * s, y = H / 2 + Math.sin(a) * s;
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(a);
            ctx.globalAlpha = 0.6;
            ctx.strokeStyle = '#fff';
            ctx.lineWidth = 2;
            ctx.beginPath(); ctx.moveTo(-6, -7); ctx.lineTo(6, 0); ctx.lineTo(-6, 7); ctx.stroke();
            ctx.restore();
        }
        ctx.globalAlpha = 1;
    }

    drawWorld(ctx) {
        const w = this.w, c = this.clock;

        // hazards: hollow while telegraphing (a fill grows inside as it nears), solid white when live
        for (const h of w.hazards) {
            const solid = isSolid(h);
            const prog = Math.min(1, h.age / h.warn);
            ctx.lineWidth = 2;
            ctx.strokeStyle = '#fff';
            ctx.fillStyle = '#fff';
            if (h.type === 'block') {
                const x = h.x - h.w / 2, y = h.y - h.h / 2;
                if (solid) {
                    const left = h.warn + h.life - h.age;
                    ctx.globalAlpha = left < 0.5 ? 0.35 + 0.65 * ((Math.floor(c * 24) & 1) ? 1 : 0.2) : 1;
                    ctx.fillRect(x, y, h.w, h.h);
                    ctx.globalAlpha = 1;
                } else {
                    ctx.setLineDash([6, 5]);
                    ctx.strokeRect(x + 1, y + 1, h.w - 2, h.h - 2);
                    ctx.setLineDash([]);
                    const s = prog * (h.w - 8);
                    ctx.fillRect(h.x - s / 2, h.y - s / 2, s, s);
                }
            } else if (h.type === 'beam') {
                const b = rectOf(h);
                if (solid) {
                    ctx.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
                } else {
                    const blink = prog > 0.7 && (Math.floor(c * 20) & 1);
                    ctx.globalAlpha = blink ? 1 : 0.55;
                    ctx.setLineDash([10, 8]);
                    ctx.beginPath();
                    if (h.axis === 'h') { ctx.moveTo(b.x0, h.c); ctx.lineTo(b.x1, h.c); }
                    else { ctx.moveTo(h.c, b.y0); ctx.lineTo(h.c, b.y1); }
                    ctx.stroke();
                    ctx.setLineDash([]);
                    ctx.lineWidth = 1;
                    ctx.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
                    ctx.globalAlpha = 1;
                }
            } else {   // shot
                if (solid) {
                    ctx.save();
                    ctx.translate(h.x, h.y);
                    ctx.rotate(Math.atan2(h.vy, h.vx) + Math.PI / 4);
                    ctx.fillRect(-h.r * 0.75, -h.r * 0.75, h.r * 1.5, h.r * 1.5);
                    ctx.restore();
                } else {
                    ctx.globalAlpha = 0.5;
                    ctx.lineWidth = 1;
                    ctx.setLineDash([2, 8]);
                    ctx.beginPath(); ctx.moveTo(h.sx, h.sy); ctx.lineTo(h.tx + (h.tx - h.sx), h.ty + (h.ty - h.sy)); ctx.stroke();
                    ctx.setLineDash([]);
                    ctx.globalAlpha = 1;
                    ctx.lineWidth = 2;
                    ctx.beginPath(); ctx.arc(h.sx, h.sy, 6 + 10 * (1 - prog), 0, Math.PI * 2); ctx.stroke();
                }
            }
        }

        // pickups: hollow circles with a glyph, blink when about to vanish
        for (const k of w.pickups) {
            const left = k.life - k.age;
            if (left < 3 && (Math.floor(c * 8) & 1)) continue;
            const r = 13 + Math.sin(c * 5) * 1.5;
            ctx.lineWidth = 2;
            ctx.strokeStyle = '#fff';
            ctx.beginPath(); ctx.arc(k.x, k.y, r, 0, Math.PI * 2); ctx.stroke();
            drawGlyph(ctx, k.type, k.x, k.y, 1);
        }

        // coins: small ring with a dot
        for (const k of w.coins) {
            if (k.life - k.age < 2 && (Math.floor(c * 10) & 1)) continue;
            ctx.strokeStyle = '#fff';
            ctx.fillStyle = '#fff';
            ctx.lineWidth = 1.5;
            const r = 5.5 + Math.sin(c * 6 + k.x) * 0.6;
            ctx.beginPath(); ctx.arc(k.x, k.y, r, 0, Math.PI * 2); ctx.stroke();
            ctx.fillRect(k.x - 1, k.y - 1, 2, 2);
        }

        // lure: a hollow echo of the player
        if (w.decoy) {
            const d = w.decoy;
            ctx.strokeStyle = '#fff';
            ctx.lineWidth = 2;
            ctx.globalAlpha = d.t < 1.5 && (Math.floor(c * 10) & 1) ? 0.3 : 0.9;
            ctx.beginPath(); ctx.arc(d.x, d.y, PR, 0, Math.PI * 2); ctx.stroke();
            ctx.setLineDash([3, 4]);
            ctx.beginPath(); ctx.arc(d.x, d.y, PR + 6, 0, Math.PI * 2); ctx.stroke();
            ctx.setLineDash([]);
            ctx.globalAlpha = 1;
        }

        // Akari's guesses: fading eyes where it thinks you are headed
        if (w.alive && profile.settings.eye) {
            for (const g of w.ghosts) {
                const a = Math.max(0, g.t / 0.6);
                ctx.globalAlpha = a * 0.8;
                ctx.lineWidth = 1.5;
                ctx.strokeStyle = '#fff';
                const r = 8 + (1 - a) * 14;
                ctx.beginPath(); ctx.arc(g.x, g.y, r, 0, Math.PI * 2); ctx.stroke();
                ctx.beginPath();
                ctx.moveTo(g.x - r - 5, g.y); ctx.lineTo(g.x - r + 4, g.y); ctx.moveTo(g.x + r - 4, g.y); ctx.lineTo(g.x + r + 5, g.y);
                ctx.moveTo(g.x, g.y - r - 5); ctx.lineTo(g.x, g.y - r + 4); ctx.moveTo(g.x, g.y + r - 4); ctx.lineTo(g.x, g.y + r + 5);
                ctx.stroke();
            }
            ctx.globalAlpha = 1;
        }

        // rings and particles
        ctx.strokeStyle = '#fff';
        for (const r of w.rings) {
            const k = 1 - r.life / r.max;
            ctx.globalAlpha = 1 - k;
            ctx.lineWidth = 2;
            ctx.beginPath(); ctx.arc(r.x, r.y, r.r * (1 - Math.pow(1 - k, 3)), 0, Math.PI * 2); ctx.stroke();
        }
        ctx.fillStyle = '#fff';
        for (const q of w.particles) {
            ctx.globalAlpha = Math.max(0, q.life / q.max);
            ctx.fillRect(q.x - 1.5, q.y - 1.5, 3, 3);
        }
        ctx.globalAlpha = 1;

        // player
        const p = w.player;
        if (w.alive) {
            const blink = p.inv > 0 && (Math.floor(c * 20) & 1);
            ctx.globalAlpha = blink ? 0.3 : 1;
            ctx.fillStyle = '#000';
            ctx.beginPath(); ctx.arc(p.x, p.y, PR + 3, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#fff';
            if (w.phaseT > 0) {
                ctx.strokeStyle = '#fff';
                ctx.lineWidth = 2;
                ctx.globalAlpha = w.phaseT < 1 && (Math.floor(c * 12) & 1) ? 0.3 : 0.9;
                ctx.beginPath(); ctx.arc(p.x, p.y, PR, 0, Math.PI * 2); ctx.stroke();
            } else {
                ctx.beginPath(); ctx.arc(p.x, p.y, PR, 0, Math.PI * 2); ctx.fill();
            }
            if (p.shield) {
                ctx.strokeStyle = '#fff';
                ctx.lineWidth = 2;
                ctx.beginPath(); ctx.arc(p.x, p.y, PR + 7, 0, Math.PI * 2); ctx.stroke();
            }
            ctx.globalAlpha = 1;
        }
    }

    /** Behind the title: a slow orbiting dot being "watched". */
    drawDemo(ctx) {
        const c = this.clock;
        const cx = W / 2, cy = H - 90;
        const x = cx + Math.cos(c * 0.9) * 300, y = cy + Math.sin(c * 1.7) * 28;
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(x, y, PR, 0, Math.PI * 2); ctx.fill();
        const gx = cx + Math.cos((c + 0.7) * 0.9) * 300, gy = cy + Math.sin((c + 0.7) * 1.7) * 28;
        ctx.strokeStyle = '#fff';
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(gx, gy, 16, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([3, 6]);
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(gx, gy); ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
    }

    text(ctx, str, x, y, size, { align = 'center', weight = 300, alpha = 1, font = FONT, spacing = 0 } = {}) {
        ctx.font = `${weight} ${size}px ${font}`;
        ctx.textAlign = align;
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#fff';
        ctx.globalAlpha = alpha;
        if ('letterSpacing' in ctx) ctx.letterSpacing = `${spacing}px`;
        ctx.fillText(str, x, y);
        if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
        ctx.globalAlpha = 1;
    }

    drawHud(ctx) {
        const w = this.w;
        this.text(ctx, String(score(w)).padStart(5, '0'), 24, 30, 26, { align: 'left', font: MONO, weight: 400 });
        this.text(ctx, 'BEST ' + String(Math.max(profile.best, score(w))).padStart(5, '0'), W - 24, 30, 16, { align: 'right', font: MONO, alpha: 0.6 });
        const sec = Math.floor(w.t);
        this.text(ctx, `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`, W / 2, 30, 16, { font: MONO, alpha: 0.6 });
        this.coinTag(ctx, 24, 60, w.coinsEarned, 'left');

        // active effects along the bottom, each with a draining bar
        const fx = [['slow', w.slowT, 4], ['phase', w.phaseT, 3], ['magnet', w.magnetT, 10], ['lure', w.decoy ? w.decoy.t : 0, 7]].filter((e) => e[1] > 0);
        fx.forEach(([id, t, max], i) => {
            const x = W / 2 + (i - (fx.length - 1) / 2) * 70, y = H - 40;
            drawGlyph(ctx, id, x, y, 1.2);
            ctx.fillStyle = '#fff';
            ctx.fillRect(x - 18, y + 16, 36 * Math.min(1, t / max), 2);
        });
    }

    coinTag(ctx, x, y, n, align = 'left', alpha = 1) {
        const label = String(n);
        ctx.font = `400 18px ${MONO}`;
        const tw = ctx.measureText(label).width;
        const left = align === 'center' ? x - (tw + 22) / 2 : align === 'right' ? x - tw - 22 : x;
        ctx.strokeStyle = '#fff';
        ctx.fillStyle = '#fff';
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = alpha;
        ctx.beginPath(); ctx.arc(left + 6, y, 5.5, 0, Math.PI * 2); ctx.stroke();
        ctx.fillRect(left + 5, y - 1, 2, 2);
        ctx.globalAlpha = 1;
        this.text(ctx, label, left + 20, y, 18, { align: 'left', font: MONO, weight: 400, alpha });
    }

    blink() { return 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(this.clock * 4)); }

    /** Centered vertical list; records click regions. */
    drawList(ctx, items, y0, rowH = 48) {
        items.forEach((it, i) => {
            const y = y0 + i * rowH, on = i === this.cursor;
            this.regions.push({ x: W / 2 - 160, y: y - rowH / 2, w: 320, h: rowH, idx: i });
            this.text(ctx, (on ? '›  ' : '') + it.label + (on ? '  ‹' : ''), W / 2, y, 22, { weight: on ? 500 : 300, alpha: on ? 1 : 0.55, spacing: 6 });
        });
    }

    drawTitle(ctx) {
        this.text(ctx, 'AKARI', W / 2, 150, 96, { weight: 100, spacing: 28 });
        this.drawList(ctx, this.items(), 290);
        this.coinTag(ctx, W / 2, H - 62, profile.coins, 'center');
        if (profile.best > 0) this.text(ctx, 'BEST ' + String(profile.best).padStart(5, '0'), W / 2, H - 34, 14, { font: MONO, alpha: 0.6 });
    }

    drawSettings(ctx) {
        this.text(ctx, 'SETTINGS', W / 2, 60, 40, { weight: 200, spacing: 14 });
        this.drawList(ctx, this.items(), 190, 56);
    }

    drawHowTo(ctx) {
        this.text(ctx, 'HOW TO PLAY', W / 2, 50, 40, { weight: 200, spacing: 14 });
        this.drawBackArrow(ctx, 0);
        const c = this.clock, k = (c * 0.6) % 1;
        ctx.strokeStyle = '#fff';
        ctx.fillStyle = '#fff';
        const rows = [
            ['MOVE', (x, y) => {
                ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fill();
                ctx.lineWidth = 2;
                ctx.beginPath();
                for (let i = 0; i < 4; i++) {
                    const a = (i * Math.PI) / 2, dx = Math.cos(a), dy = Math.sin(a);
                    ctx.moveTo(x + dx * 18 - dy * 5 - dx * 5, y + dy * 18 + dx * 5 - dy * 5);
                    ctx.lineTo(x + dx * 24, y + dy * 24);
                    ctx.lineTo(x + dx * 18 + dy * 5 - dx * 5, y + dy * 18 - dx * 5 - dy * 5);
                }
                ctx.stroke();
            }],
            ['HOLLOW WARNS, FILLED KILLS', (x, y) => {
                ctx.lineWidth = 2;
                ctx.setLineDash([4, 4]); ctx.strokeRect(x - 38, y - 14, 28, 28); ctx.setLineDash([]);
                ctx.fillRect(x + 10, y - 14, 28, 28);
            }],
            ['AKARI GUESSES WHERE YOU\'RE GOING', (x, y) => {
                ctx.lineWidth = 1.5;
                const r = 9 + k * 6;
                ctx.globalAlpha = 1 - k * 0.6;
                ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
                ctx.beginPath();
                ctx.moveTo(x - r - 6, y); ctx.lineTo(x - r + 3, y); ctx.moveTo(x + r - 3, y); ctx.lineTo(x + r + 6, y);
                ctx.moveTo(x, y - r - 6); ctx.lineTo(x, y - r + 3); ctx.moveTo(x, y + r - 3); ctx.lineTo(x, y + r + 6);
                ctx.stroke();
                ctx.globalAlpha = 1;
            }],
            ['COINS BUY PICKUPS', (x, y) => {
                ctx.lineWidth = 2;
                ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2); ctx.stroke();
                ctx.fillRect(x - 2, y - 2, 4, 4);
            }],
        ];
        rows.forEach(([label, art], i) => {
            const y = 170 + i * 92;
            ctx.save(); art(W / 2 - 250, y); ctx.restore();
            this.text(ctx, label, W / 2 - 180, y, 22, { align: 'left', weight: 300, spacing: 5 });
        });
    }

    /** Loadout (pre-run) and shop share a layout: one row per pickup. */
    drawStore(ctx) {
        const shop = this.mode === 'shop';
        const items = this.items();
        this.text(ctx, shop ? 'SHOP' : 'LOADOUT', W / 2, 52, 40, { weight: 200, spacing: 14 });
        if (shop) this.coinTag(ctx, W / 2, 92, profile.coins, 'center');
        else this.text(ctx, `${profile.loadout.length} / ${profile.slots} slots  ·  only these pickups appear this run`, W / 2, 92, 14, { font: MONO, alpha: 0.6 });

        const rowH = 50, y0 = 150, left = W / 2 - 330, right = W / 2 + 330;
        items.forEach((it, i) => {
            const y = y0 + i * rowH, on = i === this.cursor;
            this.regions.push({ x: left - 10, y: y - rowH / 2 + 3, w: right - left + 20, h: rowH - 6, idx: i });
            if (on) {
                ctx.strokeStyle = '#fff';
                ctx.lineWidth = 1.5;
                ctx.strokeRect(left - 10, y - rowH / 2 + 3, right - left + 20, rowH - 6);
            }
            if (it.def) {
                const d = it.def, have = owned(d.id), picked = profile.loadout.includes(d.id);
                const dim = (shop ? have : !have) ? 0.4 : 1;
                ctx.globalAlpha = dim;
                ctx.strokeStyle = '#fff';
                ctx.lineWidth = 2;
                ctx.beginPath(); ctx.arc(left + 22, y, 16, 0, Math.PI * 2); ctx.stroke();
                drawGlyph(ctx, d.id, left + 22, y, 1.2);
                ctx.globalAlpha = 1;
                this.text(ctx, d.name, left + 56, y - 8, 18, { align: 'left', weight: 500, alpha: dim, spacing: 4 });
                this.text(ctx, d.desc, left + 56, y + 12, 13, { align: 'left', font: MONO, alpha: dim * 0.7 });
                let tag;
                if (shop) tag = have ? 'OWNED' : d.cost + ' coins';
                else tag = !have ? 'LOCKED' : picked ? '[ x ]' : '[   ]';
                const afford = shop && !have && profile.coins >= d.cost;
                this.text(ctx, tag, right, y, 16, { align: 'right', font: MONO, weight: afford || picked ? 500 : 300, alpha: afford || picked ? 1 : 0.5 });
            } else if (it.slot) {
                const cost = SLOT_COSTS[it.slot];
                this.text(ctx, `SLOT ${it.slot}`, left + 56, y - 8, 18, { align: 'left', weight: 500, spacing: 4 });
                this.text(ctx, 'carry one more pickup into each run', left + 56, y + 12, 13, { align: 'left', font: MONO, alpha: 0.7 });
                ctx.strokeStyle = '#fff';
                ctx.lineWidth = 2;
                ctx.strokeRect(left + 8, y - 12, 24, 24);
                this.text(ctx, '+', left + 20, y, 20, { weight: 400 });
                this.text(ctx, cost + ' coins', right, y, 16, { align: 'right', font: MONO, weight: profile.coins >= cost ? 500 : 300, alpha: profile.coins >= cost ? 1 : 0.5 });
            } else {
                this.text(ctx, it.label, W / 2, y, 20, { weight: on ? 500 : 300, alpha: on ? 1 : 0.6, spacing: 6 });
            }
        });
    }

    /** Shop: a 3-column grid of cards (pickups, then loadout slots, then BACK). */
    drawShop(ctx) {
        const items = this.items();
        this.text(ctx, 'SHOP', W / 2, 50, 40, { weight: 200, spacing: 14 });
        this.coinTag(ctx, W - 28, 50, profile.coins, 'right');

        const cw = 280, gap = 16, left = (W - (cw * 3 + gap * 2)) / 2;
        const rows = [{ y: 122, h: 160 }, { y: 298, h: 160 }, { y: 474, h: 84 }];
        items.forEach((it, i) => {
            if (it.act === 'title') return this.drawBackArrow(ctx, i);
            const col = i % 3, row = rows[(i / 3) | 0];
            const x = left + col * (cw + gap), y = row.y, h = row.h, on = i === this.cursor;
            this.regions.push({ x, y, w: cw, h, idx: i });

            const fl = this.flash && this.flash.idx === i ? this.flash : null;
            const shakeX = fl && fl.no > 0 ? Math.sin(fl.no * 80) * 4 : 0;
            ctx.save();
            ctx.translate(shakeX, 0);

            const have = it.def ? owned(it.def.id) : it.slot ? profile.slots >= it.slot : false;
            const cost = it.def ? it.def.cost : it.slot ? SLOT_COSTS[it.slot] : 0;
            const ready = it.slot ? it.slot === profile.slots + 1 : true;
            const afford = !have && ready && profile.coins >= cost;
            const dim = it.act === 'title' ? 1 : have ? 0.45 : afford ? 1 : 0.55;

            // card
            if (fl && fl.t > 0) { ctx.globalAlpha = fl.t / 0.45 * 0.5; ctx.fillStyle = '#fff'; ctx.fillRect(x, y, cw, h); ctx.globalAlpha = 1; }
            ctx.strokeStyle = '#fff';
            ctx.globalAlpha = on ? 1 : 0.28;
            ctx.lineWidth = on ? 2 : 1;
            ctx.strokeRect(x + 0.5, y + 0.5, cw - 1, h - 1);
            if (on) ctx.strokeRect(x - 5.5, y - 5.5, cw + 11, h + 11);
            ctx.globalAlpha = 1;

            if (it.def) {
                const d = it.def;
                ctx.globalAlpha = dim;
                ctx.lineWidth = 2;
                ctx.beginPath(); ctx.arc(x + 44, y + 46, 26, 0, Math.PI * 2); ctx.stroke();
                drawGlyph(ctx, d.id, x + 44, y + 46, 2);
                ctx.globalAlpha = 1;
                this.text(ctx, d.name, x + 86, y + 36, 22, { align: 'left', weight: 500, alpha: dim, spacing: 5 });
                this.text(ctx, have ? 'unlocked' : 'for sale', x + 86, y + 60, 12, { align: 'left', font: MONO, alpha: dim * 0.7 });
                this.wrap(ctx, d.desc, x + 20, y + 96, 30, 13, 19, dim * 0.8);
                this.priceTag(ctx, x + 20, y + h - 20, have, cost, afford, profile.coins, !have && !afford);
            } else if (it.slot) {
                ctx.globalAlpha = dim;
                ctx.lineWidth = 2;
                for (let k = 0; k < 4; k++) {          // four little slots, filled as they are unlocked
                    const sx = x + cw - 20 - 4 * 22 + k * 22;
                    ctx.strokeRect(sx, y + 16, 16, 16);
                    if (k < profile.slots) { ctx.fillStyle = '#fff'; ctx.fillRect(sx + 4, y + 20, 8, 8); }
                }
                ctx.globalAlpha = 1;
                this.text(ctx, `SLOT ${it.slot}`, x + 20, y + 26, 18, { align: 'left', weight: 500, alpha: dim, spacing: 4 });
                this.priceTag(ctx, x + 20, y + h - 22, have, cost, afford, profile.coins, !have && !afford, !ready && !have ? 'buy slot ' + (it.slot - 1) + ' first' : null);
            }
            ctx.restore();
        });
    }

    /** A plain left arrow in the top-left corner; selectable like any other row. */
    drawBackArrow(ctx, idx) {
        const on = idx === this.cursor, x = 28, y = 50;
        this.regions.push({ x: x - 12, y: y - 26, w: 70, h: 52, idx });
        ctx.save();
        ctx.strokeStyle = '#fff';
        ctx.globalAlpha = on ? 1 : 0.6;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(x + 34, y); ctx.lineTo(x, y);
        ctx.moveTo(x + 12, y - 12); ctx.lineTo(x, y); ctx.lineTo(x + 12, y + 12);
        ctx.stroke();
        if (on) { ctx.lineWidth = 1.5; ctx.strokeRect(x - 12, y - 24, 58, 48); }
        ctx.restore();
    }

    wrap(ctx, str, x, y, cols, size, lead, alpha) {
        const lines = [];
        let line = '';
        for (const word of str.split(' ')) {
            if ((line + ' ' + word).trim().length > cols) { lines.push(line); line = word; }
            else line = (line + ' ' + word).trim();
        }
        lines.push(line);
        lines.forEach((l, i) => this.text(ctx, l, x, y + i * lead, size, { align: 'left', font: MONO, alpha }));
    }

    priceTag(ctx, x, y, have, cost, afford, coins, short, note = null) {
        if (have) return this.text(ctx, 'OWNED', x, y, 15, { align: 'left', font: MONO, weight: 500, alpha: 0.7, spacing: 3 });
        this.coinTag(ctx, x, y, cost, 'left', afford ? 1 : 0.55);
        if (note) this.text(ctx, note, x + 190, y, 12, { align: 'right', font: MONO, alpha: 0.5 });
        else if (short) this.text(ctx, `need ${cost - coins} more`, x + 240, y, 12, { align: 'right', font: MONO, alpha: 0.5 });
        else this.text(ctx, 'BUY', x + 240, y, 15, { align: 'right', font: MONO, weight: 500, spacing: 3 });
    }

    drawDead(ctx) {
        const a = Math.min(1, (this.deadFor - 0.5) / 0.3);
        ctx.fillStyle = '#000';
        ctx.globalAlpha = 0.7 * a;
        ctx.fillRect(0, 0, W, H);
        ctx.globalAlpha = 1;
        const s = score(this.w);
        ctx.globalAlpha = a;
        this.text(ctx, String(s), W / 2, H / 2 - 110, 96, { weight: 100, spacing: 6 });
        this.text(ctx, this.newBest ? 'NEW BEST' : 'BEST ' + profile.best, W / 2, H / 2 - 44, 20, { alpha: this.newBest ? 1 : 0.6, weight: 400, spacing: 6, font: MONO });
        this.text(ctx, `${this.w.t.toFixed(1)}s  ·  ${this.w.grazes} close calls`, W / 2, H / 2 - 12, 14, { alpha: 0.5, font: MONO });
        this.coinTag(ctx, W / 2, H / 2 + 28, '+' + this.earned + '   (' + profile.coins + ' total)', 'center');
        if (this.deadFor > 0.9) this.drawList(ctx, this.items(), H / 2 + 100);
        ctx.globalAlpha = 1;
    }

    drawPause(ctx) {
        ctx.fillStyle = '#000';
        ctx.globalAlpha = 0.75;
        ctx.fillRect(0, 0, W, H);
        ctx.globalAlpha = 1;
        this.text(ctx, 'PAUSED', W / 2, H / 2 - 10, 56, { weight: 100, spacing: 14 });
        this.text(ctx, input.touchSeen ? 'tap to resume' : 'P to resume  ·  R to restart', W / 2, H / 2 + 50, 16, { alpha: 0.6, font: MONO });
    }

    drawStick(ctx) {
        const s = input.stick;
        if (!s) return;
        if (!this.canvas) return;
        const a = this.toVirtual(s.sx, s.sy), b = this.toVirtual(s.x, s.y);
        ctx.globalAlpha = 0.35;
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(a.x, a.y, 32, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(b.x, b.y, 10, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = 1;
    }
}

EntityRegistry.register('AkariGame', AkariGame, 'Akari');
