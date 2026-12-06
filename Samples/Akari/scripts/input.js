// Keyboard (arrows / WASD) and touch (drag anywhere like a floating stick). Action presses are latched
// until the fixed-step loop reads them, so a quick tap is never lost.

const LEFT = ['ArrowLeft', 'KeyA'], RIGHT = ['ArrowRight', 'KeyD'], UP = ['ArrowUp', 'KeyW'], DOWN = ['ArrowDown', 'KeyS'];
const ACTIONS = {
    Space: 'confirm', Enter: 'confirm', KeyR: 'restart', KeyP: 'pause', Escape: 'pause', KeyM: 'mute', KeyF: 'fullscreen',
};
const NAV = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };
const STICK = 46;   // CSS-ish pixels of drag for full speed

class Input {
    constructor() {
        this.keys = new Set();
        this.latched = new Set();
        this.touch = null;       // { id, sx, sy, x, y }
        this.touchSeen = false;
        this.tapPos = null;
        this.windowBound = false;
        this.canvases = new WeakSet();
    }

    /** Safe to call more than once (every scene load or editor Play builds a new Game): window listeners go on once, canvas listeners once per canvas. */
    attach(canvas) {
        const stop = (e) => { if (e.cancelable) e.preventDefault(); };
        if (!this.windowBound) this.bindWindow(stop);
        if (!canvas || this.canvases.has(canvas)) return;
        this.canvases.add(canvas);
        if (canvas.style) canvas.style.touchAction = 'none';
        this.bindCanvas(canvas, stop);
    }

    bindWindow(stop) {
        this.windowBound = true;
        window.addEventListener('keydown', (e) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            const known = ACTIONS[e.code] || [...LEFT, ...RIGHT, ...UP, ...DOWN].includes(e.code);
            if (known) stop(e);
            if (e.repeat) return;
            this.keys.add(e.code);
            if (ACTIONS[e.code]) this.latched.add(ACTIONS[e.code]);
            if (NAV[e.code]) this.latched.add(NAV[e.code]);
        });
        window.addEventListener('keyup', (e) => this.keys.delete(e.code));
        window.addEventListener('blur', () => { this.keys.clear(); this.touch = null; this.latched.add('blur'); });
        document.addEventListener('visibilitychange', () => { if (document.hidden) this.latched.add('blur'); });
    }

    bindCanvas(canvas, stop) {
        canvas.addEventListener('pointerdown', (e) => {
            stop(e);
            canvas.focus();
            this.latched.add('tap');
            this.tapPos = { x: e.clientX, y: e.clientY };
            if (e.pointerType === 'mouse') return;
            this.touchSeen = true;
            this.touch = { id: e.pointerId, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY };
            canvas.setPointerCapture?.(e.pointerId);
        });
        canvas.addEventListener('pointermove', (e) => {
            if (this.touch && this.touch.id === e.pointerId) {
                this.touch.x = e.clientX; this.touch.y = e.clientY;
                // Drag the stick origin along when the finger goes far, so reversing stays snappy.
                const dx = e.clientX - this.touch.sx, dy = e.clientY - this.touch.sy, d = Math.hypot(dx, dy);
                if (d > STICK * 1.6) { const k = (d - STICK * 1.6) / d; this.touch.sx += dx * k; this.touch.sy += dy * k; }
            }
        });
        const up = (e) => { if (this.touch && this.touch.id === e.pointerId) this.touch = null; };
        canvas.addEventListener('pointerup', up);
        canvas.addEventListener('pointercancel', up);
        canvas.addEventListener('contextmenu', stop);
        canvas.focus();
    }

    /** Movement vector: each axis in -1..1 (analog for touch). */
    dir() {
        const has = (a) => a.some((c) => this.keys.has(c));
        let x = (has(RIGHT) ? 1 : 0) - (has(LEFT) ? 1 : 0);
        let y = (has(DOWN) ? 1 : 0) - (has(UP) ? 1 : 0);
        if (!x && !y && this.touch) {
            const dx = this.touch.x - this.touch.sx, dy = this.touch.y - this.touch.sy;
            const d = Math.hypot(dx, dy);
            if (d > 10) { const m = Math.min(1, d / STICK); x = (dx / d) * m; y = (dy / d) * m; }
        }
        return { x, y };
    }

    /** True once if the action was pressed since last asked. */
    take(name) { return this.latched.delete(name); }
    clear() { this.latched.clear(); }

    get stick() { return this.touch; }
}

export const input = new Input();
