import * as M from './model.js';
import { AudioEngine, Player } from './engine.js';
import * as P from './project.js';
import { renderSong, encodeWav, toBase64, fileSlug } from './render.js';

const $ = id => document.getElementById(id);
const KEYW = 58, RULER = 26;
const BLACK = new Set([1, 3, 6, 8, 10]);

const engine = new AudioEngine();
// The unsaved draft survives closing the window, per project: { project, file, dirty, song }.
const DRAFT = 'pme.draft';
const draft = (() => { try { return JSON.parse(localStorage.getItem(DRAFT)); } catch { return null; } })();
let song = M.createSong();
const player = new Player(engine, () => song);
const ui = { sel: 0, snap: 3, zoom: 6, scrollX: 0, scrollY: 0, tool: 'draw', note: null, lastLen: 0, picker: null, drag: null, hover: null };
ui.scrollY = Math.max(0, (M.PITCH_MAX - 76) * 16);
const doc = { project: '', file: null, dirty: false, busy: false };   // file = the song's name in assets/music once saved/opened

const track = () => song.tracks[Math.min(ui.sel, song.tracks.length - 1)];
const snapT = () => M.snapTicks(M.SNAPS[ui.snap]);

// ---------------------------------------------------------------- status line
let msgTimer = 0;
function say(text, kind = '') {
    const el = $('msg'); el.textContent = text; el.className = kind; clearTimeout(msgTimer);
    if (kind !== 'err') msgTimer = setTimeout(() => { el.textContent = ''; }, 5000);
}
function syncWhere() {
    $('where').textContent = !P.inPiston ? 'Browser mode: files download' : doc.project
        ? (doc.file ? `${P.songPath(doc.file)} in ${doc.project}` : `Not saved yet (saves to ${P.MUSIC_DIR}/ in ${doc.project})`) : 'Open a project in Piston to save songs';
    $('save').classList.toggle('dirty', doc.dirty);
    const canWrite = !P.inPiston || !!doc.project;
    $('save').disabled = $('export').disabled = !canWrite;
    $('songs').hidden = !P.inPiston; $('load').hidden = P.inPiston;
}

// ---------------------------------------------------------------- persistence
let saveTimer = 0;
function storeDraft() { try { localStorage.setItem(DRAFT, JSON.stringify({ project: doc.project, file: doc.file, dirty: doc.dirty, song })); } catch { /* storage blocked */ } }
function changed(structural = true) {
    player.invalidate(); clearTimeout(saveTimer);
    if (!doc.dirty) { doc.dirty = true; syncWhere(); }
    saveTimer = setTimeout(storeDraft, 400);
    if (structural) renderTracks();
}
function setSong(s, file, dirty = false) {
    player.stop(); song = s; doc.file = file; doc.dirty = dirty; ui.sel = 0; ui.note = null; ui.picker = null;
    renderTracks(); syncBar(); syncWhere(); storeDraft();
}
async function refreshSongs() {
    const sel = $('songs');
    let names = [];
    if (P.inPiston && doc.project) try { names = await P.listSongs(); } catch (e) { say(e.message, 'err'); }
    sel.innerHTML = `<option value="">${names.length ? 'Open song…' : 'No songs yet'}</option>` +
        names.map(n => `<option value="${n.replace(/"/g, '&quot;')}">${n.replace(/</g, '&lt;')}</option>`).join('');
    sel.disabled = !names.length;
}
async function openSong(name) {
    if (doc.dirty && !(await P.ask('Discard unsaved changes to this song?', 'Discard'))) return;
    try { setSong(M.deserialize(await P.readSong(name)), name); say(`Opened ${P.songPath(name)}`, 'ok'); }
    catch (e) { say(`Couldn't open ${name}: ${e.message}`, 'err'); }
}
async function save(force = false) {
    if (doc.busy && !force) return;
    const slug = fileSlug(song.name), text = M.serialize(song);
    if (!P.inPiston) { P.download(slug + '.song.json', text, 'application/json'); doc.dirty = false; syncWhere(); return; }
    if (!doc.project) { say('Open a project in Piston first', 'err'); return; }
    try {
        await P.writeSong(slug, text); doc.file = slug; doc.dirty = false; storeDraft(); syncWhere(); refreshSongs();
        say(`Saved ${P.songPath(slug)}`, 'ok');
    } catch (e) { say(`Save failed: ${e.message}`, 'err'); }
}
async function exportWav() {
    if (doc.busy) return;
    const slug = fileSlug(song.name), btn = $('export');
    if (P.inPiston && !doc.project) { say('Open a project in Piston first', 'err'); return; }
    doc.busy = true; btn.classList.add('busy'); say('Rendering…');
    try {
        const { samples, sampleRate } = await renderSong(song, { loop: true });
        const wav = encodeWav(samples, sampleRate), secs = (samples.length / sampleRate).toFixed(1);
        if (!P.inPiston) { P.download(slug + '.wav', wav, 'audio/wav'); say(`Exported ${slug}.wav (${secs}s loop)`, 'ok'); return; }
        if (doc.dirty || doc.file !== slug) await save(true);   // the editable source goes next to the audio (first, so a .wav always has one)
        await P.writeWav(slug, toBase64(wav));
        say(`Exported ${P.wavPath(slug)} (${secs}s loop, ${(wav.length / 1048576).toFixed(1)} MB). Play it with an Audio Source on the "music" bus.`, 'ok');
        P.notify(`Music Editor: exported ${P.wavPath(slug)}`);
    } catch (e) { say(`Export failed: ${e.message}`, 'err'); }
    finally { doc.busy = false; btn.classList.remove('busy'); }
}
async function projectChanged({ open, name }) {
    const was = doc.project; doc.project = open ? name : '';
    if (was && was !== doc.project) { setSong(M.createSong(), null); }
    syncWhere(); refreshSongs();
}

