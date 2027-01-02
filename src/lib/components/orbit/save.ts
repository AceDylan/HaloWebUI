/**
 * The save of 星港, shared by its games. Every part only grows (see utils/orbit_state.py),
 * so what this device and the server know can be merged in any order: money is two counters,
 * earned and spent, never a balance.
 */
import { get, writable } from 'svelte/store';
import { getOrbitState, saveOrbitState, type OrbitSave } from '$lib/apis/hermes';
import { dayKey } from './rand';

const DAYS_KEEP = 14;
const PUSH_AFTER_MS = 1500;

export const emptySave = (): OrbitSave => ({ n: {}, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 });

const mergeNumbers = (a: Record<string, number>, b: Record<string, number>, best: (x: number, y: number) => number) => {
	const out = { ...a };
	for (const [key, value] of Object.entries(b)) out[key] = key in out ? best(out[key], value) : value;
	return out;
};

export function mergeSave(a: OrbitSave, b: Partial<OrbitSave> | null | undefined): OrbitSave {
	const other = { ...emptySave(), ...b };
	const day: OrbitSave['day'] = { ...a.day };
	for (const [key, row] of Object.entries(other.day)) day[key] = mergeNumbers(day[key] ?? {}, row, Math.max);
	for (const old of Object.keys(day).sort().slice(0, -DAYS_KEEP)) delete day[old];
	const doc: OrbitSave['doc'] = { ...a.doc };
	for (const [key, row] of Object.entries(other.doc)) {
		const mine = doc[key];
		if (!mine || row.at > mine.at || (row.at === mine.at && row.v > mine.v)) doc[key] = row;
	}
	const [first, last] = other.at >= a.at ? [a, other] : [other, a];
	return {
		n: mergeNumbers(a.n, other.n, Math.max),
		lo: mergeNumbers(a.lo, other.lo, Math.min),
		own: [...new Set([...a.own, ...other.own])].sort(),
		day,
		pref: { ...first.pref, ...last.pref },
		doc,
		at: Math.max(a.at, other.at)
	};
}

export const save = writable<OrbitSave>(emptySave());
/** whether the server has it: shown when it does not */
export const saveSynced = writable(true);

let owner = '';
/** who has it open: the port's window, a crate under a report, the strip of a running task… */
let holders = 0;
let asked: Promise<void> = Promise.resolve();
let askedAt = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let dirty = false;
/** how old the server's answer may be before money is handed out by it */
const STALE_MS = 20_000;

/** whether somebody has it open: what is changed while nobody has goes nowhere */
export const saveOpen = () => !!owner && holders > 0;

const localKey = () => `port.v1.${owner}`;

/** The rows the plays keep on this device (synced.ts) have no name on them: another account that
 * signs in here starts without them, and gets its own out of its save. */
const WHOSE = 'halo.orbit.whose';
function clearOthers(user: string) {
	try {
		const last = localStorage.getItem(WHOSE);
		if (last === user) return;
		if (last) for (const key of Object.keys(localStorage)) if (/^halo\.orbit\..+\.v1$/.test(key)) localStorage.removeItem(key);
		localStorage.setItem(WHOSE, user);
	} catch {
		// Private mode: nothing is kept there anyway.
	}
}

function keep(next: OrbitSave) {
	try {
		localStorage.setItem(localKey(), JSON.stringify(next));
	} catch {
		// Full storage: the server still gets it.
	}
}

async function push(keepalive = false) {
	clearTimeout(timer);
	timer = undefined;
	if (!dirty || !owner) return;
	dirty = false;
	const mine = owner;
	try {
		const remote = await saveOrbitState(localStorage.token, get(save), keepalive);
		if (owner !== mine) return;
		saveSynced.set(true);
		save.update((now) => mergeSave(now, remote));
	} catch {
		if (owner !== mine) return;
		dirty = true;
		saveSynced.set(false);
	}
}

async function pull(user: string): Promise<void> {
	askedAt = Date.now();
	try {
		const remote = await getOrbitState(localStorage.token);
		if (owner !== user) return;
		save.update((now) => mergeSave(remote, now));
		keep(get(save));
		saveSynced.set(true);
		for (const key of Object.keys(localStorage)) {
			if (/^(orbit\.v[123]|treasure)\./.test(key)) localStorage.removeItem(key);
		}
	} catch {
		askedAt = 0;
		if (owner === user) saveSynced.set(false);
	}
}

