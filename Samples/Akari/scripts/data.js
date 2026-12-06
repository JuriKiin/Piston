// Pickup definitions and the persistent profile (coins, unlocks, slots, last loadout).

export const PICKUPS = [
    { id: 'shield', name: 'SHIELD', desc: 'absorbs one hit', cost: 0 },
    { id: 'pulse', name: 'PULSE', desc: 'blasts nearby hazards away', cost: 0 },
    { id: 'slow', name: 'SLOW', desc: 'Akari at half speed for 4s', cost: 30 },
    { id: 'magnet', name: 'MAGNET', desc: 'pulls coins to you for 10s', cost: 50 },
    { id: 'lure', name: 'LURE', desc: 'a decoy Akari hunts for 7s', cost: 75 },
    { id: 'phase', name: 'PHASE', desc: 'pass through hazards for 3s', cost: 120 },
];
export const SLOT_COSTS = { 3: 100, 4: 250 };   // price of unlocking the 3rd and 4th loadout slot
export const START_SLOTS = 2;

const KEY = 'akari.save';

function fresh() {
    return { coins: 0, unlocked: ['shield', 'pulse'], slots: START_SLOTS, loadout: ['shield', 'pulse'], best: 0, settings: { shake: true, eye: true } };
}

export const profile = (() => {
    let p = fresh();
    try {
        const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
        if (raw && typeof raw === 'object') p = { ...p, ...raw, settings: { ...p.settings, ...raw.settings } };
        const old = Number(localStorage.getItem('akari.best'));   // from before the profile existed
        if (old > p.best) p.best = old;
    } catch { /* storage unavailable or corrupt: start fresh */ }
    return p;
})();

export function resetProfile() {
    const keep = profile.settings;
    Object.assign(profile, fresh(), { settings: keep });
    persist();
}

export function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(profile)); } catch { /* ignore */ }
}

export const owned = (id) => profile.unlocked.includes(id);

/** Keep the saved loadout legal: only unlocked pickups, no more than the slots allow. */
export function sanitizeLoadout() {
    const seen = [];
    for (const id of profile.loadout) if (owned(id) && !seen.includes(id)) seen.push(id);
    profile.loadout = seen.slice(0, profile.slots);
}

export function toggleLoadout(id) {
    if (!owned(id)) return false;
    const i = profile.loadout.indexOf(id);
    if (i >= 0) profile.loadout.splice(i, 1);
    else if (profile.loadout.length < profile.slots) profile.loadout.push(id);
    else return false;
    persist();
    return true;
}

export function buyPickup(id) {
    const def = PICKUPS.find((d) => d.id === id);
    if (!def || owned(id) || profile.coins < def.cost) return false;
    profile.coins -= def.cost;
    profile.unlocked.push(id);
    if (profile.loadout.length < profile.slots) profile.loadout.push(id);
    persist();
    return true;
}

export function buySlot() {
    const next = profile.slots + 1;
    const cost = SLOT_COSTS[next];
    if (!cost || profile.coins < cost) return false;
    profile.coins -= cost;
    profile.slots = next;
    persist();
    return true;
}

sanitizeLoadout();