// ---------------------------------------------------------------- toolbar
function fillSelect(el, vals) { el.innerHTML = vals.map(v => `<option>${v}</option>`).join(''); }
fillSelect($('num'), Array.from({ length: 16 }, (_, i) => i + 1)); fillSelect($('den'), [2, 4, 8, 16]);
$('snaps').innerHTML = M.SNAPS.map((d, i) => `<button class="snap" data-i="${i}">${d}</button>`).join('');
function syncBar() {
    $('bpm').value = song.bpm; $('bars').value = song.bars; $('num').value = song.num; $('den').value = song.den;
    if (document.activeElement !== $('name')) $('name').value = song.name;
    document.querySelectorAll('.snap').forEach(b => b.classList.toggle('on', +b.dataset.i === ui.snap));
    $('loop').classList.toggle('on', player.loop); $('play').classList.toggle('on', player.playing);
    $('play').textContent = player.playing ? '❚❚' : '▶';
    $('pencil').classList.toggle('on', ui.tool === 'draw'); $('eraser').classList.toggle('on', ui.tool === 'erase');
}
$('play').onclick = () => { if (player.playing) player.pause(); else player.play(); syncBar(); };
$('stop').onclick = () => { player.stop(); syncBar(); };
player.onEnd = syncBar;
$('loop').onclick = () => { player.loop = !player.loop; syncBar(); };
$('bpm').onchange = () => { M.setBpm(song, +$('bpm').value); syncBar(); changed(false); };
$('bpmDn').onclick = () => { M.setBpm(song, song.bpm - 5); syncBar(); changed(false); };
$('bpmUp').onclick = () => { M.setBpm(song, song.bpm + 5); syncBar(); changed(false); };
$('bars').onchange = () => { M.setBars(song, +$('bars').value); syncBar(); changed(); };
$('barDn').onclick = () => { M.setBars(song, song.bars - 1); syncBar(); changed(); };
$('barUp').onclick = () => { M.setBars(song, song.bars + 1); syncBar(); changed(); };
$('num').onchange = $('den').onchange = () => { M.setTimeSig(song, +$('num').value, +$('den').value); syncBar(); changed(); };
$('snaps').onclick = e => { const b = e.target.closest('.snap'); if (b) { ui.snap = +b.dataset.i; ui.lastLen = 0; syncBar(); } };
$('pencil').onclick = () => { ui.tool = 'draw'; syncBar(); };
$('eraser').onclick = () => { ui.tool = 'erase'; syncBar(); };
$('zoomIn').onclick = () => { ui.zoom = Math.min(16, ui.zoom * 1.4); };
$('zoomOut').onclick = () => { ui.zoom = Math.max(1, ui.zoom / 1.4); };
$('name').oninput = () => { song.name = $('name').value.slice(0, 40); changed(false); };
$('name').onchange = () => { if (!$('name').value.trim()) { song.name = 'Song'; syncBar(); } };
$('new').onclick = async () => { if (!doc.dirty || await P.ask('Discard unsaved changes to this song?', 'Discard')) setSong(M.createSong(), null); };
$('save').onclick = () => save();
$('export').onclick = exportWav;
$('songs').onchange = () => { const n = $('songs').value; $('songs').value = ''; if (n) openSong(n); };
$('load').onclick = () => $('file').click();
$('file').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try { setSong(M.deserialize(await f.text()), null); } catch { say(`${f.name} isn't a song file`, 'err'); }
};