/** Read this device's copy at once, then the server's; the 2026 version's leftovers are cleared.
 * Each one that opens it closes it again; the first opens, the others join. */
export function openSave(user: string): Promise<void> {
	if (owner === user && holders) {
		holders++;
		return freshSave();
	}
	holders = 1;
	owner = user;
	dirty = false;
	clearOthers(user);
	let mine = emptySave();
	try {
		mine = mergeSave(mine, JSON.parse(localStorage.getItem(localKey()) || 'null'));
	} catch {
		// A damaged copy: the server's is taken instead.
	}
	save.set(mine);
	return (asked = pull(user));
}

/** What another device did meanwhile: asked for again when the last answer is old. */
export function freshSave(): Promise<void> {
	if (owner && Date.now() - askedAt > STALE_MS) asked = pull(owner);
	return asked;
}

export function closeSave(user = owner) {
	if (user !== owner || !holders) return;
	void push(true);
	if (--holders === 0) owner = '';
}

/** The one way to change the save. */
export function change(edit: (draft: OrbitSave) => void) {
	const now = get(save);
	const draft: OrbitSave = { ...now, n: { ...now.n }, lo: { ...now.lo }, own: [...now.own], day: { ...now.day }, pref: { ...now.pref }, doc: { ...now.doc } };
	edit(draft);
	save.set(draft);
	keep(draft);
	dirty = true;
	timer ??= setTimeout(() => void push(), PUSH_AFTER_MS);
}

// ---- edits, to be used inside `change` ----
export const add = (s: OrbitSave, key: string, by = 1) => {
	if (by > 0) s.n[key] = Math.round(((s.n[key] ?? 0) + by) * 100) / 100;
};
export const atLeast = (s: OrbitSave, key: string, value: number) => {
	if (value > (s.n[key] ?? 0)) s.n[key] = value;
};
export const atMost = (s: OrbitSave, key: string, value: number) => {
	if (value > 0 && value < (s.lo[key] ?? Infinity)) s.lo[key] = value;
};
export const own = (s: OrbitSave, id: string) => {
	if (!s.own.includes(id)) s.own.push(id);
};
export const addToday = (s: OrbitSave, key: string, by = 1) => {
	const day = dayKey();
	s.day[day] = { ...s.day[day], [key]: (s.day[day]?.[key] ?? 0) + by };
};
export const prefer = (s: OrbitSave, key: string, value: string | number | boolean) => {
	s.pref[key] = value;
	s.at = Date.now();
};
export const write = (s: OrbitSave, key: string, text: string) => {
	s.doc[key] = { v: text, at: Math.max(Date.now(), (s.doc[key]?.at ?? 0) + 1) };
};
export const earn = (s: OrbitSave, coins: number) => add(s, 'coin.in', Math.round(coins));

// ---- readings ----
export const num = (s: OrbitSave, key: string) => s.n[key] ?? 0;
export const today = (s: OrbitSave, key: string) => s.day[dayKey()]?.[key] ?? 0;
export const docOf = (s: OrbitSave, key: string) => s.doc[key]?.v ?? '';
export const coinsOf = (s: OrbitSave) => Math.max(0, num(s, 'coin.in') - num(s, 'coin.out'));
export const stockOf = (s: OrbitSave, item: string) => Math.max(0, num(s, `${item}.in`) - num(s, `${item}.out`));

/** Pay with coins; false (and nothing changed) when there are too few. */
export function buy(price: number, get_: (draft: OrbitSave) => void): boolean {
	if (coinsOf(get(save)) < price) return false;
	change((s) => {
		add(s, 'coin.out', price);
		get_(s);
	});
	return true;
}

// ---- a round not finished yet: this device only, so that one can leave for a report and return ----
const roundKey = (name: string) => `port.round.${name}.${owner}`;
export function keepRound(name: string, round: unknown) {
	try {
		if (round) localStorage.setItem(roundKey(name), JSON.stringify(round));
		else localStorage.removeItem(roundKey(name));
	} catch {
		// Full storage: the round just cannot be picked up later.
	}
}
export function keptRound<T>(name: string): T | null {
	try {
		return JSON.parse(localStorage.getItem(roundKey(name)) || 'null');
	} catch {
		return null;
	}
}
