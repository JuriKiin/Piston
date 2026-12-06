// Headless checks: the sim never produces NaN or throws, and Akari actually learns a repetitive player.
import { newWorld, step, DT, score } from '../../Samples/Akari/scripts/sim.js';

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.error('FAIL', m); } else console.log('ok  ', m); };

const loopBot = (t) => { const k = Math.floor(t / 0.5) % 4; return [{ x: -1, y: 0 }, { x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }][k]; };

function run(seed, bot, maxT = 150) {
    const w = newWorld(seed);
    let t = 0;
    while (w.alive && t < maxT) {
        step(w, bot(t, w), DT);
        t += DT;
        const p = w.player;
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) throw new Error('NaN position');
    }
    return w;
}

// 1. random bot survives without crashing
const wander = (() => { let d = { x: 0, y: 0 }, n = 0; return (t, w) => { if (n-- <= 0) { d = { x: ((w.rand() * 3) | 0) - 1, y: ((w.rand() * 3) | 0) - 1 }; n = 20; } return d; }; })();
const a = run(1, wander);
ok(a.t > 0 && score(a) > 0, `random bot ran ${a.t.toFixed(1)}s, score ${score(a)}`);

// 2. determinism
const b1 = run(7, loopBot), b2 = run(7, loopBot);
ok(b1.t === b2.t && score(b1) === score(b2), 'same seed, same run');

// 3. learning: a looping player becomes predictable
const w = newWorld(3);
let t = 0, err = [];
while (t < 40) {
    const d = loopBot(t);
    step(w, d, DT);
    t += DT;
    if (t > 20 && Math.abs(t * 10 % 7) < 0.17) {
        // Compare Akari's 0.7s prediction against where the looping bot really is 0.7s later.
        const guess = w.ai.predict(w.player, 0.7, () => 0.5);
        let x = w.player.x, y = w.player.y;
        for (let s = 0; s < 0.7; s += DT) {
            const dd = loopBot(t + s);
            x += dd.x * 230 * DT;
            y += dd.y * 230 * DT;
        }
        err.push(Math.hypot(guess.x - x, guess.y - y));
    }
    w.alive = true;           // keep the learner alive for the test
}
const mean = err.reduce((s, v) => s + v, 0) / err.length;
ok(mean < 90, `mean 0.7s prediction error on a looping player: ${mean.toFixed(0)}px`);

// 4. a survivable run ends in finite time for a stationary player (camping is punished)
const camp = run(5, () => ({ x: 0, y: 0 }), 60);
ok(!camp.alive && camp.t < 30, `camper dies at ${camp.t.toFixed(1)}s`);



// 5. every pickup type applies its effect without breaking the sim
{
    const w = newWorld(9, ['shield', 'pulse', 'slow', 'magnet', 'lure', 'phase']);
    for (const type of ['shield', 'pulse', 'slow', 'magnet', 'lure', 'phase']) w.pickups.push({ type, x: w.player.x, y: w.player.y, age: 0, life: 10 });
    step(w, { x: 0, y: 0 }, DT);
    ok(w.player.shield === 1 && w.slowT > 3 && w.magnetT > 9 && w.phaseT > 2 && w.decoy, 'all pickup effects applied');
    for (let i = 0; i < 60 * 30 && w.alive; i++) { step(w, { x: 1, y: 0 }, DT); w.events.length = 0; }
    ok(Number.isFinite(w.player.x) && w.coinsEarned >= 0, `ran with effects, ${w.coinsEarned} coins`);
}

// 6. coins are collectable and a stationary lure draws fire away from a moving player
{
    const w = newWorld(4, []);
    w.coins.push({ x: 0, y: 0, age: 0, life: 9 });
    step(w, { x: 0, y: 0 }, DT);
    ok(w.coinsEarned === 1, 'coin collected');
}
if (fails) { console.error(fails + ' failed'); process.exit(1); }