// ---------------------------------------------------------------- track list
function renderTracks() {
    const host = $('tracks'); host.innerHTML = '';
    song.tracks.forEach((t, i) => {
        const meta = M.INSTRUMENTS[t.instrument], el = document.createElement('div');
        el.className = 'trk' + (i === ui.sel ? ' sel' : ''); el.style.setProperty('--c', t.color);
        el.innerHTML = `<div class="row"><button class="ico">${meta.icon}</button><input class="name" maxlength="24" value="">` +
            `<button class="ms m${t.mute ? ' on' : ''}">M</button><button class="ms s${t.solo ? ' on' : ''}">S</button>` +
            `<button class="x">✕</button></div><div class="row"><span>🔈</span><input type="range" min="0" max="1" step="0.01"></div>`;
        const name = el.querySelector('.name'); name.value = t.name;
        name.oninput = () => { t.name = name.value; changed(false); };
        name.onkeydown = e => e.stopPropagation();
        const vol = el.querySelector('input[type=range]'); vol.value = t.vol;
        vol.oninput = () => { t.vol = +vol.value; changed(false); };
        vol.onclick = e => e.stopPropagation();
        el.onclick = () => { ui.sel = i; ui.note = null; ui.picker = null; renderTracks(); };
        el.querySelector('.ico').onclick = e => { e.stopPropagation(); ui.sel = i; ui.picker = ui.picker === t.id ? null : t.id; renderTracks(); };
        el.querySelector('.m').onclick = e => { e.stopPropagation(); t.mute = !t.mute; changed(); };
        el.querySelector('.s').onclick = e => { e.stopPropagation(); t.solo = !t.solo; changed(); };
        el.querySelector('.x').onclick = e => { e.stopPropagation(); if (M.removeTrack(song, t.id)) { ui.sel = Math.max(0, Math.min(ui.sel, song.tracks.length - 1)); ui.note = null; changed(); } };
        if (ui.picker === t.id) {
            const pk = document.createElement('div'); pk.className = 'picker';
            for (const [id, m] of Object.entries(M.INSTRUMENTS)) if (m.kind === meta.kind) {
                const b = document.createElement('button'); b.textContent = m.icon; b.className = id === t.instrument ? 'on' : '';
                b.onclick = e => { e.stopPropagation(); M.setInstrument(t, id); if (/^(Piano|Guitar|Bass|Strings|Lead|Drums)( \d+)?$/.test(t.name)) t.name = m.name; ui.picker = null; changed(); };
                pk.append(b);
            }
            el.append(pk);
        }
        host.append(el);
    });
    const add = document.createElement('div'); add.id = 'add';
    for (const [id, m] of Object.entries(M.INSTRUMENTS)) {
        const b = document.createElement('button'); b.textContent = m.icon;
        b.onclick = () => { M.addTrack(song, id); ui.sel = song.tracks.length - 1; ui.note = null; changed(); host.scrollTop = host.scrollHeight; };
        add.append(b);
    }
    host.append(add);
}

// ---------------------------------------------------------------- roll geometry
const cv = $('cv'), g = cv.getContext('2d');
let W = 0, H = 0, dpr = 1;
function resize() { const r = cv.parentElement.getBoundingClientRect(); dpr = window.devicePixelRatio || 1; W = r.width; H = r.height; cv.width = W * dpr; cv.height = H * dpr; }
new ResizeObserver(resize).observe(cv.parentElement); resize();
const rowH = () => (M.isDrums(track()) ? 30 : 16);
const rows = () => (M.isDrums(track()) ? M.DRUMS.length : M.PITCH_MAX - M.PITCH_MIN + 1);
const rowOf = y => Math.floor((y - RULER + ui.scrollY) / rowH());                     // row index from the top
const pitchOfRow = r => (M.isDrums(track()) ? r : M.PITCH_MAX - r);
const rowOfPitch = p => (M.isDrums(track()) ? p : M.PITCH_MAX - p);
const tickOf = x => (x - KEYW + ui.scrollX) / ui.zoom;
const xOf = t => KEYW + t * ui.zoom - ui.scrollX;
const yOfRow = r => RULER + r * rowH() - ui.scrollY;
function clampScroll() {
    const maxX = Math.max(0, M.songTicks(song) * ui.zoom - (W - KEYW) + 40), maxY = Math.max(0, rows() * rowH() - (H - RULER));
    ui.scrollX = Math.max(0, Math.min(maxX, ui.scrollX)); ui.scrollY = Math.max(0, Math.min(maxY, ui.scrollY));
}

function hitNote(x, y) {
    const tr = track(), drums = M.isDrums(tr), st = snapT();
    for (let i = tr.notes.length - 1; i >= 0; i--) {
        const n = tr.notes[i], r = rowOfPitch(n.p), y0 = yOfRow(r), x0 = xOf(n.t), w = (drums ? st : n.len) * ui.zoom;
        if (x >= x0 && x <= x0 + w && y >= y0 && y < y0 + rowH()) return { n, edge: !drums && x > x0 + w - Math.min(8, w / 3) };
    }
    return null;
}

// ---------------------------------------------------------------- pointer editing
const pos = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
cv.addEventListener('contextmenu', e => e.preventDefault());
cv.addEventListener('pointerdown', e => {
    const [x, y] = pos(e), tr = track(), drums = M.isDrums(tr), st = snapT();
    cv.setPointerCapture(e.pointerId);
    if (y < RULER && x >= KEYW) { ui.drag = { mode: 'seek' }; seekTo(x); return; }
    const row = rowOf(y); if (row < 0 || row >= rows()) return;
    if (x < KEYW) { engine.preview(tr, pitchOfRow(row)); ui.drag = { mode: 'key' }; ui.keyDown = row; return; }
    const hit = hitNote(x, y), erase = ui.tool === 'erase' || e.button === 2;
    const tick = tickOf(x), cell = Math.floor(tick / st) * st, p = pitchOfRow(row);
    if (erase) {
        if (hit) { M.removeNote(tr, hit.n); if (ui.note === hit.n) ui.note = null; changed(false); }
        ui.drag = { mode: 'erase' }; return;
    }
    if (drums) {
        const ex = tr.notes.find(n => n.t === cell && n.p === p);
        if (ex) { M.removeNote(tr, ex); ui.drag = { mode: 'paint', on: false }; }
        else { M.addNote(song, tr, { t: cell, len: 1, p }); engine.preview(tr, p); ui.drag = { mode: 'paint', on: true }; }
        changed(false); return;
    }
    if (hit) {
        ui.note = hit.n; engine.preview(tr, hit.n.p);
        ui.drag = { mode: hit.edge ? 'resize' : 'move', n: hit.n, tick0: tick, t0: hit.n.t, p0: hit.n.p, row0: row, len0: hit.n.len, moved: false };
    } else {
        const n = M.addNote(song, tr, { t: cell, len: ui.lastLen || st, p }); if (!n) return;
        ui.note = n; engine.preview(tr, p); changed(false);
        ui.drag = { mode: 'resize', n, tick0: tick, t0: n.t, len0: n.len, moved: false, fresh: true };
    }
});
cv.addEventListener('pointermove', e => {
    const [x, y] = pos(e), tr = track(), st = snapT(), d = ui.drag; ui.hover = [x, y];
    cv.style.cursor = d ? (d.mode === 'move' ? 'grabbing' : '') : (ui.tool === 'erase' ? 'crosshair' : (hitNote(x, y)?.edge ? 'ew-resize' : hitNote(x, y) ? 'grab' : 'cell'));
    if (!d) return;
    const tick = tickOf(x);
    if (d.mode === 'seek') seekTo(x);
    else if (d.mode === 'erase') { const h = hitNote(x, y); if (h) { M.removeNote(tr, h.n); changed(false); } }
    else if (d.mode === 'paint') {
        const row = rowOf(y); if (row < 0 || row >= rows()) return;
        const cell = Math.floor(tick / st) * st, p = pitchOfRow(row), ex = tr.notes.find(n => n.t === cell && n.p === p);
        if (d.on && !ex) { if (M.addNote(song, tr, { t: cell, len: 1, p })) changed(false); } else if (!d.on && ex) { M.removeNote(tr, ex); changed(false); }
    } else if (d.mode === 'resize') {
        if (Math.abs(tick - d.tick0) * ui.zoom < 3 && !d.moved) return; d.moved = true;
        M.resizeNote(song, d.n, Math.max(st, Math.round((tick - d.t0) / st) * st)); ui.lastLen = d.n.len; changed(false);
    } else if (d.mode === 'move') {
        const dt = Math.round((tick - d.tick0) / st) * st, row = Math.max(0, Math.min(rows() - 1, rowOf(y) - d.row0 + rowOfPitch(d.p0)));
        if (!d.moved && dt === 0 && row === rowOfPitch(d.p0)) return; d.moved = true;
        const op = d.n.p; M.moveNote(song, tr, d.n, d.t0 + dt, pitchOfRow(row)); if (d.n.p !== op) engine.preview(tr, d.n.p); changed(false);
    } else if (d.mode === 'key') { const r = rowOf(y); if (r >= 0 && r < rows() && r !== ui.keyDown) { ui.keyDown = r; engine.preview(tr, pitchOfRow(r)); } }
});
const endDrag = () => { if (ui.drag?.mode === 'resize' && ui.drag.moved) ui.lastLen = ui.drag.n.len; ui.drag = null; };
cv.addEventListener('pointerup', endDrag); cv.addEventListener('pointercancel', endDrag);
function seekTo(x) { const t = Math.max(0, Math.min(M.songTicks(song) - 1, Math.round(tickOf(x)))); player.seek(t); }
cv.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) { const t = tickOf(e.offsetX); ui.zoom = Math.max(1, Math.min(16, ui.zoom * Math.exp(-e.deltaY * 0.01))); ui.scrollX = t * ui.zoom - (e.offsetX - KEYW); }
    else if (e.shiftKey) ui.scrollX += e.deltaY + e.deltaX;
    else { ui.scrollX += e.deltaX; ui.scrollY += e.deltaY; }
}, { passive: false });

addEventListener('keydown', e => {
    const tr = track(), n = ui.note, st = snapT();
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); save(); return; }
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') return;
    if (e.code === 'Space') { e.preventDefault(); $('play').click(); }
    else if (n && (e.key === 'Delete' || e.key === 'Backspace')) { M.removeNote(tr, n); ui.note = null; changed(false); }
    else if (n && e.key.startsWith('Arrow')) {
        e.preventDefault(); const drums = M.isDrums(tr);
        const dt = e.key === 'ArrowRight' ? st : e.key === 'ArrowLeft' ? -st : 0, dp = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
        if (e.shiftKey && dt) M.resizeNote(song, n, n.len + dt); else M.moveNote(song, tr, n, n.t + dt, n.p + (drums ? -dp : dp));
        if (dp) engine.preview(tr, n.p); changed(false);
    }
});

// ---------------------------------------------------------------- drawing
const hexA = (hex, a) => { const v = parseInt(hex.slice(1), 16); return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${a})`; };
function draw() {
    requestAnimationFrame(draw);
    const tr = track(), drums = M.isDrums(tr), rh = rowH(), st = snapT(), total = M.songTicks(song), bt = M.ticksPerBar(song);
    if (player.playing) {   // page-flip follow
        const px = xOf(player.tick());
        if (px > W - 30 || px < KEYW) ui.scrollX = Math.max(0, player.tick() * ui.zoom - 20);
    }
    clampScroll();
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = '#14161c'; g.fillRect(0, 0, W, H);
    const gx0 = KEYW, gx1 = Math.min(W, xOf(total));

    g.save(); g.beginPath(); g.rect(KEYW, RULER, W - KEYW, H - RULER); g.clip();
    // row backgrounds
    const r0 = Math.max(0, rowOf(RULER)), r1 = Math.min(rows() - 1, rowOf(H));
    for (let r = r0; r <= r1; r++) {
        const y = yOfRow(r), p = pitchOfRow(r);
        g.fillStyle = drums ? (r % 2 ? '#181b23' : '#1b1e27') : (BLACK.has(((p % 12) + 12) % 12) ? '#161921' : '#1c202a');
        g.fillRect(gx0, y, gx1 - gx0, rh);
        g.fillStyle = drums ? '#2a2f3d' : (p % 12 === 0 ? '#3a4156' : '#242937'); g.fillRect(gx0, y + rh - 1, gx1 - gx0, 1);
    }
    // vertical lines
    for (let t = 0; t <= total; t += st) {
        const x = Math.round(xOf(t)); if (x < KEYW - 1 || x > W) continue;
        const bar = t % bt === 0, beat = t % M.TPB === 0;
        g.fillStyle = bar ? '#6b738a' : beat ? '#3c4357' : '#262b39'; g.fillRect(x, RULER, 1, H - RULER);
    }
    // out of song shade
    if (gx1 < W) { g.fillStyle = 'rgba(0,0,0,.45)'; g.fillRect(gx1, RULER, W - gx1, H - RULER); }
    // ghost notes of other melodic tracks
    if (!drums) for (const o of song.tracks) if (o !== tr && !M.isDrums(o)) {
        g.fillStyle = hexA(o.color, 0.22);
        for (const n of o.notes) g.fillRect(xOf(n.t), yOfRow(rowOfPitch(n.p)) + 3, Math.max(2, n.len * ui.zoom - 1), rh - 6);
    }
    // notes
    for (const n of tr.notes) {
        const x = xOf(n.t), w = (drums ? st : n.len) * ui.zoom - 1; if (x + w < KEYW || x > W) continue;
        const y = yOfRow(rowOfPitch(n.p)), sel = n === ui.note, col = drums ? M.DRUMS[n.p].color : tr.color;
        g.fillStyle = hexA(col, 0.55 + 0.45 * n.v); g.beginPath(); g.roundRect(x, y + 1, Math.max(3, w), rh - 2, 3); g.fill();
        g.strokeStyle = sel ? '#fff' : hexA('#000000', 0.5); g.lineWidth = sel ? 2 : 1; g.stroke();
        if (!drums && w > 14) { g.fillStyle = 'rgba(255,255,255,.55)'; g.fillRect(x + w - 4, y + 4, 2, rh - 8); }
    }
    // hover cell
    if (ui.hover && !ui.drag && ui.hover[0] > KEYW && ui.hover[1] > RULER && ui.tool === 'draw') {
        const r = rowOf(ui.hover[1]); if (r >= 0 && r < rows()) { const c = Math.floor(tickOf(ui.hover[0]) / st) * st; g.fillStyle = 'rgba(255,255,255,.1)'; g.fillRect(xOf(c), yOfRow(r), (drums ? st : ui.lastLen || st) * ui.zoom - 1, rh); }
    }
    g.restore();

    // keys / lane labels
    g.save(); g.beginPath(); g.rect(0, RULER, KEYW, H - RULER); g.clip();
    for (let r = r0; r <= r1; r++) {
        const y = yOfRow(r), p = pitchOfRow(r);
        if (drums) {
            const d = M.DRUMS[r]; g.fillStyle = hexA(d.color, ui.keyDown === r && ui.drag?.mode === 'key' ? 0.9 : 0.35); g.fillRect(0, y, KEYW - 1, rh - 1);
            g.fillStyle = '#fff'; g.font = '700 12px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(d.name, KEYW / 2, y + rh / 2);
        } else {
            const pc = ((p % 12) + 12) % 12, blk = BLACK.has(pc), act = ui.drag?.mode === 'key' && ui.keyDown === r;
            g.fillStyle = act ? tr.color : blk ? '#20242e' : '#e9ecf3'; g.fillRect(0, y, blk ? KEYW * 0.62 : KEYW - 1, rh - 1);
            if (blk) { g.fillStyle = '#c9ceda'; g.fillRect(KEYW * 0.62, y, KEYW * 0.38 - 1, rh - 1); }
            if (pc === 0) { g.fillStyle = '#2a2f3d'; g.font = '600 10px system-ui'; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText('C' + (Math.floor(p / 12) - 1), KEYW - 5, y + rh / 2); }
        }
    }
    g.restore();

    // ruler
    g.fillStyle = '#1c1f28'; g.fillRect(0, 0, W, RULER); g.fillStyle = '#323848'; g.fillRect(0, RULER - 1, W, 1);
    g.save(); g.beginPath(); g.rect(KEYW, 0, W - KEYW, RULER); g.clip(); g.font = '600 11px ui-monospace, Menlo, monospace'; g.textBaseline = 'middle'; g.textAlign = 'left';
    for (let t = 0; t < total; t += M.TPB) {
        const x = Math.round(xOf(t)); if (x > W) break; if (x < KEYW - 60) continue;
        const bar = t % bt === 0; g.fillStyle = bar ? '#8a92a6' : '#3c4357'; g.fillRect(x, bar ? 2 : 16, 1, bar ? RULER - 4 : 8);
        if (bar) { g.fillStyle = '#e8ebf2'; g.fillText(String(t / bt + 1), x + 4, RULER / 2); }
    }
    g.restore();
    g.fillStyle = '#1c1f28'; g.fillRect(0, 0, KEYW, RULER);
    g.fillStyle = tr.color; g.fillRect(0, 0, 4, RULER);

    // playhead
    const pt = player.tick(), px = xOf(pt);
    if (px >= KEYW && px <= W) {
        g.fillStyle = '#ff5b6e'; g.fillRect(px - 0.5, RULER, 2, H - RULER);
        g.beginPath(); g.moveTo(px - 6, 0); g.lineTo(px + 6, 0); g.lineTo(px, 11); g.closePath(); g.fill();
    }
    const beat = Math.floor(pt / M.TPB), rd = `${Math.floor(beat / song.num) + 1}.${(beat % song.num) + 1}`;
    if ($('time').textContent !== rd) $('time').textContent = rd;
    if ($('play').classList.contains('on') !== player.playing) syncBar();
}

// ---------------------------------------------------------------- start
P.onProjectChange(projectChanged);
(async () => {
    const { open, name } = await P.info().catch(() => ({ open: false, name: '' }));
    doc.project = open ? name : '';
    if (draft?.song && (draft.project || '') === doc.project) {   // pick up where this project left off
        try { song = M.deserialize(draft.song); doc.file = draft.file || null; doc.dirty = !!draft.dirty; } catch { /* bad draft */ }
    }
    renderTracks(); syncBar(); syncWhere(); refreshSongs(); requestAnimationFrame(draw);
})();
addEventListener('beforeunload', storeDraft);
window.pme = { get song() { return song; }, ui, player, engine, M };   // handy for debugging in the console
